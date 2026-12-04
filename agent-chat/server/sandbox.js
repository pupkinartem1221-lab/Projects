import Docker from 'dockerode';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PassThrough } from 'node:stream';
import tar from 'tar-stream';
import { config } from './config.js';
import { isId } from './store.js';

const docker = new Docker();
const S = config.sandbox;
const LABEL = 'agentchat.sandbox';
// Идентификатор экземпляра: несколько чатов на одном Docker не трогают чужие контейнеры.
export const INSTANCE = crypto.createHash('sha256').update(config.dataDir).digest('hex').slice(0, 10);
const INSTANCE_LABEL = `agentchat.instance=${INSTANCE}`;

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const lastUsed = new Map(); // convId -> ms
const busy = new Map(); // convId -> число выполняющихся команд
const locks = new Map(); // convId -> Promise (последовательное создание контейнера)

export const MODEL_OUTPUT_LIMIT = 16000;
const UI_OUTPUT_LIMIT = 400 * 1024;

function nameFor(convId) {
  if (!isId(convId)) throw new UserError('bad conversation id');
  return `agentchat-${INSTANCE}-${convId}`;
}

// ---------- Образ и сеть ----------
let imageReady = null;
export function ensureImage(onProgress) {
  if (!imageReady) {
    imageReady = (async () => {
      try {
        await docker.getImage(S.image).inspect();
        return;
      } catch { /* нет образа — собираем */ }
      onProgress?.('Собираю образ песочницы (один раз, несколько минут)…');
      const stream = await docker.buildImage({ context: S.buildContext, src: ['Dockerfile'] }, { t: S.image, rm: true });
      await new Promise((resolve, reject) => {
        docker.modem.followProgress(stream, (err, res) => {
          if (err) return reject(err);
          const e = res?.find((r) => r.error);
          return e ? reject(new Error(e.error)) : resolve();
        }, (ev) => { if (ev.stream && /^Step /.test(ev.stream)) onProgress?.(ev.stream.trim()); });
      });
    })().catch((e) => { imageReady = null; throw e; });
  }
  return imageReady;
}

let networkReady = null;
function ensureNetwork() {
  if (S.network === 'none') return Promise.resolve();
  if (!networkReady) {
    networkReady = (async () => {
      const nets = await docker.listNetworks({ filters: { name: [S.network] } });
      if (nets.some((n) => n.Name === S.network)) return;
      await docker.createNetwork({
        Name: S.network,
        Driver: 'bridge',
        Labels: { [LABEL]: '1' },
        // Контейнеры разных чатов не видят друг друга.
        Options: { 'com.docker.network.bridge.enable_icc': 'false' },
      });
    })().catch((e) => { networkReady = null; throw e; });
  }
  return networkReady;
}

export function workspaceHostDir(convId) {
  nameFor(convId);
  return path.join(config.workspacesDir, convId);
}

// ---------- Жизненный цикл контейнера ----------
async function createContainer(convId, withNetwork) {
  const dir = workspaceHostDir(convId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  const bindSrc = path.join(config.hostWorkspacesDir, convId);
  const memory = S.memoryMb * 1024 * 1024;
  return docker.createContainer({
    name: nameFor(convId),
    Image: S.image,
    Cmd: ['sleep', 'infinity'],
    WorkingDir: '/workspace',
    Hostname: 'sandbox',
    Labels: { [LABEL]: '1', 'agentchat.instance': INSTANCE, 'agentchat.conv': convId, 'agentchat.net': withNetwork ? '1' : '0' },
    Env: ['HOME=/root', 'LANG=C.UTF-8'],
    HostConfig: {
      Binds: [`${bindSrc}:/workspace:rw`],
      Init: true,
      Memory: memory,
      MemorySwap: memory,
      NanoCpus: Math.round(S.cpus * 1e9),
      PidsLimit: S.pids,
      Ulimits: [{ Name: 'nofile', Soft: 4096, Hard: 8192 }],
      CapDrop: ['ALL'],
      // Минимальный набор, чтобы работали apt и pip. Ни NET_ADMIN, ни SYS_ADMIN.
      CapAdd: ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID', 'SETUID', 'SETGID', 'KILL'],
      SecurityOpt: ['no-new-privileges:true'],
      NetworkMode: withNetwork && S.network !== 'none' ? S.network : 'none',
      Privileged: false,
      ReadonlyRootfs: false,
      AutoRemove: false,
      RestartPolicy: { Name: 'no' },
      LogConfig: { Type: 'none', Config: {} },
    },
  });
}

async function getRunningContainerUnlocked(convId, withNetwork, onProgress) {
  await ensureImage(onProgress);
  if (withNetwork) await ensureNetwork();
  const name = nameFor(convId);
  let c = docker.getContainer(name);
  let info;
  try { info = await c.inspect(); } catch { info = null; }
  // Контейнер в процессе удаления (например, после сработавшего сторожа диска) — дождёмся.
  for (let i = 0; info && (info.State?.Status === 'removing' || info.State?.Dead) && i < 50; i++) {
    if (i === 0) await c.remove({ force: true }).catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
    try { info = await c.inspect(); } catch { info = null; }
  }
  if (info && info.Config?.Labels?.['agentchat.net'] !== (withNetwork ? '1' : '0')) {
    // Режим сети поменялся — пересоздаём контейнер (файлы в /workspace сохраняются).
    await c.remove({ force: true }).catch(() => {});
    info = null;
  }
  if (!info) {
    onProgress?.('Запускаю песочницу…');
    c = await createContainer(convId, withNetwork);
    await c.start();
  } else if (!info.State.Running) {
    onProgress?.('Запускаю песочницу…');
    try {
      await c.start();
    } catch (e) {
      if (e.statusCode !== 409) throw e;
      // Гонка с удалением: пересоздаём.
      await c.remove({ force: true }).catch(() => {});
      for (let i = 0; i < 50; i++) {
        try { await c.inspect(); } catch { break; }
        await new Promise((r) => setTimeout(r, 200));
      }
      c = await createContainer(convId, withNetwork);
      await c.start();
    }
  }
  lastUsed.set(convId, Date.now());
  return c;
}

export function getContainer(convId, { network = true, onProgress } = {}) {
  const prev = locks.get(convId) || Promise.resolve();
  const p = prev.catch(() => {}).then(() => getRunningContainerUnlocked(convId, network, onProgress));
  locks.set(convId, p);
  p.finally(() => { if (locks.get(convId) === p) locks.delete(convId); }).catch(() => {});
  return p;
}

// ---------- Выполнение команд ----------
async function rawExec(container, cmd, { onData, signal, stdinBuffer } = {}) {
  const exec = await container.exec({
    Cmd: cmd,
    AttachStdout: true,
    AttachStderr: true,
    AttachStdin: !!stdinBuffer,
    WorkingDir: '/workspace',
    Tty: false,
  });
  const stream = await exec.start({ hijack: true, stdin: !!stdinBuffer });
  const out = new PassThrough();
  const err = new PassThrough();
  docker.modem.demuxStream(stream, out, err);
  out.on('data', (d) => onData?.(d, 'stdout'));
  err.on('data', (d) => onData?.(d, 'stderr'));
  if (stdinBuffer) stream.end(stdinBuffer);
  const onAbort = () => stream.destroy();
  signal?.addEventListener('abort', onAbort, { once: true });
  await new Promise((resolve) => {
    stream.on('end', resolve);
    stream.on('close', resolve);
    stream.on('error', resolve);
  });
  signal?.removeEventListener('abort', onAbort);
  const info = await exec.inspect().catch(() => ({ ExitCode: null }));
  return info.ExitCode;
}

/** Выполнить команду в оболочке (как в терминале). */
export async function runCommand(convId, command, { timeoutSec, network = true, onOutput, onProgress, signal } = {}) {
  const c = await getContainer(convId, { network, onProgress });
  const t = Math.min(Math.max(5, timeoutSec || S.cmdTimeoutSec), 7200);
  const execId = crypto.randomBytes(8).toString('hex');
  busy.set(convId, (busy.get(convId) || 0) + 1);
  let uiBytes = 0;
  const chunks = [];
  let total = 0;
  const started = Date.now();
  const onAbort = () => {
    // Убиваем всю группу процессов команды.
    rawExec(c, ['bash', '-c', `kill -KILL -- -$(cat /tmp/.ex/${execId} 2>/dev/null) 2>/dev/null; true`]).catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  let exitCode;
  try {
    exitCode = await rawExec(c, [
      'bash', '-c',
      'mkdir -p /tmp/.ex && echo $$ > /tmp/.ex/"$1" && exec timeout -k 5 "$2" bash -lc "$3"',
      '_', execId, String(t), command,
    ], {
      onData: (d) => {
        total += d.length;
        if (total <= 4 * 1024 * 1024) chunks.push(d);
        if (uiBytes < UI_OUTPUT_LIMIT) {
          const piece = d.subarray(0, UI_OUTPUT_LIMIT - uiBytes);
          uiBytes += piece.length;
          onOutput?.(piece.toString('utf8'));
        }
      },
    });
  } finally {
    signal?.removeEventListener('abort', onAbort);
    busy.set(convId, Math.max(0, (busy.get(convId) || 1) - 1));
    lastUsed.set(convId, Date.now());
  }
  const full = Buffer.concat(chunks).toString('utf8');
  const timedOut = exitCode === 124 || exitCode === 137 && Date.now() - started >= t * 1000;
  return { exitCode, output: full, totalBytes: total, timedOut, aborted: !!signal?.aborted, durationMs: Date.now() - started };
}

export function truncateForModel(text, limit = MODEL_OUTPUT_LIMIT) {
  if (text.length <= limit) return text;
  const head = Math.floor(limit * 0.35);
  const tail = limit - head;
  return `${text.slice(0, head)}\n\n… [пропущено ${text.length - limit} символов] …\n\n${text.slice(-tail)}`;
}

/** Выполнить программу без оболочки (аргументы не интерпретируются). */
async function execArgv(convId, argv, { network, stdinBuffer, maxBytes = 50 * 1024 * 1024 } = {}) {
  const c = await getContainer(convId, { network });
  const bufs = [];
  const errs = [];
  let size = 0;
  let overflow = false;
  const code = await rawExec(c, argv, {
    stdinBuffer,
    onData: (d, kind) => {
      if (kind === 'stderr') { if (errs.length < 50) errs.push(d); return; }
      size += d.length;
      if (size > maxBytes) { overflow = true; return; }
      bufs.push(d);
    },
  });
  lastUsed.set(convId, Date.now());
  return { code, stdout: Buffer.concat(bufs), stderr: Buffer.concat(errs).toString('utf8'), overflow };
}

// ---------- Файлы ----------
// Все операции с файлами идут ВНУТРИ контейнера, поэтому символические ссылки
// не могут вывести за пределы песочницы на хост.
export function resolveContainerPath(p, { restrictToWorkspace = false } = {}) {
  if (typeof p !== 'string' || p.length > 4096 || p.includes('\0')) throw new UserError('Некорректный путь');
  const abs = path.posix.resolve('/workspace', p || '.');
  if (restrictToWorkspace && abs !== '/workspace' && !abs.startsWith('/workspace/')) {
    throw new UserError('Путь должен быть внутри /workspace');
  }
  return abs;
}

export async function listFiles(convId, dir = '/workspace', { depth = 1, network } = {}) {
  const abs = resolveContainerPath(dir, { restrictToWorkspace: true });
  const r = await execArgv(convId, [
    'find', abs, '-mindepth', '1', '-maxdepth', String(Math.min(Math.max(depth, 1), 6)),
    '(', '-name', '.git', '-o', '-name', 'node_modules', '-o', '-name', '__pycache__', '-o', '-name', '.venv', ')', '-prune', '-o',
    '-printf', '%y\\t%s\\t%T@\\t%p\\n',
  ], { network, maxBytes: 4 * 1024 * 1024 });
  const items = [];
  for (const line of r.stdout.toString('utf8').split('\n')) {
    if (!line) continue;
    const [type, size, mtime, ...rest] = line.split('\t');
    const p = rest.join('\t');
    if (!p) continue;
    items.push({
      path: p,
      name: path.posix.basename(p),
      type: type === 'd' ? 'dir' : type === 'l' ? 'link' : 'file',
      size: Number(size) || 0,
      mtime: Math.round(Number(mtime) * 1000) || 0,
    });
    if (items.length >= 5000) break;
  }
  items.sort((a, b) => (a.type === 'dir') === (b.type === 'dir') ? a.path.localeCompare(b.path) : a.type === 'dir' ? -1 : 1);
  return { dir: abs, items, truncated: items.length >= 5000 };
}

export async function readFileBytes(convId, p, { maxBytes = 10 * 1024 * 1024, restrictToWorkspace = false, network } = {}) {
  const abs = resolveContainerPath(p, { restrictToWorkspace });
  const r = await execArgv(convId, ['head', '-c', String(maxBytes + 1), '--', abs], { network, maxBytes: maxBytes + 1 });
  if (r.code !== 0) throw new UserError(r.stderr.trim() || `Не удалось прочитать ${abs}`, 404);
  const truncated = r.stdout.length > maxBytes;
  return { path: abs, data: truncated ? r.stdout.subarray(0, maxBytes) : r.stdout, truncated };
}

export async function writeFileBytes(convId, p, data, { restrictToWorkspace = false, network } = {}) {
  const abs = resolveContainerPath(p, { restrictToWorkspace });
  if (abs === '/workspace' || abs.endsWith('/')) throw new UserError('Нужен путь к файлу');
  const dir = path.posix.dirname(abs);
  const mk = await execArgv(convId, ['mkdir', '-p', '--', dir], { network });
  if (mk.code !== 0) throw new UserError(mk.stderr.trim() || 'Не удалось создать папку');
  // Пишем через stdin программы в контейнере: путь не интерпретируется оболочкой.
  const w = await execArgv(convId, ['bash', '-c', 'cat > "$1"', '_', abs], { network, stdinBuffer: data });
  if (w.code !== 0) {
    // запасной путь: tar-архив
    const pack = tar.pack();
    pack.entry({ name: path.posix.basename(abs), mode: 0o644 }, data);
    pack.finalize();
    const c = await getContainer(convId, { network });
    await c.putArchive(pack, { path: dir });
  }
  return abs;
}

export async function deletePath(convId, p, { network } = {}) {
  const abs = resolveContainerPath(p, { restrictToWorkspace: true });
  if (abs === '/workspace') throw new UserError('Нельзя удалить корень рабочей папки');
  const r = await execArgv(convId, ['rm', '-rf', '--', abs], { network });
  if (r.code !== 0) throw new UserError(r.stderr.trim() || 'Не удалось удалить');
}

export async function makeDir(convId, p, { network } = {}) {
  const abs = resolveContainerPath(p, { restrictToWorkspace: true });
  const r = await execArgv(convId, ['mkdir', '-p', '--', abs], { network });
  if (r.code !== 0) throw new UserError(r.stderr.trim() || 'Не удалось создать папку');
  return abs;
}

/** Поток tar.gz всей рабочей папки или подпапки. */
export async function archiveStream(convId, p = '/workspace', { network } = {}) {
  const abs = resolveContainerPath(p, { restrictToWorkspace: true });
  const c = await getContainer(convId, { network });
  const exec = await c.exec({
    Cmd: ['tar', '-czf', '-', '-C', path.posix.dirname(abs), '--', path.posix.basename(abs)],
    AttachStdout: true, AttachStderr: true, Tty: false, WorkingDir: '/workspace',
  });
  const stream = await exec.start({ hijack: true, stdin: false });
  const out = new PassThrough();
  docker.modem.demuxStream(stream, out, new PassThrough());
  stream.on('end', () => out.end());
  stream.on('error', (e) => out.destroy(e));
  return out;
}

export async function workspaceSizeMb(convId, { network } = {}) {
  const r = await execArgv(convId, ['du', '-sm', '/workspace'], { network });
  return Number.parseInt(r.stdout.toString(), 10) || 0;
}

// ---------- Удаление и уборка ----------
export async function destroySandbox(convId) {
  const name = nameFor(convId);
  const dir = workspaceHostDir(convId);
  try {
    if (fs.existsSync(dir)) {
      // Файлы созданы root-ом внутри контейнера: удаляем их оттуда же.
      const c = await getContainer(convId, { network: false });
      await rawExec(c, ['bash', '-c', 'find /workspace -mindepth 1 -delete 2>/dev/null; rm -rf /workspace/* /workspace/.[!.]* 2>/dev/null; true']);
    }
  } catch { /* ignore */ }
  await docker.getContainer(name).remove({ force: true }).catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true });
  lastUsed.delete(convId);
}

export async function stopIdle() {
  const list = await docker.listContainers({ filters: { label: [INSTANCE_LABEL] } }).catch(() => []);
  for (const info of list) {
    const conv = info.Labels?.['agentchat.conv'];
    if (!conv) continue;
    if ((busy.get(conv) || 0) > 0) continue;
    const last = lastUsed.get(conv) || 0;
    if (Date.now() - last > S.idleMinutes * 60 * 1000) {
      await docker.getContainer(info.Id).stop({ t: 3 }).catch(() => {});
    }
  }
}

// ---------- Сторож ресурсов диска ----------
// Docker не умеет ограничивать размер слоя контейнера на обычной ext4, поэтому
// пока выполняются команды, проверяем размеры и останавливаем «распухшую» песочницу.
const violations = new Map(); // convId -> сообщение
const ROOTFS_LIMIT = Number(process.env.SANDBOX_MAX_ROOTFS_MB || 8192) * 1024 * 1024;

export async function enforceDiskLimits() {
  const active = [...busy.entries()].filter(([, n]) => n > 0).map(([id]) => id);
  if (!active.length) return;
  const list = await docker.listContainers({ size: true, filters: { label: [INSTANCE_LABEL] } }).catch(() => []);
  for (const info of list) {
    const conv = info.Labels?.['agentchat.conv'];
    if (!conv || !active.includes(conv)) continue;
    if ((info.SizeRw || 0) > ROOTFS_LIMIT) {
      // Мусор вне /workspace: пересоздаём контейнер с чистой системой (файлы /workspace сохранятся).
      const reason = `система песочницы заняла ${Math.round(info.SizeRw / 1048576)} МБ (лимит ${ROOTFS_LIMIT / 1048576} МБ); `
        + 'песочница пересоздана, файлы вне /workspace и установленные пакеты сброшены';
      violations.set(conv, reason);
      console.warn(`[sandbox] ${conv}: ${reason}`);
      await docker.getContainer(info.Id).remove({ force: true }).catch(() => {});
      continue;
    }
    const mb = await workspaceSizeMb(conv).catch(() => 0);
    if (mb > S.maxWorkspaceMb * 1.25) {
      const reason = `/workspace занял ${mb} МБ (лимит ${S.maxWorkspaceMb} МБ); команда остановлена`;
      violations.set(conv, reason);
      console.warn(`[sandbox] ${conv}: ${reason}`);
      await docker.getContainer(info.Id).kill().catch(() => {});
    }
  }
}

export function takeViolation(convId) {
  const v = violations.get(convId);
  violations.delete(convId);
  return v;
}

export async function stopAll() {
  const list = await docker.listContainers({ filters: { label: [INSTANCE_LABEL] } }).catch(() => []);
  await Promise.all(list.map((i) => docker.getContainer(i.Id).stop({ t: 3 }).catch(() => {})));
}

/** Удалить контейнеры чатов, которых больше нет в базе. */
export async function removeOrphans(existingIds) {
  const list = await docker.listContainers({ all: true, filters: { label: [INSTANCE_LABEL] } }).catch(() => []);
  for (const info of list) {
    const conv = info.Labels?.['agentchat.conv'];
    if (conv && !existingIds.has(conv)) await docker.getContainer(info.Id).remove({ force: true }).catch(() => {});
  }
}

export async function dockerAvailable() {
  try { await docker.ping(); return true; } catch { return false; }
}
