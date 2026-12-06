// User accounts, kept in memory and saved through a storage adapter:
// a JSON file in DATA_DIR on Node (file-stores.js) or SQLite inside the
// Cloudflare Durable Object (worker/sql-stores.js). Every caller goes
// through the methods below, so moving to a real database later is local.

import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';

/** Bump when the Terms / Guidelines change: everyone is asked to agree again. */
export const GUIDELINES_VERSION = 1;

const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

/**
 * Email + password accounts. The password itself never reaches the server: the browser stretches it into a key
 * (PBKDF2-SHA256, 600,000 rounds, salted with the email — public/js/password.js) and sends that. Here the key gets
 * a random salt and one SHA-256, which is enough because the slow part was done in the browser: a stolen database
 * still costs 600,000 rounds per guess. (Hashing on the server instead would need ~50 ms of computing per sign-in,
 * more than Cloudflare's free plan allows per request.)
 */
export const PASSWORD_KEY = /^[A-Za-z0-9_-]{43}$/; // 32 bytes as base64url, no padding

function keyDigest(salt, key) {
  return crypto.createHash('sha256').update(salt).update(Buffer.from(key, 'base64url')).digest();
}

export function hashKey(key) {
  if (typeof key !== 'string' || !PASSWORD_KEY.test(key)) throw new AuthError('key');
  const salt = crypto.randomBytes(16);
  return ['key-sha256', salt.toString('base64'), keyDigest(salt, key).toString('base64')].join('$');
}

export function verifyKey(key, stored) {
  const [alg, salt, hash] = String(stored || '').split('$');
  if (alg !== 'key-sha256' || !salt || !hash || typeof key !== 'string' || !PASSWORD_KEY.test(key)) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = keyDigest(Buffer.from(salt, 'base64'), key);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return null;
  return email;
}

export function normalizeName(value) {
  if (typeof value !== 'string') return null;
  const name = Array.from(value.normalize('NFC').replace(CONTROL_CHARS, '').replace(/\s+/g, ' ').trim())
    .slice(0, 40)
    .join('')
    .trim();
  return name || null;
}

/** What the browser may see about its own account (never the password hash). */
export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    picture: user.picture || null,
    provider: user.provider,
    guidelinesAccepted: user.guidelinesVersion === GUIDELINES_VERSION,
  };
}

export class AuthError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/**
 * @typedef {{ load(): any[], save(user: any, all: Map<string, any>): void, remove(user: any, all: Map<string, any>): void,
 *             flush?(): void }} UserStorage
 */

export class UserStore {
  /** @param {{ storage?: UserStorage | null, now?: () => number }} [opts]  no storage = memory only (tests) */
  constructor({ storage = null, now = Date.now } = {}) {
    this.storage = storage;
    this.now = now;
    this.byId = new Map();
    this.byEmail = new Map();
    this.byGoogle = new Map();
    this.byFacebook = new Map();
    for (const user of storage?.load() ?? []) if (user?.id) this.#index(user);
  }

  get size() {
    return this.byId.size;
  }

  get(id) {
    return (typeof id === 'string' && this.byId.get(id)) || null;
  }

  findByEmail(email) {
    const normalized = normalizeEmail(email);
    return (normalized && this.byEmail.get(normalized)) || null;
  }

  /** Creates an email account from the key the browser derived from the password (see PASSWORD_KEY). */
  createWithPassword({ name, email, key }) {
    const cleanName = normalizeName(name);
    const cleanEmail = normalizeEmail(email);
    if (!cleanName) throw new AuthError('name');
    if (!cleanEmail) throw new AuthError('email');
    const passwordHash = hashKey(key);
    if (this.byEmail.has(cleanEmail)) throw new AuthError('exists');
    return this.#create({ name: cleanName, email: cleanEmail, provider: 'email', passwordHash });
  }

  /** The account for this email if `key` matches its password, else null (same work either way). */
  checkPassword(email, key) {
    const user = this.findByEmail(email);
    const ok = verifyKey(key, user?.passwordHash ?? DUMMY_HASH);
    return ok && user?.passwordHash ? user : null;
  }

  /** Signs in (or creates) the account behind a verified Google identity. */
  upsertGoogle({ sub, email, name, picture }) {
    let user = this.byGoogle.get(sub);
    const cleanEmail = normalizeEmail(email);
    if (!user && cleanEmail) {
      // Same verified email as an existing account: link it. Email sign-ups aren't verified, so whoever chose
      // that password may not own the address — Google just proved who does, so the password stops working.
      user = this.byEmail.get(cleanEmail) ?? null;
      if (user) {
        user.googleSub = sub;
        if (user.passwordHash) {
          delete user.passwordHash;
          user.provider = 'google';
        }
      }
    }
    if (!user) {
      user = this.#create({
        name: normalizeName(name) || cleanEmail?.split('@')[0] || 'Friend',
        email: cleanEmail,
        provider: 'google',
        googleSub: sub,
      });
    }
    if (typeof picture === 'string' && /^https:\/\/[\w.-]+\.googleusercontent\.com\//.test(picture)) user.picture = picture;
    this.#index(user);
    this.touch(user.id);
    return user;
  }

  /**
   * Signs in (or creates) the account behind a Facebook login. Only the public profile is asked for — no email —
   * so a Facebook account is never linked to another account.
   */
  upsertFacebook({ id, name }) {
    if (typeof id !== 'string' || !/^\d{1,32}$/.test(id)) throw new AuthError('facebook');
    let user = this.byFacebook.get(id);
    if (!user) user = this.#create({ name: normalizeName(name) || 'Friend', email: null, provider: 'facebook', facebookId: id });
    this.touch(user.id);
    return user;
  }

  /** Deletes the account for good (its owner asked to). */
  delete(id) {
    const user = this.get(id);
    if (!user) return false;
    this.byId.delete(user.id);
    if (user.email && this.byEmail.get(user.email) === user) this.byEmail.delete(user.email);
    if (user.googleSub && this.byGoogle.get(user.googleSub) === user) this.byGoogle.delete(user.googleSub);
    if (user.facebookId && this.byFacebook.get(user.facebookId) === user) this.byFacebook.delete(user.facebookId);
    this.storage?.remove(user, this.byId);
    return true;
  }

  acceptGuidelines(id) {
    const user = this.get(id);
    if (!user) return null;
    user.guidelinesVersion = GUIDELINES_VERSION;
    user.guidelinesAcceptedAt = new Date(this.now()).toISOString();
    this.#save(user);
    return user;
  }

  touch(id) {
    const user = this.get(id);
    if (!user) return;
    user.lastLoginAt = new Date(this.now()).toISOString();
    this.#save(user);
  }

  /** Newest first, without secrets — for the admin API. */
  list(limit = 100) {
    return [...this.byId.values()]
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, limit)
      .map(({ passwordHash, googleSub, facebookId, ...rest }) => rest);
  }

  flush() {
    this.storage?.flush?.();
  }

  #create(fields) {
    const user = {
      id: crypto.randomUUID(),
      createdAt: new Date(this.now()).toISOString(),
      lastLoginAt: new Date(this.now()).toISOString(),
      guidelinesVersion: 0,
      picture: null,
      ...fields,
    };
    this.#index(user);
    this.#save(user);
    return user;
  }

  #index(user) {
    this.byId.set(user.id, user);
    if (user.email && !this.byEmail.has(user.email)) this.byEmail.set(user.email, user);
    if (user.googleSub) this.byGoogle.set(user.googleSub, user);
    if (user.facebookId) this.byFacebook.set(user.facebookId, user);
  }

  #save(user) {
    this.storage?.save(user, this.byId);
  }
}

// A well-formed hash no key matches, so a login for an unknown email does the same work as one for a real account.
// (Fixed bytes: Cloudflare doesn't allow random values while a module loads.)
const DUMMY_HASH = ['key-sha256', Buffer.alloc(16).toString('base64'), Buffer.alloc(32).toString('base64')].join('$');
