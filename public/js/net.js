// One WebSocket per tab with a small Socket.IO-style API: on / emit / acks,
// automatic reconnect and a heartbeat. Same protocol as server/realtime.js,
// so it works with the Node server and the Cloudflare version alike.

const PING_MS = 25_000;
const DEAD_MS = 60_000; // no frame at all for this long = connection is dead
const CLOSE_KICKED = 4001;

export class Socket {
  /**
   * @param {string} url  ws:// or wss:// address of /ws
   * @param {{ auth?: Record<string, any>, reconnection?: boolean, reconnectionDelay?: number,
   *           reconnectionDelayMax?: number, createWebSocket?: (url: string) => WebSocket }} [opts]
   */
  constructor(url, opts = {}) {
    this.url = url;
    this.auth = opts.auth ?? {};
    this.reconnection = opts.reconnection !== false;
    this.delay = opts.reconnectionDelay ?? 800;
    this.delayMax = opts.reconnectionDelayMax ?? 8000;
    this.createWebSocket = opts.createWebSocket ?? ((address) => new WebSocket(address));
    this.connected = false;
    this.active = false; // we want to be connected (cleared by disconnect() or a refusal)
    this.ws = null;
    this.attempts = 0;
    this.listeners = new Map();
    this.acks = new Map();
    this.nextAck = 0;
    this.timers = { reconnect: 0, ping: 0, dead: 0 };
    this.connect();
  }

  // ----------------------------------------------------------- lifecycle

  connect() {
    this.active = true;
    clearTimeout(this.timers.reconnect);
    if (!this.ws) this.#open();
    return this;
  }

  disconnect() {
    this.active = false;
    clearTimeout(this.timers.reconnect);
    const ws = this.ws;
    this.ws = null;
    if (ws) this.#detach(ws, 1000);
    this.#lost('io client disconnect');
    return this;
  }

  #open() {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(this.auth || {})) {
      if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
    }
    let ws;
    try {
      ws = this.createWebSocket(`${this.url}${this.url.includes('?') ? '&' : '?'}${query}`);
    } catch (err) {
      this.#fire('connect_error', err);
      this.#retry();
      return;
    }
    this.ws = ws;
    ws.onmessage = (event) => this.#onFrame(ws, event.data);
    ws.onclose = (event) => this.#onClose(ws, event?.code);
    ws.onerror = () => {}; // a close event always follows
  }

  #detach(ws, code) {
    ws.onmessage = ws.onclose = ws.onerror = null;
    try {
      ws.close(code);
    } catch {
      /* already closed */
    }
  }

  #onFrame(ws, raw) {
    if (ws !== this.ws) return;
    this.#alive();
    let frame;
    try {
      frame = JSON.parse(typeof raw === 'string' ? raw : String(raw));
    } catch {
      return;
    }
    if (!Array.isArray(frame) || typeof frame[0] !== 'string') return;
    const [event, data, result] = frame;
    if (event === 'connect') {
      this.connected = true;
      this.attempts = 0;
      clearInterval(this.timers.ping);
      this.timers.ping = setInterval(() => this.#send(['ping']), PING_MS);
      this.#fire('connect');
    } else if (event === 'connect_error') {
      // Refused by the server (banned, rate limited…): don't retry on our own.
      this.active = false;
      this.ws = null;
      this.#detach(ws, 1000);
      const err = new Error(data?.code || 'refused');
      err.data = data;
      this.#fire('connect_error', err);
    } else if (event === 'ack') {
      const pending = this.acks.get(data);
      if (pending) pending.resolve(result);
    } else if (event !== 'pong') {
      this.#fire(event, data);
    }
  }

  #onClose(ws, code) {
    if (ws !== this.ws) return;
    this.ws = null;
    if (code === CLOSE_KICKED) this.active = false;
    const wasConnected = this.connected;
    this.#lost('transport close');
    if (!wasConnected && this.active) this.#fire('connect_error', new Error('websocket error'));
    this.#retry();
  }

  #lost(reason) {
    clearInterval(this.timers.ping);
    clearTimeout(this.timers.dead);
    for (const pending of [...this.acks.values()]) pending.reject(new Error('disconnected'));
    if (!this.connected) return;
    this.connected = false;
    this.#fire('disconnect', reason);
  }

  #retry() {
    if (!this.active || !this.reconnection) return;
    const delay = Math.min(this.delayMax, this.delay * 2 ** this.attempts) * (0.5 + Math.random() / 2);
    this.attempts++;
    clearTimeout(this.timers.reconnect);
    this.timers.reconnect = setTimeout(() => {
      if (this.active && !this.ws) this.#open();
    }, delay);
  }

  #alive() {
    clearTimeout(this.timers.dead);
    this.timers.dead = setTimeout(() => {
      const ws = this.ws;
      if (!ws) return;
      this.ws = null;
      this.#detach(ws, 1000);
      this.#lost('ping timeout');
      this.#retry();
    }, DEAD_MS);
  }

  #send(frame) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  // --------------------------------------------------------------- events

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
    return this;
  }

  off(event, fn) {
    this.listeners.get(event)?.delete(fn);
    return this;
  }

  once(event, fn) {
    const wrapper = (...args) => {
      this.off(event, wrapper);
      fn(...args);
    };
    return this.on(event, wrapper);
  }

  #fire(event, ...args) {
    for (const fn of [...(this.listeners.get(event) ?? [])]) {
      try {
        fn(...args);
      } catch (err) {
        console.error(err);
      }
    }
  }

  /** Fire-and-forget. Dropped while disconnected (nothing stale is sent later). */
  emit(event, data) {
    if (this.connected) this.#send([event, data]);
    return this;
  }

  /** Resolves with the server's reply; rejects if disconnected or after `timeoutMs`. */
  emitWithAck(event, data, timeoutMs = 0) {
    return new Promise((resolve, reject) => {
      if (!this.connected) return reject(new Error('disconnected'));
      const id = this.nextAck++;
      const timer = timeoutMs ? setTimeout(() => done(reject, new Error('timeout')), timeoutMs) : 0;
      const done = (fn, value) => {
        clearTimeout(timer);
        this.acks.delete(id);
        fn(value);
      };
      this.acks.set(id, { resolve: (value) => done(resolve, value), reject: (err) => done(reject, err) });
      if (!this.#send([event, data, id])) done(reject, new Error('disconnected'));
    });
  }

  timeout(ms) {
    return { emitWithAck: (event, data) => this.emitWithAck(event, data, ms) };
  }
}

/** The page's connection to its own server. */
export function connect({ clientId, lang }) {
  let tz;
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    tz = undefined;
  }
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return new Socket(`${scheme}//${location.host}/ws`, { auth: { clientId, lang, tz } });
}

/** emit + wait for the server's acknowledgement; never throws. */
export async function request(socket, event, payload, timeout = 8000) {
  try {
    return await socket.timeout(timeout).emitWithAck(event, payload);
  } catch {
    return { ok: false, error: 'timeout' };
  }
}
