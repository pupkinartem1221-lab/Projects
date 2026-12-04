import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function int(name, def, min, max) {
  const v = Number.parseInt(process.env[name] ?? '', 10);
  if (!Number.isFinite(v)) return def;
  return Math.min(max, Math.max(min, v));
}
function bool(name, def) {
  const v = (process.env[name] ?? '').trim().toLowerCase();
  if (!v) return def;
  return ['1', 'true', 'yes', 'on'].includes(v);
}

const dataDir = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

export const config = {
  root: ROOT,
  host: process.env.HOST || '127.0.0.1',
  port: int('PORT', 3000, 1, 65535),
  dataDir,
  dbPath: path.join(dataDir, 'agent-chat.db'),
  workspacesDir: path.join(dataDir, 'workspaces'),
  // Путь к папке рабочих пространств так, как его видит Docker-демон.
  // Отличается от workspacesDir, только когда сам чат работает в контейнере.
  hostWorkspacesDir: process.env.HOST_WORKSPACES_DIR || path.join(dataDir, 'workspaces'),

  munitoKey: process.env.MUNITO_API_KEY || '',
  munitoBase: (process.env.MUNITO_BASE_URL || 'https://api.munito.ai/inference/v1').replace(/\/+$/, ''),
  defaultModel: process.env.DEFAULT_MODEL || 'qwen/qwen3.8-27b',
  titleModel: process.env.TITLE_MODEL || 'deepseek-ai/deepseek-v4-flash',

  password: normalizePassword(process.env.APP_PASSWORD || ''),
  allowNoAuth: bool('ALLOW_NO_AUTH', false),
  cookieSecure: process.env.COOKIE_SECURE ? bool('COOKIE_SECURE', false) : null, // null = авто
  sessionDays: int('SESSION_DAYS', 30, 1, 365),

  sandbox: {
    image: process.env.SANDBOX_IMAGE || 'agent-chat-sandbox:latest',
    buildContext: path.join(ROOT, 'sandbox'),
    memoryMb: int('SANDBOX_MEMORY_MB', 2048, 256, 65536),
    cpus: Number.parseFloat(process.env.SANDBOX_CPUS || '2') || 2,
    pids: int('SANDBOX_PIDS', 512, 64, 32768),
    network: process.env.SANDBOX_NETWORK || 'agentchat-sandbox',
    idleMinutes: int('SANDBOX_IDLE_MINUTES', 20, 1, 1440),
    cmdTimeoutSec: int('SANDBOX_CMD_TIMEOUT', 300, 5, 7200),
    maxWorkspaceMb: int('SANDBOX_MAX_WORKSPACE_MB', 2048, 50, 1024 * 1024),
  },

  agent: {
    maxSteps: int('AGENT_MAX_STEPS', 60, 1, 500),
    contextTokens: int('CONTEXT_TOKENS', 180000, 8000, 1000000),
  },

  telegram: {
    // Токен вида 123456789:AA...; кавычки, пробелы и «TELEGRAM_BOT_TOKEN=» при копировании отбрасываются.
    // Пробелы, переносы строк и невидимые символы внутри (частая беда при копировании с телефона) убираются.
    token: (/\d{5,15}:[A-Za-z0-9_-]{30,50}/.exec((process.env.TELEGRAM_BOT_TOKEN || '').replace(/[\s\u200b-\u200d\ufeff\u2060]+/g, '')) || [''])[0],
    tokenRaw: !!(process.env.TELEGRAM_BOT_TOKEN || '').trim(),
    // Telegram-аккаунт владельца: видит те же чаты, что и вход по паролю.
    ownerId: /^\d{1,20}$/.test((process.env.TELEGRAM_CHAT_ID || '').trim()) ? process.env.TELEGRAM_CHAT_ID.trim() : '',
    // Другие пользователи с отдельными учётными записями: id через запятую.
    allowed: (process.env.TELEGRAM_ALLOWED_USERS || '')
      .split(',').map((s) => s.trim()).filter((s) => /^\d{1,20}$/.test(s)),
    // Открытый доступ: любой пользователь Telegram получает свою отдельную учётную запись без пароля и приглашения.
    open: bool('TELEGRAM_OPEN_ACCESS', false),
    apiBase: (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, ''),
  },
  // Лимиты для пользователей, кроме владельца (защита ключа и сервера при открытом доступе).
  limits: {
    guestRunsTotal: int('GUEST_RUNS_TOTAL', 4, 1, 100), // одновременных задач у всех пользователей вместе
    dailyRequests: int('USER_DAILY_LIMIT', 100, 1, 100000), // запросов к модели в сутки на пользователя
  },
  // Публичный адрес чата (для Mini App). Файл читается заново, если адрес меняется на лету.
  publicUrl: (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, ''),
  publicUrlFile: process.env.PUBLIC_URL_FILE || '',

  // Для GitHub Actions: момент плановой остановки (unix-время в секундах).
  shutdownAt: int('SHUTDOWN_AT', 0, 0, 2 ** 31),
  runMode: process.env.RUN_MODE || 'standalone',
};

export function validateConfig() {
  const problems = [];
  if (!config.munitoKey) problems.push('Не задан MUNITO_API_KEY.');
  if (!config.password && !config.allowNoAuth) {
    problems.push('Не задан APP_PASSWORD. Задайте пароль (или ALLOW_NO_AUTH=1 только для локального запуска).');
  }
  if (config.password && config.password.length < 12) {
    problems.push('APP_PASSWORD слишком короткий: нужно минимум 12 символов.');
  }
  if (config.allowNoAuth && !['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
    problems.push('ALLOW_NO_AUTH разрешён только при HOST=127.0.0.1.');
  }
  return problems;
}

// Убирает то, что часто случайно попадает в секрет при копировании:
// пробелы и переводы строк по краям, кавычки, обратные апострофы и префикс «APP_PASSWORD=».
export function normalizePassword(v) {
  let s = String(v).trim();
  s = s.replace(/^APP_PASSWORD\s*[=:]\s*/i, '').trim();
  while (s.length > 1 && /^["'`]/.test(s) && s[0] === s[s.length - 1]) s = s.slice(1, -1).trim();
  return s;
}
