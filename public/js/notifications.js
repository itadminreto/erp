// Avisos (campana): avisos automáticos de las apps (p. ej. «Multa: vehículo 1234 ABC») y traspasos por aceptar.
import { api, h, clear, toast, toastErr, fmtDateTime, announce } from './core.js';
import { row as transferRow } from './transfers.js';

/** Abre el registro del aviso (y lo marca como leído). */
async function openNotif(n) {
  if (!n.read_at) await api(`/notifications/${n.id}/read`, { method: 'POST' }).catch(() => {});
  if (n.link_app && n.link_record) {
    try { sessionStorage.setItem('openRec', JSON.stringify({ app: n.link_app, id: n.link_record })); } catch { /* nada */ }
    location.hash = '#/app/' + n.link_app;
  }
}
const KIND_ICON = { rule: '🔔', transfer: '⇄' };
function notifRow(n, after) {
  return h('div.notif-row', { class: n.read_at ? '' : 'unread' },
    h('span.ico', { 'aria-hidden': 'true' }, n.app_icon || KIND_ICON[n.kind] || '🔔'),
    h('div',
      h('a', { href: '#/app/' + (n.link_app || ''), onclick: (e) => { e.preventDefault(); openNotif(n); } }, h('strong', n.title), n.read_at ? null : h('span.sr-only', ' (sin leer)')),
      n.body ? h('div.small', n.body) : null,
      h('div.who', fmtDateTime(n.created_at), n.app_name ? ` · ${n.app_name}` : '')),
    n.read_at ? h('span') : h('button.btn.sm.ghost', { title: 'Marcar como leído', 'aria-label': `Marcar como leído: ${n.title}`, onclick: async () => {
      await api(`/notifications/${n.id}/read`, { method: 'POST' }).catch(toastErr); after && after();
    } }, '✓'));
}

/** Tarjeta de inicio: avisos sin leer y traspasos por aceptar. */
export function avisosHomeCard(notif, transfers, after) {
  const unread = notif ? notif.items.filter((n) => !n.read_at) : [];
  const incoming = transfers ? transfers.incoming : [];
  if (!unread.length && !incoming.length) return null;
  return h('section.card.card-pad.inbox-card', { 'aria-labelledby': 'av-home' },
    h('div.row', h('h2', { id: 'av-home', style: { flex: 1 } }, `🔔 Avisos${unread.length + incoming.length ? ` (${unread.length + incoming.length})` : ''}`), h('a.btn.sm', { href: '#/avisos' }, 'Ver todos')),
    incoming.slice(0, 5).map((t) => transferRow(t, 'in', after)),
    unread.slice(0, 5).map((n) => notifRow(n, after)));
}

/** Página «Avisos». */
export async function renderAvisos(root, after) {
  const [notif, transfers] = await Promise.all([api('/notifications?limit=100'), api('/apps/_transfers/pending').catch(() => ({ incoming: [], outgoing: [] }))]);
  const refresh = async () => { await renderAvisos(root, after); after && after(); };
  clear(root,
    h('div.page-head', h('div.title', h('div', h('h1', '🔔 Avisos'), h('div.muted.small', 'Avisos automáticos de las aplicaciones y traspasos entre centros.'))),
      notif.unread ? h('button.btn', { onclick: async () => { await api('/notifications/read-all', { method: 'POST' }).catch(toastErr); announce('Todos marcados como leídos'); refresh(); } }, '✓ Marcar todo como leído') : null),
    transfers.incoming.length ? h('section.card.card-pad', { style: { marginBottom: '14px' }, 'aria-labelledby': 'av-tr' },
      h('h2', { id: 'av-tr' }, `⇄ Traspasos por aceptar (${transfers.incoming.length})`),
      h('p.muted.small', 'Te los envían otros centros. Al aceptarlos pasan a tu centro.'),
      transfers.incoming.map((t) => transferRow(t, 'in', refresh))) : null,
    h('section.card.card-pad', { 'aria-labelledby': 'av-list' },
      h('h2', { id: 'av-list' }, `Avisos${notif.unread ? ` · ${notif.unread} sin leer` : ''}`),
      notif.items.length ? notif.items.map((n) => notifRow(n, refresh)) : h('p.muted', 'No tienes avisos.')),
    transfers.outgoing.length ? h('section.card.card-pad', { style: { marginTop: '14px' }, 'aria-labelledby': 'av-out' },
      h('h2', { id: 'av-out' }, `⇄ Traspasos enviados, esperando respuesta (${transfers.outgoing.length})`),
      transfers.outgoing.map((t) => transferRow(t, 'out', refresh))) : null);
}

/** Comprueba cada minuto si hay avisos nuevos: actualiza el contador del menú y avisa con un mensaje. */
let pollTimer = null, lastSeen = null;
export function startNotifPolling(onChange) {
  clearInterval(pollTimer);
  const tick = async () => {
    if (document.hidden) return;
    try {
      const r = await api('/notifications/count');
      if (lastSeen !== null && r.last > lastSeen) {
        const n = await api('/notifications?limit=1');
        if (n.items[0] && !n.items[0].read_at) toast(`🔔 ${n.items[0].title}`, 'ok');
        onChange && onChange();
      }
      lastSeen = r.last;
    } catch { /* sin sesión o sin red: se reintenta */ }
  };
  tick();
  pollTimer = setInterval(tick, 60e3);
}
