// Avisos (campana): avisos automáticos de las apps (p. ej. «Multa: vehículo 1234 ABC») y traspasos por aceptar.
import { api, h, clear, toast, toastErr, fmtDateTime, announce, modal, state } from './core.js';
import { row as transferRow } from './transfers.js';
import { systemNotice } from './live.js';
import { dueGroups, dueWhen, openDue, markDone } from './home.js';
import { reviewQrInputs } from './qrinputs.js';

/** Abre el registro del aviso (y lo marca como leído). Si ya no existe, lo dice en vez de intentar abrirlo. */
async function openNotif(n, after) {
  if (!n.read_at) { await api(`/notifications/${n.id}/read`, { method: 'POST' }).catch(() => {}); }
  if (n.gone) {
    toast('Ese registro ya no existe (se borró o está en la papelera). Puedes borrar el aviso con 🗑.', 'error');
    if (!n.read_at && after) after();
    return;
  }
  if (n.no_access) {
    toast('Ya no tienes acceso a ese registro (por ejemplo, se traspasó a otro centro).', 'error');
    if (!n.read_at && after) after();
    return;
  }
  // solicitud de acceso desde fuera: se aprueba en Seguridad (solo el super admin)
  if (n.kind === 'access' && state.me && state.me.is_superadmin && / pide acceso /.test(n.title)) { location.hash = '#/seguridad'; return; }
  // notificación de la DEHú o anuncio del BOE sin registro: a la bandeja de notificaciones oficiales
  if (n.kind === 'oficial' && !(n.link_app && n.link_record)) { location.hash = '#/notificaciones'; return; }
  // documento de un proveedor que aún no está: a «Documentos del correo» para darlo de alta, guardarlo en otro o descartarlo
  if (n.kind === 'maildoc') { location.hash = '#/documentos-correo'; return; }
  if (n.link_app && n.link_record) {
    try { sessionStorage.setItem('openRec', JSON.stringify({ app: n.link_app, id: n.link_record, tab: n.link_tab || null })); } catch { /* nada */ }
    location.hash = '#/app/' + n.link_app;
  }
}
const KIND_ICON = { rule: '🔔', transfer: '⇄', date: '📅', qr: '📲', mail: '📬', access: '🔐', oficial: '📮', maildoc: '📄' };
/**
 * Fila de un aviso. `after(msg, id)` se llama tras cada acción para refrescar (sin recargar la página entera)
 * y anunciar lo hecho.
 */
function notifRow(n, after, { full = false } = {}) {
  const act = (url, method, msg) => async () => { try { await api(url, { method }); after && after(msg, n.id); } catch (e) { toastErr(e); } };
  return h('div.notif-row', { class: [n.read_at ? '' : 'unread', n.done ? 'done' : '', n.gone ? 'gone' : ''].join(' '), dataset: { nid: n.id } },
    h('span.ico', { 'aria-hidden': 'true' }, n.app_icon || KIND_ICON[n.kind] || '🔔'),
    h('div',
      h('a', { href: '#/app/' + (n.link_app || ''), onclick: (e) => { e.preventDefault(); openNotif(n, after); } }, h('strong', n.title), n.read_at ? null : h('span.sr-only', ' (sin leer)')),
      n.done ? h('span.chip.ok', { style: { marginLeft: '6px' } }, '✔ Hecho') : null,
      n.kind === 'qr' && n.qr_pending === 0 && !n.gone ? h('span.chip.ok', { style: { marginLeft: '6px' } }, '✔ Revisado') : null,
      n.gone ? h('span.chip', { style: { marginLeft: '6px' }, title: 'El registro se borró o está en la papelera' }, 'Borrado') : null,
      n.no_access ? h('span.chip', { style: { marginLeft: '6px' }, title: 'Ya no tienes acceso (p. ej. se traspasó a otro centro)' }, 'Sin acceso') : null,
      n.body ? h('div.small', n.body) : null,
      h('div.who', fmtDateTime(n.created_at), n.app_name ? ` · ${n.app_name}` : '')),
    h('div.btn-group', { style: { flexWrap: 'nowrap' } },
      // dato enviado desde el código QR (p. ej. los km): se acepta o se rechaza desde aquí
      n.kind === 'qr' && n.qr_pending > 0 && n.link_app && n.record_id ? h('button.btn.sm.primary', { title: 'Revisar y aceptar o rechazar los datos enviados', 'aria-label': `Revisar: ${n.title}`,
        onclick: () => reviewQrInputs(n.link_app, n.record_id, n.title.replace(/^[^:]*:\s*/, ''), () => after && after('Datos revisados', n.id)) }, `📲 Revisar${n.qr_pending > 1 ? ` (${n.qr_pending})` : ''}`) : null,
      // vencimiento: se finaliza desde aquí (deja de salir y de avisar para todos)
      n.due_item ? h('button.btn.sm', { title: 'Marcar el vencimiento como hecho', 'aria-label': `Marcar como hecho: ${n.title}`, onclick: () => markDone(n.due_item, async () => {
        await api(`/notifications/${n.id}/read`, { method: 'POST' }).catch(() => {}); after && after('Vencimiento marcado como hecho', n.id);
      }) }, '✔ Hecho') : null,
      n.read_at
        ? (full ? h('button.btn.sm.ghost', { title: 'Volver a ponerlo como pendiente de leer', 'aria-label': `Marcar como no leído: ${n.title}`, onclick: act(`/notifications/${n.id}/unread`, 'POST', 'Marcado como no leído') }, 'No leído') : null)
        : h('button.btn.sm.ghost', { title: 'Marcar como leído (solo para ti)', 'aria-label': `Marcar como leído: ${n.title}`, onclick: act(`/notifications/${n.id}/read`, 'POST', 'Marcado como leído') }, '✓ Leído'),
      full ? h('button.btn.sm.ghost', { title: 'Borrar este aviso', 'aria-label': `Borrar aviso: ${n.title}`, onclick: act(`/notifications/${n.id}`, 'DELETE', 'Aviso borrado') }, '🗑') : null));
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

/**
 * Página «Avisos», en pestañas:
 *  🔔 Avisos: los mensajes recibidos (multas, altas, vencimientos…), con sin leer / todos.
 *  📅 Vencimientos: las fechas pendientes (ITV, seguros…) en lista o calendario, con «Hecho».
 *  ⇄ Traspasos: por aceptar y enviados.
 */
let liveList = null; // listado visible (para actualizarlo cuando llegan avisos nuevos)
export async function renderAvisos(root, after, params = new URLSearchParams()) {
  flt.unread = false; // al entrar se ven todos (el filtro dura mientras estás en la página)
  const today = new Date();
  const [notif, transfers, due] = await Promise.all([api('/notifications?limit=100'), api('/apps/_transfers/pending').catch(() => ({ incoming: [], outgoing: [] })),
    api(`/apps/_due?from=${iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 30))}&to=${iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 90))}`).catch(() => ({ items: [] }))]);
  const hasTransfers = (state.apps || []).some((a) => a.transfers) || transfers.incoming.length || transfers.outgoing.length;
  const counts = { avisos: notif.unread, vencimientos: due.items.length, traspasos: transfers.incoming.length };
  const TABS = [['avisos', '🔔 Avisos'], ['vencimientos', '📅 Vencimientos'], ...(hasTransfers ? [['traspasos', '⇄ Traspasos']] : [])];
  let tab = params.get('tab') || (params.get('cal') === '1' ? 'vencimientos' : 'avisos');
  if (!TABS.some(([k]) => k === tab)) tab = 'avisos';

  const refresh = async () => { await renderAvisos(root, after, new URLSearchParams({ tab })); after && after(); }; // traspasos: cambian varias cosas
  // como en Roles: a la izquierda los apartados con su número; a la derecha la cabecera (con sus botones) y el contenido
  const overdue = due.items.filter((x) => x.days < 0).length;
  const INFO = {
    avisos: { ico: '🔔', title: 'Avisos', sub: 'Mensajes que te llegan de las aplicaciones', alert: () => counts.avisos },
    vencimientos: { ico: '📅', title: 'Vencimientos', sub: 'Fechas que vencen: ITV, seguros, revisiones…', alert: () => overdue },
    traspasos: { ico: '⇄', title: 'Traspasos', sub: 'Fichas que pasan de un centro a otro', alert: () => counts.traspasos },
  };
  const nav = h('div.rl-items');
  function drawNav() {
    clear(nav, TABS.map(([k]) => { const x = INFO[k]; const n = counts[k] || 0; return h('button.rl-item', { type: 'button', class: k === tab ? 'on' : '', 'aria-current': k === tab ? 'true' : null, onclick: () => show(k) },
      h('span.rl-av.av-av', { 'aria-hidden': 'true' }, x.ico), h('span.rl-it', h('strong', x.title), h('span', x.sub)),
      h('span.sec-n', { class: n && x.alert() ? 'alert' : n ? '' : 'zero', title: k === 'vencimientos' && overdue ? `${overdue} ya vencido${overdue === 1 ? '' : 's'}` : null }, String(n))); }));
  }
  let ready = false; // la lista avisa de su número al crearse, antes de que exista la cabecera
  function setCount(k, n) { counts[k] = n; if (ready) { drawNav(); paintHead(); } }
  let dueRedraw = null;
  const list = listSection(notif, async (msg) => { after && after(); if (/hecho/i.test(msg || '') && dueRedraw) dueRedraw(); }, (data) => setCount('avisos', data.unread));
  const duePane = h('section.card.rl-card.due-card', { 'aria-labelledby': 'av-title' });
  const trPane = h('div.av-tr',
    h('section.card.rl-card', { 'aria-labelledby': 'av-tr' },
      h('h2.ad-h', { id: 'av-tr' }, `Por aceptar (${transfers.incoming.length})`),
      h('p.muted.small', 'Te los envían otros centros. Al aceptarlos pasan a tu centro.'),
      transfers.incoming.length ? transfers.incoming.map((t) => transferRow(t, 'in', refresh)) : h('div.ap-empty', 'No tienes traspasos por aceptar.')),
    h('section.card.rl-card', { 'aria-labelledby': 'av-out' },
      h('h2.ad-h', { id: 'av-out' }, `Enviados, esperando respuesta (${transfers.outgoing.length})`),
      transfers.outgoing.length ? transfers.outgoing.map((t) => transferRow(t, 'out', refresh)) : h('div.ap-empty', 'No hay traspasos enviados pendientes.')),
    h('p.muted.small', 'El centro de origen lo pide desde la ficha (cambiando el centro y guardando) y el de destino lo acepta aquí.'));
  const panes = { avisos: list.el, vencimientos: duePane, traspasos: trPane };
  const headCard = h('div.card.rl-card.rl-headcard');
  function paintHead() {
    const x = INFO[tab]; const n = counts[tab] || 0;
    const chip = tab === 'avisos' ? `${n} sin leer` : tab === 'vencimientos' ? `${n} en los próximos 90 días${overdue ? ` · ${overdue} vencido${overdue === 1 ? '' : 's'}` : ''}` : `${n} por aceptar`;
    clear(headCard, h('div.rl-head', h('span.rl-av.big.av-av', { 'aria-hidden': 'true' }, x.ico),
      h('div.rl-head-t', h('h2.ad-title', { id: 'av-title' }, x.title), h('span.muted', x.sub)),
      h('div.rl-head-a', h('span.chip', { class: n && x.alert() ? 'danger' : '' }, chip), tab === 'avisos' ? list.actions : null)));
  }
  Object.entries(panes).forEach(([k, el]) => { el.id = `avp-${k}`; });
  function show(k) {
    tab = k;
    for (const [x] of TABS) panes[x].hidden = x !== k;
    drawNav(); paintHead();
    try { history.replaceState(null, '', `#/avisos${k === 'avisos' ? '' : '?tab=' + k}`); } catch { /* nada */ }
    if (k === 'vencimientos' && !dueRedraw) {
      renderDue(duePane, params.get('cal') === '1' ? 'calendar' : null, () => list.reload(), (n) => setCount('vencimientos', n)).then((d) => { dueRedraw = d; });
    }
  }
  clear(root,
    h('div.page-head', h('div.title', h('div', h('h1', 'Avisos'), h('div.muted.small', 'Mensajes recibidos, fechas que vencen y traspasos entre centros.')))),
    h('div.rl-layout', h('aside.rl-list.av-side', { 'aria-label': 'Apartados' }, nav),
      h('section.rl-editor.av-main', { 'aria-live': 'polite' }, headCard, list.el, duePane, ...(hasTransfers ? [trPane] : []))));
  liveList = list;
  ready = true;
  show(tab);
}
/** Llegan avisos nuevos: si se está viendo la página, se actualiza el listado (sin mover nada). */
export function avisosChanged() {
  if (liveList && liveList.el.isConnected && /^#\/(avisos|traspasos)/.test(location.hash)) liveList.reload();
}

/** Lista de avisos (sin leer / todos). Se actualiza sola, sin recargar la página ni perder el foco. */
const flt = { unread: false };
function listSection(first, onChanged, onData) {
  const sec = h('section.card.rl-card', { 'aria-labelledby': 'av-title' });
  const actions = h('div.av-acts'); // van en la cabecera de la derecha
  let rows = h('div');
  const draw = (notif) => {
    const k = notif.kinds || {};
    const hasRead = Object.values(k).some((x) => x.total > x.unread);
    const seg = h('div.seg', { role: 'group', 'aria-label': 'Mostrar' },
      h('button', { class: flt.unread ? 'on' : '', 'aria-pressed': String(flt.unread), onclick: () => { flt.unread = true; reload(); } }, `Sin leer (${notif.unread})`),
      h('button', { class: flt.unread ? '' : 'on', 'aria-pressed': String(!flt.unread), onclick: () => { flt.unread = false; reload(); } }, `Todos (${Object.values(k).reduce((a, x) => a + x.total, 0)})`));
    rows = h('div.av-rows', notif.items.length ? notif.items.map((n) => notifRow(n, (msg, id) => reload(msg, id), { full: true }))
      : h('div.ap-empty', flt.unread ? 'No tienes avisos sin leer. 👍' : 'No tienes avisos.'));
    clear(actions, seg,
      notif.unread ? h('button.btn.sm', { onclick: async () => { await api('/notifications/read-all', { method: 'POST' }).catch(toastErr); reload('Todos marcados como leídos'); } }, '✓ Marcar todo como leído') : null,
      hasRead ? h('button.btn.sm.ghost', { onclick: async () => {
        try { const r = await api('/notifications/clear-read', { method: 'POST' }); reload(`${r.deleted} aviso${r.deleted === 1 ? '' : 's'} leído${r.deleted === 1 ? '' : 's'} borrado${r.deleted === 1 ? '' : 's'}`); } catch (e) { toastErr(e); }
      } }, '🗑 Borrar los leídos') : null);
    clear(sec, rows,
      h('p.muted.small.av-help', '«✓ Leído» lo quita de tus pendientes (solo para ti). En los vencimientos, «✔ Hecho» lo finaliza para todos: deja de avisar. 🗑 lo borra. Los leídos se borran solos a los 6 meses. Las fechas pendientes completas están en «📅 Vencimientos».'));
    onData && onData({ unread: notif.unread });
  };
  /**
   * Recarga el listado. Si viene de una acción sobre un aviso (`id`), el foco pasa a ese aviso o al siguiente,
   * y se anuncia lo hecho (lectores de pantalla). La página no se mueve.
   */
  async function reload(msg, id) {
    const ids = [...rows.querySelectorAll('.notif-row')].map((x) => Number(x.dataset.nid));
    const pos = id ? ids.indexOf(id) : -1;
    const hadFocus = sec.contains(document.activeElement);
    const y = window.scrollY;
    try { draw(await api(`/notifications?limit=200${flt.unread ? '&unread=1' : ''}`)); } catch (e) { return toastErr(e); }
    window.scrollTo(0, y);
    if (id && hadFocus) {
      const all = [...rows.querySelectorAll('.notif-row')];
      const target = all.find((x) => Number(x.dataset.nid) === id) || all[Math.min(pos, all.length - 1)];
      const f = target && (target.querySelector('.btn-group button') || target.querySelector('a'));
      if (f) f.focus({ preventScroll: true });
    }
    if (msg) announce(msg);
    onChanged && onChanged(msg);
  }
  draw(first);
  return { el: sec, reload, actions };
}

// ---------- vencimientos: lista de los próximos o calendario por meses ----------
const DOW = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const RULE_COLORS = ['#ef4444', '#0ea5e9', '#f59e0b', '#10b981', '#8b5cf6', '#ec4899', '#64748b'];
/** Hechos en los últimos 30 días, con «Deshacer». */
async function doneSection(after) {
  const r = await api('/apps/_due/done').catch(() => ({ items: [] }));
  if (!r.items.length) return null;
  return h('details.due-done', h('summary', `✔ Hechos en los últimos 30 días (${r.items.length})`),
    h('div.due-list', r.items.map((x) => h('div.due-row',
      h('span.ico', { 'aria-hidden': 'true' }, '✔'),
      h('div.grow', h('strong', x.title), h('div.muted.small', `${x.rule} del ${x.due.split('-').reverse().join('/')} · hecho por ${x.done_by || '—'} el ${fmtDateTime(x.done_at)}${x.note ? ` · «${x.note}»` : ''}`)),
      x.can_undo ? h('button.btn.sm.ghost', { onclick: async () => {
        try { await api('/apps/_due/undo', { method: 'POST', body: { rule_id: x.rule_id, record_id: x.record_id, due: x.due } }); toast('Vuelve a estar pendiente', 'ok'); after(); } catch (e) { toastErr(e); }
      } }, 'Deshacer') : null))));
}
async function renderDue(box, forceView, onDone, onCount) {
  let view = forceView || 'list';
  try { view = forceView || localStorage.getItem('dueView') || 'list'; } catch { /* nada */ }
  let month = iso(new Date()).slice(0, 7);
  const colorOf = (() => { const map = {}; let i = 0; return (rule) => (map[rule] = map[rule] || RULE_COLORS[i++ % RULE_COLORS.length]); })();
  const draw = async () => {
    try { localStorage.setItem('dueView', view); } catch { /* nada */ }
    const seg = h('div.seg', { role: 'group', 'aria-label': 'Vista' },
      h('button', { class: view === 'list' ? 'on' : '', 'aria-pressed': String(view === 'list'), onclick: () => { view = 'list'; draw(); } }, '☰ Lista'),
      h('button', { class: view === 'calendar' ? 'on' : '', 'aria-pressed': String(view === 'calendar'), onclick: () => { view = 'calendar'; draw(); } }, '📅 Calendario'));
    if (view === 'list') {
      const today = new Date();
      const r = await api(`/apps/_due?from=${iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 30))}&to=${iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 90))}`).catch(() => ({ items: [] }));
      const over = r.items.filter((x) => x.days < 0); const next = r.items.filter((x) => x.days >= 0);
      onCount && onCount(r.items.length);
      clear(box, h('div.cal-head', h('h2', { id: 'av-due' }, '📅 Vencimientos'), seg),
        h('div.card-pad',
          over.length ? [h('h3', `Ya vencidos (último mes): ${over.length}`), h('div.due-list', dueGroups(over, () => { draw(); onDone && onDone(); }))] : null,
          h('h3', `Próximos 90 días (${next.length})`),
          next.length ? h('div.due-list', dueGroups(next, () => { draw(); onDone && onDone(); })) : h('p.muted', 'Nada vence en los próximos 90 días.'),
          await doneSection(() => { draw(); onDone && onDone(); }),
          h('p.muted.small', 'Pulsa «✔ Hecho» cuando se haga (ITV pasada, seguro renovado…): deja de salir y de avisar. También desaparece al cambiar la fecha en la ficha. Salen de los avisos por fecha de cada aplicación (p. ej. Próxima ITV, Vencimiento del seguro). No incluyen registros cerrados o dados de baja.')));
      return;
    }
    const [y, m] = month.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const start = new Date(y, m - 1, 1 - ((first.getDay() + 6) % 7));
    const days = []; for (let d = new Date(start); days.length < 42; d.setDate(d.getDate() + 1)) days.push(new Date(d));
    const r = await api(`/apps/_due?from=${iso(days[0])}&to=${iso(days[41])}`).catch(() => ({ items: [] }));
    const map = {}; for (const it of r.items) (map[it.date] = map[it.date] || []).push(it);
    const today = iso(new Date());
    const shift = (n) => { const d = new Date(y, m - 1 + n, 1); month = iso(d).slice(0, 7); draw(); };
    const chip = (it) => h('button.cal-ev', { class: it.days < 0 ? 'over' : '', style: { '--c': colorOf(it.rule) }, title: `${it.title} — ${it.field_label || it.rule}: ${it.date.split('-').reverse().join('/')} (${dueWhen(it).toLowerCase()})${it.center ? ' · ' + it.center : ''}`, onclick: () => openDue(it) }, `${it.title}`);
    const monthName = first.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' }).replace(/^./, (c) => c.toUpperCase());
    const MAX = 4;
    const grid = h('div.cal-grid', DOW.map((d) => h('div.cal-dow', d)), days.map((d) => {
      const k = iso(d); const list = map[k] || [];
      return h('div.cal-day', { role: 'group', 'aria-label': `${d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' })}: ${list.length ? list.length + ' vencimiento' + (list.length === 1 ? '' : 's') : 'nada'}`,
        class: [d.getMonth() !== m - 1 ? 'out' : '', k === today ? 'today' : '', d.getDay() % 6 === 0 ? 'we' : ''].join(' ') },
      h('div.cal-num', { 'aria-hidden': 'true' }, d.getDate()), list.slice(0, MAX).map(chip),
      list.length > MAX ? h('button.cal-more', { onclick: () => { const mm = modal({ title: k.split('-').reverse().join('/'), size: 'sm', content: h('div.stack', { style: { gap: '6px' } }, list.map((it) => h('button.cal-ev', { style: { '--c': colorOf(it.rule) }, onclick: () => { mm.close(); openDue(it); } }, `${it.title} — ${it.field_label || it.rule}`))) }); } }, `+${list.length - MAX} más`) : null);
    }));
    const inMonth = days.filter((d) => d.getMonth() === m - 1 && map[iso(d)]);
    const agenda = h('div.cal-agenda', inMonth.length ? inMonth.map((d) => h('div.cal-agenda-day',
      h('div.cal-agenda-date', { class: iso(d) === today ? 'today' : '' }, d.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' })),
      h('div', map[iso(d)].map(chip)))) : h('div.empty', 'Nada vence este mes'));
    const rules = [...new Set(r.items.map((x) => x.rule))];
    clear(box,
      h('div.cal-head', h('div.row', h('h2', { id: 'av-due' }, '📅 Vencimientos'),
        h('button.btn.sm', { 'aria-label': 'Mes anterior', onclick: () => shift(-1) }, '‹'), h('button.btn.sm', { onclick: () => { month = today.slice(0, 7); draw(); } }, 'Hoy'),
        h('button.btn.sm', { 'aria-label': 'Mes siguiente', onclick: () => shift(1) }, '›'), h('strong.cal-title', { 'aria-live': 'polite' }, monthName)), seg),
      h('div.desktop-only', grid), h('div.mobile-only', agenda),
      rules.length ? h('div.cal-legend', rules.map((x) => h('span', { style: { '--c': colorOf(x) } }, x))) : null,
      h('div.muted.small', { style: { padding: '0 14px 12px' } }, `${r.items.filter((x) => x.date.startsWith(month)).length} vencimientos este mes`));
  };
  await draw();
  return draw;
}

/** Comprueba cada minuto si hay avisos nuevos: actualiza el contador del menú y avisa con un mensaje. */
let pollTimer = null, lastSeen = null, notifTick = null;
export function stopNotifPolling() { clearInterval(pollTimer); pollTimer = null; }
export function startNotifPolling(onChange) {
  clearInterval(pollTimer);
  let busy = false, n = 0;
  const tick = async (force) => {
    if ((!force && document.hidden) || busy) return;
    busy = true;
    try {
      const r = await api('/notifications/count', { bg: true });
      if (lastSeen !== null && r.last > lastSeen) {
        const it = (await api('/notifications?limit=1')).items[0];
        if (it && !it.read_at) {
          if (!document.hidden) toast(`🔔 ${it.title}`, 'ok');
          systemNotice(`🔔 ${it.title}`, it.body || '', '/#/avisos', 'notif');
        }
        onChange && onChange();
      }
      lastSeen = Math.max(lastSeen || 0, r.last); // solo los de número mayor son nuevos (volver a «no leído» uno viejo no avisa)
    } catch { /* sin sesión o sin red: se reintenta */ } finally { busy = false; }
  };
  notifTick = tick;
  tick();
  // los avisos llegan al momento por la conexión en tiempo real; el sondeo queda de respaldo
  pollTimer = setInterval(() => { n++; if (!state.live || n % 5 === 0) tick(); }, 60e3);
  if (!window.__notifLive) { window.__notifLive = true; window.addEventListener('erp:notif', () => notifTick && notifTick(true)); }
}
