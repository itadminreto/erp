// Service worker: hace la aplicación instalable y permite abrirla sin conexión (se ve la última versión guardada).
// Siempre se pide primero a la red (así nunca se queda una versión vieja); la copia guardada solo se usa sin conexión.
// Datos (/api): solo si la página lo pide (cabecera X-Offline-Cache, «Permitir trabajar sin conexión» en Ajustes),
// se guarda una copia de cada consulta en «erp-datos» y se usa únicamente cuando no hay red. La página la borra al
// cerrar sesión.
const CACHE = 'erp-' + '__VERSION__';
const DATA = 'erp-datos';
const DATA_MAX = 600;
// nunca se guardan: tiempo real, archivos, descargas, administración, sincronización…
const NO_DATA = /^\/api\/(live|sync|migration|admin|login|logout|me\/totp|.*\/(files|download|export|pdf|password)\b)/;
const FILES = '__FILES__'; // el servidor pone aquí la lista de ficheros de la interfaz
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(Array.isArray(FILES) ? FILES : ['/']).catch(() => {})));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== DATA).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin && url.pathname.startsWith('/api/') && req.headers.get('X-Offline-Cache') === '1' && !NO_DATA.test(url.pathname)) {
    e.respondWith(apiFetch(req, url));
    return;
  }
  if (url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/qr/') || url.pathname.startsWith('/s/')) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && (req.mode === 'navigate' || /^\/(js|css|vendor|icons)\//.test(url.pathname) || url.pathname === '/manifest.webmanifest')) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req.mode === 'navigate' ? '/' : req, copy)).catch(() => {});
      }
      return res;
    } catch (err) {
      const hit = await caches.match(req.mode === 'navigate' ? '/' : req);
      if (hit) return hit;
      throw err;
    }
  })());
});
// la copia de cada consulta va por empresa (la cabecera X-Company-Id cambia la respuesta)
const dataKey = (req, url) => `${url.pathname}${url.search}${url.search ? '&' : '?'}__co=${req.headers.get('X-Company-Id') || ''}`;
async function apiFetch(req, url) {
  const key = new Request(location.origin + dataKey(req, url));
  try {
    const res = await fetch(req);
    if (res.ok && (res.headers.get('Content-Type') || '').includes('application/json')) {
      const body = await res.clone().arrayBuffer();
      const headers = new Headers(res.headers); headers.set('X-Cached-At', new Date().toISOString());
      caches.open(DATA).then(async (c) => {
        await c.put(key, new Response(body, { status: 200, headers }));
        const ks = await c.keys();
        if (ks.length > DATA_MAX) for (const k of ks.slice(0, ks.length - DATA_MAX)) await c.delete(k);
      }).catch(() => {});
    }
    return res;
  } catch (err) {
    const hit = await caches.open(DATA).then((c) => c.match(key)).catch(() => null);
    if (hit) return hit;
    return new Response(JSON.stringify({ error: 'Sin conexión: esto no se ha abierto antes en este dispositivo' }), { status: 504, headers: { 'Content-Type': 'application/json', 'X-Offline': '1' } });
  }
}
// la página pide borrar la copia de los datos (al cerrar sesión o cambiar de usuario)
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'clear-data') e.waitUntil(caches.delete(DATA));
});
// Notificaciones (las manda la propia página cuando llega un mensaje o un aviso y está en segundo plano)
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    const c = cs.find((x) => new URL(x.url).origin === location.origin);
    if (c) { c.focus(); return c.navigate ? c.navigate(target) : null; }
    return self.clients.openWindow(target);
  }));
});
