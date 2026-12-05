// Node-only persistence in DATA_DIR: accounts (users.json), bans (bans.json)
// and the report log (reports.jsonl). The Cloudflare version keeps the same
// data in SQLite instead (worker/sql-stores.js).

import fs from 'node:fs';
import path from 'node:path';

/**
 * Accounts as one JSON file, rewritten (debounced) after changes. Comfortable
 * for tens of thousands of accounts; beyond that use a database.
 * @returns {import('./users.js').UserStorage}
 */
export function fileUserStorage(file, { logger = console } = {}) {
  const target = path.resolve(file);
  let timer = null;
  let pending = null;
  let warned = false;
  const warn = (err) => {
    if (warned) return;
    warned = true;
    logger.warn(`[users] storage unavailable (${err.message}); accounts are kept in memory only`);
  };
  const flush = () => {
    clearTimeout(timer);
    timer = null;
    if (!pending) return;
    const users = [...pending.values()];
    pending = null;
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(`${target}.tmp`, JSON.stringify({ users }));
      fs.renameSync(`${target}.tmp`, target);
    } catch (err) {
      warn(err);
    }
  };
  const schedule = (user, all) => {
    pending = all;
    if (timer) return;
    timer = setTimeout(flush, 300);
    timer.unref?.();
  };
  return {
    load() {
      try {
        return JSON.parse(fs.readFileSync(target, 'utf8')).users ?? [];
      } catch (err) {
        if (err.code !== 'ENOENT') warn(err);
        return [];
      }
    },
    save: schedule,
    remove: schedule, // the file is rewritten from `all`, which no longer has the account
    flush,
  };
}

/**
 * Durable storage in DATA_DIR: bans.json (rewritten on change, debounced) and
 * reports.jsonl (append-only). Failures are logged once and otherwise ignored
 * so a read-only filesystem never takes the chat down.
 */
export class FileStore {
  constructor(dir, { logger = console } = {}) {
    this.dir = path.resolve(dir);
    this.logger = logger;
    this.warned = false;
    this.saveTimer = null;
    this.pendingBans = null;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch (err) {
      this.#warn(err);
    }
  }

  get bansFile() {
    return path.join(this.dir, 'bans.json');
  }

  get reportsFile() {
    return path.join(this.dir, 'reports.jsonl');
  }

  loadBans() {
    try {
      const entries = JSON.parse(fs.readFileSync(this.bansFile, 'utf8'));
      return Array.isArray(entries) ? entries.filter((e) => Array.isArray(e) && typeof e[0] === 'string') : [];
    } catch (err) {
      if (err.code !== 'ENOENT') this.#warn(err);
      return [];
    }
  }

  saveBans(entries) {
    this.pendingBans = entries;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 500);
    this.saveTimer.unref?.();
  }

  flush() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.pendingBans) return;
    const entries = this.pendingBans;
    this.pendingBans = null;
    try {
      const tmp = `${this.bansFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(entries));
      fs.renameSync(tmp, this.bansFile);
    } catch (err) {
      this.#warn(err);
    }
  }

  appendReport(record) {
    fs.appendFile(this.reportsFile, JSON.stringify(record) + '\n', (err) => err && this.#warn(err));
  }

  #warn(err) {
    if (this.warned) return;
    this.warned = true;
    this.logger.warn(`[moderation] storage unavailable (${err.message}); continuing in memory only`);
  }
}
