#!/usr/bin/env node
// End-to-end test of the Cloudflare version: starts `wrangler dev` (the real
// Workers runtime, locally) and drives real Chromium browsers with fake
// cameras through it — guidelines, lobby, matching, WebRTC video, chat,
// reporting with a ban that survives a reload, text mode — then, on a second
// `wrangler dev`, email + password accounts: sign up, sign out, sign back in.
//
//   npm run test:cloudflare        (downloads wrangler with npx the first time)
// Google and Facebook stay off (they need Google's and Facebook's servers): the first run is anonymous mode.

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8799);
const BASE = `http://127.0.0.1:${PORT}`;
const EMAIL_BASE = `http://127.0.0.1:${PORT + 1}`; // the second run, with email sign-up on
const STEP_TIMEOUT = 20_000;
let passed = 0;

async function step(name, fn) {
  const started = Date.now();
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name} (${Date.now() - started} ms)`);
  } catch (err) {
    console.error(`  ✗ ${name}\n    ${err.stack || err}`);
    throw err;
  }
}

/** Starts `wrangler dev` with a fresh, empty database on `base`'s port; `vars` are extra NAME:value settings. */
async function startWrangler(base, vars = []) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'clock1t-cf-'));
  const [cmd, ...pre] = process.env.WRANGLER ? [process.env.WRANGLER] : ['npx', '--yes', 'wrangler@4'];
  const args = [...pre, 'dev', '--port', new URL(base).port, '--ip', '127.0.0.1', '--persist-to', state,
    '--var', 'REPORT_THRESHOLD:1', '--var', 'INTEREST_WAIT_MS:1500', '--var', 'REMATCH_AFTER_MS:3000',
    '--var', 'CONTACT_EMAIL:support@clock1t.example',
    // No Google or Facebook, even though wrangler.jsonc has the live site's IDs.
    '--var', 'GOOGLE_CLIENT_ID:', '--var', 'FACEBOOK_APP_ID:',
    ...vars.flatMap((v) => ['--var', v])];
  const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      if ((await fetch(`${base}/healthz`)).ok) return child;
    } catch {
      /* not up yet */
    }
    if (child.exitCode !== null) break;
  }
  child.kill();
  throw new Error(`wrangler dev did not start:\n${log.slice(-3000)}`);
}

/** Stops a `wrangler dev` and waits for it to exit (up to 10 s). */
async function stopWrangler(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
}

async function main() {
  console.log(`Cloudflare E2E: starting wrangler dev on ${BASE} (anonymous mode)…`);
  const servers = [await startWrangler(BASE, ['ALLOW_EMAIL_SIGNUP:false'])];
  const browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  const problems = [];
  const contexts = [];

  async function user(name, { timezoneId = 'Europe/Berlin', locale = 'en-US', base = BASE } = {}) {
    const context = await browser.newContext({ timezoneId, locale, viewport: { width: 1280, height: 800 } });
    contexts.push(context);
    await context.grantPermissions(['camera', 'microphone']);
    const page = await context.newPage();
    page.on('pageerror', (err) => problems.push(`${name}: ${err.message}`));
    page.on('console', (msg) => {
      // The browser logs every 4xx response; a wrong password (401) is expected here.
      const expected = /Failed to load resource: the server responded with a status of 401/.test(msg.text());
      if (msg.type() === 'error' && !expected) problems.push(`${name}: console: ${msg.text()}`);
    });
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__app?.socket?.connected === true, null, { timeout: STEP_TIMEOUT });
    return page;
  }
  const visible = (page, view) => page.waitForSelector(`#view-${view}:not([hidden])`, { timeout: STEP_TIMEOUT });
  const chatState = (page) => page.evaluate(() => window.__app.chat.state);
  const waitState = (page, value) =>
    page.waitForFunction((v) => document.getElementById('chat-layout').dataset.state === v, value, { timeout: STEP_TIMEOUT });
  async function acceptGuidelines(page) {
    await page.waitForSelector('#dlg-guidelines[open]', { timeout: STEP_TIMEOUT });
    await page.check('#guide-form [name=age]');
    await page.check('#guide-form [name=terms]');
    await page.click('#guide-form button[value="agree"]');
    await visible(page, 'lobby');
  }
  /** Landing → Start → guidelines (anonymous mode) → lobby. */
  async function enterLobby(page, mode = 'video') {
    await page.click(`#intro [data-start="${mode}"]`);
    await acceptGuidelines(page);
  }
  async function start(page, interests = []) {
    for (const tag of interests) await page.click(`#suggestions .chip-suggest[data-interest="${tag}"]`);
    await page.click('#lobby-start');
    await visible(page, 'chat');
  }
  const lastTheirMessage = (page) => page.locator('#messages .msg-them .msg-bubble').last().textContent({ timeout: STEP_TIMEOUT });

  try {
    const alice = await user('alice', { timezoneId: 'Asia/Kolkata' });
    const bob = await user('bob', { timezoneId: 'America/Sao_Paulo' });

    await step('pages render on Cloudflare: intro, live counter, languages, legal pages', async () => {
      await alice.waitForSelector('#intro.is-formed', { timeout: STEP_TIMEOUT });
      await alice.waitForSelector('[data-online-pill]:not([hidden])', { timeout: STEP_TIMEOUT });
      for (const p of ['/es', '/ar', '/terms', '/privacy', '/guidelines', '/sitemap.xml', '/manifest.webmanifest']) {
        assert.equal((await fetch(BASE + p)).status, 200, p);
      }
      assert.equal((await fetch(`${BASE}/does-not-exist`)).status, 404);
      const me = await (await fetch(`${BASE}/api/me`)).json();
      assert.deepEqual([me.required, me.email, me.google, me.facebook], [false, false, null, false], 'anonymous mode until Google or Facebook is set up');
      const facebook = await fetch(`${BASE}/api/auth/facebook?next=/es&continue=text`, { redirect: 'manual' });
      assert.deepEqual([facebook.status, facebook.headers.get('location')], [302, '/es?continue=text&auth_error=facebook'],
        'redirects from the Durable Object reach the browser');
      const home = await (await fetch(`${BASE}/`)).text();
      const steps = [...home.matchAll(/<li class="step step-(\w+)">/g)].map((m) => m[1]);
      assert.deepEqual(steps, ['rules', 'start', 'meet'], '"How it works" has no sign-in step in anonymous mode');
    });

    await step('Start shows the 18+ guidelines, then the lobby with a camera preview', async () => {
      await enterLobby(alice);
      await alice.waitForSelector('#lobby-card[data-media="ready"]', { timeout: STEP_TIMEOUT });
      assert.equal(await chatState(alice), 'idle', 'nobody is matched before pressing Start');
    });

    await step('two strangers are matched through the Durable Object', async () => {
      await start(alice, ['music']);
      await waitState(alice, 'searching');
      await enterLobby(bob);
      await start(bob, ['music']);
      await Promise.all([waitState(alice, 'connected'), waitState(bob, 'connected')]);
      assert.match(await alice.textContent('#messages'), /You both like Music/);
    });

    await step('peer-to-peer video flows both ways', async () => {
      const hasVideo = () => document.getElementById('remote-video').videoWidth > 0 && document.getElementById('remote-video').currentTime > 0;
      await alice.waitForFunction(hasVideo, null, { timeout: STEP_TIMEOUT });
      await bob.waitForFunction(hasVideo, null, { timeout: STEP_TIMEOUT });
    });

    await step('chat messages are relayed; links are blocked', async () => {
      await alice.fill('#message-input', 'Namaste from Cloudflare');
      await alice.press('#message-input', 'Enter');
      assert.equal(await lastTheirMessage(bob), 'Namaste from Cloudflare');
      await bob.fill('#message-input', 'visit t.me/spam');
      await bob.press('#message-input', 'Enter');
      await bob.waitForSelector('#messages .msg-me.is-failed', { timeout: STEP_TIMEOUT });
    });

    await step('after Next, with nobody else around, the same two meet again after a short wait', async () => {
      await alice.keyboard.press('Escape'); // skip
      await Promise.all([waitState(alice, 'searching'), waitState(bob, 'searching')]);
      await alice.waitForTimeout(1000);
      assert.equal(await chatState(alice), 'searching', 'not straight back together');
      await Promise.all([waitState(alice, 'connected'), waitState(bob, 'connected')]); // REMATCH_AFTER_MS = 3 s here
    });

    await step('reporting bans the reported browser, and the ban survives a reload', async () => {
      await alice.click('#report-btn');
      await alice.waitForSelector('#dlg-report[open]');
      await alice.check('input[name="reason"][value="spam"]');
      await alice.click('#dlg-report button[value="submit"]');
      await bob.waitForSelector('#dlg-banned[open]', { timeout: STEP_TIMEOUT });
      await bob.reload({ waitUntil: 'domcontentloaded' });
      await bob.waitForSelector('#dlg-banned[open]', { timeout: STEP_TIMEOUT });
    });

    await step('text-only mode works without a camera', async () => {
      const carol = await user('carol', { timezoneId: 'Asia/Tokyo' });
      const dan = await user('dan', { timezoneId: 'Europe/Paris' });
      for (const page of [carol, dan]) {
        await enterLobby(page, 'text');
        await start(page);
      }
      await Promise.all([waitState(carol, 'connected'), waitState(dan, 'connected')]);
      assert.equal(await carol.evaluate(() => window.__app.camera.live), false);
      await dan.fill('#message-input', 'Bonjour !');
      await dan.press('#message-input', 'Enter');
      assert.equal(await lastTheirMessage(carol), 'Bonjour !');
    });

    await step('Stop returns to the lobby; the back button releases the camera', async () => {
      await alice.click('#stop-btn');
      await visible(alice, 'lobby');
      await alice.goBack();
      await visible(alice, 'home');
      assert.equal(await alice.evaluate(() => window.__app.camera.live), false);
    });

    console.log(`\nStarting a second wrangler dev on ${EMAIL_BASE}, with email sign-up on…`);
    for (const context of contexts.splice(0)) await context.close(); // before their server goes away
    await stopWrangler(servers[0]);
    servers.push(await startWrangler(EMAIL_BASE, ['ALLOW_EMAIL_SIGNUP:true']));
    const erin = await user('erin', { timezoneId: 'Africa/Lagos', base: EMAIL_BASE });
    const ERIN = { email: 'erin@example.com', password: 'Erin-password-123' };
    const sent = []; // what the browser sends to sign up and sign in
    erin.on('request', (req) => {
      if (/\/api\/auth\/(signup|login)$/.test(req.url())) sent.push(req.postData() || '');
    });

    await step('email sign-up: the form is right there, makes the account, then the guidelines and the lobby', async () => {
      const me = await (await fetch(`${EMAIL_BASE}/api/me`)).json();
      assert.deepEqual([me.required, me.email, me.google, me.facebook], [true, true, null, false], 'sign-in required, by email');
      await erin.click('#intro [data-start="text"]');
      await visible(erin, 'auth');
      assert.equal(await erin.isVisible('#email-auth'), true, 'with email the only way in, its form shows straight away');
      assert.equal(await erin.isVisible('#auth-more'), false);
      await erin.click('#email-auth [data-tab="signup"]');
      await erin.fill('#auth-form [name=name]', 'Erin');
      await erin.fill('#auth-form [name=email]', ERIN.email);
      await erin.fill('#auth-form [name=password]', ERIN.password);
      await erin.click('#auth-form .auth-submit');
      await acceptGuidelines(erin);
      assert.equal(await erin.evaluate(() => window.__app.camera.live), false, 'text mode: no camera');
    });

    await step('signing back in: a wrong password is refused, the right one goes straight to the lobby', async () => {
      await erin.click('#view-lobby [data-account] .avatar-btn');
      await erin.click('#view-lobby [data-account] [data-signout]');
      await visible(erin, 'home');
      await erin.click('#intro [data-start="text"]');
      await visible(erin, 'auth');
      await erin.click('#email-auth [data-tab="signin"]');
      await erin.fill('#auth-form [name=email]', ERIN.email);
      await erin.fill('#auth-form [name=password]', 'not-erins-password');
      await erin.click('#auth-form .auth-submit');
      await erin.waitForSelector('#auth-error:not([hidden])', { timeout: STEP_TIMEOUT });
      assert.match(await erin.textContent('#auth-error'), /Wrong email or password/);
      await erin.fill('#auth-form [name=password]', ERIN.password);
      await erin.click('#auth-form .auth-submit');
      await visible(erin, 'lobby');
      assert.equal(await erin.isVisible('#dlg-guidelines'), false, 'the guidelines were accepted once, on the account');
    });

    await step('passwords never leave the browser: only the stretched key is sent', async () => {
      assert.equal(sent.length, 3, 'sign-up, wrong password, right password');
      for (const body of sent) {
        assert.ok(!body.includes('password'), body);
        assert.match(JSON.parse(body).key, /^[A-Za-z0-9_-]{43}$/);
      }
      const [signup, wrong, right] = sent.map((body) => JSON.parse(body).key);
      assert.equal(signup, right, 'the same email + password always gives the same key');
      assert.notEqual(wrong, right);
    });

    await step('no JavaScript errors in any browser', async () => {
      assert.deepEqual(problems, []);
    });
    console.log(`\n${passed} checks passed`);
  } finally {
    await browser.close();
    await Promise.all(servers.map(stopWrangler));
  }
}

main().catch(() => {
  console.error(`\nCloudflare E2E FAILED after ${passed} passing checks`);
  process.exit(1);
});
