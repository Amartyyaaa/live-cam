// The JSON API under /api — sign-in, guidelines, stats and the admin API —
// written once for both runtimes: web.js adapts it to Express on Node, and
// worker/lobby.js to Cloudflare.
//
//   GET  /me                    current user + which sign-in methods exist
//   POST /auth/signup           { name, email, key }   key: the password as stretched by the browser
//   POST /auth/login            { email, key }         (public/js/password.js) — never the password itself
//   POST /auth/google           { credential }   (Google ID token)
//   GET  /auth/facebook         → Facebook's login dialog → GET /auth/facebook/callback (see facebook.js)
//   POST /auth/logout
//   POST /me/guidelines         { age: true, terms: true }
//   POST /me/delete             { confirm: true }   deletes the account for good
//   GET  /stats                 { online }
//   /admin/…                    reports, bans, accounts (Bearer ADMIN_TOKEN)

import crypto from 'node:crypto';
import { KeyedLimiter } from './rate-limit.js';
import { clearedSessionCookie, readCookie, safeEqual, sessionCookie, sessionUserId } from './session.js';
import { AuthError, publicUser } from './users.js';

export const MAX_BODY = 10 * 1024;
const NO_STORE = { 'Cache-Control': 'no-store' };

// Facebook login leaves the site and comes back: a short-lived cookie remembers the random `state` sent to
// Facebook, plus where to return to (a home page like "/" or "/es") and what to do next ("video", "text" or "home").
const FACEBOOK_COOKIE = 'clock1t_fb';
const FACEBOOK_PATH = '/api/auth/facebook';
const NEXT_STEPS = new Set(['video', 'text', 'home']);
const homePath = (value) => (typeof value === 'string' && /^\/(?:[a-z]{2})?$/.test(value) ? value : '/');

/**
 * @typedef {{ method: string, path: string, query: URLSearchParams, headers: Record<string, string | undefined>,
 *             body: any, isJson: boolean, secure: boolean, host: string, clientKey: string }} ApiRequest
 * @typedef {{ status: number, body: any, headers?: Record<string, string | string[]> }} ApiResponse
 */

/**
 * @param {{ config: any, users: import('./users.js').UserStore, moderation: import('./moderation.js').Moderation,
 *           google: import('./google.js').GoogleVerifier, facebook?: import('./facebook.js').FacebookLogin,
 *           kick: (keys: string[], until: number) => void, getStats: () => any, logger?: Console }} deps
 */
export function createApi({ config, users, moderation, google, facebook = { enabled: false }, kick, getStats, logger = console }) {
  const limiter = new KeyedLimiter({
    capacity: config.auth.attemptsPerMinute,
    refillPerSec: config.auth.attemptsPerMinute / 60,
  });
  const json = (status, body, headers = {}) => ({ status, body, headers });
  const newSession = (req, user) => sessionCookie(user.id, { secret: config.secret, days: config.auth.sessionDays, secure: req.secure });
  const withSession = (req, user, status = 200) => json(status, { user: publicUser(user) }, { 'Set-Cookie': [newSession(req, user)] });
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

  // ------------------------------------------------------------ Facebook
  const redirect = (location, cookies = []) => ({
    status: 302,
    body: undefined,
    headers: { Location: location, ...NO_STORE, ...(cookies.length ? { 'Set-Cookie': cookies } : {}) },
  });
  // Must be listed exactly like this in the Facebook app ("Valid OAuth Redirect URIs").
  const callbackUrl = (req) => `${req.secure ? 'https' : 'http'}://${req.host}${FACEBOOK_PATH}/callback`;
  const stateCookie = (req, value, maxAge) =>
    `${FACEBOOK_COOKIE}=${value}; Path=${FACEBOOK_PATH}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${req.secure ? '; Secure' : ''}`;
  const backHome = (home, next, params = {}) => `${home}?${new URLSearchParams({ continue: next, ...params })}`;

  function facebookStart(req) {
    const home = homePath(req.query.get('next'));
    const next = NEXT_STEPS.has(req.query.get('continue')) ? req.query.get('continue') : 'home';
    if (!facebook.enabled) return redirect(backHome(home, next, { auth_error: 'facebook' }));
    if (!limiter.take(req.clientKey)) return redirect(backHome(home, next, { auth_error: 'rate_limited' }));
    const state = crypto.randomBytes(24).toString('base64url');
    return redirect(facebook.dialogUrl({ redirectUri: callbackUrl(req), state }), [stateCookie(req, `${state}.${next}.${home}`, 600)]);
  }

  async function facebookCallback(req) {
    const [state = '', savedNext, savedHome] = (readCookie(req.headers.cookie, FACEBOOK_COOKIE) || '').split('.');
    const home = homePath(savedHome);
    const next = NEXT_STEPS.has(savedNext) ? savedNext : 'home';
    const cleared = stateCookie(req, '', 0);
    const fail = (error, params = {}) => redirect(backHome(home, next, { auth_error: error, ...params }), [cleared]);
    if (req.query.get('error')) return fail('cancelled'); // they pressed "Cancel" on Facebook
    const given = req.query.get('state') || '';
    // No cookie (expired, or another browser) or a different state: not a login this browser started.
    if (!facebook.enabled || !state || !given || !safeEqual(state, given)) return fail('facebook');
    if (!limiter.take(req.clientKey)) return fail('rate_limited');
    try {
      const user = users.upsertFacebook(await facebook.profile({ code: req.query.get('code'), redirectUri: callbackUrl(req) }));
      const ban = moderation.isBanned({ userId: user.id });
      if (ban) return fail('banned', { until: String(ban.until) });
      return redirect(backHome(home, next), [cleared, newSession(req, user)]);
    } catch (err) {
      if (!(err instanceof AuthError)) logger.warn(`[auth] Facebook sign-in failed: ${err.message}`);
      return fail('facebook');
    }
  }

  async function auth(req) {
    const { method, path } = req;
    if (method === 'GET' && path === '/me') {
      return json(
        200,
        {
          user: publicUser(currentUser(req)),
          google: config.auth.googleClientId || null,
          facebook: facebook.enabled,
          email: config.auth.allowEmail,
          required: config.auth.required,
        },
        NO_STORE,
      );
    }
    if (method === 'GET' && path === '/stats') return json(200, getStats(), NO_STORE);
    if (method === 'GET' && path === FACEBOOK_PATH.slice('/api'.length)) return facebookStart(req);
    if (method === 'GET' && path === `${FACEBOOK_PATH.slice('/api'.length)}/callback`) return facebookCallback(req);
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
          return withSession(req, users.createWithPassword(body), 201);
        } catch (err) {
          return failed(err);
        }
      }
      case '/auth/login': {
        const stop = limited() || (!config.auth.allowEmail && json(403, { error: 'email_disabled' }));
        if (stop) return stop;
        try {
          const user = users.checkPassword(body.email, body.key);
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
      case '/me/delete': {
        const user = currentUser(req);
        if (!user) return json(401, { error: 'auth_required' });
        if (body.confirm !== true) return json(400, { error: 'required' });
        // Not while banned, or deleting the account would end the ban early. They can ask us instead.
        const ban = banned(user);
        if (ban) return ban;
        users.delete(user.id);
        return json(200, { ok: true }, { 'Set-Cookie': [clearedSessionCookie({ secure: req.secure })] });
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
