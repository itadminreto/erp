// Inicio configurable: cada usuario elige sus paneles (totales de una app, próximos vencimientos, avisos, accesos…),
// los mueve arrastrando y los quita. Los datos respetan siempre sus permisos (solo cuenta lo que puede ver).
import { api, h, clear, toast, toastErr, modal, confirmDlg, sortable, state, fmtDate, announce, dropdown, debounce } from './core.js';
import { ico } from './icons.js';
import { avisosHomeCard } from './notifications.js';
import { renderSystemPanel } from './system.js';
import { filterTargets, conditionsEditor, toQS as condQS, describe as condText } from './filters.js';

export const PERIODS = { '': 'Todo', today: 'Hoy', week: 'Esta semana', month: 'Este mes', prev_month: 'Mes anterior', year: 'Este año', last30: 'Últimos 30 días', next30: 'Próximos 30 días' };
const METRICS = { count: 'Número de registros', sum: 'Suma de', avg: 'Media de', min: 'Mínimo de', max: 'Máximo de' };
const SIZES = { sm: 'Pequeño (¼)', md: 'Mediano (½)', lg: 'Ancho (fila entera)' };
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
// icono de línea y color de cada tipo de panel (galería, marco al personalizar y configuración)
const TYPE_LOOK = { kpi: ['chart-column', '#4f46e5'], list: ['list', '#0891b2'], due: ['calendar-clock', '#d97706'], avisos: ['bell', '#dc2626'],
  apps: ['layout-grid', '#7c3aed'], voice: ['phone', '#059669'], note: ['sticky-note', '#ca8a04'], system: ['monitor', '#475569'], tpv: ['shopping-cart', '#16a34a'] };
const typeIco = (t, big) => { const [n, c] = TYPE_LOOK[t] || ['layout-dashboard', '#4f46e5']; return h('span.wt-ico', { class: big ? 'big' : '', style: { '--c': c }, 'aria-hidden': 'true' }, ico(n)); };
const CHARTS = { bars: 'Barras', donut: 'Circular', columns: 'Columnas' };
const CHART_PAL = ['#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#14b8a6', '#ef4444'];
const chartColor = (w, i) => (i === 0 ? (w.color || '#4f46e5') : CHART_PAL[(i - 1) % CHART_PAL.length]);
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** 1.234 → «1,2 mil»; 1.234.567 → «1,2 M»: para las etiquetas de las columnas. */
const compact = (v) => { const a = Math.abs(v); return a >= 1e6 ? `${num(v / 1e6, 1)} M` : a >= 1e4 ? `${num(v / 1e3, 0)} mil` : num(v, a < 10 && v % 1 ? 1 : 0); };
const SIZE_SHORT = { sm: ['¼', 'Pequeño (un cuarto de fila)'], md: ['½', 'Mediano (media fila)'], lg: ['1', 'Ancho (toda la fila)'] };
const COLORS = ['#4f46e5', '#0891b2', '#0d9488', '#16a34a', '#ca8a04', '#d97706', '#dc2626', '#db2777', '#7c3aed', '#475569'];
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
  let sections = cfg.sections !== false; // títulos por programa (Vehículos, TPV…) encima de sus paneles
  let added = Array.isArray(cfg.added) ? cfg.added : []; // paneles nuevos que ya se añadieron una vez a un inicio guardado
  const grid = h('div.dash-grid');
  const save = async () => {
    try { const r = await api('/apps/_home', { method: 'PUT', body: { widgets, sections, added } }); widgets = r.widgets; added = r.added || added; } catch (e) { toastErr(e); }
  };
  // un inicio guardado antes de tener el TPV (o sin nada de él) recibe una vez «Ventas de hoy por caja»; si se quita, no vuelve
  if (cfg.widgets && !added.includes('tpv_today') && !widgets.some((w) => w.app === 'tpv')) {
    let tpv = null; try { tpv = (await sources()).find((a) => a.key === 'tpv'); } catch { /* sin datos */ }
    if (tpv) {
      const d = (tpv.home || []).find((w) => w.type === 'tpv' && (w.view || 'total') === 'total' && w.period === 'today')
        || { type: 'tpv', app: 'tpv', view: 'total', metric: 'net', period: 'today', group_by: 'terminal', size: 'sm', title: 'Ventas de hoy por caja' };
      const at = widgets.findIndex((w) => ['voice', 'apps', 'note'].includes(w.type));
      widgets.splice(at < 0 ? widgets.length : at, 0, { ...d, id: uid() });
    }
    added = [...added, 'tpv_today']; await save();
  }
  const setEditing = (on) => { editing = on; draw(); announce(editing ? 'Personalizando el inicio: añade, mueve o quita paneles' : 'Inicio guardado'); };
  const editBtn = h('button.btn', { onclick: () => setEditing(true) }, '✎ Personalizar');
  const reset = async () => {
    if (!(await confirmDlg('¿Volver al inicio por defecto? Se quitan tus paneles.'))) return;
    await api('/apps/_home', { method: 'PUT', body: { reset: true } }).catch(toastErr);
    widgets = await defaults(); draw();
  };
  // super admin: los paneles de una app pasan a ser el inicio por defecto de quien use ese programa
  const progDefault = async () => {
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
  };
  const moreBtn = dropdown(h('button.btn', { title: 'Más opciones', 'aria-label': 'Más opciones del inicio' }, '⋯'), [
    state.me.is_superadmin ? { label: '🏠 Usar como inicio de un programa…', onclick: progDefault } : null,
    { label: '↺ Restablecer el inicio por defecto', onclick: reset, danger: true },
  ]);
  // barra fija mientras se personaliza
  const editBar = h('div.dash-editbar', { role: 'region', 'aria-label': 'Personalizar el inicio' },
    h('span.dash-editbar-ico', { 'aria-hidden': 'true' }, ico('layout-dashboard')),
    h('div.grow', h('strong', 'Personalizando tu inicio'),
      h('div.muted.small', 'Arrastra los paneles por el asa para ordenarlos. Los cambios se guardan solos.')),
    h('label.dash-secsw', { title: 'Con títulos, los paneles de cada programa van juntos bajo su nombre y cada programa empieza en una fila nueva. Sin títulos, todos los paneles van seguidos.' },
      h('input', { type: 'checkbox', checked: sections, onchange: (e) => { sections = e.target.checked; save(); } }), h('span', 'Títulos por programa')),
    h('div.btn-group', h('button.btn', { onclick: () => addWidget() }, '＋ Añadir panel'), moreBtn,
      h('button.btn.primary', { onclick: () => setEditing(false) }, '✔ Listo')));
  // cabecera: saludo según la hora, fecha y empresa
  const now = new Date();
  const hello = now.getHours() < 6 ? 'Buenas noches' : now.getHours() < 14 ? 'Buenos días' : now.getHours() < 21 ? 'Buenas tardes' : 'Buenas noches';
  const today = now.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  // como en Roles: cabecera en tarjeta; a la izquierda el índice del inicio (programas y paneles, con su número) y a la derecha los paneles
  const initials = state.me.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const index = h('div.rl-items');
  const side = h('aside.rl-list.home-side', { 'aria-label': 'Índice del inicio' }, h('div.ad-group', 'En tu inicio'), index);
  clear(content,
    h('div.card.rl-card.rl-headcard.home-headcard', h('div.rl-head', h('span.rl-av.big.home-av', { 'aria-hidden': 'true' }, initials),
      h('div.rl-head-t', h('div.home-date', today.charAt(0).toUpperCase() + today.slice(1)), h('h1.ad-title', `${hello}, ${state.me.name.split(' ')[0]}`),
        h('span.muted', company ? `🏢 ${company.name}` : 'Sin empresa asignada')),
      h('div.rl-head-a', editBtn))),
    h('div.rl-layout.home-layout', side, h('section.rl-editor.home-main', editBar, grid)));
  let sorter = null;

  function draw() {
    editBtn.hidden = editing; editBar.hidden = !editing;
    grid.classList.toggle('editing', editing);
    if (sorter) { sorter.destroy(); sorter = null; }
    // títulos de sección: agrupan los paneles seguidos de un mismo programa (Fichas, Pre-ingresos…) y los accesos
    const items = [], entries = []; let prev = null;
    for (const w of widgets) {
      const sec = editing || !sections ? null : sectionOf(w);
      let cur = prev;
      if (sec && sec.key !== (prev && prev.key)) { cur = sec; sec.n = 0; items.push(sec.el); if (!entries.some((e) => e.key === sec.key)) entries.push({ key: sec.key, el: sec.el, ...sec.idx }); }
      if (sec) cur.n++;
      const el = card(w, () => {
        const e = entries.find((x) => x.el === el); if (e && e.btn) e.btn.remove();
        if (sec && --cur.n === 0) { // el programa se ha quedado sin paneles (sin permiso, sin cajas…): fuera también su título
          cur.el.remove(); const s2 = entries.find((x) => x.el === cur.el); if (s2 && s2.btn) s2.btn.remove();
        }
      });
      const t = w.title || TYPES[w.type][1]; // paneles con el mismo nombre (notas repetidas…) salen una vez en el índice
      if (!sec && !entries.some((e) => !e.el.classList.contains('dash-sec') && e.title === t)) entries.push({ key: w.id, el, title: t, av: typeIco(w.type), n: w.type === 'avisos' ? (state.notif ? state.notif.unread : 0) : null });
      prev = sec ? cur : null; items.push(el);
    }
    clear(index, entries.map((e) => (e.btn = h('button.rl-item', { type: 'button', onclick: () => e.el.isConnected && e.el.scrollIntoView({ behavior: 'smooth', block: 'start' }) },
      h('span.rl-av.home-ix-av', { 'aria-hidden': 'true', style: e.color ? { background: e.color + '22' } : null }, e.av), h('span.rl-it', h('strong', e.title), e.sub ? h('span', e.sub) : null),
      e.n ? h('span.sec-n', String(e.n)) : null))));
    side.hidden = editing || !entries.length; // al personalizar, los paneles ocupan todo el ancho
    if (side.parentNode) side.parentNode.classList.toggle('no-side', side.hidden);
    // al personalizar: una tarjeta más para añadir
    if (editing) items.push(h('button.dash-add', { type: 'button', onclick: () => addWidget() }, h('span.dash-add-ico', { 'aria-hidden': 'true' }, ico('plus')), h('strong', 'Añadir panel'),
      h('span.muted.small', 'Totales, listas, vencimientos, notas…')));
    clear(grid, items);
    if (!widgets.length && !editing) grid.append(h('div.card.empty', h('p', 'No tienes paneles.'), h('button.btn.primary', { onclick: () => { editing = true; addWidget(); } }, '＋ Añadir panel')));
    if (editing) {
      sorter = sortable(grid, { handle: '.dash-handle', draggable: '.dash-w', onEnd: () => {
        const order = [...grid.children].map((el) => el.dataset.id).filter(Boolean);
        widgets.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)); save();
      } });
    }
  }

  function sectionOf(w) {
    if (w.app && ['kpi', 'list', 'tpv'].includes(w.type)) {
      const a = (state.apps || []).find((x) => x.key === w.app);
      if (!a) return { key: 'app:' + w.app, el: h('div.dash-sec'), idx: { title: w.app, av: '📁' } };
      return { key: 'app:' + w.app, idx: { title: a.name, av: a.icon || '📁', color: a.color || '#4f46e5', n: a.count || null }, el: h('div.dash-sec', h('span.dash-sec-ico', { style: { background: (a.color || '#4f46e5') + '22' }, 'aria-hidden': 'true' }, a.icon || '📁'),
        h('h2', a.name), h('span.dash-sec-line'), h('a.dash-sec-go', { href: '#/app/' + a.key }, `Abrir ${a.name.toLowerCase()} →`)) };
    }
    if (w.type === 'apps') return { key: 'apps', idx: { title: 'Tus aplicaciones', av: '🗂' }, el: h('div.dash-sec', h('span.dash-sec-ico', { 'aria-hidden': 'true' }, '🗂'), h('h2', 'Tus aplicaciones'), h('span.dash-sec-line')) };
    if (w.type === 'voice' && ctx.voiceButtons()) return { key: 'voice', idx: { title: 'Recogida por voz', av: '📞' }, el: h('div.dash-sec', h('span.dash-sec-ico', { 'aria-hidden': 'true' }, '📞'), h('h2', 'Recogida por voz'), h('span.dash-sec-line')) };
    return null;
  }

  function card(w, onGone) {
    const body = h('div.dash-body');
    const el = h('section.dash-w', { class: `s-${w.size || 'lg'} t-${w.type}`, dataset: { id: w.id }, 'aria-label': w.title || TYPES[w.type][1] });
    const move = (d) => { const i = widgets.indexOf(w); const j = i + d; if (j < 0 || j >= widgets.length) return; widgets.splice(i, 1); widgets.splice(j, 0, w); save(); draw(); };
    if (editing) {
      const name = w.title || TYPES[w.type][1];
      const resize = (k) => { w.size = k; save(); draw(); };
      const sizeSeg = h('div.dash-size', { role: 'group', 'aria-label': 'Tamaño' }, Object.entries(SIZE_SHORT).map(([k, [l, t]]) =>
        h('button', { type: 'button', class: (w.size || 'lg') === k ? 'on' : '', title: t, 'aria-label': t, 'aria-pressed': String((w.size || 'lg') === k), onclick: () => resize(k) }, l)));
      el.append(h('div.dash-ed-h',
        h('span.dash-handle', { title: 'Arrastra para mover', 'aria-hidden': 'true' }, ico('grip-vertical')),
        typeIco(w.type),
        h('div.dash-ed-t', h('strong', { title: name }, name), name !== TYPES[w.type][1] ? h('span', TYPES[w.type][1]) : null),
        sizeSeg,
        h('button.btn.sm.ghost.dash-ib', { title: 'Configurar', 'aria-label': `Configurar ${name}`, onclick: () => editWidget(w) }, ico('settings')),
        dropdown(h('button.btn.sm.ghost.dash-ib', { title: 'Más', 'aria-label': `Más opciones de ${name}` }, ico('ellipsis')), [
          { label: '↑ Mover antes', onclick: () => move(-1) }, { label: '↓ Mover después', onclick: () => move(1) }, '-',
          { label: '🗑 Quitar del inicio', danger: true, onclick: () => { widgets = widgets.filter((x) => x !== w); save(); draw(); toast(`Quitado: ${name}`, 'ok'); } }])));
    }
    el.append(body);
    fill(w, body).catch((e) => {
      // sin empresa o sin esa aplicación (instalación recién hecha, programa sin instalar): fuera de la edición no se enseña
      if (!editing && (!state.companyId || e.status === 404 || e.status === 403)) { el.remove(); onGone && onGone(); return; }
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
  /** Gráfico circular (anillo) del desglose: el total en el centro y la leyenda con valor y %; lo que no cabe va a «Otros». */
  function donut(w, groups, total, fmtV, first) {
    const pos = groups.filter((g) => g.value > 0);
    const top = pos.slice(0, Math.min(first, 7));
    const rest = pos.slice(top.length).reduce((a, g) => a + g.value, 0);
    const parts = [...top.map((g, i) => ({ ...g, color: chartColor(w, i) })), ...(rest > 0 ? [{ label: `Otros (${pos.length - top.length})`, value: rest, color: '#94a3b8' }] : [])];
    const sum = parts.reduce((a, g) => a + g.value, 0) || 1;
    const R = 42, C = 2 * Math.PI * R, gap = parts.length > 1 ? 1.2 : 0;
    let off = 0;
    const segs = parts.map((g) => {
      const len = (g.value / sum) * C;
      const seg = `<circle r="${R}" cx="50" cy="50" fill="none" stroke="${g.color}" stroke-width="13" stroke-dasharray="${Math.max(len - gap, 0.01).toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}"><title>${esc(g.label)}: ${esc(fmtV(g.value))}</title></circle>`;
      off += len; return seg;
    }).join('');
    const ring = h('div.ch-donut', { role: 'img', 'aria-label': parts.map((g) => `${g.label}: ${fmtV(g.value)}`).join(', ') });
    ring.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true"><circle r="${R}" cx="50" cy="50" fill="none" stroke="var(--surface-2)" stroke-width="13"/><g transform="rotate(-90 50 50)">${segs}</g></svg>`;
    ring.append(h('div.ch-donut-c', h('b', `${num(parts[0].value / (total || sum) * 100, 0)} %`), h('small', { title: parts[0].label }, parts[0].label)));
    return h('div.ch-wrap.donut', ring, h('ul.ch-legend', parts.map((g) => h('li', { title: `${g.label}: ${fmtV(g.value)}` },
      h('i', { style: { background: g.color } }), h('span.ch-l', g.label), h('span.ch-v', fmtV(g.value)), h('small', `${num(g.value / (total || sum) * 100, 0)} %`)))));
  }
  /** Gráfico de columnas del desglose, en el orden que llega (horas y días en orden). */
  function columns(w, groups, fmtV, first) {
    const list = groups.slice(0, Math.max(first, 6));
    const hi = Math.max(...list.map((g) => Math.abs(g.value)), 1);
    return h('div.ch-cols', { role: 'img', 'aria-label': list.map((g) => `${g.label}: ${fmtV(g.value)}`).join(', '), style: { '--n': list.length } },
      list.map((g, i) => h('div.ch-col', { title: `${g.label}: ${fmtV(g.value)}` },
        h('span.ch-col-v', compact(g.value)),
        h('span.ch-col-bar', h('i', { style: { height: `${Math.max(3, Math.abs(g.value) / hi * 100)}%`, background: i === 0 ? 'var(--c)' : 'color-mix(in srgb, var(--c) 62%, var(--surface))' } })),
        h('span.ch-col-l', g.label))));
  }
  /** Comparación con el periodo anterior, minigráfica y barras del desglose de un panel de totales. */
  function kpiExtras(w, r, fmtV) {
    // comparación con el periodo anterior
    let trend = null;
    if (r.prev !== undefined && !r.prev && r.value) {
      // sin nada en el periodo anterior: no hay porcentaje que dar
      trend = h('div.kpi2-trend', h('span.muted', `Sin datos en ${r.prev_label} para comparar`));
    } else if (r.prev !== undefined && (r.prev || r.value)) {
      const diff = r.value - r.prev;
      const pct = r.prev ? (diff / Math.abs(r.prev)) * 100 : null;
      const dir = Math.abs(diff) < 1e-9 ? 'flat' : diff > 0 ? 'up' : 'down';
      trend = h('div.kpi2-trend',
        h('span.kpi2-delta', { class: dir }, dir === 'flat' ? '＝ igual' : `${dir === 'up' ? '▲' : '▼'} ${pct === null ? 'nuevo' : `${num(Math.abs(pct), Math.abs(pct) < 10 ? 1 : 0)} %`}`),
        h('span.muted', `vs ${r.prev_label} (${fmtV(r.prev)})`));
    }
    // minigráfica de los últimos 6 periodos
    let spark = null;
    if (r.series && r.series.length > 1 && r.series.filter((x) => Number(x.value)).length > 1) {
      const vals = r.series.map((x) => x.value); const hi = Math.max(...vals, 0); const lo = Math.min(...vals, 0); const span = hi - lo || 1;
      const pts = vals.map((v, i) => [(i / (vals.length - 1)) * 100, 36 - ((v - lo) / span) * 32]);
      const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
      const gid = 'g' + String(w.id).replace(/[^A-Za-z0-9_-]/g, '');
      spark = h('div.kpi2-spark', { role: 'img', 'aria-label': `Evolución: ${r.series.map((x) => fmtV(x.value)).join(', ')}`, title: r.series.map((x) => `${fmtDate(x.from)}: ${fmtV(x.value)}`).join('\n') });
      spark.innerHTML = `<svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".28"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>`
        + `<path d="${line} L100,40 L0,40 Z" fill="url(#${gid})"/><path d="${line}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`
        + '</svg>';
      // punto final (aparte, para que no se deforme al estirar la gráfica)
      spark.append(h('i.kpi2-dot', { style: { left: `${pts[pts.length - 1][0]}%`, top: `${(pts[pts.length - 1][1] / 40) * 100}%` } }));
    }
    // desglose: sin las filas a cero; las primeras a la vista y el resto con «Ver más»
    const groups = (r.groups || []).filter((g) => Number(g.value));
    const zeros = (r.groups || []).length - groups.length;
    const max2 = Math.max(...groups.map((g) => Math.abs(g.value)), 1);
    const total = groups.reduce((a, g) => a + Number(g.value), 0);
    const share = w.metric === 'count' || w.metric === 'sum' || w.metric === undefined;
    const first = { sm: 5, md: 8, lg: 12 }[w.size || 'sm'] || 5;
    const row = (g, i) => h('div.kpi2-bar', { class: i >= first ? 'more' : '', hidden: i >= first, title: `${g.label}: ${fmtV(g.value)}` },
      h('div.kpi2-bar-h', h('span.kpi2-lbl', g.label),
        h('span.kpi2-num', fmtV(g.value), share && total > 0 ? h('small', `${num(g.value / total * 100, 0)} %`) : null)),
      h('span.kpi2-track', h('i', { style: { width: `${Math.max(2, Math.abs(g.value) / max2 * 100)}%` } })));
    let bars = null;
    const chart = CHARTS[w.chart] ? w.chart : 'bars';
    if (groups.length && chart === 'donut') bars = donut(w, groups, total, fmtV, first);
    else if (groups.length && chart === 'columns') bars = columns(w, groups, fmtV, first);
    else if (groups.length) {
      bars = h('div.kpi2-bars', groups.map(row));
      const extra = groups.length - first;
      if (extra > 0) {
        const btn = h('button.kpi2-more', { type: 'button', 'aria-expanded': 'false', onclick: () => {
          const open = btn.getAttribute('aria-expanded') !== 'true';
          bars.querySelectorAll('.kpi2-bar.more').forEach((x) => { x.hidden = !open; });
          btn.setAttribute('aria-expanded', String(open)); btn.textContent = open ? 'Ver menos' : `Ver ${extra} más`;
        } }, `Ver ${extra} más`);
        bars.append(btn);
      }
      if (zeros) bars.append(h('div.kpi2-zero', `${zeros} sin datos`));
    } else if ((r.groups || []).length) bars = h('div.kpi2-zero', 'Ninguno tiene datos todavía');
    return { trend, spark, bars };
  }

  /** Panel del TPV: totales con desglose, estado de las cajas o últimos tickets (de las cajas elegidas o de todas). */
  async function fillTpv(w, body) {
    const box = h('div.card.kpi2', { class: w.view === 'total' || !w.view ? '' : 'dash-list2', style: { '--c': w.color || '#16a34a' } });
    clear(body, box);
    clear(box, h('div.kpi2-skel', h('span'), h('span'), h('span')));
    const r = await api('/tpv/home', { method: 'POST', body: w });
    const scope = r.all ? 'Todas las cajas' : r.terminals.length === 1 ? r.terminals[0].name : `${r.terminals.length} cajas`;
    const open = (tid) => { try { if (tid) localStorage.setItem(`tpvTerminal:${state.companyId || 0}`, JSON.stringify(tid)); } catch { /* nada */ } location.hash = '#/app/tpv'; };
    const head = (title, icon) => h('div.kpi2-top', h('div.kpi2-label', title), h('span.kpi2-ico', { 'aria-hidden': 'true' }, ico(icon)));
    if (r.none) { // la empresa aún no tiene cajas: solo el total (a cero), con el aviso; los demás paneles del TPV no salen
      if (w.view && w.view !== 'total') throw Object.assign(new Error('Sin cajas'), { status: 404 });
      return clear(box, head(w.title || 'Ventas', 'shopping-cart'), h('div.kpi2-value', money(0)),
        h('div.kpi2-foot', h('span', `${w.period ? PERIODS[w.period] : 'Todo el tiempo'} · esta empresa aún no tiene cajas`), h('a', { href: '#/app/tpv' }, 'TPV →')));
    }
    if (w.view === 'cajas') {
      const title = w.title || 'Estado de las cajas';
      const nOpen = r.cajas.filter((x) => x.open && !x.stale).length, nStale = r.cajas.filter((x) => x.stale).length, nClosed = r.cajas.length - nOpen - nStale;
      const today = r.cajas.reduce((a, x) => a + Number(x.today_total || 0), 0), todayN = r.cajas.reduce((a, x) => a + Number(x.today_count || 0), 0);
      const item = (x) => {
        const st = x.stale ? 'danger' : x.open ? 'ok' : 'off';
        const sub = [x.center_name, x.open ? `${x.opened_by || ''} · ${hm(x.opened_at)}` : x.last_closed_at ? `cerró ${x.last_closed_by || ''} el ${dm(x.last_closed_at)}` : 'sin abrir todavía'].filter(Boolean);
        return h('li.dl-item.tpv-it', { class: st, tabindex: 0, role: 'link', title: `Abrir el TPV en ${x.name}`, onclick: () => open(x.id), onkeydown: (e) => { if (e.key === 'Enter') open(x.id); } },
          h('span.dl-av.tpv-av', { 'aria-hidden': 'true' }, ico(x.open ? 'lock-open' : 'lock')),
          h('div.dl-main', h('strong', x.name),
            h('span.tpv-st', x.stale ? `Abierta desde el ${dm(x.opened_at).slice(0, 5)}: sin cerrar` : x.open ? 'Abierta' : 'Cerrada'),
            h('div.dl-sub', sub.map((t) => h('span', t))),
            x.open ? h('div.dl-sub', { title: `Desde que se abrió: ${money(x.session_total)} en ${x.session_sales} ticket${x.session_sales === 1 ? '' : 's'}` }, h('span', `Efectivo en cajón ${money(x.expected_cash)}`)) : null,
            !x.open && x.last_diff ? h('div.dl-sub', h('span.tpv-diff', `Descuadre al cerrar: ${money(x.last_diff)}`)) : null),
          h('div.dl-side.tpv-side', h('b', money(x.today_total)), h('small', `hoy · ${x.today_count} ticket${x.today_count === 1 ? '' : 's'}`)));
      };
      return clear(box, head(title, 'store'),
        h('div.dl-count', h('span.kpi2-value', money(today)), h('span.muted', `vendido hoy · ${todayN} ticket${todayN === 1 ? '' : 's'}`)),
        r.cajas.length ? h('div.due-sum', nOpen ? h('span.due-pill.ok', `${nOpen} abierta${nOpen === 1 ? '' : 's'}`) : null,
          nStale ? h('span.due-pill.danger', `${nStale} sin cerrar de otro día`) : null, nClosed ? h('span.due-pill', `${nClosed} cerrada${nClosed === 1 ? '' : 's'}`) : null) : null,
        r.cajas.length ? h('ul.dl-list', [...r.cajas].sort((a2, b2) => (b2.stale ? 2 : b2.open ? 1 : 0) - (a2.stale ? 2 : a2.open ? 1 : 0)).map(item))
          : h('div.dl-empty', h('span.dl-empty-ico', { 'aria-hidden': 'true' }, ico('store')), h('span', 'No hay cajas activas.')),
        h('div.kpi2-foot', h('span', scope), h('a', { href: '#/app/tpv' }, 'Abrir el TPV →')));
    }
    if (w.view === 'tickets') {
      const title = w.title || 'Últimos tickets';
      const show = async (id) => { const m = await import('./tpv.js'); m.showTicket(id); };
      const item = (t) => {
        const ret = t.kind === 'return';
        const sub = [dm(t.issued_at), r.terminals.length > 1 ? t.terminal_name : '', t.methods.join(' + ')].filter(Boolean);
        return h('li.dl-item.tpv-it', { class: ret ? 'ret' : 'sale', tabindex: 0, role: 'link', title: `Ver el ticket ${t.code}${t.user_name ? ` · ${t.user_name}` : ''}`, onclick: () => show(t.id), onkeydown: (e) => { if (e.key === 'Enter') show(t.id); } },
          h('span.dl-av.tpv-av', { 'aria-hidden': 'true' }, ico(ret ? 'undo-2' : 'receipt-text')),
          h('div.dl-main', h('strong', t.code, ret ? h('span.dl-chip', { style: { '--c': '#dc2626' } }, 'Devolución') : null), h('div.dl-sub', sub.map((x) => h('span', x)))),
          h('div.dl-side.tpv-side', h('b', money(t.total))));
      };
      return clear(box, head(title, 'receipt-text'),
        h('div.dl-count', h('span.kpi2-value', money(r.sum)), h('span.muted', `${num(r.total, 0)} ticket${r.total === 1 ? '' : 's'} · ${w.period ? PERIODS[w.period].toLowerCase() : 'todo el tiempo'}`)),
        r.rows.length ? h('ul.dl-list', r.rows.map(item))
          : h('div.dl-empty', h('span.dl-empty-ico', { 'aria-hidden': 'true' }, ico('receipt-text')), h('span', 'No hay tickets en ese periodo.')),
        h('div.kpi2-foot', h('span', r.total > r.rows.length ? `Mostrando ${r.rows.length} de ${num(r.total, 0)} · ${scope}` : scope), h('a', { href: '#/app/tpv' }, 'Abrir el TPV →')));
    }
    const isMoney = !['count', 'units'].includes(w.metric);
    const fmtV = (v) => (isMoney ? money(v) : num(v, Number.isInteger(Number(v)) ? 0 : 2));
    const { trend, spark, bars } = kpiExtras(w, r, fmtV);
    const title = w.title || `${TPV_METRICS[w.metric] || 'Ventas'}`;
    const context = [w.period ? PERIODS[w.period] : 'Todo el tiempo', scope, w.metric !== 'count' ? `${num(r.count, 0)} ticket${r.count === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
    clear(box,
      head(title, 'shopping-cart'),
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
    // color de una opción (el fijo de la opción; en el estado, abiertos en ámbar/azul y cerrados en verde/gris)
    const PAL = ['#10b981', '#0ea5e9', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#64748b'];
    const closedVals = (meta.closed_values || []).map((x) => String(x).toLowerCase());
    const optColor = (f, v) => {
      if (f.options.colors && f.options.colors[v]) return f.options.colors[v];
      const ch = f.options.choices || [];
      if (f.key === meta.app.status_field && closedVals.length) {
        const closed = ch.filter((c) => closedVals.includes(c.toLowerCase())), opn = ch.filter((c) => !closedVals.includes(c.toLowerCase()));
        if (closed.includes(v)) return ['#10b981', '#94a3b8', '#64748b'][closed.indexOf(v) % 3];
        return ['#f59e0b', '#0ea5e9', '#8b5cf6', '#ec4899'][Math.max(0, opn.indexOf(v)) % 4];
      }
      const i = ch.indexOf(v); return i < 0 ? '#94a3b8' : PAL[i % PAL.length];
    };
    const color = src.color || meta.app.color || '#4f46e5';
    const [main, ...rest] = cols;
    const chipKeys = rest.filter((k) => k !== '_center' && byKey[k] && byKey[k].type === 'select');
    const subKeys = rest.filter((k) => !chipKeys.includes(k));
    const initials = (t) => String(t || '?').trim().split(/\s+/).filter((x) => /[\p{L}\p{N}]/u.test(x)).slice(0, 2).map((x) => x[0]).join('').toUpperCase() || '·';
    const open = (row) => { location.hash = `#/app/${w.app}/${row.id}`; };
    const item = (row) => {
      const title = cell(row, main) || `Nº ${row.number}`;
      const sub = subKeys.map((k) => { const v = cell(row, k); return v ? h('span', { title: lbl(k) }, v) : null; }).filter(Boolean);
      const chips = chipKeys.map((k) => { const v = cell(row, k); return v ? h('span.dl-chip', { style: { '--c': optColor(byKey[k], v) }, title: lbl(k) }, v) : null; }).filter(Boolean);
      return h('li.dl-item', { tabindex: 0, role: 'link', 'aria-label': `Abrir ${title}`, onclick: () => open(row), onkeydown: (e) => { if (e.key === 'Enter') open(row); } },
        h('span.dl-av', { 'aria-hidden': 'true' }, initials(title)),
        h('div.dl-main', h('strong', { title }, title), sub.length ? h('div.dl-sub', sub) : null),
        chips.length ? h('div.dl-side', chips) : null,
        h('span.dl-go', { 'aria-hidden': 'true' }, ico('chevron-down')));
    };
    let condTxt = [];
    if ((w.conds || []).length) { try { const t = await filterTargets(meta); condTxt = w.conds.map((c) => condText(c, t)).filter(Boolean); } catch { /* nada */ } }
    const context = [...condTxt, w.only_open ? `solo ${(src.open_label || 'abiertos').toLowerCase()}` : ''].filter(Boolean).join(' · ');
    clear(body, h('div.card.kpi2.dash-list2', { style: { '--c': color } },
      h('div.kpi2-top', h('div.kpi2-label', w.title || src.name), h('span.kpi2-ico', { 'aria-hidden': 'true' }, src.icon || '📋')),
      h('div.dl-count', h('span.kpi2-value', num(r.total, 0)), h('span.muted', `registro${r.total === 1 ? '' : 's'}${context ? ' · ' + context : ''}`)),
      r.rows.length ? h('ul.dl-list', r.rows.map(item))
        : h('div.dl-empty', h('span.dl-empty-ico', { 'aria-hidden': 'true' }, ico('inbox')), h('span', 'No hay registros que cumplan las condiciones.')),
      h('div.kpi2-foot', h('span', r.total > r.rows.length ? `Mostrando ${r.rows.length} de ${num(r.total, 0)}` : r.total ? 'Todos' : ''),
        h('a', { href: '#/app/' + w.app, onclick: () => openWith(w) }, `Ver todos →`))));
  }

  async function fillDue(w, body) {
    const days = w.days || 30;
    const today = new Date();
    const to = new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const r = await api(`/apps/_due?from=${iso(today)}&to=${iso(to)}`);
    // los vencidos también (el aviso sigue hasta que se marca como hecho)
    const past = await api(`/apps/_due?from=2000-01-01&to=${iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1))}`).catch(() => ({ items: [] }));
    const items = [...(past.items || []), ...r.items];
    const n = (f) => items.filter(f).length;
    const late = n((x) => x.days < 0), week = n((x) => x.days >= 0 && x.days <= 7), later = n((x) => x.days > 7);
    clear(body, h('div.card.kpi2.dash-due', { style: { '--c': '#d97706' } },
      h('div.kpi2-top', h('div.kpi2-label', w.title || `Vencimientos · próximos ${days} días`), h('span.kpi2-ico', { 'aria-hidden': 'true' }, ico('calendar-clock'))),
      h('div.dl-count', h('span.kpi2-value', num(items.length, 0)), h('span.muted', items.length === 1 ? 'vencimiento' : 'vencimientos')),
      items.length ? h('div.due-sum', late ? h('span.due-pill.danger', `${late} vencido${late === 1 ? '' : 's'}`) : null,
        week ? h('span.due-pill.warn', `${week} esta semana`) : null, later ? h('span.due-pill', `${later} más adelante`) : null) : null,
      items.length ? h('ul.dl-list.due-home', items.slice(0, 8).map((it) => dueItem(it, () => fillDue(w, body))))
        : h('div.dl-empty', h('span.dl-empty-ico', { 'aria-hidden': 'true' }, ico('circle-check')), h('span', 'Nada vence en ese plazo.')),
      h('div.kpi2-foot', h('span', items.length > 8 ? `Mostrando 8 de ${items.length}` : ''), h('a', { href: '#/avisos?cal=1' }, 'Calendario →'))));
  }

  async function addWidget() {
    // paneles sugeridos según los programas a los que tiene acceso (los que trae cada aplicación y uno por centro)
    let progs = [];
    try { progs = (await sources()).filter((a) => !a.parent); } catch { /* nada */ }
    const sugg = progs.map((a) => ({ a, list: (a.home && a.home.length ? a.home : a.has_status ? [{ type: 'kpi', size: 'sm', app: a.key, metric: 'count', only_open: true, group_by: '_center', title: `${a.name}: ${(a.open_label || 'abiertos').toLowerCase()} por centro` }] : []) }))
      .filter((x) => x.list.length);
    const addOne = async (w0) => { m.close(); widgets.push({ ...w0, id: uid() }); await save(); draw(); toast(`Añadido: ${w0.title || TYPES[w0.type][1]}`, 'ok'); };
    const newOf = async (k) => {
      m.close();
      const w = { id: uid(), type: k, size: ['kpi', 'tpv'].includes(k) ? 'sm' : ['due', 'note', 'list'].includes(k) ? 'md' : 'lg', ...(k === 'tpv' ? { app: 'tpv', view: 'total', metric: 'net', period: 'today', group_by: 'terminal' } : {}) };
      if (['kpi', 'list', 'due', 'note', 'tpv'].includes(k)) await editWidget(w, true); else { widgets.push(w); await save(); draw(); }
    };
    const have = new Set(widgets.map((w) => w.type));
    const types = Object.entries(TYPES).filter(([k]) => (k !== 'system' || state.me.is_superadmin) && (k !== 'tpv' || progs.some((a) => a.key === 'tpv')));
    const typeGrid = h('div.wg-grid', types.map(([k, [, name, desc]]) => h('button.wg-card', { type: 'button', onclick: () => newOf(k) },
      typeIco(k, true), h('span.wg-txt', h('strong', name), h('span', desc), ['avisos', 'apps', 'voice', 'system'].includes(k) && have.has(k) ? h('span.wg-badge', '✔ Ya está en tu inicio') : null))));
    const suggBox = sugg.length ? h('div.wg-sugg', sugg.map(({ a, list }) => h('div.wg-app',
      h('div.wg-app-h', h('span.app-ico', { style: { background: (a.color || '#4f46e5') + '22', color: a.color || '#4f46e5' }, 'aria-hidden': 'true' }, a.icon || '📁'), h('strong', a.name)),
      h('div.wg-chips', list.map((w0) => h('button.wg-chip', { type: 'button', title: 'Añadir al inicio', onclick: () => addOne(w0) },
        typeIco(w0.type), h('span', w0.title || a.name), h('span.wg-plus', { 'aria-hidden': 'true' }, ico('plus')))))))) : null;
    const m = modal({ title: '＋ Añadir panel', size: 'md',
      content: h('div.stack', { style: { gap: '18px' } },
        h('section', h('h3.wg-h', 'Crear un panel'), h('p.muted.small.wg-sub', 'Elige el tipo; después decides de qué aplicación, qué calcula y cómo se ve.'), typeGrid),
        suggBox ? h('section', h('h3.wg-h', 'Listos para añadir'), h('p.muted.small.wg-sub', 'Paneles ya preparados para tus programas: se añaden con un clic y luego puedes cambiarlos.'), suggBox) : null) });
  }

/** Elegir el gráfico del desglose: barras, circular o columnas (botones con dibujo). */
function chartPick(cur) {
  let v = CHARTS[cur] ? cur : 'bars';
  const look = { bars: 'chart-bar', donut: 'chart-pie', columns: 'chart-column' };
  const box = h('div.seg.wf-chart', { role: 'group', 'aria-label': 'Gráfico' }, Object.entries(CHARTS).map(([k, l]) => h('button', { type: 'button', class: v === k ? 'on' : '', 'aria-pressed': String(v === k), dataset: { v: k },
    onclick: () => { v = k; [...box.children].forEach((b) => { b.classList.toggle('on', b.dataset.v === k); b.setAttribute('aria-pressed', String(b.dataset.v === k)); }); box.dispatchEvent(new Event('change', { bubbles: true })); } }, ico(look[k]), l)));
  box.value = () => v;
  return box;
}
  /** Configuración de un panel. Devuelve true si se guarda. */
  async function editWidget(w, isNew = false) {
    const fld = (l, el, help) => h('div.field', h('label', { for: el.id }, l), el, help ? h('div.help', help) : null);
    const title = h('input', { id: 'w-title', value: w.title || '', placeholder: 'Automático' });
    let sizeV = w.size || 'sm';
    const size = h('div.seg.wf-size', { role: 'group', 'aria-label': 'Tamaño' }, Object.entries(SIZES).map(([k, l]) => h('button', { type: 'button', class: sizeV === k ? 'on' : '', 'aria-pressed': String(sizeV === k), dataset: { v: k },
      onclick: (e) => { sizeV = k; [...size.children].forEach((b) => { b.classList.toggle('on', b.dataset.v === k); b.setAttribute('aria-pressed', String(b.dataset.v === k)); }); refresh(); } }, l)));
    // color: muestras y, si se quiere, uno a medida
    const colorPick = (cur, id) => {
      const inp = h('input', { id, type: 'color', value: cur, title: 'Otro color', 'aria-label': 'Otro color' });
      const box = h('div.wf-colors', { role: 'group', 'aria-label': 'Color' });
      const paint = () => [...box.querySelectorAll('.wf-sw')].forEach((b) => { const on = b.dataset.c.toLowerCase() === inp.value.toLowerCase(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      box.append(...COLORS.map((c) => h('button.wf-sw', { type: 'button', style: { background: c }, dataset: { c }, title: c, 'aria-label': `Color ${c}`, onclick: () => { inp.value = c; paint(); refresh(); } })), inp);
      inp.addEventListener('input', paint); setTimeout(paint);
      box.input = inp; return box;
    };
    const sec = (t, ...kids) => h('section.wf-sec', h('h3', t), ...kids.filter(Boolean));
    let refresh = () => {};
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
      const colorBox = colorPick(w.color || '#4f46e5', 'w-color'); const color = colorBox.input;
      let syncChart = null;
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
        if (typeof syncChart === 'function') syncChart();
        openLbl.hidden = !a.has_status;
        openLbl.lastChild.textContent = a.open_label ? `Solo ${a.open_label.toLowerCase()}` : 'Solo abiertos (sin los cerrados o dados de baja)';
        field.parentElement && (field.parentElement.hidden = metric.value === 'count');
        if (first && !unit.value && w.unit === undefined) unit.value = '';
      };
      const chart = chartPick(w.chart);
      const chartF = h('div.field', h('label', 'Gráfico'), chart);
      syncChart = () => { chartF.hidden = !groupBy.value; };
      groupBy.addEventListener('change', syncChart); setTimeout(syncChart);
      app.onchange = () => sync(false); metric.onchange = () => sync(false);
      field.onchange = () => { const a = src.find((x) => x.key === app.value); const f = a && a.fields.find((x) => x.key === field.value); if (f && ['decimal', 'importe'].includes(f.type) && !unit.value) unit.value = '€'; };
      extra = [sec('Datos', fld('Aplicación', app), h('div.wf-2', fld('Qué calcular', metric), fld('Campo', field)),
        h('div.wf-2', fld('Periodo', period), fld('Según la fecha', dateF))),
        sec('Qué registros cuentan', condsBox, openLbl),
        sec('Desglose', fld('Repartir por', groupBy, 'Ej.: por casa, para ver cuántas personas hay en cada una. Un panel más ancho enseña más.'), chartF),
        { look: [fld('Unidad', unit), h('div.field', h('label', 'Color'), colorBox)] }];
      setTimeout(() => sync(true));
      read = () => ({ app: app.value, metric: metric.value, field: metric.value === 'count' ? '' : field.value, period: period.value, date_field: dateF.value,
        filter_field: '', filter_value: '', conds: conds ? conds.value() : initConds, only_open: onlyOpen.checked && !openLbl.hidden, group_by: groupBy.value, chart: chart.value(), unit: unit.value, color: color.value });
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
      extra = [sec('Datos', fld('Aplicación', app)), sec('Qué registros salen', condsBox, openLbl),
        sec('Cómo se ven', h('div.field', h('label', 'Columnas (hasta 6)'), colsBox), h('div.wf-2', fld('Ordenar por', sort), fld('Orden', dir)), fld('Cuántos mostrar', limit))];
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
      const colorBox = colorPick(w.color || '#16a34a', 'w-color'); const color = colorBox.input;
      const fMetric = fld('Qué calcular', metric); const fGroup = fld('Desglose', groupBy, 'Barras con cada caja, forma de pago, tipo de IVA…; la hora y el día salen en orden. Un panel ancho enseña más.');
      const chart = chartPick(w.chart); const fChart = h('div.field', h('label', 'Gráfico'), chart);
      const fPeriod = fld('Periodo', period); const fLimit = fld('Cuántos mostrar', limit); const fColor = h('div.field', h('label', 'Color'), colorBox);
      const syncT = () => {
        const v = view.value;
        fMetric.hidden = fGroup.hidden = fColor.hidden = v !== 'total'; fChart.hidden = v !== 'total' || !groupBy.value; fPeriod.hidden = v === 'cajas'; fLimit.hidden = v !== 'tickets';
        [...groupBy.options].forEach((o) => { o.disabled = o.value === 'method' && TPV_NO_PAY.includes(metric.value); });
        if (groupBy.selectedOptions[0] && groupBy.selectedOptions[0].disabled) groupBy.value = '';
      };
      view.onchange = syncT; metric.onchange = syncT; groupBy.addEventListener('change', syncT); setTimeout(syncT);
      extra = terms.length ? [sec('Datos', fld('Qué mostrar', view), fMetric, fPeriod, fGroup, fChart), sec('De qué cajas', termsBox, centers.length > 1 ? fld('Centro', center) : null), sec('Cómo se ve', fLimit), { look: [fColor] }]
        : [h('p.muted', 'Todavía no hay terminales en el TPV (o no puedes ver ninguno).')];
      read = () => ({ type: 'tpv', app: 'tpv', view: view.value, metric: metric.value, period: period.value, group_by: groupBy.value, chart: chart.value(),
        terminals: checks.filter(([cb]) => cb.checked).map(([cb]) => Number(cb.value)), center: center.value ? Number(center.value) : null, limit: Number(limit.value) || 10, color: color.value });
    } else if (w.type === 'due') {
      const days = h('input', { id: 'w-days', type: 'number', min: 1, max: 365, value: w.days || 30 });
      extra = [sec('Datos', fld('Días hacia adelante', days, 'Se basan en los avisos por fecha de cada aplicación (Apps y campos → Avisos automáticos).'))];
      read = () => ({ days: Number(days.value) || 30 });
    } else if (w.type === 'note') {
      const text = h('textarea', { id: 'w-text', rows: 5, value: w.text || '' });
      extra = [sec('Contenido', fld('Texto', text))];
      read = () => ({ text: text.value });
    }
    // apariencia: título, tamaño y (según el tipo) unidad y color
    const look = extra.filter((x) => x && x.look).flatMap((x) => x.look);
    extra = extra.filter((x) => x && !x.look);
    const lookSec = sec('Apariencia', fld('Título', title, 'Vacío: se pone solo.'), h('div.field', h('label', 'Tamaño'), size), look.length ? h('div.wf-2', ...look) : null);
    // vista previa en vivo con los valores del formulario
    const pvBody = h('div.dash-body');
    const pvFrame = h('div.wf-pv-frame', h('section.dash-w', { class: 'pv' }, pvBody));
    const t = asTpv(w).type;
    const draft = () => { const v = read(); return { ...w, ...v, type: v.type || w.type, title: title.value.trim(), size: sizeV }; };
    let pvN = 0;
    refresh = debounce(async () => {
      const d = draft(); const n = ++pvN;
      pvFrame.dataset.size = d.size;
      if (['kpi', 'list'].includes(d.type) && !d.app) return;
      clear(pvBody, h('div.card.card-pad', h('div.kpi2-skel', h('span'), h('span'), h('span'))));
      const tmp = h('div.dash-body');
      try { await fill(d, tmp); if (n === pvN) clear(pvBody, ...tmp.childNodes); } catch (e) { if (n === pvN) clear(pvBody, h('div.card.card-pad.muted.small', e.message || 'Sin vista previa')); }
    }, 450);
    return new Promise((done) => {
      let ok = false;
      const form = h('div.wf-form', ...extra, lookSec);
      form.addEventListener('input', () => refresh()); form.addEventListener('change', () => refresh());
      const m = modal({ title: `${isNew ? 'Nuevo panel' : 'Configurar panel'} · ${TYPES[t][1]}`, size: 'lg',
        content: h('div.wf', form, h('aside.wf-pv', h('div.wf-pv-h', h('span', 'Vista previa'), h('span.muted.small', 'con tus datos de ahora')), pvFrame)),
        footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
          const vals = read();
          if (w.type === 'kpi' && vals.metric !== 'count' && !vals.field) return toast('Elige el campo numérico (o «Número de registros»)', 'error');
          if (['kpi', 'list'].includes(w.type) && !vals.app) return toast('Elige la aplicación', 'error');
          Object.assign(w, vals, { title: title.value.trim(), size: sizeV });
          if (isNew) widgets.push(w);
          ok = true; m.close(); await save(); draw();
        } }, isNew ? 'Añadir al inicio' : 'Guardar')],
        onClose: () => done(ok) });
      setTimeout(() => refresh(), 600);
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
/** Un vencimiento en el panel del inicio: fecha en bloque, qué vence y de qué ficha, cuándo y «Hecho». */
function dueItem(it, after) {
  const d = new Date(it.date + 'T00:00:00');
  const mon = d.toLocaleDateString('es-ES', { month: 'short' }).replace('.', '');
  const go = () => openDue(it);
  const what = [it.field_label || it.rule, it.item_title, it.center].filter(Boolean).join(' · ');
  return h('li.dl-item.due-it', { class: dueCls(it), tabindex: 0, role: 'link', 'aria-label': `${it.main_title || it.title}: ${what}, ${dueWhen(it)}`,
    onclick: go, onkeydown: (e) => { if (e.key === 'Enter') go(); }, title: `Aviso «${it.rule}»` },
    h('span.due-date', { 'aria-hidden': 'true' }, h('b', String(d.getDate())), h('small', mon)),
    h('div.dl-main', h('strong', { title: it.main_title || it.title }, it.main_title || it.title), h('span.due-when', dueWhen(it)), h('div.dl-sub', h('span', { title: what }, what))),
    it.can_done ? h('button.due-ok', { type: 'button', title: 'Marcar como hecho', 'aria-label': `Marcar como hecho: ${it.field_label || it.rule} de ${it.main_title || it.title}`,
      onclick: (e) => { e.stopPropagation(); markDone(it, after); } }, ico('check')) : null);
}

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
