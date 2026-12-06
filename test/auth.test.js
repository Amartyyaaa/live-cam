import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FacebookLogin } from '../server/facebook.js';
import { fileUserStorage } from '../server/file-stores.js';
import { GoogleVerifier } from '../server/google.js';
import { readCookie, signSession, verifySession } from '../server/session.js';
import { GUIDELINES_VERSION, PASSWORD_KEY, UserStore, hashKey, normalizeEmail, publicUser, verifyKey } from '../server/users.js';
import { KDF_ROUNDS, passwordKey } from '../public/js/password.js';

/** A stand-in for the key a browser derives from a password (the server only checks its shape and hash). */
const keyFor = (password) => crypto.createHash('sha256').update(password).digest('base64url');

test('the browser stretches passwords with PBKDF2 (600,000 rounds, salted with the email)', async () => {
  const key = await passwordKey(' Ana@Example.COM ', 'correct horse battery');
  assert.match(key, PASSWORD_KEY);
  assert.equal(KDF_ROUNDS, 600_000);
  const expected = crypto.pbkdf2Sync('correct horse battery', 'clock1t-v1:ana@example.com', 600_000, 32, 'sha256').toString('base64url');
  assert.equal(key, expected, 'same as PBKDF2 on the server would give, with the email trimmed and lowercased');
  // Accents typed differently on different devices (composed or not) give the same key.
  assert.equal(await passwordKey('a@b.co', 'caf\u00e9-latte'), await passwordKey('a@b.co', 'cafe\u0301-latte'));
});

test('the server keeps only a salted hash of that key', () => {
  const key = keyFor('correct horse battery');
  const hash = hashKey(key);
  assert.match(hash, /^key-sha256\$/);
  assert.equal(hash.includes(key), false, 'never the key itself');
  assert.equal(verifyKey(key, hash), true);
  assert.equal(verifyKey(keyFor('wrong'), hash), false);
  assert.equal(verifyKey('x', hash), false, 'malformed keys never match');
  assert.equal(verifyKey(key, 'garbage'), false);
  assert.notEqual(hashKey(key), hashKey(key), 'salted');
  assert.throws(() => hashKey('correct horse battery'), { code: 'key' }, 'a raw password is refused');
});

test('session tokens: valid, tampered, expired, wrong secret', () => {
  const now = Date.now();
  const token = signSession({ uid: 'u1', exp: Math.floor(now / 1000) + 60 }, 'secret');
  assert.equal(verifySession(token, 'secret', now).uid, 'u1');
  assert.equal(verifySession(token, 'other-secret', now), null);
  const [body, mac] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ uid: 'admin', exp: 9e9 })).toString('base64url');
  assert.equal(verifySession(`${forged}.${mac}`, 'secret', now), null);
  assert.equal(verifySession(`${body}.${mac}x`, 'secret', now), null);
  assert.equal(verifySession(token, 'secret', now + 61_000), null, 'expired');
  assert.equal(verifySession('nonsense', 'secret'), null);
});

test('readCookie', () => {
  assert.equal(readCookie('a=1; clock1t_session=abc.def; b=2', 'clock1t_session'), 'abc.def');
  assert.equal(readCookie('a=1', 'clock1t_session'), null);
  assert.equal(readCookie(undefined, 'x'), null);
  assert.equal(readCookie('lang=pt%2DBR', 'lang'), 'pt-BR');
});

// --- Google: sign our own tokens with a local RSA key and serve it as JWKS.
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };

function googleToken(claims, { kid = 'test-key', key = privateKey } = {}) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), key).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

function verifier(overrides = {}) {
  let calls = 0;
  const fetch = async () => {
    calls++;
    return { ok: true, headers: { get: () => 'public, max-age=3600' }, json: async () => ({ keys: [jwk] }) };
  };
  const v = new GoogleVerifier({ clientId: 'my-client.apps.googleusercontent.com', fetch, ...overrides });
  return { v, calls: () => calls };
}

const claims = (extra = {}) => ({
  iss: 'https://accounts.google.com',
  aud: 'my-client.apps.googleusercontent.com',
  sub: '1234567890',
  email: 'ana@example.com',
  email_verified: true,
  name: 'Ana',
  picture: 'https://lh3.googleusercontent.com/a/photo',
  exp: Math.floor(Date.now() / 1000) + 600,
  ...extra,
});

test('Google ID tokens are verified with Google\'s keys', async () => {
  const { v, calls } = verifier();
  const identity = await v.verify(googleToken(claims()));
  assert.deepEqual(identity, {
    sub: '1234567890',
    email: 'ana@example.com',
    name: 'Ana',
    picture: 'https://lh3.googleusercontent.com/a/photo',
  });
  await v.verify(googleToken(claims()));
  assert.equal(calls(), 1, 'keys are cached');
});

test('Google tokens for another app, expired, forged or unverified are refused', async () => {
  const { v } = verifier();
  await assert.rejects(v.verify(googleToken(claims({ aud: 'someone-else' }))), { code: 'google' });
  await assert.rejects(v.verify(googleToken(claims({ iss: 'https://evil.example' }))), { code: 'google' });
  await assert.rejects(v.verify(googleToken(claims({ exp: Math.floor(Date.now() / 1000) - 3600 }))), { code: 'google' });
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await assert.rejects(v.verify(googleToken(claims(), { key: other })), { code: 'google' });
  await assert.rejects(v.verify('not.a.token'), { code: 'google' });
  const unverified = await v.verify(googleToken(claims({ email_verified: false })));
  assert.equal(unverified.email, null, 'unverified emails are never trusted');
  await assert.rejects(new GoogleVerifier({ clientId: '' }).verify('a.b.c'), { code: 'google_disabled' });
});

test('UserStore: sign-up, duplicates, login, Google linking, guidelines, persistence', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock1t-users-'));
  const file = path.join(dir, 'users.json');
  const users = new UserStore({ storage: fileUserStorage(file) });

  const user = users.createWithPassword({ name: '  Ana  ', email: ' Ana@Example.COM ', key: keyFor('longenough') });
  assert.equal(user.email, 'ana@example.com');
  assert.equal(user.name, 'Ana');
  assert.throws(() => users.createWithPassword({ name: 'X', email: 'ana@example.com', key: keyFor('longenough') }), { code: 'exists' });
  assert.throws(() => users.createWithPassword({ name: 'X', email: 'bad', key: keyFor('longenough') }), { code: 'email' });
  assert.throws(() => users.createWithPassword({ name: 'X', email: 'x@y.co', password: 'longenough' }), { code: 'key' });
  assert.throws(() => users.createWithPassword({ name: ' ', email: 'x@y.co', key: keyFor('longenough') }), { code: 'name' });
  const ben = users.createWithPassword({ name: 'Ben', email: 'ben@example.com', key: keyFor('bens-password') });

  assert.equal(users.checkPassword('ANA@example.com', keyFor('longenough'))?.id, user.id);
  assert.equal(users.checkPassword('ana@example.com', keyFor('nope')), null);
  assert.equal(users.checkPassword('nobody@example.com', keyFor('longenough')), null);
  assert.equal(users.checkPassword('ana@example.com', undefined), null);

  // Google sign-in with the same verified email links to the same account…
  const linked = users.upsertGoogle({ sub: 'g-1', email: 'ana@example.com', name: 'A', picture: 'https://lh3.googleusercontent.com/x' });
  assert.equal(linked.id, user.id);
  assert.equal(linked.picture, 'https://lh3.googleusercontent.com/x');
  // …and the unverified password stops working (it may have been set by someone squatting the address).
  assert.equal(users.checkPassword('ana@example.com', keyFor('longenough')), null);
  assert.equal(users.upsertGoogle({ sub: 'g-1', email: 'ana@example.com', name: 'A' }).id, user.id);
  const fresh = users.upsertGoogle({ sub: 'g-2', email: null, name: 'New Person', picture: 'https://evil.example/x.png' });
  assert.notEqual(fresh.id, user.id);
  assert.equal(fresh.picture, null, 'only Google-hosted pictures');
  assert.equal(users.upsertGoogle({ sub: 'g-2', email: null, name: 'Renamed' }).id, fresh.id);

  assert.equal(publicUser(user).guidelinesAccepted, false);
  users.acceptGuidelines(user.id);
  assert.equal(publicUser(user).guidelinesAccepted, true);
  assert.equal(user.guidelinesVersion, GUIDELINES_VERSION);
  assert.equal('passwordHash' in publicUser(ben), false);
  assert.equal(users.list(10).some((u) => 'passwordHash' in u), false);

  users.flush();
  const reloaded = new UserStore({ storage: fileUserStorage(file) });
  assert.equal(reloaded.size, 3);
  assert.equal(reloaded.checkPassword('ben@example.com', keyFor('bens-password'))?.id, ben.id);
  assert.equal(reloaded.upsertGoogle({ sub: 'g-1', email: 'ana@example.com', name: 'A' }).id, user.id);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('UserStore: Facebook accounts and deleting accounts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock1t-users-'));
  const file = path.join(dir, 'users.json');
  const users = new UserStore({ storage: fileUserStorage(file) });
  const ana = users.createWithPassword({ name: 'Ana', email: 'ana@example.com', key: keyFor('longenough') });
  users.upsertGoogle({ sub: 'g-1', email: 'gina@example.com', name: 'Gina' });

  const fiona = users.upsertFacebook({ id: '1029384756', name: ' Fiona  F. ' });
  assert.deepEqual([fiona.name, fiona.email, fiona.provider], ['Fiona F.', null, 'facebook']);
  assert.equal(users.upsertFacebook({ id: '1029384756', name: 'Renamed' }).id, fiona.id, 'same Facebook ID, same account');
  assert.notEqual(users.upsertFacebook({ id: '555', name: '' }).name, '', 'a name even when Facebook sends none');
  assert.throws(() => users.upsertFacebook({ id: 'not-a-number', name: 'X' }), { code: 'facebook' });
  assert.equal(users.list(10).some((u) => 'facebookId' in u || 'googleSub' in u), false, 'the admin list hides provider IDs');

  // Deleting removes the account everywhere: a later sign-in starts a brand-new account.
  assert.equal(users.delete(fiona.id), true);
  assert.equal(users.get(fiona.id), null);
  assert.equal(users.delete(fiona.id), false);
  assert.notEqual(users.upsertFacebook({ id: '1029384756', name: 'Fiona' }).id, fiona.id);
  assert.equal(users.delete(ana.id), true);
  assert.equal(users.findByEmail('ana@example.com'), null);
  assert.equal(users.checkPassword('ana@example.com', keyFor('longenough')), null);

  users.flush();
  const reloaded = new UserStore({ storage: fileUserStorage(file) });
  assert.equal(reloaded.size, 3, 'Gina + the two Facebook accounts');
  assert.equal(reloaded.get(ana.id), null, 'deleted from the file too');
  assert.equal(reloaded.upsertFacebook({ id: '555', name: 'Again' }).name, users.upsertFacebook({ id: '555' }).name);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Facebook login: dialog URL, code exchange with the App Secret, profile with appsecret_proof', async () => {
  const calls = [];
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  let answers = [];
  const fetchStub = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return answers.shift();
  };
  const fb = new FacebookLogin({ appId: '1234', appSecret: 'shh-secret', version: 'v26.0', fetch: fetchStub });
  const redirectUri = 'https://clock1t.example/api/auth/facebook/callback';

  const dialog = new URL(fb.dialogUrl({ redirectUri, state: 'st4te' }));
  assert.equal(`${dialog.origin}${dialog.pathname}`, 'https://www.facebook.com/v26.0/dialog/oauth');
  assert.deepEqual(Object.fromEntries(dialog.searchParams), {
    client_id: '1234', redirect_uri: redirectUri, state: 'st4te', response_type: 'code', scope: 'public_profile',
  });

  answers = [reply(200, { access_token: 'tok-123', token_type: 'bearer' }), reply(200, { id: '998877', name: 'Fiona' })];
  assert.deepEqual(await fb.profile({ code: 'the-code', redirectUri }), { id: '998877', name: 'Fiona' });
  const [exchange, me] = calls;
  assert.equal(exchange.url, 'https://graph.facebook.com/v26.0/oauth/access_token');
  assert.equal(exchange.init.method, 'POST');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(exchange.init.body)), {
    client_id: '1234', client_secret: 'shh-secret', redirect_uri: redirectUri, code: 'the-code',
  });
  const meUrl = new URL(me.url);
  assert.equal(`${meUrl.origin}${meUrl.pathname}`, 'https://graph.facebook.com/v26.0/me');
  assert.equal(meUrl.searchParams.get('fields'), 'id,name');
  assert.equal(meUrl.searchParams.get('access_token'), 'tok-123');
  assert.equal(meUrl.searchParams.get('appsecret_proof'), crypto.createHmac('sha256', 'shh-secret').update('tok-123').digest('hex'));
  assert.doesNotMatch(me.url, /shh-secret/, 'the App Secret itself never goes into a URL');

  answers = [reply(400, { error: { message: 'This authorization code has been used.', code: 100 } })];
  await assert.rejects(fb.profile({ code: 'used', redirectUri }), /authorization code has been used/);
  answers = [reply(200, { access_token: 't' }), reply(200, { id: 'abc' })];
  await assert.rejects(fb.profile({ code: 'x', redirectUri }), /no user id/);
  await assert.rejects(fb.profile({ code: '', redirectUri }), { code: 'facebook' });
  await assert.rejects(new FacebookLogin({ appId: '1234' }).profile({ code: 'x', redirectUri }), { code: 'facebook_disabled' });
  assert.equal(new FacebookLogin({ appId: '1234' }).enabled, false, 'needs the App Secret too');
});

test('normalizeEmail', () => {
  assert.equal(normalizeEmail(' A@B.Co '), 'a@b.co');
  assert.equal(normalizeEmail('no-at-sign'), null);
  assert.equal(normalizeEmail('a@b'), null);
  assert.equal(normalizeEmail(42), null);
});

test('sign-in is only required when some way to sign in is switched on', async () => {
  const { loadConfig } = await import('../server/config.js');
  assert.equal(loadConfig({}).auth.required, true, 'email sign-up is on by default');
  assert.equal(loadConfig({ ALLOW_EMAIL_SIGNUP: 'false' }).auth.required, false, 'no method → anonymous mode');
  assert.equal(loadConfig({ ALLOW_EMAIL_SIGNUP: 'false', GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com' }).auth.required, true);
  assert.equal(loadConfig({ REQUIRE_SIGN_IN: 'false' }).auth.required, false);
  const facebook = loadConfig({ ALLOW_EMAIL_SIGNUP: 'false', FACEBOOK_APP_ID: '1234', FACEBOOK_APP_SECRET: 'shh' }).auth;
  assert.deepEqual([facebook.required, facebook.facebookAppId, facebook.facebookIncomplete], [true, '1234', false]);
  const half = loadConfig({ ALLOW_EMAIL_SIGNUP: 'false', FACEBOOK_APP_ID: '1234' }).auth;
  assert.deepEqual([half.required, half.facebookAppId, half.facebookIncomplete], [false, '', true], 'the App ID alone is not enough');
  assert.equal(loadConfig({}).auth.facebookGraphVersion, 'v26.0');
  assert.equal(loadConfig({ FACEBOOK_GRAPH_VERSION: 'v27.0' }).auth.facebookGraphVersion, 'v27.0');
  assert.equal(loadConfig({ FACEBOOK_GRAPH_VERSION: '../evil' }).auth.facebookGraphVersion, 'v26.0');
});
