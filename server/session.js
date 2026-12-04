// Signed session cookies. Sessions are stateless: the cookie holds
// {uid, iat, exp} plus an HMAC made with SERVER_SECRET, so nothing has to be
// stored per login. HttpOnly + SameSite=Lax (and Secure over HTTPS).

import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';

export const SESSION_COOKIE = 'clock1t_session';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

export function signSession(payload, secret) {
  const body = b64url(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function verifySession(token, secret, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expected = crypto.createHmac('sha256', secret).update(body).digest();
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof payload.uid !== 'string' || typeof payload.exp !== 'number' || payload.exp * 1000 <= now) return null;
    return payload;
  } catch {
    return null;
  }
}

export function readCookie(header, name) {
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Reads the session cookie of an HTTP request or WebSocket handshake ({ headers }). */
export function sessionUserId(req, secret) {
  const token = readCookie(req?.headers?.cookie, SESSION_COOKIE);
  return token ? verifySession(token, secret)?.uid ?? null : null;
}

/** Set-Cookie values that start / end a session. */
export function sessionCookie(userId, { secret, days, secure, now = Date.now() }) {
  const maxAge = days * 86400;
  const iat = Math.floor(now / 1000);
  const token = signSession({ uid: userId, iat, exp: iat + maxAge }, secret);
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

export function clearedSessionCookie({ secure }) {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/** Constant-time comparison of two strings of any length. */
export function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
