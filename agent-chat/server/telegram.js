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
  createConversation, buildUserContent, postMessage, regenerate, continueConversation, publicUrl, defaults, saveDefaults,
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
  list_files: 'Файлы', memory_save: 'Память', memory_delete: 'Память', spawn_agents: 'Субагенты',
};
function toolSummary(name, argsRaw) {
  let a = null;
  try { a = JSON.parse(argsRaw || '{}'); } catch { /* ещё не дописано */ }
  const s = a ? (a.command || a.path || a.text || '') : '';
  const first = String(s).split('\n')[0];
  return first.length > 70 ? `${first.slice(0, 70)}…` : first;
}

const AGENT_MARK = { run: '◌', ok: '●', fail: '✕', stopped: '✕' };
function agentLines(agents) {
  return agents.map((a, i) => {
    const bits = [];
    if (a.status === 'run') bits.push(a.current ? `\`${String(a.current).slice(0, 60).replace(/`/g, "'")}\`` : 'работает');
    else bits.push({ ok: 'готово', fail: 'ошибка', stopped: 'остановлен' }[a.status] || '');
    if (a.steps) bits.push(`шагов ${a.steps}`);
    if (a.status !== 'run' && a.durationMs) bits.push(`${Math.round(a.durationMs / 1000)} с`);
    return `      ${AGENT_MARK[a.status] || '○'} ${i + 1}. ${String(a.name || '').replace(/[*_`]/g, '')} · ${bits.filter(Boolean).join(' · ')}`;
  }).join('\n');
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
      case 'subagents': {
        const tool = this.items.find((it) => it.type === 'tool' && it.key === d.id);
        if (tool) tool.agents = d.agents;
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
        let line = `${mark} **${TOOL_LABEL[it.name] || it.name || 'Инструмент'}**${sum ? ` \`${sum.replace(/`/g, "'")}\`` : ''}${tail}`;
        if (it.name === 'spawn_agents' && Array.isArray(it.agents)) line += `\n${agentLines(it.agents)}`;
        parts.push(line);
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

  /** Кнопки под последней частью ответа: во время работы — «Остановить», после — действия. */
  rows() {
    if (!this.done) return [[{ text: 'Остановить', cb: `stop:${this.conv.id}` }]];
    const row2 = [];
    if (this.conv.mode === 'agent') row2.push({ text: 'Файлы', cb: 'files' });
    row2.push({ text: 'Меню', cb: 'v:home' });
    return [
      [{ text: 'Ответить заново', cb: 'regen' }, { text: 'Продолжить', cb: 'cont' }],
      row2,
      [{ text: 'Открыть в приложении', app: `/c/${this.conv.id}` }],
    ];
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
        const rows = isLast ? this.rows() : null;
        const key = `${html}|${isLast ? (this.done ? 'done' : 'run') : ''}`;
        if (this.sent[i] === key) continue;
        await this.put(i, html, rows ? render(rows) : { inline_keyboard: [] });
        this.sent[i] = key;
        if (rows && this.done) track(this.chatId, this.msgIds[i], rows);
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

// ====================== Интерфейс бота ======================
// Меню и разделы — одно сообщение с инлайн-кнопками, которое редактируется на месте.
// Кнопки описываются как {text, cb} (callback), {text, app: '/путь'} (Mini App) или {text, url}.

const send = (chatId, html, extra = {}) => call('sendMessage', {
  chat_id: chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra,
});

// ----- Кнопки приложения, переживающие смену адреса -----
// Адрес сервера меняется при перезапуске. Кнопки web_app храним шаблоном (только путь)
// и после смены адреса переписываем их в последних сообщениях, чтобы они не вели в никуда.
const APP_MSGS = 'tg_app_msgs';
const MAX_TRACKED = 150;

function appUrl(p = '') {
  const pub = publicUrl();
  return /^https:\/\//.test(pub) ? `${pub}${p}` : ''; // Telegram открывает Mini App только по https
}
function render(rows) {
  return {
    inline_keyboard: rows.map((r) => r.map((b) => {
      if (b.app !== undefined) { const u = appUrl(b.app); return u ? { text: b.text, web_app: { url: u } } : null; }
      if (b.url) return { text: b.text, url: b.url };
      return { text: b.text, callback_data: b.cb };
    }).filter(Boolean)).filter((r) => r.length),
  };
}
const hasApp = (rows) => rows.some((r) => r.some((b) => b.app !== undefined));
function track(chatId, msgId, rows) {
  if (!msgId) return;
  let list = (store.get(APP_MSGS, []) || []).filter((x) => !(x.c === chatId && x.m === msgId));
  if (hasApp(rows)) list.push({ c: chatId, m: msgId, r: rows });
  if (list.length > MAX_TRACKED) list = list.slice(-MAX_TRACKED);
  store.set(APP_MSGS, list);
}
async function refreshAppButtons() {
  const list = store.get(APP_MSGS, []) || [];
  const keep = [];
  for (const x of list) {
    try {
      await call('editMessageReplyMarkup', { chat_id: x.c, message_id: x.m, reply_markup: render(x.r) }, { retries: 1 });
      keep.push(x);
    } catch (e) {
      if (/not modified/i.test(e.message)) keep.push(x); // иначе сообщение удалено или недоступно
    }
    await sleep(60);
  }
  store.set(APP_MSGS, keep);
}

/** Показать раздел: отредактировать сообщение editId или отправить новое. */
async function ui(chatId, html, rows, editId = null) {
  const reply_markup = render(rows);
  let msgId = editId;
  if (editId) {
    try {
      await call('editMessageText', { chat_id: chatId, message_id: editId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup });
    } catch (e) {
      if (!/not modified/i.test(e.message)) msgId = null;
    }
  }
  if (!msgId) msgId = (await send(chatId, html, { reply_markup }))?.message_id;
  track(chatId, msgId, rows);
  return msgId;
}

function netOf(c) { return sanitizeSettings(c.settings).network; }
const fmtSize = (n) => (n < 1024 ? `${n} Б` : n < 1048576 ? `${(n / 1024).toFixed(1)} КБ` : `${(n / 1048576).toFixed(1)} МБ`);
const shortM = (m) => String(m || '').split('/').pop();
const MODE_LABEL = { agent: 'Агент', chat: 'Чат' };
const EFFORT_LABEL = { default: 'авто', none: 'выкл', minimal: 'минимум', low: 'низкая', medium: 'средняя', high: 'высокая', xhigh: 'очень высокая', max: 'максимум' };
const EFFORT_CYCLE = ['default', 'low', 'medium', 'high'];
const STEPS_CYCLE = [30, 60, 120, 200];
const BACK = { text: '‹ Меню', cb: 'v:home' };

const HELP = [
  '<b>Как пользоваться</b>',
  '',
  'Пишите задачу обычным сообщением. Можно присылать фото и файлы: вложение без подписи ждёт следующего сообщения.',
  '',
  '/menu — меню',
  '/new — новый чат',
  '/chats — список чатов',
  '/model — модель',
  '/settings — настройки чата',
  '/files — файлы чата',
  '/get <i>путь</i> — прислать файл',
  '/memory — долговременная память',
  '/stop — остановить ответ',
  '/retry — ответить заново',
  '/app — открыть приложение',
  '/invite, /users — приглашения и пользователи (владелец)',
  '/logout — выйти',
].join('\n');

// ----- Разделы -----
function viewHome(uid) {
  const owner = userIdFor(uid);
  const c = currentConv(uid, { create: false });
  const d = defaults(owner);
  const mode = c ? c.mode : d.mode;
  const model = c ? c.model : d.model;
  const s = c ? sanitizeSettings(c.settings) : d.settings;
  const lines = [
    '<b>Агент</b>',
    '',
    `Чат: <b>${c ? esc(c.title) : 'новый'}</b>`,
    `Режим: ${MODE_LABEL[mode]} · модель <code>${esc(shortM(model))}</code>`,
  ];
  if (mode === 'agent') lines.push(`Интернет: ${s.network ? 'включён' : 'выключен'}`);
  if (c && activeRun(c.id)) lines.push('', '<i>Сейчас выполняется задача.</i>');
  lines.push('', 'Напишите сообщение, чтобы начать.');
  const rows = [
    [{ text: 'Новый чат', cb: 'new' }, { text: 'Чаты', cb: 'v:chats:0' }],
    [{ text: `Режим: ${MODE_LABEL[mode]}`, cb: 'mode' }, { text: `Модель: ${shortM(model)}`.slice(0, 40), cb: 'v:model' }],
    [{ text: 'Файлы', cb: 'fls' }, { text: 'Память', cb: 'v:mem' }, { text: 'Настройки', cb: 'v:set' }],
  ];
  if (c && activeRun(c.id)) rows.push([{ text: 'Остановить задачу', cb: 'stop' }]);
  rows.push([{ text: 'Открыть приложение', app: c ? `/c/${c.id}` : '/' }]);
  if (owner === OWNER) rows.push([{ text: 'Пользователи', cb: 'v:users' }, { text: 'Пригласить', cb: 'invite' }]);
  return { html: lines.join('\n'), rows };
}

const PER_PAGE = 8;
function viewChats(uid, page = 0) {
  const list = conversations.list(userIdFor(uid));
  if (!list.length) return { html: '<b>Чаты</b>\n\nЧатов пока нет. Просто напишите сообщение.', rows: [[{ text: 'Новый чат', cb: 'new' }], [BACK]] };
  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const cur = userState(uid).conv;
  const rows = list.slice(p * PER_PAGE, (p + 1) * PER_PAGE).map((c) => [{
    text: `${c.id === cur ? '● ' : ''}${c.pinned ? '[*] ' : ''}${c.title}`.slice(0, 60), cb: `ch:${c.id}`,
  }]);
  if (pages > 1) {
    rows.push([
      { text: p > 0 ? '‹' : ' ', cb: p > 0 ? `v:chats:${p - 1}` : 'noop' },
      { text: `${p + 1} / ${pages}`, cb: 'noop' },
      { text: p < pages - 1 ? '›' : ' ', cb: p < pages - 1 ? `v:chats:${p + 1}` : 'noop' },
    ]);
  }
  rows.push([{ text: 'Новый чат', cb: 'new' }, BACK]);
  return { html: `<b>Чаты</b> · ${list.length}\n\nВыберите чат, чтобы продолжить его или управлять им.`, rows };
}

function lastAnswer(convId) {
  const m = [...messages.list(convId)].reverse().find((x) => x.role === 'assistant' && typeof x.content === 'string' && x.content.trim());
  return m ? m.content.trim() : '';
}
function viewChat(uid, id) {
  const c = conversations.getOwned(id, userIdFor(uid));
  if (!c) return null;
  const cur = userState(uid).conv === c.id;
  const ans = lastAnswer(c.id);
  const when = new Date(c.updated_at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
  const html = [
    `<b>${esc(c.title)}</b>`,
    `${MODE_LABEL[c.mode]} · <code>${esc(shortM(c.model))}</code> · ${esc(when)}`,
    '',
    ans ? `<blockquote expandable>${esc(ans.slice(0, 700))}${ans.length > 700 ? '…' : ''}</blockquote>` : '<i>Пока без ответов.</i>',
  ].join('\n');
  const rows = [
    [cur ? { text: '● Текущий чат', cb: 'noop' } : { text: 'Продолжить этот чат', cb: `op:${c.id}` }],
    [{ text: 'Переименовать', cb: `rn:${c.id}` }, { text: c.pinned ? 'Открепить' : 'Закрепить', cb: `pn:${c.id}` }, { text: 'Удалить', cb: `dl:${c.id}` }],
    [{ text: 'Открыть в приложении', app: `/c/${c.id}` }],
    [{ text: '‹ К списку', cb: 'v:chats:0' }, BACK],
  ];
  return { html, rows };
}

let modelCache = { at: 0, list: [] };
async function chatModels() {
  if (Date.now() - modelCache.at < 10 * 60 * 1000 && modelCache.list.length) return modelCache.list;
  const list = (await listModels()).map((m) => m.id).filter((id) => !/embedding|harrier|ocr|decider/i.test(id)).slice(0, 40);
  modelCache = { at: Date.now(), list };
  return list;
}
async function viewModel(uid) {
  const c = currentConv(uid);
  const models = await chatModels();
  lists.set(uid, { ...(lists.get(uid) || {}), models });
  const rows = [];
  for (let i = 0; i < models.length; i += 2) {
    rows.push(models.slice(i, i + 2).map((m, j) => ({ text: `${m === c.model ? '● ' : ''}${shortM(m)}`.slice(0, 40), cb: `md:${i + j}` })));
  }
  rows.push([BACK]);
  return { html: `<b>Модель</b>\n\nСейчас: <code>${esc(c.model)}</code>\nВыбор применяется к этому чату и к новым чатам.`, rows };
}

function viewSettings(uid) {
  const c = currentConv(uid);
  const s = sanitizeSettings(c.settings);
  const rows = [];
  if (c.mode === 'agent') {
    rows.push([{ text: `Интернет: ${s.network ? 'включён' : 'выключен'}`, cb: 'st:net' }]);
    rows.push([{ text: `Шагов агента: ${s.max_steps}`, cb: 'st:steps' }]);
  }
  rows.push([{ text: `Глубина рассуждений: ${EFFORT_LABEL[s.reasoning_effort] || s.reasoning_effort}`, cb: 'st:eff' }]);
  rows.push([{ text: `Режим: ${MODE_LABEL[c.mode]}`, cb: 'st:mode' }]);
  rows.push([BACK]);
  return { html: `<b>Настройки</b>\nЧат «${esc(c.title)}»\n\nНажатие переключает значение. Настройки применяются к этому чату и к новым чатам.`, rows };
}

function viewMemory(uid) {
  const list = memories.list(userIdFor(uid));
  if (!list.length) return { html: '<b>Память</b>\n\nПамять пуста. Агент запоминает то, что вы просите запомнить.', rows: [[BACK]] };
  const shown = list.slice(0, 30);
  const html = `<b>Память</b> · ${list.length}\n\n${shown.map((m, i) => `${i + 1}. ${esc(m.text)}`).join('\n')}`.slice(0, 3800);
  const rows = [];
  for (let i = 0; i < shown.length; i += 5) {
    rows.push(shown.slice(i, i + 5).map((m, j) => ({ text: `✕ ${i + j + 1}`, cb: `mx:${m.id}` })));
  }
  rows.push([{ text: 'Очистить всё', cb: 'mclr' }, BACK]);
  return { html, rows };
}

function viewUsers(uid) {
  if (!isOwnerTg(uid)) return null;
  const names = store.get('tg_names', {}) || {};
  const ids = [...memberTgIds()];
  const fixed = new Set(T.allowed);
  const rows = ids.map((id) => [{ text: `${names[id] || id}${fixed.has(id) ? ' (из настроек)' : ''} · отозвать`.slice(0, 60), cb: `rv:${id}` }]);
  rows.push([{ text: 'Пригласить', cb: 'invite' }, BACK]);
  return { html: `<b>Пользователи</b> · ${ids.length}\n\n${ids.length ? 'У каждого свои чаты, файлы и память. Нажмите, чтобы отозвать доступ.' : 'Других пользователей нет.'}`, rows };
}

async function show(chatId, uid, view, editId = null) {
  const [name, arg] = view.split(':');
  let v;
  switch (name) {
    case 'home': v = viewHome(uid); break;
    case 'chats': v = viewChats(uid, Number(arg) || 0); break;
    case 'model': v = await viewModel(uid); break;
    case 'set': v = viewSettings(uid); break;
    case 'mem': v = viewMemory(uid); break;
    case 'users': v = viewUsers(uid); break;
    default: v = null;
  }
  if (!v) return null;
  return ui(chatId, v.html, v.rows, editId);
}

// ----- Файлы -----
async function showFiles(chatId, uid, dir = '/workspace', editId = null) {
  const c = currentConv(uid, { create: false });
  if (!c) return ui(chatId, 'Сначала начните чат.', [[BACK]], editId);
  if (c.mode !== 'agent') return ui(chatId, 'Файлы есть только в режиме агента.', [[{ text: 'Включить режим агента', cb: 'm:agent' }], [BACK]], editId);
  let r;
  try { r = await sandbox.listFiles(c.id, dir, { depth: 1, network: netOf(c) }); } catch (e) { return ui(chatId, esc(e.message), [[BACK]], editId); }
  const items = r.items.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1)).slice(0, 40);
  const cwd = r.dir || dir;
  lists.set(uid, { ...(lists.get(uid) || {}), files: items, dir: cwd });
  const rows = items.map((f, i) => [{ text: (f.type === 'dir' ? `${f.name}/` : `${f.name} · ${fmtSize(f.size)}`).slice(0, 60), cb: `f:${i}` }]);
  const nav = [];
  if (cwd !== '/workspace') nav.push({ text: '‹ Назад', cb: 'fup' });
  nav.push({ text: 'Обновить', cb: 'frf' });
  rows.push(nav);
  rows.push([{ text: 'Открыть в приложении', app: `/c/${c.id}` }, BACK]);
  const text = `<b>${esc(cwd)}</b>\n${items.length ? 'Файл — прислать, папка — открыть.' : 'Папка пуста.'}`;
  return ui(chatId, text, rows, editId);
}

async function sendFile(chatId, uid, p) {
  const c = currentConv(uid, { create: false });
  if (!c) return send(chatId, 'Сначала начните чат.');
  call('sendChatAction', { chat_id: chatId, action: 'upload_document' }).catch(() => {});
  try {
    const r = await sandbox.readFileBytes(c.id, p, { maxBytes: 49 * 1024 * 1024, restrictToWorkspace: true, network: netOf(c) });
    if (r.truncated) return ui(chatId, 'Файл больше 49 МБ: Telegram не позволит его отправить. Скачайте его в приложении.', [[{ text: 'Открыть в приложении', app: `/c/${c.id}` }]]);
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('document', new Blob([r.data]), path.posix.basename(r.path) || 'file');
    form.append('caption', r.path);
    return await call('sendDocument', {}, { form });
  } catch (e) {
    return send(chatId, esc(e.message));
  }
}

// ----- Приглашение -----
// Ссылку не показываем: кнопка открывает окно «Поделиться», где владелец выбирает, кому отправить.
function sendInvite(chatId) {
  const link = `https://t.me/${me.username}?start=${createInvite()}`;
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent('Приглашение в ИИ-агента')}`;
  return ui(chatId, '<b>Приглашение создано</b>\n\nОдноразовое, действует 7 дней. У приглашённого будут свои чаты, файлы и память, ваши данные ему недоступны.',
    [[{ text: 'Отправить приглашение', url: share }], [BACK]]);
}

// ----- Действия -----
function startRunFor(chatId, uid, fn, replyTo) {
  const c = currentConv(uid);
  if (activeRun(c.id)) {
    return ui(chatId, 'Агент ещё отвечает в этом чате.', [[{ text: 'Остановить', cb: 'stop' }]]);
  }
  try {
    const run = fn(c);
    streamRun(chatId, conversations.getOwned(c.id, userIdFor(uid)), run, replyTo);
  } catch (e) {
    return send(chatId, esc(e.message));
  }
  return null;
}

function newChat(uid, mode) {
  const c = createConversation(userIdFor(uid), { mode });
  setUserState(uid, { conv: c.id });
  pending.delete(uid);
  inputs.delete(uid);
  return c;
}

/** Изменить настройки текущего чата и запомнить их для новых чатов. */
function patchChat(uid, patch) {
  const owner = userIdFor(uid);
  const c = currentConv(uid);
  const upd = {};
  if (patch.mode) upd.mode = patch.mode;
  if (patch.model) upd.model = patch.model;
  if (patch.settings) upd.settings = sanitizeSettings(patch.settings, sanitizeSettings(c.settings));
  const nc = conversations.update(c.id, upd);
  const d = defaults(owner);
  saveDefaults(owner, { mode: nc.mode, model: nc.model, settings: upd.settings || d.settings });
  return nc;
}

async function download(fileId, maxBytes) {
  const f = await call('getFile', { file_id: fileId });
  if (f.file_size && f.file_size > maxBytes) throw new Error(`Файл слишком большой (${fmtSize(f.file_size)})`);
  const res = await fetch(`${T.apiBase}/file/bot${T.token}/${f.file_path}`);
  if (!res.ok) throw new Error(`Не удалось скачать файл (${res.status})`);
  return { buf: Buffer.from(await res.arrayBuffer()), filePath: f.file_path };
}

const TEXT_EXT = /\.(txt|md|csv|tsv|json|jsonl|xml|html?|css|js|mjs|ts|py|rb|go|rs|java|c|h|cpp|php|sh|ya?ml|toml|ini|sql|log)$/i;
// Ожидание текстового ввода (переименование чата): uid -> {type, id, msgId}
const inputs = new Map();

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
    await send(chatId, 'Готово, доступ открыт.');
    return show(chatId, uid, 'home');
  }
  if (!isAllowed(uid) && cmd === '/start' && /^[\w-]{10,40}$/.test(arg)) {
    if (!useInvite(arg)) return send(chatId, 'Приглашение недействительно или уже использовано.');
    addMember(uid, [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') || msg.from.username);
    await send(chatId, 'Добро пожаловать! У вас своё пространство: чаты, файлы и память видите только вы.');
    return show(chatId, uid, 'home');
  }
  if (!isAllowed(uid)) {
    return send(chatId, 'Это приватный бот. Доступ — по приглашению владельца.');
  }

  // Ожидаемый ввод: новое название чата.
  const want = inputs.get(uid);
  if (want && text && !cmd) {
    inputs.delete(uid);
    if (want.type === 'rename') {
      const c = conversations.getOwned(want.id, userIdFor(uid));
      if (!c) return send(chatId, 'Чат не найден.');
      conversations.update(c.id, { title: text.replace(/\s+/g, ' ').slice(0, 120) });
      const v = viewChat(uid, c.id);
      return ui(chatId, v.html, v.rows, want.msgId);
    }
  }
  if (cmd) inputs.delete(uid);

  switch (cmd) {
    case '/start': case '/menu': return show(chatId, uid, 'home');
    case '/help': await send(chatId, HELP); return show(chatId, uid, 'home');
    case '/app': {
      const c = currentConv(uid, { create: false });
      return appUrl() ? ui(chatId, 'Приложение откроется прямо в Telegram.', [[{ text: 'Открыть приложение', app: c ? `/c/${c.id}` : '/' }]])
        : send(chatId, 'Приложение ещё запускается, попробуйте через минуту.');
    }
    case '/logout':
      revoke(uid);
      setUserState(uid, { conv: null });
      return send(chatId, 'Вы вышли. Чтобы вернуться, понадобится новое приглашение или пароль.');
    case '/invite': {
      if (!isOwnerTg(uid)) return send(chatId, 'Приглашать может только владелец.');
      return sendInvite(chatId);
    }
    case '/users': {
      if (!isOwnerTg(uid)) return send(chatId, 'Список пользователей доступен только владельцу.');
      return show(chatId, uid, 'users');
    }
    case '/new': {
      const mode = /чат|chat/i.test(arg) ? 'chat' : /агент|agent/i.test(arg) ? 'agent' : undefined;
      newChat(uid, mode);
      return show(chatId, uid, 'home');
    }
    case '/chats': return show(chatId, uid, 'chats:0');
    case '/mode': case '/settings': return show(chatId, uid, 'set');
    case '/model': return show(chatId, uid, 'model');
    case '/memory': return show(chatId, uid, 'mem');
    case '/files': return showFiles(chatId, uid, arg || '/workspace');
    case '/get':
      if (!arg) return send(chatId, 'Укажите путь: <code>/get /workspace/report.pdf</code>');
      return sendFile(chatId, uid, arg);
    case '/stop': {
      const c = currentConv(uid, { create: false });
      return send(chatId, c && stopRun(c.id) ? 'Останавливаю…' : 'Сейчас ничего не выполняется.');
    }
    case '/retry': return startRunFor(chatId, uid, (c) => regenerate(c.id));
    default: break;
  }
  if (cmd) return send(chatId, 'Неизвестная команда. Откройте /menu.');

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
        return ui(chatId, 'В режиме обычного чата можно присылать только текстовые файлы до 400 КБ.', [[{ text: 'Включить режим агента', cb: 'm:agent' }]]);
      }
    } else if (msg.voice || msg.audio || msg.video || msg.sticker) {
      return send(chatId, 'Такие сообщения пока не поддерживаются. Пришлите текст, фото или файл.');
    }
  } catch (e) {
    return send(chatId, esc(e.message));
  }

  if (!text) {
    pending.set(uid, p);
    const n = p.images.length + p.notes.length;
    return ui(chatId, `Вложений: ${n}. Напишите, что с ними сделать.`, [[{ text: 'Убрать вложения', cb: 'pclr' }]]);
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
  const msgId = q.message?.message_id;
  const data = q.data || '';
  const answer = (text, alert = false) => call('answerCallbackQuery', { callback_query_id: q.id, text, show_alert: alert }).catch(() => {});
  if (!chatId || !isAllowed(uid)) return answer('Нет доступа');
  const owner = userIdFor(uid);
  const i = data.indexOf(':');
  const act = i < 0 ? data : data.slice(0, i);
  const arg = i < 0 ? '' : data.slice(i + 1);
  const ownChat = (id) => conversations.getOwned(id, owner); // только свои чаты

  switch (act) {
    case 'noop': return answer();
    case 'v': answer(); return show(chatId, uid, arg, msgId);
    case 'regen': answer(); return startRunFor(chatId, uid, (c) => regenerate(c.id));
    case 'cont': answer(); return startRunFor(chatId, uid, (c) => continueConversation(c.id));
    case 'stop': { // stop:<id> — конкретный чат (только свой), иначе текущий
      const c = arg ? ownChat(arg) : currentConv(uid, { create: false });
      return answer(c && stopRun(c.id) ? 'Останавливаю' : 'Уже остановлено');
    }
    case 'new': { const c = newChat(uid); answer(`Новый чат · ${MODE_LABEL[c.mode]}`); return show(chatId, uid, 'home', msgId); }
    case 'mode': {
      const c = currentConv(uid);
      const nc = patchChat(uid, { mode: c.mode === 'agent' ? 'chat' : 'agent' });
      answer(`Режим: ${MODE_LABEL[nc.mode]}`);
      return show(chatId, uid, 'home', msgId);
    }
    case 'm': { // включить режим из подсказки
      const nc = patchChat(uid, { mode: arg === 'chat' ? 'chat' : 'agent' });
      answer(`Режим: ${MODE_LABEL[nc.mode]}`);
      return show(chatId, uid, 'home', msgId);
    }
    case 'md': {
      const m = lists.get(uid)?.models?.[Number(arg)];
      if (!m) return answer('Список устарел, откройте его заново');
      patchChat(uid, { model: m });
      answer(`Модель: ${shortM(m)}`);
      return show(chatId, uid, 'model', msgId);
    }
    case 'st': {
      const c = currentConv(uid);
      const s = sanitizeSettings(c.settings);
      if (arg === 'net') patchChat(uid, { settings: { network: !s.network } });
      else if (arg === 'eff') patchChat(uid, { settings: { reasoning_effort: EFFORT_CYCLE[(EFFORT_CYCLE.indexOf(s.reasoning_effort) + 1) % EFFORT_CYCLE.length] } });
      else if (arg === 'steps') patchChat(uid, { settings: { max_steps: STEPS_CYCLE[(STEPS_CYCLE.indexOf(s.max_steps) + 1) % STEPS_CYCLE.length] } });
      else if (arg === 'mode') patchChat(uid, { mode: c.mode === 'agent' ? 'chat' : 'agent' });
      answer('Сохранено');
      return show(chatId, uid, 'set', msgId);
    }
    case 'ch': {
      const v = viewChat(uid, arg);
      if (!v) return answer('Чат не найден');
      answer();
      return ui(chatId, v.html, v.rows, msgId);
    }
    case 'op': {
      const c = ownChat(arg);
      if (!c) return answer('Чат не найден');
      setUserState(uid, { conv: c.id });
      pending.delete(uid);
      answer(`Продолжаем: ${c.title}`.slice(0, 190));
      const v = viewChat(uid, c.id);
      return ui(chatId, v.html, v.rows, msgId);
    }
    case 'pn': {
      const c = ownChat(arg);
      if (!c) return answer('Чат не найден');
      conversations.update(c.id, { pinned: !c.pinned });
      answer(c.pinned ? 'Откреплён' : 'Закреплён');
      const v = viewChat(uid, c.id);
      return ui(chatId, v.html, v.rows, msgId);
    }
    case 'rn': {
      const c = ownChat(arg);
      if (!c) return answer('Чат не найден');
      inputs.set(uid, { type: 'rename', id: c.id, msgId });
      answer();
      return ui(chatId, `Отправьте новое название для «${esc(c.title)}».`, [[{ text: 'Отмена', cb: `ch:${c.id}` }]], msgId);
    }
    case 'dl': {
      const c = ownChat(arg);
      if (!c) return answer('Чат не найден');
      answer();
      return ui(chatId, `Удалить чат «${esc(c.title)}»?\n\nПереписка и файлы чата будут удалены без возможности восстановления.`,
        [[{ text: 'Удалить', cb: `dly:${c.id}` }, { text: 'Отмена', cb: `ch:${c.id}` }]], msgId);
    }
    case 'dly': {
      const c = ownChat(arg);
      if (!c) return answer('Чат не найден');
      stopRun(c.id);
      conversations.delete(c.id);
      sandbox.destroySandbox(c.id).catch(() => {});
      if (userState(uid).conv === c.id) setUserState(uid, { conv: null });
      answer('Чат удалён');
      return show(chatId, uid, 'chats:0', msgId);
    }
    case 'files': answer(); return showFiles(chatId, uid); // из ответа — отдельным сообщением
    case 'fls': answer(); return showFiles(chatId, uid, '/workspace', msgId); // из меню — на месте
    case 'frf': answer(); return showFiles(chatId, uid, lists.get(uid)?.dir || '/workspace', msgId);
    case 'fup': answer(); return showFiles(chatId, uid, path.posix.dirname(lists.get(uid)?.dir || '/workspace'), msgId);
    case 'f': {
      const f = lists.get(uid)?.files?.[Number(arg)];
      if (!f) return answer('Список устарел, откройте файлы заново');
      answer();
      return f.type === 'dir' ? showFiles(chatId, uid, f.path, msgId) : sendFile(chatId, uid, f.path);
    }
    case 'mx': {
      const ok = memories.delete(owner, Number(arg));
      answer(ok ? 'Удалено' : 'Уже удалено');
      return show(chatId, uid, 'mem', msgId);
    }
    case 'mclr': answer(); return ui(chatId, 'Очистить всю долговременную память?', [[{ text: 'Очистить', cb: 'mclry' }, { text: 'Отмена', cb: 'v:mem' }]], msgId);
    case 'mclry': {
      for (const m of memories.list(owner)) memories.delete(owner, m.id);
      answer('Память очищена');
      return show(chatId, uid, 'mem', msgId);
    }
    case 'pclr': pending.delete(uid); answer('Вложения убраны'); return call('deleteMessage', { chat_id: chatId, message_id: msgId }).catch(() => {});
    case 'invite': {
      if (!isOwnerTg(uid)) return answer('Нет доступа');
      answer();
      return sendInvite(chatId);
    }
    case 'rv': {
      if (!isOwnerTg(uid)) return answer('Нет доступа');
      if (T.allowed.includes(arg)) return answer('Этот пользователь задан в TELEGRAM_ALLOWED_USERS — уберите его оттуда', true);
      revoke(arg);
      answer('Доступ отозван');
      return show(chatId, uid, 'users', msgId);
    }
    default: return answer();
  }
}

// ====================== Запуск ======================
async function syncMenu() {
  const url = appUrl();
  if (url === menuUrl) return;
  try {
    await call('setChatMenuButton', {
      menu_button: url ? { type: 'web_app', text: 'Приложение', web_app: { url } } : { type: 'commands' },
    });
    menuUrl = url;
    if (url) console.log('[telegram] кнопка приложения обновлена');
    // Адрес сменился с прошлого запуска — переписываем кнопки приложения в старых сообщениях.
    if (url && store.get('tg_last_url', '') !== url) {
      store.set('tg_last_url', url);
      refreshAppButtons().catch((e) => console.error('[telegram] кнопки:', e.message));
    }
  } catch (e) { console.error('[telegram] меню:', e.message); }
}

/** Отправить файл пользователю в чат с ботом (скачивание из Mini App). */
export async function sendDocumentTo(tgId, buf, name, caption = '') {
  const form = new FormData();
  form.append('chat_id', String(tgId));
  form.append('document', new Blob([buf]), name || 'file');
  if (caption) form.append('caption', String(caption).slice(0, 1000));
  return call('sendDocument', {}, { form });
}

export async function start() {
  if (running) return;
  me = await call('getMe');
  running = true;
  console.log(`[telegram] бот @${me.username} запущен`);
  await call('deleteWebhook', { drop_pending_updates: false }).catch(() => {});
  await call('setMyCommands', {
    commands: [
      ['menu', 'Меню'], ['new', 'Новый чат'], ['chats', 'Чаты'], ['model', 'Модель'], ['settings', 'Настройки'],
      ['files', 'Файлы'], ['memory', 'Память'], ['stop', 'Остановить ответ'], ['retry', 'Ответить заново'],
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
