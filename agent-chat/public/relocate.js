// Переход на новый адрес сервера после перезапуска.
// Сервер публикует свой адрес с подписью ECDSA (server/locator.js). Страница
// хранит открытый ключ, находит последнюю запись, проверяет подпись и переходит,
// перенося вход. Используется и приложением, и офлайн-страницей service worker.
(() => {
  const ENC = new TextEncoder();
  const fromB64u = (s) => {
    const b = s.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  };
  // Только https; http допускается для локальной проверки на 127.0.0.1/localhost.
  const URL_RE = /^(https:\/\/[a-z0-9.-]+|http:\/\/(127\.0\.0\.1|localhost))(:\d{1,5})?$/i;

  function loadLoc() {
    try {
      const loc = JSON.parse(localStorage.getItem('ac_loc') || 'null');
      return loc && loc.base && loc.topic && loc.key ? loc : null;
    } catch { return null; }
  }

  async function alive(origin) {
    try {
      const r = await fetch(`${origin}/healthz`, { cache: 'no-store', mode: 'cors', signal: AbortSignal.timeout(8000) });
      return r.ok && (await r.json()).ok === true;
    } catch { return false; }
  }

  /** Новый адрес сервера или null, если новее текущего ничего не опубликовано. */
  async function find() {
    const loc = loadLoc();
    if (!loc || !crypto?.subtle) return null;
    const r = await fetch(`${loc.base}/${encodeURIComponent(loc.topic)}/json?poll=1&since=12h`, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: loc.key.x, y: loc.key.y, ext: true },
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const found = [];
    for (const line of (await r.text()).split('\n')) {
      try {
        const ev = JSON.parse(line);
        if (ev.event !== 'message') continue;
        const m = JSON.parse(ev.message);
        if (typeof m.u !== 'string' || !URL_RE.test(m.u) || typeof m.t !== 'number' || typeof m.s !== 'string') continue;
        const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromB64u(m.s), ENC.encode(`${m.u}\n${m.t}`));
        if (ok) found.push(m);
      } catch { /* чужая или повреждённая запись */ }
    }
    found.sort((a, b) => b.t - a.t);
    for (const m of found) {
      if (m.u === location.origin) return null; // самая свежая запись — это мы
      if (await alive(m.u)) return m.u;
    }
    return null;
  }

  /** Переход с переносом входа: токен едет во фрагменте (#), он не уходит на сервер и в журналы. */
  function go(origin) {
    const tok = localStorage.getItem('ac_token') || sessionStorage.getItem('ac_token') || '';
    const tgHash = sessionStorage.getItem('ac_tghash') || '';
    const parts = [];
    if (tgHash) parts.push(tgHash.replace(/^#/, ''));
    if (tok) parts.push(`ac_handoff=${encodeURIComponent(tok)}`);
    const path = /^\/c\/[\w-]{16}$/.test(location.pathname) ? location.pathname : '/';
    location.replace(`${origin}${path}${parts.length ? `#${parts.join('&')}` : ''}`);
  }

  // ----- Экран переподключения -----
  let ov = null;
  let started = 0;
  let clock = null;
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }
  function overlay(show, { onRetry, telegram } = {}) {
    if (!show) {
      ov?.remove(); ov = null; clearInterval(clock);
      return;
    }
    if (ov) return;
    started = Date.now();
    ov = el('div', 'reloc');
    const card = el('div', 'reloc-card');
    const orb = el('div', 'reloc-orb');
    orb.append(el('span', 'reloc-ring'), el('span', 'reloc-ring r2'), el('span', 'reloc-core'));
    const title = el('h2', '', 'Сервер перезапускается');
    const hasLoc = !!loadLoc();
    const text = el('p', '', hasLoc
      ? 'Обычно это занимает 3–5 минут. Страница сама перейдёт на новый адрес, вход и чаты сохранятся.'
      : (telegram ? 'Закройте приложение и откройте его снова кнопкой в боте.' : 'Откройте приложение заново из Telegram-бота.'));
    const status = el('div', 'reloc-status');
    const dot = el('span', 'reloc-dot');
    const st = el('span', '', 'Ищу новый адрес');
    const time = el('span', 'reloc-time', '0:00');
    status.append(dot, st, time);
    const btns = el('div', 'reloc-btns');
    if (onRetry) {
      const b = el('button', 'reloc-btn', 'Проверить сейчас');
      b.onclick = () => onRetry();
      btns.append(b);
    }
    if (telegram) {
      const b = el('button', 'reloc-btn ghost', 'Перезапустить приложение');
      b.onclick = () => { try { window.Telegram?.WebApp?.close(); } catch { /* ignore */ } };
      btns.append(b);
    }
    card.append(orb, title, text, status, btns);
    ov.append(card);
    document.body.append(ov);
    ov.setStatus = (t) => { st.textContent = t; };
    clock = setInterval(() => {
      const s = Math.floor((Date.now() - started) / 1000);
      time.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }, 1000);
  }
  const setStatus = (t) => ov?.setStatus?.(t);

  /**
   * Ждём, пока заработает текущий адрес (кратковременный сбой) или появится новый.
   * onBack вызывается, если ожил текущий адрес.
   */
  let loop = null;
  function watch({ onBack, telegram } = {}) {
    if (loop) return;
    const check = async () => {
      setStatus('Проверяю связь');
      if (await alive(location.origin)) { stop(); onBack?.(); return; }
      setStatus('Ищу новый адрес');
      try {
        const u = await find();
        if (u) { setStatus('Нашёл, переключаюсь'); go(u); return; }
      } catch { /* канал недоступен — попробуем позже */ }
      setStatus('Жду новый сервер');
    };
    overlay(true, { onRetry: check, telegram });
    check();
    loop = setInterval(check, 10000);
  }
  function stop() {
    clearInterval(loop); loop = null;
    overlay(false);
  }

  window.ACRelocate = { find, go, watch, stop, alive };

  // Офлайн-страница service worker запускает поиск сразу.
  if (document.documentElement.dataset.page === 'relocate') {
    const telegram = !!sessionStorage.getItem('ac_tghash');
    // Сервер ожил: на «настоящем» адресе страницы перезагружаем её, саму офлайн-страницу меняем на приложение.
    const back = () => (location.pathname.startsWith('/static/') ? location.replace('/') : location.reload());
    const start = () => watch({ onBack: back, telegram });
    if (telegram) {
      const s = document.createElement('script');
      s.src = 'https://telegram.org/js/telegram-web-app.js';
      s.onload = () => { try { window.Telegram?.WebApp?.ready(); window.Telegram?.WebApp?.expand(); } catch { /* ignore */ } };
      document.head.append(s);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  }
})();
