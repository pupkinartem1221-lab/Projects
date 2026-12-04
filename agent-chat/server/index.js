import express from 'express';
import path from 'node:path';
import { config, validateConfig } from './config.js';
import { conversations, messages, memories, settings as globalSettings, sessions, isId, closeDb } from './store.js';
import * as sandbox from './sandbox.js';
import { listModels } from './munito.js';
import {
  DEFAULT_SETTINGS, sanitizeSettings, startRun, stopRun, stopAllRuns, subscribe, activeRun, anyRunActive,
} from './agent.js';
import {
  securityHeaders, sameOrigin, hostGuard, isAuthenticated, passwordMatches, setSessionCookie, clearSessionCookie,
  loginBlockedFor, recordLoginFailure, recordLoginSuccess, parseCookies, COOKIE,
} from './security.js';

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
app.get('/healthz', (req, res) => res.json({ ok: true }));

// ---------- API ----------
const api = express.Router();
api.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
api.use(sameOrigin);
api.use(express.json({ limit: '40mb' }));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

api.get('/me', (req, res) => {
  res.json({
    authenticated: isAuthenticated(req),
    authRequired: !!config.password,
    runMode: config.runMode,
    shutdownAt: config.shutdownAt || null,
  });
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
  setSessionCookie(req, res, sessions.create(req.headers['user-agent']));
  return res.json({ ok: true });
});

api.post('/logout', (req, res) => {
  const t = parseCookies(req.headers.cookie)[COOKIE];
  if (t) sessions.delete(t);
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

// Всё, что ниже, — только после входа.
api.use((req, res, next) => (isAuthenticated(req) ? next() : res.status(401).json({ error: 'Требуется вход' })));

api.post('/logout-all', (req, res) => {
  sessions.deleteAll();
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

const MODEL_RE = /^[A-Za-z0-9._\-/@:]{1,120}$/;
const MODES = new Set(['agent', 'chat']);

function defaults() {
  const d = globalSettings.get('defaults', {}) || {};
  return {
    mode: MODES.has(d.mode) ? d.mode : 'agent',
    model: typeof d.model === 'string' && MODEL_RE.test(d.model) ? d.model : config.defaultModel,
    settings: sanitizeSettings(d.settings || {}),
  };
}

api.get('/settings', (req, res) => res.json({ defaults: defaults(), base: DEFAULT_SETTINGS }));
api.put('/settings', (req, res) => {
  const b = req.body || {};
  const d = defaults();
  const next = {
    mode: MODES.has(b.mode) ? b.mode : d.mode,
    model: typeof b.model === 'string' && MODEL_RE.test(b.model) ? b.model : d.model,
    settings: sanitizeSettings(b.settings || {}, d.settings),
  };
  globalSettings.set('defaults', next);
  res.json({ defaults: next });
});

// ----- Чаты -----
const conv = (req, res) => {
  const id = req.params.id;
  const c = isId(id) ? conversations.get(id) : null;
  if (!c) { res.status(404).json({ error: 'Чат не найден' }); return null; }
  return c;
};

api.get('/conversations', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
  const list = q ? conversations.search(q) : conversations.list();
  res.json({ conversations: list.map((c) => ({ ...c, settings: undefined, running: !!activeRun(c.id) })) });
});

api.post('/conversations', (req, res) => {
  const d = defaults();
  const b = req.body || {};
  const c = conversations.create({
    mode: MODES.has(b.mode) ? b.mode : d.mode,
    model: typeof b.model === 'string' && MODEL_RE.test(b.model) ? b.model : d.model,
    settings: sanitizeSettings(b.settings || {}, d.settings),
  });
  res.json({ conversation: c });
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

const IMG_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

function buildUserContent(b) {
  const text = typeof b.content === 'string' ? b.content.slice(0, 300000) : '';
  const images = Array.isArray(b.images) ? b.images.slice(0, 8) : [];
  for (const im of images) {
    if (typeof im !== 'string' || im.length > 8 * 1024 * 1024 || !IMG_RE.test(im)) {
      throw Object.assign(new Error('Некорректное изображение (PNG/JPEG/WebP/GIF до 6 МБ)'), { status: 400 });
    }
  }
  if (!text.trim() && !images.length) throw Object.assign(new Error('Пустое сообщение'), { status: 400 });
  if (!images.length) return text;
  return [{ type: 'text', text: text || 'Посмотри на изображение.' }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))];
}

function startAndRespond(res, convId) {
  const run = startRun(convId);
  res.json({ ok: true, runId: run.id });
}

api.post('/conversations/:id/messages', (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  if (activeRun(c.id)) return res.status(409).json({ error: 'Дождитесь окончания ответа или остановите его' });
  const content = buildUserContent(req.body || {});
  messages.add(c.id, { role: 'user', content });
  return startAndRespond(res, c.id);
});

api.post('/conversations/:id/regenerate', (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  if (activeRun(c.id)) return res.status(409).json({ error: 'Сначала остановите текущий ответ' });
  const list = messages.list(c.id);
  const lastUser = [...list].reverse().find((m) => m.role === 'user');
  if (!lastUser) return res.status(400).json({ error: 'Нечего перегенерировать' });
  const after = list.find((m) => m.id > lastUser.id);
  if (after) messages.deleteFrom(c.id, after.id);
  return startAndRespond(res, c.id);
});

api.post('/conversations/:id/edit', (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  if (activeRun(c.id)) return res.status(409).json({ error: 'Сначала остановите текущий ответ' });
  const mid = Number(req.body?.messageId);
  const m = Number.isInteger(mid) ? messages.get(c.id, mid) : null;
  if (!m || m.role !== 'user') return res.status(400).json({ error: 'Сообщение не найдено' });
  const content = buildUserContent(req.body || {});
  messages.deleteFrom(c.id, m.id);
  messages.add(c.id, { role: 'user', content });
  return startAndRespond(res, c.id);
});

api.post('/conversations/:id/continue', (req, res) => {
  const c = conv(req, res);
  if (!c) return;
  if (activeRun(c.id)) return res.status(409).json({ error: 'Ответ уже идёт' });
  messages.add(c.id, { role: 'user', content: 'Продолжай.' });
  return startAndRespond(res, c.id);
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
  const lines = [`# ${c.title}`, '', `Модель: ${c.model} · Режим: ${c.mode === 'agent' ? 'агент' : 'чат'}`, ''];
  for (const m of messages.list(c.id)) {
    if (m.meta?.error) continue;
    const text = typeof m.content === 'string' ? m.content
      : (m.content || []).map((p) => (p.type === 'text' ? p.text : '[изображение]')).join('\n');
    if (m.role === 'user') lines.push('## 👤 Пользователь', '', text, '');
    else if (m.role === 'assistant') {
      if (text) lines.push('## 🤖 Ассистент', '', text, '');
      for (const tc of m.tool_calls || []) lines.push(`> 🔧 \`${tc.function.name}\` ${tc.function.arguments.slice(0, 500)}`, '');
    } else if (m.role === 'tool') {
      lines.push('```text', String(text).slice(0, 4000), '```', '');
    }
  }
  const name = `${c.title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || 'chat'}.md`;
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="chat.md"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.send(lines.join('\n'));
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
api.get('/memory', (req, res) => res.json({ memories: memories.list() }));
api.post('/memory', (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 500);
  if (!text) return res.status(400).json({ error: 'Пустой текст' });
  if (memories.count() >= 200) return res.status(400).json({ error: 'Память заполнена (200 записей)' });
  return res.json({ id: memories.add(text) });
});
api.patch('/memory/:mid', (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 500);
  if (!text) return res.status(400).json({ error: 'Пустой текст' });
  return res.json({ ok: memories.update(Number(req.params.mid), text) });
});
api.delete('/memory/:mid', (req, res) => res.json({ ok: memories.delete(Number(req.params.mid)) }));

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
    sandbox.removeOrphans(new Set(conversations.list().map((c) => c.id))).catch(() => {});
    sandbox.ensureImage((m) => console.log(`[sandbox] ${m}`)).catch((e) => console.error('[sandbox] образ:', e.message));
  }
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
  stopAllRuns();
  server.close();
  for (let i = 0; i < 40 && anyRunActive(); i++) await new Promise((r) => setTimeout(r, 250));
  await sandbox.stopAll().catch(() => {});
  closeDb();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
