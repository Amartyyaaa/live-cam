// Storage for the Cloudflare version: the SQLite database built into the
// Durable Object (free plan: 5 GB, 100,000 rows written a day). Same
// interfaces as server/file-stores.js on Node.

const REPORTS_KEPT = 5000;

/** @param {SqlStorage} sql */
export function migrate(sql) {
  sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS bans (key TEXT PRIMARY KEY, data TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL)');
}

/** A random secret for session cookies and IP hashes, created once and kept (unless SERVER_SECRET is set). */
export function storedSecret(sql) {
  const row = sql.exec("SELECT value FROM meta WHERE key = 'secret'").toArray()[0];
  if (row) return row.value;
  const secret = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  sql.exec("INSERT INTO meta (key, value) VALUES ('secret', ?)", secret);
  return secret;
}

/** @returns {import('../server/users.js').UserStorage} one row per account */
export function sqlUserStorage(sql) {
  return {
    load: () => sql.exec('SELECT data FROM users').toArray().map((row) => JSON.parse(row.data)),
    save: (user) => sql.exec('INSERT OR REPLACE INTO users (id, data) VALUES (?, ?)', user.id, JSON.stringify(user)),
    remove: (user) => sql.exec('DELETE FROM users WHERE id = ?', user.id),
  };
}

/** Bans and the report log, for server/moderation.js. */
export class SqlModerationStore {
  constructor(sql) {
    this.sql = sql;
  }

  loadBans() {
    return this.sql.exec('SELECT key, data FROM bans').toArray().map((row) => [row.key, JSON.parse(row.data)]);
  }

  /** Writes only the rows that changed (the free plan counts rows written). */
  saveBans(entries) {
    const stored = new Map(this.sql.exec('SELECT key, data FROM bans').toArray().map((row) => [row.key, row.data]));
    for (const [key, value] of entries) {
      const data = JSON.stringify(value);
      if (stored.get(key) !== data) this.sql.exec('INSERT OR REPLACE INTO bans (key, data) VALUES (?, ?)', key, data);
      stored.delete(key);
    }
    for (const key of stored.keys()) this.sql.exec('DELETE FROM bans WHERE key = ?', key);
  }

  appendReport(record) {
    this.sql.exec('INSERT INTO reports (data) VALUES (?)', JSON.stringify(record));
    this.sql.exec('DELETE FROM reports WHERE id <= (SELECT MAX(id) FROM reports) - ?', REPORTS_KEPT);
  }

  flush() {}
}
