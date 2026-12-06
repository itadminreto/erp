// Service worker: hace la aplicación instalable y permite abrirla sin conexión (se ve la última versión guardada).
// Siempre se pide primero a la red (así nunca se queda una versión vieja); la copia guardada solo se usa sin conexión.
// Los datos (/api) no pasan por aquí: la copia para trabajar sin conexión la guarda la propia página (IndexedDB),
// así funciona también cuando el ERP va por http (donde el navegador no permite service worker).
const CACHE = 'erp-' + '__VERSION__';
const FILES = '__FILES__'; // el servidor pone aquí la lista de ficheros de la interfaz
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(Array.isArray(FILES) ? FILES : ['/']).catch(() => {})));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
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
