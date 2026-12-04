// Telegram-бот: общение с агентом, потоковые ответы, файлы песочницы и Mini App.
// Работает через long polling, поэтому не нужен входящий вебхук (подходит для GitHub Actions).
import crypto from 'node:crypto';
import path from 'node:path';
import { config } from './config.js';
import {
  conversations, messages, memories, settings as store, sessions, userStats, clearUserData, OWNER,
} from './store.js';
import {
  DEFAULT_SETTINGS, sanitizeSettings, subscribe, activeRun, activeRunsOf, stopRun,
} from './agent.js';
import { listModels } from './munito.js';
import * as sandbox from './sandbox.js';
import { passwordMatches, loginBlockedFor, recordLoginFailure, recordLoginSuccess } from './security.js';
import {
  createConversation, buildUserContent, postMessage, regenerate, editAndResend, continueConversation, exportMarkdown,
  publicUrl, defaults, saveDefaults, usageOf,
} from './actions.js';

const T = config.telegram;
let me = null;
let running = false;
let pollAbort = null;
let starting = false;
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
  // Открытый доступ: пользователь, впервые открывший приложение, появляется в списке пользователей.
  if (T.open && userId !== OWNER && !memberTgIds().has(String(user.id))) addMember(user.id, [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username);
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
  if (strSet('tg_blocked').has(id)) return null; // заблокирован владельцем
  if (memberTgIds().has(id) || T.open) return `tg:${id}`; // открытый доступ: своя учётная запись каждому
  return null;
}
export const isOpen = () => T.open;
export const isAllowed = (tgId) => !!userIdFor(tgId);
const isOwnerTg = (tgId) => userIdFor(tgId) === OWNER;

function linkOwner(tgId) { const s = strSet('tg_owner_links'); s.add(String(tgId)); saveSet('tg_owner_links', s); }
function addMember(tgId, name) {
  const s = strSet('tg_members'); s.add(String(tgId)); saveSet('tg_members', s);
  const names = store.get('tg_names', {}) || {};
  names[String(tgId)] = String(name || '').slice(0, 64);
  store.set('tg_names', names);
  const joined = store.get('tg_joined', {}) || {};
  if (!joined[String(tgId)]) { joined[String(tgId)] = Date.now(); store.set('tg_joined', joined); }
}
/** Отозвать доступ. При открытом доступе — заблокировать (иначе человек снова вошёл бы сам). */
function revoke(tgId, { block = T.open } = {}) {
  const id = String(tgId);
  if (block) { const b = strSet('tg_blocked'); b.add(id); saveSet('tg_blocked', b); }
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
      // Пока адрес приложения неизвестен, кнопка отвечает «запускается»; после запуска её перепишет refreshAppButtons.
      if (b.app !== undefined) { const u = appUrl(b.app); return u ? { text: b.text, web_app: { url: u } } : { text: b.text, callback_data: 'appwait' }; }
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
const fmtDate = (t, withTime = true) => new Date(t).toLocaleString('ru-RU', {
  day: 'numeric', month: 'short', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : { year: 'numeric' }), timeZone: 'Europe/Moscow',
});
const MODE_LABEL = { agent: 'Агент', chat: 'Чат' };
const EFFORT_LABEL = { default: 'авто', none: 'выкл', minimal: 'минимум', low: 'низкая', medium: 'средняя', high: 'высокая', xhigh: 'очень высокая', max: 'максимум' };
const BACK = { text: '‹ Меню', cb: 'v:home' };
const APP_BTN = (p = '/') => ({ text: 'Открыть приложение', app: p });

// Варианты настроек: выбор из списка вместо ввода чисел.
const OPTIONS = {
  eff: { key: 'reasoning_effort', title: 'Глубина рассуждений', values: ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], label: (v) => EFFORT_LABEL[v] || v },
  steps: { key: 'max_steps', title: 'Шагов агента за ответ', values: [10, 30, 60, 120, 200, 300, 500], label: String, agent: true },
  temp: { key: 'temperature', title: 'Температура', values: [null, 0, 0.3, 0.5, 0.7, 1, 1.3, 1.6, 2], label: (v) => (v === null ? 'по умолчанию модели' : String(v)) },
  tok: { key: 'max_tokens', title: 'Длина ответа (токенов)', values: [2000, 4000, 8000, 16000, 32000, 64000, 128000], label: (v) => v.toLocaleString('ru-RU') },
};

const HELP_HTML = [
  '<b>Помощь</b>',
  '',
  'Пишите задачу обычным сообщением: агент работает в своей песочнице, видит файлы, запускает код и ходит в интернет.',
  '',
  '<b>Вложения.</b> Фото и файлы можно присылать с подписью или без: вложение без подписи ждёт следующего сообщения. В режиме агента файлы сохраняются в <code>/workspace/uploads</code>.',
  '',
  '<b>Режимы.</b> Агент работает с файлами и командами. Чат просто отвечает, без песочницы.',
  '',
  '<b>Приложение.</b> Кнопка «Приложение» слева от поля ввода или «Открыть приложение» в меню открывает полный интерфейс прямо в Telegram.',
  '',
  '<b>Команды:</b> /menu, /new, /chats, /history, /files, /model, /settings, /memory, /account, /stop, /retry, /app, /help',
].join('\n');

// ----- Главное меню -----
function viewHome(uid) {
  const owner = userIdFor(uid);
  const c = currentConv(uid, { create: false });
  const d = defaults(owner);
  const mode = c ? c.mode : d.mode;
  const model = c ? c.model : d.model;
  const s = c ? sanitizeSettings(c.settings) : d.settings;
  const busy = c && activeRun(c.id);
  const lines = [
    '<b>ИИ-агент</b>',
    '',
    `Чат: <b>${c ? esc(c.title) : 'новый'}</b>`,
    `${MODE_LABEL[mode]} · <code>${esc(shortM(model))}</code>${mode === 'agent' ? ` · интернет ${s.network ? 'вкл' : 'выкл'}` : ''}`,
  ];
  lines.push('', busy ? '<i>Сейчас выполняется задача.</i>' : 'Напишите сообщение, чтобы начать.');
  const rows = [[APP_BTN(c ? `/c/${c.id}` : '/')]];
  if (busy) rows.push([{ text: 'Остановить задачу', cb: 'stop' }]);
  rows.push(
    [{ text: 'Новый чат', cb: 'v:newc' }, { text: 'Чаты', cb: 'v:chats:0' }],
    [{ text: 'История', cb: c ? `h:${c.id}` : 'noop' }, { text: 'Файлы', cb: 'fls' }],
    [{ text: `Режим: ${MODE_LABEL[mode]}`, cb: 'mode' }, { text: `Модель: ${shortM(model)}`.slice(0, 40), cb: 'v:model:0' }],
    [{ text: 'Настройки', cb: 'v:set' }, { text: 'Память', cb: 'v:mem:0' }],
    [{ text: 'Аккаунт', cb: 'v:acc' }, { text: 'Помощь', cb: 'v:help' }],
  );
  if (owner === OWNER) rows.push(T.open ? [{ text: 'Пользователи', cb: 'v:users' }] : [{ text: 'Пользователи', cb: 'v:users' }, { text: 'Пригласить', cb: 'invite' }]);
  return { html: lines.join('\n'), rows };
}

function viewNewChat() {
  return {
    html: '<b>Новый чат</b>\n\n<b>Агент</b> работает с файлами, запускает команды и код в своей песочнице.\n<b>Чат</b> просто отвечает, без песочницы.',
    rows: [[{ text: 'Агент', cb: 'new:agent' }, { text: 'Чат', cb: 'new:chat' }], [BACK]],
  };
}

// ----- Чаты -----
const PER_PAGE = 8;
function chatRows(uid, list, page, pageCb) {
  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const cur = userState(uid).conv;
  const rows = list.slice(p * PER_PAGE, (p + 1) * PER_PAGE).map((c) => [{
    text: `${c.id === cur ? '● ' : ''}${c.pinned ? '[*] ' : ''}${activeRun(c.id) ? '◌ ' : ''}${c.title}`.slice(0, 60), cb: `ch:${c.id}`,
  }]);
  if (pages > 1) {
    rows.push([
      { text: p > 0 ? '‹' : ' ', cb: p > 0 ? pageCb(p - 1) : 'noop' },
      { text: `${p + 1} / ${pages}`, cb: 'noop' },
      { text: p < pages - 1 ? '›' : ' ', cb: p < pages - 1 ? pageCb(p + 1) : 'noop' },
    ]);
  }
  return rows;
}
function viewChats(uid, page = 0) {
  const list = conversations.list(userIdFor(uid));
  if (!list.length) return { html: '<b>Чаты</b>\n\nЧатов пока нет. Просто напишите сообщение.', rows: [[{ text: 'Новый чат', cb: 'v:newc' }], [BACK]] };
  const rows = chatRows(uid, list, page, (p) => `v:chats:${p}`);
  rows.push([{ text: 'Поиск', cb: 'srch' }, { text: 'Новый чат', cb: 'v:newc' }]);
  rows.push([BACK]);
  return { html: `<b>Чаты</b> · ${list.length}\n\nВыберите чат, чтобы открыть его. ● — текущий, [*] — закреплён, ◌ — идёт задача.`, rows };
}
function viewSearch(uid, page = 0) {
  const q = lists.get(uid)?.query || '';
  const list = q ? conversations.search(userIdFor(uid), q) : [];
  const rows = list.length ? chatRows(uid, list, page, (p) => `v:sr:${p}`) : [];
  rows.push([{ text: 'Искать снова', cb: 'srch' }, { text: '‹ К списку', cb: 'v:chats:0' }]);
  return { html: `<b>Поиск</b> «${esc(q)}»\n\n${list.length ? `Найдено: ${list.length}` : 'Ничего не найдено.'}`, rows };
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
  const turns = historyTurns(c.id).length;
  const busy = activeRun(c.id);
  const html = [
    `<b>${esc(c.title)}</b>`,
    `${MODE_LABEL[c.mode]} · <code>${esc(shortM(c.model))}</code> · ${esc(fmtDate(c.updated_at))}`,
    `Запросов: ${turns}${busy ? ' · <i>идёт задача</i>' : ''}`,
    '',
    ans ? `<blockquote expandable>${esc(ans.slice(0, 700))}${ans.length > 700 ? '…' : ''}</blockquote>` : '<i>Пока без ответов.</i>',
  ].join('\n');
  const rows = [
    [cur ? { text: '● Текущий чат', cb: 'noop' } : { text: 'Продолжить этот чат', cb: `op:${c.id}` }],
    [{ text: 'История', cb: `h:${c.id}` }, { text: 'Скачать .md', cb: `ex:${c.id}` }],
  ];
  if (busy) rows.push([{ text: 'Остановить задачу', cb: `stop:${c.id}` }]);
  rows.push(
    [{ text: 'Переименовать', cb: `rn:${c.id}` }, { text: c.pinned ? 'Открепить' : 'Закрепить', cb: `pn:${c.id}` }, { text: 'Удалить', cb: `dl:${c.id}` }],
    [APP_BTN(`/c/${c.id}`)],
    [{ text: '‹ К списку', cb: 'v:chats:0' }, BACK],
  );
  return { html, rows };
}

// ----- История переписки: по одному запросу на страницу -----
const textOf = (content) => (typeof content === 'string' ? content
  : (content || []).map((p) => (p.type === 'text' ? p.text : '[изображение]')).join('\n'));
function historyTurns(convId) {
  const turns = [];
  for (const m of messages.list(convId)) {
    if (m.meta?.hidden) continue;
    if (m.role === 'user') turns.push({ id: m.id, q: textOf(m.content), a: '', tools: 0, error: '' });
    else if (turns.length && m.role === 'assistant') {
      const t = turns[turns.length - 1];
      if (m.meta?.error) t.error = m.meta.error;
      const txt = textOf(m.content).trim();
      if (txt) t.a = t.a ? `${t.a}\n\n${txt}` : txt;
      t.tools += (m.tool_calls || []).length;
    }
  }
  return turns;
}
const clip = (md, n) => {
  const s = String(md || '').trim();
  if (s.length <= n) return mdToTg(s);
  return `${mdToTg(splitMd(s, n)[0])}\n<i>… обрезано, полностью — в приложении или в файле .md</i>`;
};
function viewHistory(uid, id, idx) {
  const c = conversations.getOwned(id, userIdFor(uid));
  if (!c) return null;
  const turns = historyTurns(c.id);
  const rows = [];
  if (!turns.length) {
    rows.push([{ text: '‹ К чату', cb: `ch:${c.id}` }, BACK]);
    return { html: `<b>${esc(c.title)}</b>\n\nВ этом чате ещё нет сообщений.`, rows };
  }
  const i = Number.isInteger(idx) && idx >= 0 && idx < turns.length ? idx : turns.length - 1;
  const t = turns[i];
  // Сообщение Telegram — до 4096 символов: при длинном запросе или ответе сокращаем сильнее.
  let html = '';
  for (const [qn, an] of [[1200, 2200], [600, 1400], [300, 700], [150, 300]]) {
    const parts = [
      `<b>${esc(c.title)}</b> · запрос ${i + 1} из ${turns.length}`,
      '',
      '<b>Вы:</b>',
      `<blockquote expandable>${esc(t.q.trim().slice(0, qn) || '[без текста]')}${t.q.length > qn ? '…' : ''}</blockquote>`,
      '',
      '<b>Агент:</b>',
    ];
    if (t.tools) parts.push(`<i>Действий с инструментами: ${t.tools}</i>`);
    parts.push(t.a ? clip(t.a, an) : t.error ? `<i>Ошибка: ${esc(t.error.slice(0, 300))}</i>` : (activeRun(c.id) && i === turns.length - 1 ? '<i>Отвечает…</i>' : '<i>Нет ответа.</i>'));
    html = parts.join('\n');
    if (html.length <= 4000) break;
  }
  const nav = [];
  nav.push(i > 0 ? { text: '‹ Раньше', cb: `h:${c.id}:${i - 1}` } : { text: ' ', cb: 'noop' });
  nav.push({ text: `${i + 1} / ${turns.length}`, cb: 'noop' });
  nav.push(i < turns.length - 1 ? { text: 'Позже ›', cb: `h:${c.id}:${i + 1}` } : { text: ' ', cb: 'noop' });
  rows.push(nav);
  if (i === turns.length - 1 && !activeRun(c.id)) {
    rows.push([{ text: 'Изменить запрос', cb: `ed:${c.id}` }, { text: 'Ответить заново', cb: `rg:${c.id}` }]);
    rows.push([{ text: 'Продолжить', cb: `ct:${c.id}` }, { text: 'Полностью файлом', cb: `ex:${c.id}` }]);
  } else rows.push([{ text: 'Полностью файлом', cb: `ex:${c.id}` }]);
  rows.push([{ text: '‹ К чату', cb: `ch:${c.id}` }, BACK]);
  return { html, rows };
}

// ----- Модель -----
let modelCache = { at: 0, list: [] };
async function chatModels() {
  if (Date.now() - modelCache.at < 10 * 60 * 1000 && modelCache.list.length) return modelCache.list;
  const list = (await listModels()).map((m) => m.id).filter((id) => !/embedding|harrier|ocr|decider|rerank|whisper|tts/i.test(id));
  modelCache = { at: Date.now(), list };
  return list;
}
const MODELS_PER_PAGE = 12;
async function viewModel(uid, page = 0) {
  const c = currentConv(uid);
  let models;
  try { models = await chatModels(); } catch (e) { return { html: `<b>Модель</b>\n\nНе удалось получить список: ${esc(e.message)}`, rows: [[{ text: 'Повторить', cb: 'v:model:0' }, BACK]] }; }
  lists.set(uid, { ...(lists.get(uid) || {}), models });
  const pages = Math.max(1, Math.ceil(models.length / MODELS_PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const rows = [];
  const slice = models.slice(p * MODELS_PER_PAGE, (p + 1) * MODELS_PER_PAGE);
  for (let i = 0; i < slice.length; i += 2) {
    rows.push(slice.slice(i, i + 2).map((m, j) => ({ text: `${m === c.model ? '● ' : ''}${shortM(m)}`.slice(0, 40), cb: `md:${p * MODELS_PER_PAGE + i + j}` })));
  }
  if (pages > 1) {
    rows.push([
      { text: p > 0 ? '‹' : ' ', cb: p > 0 ? `v:model:${p - 1}` : 'noop' },
      { text: `${p + 1} / ${pages}`, cb: 'noop' },
      { text: p < pages - 1 ? '›' : ' ', cb: p < pages - 1 ? `v:model:${p + 1}` : 'noop' },
    ]);
  }
  rows.push([BACK]);
  return { html: `<b>Модель</b> · доступно ${models.length}\n\nСейчас: <code>${esc(c.model)}</code>\nВыбор применяется к этому чату и к новым чатам.`, rows };
}

// ----- Настройки -----
function viewSettings(uid) {
  const c = currentConv(uid);
  const s = sanitizeSettings(c.settings);
  const rows = [[{ text: `Режим: ${MODE_LABEL[c.mode]}`, cb: 'st:mode' }]];
  if (c.mode === 'agent') {
    rows.push([{ text: `Интернет в песочнице: ${s.network ? 'включён' : 'выключен'}`, cb: 'st:net' }]);
    rows.push([{ text: `Шагов агента: ${s.max_steps}`, cb: 'so:steps' }]);
  }
  rows.push([{ text: `Глубина рассуждений: ${EFFORT_LABEL[s.reasoning_effort] || s.reasoning_effort}`, cb: 'so:eff' }]);
  rows.push([{ text: `Температура: ${OPTIONS.temp.label(s.temperature)}`, cb: 'so:temp' }]);
  rows.push([{ text: `Длина ответа: ${OPTIONS.tok.label(s.max_tokens)}`, cb: 'so:tok' }]);
  rows.push([{ text: `Свои инструкции: ${s.system_prompt ? 'заданы' : 'нет'}`, cb: 'v:sp' }]);
  rows.push([{ text: 'Сбросить настройки', cb: 'st:reset' }, BACK]);
  return { html: `<b>Настройки</b>\nЧат «${esc(c.title)}»\n\nНастройки применяются к этому чату и к новым чатам.`, rows };
}
function viewOption(uid, name) {
  const o = OPTIONS[name];
  if (!o) return null;
  const c = currentConv(uid);
  const cur = sanitizeSettings(c.settings)[o.key];
  const rows = [];
  for (let i = 0; i < o.values.length; i += 2) {
    rows.push(o.values.slice(i, i + 2).map((v, j) => ({ text: `${v === cur ? '● ' : ''}${o.label(v)}`, cb: `sv:${name}:${i + j}` })));
  }
  rows.push([{ text: '‹ Настройки', cb: 'v:set' }, BACK]);
  return { html: `<b>${o.title}</b>\n\nСейчас: <b>${esc(o.label(cur))}</b>`, rows };
}
function viewPrompt(uid) {
  const c = currentConv(uid);
  const sp = sanitizeSettings(c.settings).system_prompt;
  const rows = [[{ text: sp ? 'Изменить' : 'Задать', cb: 'spin' }]];
  if (sp) rows[0].push({ text: 'Убрать', cb: 'spclr' });
  rows.push([{ text: '‹ Настройки', cb: 'v:set' }, BACK]);
  return {
    html: `<b>Свои инструкции</b>\n\nДобавляются к каждому запросу: например «отвечай кратко» или «я пишу на Go».\n\n${sp ? `<blockquote expandable>${esc(sp.slice(0, 3000))}</blockquote>` : '<i>Не заданы.</i>'}`,
    rows,
  };
}

// ----- Память -----
const MEM_PER_PAGE = 10;
function viewMemory(uid, page = 0) {
  const list = memories.list(userIdFor(uid));
  const add = { text: 'Добавить', cb: 'ma' };
  if (!list.length) return { html: '<b>Память</b>\n\nПамять пуста. Агент запоминает то, что вы просите запомнить, а здесь можно добавить запись самому.', rows: [[add], [BACK]] };
  const pages = Math.max(1, Math.ceil(list.length / MEM_PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const shown = list.slice(p * MEM_PER_PAGE, (p + 1) * MEM_PER_PAGE);
  const html = `<b>Память</b> · ${list.length}\n\nЭто агент помнит во всех ваших чатах. Нажмите на номер, чтобы изменить или удалить запись.\n\n${shown.map((m, i) => `<b>${p * MEM_PER_PAGE + i + 1}.</b> ${esc(m.text.slice(0, 300))}`).join('\n')}`.slice(0, 3900);
  const rows = [];
  for (let i = 0; i < shown.length; i += 5) {
    rows.push(shown.slice(i, i + 5).map((m, j) => ({ text: String(p * MEM_PER_PAGE + i + j + 1), cb: `mi:${m.id}` })));
  }
  if (pages > 1) {
    rows.push([
      { text: p > 0 ? '‹' : ' ', cb: p > 0 ? `v:mem:${p - 1}` : 'noop' },
      { text: `${p + 1} / ${pages}`, cb: 'noop' },
      { text: p < pages - 1 ? '›' : ' ', cb: p < pages - 1 ? `v:mem:${p + 1}` : 'noop' },
    ]);
  }
  rows.push([add, { text: 'Очистить всё', cb: 'mclr' }]);
  rows.push([BACK]);
  return { html, rows };
}
function viewMemItem(uid, id) {
  const m = memories.list(userIdFor(uid)).find((x) => x.id === id);
  if (!m) return null;
  return {
    html: `<b>Запись памяти</b> · ${esc(fmtDate(m.created_at))}\n\n${esc(m.text)}`,
    rows: [[{ text: 'Изменить', cb: `me:${m.id}` }, { text: 'Удалить', cb: `mx:${m.id}` }], [{ text: '‹ Память', cb: 'v:mem:0' }, BACK]],
  };
}

// ----- Аккаунт -----
function tgName(from) { return [from?.first_name, from?.last_name].filter(Boolean).join(' ') || from?.username || ''; }
function viewAccount(uid) {
  const owner = userIdFor(uid);
  const st = userState(uid);
  const stats = userStats(owner);
  const d = defaults(owner);
  const joined = (store.get('tg_joined', {}) || {})[String(uid)];
  const runs = activeRunsOf(owner);
  const lines = [
    '<b>Аккаунт</b>',
    '',
    `Имя: <b>${esc(st.name || '—')}</b>${st.username ? ` (@${esc(st.username)})` : ''}`,
    `Telegram ID: <code>${esc(uid)}</code>`,
    `Роль: ${owner === OWNER ? 'владелец' : 'участник'}`,
  ];
  if (joined) lines.push(`Доступ с ${esc(fmtDate(joined, false))}`);
  else if (stats.since) lines.push(`Первый чат: ${esc(fmtDate(stats.since, false))}`);
  lines.push(
    '',
    '<b>Мои данные</b>',
    `Чатов: ${stats.chats} · сообщений: ${stats.messages}`,
    `Записей в памяти: ${stats.memories}`,
    `Размер базы: ${fmtSize(stats.bytes)}`,
    owner === OWNER ? 'База: общая с браузером (вход по паролю)' : 'База: личная, другие пользователи её не видят',
    `Сейчас выполняется задач: ${runs}`,
    ...(owner === OWNER ? [] : [`Запросов сегодня: ${usageOf(owner).n} из ${usageOf(owner).limit}`]),
    `Входов в приложение: ${sessions.countForUser(owner)}`,
    '',
    '<b>По умолчанию для новых чатов</b>',
    `${MODE_LABEL[d.mode]} · <code>${esc(shortM(d.model))}</code> · интернет ${d.settings.network ? 'вкл' : 'выкл'}`,
  );
  if (config.shutdownAt) {
    const left = config.shutdownAt * 1000 - Date.now();
    if (left > 0) lines.push('', `Сервер перезапустится через ${Math.floor(left / 3600000)} ч ${Math.floor((left % 3600000) / 60000)} мин. Чаты сохранятся.`);
  }
  const rows = [
    [{ text: 'Мои чаты', cb: 'v:chats:0' }, { text: 'Память', cb: 'v:mem:0' }],
    [{ text: 'Скачать все мои данные', cb: 'dump' }],
    [{ text: 'Выйти из приложения везде', cb: 'sx' }],
    [{ text: owner === OWNER ? 'Удалить все чаты и память' : 'Удалить все мои данные', cb: 'wipe' }],
  ];
  if (!T.open && !(owner === OWNER && String(uid) === String(config.telegram.ownerId))) rows.push([{ text: 'Выйти из бота', cb: 'bye' }]);
  rows.push([APP_BTN('/')], [BACK]);
  return { html: lines.join('\n'), rows };
}

function viewUsers(uid) {
  if (!isOwnerTg(uid)) return null;
  const names = store.get('tg_names', {}) || {};
  const ids = [...memberTgIds()];
  const fixed = new Set(T.allowed);
  const rows = ids.slice(0, 40).map((id) => [{ text: `${names[id] || id}${fixed.has(id) ? ' (из настроек)' : ''}`.slice(0, 60), cb: `us:${id}` }]);
  for (const id of [...strSet('tg_blocked')].slice(0, 20)) rows.push([{ text: `${names[id] || id} · заблокирован · разблокировать`.slice(0, 60), cb: `ub:${id}` }]);
  rows.push(T.open ? [BACK] : [{ text: 'Пригласить', cb: 'invite' }, BACK]);
  const mode = T.open ? 'Доступ открыт для всех: новые пользователи регистрируются сами.\n\n' : '';
  return { html: `<b>Пользователи</b> · ${ids.length}\n\n${mode}${ids.length ? 'У каждого своя база: чаты, файлы и память. Нажмите на пользователя, чтобы посмотреть его или отозвать доступ.' : 'Других пользователей нет.'}`, rows };
}
function viewUser(uid, id) {
  if (!isOwnerTg(uid) || !memberTgIds().has(String(id))) return null;
  const names = store.get('tg_names', {}) || {};
  const joined = (store.get('tg_joined', {}) || {})[String(id)];
  const s = userStats(`tg:${id}`);
  const html = [
    `<b>${esc(names[id] || id)}</b>`,
    `Telegram ID: <code>${esc(id)}</code>`,
    joined ? `Доступ с ${esc(fmtDate(joined, false))}` : '',
    '',
    `Чатов: ${s.chats} · сообщений: ${s.messages} · память: ${s.memories}`,
    `Размер базы: ${fmtSize(s.bytes)}`,
    '',
    '<i>Содержимое чужих чатов недоступно даже владельцу.</i>',
  ].filter((x, i) => x || i !== 2).join('\n');
  return { html, rows: [[{ text: T.open ? 'Заблокировать' : 'Отозвать доступ', cb: `rv:${id}` }], [{ text: '‹ Пользователи', cb: 'v:users' }, BACK]] };
}

async function show(chatId, uid, view, editId = null) {
  const [name, arg, arg2] = view.split(':');
  let v;
  switch (name) {
    case 'home': v = viewHome(uid); break;
    case 'newc': v = viewNewChat(); break;
    case 'chats': v = viewChats(uid, Number(arg) || 0); break;
    case 'sr': v = viewSearch(uid, Number(arg) || 0); break;
    case 'model': v = await viewModel(uid, Number(arg) || 0); break;
    case 'set': v = viewSettings(uid); break;
    case 'so': v = viewOption(uid, arg); break;
    case 'sp': v = viewPrompt(uid); break;
    case 'mem': v = viewMemory(uid, Number(arg) || 0); break;
    case 'acc': v = viewAccount(uid); break;
    case 'help': v = { html: HELP_HTML, rows: [[APP_BTN('/')], [BACK]] }; break;
    case 'users': v = viewUsers(uid); break;
    case 'hist': v = viewHistory(uid, arg, arg2 === undefined ? undefined : Number(arg2)); break;
    default: v = null;
  }
  if (!v) return null;
  return ui(chatId, v.html, v.rows, editId);
}

// ----- Файлы -----
// Кнопка файла ссылается на постоянный номер записи «чат + путь», а не на строку списка:
// после изменения папки старая кнопка не может указать на другой файл.
const fileRefs = new Map(); // uid -> Map(ref -> {conv, path, name, type, size})
let refSeq = 0;
function fileRef(uid, convId, f) {
  let m = fileRefs.get(uid);
  if (!m) { m = new Map(); fileRefs.set(uid, m); }
  for (const [k, x] of m) {
    if (x.conv === convId && x.path === f.path) { // тот же файл — та же кнопка, старые кнопки продолжают работать
      m.delete(k);
      m.set(k, { ...x, type: f.type, size: f.size });
      return k;
    }
  }
  const ref = (++refSeq).toString(36);
  m.set(ref, { conv: convId, path: f.path, name: f.name, type: f.type, size: f.size });
  while (m.size > 400) m.delete(m.keys().next().value);
  return ref;
}
/** Запись файла по ref — только для текущего чата пользователя. */
function fileByRef(uid, ref) {
  const x = fileRefs.get(uid)?.get(ref);
  const c = fileCtx(uid);
  return x && c && x.conv === c.id ? { c, f: x } : null;
}
function fileCtx(uid) {
  const c = currentConv(uid, { create: false });
  return c && c.mode === 'agent' ? c : null;
}
async function showFiles(chatId, uid, dir = '/workspace', editId = null) {
  const c = currentConv(uid, { create: false });
  if (!c) return ui(chatId, 'Сначала начните чат: просто напишите сообщение.', [[BACK]], editId);
  if (c.mode !== 'agent') return ui(chatId, 'Файлы есть только в режиме агента.', [[{ text: 'Включить режим агента', cb: 'm:agent' }], [BACK]], editId);
  let r;
  try { r = await sandbox.listFiles(c.id, dir, { depth: 1, network: netOf(c) }); } catch (e) { return ui(chatId, esc(e.message), [[{ text: 'В начало', cb: 'fls' }, BACK]], editId); }
  const all = r.items.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
  const items = all.slice(0, 40);
  const cwd = r.dir || dir;
  const prev = lists.get(uid) || {};
  lists.set(uid, { ...prev, dir: cwd, conv: c.id, uploadDir: prev.uploadDir === cwd ? cwd : null });
  const rows = items.map((f) => [{ text: (f.type === 'dir' ? `${f.name}/` : `${f.name} · ${fmtSize(f.size)}`).slice(0, 60), cb: `f:${fileRef(uid, c.id, f)}` }]);
  const nav = [];
  if (cwd !== '/workspace') nav.push({ text: '‹ Вверх', cb: 'fup' });
  nav.push({ text: 'Обновить', cb: 'frf' });
  rows.push(nav);
  rows.push([{ text: 'Загрузить сюда', cb: 'fupl' }, { text: 'Новая папка', cb: 'fmk' }]);
  rows.push([{ text: 'Скачать папку архивом', cb: 'farc' }]);
  rows.push([APP_BTN(`/c/${c.id}`), BACK]);
  const more = all.length > items.length ? `\nПоказаны первые ${items.length} из ${all.length}.` : '';
  const text = `<b>Файлы</b> · чат «${esc(c.title)}»\n<code>${esc(cwd)}</code>\n${items.length ? 'Папка — открыть, файл — действия.' : 'Папка пуста.'}${more}`;
  return ui(chatId, text, rows, editId);
}

const PREVIEW_EXT = /\.(txt|md|csv|tsv|json|jsonl|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|php|sh|ya?ml|toml|ini|cfg|conf|sql|log|env\.example)$/i;
async function showFileItem(chatId, uid, ref, editId) {
  const r0 = fileByRef(uid, ref);
  if (!r0) return showFiles(chatId, uid, '/workspace', editId);
  const { c, f } = r0;
  const lines = [`<b>${esc(f.name)}</b>`, `<code>${esc(f.path)}</code>`, `Размер: ${fmtSize(f.size || 0)}`];
  if (PREVIEW_EXT.test(f.name) && (f.size || 0) <= 512 * 1024) {
    try {
      const r = await sandbox.readFileBytes(c.id, f.path, { maxBytes: 4000, restrictToWorkspace: true, network: netOf(c) });
      const t = r.data.toString('utf8').slice(0, 1500);
      if (t.trim()) lines.push('', `<pre>${esc(t)}</pre>${r.truncated || r.data.length > 1500 ? '\n<i>… начало файла</i>' : ''}`);
    } catch { /* без предпросмотра */ }
  }
  return ui(chatId, lines.join('\n'), [
    [{ text: 'Прислать файл', cb: `fs:${ref}` }, { text: 'Удалить', cb: `fd:${ref}` }],
    [{ text: '‹ К папке', cb: 'frf' }, BACK],
  ], editId);
}

async function sendFile(chatId, uid, p) {
  const c = currentConv(uid, { create: false });
  if (!c) return send(chatId, 'Сначала начните чат.');
  call('sendChatAction', { chat_id: chatId, action: 'upload_document' }).catch(() => {});
  try {
    const r = await sandbox.readFileBytes(c.id, p, { maxBytes: 49 * 1024 * 1024, restrictToWorkspace: true, network: netOf(c) });
    if (r.truncated) return ui(chatId, 'Файл больше 49 МБ: Telegram не позволит его отправить. Скачайте его в приложении.', [[APP_BTN(`/c/${c.id}`)]]);
    return await sendDocumentTo(chatId, r.data, path.posix.basename(r.path) || 'file', r.path);
  } catch (e) {
    return send(chatId, esc(e.message));
  }
}

async function sendArchive(chatId, c, dir) {
  call('sendChatAction', { chat_id: chatId, action: 'upload_document' }).catch(() => {});
  try {
    const p = sandbox.resolveContainerPath(dir, { restrictToWorkspace: true });
    const stream = await sandbox.archiveStream(c.id, p, { network: netOf(c) });
    const chunks = [];
    let size = 0;
    for await (const ch of stream) {
      size += ch.length;
      if (size > 49 * 1024 * 1024) { stream.destroy(); return send(chatId, 'Архив больше 49 МБ: Telegram не позволит его отправить. Скачайте его в приложении.'); }
      chunks.push(ch);
    }
    return await sendDocumentTo(chatId, Buffer.concat(chunks), `${p === '/workspace' ? 'workspace' : path.posix.basename(p)}.tar.gz`, p);
  } catch (e) {
    return send(chatId, esc(e.message));
  }
}

function sendExport(chatId, c) {
  const e = exportMarkdown(c);
  return sendDocumentTo(chatId, Buffer.from(e.text, 'utf8'), e.name, c.title);
}

/** Все данные пользователя одним файлом: чаты, память, настройки. */
function sendDump(chatId, uid) {
  const owner = userIdFor(uid);
  const parts = [`# Мои данные`, '', `Выгрузка: ${new Date().toISOString()}`, ''];
  const mems = memories.list(owner);
  parts.push('# Память', '', ...(mems.length ? mems.map((m) => `- ${m.text}`) : ['(пусто)']), '');
  const d = defaults(owner);
  parts.push('# Настройки по умолчанию', '', '```json', JSON.stringify(d, null, 2), '```', '');
  for (const c of conversations.list(owner)) parts.push('---', '', exportMarkdown(conversations.get(c.id)).text, '');
  return sendDocumentTo(chatId, Buffer.from(parts.join('\n'), 'utf8'), `my-data-${new Date().toISOString().slice(0, 10)}.md`, 'Все ваши чаты, память и настройки');
}

// ----- Приглашение -----
// Ссылку не показываем: кнопка открывает окно «Поделиться», где владелец выбирает, кому отправить.
function sendInvite(chatId) {
  const link = `https://t.me/${me.username}?start=${createInvite()}`;
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent('Приглашение в ИИ-агента')}`;
  return ui(chatId, '<b>Приглашение создано</b>\n\nОдноразовое, действует 7 дней. У приглашённого будет своя база: чаты, файлы и память. Ваши данные ему недоступны.',
    [[{ text: 'Отправить приглашение', url: share }], [BACK]]);
}

// ----- Действия -----
function startRunFor(chatId, uid, fn, replyTo, conv = null) {
  const c = conv || currentConv(uid);
  if (activeRun(c.id)) {
    return ui(chatId, 'Агент ещё отвечает в этом чате.', [[{ text: 'Остановить', cb: `stop:${c.id}` }]]);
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
  if (patch.settings) upd.settings = sanitizeSettings(patch.settings, patch.reset ? DEFAULT_SETTINGS : sanitizeSettings(c.settings));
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
// Ожидание текстового ввода: uid -> {type, id, msgId}
const inputs = new Map();
const ask = (chatId, uid, want, html, cancelCb, editId) => {
  inputs.set(uid, { ...want, msgId: editId });
  return ui(chatId, html, [[{ text: 'Отмена', cb: cancelCb }]], editId);
};
const safeName = (s) => String(s).replace(/[/\\]/g, '_').replace(/^\.+/, '_').replace(/[\0-\x1f]/g, '').trim().slice(0, 120);

/** Обработать ожидаемый текстовый ввод. true — сообщение использовано. */
async function onInput(chatId, uid, want, text) {
  const owner = userIdFor(uid);
  const one = text.replace(/\s+/g, ' ').trim();
  switch (want.type) {
    case 'rename': {
      const c = conversations.getOwned(want.id, owner);
      if (!c) { await send(chatId, 'Чат не найден.'); return true; }
      conversations.update(c.id, { title: one.slice(0, 120) || c.title });
      const v = viewChat(uid, c.id);
      await ui(chatId, v.html, v.rows, want.msgId);
      return true;
    }
    case 'search':
      lists.set(uid, { ...(lists.get(uid) || {}), query: one.slice(0, 100) });
      await show(chatId, uid, 'sr:0', want.msgId);
      return true;
    case 'memadd':
      if (memories.count(owner) >= 200) await send(chatId, 'Память заполнена (200 записей). Удалите устаревшие.');
      else memories.add(owner, text.trim().slice(0, 2000));
      await show(chatId, uid, 'mem:0', want.msgId);
      return true;
    case 'memedit': {
      const ok = memories.update(owner, want.id, text.trim().slice(0, 2000));
      const v = ok ? viewMemItem(uid, want.id) : null;
      if (v) await ui(chatId, v.html, v.rows, want.msgId); else await show(chatId, uid, 'mem:0', want.msgId);
      return true;
    }
    case 'prompt':
      patchChat(uid, { settings: { system_prompt: text.trim() } });
      await show(chatId, uid, 'sp', want.msgId);
      return true;
    case 'mkdir': {
      const c = fileCtx(uid);
      const dir = lists.get(uid)?.dir || '/workspace';
      if (!c || c.id !== want.id) { await send(chatId, 'Чат сменился, откройте файлы заново.'); return true; }
      const name = safeName(one);
      if (!name) { await send(chatId, 'Пустое имя.'); return true; }
      try { await sandbox.makeDir(c.id, path.posix.join(dir, name), { network: netOf(c) }); } catch (e) { await send(chatId, esc(e.message)); }
      await showFiles(chatId, uid, dir, want.msgId);
      return true;
    }
    case 'edit': {
      const c = conversations.getOwned(want.id, owner);
      if (!c) { await send(chatId, 'Чат не найден.'); return true; }
      const last = [...messages.list(c.id)].reverse().find((m) => m.role === 'user');
      if (!last) { await send(chatId, 'Нечего изменять.'); return true; }
      setUserState(uid, { conv: c.id });
      await startRunFor(chatId, uid, (cv) => editAndResend(cv.id, last.id, buildUserContent({ content: text })), null, c);
      return true;
    }
    default: return false;
  }
}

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
    rememberProfile(uid, msg.from);
    await send(chatId, 'Готово, доступ открыт.');
    return show(chatId, uid, 'home');
  }
  if (!isAllowed(uid) && cmd === '/start' && /^[\w-]{10,40}$/.test(arg)) {
    if (!useInvite(arg)) return send(chatId, 'Приглашение недействительно или уже использовано.');
    addMember(uid, tgName(msg.from));
    rememberProfile(uid, msg.from);
    await send(chatId, 'Добро пожаловать! У вас своя база: чаты, файлы и память видите только вы.');
    return show(chatId, uid, 'home');
  }
  if (!isAllowed(uid)) {
    if (strSet('tg_blocked').has(String(uid))) return send(chatId, 'Доступ к боту для вас закрыт.');
    return send(chatId, 'Это приватный бот. Доступ — по приглашению владельца.');
  }
  // Открытый доступ: новый пользователь регистрируется сам при первом сообщении.
  if (T.open && !isOwnerTg(uid) && !memberTgIds().has(String(uid))) {
    addMember(uid, tgName(msg.from));
    rememberProfile(uid, msg.from);
    await send(chatId, '<b>Добро пожаловать!</b>\n\nЭто ИИ-агент: он пишет и запускает код, работает с файлами и ищет в интернете. У вас своя отдельная база: ваши чаты, файлы и память видите только вы.\n\nПросто напишите задачу.');
    if (cmd === '/start' || !text) return show(chatId, uid, 'home');
  }
  rememberProfile(uid, msg.from);

  // Ожидаемый ввод: название, поиск, запись памяти и т. п.
  const want = inputs.get(uid);
  if (want && text && !cmd) {
    inputs.delete(uid);
    if (await onInput(chatId, uid, want, text)) return null;
  }
  if (cmd) inputs.delete(uid);

  switch (cmd) {
    case '/start': case '/menu': return show(chatId, uid, 'home');
    case '/help': return show(chatId, uid, 'help');
    case '/app': {
      const c = currentConv(uid, { create: false });
      return ui(chatId, 'Полный интерфейс откроется прямо в Telegram.', [[APP_BTN(c ? `/c/${c.id}` : '/')]]);
    }
    case '/account': case '/me': return show(chatId, uid, 'acc');
    case '/logout':
      if (T.open && !isOwnerTg(uid)) return ui(chatId, 'Бот открыт для всех, выходить не нужно. Чтобы удалить свои данные, откройте Аккаунт.', [[{ text: 'Аккаунт', cb: 'v:acc' }]]);
      return ui(chatId, 'Выйти из бота? Чтобы вернуться, понадобится новое приглашение или пароль. Ваши данные сохранятся.', [[{ text: 'Выйти', cb: 'byey' }, { text: 'Отмена', cb: 'v:home' }]]);
    case '/invite': {
      if (!isOwnerTg(uid)) return send(chatId, 'Приглашать может только владелец.');
      return sendInvite(chatId);
    }
    case '/users': {
      if (!isOwnerTg(uid)) return send(chatId, 'Список пользователей доступен только владельцу.');
      return show(chatId, uid, 'users');
    }
    case '/new': {
      const mode = /чат|chat/i.test(arg) ? 'chat' : /агент|agent/i.test(arg) ? 'agent' : null;
      if (!mode) return show(chatId, uid, 'newc');
      newChat(uid, mode);
      return show(chatId, uid, 'home');
    }
    case '/chats': return show(chatId, uid, 'chats:0');
    case '/history': {
      const c = currentConv(uid, { create: false });
      return c ? show(chatId, uid, `hist:${c.id}`) : send(chatId, 'Сначала начните чат.');
    }
    case '/search':
      if (!arg) return ask(chatId, uid, { type: 'search' }, 'Что искать? Отправьте слово или фразу из названия или переписки.', 'v:chats:0');
      lists.set(uid, { ...(lists.get(uid) || {}), query: arg.slice(0, 100) });
      return show(chatId, uid, 'sr:0');
    case '/mode': case '/settings': return show(chatId, uid, 'set');
    case '/model': return show(chatId, uid, 'model:0');
    case '/memory': return show(chatId, uid, 'mem:0');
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
      const name = safeName(msg.document.file_name || 'file') || 'file';
      const { buf } = await download(msg.document.file_id, 20 * 1024 * 1024);
      const L = lists.get(uid);
      // «Загрузить сюда» из файлов: файл просто сохраняется в выбранную папку.
      if (c.mode === 'agent' && L?.uploadDir && L.conv === c.id && !text) {
        const saved = await sandbox.writeFileBytes(c.id, path.posix.join(L.uploadDir, name), buf, { restrictToWorkspace: true, network: netOf(c) });
        await send(chatId, `Сохранено: <code>${esc(saved)}</code> (${fmtSize(buf.length)})`);
        return showFiles(chatId, uid, L.uploadDir);
      }
      if (c.mode === 'agent') {
        const saved = await sandbox.writeFileBytes(c.id, `/workspace/uploads/${name}`, buf, { restrictToWorkspace: true, network: netOf(c) });
        p.notes.push(`Загружен файл: ${saved} (${fmtSize(buf.length)})`);
      } else if (TEXT_EXT.test(name) && buf.length <= 400 * 1024) {
        p.notes.push(`Файл ${name}:\n\`\`\`\n${buf.toString('utf8')}\n\`\`\``);
      } else {
        return ui(chatId, 'В режиме обычного чата можно присылать только текстовые файлы до 400 КБ.', [[{ text: 'Включить режим агента', cb: 'm:agent' }]]);
      }
    } else if (msg.voice || msg.audio || msg.video || msg.video_note || msg.sticker) {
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

/** Имя и username для раздела «Аккаунт» (хранятся в состоянии бота, не в базе чатов). */
function rememberProfile(uid, from) {
  const name = tgName(from).slice(0, 64);
  const username = String(from?.username || '').slice(0, 64);
  const st = userState(uid);
  if (st.name !== name || st.username !== username) setUserState(uid, { name, username });
}

async function onCallback(q) {
  const uid = q.from.id;
  const chatId = q.message?.chat.id;
  const msgId = q.message?.message_id;
  const data = q.data || '';
  const answer = (text, alert = false) => call('answerCallbackQuery', { callback_query_id: q.id, text, show_alert: alert }).catch(() => {});
  if (!chatId || !isAllowed(uid)) return answer('Нет доступа');
  rememberProfile(uid, q.from);
  inputs.delete(uid); // любая кнопка отменяет ожидание ввода
  const owner = userIdFor(uid);
  const i = data.indexOf(':');
  const act = i < 0 ? data : data.slice(0, i);
  const arg = i < 0 ? '' : data.slice(i + 1);
  const ownChat = (id) => conversations.getOwned(id, owner); // только свои чаты
  const showChat = (id) => { const v = viewChat(uid, id); return v ? ui(chatId, v.html, v.rows, msgId) : show(chatId, uid, 'chats:0', msgId); };

  switch (act) {
    case 'noop': return answer();
    case 'appwait': return answer('Приложение ещё запускается, попробуйте через минуту', true);
    case 'v': {
      const r = await show(chatId, uid, arg, msgId);
      return answer(r === null ? 'Нет доступа' : undefined);
    }
    case 'regen': answer(); return startRunFor(chatId, uid, (c) => regenerate(c.id));
    case 'cont': answer(); return startRunFor(chatId, uid, (c) => continueConversation(c.id));
    case 'rg': case 'ct': { // из истории: конкретный чат
      const c = ownChat(arg);
      if (!c) return answer('Чат не найден');
      answer();
      setUserState(uid, { conv: c.id });
      return startRunFor(chatId, uid, (cv) => (act === 'rg' ? regenerate(cv.id) : continueConversation(cv.id)), null, c);
    }
    case 'ed': {
      const c = ownChat(arg);
      if (!c) return answer('Чат не найден');
      answer();
      return ask(chatId, uid, { type: 'edit', id: c.id }, 'Отправьте исправленный запрос. Последний ответ будет заменён новым.', `h:${c.id}`, msgId);
    }
    case 'stop': { // stop:<id> — конкретный чат (только свой), иначе текущий
      const c = arg ? ownChat(arg) : currentConv(uid, { create: false });
      return answer(c && stopRun(c.id) ? 'Останавливаю' : 'Уже остановлено');
    }
    case 'new': {
      const c = newChat(uid, arg === 'chat' ? 'chat' : arg === 'agent' ? 'agent' : undefined);
      answer(`Новый чат · ${MODE_LABEL[c.mode]}`);
      return show(chatId, uid, 'home', msgId);
    }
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
      const idx = Number(arg);
      const m = lists.get(uid)?.models?.[idx];
      if (!m) return answer('Список устарел, откройте его заново');
      patchChat(uid, { model: m });
      answer(`Модель: ${shortM(m)}`);
      return show(chatId, uid, `model:${Math.floor(idx / MODELS_PER_PAGE)}`, msgId);
    }
    case 'st': {
      const c = currentConv(uid);
      const s = sanitizeSettings(c.settings);
      if (arg === 'net') patchChat(uid, { settings: { network: !s.network } });
      else if (arg === 'mode') patchChat(uid, { mode: c.mode === 'agent' ? 'chat' : 'agent' });
      else if (arg === 'reset') patchChat(uid, { settings: {}, reset: true });
      answer(arg === 'reset' ? 'Настройки сброшены' : 'Сохранено');
      return show(chatId, uid, 'set', msgId);
    }
    case 'so': answer(); return show(chatId, uid, `so:${arg}`, msgId);
    case 'sv': {
      const [name, n] = arg.split(':');
      const o = OPTIONS[name];
      const val = o?.values[Number(n)];
      if (!o || val === undefined) return answer();
      patchChat(uid, { settings: { [o.key]: val } });
      answer(`${o.title}: ${o.label(val)}`.slice(0, 190));
      return show(chatId, uid, 'set', msgId);
    }
    case 'spin': answer(); return ask(chatId, uid, { type: 'prompt' }, 'Отправьте текст инструкций одним сообщением (до 20 000 символов).', 'v:sp', msgId);
    case 'spclr': patchChat(uid, { settings: { system_prompt: '' } }); answer('Инструкции убраны'); return show(chatId, uid, 'sp', msgId);
    case 'srch': answer(); return ask(chatId, uid, { type: 'search' }, 'Что искать? Отправьте слово или фразу из названия или переписки.', 'v:chats:0', msgId);
    case 'ch': {
      if (!ownChat(arg)) return answer('Чат не найден');
      answer();
      return showChat(arg);
    }
    case 'h': { // h:<id> или h:<id>:<номер запроса>
      const [id, n] = arg.split(':');
      if (!ownChat(id)) return answer('Чат не найден');
      answer();
      return show(chatId, uid, n === undefined ? `hist:${id}` : `hist:${id}:${n}`, msgId);
    }
    case 'ex': {
      const c = ownChat(arg);
      if (!c) return answer('Чат не найден');
      answer('Готовлю файл');
      return sendExport(chatId, c).catch((e) => send(chatId, esc(e.message)));
    }
    case 'op': {
      const c = ownChat(arg);
      if (!c) return answer('Чат не найден');
      setUserState(uid, { conv: c.id });
      pending.delete(uid);
      answer(`Продолжаем: ${c.title}`.slice(0, 190));
      return showChat(c.id);
    }
    case 'pn': {
      const c = ownChat(arg);
      if (!c) return answer('Чат не найден');
      conversations.update(c.id, { pinned: !c.pinned });
      answer(c.pinned ? 'Откреплён' : 'Закреплён');
      return showChat(c.id);
    }
    case 'rn': {
      const c = ownChat(arg);
      if (!c) return answer('Чат не найден');
      answer();
      return ask(chatId, uid, { type: 'rename', id: c.id }, `Отправьте новое название для «${esc(c.title)}».`, `ch:${c.id}`, msgId);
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
    // ----- Файлы -----
    case 'files': answer(); return showFiles(chatId, uid); // из ответа — отдельным сообщением
    case 'fls': answer(); return showFiles(chatId, uid, '/workspace', msgId); // из меню — на месте
    case 'frf': answer(); return showFiles(chatId, uid, lists.get(uid)?.dir || '/workspace', msgId);
    case 'fup': answer(); return showFiles(chatId, uid, path.posix.dirname(lists.get(uid)?.dir || '/workspace'), msgId);
    case 'f': {
      const r = fileByRef(uid, arg);
      if (!r) return answer('Список устарел, откройте файлы заново');
      answer();
      return r.f.type === 'dir' ? showFiles(chatId, uid, r.f.path, msgId) : showFileItem(chatId, uid, arg, msgId);
    }
    case 'fs': {
      const r = fileByRef(uid, arg);
      if (!r) return answer('Список устарел, откройте файлы заново');
      answer('Отправляю');
      return sendFile(chatId, uid, r.f.path);
    }
    case 'fd': {
      const r = fileByRef(uid, arg);
      if (!r) return answer('Список устарел, откройте файлы заново');
      answer();
      return ui(chatId, `Удалить <code>${esc(r.f.path)}</code>?`, [[{ text: 'Удалить', cb: `fdy:${arg}` }, { text: 'Отмена', cb: `f:${arg}` }]], msgId);
    }
    case 'fdy': {
      const r = fileByRef(uid, arg);
      if (!r) return answer('Список устарел, откройте файлы заново');
      try { await sandbox.deletePath(r.c.id, r.f.path, { network: netOf(r.c) }); answer('Удалено'); } catch (e) { answer(e.message.slice(0, 190), true); }
      fileRefs.get(uid)?.delete(arg);
      return showFiles(chatId, uid, path.posix.dirname(r.f.path), msgId);
    }
    case 'fmk': {
      const c = fileCtx(uid);
      if (!c) return answer('Файлы есть только в режиме агента');
      answer();
      return ask(chatId, uid, { type: 'mkdir', id: c.id }, `Название новой папки в <code>${esc(lists.get(uid)?.dir || '/workspace')}</code>:`, 'frf', msgId);
    }
    case 'fupl': {
      const c = fileCtx(uid);
      const L = lists.get(uid);
      if (!c || !L || L.conv !== c.id) return answer('Откройте файлы заново');
      lists.set(uid, { ...L, uploadDir: L.dir });
      answer();
      return ui(chatId, `Пришлите файл документом: он сохранится в <code>${esc(L.dir)}</code>.\n\nЧтобы файл получил агент вместе с заданием, пришлите его с подписью.`, [[{ text: 'Отмена', cb: 'fupx' }]], msgId);
    }
    case 'fupx': {
      const L = lists.get(uid);
      if (L) lists.set(uid, { ...L, uploadDir: null });
      answer();
      return showFiles(chatId, uid, L?.dir || '/workspace', msgId);
    }
    case 'farc': {
      const c = fileCtx(uid);
      if (!c) return answer('Файлы есть только в режиме агента');
      answer('Собираю архив');
      return sendArchive(chatId, c, lists.get(uid)?.dir || '/workspace');
    }
    // ----- Память -----
    case 'ma': answer(); return ask(chatId, uid, { type: 'memadd' }, 'Что запомнить? Отправьте одним сообщением.', 'v:mem:0', msgId);
    case 'mi': {
      const v = viewMemItem(uid, Number(arg));
      if (!v) { answer('Запись уже удалена'); return show(chatId, uid, 'mem:0', msgId); }
      answer();
      return ui(chatId, v.html, v.rows, msgId);
    }
    case 'me': {
      const v = viewMemItem(uid, Number(arg));
      if (!v) return answer('Запись уже удалена');
      answer();
      return ask(chatId, uid, { type: 'memedit', id: Number(arg) }, 'Отправьте новый текст записи.', `mi:${arg}`, msgId);
    }
    case 'mx': {
      const ok = memories.delete(owner, Number(arg));
      answer(ok ? 'Удалено' : 'Уже удалено');
      return show(chatId, uid, 'mem:0', msgId);
    }
    case 'mclr': answer(); return ui(chatId, 'Очистить всю долговременную память?', [[{ text: 'Очистить', cb: 'mclry' }, { text: 'Отмена', cb: 'v:mem:0' }]], msgId);
    case 'mclry': {
      for (const m of memories.list(owner)) memories.delete(owner, m.id);
      answer('Память очищена');
      return show(chatId, uid, 'mem:0', msgId);
    }
    case 'pclr': pending.delete(uid); answer('Вложения убраны'); return call('deleteMessage', { chat_id: chatId, message_id: msgId }).catch(() => {});
    // ----- Аккаунт -----
    case 'dump': answer('Готовлю файл'); return sendDump(chatId, uid).catch((e) => send(chatId, esc(e.message)));
    case 'sx': answer(); return ui(chatId, owner === OWNER
      ? 'Завершить все входы? Выйдут все открытые приложения <b>и браузеры</b>, где вы входили по паролю.'
      : 'Завершить все входы в приложение? Открытые окна приложения потребуют открыть его заново из бота.',
    [[{ text: 'Завершить', cb: 'sxy' }, { text: 'Отмена', cb: 'v:acc' }]], msgId);
    case 'sxy': sessions.deleteForUser(owner); answer('Все входы завершены'); return show(chatId, uid, 'acc', msgId);
    case 'wipe': answer(); return ui(chatId, `<b>Удалить ${owner === OWNER ? 'все чаты и память' : 'все ваши данные'}?</b>\n\nБудут удалены все чаты, их файлы, память и настройки. Восстановить их будет нельзя. Перед этим можно скачать данные.`,
      [[{ text: 'Скачать данные', cb: 'dump' }], [{ text: 'Удалить безвозвратно', cb: 'wipey' }, { text: 'Отмена', cb: 'v:acc' }]], msgId);
    case 'wipey': {
      for (const c of conversations.list(owner)) stopRun(c.id);
      const ids = clearUserData(owner);
      for (const id of ids) sandbox.destroySandbox(id).catch(() => {});
      setUserState(uid, { conv: null });
      pending.delete(uid);
      answer('Данные удалены', true);
      return show(chatId, uid, 'acc', msgId);
    }
    case 'bye': answer(); return ui(chatId, 'Выйти из бота? Чтобы вернуться, понадобится новое приглашение или пароль. Ваши данные сохранятся.', [[{ text: 'Выйти', cb: 'byey' }, { text: 'Отмена', cb: 'v:acc' }]], msgId);
    case 'byey':
      if (T.open && owner !== OWNER) return answer('Бот открыт для всех, выходить не нужно', true);
      if (owner === OWNER && String(uid) === String(config.telegram.ownerId)) return answer('Владелец из настроек не может выйти', true);
      revoke(uid);
      setUserState(uid, { conv: null });
      answer();
      return ui(chatId, 'Вы вышли. Чтобы вернуться, понадобится новое приглашение или пароль.', [], msgId);
    // ----- Пользователи (владелец) -----
    case 'invite': {
      if (!isOwnerTg(uid)) return answer('Нет доступа');
      answer();
      return sendInvite(chatId);
    }
    case 'us': {
      const v = viewUser(uid, arg);
      if (!v) return answer('Нет доступа');
      answer();
      return ui(chatId, v.html, v.rows, msgId);
    }
    case 'ub': {
      if (!isOwnerTg(uid)) return answer('Нет доступа');
      const b = strSet('tg_blocked'); b.delete(String(arg)); saveSet('tg_blocked', b);
      answer('Разблокирован');
      return show(chatId, uid, 'users', msgId);
    }
    case 'rv': {
      if (!isOwnerTg(uid)) return answer('Нет доступа');
      if (ownerTgIds().has(String(arg))) return answer('Владельца заблокировать нельзя', true);
      if (T.allowed.includes(arg)) return answer('Этот пользователь задан в TELEGRAM_ALLOWED_USERS — уберите его оттуда', true);
      revoke(arg);
      answer(T.open ? 'Заблокирован' : 'Доступ отозван');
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

// Состояние бота для диагностики (без токена): off | starting | ok | error.
let state = { state: T.token ? 'starting' : 'off', error: T.token ? '' : (T.tokenRaw ? 'токен не похож на токен бота' : 'токен не задан') };
export const botState = () => state;
const cleanErr = (e) => String(e?.message || e).replace(/\d{5,15}:[A-Za-z0-9_-]{20,}/g, '***').slice(0, 120);

/** Запуск бота. Если Telegram временно недоступен, пробуем снова, пока не получится. */
export async function start() {
  if (running || starting) return;
  starting = true;
  for (let attempt = 0; ; attempt++) {
    try {
      me = await call('getMe', {}, { retries: 1 });
      break;
    } catch (e) {
      state = { state: 'error', error: cleanErr(e) };
      console.error('[telegram] бот не запустился:', state.error);
      if (e.code === 401 || e.code === 404) { starting = false; return; } // неверный токен — повтор не поможет
      await sleep(Math.min(60000, 5000 * (attempt + 1)));
    }
  }
  starting = false;
  state = { state: 'ok', error: '' };
  running = true;
  console.log(`[telegram] бот @${me.username} запущен`);
  await call('deleteWebhook', { drop_pending_updates: false }).catch(() => {});
  await call('setMyCommands', {
    commands: [
      ['menu', 'Меню'], ['app', 'Открыть приложение'], ['new', 'Новый чат'], ['chats', 'Чаты'], ['history', 'История чата'],
      ['search', 'Поиск по чатам'], ['files', 'Файлы'], ['model', 'Модель'], ['settings', 'Настройки'], ['memory', 'Память'],
      ['account', 'Мой аккаунт'], ['stop', 'Остановить ответ'], ['retry', 'Ответить заново'], ['help', 'Помощь'],
    ].map(([command, description]) => ({ command, description })),
  }).catch(() => {});
  await call('setMyDescription', { description: `ИИ-агент: пишет и запускает код, работает с файлами, ищет в интернете.${T.open ? ' У каждого пользователя свои чаты и данные.' : ' Доступ по приглашению.'}` }).catch(() => {});
  await call('setMyShortDescription', { short_description: 'Личный ИИ-агент' }).catch(() => {});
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

/**
 * Тихий перезапуск: бот перестаёт забирать новые сообщения, но дописывает текущие ответы.
 * Непрочитанные сообщения Telegram хранит у себя, их заберёт следующий запуск сервера.
 */
export function pausePolling() {
  running = false;
  pollAbort?.abort();
}

export function stop() {
  running = false;
  pollAbort?.abort();
  for (const r of activeReplies.values()) clearInterval(r.typing);
}
