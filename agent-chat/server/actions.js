// Общие действия с чатами: их используют и HTTP API, и Telegram-бот.
import fs from 'node:fs';
import { config } from './config.js';
import { conversations, messages, settings as globalSettings } from './store.js';
import { sanitizeSettings, startRun, activeRun } from './agent.js';

export const MODEL_RE = /^[A-Za-z0-9._\-/@:]{1,120}$/;
export const MODES = new Set(['agent', 'chat']);
const IMG_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

const httpError = (message, status) => Object.assign(new Error(message), { status });

export function defaults() {
  const d = globalSettings.get('defaults', {}) || {};
  return {
    mode: MODES.has(d.mode) ? d.mode : 'agent',
    model: typeof d.model === 'string' && MODEL_RE.test(d.model) ? d.model : config.defaultModel,
    settings: sanitizeSettings(d.settings || {}),
  };
}

export function createConversation(b = {}) {
  const d = defaults();
  return conversations.create({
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

export function postMessage(convId, content) {
  if (activeRun(convId)) throw httpError('Дождитесь окончания ответа или остановите его', 409);
  messages.add(convId, { role: 'user', content });
  return startRun(convId);
}

export function regenerate(convId) {
  if (activeRun(convId)) throw httpError('Сначала остановите текущий ответ', 409);
  const list = messages.list(convId);
  const lastUser = [...list].reverse().find((m) => m.role === 'user');
  if (!lastUser) throw httpError('Нечего перегенерировать', 400);
  const after = list.find((m) => m.id > lastUser.id);
  if (after) messages.deleteFrom(convId, after.id);
  return startRun(convId);
}

export function editAndResend(convId, messageId, content) {
  if (activeRun(convId)) throw httpError('Сначала остановите текущий ответ', 409);
  const m = Number.isInteger(messageId) ? messages.get(convId, messageId) : null;
  if (!m || m.role !== 'user') throw httpError('Сообщение не найдено', 400);
  messages.deleteFrom(convId, m.id);
  messages.add(convId, { role: 'user', content });
  return startRun(convId);
}

export function continueConversation(convId) {
  if (activeRun(convId)) throw httpError('Ответ уже идёт', 409);
  messages.add(convId, { role: 'user', content: 'Продолжай.' });
  return startRun(convId);
}

/** Текущий публичный адрес чата (может меняться при переоткрытии туннеля). */
export function publicUrl() {
  if (config.publicUrlFile) {
    try {
      const u = fs.readFileSync(config.publicUrlFile, 'utf8').trim().replace(/\/+$/, '');
      if (/^https:\/\/[\w.-]+(:\d+)?$/.test(u)) return u;
    } catch { /* нет файла */ }
  }
  return /^https:\/\//.test(config.publicUrl) ? config.publicUrl : '';
}
