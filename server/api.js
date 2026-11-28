// The JSON API under /api — sign-in, guidelines, stats and the admin API —
// written once for both runtimes: web.js adapts it to Express on Node, and
// worker/lobby.js to Cloudflare.
//
//   GET  /me                    current user + which sign-in methods exist
//   POST /auth/signup           { name, email, password }
//   POST /auth/login            { email, password }
//   POST /auth/google           { credential }   (Google ID token)
//   POST /auth/logout
//   POST /me/guidelines         { age: true, terms: true }
//   GET  /stats                 { online }
//   /admin/…                    reports, bans, accounts (Bearer ADMIN_TOKEN)

import { KeyedLimiter } from './rate-limit.js';
import { clearedSessionCookie, safeEqual, sessionCookie, sessionUserId } from './session.js';
import { AuthError, publicUser } from './users.js';

export const MAX_BODY = 10 * 1024;
const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * @typedef {{ method: string, path: string, query: URLSearchParams, headers: Record<string, string | undefined>,
 *             body: any, isJson: boolean, secure: boolean, host: string, clientKey: string }} ApiRequest
 * @typedef {{ status: number, body: any, headers?: Record<string, string | string[]> }} ApiResponse
 */

/**
 * @param {{ config: any, users: import('./users.js').UserStore, moderation: import('./moderation.js').Moderation,
 *           google: import('./google.js').GoogleVerifier, kick: (keys: string[], until: number) => void,
 *           getStats: () => any, logger?: Console }} deps
 */
export function createApi({ config, users, moderation, google, kick, getStats, logger = console }) {
  const limiter = new KeyedLimiter({
    capacity: config.auth.attemptsPerMinute,
    refillPerSec: config.auth.attemptsPerMinute / 60,
  });
  const json = (status, body, headers = {}) => ({ status, body, headers });
  const withSession = (req, user, status = 200) =>
    json(status, { user: publicUser(user) }, {
      'Set-Cookie': [sessionCookie(user.id, { secret: config.secret, days: config.auth.sessionDays, secure: req.secure })],
    });
  const currentUser = (req) => users.get(sessionUserId(req, config.secret));
  const banned = (user) => {
    const ban = moderation.isBanned({ userId: user.id });
    return ban ? json(403, { error: 'banned', until: ban.until }) : null;
  };
  const failed = (err) => {
    if (err instanceof AuthError) return json(err.code === 'invalid' ? 401 : 400, { error: err.code });
    logger.error(err);
    return json(500, { error: 'generic' });
  };

  async function auth(req) {
    const { method, path } = req;
    if (method === 'GET' && path === '/me') {
      return json(
        200,
        {
          user: publicUser(currentUser(req)),
          google: config.auth.googleClientId || null,
          email: config.auth.allowEmail,
          required: config.auth.required,
        },
        NO_STORE,
      );
    }
    if (method === 'GET' && path === '/stats') return json(200, getStats(), NO_STORE);
    if (method !== 'POST') return null;

    // Same-origin only for anything that changes state (defence in depth on top of SameSite).
    if (req.headers.origin) {
      let host = null;
      try {
        host = new URL(req.headers.origin).host;
      } catch {
        /* invalid origin */
      }
      if (host !== req.host) return json(403, { error: 'forbidden' });
    }
    if (!req.isJson) return json(415, { error: 'json_required' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const limited = () => (limiter.take(req.clientKey) ? null : json(429, { error: 'rate_limited' }));

    switch (path) {
      case '/auth/signup': {
        const stop = limited() || (!config.auth.allowEmail && json(403, { error: 'email_disabled' }));
        if (stop) return stop;
        try {
          return withSession(req, await users.createWithPassword(body), 201);
        } catch (err) {
          return failed(err);
        }
      }
      case '/auth/login': {
        const stop = limited() || (!config.auth.allowEmail && json(403, { error: 'email_disabled' }));
        if (stop) return stop;
        try {
          const user = await users.checkPassword(body.email, body.password);
          if (!user) throw new AuthError('invalid');
          const ban = banned(user);
          if (ban) return ban;
          users.touch(user.id);
          return withSession(req, user);
        } catch (err) {
          return failed(err);
        }
      }
      case '/auth/google': {
        const stop = limited();
        if (stop) return stop;
        try {
          const user = users.upsertGoogle(await google.verify(body.credential));
          return banned(user) || withSession(req, user);
        } catch (err) {
          if (!(err instanceof AuthError)) logger.warn(`[auth] Google sign-in failed: ${err.message}`);
          return json(401, { error: err instanceof AuthError ? err.code : 'google' });
        }
      }
      case '/auth/logout':
        return json(200, { ok: true }, { 'Set-Cookie': [clearedSessionCookie({ secure: req.secure })] });
      case '/me/guidelines': {
        const user = currentUser(req);
        if (!user) return json(401, { error: 'auth_required' });
        if (body.age !== true || body.terms !== true) return json(400, { error: 'required' });
        return json(200, { user: publicUser(users.acceptGuidelines(user.id)) });
      }
      default:
        return null;
    }
  }

  function admin(req) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token || !safeEqual(token, config.adminToken)) return json(401, { error: 'unauthorized' }, NO_STORE);
    const route = req.path.slice('/admin'.length);
    const limit = Math.min(1000, Math.max(1, Number.parseInt(req.query.get('limit'), 10) || 100));
    let result = null;
    if (req.method === 'GET' && route === '/reports') result = json(200, { reports: moderation.listReports(limit) });
    else if (req.method === 'GET' && route === '/bans') result = json(200, { bans: moderation.listBans() });
    else if (req.method === 'GET' && route === '/users') result = json(200, { total: users.size, users: users.list(limit) });
    else if (req.method === 'POST' && route === '/bans') {
      // { "key": "u:<userId>" | "c:<clientId>" | "i:<ipHash>", "hours": 24, "reason": "…" }
      const { key, hours = 24, reason = 'manual' } = req.body || {};
      const h = Number(hours);
      if (typeof key !== 'string' || !/^[uci]:[\w-]{8,64}$/.test(key)) result = json(400, { error: 'invalid key' });
      else if (!Number.isFinite(h) || h <= 0 || h > 24 * 3650) result = json(400, { error: 'invalid hours' });
      else {
        const until = moderation.ban([key], { ms: h * 3_600_000, reason: String(reason).slice(0, 200), source: 'admin' });
        kick([key], until);
        result = json(200, { ok: true, key, until });
      }
    } else if (req.method === 'DELETE' && route.startsWith('/bans/')) {
      let key = route.slice('/bans/'.length);
      try {
        key = decodeURIComponent(key);
      } catch {
        /* keep as is */
      }
      result = json(200, { ok: moderation.unban(key) });
    }
    if (result) result.headers = { ...NO_STORE, ...result.headers };
    return result;
  }

  return {
    /** @param {ApiRequest} req  path is relative to /api. @returns {Promise<ApiResponse | null>} null = not an API route */
    async handle(req) {
      if (req.path === '/admin' || req.path.startsWith('/admin/')) return config.adminToken ? admin(req) : null;
      return auth(req);
    },
  };
}

/** Parses a request body for the API: JSON only, at most MAX_BODY bytes. */
export function parseBody(text, contentType) {
  const isJson = /^application\/json\b/i.test(contentType || '');
  if (!isJson || !text) return { isJson, body: undefined };
  if (text.length > MAX_BODY) return { isJson, error: 413 };
  try {
    return { isJson, body: JSON.parse(text) };
  } catch {
    return { isJson, error: 400 };
  }
}
