// Общие действия с чатами: их используют и HTTP API, и Telegram-бот.
import fs from 'node:fs';
import { config } from './config.js';
import { conversations, messages, userSettings, OWNER } from './store.js';
import {
  sanitizeSettings, startRun as rawStartRun, activeRun, activeRunsOf, activeRunsExcept,
} from './agent.js';

export const MODEL_RE = /^[A-Za-z0-9._\-/@:]{1,120}$/;
export const MODES = new Set(['agent', 'chat']);
const IMG_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

const httpError = (message, status) => Object.assign(new Error(message), { status });

// Лимиты на одного пользователя (кроме владельца сервиса): защита от перерасхода ресурсов.
const MAX_CONVS = 300;
const MAX_PARALLEL = 2;

// Настройки по умолчанию хранятся в базе самого пользователя.
export function saveDefaults(owner, value) { userSettings.set(owner, 'defaults', value); }

export function defaults(owner) {
  const d = userSettings.get(owner, 'defaults', {}) || {};
  return {
    mode: MODES.has(d.mode) ? d.mode : 'agent',
    model: typeof d.model === 'string' && MODEL_RE.test(d.model) ? d.model : config.defaultModel,
    settings: sanitizeSettings(d.settings || {}),
  };
}

export function createConversation(owner, b = {}) {
  if (owner !== OWNER && conversations.count(owner) >= MAX_CONVS) throw httpError(`Достигнут лимит чатов (${MAX_CONVS}). Удалите старые.`, 400);
  const d = defaults(owner);
  return conversations.create({
    owner,
    title: typeof b.title === 'string' ? b.title.slice(0, 120) : undefined,
    mode: MODES.has(b.mode) ? b.mode : d.mode,
    model: typeof b.model === 'string' && MODEL_RE.test(b.model) ? b.model : d.model,
    settings: sanitizeSettings(b.settings || {}, d.settings),
  });
}

export function buildUserContent(b) {
  const text = typeof b.content === 'string' ? b.content.slice(0, 300000) : '';
  const images = Array.isArray(b.images) ? b.images.slice(0, 8) : [];
  for (const im of images) {
    if (typeof im !== 'string' || im.length > 8 * 1024 * 1024 || !IMG_RE.test(im)) {
      throw httpError('Некорректное изображение (PNG/JPEG/WebP/GIF до 6 МБ)', 400);
    }
  }
  if (!text.trim() && !images.length) throw httpError('Пустое сообщение', 400);
  if (!images.length) return text;
  return [{ type: 'text', text: text || 'Посмотри на изображение.' }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))];
}

// Проверяем до любых изменений истории, чтобы отказ не оставлял «висящих» сообщений.
function assertCanRun(convId) {
  if (activeRun(convId)) throw httpError('Дождитесь окончания ответа или остановите его', 409);
  const c = conversations.get(convId);
  if (!c || c.owner === OWNER) return;
  if (activeRunsOf(c.owner) >= MAX_PARALLEL) {
    throw httpError(`Одновременно можно выполнять не больше ${MAX_PARALLEL} задач`, 429);
  }
  if (activeRunsExcept(OWNER) >= config.limits.guestRunsTotal) {
    throw httpError('Сервер сейчас загружен. Попробуйте через пару минут.', 429);
  }
  const u = usageOf(c.owner);
  if (u.n >= config.limits.dailyRequests) {
    throw httpError(`Дневной лимит запросов исчерпан (${config.limits.dailyRequests}). Он обновится в полночь по UTC.`, 429);
  }
  userSettings.set(c.owner, 'usage', { day: u.day, n: u.n + 1 });
}

/** Сколько запросов пользователь сделал сегодня (сутки по UTC). */
export function usageOf(owner) {
  const day = new Date().toISOString().slice(0, 10);
  const u = userSettings.get(owner, 'usage', null);
  return { day, n: u?.day === day ? Number(u.n) || 0 : 0, limit: owner === OWNER ? null : config.limits.dailyRequests };
}
const startRun = (convId) => rawStartRun(convId);

export function postMessage(convId, content) {
  assertCanRun(convId);
  messages.add(convId, { role: 'user', content });
  return startRun(convId);
}

export function regenerate(convId) {
  assertCanRun(convId);
  const list = messages.list(convId);
  const lastUser = [...list].reverse().find((m) => m.role === 'user');
  if (!lastUser) throw httpError('Нечего перегенерировать', 400);
  const after = list.find((m) => m.id > lastUser.id);
  if (after) messages.deleteFrom(convId, after.id);
  return startRun(convId);
}

export function editAndResend(convId, messageId, content) {
  assertCanRun(convId);
  const m = Number.isInteger(messageId) ? messages.get(convId, messageId) : null;
  if (!m || m.role !== 'user') throw httpError('Сообщение не найдено', 400);
  messages.deleteFrom(convId, m.id);
  messages.add(convId, { role: 'user', content });
  return startRun(convId);
}

export function continueConversation(convId) {
  assertCanRun(convId);
  messages.add(convId, { role: 'user', content: 'Продолжай.' });
  return startRun(convId);
}

/** Переписка чата в Markdown (экспорт). */
export function exportMarkdown(c) {
  const lines = [`# ${c.title}`, '', `Модель: ${c.model} · Режим: ${c.mode === 'agent' ? 'агент' : 'чат'}`, ''];
  for (const m of messages.list(c.id)) {
    if (m.meta?.error) continue;
    const text = typeof m.content === 'string' ? m.content
      : (m.content || []).map((p) => (p.type === 'text' ? p.text : '[изображение]')).join('\n');
    if (m.role === 'user') lines.push('## Пользователь', '', text, '');
    else if (m.role === 'assistant') {
      if (text) lines.push('## Ассистент', '', text, '');
      for (const tc of m.tool_calls || []) lines.push(`> Инструмент \`${tc.function.name}\` ${tc.function.arguments.slice(0, 500)}`, '');
    } else if (m.role === 'tool') {
      lines.push('```text', String(text).slice(0, 4000), '```', '');
    }
  }
  const name = `${c.title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || 'chat'}.md`;
  return { name, text: lines.join('\n') };
}

/** Текущий публичный адрес чата (может меняться при переоткрытии туннеля). */
export function publicUrl() {
  if (config.publicUrlFile) {
    try {
      const u = fs.readFileSync(config.publicUrlFile, 'utf8').trim().replace(/\/+$/, '');
      if (/^https:\/\/[\w.-]+(:\d+)?$/.test(u) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(u)) return u; // http — локальная проверка
    } catch { /* нет файла */ }
  }
  return /^https:\/\//.test(config.publicUrl) ? config.publicUrl : '';
}
