// Wires the HTTP app, accounts, the WebSocket layer and the chat logic
// together on Node. Used by server/index.js and by the integration tests.
// (worker/ wires the same modules together on Cloudflare.)

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { createApi } from './api.js';
import { attachChat } from './chat-server.js';
import { createIpTools } from './client-ip.js';
import { IceProvider } from './ice.js';
import { FileStore, fileUserStorage } from './file-stores.js';
import { GoogleVerifier } from './google.js';
import { Moderation } from './moderation.js';
import { RealtimeServer, handshakeFromUrl } from './realtime.js';
import { Renderer } from './render.js';
import { readPageSources } from './render-files.js';
import { UserStore } from './users.js';
import { createWebApp } from './web.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function originChecker(config) {
  const allowed = new Set(config.allowedOrigins.map((o) => o.replace(/\/+$/, '')));
  if (config.publicUrl) allowed.add(new URL(config.publicUrl).origin);
  if (!allowed.size) return () => true;
  // Browsers always send Origin on websocket requests; other sites can't
  // embed our matchmaking. (Not a security boundary — scripts can fake it.)
  return (headers) => !headers.origin || allowed.has(headers.origin);
}

/**
 * Without SERVER_SECRET we generate one and keep it in DATA_DIR, so sign-ins
 * and IP-hash bans survive restarts during development.
 */
function persistentSecret(dataDir, logger) {
  const file = path.join(path.resolve(dataDir), '.secret');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= 32) return saved;
  } catch {
    /* not created yet */
  }
  const secret = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, secret, { mode: 0o600 });
    return secret;
  } catch (err) {
    logger.warn(`[config] could not save a secret in ${dataDir} (${err.message}); sessions reset on restart`);
    return null;
  }
}

/**
 * @param {ReturnType<import('./config.js').loadConfig>} config
 * @param {{ logger?: Console, store?: FileStore | null, users?: UserStore, ice?: IceProvider,
 *           google?: GoogleVerifier }} [deps]  store: null = keep everything in memory (tests)
 */
export function createServer(config, { logger = console, store, users, ice, google } = {}) {
  const inMemory = store === null;
  if (config.secretIsEphemeral && !inMemory) config.secret = persistentSecret(config.dataDir, logger) ?? config.secret;

  const fileStore = inMemory ? null : (store ?? new FileStore(config.dataDir, { logger }));
  const userStore =
    users ?? new UserStore({ storage: inMemory ? null : fileUserStorage(path.join(config.dataDir, 'users.json'), { logger }) });
  const moderation = new Moderation({
    threshold: config.moderation.reportThreshold,
    windowMs: config.moderation.reportWindowMs,
    banMs: config.moderation.banMs,
    ipBanMs: config.moderation.ipBanMs,
    banIp: config.moderation.banIp,
    store: fileStore,
  });
  const iceProvider = ice ?? new IceProvider(config.ice, { logger });
  const renderer = new Renderer({ config, source: () => readPageSources(ROOT), cache: config.isProduction });
  const ip = createIpTools(config);

  const realtime = new RealtimeServer({ logger });
  const chat = attachChat(realtime, { config, ice: iceProvider, moderation, users: userStore, ipHashOf: ip.ipHashOf, logger });
  const api = createApi({
    config,
    users: userStore,
    moderation,
    google: google ?? new GoogleVerifier({ clientId: config.auth.googleClientId }),
    kick: (keys, until) => chat.kick(keys, until),
    getStats: () => chat.stats(),
    logger,
  });
  const app = createWebApp({
    config,
    renderer,
    publicDir: path.join(ROOT, 'public'),
    api,
    clientKeyOf: ip.ipHashOf,
    getStats: (full) => chat.stats(full),
    logger,
  });

  const httpServer = http.createServer(app);

  // WebSocket connections arrive on /ws (see public/js/net.js).
  const wss = new WebSocketServer({ noServer: true, maxPayload: realtime.maxPayload });
  const originAllowed = originChecker(config);
  httpServer.on('upgrade', (req, socket, head) => {
    const pathname = (req.url || '').split('?')[0];
    if (pathname !== '/ws' || !originAllowed(req.headers)) {
      socket.end(`HTTP/1.1 ${pathname === '/ws' ? '403 Forbidden' : '404 Not Found'}\r\nConnection: close\r\n\r\n`);
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const conn = {
        send: (text) => ws.readyState === ws.OPEN && ws.send(text),
        close: (code, reason) => ws.close(code, reason),
      };
      const handlers = realtime.accept(conn, { request: req, auth: handshakeFromUrl(req.url) });
      ws.on('message', (data, isBinary) => {
        if (!isBinary) handlers.message(data.toString());
      });
      ws.on('close', () => handlers.close());
      ws.on('error', () => {});
    });
  });

  return {
    app,
    realtime,
    chat,
    moderation,
    users: userStore,
    renderer,
    httpServer,
    listen(port = config.port, host = config.host) {
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
          httpServer.off('error', reject);
          resolve(httpServer.address());
        });
      });
    },
    async close() {
      chat.close();
      fileStore?.flush();
      userStore.flush();
      realtime.close();
      for (const ws of wss.clients) ws.terminate();
      await new Promise((resolve) => wss.close(() => resolve()));
      if (httpServer.listening) await new Promise((resolve) => httpServer.close(() => resolve()));
    },
  };
}
