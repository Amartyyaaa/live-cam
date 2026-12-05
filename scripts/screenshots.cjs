#!/usr/bin/env node
// Captures the UI screenshots in docs/screenshots/.
//
// Real browsers, real server, real WebRTC — only the cameras are fake: each
// browser's camera shows a licensed stock portrait (assets/photos) on a
// <canvas>, so the screenshots show what a conversation looks like.
//
//   npm run screenshots

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'screenshots');

// Real portraits (assets/photos, Pexels License) stand in for each person's camera.
const PHOTOS = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'photos', 'photos.json'), 'utf8')).photos;
const PEOPLE = { hanna: 'hanna', lucas: 'lucas', aiko: 'band2' };
const photoOf = (name) => {
  const { file, face } = PHOTOS[name];
  return { src: `data:image/jpeg;base64,${fs.readFileSync(path.join(ROOT, 'assets', 'photos', file)).toString('base64')}`, face };
};

// Runs inside the page before any app code: replaces the camera with a canvas showing the photo,
// framed like a webcam (head and shoulders) and gently moving so it looks like live video.
function fakeCamera({ person, cameras }) {
  const img = new Image();
  img.src = person.src;
  const draw = (ctx, w, h, t) => {
    if (!img.complete || !img.naturalWidth) {
      ctx.fillStyle = '#1d1426';
      ctx.fillRect(0, 0, w, h);
      return;
    }
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const [fx, fy, fh] = person.face;
    let ch = Math.min(ih, (fh * ih) / 0.42);
    let cw = (ch * w) / h;
    if (cw > iw) {
      cw = iw;
      ch = (cw * h) / w;
    }
    const zoom = 1.02 + Math.sin(t * 0.8) * 0.012; // a little breathing motion
    const zw = cw / zoom;
    const zh = ch / zoom;
    const sx = Math.max(0, Math.min(iw - zw, fx * iw - zw / 2 + Math.sin(t * 0.5) * 4));
    const sy = Math.max(0, Math.min(ih - zh, fy * ih - zh * 0.42));
    ctx.drawImage(img, sx, sy, zw, zh, 0, 0, w, h);
  };

  const makeStream = () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 480 });
    const ctx = canvas.getContext('2d');
    const t0 = performance.now();
    setInterval(() => draw(ctx, 640, 480, (performance.now() - t0) / 1000), 33);
    draw(ctx, 640, 480, 0);
    const stream = canvas.captureStream(30);
    try {
      const ac = new AudioContext();
      const dest = ac.createMediaStreamDestination();
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      gain.gain.value = 0;
      osc.connect(gain).connect(dest);
      osc.start();
      stream.addTrack(dest.stream.getAudioTracks()[0]);
    } catch {
      /* video only */
    }
    return stream;
  };

  navigator.mediaDevices.getUserMedia = async () => makeStream();
  navigator.mediaDevices.enumerateDevices = async () => [
    ...Array.from({ length: cameras }, (_, i) => ({ kind: 'videoinput', deviceId: `cam${i}`, label: i ? 'Back camera' : 'Front camera', groupId: 'g' })),
    { kind: 'audioinput', deviceId: 'mic0', label: 'Microphone', groupId: 'g' },
  ];
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'clock1t-shots-'));
  process.env.AUTH_ATTEMPTS_PER_MINUTE = '200';
  delete process.env.GOOGLE_CLIENT_ID; // Google's button needs Google's servers; the email form photographs the same everywhere
  delete process.env.REQUIRE_SIGN_IN;
  // The Facebook button needs no network to show (nobody presses it here).
  process.env.FACEBOOK_APP_ID = '1234';
  process.env.FACEBOOK_APP_SECRET = 'screenshots';
  const { loadConfig } = await import(path.join(ROOT, 'server/config.js'));
  const { createServer } = await import(path.join(ROOT, 'server/app.js'));
  const server = createServer(loadConfig(), { logger: { ...console, info() {}, warn() {} } });
  const { port } = await server.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

  const desktop = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 };
  const phone = devices['Pixel 7'];

  async function open(name, { device = desktop, person, cameras = 1, timezoneId = 'Europe/Berlin', locale = 'en-US', path: url = '/' } = {}) {
    const context = await browser.newContext({ ...device, timezoneId, locale, colorScheme: 'dark' });
    if (person) await context.addInitScript(fakeCamera, { person: photoOf(PEOPLE[person]), cameras });
    const page = await context.newPage();
    page.on('pageerror', (err) => console.error(`${name}: ${err.message}`));
    await page.goto(base + url, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__app?.socket?.connected === true);
    return page;
  }
  const shot = async (page, file, opts = {}) => {
    if (opts.settle !== 0) await page.waitForTimeout(opts.settle ?? 700);
    await page.screenshot({ path: path.join(OUT, file), type: 'jpeg', quality: 88, ...opts.screenshot });
    console.log(`  ✓ ${file}`);
  };
  const state = (page, value) =>
    page.waitForFunction((v) => document.getElementById('chat-layout').dataset.state === v, value, { timeout: 20000 });
  const formed = (page) => page.waitForSelector('#intro.is-formed', { timeout: 15000 });
  let accounts = 0;
  /** Landing → Start → create an account → accept the guidelines → lobby. */
  async function enter(page, { mode = 'video', name = 'Sam', shots = {} } = {}) {
    await formed(page);
    await page.click(`#intro [data-start="${mode}"]`);
    await page.waitForSelector('#view-auth:not([hidden])');
    await page.click('#auth-more'); // "More sign-in options" opens the email form under the Facebook button
    await page.click('#email-auth [data-tab="signup"]');
    await page.fill('#auth-form [name=name]', name);
    await page.fill('#auth-form [name=email]', `${name.toLowerCase()}${++accounts}@example.com`);
    await page.fill('#auth-form [name=password]', 'a-long-password');
    if (shots.signin) await shot(page, shots.signin, { settle: 300 });
    await page.click('#auth-form .auth-submit');
    await page.waitForSelector('#dlg-guidelines[open]');
    if (shots.guidelines) {
      await page.check('#guide-form [name=age]');
      await shot(page, shots.guidelines, { settle: 400 });
    }
    await page.check('#guide-form [name=age]');
    await page.check('#guide-form [name=terms]');
    await page.click('#guide-form button[value="agree"]');
    await page.waitForSelector('#view-lobby:not([hidden])');
  }
  async function start(page, { interests = [] } = {}) {
    for (const tag of interests) await page.click(`#suggestions .chip-suggest[data-interest="${tag}"]`);
    await page.click('#lobby-start');
    await page.waitForSelector('#view-chat:not([hidden])');
  }
  const say = async (page, text) => {
    await page.fill('#message-input', text);
    await page.press('#message-input', 'Enter');
    await page.waitForTimeout(250);
  };

  try {
    // ------------------------------------------------------------ landing
    const intro = await open('intro');
    await intro.waitForTimeout(1300);
    await shot(intro, 'intro-words.jpg', { settle: 0 });
    await formed(intro);
    await shot(intro, 'home-desktop.jpg', { settle: 1200 });
    await intro.evaluate(async () => {
      // Scroll through once so every lazy image is loaded for the full-page shot.
      for (let y = 0; y < document.documentElement.scrollHeight; y += 500) {
        window.scrollTo(0, y);
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
      window.scrollTo(0, 0);
    });
    await shot(intro, 'home-full.jpg', { screenshot: { fullPage: true, scale: 'css', quality: 80 } });
    const homePhone = await open('home-phone', { device: phone });
    await formed(homePhone);
    await shot(homePhone, 'home-mobile.jpg', { settle: 1200 });
    const homeAr = await open('home-ar', { path: '/ar', locale: 'ar-EG' });
    await formed(homeAr);
    await shot(homeAr, 'home-arabic-rtl.jpg', { settle: 1200 });
    const homeHi = await open('home-hi', { device: phone, path: '/hi', locale: 'hi-IN' });
    await formed(homeHi);
    await shot(homeHi, 'home-hindi-mobile.jpg', { settle: 1200 });

    // ------------------------------------------------------------ sign in → guidelines → lobby
    const solo = await open('solo', { person: 'aiko', timezoneId: 'Asia/Tokyo' });
    await enter(solo, { name: 'Aiko', shots: { signin: 'signin-desktop.jpg', guidelines: 'guidelines-dialog.jpg' } });
    await solo.click('#suggestions .chip-suggest[data-interest="anime"]');
    await shot(solo, 'lobby-desktop.jpg', { settle: 1000 });

    // ------------------------------------------------------------ searching (alone in the queue)
    await start(solo);
    await state(solo, 'searching');
    await shot(solo, 'chat-searching.jpg', { settle: 1800 });
    await solo.click('#stop-btn');

    // ------------------------------------------------------------ video chat: desktop ↔ phone
    const hanna = await open('hanna', { person: 'hanna', timezoneId: 'Europe/Berlin' });
    const lucas = await open('lucas', { device: phone, person: 'lucas', cameras: 2, timezoneId: 'America/Sao_Paulo' });
    await enter(hanna, { name: 'Hanna' });
    await enter(lucas, { name: 'Lucas' });
    await shot(lucas, 'lobby-mobile.jpg', { settle: 1000 });
    await start(hanna, { interests: ['music', 'travel'] });
    await state(hanna, 'searching');
    await start(lucas, { interests: ['travel', 'food'] });
    await Promise.all([state(hanna, 'connected'), state(lucas, 'connected')]);
    await hanna.waitForFunction(() => document.getElementById('remote-video').currentTime > 0.5);
    await lucas.waitForFunction(() => document.getElementById('remote-video').currentTime > 0.5);
    await hanna.click('.quick-replies [data-quick="quick.hi"]');
    await say(lucas, 'Olá! Greetings from São Paulo 🇧🇷');
    await say(hanna, "Nice! I'm in Berlin. Have you ever been to Germany?");
    await say(lucas, 'Not yet, but it is #1 on my travel list ✈️');
    await lucas.fill('#message-input', 'What should I');
    await lucas.dispatchEvent('#message-input', 'input');
    await shot(hanna, 'chat-desktop.jpg', { settle: 900 });
    await lucas.fill('#message-input', '');
    await shot(lucas, 'chat-mobile.jpg');

    await hanna.click('#report-btn');
    await hanna.waitForSelector('#dlg-report[open]');
    await hanna.check('input[name="reason"][value="spam"]');
    await shot(hanna, 'report-dialog.jpg', { settle: 400 });
    await hanna.click('#dlg-report button[value="cancel"]');

    await lucas.click('#settings-btn');
    await lucas.waitForSelector('#dlg-settings[open]');
    await shot(lucas, 'settings-mobile.jpg', { settle: 500 });
    await lucas.click('#dlg-settings button[value="done"]');

    // ------------------------------------------------------------ text-only chat
    const textA = await open('textA', { timezoneId: 'Europe/Madrid', path: '/es', locale: 'es-ES' });
    const textB = await open('textB', { timezoneId: 'America/Mexico_City', path: '/es', locale: 'es-MX' });
    await enter(textA, { mode: 'text', name: 'Lucía' });
    await enter(textB, { mode: 'text', name: 'Diego' });
    await start(textA, { interests: ['movies'] });
    await state(textA, 'searching');
    await start(textB, { interests: ['movies'] });
    await Promise.all([state(textA, 'connected'), state(textB, 'connected')]);
    await say(textB, '¡Hola! ¿Qué película viste últimamente?');
    await say(textA, 'Hola 😄 Vi una de Studio Ghibli, ¡increíble!');
    await say(textB, '¡Me encanta Ghibli! ¿Cuál?');
    await shot(textA, 'chat-text-spanish.jpg');

    console.log(`Saved to ${path.relative(ROOT, OUT)}/`);
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
