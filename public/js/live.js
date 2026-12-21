// Tiempo real: una conexión con el servidor por la que llegan al momento los mensajes del chat y los avisos.
// Emite en `window` los eventos «erp:chat» y «erp:notif» (con los datos en e.detail).
// Si la conexión no funciona, state.live queda en false y las pantallas siguen sondeando como siempre.
import { state, h, modal, toast } from './core.js';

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

// ---------- avisos en el escritorio: los activa o desactiva cada usuario en cada ordenador (menú de la cuenta)
const KINDS = { chat: '💬 Mensajes del chat (Comunicaciones)', notif: '🔔 Avisos de la campana (multas, vencimientos, asignaciones…)' };
const prefKey = () => `deskNotify:${(state.me && state.me.id) || 0}`;
/** Qué avisos quiere este usuario en este navegador: { chat, notif } (por defecto, todos). */
export function noticePrefs() {
  try { const v = JSON.parse(localStorage.getItem(prefKey()) || 'null'); if (v && typeof v === 'object') return { chat: v.chat !== false, notif: v.notif !== false }; } catch { /* sin almacenamiento */ }
  return { chat: true, notif: true };
}
function saveNoticePrefs(p) { try { localStorage.setItem(prefKey(), JSON.stringify(p)); } catch { /* sin almacenamiento */ } }
/** Estado para el menú: 'unsupported' (http o navegador sin avisos), 'ask', 'on', 'off' o 'blocked'. */
export function noticeState() {
  if (typeof Notification === 'undefined' || !window.isSecureContext) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission === 'default') return 'ask';
  const p = noticePrefs(); return p.chat || p.notif ? 'on' : 'off';
}
export const noticeLabel = () => ({ ask: '🔔 Avisos en el escritorio: activar', on: '🔔 Avisos en el escritorio: activados', off: '🔕 Avisos en el escritorio: desactivados', blocked: '🔕 Avisos en el escritorio: bloqueados' }[noticeState()] || null);
/** Ventana para activar o desactivar los avisos en el escritorio. */
export function noticeSettings(onChange = () => {}) {
  const body = h('div.stack'); let m;
  const paint = () => {
    const st = noticeState(); const p = noticePrefs();
    const boxes = Object.entries(KINDS).map(([k, label]) => h('label.check', h('input', { type: 'checkbox', checked: st === 'on' || st === 'off' ? p[k] : true, disabled: st !== 'on' && st !== 'off',
      onchange: (e) => { saveNoticePrefs({ ...noticePrefs(), [k]: e.target.checked }); paint(); onChange(); } }), ` ${label}`));
    const test = () => { if (!systemNotice('🔔 Prueba del ERP', 'Así te llegarán los avisos', '/#/avisos', null, true)) toast('No se ha podido enseñar el aviso: mira si Windows está en «No molestar»', 'error'); };
    body.replaceChildren(...[
      h('p', 'Si los activas, te sale un aviso del sistema (abajo a la derecha en Windows) cuando llega algo y tienes el ERP en segundo plano: en otra pestaña, minimizado o con otro programa delante. Vale para este navegador de este ordenador.'),
      st === 'unsupported' ? h('p.warn', 'Este navegador no puede: hace falta entrar al ERP por https con Chrome, Edge o Firefox.') : null,
      st === 'blocked' ? h('div.stack', h('p.warn', 'Están bloqueados en este navegador. Para permitirlos: pulsa el candado 🔒 a la izquierda de la dirección › Notificaciones › Permitir, y vuelve a cargar la página.')) : null,
      st === 'ask' ? h('button.btn.primary', { onclick: async () => {
        const r = await Notification.requestPermission().catch(() => 'denied');
        if (r === 'granted') { saveNoticePrefs({ chat: true, notif: true }); toast('Avisos en el escritorio activados', 'ok'); }
        else toast('No se han activado: el navegador no ha dado permiso', 'error');
        paint(); onChange();
      } }, '🔔 Activar los avisos') : null,
      st === 'on' || st === 'off' ? h('div.stack', h('strong', 'Avisarme de:'), ...boxes,
        h('div.row', h('button.btn', { onclick: () => { saveNoticePrefs(st === 'on' ? { chat: false, notif: false } : { chat: true, notif: true }); paint(); onChange(); } }, st === 'on' ? '🔕 Desactivar todos' : '🔔 Activar todos'),
          h('button.btn.ghost', { disabled: st !== 'on', onclick: test }, 'Probar'))) : null,
      h('p.muted.small', 'Dentro del ERP los avisos se siguen viendo igual (campana y Comunicaciones). Los avisos del escritorio solo llegan mientras el ERP está abierto en alguna pestaña.')].filter(Boolean));
  };
  paint();
  m = modal({ title: '🔔 Avisos en el escritorio', size: 'sm', content: body, footer: [h('div.spacer'), h('button.btn.primary', { onclick: () => m.close() }, 'Hecho')] });
}

/** Notificación del sistema (si la página está en segundo plano, se dio permiso y el usuario la quiere de ese tipo). */
export function systemNotice(title, body, url, kind = null, force = false) {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
    if (!force && (!document.hidden || (kind && !noticePrefs()[kind]))) return false;
    const opts = { body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: url || title, data: { url } };
    if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.ready.then((r) => r.showNotification(title, opts)).catch(() => {});
    else { const n = new Notification(title, opts); n.onclick = () => { window.focus(); if (url) location.href = url; n.close(); }; }
    return true;
  } catch { return false; }
}
