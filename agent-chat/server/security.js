import crypto from 'node:crypto';
import { config } from './config.js';
import { sessions, OWNER } from './store.js';

export const COOKIE = 'ac_session';

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k || k in out) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore */ }
  }
  return out;
}

export function passwordMatches(input) {
  if (typeof input !== 'string' || !config.password) return false;
  const a = crypto.createHash('sha256').update(input.trim(), 'utf8').digest();
  const b = crypto.createHash('sha256').update(config.password, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function isHttps(req) {
  if (config.cookieSecure !== null) return config.cookieSecure;
  // За туннелем cloudflared/обратным прокси соединение до пользователя — HTTPS.
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

export function setSessionCookie(req, res, token) {
  const parts = [
    `${COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${config.sessionDays * 86400}`,
  ];
  if (isHttps(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req, res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${isHttps(req) ? '; Secure' : ''}`);
}

// Токен в заголовке Authorization — для Telegram Mini App: во встроенном окне
// Telegram Web (iframe) браузер не отправляет cookie сайта.
export function bearerToken(req) {
  const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.authorization || '');
  return m ? m[1] : null;
}

/** Пользователь запроса (id) или null, если вход не выполнен. */
export function userOf(req) {
  if (!config.password && config.allowNoAuth) return OWNER;
  const bearer = bearerToken(req);
  if (bearer) return sessions.userOf(bearer);
  return sessions.userOf(parseCookies(req.headers.cookie)[COOKIE]);
}
export const isAuthenticated = (req) => !!userOf(req);

// ---------- Одноразовые ссылки для скачивания ----------
// Билет привязан к пользователю и конкретному пути API и живёт 5 минут.
const tickets = new Map(); // ticket -> {path, user, exp}
export function createTicket(path, user) {
  const now = Date.now();
  for (const [k, v] of tickets) if (v.exp < now) tickets.delete(k);
  if (tickets.size > 1000) tickets.clear();
  const t = crypto.randomBytes(24).toString('base64url');
  tickets.set(t, { path, user, exp: now + 5 * 60 * 1000 });
  return t;
}
/** id пользователя, которому выдан билет, или null. */
export function checkTicket(t, path) {
  const v = tickets.get(t);
  return v && v.exp > Date.now() && v.path === path ? v.user : null;
}

// ---------- Ограничение попыток входа ----------
// Ключ — IP клиента. За туннелем все запросы приходят с 127.0.0.1, поэтому есть
// и глобальный лимит, который не обойти подменой заголовков.
const attempts = new Map(); // key -> {fails, until, first}
const GLOBAL = { fails: 0, first: 0, until: 0 };
const WINDOW = 15 * 60 * 1000;

// Заголовку с IP клиента верим только если он явно указан (TRUSTED_PROXY_HEADER)
// и запрос пришёл от локального прокси. Иначе его может подделать кто угодно.
const TRUSTED_HEADER = (process.env.TRUSTED_PROXY_HEADER || '').trim().toLowerCase();
export function clientKey(req) {
  const remote = req.socket.remoteAddress || '';
  const isLoop = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  if (isLoop && TRUSTED_HEADER) {
    let v = req.headers[TRUSTED_HEADER];
    if (typeof v === 'string') {
      if (TRUSTED_HEADER === 'x-forwarded-for') v = v.split(',').pop().trim(); // адрес, добавленный нашим прокси
      if (v && v.length < 64) return `h:${v}`;
    }
  }
  return `ip:${remote}`;
}

export function loginBlockedFor(req) {
  const now = Date.now();
  if (GLOBAL.until > now) return Math.ceil((GLOBAL.until - now) / 1000);
  const a = attempts.get(clientKey(req));
  if (a && a.until > now) return Math.ceil((a.until - now) / 1000);
  return 0;
}

export function recordLoginFailure(req) {
  const now = Date.now();
  const key = clientKey(req);
  const a = attempts.get(key) || { fails: 0, until: 0, first: now };
  if (now - a.first > WINDOW) { a.fails = 0; a.first = now; }
  a.fails++;
  if (a.fails >= 5) a.until = now + Math.min(60 * 60 * 1000, 2 ** (a.fails - 5) * 60 * 1000);
  attempts.set(key, a);
  if (now - GLOBAL.first > WINDOW) { GLOBAL.fails = 0; GLOBAL.first = now; }
  GLOBAL.fails++;
  // Глобальный порог высокий: подобрать пароль от 12 символов за 100 попыток
  // невозможно, а владельца нельзя «запереть» парой десятков запросов.
  if (GLOBAL.fails >= 100) GLOBAL.until = now + 15 * 60 * 1000;
  if (attempts.size > 10000) attempts.clear();
}

export function recordLoginSuccess(req) {
  attempts.delete(clientKey(req));
}

// ---------- Заголовки безопасности ----------
// Канал, где сервер публикует свой новый адрес (см. locator.js).
const LOCATOR_ORIGIN = (() => {
  if (/^(0|off|false|no)$/i.test(process.env.LOCATOR || '')) return '';
  try { const u = new URL(process.env.LOCATOR_URL || 'https://ntfy.sh'); return u.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(u.hostname) ? u.origin : ''; } catch { return ''; }
})();
export function securityHeaders(req, res, next) {
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' https://telegram.org",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    // Кроме своего адреса: канал адресов и проверка, что новый адрес сервера уже отвечает.
    `connect-src 'self' ${LOCATOR_ORIGIN} https://*.trycloudflare.com https://*.lhr.life`.replace(/\s+/g, ' '),
    "worker-src 'self'",
    "media-src 'self' blob:",
    "frame-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    // Telegram Web открывает Mini App во фрейме; остальным сайтам встраивать нельзя.
    "frame-ancestors https://web.telegram.org",
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.removeHeader('X-Powered-By');
  next();
}

/**
 * Защита от DNS rebinding: чужой сайт может направить свой домен на 127.0.0.1
 * и обращаться к чату из браузера владельца. Без пароля это критично, поэтому
 * в режиме ALLOW_NO_AUTH принимаем только Host = localhost/127.0.0.1.
 * ALLOWED_HOSTS (через запятую) ограничивает имена и в обычном режиме.
 */
const allowedHosts = (process.env.ALLOWED_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
export function hostGuard(req, res, next) {
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(host);
  if (!config.password && config.allowNoAuth && !local) {
    return res.status(421).type('text/plain').send('Misdirected request');
  }
  if (allowedHosts.length && !local && !allowedHosts.some((h) => (h.startsWith('.') ? host.endsWith(h) : host === h))) {
    return res.status(421).type('text/plain').send('Misdirected request');
  }
  return next();
}

/** Защита от CSRF: изменяющие запросы должны приходить с нашей же страницы. */
export function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite && !['same-origin', 'none'].includes(fetchSite)) {
    return res.status(403).json({ error: 'Запрос с чужого сайта отклонён' });
  }
  if (origin) {
    let ok = false;
    try { ok = new URL(origin).host === host; } catch { ok = false; }
    if (!ok) return res.status(403).json({ error: 'Запрос с чужого сайта отклонён' });
  }
  // Требуем свой заголовок: его нельзя отправить из обычной HTML-формы.
  if (req.headers['x-requested-with'] !== 'agent-chat') {
    return res.status(403).json({ error: 'Нет заголовка X-Requested-With' });
  }
  return next();
}
