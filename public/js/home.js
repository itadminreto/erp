// Inicio configurable: cada usuario elige sus paneles (totales de una app, próximos vencimientos, avisos, accesos…),
// los mueve arrastrando y los quita. Los datos respetan siempre sus permisos (solo cuenta lo que puede ver).
import { api, h, clear, toast, toastErr, modal, confirmDlg, sortable, state, fmtDate, announce } from './core.js';
import { avisosHomeCard } from './notifications.js';
import { renderSystemPanel } from './system.js';
import { filterTargets, conditionsEditor, toQS as condQS, describe as condText } from './filters.js';

export const PERIODS = { '': 'Todo', today: 'Hoy', week: 'Esta semana', month: 'Este mes', prev_month: 'Mes anterior', year: 'Este año', last30: 'Últimos 30 días', next30: 'Próximos 30 días' };
const METRICS = { count: 'Número de registros', sum: 'Suma de', avg: 'Media de', min: 'Mínimo de', max: 'Máximo de' };
const SIZES = { sm: 'Pequeño', md: 'Mediano', lg: 'Ancho (toda la fila)' };
const TYPES = {
  kpi: ['📊', 'Total de una aplicación', 'Recuento, suma o media con periodo, condiciones y desglose: personas por casa, coste de vehículos…'],
  list: ['📋', 'Lista de registros', 'Los registros que cumplen unas condiciones: personas de una casa, pendientes de aceptar…'],
  due: ['📅', 'Próximos vencimientos', 'ITV, seguros, documentos… según los avisos por fecha.'],
  avisos: ['🔔', 'Avisos', 'Avisos sin leer y traspasos por aceptar.'],
  apps: ['🗂', 'Accesos a las aplicaciones', 'Tarjetas con abiertos, vencidos y míos.'],
  voice: ['📞', 'Recogida por voz', 'Botones del asistente por voz.'],
  note: ['📝', 'Nota', 'Un texto fijo: teléfonos, recordatorios…'],
  system: ['🖥', 'Sistema', 'Base de datos, memoria, disco y sesiones (solo super admin).'],
  tpv: ['🛒', 'Ventas del TPV', 'Ventas, tickets y cajas: por caja, centro, usuario, forma de pago, IVA, sección, día u hora.'],
};
// panel del TPV: qué enseña, qué calcula y cómo se desglosa
const TPV_VIEWS = { total: 'Totales (con desglose y comparación)', cajas: 'Estado de las cajas (abiertas, efectivo en el cajón, ventas de hoy)', tickets: 'Últimos tickets' };
const TPV_METRICS = { net: 'Ventas netas (ventas − devoluciones)', sales: 'Ventas (sin restar devoluciones)', returns: 'Devoluciones', count: 'Número de tickets', avg: 'Ticket medio',
  base: 'Base imponible (sin IVA)', tax: 'Cuota de IVA', units: 'Unidades vendidas' };
const TPV_GROUPS = { '': 'Sin desglose', terminal: 'Por caja (terminal)', center: 'Por centro', user: 'Por usuario (quién cobra)', method: 'Por forma de pago', vat: 'Por tipo de IVA',
  family: 'Por sección o familia', origin: 'Donado o comprado', article: 'Por artículo (los más vendidos)', day: 'Por día', hour: 'Por hora del día' };
const TPV_NO_PAY = ['base', 'tax', 'units']; // no se pueden repartir por forma de pago
/** Un panel de totales antiguo hecho sobre la app TPV (contaba registros, siempre 0) pasa a ser un panel del TPV. */
const asTpv = (w) => (w.type === 'kpi' && w.app === 'tpv' ? { ...w, type: 'tpv', view: 'total', metric: w.metric === 'count' ? 'count' : 'net', group_by: w.group_by === '_center' ? 'center' : '', period: w.period || 'today' } : w);
const money = (v) => `${num(v, 2)} €`;
const utc = (v) => new Date(String(v).replace(' ', 'T') + 'Z');
const hm = (v) => utc(v).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const dm = (v) => utc(v).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const uid = () => Math.random().toString(36).slice(2, 10);
/** Inicio por defecto: avisos, los paneles de cada programa al que tiene acceso (Fichas, Pre-ingresos…) y los accesos. */
const defaults = async () => {
  let progs = [];
  try { progs = (await sources()).filter((a) => !a.parent).flatMap((a) => a.home || []).map((w) => ({ ...w, id: uid() })); } catch { /* sin datos */ }
  return [{ id: uid(), type: 'avisos', size: 'lg' }, ...(state.me.is_superadmin ? [{ id: uid(), type: 'system', size: 'lg' }] : []),
    ...progs, { id: uid(), type: 'voice', size: 'lg' }, { id: uid(), type: 'apps', size: 'lg' }];
};
const metaCache = {};
const appMeta = async (key) => (metaCache[key] = metaCache[key] || api('/apps/' + key));
const num = (v, dec) => Number(v || 0).toLocaleString('es-ES', { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: 'always' });

let sourcesCache = null;
const sources = async () => (sourcesCache = sourcesCache || await api('/apps/_home/sources'));

/**
 * Pinta el inicio. ctx: { appCards(), voiceButtons(), refresh() }.
 */
export async function renderHomeDashboard(content, ctx) {
  const company = state.me.companies.find((c) => c.id === state.companyId) || (state.me.companies.length === 1 ? state.me.companies[0] : null);
  let cfg = { widgets: null };
  try { cfg = await api('/apps/_home'); } catch { /* sin empresa */ }
  sourcesCache = null;
  for (const k of Object.keys(metaCache)) delete metaCache[k];
  let widgets = cfg.widgets || await defaults();
  let editing = false;
  const grid = h('div.dash-grid');
  const save = async () => {
    try { const r = await api('/apps/_home', { method: 'PUT', body: { widgets } }); widgets = r.widgets; } catch (e) { toastErr(e); }
  };
  const editBtn = h('button.btn', { onclick: () => { editing = !editing; draw(); announce(editing ? 'Personalizando el inicio: añade, mueve o quita paneles' : 'Inicio guardado'); } });
  const addBtn = h('button.btn.primary', { onclick: () => addWidget() }, '＋ Añadir panel');
  const resetBtn = h('button.btn.ghost', { onclick: async () => {
    if (!(await confirmDlg('¿Volver al inicio por defecto? Se quitan tus paneles.'))) return;
    await api('/apps/_home', { method: 'PUT', body: { reset: true } }).catch(toastErr);
    widgets = await defaults(); draw();
  } }, 'Restablecer');
  // super admin: los paneles de una app pasan a ser el inicio por defecto de quien use ese programa
  const progBtn = h('button.btn.ghost', { title: 'Los paneles de una aplicación pasan a ser el inicio por defecto de quien tenga acceso a ella', onclick: async () => {
    const keys = [...new Set(widgets.filter((w) => w.app).map((w) => w.app))];
    const src = (await sources()).filter((a) => keys.includes(a.key) && !a.parent);
    if (!src.length) return toast('Añade antes algún panel de totales o lista de una aplicación', 'error');
    const sel = h('select', { id: 'pd-app' }, src.map((a) => h('option', { value: a.key }, `${a.icon || ''} ${a.name}`)));
    const m = modal({ title: '🏠 Inicio por defecto de un programa', size: 'sm',
      content: h('div.stack', h('div.field', h('label', { for: 'pd-app' }, 'Aplicación'), sel),
        h('p.muted.small', 'Quien tenga acceso a esta aplicación y no haya personalizado su inicio verá estos paneles (los de esta aplicación, en este orden). Cada persona los puede cambiar después.')),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
        try {
          const r = await api('/apps/_home/app-default', { method: 'PUT', body: { app: sel.value, widgets: widgets.filter((w) => w.app === sel.value) } });
          m.close(); sourcesCache = null; toast(`Guardado: ${r.widgets.length} panel${r.widgets.length === 1 ? '' : 'es'} por defecto`, 'ok');
        } catch (e) { toastErr(e); }
      } }, 'Guardar')] });
  } }, '🏠 Usar como inicio de un programa');
  // cabecera: saludo según la hora, fecha y empresa
  const now = new Date();
  const hello = now.getHours() < 6 ? 'Buenas noches' : now.getHours() < 14 ? 'Buenos días' : now.getHours() < 21 ? 'Buenas tardes' : 'Buenas noches';
  const today = now.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  clear(content,
    h('div.home-hero',
      h('div.home-hello', h('div.home-date', today.charAt(0).toUpperCase() + today.slice(1)),
        h('h1', `${hello}, ${state.me.name.split(' ')[0]}`),
        h('div.home-co', company ? `🏢 ${company.name}` : 'Sin empresa asignada')),
      h('div.btn-group', addBtn, state.me.is_superadmin ? progBtn : null, resetBtn, editBtn)),
    grid);
  let sorter = null;

  function draw() {
    editBtn.textContent = editing ? '✔ Hecho' : '✎ Personalizar inicio';
    editBtn.classList.toggle('primary', editing);
    addBtn.hidden = !editing; resetBtn.hidden = !editing; progBtn.hidden = !editing;
    grid.classList.toggle('editing', editing);
    if (sorter) { sorter.destroy(); sorter = null; }
    // títulos de sección: agrupan los paneles seguidos de un mismo programa (Fichas, Pre-ingresos…) y los accesos
    const items = []; let prev = null;
    for (const w of widgets) {
      const sec = editing ? null : sectionOf(w);
      if (sec && sec.key !== (prev && prev.key)) items.push(sec.el);
      prev = sec; items.push(card(w));
    }
    clear(grid, items);
    if (!widgets.length) grid.append(h('div.card.empty', h('p', 'No tienes paneles.'), h('button.btn.primary', { onclick: () => { editing = true; addWidget(); } }, '＋ Añadir panel')));
    if (editing) {
      sorter = sortable(grid, { handle: '.dash-handle', draggable: '.dash-w', onEnd: () => {
        const order = [...grid.children].map((el) => el.dataset.id);
        widgets.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)); save();
      } });
    }
  }

  function sectionOf(w) {
    if (w.app && ['kpi', 'list', 'tpv'].includes(w.type)) {
      const a = (state.apps || []).find((x) => x.key === w.app);
      if (!a) return { key: 'app:' + w.app, el: h('div.dash-sec') };
      return { key: 'app:' + w.app, el: h('div.dash-sec', h('span.dash-sec-ico', { style: { background: (a.color || '#4f46e5') + '22' }, 'aria-hidden': 'true' }, a.icon || '📁'),
        h('h2', a.name), h('span.dash-sec-line'), h('a.dash-sec-go', { href: '#/app/' + a.key }, `Abrir ${a.name.toLowerCase()} →`)) };
    }
    if (w.type === 'apps') return { key: 'apps', el: h('div.dash-sec', h('span.dash-sec-ico', { 'aria-hidden': 'true' }, '🗂'), h('h2', 'Tus aplicaciones'), h('span.dash-sec-line')) };
    if (w.type === 'voice' && ctx.voiceButtons()) return { key: 'voice', el: h('div.dash-sec', h('span.dash-sec-ico', { 'aria-hidden': 'true' }, '📞'), h('h2', 'Recogida por voz'), h('span.dash-sec-line')) };
    return null;
  }

  function card(w) {
    const body = h('div.dash-body');
    const el = h('section.dash-w', { class: `s-${w.size || 'lg'} t-${w.type}`, dataset: { id: w.id }, 'aria-label': w.title || TYPES[w.type][1] });
    const move = (d) => { const i = widgets.indexOf(w); const j = i + d; if (j < 0 || j >= widgets.length) return; widgets.splice(i, 1); widgets.splice(j, 0, w); save(); draw(); };
    if (editing) {
      el.append(h('div.dash-tools',
        h('span.dash-handle', { title: 'Arrastra para mover', 'aria-hidden': 'true' }, '⠿'),
        h('strong.grow', `${TYPES[w.type][0]} ${w.title || TYPES[w.type][1]}`),
        h('button.btn.sm.ghost', { title: 'Subir', 'aria-label': 'Mover antes', onclick: () => move(-1) }, '↑'),
        h('button.btn.sm.ghost', { title: 'Bajar', 'aria-label': 'Mover después', onclick: () => move(1) }, '↓'),
        h('button.btn.sm', { title: 'Configurar', 'aria-label': `Configurar ${w.title || TYPES[w.type][1]}`, onclick: () => editWidget(w) }, '⚙'),
        h('button.btn.sm.ghost', { title: 'Quitar', 'aria-label': `Quitar ${w.title || TYPES[w.type][1]}`, onclick: () => { widgets = widgets.filter((x) => x !== w); save(); draw(); } }, '✕')));
    }
    el.append(body);
    fill(w, body).catch((e) => {
      // sin empresa o sin esa aplicación (instalación recién hecha, programa sin instalar): fuera de la edición no se enseña
      if (!editing && (!state.companyId || e.status === 404 || e.status === 403)) { el.remove(); return; }
      clear(body, h('p.muted.small', e.message || 'No disponible'));
    });
    return el;
  }

  async function fill(w, body) {
    switch (w.type) {
      case 'avisos': {
        const c = avisosHomeCard(state.notif, state.transfers, ctx.refresh);
        return clear(body, c || (editing ? h('div.card.card-pad.muted', '🔔 Avisos (ahora no tienes ninguno pendiente)') : null));
      }
      case 'system': {
        if (!state.me.is_superadmin) return clear(body, editing ? h('div.card.card-pad.muted', 'Solo para el super admin') : null);
        const sp = h('div.sys-panel'); clear(body, sp); return renderSystemPanel(sp, { compact: true });
      }
      case 'voice': { const b = ctx.voiceButtons(); return clear(body, b || (editing ? h('div.card.card-pad.muted', '📞 Recogida por voz (ninguna app la tiene activada)') : null)); }
      case 'apps': return clear(body, ctx.appCards());
      case 'note': return clear(body, h('div.card.card-pad.dash-note', w.title ? h('h2', w.title) : null, h('div', { style: { whiteSpace: 'pre-wrap' } }, w.text || '')));
      case 'due': return fillDue(w, body);
      case 'kpi': return w.app === 'tpv' ? fillTpv(asTpv(w), body) : fillKpi(w, body);
      case 'tpv': return fillTpv(w, body);
      case 'list': return fillList(w, body);
      default: return null;
    }
  }

  async function fillKpi(w, body) {
    const src = (await sources()).find((a) => a.key === w.app);
    const box = h('div.card.kpi2', { style: w.color ? { '--c': w.color } : {} });
    clear(body, box);
    if (!src) return clear(box, h('p.muted.small', 'Sin acceso a la aplicación de este panel'));
    clear(box, h('div.kpi2-skel', h('span'), h('span'), h('span')));
    const r = await api('/apps/_home/kpi', { method: 'POST', body: w });
    const f = src.fields.find((x) => x.key === w.field);
    const dec = w.metric === 'count' ? 0 : (f && ['decimal', 'importe'].includes(f.type)) || w.metric === 'avg' ? 2 : 0;
    const unit = w.unit || '';
    const fmtV = (v) => `${num(v, dec)}${unit ? ' ' + unit : ''}`;
    const title = w.title || (w.metric === 'count' ? src.name : `${METRICS[w.metric]} ${f ? f.label.toLowerCase() : ''}`);
    const { trend, spark, bars } = kpiExtras(w, r, fmtV);
    let condTxt = [];
    if ((w.conds || []).length) { try { const t = await filterTargets(await appMeta(w.app)); condTxt = w.conds.map((c) => condText(c, t)).filter(Boolean); } catch { /* nada */ } }
    const context = [PERIODS[w.period] && w.period ? PERIODS[w.period] : 'Todo el tiempo', ...condTxt, w.metric !== 'count' ? `${num(r.count, 0)} registro${r.count === 1 ? '' : 's'}` : '',
      w.filter_field ? `${(src.fields.find((x) => x.key === w.filter_field) || {}).label || w.filter_field}: ${w.filter_value}` : '', w.only_open ? `solo ${(src.open_label || 'abiertos').toLowerCase()}` : ''].filter(Boolean).join(' · ');
    clear(box,
      h('div.kpi2-top', h('div.kpi2-label', title), h('span.kpi2-ico', { 'aria-hidden': 'true' }, src.icon || '📊')),
      h('div.kpi2-value', fmtV(r.value)),
      trend,
      spark,
      bars,
      h('div.kpi2-foot', h('span', context), h('a', { href: '#/app/' + w.app, 'aria-label': `Abrir ${src.name}`, onclick: () => openWith(w) }, `${src.name} →`)));
  }
  /** Comparación con el periodo anterior, minigráfica y barras del desglose de un panel de totales. */
  function kpiExtras(w, r, fmtV) {
    // comparación con el periodo anterior
    let trend = null;
    if (r.prev !== undefined) {
      const diff = r.value - r.prev;
      const pct = r.prev ? (diff / Math.abs(r.prev)) * 100 : null;
      const dir = Math.abs(diff) < 1e-9 ? 'flat' : diff > 0 ? 'up' : 'down';
      trend = h('div.kpi2-trend',
        h('span.kpi2-delta', { class: dir }, dir === 'flat' ? '＝ igual' : `${dir === 'up' ? '▲' : '▼'} ${pct === null ? 'nuevo' : `${num(Math.abs(pct), Math.abs(pct) < 10 ? 1 : 0)} %`}`),
        h('span.muted', `vs ${r.prev_label} (${fmtV(r.prev)})`));
    }
    // minigráfica de los últimos 6 periodos
    let spark = null;
    if (r.series && r.series.length > 1) {
      const vals = r.series.map((x) => x.value); const hi = Math.max(...vals, 0); const lo = Math.min(...vals, 0); const span = hi - lo || 1;
      const pts = vals.map((v, i) => [(i / (vals.length - 1)) * 100, 36 - ((v - lo) / span) * 32]);
      const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
      const gid = 'g' + w.id;
      spark = h('div.kpi2-spark', { role: 'img', 'aria-label': `Evolución: ${r.series.map((x) => fmtV(x.value)).join(', ')}`, title: r.series.map((x) => `${fmtDate(x.from)}: ${fmtV(x.value)}`).join('\n') });
      spark.innerHTML = `<svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".28"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>`
        + `<path d="${line} L100,40 L0,40 Z" fill="url(#${gid})"/><path d="${line}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`
        + '</svg>';
      // punto final (aparte, para que no se deforme al estirar la gráfica)
      spark.append(h('i.kpi2-dot', { style: { left: `${pts[pts.length - 1][0]}%`, top: `${(pts[pts.length - 1][1] / 40) * 100}%` } }));
    }
    const max2 = Math.max(...(r.groups || []).map((g) => Math.abs(g.value)), 1);
    const bars = (r.groups || []).length ? h('div.kpi2-bars', r.groups.map((g) => h('div.kpi2-bar', { title: `${g.label}: ${fmtV(g.value)}` },
      h('div.kpi2-bar-h', h('span.kpi2-lbl', g.label), h('span.kpi2-num', fmtV(g.value))),
      h('span.kpi2-track', h('i', { style: { width: `${Math.max(2, Math.abs(g.value) / max2 * 100)}%` } }))))) : null;
    return { trend, spark, bars };
  }

  /** Panel del TPV: totales con desglose, estado de las cajas o últimos tickets (de las cajas elegidas o de todas). */
  async function fillTpv(w, body) {
    const box = h('div.card', { class: w.view === 'total' || !w.view ? 'kpi2' : 'card-pad dash-list', style: { '--c': w.color || '#16a34a' } });
    clear(body, box);
    clear(box, h('div.kpi2-skel', h('span'), h('span'), h('span')));
    const r = await api('/tpv/home', { method: 'POST', body: w });
    const scope = r.all ? 'Todas las cajas' : r.terminals.length === 1 ? r.terminals[0].name : `${r.terminals.length} cajas`;
    const open = (tid) => { try { if (tid) localStorage.setItem(`tpvTerminal:${state.companyId || 0}`, JSON.stringify(tid)); } catch { /* nada */ } location.hash = '#/app/tpv'; };
    if (w.view === 'cajas') {
      const title = w.title || 'Estado de las cajas';
      return clear(box, h('div.row', { style: { alignItems: 'baseline' } }, h('h2', { style: { flex: 1 } }, `🛒 ${title}`), h('span.chip', scope)),
        r.cajas.length ? h('div.table-wrap', h('table.tbl.tpv-home', h('thead', h('tr', h('th', 'Caja'), h('th.num', 'Caja abierta'), h('th.num', 'Efectivo'), h('th.num', 'Hoy'))),
          h('tbody', r.cajas.map((x) => h('tr', { tabindex: 0, style: { cursor: 'pointer' }, title: `Abrir el TPV en ${x.name}`, onclick: () => open(x.id), onkeydown: (e) => { if (e.key === 'Enter') open(x.id); } },
            h('td', h('strong', x.name), ' ', x.stale ? h('span.chip.danger.sm', `Abierta desde el ${dm(x.opened_at).slice(0, 5)}: sin cerrar`) : x.open ? h('span.chip.ok.sm', `Abierta ${hm(x.opened_at)}`) : h('span.chip.sm', 'Cerrada'),
              h('div.muted.small', [x.center_name, x.open ? x.opened_by : x.last_closed_at ? `cerró ${x.last_closed_by || ''} ${dm(x.last_closed_at)}${x.last_diff ? ` · descuadre ${money(x.last_diff)}` : ''}` : 'sin abrir todavía'].filter(Boolean).join(' · '))),
            h('td.num', x.open ? h('span', money(x.session_total), h('div.muted.small', `${x.session_sales} ticket${x.session_sales === 1 ? '' : 's'}`)) : '—'),
            h('td.num', x.open ? money(x.expected_cash) : '—'),
            h('td.num', money(x.today_total), h('div.muted.small', `${x.today_count} ticket${x.today_count === 1 ? '' : 's'}`))))))) : h('p.muted', 'No hay cajas activas.'),
        h('div.kpi2-foot', h('span', ''), h('a', { href: '#/app/tpv' }, 'Abrir el TPV →')));
    }
    if (w.view === 'tickets') {
      const title = w.title || 'Últimos tickets';
      const show = async (id) => { const m = await import('./tpv.js'); m.showTicket(id); };
      return clear(box, h('div.row', { style: { alignItems: 'baseline' } }, h('h2', { style: { flex: 1 } }, `🧾 ${title}`), h('span.chip', `${r.total}`)),
        r.rows.length ? h('div.table-wrap', h('table.tbl.tpv-home', h('thead', h('tr', h('th', 'Fecha'), h('th', 'Ticket'), r.terminals.length > 1 ? h('th', 'Caja') : null, h('th', 'Usuario'), h('th', 'Pago'), h('th.num', 'Total'))),
          h('tbody', r.rows.map((t) => h('tr', { tabindex: 0, style: { cursor: 'pointer' }, class: t.kind === 'return' ? 'tpv-ret-row' : '', onclick: () => show(t.id), onkeydown: (e) => { if (e.key === 'Enter') show(t.id); } },
            h('td', dm(t.issued_at)), h('td', t.code, t.kind === 'return' ? h('span.chip.sm', 'Devolución') : null), r.terminals.length > 1 ? h('td', t.terminal_name) : null,
            h('td', t.user_name || ''), h('td', t.methods.join(' + ')), h('td.num', money(t.total))))))) : h('p.muted', 'No hay tickets en ese periodo.'),
        h('div.kpi2-foot', h('span', [w.period ? PERIODS[w.period] : 'Todo el tiempo', scope, `total ${money(r.sum)}`].join(' · ')), h('a', { href: '#/app/tpv' }, 'Abrir el TPV →')));
    }
    const isMoney = !['count', 'units'].includes(w.metric);
    const fmtV = (v) => (isMoney ? money(v) : num(v, Number.isInteger(Number(v)) ? 0 : 2));
    const { trend, spark, bars } = kpiExtras(w, r, fmtV);
    const title = w.title || `${TPV_METRICS[w.metric] || 'Ventas'}`;
    const context = [w.period ? PERIODS[w.period] : 'Todo el tiempo', scope, w.metric !== 'count' ? `${num(r.count, 0)} ticket${r.count === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
    clear(box,
      h('div.kpi2-top', h('div.kpi2-label', title), h('span.kpi2-ico', { 'aria-hidden': 'true' }, '🛒')),
      h('div.kpi2-value', fmtV(r.value)), trend, spark, bars,
      h('div.kpi2-foot', h('span', context), h('a', { href: '#/app/tpv' }, 'TPV →')));
  }

  /** Abre la aplicación con las condiciones del panel ya aplicadas en el listado. */
  function openWith(w) {
    try {
      const k = `view:${w.app}`; const cur = JSON.parse(sessionStorage.getItem(k) || '{}');
      sessionStorage.setItem(k, JSON.stringify({ ...cur, adv: w.conds || [], filters: {}, state: w.only_open ? 'open' : '', q: '', page: 1, view: 'list' }));
    } catch { /* sin almacenamiento */ }
  }

  async function fillList(w, body) {
    const src = (await sources()).find((a) => a.key === w.app);
    if (!src) return clear(body, h('div.card.card-pad.muted', 'Sin acceso a la aplicación de este panel'));
    const meta = await appMeta(w.app);
    const qs = condQS(w.conds || [], new URLSearchParams());
    if (w.only_open) qs.set('state', 'open');
    qs.set('size', w.limit || 10);
    if (w.sort) { qs.set('sort', w.sort); qs.set('dir', w.dir || 'desc'); }
    const r = await api(`/apps/${w.app}/records?${qs}`);
    const byKey = Object.fromEntries(meta.fields.map((f) => [f.key, f]));
    const cols = (w.columns && w.columns.length ? w.columns : [meta.app.title_field]).filter((k) => k === '_center' || byKey[k]);
    const cell = (row, k) => {
      if (k === '_center') return row.center_code || row.center_name || '';
      const f = byKey[k]; const v = row.data[k];
      if (v === '' || v == null) return '';
      if (f.type === 'date') return fmtDate(v);
      if (f.type === 'datetime') return `${fmtDate(String(v).slice(0, 10))} ${String(v).slice(11, 16)}`.trim();
      if (f.type === 'center') { const c = (meta.company_centers || []).find((x) => String(x.id) === String(v)); return c ? c.code || c.name : v; }
      if (f.type === 'user') { const u = (meta.users || []).find((x) => String(x.id) === String(v)); return u ? u.name : ''; }
      if (Array.isArray(v)) return v.filter((x) => typeof x !== 'object').join(', ');
      if (typeof v === 'object') return '';
      return f.type === 'checkbox' ? (v === true || v === 'true' ? 'Sí' : 'No') : String(v);
    };
    const lbl = (k) => (k === '_center' ? 'Centro' : byKey[k].label);
    clear(body, h('div.card.card-pad.dash-list',
      h('div.row', { style: { alignItems: 'baseline' } }, h('h2', { style: { flex: 1 } }, `${src.icon || '📋'} ${w.title || src.name}`), h('span.chip', `${r.total}`)),
      r.rows.length ? h('div.table-wrap', h('table.tbl', h('thead', h('tr', cols.map((k) => h('th', lbl(k))))),
        h('tbody', r.rows.map((row) => h('tr', { tabindex: 0, style: { cursor: 'pointer' }, onclick: () => { location.hash = `#/app/${w.app}/${row.id}`; },
          onkeydown: (e) => { if (e.key === 'Enter') location.hash = `#/app/${w.app}/${row.id}`; } }, cols.map((k) => h('td', cell(row, k)))))))) : h('p.muted', 'No hay registros que cumplan las condiciones.'),
      h('div.kpi2-foot', h('span', r.total > r.rows.length ? `${r.rows.length} de ${r.total}` : ''), h('a', { href: '#/app/' + w.app, onclick: () => openWith(w) }, 'Ver todos →'))));
  }

  async function fillDue(w, body) {
    const days = w.days || 30;
    const today = new Date();
    const to = new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const r = await api(`/apps/_due?from=${iso(today)}&to=${iso(to)}`);
    clear(body, h('div.card.card-pad',
      h('div.row', h('h2', { style: { flex: 1 } }, `📅 ${w.title || `Vencimientos en los próximos ${days} días`}${r.items.length ? ` (${r.items.length})` : ''}`), h('a.btn.sm', { href: '#/avisos?cal=1' }, 'Calendario')),
      r.items.length ? h('div.due-list', dueGroups(r.items.slice(0, 12), () => fillDue(w, body))) : h('p.muted', 'Nada vence en ese plazo.'),
      r.items.length > 12 ? h('a.small', { href: '#/avisos?tab=vencimientos' }, `Ver los ${r.items.length} →`) : null));
  }

  async function addWidget() {
    // paneles sugeridos según los programas a los que tiene acceso (los que trae cada aplicación y uno por centro)
    let progs = [];
    try { progs = (await sources()).filter((a) => !a.parent); } catch { /* nada */ }
    const sugg = progs.map((a) => ({ a, list: (a.home && a.home.length ? a.home : a.has_status ? [{ type: 'kpi', size: 'sm', app: a.key, metric: 'count', only_open: true, group_by: '_center', title: `${a.name}: ${(a.open_label || 'abiertos').toLowerCase()} por centro` }] : []) }))
      .filter((x) => x.list.length);
    const addOne = async (w0) => { m.close(); widgets.push({ ...w0, id: uid() }); await save(); draw(); toast(`Añadido: ${w0.title || TYPES[w0.type][1]}`, 'ok'); };
    const suggBox = sugg.length ? h('div.stack', { style: { gap: '6px', marginTop: '6px' } }, h('h3', { style: { margin: '4px 0' } }, 'Sugeridos para tus programas'),
      sugg.map(({ a, list }) => h('div', h('div.muted.small', `${a.icon || ''} ${a.name}`), h('div.row', { style: { gap: '6px', flexWrap: 'wrap', marginTop: '4px' } },
        list.map((w0) => h('button.btn.sm', { onclick: () => addOne(w0) }, `${TYPES[w0.type][0]} ${w0.title || a.name}`)))))) : null;
    const m = modal({ title: '＋ Añadir panel', size: 'sm',
      content: h('div.stack', { style: { gap: '8px' } }, suggBox, sugg.length ? h('h3', { style: { margin: '8px 0 0' } }, 'O crea uno a tu medida') : null, Object.entries(TYPES).filter(([k]) => (k !== 'system' || state.me.is_superadmin) && (k !== 'tpv' || progs.some((a) => a.key === 'tpv'))).map(([k, [ico, name, desc]]) =>
        h('button.btn.dash-type', { onclick: async () => {
          m.close();
          const w = { id: uid(), type: k, size: ['kpi', 'tpv'].includes(k) ? 'sm' : ['due', 'note', 'list'].includes(k) ? 'md' : 'lg', ...(k === 'tpv' ? { app: 'tpv', view: 'total', metric: 'net', period: 'today', group_by: 'terminal' } : {}) };
          if (['kpi', 'list', 'due', 'note', 'tpv'].includes(k)) { const ok = await editWidget(w, true); if (!ok) return; } else { widgets.push(w); await save(); draw(); }
        } }, h('span.ico', { 'aria-hidden': 'true' }, ico), h('span', h('strong', name), h('br'), h('span.muted.small', desc))))) });
  }

  /** Configuración de un panel. Devuelve true si se guarda. */
  async function editWidget(w, isNew = false) {
    const fld = (l, el, help) => h('div.field', h('label', { for: el.id }, l), el, help ? h('div.help', help) : null);
    const title = h('input', { id: 'w-title', value: w.title || '', placeholder: 'Automático' });
    const size = h('select', { id: 'w-size' }, Object.entries(SIZES).map(([k, l]) => h('option', { value: k, selected: (w.size || 'sm') === k }, l)));
    let extra = []; let read = () => ({});
    if (w.type === 'kpi') {
      const src = (await sources()).filter((a) => a.key !== 'tpv'); // el TPV tiene su propio panel (🛒 Ventas del TPV)
      const app = h('select', { id: 'w-app' }, src.map((a) => h('option', { value: a.key, selected: a.key === w.app }, `${a.icon || ''} ${a.name}`)));
      const metric = h('select', { id: 'w-metric' }, Object.entries(METRICS).map(([k, l]) => h('option', { value: k, selected: (w.metric || 'count') === k }, k === 'count' ? l : `${l}…`)));
      const field = h('select', { id: 'w-field' }); const dateF = h('select', { id: 'w-datef' }); const groupBy = h('select', { id: 'w-group' });
      // condiciones (casa, comunidad, edad, datos de un subapartado…); un filtro antiguo pasa a ser una condición
      const condsBox = h('div'); let conds = null;
      const initConds = (w.conds && w.conds.length) ? w.conds : w.filter_field ? [{ t: w.filter_field, op: 'eq', v: w.filter_value || '' }] : [];
      const drawConds = async (first) => {
        clear(condsBox, h('p.muted.small', 'Cargando campos…'));
        try { const t = await filterTargets(await appMeta(app.value)); conds = conditionsEditor(t, first ? initConds : [], { title: 'Condiciones', hint: 'Ej.: Casa es Casa Norte · Comunidad autónoma es Cantabria' }); clear(condsBox, conds.el); } catch (e) { clear(condsBox, h('p.muted.small', e.message)); }
      };
      const period = h('select', { id: 'w-period' }, Object.entries(PERIODS).map(([k, l]) => h('option', { value: k, selected: (w.period || '') === k }, l)));
      const onlyOpen = h('input', { type: 'checkbox', checked: !!w.only_open }); const openLbl = h('label.check', onlyOpen, 'Solo abiertos (sin los cerrados o dados de baja)');
      const unit = h('input', { id: 'w-unit', value: w.unit ?? '', placeholder: 'Ej.: €', maxLength: 10 });
      const color = h('input', { id: 'w-color', type: 'color', value: w.color || '#4f46e5' });
      const sync = (first) => {
        const a = src.find((x) => x.key === app.value) || src[0]; if (!a) return;
        const opt = (list, cur, none) => [none ? h('option', { value: '' }, none) : null, ...list.map((x) => h('option', { value: x.key, selected: x.key === cur }, x.label))];
        clear(field, opt(a.fields.filter((x) => ['number', 'decimal', 'miles', 'importe'].includes(x.type)), first ? w.field : field.value));
        clear(dateF, h('option', { value: '_created_at' }, 'Fecha de alta'), opt(a.fields.filter((x) => ['date', 'datetime'].includes(x.type)), first ? w.date_field : dateF.value));
        const grp = a.fields.filter((x) => ['select', 'lookup', 'user', 'center', 'group', 'checkbox'].includes(x.type));
        const gcur = first ? w.group_by : groupBy.value;
        clear(groupBy, h('option', { value: '' }, 'Sin desglose'), h('option', { value: '_center', selected: gcur === '_center' }, 'Por centro'),
          h('option', { value: '_region', selected: gcur === '_region' }, 'Por comunidad autónoma (de la casa)'), opt(grp, gcur).map((o) => { if (o) o.textContent = 'Por ' + o.textContent.toLowerCase(); return o; }));
        drawConds(first);
        openLbl.hidden = !a.has_status;
        openLbl.lastChild.textContent = a.open_label ? `Solo ${a.open_label.toLowerCase()}` : 'Solo abiertos (sin los cerrados o dados de baja)';
        field.parentElement && (field.parentElement.hidden = metric.value === 'count');
        if (first && !unit.value && w.unit === undefined) unit.value = '';
      };
      app.onchange = () => sync(false); metric.onchange = () => sync(false);
      field.onchange = () => { const a = src.find((x) => x.key === app.value); const f = a && a.fields.find((x) => x.key === field.value); if (f && ['decimal', 'importe'].includes(f.type) && !unit.value) unit.value = '€'; };
      extra = [fld('Aplicación', app), fld('Qué calcular', metric), fld('Campo', field),
        h('div.row', { style: { gap: '10px', alignItems: 'flex-end' } }, h('div.grow', fld('Periodo', period)), h('div.grow', fld('Según la fecha', dateF))),
        condsBox, openLbl, fld('Desglose', groupBy, 'Muestra barras con los 10 mayores (30 si el panel es ancho). Ej.: por casa para ver cuántas personas hay en cada una.'),
        h('div.row', { style: { gap: '10px' } }, h('div.grow', fld('Unidad', unit)), fld('Color', color))];
      setTimeout(() => sync(true));
      read = () => ({ app: app.value, metric: metric.value, field: metric.value === 'count' ? '' : field.value, period: period.value, date_field: dateF.value,
        filter_field: '', filter_value: '', conds: conds ? conds.value() : initConds, only_open: onlyOpen.checked && !openLbl.hidden, group_by: groupBy.value, unit: unit.value, color: color.value });
    } else if (w.type === 'list') {
      const src = (await sources()).filter((a) => !a.parent && a.key !== 'tpv');
      const app = h('select', { id: 'w-app' }, src.map((a) => h('option', { value: a.key, selected: a.key === w.app }, `${a.icon || ''} ${a.name}`)));
      const condsBox = h('div'); const colsBox = h('div.cols-pick', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px 14px' } });
      const sort = h('select', { id: 'w-sort' }); const dir = h('select', { id: 'w-dir' }, h('option', { value: 'desc', selected: w.dir !== 'asc' }, 'De más reciente a más antiguo / de mayor a menor'), h('option', { value: 'asc', selected: w.dir === 'asc' }, 'Al revés'));
      const limit = h('input', { id: 'w-limit', type: 'number', min: 3, max: 50, value: w.limit || 10 });
      const onlyOpen = h('input', { type: 'checkbox', checked: w.only_open !== false && (w.only_open || !w.app) }); const openLbl = h('label.check', onlyOpen, 'Solo abiertos');
      let conds = null; let colChecks = [];
      const syncL = async (first) => {
        const a = src.find((x) => x.key === app.value) || src[0]; if (!a) return;
        openLbl.hidden = !a.has_status; openLbl.lastChild.textContent = `Solo ${(a.open_label || 'abiertos').toLowerCase()}`;
        clear(condsBox, h('p.muted.small', 'Cargando campos…'));
        const m = await appMeta(a.key);
        const t = await filterTargets(m);
        conds = conditionsEditor(t, first ? (w.conds || []) : [], { title: 'Condiciones', hint: 'Ej.: Casa es Casa Norte · Estado es Voluntario' });
        clear(condsBox, conds.el);
        const usable = m.fields.filter((f) => !['password', 'signature', 'image', 'file', 'qr', 'textarea', 'link', 'group'].includes(f.type));
        const curCols = first && w.columns && w.columns.length ? w.columns : [m.app.title_field].filter(Boolean);
        colChecks = [['_center', 'Centro'], ...usable.map((f) => [f.key, f.label])].map(([k, l]) => { const cb = h('input', { type: 'checkbox', value: k, checked: curCols.includes(k) }); return [cb, h('label.check.small', cb, l)]; });
        clear(colsBox, colChecks.map((x) => x[1]));
        const sortable2 = usable.filter((f) => ['date', 'datetime', 'number', 'decimal', 'miles', 'importe', 'text', 'select', 'lookup'].includes(f.type));
        clear(sort, h('option', { value: 'updated_at', selected: (first ? w.sort : '') === 'updated_at' }, 'Última modificación'), h('option', { value: 'created_at', selected: (first ? w.sort : '') === 'created_at' }, 'Fecha de alta'),
          sortable2.map((f) => h('option', { value: f.key, selected: (first ? w.sort : '') === f.key }, f.label)));
      };
      app.onchange = () => syncL(false);
      extra = [fld('Aplicación', app), condsBox, openLbl, h('div.field', h('label', 'Columnas (hasta 6)'), colsBox),
        h('div.row', { style: { gap: '10px', alignItems: 'flex-end' } }, h('div.grow', fld('Ordenar por', sort)), h('div.grow', fld('Orden', dir))), fld('Cuántos mostrar', limit)];
      setTimeout(() => syncL(true));
      read = () => ({ app: app.value, conds: conds ? conds.value() : (w.conds || []), only_open: onlyOpen.checked && !openLbl.hidden,
        columns: colChecks.filter(([cb]) => cb.checked).map(([cb]) => cb.value).slice(0, 6), sort: sort.value, dir: dir.value, limit: Number(limit.value) || 10 });
    } else if (w.type === 'tpv' || (w.type === 'kpi' && w.app === 'tpv')) {
      if (w.type === 'kpi') Object.assign(w, asTpv(w));
      let tc = { terminals: [] }; try { tc = await api('/tpv/config'); } catch { /* sin acceso */ }
      const terms = tc.terminals || [];
      const view = h('select', { id: 'w-view' }, Object.entries(TPV_VIEWS).map(([k, l]) => h('option', { value: k, selected: (w.view || 'total') === k }, l)));
      const metric = h('select', { id: 'w-metric' }, Object.entries(TPV_METRICS).map(([k, l]) => h('option', { value: k, selected: (w.metric || 'net') === k }, l)));
      const period = h('select', { id: 'w-period' }, Object.entries(PERIODS).filter(([k]) => k !== 'next30').map(([k, l]) => h('option', { value: k, selected: (w.period ?? 'today') === k }, l)));
      const groupBy = h('select', { id: 'w-group' }, Object.entries(TPV_GROUPS).map(([k, l]) => h('option', { value: k, selected: (w.group_by || '') === k }, l)));
      const centers = [...new Map(terms.filter((t) => t.center_id).map((t) => [t.center_id, t.center_name])).entries()];
      const center = h('select', { id: 'w-center' }, h('option', { value: '' }, 'Todos los centros'), centers.map(([id, n]) => h('option', { value: id, selected: Number(w.center) === id }, n)));
      const checks = terms.map((t) => { const cb = h('input', { type: 'checkbox', value: t.id, checked: (w.terminals || []).includes(t.id) }); return [cb, h('label.check.small', cb, ` ${t.name}${t.center_name ? ` (${t.center_name})` : ''}${t.active ? '' : ' · desactivada'}`)]; });
      const termsBox = h('div.field', h('label', 'Cajas (terminales)'), h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px 14px' } }, checks.map((x) => x[1])),
        h('div.help', 'Sin marcar ninguna: todas las que puedes ver (también las que se creen más adelante).'));
      const limit = h('input', { id: 'w-limit', type: 'number', min: 3, max: 50, value: w.limit || 10 });
      const color = h('input', { id: 'w-color', type: 'color', value: w.color || '#16a34a' });
      const fMetric = fld('Qué calcular', metric); const fGroup = fld('Desglose', groupBy, 'Barras con cada caja, forma de pago, tipo de IVA…; la hora y el día salen en orden. Un panel ancho enseña más.');
      const fPeriod = fld('Periodo', period); const fLimit = fld('Cuántos mostrar', limit); const fColor = fld('Color', color);
      const syncT = () => {
        const v = view.value;
        fMetric.hidden = fGroup.hidden = fColor.hidden = v !== 'total'; fPeriod.hidden = v === 'cajas'; fLimit.hidden = v !== 'tickets';
        [...groupBy.options].forEach((o) => { o.disabled = o.value === 'method' && TPV_NO_PAY.includes(metric.value); });
        if (groupBy.selectedOptions[0] && groupBy.selectedOptions[0].disabled) groupBy.value = '';
      };
      view.onchange = syncT; metric.onchange = syncT; setTimeout(syncT);
      extra = terms.length ? [fld('Qué mostrar', view), fMetric, fPeriod, fGroup, termsBox, centers.length > 1 ? fld('Centro', center) : null, fLimit, fColor].filter(Boolean)
        : [h('p.muted', 'Todavía no hay terminales en el TPV (o no puedes ver ninguno).')];
      read = () => ({ type: 'tpv', app: 'tpv', view: view.value, metric: metric.value, period: period.value, group_by: groupBy.value,
        terminals: checks.filter(([cb]) => cb.checked).map(([cb]) => Number(cb.value)), center: center.value ? Number(center.value) : null, limit: Number(limit.value) || 10, color: color.value });
    } else if (w.type === 'due') {
      const days = h('input', { id: 'w-days', type: 'number', min: 1, max: 365, value: w.days || 30 });
      extra = [fld('Días hacia adelante', days, 'Se basan en los avisos por fecha de cada aplicación (Apps y campos → Avisos automáticos).')];
      read = () => ({ days: Number(days.value) || 30 });
    } else if (w.type === 'note') {
      const text = h('textarea', { id: 'w-text', rows: 5, value: w.text || '' });
      extra = [fld('Texto', text)];
      read = () => ({ text: text.value });
    }
    return new Promise((done) => {
      let ok = false;
      const m = modal({ title: `${TYPES[asTpv(w).type][0]} ${isNew ? 'Nuevo panel' : 'Panel'}: ${TYPES[asTpv(w).type][1]}`, size: 'sm',
        content: h('div.stack', fld('Título', title), ...extra, fld('Tamaño', size)),
        footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
          const vals = read();
          if (w.type === 'kpi' && vals.metric !== 'count' && !vals.field) return toast('Elige el campo numérico (o «Número de registros»)', 'error');
          if (['kpi', 'list'].includes(w.type) && !vals.app) return toast('Elige la aplicación', 'error');
          Object.assign(w, vals, { title: title.value.trim(), size: size.value });
          if (isNew) widgets.push(w);
          ok = true; m.close(); await save(); draw();
        } }, 'Guardar')],
        onClose: () => done(ok) });
    });
  }

  draw();
}

/** Texto claro del vencimiento: «Vence hoy», «Vence en 11 días», «Venció hace 3 días». */
export const dueWhen = (it) => (it.days === 0 ? 'Vence hoy' : it.days < 0 ? `Venció hace ${-it.days} día${it.days === -1 ? '' : 's'}` : `Vence en ${it.days} día${it.days === 1 ? '' : 's'}`);
const dueCls = (it) => (it.days < 0 ? 'danger' : it.days <= 7 ? 'warn' : '');

/**
 * Vencimientos agrupados por registro (un vehículo con varias fechas sale una sola vez, con cada fecha debajo).
 * Cada línea dice qué vence (campo y apartado), cuándo y la fecha.
 */
export function dueGroups(items, after) {
  const groups = new Map();
  for (const it of items) {
    const k = `${it.link_app}:${it.link_record}`;
    if (!groups.has(k)) groups.set(k, { first: it, list: [] });
    groups.get(k).list.push(it);
  }
  return [...groups.values()].map(({ first, list }) => h('div.due-row',
    h('span.ico', { 'aria-hidden': 'true' }, first.app_icon || '📅'),
    h('div.grow',
      h('div', h('a', { href: '#/app/' + first.link_app, onclick: (e) => { e.preventDefault(); openDue(first); } }, h('strong', first.main_title || first.title)),
        first.center ? h('span.muted.small', ` · ${first.center}`) : null),
      h('ul.due-items', list.map((it) => h('li', { title: `Aviso «${it.rule}»` },
        h('span.chip', { class: dueCls(it) }, dueWhen(it)), ' ',
        h('span.grow', h('strong', fmtDate(it.date)), ` · ${it.field_label || it.rule}`, it.sub_app ? h('span.muted', ` (${it.sub_app}${it.item_title ? ': ' + it.item_title : ''})`) : null),
        it.can_done ? h('button.btn.sm', { type: 'button', 'aria-label': `Marcar como hecho: ${it.field_label || it.rule} de ${it.main_title || it.title}`,
          onclick: () => markDone(it, after) }, '✔ Hecho') : null))))));
}

/**
 * Marca un vencimiento como hecho: deja de salir y de avisar. Opcionalmente pone ya la nueva fecha
 * (p. ej. la de la próxima ITV), que volverá a avisar cuando se acerque.
 */
export function markDone(it, after) {
  const label = it.field_label || it.rule;
  const nd = h('input', { id: 'dd-new', type: 'date', min: new Date().toISOString().slice(0, 10) });
  const note = h('input', { id: 'dd-note', maxLength: 300, placeholder: 'Opcional: taller, nº de factura, quién lo hizo…' });
  const m = modal({ title: `✔ ${label}: hecho`, size: 'sm',
    content: h('div.stack',
      h('p', h('strong', it.main_title || it.title), it.item_title ? ` · ${it.item_title}` : '', h('br'), h('span.muted.small', `${label} del ${fmtDate(it.date)} (${dueWhen(it).toLowerCase()})`)),
      h('div.field', h('label', { for: 'dd-new' }, `Nueva fecha de «${label}» (opcional)`), nd,
        h('div.help', 'Si la pones, se guarda en la ficha y avisará de nuevo cuando se acerque. Si no, este vencimiento deja de salir y de avisar.')),
      h('div.field', h('label', { for: 'dd-note' }, 'Nota'), note)),
    footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
      try {
        if (nd.value) await api(`/apps/${it.app_key}/records/${it.rec_id}`, { method: 'PUT', body: { data: { [it.date_field]: nd.value } } });
        await api('/apps/_due/done', { method: 'POST', body: { rule_id: it.rule_id, record_id: it.rec_id, due: it.date, note: note.value } });
        m.close();
        toast(nd.value ? `Hecho. Nueva fecha de «${label}»: ${fmtDate(nd.value)}` : 'Hecho: ya no saldrá ni avisará', 'ok');
        after && after();
      } catch (e) { toastErr(e); }
    } }, '✔ Marcar como hecho')] });
}
export function openDue(it) {
  // subapartado (p. ej. una revisión): la ficha del vehículo, en su pestaña
  try { sessionStorage.setItem('openRec', JSON.stringify({ app: it.link_app, id: it.link_record, tab: it.app_key && it.app_key !== it.link_app ? it.app_key : null })); } catch { /* nada */ }
  location.hash = '#/app/' + it.link_app;
}
