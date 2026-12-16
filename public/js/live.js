// Tiempo real: una conexión con el servidor por la que llegan al momento los mensajes del chat y los avisos.
// Emite en `window` los eventos «erp:chat» y «erp:notif» (con los datos en e.detail).
// Si la conexión no funciona, state.live queda en false y las pantallas siguen sondeando como siempre.
import { state } from './core.js';

let es = null, retry = null;
export function startLive() {
  if (es || typeof EventSource === 'undefined') return;
  clearTimeout(retry);
  es = new EventSource('/api/live');
  es.addEventListener('hello', () => { state.live = true; window.dispatchEvent(new CustomEvent('erp:live', { detail: true })); });
  // el servidor ha cerrado esta sesión (inactividad, administrador…): a la pantalla de acceso al momento
  es.addEventListener('logout', (e) => {
    let d = {}; try { d = JSON.parse(e.data || '{}'); } catch { d = {}; }
    stopLive();
    window.dispatchEvent(new CustomEvent('erp:session-ended', { detail: { reason: d.reason || 'admin' } }));
  });
  for (const ev of ['chat', 'notif']) {
    es.addEventListener(ev, (e) => {
      let d = {}; try { d = JSON.parse(e.data || '{}'); } catch { d = {}; }
      window.dispatchEvent(new CustomEvent(`erp:${ev}`, { detail: d }));
    });
  }
  es.onerror = () => {
    state.live = false;
    // cerrada del todo (sesión caducada, proxy que no la deja pasar…): se vuelve a probar dentro de un rato
    if (es && es.readyState === EventSource.CLOSED) { es = null; retry = setTimeout(() => { if (state.me) startLive(); }, 60e3); }
  };
}
export function stopLive() { clearTimeout(retry); if (es) { es.close(); es = null; } state.live = false; }

/** Notificación del sistema (si la página está en segundo plano y se dio permiso). */
export function systemNotice(title, body, url) {
  try {
    if (!document.hidden || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const opts = { body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: url || title, data: { url } };
    if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.ready.then((r) => r.showNotification(title, opts)).catch(() => {});
    else { const n = new Notification(title, opts); n.onclick = () => { window.focus(); if (url) location.href = url; n.close(); }; }
  } catch { /* sin notificaciones */ }
}
