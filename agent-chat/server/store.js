import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { config } from './config.js';

const db = new DatabaseSync(config.dbPath);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT 'Новый чат',
  mode TEXT NOT NULL DEFAULT 'agent',
  model TEXT NOT NULL,
  settings TEXT NOT NULL DEFAULT '{}',
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conv_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT,
  reasoning TEXT,
  tool_calls TEXT,
  tool_call_id TEXT,
  name TEXT,
  meta TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conv_id, id);
CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  user_agent TEXT
);
`);

const now = () => Date.now();
const j = (v) => JSON.stringify(v ?? null);
const pj = (s, d = null) => {
  if (s == null) return d;
  try { return JSON.parse(s); } catch { return d; }
};

export const newId = () => crypto.randomBytes(12).toString('base64url');
export const isId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{16}$/.test(s);

// ---------- Диалоги ----------
const qConvList = db.prepare(`SELECT id, title, mode, model, pinned, created_at, updated_at
  FROM conversations ORDER BY pinned DESC, updated_at DESC LIMIT 500`);
const qConvGet = db.prepare('SELECT * FROM conversations WHERE id = ?');
const qConvInsert = db.prepare(`INSERT INTO conversations (id, title, mode, model, settings, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)`);
const qConvDelete = db.prepare('DELETE FROM conversations WHERE id = ?');
const qConvTouch = db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?');
const qSearch = db.prepare(`SELECT DISTINCT c.id, c.title, c.mode, c.model, c.pinned, c.created_at, c.updated_at
  FROM conversations c LEFT JOIN messages m ON m.conv_id = c.id
  WHERE c.title LIKE ? ESCAPE '\\' OR (m.role IN ('user','assistant') AND m.content LIKE ? ESCAPE '\\')
  ORDER BY c.updated_at DESC LIMIT 100`);

function convRow(r) {
  if (!r) return null;
  return { ...r, pinned: !!r.pinned, settings: pj(r.settings, {}) };
}

export const conversations = {
  list: () => qConvList.all().map(convRow),
  search(q) {
    const like = '%' + String(q).replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    return qSearch.all(like, like).map(convRow);
  },
  get: (id) => convRow(qConvGet.get(id)),
  create({ title, mode, model, settings }) {
    const id = newId();
    const t = now();
    qConvInsert.run(id, title || 'Новый чат', mode, model, j(settings || {}), t, t);
    return conversations.get(id);
  },
  update(id, patch) {
    const allowed = ['title', 'mode', 'model', 'settings', 'pinned'];
    const sets = [];
    const vals = [];
    for (const k of allowed) {
      if (!(k in patch)) continue;
      sets.push(`${k} = ?`);
      if (k === 'settings') vals.push(j(patch[k]));
      else if (k === 'pinned') vals.push(patch[k] ? 1 : 0);
      else vals.push(patch[k]);
    }
    if (!sets.length) return conversations.get(id);
    sets.push('updated_at = ?');
    vals.push(now(), id);
    db.prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    return conversations.get(id);
  },
  touch: (id) => qConvTouch.run(now(), id),
  delete: (id) => qConvDelete.run(id),
};

// ---------- Сообщения ----------
const qMsgList = db.prepare('SELECT * FROM messages WHERE conv_id = ? ORDER BY id');
const qMsgInsert = db.prepare(`INSERT INTO messages (conv_id, role, content, reasoning, tool_calls, tool_call_id, name, meta, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const qMsgGet = db.prepare('SELECT * FROM messages WHERE id = ? AND conv_id = ?');
const qMsgDeleteFrom = db.prepare('DELETE FROM messages WHERE conv_id = ? AND id >= ?');
const qMsgUpdateContent = db.prepare('UPDATE messages SET content = ? WHERE id = ? AND conv_id = ?');

function msgRow(r) {
  return {
    id: r.id,
    role: r.role,
    content: pj(r.content, ''),
    reasoning: r.reasoning || undefined,
    tool_calls: pj(r.tool_calls, undefined) || undefined,
    tool_call_id: r.tool_call_id || undefined,
    name: r.name || undefined,
    meta: pj(r.meta, {}),
    created_at: r.created_at,
  };
}

export const messages = {
  list: (convId) => qMsgList.all(convId).map(msgRow),
  get: (convId, id) => {
    const r = qMsgGet.get(id, convId);
    return r ? msgRow(r) : null;
  },
  add(convId, m) {
    const res = qMsgInsert.run(
      convId, m.role, j(m.content ?? ''), m.reasoning || null,
      m.tool_calls ? j(m.tool_calls) : null, m.tool_call_id || null, m.name || null,
      j(m.meta || {}), now(),
    );
    conversations.touch(convId);
    return Number(res.lastInsertRowid);
  },
  deleteFrom: (convId, id) => qMsgDeleteFrom.run(convId, id),
  updateContent: (convId, id, content) => qMsgUpdateContent.run(j(content), id, convId),
};

// ---------- Память ----------
export const memories = {
  list: () => db.prepare('SELECT id, text, created_at FROM memories ORDER BY id').all(),
  add(text) {
    const r = db.prepare('INSERT INTO memories (text, created_at) VALUES (?, ?)').run(text, now());
    return Number(r.lastInsertRowid);
  },
  update: (id, text) => db.prepare('UPDATE memories SET text = ? WHERE id = ?').run(text, id).changes > 0,
  delete: (id) => db.prepare('DELETE FROM memories WHERE id = ?').run(id).changes > 0,
  count: () => db.prepare('SELECT COUNT(*) n FROM memories').get().n,
};

// ---------- Глобальные настройки ----------
export const settings = {
  get(key, def = null) {
    const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return r ? pj(r.value, def) : def;
  },
  set(key, value) {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, j(value));
  },
};

// ---------- Сессии ----------
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
export const sessions = {
  create(userAgent) {
    const token = crypto.randomBytes(32).toString('base64url');
    const t = now();
    db.prepare('INSERT INTO sessions (token_hash, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?)')
      .run(hashToken(token), t, t + config.sessionDays * 86400000, String(userAgent || '').slice(0, 200));
    return token;
  },
  valid(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return false;
    const r = db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(hashToken(token));
    return !!r && r.expires_at > now();
  },
  delete: (token) => db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(String(token))),
  deleteAll: () => db.prepare('DELETE FROM sessions').run(),
  purgeExpired: () => db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now()),
};

export function checkpoint() {
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
}
export function closeDb() {
  checkpoint();
  try { db.close(); } catch { /* ignore */ }
}
