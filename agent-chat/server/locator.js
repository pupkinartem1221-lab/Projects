// Публикация текущего адреса сервера.
//
// Адрес быстрого туннеля меняется при каждом перезапуске, а открытая страница
// не может сама узнать новый. Сервер публикует адрес в канал уведомлений ntfy
// (тема — длинная случайная строка) и подписывает его ключом ECDSA P-256.
// Браузер знает открытый ключ заранее, проверяет подпись и переходит только на
// адрес, подписанный этим сервером: подделать запись в канале нельзя.
import crypto from 'node:crypto';
import { settings } from './store.js';
import { publicUrl } from './actions.js';

const BASE = (process.env.LOCATOR_URL || 'https://ntfy.sh').replace(/\/+$/, '');
// http — только для локальной проверки (127.0.0.1/localhost).
const ENABLED = !/^(0|off|false|no)$/i.test(process.env.LOCATOR || '') && /^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)[:/])/.test(`${BASE}/`);

let keys = null;
function state() {
  if (keys) return keys;
  let s = settings.get('locator', null);
  if (!s?.priv || !s?.pub || !s?.topic) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    s = {
      priv: privateKey.export({ format: 'jwk' }),
      pub: publicKey.export({ format: 'jwk' }),
      topic: `ac-${crypto.randomBytes(18).toString('base64url')}`,
    };
    settings.set('locator', s);
  }
  keys = { ...s, key: crypto.createPrivateKey({ key: s.priv, format: 'jwk' }) };
  return keys;
}

/** Что нужно браузеру, чтобы найти сервер после смены адреса. */
export function locatorInfo() {
  if (!ENABLED) return null;
  const s = state();
  return { base: BASE, topic: s.topic, key: { kty: s.pub.kty, crv: s.pub.crv, x: s.pub.x, y: s.pub.y } };
}

export function sign(url, t) {
  // Формат IEEE P1363 (r||s) — его понимает WebCrypto в браузере.
  return crypto.sign('sha256', Buffer.from(`${url}\n${t}`), { key: state().key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
}

let published = '';
let publishedAt = 0;
let timer = null;
const REPUBLISH_MS = 3 * 60 * 60 * 1000; // ntfy хранит сообщения ~12 ч

async function publish(url) {
  const t = Date.now();
  const body = JSON.stringify({ u: url, t, s: sign(url, t) });
  const res = await fetch(`${BASE}/${state().topic}`, {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'text/plain', Cache: 'yes', Title: 'agent-chat' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

async function tick() {
  const url = publicUrl();
  if (!url || (url === published && Date.now() - publishedAt < REPUBLISH_MS)) return;
  try {
    await publish(url);
    published = url;
    publishedAt = Date.now();
    console.log('[agent-chat] адрес опубликован для автоматического перехода');
  } catch (e) {
    console.warn('[locator] не удалось опубликовать адрес:', e.message);
  }
}

export function startLocator() {
  if (!ENABLED || timer) return;
  state();
  tick();
  timer = setInterval(tick, 20000);
  timer.unref();
}

export function stopLocator() {
  clearInterval(timer);
  timer = null;
}
