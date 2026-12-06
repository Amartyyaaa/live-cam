// Email + password accounts: the password never leaves this browser. It is stretched here into a key —
// PBKDF2-SHA256, 600,000 rounds (OWASP's advice), salted with the account's email — and only that key is sent.
// The server keeps a salted hash of the key (server/users.js), so a stolen database costs 600,000 rounds per
// guess to crack, and the slow part runs here, not on the server (Cloudflare's free plan allows ~10 ms per request).
//
// Never change these settings: every existing account's key was made with them.

export const KDF_ROUNDS = 600_000;
const SALT_PREFIX = 'clock1t-v1:';

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The key for this email + password: 43 base64url characters (32 bytes). Rejects if the browser lacks Web Crypto. */
export async function passwordKey(email, password) {
  const encoder = new TextEncoder();
  const material = await crypto.subtle.importKey('raw', encoder.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  const salt = encoder.encode(SALT_PREFIX + email.trim().toLowerCase());
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: KDF_ROUNDS }, material, 256);
  return base64url(new Uint8Array(bits));
}
