// A tiny Socket.IO-style server over plain WebSockets, so the same chat logic
// (chat-server.js) runs on Node (the `ws` package) and on Cloudflare Durable
// Objects, which can't run Socket.IO.
//
// Wire protocol — JSON text frames:
//   client → server  [event, data]  or  [event, data, ackId]      ["ping"]
//   server → client  ["connect"]  ["connect_error", {code,…}]  [event, data]
//                    ["ack", ackId, result]                       ["pong"]
// The handshake (clientId, lang, tz) travels in the URL query of /ws.

const RESERVED = new Set(['connect', 'connect_error', 'disconnect', 'ack', 'ping', 'pong']);

export const CLOSE = { kicked: 4001, timeout: 4002, refused: 4003, invalid: 4004 };

const randomId = () => globalThis.crypto.randomUUID();

class ServerSocket {
  constructor(server, conn, { request, auth }) {
    this.server = server;
    this.conn = conn;
    this.id = randomId();
    this.request = request;
    this.handshake = { auth };
    this.data = {};
    this.connected = false;
    this.lastSeen = server.now();
    this.listeners = new Map();
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event).push(fn);
    return this;
  }

  emit(event, data) {
    if (this.connected) this.#send([event, data]);
    return this;
  }

  /** Server-side kick: closes the connection; the client won't reconnect on its own. */
  disconnect() {
    if (!this.connected) return this;
    this.conn.close(CLOSE.kicked, 'kicked');
    this.closed('server disconnect');
    return this;
  }

  #send(frame) {
    try {
      this.conn.send(JSON.stringify(frame));
    } catch {
      /* connection already gone */
    }
  }

  /** Called by the transport for every text frame. */
  receive(text) {
    this.lastSeen = this.server.now();
    if (!this.connected) return;
    if (typeof text !== 'string' || text.length > this.server.maxPayload) return;
    let frame;
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    if (!Array.isArray(frame) || typeof frame[0] !== 'string') return;
    const [event, data, ackId] = frame;
    if (event === 'ping') return this.#send(['pong']);
    if (RESERVED.has(event)) return;
    const handlers = this.listeners.get(event);
    if (!handlers) return;
    let ack;
    if (Number.isInteger(ackId) && ackId >= 0) {
      let done = false;
      ack = (result) => {
        if (done || !this.connected) return;
        done = true;
        this.#send(['ack', ackId, result]);
      };
    }
    for (const fn of handlers) {
      try {
        fn(data, ack);
      } catch (err) {
        this.server.logger.error?.(err);
      }
    }
  }

  /** Called by the transport when the connection is gone (or by disconnect()). */
  closed(reason = 'transport close') {
    if (!this.connected) return;
    this.connected = false;
    this.server.sockets.delete(this.id);
    for (const fn of this.listeners.get('disconnect') ?? []) {
      try {
        fn(reason);
      } catch (err) {
        this.server.logger.error?.(err);
      }
    }
  }

  accepted() {
    this.connected = true;
    this.#send(['connect']);
  }

  refused(err) {
    this.#send(['connect_error', err?.data ?? { code: err?.message || 'refused' }]);
    this.conn.close(CLOSE.refused, 'refused');
  }
}

export class RealtimeServer {
  /** @param {{ maxPayload?: number, idleMs?: number, now?: () => number, logger?: Console }} [opts] */
  constructor({ maxPayload = 256 * 1024, idleMs = 70_000, now = Date.now, logger = console } = {}) {
    this.maxPayload = maxPayload;
    this.idleMs = idleMs;
    this.now = now;
    this.logger = logger;
    this.middlewares = [];
    this.connectionHandlers = [];
    /** @type {Map<string, ServerSocket>} */
    this.sockets = new Map();
    // Drop connections that went quiet (clients ping every 25 s).
    this.sweepTimer = setInterval(() => this.sweep(), 15_000);
    this.sweepTimer.unref?.();
  }

  use(fn) {
    this.middlewares.push(fn);
    return this;
  }

  on(event, fn) {
    if (event === 'connection') this.connectionHandlers.push(fn);
    return this;
  }

  /** Broadcast to everyone connected. */
  emit(event, data) {
    for (const socket of this.sockets.values()) socket.emit(event, data);
    return this;
  }

  get size() {
    return this.sockets.size;
  }

  /**
   * A transport hands over a new connection.
   * @param {{ send: (text: string) => void, close: (code?: number, reason?: string) => void }} conn
   * @param {{ request: any, auth: Record<string, any> }} handshake  request = the HTTP upgrade request
   * @returns {{ message: (text: string) => void, close: () => void }} for the transport to call
   */
  accept(conn, { request, auth = {} }) {
    const socket = new ServerSocket(this, conn, { request, auth });
    let index = 0;
    const next = (err) => {
      if (err) return socket.refused(err);
      const middleware = this.middlewares[index++];
      if (middleware) {
        try {
          return middleware(socket, next);
        } catch (error) {
          return socket.refused(error);
        }
      }
      this.sockets.set(socket.id, socket);
      socket.accepted();
      for (const fn of this.connectionHandlers) fn(socket);
    };
    next();
    return { message: (text) => socket.receive(text), close: () => socket.closed() };
  }

  sweep() {
    const cutoff = this.now() - this.idleMs;
    for (const socket of [...this.sockets.values()]) {
      if (socket.lastSeen >= cutoff) continue;
      try {
        socket.conn.close(CLOSE.timeout, 'timeout');
      } catch {
        /* already closed */
      }
      socket.closed('ping timeout');
    }
  }

  close() {
    clearInterval(this.sweepTimer);
    for (const socket of [...this.sockets.values()]) {
      try {
        socket.conn.close(1001, 'server shutting down');
      } catch {
        /* ignore */
      }
      socket.closed('server shutting down');
    }
  }
}

/** Reads the handshake fields a client puts in the /ws URL. */
export function handshakeFromUrl(url) {
  const params = new URL(url, 'http://localhost').searchParams;
  const auth = {};
  for (const key of ['clientId', 'lang', 'tz']) {
    const value = params.get(key);
    if (value && value.length <= 100) auth[key] = value;
  }
  return auth;
}

/** Which page origins may open /ws (ALLOWED_ORIGINS + PUBLIC_URL; anyone when neither is set). */
export function originChecker(config) {
  const allowed = new Set(config.allowedOrigins.map((o) => o.replace(/\/+$/, '')));
  if (config.publicUrl) allowed.add(new URL(config.publicUrl).origin);
  if (!allowed.size) return () => true;
  // Browsers always send Origin on websocket requests; other sites can't
  // embed our matchmaking. (Not a security boundary — scripts can fake it.)
  return (headers) => !headers.origin || allowed.has(headers.origin);
}
