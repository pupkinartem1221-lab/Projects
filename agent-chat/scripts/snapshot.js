// Согласованный снимок базы SQLite, пока сервер работает (VACUUM INTO).
// Использование: node scripts/snapshot.js <путь к agent-chat.db> <куда сохранить>
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';

const [src, dst] = process.argv.slice(2);
if (!src || !dst) {
  console.error('usage: snapshot.js <db> <out>');
  process.exit(2);
}
if (!fs.existsSync(src)) {
  console.log('[snapshot] базы ещё нет — пропускаю');
  process.exit(0);
}
fs.rmSync(dst, { force: true });
const db = new DatabaseSync(src);
db.exec('PRAGMA busy_timeout = 10000');
db.prepare('VACUUM INTO ?').run(dst);
db.close();
console.log(`[snapshot] ${dst} (${fs.statSync(dst).size} байт)`);
