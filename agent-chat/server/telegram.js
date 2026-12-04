// Telegram-бот: общение с агентом, потоковые ответы, файлы песочницы и Mini App.
// Работает через long polling, поэтому не нужен входящий вебхук (подходит для GitHub Actions).
import crypto from 'node:crypto';
import path from 'node:path';
import { config } from './config.js';
import { conversations, messages, memories, settings as store, sessions, OWNER } from './store.js';
import { sanitizeSettings, subscribe, activeRun, stopRun } from './agent.js';
import { listModels } from './munito.js';
import * as sandbox from './sandbox.js';
import { passwordMatches, loginBlockedFor, recordLoginFailure, recordLoginSuccess } from './security.js';
import {
  createConversation, buildUserContent, postMessage, regenerate, continueConversation, publicUrl,
} from './actions.js';

const T = config.telegram;
let me = null;
let running = false;
let pollAbort = null;
let menuUrl = null;

export const enabled = () => !!T.token;
export const botUsername = () => me?.username || null;

// ====================== Bot API ======================
class TgError extends Error {
  constructor(d) { super(d.description || 'Telegram API error'); this.code = d.error_code; this.retryAfter = d.parameters?.retry_after; }
}

async function call(method, params = {}, { form, signal, retries = 3 } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(`${T.apiBase}/bot${T.token}/${method}`, form
        ? { method: 'POST', body: form, signal }
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params), signal });
    } catch (e) {
      if (signal?.aborted || attempt >= retries) throw e;
      await sleep(1000 * (attempt + 1));
      continue;
    }
    const d = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
    if (d.ok) return d.result;
    const err = new TgError(d);
    if (err.code === 429 && attempt < retries) { await sleep((err.retryAfter || 2) * 1000 + 200); continue; }
    if (err.code >= 500 && attempt < retries) { await sleep(1000 * (attempt + 1)); continue; }
    throw err;
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ====================== Проверка Mini App ======================
/** Проверяет подпись initData (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app). */
export function verifyInitData(initData) {
  if (!T.token) return { ok: false, error: 'Telegram не настроен' };
  if (typeof initData !== 'string' || initData.length > 8192) return { ok: false, error: 'Нет данных Telegram' };
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return { ok: false, error: 'Нет подписи Telegram' };
  params.delete('hash');
  const check = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(T.token).digest();
  const calc = crypto.createHmac('sha256', secret).update(check).digest();
  if (!crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'))) return { ok: false, error: 'Подпись Telegram не сошлась' };
  const authDate = Number(params.get('auth_date'));
  if (!authDate || Date.now() / 1000 - authDate > 24 * 3600) return { ok: false, error: 'Данные Telegram устарели, откройте приложение заново' };
  let user;
  try { user = JSON.parse(params.get('user') || 'null'); } catch { user = null; }
  if (!user?.id) return { ok: false, error: 'Нет пользователя Telegram' };
  const userId = userIdFor(user.id);
  if (!userId) return { ok: false, error: 'Доступ закрыт. Попросите у владельца приглашение в бота.' };
  return { ok: true, user, userId };
}

// ====================== Пользователи ======================
// Владелец сервиса: TELEGRAM_CHAT_ID и те, кто ввёл пароль (/login). Он видит те же
// чаты, что и в браузере. Остальные разрешённые пользователи (TELEGRAM_ALLOWED_USERS
// или приглашённые через /invite) получают отдельную учётную запись 'tg:<id>':
// свои чаты, песочницы, память и настройки, без доступа к чужим.
const strSet = (key) => new Set((store.get(key, []) || []).map(String));
const saveSet = (key, set) => store.set(key, [...set]);

function ownerTgIds() { return new Set([...(config.telegram.ownerId ? [config.telegram.ownerId] : []), ...strSet('tg_owner_links')]); }
function memberTgIds() { return new Set([...T.allowed, ...strSet('tg_members')]); }

/** id пользователя сервиса для Telegram-аккаунта или null, если доступа нет. */
export function userIdFor(tgId) {
  const id = String(tgId);
  if (!/^\d{1,20}$/.test(id)) return null;
  if (ownerTgIds().has(id)) return OWNER;
  if (memberTgIds().has(id)) return `tg:${id}`;
  return null;
}
export const isAllowed = (tgId) => !!userIdFor(tgId);
const isOwnerTg = (tgId) => userIdFor(tgId) === OWNER;

function linkOwner(tgId) { const s = strSet('tg_owner_links'); s.add(String(tgId)); saveSet('tg_owner_links', s); }
function addMember(tgId, name) {
  const s = strSet('tg_members'); s.add(String(tgId)); saveSet('tg_members', s);
  const names = store.get('tg_names', {}) || {};
  names[String(tgId)] = String(name || '').slice(0, 64);
  store.set('tg_names', names);
}
function revoke(tgId) {
  const id = String(tgId);
  const o = strSet('tg_owner_links'); o.delete(id); saveSet('tg_owner_links', o);
  const m = strSet('tg_members'); m.delete(id); saveSet('tg_members', m);
  sessions.deleteForUser(`tg:${id}`); // Mini App этого пользователя сразу теряет доступ
}

// Одноразовые приглашения: /invite создаёт ссылку t.me/<бот>?start=<код> на 7 дней.
function createInvite() {
  const code = crypto.randomBytes(12).toString('base64url');
  const inv = store.get('tg_invites', {}) || {};
  const now = Date.now();
  for (const [k, v] of Object.entries(inv)) if (v < now) delete inv[k];
  inv[code] = now + 7 * 86400000;
  store.set('tg_invites', inv);
  return code;
}
function useInvite(code) {
  const inv = store.get('tg_invites', {}) || {};
  const exp = inv[code];
  if (!exp) return false;
  delete inv[code];
  store.set('tg_invites', inv);
  return exp > Date.now();
}

const userState = (id) => store.get(`tg:${id}`, {}) || {};
const setUserState = (id, patch) => store.set(`tg:${id}`, { ...userState(id), ...patch });

/** Текущий чат пользователя Telegram — только из его собственных чатов. */
function currentConv(tgId, { create = true } = {}) {
  const owner = userIdFor(tgId);
  if (!owner) return null;
  const st = userState(tgId);
  let c = st.conv ? conversations.getOwned(st.conv, owner) : null;
  if (!c && create) {
    c = createConversation(owner, {});
    setUserState(tgId, { conv: c.id });
  }
  return c;
}

// Вложения, присланные без подписи, ждут следующего текстового сообщения.
const pending = new Map(); // uid -> {images: [], notes: []}
const lists = new Map(); // uid -> {files: [...], dir, models: [...]}

// ====================== Markdown → Telegram HTML ======================
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inline(s) {
  return s.split(/(`[^`\n]+`)/).map((p) => {
    if (/^`[^`\n]+`$/.test(p)) return `<code>${esc(p.slice(1, -1))}</code>`;
    let t = esc(p);
    t = t.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, a, u) => `<a href="${u.replace(/"/g, '&quot;')}">${a}</a>`);
    t = t.replace(/\*\*([^*\n]+?)\*\*/g, '<b>$1</b>').replace(/__([^_\n]+?)__/g, '<b>$1</b>');
    t = t.replace(/(^|[^\w*])\*(?![\s*])([^*\n]+?)(?<!\s)\*(?![\w*])/g, '$1<i>$2</i>');
    t = t.replace(/(^|[^\w])_(?![\s_])([^_\n]+?)(?<!\s)_(?!\w)/g, '$1<i>$2</i>');
    t = t.replace(/~~([^~\n]+?)~~/g, '<s>$1</s>');
    return t;
  }).join('');
}

export function mdToTg(md) {
  const out = [];
  const lines = String(md || '').split('\n');
  for (let i = 0; i < lines.length;) {
    const fence = lines[i].match(/^\s*(```+|~~~+)\s*([\w+#.-]*)/);
    if (fence) {
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) buf.push(lines[i++]);
      i++;
      const body = esc(buf.join('\n')) || ' ';
      out.push(fence[2] ? `<pre><code class="language-${esc(fence[2])}">${body}</code></pre>` : `<pre>${body}</pre>`);
      continue;
    }
    if (/^\s*>/.test(lines[i])) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(inline(lines[i++].replace(/^\s*>\s?/, '')));
      out.push(`<blockquote>${buf.join('\n')}</blockquote>`);
      continue;
    }
    const l = lines[i++];
    const hm = l.match(/^#{1,6}\s+(.*)$/);
    if (hm) out.push(`<b>${inline(hm[1])}</b>`);
    else if (/^\s*[-*+]\s+/.test(l)) out.push(l.replace(/^(\s*)[-*+]\s+(.*)$/, (m, sp, t) => `${sp}• ${inline(t)}`));
    else if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(l)) out.push('──────────');
    else if (/^\s*\|?\s*:?-{3,}/.test(l) && l.includes('|')) continue; // разделитель таблицы
    else out.push(inline(l));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const plain = (html) => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/** Делит markdown на части не длиннее limit, не разрывая блоки кода. */
export function splitMd(md, limit = 3500) {
  const parts = [];
  let cur = '';
  let fence = null; // открытый блок кода в cur
  const lines = String(md).split('\n');
  for (let line of lines) {
    while (line.length > limit) { // очень длинная строка
      const head = line.slice(0, limit);
      line = line.slice(limit);
      if (cur) { parts.push(fence ? `${cur}\n${fence.close}` : cur); cur = fence ? fence.open : ''; }
      parts.push(fence ? `${fence.open}\n${head}\n${fence.close}` : head);
    }
    if (cur.length + line.length + 1 > limit && cur.trim()) {
      parts.push(fence ? `${cur}\n${fence.close}` : cur);
      cur = fence ? fence.open : '';
    }
    cur = cur ? `${cur}\n${line}` : line;
    const f = line.match(/^\s*(```+|~~~+)(.*)$/);
    if (f) fence = fence ? null : { open: line.trim(), close: f[1] };
  }
  if (cur.trim()) parts.push(cur);
  return parts.length ? parts : [''];
}

// ====================== Живой ответ ======================
const TOOL_LABEL = {
  bash: 'Терминал', read_file: 'Чтение', write_file: 'Запись', edit_file: 'Правка',
  list_files: 'Файлы', memory_save: 'Память', memory_delete: 'Память',
};
function toolSummary(name, argsRaw) {
  let a = null;
  try { a = JSON.parse(argsRaw || '{}'); } catch { /* ещё не дописано */ }
  const s = a ? (a.command || a.path || a.text || '') : '';
  const first = String(s).split('\n')[0];
  return first.length > 70 ? `${first.slice(0, 70)}…` : first;
}

class LiveReply {
  constructor(chatId, conv, { replyTo } = {}) {
    this.chatId = chatId;
    this.conv = conv;
    this.replyTo = replyTo;
    this.items = []; // {type:'text', text} | {type:'tool', key, name, args, state, dur} | {type:'note', text}
    this.phase = 'start';
    this.msgIds = [];
    this.sent = [];
    this.last = 0;
    this.timer = null;
    this.flushing = false;
    this.dirty = false;
    this.done = false;
    this.files = false;
    this.typing = setInterval(() => call('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {}), 4500);
    call('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
  }

  lastText() {
    const it = this.items[this.items.length - 1];
    return it?.type === 'text' ? it : null;
  }

  onEvent(ev) {
    const d = ev.data || {};
    switch (ev.type) {
      case 'assistant_start': this.items.push({ type: 'text', text: '' }); this.phase = 'thinking'; this.stepTools = []; break;
      case 'delta': {
        if (d.reasoning) this.phase = 'thinking';
        if (d.content) {
          let t = this.lastText();
          if (!t) { t = { type: 'text', text: '' }; this.items.push(t); }
          t.text += d.content;
          this.phase = 'writing';
        }
        if (d.toolCall) {
          let tool = this.stepTools?.[d.toolCall.index];
          if (!tool) {
            tool = { type: 'tool', state: 'prep' };
            (this.stepTools ||= [])[d.toolCall.index] = tool;
            this.items.push(tool);
          }
          tool.name = d.toolCall.name;
          tool.args = d.toolCall.arguments;
          this.phase = 'tool';
        }
        break;
      }
      case 'assistant_done':
        (d.toolCalls || []).forEach((tc, i) => {
          const tool = this.stepTools?.[i];
          if (tool) { tool.key = tc.id; tool.name = tc.function?.name; tool.args = tc.function?.arguments; }
        });
        this.items = this.items.filter((it) => it.type !== 'text' || it.text.trim());
        break;
      case 'tool_start': {
        const tool = this.items.find((it) => it.type === 'tool' && it.key === d.id);
        if (tool) { tool.state = 'run'; tool.t0 = Date.now(); } else this.items.push({ type: 'tool', key: d.id, name: d.name, args: d.arguments, state: 'run', t0: Date.now() });
        this.phase = 'tool';
        break;
      }
      case 'tool_done': {
        const tool = this.items.find((it) => it.type === 'tool' && it.key === d.id);
        if (tool) {
          tool.state = d.meta?.ok === false || d.meta?.error ? 'fail' : 'ok';
          tool.dur = d.meta?.durationMs ?? (Date.now() - (tool.t0 || Date.now()));
          tool.exit = d.meta?.exitCode;
        }
        this.phase = 'thinking';
        break;
      }
      case 'files_changed': this.files = true; return;
      case 'error': this.items.push({ type: 'note', text: `Ошибка: ${d.message}` }); break;
      case 'notice': this.items.push({ type: 'note', text: d.text }); break;
      case 'run_end': this.finish(); return;
      default: return;
    }
    this.schedule();
  }

  markdown() {
    const parts = [];
    for (const it of this.items) {
      if (it.type === 'text' && it.text.trim()) parts.push(it.text.trim());
      else if (it.type === 'tool') {
        const mark = { prep: '○', run: '◌', ok: '●', fail: '✕' }[it.state] || '○';
        const sum = toolSummary(it.name, it.args);
        let tail = '';
        if (it.state === 'ok') tail = ` · ${(it.dur / 1000).toFixed(1)} с`;
        else if (it.state === 'fail') tail = it.exit != null ? ` · код ${it.exit}` : ' · ошибка';
        else if (it.state === 'run') tail = ' · выполняется';
        parts.push(`${mark} **${TOOL_LABEL[it.name] || it.name || 'Инструмент'}**${sum ? ` \`${sum.replace(/`/g, "'")}\`` : ''}${tail}`);
      } else if (it.type === 'note') parts.push(`_${it.text.replace(/_/g, ' ')}_`);
    }
    // Подряд идущие строки инструментов — без пустых строк между ними.
    return parts.join('\n\n').replace(/(\n\n)(?=[○◌●✕] \*\*)/g, '\n');
  }

  status() {
    if (this.done) return '';
    return { start: 'Начинаю…', thinking: 'Думает…', writing: 'Пишет…', tool: 'Выполняет…' }[this.phase] || '';
  }

  schedule() {
    this.dirty = true;
    if (this.timer || this.flushing) return;
    const wait = Math.max(0, 1100 - (Date.now() - this.last));
    this.timer = setTimeout(() => { this.timer = null; this.flush(); }, wait);
  }

  keyboard() {
    const pub = publicUrl();
    const row1 = [{ text: 'Ответить заново', callback_data: 'regen' }, { text: 'Продолжить', callback_data: 'cont' }];
    const row2 = [];
    if (this.conv.mode === 'agent') row2.push({ text: 'Файлы', callback_data: 'files' });
    if (pub) row2.push({ text: 'Открыть в приложении', web_app: { url: `${pub}/c/${this.conv.id}` } });
    return { inline_keyboard: row2.length ? [row1, row2] : [row1] };
  }

  async flush() {
    if (this.flushing) { this.dirty = true; return; }
    this.flushing = true;
    this.dirty = false;
    this.last = Date.now();
    try {
      const md = this.markdown();
      const pages = splitMd(md || '', 3600);
      const status = this.status();
      for (let i = 0; i < pages.length; i++) {
        const isLast = i === pages.length - 1;
        let html = mdToTg(pages[i]);
        if (isLast && status) html = `${html ? `${html}\n\n` : ''}<i>${esc(status)}</i>`;
        if (!html.trim()) html = this.done ? '<i>Пустой ответ</i>' : '<i>…</i>';
        const markup = isLast && this.done ? this.keyboard() : undefined;
        const key = html + (markup ? '|kb' : '');
        if (this.sent[i] === key) continue;
        await this.put(i, html, markup);
        this.sent[i] = key;
      }
    } catch (e) {
      console.error('[telegram] ответ:', e.message);
    } finally {
      this.flushing = false;
      if (this.dirty && !this.done) this.schedule();
    }
  }

  async put(i, html, markup) {
    const base = { chat_id: this.chatId, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup };
    const attempt = async (payload) => {
      if (this.msgIds[i]) {
        try {
          await call('editMessageText', { ...payload, message_id: this.msgIds[i] });
        } catch (e) {
          if (!/not modified/i.test(e.message)) throw e;
        }
      } else {
        const m = await call('sendMessage', { ...payload, ...(i === 0 && this.replyTo ? { reply_parameters: { message_id: this.replyTo, allow_sending_without_reply: true } } : {}) });
        this.msgIds[i] = m.message_id;
      }
    };
    try {
      await attempt({ ...base, text: html });
    } catch (e) {
      if (!/parse|entit|tag/i.test(e.message)) throw e;
      const { parse_mode: _pm, ...rest } = base;
      await attempt({ ...rest, text: plain(html).slice(0, 4096) || '…' });
    }
  }

  async finish() {
    if (this.done) return;
    this.done = true;
    clearInterval(this.typing);
    clearTimeout(this.timer);
    this.timer = null;
    while (this.flushing) await sleep(100);
    await this.flush();
    activeReplies.delete(this.conv.id);
  }
}
const activeReplies = new Map(); // convId -> LiveReply

function streamRun(chatId, conv, run, replyTo) {
  const live = new LiveReply(chatId, conv, { replyTo });
  activeReplies.set(conv.id, live);
  const sub = subscribe(conv.id, 0, (ev) => live.onEvent(ev));
  if (!sub || sub.run.id !== run.id) live.finish();
}

// ====================== Команды ======================
const HELP = [
  '<b>Агент</b>',
  '',
  'Напишите сообщение, чтобы начать. Можно присылать файлы и фото.',
  '',
  '/new — новый чат',
  '/chats — список чатов',
  '/mode — режим: агент или обычный чат',
  '/model — выбрать модель',
  '/files — файлы',
  '/get <i>путь</i> — прислать файл',
  '/stop — остановить ответ',
  '/retry — ответить заново',
  '/memory — долговременная память',
  '/app — открыть приложение',
  '/invite — пригласить пользователя (владелец)',
  '/users — пользователи (владелец)',
  '/logout — выйти',
].join('\n');

function appButton(convId) {
  const pub = publicUrl();
  if (!pub) return undefined;
  return { inline_keyboard: [[{ text: 'Открыть приложение', web_app: { url: convId ? `${pub}/c/${convId}` : pub } }]] };
}

const send = (chatId, html, extra = {}) => call('sendMessage', {
  chat_id: chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra,
});

function netOf(c) { return sanitizeSettings(c.settings).network; }

async function showFiles(chatId, uid, dir = '/workspace', editId = null) {
  const c = currentConv(uid, { create: false });
  if (!c) return send(chatId, 'Сначала начните чат.');
  if (c.mode !== 'agent') return send(chatId, 'Файлы есть только в режиме агента (/mode).');
  let r;
  try { r = await sandbox.listFiles(c.id, dir, { depth: 1, network: netOf(c) }); } catch (e) { return send(chatId, esc(e.message)); }
  const items = r.items.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1)).slice(0, 40);
  lists.set(uid, { ...(lists.get(uid) || {}), files: items, dir: r.dir || dir });
  const rows = [];
  if ((r.dir || dir) !== '/workspace') rows.push([{ text: '‹ Назад', callback_data: 'fup' }]);
  items.forEach((f, i) => {
    const label = f.type === 'dir' ? `${f.name}/` : `${f.name} · ${fmtSize(f.size)}`;
    rows.push([{ text: label.slice(0, 60), callback_data: `f:${i}` }]);
  });
  const text = `<b>${esc(r.dir || dir)}</b>\n${items.length ? 'Нажмите на файл, чтобы получить его, или на папку, чтобы открыть.' : 'Папка пуста.'}`;
  const markup = { inline_keyboard: rows };
  if (editId) return call('editMessageText', { chat_id: chatId, message_id: editId, text, parse_mode: 'HTML', reply_markup: markup }).catch(() => {});
  return send(chatId, text, { reply_markup: markup });
}

const fmtSize = (n) => (n < 1024 ? `${n} Б` : n < 1048576 ? `${(n / 1024).toFixed(1)} КБ` : `${(n / 1048576).toFixed(1)} МБ`);

async function sendFile(chatId, uid, p) {
  const c = currentConv(uid, { create: false });
  if (!c) return send(chatId, 'Сначала начните чат.');
  call('sendChatAction', { chat_id: chatId, action: 'upload_document' }).catch(() => {});
  try {
    const r = await sandbox.readFileBytes(c.id, p, { maxBytes: 49 * 1024 * 1024, restrictToWorkspace: true, network: netOf(c) });
    if (r.truncated) return send(chatId, 'Файл больше 49 МБ: Telegram не позволит его отправить. Скачайте его в приложении.', { reply_markup: appButton(c.id) });
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('document', new Blob([r.data]), path.posix.basename(r.path) || 'file');
    form.append('caption', r.path);
    return await call('sendDocument', {}, { form });
  } catch (e) {
    return send(chatId, esc(e.message));
  }
}

async function chooseModel(chatId, uid) {
  let models = [];
  try { models = (await listModels()).map((m) => m.id).filter((id) => !/embedding|harrier|ocr|decider/i.test(id)); } catch (e) { return send(chatId, esc(e.message)); }
  models = models.slice(0, 30);
  lists.set(uid, { ...(lists.get(uid) || {}), models });
  const c = currentConv(uid);
  const rows = [];
  for (let i = 0; i < models.length; i += 2) {
    rows.push(models.slice(i, i + 2).map((m, j) => ({ text: `${m === c.model ? '● ' : ''}${m.split('/').pop()}`.slice(0, 40), callback_data: `md:${i + j}` })));
  }
  return send(chatId, `Модель этого чата: <code>${esc(c.model)}</code>`, { reply_markup: { inline_keyboard: rows } });
}

async function chooseChat(chatId, uid) {
  const list = conversations.list(userIdFor(uid)).slice(0, 10);
  if (!list.length) return send(chatId, 'Чатов пока нет. Просто напишите сообщение.');
  const cur = userState(uid).conv;
  const rows = list.map((c) => [{ text: `${c.id === cur ? '● ' : ''}${c.title}`.slice(0, 60), callback_data: `c:${c.id}` }]);
  rows.push([{ text: 'Новый чат', callback_data: 'new' }]);
  return send(chatId, '<b>Последние чаты</b>', { reply_markup: { inline_keyboard: rows } });
}

function modeKeyboard(c) {
  return { inline_keyboard: [[
    { text: `${c.mode === 'agent' ? '● ' : ''}Агент`, callback_data: 'm:agent' },
    { text: `${c.mode === 'chat' ? '● ' : ''}Чат`, callback_data: 'm:chat' },
  ]] };
}

function startRunFor(chatId, uid, fn, replyTo) {
  const c = currentConv(uid);
  if (activeRun(c.id)) {
    return send(chatId, 'Агент ещё отвечает в этом чате.', { reply_markup: { inline_keyboard: [[{ text: 'Остановить', callback_data: 'stop' }]] } });
  }
  try {
    const run = fn(c);
    streamRun(chatId, conversations.getOwned(c.id, userIdFor(uid)), run, replyTo);
  } catch (e) {
    return send(chatId, esc(e.message));
  }
  return null;
}

async function download(fileId, maxBytes) {
  const f = await call('getFile', { file_id: fileId });
  if (f.file_size && f.file_size > maxBytes) throw new Error(`Файл слишком большой (${fmtSize(f.file_size)})`);
  const res = await fetch(`${T.apiBase}/file/bot${T.token}/${f.file_path}`);
  if (!res.ok) throw new Error(`Не удалось скачать файл (${res.status})`);
  return { buf: Buffer.from(await res.arrayBuffer()), filePath: f.file_path };
}

const TEXT_EXT = /\.(txt|md|csv|tsv|json|jsonl|xml|html?|css|js|mjs|ts|py|rb|go|rs|java|c|h|cpp|php|sh|ya?ml|toml|ini|sql|log)$/i;

async function onMessage(msg) {
  const chatId = msg.chat.id;
  const uid = msg.from?.id;
  if (msg.chat.type !== 'private' || !uid) return;
  const text = (msg.text || msg.caption || '').trim();
  const [cmdRaw, ...rest] = text.startsWith('/') ? text.split(/\s+/) : [''];
  const cmd = cmdRaw.replace(/@\w+$/, '').toLowerCase();
  const arg = rest.join(' ').trim();

  if (cmd === '/login') {
    call('deleteMessage', { chat_id: chatId, message_id: msg.message_id }).catch(() => {});
    const fake = { socket: { remoteAddress: `tg:${uid}` }, headers: {} };
    const wait = loginBlockedFor(fake);
    if (wait) return send(chatId, `Слишком много попыток. Подождите ${Math.ceil(wait / 60)} мин.`);
    if (!passwordMatches(arg)) { recordLoginFailure(fake); return send(chatId, 'Неверный пароль.'); }
    recordLoginSuccess(fake);
    linkOwner(uid);
    return send(chatId, `Готово, доступ открыт.\n\n${HELP}`, { reply_markup: appButton() });
  }
  if (!isAllowed(uid) && cmd === '/start' && /^[\w-]{10,40}$/.test(arg)) {
    if (!useInvite(arg)) return send(chatId, 'Приглашение недействительно или уже использовано.');
    addMember(uid, [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') || msg.from.username);
    return send(chatId, `Добро пожаловать!\n\n${HELP}`, { reply_markup: appButton() });
  }
  if (!isAllowed(uid)) {
    return send(chatId, 'Это приватный бот. Доступ — по приглашению владельца.');
  }

  switch (cmd) {
    case '/start': case '/help':
      return send(chatId, HELP, { reply_markup: appButton(userState(uid).conv) });
    case '/app':
      return publicUrl() ? send(chatId, 'Приложение откроется прямо в Telegram.', { reply_markup: appButton(userState(uid).conv) }) : send(chatId, 'Публичный адрес ещё не готов.');
    case '/logout':
      revoke(uid);
      setUserState(uid, { conv: null });
      return send(chatId, 'Вы вышли. Чтобы вернуться, понадобится новое приглашение или пароль.');
    case '/invite': {
      if (!isOwnerTg(uid)) return send(chatId, 'Приглашать может только владелец.');
      const link = `https://t.me/${me.username}?start=${createInvite()}`;
      return send(chatId, `Одноразовое приглашение на 7 дней:\n${esc(link)}\n\nУ приглашённого будут свои чаты и память. Ваши данные ему недоступны.`);
    }
    case '/users': {
      if (!isOwnerTg(uid)) return send(chatId, 'Список пользователей доступен только владельцу.');
      const names = store.get('tg_names', {}) || {};
      const ids = [...memberTgIds()];
      if (!ids.length) return send(chatId, 'Других пользователей нет. Пригласить: /invite');
      const fixed = new Set(T.allowed);
      return send(chatId, '<b>Пользователи</b>', { reply_markup: { inline_keyboard: ids.map((id) => [
        { text: `${names[id] || id}${fixed.has(id) ? ' (из настроек)' : ''} · отозвать`.slice(0, 60), callback_data: `rv:${id}` },
      ]) } });
    }
    case '/new': {
      const mode = /чат|chat/i.test(arg) ? 'chat' : /агент|agent/i.test(arg) ? 'agent' : undefined;
      const c = createConversation(userIdFor(uid), { mode });
      setUserState(uid, { conv: c.id });
      pending.delete(uid);
      return send(chatId, `Новый чат · ${c.mode === 'agent' ? 'агент' : 'чат'} · <code>${esc(c.model)}</code>`, { reply_markup: modeKeyboard(c) });
    }
    case '/chats': return chooseChat(chatId, uid);
    case '/mode': { const c = currentConv(uid); return send(chatId, 'Режим этого чата:', { reply_markup: modeKeyboard(c) }); }
    case '/model': return chooseModel(chatId, uid);
    case '/files': return showFiles(chatId, uid, arg || '/workspace');
    case '/get':
      if (!arg) return send(chatId, 'Укажите путь: <code>/get /workspace/report.pdf</code>');
      return sendFile(chatId, uid, arg);
    case '/stop': {
      const c = currentConv(uid, { create: false });
      return send(chatId, c && stopRun(c.id) ? 'Останавливаю…' : 'Сейчас ничего не выполняется.');
    }
    case '/retry': return startRunFor(chatId, uid, (c) => regenerate(c.id));
    case '/memory': {
      const list = memories.list(userIdFor(uid));
      return send(chatId, list.length ? `<b>Память</b>\n${list.map((m) => `• ${esc(m.text)}`).join('\n')}`.slice(0, 4000) : 'Память пуста.');
    }
    default: break;
  }
  if (cmd) return send(chatId, 'Неизвестная команда. /help — список команд.');

  // ----- Обычное сообщение, фото, файл -----
  const c = currentConv(uid);
  const p = pending.get(uid) || { images: [], notes: [] };
  try {
    if (msg.photo?.length) {
      const ph = msg.photo[msg.photo.length - 1];
      const { buf } = await download(ph.file_id, 6 * 1024 * 1024);
      p.images.push(`data:image/jpeg;base64,${buf.toString('base64')}`);
    } else if (msg.document) {
      const name = (msg.document.file_name || 'file').replace(/[/\\]/g, '_').replace(/^\.+/, '_').slice(0, 120);
      const { buf } = await download(msg.document.file_id, 20 * 1024 * 1024);
      if (c.mode === 'agent') {
        const saved = await sandbox.writeFileBytes(c.id, `/workspace/uploads/${name}`, buf, { restrictToWorkspace: true, network: netOf(c) });
        p.notes.push(`Загружен файл: ${saved} (${fmtSize(buf.length)})`);
      } else if (TEXT_EXT.test(name) && buf.length <= 400 * 1024) {
        p.notes.push(`Файл ${name}:\n\`\`\`\n${buf.toString('utf8')}\n\`\`\``);
      } else {
        return send(chatId, 'В режиме обычного чата можно присылать только текстовые файлы до 400 КБ. Переключитесь на агента: /mode');
      }
    } else if (msg.voice || msg.audio || msg.video || msg.sticker) {
      return send(chatId, 'Такие сообщения пока не поддерживаются. Пришлите текст, фото или файл.');
    }
  } catch (e) {
    return send(chatId, esc(e.message));
  }

  if (!text) {
    pending.set(uid, p);
    return send(chatId, 'Вложение добавлено. Напишите, что с ним сделать.');
  }
  pending.delete(uid);
  const content = [text, ...p.notes].join('\n\n');
  let userContent;
  try { userContent = buildUserContent({ content, images: p.images }); } catch (e) { return send(chatId, esc(e.message)); }
  return startRunFor(chatId, uid, (cv) => postMessage(cv.id, userContent), msg.message_id);
}

async function onCallback(q) {
  const uid = q.from.id;
  const chatId = q.message?.chat.id;
  const data = q.data || '';
  const answer = (text) => call('answerCallbackQuery', { callback_query_id: q.id, text }).catch(() => {});
  if (!chatId || !isAllowed(uid)) return answer('Нет доступа');
  const editMarkup = (markup) => call('editMessageReplyMarkup', { chat_id: chatId, message_id: q.message.message_id, reply_markup: markup }).catch(() => {});

  if (data === 'regen') { answer(); return startRunFor(chatId, uid, (c) => regenerate(c.id)); }
  if (data === 'cont') { answer(); return startRunFor(chatId, uid, (c) => continueConversation(c.id)); }
  if (data === 'stop') { const c = currentConv(uid, { create: false }); answer(c && stopRun(c.id) ? 'Останавливаю' : 'Уже остановлено'); return null; }
  if (data === 'new') { answer(); return onMessage({ ...q.message, from: q.from, text: '/new' }); }
  if (data === 'files') { answer(); return showFiles(chatId, uid); }
  if (data === 'fup') {
    answer();
    const dir = lists.get(uid)?.dir || '/workspace';
    return showFiles(chatId, uid, path.posix.dirname(dir), q.message.message_id);
  }
  if (data.startsWith('f:')) {
    const f = lists.get(uid)?.files?.[Number(data.slice(2))];
    if (!f) return answer('Список устарел, откройте /files заново');
    answer();
    return f.type === 'dir' ? showFiles(chatId, uid, f.path, q.message.message_id) : sendFile(chatId, uid, f.path);
  }
  if (data.startsWith('rv:')) {
    if (!isOwnerTg(uid)) return answer('Нет доступа');
    const id = data.slice(3);
    if (T.allowed.includes(id)) return answer('Этот пользователь задан в TELEGRAM_ALLOWED_USERS — уберите его оттуда');
    revoke(id);
    return answer('Доступ отозван');
  }
  if (data.startsWith('c:')) {
    const c = conversations.getOwned(data.slice(2), userIdFor(uid));
    if (!c) return answer('Чат не найден');
    setUserState(uid, { conv: c.id });
    answer(`Открыт: ${c.title}`.slice(0, 190));
    const last = [...messages.list(c.id)].reverse().find((m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim());
    return send(chatId, `<b>${esc(c.title)}</b>\n${last ? esc(last.content.slice(0, 600)) + (last.content.length > 600 ? '…' : '') : 'Пока без ответов.'}`, { reply_markup: appButton(c.id) });
  }
  if (data.startsWith('m:')) {
    const mode = data.slice(2) === 'chat' ? 'chat' : 'agent';
    const c = conversations.update(currentConv(uid).id, { mode });
    answer(mode === 'agent' ? 'Режим: агент' : 'Режим: чат');
    return editMarkup(modeKeyboard(c));
  }
  if (data.startsWith('md:')) {
    const m = lists.get(uid)?.models?.[Number(data.slice(3))];
    if (!m) return answer('Список устарел, откройте /model заново');
    conversations.update(currentConv(uid).id, { model: m });
    answer(`Модель: ${m}`.slice(0, 190));
    return call('editMessageText', { chat_id: chatId, message_id: q.message.message_id, text: `Модель этого чата: <code>${esc(m)}</code>`, parse_mode: 'HTML' }).catch(() => {});
  }
  return answer();
}

// ====================== Запуск ======================
async function syncMenu() {
  const url = publicUrl();
  if (url === menuUrl) return;
  try {
    await call('setChatMenuButton', {
      menu_button: url ? { type: 'web_app', text: 'Приложение', web_app: { url } } : { type: 'commands' },
    });
    menuUrl = url;
    if (url) console.log(`[telegram] кнопка Mini App → ${url}`);
  } catch (e) { console.error('[telegram] меню:', e.message); }
}

export async function start() {
  if (running) return;
  me = await call('getMe');
  running = true;
  console.log(`[telegram] бот @${me.username} запущен`);
  await call('deleteWebhook', { drop_pending_updates: false }).catch(() => {});
  await call('setMyCommands', {
    commands: [
      ['new', 'Новый чат'], ['chats', 'Список чатов'], ['mode', 'Агент или обычный чат'], ['model', 'Выбрать модель'],
      ['files', 'Файлы'], ['stop', 'Остановить ответ'], ['retry', 'Ответить заново'], ['memory', 'Память'],
      ['app', 'Открыть приложение'], ['help', 'Помощь'],
    ].map(([command, description]) => ({ command, description })),
  }).catch(() => {});
  await call('setMyDescription', { description: 'Личный ИИ-агент.' }).catch(() => {});
  syncMenu();
  const menuTimer = setInterval(syncMenu, 20000);
  menuTimer.unref();

  let offset = store.get('tg_offset', 0) || 0;
  (async () => {
    while (running) {
      pollAbort = new AbortController();
      let updates = [];
      try {
        updates = await call('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'callback_query'] }, { signal: pollAbort.signal, retries: 0 });
      } catch (e) {
        if (!running) break;
        if (e.code === 409) console.warn('[telegram] getUpdates: другой экземпляр бота ещё работает, жду');
        else console.error('[telegram] getUpdates:', e.message);
        await sleep(e.code === 409 ? 5000 : 3000);
        continue;
      }
      for (const u of updates) {
        offset = u.update_id + 1;
        store.set('tg_offset', offset);
        const job = u.message ? onMessage(u.message) : u.callback_query ? onCallback(u.callback_query) : null;
        Promise.resolve(job).catch((e) => console.error('[telegram] обработка:', e.message));
      }
    }
  })();
}

export function stop() {
  running = false;
  pollAbort?.abort();
  for (const r of activeReplies.values()) clearInterval(r.typing);
}
