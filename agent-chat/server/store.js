import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

// Хранение данных.
//
// Общая база (agent-chat.db) — только служебное: сессии входа, настройки сервиса
// и указатель «чат → владелец». Всё, что принадлежит пользователю (чаты,
// сообщения, память, личные настройки), лежит в его собственном файле
// data/users/<id>.db. Запросы одного пользователя физически не могут прочитать
// чужой файл, а удаление пользователя — это удаление одного файла.

const PRAGMAS = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
`;

const db = new DatabaseSync(config.dbPath);
db.exec(`${PRAGMAS}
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
CREATE TABLE IF NOT EXISTS conv_index (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL
);
`);
try { fs.chmodSync(config.dbPath, 0o600); } catch { /* ignore */ }

function columns(d, table) {
  return d.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}
if (!columns(db, 'sessions').includes('user_id')) db.exec("ALTER TABLE sessions ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner'");

export const OWNER = 'owner';
export const isUserId = (u) => u === OWNER;

const now = () => Date.now();
const j = (v) => JSON.stringify(v ?? null);
const pj = (s, d = null) => {
  if (s == null) return d;
  try { return JSON.parse(s); } catch { return d; }
};

export const newId = () => crypto.randomBytes(12).toString('base64url');
export const isId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{16}$/.test(s);

// ---------- Базы пользователей ----------
export const usersDir = path.join(config.dataDir, 'users');
fs.mkdirSync(usersDir, { recursive: true, mode: 0o700 });

// Пользователь один — владелец: его данные в users/owner.db.
const fileOf = (owner) => path.join(usersDir, `${String(owner)}.db`);
const ownerOfFile = (f) => (f === 'owner.db' ? OWNER : null);

const USER_SCHEMA = `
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
CREATE INDEX IF NOT EXISTS idx_conv_updated ON conversations(pinned, updated_at);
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
`;

// Открытые базы: держим не больше MAX_OPEN, редко нужные закрываем.
const MAX_OPEN = 64;
const open = new Map(); // owner -> { db, q, used }

function prep(d) {
  const p = (sql) => d.prepare(sql);
  return {
    convList: p(`SELECT id, title, mode, model, pinned, created_at, updated_at
      FROM conversations ORDER BY pinned DESC, updated_at DESC LIMIT 500`),
    convGet: p('SELECT * FROM conversations WHERE id = ?'),
    convInsert: p(`INSERT INTO conversations (id, title, mode, model, settings, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`),
    convDelete: p('DELETE FROM conversations WHERE id = ?'),
    convTouch: p('UPDATE conversations SET updated_at = ? WHERE id = ?'),
    convCount: p('SELECT COUNT(*) n FROM conversations'),
    convIds: p('SELECT id FROM conversations'),
    search: p(`SELECT DISTINCT c.id, c.title, c.mode, c.model, c.pinned, c.created_at, c.updated_at
      FROM conversations c LEFT JOIN messages m ON m.conv_id = c.id
      WHERE c.title LIKE ? ESCAPE '\\' OR (m.role IN ('user','assistant') AND m.content LIKE ? ESCAPE '\\')
      ORDER BY c.updated_at DESC LIMIT 100`),
    msgList: p('SELECT * FROM messages WHERE conv_id = ? ORDER BY id'),
    msgInsert: p(`INSERT INTO messages (conv_id, role, content, reasoning, tool_calls, tool_call_id, name, meta, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    msgGet: p('SELECT * FROM messages WHERE id = ? AND conv_id = ?'),
    msgDeleteFrom: p('DELETE FROM messages WHERE conv_id = ? AND id >= ?'),
    msgUpdate: p('UPDATE messages SET content = ? WHERE id = ? AND conv_id = ?'),
    memList: p('SELECT id, text, created_at FROM memories ORDER BY id'),
    memAdd: p('INSERT INTO memories (text, created_at) VALUES (?, ?)'),
    memUpdate: p('UPDATE memories SET text = ? WHERE id = ?'),
    memDelete: p('DELETE FROM memories WHERE id = ?'),
    memCount: p('SELECT COUNT(*) n FROM memories'),
    setGet: p('SELECT value FROM settings WHERE key = ?'),
    setPut: p('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
  };
}

/** База пользователя (создаётся при первом обращении). */
function udb(owner) {
  owner = String(owner);
  if (!isUserId(owner)) throw new Error('Неизвестный пользователь');
  let h = open.get(owner);
  if (!h) {
    const file = fileOf(owner);
    const fresh = !fs.existsSync(file);
    const d = new DatabaseSync(file);
    d.exec(PRAGMAS + USER_SCHEMA);
    if (fresh) { try { fs.chmodSync(file, 0o600); } catch { /* ignore */ } }
    h = { db: d, q: prep(d), used: 0 };
    open.set(owner, h);
    if (open.size > MAX_OPEN) {
      const [old] = [...open.entries()].filter(([k]) => k !== owner).sort((a, b) => a[1].used - b[1].used)[0];
      closeUser(old);
    }
  }
  h.used = now();
  return h;
}

function closeUser(owner) {
  const h = open.get(owner);
  if (!h) return;
  open.delete(owner);
  try { h.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
  try { h.db.close(); } catch { /* ignore */ }
}

function tx(d, fn) {
  d.exec('BEGIN IMMEDIATE');
  try { const r = fn(); d.exec('COMMIT'); return r; } catch (e) { try { d.exec('ROLLBACK'); } catch { /* ignore */ } throw e; }
}

// ---------- Указатель «чат → владелец» ----------
const qIdxGet = db.prepare('SELECT owner FROM conv_index WHERE id = ?');
const qIdxPut = db.prepare('INSERT INTO conv_index (id, owner) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET owner = excluded.owner');
const qIdxDel = db.prepare('DELETE FROM conv_index WHERE id = ?');
const ownerOfConv = (id) => (isId(id) ? qIdxGet.get(id)?.owner ?? null : null);

// ---------- Переезд со старой общей базы ----------
// Раньше всё лежало в одной базе с колонкой owner. Переносим каждого пользователя
// в его файл; перенесённые строки удаляем из общей базы. Повторный запуск безопасен.
function migrateLegacy() {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  if (!tables.has('conversations') && !tables.has('memories')) return;
  const hasOwner = (t) => tables.has(t) && columns(db, t).includes('owner');
  const owners = new Set();
  if (tables.has('conversations')) {
    for (const r of db.prepare(hasOwner('conversations') ? 'SELECT DISTINCT owner FROM conversations' : "SELECT 'owner' owner FROM conversations LIMIT 1").all()) owners.add(r.owner);
  }
  if (tables.has('memories')) {
    for (const r of db.prepare(hasOwner('memories') ? 'SELECT DISTINCT owner FROM memories' : "SELECT 'owner' owner FROM memories LIMIT 1").all()) owners.add(r.owner);
  }
  let moved = 0;
  for (const owner of owners) {
    if (!isUserId(owner)) continue;
    const { db: u } = udb(owner);
    const where = (t) => (hasOwner(t) ? ' WHERE owner = ?' : '');
    const args = (t) => (hasOwner(t) ? [owner] : []);
    const convs = tables.has('conversations') ? db.prepare(`SELECT * FROM conversations${where('conversations')}`).all(...args('conversations')) : [];
    const mems = tables.has('memories') ? db.prepare(`SELECT * FROM memories${where('memories')}`).all(...args('memories')) : [];
    const insC = u.prepare(`INSERT OR IGNORE INTO conversations (id, title, mode, model, settings, pinned, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const insM = u.prepare(`INSERT OR IGNORE INTO messages (id, conv_id, role, content, reasoning, tool_calls, tool_call_id, name, meta, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insMem = u.prepare('INSERT OR IGNORE INTO memories (id, text, created_at) VALUES (?, ?, ?)');
    const selMsgs = tables.has('messages') ? db.prepare('SELECT * FROM messages WHERE conv_id = ? ORDER BY id') : null;
    tx(u, () => {
      for (const c of convs) {
        insC.run(c.id, c.title, c.mode, c.model, c.settings, c.pinned, c.created_at, c.updated_at);
        for (const m of selMsgs ? selMsgs.all(c.id) : []) {
          insM.run(m.id, m.conv_id, m.role, m.content, m.reasoning, m.tool_calls, m.tool_call_id, m.name, m.meta, m.created_at);
        }
      }
      for (const m of mems) insMem.run(m.id, m.text, m.created_at);
      // Личные настройки по умолчанию тоже переезжают.
      const key = owner === OWNER ? 'defaults' : `defaults:${owner}`;
      const d = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      if (d) u.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run('defaults', d.value);
    });
    // Только после успешной записи в файл пользователя — убираем из общей базы.
    tx(db, () => {
      for (const c of convs) {
        qIdxPut.run(c.id, owner);
        if (selMsgs) db.prepare('DELETE FROM messages WHERE conv_id = ?').run(c.id);
        db.prepare('DELETE FROM conversations WHERE id = ?').run(c.id);
      }
      for (const m of mems) db.prepare('DELETE FROM memories WHERE id = ?').run(m.id);
      db.prepare('DELETE FROM settings WHERE key = ?').run(owner === OWNER ? 'defaults' : `defaults:${owner}`);
    });
    moved += convs.length + mems.length;
  }
  const left = (t) => (tables.has(t) ? db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n : 0);
  if (!left('conversations') && !left('memories') && !left('messages')) {
    db.exec('DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS conversations; DROP TABLE IF EXISTS memories;');
    db.exec('VACUUM'); // старые данные не должны оставаться в свободных страницах общего файла
  }
  if (moved) console.log(`[agent-chat] данные разнесены по базам пользователей: ${owners.size} польз.`);
}

// Указатель восстанавливается из файлов пользователей (например, после восстановления из бэкапа).
function rebuildIndex() {
  const seen = new Set();
  for (const f of fs.readdirSync(usersDir)) {
    const owner = ownerOfFile(f);
    if (!owner) continue;
    const { q } = udb(owner);
    tx(db, () => {
      for (const { id } of q.convIds.all()) { qIdxPut.run(id, owner); seen.add(id); }
    });
  }
  for (const { id } of db.prepare('SELECT id FROM conv_index').all()) if (!seen.has(id)) qIdxDel.run(id);
  for (const k of [...open.keys()]) closeUser(k);
}

migrateLegacy();
rebuildIndex();

// ---------- Диалоги ----------
function convRow(r, owner) {
  if (!r) return null;
  return { ...r, owner, pinned: !!r.pinned, settings: pj(r.settings, {}) };
}
/** База пользователя, которому принадлежит чат, или null. */
function convDb(id) {
  const owner = ownerOfConv(id);
  return owner ? { owner, ...udb(owner) } : null;
}

export const conversations = {
  list: (owner) => udb(owner).q.convList.all().map((r) => convRow(r, String(owner))),
  search(owner, q) {
    const like = '%' + String(q).replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    return udb(owner).q.search.all(like, like).map((r) => convRow(r, String(owner)));
  },
  // Внутренний доступ (агент, сторож песочниц). Для запросов пользователя — getOwned.
  get(id) {
    const h = convDb(id);
    return h ? convRow(h.q.convGet.get(id), h.owner) : null;
  },
  /** Чат, только если он принадлежит owner; иначе null — как будто его нет. Ищем только в базе owner. */
  getOwned(id, owner) {
    if (!isId(id) || !isUserId(owner)) return null;
    return convRow(udb(owner).q.convGet.get(id), String(owner));
  },
  count: (owner) => udb(owner).q.convCount.get().n,
  allIds: () => db.prepare('SELECT id FROM conv_index').all().map((r) => r.id),
  create({ owner, title, mode, model, settings }) {
    if (!isUserId(owner)) throw new Error('Неизвестный владелец чата');
    const { q } = udb(owner);
    const id = newId();
    const t = now();
    qIdxPut.run(id, owner);
    q.convInsert.run(id, title || 'Новый чат', mode, model, j(settings || {}), t, t);
    return conversations.get(id);
  },
  update(id, patch) {
    const h = convDb(id);
    if (!h) return null;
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
    if (sets.length) {
      sets.push('updated_at = ?');
      vals.push(now(), id);
      h.db.prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    }
    return conversations.get(id);
  },
  touch: (id) => convDb(id)?.q.convTouch.run(now(), id),
  delete(id) {
    convDb(id)?.q.convDelete.run(id);
    qIdxDel.run(id);
  },
};

// ---------- Сообщения ----------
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
function needConv(convId) {
  const h = convDb(convId);
  if (!h) throw new Error('Чат не найден');
  return h;
}

export const messages = {
  list: (convId) => convDb(convId)?.q.msgList.all(convId).map(msgRow) || [],
  get(convId, id) {
    const r = convDb(convId)?.q.msgGet.get(id, convId);
    return r ? msgRow(r) : null;
  },
  add(convId, m) {
    const { q } = needConv(convId);
    const t = now();
    const res = q.msgInsert.run(
      convId, m.role, j(m.content ?? ''), m.reasoning || null,
      m.tool_calls ? j(m.tool_calls) : null, m.tool_call_id || null, m.name || null,
      j(m.meta || {}), t,
    );
    q.convTouch.run(t, convId);
    return Number(res.lastInsertRowid);
  },
  deleteFrom: (convId, id) => convDb(convId)?.q.msgDeleteFrom.run(convId, id),
  updateContent: (convId, id, content) => convDb(convId)?.q.msgUpdate.run(j(content), id, convId),
};

// ---------- Память ----------
export const memories = {
  list: (owner) => udb(owner).q.memList.all(),
  add: (owner, text) => Number(udb(owner).q.memAdd.run(text, now()).lastInsertRowid),
  update: (owner, id, text) => udb(owner).q.memUpdate.run(text, id).changes > 0,
  delete: (owner, id) => udb(owner).q.memDelete.run(id).changes > 0,
  count: (owner) => udb(owner).q.memCount.get().n,
};

// ---------- Личные настройки пользователя ----------
export const userSettings = {
  get(owner, key, def = null) {
    const r = udb(owner).q.setGet.get(key);
    return r ? pj(r.value, def) : def;
  },
  set: (owner, key, value) => udb(owner).q.setPut.run(key, j(value)),
};

/** Сводка по данным пользователя (для раздела «Аккаунт»). */
export function userStats(owner) {
  const { q, db: d } = udb(owner);
  let bytes = 0;
  for (const x of ['', '-wal']) { try { bytes += fs.statSync(fileOf(owner) + x).size; } catch { /* нет файла */ } }
  return {
    chats: q.convCount.get().n,
    messages: d.prepare("SELECT COUNT(*) n FROM messages WHERE role IN ('user','assistant') AND content != '\"\"'").get().n,
    memories: q.memCount.get().n,
    since: d.prepare('SELECT MIN(created_at) t FROM conversations').get().t || null,
    bytes,
  };
}

/** Удалить все чаты, память и настройки пользователя, не удаляя сам доступ. Возвращает id удалённых чатов. */
export function clearUserData(owner) {
  const { db: d, q } = udb(owner);
  const ids = q.convIds.all().map((r) => r.id);
  tx(d, () => {
    d.exec('DELETE FROM messages; DELETE FROM conversations; DELETE FROM memories; DELETE FROM settings;');
  });
  tx(db, () => { for (const id of ids) qIdxDel.run(id); });
  try { d.exec('VACUUM'); } catch { /* ignore */ }
  return ids;
}

/** Полное удаление данных пользователя: его файл базы и записи в указателе. */
export function deleteUserData(owner) {
  if (!isUserId(owner) || owner === OWNER) return false;
  closeUser(owner);
  db.prepare('DELETE FROM conv_index WHERE owner = ?').run(owner);
  const f = fileOf(owner);
  for (const x of [f, `${f}-wal`, `${f}-shm`]) fs.rmSync(x, { force: true });
  return true;
}

// ---------- Настройки сервиса ----------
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
  create(userAgent, userId = OWNER) {
    if (!isUserId(userId)) throw new Error('Неизвестный пользователь');
    const token = crypto.randomBytes(32).toString('base64url');
    const t = now();
    db.prepare('INSERT INTO sessions (token_hash, created_at, expires_at, user_agent, user_id) VALUES (?, ?, ?, ?, ?)')
      .run(hashToken(token), t, t + config.sessionDays * 86400000, String(userAgent || '').slice(0, 200), userId);
    return token;
  },
  /** id пользователя сессии или null. */
  userOf(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const r = db.prepare('SELECT expires_at, user_id FROM sessions WHERE token_hash = ?').get(hashToken(token));
    return r && r.expires_at > now() ? r.user_id : null;
  },
  /** Откуда создана сессия (User-Agent) — для действующей сессии. */
  agentOf(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const r = db.prepare('SELECT expires_at, user_agent FROM sessions WHERE token_hash = ?').get(hashToken(token));
    return r && r.expires_at > now() ? r.user_agent : null;
  },
  delete: (token) => db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(String(token))),
  countForUser: (userId) => db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND expires_at > ?').get(String(userId), now()).n,
  deleteForUser: (userId) => db.prepare('DELETE FROM sessions WHERE user_id = ?').run(String(userId)),
  purgeExpired: () => db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now()),
};

/** Удаляет сессии всех, кроме владельца (остались от прежних версий с гостевым доступом). */
export function purgeForeignSessions() {
  return db.prepare('DELETE FROM sessions WHERE user_id IS NOT NULL AND user_id != ?').run(OWNER).changes;
}

export function checkpoint() {
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
  for (const h of open.values()) { try { h.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ } }
}
export function closeDb() {
  for (const k of [...open.keys()]) closeUser(k);
  checkpoint();
  try { db.close(); } catch { /* ignore */ }
}
