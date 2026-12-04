import express from 'express';
import path from 'node:path';
import { config, validateConfig } from './config.js';
import { conversations, messages, memories, sessions, isId, closeDb, OWNER } from './store.js';
import * as sandbox from './sandbox.js';
import { listModels } from './munito.js';
import {
  DEFAULT_SETTINGS, sanitizeSettings, startRun, stopRun, stopAllRuns, subscribe, activeRun, anyRunActive,
} from './agent.js';
import {
  securityHeaders, sameOrigin, hostGuard, userOf, passwordMatches, setSessionCookie, clearSessionCookie,
  loginBlockedFor, recordLoginFailure, recordLoginSuccess, parseCookies, COOKIE, bearerToken, createTicket, checkTicket,
} from './security.js';
import {
  MODEL_RE, MODES, defaults, saveDefaults, createConversation, buildUserContent, postMessage, regenerate, editAndResend, continueConversation, exportMarkdown,
} from './actions.js';
import * as telegram from './telegram.js';
import { locatorInfo, startLocator, stopLocator } from './locator.js';

const problems = validateConfig();
if (problems.length) {
  for (const p of problems) console.error(`[config] ${p}`);
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.set('etag', false);
app.use(hostGuard);
app.use(securityHeaders);

const pub = path.join(config.root, 'public');
const nm = path.join(config.root, 'node_modules');
const VENDOR = {
  'marked.js': path.join(nm, 'marked/lib/marked.umd.js'),
  'purify.js': path.join(nm, 'dompurify/dist/purify.min.js'),
  'hljs.js': path.join(nm, '@highlightjs/cdn-assets/highlight.min.js'),
  'hljs-light.css': path.join(nm, '@highlightjs/cdn-assets/styles/github.min.css'),
  'hljs-dark.css': path.join(nm, '@highlightjs/cdn-assets/styles/github-dark.min.css'),
};
app.get('/vendor/:name', (req, res) => {
  const f = VENDOR[req.params.name];
  if (!f) return res.status(404).end();
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.sendFile(f);
});
app.use('/static', express.static(pub, { index: false, maxAge: '1h', dotfiles: 'deny' }));
app.get(['/', '/c/:id'], (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(pub, 'index.html'));
});
// Проверка живости доступна с любого адреса: по ней страница со старого адреса
// убеждается, что новый сервер уже отвечает. Ничего, кроме ok, здесь не отдаём.
app.get('/healthz', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true });
});
// Service worker: при перезагрузке страницы на «умершем» адресе показывает экран переподключения.
app.get('/sw.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Service-Worker-Allowed', '/');
  res.sendFile(path.join(pub, 'sw.js'));
});

// ---------- API ----------
const api = express.Router();
api.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
api.use(sameOrigin);
api.use(express.json({ limit: '40mb' }));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Одноразовые ссылки (скачивание файлов в Telegram Mini App, где нет cookie):
// GET-запрос с ?ticket=... к тому же пути, для которого билет выдан.
api.use((req, res, next) => {
  if (req.method === 'GET' && typeof req.query.ticket === 'string') req.ticketUser = checkTicket(req.query.ticket, req.path);
  next();
});

api.get('/me', (req, res) => {
  res.json({
    authenticated: !!userOf(req),
    authRequired: !!config.password,
    runMode: config.runMode,
    shutdownAt: config.shutdownAt || null,
    telegram: telegram.enabled() ? { bot: telegram.botUsername() } : null,
    locator: userOf(req) ? locatorInfo() : null,
  });
});

// Вход из Telegram Mini App: подпись initData проверяется ключом бота.
api.post('/tg-auth', (req, res) => {
  const wait = loginBlockedFor(req);
  if (wait) return res.status(429).json({ error: `Слишком много попыток. Подождите ${Math.ceil(wait / 60)} мин.` });
  const r = telegram.verifyInitData(req.body?.initData);
  if (!r.ok) {
    recordLoginFailure(req);
    return res.status(401).json({ error: r.error });
  }
  recordLoginSuccess(req);
  const token = sessions.create(`telegram:${r.user.id}`, r.userId);
  return res.json({ ok: true, token, user: { id: r.user.id, name: r.user.first_name || '' } });
});

api.post('/login', (req, res) => {
  const wait = loginBlockedFor(req);
  if (wait) return res.status(429).json({ error: `Слишком много попыток. Подождите ${Math.ceil(wait / 60)} мин.` });
  const pw = req.body?.password;
  if (!passwordMatches(pw)) {
    recordLoginFailure(req);
    return setTimeout(() => res.status(401).json({ error: 'Неверный пароль' }), 400 + Math.random() * 400);
  }
  recordLoginSuccess(req);
  const token = sessions.create(req.headers['user-agent'], OWNER);
  setSessionCookie(req, res, token);
  // Mini App во фрейме Telegram Web не получает cookie — ему нужен токен в ответе.
  return res.json(req.headers['x-token-mode'] === '1' ? { ok: true, token } : { ok: true });
});

// Перенос входа на новый адрес сервера: страница заранее получает токен сессии,
// чтобы после смены адреса не вводить пароль заново.
api.post('/handoff-token', (req, res) => {
  const user = userOf(req);
  if (!user) return res.status(401).json({ error: 'Требуется вход' });
  const t = bearerToken(req);
  if (t) return res.json({ token: t });
  return res.json({ token: sessions.create(req.headers['user-agent'], user) });
});

api.post('/logout', (req, res) => {
  const t = bearerToken(req) || parseCookies(req.headers.cookie)[COOKIE];
  if (t) sessions.delete(t);
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

// Всё, что ниже, — только после входа.
// Каждый запрос ниже выполняется от имени конкретного пользователя (req.user):
// он видит и меняет только свои чаты, песочницы, память и настройки.
api.use((req, res, next) => {
  req.user = req.ticketUser || userOf(req);
  return req.user ? next() : res.status(401).json({ error: 'Требуется вход' });
});

api.post('/ticket', (req, res) => {
  const p = String(req.body?.path || '');
  if (!/^\/api\/conversations\/[\w-]{16}\/(download|archive|export)$/.test(p)) return res.status(400).json({ error: 'Недопустимый путь' });
  res.json({ ticket: createTicket(p.slice(4), req.user) });
});

api.post('/logout-all', (req, res) => {
  sessions.deleteForUser(req.user);
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

api.get('/status', wrap(async (req, res) => {
  res.json({
    docker: await sandbox.dockerAvailable(),
    runMode: config.runMode,
    shutdownAt: config.shutdownAt || null,
    sandbox: { memoryMb: config.sandbox.memoryMb, cpus: config.sandbox.cpus, network: config.sandbox.network !== 'none' },
  });
}));

api.get('/models', wrap(async (req, res) => {
  try {
    res.json({ models: await listModels(), default: config.defaultModel });
  } catch (e) {
    res.status(502).json({ error: `Не удалось получить список моделей: ${e.message}` });
  }
}));


api.get('/settings', (req, res) => res.json({ defaults: defaults(req.user), base: DEFAULT_SETTINGS }));
api.put('/settings', (req, res) => {
  const b = req.body || {};
  const d = defaults(req.user);
  const next = {
    mode: MODES.has(b.mode) ? b.mode : d.mode,
    model: typeof b.model === 'string' && MODEL_RE.test(b.model) ? b.model : d.model,
    settings: sanitizeSettings(b.settings || {}, d.settings),
  };
  saveDefaults(req.user, next);
  res.json({ defaults: next });
});

// ----- Чаты -----
const conv = (req, res) => {
  const id = req.params.id;
  const c = isId(id) ? conversations.getOwned(id, req.user) : null;
  if (!c) { res.status(404).json({ error: 'Чат не найден' }); return null; }
  return c;
};

api.get('/conversations', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
  const list = q ? conversations.search(req.user, q) : conversations.list(req.user);
  res.json({ conversations: list.map((c) => ({ ...c, settings: undefined, running: !!activeRun(c.id) })) });
});

api.post('/conversations', (req, res) => {
  const b = req.body || {};
  res.json({ conversation: createConversation(req.user, { mode: b.mode, model: b.model, settings: b.settings }) });
});

api.get('/conversations/:id', (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  const run = activeRun(c.id);
  res.json({ conversation: c, messages: messages.list(c.id), running: !!run, runEvents: run ? run.events.length : 0 });
});

api.patch('/conversations/:id', (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  const b = req.body || {};
  const patch = {};
  if (typeof b.title === 'string') patch.title = b.title.trim().slice(0, 120) || 'Без названия';
  if (MODES.has(b.mode)) patch.mode = b.mode;
  if (typeof b.model === 'string' && MODEL_RE.test(b.model)) patch.model = b.model;
  if (typeof b.pinned === 'boolean') patch.pinned = b.pinned;
  if (b.settings && typeof b.settings === 'object') patch.settings = sanitizeSettings(b.settings, sanitizeSettings(c.settings));
  res.json({ conversation: conversations.update(c.id, patch) });
});

api.delete('/conversations/:id', wrap(async (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  stopRun(c.id);
  conversations.delete(c.id);
  sandbox.destroySandbox(c.id).catch(() => {});
  res.json({ ok: true });
}));

const runResponse = (res, run) => res.json({ ok: true, runId: run.id });

api.post('/conversations/:id/messages', (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  runResponse(res, postMessage(c.id, buildUserContent(req.body || {})));
});

api.post('/conversations/:id/regenerate', (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  runResponse(res, regenerate(c.id));
});

api.post('/conversations/:id/edit', (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  runResponse(res, editAndResend(c.id, Number(req.body?.messageId), buildUserContent(req.body || {})));
});

api.post('/conversations/:id/continue', (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  runResponse(res, continueConversation(c.id));
});

api.post('/conversations/:id/stop', (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  res.json({ stopped: stopRun(c.id) });
});

api.get('/conversations/:id/events', (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  const from = Math.max(0, Number.parseInt(req.query.from, 10) || 0);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': ok\n\n');
  const send = (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
  const sub = subscribe(c.id, from, (ev) => {
    send(ev);
    if (ev.type === 'run_end') res.end();
  });
  if (!sub) { send({ seq: -1, type: 'idle', data: {} }); return res.end(); }
  if (sub.run.done) return res.end();
  const hb = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => { clearInterval(hb); sub.unsubscribe(); });
  return undefined;
});


api.get('/conversations/:id/export', (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  const { name, text } = exportMarkdown(c);
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="chat.md"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.send(text);
});

// ----- Файлы песочницы -----
const netOf = (c) => sanitizeSettings(c.settings).network;
const qpath = (req) => (typeof req.query.path === 'string' ? req.query.path : '/workspace');

api.get('/conversations/:id/files', wrap(async (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  const depth = Math.min(6, Math.max(1, Number(req.query.depth) || 1));
  res.json(await sandbox.listFiles(c.id, qpath(req), { depth, network: netOf(c) }));
}));

const IMAGE_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };

api.get('/conversations/:id/file', wrap(async (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  const r = await sandbox.readFileBytes(c.id, qpath(req), { maxBytes: 5 * 1024 * 1024, restrictToWorkspace: true, network: netOf(c) });
  const ext = path.posix.extname(r.path).slice(1).toLowerCase();
  if (IMAGE_EXT[ext]) {
    return res.json({ path: r.path, kind: 'image', size: r.data.length, truncated: r.truncated, dataUrl: `data:${IMAGE_EXT[ext]};base64,${r.data.toString('base64')}` });
  }
  const sample = r.data.subarray(0, 8000);
  if (sample.includes(0)) return res.json({ path: r.path, kind: 'binary', size: r.data.length, truncated: r.truncated });
  const text = r.data.subarray(0, 1024 * 1024).toString('utf8');
  return res.json({ path: r.path, kind: 'text', ext, size: r.data.length, truncated: r.truncated || r.data.length > 1024 * 1024, text });
}));

function attachmentHeaders(res, filename) {
  const safe = filename.replace(/[^\w.\-]+/g, '_').slice(0, 100) || 'file';
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(filename.slice(0, 150))}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

api.get('/conversations/:id/download', wrap(async (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  const r = await sandbox.readFileBytes(c.id, qpath(req), { maxBytes: 200 * 1024 * 1024, restrictToWorkspace: true, network: netOf(c) });
  attachmentHeaders(res, path.posix.basename(r.path));
  res.send(r.data);
}));

api.get('/conversations/:id/archive', wrap(async (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  const p = sandbox.resolveContainerPath(qpath(req), { restrictToWorkspace: true });
  const stream = await sandbox.archiveStream(c.id, p, { network: netOf(c) });
  attachmentHeaders(res, `${p === '/workspace' ? 'workspace' : path.posix.basename(p)}.tar.gz`);
  stream.pipe(res);
}));

// В Telegram Mini App файлы присылает бот в чат: так нигде не показывается адрес сервера.
const TG_MAX = 49 * 1024 * 1024; // предел Bot API для отправки файлов
api.post('/conversations/:id/tg-send', wrap(async (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  const t = bearerToken(req);
  const m = /^telegram:(\d{1,20})$/.exec((t && sessions.agentOf(t)) || '');
  if (!m || !telegram.enabled()) return res.status(400).json({ error: 'Доступно только в Telegram' });
  if (telegram.userIdFor(m[1]) !== req.user) return res.status(403).json({ error: 'Нет доступа' });
  const kind = req.body?.kind;
  let buf;
  let name;
  if (kind === 'file') {
    const r = await sandbox.readFileBytes(c.id, String(req.body.path || ''), { maxBytes: TG_MAX, restrictToWorkspace: true, network: netOf(c) });
    if (r.truncated) return res.status(413).json({ error: 'Файл больше 49 МБ — Telegram не позволит его отправить' });
    buf = r.data;
    name = path.posix.basename(r.path) || 'file';
  } else if (kind === 'archive') {
    const p = sandbox.resolveContainerPath(String(req.body.path || '/workspace'), { restrictToWorkspace: true });
    const stream = await sandbox.archiveStream(c.id, p, { network: netOf(c) });
    const chunks = [];
    let size = 0;
    for await (const ch of stream) {
      size += ch.length;
      if (size > TG_MAX) { stream.destroy(); return res.status(413).json({ error: 'Архив больше 49 МБ — Telegram не позволит его отправить' }); }
      chunks.push(ch);
    }
    buf = Buffer.concat(chunks);
    name = `${p === '/workspace' ? 'workspace' : path.posix.basename(p)}.tar.gz`;
  } else if (kind === 'export') {
    const e = exportMarkdown(c);
    buf = Buffer.from(e.text, 'utf8');
    name = e.name;
  } else {
    return res.status(400).json({ error: 'Неизвестный тип' });
  }
  await telegram.sendDocumentTo(m[1], buf, name, c.title);
  return res.json({ ok: true });
}));

api.put('/conversations/:id/upload', express.raw({ type: () => true, limit: '100mb' }), wrap(async (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  if (typeof req.query.path !== 'string') return res.status(400).json({ error: 'Нужен path' });
  const p = await sandbox.writeFileBytes(c.id, req.query.path, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), { restrictToWorkspace: true, network: netOf(c) });
  return res.json({ ok: true, path: p });
}));

api.delete('/conversations/:id/file', wrap(async (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  await sandbox.deletePath(c.id, qpath(req), { network: netOf(c) });
  res.json({ ok: true });
}));

api.post('/conversations/:id/mkdir', wrap(async (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  res.json({ ok: true, path: await sandbox.makeDir(c.id, String(req.body?.path || ''), { network: netOf(c) }) });
}));

// ----- Память -----
api.get('/memory', (req, res) => res.json({ memories: memories.list(req.user) }));
api.post('/memory', (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 500);
  if (!text) return res.status(400).json({ error: 'Пустой текст' });
  if (memories.count(req.user) >= 200) return res.status(400).json({ error: 'Память заполнена (200 записей)' });
  return res.json({ id: memories.add(req.user, text) });
});
api.patch('/memory/:mid', (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 500);
  if (!text) return res.status(400).json({ error: 'Пустой текст' });
  return res.json({ ok: memories.update(req.user, Number(req.params.mid), text) });
});
api.delete('/memory/:mid', (req, res) => res.json({ ok: memories.delete(req.user, Number(req.params.mid)) }));

api.use((req, res) => res.status(404).json({ error: 'Не найдено' }));

app.use('/api', api);
app.use((req, res) => res.status(404).type('text/plain').send('Not found'));

// Единый обработчик ошибок: без стектрейсов наружу.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  let message = status >= 500 ? 'Внутренняя ошибка сервера' : err.message;
  if (status >= 500) console.error('[error]', err);
  if (err.type === 'entity.too.large') message = 'Слишком большой запрос';
  if (err.type === 'entity.parse.failed') message = 'Некорректный JSON';
  if (!res.headersSent) res.status(status).json({ error: message });
  else res.end();
});

// ---------- Запуск ----------
const server = app.listen(config.port, config.host, async () => {
  console.log(`[agent-chat] http://${config.host}:${config.port}  (данные: ${config.dataDir})`);
  if (!(await sandbox.dockerAvailable())) console.warn('[agent-chat] Docker недоступен: режим агента работать не будет.');
  else {
    sandbox.removeOrphans(new Set(conversations.allIds())).catch(() => {});
    sandbox.ensureImage((m) => console.log(`[sandbox] ${m}`)).catch((e) => console.error('[sandbox] образ:', e.message));
  }
  if (telegram.enabled()) telegram.start().catch((e) => console.error('[telegram] бот не запустился:', String(e.message).slice(0, 120)));
  else if (config.telegram.tokenRaw) console.error('[telegram] бот не запустился: TELEGRAM_BOT_TOKEN не похож на токен бота (вида 123456789:AA...)');
  startLocator();
});
server.requestTimeout = 0; // SSE и большие загрузки
server.headersTimeout = 60000;

const timers = [
  setInterval(() => sandbox.stopIdle().catch(() => {}), 60 * 1000),
  setInterval(() => sessions.purgeExpired(), 60 * 60 * 1000),
  setInterval(() => sandbox.enforceDiskLimits().catch(() => {}), 20 * 1000),
];
timers.forEach((t) => t.unref());

let shuttingDown = false;
async function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[agent-chat] ${sig}: сохраняю состояние и выключаюсь…`);
  telegram.stop();
  stopLocator();
  stopAllRuns();
  server.close();
  for (let i = 0; i < 40 && anyRunActive(); i++) await new Promise((r) => setTimeout(r, 250));
  await new Promise((r) => setTimeout(r, 1500)); // бот успевает дописать последние ответы
  await sandbox.stopAll().catch(() => {});
  closeDb();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Тихий перезапуск (SIGUSR2): бот перестаёт брать новые сообщения (они ждут в Telegram
// и достанутся следующему запуску), текущие задачи доделываются, затем обычное выключение.
// Ждём не дольше DRAIN_MAX_SEC; что не успело — сохраняется как прерванное.
let draining = false;
process.on('SIGUSR2', async () => {
  if (draining || shuttingDown) return;
  draining = true;
  const max = Math.min(1800, Math.max(0, Number(process.env.DRAIN_MAX_SEC) || 300)) * 1000;
  console.log('[agent-chat] тихий перезапуск: доделываю текущие задачи');
  telegram.pausePolling();
  const t0 = Date.now();
  while (anyRunActive() && Date.now() - t0 < max) await new Promise((r) => setTimeout(r, 1000));
  shutdown('SIGUSR2');
});
process.on('SIGINT', () => shutdown('SIGINT'));
