/* global marked, DOMPurify, hljs */
'use strict';

// ====================== Утилиты ======================
const $ = (sel, root = document) => root.querySelector(sel);
const SVG = 'http://www.w3.org/2000/svg';

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** Иконка из набора в index.html. */
function icon(name, cls = '') {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', `i ${cls}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
  return svg;
}
function logoMark(cls = 'mark') {
  const svg = icon('logo');
  svg.setAttribute('class', cls);
  return svg;
}
const iconBtn = (name, title, onclick, cls = '') => h('button', { class: `icon-btn sm ${cls}`, title, 'aria-label': title, onclick }, icon(`i-${name}`));

const fmtSize = (n) => (n < 1024 ? `${n} Б` : n < 1048576 ? `${(n / 1024).toFixed(1)} КБ` : `${(n / 1048576).toFixed(1)} МБ`);
const fmtNum = (n) => new Intl.NumberFormat('ru-RU').format(n || 0);
const fmtSec = (ms) => (ms < 10000 ? `${(ms / 1000).toFixed(1)} с` : ms < 60000 ? `${Math.round(ms / 1000)} с` : `${Math.floor(ms / 60000)} мин ${Math.round((ms % 60000) / 1000)} с`);

function toast(text, kind = '') {
  const t = h('div', { class: `toast ${kind}` }, icon(kind === 'error' ? 'i-alert' : 'i-check'), h('span', { text }));
  $('#toasts').append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, kind === 'error' ? 6000 : 2600);
}

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      btn.classList.add('done');
      btn.querySelector('use')?.setAttribute('href', '#i-check');
      setTimeout(() => { btn.classList.remove('done'); btn.querySelector('use')?.setAttribute('href', '#i-copy'); }, 1600);
    } else toast('Скопировано');
  } catch { toast('Не удалось скопировать', 'error'); }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  return '';
}
function imagesOf(content) {
  return Array.isArray(content) ? content.filter((p) => p.type === 'image_url').map((p) => p.image_url.url) : [];
}
const tg = () => window.Telegram?.WebApp;
const haptic = (kind = 'light') => { try { tg()?.HapticFeedback?.impactOccurred(kind); } catch { /* нет */ } };

// ====================== Markdown ======================
marked.use({ gfm: true, breaks: false });
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer nofollow');
  }
  // Внешние картинки в ответе модели — канал утечки данных при prompt injection
  // (![](https://evil/?data=...)). Не загружаем их автоматически.
  if (node.tagName === 'IMG') {
    const src = node.getAttribute('src') || '';
    if (!/^data:image\/(png|jpeg|gif|webp);/i.test(src)) {
      node.removeAttribute('src');
      node.setAttribute('data-blocked-src', src.slice(0, 2000));
    }
  }
});
const PURIFY = {
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'link', 'meta', 'base'],
  FORBID_ATTR: ['style', 'srcset'],
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|data:image\/(?:png|jpeg|gif|webp);|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
};

function highlightInto(code, text, lang) {
  try {
    if (lang && hljs.getLanguage(lang)) code.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
    else if (text.length < 20000) code.innerHTML = hljs.highlightAuto(text).value;
    code.classList.add('hljs');
  } catch { code.textContent = text; }
}

/** Markdown → безопасный DOM. highlight=false — быстрый режим для ещё печатающегося текста. */
function mdNodes(text, { highlight = true } = {}) {
  const tpl = document.createElement('template');
  tpl.innerHTML = DOMPurify.sanitize(marked.parse(text || ''), PURIFY);
  const root = tpl.content;
  for (const img of root.querySelectorAll('img[data-blocked-src]')) {
    const url = img.getAttribute('data-blocked-src');
    const safe = /^https?:\/\//i.test(url);
    img.replaceWith(h('span', { class: 'blocked-img', title: url }, icon('i-image'), 'Внешнее изображение не загружено',
      safe ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer nofollow' }, 'открыть') : null));
  }
  // Таблицы: каждой ячейке — подпись из заголовка, чтобы на телефоне строка стала карточкой.
  for (const table of root.querySelectorAll('table')) {
    const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    if (!heads.length) continue;
    table.classList.add('rtable');
    for (const tr of table.querySelectorAll('tbody tr')) {
      [...tr.children].forEach((td, i) => {
        td.dataset.label = heads[i] || '';
        const cell = document.createElement('div'); // содержимое — одним блоком (сетка не разбирает строку на части)
        cell.className = 'cell';
        cell.append(...td.childNodes);
        td.append(cell);
      });
    }
  }
  for (const pre of root.querySelectorAll('pre')) {
    const code = pre.querySelector('code');
    const lang = (code?.className.match(/language-([\w+#.-]+)/) || [])[1] || '';
    if (code && highlight) highlightInto(code, code.textContent, lang);
    const wrap = h('div', { class: 'codeblock' },
      h('div', { class: 'codeblock-head' }, h('span', { class: 'lang', text: lang || 'код' }),
        h('button', { class: 'icon-btn sm copy-btn', title: 'Копировать', 'aria-label': 'Копировать код' }, icon('i-copy'))));
    pre.replaceWith(wrap);
    wrap.append(pre);
  }
  return root;
}
function renderMarkdown(text, opts) {
  const div = h('div', { class: 'md' });
  div.append(mdNodes(text, opts));
  return div;
}
// Копирование кода — через делегирование, поэтому работает и в клонированных узлах.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('.copy-btn');
  if (!btn) return;
  const pre = btn.closest('.codeblock')?.querySelector('pre');
  if (pre) copyText(pre.textContent, btn);
});

function highlightPre(text, lang) {
  const code = h('code', { class: 'hljs' });
  try {
    code.innerHTML = lang && hljs.getLanguage(lang) ? hljs.highlight(text, { language: lang, ignoreIllegals: true }).value
      : DOMPurify.sanitize(hljs.highlightAuto(text.slice(0, 200000)).value);
  } catch { code.textContent = text; }
  return h('pre', { class: 'preview-pre' }, code);
}

// Кэш отрисованного markdown для истории: при перерисовке не парсим заново.
const mdCache = new Map();
function cachedMarkdown(key, text) {
  const k = `${key}:${text.length}`;
  let node = mdCache.get(k);
  if (!node) {
    node = renderMarkdown(text);
    mdCache.set(k, node);
    if (mdCache.size > 400) mdCache.delete(mdCache.keys().next().value);
  }
  return node.cloneNode(true);
}

// ====================== Telegram Mini App ======================
const inTelegram = /tgWebAppData=/.test(location.hash) || sessionStorage.getItem('ac_tg') === '1';
// В браузере токен живёт в localStorage (нужен для перехода на новый адрес сервера),
// в Mini App — только до закрытия окна.
const tokenStore = inTelegram ? sessionStorage : localStorage;
// Переход со старого адреса: токен приезжает во фрагменте ссылки, сразу убираем его из адреса.
(() => {
  const m = /(?:^#|&)ac_handoff=([A-Za-z0-9_-]{20,100})/.exec(location.hash);
  if (m) {
    tokenStore.setItem('ac_token', m[1]);
    const rest = location.hash.replace(/(^#|&)ac_handoff=[^&]*/, '$1').replace(/^#&/, '#').replace(/&$/, '');
    history.replaceState(null, '', location.pathname + location.search + (rest === '#' ? '' : rest));
  }
  if (/tgWebAppData=/.test(location.hash)) sessionStorage.setItem('ac_tghash', location.hash);
})();
let token = tokenStore.getItem('ac_token') || '';

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('script'));
    document.head.append(s);
  });
}

async function initTelegram() {
  if (!inTelegram) return;
  try { await loadScript('https://telegram.org/js/telegram-web-app.js'); } catch { return; }
  const app = tg();
  if (!app?.initData) return;
  sessionStorage.setItem('ac_tg', '1');
  document.documentElement.classList.add('tg');
  app.ready();
  try { app.expand(); app.disableVerticalSwipes?.(); } catch { /* старый клиент */ }
  const applyInsets = () => {
    const s = app.safeAreaInset || {};
    const c = app.contentSafeAreaInset || {};
    document.documentElement.style.setProperty('--tg-safe-top', `${(s.top || 0) + (c.top || 0)}px`);
    document.documentElement.style.setProperty('--tg-safe-bottom', `${(s.bottom || 0) + (c.bottom || 0)}px`);
  };
  applyInsets();
  app.onEvent?.('safeAreaChanged', applyInsets);
  app.onEvent?.('contentSafeAreaChanged', applyInsets);
  app.BackButton?.onClick(() => backAction());
  if (!token) {
    try {
      const r = await fetch('/api/tg-auth', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'agent-chat' },
        body: JSON.stringify({ initData: app.initData }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.token) { token = d.token; tokenStore.setItem('ac_token', token); } else {
        $('#login-tg').classList.remove('hidden');
        $('#login-tg').textContent = d.error || 'Не удалось войти через Telegram.';
      }
    } catch { /* покажем обычный вход */ }
  }
}

function syncBackButton() {
  const app = tg();
  if (!app?.BackButton) return;
  const need = !$('#modal').classList.contains('hidden') || $('#sidebar').classList.contains('open')
    || !$('#model-pop').classList.contains('hidden') || (!$('#files-panel').classList.contains('hidden') && innerWidth <= 1180);
  if (need) app.BackButton.show(); else app.BackButton.hide();
}
function backAction() {
  if (!$('#modal').classList.contains('hidden')) closeModal(null);
  else if (!$('#model-pop').classList.contains('hidden')) closeModelPop();
  else if ($('#sidebar').classList.contains('open')) closeSidebar();
  else if (!$('#files-panel').classList.contains('hidden')) $('#files-close').click();
  syncBackButton();
}

// ====================== API ======================
let connectionLost = false;
const authHeaders = () => ({ 'X-Requested-With': 'agent-chat', ...(token ? { Authorization: `Bearer ${token}` } : {}) });

async function api(path, { method = 'GET', body, raw, signal } = {}) {
  const headers = authHeaders();
  let payload;
  if (raw !== undefined) { payload = raw; headers['Content-Type'] = 'application/octet-stream'; }
  else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: payload, signal, credentials: 'same-origin' });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    onConnectionLost();
    throw new Error('Нет связи с сервером');
  }
  if (res.status === 502 || (res.status === 503 && !res.headers.get('content-type')?.includes('json'))) {
    onConnectionLost();
    throw new Error('Сервер недоступен');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') {
    if (token) { token = ''; tokenStore.removeItem('ac_token'); }
    showLogin();
    throw new Error(data.error || 'Требуется вход');
  }
  if (!res.ok) throw new Error(data.error || `Ошибка ${res.status}`);
  return data;
}

// ====================== Состояние ======================
const state = {
  me: null,
  convs: [],
  current: null,
  msgs: [],
  running: false,
  live: null, // {msgs: [], tools: {}, notices: []}
  lastSeq: -1,
  stream: null,
  models: [],
  defaults: null,
  attachments: [],
  filesDir: '/workspace',
  filesOpen: localStorage.getItem('filesOpen') === '1',
  search: '',
  autoScroll: true,
};

// ====================== Тема ======================
// Интерфейс всегда тёмный.
function applyTheme() {
  document.documentElement.dataset.theme = 'dark';
  try { tg()?.setHeaderColor?.('#000000'); tg()?.setBackgroundColor?.('#000000'); tg()?.setBottomBarColor?.('#000000'); } catch { /* старый клиент */ }
}
applyTheme();

// ====================== Экран без масштабирования ======================
// Высота приложения = видимая область (клавиатура на телефоне не сдвигает страницу),
// жесты масштабирования отключены.
function fitViewport() {
  const vv = window.visualViewport;
  const hgt = vv ? vv.height : innerHeight;
  document.documentElement.style.setProperty('--app-h', `${Math.round(hgt)}px`);
  if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
}
fitViewport();
window.visualViewport?.addEventListener('resize', fitViewport);
window.visualViewport?.addEventListener('scroll', fitViewport);
addEventListener('resize', fitViewport);
addEventListener('orientationchange', () => setTimeout(fitViewport, 300));
for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
let lastTouchEnd = 0;
document.addEventListener('touchend', (e) => {
  const now = Date.now();
  if (now - lastTouchEnd < 300 && !e.target.closest('input, textarea')) e.preventDefault();
  lastTouchEnd = now;
}, { passive: false });
document.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && ['+', '-', '=', '0'].includes(e.key)) e.preventDefault();
});

// ====================== Вход ======================
function showLogin() {
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  setTimeout(() => $('#login-password').focus(), 50);
}
$('#login-form').onsubmit = async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  const btn = e.submitter || $('#login-form button');
  btn.disabled = true;
  try {
    const r = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'agent-chat', 'X-Token-Mode': '1' },
      body: JSON.stringify({ password: $('#login-password').value }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `Ошибка ${r.status}`);
    if (d.token) { token = d.token; tokenStore.setItem('ac_token', token); }
    $('#login-password').value = '';
    $('#login').classList.add('hidden');
    await boot();
  } catch (err) {
    $('#login-error').textContent = err.message;
    $('.login-card').animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-8px)' }, { transform: 'translateX(8px)' }, { transform: 'translateX(0)' }], { duration: 260 });
  } finally { btn.disabled = false; }
};
$('#btn-logout').onclick = async () => {
  const choice = await confirmModal('Выход', 'Выйти на этом устройстве или завершить все сессии на всех устройствах?', 'Выйти везде', 'Только здесь');
  if (choice === null) return;
  await api(choice ? '/logout-all' : '/logout', { method: 'POST', body: {} }).catch(() => {});
  token = '';
  tokenStore.removeItem('ac_token');
  location.href = '/';
};

// ====================== Модальные окна ======================
let modalResolve = null;
function openModal(title, bodyNodes, footNodes = [], { wide = false } = {}) {
  $('#modal-title').textContent = title;
  $('#modal-body').replaceChildren(...[].concat(bodyNodes));
  $('#modal-foot').replaceChildren(...[].concat(footNodes).filter(Boolean));
  $('.modal-card').classList.toggle('wide', wide);
  $('#modal').classList.remove('hidden');
  syncBackButton();
}
function closeModal(result = null) {
  $('#modal').classList.add('hidden');
  const r = modalResolve;
  modalResolve = null;
  r?.(result);
  syncBackButton();
}
$('#modal-close').onclick = () => closeModal(null);
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(null); });

function promptModal(title, value = '', placeholder = '') {
  return new Promise((resolve) => {
    const input = h('input', { type: 'text', value, placeholder });
    const ok = () => closeModal(input.value);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
    openModal(title, h('div', { class: 'field' }, input), [
      h('button', { class: 'btn ghost', onclick: () => closeModal(null) }, 'Отмена'),
      h('button', { class: 'btn primary', onclick: ok }, 'Готово'),
    ]);
    modalResolve = resolve;
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}
function confirmModal(title, text, okText = 'Да', cancelText = 'Отмена', danger = false) {
  return new Promise((resolve) => {
    openModal(title, h('p', { text }), [
      h('button', { class: 'btn ghost', onclick: () => closeModal(false) }, cancelText),
      h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => closeModal(true) }, okText),
    ]);
    modalResolve = resolve;
  });
}

// ====================== Баннер / связь ======================
let healthTimer = null;
function setBanner(text, kind = '') {
  const b = $('#banner');
  if (!text) { b.classList.add('hidden'); return; }
  b.replaceChildren(icon(kind === 'error' ? 'i-wifi-off' : 'i-clock'), h('span', { text }));
  b.className = `banner ${kind}`;
}
let relocTimer = null;
async function connectionBack() {
  if (!connectionLost) return;
  clearInterval(healthTimer);
  clearTimeout(relocTimer);
  window.ACRelocate?.stop();
  connectionLost = false;
  setBanner('');
  toast('Связь восстановлена');
  await boot(true);
}
function onConnectionLost() {
  if (connectionLost) return;
  connectionLost = true;
  setBanner('Связь с сервером потеряна. Переподключаюсь…', 'error');
  clearInterval(healthTimer);
  healthTimer = setInterval(async () => {
    try {
      const r = await fetch('/healthz', { cache: 'no-store' });
      if (r.ok) await connectionBack();
    } catch { /* ждём */ }
  }, 4000);
  // Если сервер не вернулся быстро — значит, перезапуск: ищем новый адрес.
  clearTimeout(relocTimer);
  relocTimer = setTimeout(() => window.ACRelocate?.watch({ onBack: connectionBack, telegram: inTelegram }), 8000);
}
// Тихая проверка связи: если сервер исчез, пока страница просто открыта, узнаем об этом сразу.
setInterval(async () => {
  if (connectionLost || document.hidden || !state.me?.authenticated) return;
  try {
    const r = await fetch('/healthz', { cache: 'no-store' });
    if (!r.ok) onConnectionLost();
  } catch { onConnectionLost(); }
}, 20000);
setInterval(() => {
  const at = state.me?.shutdownAt;
  if (!at || connectionLost) return;
  const mins = Math.round((at * 1000 - Date.now()) / 60000);
  if (mins <= 20 && mins > -10) setBanner(`Плановый перезапуск сервера через ${Math.max(0, mins)} мин. Чаты и файлы сохранятся, страница переподключится сама.`);
}, 15000);

// ====================== Список чатов ======================
async function loadConversations() {
  const q = state.search ? `?q=${encodeURIComponent(state.search)}` : '';
  const data = await api(`/conversations${q}`);
  state.convs = data.conversations;
  renderConvList();
}

function groupLabel(ts) {
  const now = new Date();
  const day = 86400000;
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ts >= startToday) return 'Сегодня';
  if (ts >= startToday - day) return 'Вчера';
  if (ts >= startToday - 7 * day) return 'Последние 7 дней';
  if (ts >= startToday - 30 * day) return 'Последние 30 дней';
  return new Date(ts).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
}

function renderConvList() {
  const list = $('#conv-list');
  list.replaceChildren();
  if (!state.convs.length) {
    list.append(h('div', { class: 'empty-list', text: state.search ? 'Ничего не найдено' : 'Здесь появятся ваши чаты' }));
    return;
  }
  let last = '';
  for (const c of state.convs) {
    const g = c.pinned ? 'Закреплённые' : groupLabel(c.updated_at);
    if (g !== last) { list.append(h('div', { class: 'conv-group' }, c.pinned ? icon('i-pin') : null, g)); last = g; }
    const row = h('div', { class: `conv${state.current?.id === c.id ? ' active' : ''}`, title: c.title, onclick: () => openConversation(c.id) },
      c.running ? h('span', { class: 'running-dot', title: 'Выполняется' }) : icon(c.mode === 'agent' ? 'i-terminal' : 'i-chat'),
      h('span', { class: 'conv-title', text: c.title }),
      h('span', { class: 'conv-actions' },
        iconBtn('pin', c.pinned ? 'Открепить' : 'Закрепить', (e) => { e.stopPropagation(); patchConv(c.id, { pinned: !c.pinned }); }, c.pinned ? 'on' : ''),
        iconBtn('pencil', 'Переименовать', (e) => { e.stopPropagation(); renameConv(c); }),
        iconBtn('trash', 'Удалить', (e) => { e.stopPropagation(); deleteConv(c); })));
    list.append(row);
  }
}

async function patchConv(id, patch) {
  try {
    const d = await api(`/conversations/${id}`, { method: 'PATCH', body: patch });
    if (state.current?.id === id) { state.current = d.conversation; renderHeader(); }
    await loadConversations();
  } catch (e) { toast(e.message, 'error'); }
}
async function renameConv(c) {
  const t = await promptModal('Переименовать чат', c.title);
  if (t && t.trim()) patchConv(c.id, { title: t.trim() });
}
async function deleteConv(c) {
  const ok = await confirmModal('Удалить чат?', `«${c.title}» и все его файлы будут удалены безвозвратно.`, 'Удалить', 'Отмена', true);
  if (!ok) return;
  try {
    await api(`/conversations/${c.id}`, { method: 'DELETE' });
    if (state.current?.id === c.id) newChatScreen();
    await loadConversations();
  } catch (e) { toast(e.message, 'error'); }
}

let searchTimer;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.search = e.target.value.trim(); loadConversations().catch(() => {}); }, 220);
});

// ====================== Заголовок ======================
function currentMode() { return state.current?.mode || state.defaults?.mode || 'agent'; }
function currentModel() { return state.current?.model || state.defaults?.model || ''; }
const shortModel = (m) => (m || 'Модель').split('/').pop();

function moveIndicator() {
  const seg = $('#mode-switch');
  const active = seg.querySelector('button.active');
  const ind = seg.querySelector('.seg-indicator');
  if (!active) return;
  ind.style.width = `${active.offsetWidth}px`;
  ind.style.transform = `translateX(${active.offsetLeft}px)`;
}
addEventListener('resize', () => { moveIndicator(); syncBackButton(); });

function renderHeader() {
  $('#chat-title').textContent = state.current?.title || 'Новый чат';
  document.title = state.current ? `${state.current.title} · Агент` : 'Агент';
  for (const b of $('#mode-switch').querySelectorAll('button')) {
    const on = b.dataset.mode === currentMode();
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  }
  requestAnimationFrame(moveIndicator);
  $('#model-name').textContent = shortModel(currentModel());
  $('#model-btn').title = currentModel();
  const agent = currentMode() === 'agent';
  $('#btn-files').classList.toggle('hidden', !agent);
  $('#btn-files').classList.toggle('on', state.filesOpen && agent && !!state.current);
  $('#files-panel').classList.toggle('hidden', !(state.filesOpen && agent && state.current));
  $('#input').placeholder = agent ? 'Опишите задачу…' : 'Напишите сообщение…';
  syncBackButton();
}

$('#chat-title').onclick = () => { if (state.current) renameConv(state.current); };

$('#mode-switch').addEventListener('click', async (e) => {
  const mode = e.target.closest('button')?.dataset.mode;
  if (!mode || mode === currentMode()) return;
  haptic();
  if (state.current) await patchConv(state.current.id, { mode });
  else { state.defaults.mode = mode; renderHeader(); renderThread(); }
});

// ----- Выбор модели -----
const NON_CHAT = /embedding|harrier|ocr|decider/i;
async function loadModels() {
  try {
    const d = await api('/models');
    state.models = d.models.filter((m) => !NON_CHAT.test(m.id));
    if (d.default) state.defaultModel = d.default;
    fillModelCards(document.querySelector('.welcome .mcards'));
  } catch (e) {
    toast(e.message, 'error');
  }
  renderHeader();
}
let modelKb = -1;
function renderModelList() {
  const q = $('#model-search').value.trim().toLowerCase();
  const list = $('#model-list');
  list.replaceChildren();
  const cur = currentModel();
  const items = state.models.filter((m) => !q || m.id.toLowerCase().includes(q));
  const groups = new Map();
  for (const m of items) {
    const vendor = m.id.includes('/') ? m.id.split('/')[0] : 'другие';
    if (!groups.has(vendor)) groups.set(vendor, []);
    groups.get(vendor).push(m);
  }
  let idx = 0;
  for (const [vendor, ms] of groups) {
    list.append(h('div', { class: 'model-group', text: vendor }));
    for (const m of ms) {
      const vision = (m.input_modalities || m.modalities || []).includes?.('image') || m.vision;
      list.append(h('button', { class: `model-item${idx === modelKb ? ' kb' : ''}`, dataset: { id: m.id }, onclick: () => pickModel(m.id) },
        h('span', { class: 'name', text: shortModel(m.id) }), vision ? h('span', { class: 'vision', text: 'фото' }) : null,
        m.id === cur ? icon('i-check') : null));
      idx++;
    }
  }
  const custom = q && !items.some((m) => m.id.toLowerCase() === q) ? q : '';
  list.append(h('div', { class: 'model-group', text: 'вручную' }),
    h('button', { class: 'model-item', onclick: async () => {
      closeModelPop();
      const id = custom || await promptModal('ID модели', '', 'например qwen/qwen3.8-27b');
      if (id) pickModel(id.trim());
    } }, icon('i-pencil'), h('span', { class: 'name', text: custom ? `Использовать «${custom}»` : 'Указать ID модели…' })));
}
function openModelPop() {
  const pop = $('#model-pop');
  const r = $('#model-btn').getBoundingClientRect();
  pop.style.top = `${r.bottom + 8}px`;
  pop.style.right = `${Math.max(10, innerWidth - r.right)}px`;
  pop.style.left = 'auto';
  pop.classList.remove('hidden');
  $('#model-btn').classList.add('open');
  $('#model-search').value = '';
  modelKb = -1;
  renderModelList();
  if (innerWidth > 860) $('#model-search').focus();
  syncBackButton();
}
function closeModelPop() {
  $('#model-pop').classList.add('hidden');
  $('#model-btn').classList.remove('open');
  syncBackButton();
}
async function pickModel(id) {
  closeModelPop();
  haptic();
  if (state.current) await patchConv(state.current.id, { model: id });
  else { state.defaults.model = id; renderHeader(); }
}
$('#model-btn').onclick = (e) => { e.stopPropagation(); if ($('#model-pop').classList.contains('hidden')) openModelPop(); else closeModelPop(); };
$('#model-search').addEventListener('input', () => { modelKb = -1; renderModelList(); });
$('#model-search').addEventListener('keydown', (e) => {
  const items = [...$('#model-list').querySelectorAll('.model-item[data-id]')];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    modelKb = Math.max(0, Math.min(items.length - 1, modelKb + (e.key === 'ArrowDown' ? 1 : -1)));
    items.forEach((it, i) => it.classList.toggle('kb', i === modelKb));
    items[modelKb]?.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') {
    const it = items[Math.max(0, modelKb)];
    if (it) pickModel(it.dataset.id);
  }
});
document.addEventListener('mousedown', (e) => {
  if (!$('#model-pop').classList.contains('hidden') && !e.target.closest('#model-pop, #model-btn')) closeModelPop();
});

// ====================== Шаги агента ======================
const TOOL_META = {
  bash: { icon: 'i-terminal', label: 'Терминал' },
  read_file: { icon: 'i-eye', label: 'Чтение файла' },
  write_file: { icon: 'i-file-code', label: 'Запись файла' },
  edit_file: { icon: 'i-pencil', label: 'Правка файла' },
  list_files: { icon: 'i-folder', label: 'Список файлов' },
  memory_save: { icon: 'i-memory', label: 'Запомнить' },
  memory_delete: { icon: 'i-memory', label: 'Забыть' },
  spawn_agents: { icon: 'i-agents', label: 'Субагенты' },
};
const openTools = new Set();

function safeArgs(raw) {
  try { return JSON.parse(raw || '{}'); } catch { return null; }
}
function extOf(p) { return (String(p || '').match(/\.([\w]+)$/) || [])[1] || ''; }
const LANG_BY_EXT = { py: 'python', js: 'javascript', mjs: 'javascript', ts: 'typescript', sh: 'bash', json: 'json', html: 'xml', xml: 'xml', css: 'css', md: 'markdown', yml: 'yaml', yaml: 'yaml', sql: 'sql', go: 'go', rs: 'rust', java: 'java', c: 'c', cpp: 'cpp', rb: 'ruby', php: 'php' };

/** Панель субагентов внутри карточки spawn_agents: строки обновляются на месте. */
const SUB_STATUS = { run: 'работает', ok: 'готово', fail: 'ошибка', stopped: 'остановлен' };
class AgentsView {
  constructor(key) {
    this.key = key;
    this.el = h('div', { class: 'agents' });
    this.rows = [];
  }

  update(agents, specs) {
    const list = agents || (specs || []).map((a) => ({ name: a.name, task: a.task, status: 'wait', steps: 0, current: '', log: [], report: '' }));
    list.forEach((a, i) => {
      let r = this.rows[i];
      if (!r) {
        r = { el: h('div', { class: 'agent' }) };
        r.dot = h('span', { class: 'agent-dot' });
        r.name = h('span', { class: 'agent-name' });
        r.meta = h('span', { class: 'agent-meta' });
        r.now = h('div', { class: 'agent-now' });
        r.body = h('div', { class: 'agent-body' });
        r.task = h('div', { class: 'agent-task' });
        r.log = h('div', { class: 'agent-log' });
        r.report = h('div', { class: 'agent-report' });
        r.body.append(h('div', { class: 'label', text: 'Задача' }), r.task, r.log, r.report);
        const head = h('div', { class: 'agent-head', onclick: () => r.el.classList.toggle('open') },
          r.dot, h('span', { class: 'agent-index', text: String(i + 1) }), r.name, r.meta, icon('i-chevron-right', 'agent-chev'));
        r.el.append(head, r.now, r.body);
        this.el.append(r.el);
        this.rows[i] = r;
      }
      const st = a.status || 'wait';
      r.el.dataset.status = st;
      r.name.textContent = a.name || `Агент ${i + 1}`;
      const dur = a.durationMs ? fmtSec(a.durationMs) : '';
      r.meta.textContent = [st === 'wait' ? 'в очереди' : SUB_STATUS[st] || '', a.steps ? `шагов: ${a.steps}` : '', dur].filter(Boolean).join(' · ');
      r.now.textContent = st === 'run' ? (a.current || '') : '';
      r.now.classList.toggle('hidden', st !== 'run' || !a.current);
      if (r.task.textContent !== (a.task || '')) r.task.textContent = a.task || '';
      const logKey = (a.log || []).map((l) => `${l.tool}${l.ok}`).join('|');
      if (r.logKey !== logKey) {
        r.logKey = logKey;
        r.log.replaceChildren(...(a.log || []).map((l) => h('div', { class: `agent-step ${l.ok === false ? 'fail' : l.ok ? 'ok' : 'run'}` },
          icon((TOOL_META[l.tool] || {}).icon || 'i-cpu'), h('span', { class: 'agent-step-text', text: l.sum || (TOOL_META[l.tool] || {}).label || l.tool }))));
      }
      if (r.reportText !== a.report) {
        r.reportText = a.report;
        r.report.replaceChildren(...(a.report ? [h('div', { class: 'label', text: 'Отчёт' }), cachedMarkdown(`ag:${this.key}:${i}`, a.report)] : []));
      }
    });
    return this;
  }
}

/** Карточка вызова инструмента. Обновляется на месте, не теряя раскрытие и прокрутку. */
class ToolCard {
  constructor(key) {
    this.key = key;
    this.el = h('div', { class: 'tool' });
    this.iconEl = h('span', { class: 'tool-icon' });
    this.nameEl = h('span', { class: 'tool-name' });
    this.sumEl = h('span', { class: 'tool-summary' });
    this.statusEl = h('span', { class: 'tool-status' });
    this.inner = h('div', { class: 'tool-inner' });
    this.argsEl = h('div');
    this.outLabel = h('div', { class: 'label hidden' });
    this.outPre = h('pre', { class: 'tool-output hidden' });
    this.inner.append(this.argsEl, this.outLabel, this.outPre);
    const head = h('div', { class: 'tool-head', onclick: () => this.toggle() }, this.iconEl, this.nameEl, this.sumEl, this.statusEl, icon('i-chevron-right', 'tool-chev'));
    this.el.append(head, h('div', { class: 'tool-body' }, h('div', {}, this.inner)));
    this.argsRaw = null;
    this.statusKey = '';
    this.iconName = '';
  }

  toggle() {
    const open = !this.el.classList.contains('open');
    this.el.classList.toggle('open', open);
    if (open) openTools.add(this.key); else openTools.delete(this.key);
    this.userToggled = true;
  }

  update(call, result, live) {
    const name = call.function?.name || '';
    const meta = TOOL_META[name] || { icon: 'i-cpu', label: name || 'Инструмент' };
    if (this.iconName !== meta.icon) { this.iconEl.replaceChildren(icon(meta.icon)); this.iconName = meta.icon; }
    this.nameEl.textContent = meta.label;
    const raw = call.function?.arguments || '';
    const args = safeArgs(raw);
    const isAgents = name === 'spawn_agents';
    const specs = isAgents && args && Array.isArray(args.agents) ? args.agents : null;
    let sum = args ? (args.command || args.path || args.text || (args.id != null ? `#${args.id}` : '')) : raw.slice(-120);
    if (isAgents) sum = specs ? specs.map((a) => a?.name).filter(Boolean).join(', ') : '';
    this.sumEl.textContent = String(sum).split('\n')[0];

    const running = !!live && !result;
    const ok = result ? result.meta?.ok !== false && !result.meta?.error : null;
    let st;
    if (running) st = live.preparing ? 'prep' : 'run';
    else if (!result) st = 'stopped';
    else st = ok ? 'ok' : 'fail';
    const statusKey = `${st}:${result?.meta?.durationMs ?? ''}:${result?.meta?.exitCode ?? ''}`;
    if (statusKey !== this.statusKey) {
      this.statusKey = statusKey;
      if (st === 'prep' || st === 'run') this.statusEl.replaceChildren(h('span', { class: 'spinner' }), st === 'prep' ? 'готовлю' : 'выполняется');
      else if (st === 'stopped') this.statusEl.replaceChildren(icon('i-stop'), 'прервано');
      else if (st === 'ok') this.statusEl.replaceChildren(icon('i-check'), result.meta?.durationMs != null ? fmtSec(result.meta.durationMs) : 'готово');
      else this.statusEl.replaceChildren(icon('i-x'), result?.meta?.exitCode != null ? `код ${result.meta.exitCode}` : 'ошибка');
      this.statusEl.className = `tool-status ${st === 'ok' ? 'ok' : st === 'fail' || st === 'stopped' ? 'fail' : 'run'}`;
      this.el.classList.toggle('running', running);
      this.el.classList.toggle('failed', st === 'fail');
      // Терминал раскрываем, пока он работает; потом возвращаем, как было.
      if (!this.userToggled) this.el.classList.toggle('open', openTools.has(this.key) || (st === 'run' && (name === 'bash' || isAgents)) || (isAgents && !!result));
    }

    if (isAgents) {
      if (!this.agents) { this.agents = new AgentsView(this.key); this.inner.prepend(this.agents.el); }
      this.agents.update(result?.meta?.agents || live?.agents || null, specs);
      // Отчёты показаны в панели агентов; сырой текст результата — только при ошибке вызова.
      if (!result || result.meta?.agents) {
        this.outLabel.classList.add('hidden');
        this.outPre.classList.add('hidden');
        return this;
      }
    }

    if (raw !== this.argsRaw) {
      this.argsRaw = raw;
      this.argsEl.replaceChildren();
      if (args) {
        if (name === 'bash') this.argsEl.append(h('div', { class: 'label', text: 'Команда' }), highlightPre(args.command || '', 'bash'));
        else if (name === 'write_file') this.argsEl.append(h('div', { class: 'label', text: args.path || '' }), highlightPre(String(args.content || '').slice(0, 100000), LANG_BY_EXT[extOf(args.path)]));
        else if (name === 'edit_file') {
          this.argsEl.append(h('div', { class: 'label', text: args.path || '' }),
            h('pre', { class: 'diff-del', text: String(args.old_text || '').split('\n').map((l) => `- ${l}`).join('\n') }),
            h('pre', { class: 'diff-add', text: String(args.new_text || '').split('\n').map((l) => `+ ${l}`).join('\n') }));
        } else if (name === 'memory_save') this.argsEl.append(h('div', { class: 'label', text: 'Запись' }), h('pre', { text: args.text || '' }));
      } else if (raw) {
        this.argsEl.append(h('div', { class: 'label', text: 'Аргументы' }), h('pre', { text: raw.slice(-4000) }));
      }
    }

    const output = result ? String(result.content ?? '') : live?.output || live?.progress || '';
    const showOut = !!(output || (running && !live?.preparing));
    this.outLabel.classList.toggle('hidden', !showOut);
    this.outPre.classList.toggle('hidden', !showOut);
    if (showOut) {
      this.outLabel.textContent = result ? 'Результат' : 'Вывод';
      const txt = output || '…';
      if (this.outPre.textContent !== txt) {
        const stick = this.outPre.scrollHeight - this.outPre.scrollTop - this.outPre.clientHeight < 30;
        this.outPre.textContent = txt;
        if (running && stick) this.outPre.scrollTop = this.outPre.scrollHeight;
      }
    }
    return this;
  }
}

// ====================== Плавный вывод текста ======================
/**
 * Текст ответа появляется равномерно, даже если сеть приносит его рывками:
 * буфер «догоняется» по кадрам анимации. Готовые абзацы отрисовываются один раз
 * (с подсветкой кода) и плавно проявляются, перерисовывается только последний абзац.
 */
class StreamText {
  constructor() {
    this.el = h('div', { class: 'md' });
    this.stableEl = h('div', { class: 'md-stable' });
    this.tailEl = h('div', { class: 'md-tail' });
    this.el.append(this.stableEl, this.tailEl);
    this.caret = h('span', { class: 'caret' });
    this.target = '';
    this.shown = 0;
    this.stableLen = 0;
    this.done = false;
    this.finalized = false;
    this.lastTail = null;
  }

  set(text, done) {
    if (text.length < this.target.length) { this.reset(); }
    this.target = text;
    this.done = done;
    Animator.add(this);
  }

  reset() {
    this.stableEl.replaceChildren();
    this.tailEl.replaceChildren();
    this.shown = 0;
    this.stableLen = 0;
    this.finalized = false;
  }

  /** Возвращает true, пока есть что показывать. */
  tick() {
    const backlog = this.target.length - this.shown;
    if (backlog <= 0) {
      if (this.done && !this.finalized) this.finalize();
      else this.placeCaret();
      return !this.done ? 'idle' : false;
    }
    // Чем больше отставание, тем быстрее догоняем; в конце ответа — ускоряемся.
    const step = this.done ? Math.max(6, Math.ceil(backlog / 5)) : Math.max(1, Math.ceil(backlog / 12));
    let next = Math.min(this.target.length, this.shown + step);
    const code = this.target.charCodeAt(next - 1);
    if (code >= 0xd800 && code <= 0xdbff) next++; // не рвём суррогатную пару
    this.shown = next;
    this.render();
    return true;
  }

  render() {
    const vis = this.target.slice(0, this.shown);
    const b = stableBoundary(vis);
    if (b > this.stableLen) {
      const frag = mdNodes(vis.slice(this.stableLen, b));
      for (const n of frag.children) n.classList.add('new-block');
      this.stableEl.append(frag);
      this.stableLen = b;
    }
    const tail = vis.slice(this.stableLen);
    if (tail !== this.lastTail) {
      this.lastTail = tail;
      this.tailEl.replaceChildren(mdNodes(tail, { highlight: false }));
    }
    this.placeCaret();
  }

  placeCaret() {
    if (this.done && this.shown >= this.target.length) { this.caret.remove(); return; }
    let host = this.tailEl.lastElementChild || this.stableEl.lastElementChild || this.tailEl;
    while (host.lastElementChild && !['PRE', 'CODE', 'TABLE', 'BR'].includes(host.lastElementChild.tagName) && !host.lastElementChild.classList.contains('codeblock-head')) {
      host = host.lastElementChild;
    }
    if (host.classList?.contains('codeblock')) host = host.querySelector('code') || host.querySelector('pre');
    if (this.caret.parentNode !== host || host.lastChild !== this.caret) host.append(this.caret);
  }

  finalize() {
    this.finalized = true;
    const rest = this.target.slice(this.stableLen);
    if (rest) this.stableEl.append(mdNodes(rest));
    this.stableLen = this.target.length;
    this.tailEl.replaceChildren();
    this.caret.remove();
  }
}

/** Граница «готовой» части: последняя пустая строка вне блока кода, после которой нет отступа. */
function stableBoundary(text) {
  let inFence = false;
  let pos = 0;
  let best = 0;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i];
    if (/^\s{0,3}(```|~~~)/.test(line)) inFence = !inFence;
    pos += line.length + 1;
    if (!inFence && line.trim() === '' && i > 0) {
      const next = lines[i + 1];
      if (next && !/^\s/.test(next) && !/^(```|~~~)/.test(next) && i + 1 < lines.length - 1) best = pos;
    }
  }
  return best;
}

const Animator = {
  set: new Set(),
  running: false,
  add(s) { this.set.add(s); if (!this.running) { this.running = true; requestAnimationFrame(() => this.frame()); } },
  frame() {
    let active = false;
    for (const s of this.set) {
      const r = s.tick();
      if (r === true) active = true;
      else if (r === false) this.set.delete(s);
    }
    if (active) stickToBottom();
    if (this.set.size) requestAnimationFrame(() => this.frame()); else this.running = false;
  },
};

// ====================== Отрисовка истории ======================
function usageText(list) {
  let prompt = 0;
  let completion = 0;
  for (const m of list) {
    const u = m.meta?.usage;
    if (!u) continue;
    prompt = Math.max(prompt, u.prompt_tokens || 0);
    completion += u.completion_tokens || 0;
  }
  return prompt || completion ? `${fmtNum(prompt)} → ${fmtNum(completion)} ток.` : '';
}

function renderUser(m, { enter = false } = {}) {
  const text = textOf(m.content);
  const imgs = imagesOf(m.content);
  const body = h('div', { class: 'body' });
  if (text) body.append(h('div', { class: 'bubble', text }));
  if (imgs.length) body.append(h('div', { class: 'images' }, imgs.map((src) => h('img', { src, alt: 'изображение', onclick: () => showImage(src) }))));
  body.append(h('div', { class: 'actions' },
    iconBtn('copy', 'Копировать', (e) => copyText(text, e.currentTarget)),
    m.id && !state.running ? iconBtn('pencil', 'Изменить и отправить заново', () => editMessage(m, body)) : null));
  return h('div', { class: `msg user${enter ? ' enter' : ''}` }, body);
}

function reasoningBlock(m, live) {
  const thinking = live && m.live && !m.content && !(m.tool_calls || []).length;
  const det = h('details', { class: `reasoning${thinking ? ' thinking' : ''}` },
    h('summary', {}, icon('i-spark'), h('span', { class: 'label', text: thinking ? 'Размышляет…' : 'Ход мыслей' }), icon('i-chevron-right', 'chev')),
    h('div', { class: 'reasoning-text', text: m.reasoning }));
  return det;
}

function renderAssistantGroup(list, toolResults, { isLastGroup }) {
  const body = h('div', { class: 'body' });
  let fullText = '';
  for (const m of list) {
    if (m.role === 'tool') continue;
    if (m.meta?.error) { body.append(h('div', { class: 'msg-error' }, icon('i-alert'), h('span', { text: m.meta.error }))); continue; }
    if (m.reasoning) body.append(reasoningBlock(m, false));
    if (m.content) {
      body.append(cachedMarkdown(m.id ?? 'x', m.content));
      fullText += (fullText ? '\n\n' : '') + m.content;
    }
    if ((m.tool_calls || []).length) {
      const steps = h('div', { class: 'steps' });
      for (const call of m.tool_calls) steps.append(new ToolCard(call.id).update(call, toolResults.get(call.id), null).el);
      body.append(steps);
    }
    if (m.meta?.aborted) body.append(h('div', { class: 'notice' }, icon('i-stop'), 'Ответ остановлен'));
    if (m.meta?.notice) body.append(h('div', { class: 'notice' }, icon('i-info'), m.meta.notice));
  }
  const usage = usageText(list);
  body.append(h('div', { class: `actions${isLastGroup ? ' visible' : ''}` },
    fullText ? iconBtn('copy', 'Копировать ответ', (e) => copyText(fullText, e.currentTarget)) : null,
    isLastGroup && !state.running ? iconBtn('retry', 'Ответить заново', regenerate) : null,
    isLastGroup && !state.running && list.some((m) => m.meta?.finish === 'length' || (m.tool_calls || []).length) ? iconBtn('play', 'Продолжить', continueRun) : null,
    usage ? h('span', { class: 'usage', title: 'Контекст → ответ' }, icon('i-cpu'), usage) : null));
  return h('div', { class: 'msg assistant' }, h('div', { class: 'avatar' }, logoMark()), body);
}

function groupMessages(list) {
  const groups = [];
  for (const m of list) {
    if (m.role === 'user') groups.push({ kind: 'user', msg: m });
    else {
      const last = groups[groups.length - 1];
      if (last && last.kind === 'assistant') last.list.push(m);
      else groups.push({ kind: 'assistant', list: [m] });
    }
  }
  return groups;
}

let liveView = null;

function renderThread({ enterLast = false } = {}) {
  const box = $('#messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  const prevScroll = box.scrollTop;
  if (!state.current && !state.msgs.length) { box.replaceChildren(welcome()); liveView = null; return; }
  const all = [...state.msgs, ...(state.live ? state.live.msgs : [])];
  const toolResults = new Map(all.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m]));
  const thread = h('div', { class: 'thread' });
  const groups = groupMessages(state.msgs);
  groups.forEach((g, i) => {
    const isLast = i === groups.length - 1 && !state.live;
    thread.append(g.kind === 'user' ? renderUser(g.msg, { enter: enterLast && i === groups.length - 1 }) : renderAssistantGroup(g.list, toolResults, { isLastGroup: isLast }));
  });
  if (state.live) {
    if (!liveView) liveView = new LiveView();
    thread.append(liveView.el);
    liveView.sync();
  } else liveView = null;
  if (!all.length) thread.append(welcome());
  box.replaceChildren(thread);
  if (state.autoScroll && (nearBottom || enterLast)) box.scrollTop = box.scrollHeight;
  else box.scrollTop = prevScroll;
}

// ====================== Живой ответ ======================
class LiveView {
  constructor() {
    this.body = h('div', { class: 'body' });
    this.avatar = h('div', { class: 'avatar busy' }, logoMark());
    this.el = h('div', { class: 'msg assistant enter' }, this.avatar, this.body);
    this.steps = []; // по индексу сообщения: {el, reasoning, text, stepsEl, cards}
    this.footer = h('div');
    this.body.append(this.footer);
    this.startedAt = Date.now();
  }

  block(i) {
    if (!this.steps[i]) {
      const b = { el: h('div', { class: 'step' }), cards: new Map() };
      this.body.insertBefore(b.el, this.footer);
      this.steps[i] = b;
    }
    return this.steps[i];
  }

  sync() {
    const L = state.live;
    if (!L) return;
    const results = new Map(L.msgs.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m]));
    let idx = 0;
    for (const m of L.msgs) {
      if (m.role === 'tool') continue;
      const b = this.block(idx++);
      if (m.meta?.error) {
        if (!b.err) { b.err = h('div', { class: 'msg-error' }, icon('i-alert'), h('span', { text: m.meta.error })); b.el.append(b.err); }
        continue;
      }
      // Размышления
      if (m.reasoning) {
        if (!b.reasoning) {
          b.reasoning = reasoningBlock(m, true);
          b.reasoning.open = true;
          b.reasoningText = b.reasoning.querySelector('.reasoning-text');
          b.reasoningLabel = b.reasoning.querySelector('.label');
          b.thinkStart = Date.now();
          b.el.prepend(b.reasoning);
        }
        if (b.reasoningText.textContent !== m.reasoning) {
          b.reasoningText.textContent = m.reasoning;
          b.reasoningText.scrollTop = b.reasoningText.scrollHeight;
        }
        const thinking = m.live && !m.content && !(m.tool_calls || []).length;
        if (!thinking && b.reasoning.classList.contains('thinking')) {
          b.reasoning.classList.remove('thinking');
          b.reasoningLabel.textContent = `Размышлял ${fmtSec(Date.now() - b.thinkStart)}`;
          b.reasoning.open = false;
        }
      }
      // Текст
      if (m.content) {
        if (!b.text) {
          b.text = new StreamText();
          if (b.stepsEl) b.el.insertBefore(b.text.el, b.stepsEl); else b.el.append(b.text.el);
        }
        b.text.set(m.content, !m.live);
      }
      // Инструменты
      const calls = (m.tool_calls || []).filter(Boolean);
      if (calls.length) {
        if (!b.stepsEl) { b.stepsEl = h('div', { class: 'steps' }); b.el.append(b.stepsEl); }
        calls.forEach((call, ci) => {
          let card = b.cards.get(ci);
          if (!card) { card = new ToolCard(`${idx}:${ci}`); b.cards.set(ci, card); b.stepsEl.append(card.el); }
          const res = results.get(call.id);
          const liveTool = L.tools[call.id] || (m.live ? { preparing: true } : { preparing: false });
          card.update(call, res, res ? null : liveTool);
        });
      }
    }
    // Нижняя строка: уведомления и индикатор
    const nodes = L.notices.map((n) => h('div', { class: 'notice' }, icon('i-info'), n));
    const last = L.msgs[L.msgs.length - 1];
    const streaming = last?.live && (last.content || last.reasoning || (last.tool_calls || []).length);
    const toolRunning = Object.keys(L.tools).length > 0;
    if (state.running && !streaming && !toolRunning) {
      const label = L.msgs.some((m) => m.role === 'tool') ? 'Анализирую результат' : 'Думаю';
      nodes.push(h('div', { class: 'typing' }, h('span', { class: 'dots' }, h('span'), h('span'), h('span')), h('span', { class: 'label', text: label })));
    }
    const key = nodes.map((n) => n.textContent).join('|');
    if (key !== this.footerKey) { this.footerKey = key; this.footer.replaceChildren(...nodes); }
    this.avatar.classList.toggle('busy', state.running);
    stickToBottom();
  }
}

let liveQueued = false;
function scheduleLive() {
  if (liveQueued) return;
  liveQueued = true;
  requestAnimationFrame(() => {
    liveQueued = false;
    if (liveView && liveView.el.isConnected) liveView.sync(); else renderThread();
  });
}

function stickToBottom() {
  if (!state.autoScroll) return;
  const b = $('#messages');
  b.scrollTop = b.scrollHeight;
}

// ====================== Приветствие ======================
// ----- Карточки моделей на стартовом экране -----
const VENDORS = {
  qwen: 'Qwen', 'zai-org': 'Z.ai', 'aleph-alpha': 'Aleph Alpha', 'deepseek-ai': 'DeepSeek', google: 'Google',
  thinkingmachines: 'Thinking Machines', 'perplexity-ai': 'Perplexity', munito: 'Munito', microsoft: 'Microsoft',
  meta: 'Meta', 'meta-llama': 'Meta', mistralai: 'Mistral', openai: 'OpenAI', anthropic: 'Anthropic', moonshotai: 'Moonshot',
};
function vendorOf(id) {
  const v = id.includes('/') ? id.split('/')[0] : '';
  return VENDORS[v] || (v ? v.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'Модель');
}
function monogram(name) {
  const words = name.split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : name[0]).toUpperCase();
}
function hueOf(str) {
  let x = 0;
  for (const ch of str) x = (x * 31 + ch.charCodeAt(0)) % 360;
  return x;
}
const TOKENS = { glm: 'GLM', deepseek: 'DeepSeek', qwen: 'Qwen', gpt: 'GPT', llama: 'Llama', oss: 'OSS', ocr: 'OCR', it: 'IT' };
function prettyModel(id) {
  return shortModel(id).replace(/[-_]/g, ' ').split(' ').map((w) => {
    const m = /^([a-z]+)(.*)$/i.exec(w);
    if (!m) return w;
    const base = TOKENS[m[1].toLowerCase()] || (/^v$/i.test(m[1]) ? 'v' : m[1][0].toUpperCase() + m[1].slice(1));
    return base + m[2];
  }).join(' ');
}
function fillModelCards(box) {
  if (!box) return;
  const cur = currentModel();
  const list = state.models || [];
  if (!list.length) {
    box.replaceChildren(...[0, 1, 2, 3].map(() => h('div', { class: 'mcard skeleton' })));
    return;
  }
  const def = state.defaultModel;
  // Текущая модель первой, затем модель по умолчанию, остальные — в порядке API.
  const sorted = [...list].sort((a, b) => (b.id === cur) - (a.id === cur) || (b.id === def) - (a.id === def));
  box.replaceChildren(...sorted.map((m) => {
    const vendor = vendorOf(m.id);
    const hue = hueOf(vendor);
    const vision = (m.input_modalities || m.modalities || []).includes?.('image') || m.vision;
    const card = h('button', {
      class: `mcard${m.id === cur ? ' active' : ''}`, dataset: { id: m.id }, title: m.id,
      onclick: async () => {
        await pickModel(m.id);
        box.querySelectorAll('.mcard').forEach((c) => c.classList.toggle('active', c.dataset.id === m.id));
      },
    },
    h('span', { class: 'mcard-badge', text: monogram(vendor) }),
    h('span', { class: 'mcard-check' }, icon('i-check')),
    h('span', { class: 'mcard-text' },
      h('b', { text: prettyModel(m.id) }),
      h('span', { text: vision ? `${vendor} · фото` : vendor })));
    card.style.setProperty('--h', String(hue)); // через CSSOM: CSP запрещает атрибут style
    return card;
  }));
}

function welcome() {
  const agent = currentMode() === 'agent';
  const items = agent ? [
    ['i-chart', 'Анализ данных', 'График продаж из CSV', 'Сгенерируй тестовый CSV с продажами за год, проанализируй его в pandas и построй график выручки по месяцам в PNG'],
    ['i-globe', 'Сбор данных', 'Заголовки новостей в JSON', 'Скачай главную страницу news.ycombinator.com, вытащи 10 заголовков со ссылками и сохрани в JSON'],
    ['i-flask', 'Код с тестами', 'Проверка ИНН на Python', 'Создай Python-пакет с функцией проверки ИНН и pytest-тестами, запусти тесты'],
    ['i-terminal', 'Утилита', 'Переименование фото', 'Напиши CLI на Python, который переименовывает фото по дате съёмки из EXIF, и покажи пример'],
  ] : [
    ['i-pencil', 'Письмо', 'Перенос сроков проекта', 'Напиши вежливое письмо клиенту о переносе сроков проекта на неделю'],
    ['i-bulb', 'Объяснение', 'Как работает HTTPS', 'Объясни простыми словами, как работает HTTPS'],
    ['i-spark', 'Идеи', 'Пет-проекты на Python', 'Предложи 10 идей для пет-проекта на Python'],
    ['i-type', 'Перевод', 'На английский', 'Переведи на английский: «Мы рады сообщить о запуске нового продукта»'],
  ];
  const orbit = document.createElementNS(SVG, 'svg');
  orbit.setAttribute('class', 'orbit');
  orbit.setAttribute('viewBox', '0 0 100 100');
  const circ = document.createElementNS(SVG, 'circle');
  circ.setAttribute('cx', '50'); circ.setAttribute('cy', '50'); circ.setAttribute('r', '48');
  orbit.append(circ);
  const models = h('div', { class: 'mcards' });
  fillModelCards(models);
  return h('div', { class: 'welcome' },
    h('div', { class: 'orb' }, orbit, logoMark()),
    h('h1', {}, agent ? 'Чем ' : 'О чём ', h('span', { class: 'grad', text: agent ? 'займёмся' : 'поговорим' }), '?'),
    h('div', { class: 'wsec' }, h('span', { text: 'Модель' })),
    models,
    h('div', { class: 'wsec' }, h('span', { text: 'Быстрый старт' })),
    h('div', { class: 'tiles' }, items.map(([ic, t, sub, p], i) => h('button', {
      class: 'tile', style: null, dataset: { i: String(i) },
      onclick: () => { $('#input').value = p; autosize(); $('#input').focus(); },
    }, h('span', { class: 'tile-icon' }, icon(ic)), h('span', { class: 'tile-text' }, h('b', { text: t }), h('span', { text: sub })), icon('i-arrow-up', 'tile-go')))));
}

function showImage(src) {
  openModal('Изображение', h('img', { class: 'preview-img', src, alt: '' }), [], { wide: true });
}

$('#messages').addEventListener('scroll', () => {
  const box = $('#messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  state.autoScroll = atBottom;
  $('#btn-scroll-down').classList.toggle('hidden', atBottom);
  $('.topbar').classList.toggle('scrolled', box.scrollTop > 4);
}, { passive: true });
// Если пользователь крутит вверх во время ответа — перестаём прилипать к низу.
$('#messages').addEventListener('wheel', (e) => { if (e.deltaY < 0) state.autoScroll = false; }, { passive: true });
$('#messages').addEventListener('touchmove', () => {
  const box = $('#messages');
  if (box.scrollHeight - box.scrollTop - box.clientHeight > 80) state.autoScroll = false;
}, { passive: true });
$('#btn-scroll-down').onclick = () => {
  const b = $('#messages');
  state.autoScroll = true;
  b.scrollTo({ top: b.scrollHeight, behavior: 'smooth' });
};

// ====================== Открытие чата и поток событий ======================
function newChatScreen() {
  closeStream();
  state.current = null;
  state.msgs = [];
  state.live = null;
  state.running = false;
  history.replaceState(null, '', '/');
  renderHeader();
  renderThread();
  updateComposer();
  renderConvList();
  if (innerWidth > 860) $('#input').focus();
}

async function openConversation(id, { keepScroll = false } = {}) {
  closeStream();
  let d;
  try { d = await api(`/conversations/${id}`); } catch (e) { toast(e.message, 'error'); newChatScreen(); return; }
  const switched = state.current?.id !== id;
  state.current = d.conversation;
  state.msgs = d.messages;
  state.live = null;
  liveView = null;
  state.running = d.running;
  if (location.pathname !== `/c/${id}`) history.pushState(null, '', `/c/${id}`);
  if (d.running) {
    // Всё, что после последнего сообщения пользователя, восстановим из потока событий.
    let lastUser = -1;
    state.msgs.forEach((m, i) => { if (m.role === 'user') lastUser = i; });
    state.msgs = state.msgs.slice(0, lastUser + 1);
    startLive();
    openStream(0);
  }
  renderHeader();
  if (!keepScroll) state.autoScroll = true;
  renderThread();
  if (!keepScroll) { const b = $('#messages'); b.scrollTop = b.scrollHeight; }
  updateComposer();
  renderConvList();
  closeSidebar();
  if (switched) state.filesDir = '/workspace';
  if (state.filesOpen && currentMode() === 'agent') loadFiles(state.filesDir).catch(() => {});
}

function startLive() {
  state.live = { msgs: [], tools: {}, notices: [] };
  state.lastSeq = -1;
}

function closeStream() {
  if (state.stream) { state.stream.abort(); state.stream = null; }
}

/** Поток событий ответа (SSE через fetch: можно передать токен Mini App в заголовке). */
async function openStream(from) {
  closeStream();
  const ctrl = new AbortController();
  state.stream = ctrl;
  const convId = state.current.id;
  let ended = false;
  try {
    const res = await fetch(`/api/conversations/${convId}/events?from=${from}`, { headers: authHeaders(), signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok || !res.body) throw new Error(String(res.status));
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        for (const line of chunk.split('\n')) {
          if (!line.startsWith('data: ')) continue;
          let ev;
          try { ev = JSON.parse(line.slice(6)); } catch { continue; }
          if (state.current?.id !== convId) return;
          if (ev.seq >= 0 && ev.seq <= state.lastSeq) continue;
          if (ev.seq >= 0) state.lastSeq = ev.seq;
          if (ev.type === 'run_end' || ev.type === 'idle') ended = true;
          handleEvent(ev);
        }
      }
    }
  } catch {
    if (ctrl.signal.aborted) return;
  }
  if (state.stream !== ctrl) return;
  state.stream = null;
  if (ended || !state.running || state.current?.id !== convId) return;
  // Соединение оборвалось посреди ответа — переподключаемся с того же места.
  setTimeout(async () => {
    if (state.current?.id !== convId || !state.running || state.stream) return;
    try {
      const d = await api(`/conversations/${convId}`);
      if (!d.running) { finishRun(); return; }
      openStream(state.lastSeq + 1);
    } catch { /* onConnectionLost переподключит */ }
  }, 1200);
}

let filesRefreshTimer;
function handleEvent(ev) {
  const L = state.live;
  if (!L) return;
  const d = ev.data || {};
  const lastLive = () => L.msgs[L.msgs.length - 1];
  switch (ev.type) {
    case 'idle': finishRun(); return;
    case 'assistant_start':
      L.msgs.push({ role: 'assistant', content: '', reasoning: '', tool_calls: [], live: true, meta: {} });
      break;
    case 'delta': {
      const m = lastLive();
      if (!m || !m.live) break;
      if (d.content) m.content += d.content;
      if (d.reasoning) m.reasoning += d.reasoning;
      if (d.toolCall) {
        m.tool_calls[d.toolCall.index] = { id: `live-${d.toolCall.index}`, index: d.toolCall.index, function: { name: d.toolCall.name, arguments: d.toolCall.arguments } };
      }
      break;
    }
    case 'assistant_done': {
      const m = lastLive();
      if (m && m.live) {
        m.live = false;
        m.id = d.messageId;
        m.tool_calls = d.toolCalls || [];
        m.meta = { usage: d.usage, finish: d.finish, aborted: d.aborted };
      }
      break;
    }
    case 'tool_start': L.tools[d.id] = { output: '', progress: '' }; break;
    case 'tool_progress': if (L.tools[d.id]) L.tools[d.id].progress = d.text; break;
    case 'tool_output': if (L.tools[d.id]) L.tools[d.id].output += d.chunk; break;
    case 'subagents': if (L.tools[d.id]) L.tools[d.id].agents = d.agents; break;
    case 'tool_done':
      L.msgs.push({ role: 'tool', id: d.messageId, tool_call_id: d.id, content: d.content, meta: d.meta || {} });
      delete L.tools[d.id];
      break;
    case 'error':
      L.msgs.push({ role: 'assistant', content: '', meta: { error: d.message } });
      break;
    case 'notice': L.notices.push(d.text); break;
    case 'title':
      if (state.current) { state.current.title = d.title; renderHeader(); }
      loadConversations().catch(() => {});
      break;
    case 'files_changed':
      if (state.filesOpen) { clearTimeout(filesRefreshTimer); filesRefreshTimer = setTimeout(() => loadFiles(state.filesDir).catch(() => {}), 400); }
      break;
    case 'memory_changed': toast('Агент обновил долговременную память'); break;
    case 'run_end': finishRun(); return;
    default: break;
  }
  scheduleLive();
}

async function finishRun() {
  closeStream();
  const notices = state.live?.notices || [];
  state.running = false;
  updateComposer();
  // Даём плавному выводу дописать текст, затем показываем сохранённую версию.
  const pending = [...Animator.set];
  for (const s of pending) s.done = true;
  for (let i = 0; i < 60 && [...Animator.set].some((s) => s.shown < s.target.length); i++) await new Promise((r) => setTimeout(r, 30));
  if (state.current) {
    const id = state.current.id;
    await openConversation(id, { keepScroll: true }).catch(() => {});
    if (notices.length && state.current?.id === id) {
      const lastA = [...state.msgs].reverse().find((m) => m.role === 'assistant');
      if (lastA) { lastA.meta = { ...lastA.meta, notice: notices.join(' ') }; renderThread(); }
    }
    stickToBottom();
  }
  loadConversations().catch(() => {});
  if (state.filesOpen) loadFiles(state.filesDir).catch(() => {});
}

// ====================== Отправка ======================
function updateComposer() {
  $('#btn-send').classList.toggle('hidden', state.running);
  $('#btn-stop').classList.toggle('hidden', !state.running);
  $('#btn-send').disabled = !($('#input').value.trim() || state.attachments.length);
}

function autosize() {
  const t = $('#input');
  t.style.height = 'auto';
  t.style.height = `${Math.min(260, t.scrollHeight)}px`;
  updateComposer();
}
$('#input').addEventListener('input', autosize);
$('#input').addEventListener('keydown', (e) => {
  const mobile = matchMedia('(pointer: coarse)').matches;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !mobile) { e.preventDefault(); send(); }
});
$('#btn-send').onclick = () => send();
$('#btn-stop').onclick = async () => {
  if (!state.current) return;
  haptic('medium');
  try { await api(`/conversations/${state.current.id}/stop`, { method: 'POST', body: {} }); } catch (e) { toast(e.message, 'error'); }
};

async function ensureConversation() {
  if (state.current) return state.current;
  const d = await api('/conversations', { method: 'POST', body: { mode: currentMode(), model: currentModel() } });
  state.current = d.conversation;
  history.pushState(null, '', `/c/${d.conversation.id}`);
  renderHeader();
  return state.current;
}

const TEXT_EXT = /\.(txt|md|csv|tsv|json|jsonl|xml|html?|css|js|mjs|ts|tsx|jsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|bash|zsh|ps1|ya?ml|toml|ini|cfg|conf|env|sql|log|tex|srt|vtt)$/i;

async function send(textOverride) {
  if (state.running) return;
  const text = (textOverride ?? $('#input').value).trim();
  if (!text && !state.attachments.length) return;
  $('#btn-send').disabled = true;
  haptic();
  try {
    const conv = await ensureConversation();
    let finalText = text;
    const images = [];
    const uploaded = [];
    for (const a of state.attachments) {
      if (a.kind === 'image') { images.push(a.dataUrl); continue; }
      if (conv.mode === 'agent') {
        const p = `/workspace/uploads/${a.name}`;
        await api(`/conversations/${conv.id}/upload?path=${encodeURIComponent(p)}`, { method: 'PUT', raw: a.file });
        uploaded.push(`${p} (${fmtSize(a.size)})`);
      } else {
        if (!TEXT_EXT.test(a.name) || a.size > 400 * 1024) throw new Error(`В режиме «Чат» можно прикреплять только текстовые файлы до 400 КБ (${a.name}). Переключитесь в режим «Агент».`);
        const content = await a.file.text();
        finalText += `\n\nФайл ${a.name}:\n\`\`\`${extOf(a.name)}\n${content}\n\`\`\``;
      }
    }
    if (uploaded.length) finalText += `\n\nЗагруженные файлы:\n${uploaded.map((u) => `- ${u}`).join('\n')}`;
    await api(`/conversations/${conv.id}/messages`, { method: 'POST', body: { content: finalText, images } });
    $('#input').value = '';
    state.attachments = [];
    renderAttachments();
    autosize();
    state.msgs.push({ role: 'user', content: images.length ? [{ type: 'text', text: finalText }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))] : finalText, meta: {} });
    beginRun();
    loadConversations().catch(() => {});
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    updateComposer();
  }
}

function beginRun() {
  state.running = true;
  startLive();
  liveView = null;
  state.autoScroll = true;
  updateComposer();
  renderThread({ enterLast: true });
  openStream(0);
}

async function regenerate() {
  if (!state.current || state.running) return;
  try {
    await api(`/conversations/${state.current.id}/regenerate`, { method: 'POST', body: {} });
    let lastUser = -1;
    state.msgs.forEach((m, i) => { if (m.role === 'user') lastUser = i; });
    state.msgs = state.msgs.slice(0, lastUser + 1);
    beginRun();
  } catch (e) { toast(e.message, 'error'); }
}

async function continueRun() {
  if (!state.current || state.running) return;
  try {
    await api(`/conversations/${state.current.id}/continue`, { method: 'POST', body: {} });
    state.msgs.push({ role: 'user', content: 'Продолжай.', meta: {} });
    beginRun();
  } catch (e) { toast(e.message, 'error'); }
}

function editMessage(m, body) {
  const ta = h('textarea', {}, textOf(m.content));
  const images = imagesOf(m.content);
  const box = h('div', { class: 'edit-box' }, ta, h('div', { class: 'row' },
    h('button', { class: 'btn small ghost', onclick: () => renderThread() }, 'Отмена'),
    h('button', { class: 'btn small primary', onclick: async () => {
      try {
        await api(`/conversations/${state.current.id}/edit`, { method: 'POST', body: { messageId: m.id, content: ta.value, images } });
        const idx = state.msgs.findIndex((x) => x.id === m.id);
        state.msgs = state.msgs.slice(0, idx);
        state.msgs.push({ role: 'user', content: images.length ? [{ type: 'text', text: ta.value }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))] : ta.value, meta: {} });
        beginRun();
      } catch (e) { toast(e.message, 'error'); }
    } }, 'Отправить')));
  body.replaceChildren(box);
  ta.focus();
}

// ====================== Вложения ======================
function renderAttachments() {
  $('#attachments').replaceChildren(...state.attachments.map((a, i) => h('div', { class: 'chip' },
    a.kind === 'image' ? h('img', { src: a.dataUrl, alt: '' }) : h('span', { class: 'chip-icon' }, icon(TEXT_EXT.test(a.name) ? 'i-file-code' : 'i-file')),
    h('span', { class: 'chip-text' }, h('b', { text: a.name }), h('span', { text: fmtSize(a.size) })),
    iconBtn('x', 'Убрать', () => { state.attachments.splice(i, 1); renderAttachments(); updateComposer(); }))));
  updateComposer();
}

function imageToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const max = 1600;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      if (scale === 1 && file.size < 1.5 * 1024 * 1024 && /^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = reject;
        r.readAsDataURL(file);
        return;
      }
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.88));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Не удалось прочитать изображение')); };
    img.src = url;
  });
}

async function addFiles(files) {
  for (const f of files) {
    if (state.attachments.length >= 10) { toast('Не больше 10 вложений', 'error'); break; }
    const name = f.name.replace(/[/\\]/g, '_').replace(/^\.+/, '_') || 'file';
    if (f.type.startsWith('image/') && !/svg/.test(f.type)) {
      try { state.attachments.push({ kind: 'image', name, size: f.size, dataUrl: await imageToDataUrl(f) }); } catch (e) { toast(e.message, 'error'); }
    } else {
      if (f.size > 100 * 1024 * 1024) { toast(`${name}: больше 100 МБ`, 'error'); continue; }
      state.attachments.push({ kind: 'file', name, size: f.size, file: f });
    }
  }
  renderAttachments();
}

$('#btn-attach').onclick = () => $('#file-input').click();
$('#file-input').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
$('#input').addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); addFiles(files); }
});
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { dragDepth++; $('#drop-overlay').classList.remove('hidden'); } });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#drop-overlay').classList.add('hidden'); });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('#drop-overlay').classList.add('hidden');
  if (e.dataTransfer?.files?.length) addFiles([...e.dataTransfer.files]);
});

// ====================== Скачивание ======================
/**
 * В браузере — обычное скачивание (по билету, если вход по токену).
 * В Telegram файл присылает бот в чат: адрес сервера нигде не показывается.
 */
async function download(apiPath, query = {}, fileName = '') {
  const tgm = inTelegram && /^\/api\/conversations\/([\w-]{16})\/(download|archive|export)$/.exec(apiPath);
  if (tgm) {
    const kind = { download: 'file', archive: 'archive', export: 'export' }[tgm[2]];
    toast('Отправляю в чат с ботом…');
    try {
      await api(`/conversations/${tgm[1]}/tg-send`, { method: 'POST', body: { kind, path: query.path } });
      toast(`Файл «${fileName || 'файл'}» отправлен в чат с ботом`);
      haptic();
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  const qs = new URLSearchParams(query);
  if (token) {
    try {
      const { ticket } = await api('/ticket', { method: 'POST', body: { path: apiPath } });
      qs.set('ticket', ticket);
    } catch (e) { toast(e.message, 'error'); return; }
  }
  const url = `${apiPath}${qs.toString() ? `?${qs}` : ''}`;
  const a = h('a', { href: url, download: fileName || '' });
  document.body.append(a);
  a.click();
  a.remove();
}

// ====================== Файлы песочницы ======================
$('#btn-files').onclick = () => {
  state.filesOpen = !state.filesOpen;
  localStorage.setItem('filesOpen', state.filesOpen ? '1' : '0');
  renderHeader();
  if (state.filesOpen) {
    if (state.current) loadFiles(state.filesDir).catch((e) => toast(e.message, 'error'));
    else toast('Файлы появятся после первого сообщения');
  }
};
$('#files-close').onclick = () => { state.filesOpen = false; localStorage.setItem('filesOpen', '0'); renderHeader(); };
$('#files-refresh').onclick = () => loadFiles(state.filesDir).catch((e) => toast(e.message, 'error'));
$('#files-upload').onclick = () => $('#files-upload-input').click();
$('#files-upload-input').onchange = async (e) => {
  const conv = await ensureConversation();
  for (const f of e.target.files) {
    try {
      await api(`/conversations/${conv.id}/upload?path=${encodeURIComponent(`${state.filesDir}/${f.name.replace(/[/\\]/g, '_')}`)}`, { method: 'PUT', raw: f });
    } catch (err) { toast(`${f.name}: ${err.message}`, 'error'); }
  }
  e.target.value = '';
  toast('Загружено');
  loadFiles(state.filesDir).catch(() => {});
};
$('#files-mkdir').onclick = async () => {
  if (!state.current) return;
  const name = await promptModal('Новая папка', '', 'имя папки');
  if (!name) return;
  try {
    await api(`/conversations/${state.current.id}/mkdir`, { method: 'POST', body: { path: `${state.filesDir}/${name}` } });
    loadFiles(state.filesDir);
  } catch (e) { toast(e.message, 'error'); }
};
$('#files-archive').onclick = () => {
  if (!state.current) return;
  download(`/api/conversations/${state.current.id}/archive`, { path: state.filesDir }, `${state.filesDir.split('/').pop() || 'workspace'}.tar.gz`);
};

function fileIcon(f) {
  if (f.type === 'dir') return ['i-folder', 'dir'];
  if (f.type === 'link') return ['i-link', ''];
  if (/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(f.name)) return ['i-image', 'img'];
  if (/\.(py|js|mjs|ts|tsx|jsx|sh|go|rs|java|c|cpp|h|rb|php|json|ya?ml|toml|html?|css|sql)$/i.test(f.name)) return ['i-file-code', 'code'];
  if (/\.(md|txt|csv|tsv|log|pdf|docx?)$/i.test(f.name)) return ['i-file-text', ''];
  return ['i-file', ''];
}

async function loadFiles(dir) {
  if (!state.current) return;
  const list = $('#files-list');
  if (!list.children.length) list.replaceChildren(h('div', { class: 'files-empty' }, h('span', { class: 'spinner' })));
  let d;
  try {
    d = await api(`/conversations/${state.current.id}/files?path=${encodeURIComponent(dir)}`);
  } catch (e) {
    list.replaceChildren(h('div', { class: 'files-empty', text: e.message }));
    throw e;
  }
  state.filesDir = d.dir;
  const crumbs = $('#files-crumbs');
  crumbs.replaceChildren();
  const parts = d.dir.split('/').filter(Boolean);
  let acc = '';
  parts.forEach((p, i) => {
    acc += `/${p}`;
    const target = acc;
    if (i) crumbs.append(icon('i-chevron-right'));
    crumbs.append(h('button', { onclick: () => loadFiles(target) }, p));
  });
  list.replaceChildren();
  if (d.dir !== '/workspace') {
    list.append(h('div', { class: 'file-row', onclick: () => loadFiles(d.dir.split('/').slice(0, -1).join('/') || '/workspace') },
      h('span', { class: 'ficon' }, icon('i-chevron-left')), h('span', { class: 'fname', text: 'Назад' })));
  }
  if (!d.items.length) {
    list.append(h('div', { class: 'files-empty' }, h('div', { class: 'big' }, icon('i-folder')), 'Папка пуста'));
  }
  const conv = state.current.id;
  for (const f of d.items) {
    const [ic, cls] = fileIcon(f);
    const row = h('div', { class: 'file-row', title: f.path, onclick: () => (f.type === 'dir' ? loadFiles(f.path) : previewFile(f)) },
      h('span', { class: `ficon ${cls}` }, icon(ic)), h('span', { class: 'fname', text: f.name }),
      f.type === 'file' ? h('span', { class: 'fsize', text: fmtSize(f.size) }) : null,
      h('span', { class: 'frow-actions' },
        f.type === 'file' ? iconBtn('download', 'Скачать', (e) => { e.stopPropagation(); download(`/api/conversations/${conv}/download`, { path: f.path }, f.name); }) : null,
        f.type === 'dir' ? iconBtn('archive', 'Скачать архивом', (e) => { e.stopPropagation(); download(`/api/conversations/${conv}/archive`, { path: f.path }, `${f.name}.tar.gz`); }) : null,
        iconBtn('trash', 'Удалить', async (e) => {
          e.stopPropagation();
          if (!await confirmModal('Удалить?', f.path, 'Удалить', 'Отмена', true)) return;
          try { await api(`/conversations/${conv}/file?path=${encodeURIComponent(f.path)}`, { method: 'DELETE' }); loadFiles(state.filesDir); } catch (err) { toast(err.message, 'error'); }
        })));
    list.append(row);
  }
}

async function previewFile(f) {
  const convId = state.current.id;
  const dl = () => download(`/api/conversations/${convId}/download`, { path: f.path }, f.name);
  openModal(f.name, h('div', { class: 'files-empty' }, h('span', { class: 'spinner' })), [], { wide: true });
  try {
    const d = await api(`/conversations/${convId}/file?path=${encodeURIComponent(f.path)}`);
    let body;
    if (d.kind === 'image') body = h('img', { class: 'preview-img', src: d.dataUrl, alt: f.name });
    else if (d.kind === 'binary') body = h('div', { class: 'files-empty' }, h('div', { class: 'big' }, icon('i-file')), `Двоичный файл, ${fmtSize(d.size)}. Скачайте его, чтобы открыть.`);
    else if (d.ext === 'md') body = renderMarkdown(d.text);
    else body = highlightPre(d.text, LANG_BY_EXT[d.ext]);
    const nodes = [body];
    if (d.truncated) nodes.unshift(h('p', { class: 'muted', text: 'Показана только часть файла.' }));
    openModal(f.path, nodes, [
      d.kind === 'text' ? h('button', { class: 'btn', onclick: (e) => copyText(d.text, null, e) }, icon('i-copy'), 'Копировать') : null,
      h('button', { class: 'btn primary', onclick: dl }, icon('i-download'), 'Скачать'),
    ], { wide: true });
  } catch (e) {
    openModal(f.name, h('p', { class: 'error-text', text: e.message }), [h('button', { class: 'btn primary', onclick: dl }, icon('i-download'), 'Скачать')]);
  }
}

// ====================== Настройки ======================
function toggle(input, label) {
  return h('label', { class: 'toggle' }, input, h('span', { class: 'track' }), h('span', { text: label }));
}
function settingsForm(s, { withModeModel = false, mode, model } = {}) {
  const f = {};
  const field = (label, input, hint) => h('div', { class: 'field' }, h('label', { text: label }), input, hint ? h('div', { class: 'hint', text: hint }) : null);
  const nodes = [];
  if (withModeModel) {
    f.mode = h('select', {}, h('option', { value: 'agent', text: 'Агент' }), h('option', { value: 'chat', text: 'Чат' }));
    f.mode.value = mode;
    f.model = h('select', {}, state.models.map((m) => h('option', { value: m.id, text: m.id })));
    if (model && ![...f.model.options].some((o) => o.value === model)) f.model.append(h('option', { value: model, text: model }));
    f.model.value = model;
    nodes.push(field('Режим новых чатов', f.mode), field('Модель новых чатов', f.model));
  }
  f.system = h('textarea', { placeholder: 'Например: «Отвечай кратко», «Я разработчик на Go», «Пиши комментарии в коде на русском»' }, s.system_prompt || '');
  nodes.push(field('Дополнительные инструкции', f.system));

  f.tempDefault = h('input', { type: 'checkbox' });
  f.tempDefault.checked = s.temperature === null;
  f.temp = h('input', { type: 'range', min: 0, max: 2, step: 0.05, value: s.temperature ?? 0.7 });
  const tempVal = h('span', { class: 'range-val' });
  const syncTemp = () => { f.temp.disabled = f.tempDefault.checked; tempVal.textContent = f.tempDefault.checked ? 'авто' : Number(f.temp.value).toFixed(2); };
  f.temp.oninput = syncTemp; f.tempDefault.onchange = syncTemp; syncTemp();
  nodes.push(field('Температура', h('div', { class: 'inline' }, toggle(f.tempDefault, 'Авто'), f.temp, tempVal)));

  f.effort = h('select', {}, [['default', 'По умолчанию модели'], ['none', 'Выключено (быстрее)'], ['low', 'Низкая'], ['medium', 'Средняя'], ['high', 'Высокая'], ['max', 'Максимальная']]
    .map(([v, t]) => h('option', { value: v, text: t })));
  f.effort.value = s.reasoning_effort;
  nodes.push(field('Глубина размышлений', f.effort));

  f.maxTokens = h('input', { type: 'number', min: 256, max: 128000, step: 256, value: s.max_tokens });
  nodes.push(field('Максимум токенов в ответе', f.maxTokens));

  f.network = h('input', { type: 'checkbox' });
  f.network.checked = !!s.network;
  nodes.push(field('Интернет', toggle(f.network, 'Доступ в интернет')));

  f.steps = h('input', { type: 'number', min: 1, max: 500, value: s.max_steps });
  nodes.push(field('Максимум шагов агента за один ответ', f.steps));

  const read = () => ({
    system_prompt: f.system.value,
    temperature: f.tempDefault.checked ? null : Number(f.temp.value),
    reasoning_effort: f.effort.value,
    max_tokens: Number(f.maxTokens.value),
    network: f.network.checked,
    max_steps: Number(f.steps.value),
  });
  return { nodes, read, f };
}

$('#btn-chat-settings').onclick = async () => {
  if (!state.current) { openDefaults(); return; }
  const c = state.current;
  const form = settingsForm(c.settings);
  openModal('Настройки чата', form.nodes, [
    h('button', { class: 'btn ghost', onclick: async () => {
      try {
        await api('/settings', { method: 'PUT', body: { mode: c.mode, model: c.model, settings: form.read() } });
        state.defaults = (await api('/settings')).defaults;
        toast('Сохранено как настройки по умолчанию');
      } catch (e) { toast(e.message, 'error'); }
    } }, 'Сделать по умолчанию'),
    h('button', { class: 'btn primary', onclick: async () => {
      await patchConv(c.id, { settings: form.read() });
      closeModal();
      toast('Настройки сохранены');
    } }, 'Сохранить'),
  ]);
};

async function openDefaults() {
  const d = state.defaults;
  const form = settingsForm(d.settings, { withModeModel: true, mode: d.mode, model: d.model });
  openModal('Настройки по умолчанию', form.nodes, [
    h('button', { class: 'btn ghost', onclick: () => closeModal() }, 'Отмена'),
    h('button', { class: 'btn primary', onclick: async () => {
      try {
        const r = await api('/settings', { method: 'PUT', body: { mode: form.f.mode.value, model: form.f.model.value, settings: form.read() } });
        state.defaults = r.defaults;
        closeModal();
        renderHeader();
        toast('Сохранено');
      } catch (e) { toast(e.message, 'error'); }
    } }, 'Сохранить'),
  ]);
}
$('#btn-defaults').onclick = () => { closeSidebar(); openDefaults(); };

$('#btn-export').onclick = () => {
  if (!state.current) { toast('Сначала начните чат'); return; }
  download(`/api/conversations/${state.current.id}/export`, {}, `${state.current.title}.md`);
};

// ====================== Память ======================
async function openMemory() {
  closeSidebar();
  let list;
  try { list = (await api('/memory')).memories; } catch (e) { toast(e.message, 'error'); return; }
  const input = h('input', { type: 'text', placeholder: 'Новый факт, например «Пишу на Python, предпочитаю краткие ответы»', maxlength: 500 });
  const rows = list.map((m) => h('div', { class: 'mem-row' },
    h('div', { class: 'mem-text', text: m.text }),
    iconBtn('pencil', 'Изменить', async () => {
      const t = await promptModal('Изменить запись', m.text);
      if (t && t.trim()) { await api(`/memory/${m.id}`, { method: 'PATCH', body: { text: t } }).catch((e) => toast(e.message, 'error')); }
      openMemory();
    }),
    iconBtn('trash', 'Удалить', async () => { await api(`/memory/${m.id}`, { method: 'DELETE' }).catch(() => {}); openMemory(); })));
  const add = async () => {
    if (!input.value.trim()) return;
    try { await api('/memory', { method: 'POST', body: { text: input.value } }); openMemory(); } catch (e) { toast(e.message, 'error'); }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
  openModal('Долговременная память', [
    rows.length ? h('div', {}, rows) : h('div', { class: 'files-empty' }, h('div', { class: 'big' }, icon('i-memory')), 'Память пуста'),
    h('div', { class: 'mem-add' }, input, h('button', { class: 'btn primary', onclick: add }, icon('i-plus'), 'Добавить')),
  ]);
}
$('#btn-memory').onclick = openMemory;

// ====================== Боковая панель ======================
function closeSidebar() { $('#sidebar').classList.remove('open'); $('#sidebar-backdrop').classList.remove('show'); syncBackButton(); }
$('#btn-open-sidebar').onclick = () => { $('#sidebar').classList.add('open'); $('#sidebar-backdrop').classList.add('show'); syncBackButton(); };
$('#btn-close-sidebar').onclick = closeSidebar;
$('#sidebar-backdrop').onclick = closeSidebar;
$('#btn-new').onclick = () => { newChatScreen(); closeSidebar(); };

document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#search').focus(); }
  if (mod && e.shiftKey && e.key.toLowerCase() === 'o') { e.preventDefault(); newChatScreen(); }
  if (e.key === 'Escape') {
    if (!$('#modal').classList.contains('hidden')) closeModal(null);
    else if (!$('#model-pop').classList.contains('hidden')) closeModelPop();
    else if (state.running && document.activeElement === $('#input')) $('#btn-stop').click();
  }
});

window.addEventListener('popstate', () => {
  const m = location.pathname.match(/^\/c\/([\w-]{16})$/);
  if (m) openConversation(m[1]); else newChatScreen();
});

// ====================== Смена адреса сервера ======================
// Запоминаем, как найти сервер после перезапуска, и заранее берём токен для переноса входа.
async function prepareRelocation(me) {
  if (me.locator) localStorage.setItem('ac_loc', JSON.stringify(me.locator));
  if (!token) {
    try {
      const d = await api('/handoff-token', { method: 'POST', body: {} });
      if (d.token) { token = d.token; tokenStore.setItem('ac_token', token); }
    } catch { /* не критично */ }
  }
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }
}

// ====================== Запуск ======================
async function boot(reconnect = false) {
  let me;
  try { me = await api('/me'); } catch { return; }
  state.me = me;
  if (!me.authenticated) { showLogin(); return; }
  prepareRelocation(me);
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  try { state.defaults = (await api('/settings')).defaults; } catch { state.defaults = { mode: 'agent', model: '', settings: {} }; }
  await Promise.all([loadModels(), loadConversations()]);
  const m = location.pathname.match(/^\/c\/([\w-]{16})$/);
  if (m) await openConversation(m[1], { keepScroll: reconnect });
  else newChatScreen();
  requestAnimationFrame(moveIndicator);
}

initTelegram().finally(() => { applyTheme(); boot(); });
