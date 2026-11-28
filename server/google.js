// Verifies ID tokens from Google Identity Services ("Sign in with Google")
// with Google's public keys — no SDK needed. Uses Web Crypto, which Node and
// Cloudflare Workers both provide.

import { Buffer } from 'node:buffer';
import { AuthError } from './users.js';

const GOOGLE_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

const fromB64url = (text) => Buffer.from(text, 'base64url');

export class GoogleVerifier {
  constructor({ clientId, fetch: fetchImpl = globalThis.fetch?.bind(globalThis), now = Date.now }) {
    this.clientId = clientId;
    this.fetch = fetchImpl;
    this.now = now;
    this.keys = null; // { byKid: Map<kid, CryptoKey | jwk>, expiresAt }
  }

  async #jwks(force = false) {
    if (!force && this.keys && this.keys.expiresAt > this.now()) return this.keys.byKid;
    const res = await this.fetch(GOOGLE_CERTS, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`Google certs HTTP ${res.status}`);
    const body = await res.json();
    const maxAge = Number(/max-age=(\d+)/.exec(res.headers?.get?.('cache-control') || '')?.[1] || 3600);
    const byKid = new Map((body.keys || []).filter((jwk) => jwk?.kid).map((jwk) => [jwk.kid, jwk]));
    this.keys = { byKid, expiresAt: this.now() + Math.min(maxAge, 86400) * 1000 };
    return byKid;
  }

  async #key(kid) {
    let byKid = await this.#jwks();
    if (!byKid.has(kid)) byKid = await this.#jwks(true); // keys rotate
    const entry = byKid.get(kid);
    if (!entry) return null;
    if (entry.type === 'public') return entry; // a CryptoKey imported earlier
    const { kty, n, e } = entry;
    const key = await globalThis.crypto.subtle.importKey('jwk', { kty, n, e, alg: 'RS256', ext: true }, RS256, false, ['verify']);
    byKid.set(kid, key);
    return key;
  }

  async verify(idToken) {
    if (!this.clientId) throw new AuthError('google_disabled');
    const parts = typeof idToken === 'string' ? idToken.split('.') : [];
    if (parts.length !== 3) throw new AuthError('google');
    let header;
    let payload;
    try {
      header = JSON.parse(fromB64url(parts[0]).toString('utf8'));
      payload = JSON.parse(fromB64url(parts[1]).toString('utf8'));
    } catch {
      throw new AuthError('google');
    }
    if (header.alg !== 'RS256' || !header.kid) throw new AuthError('google');
    const key = await this.#key(header.kid);
    if (!key) throw new AuthError('google');

    let valid = false;
    try {
      valid = await globalThis.crypto.subtle.verify(RS256.name, key, fromB64url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    } catch {
      valid = false;
    }
    const nowSec = this.now() / 1000;
    const audOk = Array.isArray(payload.aud) ? payload.aud.includes(this.clientId) : payload.aud === this.clientId;
    if (!valid || !GOOGLE_ISSUERS.has(payload.iss) || !audOk || !(payload.exp > nowSec - 60) || !payload.sub) {
      throw new AuthError('google');
    }
    return {
      sub: String(payload.sub),
      email: payload.email_verified === true || payload.email_verified === 'true' ? payload.email : null,
      name: payload.name || payload.given_name || '',
      picture: payload.picture || null,
    };
  }
}
