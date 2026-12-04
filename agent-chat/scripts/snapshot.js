// Согласованные снимки баз SQLite, пока сервер работает (VACUUM INTO):
// общая база agent-chat.db и базы пользователей users/*.db.
// Использование: node scripts/snapshot.js <папка данных> <куда сохранить>
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const [dataDir, outDir] = process.argv.slice(2);
if (!dataDir || !outDir) {
  console.error('usage: snapshot.js <data dir> <out dir>');
  process.exit(2);
}

function snap(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
  fs.rmSync(dst, { force: true });
  const db = new DatabaseSync(src);
  db.exec('PRAGMA busy_timeout = 10000');
  db.prepare('VACUUM INTO ?').run(dst);
  db.close();
  fs.chmodSync(dst, 0o600);
  return fs.statSync(dst).size;
}

let n = 0;
let bytes = 0;
const main = path.join(dataDir, 'agent-chat.db');
if (fs.existsSync(main)) { bytes += snap(main, path.join(outDir, 'agent-chat.db')); n++; }
const users = path.join(dataDir, 'users');
if (fs.existsSync(users)) {
  for (const f of fs.readdirSync(users)) {
    if (!/^(owner|tg-\d{1,20})\.db$/.test(f)) continue;
    bytes += snap(path.join(users, f), path.join(outDir, 'users', f));
    n++;
  }
}
console.log(n ? `[snapshot] баз: ${n}, ${bytes} байт` : '[snapshot] баз ещё нет — пропускаю');
