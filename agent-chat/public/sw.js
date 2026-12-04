// Service worker: если адрес сервера «умер» (туннель закрыт после перезапуска),
// вместо ошибки показываем экран переподключения, который найдёт новый адрес.
// Остальные запросы идут в сеть как обычно — устаревших файлов из кэша не бывает.
const CACHE = 'ac-relocate-v1';
const FILES = ['/static/relocate.html', '/static/relocate.js', '/static/relocate.css', '/static/favicon.svg'];
// Ответы Cloudflare и прокси, когда за туннелем никого нет.
const DEAD = new Set([502, 503, 504, 521, 522, 523, 530]);

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

const fallback = () => caches.match('/static/relocate.html');

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((r) => {
      // Свой 503 сервер отдаёт в JSON; HTML-страница ошибки — значит, отвечает не наш сервер.
      if (DEAD.has(r.status) && !(r.headers.get('content-type') || '').includes('json')) return fallback().then((f) => f || r);
      return r;
    }).catch(() => fallback().then((f) => f || Response.error())));
    return;
  }
  if (FILES.includes(url.pathname)) e.respondWith(fetch(req).catch(() => caches.match(url.pathname)));
});
