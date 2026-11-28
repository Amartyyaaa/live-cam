// Page sources read from disk, for the Node server (see render.js).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DOCS } from './render.js';

/** Short hash of every image and SVG in public/, so the version changes whenever any of them does. */
export function hashAssets(publicDir) {
  const hash = crypto.createHash('sha256');
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.(svg|png|webp|jpg)$/.test(entry.name)) hash.update(`${path.relative(publicDir, file).split(path.sep).join('/')}\0`).update(fs.readFileSync(file));
    }
  };
  walk(publicDir);
  return hash.digest('hex').slice(0, 10);
}

/** @returns {import('./render.js').PageSources} */
export function readPageSources(root) {
  const localesDir = path.join(root, 'locales');
  const viewsDir = path.join(root, 'server', 'views');
  const read = (...p) => fs.readFileSync(path.join(viewsDir, ...p), 'utf8');
  const locales = Object.fromEntries(
    fs
      .readdirSync(localesDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => [path.basename(f, '.json'), JSON.parse(fs.readFileSync(path.join(localesDir, f), 'utf8'))]),
  );
  return {
    locales,
    assetVersion: hashAssets(path.join(root, 'public')),
    templates: {
      index: read('index.html'),
      doc: read('doc.html'),
      notFound: read('404.html'),
      docs: Object.fromEntries(DOCS.map((name) => [name, read('docs', `${name}.html`)])),
    },
  };
}
