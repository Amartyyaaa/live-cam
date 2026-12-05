#!/usr/bin/env node
// Builds the landing-page images:
//   public/img/people/1..8.webp       portraits for the cards band, cropped from assets/photos
//   public/img/scene/*.webp           webcam-style crops for the "how it works" and safety vignettes
//   public/img/showcase-*.webp        device mockups, from docs/screenshots
//
//   npm run gen:landing   (after `npm run screenshots`)

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'img');

const PHOTOS = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'photos', 'photos.json'), 'utf8')).photos;
const photoData = (name) => {
  const { file, face } = PHOTOS[name];
  const b64 = fs.readFileSync(path.join(ROOT, 'assets', 'photos', file)).toString('base64');
  return { src: `data:image/jpeg;base64,${b64}`, face };
};

// Runs in the browser: crops a portrait around the face (head and shoulders) and returns a WebP data URL.
async function cropPortrait({ src, face, width, height, faceShare, faceTop, blur = 0 }) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const [fx, fy, fh] = face;
  let ch = Math.min(ih, (fh * ih) / faceShare);
  let cw = (ch * width) / height;
  if (cw > iw) {
    cw = iw;
    ch = (cw * height) / width;
  }
  const sx = Math.max(0, Math.min(iw - cw, fx * iw - cw / 2));
  const sy = Math.max(0, Math.min(ih - ch, fy * ih - ch * faceTop));
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d');
  if (blur) {
    // Blur a slightly larger area so the edges stay filled, like the app's blurred video.
    ctx.filter = `blur(${blur}px)`;
    const pad = blur * 3;
    ctx.drawImage(img, sx, sy, cw, ch, -pad, -pad, width + pad * 2, height + pad * 2);
  } else {
    ctx.drawImage(img, sx, sy, cw, ch, 0, 0, width, height);
  }
  return canvas.toDataURL('image/webp', blur ? 0.7 : 0.84);
}

async function main() {
  fs.mkdirSync(path.join(OUT, 'people'), { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent('<html><body></body></html>');
  for (let i = 1; i <= 8; i++) {
    const dataUrl = await page.evaluate(cropPortrait, { ...photoData(`band${i}`), width: 640, height: 800, faceShare: 0.34, faceTop: 0.42 });
    const file = path.join(OUT, 'people', `${i}.webp`);
    fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
    console.log(`  ✓ ${path.relative(ROOT, file)}`);
  }

  // The same two people as in the screenshots: Lucas (you, in the lobby) and Hanna (the stranger).
  fs.mkdirSync(path.join(OUT, 'scene'), { recursive: true });
  const webcam = { width: 640, height: 480, faceShare: 0.42, faceTop: 0.42 };
  for (const [name, photo, extra] of [
    ['you', 'lucas', {}],
    ['stranger', 'hanna', {}],
    ['blurred', 'hanna', { blur: 22 }],
  ]) {
    const dataUrl = await page.evaluate(cropPortrait, { ...photoData(photo), ...webcam, ...extra });
    const file = path.join(OUT, 'scene', `${name}.webp`);
    fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
    console.log(`  ✓ ${path.relative(ROOT, file)}`);
  }

  const shrink = async (src, dest, width) => {
    const file = path.join(ROOT, 'docs', 'screenshots', src);
    if (!fs.existsSync(file)) return console.warn(`  ! missing ${src} — run npm run screenshots first`);
    const b64 = fs.readFileSync(file).toString('base64');
    const dataUrl = await page.evaluate(
      async ({ b64, width }) => {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${b64}`;
        await img.decode();
        const canvas = Object.assign(document.createElement('canvas'), {
          width,
          height: Math.round((img.height / img.width) * width),
        });
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/webp', 0.82);
      },
      { b64, width },
    );
    fs.writeFileSync(path.join(OUT, dest), Buffer.from(dataUrl.split(',')[1], 'base64'));
    console.log(`  ✓ public/img/${dest}`);
  };
  await shrink('chat-desktop.jpg', 'showcase-desktop.webp', 1280);
  await shrink('chat-mobile.jpg', 'showcase-phone.webp', 412);
  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
