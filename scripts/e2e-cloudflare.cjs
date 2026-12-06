#!/usr/bin/env node
// End-to-end test of the Cloudflare version: starts `wrangler dev` (the real
// Workers runtime, locally) and drives real Chromium browsers with fake
// cameras through it — guidelines, lobby, matching, WebRTC video, chat,
// reporting with a ban that survives a reload, text mode.
//
//   npm run test:cloudflare        (downloads wrangler with npx the first time)
// Runs in anonymous mode (no GOOGLE_CLIENT_ID or Facebook app), since those need Google's and Facebook's servers.

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8799);
const BASE = `http://127.0.0.1:${PORT}`;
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

async function startWrangler() {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'clock1t-cf-'));
  const [cmd, ...pre] = process.env.WRANGLER ? [process.env.WRANGLER] : ['npx', '--yes', 'wrangler@4'];
  const args = [...pre, 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', state,
    '--var', 'REPORT_THRESHOLD:1', '--var', 'INTEREST_WAIT_MS:1500', '--var', 'REMATCH_AFTER_MS:3000',
    '--var', 'CONTACT_EMAIL:support@clock1t.example',
    // Anonymous mode even when wrangler.jsonc has the live site's sign-in IDs.
    '--var', 'GOOGLE_CLIENT_ID:', '--var', 'FACEBOOK_APP_ID:'];
  const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) return child;
    } catch {
      /* not up yet */
    }
    if (child.exitCode !== null) break;
  }
  child.kill();
  throw new Error(`wrangler dev did not start:\n${log.slice(-3000)}`);
}

async function main() {
  console.log(`Cloudflare E2E: starting wrangler dev on ${BASE}…`);
  const wrangler = await startWrangler();
  const browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  const problems = [];

  async function user(name, { timezoneId = 'Europe/Berlin', locale = 'en-US' } = {}) {
    const context = await browser.newContext({ timezoneId, locale, viewport: { width: 1280, height: 800 } });
    await context.grantPermissions(['camera', 'microphone']);
    const page = await context.newPage();
    page.on('pageerror', (err) => problems.push(`${name}: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') problems.push(`${name}: console: ${msg.text()}`);
    });
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__app?.socket?.connected === true, null, { timeout: STEP_TIMEOUT });
    return page;
  }
  const visible = (page, view) => page.waitForSelector(`#view-${view}:not([hidden])`, { timeout: STEP_TIMEOUT });
  const chatState = (page) => page.evaluate(() => window.__app.chat.state);
  const waitState = (page, value) =>
    page.waitForFunction((v) => document.getElementById('chat-layout').dataset.state === v, value, { timeout: STEP_TIMEOUT });
  /** Landing → Start → guidelines (anonymous mode) → lobby. */
  async function enterLobby(page, mode = 'video') {
    await page.click(`#intro [data-start="${mode}"]`);
    await page.waitForSelector('#dlg-guidelines[open]', { timeout: STEP_TIMEOUT });
    await page.check('#guide-form [name=age]');
    await page.check('#guide-form [name=terms]');
    await page.click('#guide-form button[value="agree"]');
    await visible(page, 'lobby');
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

    await step('no JavaScript errors in any browser', async () => {
      assert.deepEqual(problems, []);
    });
    console.log(`\n${passed} checks passed`);
  } finally {
    await browser.close();
    wrangler.kill();
  }
}

main().catch(() => {
  console.error(`\nCloudflare E2E FAILED after ${passed} passing checks`);
  process.exit(1);
});
