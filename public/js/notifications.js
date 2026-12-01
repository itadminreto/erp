// Avisos (campana): avisos automáticos de las apps (p. ej. «Multa: vehículo 1234 ABC») y traspasos por aceptar.
import { api, h, clear, toast, toastErr, fmtDateTime, announce, modal } from './core.js';
import { row as transferRow } from './transfers.js';
import { dueGroups, dueWhen, openDue, markDone } from './home.js';

/** Abre el registro del aviso (y lo marca como leído). */
async function openNotif(n) {
  if (!n.read_at) await api(`/notifications/${n.id}/read`, { method: 'POST' }).catch(() => {});
  if (n.link_app && n.link_record) {
    try { sessionStorage.setItem('openRec', JSON.stringify({ app: n.link_app, id: n.link_record })); } catch { /* nada */ }
    location.hash = '#/app/' + n.link_app;
  }
}
const KIND_ICON = { rule: '🔔', transfer: '⇄', date: '📅' };
function notifRow(n, after, { full = false } = {}) {
  const act = (url, method = 'POST') => async () => { try { await api(url, { method }); after && after(); } catch (e) { toastErr(e); } };
  return h('div.notif-row', { class: [n.read_at ? '' : 'unread', n.done ? 'done' : ''].join(' ') },
    h('span.ico', { 'aria-hidden': 'true' }, n.app_icon || KIND_ICON[n.kind] || '🔔'),
    h('div',
      h('a', { href: '#/app/' + (n.link_app || ''), onclick: (e) => { e.preventDefault(); openNotif(n); } }, h('strong', n.title), n.read_at ? null : h('span.sr-only', ' (sin leer)')),
      n.done ? h('span.chip.ok', { style: { marginLeft: '6px' } }, '✔ Hecho') : null,
      n.body ? h('div.small', n.body) : null,
      h('div.who', fmtDateTime(n.created_at), n.app_name ? ` · ${n.app_name}` : '')),
    h('div.btn-group', { style: { flexWrap: 'nowrap' } },
      // vencimiento: se finaliza desde aquí (deja de salir y de avisar para todos)
      n.due_item ? h('button.btn.sm', { title: 'Marcar el vencimiento como hecho', 'aria-label': `Marcar como hecho: ${n.title}`, onclick: () => markDone(n.due_item, async () => {
        await api(`/notifications/${n.id}/read`, { method: 'POST' }).catch(() => {}); after && after();
      }) }, '✔ Hecho') : null,
      n.read_at
        ? (full ? h('button.btn.sm.ghost', { title: 'Volver a ponerlo como pendiente de leer', 'aria-label': `Marcar como no leído: ${n.title}`, onclick: act(`/notifications/${n.id}/unread`) }, 'No leído') : null)
        : h('button.btn.sm.ghost', { title: 'Marcar como leído (solo para ti)', 'aria-label': `Marcar como leído: ${n.title}`, onclick: act(`/notifications/${n.id}/read`) }, '✓ Leído'),
      full ? h('button.btn.sm.ghost', { title: 'Borrar este aviso', 'aria-label': `Borrar aviso: ${n.title}`, onclick: act(`/notifications/${n.id}`, 'DELETE') }, '🗑') : null));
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
export async function renderAvisos(root, after, params = new URLSearchParams()) {
  const [notif, transfers] = await Promise.all([api('/notifications?limit=100'), api('/apps/_transfers/pending').catch(() => ({ incoming: [], outgoing: [] }))]);
  const refresh = async () => { await renderAvisos(root, after); after && after(); };
  clear(root,
    h('div.page-head', h('div.title', h('div', h('h1', '🔔 Avisos'), h('div.muted.small', 'Avisos automáticos de las aplicaciones y traspasos entre centros.'))),
      h('div.btn-group',
        notif.unread ? h('button.btn', { onclick: async () => { await api('/notifications/read-all', { method: 'POST' }).catch(toastErr); announce('Todos marcados como leídos'); refresh(); } }, '✓ Marcar todo como leído') : null,
        notif.items.some((n) => n.read_at) ? h('button.btn.ghost', { onclick: async () => {
          try { const r = await api('/notifications/clear-read', { method: 'POST' }); toast(`${r.deleted} aviso${r.deleted === 1 ? '' : 's'} leído${r.deleted === 1 ? '' : 's'} borrado${r.deleted === 1 ? '' : 's'}`, 'ok'); refresh(); } catch (e) { toastErr(e); }
        } }, '🗑 Borrar los leídos') : null)),
    transfers.incoming.length ? h('section.card.card-pad', { style: { marginBottom: '14px' }, 'aria-labelledby': 'av-tr' },
      h('h2', { id: 'av-tr' }, `⇄ Traspasos por aceptar (${transfers.incoming.length})`),
      h('p.muted.small', 'Te los envían otros centros. Al aceptarlos pasan a tu centro.'),
      transfers.incoming.map((t) => transferRow(t, 'in', refresh))) : null,
    listSection(notif, refresh),
    transfers.outgoing.length ? h('section.card.card-pad', { style: { marginTop: '14px' }, 'aria-labelledby': 'av-out' },
      h('h2', { id: 'av-out' }, `⇄ Traspasos enviados, esperando respuesta (${transfers.outgoing.length})`),
      transfers.outgoing.map((t) => transferRow(t, 'out', refresh))) : null);
  // próximos vencimientos (ITV, seguros…): lista o calendario
  const dueBox = h('section.card.due-card', { style: { marginTop: '14px' }, 'aria-labelledby': 'av-due' });
  const avisosSec = root.querySelector('[aria-labelledby="av-list"]');
  avisosSec.after(dueBox); // primero los avisos; debajo, los vencimientos
  if (params.get('cal') === '1') setTimeout(() => dueBox.scrollIntoView({ block: 'start' }), 50);
  renderDue(dueBox, params.get('cal') === '1' ? 'calendar' : null);
}

/** Lista de avisos con filtros (sin leer / todos y tipo). */
const flt = { unread: false, kind: '' };
function listSection(first, refresh) {
  const sec = h('section.card.card-pad', { 'aria-labelledby': 'av-list' });
  const KINDS = { '': 'Todos los tipos', date: '📅 Vencimientos', rule: '🔔 Altas y cambios', transfer: '⇄ Traspasos' };
  const draw = (notif) => {
    const k = notif.kinds || {};
    const seg = h('div.seg', { role: 'group', 'aria-label': 'Mostrar' },
      h('button', { class: flt.unread ? 'on' : '', 'aria-pressed': String(flt.unread), onclick: () => { flt.unread = true; load(); } }, `Sin leer (${notif.unread})`),
      h('button', { class: flt.unread ? '' : 'on', 'aria-pressed': String(!flt.unread), onclick: () => { flt.unread = false; load(); } }, 'Todos'));
    const kindSel = h('select', { 'aria-label': 'Tipo de aviso', style: { width: 'auto' }, onchange: (e) => { flt.kind = e.target.value; load(); } },
      Object.entries(KINDS).map(([v, l]) => h('option', { value: v, selected: flt.kind === v }, `${l}${v && k[v] ? ` (${k[v].unread ? k[v].unread + ' sin leer · ' : ''}${k[v].total})` : ''}`)));
    clear(sec,
      h('div.row', { style: { flexWrap: 'wrap', gap: '8px', marginBottom: '6px' } }, h('h2', { id: 'av-list', style: { flex: 1, margin: 0 } }, 'Avisos'), seg, kindSel),
      notif.items.length ? notif.items.map((n) => notifRow(n, refresh, { full: true }))
        : h('p.muted', flt.unread ? 'No tienes avisos sin leer.' : 'No tienes avisos.'),
      h('p.muted.small', '«✓ Leído» lo quita de tus pendientes (solo para ti). En los vencimientos, «✔ Hecho» lo finaliza para todos: deja de avisar. 🗑 lo borra. Los leídos se borran solos a los 6 meses.'));
  };
  const load = async () => { try { draw(await api(`/notifications?limit=200${flt.unread ? '&unread=1' : ''}${flt.kind ? '&kind=' + flt.kind : ''}`)); } catch (e) { toastErr(e); } };
  if (flt.unread || flt.kind) load(); else draw(first);
  return sec;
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
async function renderDue(box, forceView) {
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
      clear(box, h('div.cal-head', h('h2', { id: 'av-due' }, '📅 Vencimientos'), seg),
        h('div.card-pad',
          over.length ? [h('h3', `Ya vencidos (último mes): ${over.length}`), h('div.due-list', dueGroups(over, draw))] : null,
          h('h3', `Próximos 90 días (${next.length})`),
          next.length ? h('div.due-list', dueGroups(next, draw)) : h('p.muted', 'Nada vence en los próximos 90 días.'),
          await doneSection(draw),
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
