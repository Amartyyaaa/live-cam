// Integration tests: real HTTP server + real WebSocket clients (the same
// client code the browser runs, public/js/net.js).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import WebSocket from 'ws';
import { Socket } from '../public/js/net.js';
import { createServer } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { FacebookLogin } from '../server/facebook.js';

// What a browser sends instead of a password (public/js/password.js); any well-formed key does for these tests.
const keyFor = (password) => crypto.createHash('sha256').update(password).digest('base64url');
const PASSWORD = keyFor('password123');

const quiet = { ...console, info() {}, warn() {}, error() {} };
let server;
let base;
const sockets = [];

before(async () => {
  const config = loadConfig({
    INTEREST_WAIT_MS: '300',
    REPORT_THRESHOLD: '1',
    ADMIN_TOKEN: 'admin-secret',
    CONNECTIONS_PER_MINUTE: '1000',
    AUTH_ATTEMPTS_PER_MINUTE: '100000',
  });
  server = createServer(config, { logger: quiet, store: null });
  const { port } = await server.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  for (const s of sockets) s.disconnect();
  await server.close();
});

const JSON_HEADERS = { 'content-type': 'application/json' };

/** Signs up a fresh account (optionally accepting the guidelines); returns its cookie. */
async function account({ url = base, accept = true, name = 'Tester' } = {}) {
  const res = await fetch(`${url}/api/auth/signup`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ name, email: `${crypto.randomUUID()}@example.com`, key: PASSWORD }),
  });
  assert.equal(res.status, 201);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  if (accept) {
    const ok = await fetch(`${url}/api/me/guidelines`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, cookie },
      body: JSON.stringify({ age: true, terms: true }),
    });
    assert.equal(ok.status, 200);
  }
  return cookie;
}

function client({ clientId = crypto.randomUUID(), tz = 'Europe/Berlin', lang = 'en', cookie, url = base, headers = {} } = {}) {
  const extraHeaders = { ...headers, ...(cookie ? { cookie } : {}) };
  const socket = new Socket(`${url.replace(/^http/, 'ws')}/ws`, {
    auth: { clientId, tz, lang },
    reconnection: false,
    createWebSocket: (address) => new WebSocket(address, { headers: extraHeaders }),
  });
  sockets.push(socket);
  socket.clientId = clientId;
  socket.cookie = cookie;
  return socket;
}

const once = (socket, event, ms = 3000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for "${event}"`)), ms);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });

const nothing = (socket, event, ms = 300) =>
  new Promise((resolve, reject) => {
    const handler = (data) => reject(new Error(`unexpected "${event}": ${JSON.stringify(data)}`));
    socket.once(event, handler);
    setTimeout(() => {
      socket.off(event, handler);
      resolve();
    }, ms);
  });

/** A connected, signed-in user who accepted the guidelines (pass cookie: null for a guest). */
async function ready(opts = {}) {
  const cookie = opts.cookie === undefined ? await account({ url: opts.url }) : opts.cookie;
  const socket = client({ ...opts, cookie });
  socket.hello = await once(socket, 'hello');
  return socket;
}

async function pair(mode = 'video', a, b) {
  a ??= await ready();
  b ??= await ready();
  const [ma, mb] = await Promise.all([
    once(a, 'matched'),
    once(b, 'matched'),
    a.emitWithAck('find', { mode, interests: [] }),
    b.emitWithAck('find', { mode, interests: [] }),
  ]);
  return { a, b, ma, mb };
}

describe('accounts', () => {
  test('guests can connect (live count) but must sign in to be matched', async () => {
    const guest = await ready({ cookie: null });
    assert.ok(guest.hello.online >= 1);
    assert.deepEqual(await guest.emitWithAck('find', { mode: 'video' }), { ok: false, error: 'auth_required' });
  });

  test('signed-in users must accept the guidelines first', async () => {
    const cookie = await account({ accept: false });
    const s = await ready({ cookie });
    assert.deepEqual(await s.emitWithAck('find', { mode: 'video' }), { ok: false, error: 'guidelines_required' });
    const me = await (await fetch(`${base}/api/me`, { headers: { cookie } })).json();
    assert.equal(me.user.guidelinesAccepted, false);
    const refused = await fetch(`${base}/api/me/guidelines`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, cookie },
      body: JSON.stringify({ age: true, terms: false }),
    });
    assert.equal(refused.status, 400);
  });

  test('sign in, sign out, wrong password', async () => {
    const email = `${crypto.randomUUID()}@example.com`;
    const signup = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ name: 'Sam', email, key: PASSWORD }),
    });
    assert.match(signup.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
    const bad = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ email, key: keyFor('nope-nope') }) });
    assert.deepEqual([bad.status, (await bad.json()).error], [401, 'invalid']);
    const good = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ email, key: PASSWORD }) });
    assert.equal((await good.json()).user.name, 'Sam');
    const out = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: JSON_HEADERS, body: '{}' });
    assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  });

  test('people can delete their account', async () => {
    const email = `${crypto.randomUUID()}@example.com`;
    const signup = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ name: 'Del', email, key: PASSWORD }),
    });
    const cookie = signup.headers.get('set-cookie').split(';')[0];
    const unconfirmed = await fetch(`${base}/api/me/delete`, { method: 'POST', headers: { ...JSON_HEADERS, cookie }, body: '{}' });
    assert.equal(unconfirmed.status, 400);
    const anonymous = await fetch(`${base}/api/me/delete`, { method: 'POST', headers: JSON_HEADERS, body: '{"confirm":true}' });
    assert.equal(anonymous.status, 401);
    const deleted = await fetch(`${base}/api/me/delete`, { method: 'POST', headers: { ...JSON_HEADERS, cookie }, body: '{"confirm":true}' });
    assert.equal(deleted.status, 200);
    assert.match(deleted.headers.get('set-cookie'), /clock1t_session=; .*Max-Age=0/);
    const me = await (await fetch(`${base}/api/me`, { headers: { cookie } })).json();
    assert.equal(me.user, null, 'the old cookie no longer signs anyone in');
    const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ email, key: PASSWORD }) });
    assert.equal(login.status, 401);
  });

  test('state-changing auth requests from other sites are refused', async () => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, origin: 'https://evil.example' },
      body: JSON.stringify({ email: 'a@b.co', key: PASSWORD }),
    });
    assert.equal(res.status, 403);
    const form = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' });
    assert.equal(form.status, 415);
  });
});

describe('Facebook sign-in', () => {
  let fbServer;
  let fbBase;
  let profile = { id: '424242', name: 'Fiona' };
  const graph = [];
  // Stands in for graph.facebook.com.
  const fetchStub = async (url, init = {}) => {
    graph.push({ url: String(url), init });
    const body = String(url).includes('/oauth/access_token')
      ? new URLSearchParams(init.body).get('code') === 'good-code'
        ? { access_token: 'tok' }
        : { error: { message: 'Invalid verification code format.' } }
      : profile;
    return { ok: !body.error, status: body.error ? 400 : 200, json: async () => body };
  };

  before(async () => {
    const config = loadConfig({
      ALLOW_EMAIL_SIGNUP: 'false',
      FACEBOOK_APP_ID: '1234',
      FACEBOOK_APP_SECRET: 'shh-secret',
      ADMIN_TOKEN: 'admin-secret',
      AUTH_ATTEMPTS_PER_MINUTE: '100000',
    });
    const facebook = new FacebookLogin({ appId: '1234', appSecret: 'shh-secret', fetch: fetchStub });
    fbServer = createServer(config, { logger: quiet, store: null, facebook });
    const { port } = await fbServer.listen(0, '127.0.0.1');
    fbBase = `http://127.0.0.1:${port}`;
  });
  after(() => fbServer.close());

  const get = (path, headers = {}) => fetch(fbBase + path, { headers, redirect: 'manual' });
  /** Starts a login like the button does; returns Facebook's state and the cookie this browser got. */
  async function start(query = '?next=/de&continue=video') {
    const res = await get(`/api/auth/facebook${query}`);
    assert.equal(res.status, 302);
    const dialog = new URL(res.headers.get('location'));
    const cookie = res.headers.get('set-cookie');
    return { dialog, cookie, jar: cookie.split(';')[0], state: dialog.searchParams.get('state') };
  }

  test('the sign-in screen offers Facebook, and sign-in is required', async () => {
    const me = await (await get('/api/me')).json();
    assert.deepEqual([me.facebook, me.email, me.required], [true, false, true]);
    assert.match(await (await get('/')).text(), /"facebook":true/);
  });

  test('the button sends the browser to Facebook with a state that only this browser holds', async () => {
    const { dialog, cookie, state } = await start();
    assert.equal(`${dialog.origin}${dialog.pathname}`, 'https://www.facebook.com/v26.0/dialog/oauth');
    assert.equal(dialog.searchParams.get('client_id'), '1234');
    assert.equal(dialog.searchParams.get('redirect_uri'), `${fbBase}/api/auth/facebook/callback`);
    assert.equal(dialog.searchParams.get('scope'), 'public_profile');
    assert.ok(state.length >= 32);
    assert.match(cookie, new RegExp(`^clock1t_fb=${state}\\.video\\./de; Path=/api/auth/facebook; Max-Age=600; HttpOnly; SameSite=Lax`));
    // Only home pages of this site are valid places to come back to.
    for (const next of ['https://evil.example', '//evil.example', '/de/../x', '/privacy']) {
      const other = await start(`?next=${encodeURIComponent(next)}&continue=nonsense`);
      assert.match(other.cookie, /^clock1t_fb=[\w-]+\.home\.\/;/, next);
    }
  });

  test('coming back with the code signs the person in and returns them to where they were', async () => {
    const { jar, state } = await start();
    const res = await get(`/api/auth/facebook/callback?code=good-code&state=${state}`, { cookie: jar });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/de?continue=video');
    const cookies = res.headers.getSetCookie();
    assert.ok(cookies.some((c) => c.startsWith('clock1t_fb=;') && /Max-Age=0/.test(c)), 'the state cookie is cleared');
    const session = cookies.find((c) => c.startsWith('clock1t_session=')).split(';')[0];
    const me = await (await get('/api/me', { cookie: session })).json();
    assert.deepEqual([me.user.name, me.user.email, me.user.provider], ['Fiona', null, 'facebook']);
    assert.equal(graph.at(-1).url.includes('appsecret_proof='), true);

    // The same Facebook account signs into the same account next time.
    const again = await start('?next=/&continue=home');
    const second = await get(`/api/auth/facebook/callback?code=good-code&state=${again.state}`, { cookie: again.jar });
    assert.equal(second.headers.get('location'), '/?continue=home');
    const session2 = second.headers.getSetCookie().find((c) => c.startsWith('clock1t_session=')).split(';')[0];
    assert.equal((await (await get('/api/me', { cookie: session2 })).json()).user.id, me.user.id);
  });

  test('forged, replayed or cancelled logins never sign anyone in', async () => {
    const { jar, state } = await start();
    const outcomes = [
      [`/api/auth/facebook/callback?code=good-code&state=${state}`, {}, 'facebook'], // no cookie: another browser
      [`/api/auth/facebook/callback?code=good-code&state=someone-elses-state`, { cookie: jar }, 'facebook'],
      [`/api/auth/facebook/callback?code=bad-code&state=${state}`, { cookie: jar }, 'facebook'], // Facebook refuses the code
      [`/api/auth/facebook/callback?error=access_denied&error_reason=user_denied&state=${state}`, { cookie: jar }, 'cancelled'],
    ];
    for (const [path, headers, error] of outcomes) {
      const res = await get(path, headers);
      assert.equal(res.status, 302, path);
      assert.equal(res.headers.get('location'), `/${headers.cookie ? 'de' : ''}?continue=${headers.cookie ? 'video' : 'home'}&auth_error=${error}`, path);
      assert.equal(res.headers.getSetCookie().some((c) => c.startsWith('clock1t_session=')), false, path);
    }
  });

  test('banned Facebook accounts are told so instead of being signed in', async () => {
    profile = { id: '666', name: 'Troll' };
    const first = await start();
    const res = await get(`/api/auth/facebook/callback?code=good-code&state=${first.state}`, { cookie: first.jar });
    const session = res.headers.getSetCookie().find((c) => c.startsWith('clock1t_session=')).split(';')[0];
    const { user } = await (await get('/api/me', { cookie: session })).json();
    const ban = await fetch(`${fbBase}/api/admin/bans`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ key: `u:${user.id}`, hours: 1 }),
    });
    assert.equal(ban.status, 200);
    const again = await start();
    const refused = await get(`/api/auth/facebook/callback?code=good-code&state=${again.state}`, { cookie: again.jar });
    assert.match(refused.headers.get('location'), /^\/de\?continue=video&auth_error=banned&until=\d+$/);
    assert.equal(refused.headers.getSetCookie().some((c) => c.startsWith('clock1t_session=')), false);
    // …and a banned account can't be deleted to get around the ban.
    const del = await fetch(`${fbBase}/api/me/delete`, { method: 'POST', headers: { ...JSON_HEADERS, cookie: session }, body: '{"confirm":true}' });
    assert.equal(del.status, 403);
    profile = { id: '424242', name: 'Fiona' };
  });

  test('without a Facebook app the button route just goes back', async () => {
    const res = await fetch(`${base}/api/auth/facebook?next=/es&continue=text`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/es?continue=text&auth_error=facebook');
    assert.equal((await (await fetch(`${base}/api/me`)).json()).facebook, false);
  });
});

describe('realtime', () => {
  test('hello carries ICE servers, country and the online count', async () => {
    const s = await ready({ tz: 'Asia/Tokyo' });
    assert.ok(Array.isArray(s.hello.iceServers) && s.hello.iceServers.length > 0);
    assert.equal(s.hello.country, 'JP');
    assert.ok(s.hello.online >= 1);
    assert.equal(s.hello.iceTransportPolicy, 'all');
  });

  test('two people are matched with complementary roles and see each other\'s country', async () => {
    const a = await ready({ tz: 'America/Mexico_City' });
    const b = await ready({ tz: 'Africa/Nairobi' });
    const { ma, mb } = await pair('video', a, b);
    assert.equal(ma.pairId, mb.pairId);
    assert.notEqual(ma.initiator, mb.initiator);
    assert.equal(ma.partner.country, 'KE');
    assert.equal(mb.partner.country, 'MX');
  });

  test('signals are relayed only within the current pair', async () => {
    const { a, b, ma } = await pair();
    const description = { type: 'offer', sdp: 'v=0\r\n' };
    const got = once(b, 'signal');
    a.emit('signal', { pairId: ma.pairId, kind: 'sdp', description });
    assert.deepEqual(await got, { pairId: ma.pairId, kind: 'sdp', description });

    const silence = nothing(b, 'signal');
    a.emit('signal', { pairId: 'someone-else', kind: 'sdp', description });
    a.emit('signal', { pairId: ma.pairId, kind: 'hack', payload: 1 });
    await silence;
  });

  test('messages are cleaned, relayed and acknowledged; links are refused', async () => {
    const { a, b, ma } = await pair('text');
    const got = once(b, 'message');
    const ack = await a.emitWithAck('message', { pairId: ma.pairId, text: '  hola\u0000 ' });
    assert.deepEqual([ack.ok, ack.text], [true, 'hola']);
    assert.equal((await got).text, 'hola');

    const silence = nothing(b, 'message');
    const refused = await a.emitWithAck('message', { pairId: ma.pairId, text: 'free stuff at spam.xyz' });
    assert.deepEqual(refused, { ok: false, error: 'links_blocked' });
    assert.deepEqual(await a.emitWithAck('message', { pairId: 'nope', text: 'hi' }), { ok: false, error: 'not_paired' });
    await silence;
  });

  test('typing indicators are relayed', async () => {
    const { a, b, ma } = await pair('text');
    const got = once(b, 'typing');
    a.emit('typing', { pairId: ma.pairId, on: true });
    assert.deepEqual(await got, { pairId: ma.pairId, on: true });
  });

  test('"find" while chatting skips: the partner is told, and they are not re-matched', async () => {
    const { a, b, ma } = await pair('text');
    const left = once(b, 'partner_left');
    await a.emitWithAck('find', { mode: 'text', interests: [] });
    assert.deepEqual(await left, { pairId: ma.pairId, reason: 'skipped' });
    const silence = Promise.all([nothing(a, 'matched', 600), nothing(b, 'matched', 600)]);
    await b.emitWithAck('find', { mode: 'text', interests: [] });
    await silence;
    a.emit('stop');
    b.emit('stop');
  });

  test('closing the tab notifies the partner', async () => {
    const { a, b, ma } = await pair();
    const left = once(b, 'partner_left');
    a.disconnect();
    assert.deepEqual(await left, { pairId: ma.pairId, reason: 'disconnected' });
  });

  test('a report ends the chat, bans the offender and blocks reconnection', async () => {
    const { a, b, ma } = await pair('text');
    const banned = once(b, 'banned');
    const ack = await a.emitWithAck('report', { pairId: ma.pairId, reason: 'harassment' });
    assert.deepEqual(ack, { ok: true });
    assert.ok((await banned).until > Date.now());

    const again = client({ clientId: b.clientId });
    const err = await once(again, 'connect_error');
    assert.equal(err.data.code, 'banned');

    // A new browser doesn't help: the account itself is banned…
    const newDevice = client({ cookie: b.cookie });
    assert.equal((await once(newDevice, 'connect_error')).data.code, 'banned');
    // …and so is signing in again.
    const me = await (await fetch(`${base}/api/me`, { headers: { cookie: b.cookie } })).json();
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: me.user.email, key: PASSWORD }),
    });
    assert.deepEqual([login.status, (await login.json()).error], [403, 'banned']);

    // The reporter shares the test machine's IP and must NOT be affected.
    assert.equal(a.connected, true);
    const fresh = await ready();
    assert.ok(fresh.connected);

    const [report] = server.moderation.listReports(1);
    assert.equal(report.reason, 'harassment');
  });

  test('the last partner can still be reported right after they skip', async () => {
    const { a, b, ma } = await pair('text');
    await b.emitWithAck('message', { pairId: ma.pairId, text: 'something rude' });
    await a.emitWithAck('find', { mode: 'text', interests: [] }); // a skips first
    const ack = await a.emitWithAck('report', { pairId: ma.pairId, reason: 'spam' });
    assert.deepEqual(ack, { ok: true });
    const [report] = server.moderation.listReports(1);
    assert.equal(report.transcript.at(-1).text, 'something rude');
    assert.equal(report.transcript.at(-1).from, 'reported');
    a.emit('stop');
  });

  test('garbage input is ignored without crashing the server', async () => {
    const s = await ready();
    for (const event of ['find', 'signal', 'message', 'typing', 'report', 'stop']) {
      s.emit(event, null);
      s.emit(event, 'x'.repeat(1000));
      s.emit(event, { pairId: { $ne: 1 }, mode: ['video'], interests: 'music', text: {} });
    }
    assert.deepEqual(await s.emitWithAck('find', { mode: 'audio' }), { ok: false, error: 'invalid' });
    assert.deepEqual(await s.emitWithAck('report', { reason: 'because' }), { ok: false, error: 'invalid' });
    const res = await fetch(`${base}/healthz`);
    assert.equal(res.status, 200);
  });

  test('CLIENT_IP_HEADER: the CDN-provided IP is used for bans', async () => {
    const config = loadConfig({ CLIENT_IP_HEADER: 'cf-connecting-ip', REPORT_THRESHOLD: '1' });
    const cdn = createServer(config, { logger: quiet, store: null });
    const { port } = await cdn.listen(0, '127.0.0.1');
    const url = `http://127.0.0.1:${port}`;
    const make = (ip, cookie) => client({ url, cookie, headers: { 'cf-connecting-ip': ip } });
    try {
      const [cookieA, cookieB] = await Promise.all([account({ url }), account({ url })]);
      const a = make('198.51.100.1', cookieA);
      const b = make('198.51.100.2', cookieB);
      await Promise.all([once(a, 'hello'), once(b, 'hello')]);
      const [ma] = await Promise.all([once(a, 'matched'), once(b, 'matched'), a.emitWithAck('find', { mode: 'text' }), b.emitWithAck('find', { mode: 'text' })]);
      await a.emitWithAck('report', { pairId: ma.pairId, reason: 'spam' });
      // b's IP (198.51.100.2) is banned for new browsers; a's IP is not.
      const sameIp = make('198.51.100.2');
      assert.equal((await once(sameIp, 'connect_error')).data.code, 'banned');
      const other = make('198.51.100.3');
      await once(other, 'hello');
      for (const s of [a, b, sameIp, other]) s.disconnect();
    } finally {
      await cdn.close();
    }
  });

  test('rapid skipping is rate limited', async () => {
    const s = await ready();
    const results = [];
    for (let i = 0; i < 15; i++) results.push(await s.emitWithAck('find', { mode: 'video', interests: [] }));
    assert.ok(results.some((r) => r.error === 'rate_limited'));
    s.emit('stop');
  });
});

describe('http', () => {
  test('pages are server-rendered per language with hreflang alternates', async () => {
    const res = await fetch(`${base}/es`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<html lang="es" dir="ltr"[ >]/);
    assert.match(html, /Saluda al <em>mundo<\/em>/);
    assert.match(html, /hreflang="ar" href="[^"]+\/ar"/);
    assert.match(html, /hreflang="x-default"/);
    const ar = await (await fetch(`${base}/ar`)).text();
    assert.match(ar, /<html lang="ar" dir="rtl"[ >]/);
  });

  test('"How it works" follows the sign-in setting', async () => {
    const steps = (html) => [...html.matchAll(/<li class="step step-(\w+)">/g)].map((m) => m[1]);
    assert.deepEqual(steps(await (await fetch(`${base}/`)).text()), ['signin', 'rules', 'start']);
    const open = createServer(loadConfig({ REQUIRE_SIGN_IN: 'false' }), { logger: quiet, store: null });
    const { port } = await open.listen(0, '127.0.0.1');
    try {
      const html = await (await fetch(`http://127.0.0.1:${port}/de`)).text();
      assert.deepEqual(steps(html), ['rules', 'start', 'meet'], 'no sign-in step when nobody signs in');
      assert.match(html, /Triff jemand Neues/);
    } finally {
      await open.close();
    }
  });

  test('"/" redirects to the browser language unless a language was chosen', async () => {
    const redirect = await fetch(`${base}/`, { headers: { 'accept-language': 'pt-BR,pt;q=0.9' }, redirect: 'manual' });
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get('location'), '/pt');
    const back = await fetch(`${base}/?continue=video`, { headers: { 'accept-language': 'pt-BR' }, redirect: 'manual' });
    assert.equal(back.headers.get('location'), '/pt?continue=video', 'a sign-in coming back keeps its next step');
    const chosen = await fetch(`${base}/`, { headers: { 'accept-language': 'pt-BR', cookie: 'lang=en' }, redirect: 'manual' });
    assert.equal(chosen.status, 200);
    const english = await fetch(`${base}/`, { headers: { 'accept-language': 'en-GB' }, redirect: 'manual' });
    assert.equal(english.status, 200);
  });

  test('security headers protect the camera page', async () => {
    const res = await fetch(`${base}/`);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /script-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('permissions-policy'), /camera=\(self\)/);
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  test('icons and images are versioned, so an update is never hidden by the browser cache', async () => {
    const html = await (await fetch(`${base}/`)).text();
    const version = /\/icons\.svg\?v=(\w+)#i-/.exec(html)?.[1];
    assert.ok(version, 'icon references carry a content version');
    assert.doesNotMatch(html, /"\/icons\.svg#|src="\/img\/[^"?]+"/, 'no unversioned icon or image URLs');
    assert.match(html, new RegExp(`/img/people/1\\.webp\\?v=${version}"`));
    assert.match(html, new RegExp(`"icons":"/icons\\.svg\\?v=${version}"`), 'scripts get the same sprite URL');
    const pinned = await fetch(`${base}/icons.svg?v=${version}`);
    assert.equal(pinned.status, 200);
    assert.match(pinned.headers.get('cache-control'), /immutable/);
    assert.match((await fetch(`${base}/icons.svg`)).headers.get('cache-control'), /max-age=0, must-revalidate/);
  });

  test('Google sign-in widens the CSP only for Google\'s button', async () => {
    const google = createServer(loadConfig({ GOOGLE_CLIENT_ID: 'test.apps.googleusercontent.com' }), { logger: quiet, store: null });
    const { port } = await google.listen(0, '127.0.0.1');
    try {
      const csp = (await fetch(`http://127.0.0.1:${port}/`)).headers.get('content-security-policy');
      assert.match(csp, /script-src 'self' https:\/\/accounts\.google\.com\/gsi\/client;/);
      assert.match(csp, /style-src 'self' 'unsafe-inline' https:\/\/accounts\.google\.com\/gsi\/style;/);
      assert.match(csp, /frame-src https:\/\/accounts\.google\.com\/gsi\/;/);
      assert.doesNotMatch(csp.split('; ').find((d) => d.startsWith('script-src')), /unsafe/);
    } finally {
      await google.close();
    }
  });

  test('legal pages, manifest, sitemap and 404', async () => {
    for (const path of ['/terms', '/privacy', '/guidelines']) {
      assert.equal((await fetch(base + path)).status, 200, path);
    }
    const manifest = await (await fetch(`${base}/manifest.webmanifest?lang=hi`)).json();
    assert.equal(manifest.lang, 'hi');
    assert.equal(manifest.start_url, '/hi');
    const sitemap = await (await fetch(`${base}/sitemap.xml`)).text();
    assert.match(sitemap, /<loc>[^<]+\/ja<\/loc>/);
    assert.equal((await fetch(`${base}/does-not-exist`)).status, 404);
  });

  test('admin API requires the token', async () => {
    assert.equal((await fetch(`${base}/api/admin/reports`)).status, 401);
    assert.equal((await fetch(`${base}/api/admin/reports`, { headers: { authorization: 'Bearer wrong' } })).status, 401);
    const auth = { authorization: 'Bearer admin-secret', 'content-type': 'application/json' };
    const reports = await (await fetch(`${base}/api/admin/reports`, { headers: auth })).json();
    assert.ok(Array.isArray(reports.reports));

    const victim = await ready();
    const kicked = once(victim, 'banned');
    const res = await fetch(`${base}/api/admin/bans`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ key: `c:${victim.clientId}`, hours: 2, reason: 'test' }),
    });
    assert.equal(res.status, 200);
    await kicked;
    const bans = await (await fetch(`${base}/api/admin/bans`, { headers: auth })).json();
    assert.ok(bans.bans.some((b) => b.key === `c:${victim.clientId}` && b.source === 'admin'));
    const removed = await (await fetch(`${base}/api/admin/bans/c:${victim.clientId}`, { method: 'DELETE', headers: auth })).json();
    assert.equal(removed.ok, true);
  });
});
