// The Lobby Durable Object: one instance holds every connection, runs the
// same matching and chat logic as the Node server (server/chat-server.js),
// serves /api (server/api.js) and keeps accounts, bans and reports in its
// built-in SQLite database.

import { DurableObject } from 'cloudflare:workers';
import { MAX_BODY, createApi, parseBody } from '../server/api.js';
import { attachChat } from '../server/chat-server.js';
import { createIpTools } from '../server/client-ip.js';
import { loadConfig } from '../server/config.js';
import { facebookLogin } from '../server/facebook.js';
import { GoogleVerifier } from '../server/google.js';
import { IceProvider } from '../server/ice.js';
import { Moderation } from '../server/moderation.js';
import { RealtimeServer, handshakeFromUrl, originChecker } from '../server/realtime.js';
import { UserStore } from '../server/users.js';
import { SqlModerationStore, migrate, sqlUserStorage, storedSecret } from './sql-stores.js';
import { VERSION_HEADER, isBehind, restartingResponse, versionTag } from './version.js';

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });

export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    migrate(sql);
    this.sql = sql;
    this.version = versionTag(env.CF_VERSION_METADATA); // which deploy this Lobby runs (version.js)
    this.restarting = false;
    const config = loadConfig(env);
    config.secret = env.SERVER_SECRET || storedSecret(sql);
    const logger = console;

    const users = new UserStore({ storage: sqlUserStorage(sql) });
    const moderation = new Moderation({
      threshold: config.moderation.reportThreshold,
      windowMs: config.moderation.reportWindowMs,
      banMs: config.moderation.banMs,
      ipBanMs: config.moderation.ipBanMs,
      banIp: config.moderation.banIp,
      store: new SqlModerationStore(sql),
    });
    this.config = config;
    this.ip = createIpTools(config);
    this.originAllowed = originChecker(config);
    this.realtime = new RealtimeServer({ logger });
    this.chat = attachChat(this.realtime, {
      config,
      ice: new IceProvider(config.ice, { logger }),
      moderation,
      users,
      ipHashOf: this.ip.ipHashOf,
      logger,
    });
    this.api = createApi({
      config,
      users,
      moderation,
      google: new GoogleVerifier({ clientId: config.auth.googleClientId }),
      facebook: facebookLogin(config),
      kick: (keys, until) => this.chat.kick(keys, until),
      getStats: () => this.chat.stats(),
      logger,
    });
  }

  async fetch(request) {
    if (this.restarting || (await this.#restartIfBehind(request))) return restartingResponse();
    const url = new URL(request.url);
    if (url.pathname === '/ws') return this.#websocket(request);
    if (url.pathname === '/healthz') {
      const version = this.version.split(' ')[0].slice(0, 8) || null; // which deploy is running, for checks after one
      return json({ ok: true, version, ...this.chat.stats(true) }, 200, { 'Cache-Control': 'no-store' });
    }
    if (url.pathname.startsWith('/api/')) return this.#api(request, url);
    return json({ error: 'not_found' }, 404);
  }

  /**
   * When the Worker in front already runs a newer deploy than this Lobby, restarts onto it: answers "restarting"
   * (the Worker sends the request again) and resets this object. Once per version, so it can never loop.
   */
  async #restartIfBehind(request) {
    const theirs = request.headers.get(VERSION_HEADER);
    if (!isBehind(this.version, theirs) || typeof this.ctx.abort !== 'function') return false;
    const done = this.sql.exec("SELECT value FROM meta WHERE key = 'restarted_for'").toArray()[0]?.value;
    if (done === theirs) return false; // restarted for that version already and still behind: carry on as is
    this.restarting = true;
    this.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('restarted_for', ?)", theirs);
    try {
      await this.ctx.storage.sync?.(); // keep that note through the restart
    } catch {
      /* written anyway; sync only waits for it */
    }
    console.warn(`Lobby: running version ${this.version.slice(0, 8)}, the Worker runs ${theirs.slice(0, 8)}; restarting onto it`);
    setTimeout(() => this.ctx.abort('Restarting onto the newly deployed version'), 50);
    setTimeout(() => {
      this.restarting = false; // in case the reset didn't happen: serve as before rather than refuse forever
    }, 10_000);
    return true;
  }

  /** The handshake as server/chat-server.js expects it: { headers, socket.remoteAddress }. */
  #requestInfo(request) {
    const headers = Object.fromEntries(request.headers);
    return { headers, socket: { remoteAddress: headers['cf-connecting-ip'] || '' } };
  }

  #websocket(request) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    const info = this.#requestInfo(request);
    if (!this.originAllowed(info.headers)) return new Response('Forbidden', { status: 403 });

    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const conn = {
      send: (text) => server.send(text),
      close: (code, reason) => {
        try {
          server.close(code, reason);
        } catch {
          /* already closed */
        }
      },
    };
    const handlers = this.realtime.accept(conn, { request: info, auth: handshakeFromUrl(request.url) });
    server.addEventListener('message', (event) => {
      if (typeof event.data === 'string') handlers.message(event.data);
    });
    server.addEventListener('close', () => handlers.close());
    server.addEventListener('error', () => handlers.close());
    return new Response(null, { status: 101, webSocket: client });
  }

  async #api(request, url) {
    if (Number(request.headers.get('content-length') || 0) > MAX_BODY) return json({ error: 'too_large' }, 413);
    const text = request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text();
    const parsed = parseBody(text, request.headers.get('content-type'));
    if (parsed.error) return json({ error: parsed.error === 413 ? 'too_large' : 'invalid_json' }, parsed.error);
    const info = this.#requestInfo(request);
    const result = await this.api.handle({
      method: request.method,
      path: url.pathname.slice('/api'.length),
      query: url.searchParams,
      headers: info.headers,
      body: parsed.body,
      isJson: parsed.isJson,
      secure: url.protocol === 'https:',
      host: url.host,
      clientKey: this.ip.ipHashOf(info),
    });
    if (!result) return json({ error: 'not_found' }, 404);
    const redirect = result.body === undefined;
    const headers = new Headers(redirect ? {} : { 'Content-Type': 'application/json; charset=utf-8' });
    for (const [name, value] of Object.entries(result.headers || {})) {
      for (const item of [].concat(value)) headers.append(name, item);
    }
    return new Response(redirect ? null : JSON.stringify(result.body), { status: result.status, headers });
  }
}
