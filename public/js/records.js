// Vista de una aplicación: listado, formulario dinámico, papelera, historial, importación/exportación y envío de contraseñas.
import {
  api, h, clear, toast, toastErr, modal, confirmDlg, busyStart, promptDlg, dropdown, overflowTabs, fmtDate, fmtDateTime, debounce, download,
  genPassword, copy, sortable, ACTION_LABELS, state, ipMask, signaturePad, prepareImage, imageViewer, webcamPhoto, canUseWebcam,
  announce, pressable, a11yOn, isNetworkError, offlineOn,
} from './core.js';
import { enqueue, opKey, conflictDialog, resolvedBody } from './outbox.js';
import { outputTemplate, fmtField } from './tpl.js';

/** Edad en años cumplidos a partir de una fecha AAAA-MM-DD (null si no hay fecha válida). */
export function ageOf(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
  if (!m) return null;
  const t = new Date(); let a = t.getFullYear() - Number(m[1]);
  if (t.getMonth() + 1 < Number(m[2]) || (t.getMonth() + 1 === Number(m[2]) && t.getDate() < Number(m[3]))) a--;
  return a >= 0 && a < 130 ? a : null;
}

/**
 * Lo que el navegador sabía del registro al abrirlo: para que el servidor detecte si otro lo ha cambiado entretanto.
 * Además, los campos que el usuario no ha tocado se quitan de lo que se envía (así no se pisan los cambios de otro).
 */
/**
 * Casilla de número con separador de miles («miles» e «importe»): se ve «12.500» / «1.234,56» y se puede escribir
 * a la española o a la inglesa; su .value devuelve el número limpio («12500», «1234.56»), así el resto del formulario
 * (guardar, comparar, rellenar desde el lector de documentos) trabaja con números sin enterarse del formato.
 */
const VALUE = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
function numInput(f, v, disabled = false) {
  const imp = f.type === 'importe';
  const show = (x) => { const n = V.parseNum(x); return x === '' || x == null ? '' : Number.isFinite(n) ? V.fmtNum(n, f.type).replace(/ €$/, '') : String(x); };
  const el = h('input.num-input', { type: 'text', inputmode: imp ? 'decimal' : 'numeric', autocomplete: 'off', disabled, placeholder: imp ? '0,00' : '0' });
  Object.defineProperty(el, 'value', {
    configurable: true,
    get() { const t = VALUE.get.call(this).trim(); if (!t) return ''; const n = V.parseNum(t); return Number.isFinite(n) ? String(imp ? Math.round(n * 100) / 100 : Math.round(n)) : t; },
    set(x) { VALUE.set.call(this, show(x)); },
  });
  el.value = v ?? '';
  el.addEventListener('blur', () => { const t = VALUE.get.call(el); if (Number.isFinite(V.parseNum(t))) VALUE.set.call(el, show(t)); });
  return el;
}
const sameShown = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  || ((a ?? '') !== null && typeof (a ?? '') !== 'object' && typeof (b ?? '') !== 'object' && String(a ?? '') === String(b ?? ''));
function baseOf(rec, body) {
  const values = {};
  for (const [k, v] of Object.entries(body.data || {})) {
    if (sameShown(v, rec.data[k])) delete body.data[k];
    else values[k] = rec.data[k] ?? null;
  }
  const b = { updated_at: rec.updated_at, values };
  if ('center_id' in body) b.center_id = rec.center_id ?? null;
  return b;
}
import { printDoc, docPdf, docHtml, blobToBase64, esc, printPages, printWindow } from './print.js';
import { paintDossier } from './dossier.js';
import { editReport, REPORT_PERIODS, BUCKETS, FNS, summaryDims } from './reports.js';
import { filterTargets, conditionsEditor, toQS as condQS, describe as condText } from './filters.js';
import V from './validators.js';
import { captureDocument, documentPdf } from './scan.js';
import { draftKey, readDraft, writeDraft, dropDraft, hace } from './drafts.js';
import { CTRL } from './shortcuts.js';
import { reviewQrInputs, qrHistoryLine } from './qrinputs.js';

const MASK = '••••••••';
const META_COLS = {
  _center: { key: '_center', label: 'Centro', sortKey: 'center' },
  _num: { key: '_num', label: 'Nº', sortKey: 'number' },
  _updated_at: { key: '_updated_at', label: 'Modificado', sortKey: 'updated_at' },
  _created_at: { key: '_created_at', label: 'Creado', sortKey: 'created_at' },
  _updated_by: { key: '_updated_by', label: 'Modificado por' },
  _company: { key: '_company', label: 'Empresa', sortKey: 'company' },
  _episodes: { key: '_episodes', label: 'Ingresos' }, // nº de periodos del expediente (p. ej. estancias de la ficha)
};

/**
 * Pinta una aplicación en `root`. `opts.parent` (registro padre) la muestra «embebida» dentro de la ficha del padre:
 * solo sus registros, sin cabecera ni filtros de centro, y las altas se cuelgan de ese padre.
 */
export async function renderApp(root, key, onCountsChanged, opts = {}) {
  const embedded = !!opts.parent;
  const [meta, reports] = await Promise.all([api('/apps/' + key), api(`/apps/${key}/reports`).catch(() => [])]);
  const fieldsByKey = Object.fromEntries(meta.fields.map((f) => [f.key, f]));
  const usersById = { ...Object.fromEntries(Object.entries(meta.user_names || {}).map(([id, name]) => [id, { id: Number(id), name }])), ...Object.fromEntries(meta.users.map((u) => [u.id, u])) };
  const P = meta.perms;
  const st = { q: '', center: '', trash: false, sort: '', dir: 'desc', page: 1, size: 50, selected: new Set(), rows: [], total: 0, filters: {}, adv: [], state: '', mine: false, overdue: false, view: 'list', calMonth: '', calField: '', colorField: '', calMode: 'month', calDay: '', allCo: false };
  const persistKey = `view:${key}`;
  if (!embedded) try { Object.assign(st, JSON.parse(sessionStorage.getItem(persistKey) || '{}'), { selected: new Set(), page: 1 }); } catch { /* sin estado previo */ }
  else Object.assign(st, { size: 25, sort: '', dir: 'desc' });
  if (!P.view_trash) st.trash = false;
  // Proveedores: cifras arriba y cada proveedor como una tarjeta (vista «Tarjetas», la primera vez)
  // Gastos (la app con lectura de facturas): igual, con lo gastado y un gasto por tarjeta
  const isProv = key === 'proveedores' && !embedded;
  let invMap = null; try { const dr = JSON.parse(meta.app.doc_reader || 'null'); if (dr && dr.kind === 'invoice' && dr.map) invMap = dr.map; } catch { invMap = null; }
  const boardKind = isProv ? 'prov' : invMap && !embedded && !meta.app.parent_app_id ? 'gastos' : null;
  // vista de tarjetas también en Clientes, Vehículos, Líneas y Fibras (sin cifras arriba: todo sale de cada registro)
  const CARD_APPS = { clientes: 'cli', vehiculos: 'veh', lineas: 'lin', fibras: 'fib', recados: 'rec', fichas: 'fic', preingresos: 'pre', credenciales: 'cre' };
  const nm = String(meta.app.name || '');
  const cardKind = boardKind || (embedded || meta.app.parent_app_id ? null
    : CARD_APPS[key] || (/^clientes?\b/i.test(nm) ? 'cli' : /^veh[ií]culos?\b/i.test(nm) ? 'veh' : /^l[ií]neas?\b/i.test(nm) ? 'lin' : /^fibras?\b/i.test(nm) ? 'fib' : /^recados?\b/i.test(nm) ? 'rec' : /^fichas?\b/i.test(nm) ? 'fic' : /^pre-?ingresos?\b/i.test(nm) ? 'pre' : /^credenciales?\b/i.test(nm) ? 'cre' : null));
  if (cardKind && !sessionStorage.getItem(persistKey)) st.view = 'cards';
  if (st.view === 'cards' && !cardKind) st.view = 'list';
  const saveSt = () => { if (embedded) return; try { sessionStorage.setItem(persistKey, JSON.stringify({ q: st.q, center: st.center, trash: st.trash, sort: st.sort, dir: st.dir, size: st.size, filters: st.filters, adv: st.adv, state: st.state, mine: st.mine, overdue: st.overdue, view: st.view, calMonth: st.calMonth, calField: st.calField, colorField: st.colorField, calMode: st.calMode, calDay: st.calDay, allCo: st.allCo, statDim: st.statDim })); } catch { /* ignorar */ } };

  // ----- calendario: campos de fecha y de color disponibles -----
  const dateFields = meta.app.calendar && !embedded ? meta.fields.filter((f) => ['date', 'datetime'].includes(f.type)) : [];
  const colorFields = meta.fields.filter((f) => f.type === 'select' && (f.options.choices || []).length);
  if (!dateFields.some((f) => f.key === st.calField)) st.calField = (dateFields.find((f) => /limite|vencim|proxim|fecha/.test(f.key)) || dateFields[0] || {}).key || '';
  if (st.colorField !== '-' && !colorFields.some((f) => f.key === st.colorField)) st.colorField = (colorFields.find((f) => f.key === 'prioridad') || colorFields.find((f) => f.key === 'estado') || colorFields[0] || {}).key || '-';
  // vista historial (tarjetas por fecha: qué se hizo, coste y lo próximo), p. ej. Revisiones
  const tlDate = meta.app.timeline ? (meta.fields.find((f) => f.key === 'fecha' && f.type === 'date') || meta.fields.find((f) => ['date', 'datetime'].includes(f.type) && !/proxim/.test(f.key))) : null;
  if (tlDate && embedded) st.view = 'timeline';
  if (st.view === 'timeline' && !tlDate) st.view = 'list';
  if (st.view === 'calendar' && !dateFields.length) st.view = 'list';
  // vista tablero (Kanban): una columna por cada estado; arrastrar una tarjeta cambia su estado
  const kbField = meta.app.status_field && fieldsByKey[meta.app.status_field] && fieldsByKey[meta.app.status_field].type === 'select'
    && (fieldsByKey[meta.app.status_field].options.choices || []).length > 1 && !embedded ? fieldsByKey[meta.app.status_field] : null;
  if (st.view === 'kanban' && !kbField) st.view = 'list';
  if (!/^\d{4}-\d{2}$/.test(st.calMonth)) st.calMonth = new Date().toISOString().slice(0, 7);
  if (!['month', 'week', 'day'].includes(st.calMode)) st.calMode = 'month';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(st.calDay || '')) st.calDay = st.calMonth === new Date().toISOString().slice(0, 7) ? new Date().toISOString().slice(0, 10) : `${st.calMonth}-01`;

  // ----- colores, estado (abierto/cerrado) y vencimientos -----
  const PALETTE = ['#10b981', '#0ea5e9', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#64748b'];
  const closedVals = (meta.closed_values || []).map((x) => String(x).toLowerCase());
  const OPEN_COLORS = ['#f59e0b', '#0ea5e9', '#8b5cf6', '#ec4899', '#14b8a6'], CLOSED_COLORS = ['#10b981', '#94a3b8', '#64748b'];
  /** Color de una opción: en el campo de estado, abiertos en ámbar/azul y cerrados en verde/gris; en el resto, por orden. */
  function choiceColor(f, v) {
    const choices = f.options.choices || [];
    if (f.options.colors && f.options.colors[v]) return f.options.colors[v]; // color fijo de la opción (p. ej. Activo verde, Baja gris)
    if (f.key === meta.app.status_field && closedVals.length) {
      const closedList = choices.filter((c) => closedVals.includes(c.toLowerCase())), openList = choices.filter((c) => !closedVals.includes(c.toLowerCase()));
      const ci = closedList.indexOf(v); if (ci >= 0) return CLOSED_COLORS[ci % CLOSED_COLORS.length];
      const oi = openList.indexOf(v); if (oi >= 0) return OPEN_COLORS[oi % OPEN_COLORS.length];
      return '#94a3b8';
    }
    const i = choices.indexOf(v); return i < 0 ? '#94a3b8' : PALETTE[i % PALETTE.length];
  }
  // cómo se llaman los dos estados en esta app (p. ej. Vehículos: «Activos» / «De baja»)
  const OPEN_L = meta.app.open_label || 'Abiertos', CLOSED_L = meta.app.closed_label || 'Cerrados';
  const hasStatus = !!(meta.app.status_field && fieldsByKey[meta.app.status_field] && closedVals.length) && meta.app.state_filter !== 0;
  // la primera vez, las apps con estado se abren en «Abiertos» (p. ej. vehículos en activo, sin los de baja)
  if (!hasStatus) st.state = ''; // sin filtro de estado (p. ej. Vehículos): siempre todos
  if (hasStatus && !embedded) { let saved = null; try { saved = JSON.parse(sessionStorage.getItem(persistKey) || 'null'); } catch { /* nada */ } if (!saved || saved.state === undefined) st.state = 'open'; }
  const groupsById = Object.fromEntries((meta.groups || []).map((g) => [g.id, g]));
  const groupFields = meta.fields.filter((f) => f.type === 'group');
  const centerById = Object.fromEntries(meta.centers.map((c) => [c.id, c]));
  /** Nombre del grupo (con la sede si el usuario ve varias). */
  const groupLabel = (g) => (g ? `${g.name}${meta.centers.length > 1 && centerById[g.center_id] ? ` (${centerById[g.center_id].code || centerById[g.center_id].name})` : ''}` : '');
  const hasOwner = !!(meta.app.owner_field && fieldsByKey[meta.app.owner_field]) || groupFields.length > 0;
  const isClosed = (r) => hasStatus && closedVals.includes(String(r.data[meta.app.status_field] || '').toLowerCase());
  const todayISO = () => new Date().toISOString().slice(0, 10);
  /** 'over' si la fecha ya pasó, 'soon' si vence en 3 días o menos (solo campos con aviso y registros abiertos). */
  function dueState(r, f) {
    const v = String(r.data[f.key] || '').slice(0, 10);
    if (!v || !f.options.due_alert || isClosed(r) || r.deleted_at) return '';
    const days = Math.round((new Date(v) - new Date(todayISO())) / 864e5);
    return days < 0 ? 'over' : days <= 3 ? 'soon' : '';
  }

  // ----- columnas (diseño por usuario) -----
  const isChild = !!meta.parent_app;
  const allCenters = meta.app.transfers ? await api(`/apps/${key}/transfer-centers`).catch(() => meta.centers) : meta.centers;
  const companyCenterName = (id) => { const c = (meta.company_centers || []).find((x) => x.id === Number(id)); return c ? c.name : id ? `centro ${id}` : ''; };
  const centerLabel = (id) => { const c = allCenters.find((x) => x.id === Number(id)) || meta.centers.find((x) => x.id === Number(id)) || (scopeCenters || []).flatMap((x) => x.centers).find((x) => x.id === Number(id)); return c ? `${c.code ? c.code + ' · ' : ''}${c.name}` : `centro ${id}`; };
  /** Abre un registro de la app padre (desde la columna «Vehículo» de un subapartado). */
  const openParent = (id) => { try { sessionStorage.setItem('openRec', JSON.stringify({ app: meta.parent_app.key, id })); } catch { /* nada */ } location.hash = '#/app/' + meta.parent_app.key; };
  const hasEpisodes = !embedded && (meta.children || []).some((c) => c.episodes);
  // con expediente (fichas): la persona primero, luego dónde está y cuántas veces ha ingresado
  const defaultCols = () => hasEpisodes ? ['_num', ...meta.fields.filter((f) => f.show_in_list).map((f) => f.key).flatMap((k) => (k === 'casa' ? ['_center', k] : [k])), '_episodes']
    : [...(embedded ? ['_num'] : isChild ? ['_num', '_parent', '_center'] : ['_num', '_center']), ...meta.fields.filter((f) => f.show_in_list).map((f) => f.key), ...(embedded ? [] : ['_updated_at'])];
  const allColKeys = () => ['_num', ...((state.me.companies || []).length > 1 && !embedded && !meta.shared ? ['_company'] : []), ...(isChild ? ['_parent'] : []), ...(meta.shared ? [] : ['_center']), ...meta.fields.map((f) => f.key), ...(hasEpisodes ? ['_episodes'] : []), '_created_at', '_updated_at', '_updated_by'];
  let columns = (!embedded && meta.layouts.list && meta.layouts.list.columns) || defaultCols();
  // varias empresas: ver los registros de todas (según los permisos en cada una) con la columna «Empresa»
  // «Todas mis empresas» no hace falta en una app común (Proveedores): ya se ven las de todas
  const multiCo = !embedded && !meta.shared && (state.me.companies || []).length > 1;
  if (!multiCo) st.allCo = false;
  columns = columns.map((c) => (c === '_id' ? '_num' : c)).filter((c) => (META_COLS[c] && (c !== '_company' || multiCo) && (c !== '_center' || !meta.shared) && (c !== '_episodes' || hasEpisodes)) || fieldsByKey[c] || (c === '_parent' && isChild));
  const showCompanyCol = (on) => {
    if (on && !columns.includes('_company')) columns.splice(Math.max(0, columns.indexOf('_num') + 1), 0, '_company');
    if (!on) columns = columns.filter((c) => c !== '_company');
  };
  if (st.allCo) showCompanyCol(true);
  const colDef = (c) => (c === '_parent' ? { key: '_parent', label: meta.parent_app.name, sortKey: null }
    : META_COLS[c] || { key: c, label: fieldsByKey[c].label, sortKey: fieldsByKey[c].type === 'password' ? null : c, field: fieldsByKey[c] });
  const saveColumns = () => embedded ? null : api(`/apps/${key}/layout/list`, { method: 'PUT', body: { columns } }).catch(toastErr);

  // ----- estructura -----
  const titleEl = h('div.title',
    h('div.app-ico', { style: { background: meta.app.color + '22', color: meta.app.color } }, meta.app.icon || '📁'),
    h('div', h('h1', meta.app.name), h('div.muted.small', meta.app.description || '')));
  const newBtn = P.create ? h('button.btn.primary', { class: embedded ? null : 'fab', title: embedded ? 'Nuevo' : 'Nuevo (tecla N)', 'data-kbd': embedded ? null : 'n', 'aria-label': `Nuevo en ${meta.app.name}`, onclick: () => openRecord(null) }, '＋ ', h('span.lbl', 'Nuevo')) : null;
  const searchInp = h('input', { type: 'search', placeholder: hasEpisodes ? 'Buscar por nombre y apellidos, DNI / NIE / pasaporte, Nº o teléfono…' : 'Buscar…', class: hasEpisodes ? 'search-wide' : '', 'aria-label': `Buscar en ${meta.app.name} (también por Nº)`, value: st.q, 'data-kbd': embedded ? null : 'f', title: embedded ? null : 'Buscar en este listado (tecla F)', oninput: debounce((e) => { st.q = e.target.value; st.page = 1; load(); }, 300) });
  // el filtro guardado solo vale si el centro sigue siendo visible para este usuario
  // con «Todas mis empresas», los centros de todas ellas (agrupados por empresa); si no, los de la empresa activa
  let scopeCenters = null; // [{ id, name, centers }]
  const cName = (c) => `${c.code ? c.code + ' · ' : ''}${c.name}`;
  // misma sede en varias empresas (mismo código o mismo nombre, sin mirar mayúsculas ni tildes): una sola opción con
  // los centros de todas («12,34»)
  const plainName = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  const mergedCenters = () => {
    const all = (scopeCenters || []).flatMap((co) => co.centers.map((c) => ({ ...c, co: co.name })));
    const parent = all.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const seen = new Map(); // 'c:código' / 'n:nombre' → índice
    all.forEach((c, i) => {
      for (const k of [c.code && `c:${plainName(c.code)}`, c.name && `n:${plainName(c.name)}`].filter((x) => x && x.length > 2)) {
        if (seen.has(k)) parent[find(i)] = find(seen.get(k)); else seen.set(k, i);
      }
    });
    const groups = new Map();
    all.forEach((c, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(c); });
    return [...groups.values()].map((g) => {
      const uniq = (xs) => [...new Map(xs.filter(Boolean).map((x) => [plainName(x), x])).values()];
      const codes = uniq(g.map((c) => c.code)); const names = uniq(g.map((c) => c.name));
      return { id: g.map((c) => c.id).join(','), code: codes.join(' / '), name: names.join(' / '), cos: [...new Set(g.map((c) => c.co))] };
    }).sort((a, b) => (a.code || a.name).localeCompare(b.code || b.name, 'es'));
  };
  const centerKnown = (id) => (st.allCo && scopeCenters ? mergedCenters() : meta.centers).some((c) => String(c.id) === String(id));
  if (!st.allCo && st.center && st.center !== 'none' && !centerKnown(st.center)) st.center = '';
  if (st.center === 'none' && !meta.can_view_without_center) st.center = '';
  const centerSel = h('select', { 'aria-label': 'Filtrar por centro', style: { width: 'auto', maxWidth: '240px' }, onchange: (e) => { st.center = e.target.value; st.page = 1; load(); } });
  const fillCenterSel = () => {
    const opt = (c) => h('option', { value: c.id, selected: String(st.center) === String(c.id) }, cName(c));
    clear(centerSel, h('option', { value: '' }, 'Todos los centros'),
      st.allCo && scopeCenters ? mergedCenters().map((c) => h('option', { value: c.id, selected: String(st.center) === String(c.id), title: `${cName(c)} — ${c.cos.join(', ')}` },
        `${c.cos.length > 1 ? c.code || c.name : cName(c)}${(scopeCenters || []).length > 1 ? ` (${c.cos.length > 1 ? `${c.cos.length} empresas` : c.cos[0]})` : ''}`)) : meta.centers.map(opt),
      meta.can_view_without_center ? h('option', { value: 'none', selected: st.center === 'none' }, '(Sin centro)') : null);
  };
  /** Cambia entre los centros de la empresa activa y los de todas; si el centro elegido ya no está, se quita. Devuelve si cambió el filtro. */
  const syncCenters = async () => {
    if (st.allCo && !scopeCenters) scopeCenters = await api(`/apps/${key}/scope-centers`).catch(() => []);
    const was = st.center;
    if (st.center && st.center !== 'none' && !centerKnown(st.center)) st.center = '';
    fillCenterSel();
    return was !== st.center;
  };
  fillCenterSel();
  const allCoBtn = multiCo ? h('button.btn', { class: st.allCo ? 'on-toggle' : '', 'aria-pressed': String(st.allCo), title: 'Ver los registros de todas tus empresas a la vez (cada una con tus permisos en ella), sin cambiar de empresa',
    onclick: () => { st.allCo = !st.allCo; allCoBtn.classList.toggle('on-toggle', st.allCo); allCoBtn.setAttribute('aria-pressed', String(st.allCo)); showCompanyCol(st.allCo); st.page = 1; syncCenters().then(load); } },
  '🏢 ', h('span.lbl', 'Todas mis empresas')) : null;
  const trashCb = h('input', { type: 'checkbox', checked: st.trash, onchange: (e) => { st.trash = e.target.checked; st.page = 1; trashLbl.classList.toggle('on', st.trash); load(); } });
  const trashLbl = h('label.check.trash-toggle', { class: st.trash ? 'on' : '', title: 'Mostrar también los registros borrados (en rojo)' }, trashCb, '🗑️', h('span.lbl', ' Ver papelera'));

  // el historial del expediente no tiene pestaña propia: su lista completa y su importación se abren desde aquí
  const epTop = !isChild && !embedded ? (meta.children || []).find((c) => c.episodes) : null;
  const goEp = (imp) => { try { if (imp) sessionStorage.setItem('autoImport', epTop.key); } catch { /* nada */ } location.hash = '#/app/' + epTop.key; };
  const exportMenu = P.export ? dropdown(h('button.btn', '⬇ ', h('span.lbl', 'Exportar')), [
    { label: '📊 Excel (.xlsx) — vista actual', onclick: () => doExport('xlsx') },
    { label: '📄 CSV — vista actual', onclick: () => doExport('csv') },
    P.view_passwords ? '-' : null,
    P.view_passwords ? { label: '🔐 Excel con contraseñas', onclick: () => doExport('xlsx', true) } : null,
    epTop ? '-' : null,
    epTop ? { label: `📋 Lista completa de ${epTop.name.toLowerCase()}…`, onclick: () => goEp(false) } : null,
  ]) : null;
  const importBtn = P.import ? (epTop ? dropdown(h('button.btn', '⬆ ', h('span.lbl', 'Importar'), ' ▾'), [
    { label: `⬆ ${meta.app.name}`, onclick: () => openImport() },
    { label: `⬆ ${epTop.name} (historial de cada uno)`, onclick: () => goEp(true) },
  ]) : h('button.btn', { onclick: () => openImport() }, '⬆ ', h('span.lbl', 'Importar'))) : null;
  const colsBtn = h('button.btn', { title: 'Columnas', onclick: () => openColumns() }, '☰ ', h('span.lbl', 'Columnas'));
  // menú Imprimir: vista actual, eligiendo campos, informes guardados
  const printItems = () => [
    { label: st.view === 'calendar' ? '📅 Calendario actual' : '☰ Lista actual (columnas visibles)', onclick: () => (st.view === 'calendar' ? printCalendar() : printList()) },
    { label: '☑ Elegir campos a imprimir…', onclick: () => adhocReport() },
    reports.length ? '-' : null,
    ...reports.map((rp) => ({ label: `📄 ${rp.name}`, onclick: () => runReport(rp) })),
    state.me.is_superadmin ? '-' : null,
    state.me.is_superadmin ? { label: '⚙ Gestionar informes…', onclick: () => { location.hash = '#/admin/apps'; sessionStorage.setItem('adminApp', meta.app.id); } } : null,
  ];
  const printBtn = h('div', { style: { display: 'contents' } });
  const drawPrintBtn = () => clear(printBtn, dropdown(h('button.btn', { title: 'Imprimir e informes' }, '🖨 ', h('span.lbl', 'Imprimir'), ' ▾'), printItems()));
  drawPrintBtn();
  const VIEWS = [...(cardKind ? [['cards', '▦ Tarjetas']] : []), ['list', '☰ Lista'], ...(kbField ? [['kanban', '▦ Tablero']] : []), ...(!embedded ? [['stats', '📊 Estadísticas']] : []), ...(tlDate ? [['timeline', '🕑 Historial']] : []), ...(dateFields.length ? [['calendar', '📅 Calendario']] : [])];
  const viewBtns = VIEWS.length > 1 ? h('div.seg', { role: 'group', 'aria-label': 'Vista' },
    VIEWS.map(([v, l]) => h('button', { class: st.view === v ? 'on' : '', 'aria-pressed': String(st.view === v), dataset: { v }, onclick: () => setView(v) }, l))) : null;
  function setView(v) {
    st.view = v; st.selected.clear();
    [...viewBtns.children].forEach((b) => { b.classList.toggle('on', b.dataset.v === v); b.setAttribute('aria-pressed', String(b.dataset.v === v)); });
    listCard.hidden = v !== 'list'; cardsCard.hidden = v !== 'cards'; calCard.hidden = v !== 'calendar'; tlCard.hidden = v !== 'timeline'; kbCard.hidden = v !== 'kanban'; statsCard.hidden = v !== 'stats'; colsBtn.hidden = v !== 'list';
    trashLbl.hidden = v !== 'list';
    load();
  }

  // ----- filtros rápidos (abiertos/cerrados, míos) y panel de filtros -----
  const stateSeg = hasStatus ? h('div.seg', { title: 'Mostrar según el estado', role: 'group', 'aria-label': 'Mostrar según el estado' },
    [['open', OPEN_L], ['closed', CLOSED_L], ['', 'Todos']].map(([v, l]) => h('button', { class: st.state === v ? 'on' : '', dataset: { v }, onclick: () => {
      st.state = v; st.page = 1; [...stateSeg.children].forEach((b) => b.classList.toggle('on', b.dataset.v === v)); load();
    } }, l))) : null;
  const mineBtn = hasOwner ? h('button.btn', { class: st.mine ? 'on-toggle' : '', title: [meta.app.owner_field && fieldsByKey[meta.app.owner_field] ? `asignados a mí en «${fieldsByKey[meta.app.owner_field].label}»` : '', groupFields.length ? 'asignados a mis grupos de trabajo' : ''].filter(Boolean).join(' o ').replace(/^./, (c) => 'Solo los ' + c), onclick: () => {
    st.mine = !st.mine; st.page = 1; mineBtn.classList.toggle('on-toggle', st.mine); load();
  } }, '👤 Míos') : null;
  const filterable = meta.fields.filter((f) => ['select', 'user', 'checkbox', 'group', 'center'].includes(f.type) || (f.type === 'lookup' && !f.options.depends_on));
  // filtros por fecha: atajo (hoy, esta semana…) o rango; se guardan como <campo>__p, __from, __to
  const dateFilterable = meta.fields.filter((f) => ['date', 'datetime'].includes(f.type));
  const DATE_PRESETS = [['', '— Cualquier fecha —'], ['today', 'Hoy'], ['tomorrow', 'Mañana'], ['week', 'Esta semana'], ['next7', 'Próximos 7 días'],
    ['month', 'Este mes'], ['future', 'De hoy en adelante'], ['past', 'Anteriores a hoy'], ['empty', 'Sin fecha'], ['range', 'Entre dos fechas…']];
  const isoD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  function presetRange(p) {
    const t = new Date(); t.setHours(0, 0, 0, 0);
    const add = (n) => { const d = new Date(t); d.setDate(d.getDate() + n); return isoD(d); };
    switch (p) {
      case 'today': return { from: add(0), to: add(0) };
      case 'tomorrow': return { from: add(1), to: add(1) };
      case 'week': { const dow = (t.getDay() + 6) % 7; return { from: add(-dow), to: add(6 - dow) }; }
      case 'next7': return { from: add(0), to: add(6) };
      case 'month': return { from: isoD(new Date(t.getFullYear(), t.getMonth(), 1)), to: isoD(new Date(t.getFullYear(), t.getMonth() + 1, 0)) };
      case 'prev_month': return { from: isoD(new Date(t.getFullYear(), t.getMonth() - 1, 1)), to: isoD(new Date(t.getFullYear(), t.getMonth(), 0)) };
      case 'quarter': { const q = Math.floor(t.getMonth() / 3) * 3; return { from: isoD(new Date(t.getFullYear(), q, 1)), to: isoD(new Date(t.getFullYear(), q + 3, 0)) }; }
      case 'year': return { from: `${t.getFullYear()}-01-01`, to: `${t.getFullYear()}-12-31` };
      case 'prev_year': return { from: `${t.getFullYear() - 1}-01-01`, to: `${t.getFullYear() - 1}-12-31` };
      case 'future': return { from: add(0) };
      case 'past': return { to: add(-1) };
      case 'empty': return { empty: '1' };
      default: return {};
    }
  }
  /** Pasa los filtros a la URL (los atajos de fecha se calculan en el momento: «Hoy» siempre es hoy). */
  let advTargets = null; // destinos de las condiciones avanzadas (se cargan al abrir los filtros)
  function appendFilters(qs) {
    condQS(st.adv, qs);
    for (const [k, v] of Object.entries(st.filters)) {
      if (v === '' || v === undefined) continue;
      const m = k.match(/^(.+)__(p|from|to)$/);
      if (!m) { qs.set('f_' + k, v); continue; }
      if (m[2] !== 'p') continue;
      const r = v === 'range' ? { from: st.filters[m[1] + '__from'], to: st.filters[m[1] + '__to'] } : presetRange(v);
      for (const [rk, rv] of Object.entries(r)) if (rv) qs.set(`f_${m[1]}__${rk}`, rv);
    }
  }
  const presetText = (key) => {
    const p = st.filters[key + '__p'];
    if (p !== 'range') return (DATE_PRESETS.find((x) => x[0] === p) || [, p])[1];
    const f = st.filters[key + '__from'], t = st.filters[key + '__to'];
    return f && t ? `${fmtDate(f)} – ${fmtDate(t)}` : f ? `desde ${fmtDate(f)}` : t ? `hasta ${fmtDate(t)}` : 'cualquiera';
  };
  const filterBtn = true ? h('button.btn', { onclick: () => openFilters() }, '⚲ ', h('span.lbl', 'Filtros'), h('span.badge', { hidden: true })) : null;
  const activeBar = h('div.active-filters');
  if (!Array.isArray(st.adv)) st.adv = [];
  if (st.adv.length) filterTargets(meta).then((t) => { advTargets = t; drawActiveFilters(); }).catch(() => {});
  const filterText = (k, v) => { const f = fieldsByKey[k]; if (!f) return v; return f.type === 'user' ? (usersById[v] ? usersById[v].name : v) : f.type === 'group' ? groupLabel(groupsById[v]) || v : f.type === 'center' ? companyCenterName(v) : f.type === 'checkbox' ? (v === '1' ? 'Sí' : 'No') : v; };
  function drawActiveFilters() {
    const act = Object.entries(st.filters).filter(([k, v]) => v !== '' && fieldsByKey[k]);
    const dact = dateFilterable.filter((f) => st.filters[f.key + '__p']);
    const removeDate = (f) => { for (const x of ['__p', '__from', '__to']) delete st.filters[f.key + x]; st.page = 1; drawActiveFilters(); load(); };
    const nAct = act.length + dact.length + st.adv.length;
    if (filterBtn) { const bd = filterBtn.querySelector('.badge'); bd.hidden = !nAct; bd.textContent = nAct; }
    clear(activeBar, st.overdue ? h('span.chip.filter-chip', '⚠ Solo vencidos', h('button', { title: 'Quitar filtro', 'aria-label': 'Quitar filtro: solo vencidos', onclick: () => { st.overdue = false; st.page = 1; drawActiveFilters(); load(); } }, '✕')) : null,
      act.map(([k, v]) => h('span.chip.filter-chip', `${fieldsByKey[k].label}: ${filterText(k, v)}`,
      h('button', { title: 'Quitar filtro', 'aria-label': `Quitar filtro ${fieldsByKey[k].label}: ${filterText(k, v)}`, onclick: () => { delete st.filters[k]; st.page = 1; drawActiveFilters(); load(); } }, '✕'))),
    advTargets ? st.adv.map((c, i) => h('span.chip.filter-chip', condText(c, advTargets),
      h('button', { title: 'Quitar condición', 'aria-label': `Quitar condición ${condText(c, advTargets)}`, onclick: () => { st.adv.splice(i, 1); st.page = 1; drawActiveFilters(); load(); } }, '✕'))) : null,
    dact.map((f) => h('span.chip.filter-chip', `📅 ${f.label}: ${presetText(f.key)}`,
      h('button', { title: 'Quitar filtro', 'aria-label': `Quitar filtro ${f.label}: ${presetText(f.key)}`, onclick: () => removeDate(f) }, '✕'))),
    nAct > 1 ? h('button.btn.sm.ghost', { onclick: () => { st.filters = {}; st.adv = []; st.page = 1; drawActiveFilters(); load(); } }, 'Quitar todos') : null);
  }
  async function openFilters() {
    try { advTargets = advTargets || await filterTargets(meta); } catch (e) { return toastErr(e); }
    const conds = conditionsEditor(advTargets, st.adv, { title: 'Más condiciones', hint: 'Ej.: Nacionalidad no es España · Fecha de nacimiento, edad mínima 65 · Adicciones incluye Cocaína' });
    const sels = {};
    const content = h('div.two-col', filterable.map((f) => {
      const cur = st.filters[f.key] ?? '';
      const opts = f.type === 'select' ? (f.options.choices || []).map((c) => [c, c])
        : f.type === 'user' ? meta.users.map((u) => [String(u.id), u.name])
        : f.type === 'group' ? (meta.groups || []).map((g) => [String(g.id), groupLabel(g) + (g.mine ? ' · mi grupo' : '')])
        : f.type === 'center' ? (meta.company_centers || []).filter((c) => !f.options.kind || c.kind === f.options.kind || c.kind === 'ambos').map((c) => [String(c.id), `${c.code ? c.code + ' · ' : ''}${c.name}`])
        : f.type === 'lookup' ? ((meta.lookups || {})[f.options.list] || []).map((x) => [x.value, x.value]) : [['1', 'Sí'], ['0', 'No']];
      sels[f.key] = h('select', h('option', { value: '' }, '— Cualquiera —'), opts.map(([v, l]) => h('option', { value: v, selected: String(cur) === v }, l)));
      sels[f.key].id = 'ff-' + f.key;
      return h('div.field', h('label', { for: sels[f.key].id }, f.label), sels[f.key]);
    }));
    // filtros por fecha
    const dsel = {};
    for (const f of dateFilterable) {
      const p = h('select', DATE_PRESETS.map(([v, l]) => h('option', { value: v, selected: (st.filters[f.key + '__p'] || '') === v }, l)));
      const from = h('input', { type: 'date', value: st.filters[f.key + '__from'] || '', 'aria-label': `${f.label}: desde` });
      const to = h('input', { type: 'date', value: st.filters[f.key + '__to'] || '', 'aria-label': `${f.label}: hasta` });
      const range = h('div.row', { style: { flexWrap: 'nowrap', gap: '6px', alignItems: 'center' } }, from, h('span.muted.small', 'a'), to);
      const sync = () => { range.hidden = p.value !== 'range'; };
      p.addEventListener('change', () => { sync(); if (p.value === 'range') from.focus(); });
      sync();
      dsel[f.key] = { p, from, to };
      p.id = 'df-' + f.key;
      content.append(h('div.field', { style: { gridColumn: '1 / -1' } }, h('label', { for: p.id }, `📅 ${f.label}`),
        h('div.date-filter', p, range)));
    }
    content.append(h('div', { style: { gridColumn: '1 / -1' } }, conds.el));
    const m = modal({ title: '⚲ Filtros', size: '', content,
      footer: [h('button.btn.ghost', { onclick: () => { Object.values(sels).forEach((x) => { x.value = ''; }); Object.values(dsel).forEach((x) => { x.p.value = ''; x.p.dispatchEvent(new Event('change')); }); } }, 'Limpiar'), h('div.spacer'),
        h('button.btn', { onclick: () => m.close() }, 'Cancelar'),
        h('button.btn.primary', { onclick: () => {
          st.filters = Object.fromEntries(Object.entries(sels).map(([k, x]) => [k, x.value]).filter(([, v]) => v !== ''));
          st.adv = conds.value();
          for (const [k, x] of Object.entries(dsel)) {
            if (!x.p.value) continue;
            if (x.p.value === 'range' && !x.from.value && !x.to.value) continue;
            st.filters[k + '__p'] = x.p.value;
            if (x.p.value === 'range') { if (x.from.value) st.filters[k + '__from'] = x.from.value; if (x.to.value) st.filters[k + '__to'] = x.to.value; }
          }
          st.page = 1; drawActiveFilters(); m.close(); load();
        } }, 'Aplicar')] });
  }
  // menú «⋯» para el móvil (importar, exportar, imprimir)
  const moreMenu = dropdown(h('button.btn', { title: 'Más acciones' }, '⋯'), [
    P.import ? { label: '⬆ Importar', onclick: () => openImport() } : null,
    P.export ? { label: '📊 Exportar a Excel', onclick: () => doExport('xlsx') } : null,
    P.export ? { label: '📄 Exportar a CSV', onclick: () => doExport('csv') } : null,
    { label: '🖨 Imprimir vista actual', onclick: () => (st.view === 'calendar' ? printCalendar() : printList()) },
    { label: '☑ Elegir campos a imprimir…', onclick: () => adhocReport() },
    ...reports.map((rp) => ({ label: `📄 ${rp.name}`, onclick: () => runReport(rp) })),
  ]);

  const bulkBar = h('div.bulkbar', { hidden: true });
  const tableWrap = h('div.table-wrap.desktop-only');
  const mobileList = h('div.mobile-list');
  const pager = h('div.pager');
  const listCard = h('div.card', { hidden: st.view !== 'list' }, tableWrap, h('div.mobile-only', { style: { padding: '10px' } }, mobileList), pager);
  const calCard = h('div.card.cal-card', { hidden: st.view !== 'calendar' });
  const tlCard = h('div.tl-card', { hidden: st.view !== 'timeline' });
  const kbCard = h('div.kb-wrap', { hidden: st.view !== 'kanban' });
  const statsCard = h('div.st-wrap', { hidden: st.view !== 'stats' });
  const cardsGrid = h('div.pv-grid');
  const cardsCard = h('div.pv-cards', { hidden: st.view !== 'cards' }, cardsGrid);
  const kpiRow = boardKind ? h('div.pv-kpis', { 'aria-label': `Cifras de ${meta.app.name}` }) : null;
  const dupBar = isProv ? h('div.pv-dupbar', { hidden: true, role: 'status' }) : null; // posibles repetidos (super admin)
  let board = null;
  colsBtn.hidden = st.view !== 'list'; trashLbl.hidden = st.view !== 'list';

  // subapartados: Vehículos | Revisiones | Siniestros
  // el historial del expediente (p. ej. Ingresos y bajas de Fichas) no es un apartado suelto: se ve y se maneja dentro de cada ficha
  const family = (isChild ? [meta.parent_app, ...(meta.siblings || [])] : meta.children && meta.children.length ? [meta.app, ...meta.children] : []).filter((a) => !a.episodes || a.key === key);
  const subtabs = family.length ? h('nav.app-subtabs', { 'aria-label': 'Apartados' }, family.map((a) => h('a', { href: '#/app/' + a.key, class: a.key === key ? 'on' : '', 'aria-current': a.key === key ? 'page' : null },
    h('span', { 'aria-hidden': 'true' }, a.icon || '📁'), ' ', a.name))) : null;
  // en el móvil los filtros y la vista van recogidos tras un botón, para que la lista se vea sin bajar
  const tbToggle = h('button.btn.mobile-only.tb-toggle', { type: 'button', 'aria-expanded': 'false', 'aria-label': 'Mostrar filtros y vista' });
  const toolbar = h('div.toolbar', h('div.search', searchInp), tbToggle, stateSeg,
    h('div.tb-more', allCoBtn, meta.centers.length || multiCo ? centerSel : null, mineBtn, filterBtn, P.view_trash ? trashLbl : null, h('div.spacer'), viewBtns, colsBtn));
  tbToggle.onclick = () => { const o = toolbar.classList.toggle('open'); tbToggle.setAttribute('aria-expanded', String(o)); paintToggle(); };
  function paintToggle() {
    const n = [st.allCo, st.center, st.mine, st.trash, st.overdue, Object.keys(st.filters || {}).length, (st.adv || []).length, !['list', 'cards'].includes(st.view)].filter(Boolean).length;
    clear(tbToggle, toolbar.classList.contains('open') ? '✕ Cerrar' : '⚲ Filtros', n ? h('span.tb-n', { 'aria-label': `${n} activo${n === 1 ? '' : 's'}` }, n) : null);
  }
  paintToggle();
  if (embedded) {
    clear(root, h('div.embed-bar', h('div.search', searchInp), stateSeg, h('div.spacer'), viewBtns, newBtn), activeBar, listCard, tlCard);
  } else {
    clear(root,
      // como en Roles: cabecera en tarjeta (con sus apartados debajo) y la barra de búsqueda y filtros en otra tarjeta
      h('div.card.rl-card.app-headcard', h('div.page-head', titleEl, h('div.btn-group', h('div.btn-group.desktop-only', importBtn, exportMenu, printBtn), h('div.mobile-only', moreMenu), newBtn)), subtabs),
      kpiRow, dupBar, h('div.card.rl-card.app-toolcard', toolbar),
      activeBar, bulkBar, listCard, cardsCard, kbCard, statsCard, tlCard, calCard);
  }
  drawActiveFilters();
  if (st.allCo) syncCenters().then((changed) => { if (changed) load(); });

  // ----- carga -----
  async function load() {
    if (opts.headless) return; // solo para abrir sus formularios desde otro sitio (p. ej. el expediente de la ficha)
    saveSt(); paintToggle();
    if (st.view === 'calendar') return loadCalendar();
    if (st.view === 'stats') return loadStats();
    const KB_MAX = 500;
    const qs = new URLSearchParams({ page: st.view === 'kanban' ? 1 : st.page, size: st.view === 'timeline' ? 100 : st.view === 'kanban' ? KB_MAX : st.size });
    if (st.view === 'timeline') { qs.set('sort', tlDate.key); qs.set('dir', 'desc'); }
    if (embedded) qs.set('parent', opts.parent.id);
    if (st.q) qs.set('q', st.q);
    if (st.center) qs.set('center', st.center);
    if (st.trash) qs.set('trash', '1');
    if (st.sort && st.view !== 'timeline') { qs.set('sort', st.sort); qs.set('dir', st.dir); }
    appendFilters(qs);
    if (st.state) qs.set('state', st.state);
    if (st.mine) qs.set('mine', '1');
    if (st.overdue) qs.set('overdue', '1');
    if (st.allCo) qs.set('companies', 'all');
    try {
      const r = await api(`/apps/${key}/records?${qs}`);
      st.rows = r.rows; st.total = r.total;
      for (const [id, name] of Object.entries(r.user_names || {})) if (!usersById[id]) usersById[id] = { id: Number(id), name };
      if (st.view === 'timeline') drawTimeline(); else if (st.view === 'kanban') drawKanban(KB_MAX); else draw();
      if (boardKind) loadBoard();
      announce(`${st.total} registro${st.total === 1 ? '' : 's'}${pagesCount() > 1 ? `, página ${st.page} de ${pagesCount()}` : ''}`);
    } catch (e) { toastErr(e); }
  }

  const pagesCount = () => Math.max(1, Math.ceil(st.total / st.size));
  function cellText(r, c) {
    if (c === '_center') return r.center_code || r.center_name || '';
    if (c === '_company') return r.company_name || '';
    if (c === '_episodes') return r.episodes ? String(r.episodes) : '';
    if (c === '_parent') return r.parent_title || (r.parent_number ? `Nº ${r.parent_number}` : '');
    if (fieldsByKey[c] && fieldsByKey[c].type === 'file') { const v = r.data[c]; return Array.isArray(v) ? v.map((x) => x.name).join(', ') : v && v.count ? `${v.count} documento(s)` : ''; }
    const f = fieldsByKey[c];
    if (f && f.type === 'date') return fmtDate(r.data[c]) + (f.options && f.options.show_age && ageOf(r.data[c]) !== null ? ` (${ageOf(r.data[c])} años)` : '');
    if (f && f.type === 'password') return r.data[c] ? '••••••' : '';
    if (f && f.type === 'signature') return r.data[c] && (r.data[c].signed || r.data[c].img) ? `Firmado ${fmtDateTime(r.data[c].at)}` : '';
    if (f && f.type === 'image') { const n = Array.isArray(r.data[c]) ? r.data[c].length : (r.data[c] && r.data[c].count) || 0; return n ? `${n} imagen${n > 1 ? 'es' : ''}` : ''; }
    if (f && f.type === 'phone') return r.data[c] ? V.phoneInfo(r.data[c]).display : '';
    if (f && f.type === 'iban') return r.data[c] ? V.ibanInfo(r.data[c]).display : '';
    if (f && ['miles', 'importe'].includes(f.type)) return r.data[c] === '' || r.data[c] == null ? '' : V.fmtNum(r.data[c], f.type);
    if (f && f.type === 'select') return r.data[c] || '';
    if (f && f.type === 'url') return r.data[c] || '';
    if (f && f.type === 'textarea') return r.data[c] || '';
    const v = cellValue(r, c, { reveal: false });
    return v instanceof Node ? v.textContent : String(v ?? '');
  }

  // ----- impresión -----
  function filterQS() {
    const qs = new URLSearchParams();
    if (embedded) qs.set('parent', opts.parent.id);
    if (st.q) qs.set('q', st.q);
    if (st.center) qs.set('center', st.center);
    appendFilters(qs);
    if (st.state) qs.set('state', st.state);
    if (st.mine) qs.set('mine', '1');
    if (st.overdue) qs.set('overdue', '1');
    if (st.allCo) qs.set('companies', 'all');
    return qs;
  }
  function filterSummary() {
    const parts = [];
    if (st.center) { const c = [...meta.centers, ...(scopeCenters ? mergedCenters() : [])].find((x) => String(x.id) === String(st.center)); parts.push(c ? c.name : 'Sin centro'); }
    if (st.q) parts.push(`búsqueda «${st.q}»`);
    if (advTargets) for (const c of st.adv) parts.push(condText(c, advTargets));
    return parts.join(' · ');
  }
  // ----- informes (listados configurables) -----
  async function fetchAllRows(qs) {
    qs.set('size', 1000);
    let rows = [], page = 1, total = 0;
    do { qs.set('page', page); const r = await api(`/apps/${key}/records?${qs}`); rows = rows.concat(r.rows); total = r.total; page++; } while (rows.length < total && page <= 10);
    return rows;
  }
  const sortParam = (k) => (!k ? 'number' : META_COLS[k] ? (META_COLS[k].sortKey || 'number') : k);
  function groupKeyLabel(cfg, r) {
    const g = cfg.group_by;
    if (g === '_center') return [String(r.center_id || ''), r.center_name ? `${r.center_code ? r.center_code + ' · ' : ''}${r.center_name}` : ''];
    const v = r.data[g];
    if (v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length)) return ['', ''];
    const f = fieldsByKey[g];
    if (f.type === 'checkbox') return [v ? '1' : '0', v ? 'Sí' : 'No'];
    if (f.type === 'user') return [String(v), usersById[v] ? usersById[v].name : `#${v}`];
    if (f.type === 'group') return [String(v), groupsById[v] ? groupLabel(groupsById[v]) : `Grupo #${v}`];
    return [String(v), String(v)];
  }
  /** HTML del informe: un bloque por grupo (opcionalmente en hoja nueva), tabla o fichas, columnas en blanco y firma. */
  // ----- informes numéricos -----
  const numFmt = (f, v, dec) => {
    const d = dec ?? (f && ['decimal', 'importe'].includes(f.type) ? 2 : 0);
    const n = Number(v || 0).toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: 'always' }); // 1.516,43
    return f && (/€/.test(f.label) || f.type === 'importe') ? `${n} €` : n;
  };
  const metricLabel = (m) => (m.fn === 'count' ? FNS.count : `${FNS[m.fn]} de ${(fieldsByKey[m.field] || {}).label || m.field}`);
  /** Valor de un cálculo sobre unos registros (los vacíos no cuentan en media, mínimo y máximo). */
  function calc(rows, m) {
    if (m.fn === 'count') return rows.length;
    const vals = rows.map((r) => r.data[m.field]).filter((v) => v !== '' && v !== null && v !== undefined && !Number.isNaN(Number(v))).map(Number);
    if (m.fn === 'sum') return vals.reduce((a, b) => a + b, 0);
    if (!vals.length) return null;
    if (m.fn === 'avg') return vals.reduce((a, b) => a + b, 0) / vals.length;
    return m.fn === 'min' ? Math.min(...vals) : Math.max(...vals);
  }
  const fmtMetric = (m, v) => (v === null ? '—' : m.fn === 'count' ? numFmt(null, v, 0) : numFmt(fieldsByKey[m.field], v, m.fn === 'avg' ? 2 : undefined));
  const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  /** Clave (ordenable) y etiqueta de un registro para una dimensión del resumen. */
  const AGE_BANDS = [[0, 17, 'Menos de 18'], [18, 25, '18 a 25'], [26, 35, '26 a 35'], [36, 45, '36 a 45'], [46, 55, '46 a 55'], [56, 65, '56 a 65'], [66, 200, 'Más de 65']];
  /** Claves de un registro en una dimensión: varias si es un campo de varias opciones (cuenta en cada una). */
  function dimKeys(dim, r) {
    const cm = String(dim || '').match(/^child:(.+)$/);
    if (cm) {
      const v = ((r.child_vals || {})[cm[1]] || []);
      return v.length ? v.map((x) => [x.toLocaleLowerCase('es'), x === 'true' ? 'Sí' : x === 'false' ? 'No' : x]) : [['~', '(sin datos)']];
    }
    const f = fieldsByKey[dim];
    if (f && f.type === 'multiselect') {
      const v = Array.isArray(r.data[dim]) ? r.data[dim].filter((x) => x !== '' && x != null) : [];
      return v.length ? v.map((x) => [String(x).toLocaleLowerCase('es'), String(x)]) : [['~', '(sin valor)']];
    }
    return [dimKey(dim, r)];
  }
  function dimKey(dim, r) {
    if (!dim) return ['', 'Total'];
    if (dim === '_region') return r.region ? [r.region.toLocaleLowerCase('es'), r.region] : ['~', '(sin comunidad)'];
    const am = dim.match(/^age:(.+)$/);
    if (am) {
      const a = ageOf(r.data[am[1]]);
      if (a == null) return ['~', '(sin fecha)'];
      const b = AGE_BANDS.find(([lo, hi]) => a >= lo && a <= hi) || AGE_BANDS[AGE_BANDS.length - 1];
      return [String(b[0]).padStart(3, '0'), b[2]];
    }
    const m = dim.match(/^date:([^:]+):([a-z]+)$/);
    if (m) {
      const d = String(r.data[m[1]] || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return ['~', '(sin fecha)'];
      const [y, mo, da] = d.split('-').map(Number);
      switch (m[2]) {
        case 'day': return [d, fmtDate(d)];
        case 'week': { const dt = new Date(y, mo - 1, da); dt.setDate(dt.getDate() - ((dt.getDay() + 6) % 7)); const k = isoD(dt); return [k, `Semana del ${fmtDate(k)}`]; }
        case 'month': return [d.slice(0, 7), `${MONTHS[mo - 1]} ${y}`];
        case 'quarter': { const q = Math.floor((mo - 1) / 3) + 1; return [`${y}-Q${q}`, `${q}.º trimestre ${y}`]; }
        default: return [String(y), String(y)];
      }
    }
    if (dim === '_center' || fieldsByKey[dim]) {
      const f = fieldsByKey[dim];
      if (f && f.type === 'center') return r.data[dim] ? [String(r.data[dim]), companyCenterName(r.data[dim])] : ['~', '(sin valor)'];
      const [k, l] = groupKeyLabel({ group_by: dim }, r);
      return k === '' ? ['~', '(sin valor)'] : [l.toLocaleLowerCase('es'), l];
    }
    return ['', ''];
  }
  let childDefs = []; // subapartados con sus campos (para agrupar informes por sus datos)
  const loadChildDefs = async () => {
    if (!(meta.children || []).length || childDefs.length) return childDefs;
    advTargets = advTargets || await filterTargets(meta);
    const by = new Map();
    for (const x of advTargets.list) if (x.t.includes('.')) { const ck = x.t.split('.')[0]; if (!by.has(ck)) by.set(ck, { key: ck, name: x.meta.app.name, fields: [] }); by.get(ck).fields.push(x.f); }
    childDefs = [...by.values()];
    return childDefs;
  };
  const dimLabel = (dim) => (summaryDims(meta.fields, childDefs).find(([k]) => k === dim) || [, dim === '' ? 'Total' : dim])[1];
  /** Pide a la vez los datos de los subapartados por los que agrupa el informe. */
  const childValsParam = (cfg, qs) => {
    const ks = [cfg.rows_by, cfg.cols_by].map((d) => String(d || '').match(/^child:(.+)$/)).filter(Boolean).map((m) => m[1]);
    if (ks.length) qs.set('child_vals', ks.join(','));
  };
  /** Tabla del resumen: filas (y columnas si es cruzado) con sus cálculos y la fila de total. */
  function computeSummary(rows, cfg) {
    const metrics = (cfg.metrics || []).length ? cfg.metrics : [{ fn: 'count' }];
    const byRow = new Map();
    for (const r of rows) for (const [k, l] of dimKeys(cfg.rows_by, r)) { if (!byRow.has(k)) byRow.set(k, { label: l, rows: [] }); byRow.get(k).rows.push(r); }
    const rowList = [...byRow.entries()].sort((a, b) => (a[0] === '~') - (b[0] === '~') || a[0].localeCompare(b[0], 'es', { numeric: true }));
    const rowsHead = cfg.rows_by ? dimLabel(cfg.rows_by) : '';
    if (cfg.cols_by) { // tabla cruzada: una columna por valor, con el primer cálculo
      const m = metrics[0];
      const colMap = new Map();
      for (const r of rows) for (const [k, l] of dimKeys(cfg.cols_by, r)) { if (!colMap.has(k)) colMap.set(k, l); }
      const colList = [...colMap.entries()].sort((a, b) => (a[0] === '~') - (b[0] === '~') || a[0].localeCompare(b[0], 'es', { numeric: true }));
      const cell = (rs, ck) => calc(rs.filter((r) => dimKeys(cfg.cols_by, r).some(([k]) => k === ck)), m);
      return {
        title: metricLabel(m), metrics: [m],
        head: [rowsHead || ' ', ...colList.map(([, l]) => l), 'Total'],
        body: rowList.map(([, g]) => [g.label, ...colList.map(([ck]) => cell(g.rows, ck)), calc(g.rows, m)]),
        foot: ['Total', ...colList.map(([ck]) => cell(rows, ck)), calc(rows, m)],
        fmt: (v, i) => (i === 0 ? v : fmtMetric(m, v)),
      };
    }
    return {
      title: '', metrics,
      head: [rowsHead || ' ', ...metrics.map(metricLabel)],
      body: cfg.rows_by ? rowList.map(([, g]) => [g.label, ...metrics.map((m) => calc(g.rows, m))]) : [],
      foot: ['Total', ...metrics.map((m) => calc(rows, m))],
      fmt: (v, i) => (i === 0 ? v : fmtMetric(metrics[i - 1], v)),
    };
  }
  function summaryHtml(rows, cfg) {
    if (!rows.length) return '<p class="rep-empty">No hay registros para estos criterios.</p>';
    const t = computeSummary(rows, cfg);
    const tr = (cells, tag = 'td') => `<tr>${cells.map((v, i) => `<${tag}${i ? ' class="n"' : ''}>${esc(tag === 'th' ? v : t.fmt(v, i))}</${tag}>`).join('')}</tr>`;
    return `${t.title ? `<h2 class="rg">${esc(t.title)}</h2>` : ''}<table class="rep sum"><thead>${tr(t.head, 'th')}</thead>
      <tbody>${t.body.map((x) => tr(x)).join('')}</tbody><tfoot>${tr(t.foot)}</tfoot></table>
      ${cfg.notes ? `<p class="rep-notes">${esc(cfg.notes)}</p>` : ''}<footer>${rows.length} registro${rows.length === 1 ? '' : 's'}</footer>`;
  }
  /** Lo mismo en CSV para Excel (punto y coma, coma decimal, con BOM). */
  function reportCsv(rows, cfg) {
    const q = (v) => { const x = String(v ?? ''); return /[;"\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
    const n = (v) => (v === null || v === undefined || v === '' ? '' : typeof v === 'number' ? String(Math.round(v * 100) / 100).replace('.', ',') : v);
    let lines = [];
    if (cfg.kind === 'summary') {
      const t = computeSummary(rows, cfg);
      lines = [t.head, ...t.body, t.foot].map((r) => r.map((v, i) => q(i ? n(v) : v)).join(';'));
    } else {
      const cols = cfg.columns.filter((k) => META_COLS[k] || fieldsByKey[k]);
      const lbl = (k) => (META_COLS[k] ? META_COLS[k].label : fieldsByKey[k].label);
      lines.push(cols.map((k) => q(lbl(k))).join(';'));
      for (const r of rows) lines.push(cols.map((k) => { const f = fieldsByKey[k]; return q(f && ['number', 'decimal', 'miles', 'importe'].includes(f.type) && r.data[k] !== '' && r.data[k] != null ? n(Number(r.data[k])) : cellText(r, k)); }).join(';'));
      if ((cfg.totals || []).length) lines.push(cols.map((k, i) => q((cfg.totals || []).includes(k) ? n(calc(rows, { fn: 'sum', field: k })) : i === 0 ? 'Total' : '')).join(';'));
    }
    return '\ufeff' + lines.join('\r\n');
  }
  function reportBody(rows, cfg, { timeOnly = false } = {}) {
    if (cfg.kind === 'summary') return summaryHtml(rows, cfg);
    const cols = cfg.columns.filter((k) => META_COLS[k] || fieldsByKey[k]);
    const lbl = (k) => (META_COLS[k] ? META_COLS[k].label : fieldsByKey[k].label);
    const val = (r, k) => {
      const f = fieldsByKey[k];
      if (timeOnly && f && f.type === 'datetime' && k === cfg.date_field && r.data[k]) return String(r.data[k]).slice(11, 16);
      return cellText(r, k);
    };
    const blank = cfg.blank_cols || [];
    // grupos
    const groups = new Map();
    for (const r of rows) {
      const [gk, gl] = cfg.group_by ? groupKeyLabel(cfg, r) : ['', ''];
      if (!groups.has(gk)) groups.set(gk, { label: gl, rows: [] });
      groups.get(gk).rows.push(r);
    }
    const list = [...groups.values()].sort((a, b) => (!a.label) - (!b.label) || a.label.localeCompare(b.label, 'es'));
    const gName = cfg.group_by === '_center' ? 'Centro' : cfg.group_by ? fieldsByKey[cfg.group_by].label : '';
    const tot = (cfg.totals || []).filter((k) => fieldsByKey[k]);
    const isTot = (k) => tot.includes(k);
    const sumOf = (rs, k) => numFmt(fieldsByKey[k], calc(rs, { fn: 'sum', field: k }));
    // fila de totales: «Total (n)» en la primera columna y la suma bajo cada campo a sumar
    const totRow = (rs, label) => `<tr class="tot">${cols.map((k, i) => `<td${isTot(k) ? ' class="n"' : ''}>${isTot(k) ? esc(sumOf(rs, k)) : i === 0 ? esc(label) : ''}</td>`).join('')}${blank.map(() => '<td></td>').join('')}</tr>`;
    const table = (rs) => `<table class="rep"><thead><tr>${cols.map((k) => `<th${isTot(k) ? ' class="n"' : ''}>${esc(lbl(k))}</th>`).join('')}${blank.map((b) => `<th class="blank">${esc(b)}</th>`).join('')}</tr></thead>
      <tbody>${rs.map((r) => `<tr>${cols.map((k) => `<td class="${[k === '_num' ? 'num' : '', isTot(k) ? 'n' : ''].join(' ').trim()}">${esc(isTot(k) && r.data[k] !== '' && r.data[k] != null ? numFmt(fieldsByKey[k], r.data[k]) : val(r, k))}</td>`).join('')}${blank.map(() => '<td class="blank"></td>').join('')}</tr>`).join('')}</tbody>
      ${tot.length ? `<tfoot>${totRow(rs, cfg.group_by ? 'Subtotal' : 'Total')}</tfoot>` : ''}</table>`;
    const totLine = (rs, label) => (tot.length ? `<p class="rep-tot">${esc(label)}: ${tot.map((k) => `${esc(fieldsByKey[k].label)} <b>${esc(sumOf(rs, k))}</b>`).join(' · ')}</p>` : '');
    const cards = (rs) => `<div class="rcards">${rs.map((r) => `<div class="rcard"><div class="rc-h">Nº ${esc(r.number)}${r.data[meta.app.title_field] ? ' · ' + esc(r.data[meta.app.title_field]) : ''}</div>
      <div class="grid">${cols.filter((k) => k !== '_num' && k !== meta.app.title_field).map((k) => {
        const f = fieldsByKey[k]; const span = f && f.type === 'textarea' ? 12 : 4;
        const v = val(r, k);
        return `<div class="box s${span}"><div class="l">${esc(lbl(k))}</div><div class="v${v ? '' : ' nil'}">${v ? esc(v) : '—'}</div></div>`;
      }).join('')}${blank.map((b) => `<div class="box s4"><div class="l">${esc(b)}</div><div class="v nil">&nbsp;</div></div>`).join('')}</div></div>`).join('')}</div>`;
    if (!rows.length) return '<p class="rep-empty">No hay registros para estos criterios.</p>';
    return list.map((g, i) => `<section class="rgroup${cfg.page_per_group && i > 0 ? ' pb' : ''}">
      ${cfg.group_by ? `<h2 class="rg">${esc(gName)}: ${esc(g.label || '(sin asignar)')} <span>${g.rows.length} registro${g.rows.length === 1 ? '' : 's'}</span></h2>` : ''}
      ${cfg.layout === 'cards' ? cards(g.rows) + totLine(g.rows, cfg.group_by ? 'Subtotal' : 'Total') : table(g.rows)}
      ${cfg.signature ? `<div class="firma"><div>${esc(cfg.signature)}</div><div>Fecha y hora</div></div>` : ''}
    </section>`).join('') + (cfg.group_by && list.length > 1 ? totLine(rows, 'Total general') : '') + (cfg.notes ? `<p class="rep-notes">${esc(cfg.notes)}</p>` : '')
      + `<footer>${rows.length} registro${rows.length === 1 ? '' : 's'}</footer>`;
  }
  async function outputReport(action, title, subtitle, bodyHtml, landscape, { rows, cfg } = {}) {
    const doc = { title, subtitle, bodyHtml, landscape };
    if (action === 'xlsx') { // Excel (CSV)
      const blob = new Blob([reportCsv(rows, cfg)], { type: 'text/csv;charset=utf-8' });
      const a = h('a', { href: URL.createObjectURL(blob), download: `${title}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9_-]+/g, '_') + '.csv' });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      return;
    }
    if (action === 'view') { // en pantalla, tal cual se imprimirá
      const frame = h('iframe.rep-view', { title: `Vista del informe ${title}`, srcdoc: docHtml(doc) });
      const vm = modal({ title: `👁 ${title}`, size: 'lg', content: frame,
        footer: [h('div.spacer'), h('button.btn', { onclick: () => vm.close() }, 'Cerrar'),
          h('button.btn', { onclick: () => outputReport('xlsx', title, subtitle, bodyHtml, landscape, { rows, cfg }) }, '📊 Excel'),
          h('button.btn', { onclick: () => outputReport('pdf', title, subtitle, bodyHtml, landscape) }, '⬇ PDF'),
          h('button.btn.primary', { onclick: () => printDoc(doc) }, '🖨 Imprimir')] });
      return;
    }
    if (action === 'pdf') {
      toast('Generando PDF…');
      const blob = await docPdf(doc);
      const a = h('a', { href: URL.createObjectURL(blob), download: `${title}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9_-]+/g, '_') + '.pdf' });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } else printDoc(doc);
  }
  /** Imprimir eligiendo campos: lo que se ve ahora (filtros, búsqueda, selección) con los campos elegidos. */
  async function adhocReport() {
    try { await loadChildDefs(); } catch { /* sin subapartados */ }
    const res = await editReport({ fields: meta.fields, app: meta.app, mode: 'print', canSave: state.me.is_superadmin, children: childDefs,
      defaults: { columns: columns.slice(), sort: st.sort ? (Object.keys(META_COLS).find((k) => META_COLS[k].sortKey === st.sort) || st.sort) : '', dir: st.dir || 'asc', landscape: columns.length > 6 } });
    if (!res) return;
    if (res.action === 'saveas') {
      const v = await promptDlg('Guardar como informe', [{ key: 'name', label: 'Nombre del informe', required: true, placeholder: 'Ej.: Trabajos del día' }], { ok: 'Guardar' });
      const name = v && v.name.trim();
      if (!name) return;
      try {
        const saved = await api(`/admin/apps/${meta.app.id}/reports`, { method: 'POST', body: { name, config: res.config } });
        reports.push(saved); drawPrintBtn(); toast('Informe guardado: ya está en el menú Imprimir', 'ok');
      } catch (e) { toastErr(e); }
      return;
    }
    try {
      const qs = filterQS();
      if (st.trash) qs.set('trash', '1');
      qs.set('sort', sortParam(res.config.sort)); qs.set('dir', res.config.dir);
      if (res.config.only_open) qs.set('state', 'open');
      childValsParam(res.config, qs);
      let rows = await fetchAllRows(qs);
      if (st.selected.size) rows = rows.filter((x) => st.selected.has(x.id));
      await outputReport(res.action, meta.app.name, filterSummary(), reportBody(rows, res.config), res.config.landscape, { rows, cfg: res.config });
    } catch (e) { toastErr(e); }
  }
  /** Lanza un informe guardado: se eligen periodo, grupo y centro, y se imprime o se descarga en PDF. */
  async function runReport(rp) {
    const cfg = rp.config;
    const df = cfg.date_field && fieldsByKey[cfg.date_field];
    const per = h('select', { id: 'rr-per' }, [...REPORT_PERIODS, ['range', 'Entre dos fechas…']].map(([v, l]) => h('option', { value: v, selected: (cfg.period || '') === v }, v === '' ? 'Todas las fechas' : l)));
    const from = h('input', { type: 'date', 'aria-label': 'Desde' }); const to = h('input', { type: 'date', 'aria-label': 'Hasta' });
    const one = h('input', { type: 'date', id: 'rr-one', 'aria-label': 'Día' });
    const range = h('div.row', { style: { gap: '6px', flexWrap: 'nowrap' } }, from, h('span.muted.small', 'a'), to);
    const syncPer = () => { range.hidden = per.value !== 'range'; };
    per.addEventListener('change', syncPer); syncPer();
    const gf = cfg.group_by && cfg.group_by !== '_center' ? fieldsByKey[cfg.group_by] : null;
    const gOpts = !gf ? [] : gf.type === 'group' ? (meta.groups || []).filter((g) => g.active).map((g) => [g.id, groupLabel(g)])
      : gf.type === 'user' ? meta.users.map((u) => [u.id, u.name]) : gf.type === 'select' ? (gf.options.choices || []).map((c) => [c, c]) : [];
    const gSel = h('select', { id: 'rr-g' }, h('option', { value: '' }, 'Todos'), gOpts.map(([v, l]) => h('option', { value: v }, l)));
    const cSel = h('select', { id: 'rr-c' }, h('option', { value: '' }, 'Todos los centros'), meta.centers.map((c) => h('option', { value: c.id, selected: String(st.center) === String(c.id) }, `${c.code ? c.code + ' · ' : ''}${c.name}`)));
    const onlyOpen = h('input', { type: 'checkbox', checked: !!cfg.only_open });
    // condiciones: las guardadas en el informe y las que se añadan ahora (nacionalidad, edad, consumos…)
    const targets = advTargets = advTargets || await filterTargets(meta);
    const conds = conditionsEditor(targets, cfg.filters || [], { title: 'Condiciones', hint: 'Se cumplen todas. Ej.: Sexo es Mujer · Fecha de nacimiento, edad mínima 65' });
    const keep = h('input', { type: 'checkbox' });
    let action = null;
    const m = modal({ title: `📄 ${rp.name}`,
      content: h('div.stack',
        conds.el,
        state.me.is_superadmin ? h('label.check', keep, 'Guardar estas condiciones en el informe') : null,
        df ? h('div.field', h('label', { for: 'rr-per' }, `${df.label}`), per, range) : null,
        gf && gOpts.length ? h('div.field', h('label', { for: 'rr-g' }, gf.label), gSel) : null,
        meta.centers.length > 1 ? h('div.field', h('label', { for: 'rr-c' }, 'Centro'), cSel) : null,
        meta.app.status_field ? h('label.check', onlyOpen, `Solo ${OPEN_L.toLowerCase()}`) : null,
        h('p.muted.small', cfg.kind === 'summary'
          ? `Calcula: ${(cfg.metrics || []).map(metricLabel).join(', ')}${cfg.rows_by ? ` · por ${dimLabel(cfg.rows_by).toLowerCase()}` : ''}${cfg.cols_by ? ` y ${dimLabel(cfg.cols_by).toLowerCase()}` : ''}`
          : `Campos: ${cfg.columns.map((k) => (META_COLS[k] ? META_COLS[k].label : fieldsByKey[k] ? fieldsByKey[k].label : k)).join(', ')}${(cfg.totals || []).length ? ` · Totales: ${cfg.totals.map((k) => (fieldsByKey[k] || {}).label || k).join(', ')}` : ''}`)),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'),
        h('button.btn', { onclick: () => { action = 'view'; m.close(); } }, '👁 Ver'), h('button.btn', { onclick: () => { action = 'xlsx'; m.close(); } }, '📊 Excel'),
        h('button.btn', { onclick: () => { action = 'pdf'; m.close(); } }, '⬇ PDF'), h('button.btn.primary', { onclick: () => { action = 'print'; m.close(); } }, '🖨 Imprimir')],
      onClose: async () => {
        if (!action) return;
        try {
          const qs = new URLSearchParams();
          if (cSel.value) qs.set('center', cSel.value);
          if (onlyOpen.checked) qs.set('state', 'open');
          if (gf && gSel.value) qs.set('f_' + gf.key, gSel.value);
          const cl = conds.value();
          condQS(cl, qs);
          if (keep.checked && rp.id) {
            try { await api(`/admin/reports/${rp.id}`, { method: 'PUT', body: { name: rp.name, config: { ...cfg, filters: cl } } }); rp.config = { ...cfg, filters: cl }; toast('Condiciones guardadas en el informe', 'ok'); } catch (e) { toastErr(e); }
          }
          const sub = cl.map((c) => condText(c, targets)).filter(Boolean);
          let single = false;
          if (df && per.value) {
            const r = per.value === 'range' ? { from: from.value, to: to.value } : presetRange(per.value);
            if (r.from) qs.set(`f_${df.key}__from`, r.from);
            if (r.to) qs.set(`f_${df.key}__to`, r.to);
            single = !!r.from && r.from === r.to;
            sub.push(`${df.label}: ${per.value === 'range' ? `${r.from ? fmtDate(r.from) : '…'} – ${r.to ? fmtDate(r.to) : '…'}` : (REPORT_PERIODS.find((x) => x[0] === per.value) || [, per.value])[1]}${single && per.value !== 'range' ? ` (${new Date(r.from + 'T12:00').toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })})` : ''}`);
          }
          if (cSel.value) sub.push(cSel.selectedOptions[0].textContent);
          if (gf && gSel.value) sub.push(`${gf.label}: ${gSel.selectedOptions[0].textContent}`);
          qs.set('sort', sortParam(cfg.sort)); qs.set('dir', cfg.dir || 'asc');
          childValsParam(cfg, qs);
          await loadChildDefs().catch(() => {});
          const rows = await fetchAllRows(qs);
          await outputReport(action, rp.name, sub.join(' · '), reportBody(rows, cfg, { timeOnly: single }), cfg.landscape, { rows, cfg });
        } catch (e) { toastErr(e); }
      } });
  }

  // más filas que estas no se imprimen de una vez: el navegador tarda mucho en preparar cientos de hojas y la pestaña
  // se queda bloqueada mientras tanto (para todo, mejor «Exportar a Excel»)
  const PRINT_MAX = 1000;
  async function printList() {
    const win = printWindow(); // en el móvil, la pestaña se abre ya (si se espera, el navegador la bloquea)
    const busy = busyStart('Preparando la impresión…', { pill: 300 });
    try {
      const qs = filterQS();
      if (st.trash) qs.set('trash', '1');
      if (st.sort) { qs.set('sort', st.sort); qs.set('dir', st.dir); }
      qs.set('size', PRINT_MAX); qs.set('page', 1);
      const r = await api(`/apps/${key}/records?${qs}`);
      let rows = r.rows || [];
      if (st.selected.size) rows = rows.filter((x) => st.selected.has(x.id));
      else if (r.total > PRINT_MAX) {
        busy.done();
        const ok = await confirmDlg(`Hay ${r.total.toLocaleString('es-ES')} registros: son muchas hojas y el navegador tardaría mucho en prepararlas (o se quedaría colgado). Se imprimirán los ${PRINT_MAX.toLocaleString('es-ES')} primeros, en el orden de la lista. Para tenerlos todos, usa «Exportar a Excel», o filtra la lista antes de imprimir.`, { ok: `Imprimir los ${PRINT_MAX.toLocaleString('es-ES')} primeros` });
        if (!ok) { if (win) win.close(); return; }
      }
      const cols = columns.map(colDef);
      const body = `<table><thead><tr>${cols.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>
        ${rows.map((r) => `<tr class="${r.deleted_at ? 'deleted' : ''}">${cols.map((c) => `<td>${esc(cellText(r, c.key))}</td>`).join('')}</tr>`).join('')}
        </tbody></table><footer>${rows.length} registro${rows.length === 1 ? '' : 's'}${st.selected.size ? ' seleccionados' : ''}</footer>`;
      await printDoc({ title: meta.app.name, subtitle: filterSummary() + (!st.selected.size && r.total > rows.length ? `${filterSummary() ? ' · ' : ''}${rows.length} primeros de ${r.total}` : ''), bodyHtml: body, landscape: cols.length > 6 }, win);
    } catch (e) { if (win) win.close(); toastErr(e); } finally { busy.done(); }
  }
  /** Parte / ficha imprimible: cabecera con empresa y Nº, campos en recuadros según el diseño y casillas de firma. */
  /** Pasar un registro (con sus apartados) a otra empresa: allí recibe su Nº y su centro. */
  async function moveCompany(rec, closeForm) {
    let targets = [];
    try { targets = await api(`/apps/${key}/move-targets`); } catch (e) { return toastErr(e); }
    if (!targets.length) return toast('No tienes permiso para crear registros de esta aplicación en otra empresa', 'error');
    const comp = h('select', { id: 'mv-company' }, targets.map((c) => h('option', { value: c.id }, c.name)));
    const cen = h('select', { id: 'mv-center' });
    const sync = () => { const t = targets.find((c) => String(c.id) === comp.value); clear(cen, t.no_center ? h('option', { value: '' }, '— Sin centro —') : null, t.centers.map((c) => h('option', { value: c.id }, `${c.code ? c.code + ' · ' : ''}${c.name}`))); };
    comp.onchange = sync; sync();
    const title = String(rec.data[meta.app.title_field] || `Nº ${rec.number}`);
    const mm = modal({ title: `⇆ Pasar a otra empresa: ${title}`, size: 'sm',
      content: h('div.stack',
        h('div.field', h('label', { for: 'mv-company' }, 'Empresa de destino'), comp),
        h('div.field', h('label', { for: 'mv-center' }, 'Centro'), cen),
        h('p.muted.small', `Pasa con todo su historial${(meta.children || []).length ? ` y sus apartados (${meta.children.map((c) => c.name).join(', ')})` : ''}. Allí recibirá un Nº nuevo de esa empresa. Los datos que dependen de la empresa (centro de trabajo, grupo, enlaces a otros registros) se vacían. Dejará de verse en esta empresa.`)),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => mm.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
        const cname = comp.selectedOptions[0].textContent;
        if (!(await confirmDlg(`¿Pasar «${title}» a ${cname}?`, { ok: 'Pasar' }))) return;
        try {
          const r = await api(`/apps/${key}/records/${rec.id}/move-company`, { method: 'POST', body: { company_id: Number(comp.value), center_id: cen.value ? Number(cen.value) : null } });
          mm.close(); closeForm && closeForm();
          toast(`«${title}» pasado a ${r.company}: allí es el Nº ${r.number}${r.cleared.length ? ` (vaciado: ${r.cleared.join(', ')})` : ''}`, 'ok');
          load(); onCountsChanged && onCountsChanged();
        } catch (e) { toastErr(e); }
      } }, '⇆ Pasar')] });
  }
  // ----- plantillas de impresión (diseñadas en Apps y campos) -----
  let tplList = null;
  const templates = async () => (tplList ??= await api(`/apps/${key}/templates`).catch(() => []));
  const childMeta = {};
  /** Datos para dibujar la plantilla de un registro: textos, empresa del membrete y filas de los subapartados. */
  async function tplCtx(tp, rec, lh) {
    const children = {};
    for (const ch of new Set(tp.config.elements.filter((e) => e.type === 'table').map((e) => e.child))) {
      try {
        childMeta[ch] ??= await api(`/apps/${ch}`);
        const rows = (await api(`/apps/${ch}/records?parent=${rec.id}&size=200`)).rows || [];
        children[ch] = { rows, fields: childMeta[ch].fields, users: childMeta[ch].users };
      } catch { children[ch] = { rows: [], fields: [] }; }
    }
    // subapartado: datos del registro principal ({{padre__nombre}}…), si el usuario puede verlo
    let parent = null, pMeta = null;
    if (meta.parent_app && rec.parent_id && JSON.stringify(tp.config).includes('padre__')) {
      try { pMeta = childMeta[meta.parent_app.key] ??= await api(`/apps/${meta.parent_app.key}`); parent = await api(`/apps/${meta.parent_app.key}/records/${rec.parent_id}`); } catch { parent = null; }
    }
    const pText = (k) => { if (k === '_number') return parent ? String(parent.number ?? '') : ''; const f = parent && pMeta && pMeta.fields.find((x) => x.key === k); return f ? fmtField(f, parent.data[k], { users: pMeta.users }) : ''; };
    const pfb = pMeta ? Object.fromEntries(pMeta.fields.map((f) => [`padre__${f.key}`, { ...f, key: `padre__${f.key}`, label: f.label }])) : {};
    return { rec, appKey: key, appName: meta.app.name, fieldsByKey: { ...fieldsByKey, ...pfb }, company: (lh && lh.company) || (state.me.companies || []).find((c) => c.id === state.companyId) || {},
      children, users: meta.users, text: (k) => (k.startsWith('padre__') ? pText(k.slice(7)) : fieldsByKey[k] ? cellText(rec, k) : '') };
  }
  const tplFilename = (tp, rec) => `${tp.name}_${rec ? rec.number : 'varios'}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9_-]+/g, '_') + '.pdf';
  async function useTemplate(tp, recs, pdf) {
    if (pdf) toast('Generando PDF…');
    try {
      const lh = await api(`/apps/${key}/records/${recs[0].id}/letterhead`).catch(() => null);
      const ctxs = [];
      for (const r of recs) ctxs.push(await tplCtx(tp, r, lh));
      await outputTemplate(tp, ctxs, { pdf, filename: tplFilename(tp, recs.length === 1 ? recs[0] : null), title: recs.length === 1 ? `${meta.app.name} Nº ${recs[0].number}` : tp.name });
    } catch (e) { toastErr(e); }
  }
  /** PDF (Blob) de una plantilla para un registro, sin descargarlo (p. ej. para adjuntarlo a un correo). */
  async function templatePdf(tplId, rec) {
    const list = await templates();
    let tp = list.find((t) => t.id === Number(tplId));
    if (!tp) { tplList = null; tp = (await templates()).find((t) => t.id === Number(tplId)); }
    if (!tp) throw new Error('La plantilla del PDF ya no existe: revísala en el botón de correo');
    const lh = await api(`/apps/${key}/records/${rec.id}/letterhead`).catch(() => null);
    return outputTemplate(tp, [await tplCtx(tp, rec, lh)], { pdf: true, download: false, title: tp.name });
  }
  /** Botón con las plantillas de la app (imprimir o PDF con cada una). */
  function templatesMenu(recsFn, label = '📄 Plantillas', { small = false, up = false } = {}) {
    const holder = h('span.tpl-menu');
    templates().then((list) => {
      if (!list.length) return;
      const btn = h(small ? 'button.btn.sm' : 'button.btn', { title: 'Imprimir o descargar con una plantilla' }, label);
      const dd = dropdown(btn, list.flatMap((tp) => [
        { label: `🖨 ${tp.name}`, onclick: async () => useTemplate(tp, await recsFn(), false) },
        { label: `⬇ ${tp.name} (PDF)`, onclick: async () => useTemplate(tp, await recsFn(), true) }]));
      if (up) dd.classList.add('up');
      clear(holder, dd);
    });
    return holder;
  }
  async function printRecord(rec) {
    const tp = (await templates()).find((t) => t.is_default);
    if (tp) return useTemplate(tp, [rec], false);
    printDoc(await parteFor(rec));
  }
  /** Parte con el membrete (empresa y centro de coste de quien lo imprime). */
  async function parteFor(rec) { return parteDoc(rec, await api(`/apps/${key}/records/${rec.id}/letterhead`).catch(() => null)); }
  const parteFilename = (rec) => `${meta.app.name}_${rec.number}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9_-]+/g, '_') + '.pdf';
  /** Descarga el parte en PDF (idéntico al impreso). */
  async function downloadPdf(rec) {
    const tp = (await templates()).find((t) => t.is_default);
    if (tp) return useTemplate(tp, [rec], true);
    toast('Generando PDF…');
    try {
      const blob = await docPdf(await parteFor(rec));
      const a = h('a', { href: URL.createObjectURL(blob), download: parteFilename(rec) });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) { toastErr(e); }
  }
  function parteDoc(rec, lh = null) {
    const company = (lh && lh.company) || (state.me.companies || []).find((c) => c.id === state.companyId) || {};
    const center = lh && lh.center;
    const SPAN = { xs: 2, sm: 3, md: 4, lg: 6, xl: 8, full: 12, half: 4, third: 3 };
    const sigFields = meta.fields.filter((f) => f.type === 'signature');
    const box = (label, value, span, rows = 1) => `<div class="box s${span}"${rows > 1 ? ` style="min-height:${11 * rows}mm"` : ''}>
      <div class="l">${esc(label)}</div><div class="v${value ? '' : ' nil'}">${value ? esc(value) : '—'}</div></div>`;
    let html = '';
    const groups = formGroups().groups;
    groups.forEach((g, gi) => {
      const keys = g.keys.filter((k) => fieldsByKey[k] && fieldsByKey[k].type !== 'signature' && !(k === meta.app.title_field && rec.data[k])); // el título ya va en la cabecera
      if (!keys.length && !(gi === 0)) return;
      let inner = gi === 0 && meta.centers.length
        ? box('Centro', rec.center_name ? `${rec.center_code ? rec.center_code + ' · ' : ''}${rec.center_name}` : '', 4) : '';
      for (const k of keys) {
        const f = fieldsByKey[k];
        const span = f.type === 'textarea' && !SPAN[f.width] ? 12 : (SPAN[f.width] || 4);
        if (f.type === 'qr') { // el QR y su código, para que el cliente consulte su encargo
          const q = rec.data[k];
          inner += `<div class="box s${Math.max(span, 4)} qr-box"><div class="l">${esc(f.label)}</div><div class="qr-in">
            <img src="/api/apps/${esc(key)}/records/${rec.id}/qr/${esc(k)}?img=1" alt="">
            <div><div class="qr-t">Escanee el código para ver el estado de su encargo</div>${q && q.pin ? `<div class="qr-c">Código: <b>${esc(q.pin)}</b></div>` : ''}</div></div></div>`;
          continue;
        }
        if (f.type === 'image') {
          const imgs = Array.isArray(rec.data[k]) ? rec.data[k] : [];
          inner += `<div class="box s${span}"><div class="l">${esc(f.label)}</div>${imgs.length
            ? `<div class="pics">${imgs.map((x) => `<img src="/api/apps/${esc(key)}/records/${rec.id}/files/${x.id}" alt="">`).join('')}</div>`
            : '<div class="v nil">—</div>'}</div>`;
          continue;
        }
        inner += box(f.label, cellText(rec, k), span, ['textarea', 'multiselect'].includes(f.type) ? (f.height || 1) + (f.type === 'textarea' ? 1 : 0) : 1);
      }
      if (inner) html += `<div class="sec">${g.title ? `<div class="sec-h">${esc(g.title)}</div>` : ''}<div class="grid">${inner}</div></div>`;
    });
    // firmas: los campos «Firma» de la app; en Recados, si no hay ninguno, casillas en blanco para firmar a mano
    let sigs = sigFields.map((f) => {
      const v = rec.data[f.key];
      return `<div class="sig"><div class="l">${esc(f.label)}</div><div class="im">${v && v.img ? `<img src="${esc(v.img)}" alt="">` : ''}</div>
        <div class="d">${v && v.at ? 'Firmado el ' + esc(fmtDateTime(v.at)) : 'Fecha:'}</div></div>`;
    }).join('');
    if (!sigFields.length && key === 'recados') sigs = ['Entregado por', 'Recibido por', 'Realizado (fecha y firma)'].map((l) => `<div class="sig"><div class="l">${l}</div><div class="im"></div><div class="d">Nombre y fecha:</div></div>`).join('');
    const titleVal = rec.data[meta.app.title_field];
    const body = `<div class="doc" style="--accent:${esc(meta.app.color || '#334155')}">
      <div class="doc-head">
        <div class="doc-company">${company.has_logo ? `<img src="/api/companies/${company.id}/logo" alt="">` : ''}
          <div><div class="nm">${esc(company.name || '')}</div>
          <div class="dt">${(center
    // membrete: el centro de coste (nombre, dirección y contacto) con el CIF de la empresa
    ? [`${center.name}${company.cif ? ` · CIF ${company.cif}` : ''}`, center.address, center.contact.map((x) => x.value).join(' · ')]
    : [company.cif ? 'CIF ' + company.cif : '', company.address, [company.phone, company.email].filter(Boolean).join(' · ')]).filter(Boolean).map(esc).join('<br>')}</div></div></div>
        <div class="doc-id"><div class="ty">${esc(meta.app.name)}</div><div class="no">Nº ${esc(rec.number)}</div>
          <div class="dd">Fecha: ${esc(fmtDate(String(rec.created_at).slice(0, 10)))}</div></div>
      </div>
      ${titleVal ? `<div class="doc-title">${esc(cellText(rec, meta.app.title_field))}${rec.deleted_at ? '<span class="stamp">ANULADO</span>' : ''}</div>` : ''}
      <div class="doc-sub">Creado el ${esc(fmtDateTime(rec.created_at))}${rec.created_by_name ? ' por ' + esc(rec.created_by_name) : ''}${rec.updated_at !== rec.created_at ? ` · Última modificación ${esc(fmtDateTime(rec.updated_at))}` : ''}</div>
      ${html}
      ${sigs ? `<div class="sigs">${sigs}</div>` : ''}
    </div>`;
    return { title: `${meta.app.name} Nº ${rec.number}`, bodyHtml: body, bare: true };
  }

  // ----- calendario: mes, semana y día (con horas) -----

  const DOW = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const parseD = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const monday = (d) => addDays(d, -((d.getDay() + 6) % 7));
  const calF = () => fieldsByKey[st.calField];
  const hasTime = () => calF() && calF().type === 'datetime';
  /** Hora del registro («09:30») o '' si no tiene (campo solo fecha o sin hora). */
  const timeOf = (r) => { const v = String(r.data[st.calField] || ''); return hasTime() && v.length >= 16 ? v.slice(11, 16) : ''; };
  const mins = (r) => { const t = timeOf(r); return t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : -1; };
  function monthGrid() {
    const [y, m] = st.calMonth.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const start = monday(first);
    const days = [];
    for (let i = 0; i < 42; i++) days.push(addDays(start, i));
    while (days.length > 35 && days[days.length - 7].getMonth() !== m - 1) days.splice(-7); // quita semanas sobrantes
    return { y, m, days };
  }
  /** Días visibles según la vista (mes: rejilla; semana: lunes a domingo; día: uno). */
  function calDays() {
    const a = parseD(st.calDay || iso(new Date()));
    if (st.calMode === 'day') return [a];
    if (st.calMode === 'week') { const s = monday(a); return Array.from({ length: 7 }, (_, i) => addDays(s, i)); }
    return monthGrid().days;
  }
  function colorOf(r) {
    if (st.colorField === '-') return meta.app.color || '#6366f1';
    return choiceColor(fieldsByKey[st.colorField], r.data[st.colorField]);
  }
  const titleOf = (r) => String(r.data[meta.app.title_field] || `Nº ${r.number}`);
  /**
   * Datos que se ven en cada trabajo del calendario: los que elige el usuario (botón «Datos»), si no los de la app
   * (Apps y campos) y, si no hay, las columnas del listado. Así cada app enseña el dato que le piden (matrícula, dirección…).
   */
  const calColsKey = `calf:${key}`;
  const appCalCols = (() => { try { return JSON.parse(meta.app.calendar_fields || 'null'); } catch { return null; } })();
  const calColOk = (c) => c === '_center' || c === '_num' || (fieldsByKey[c] && !['password', 'signature', 'image', 'file'].includes(fieldsByKey[c].type));
  let myCalCols = null; try { myCalCols = JSON.parse(localStorage.getItem(calColsKey) || 'null'); } catch { myCalCols = null; }
  /** Lista elegida (del usuario o de la app) o null si se usan las columnas del listado. */
  const chosenCalCols = () => { const l = Array.isArray(myCalCols) ? myCalCols : Array.isArray(appCalCols) && appCalCols.length ? appCalCols : null; return l ? l.filter(calColOk) : null; };
  const detailsOf = (r) => {
    const chosen = chosenCalCols();
    const cols = chosen || columns.filter((c) => c !== meta.app.title_field && c !== st.calField && c !== '_num' && (c === '_center' || fieldsByKey[c]));
    return cols.map((c) => [c === '_num' ? 'Nº' : colDef(c).label, c === '_num' ? String(r.number ?? '') : cellText(r, c)]).filter(([, v]) => v).slice(0, chosen ? 12 : 5);
  };
  /** Elegir qué datos se ven en el calendario (solo para este usuario, en este navegador). */
  function pickCalCols() {
    const cur = new Set(chosenCalCols() || columns.filter((c) => c !== meta.app.title_field && c !== st.calField && c !== '_num' && calColOk(c)).slice(0, 5)); // lo que se ve ahora
    const opts = [['_num', 'Nº'], ['_center', 'Centro'], ...meta.fields.filter((f) => calColOk(f.key) && f.key !== meta.app.title_field).map((f) => [f.key, f.label])];
    const boxes = opts.map(([k, l]) => { const cb = h('input', { type: 'checkbox', value: k, checked: cur.has(k) }); return h('label.check', cb, l); });
    const store = (v) => { myCalCols = v; try { if (v) localStorage.setItem(calColsKey, JSON.stringify(v)); else localStorage.removeItem(calColsKey); } catch { /* solo esta sesión */ } m.close(); drawCalendar(); };
    const m = modal({ title: '🏷 Datos que se ven en el calendario', size: 'sm',
      content: h('div.stack', { style: { gap: '6px' } }, h('p.muted.small', 'Marca los datos que quieres ver en cada trabajo (además del título). Se guarda para ti en este navegador.'), h('div.cal-cols', boxes)),
      footer: [h('button.btn', { onclick: () => store(null) }, Array.isArray(appCalCols) && appCalCols.length ? 'Los de la aplicación' : 'Las columnas de la lista'), h('div.spacer'),
        h('button.btn', { onclick: () => m.close() }, 'Cancelar'),
        h('button.btn.primary', { onclick: () => store(boxes.map((b) => b.querySelector('input')).filter((i) => i.checked).map((i) => i.value)) }, 'Aplicar')] });
  }
  /** Texto del aviso flotante: fecha y hora, Nº y detalles. */
  const tipOf = (r) => [`${titleOf(r)} (Nº ${r.number})`, `${fmtDate(r.data[st.calField])}${timeOf(r) ? ' · ' + timeOf(r) : ''}`, ...detailsOf(r).map(([l, v]) => `${l}: ${v}`)].join('\n');
  let calRows = [];
  async function loadCalendar() {
    const days = calDays();
    const qs = filterQS();
    qs.set('date_field', st.calField); qs.set('from', iso(days[0])); qs.set('to', iso(days[days.length - 1]));
    qs.set('size', 1000); qs.set('sort', st.calField); qs.set('dir', 'asc');
    try { calRows = (await api(`/apps/${key}/records?${qs}`)).rows; drawCalendar(); } catch (e) { toastErr(e); }
  }
  function byDay() {
    const map = {};
    for (const r of calRows) { const d = String(r.data[st.calField] || '').slice(0, 10); (map[d] = map[d] || []).push(r); }
    for (const k of Object.keys(map)) map[k].sort((a, b) => mins(a) - mins(b)); // por hora
    return map;
  }
  const newAt = (k, hm) => P.create && openRecord(null, { [st.calField]: hasTime() ? `${k}T${hm || '09:00'}` : k });
  /** Trabajo en la rejilla del mes / agenda: punto de color, hora y título. */
  const chip = (r, { detail = false } = {}) => h('button.cal-ev', {
    class: [isClosed(r) ? 'closed' : '', calF() && dueState(r, calF()) === 'over' ? 'over' : ''].join(' '),
    style: { '--c': colorOf(r) }, title: tipOf(r), 'aria-label': `${timeOf(r) ? timeOf(r) + ', ' : ''}${titleOf(r)}`,
    onclick: (e) => { e.stopPropagation(); openRecord(r); } },
  h('span.cal-dot', { 'aria-hidden': 'true' }), timeOf(r) ? h('span.cal-time', timeOf(r)) : null, h('span.cal-t', titleOf(r)),
  detail || chosenCalCols() ? h('span.cal-det', detailsOf(r).map(([, v]) => v).join(' · ')) : null);

  function drawCalendar() {
    const today = iso(new Date());
    const map = byDay();
    const days = calDays();
    const anchor = parseD(st.calDay || today);
    const fmtL = (d, o) => d.toLocaleDateString('es-ES', o);
    const cap = (s) => s.replace(/^./, (c) => c.toUpperCase());
    const title = st.calMode === 'day' ? cap(fmtL(anchor, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))
      : st.calMode === 'week' ? `${fmtL(days[0], { day: 'numeric', month: 'short' })} – ${fmtL(days[6], { day: 'numeric', month: 'short', year: 'numeric' })}`
        : cap(fmtL(new Date(monthGrid().y, monthGrid().m - 1, 1), { month: 'long', year: 'numeric' }));
    const go = (d) => { st.calDay = iso(d); st.calMonth = st.calDay.slice(0, 7); load(); };
    const shift = (n) => {
      if (st.calMode === 'month') { const [y, m] = st.calMonth.split('-').map(Number); go(new Date(y, m - 1 + n, 1)); }
      else go(addDays(anchor, n * (st.calMode === 'week' ? 7 : 1)));
    };
    const setMode = (md) => { st.calMode = md; if (md === 'month') st.calMonth = (st.calDay || today).slice(0, 7); load(); };
    const modeSeg = h('div.seg', { role: 'group', 'aria-label': 'Vista del calendario' },
      [['month', 'Mes'], ['week', 'Semana'], ['day', 'Día']].map(([md, l]) => h('button', { class: st.calMode === md ? 'on' : '', 'aria-pressed': String(st.calMode === md), onclick: () => setMode(md) }, l)));
    const dateSel = h('select', { id: 'cal-date-sel', onchange: (e) => { st.calField = e.target.value; load(); } }, dateFields.map((f) => h('option', { value: f.key, selected: f.key === st.calField }, f.label)));
    const colorSel = h('select', { id: 'cal-color-sel', onchange: (e) => { st.colorField = e.target.value; saveSt(); drawCalendar(); } },
      h('option', { value: '-' }, 'Sin color'), colorFields.map((f) => h('option', { value: f.key, selected: f.key === st.colorField }, f.label)));

    let body;
    if (st.calMode === 'month') {
      const { m } = monthGrid();
      const MAX = 4;
      body = h('div.cal-grid',
        DOW.map((d) => h('div.cal-dow', d)),
        days.map((d) => {
          const k = iso(d); const list = map[k] || [];
          return h('div.cal-day', {
            role: 'group', 'aria-label': `${fmtL(d, { weekday: 'long', day: 'numeric', month: 'long' })}${k === today ? ', hoy' : ''}: ${list.length ? list.length + ' elemento' + (list.length === 1 ? '' : 's') : 'nada'}`,
            class: [d.getMonth() !== m - 1 ? 'out' : '', k === today ? 'today' : '', d.getDay() % 6 === 0 ? 'we' : ''].join(' '),
            title: P.create ? 'Doble clic para crear' : '', ondblclick: () => newAt(k),
          }, h('button.cal-num', { type: 'button', title: 'Ver el día', 'aria-label': `Ver el ${fmtL(d, { day: 'numeric', month: 'long' })}`, onclick: (e) => { e.stopPropagation(); st.calMode = 'day'; go(d); } }, d.getDate()),
          list.slice(0, MAX).map((r) => chip(r)),
          list.length > MAX ? h('button.cal-more', { onclick: () => openDay(k, list) }, `+${list.length - MAX} más`) : null);
        }));
    } else body = timeGrid(days, map, today);
    // agenda (móvil, y en semana/día sin horas): días con trabajos, cada uno con hora y detalles
    const agendaDays = (st.calMode === 'month' ? days.filter((d) => d.getMonth() === monthGrid().m - 1) : days).filter((d) => map[iso(d)]);
    const agenda = h('div.cal-agenda', agendaDays.length ? agendaDays.map((d) => h('div.cal-agenda-day',
      h('div.cal-agenda-date', { class: iso(d) === today ? 'today' : '' }, h('strong', d.getDate()), h('span', fmtL(d, { weekday: 'short', month: 'short' }))),
      h('div', map[iso(d)].map((r) => chip(r, { detail: true }))))) : h('div.empty', 'Nada en este periodo'));
    const legend = st.colorField !== '-' ? h('div.cal-legend', (fieldsByKey[st.colorField].options.choices || []).map((c) => h('span', { style: { '--c': choiceColor(fieldsByKey[st.colorField], c) } }, c))) : null;
    const count = calRows.filter((r) => days.some((d) => iso(d) === String(r.data[st.calField] || '').slice(0, 10))).length;
    clear(calCard,
      h('div.cal-head',
        h('div.cal-nav',
          h('button.btn.sm', { onclick: () => go(new Date()) }, 'Hoy'),
          h('div.btn-group.cal-arrows', h('button.btn.sm', { 'aria-label': 'Anterior', onclick: () => shift(-1) }, '‹'), h('button.btn.sm', { 'aria-label': 'Siguiente', onclick: () => shift(1) }, '›')),
          h('h2.cal-title', { 'aria-live': 'polite' }, title), h('span.cal-count', `${count} ${count === 1 ? 'trabajo' : 'trabajos'}`)),
        h('div.cal-tools', modeSeg,
          dateFields.length > 1 ? h('label.cal-opt', h('span', 'Fecha'), dateSel) : null,
          colorFields.length ? h('label.cal-opt', h('span', 'Color'), colorSel) : null,
          h('button.btn.sm', { type: 'button', title: 'Elegir qué datos se ven en cada trabajo', onclick: pickCalCols }, '🏷 Datos'))),
      h('div.desktop-only', body), h('div.mobile-only', agenda), legend,
      h('div.cal-foot', P.create ? (hasTime() && st.calMode !== 'month' ? 'Doble clic en una hora para crear un trabajo a esa hora' : 'Doble clic en un día para crear') : ''));
    if (st.calMode !== 'month') { const sc = calCard.querySelector('.tg-scroll'); if (sc) sc.scrollTop = sc.dataset.start ? Number(sc.dataset.start) : 0; }
  }
  /** Semana / día con horas: cada trabajo en su franja (1 h), los que coinciden se reparten el ancho; sin hora, arriba. */
  function timeGrid(days, map, today) {
    const HOUR = 48; // px por hora
    if (!hasTime()) { // campo solo fecha: columnas por día con la lista
      return h('div.tg.tg-dates', { style: { '--n': days.length } },
        days.map((d) => h('div.tg-colhead', { class: iso(d) === today ? 'today' : '' }, h('span', DOW[(d.getDay() + 6) % 7]), h('strong', d.getDate()))),
        days.map((d) => h('div.tg-datecol', { ondblclick: () => newAt(iso(d)) }, (map[iso(d)] || []).map((r) => chip(r, { detail: days.length === 1 })))));
    }
    const all = days.flatMap((d) => map[iso(d)] || []);
    const timed = all.filter((r) => timeOf(r));
    const first = Math.min(7, ...timed.map((r) => Math.floor(mins(r) / 60)));
    const last = Math.max(20, ...timed.map((r) => Math.floor(mins(r) / 60) + 1));
    const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);
    const now = new Date();
    const col = (d) => {
      const k = iso(d);
      const list = (map[k] || []).filter((r) => timeOf(r));
      // reparto en columnas de los que se solapan (duración: 1 h)
      const lanes = []; const place = new Map();
      for (const r of list) {
        const s = mins(r); let li = lanes.findIndex((end) => end <= s);
        if (li < 0) { li = lanes.length; lanes.push(0); }
        lanes[li] = s + 60; place.set(r, li);
      }
      const n = Math.max(1, lanes.length);
      return h('div.tg-col', { class: [k === today ? 'today' : '', d.getDay() % 6 === 0 ? 'we' : ''].join(' '), style: { height: `${hours.length * HOUR}px` },
        ondblclick: (e) => { if (e.target.closest('.tg-ev')) return; const y = e.offsetY; const hh = first + Math.floor(y / HOUR); const mm = y % HOUR < HOUR / 2 ? '00' : '30'; newAt(k, `${String(hh).padStart(2, '0')}:${mm}`); } },
      hours.map((hh) => h('div.tg-slot', { style: { top: `${(hh - first) * HOUR}px`, height: `${HOUR}px` } })),
      k === today && now.getHours() >= first && now.getHours() <= last ? h('div.tg-now', { style: { top: `${((now.getHours() - first) * 60 + now.getMinutes()) / 60 * HOUR}px` } }) : null,
      list.map((r) => {
        const s = mins(r); const li = place.get(r);
        return h('button.tg-ev', { class: [isClosed(r) ? 'closed' : '', calF() && dueState(r, calF()) === 'over' ? 'over' : ''].join(' '),
          style: { '--c': colorOf(r), top: `${(s / 60 - first) * HOUR}px`, height: `${HOUR - 3}px`, left: `calc(${(li / n) * 100}% + 2px)`, width: `calc(${100 / n}% - 4px)` },
          title: tipOf(r), 'aria-label': `${timeOf(r)}, ${titleOf(r)}`, onclick: (e) => { e.stopPropagation(); openRecord(r); } },
        h('span.tg-ev-h', h('span.cal-time', timeOf(r)), h('span.cal-t', titleOf(r))), days.length === 1 || n === 1 || chosenCalCols() ? h('span.cal-det', detailsOf(r).map(([, v]) => v).join(' · ')) : null);
      }));
    };
    const untimed = days.map((d) => (map[iso(d)] || []).filter((r) => !timeOf(r)));
    const scroll = h('div.tg-scroll', { dataset: { start: String(Math.max(0, (8 - first) * HOUR)) } },
      h('div.tg-body', { style: { '--n': days.length } },
        h('div.tg-hours', hours.map((hh) => h('div.tg-hour', { style: { height: `${HOUR}px` } }, `${String(hh).padStart(2, '0')}:00`))),
        days.map(col)));
    return h('div.tg', { style: { '--n': days.length } },
      h('div.tg-head', h('div.tg-corner'), days.map((d) => h('div.tg-colhead', { class: iso(d) === today ? 'today' : '' },
        h('span', DOW[(d.getDay() + 6) % 7]), h('button.tg-daynum', { type: 'button', 'aria-label': `Ver el ${d.toLocaleDateString('es-ES', { day: 'numeric', month: 'long' })}`, onclick: () => { st.calMode = 'day'; st.calDay = iso(d); load(); } }, d.getDate())))),
      untimed.some((l) => l.length) ? h('div.tg-allday', h('div.tg-corner.small', 'Sin hora'), untimed.map((l, i) => h('div', { ondblclick: () => newAt(iso(days[i])) }, l.map((r) => chip(r))))) : null,
      scroll);
  }
  function openDay(k, list) {
    const m = modal({ title: cap0(parseD(k).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' })), size: 'sm',
      content: h('div.stack', { style: { gap: '6px' } }, list.map((r) => h('div', { onclick: () => m.close() }, chip(r, { detail: true })))),
      footer: [h('button.btn', { onclick: () => { m.close(); st.calMode = 'day'; st.calDay = k; load(); } }, 'Ver el día completo'), h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cerrar')] });
  }
  const cap0 = (s) => s.replace(/^./, (c) => c.toUpperCase());
  function printCalendar() {
    const map = byDay();
    const days = calDays();
    const line = (r) => `<div class="ev" style="border-color:${esc(colorOf(r))}">${timeOf(r) ? `<b>${esc(timeOf(r))}</b> ` : ''}${esc(titleOf(r))}${chosenCalCols() ? `<br><small>${esc(detailsOf(r).map(([, v]) => v).join(' · '))}</small>` : ''}</div>`;
    let body; let title;
    if (st.calMode === 'month') {
      const { y, m } = monthGrid();
      const weeks = []; for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
      body = `<table class="cal"><thead><tr>${DOW.map((d) => `<th>${d}</th>`).join('')}</tr></thead><tbody>
        ${weeks.map((w) => `<tr>${w.map((d) => `<td class="${d.getMonth() !== m - 1 ? 'out' : ''}"><div class="d">${d.getDate()}</div>${(map[iso(d)] || []).map(line).join('')}</td>`).join('')}</tr>`).join('')}
        </tbody></table>`;
      title = `${meta.app.name} · ${new Date(y, m - 1, 1).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' })}`;
    } else { // semana / día: agenda por días con hora y detalles
      body = days.map((d) => `<h2 class="rg">${esc(cap0(d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' })))} <span>${(map[iso(d)] || []).length} trabajo(s)</span></h2>
        <table class="rep"><tbody>${(map[iso(d)] || []).map((r) => `<tr><td class="num" style="width:16mm">${esc(timeOf(r) || '—')}</td><td style="border-left:4px solid ${colorOf(r)}"><b>${esc(titleOf(r))}</b> · Nº ${r.number}</td><td>${esc(detailsOf(r).map(([l, v]) => `${l}: ${v}`).join(' · '))}</td></tr>`).join('') || '<tr><td colspan="3" class="rep-empty">Sin trabajos</td></tr>'}</tbody></table>`).join('');
      title = `${meta.app.name} · ${st.calMode === 'day' ? days[0].toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' }) : `semana del ${days[0].toLocaleDateString('es-ES', { day: 'numeric', month: 'long' })}`}`;
    }
    body += st.colorField !== '-' ? `<div class="legend">${(fieldsByKey[st.colorField].options.choices || []).map((c) => `<span style="--c:${choiceColor(fieldsByKey[st.colorField], c)}">${esc(c)}</span>`).join('')}</div>` : '';
    printDoc({ title, subtitle: [calF().label, filterSummary()].filter(Boolean).join(' · '), bodyHtml: body, landscape: st.calMode === 'month' });
  }

  function cellValue(r, c, { reveal = true } = {}) {
    switch (c) {
      case '_center': return [r.center_code || r.center_name || '—', r.transfer_to ? h('span.chip.warn.tr-chip', { title: 'Traspaso pendiente de aceptar' }, `⇄ ${centerLabel(r.transfer_to)}`) : null];
      case '_parent': return r.parent_id ? h('a', { href: `#/app/${meta.parent_app.key}`, onclick: (e) => { e.preventDefault(); e.stopPropagation(); openParent(r.parent_id); } }, r.parent_title || `Nº ${r.parent_number}`) : '—';
      case '_num': return h('strong.num', String(r.number ?? ''));
      case '_episodes': return r.episodes ? h('span.chip', { title: `${r.episodes} ingreso${r.episodes === 1 ? '' : 's'}` }, String(r.episodes)) : '—';
      case '_company': return r.company_name ? h('span.chip', { class: r.company_id === state.companyId ? '' : 'co-other', title: r.company_name }, r.company_name) : '';
      case '_updated_at': return fmtDateTime(r.updated_at);
      case '_created_at': return fmtDateTime(r.created_at);
      case '_updated_by': return r.updated_by_name || '';
    }
    const f = fieldsByKey[c]; const v = r.data[c];
    if (v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length)) return '';
    switch (f.type) {
      case 'password': {
        const span = h('span.pw-mask', { role: 'img', 'aria-label': 'Contraseña oculta' }, MASK);
        if (!reveal || !r.can.view_passwords) return span;
        return h('span', span, ' ', h('button.btn.ghost.sm', { title: 'Mostrar', onclick: async (e) => {
          e.stopPropagation();
          try { const { value } = await api(`/apps/${key}/records/${r.id}/password/${c}`); span.textContent = value; span.classList.remove('pw-mask'); span.removeAttribute('role'); span.removeAttribute('aria-label'); e.target.replaceWith(h('button.btn.ghost.sm', { title: 'Copiar', onclick: (ev) => { ev.stopPropagation(); copy(value); } }, '📋')); } catch (err) { toastErr(err); }
        } }, '👁'));
      }
      case 'date': { if (f.options && f.options.show_age && ageOf(v) !== null) return `${fmtDate(v)} · ${ageOf(v)} años`; const d = dueState(r, f); return d ? h('span.due', { class: d, title: d === 'over' ? 'Vencido' : 'Vence pronto' }, d === 'over' ? h('span', { 'aria-hidden': 'true' }, '⚠ ') : '', fmtDate(v), h('span.sr-only', d === 'over' ? ' (vencido)' : ' (vence pronto)')) : fmtDate(v); }
      case 'datetime': return fmtDateTime(v);
      case 'checkbox': return v ? '✔ Sí' : 'No';
      case 'user': return usersById[v] ? usersById[v].name : `#${v}`;
      case 'group': return groupsById[v] ? groupLabel(groupsById[v]) : `Grupo #${v}`;
      case 'multiselect': return v.join(', ');
      case 'select': return h('span.chip.opt', { style: { '--c': choiceColor(f, v) } }, v);
      case 'url': return h('a', { href: v, target: '_blank', rel: 'noopener', onclick: (e) => e.stopPropagation() }, v.replace(/^https?:\/\//, ''));
      case 'email': return h('a', { href: 'mailto:' + v, onclick: (e) => e.stopPropagation() }, v);
      case 'phone': { const p = V.phoneInfo(v); return h('span.v-cell', p.country ? h('img.flag', { src: `/vendor/flags/${p.country.toLowerCase()}.svg`, alt: p.country, title: p.kind === 'fijo' ? `Fijo · ${p.province} (${p.region})` : p.label || '', width: 18, height: 13 }) : null,
        h('a', { href: 'tel:' + v, onclick: (e) => e.stopPropagation() }, p.display), p.kind === 'fijo' ? h('span.muted.small', p.province) : null); }
      case 'color': return h('span.chip', h('span', { style: { width: '12px', height: '12px', borderRadius: '3px', background: v, display: 'inline-block' } }), v);
      case 'decimal': return Number(v).toLocaleString('es-ES', { maximumFractionDigits: 2 });
      case 'miles': case 'importe': return h('span.num-cell', V.fmtNum(v, f.type));
      case 'iban': { const b = V.ibanInfo(v); return h('span.v-cell', b.bank ? h('span.v-badge.bank.sm', { style: { '--bk': b.bank.color }, title: b.bank.name }, b.bank.abbr)
        : b.country ? h('img.flag', { src: `/vendor/flags/${b.country.toLowerCase()}.svg`, alt: b.country, width: 18, height: 13 }) : null, h('span.mono', b.display)); }
      case 'ip': return h('span.mono', v);
      case 'signature': return v && (v.signed || v.img) ? h('span.chip.ok', '✍ Firmado') : '';
      case 'qr': return v && v.token ? h('span.chip', { title: 'Tiene código QR' }, v.pin ? `▦ QR · ${v.pin}` : '▦ QR') : '';
      case 'image': { const n = Array.isArray(v) ? v.length : (v && v.count) || 0; return n ? h('span.chip', `🖼 ${n}`) : ''; }
      case 'file': { const n = Array.isArray(v) ? v.length : (v && v.count) || 0; return n ? h('span.chip', { title: Array.isArray(v) ? v.map((x) => x.name).join(', ') : '' }, `📎 ${n}`) : ''; }
      case 'center': return companyCenterName(v);
      case 'link': { const l = r.links && r.links[c]; return l ? l.title : `#${v}`; }
      case 'docid': { const d = V.docInfo(v); return h('span.v-cell', d.country ? h('img.flag', { src: `/vendor/flags/${d.country.toLowerCase()}.svg`, alt: d.country, title: V.COUNTRIES[d.country] || d.country, width: 18, height: 13 }) : null, d.number, d.label ? h('span.muted.small', ` ${d.label}`) : null); }
      case 'vin': return h('span.mono', String(v));
      case 'lookup': { const ref = ((meta.lookup_logos || {})[f.options.list] || {})[String(v).toLowerCase()]; return ref ? h('span.v-cell', h('img.cat-logo', { src: `/api/catalog-logo/${ref}`, alt: '', width: 18, height: 18, loading: 'lazy' }), String(v)) : String(v); }
      case 'plate': { const p = V.plateInfo(v); return h('span.v-cell', p.country ? h('img.flag', { src: `/vendor/flags/${p.country.toLowerCase()}.svg`, alt: p.country, title: V.COUNTRIES[p.country] || p.country, width: 18, height: 13 }) : null, h('span.plate', p.number)); }
      default: return String(v);
    }
  }

  function draw() {
    // el foco de teclado se conserva al repintar (p. ej. tras guardar, ordenar o cambiar de página)
    const act = document.activeElement;
    const keepFocus = act && act !== document.body && (tableWrap.contains(act) || pager.contains(act)) ? (act.dataset.fk || 'first') : null;
    // tabla
    const cols = columns.map(colDef);
    const allSel = st.rows.length && st.rows.every((r) => st.selected.has(r.id));
    const headRow = h('tr',
      h('th.cb.nosort', h('input', { type: 'checkbox', 'aria-label': 'Seleccionar todos los de esta página', checked: !!allSel, onchange: (e) => { st.rows.forEach((r) => (e.target.checked ? st.selected.add(r.id) : st.selected.delete(r.id))); draw(); } })),
      cols.map((c) => {
        const sorted = st.sort && st.sort === c.sortKey;
        const sortBy = () => { if (st.sort === c.sortKey) st.dir = st.dir === 'asc' ? 'desc' : 'asc'; else { st.sort = c.sortKey; st.dir = 'asc'; } load(); };
        return h('th', {
          dataset: { col: c.key }, class: c.sortKey ? '' : 'nosort', title: 'Arrastra para mover la columna', scope: 'col',
          'aria-sort': sorted ? (st.dir === 'asc' ? 'ascending' : 'descending') : null,
          onclick: (e) => { if (!c.sortKey || e.target.closest('button')) return; sortBy(); },
        }, h('span.grip', '⋮⋮'),
        c.sortKey ? h('button.th-sort', { type: 'button', dataset: { fk: 'sort-' + c.key }, 'aria-label': `${c.label}: ordenar ${sorted && st.dir === 'asc' ? 'descendente' : 'ascendente'}`, onclick: sortBy }, c.label) : c.label,
        sorted ? h('span.sort', st.dir === 'asc' ? '▲' : '▼') : null);
      }),
      h('th.nosort', h('span.sr-only', 'Acciones')));
    const recName = (r) => `Nº ${r.number}${r.data[meta.app.title_field] ? ', ' + String(r.data[meta.app.title_field]) : ''}${r.deleted_at ? ' (en la papelera)' : isClosed(r) ? ` (${CLOSED_L.toLowerCase()})` : ''}`;
    const tbody = h('tbody', st.rows.map((r) => h('tr', { class: [r.deleted_at ? 'deleted' : '', isClosed(r) ? 'closed' : ''].join(' '), onclick: () => openRecord(r) },
      h('td.cb', { onclick: (e) => e.stopPropagation() }, h('input', { type: 'checkbox', dataset: { fk: 'sel-' + r.id }, 'aria-label': `Seleccionar ${recName(r)}`, checked: st.selected.has(r.id), onchange: (e) => { e.target.checked ? st.selected.add(r.id) : st.selected.delete(r.id); drawBulk(); } })),
      cols.map((c) => h('td', { class: c.key === meta.app.title_field ? 'wrap' : '', title: typeof cellValue(r, c.key, { reveal: false }) === 'string' ? cellValue(r, c.key) : '' }, cellValue(r, c.key))),
      h('td.actions', { onclick: (e) => e.stopPropagation() },
        a11yOn() ? h('button.btn.sm.ghost.sr-only-focusable', { type: 'button', dataset: { fk: 'open-' + r.id }, 'aria-label': `Abrir ${recName(r)}`, onclick: () => openRecord(r) }, 'Abrir') : null, rowActions(r)))));
    const table = h('table.data', h('caption.sr-only', `${meta.app.name}: ${st.total} registro${st.total === 1 ? '' : 's'}. Página ${st.page} de ${pagesCount()}.`), h('thead', headRow), tbody);
    clear(tableWrap, st.rows.length ? table : emptyState());
    sortable(headRow, {
      filter: '.cb, th:last-child', preventOnFilter: false, draggable: 'th[data-col]',
      onEnd: () => { columns = [...headRow.querySelectorAll('th[data-col]')].map((th) => th.dataset.col); saveColumns(); draw(); },
    });

    // tarjetas (móvil)
    const titleKey = meta.app.title_field || (meta.fields[0] && meta.fields[0].key);
    clear(mobileList, st.rows.length ? st.rows.map((r) => pressable(h('div.card.rec-card', { class: [r.deleted_at ? 'deleted' : '', isClosed(r) ? 'closed' : ''].join(' '), onclick: () => openRecord(r) },
      h('div.t', r.deleted_at ? '🗑️' : null, h('span.num', `${r.number}`), h('span', { style: { flex: 1 } }, String(r.data[titleKey] || '')),
        meta.app.status_field && r.data[meta.app.status_field] ? cellValue(r, meta.app.status_field) : null),
      h('div.kv', columns.filter((c) => c !== titleKey && c !== '_num' && c !== meta.app.status_field)
        .map((c) => [c, cellValue(r, c, { reveal: false })]).filter(([, v]) => v !== '' && v != null && !(typeof v === 'string' && !v.trim()))
        .slice(0, 5).map(([c, v]) => [h('span', colDef(c).label), h('span', v)])),
      r.deleted_at && r.can.restore ? h('div', h('button.btn.sm.ok', { onclick: (e) => { e.stopPropagation(); restoreRec(r); } }, '↩ Restaurar')) : null,
    ), { role: r.deleted_at && r.can.restore ? null : 'button' })) : emptyState());

    // paginación
    const pages = Math.max(1, Math.ceil(st.total / st.size));
    clear(pager,
      h('span.muted.small', `${st.total} registro${st.total === 1 ? '' : 's'}`),
      h('select', { style: { width: 'auto' }, 'aria-label': 'Registros por página', onchange: (e) => { st.size = Number(e.target.value); st.page = 1; load(); } }, [25, 50, 100, 250].map((n) => h('option', { value: n, selected: n === st.size }, `${n} / pág.`))),
      h('button.btn.sm', { dataset: { fk: 'prev' }, 'aria-label': 'Página anterior', disabled: st.page <= 1, onclick: () => { st.page--; load(); } }, '‹'),
      h('span.small', `${st.page} / ${pages}`),
      h('button.btn.sm', { dataset: { fk: 'next' }, 'aria-label': 'Página siguiente', disabled: st.page >= pages, onclick: () => { st.page++; load(); } }, '›'));
    (st.view === 'cards' ? cardsCard : listCard).append(pager);
    if (st.view === 'cards') drawCards();
    drawBulk();
    if (keepFocus) {
      const el = (tableWrap.querySelector(`[data-fk="${keepFocus}"]`) || pager.querySelector(`[data-fk="${keepFocus}"]:not(:disabled)`)
        || tableWrap.querySelector('[data-fk^="open-"]') || root.querySelector('h1'));
      if (el) { if (el.tagName === 'H1') el.tabIndex = -1; el.focus({ preventScroll: el.classList.contains('sr-only-focusable') }); }
    }
  }

  // ----- Proveedores: cifras (como las del Inicio) y tarjetas -----
  const eur = (n) => `${Number(n || 0).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
  async function loadBoard() {
    try { board = await api(`/apps/${key}/board${isProv ? `?ids=${st.rows.map((r) => r.id).join(',')}` : ''}`); } catch { board = null; }
    drawKpis(); if (st.view === 'cards') drawCards();
  }
  function drawKpis() {
    if (!kpiRow) return;
    const kpi = (label, ico, value, foot, c, href) => h(href ? 'a.card.kpi2.pv-kpi' : 'div.card.kpi2.pv-kpi', { style: { '--c': c }, href: href || null },
      h('div.kpi2-top', h('div.kpi2-label', label), h('span.kpi2-ico', { 'aria-hidden': 'true' }, ico)), h('div.kpi2-value', { class: /\d/.test(value) ? '' : 'pv-kpi-text', title: value }, value), h('div.kpi2-foot', h('span', foot)));
    const b = board || {}; const d = b.docs; const y = new Date().getFullYear();
    if (boardKind === 'gastos') {
      const MES = new Date().toLocaleDateString('es-ES', { month: 'long' });
      const m = b.month || {}, yr = b.year || {};
      const diff = m.prev ? Math.round(((m.total - m.prev) / m.prev) * 100) : null;
      clear(kpiRow, board ? [
        kpi(`Gastado en ${MES}`, '💶', eur(m.total), diff === null ? `${m.n} gasto${m.n === 1 ? '' : 's'} este mes`
          : `${m.n} gasto${m.n === 1 ? '' : 's'} · ${diff > 0 ? `▲ ${diff} % más` : diff < 0 ? `▼ ${-diff} % menos` : '＝ igual'} que el mes pasado`, '#1f8a5b'),
        kpi(`Gastado en ${y}`, '📅', eur(yr.total), `${yr.n} gasto${yr.n === 1 ? '' : 's'} este año`, '#0ea5e9'),
        yr.iva !== null && yr.iva !== undefined ? kpi('IVA soportado', '🧾', eur(yr.iva), `en las facturas de ${y}`, '#8b5cf6') : null,
        b.top ? kpi('Proveedor principal', '🏭', b.top.name, `${eur(b.top.total)} en ${b.top.n} gasto${b.top.n === 1 ? '' : 's'} este año`, '#f59e0b', '#/app/proveedores')
          : b.no_file !== null && b.no_file !== undefined ? kpi('Sin factura adjunta', '📎', String(b.no_file), `gastos de ${y}`, b.no_file ? '#dc2626' : '#64748b') : null,
      ] : []);
      return;
    }
    clear(kpiRow, board ? [
      kpi('Proveedores', '🏭', String(b.suppliers), b.shared ? 'comunes a todas tus empresas' : b.suppliers === 1 ? 'dado de alta en esta empresa' : 'dados de alta en esta empresa', '#f59e0b'),
      d ? kpi('Documentos este mes', '📄', String(d.month), 'facturas, albaranes, presupuestos…', '#0ea5e9') : null,
      d && d.amounts ? kpi(`Facturado en ${y}`, '🧾', eur(d.year_total), `${d.year_invoices} factura${d.year_invoices === 1 ? '' : 's'} este año`, '#1f8a5b') : null,
      kpi('Por revisar del correo', '📬', String(b.pending_mail || 0), b.pending_mail ? 'documentos de proveedores nuevos → revisar' : 'nada pendiente',
        b.pending_mail ? '#dc2626' : '#64748b', b.pending_mail ? '#/documentos-correo' : null),
    ] : []);
    if (dupBar) {
      dupBar.hidden = !b.dups;
      if (b.dups) clear(dupBar, h('span', { 'aria-hidden': 'true' }, '👯'), h('span', h('b', `${b.dups} posible${b.dups === 1 ? '' : 's'} repetido${b.dups === 1 ? '' : 's'}`),
        ' · el mismo proveedor dado de alta dos veces (por ejemplo, uno en cada empresa)'), h('div.spacer'), h('button.btn.sm', { onclick: () => dupDialog() }, 'Revisar'));
    }
  }
  /** Posibles proveedores repetidos: se elige cuál se queda y cuáles se juntan con él (datos, documentos y enlaces). */
  async function dupDialog() {
    let groups;
    try { groups = (await api(`/admin/apps/${meta.app.id}/duplicates`)).groups; } catch (e) { return toastErr(e); }
    const body = h('div.stack.dup-list');
    let changed = false;
    const m = modal({ title: '👯 Posibles proveedores repetidos', size: 'lg', content: body,
      onClose: () => { if (changed) { load(); onCountsChanged && onCountsChanged(); } },
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cerrar')] });
    const draw = () => {
      if (!groups.length) return clear(body, h('p.muted', '✓ No queda ningún posible repetido.'));
      clear(body, h('p.muted.small', 'Marca la ficha que se queda y las que se juntan con ella. De las demás se copian los datos que le falten; sus documentos (cada uno sigue siendo de su empresa) y los enlaces pasan a la que se queda, y las repetidas van a la papelera.'),
        groups.map((g, gi) => {
          const name = `dup-${gi}`;
          const rows = g.items.map((it, i) => {
            const keep = h('input', { type: 'radio', name, value: it.id, checked: i === 0, 'aria-label': `Se queda ${it.name}` });
            const join = h('input', { type: 'checkbox', checked: i > 0, disabled: i === 0, 'aria-label': `Juntar ${it.name}` });
            keep.onchange = () => rows.forEach((r) => { r.join.disabled = r.keep.checked; if (r.keep.checked) r.join.checked = false; });
            const el = h('label.dup-item', keep, h('div.dup-main', h('b', it.name || `Nº ${it.number}`),
              h('div.muted.small', [`Nº ${it.number}`, it.doc && `CIF ${it.doc}`, it.phone && `☎ ${it.phone}`, it.email, `alta en ${it.company}`, `${it.kids} documento${it.kids === 1 ? '' : 's'}`].filter(Boolean).join(' · '))),
            h('span.dup-join', join, 'juntar'));
            return { it, keep, join, el };
          });
          const go = h('button.btn.sm.primary', { onclick: async () => {
            const k = rows.find((r) => r.keep.checked); const ids = rows.filter((r) => r.join.checked && !r.keep.checked).map((r) => r.it.id);
            if (!ids.length) return toast('Marca alguna ficha para juntar', 'err');
            if (!(await confirmDlg(`¿Juntar ${ids.length} ficha${ids.length === 1 ? '' : 's'} con «${k.it.name}»? Las repetidas van a la papelera.`, { ok: 'Juntar' }))) return;
            try {
              await api(`/admin/apps/${meta.app.id}/merge`, { method: 'POST', body: { keep: k.it.id, ids } });
              changed = true; toast(`Juntadas con «${k.it.name}»`, 'ok'); groups.splice(gi, 1); draw();
            } catch (e) { toastErr(e); }
          } }, 'Juntar');
          return h('div.card.dup-group', h('div.dup-why', g.why === 'cif' ? '🪪 Mismo CIF, distinto nombre (¿un CIF mal escrito?)' : '🔤 Mismo nombre'), rows.map((r) => r.el),
            h('div.dup-foot', h('button.btn.sm', { onclick: () => { groups.splice(gi, 1); draw(); } }, 'No son el mismo'), go));
        }));
    };
    draw();
  }
  const AV_COLORS = ['#1f5c43', '#2f6f8f', '#8a5a1f', '#6b4f9e', '#9e3f5a', '#3f7d6b', '#7a6a2f', '#4f5d75'];
  const avColor = (s) => AV_COLORS[[...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % AV_COLORS.length];
  const avInitials = (s) => String(s || '?').replace(/\b(S\.?L\.?U?|S\.?A\.?U?|S\.?COOP)\.?(?=\s|$)/gi, ' ').replace(/[,.]/g, ' ').trim()
    .split(/\s+/).filter((w) => !/^(de|del|la|las|los|el|y)$/i.test(w)).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || '?';
  /** Gastos: cada gasto como una tarjeta (proveedor, factura y fecha, importe; concepto, categoría, IVA y si lleva la factura). */
  function drawExpenseCards() {
    const fk = (role) => (invMap[role] && fieldsByKey[invMap[role]] ? invMap[role] : null);
    const titleKey = meta.app.title_field || (meta.fields[0] && meta.fields[0].key);
    const catKey = fk('categoria'), conKey = fk('concepto'), fileKey = fk('archivo');
    const amount = (r) => { const t = fk('total') ? r.data[fk('total')] : null; if (t !== '' && t != null) return Number(t);
      const bse = fk('base') ? Number(r.data[fk('base')] || 0) : 0, iv = fk('iva') ? Number(r.data[fk('iva')] || 0) : 0; return bse || iv ? bse + iv : null; };
    clear(cardsGrid, st.rows.length ? st.rows.map((r) => {
      const prov = fk('proveedor') ? String(r.data[fk('proveedor')] || '') : '';
      const title = String(r.data[titleKey] || '') || (conKey ? String(r.data[conKey] || '') : '');
      const name = prov || title || `Nº ${r.number}`;
      const what = [conKey && r.data[conKey] && r.data[conKey] !== name ? String(r.data[conKey]) : null, title && title !== name && title !== r.data[conKey] ? title : null].filter(Boolean).join(' · ');
      const sub = [fk('numero') && r.data[fk('numero')] ? `Nº ${r.data[fk('numero')]}` : null, fk('fecha') && r.data[fk('fecha')] ? fmtDate(r.data[fk('fecha')]) : null,
        st.allCo && r.company_name ? r.company_name : null].filter(Boolean).join(' · ');
      const v = fileKey ? r.data[fileKey] : null; const files = Array.isArray(v) ? v.length : v && v.count ? v.count : 0;
      const amt = amount(r); const iva = fk('iva') && r.data[fk('iva')] !== '' && r.data[fk('iva')] != null ? Number(r.data[fk('iva')]) : null;
      return pressable(h('div.card.pv-card.gx-card', { class: r.deleted_at ? 'deleted' : '', onclick: () => openRecord(r) },
        h('div.pv-top',
          h('span.pv-av', { style: { background: avColor(name) }, 'aria-hidden': 'true' }, avInitials(name)),
          h('div.pv-id', h('div.pv-name', name), h('div.pv-sub', sub || `Nº ${r.number}`)),
          h('div.gx-amt', amt === null ? '—' : eur(amt))),
        what ? h('div.gx-what', what) : null,
        h('div.pv-foot',
          catKey && r.data[catKey] ? h('span.pv-stat', h('b', String(r.data[catKey]))) : null,
          iva !== null ? h('span.pv-stat', 'IVA ', h('b', eur(iva))) : null,
          meta.app.status_field && r.data[meta.app.status_field] ? h('span.pv-stat', cellValue(r, meta.app.status_field)) : null,
          fileKey ? (files ? h('span.pv-stat.gx-file', '📎 ', h('b', 'factura')) : h('span.pv-stat.gx-nofile', '⚠ sin factura')) : null,
          r.deleted_at ? h('span.pv-stat', '🗑 papelera') : null),
      ), { role: 'button', label: `Abrir ${name}${amt === null ? '' : `, ${eur(amt)}`}` });
    }) : emptyState());
  }
  /** Días que faltan para una fecha (negativo: ya pasó); null si no hay fecha. */
  const daysTo = (v) => { const d = String(v || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(d) ? Math.round((new Date(d) - new Date(todayISO())) / 864e5) : null; };
  /** Fecha en una pastilla: roja si ya pasó, ámbar si falta un mes o menos (ITV, seguro, permanencia…). */
  const dateStat = (label, v, { warn = true } = {}) => {
    const n = daysTo(v); if (n === null) return null;
    const cls = !warn ? '' : n < 0 ? 'cd-over' : n <= 30 ? 'cd-soon' : '';
    return h('span.pv-stat', { class: cls, title: !warn ? '' : n < 0 ? `Vencido hace ${-n} día${n === -1 ? '' : 's'}` : n <= 30 ? `Vence en ${n} día${n === 1 ? '' : 's'}` : '' },
      cls === 'cd-over' ? '⚠ ' : '', `${label} `, h('b', fmtDate(v)));
  };
  const has = (r, k) => k && fieldsByKey[k] && r.data[k] !== undefined && r.data[k] !== null && r.data[k] !== '' && !(Array.isArray(r.data[k]) && !r.data[k].length);
  const txt = (r, k) => (has(r, k) ? String(r.data[k]) : '');
  const line = (ico, content, label) => (content ? h('div.pv-line', h('span', { 'aria-hidden': 'true' }, ico), h('span', label ? h('span.sr-only', `${label}: `) : null, content)) : null);
  /** Tarjeta común: cabecera (icono, título, subtítulo, algo a la derecha), líneas y pie de pastillas. */
  const recCard = (r, { av, name, sub, right, lines, foot, label, cls = '' }) => pressable(h('div.card.pv-card', { class: `${cls} ${r.deleted_at ? 'deleted' : ''}`, onclick: () => openRecord(r) },
    h('div.pv-top', av, h('div.pv-id', h('div.pv-name', name), h('div.pv-sub', sub || `Nº ${r.number}`)), right || null, r.deleted_at ? h('span.chip', '🗑 Papelera') : null),
    (lines || []).filter(Boolean).length ? h('div.pv-lines', lines.filter(Boolean)) : h('div.pv-lines.pv-none', 'Sin más datos'),
    (foot || []).filter(Boolean).length ? h('div.pv-foot', foot.filter(Boolean)) : null), { role: 'button', label: label || `Abrir ${typeof name === 'string' ? name : `Nº ${r.number}`}` });
  const avatar = (s, ico) => h('span.pv-av', { style: { background: avColor(s || '?') }, 'aria-hidden': 'true' }, ico || avInitials(s));
  const coName = (r) => (st.allCo && r.company_name ? r.company_name : null);

  /** Clientes: nombre, DNI / CIF, teléfonos, correo y dirección. */
  function clientCard(r) {
    const tk = meta.app.title_field || 'nombre';
    const name = txt(r, tk) || `Nº ${r.number}`;
    const tels = meta.fields.filter((f) => f.type === 'phone' && has(r, f.key));
    const mail = meta.fields.find((f) => f.type === 'email' && has(r, f.key));
    const dir = meta.fields.find((f) => /direcc|domicil/i.test(f.key) && has(r, f.key));
    const doc = meta.fields.find((f) => f.type === 'docid' && has(r, f.key));
    return recCard(r, { av: avatar(name), name, sub: [doc ? txt(r, doc.key) : null, coName(r)].filter(Boolean).join(' · '),
      lines: [...tels.map((f) => line('📞', cellValue(r, f.key, { reveal: false }), f.label)), mail && line('✉️', txt(r, mail.key), 'Email'), dir && line('📍', txt(r, dir.key), 'Dirección')],
      foot: [h('span.pv-stat', 'Nº ', h('b', String(r.number ?? ''))), r.created_at ? h('span.pv-stat', 'desde ', h('b', fmtDate(r.created_at))) : null] });
  }
  /** Vehículos: matrícula como la placa, marca (con su logo) y modelo, estado, conductor, centro y lo que vence (ITV, seguro…). */
  function vehicleCard(r) {
    const tk = has(r, 'matricula') ? 'matricula' : meta.app.title_field;
    const plate = txt(r, tk) || `Nº ${r.number}`;
    const brand = txt(r, 'marca');
    const logoRef = brand && fieldsByKey.marca && fieldsByKey.marca.options ? ((meta.lookup_logos || {})[fieldsByKey.marca.options.list] || {})[brand.toLowerCase()] : null;
    const av = logoRef ? h('span.pv-av.cd-logo', { 'aria-hidden': 'true' }, h('img', { src: `/api/catalog-logo/${logoRef}`, alt: '' })) : avatar(brand || plate, brand ? null : '🚗');
    const stF = meta.app.status_field && fieldsByKey[meta.app.status_field] ? meta.app.status_field : (fieldsByKey.estado ? 'estado' : null);
    const dates = meta.fields.filter((f) => f.type === 'date' && /itv|vencim|caduc|proxim/i.test(f.key) && has(r, f.key));
    const km = has(r, 'km') ? `${V.fmtNum(r.data.km, 'miles')} km` : '';
    return recCard(r, { av, cls: 'cd-veh',
      name: h('span.cd-plate', h('span.cd-plate-eu', { 'aria-hidden': 'true' }, 'E'), h('span', V.plateText ? V.plateText(plate) : plate)),
      sub: [[brand, txt(r, 'modelo')].filter(Boolean).join(' '), txt(r, 'tipo'), coName(r)].filter(Boolean).join(' · '),
      right: stF && has(r, stF) ? cellValue(r, stF) : null,
      label: `Abrir ${plate}${brand ? ` ${brand}` : ''}`,
      lines: [has(r, 'conductor') && line('👤', cellValue(r, 'conductor'), 'Conductor'),
        (has(r, 'centro_trabajo') || has(r, 'ubicacion')) && line('🏢', [has(r, 'centro_trabajo') ? cellValue(r, 'centro_trabajo') : null, txt(r, 'ubicacion')].filter(Boolean).join(' · '), 'Centro'),
        (has(r, 'combustible') || km) && line('⛽', [txt(r, 'combustible'), km].filter(Boolean).join(' · '), 'Combustible y kilómetros'),
        !has(r, 'conductor') && has(r, 'titular') ? line('🪪', txt(r, 'titular'), 'Titular') : null],
      foot: dates.map((f) => dateStat(f.label.replace(/^Próxima\s+/i, '').replace(/^Vencimiento\s+/i, ''), r.data[f.key])) });
  }
  /** Líneas: el número, quién la tiene, operador y tarifa, extensión y terminal. */
  function lineCard(r) {
    const tk = has(r, 'numero') ? 'numero' : meta.app.title_field;
    const op = txt(r, 'operador');
    const who = has(r, 'titular') ? cellValue(r, 'titular') : '';
    return recCard(r, { av: avatar(op || txt(r, tk), op ? null : '📱'), cls: 'cd-lin',
      name: fieldsByKey[tk] && fieldsByKey[tk].type === 'phone' && has(r, tk) ? cellValue(r, tk, { reveal: false }) : (txt(r, tk) || `Nº ${r.number}`),
      sub: [typeof who === 'string' ? who : null, txt(r, 'tipo'), coName(r)].filter(Boolean).join(' · '),
      right: has(r, 'extension') ? h('span.cd-ext', h('small', 'Ext.'), txt(r, 'extension')) : null,
      label: `Abrir la línea ${txt(r, tk) || r.number}`,
      lines: [op || has(r, 'tarifa') ? line('📶', [op, txt(r, 'tarifa')].filter(Boolean).join(' · '), 'Operador y tarifa') : null,
        has(r, 'terminal') && line('📱', txt(r, 'terminal'), 'Terminal'), has(r, 'icc') && line('💳', h('span.mono', txt(r, 'icc')), 'SIM')],
      foot: [has(r, 'tipo') ? h('span.pv-stat', h('b', txt(r, 'tipo'))) : null, dateStat('alta', r.data.fecha_alta, { warn: false })] });
  }
  /** Fibras: dónde está, operador, velocidad, IP fija, wifi, cuota y permanencia (avisa si se acaba). */
  function fiberCard(r) {
    const tk = has(r, 'ubicacion') ? 'ubicacion' : meta.app.title_field;
    const op = txt(r, 'operador');
    const mb = has(r, 'velocidad_mb') ? Number(r.data.velocidad_mb) : null;
    return recCard(r, { av: avatar(op || txt(r, tk), op ? null : '🌐'), cls: 'cd-fib',
      name: txt(r, tk) || `Nº ${r.number}`,
      sub: [op, has(r, 'num_contrato') ? `contrato ${txt(r, 'num_contrato')}` : null, coName(r)].filter(Boolean).join(' · '),
      right: mb ? h('span.cd-speed', mb >= 1000 ? `${(mb / 1000).toLocaleString('es-ES')} Gb` : `${mb.toLocaleString('es-ES')} Mb`) : null,
      lines: [has(r, 'ip_fija') && line('🌐', h('span.mono', txt(r, 'ip_fija')), 'IP fija'), has(r, 'wifi_ssid') && line('📶', txt(r, 'wifi_ssid'), 'WiFi'),
        has(r, 'cuota_mensual') && line('💶', [eur(Number(r.data.cuota_mensual)), ' al mes'].join(''), 'Cuota')],
      foot: [dateStat('permanencia hasta', r.data.permanencia_hasta), dateStat('alta', r.data.fecha_alta, { warn: false })] });
  }
  const statusKey = () => (meta.app.status_field && fieldsByKey[meta.app.status_field] ? meta.app.status_field : null);
  /** Recados: qué hay que hacer, para quién y dónde, quién lo lleva, prioridad, fecha límite (avisa si se pasa) y la cita. */
  function errandCard(r) {
    const tk = meta.app.title_field || 'titulo';
    const name = txt(r, tk) || `Nº ${r.number}`;
    const sk = statusKey(); const closed = isClosed(r);
    const prioF = fieldsByKey.prioridad;
    const who = [has(r, 'asignado_a') ? cellValue(r, 'asignado_a') : null, has(r, 'grupo') ? cellValue(r, 'grupo') : null].filter((x) => typeof x === 'string' && x).join(' · ');
    const desc = txt(r, 'descripcion');
    const limitF = meta.fields.find((f) => f.type === 'date' && /limite|plazo/i.test(f.key));
    const citaF = meta.fields.find((f) => (f.type === 'datetime' || f.type === 'date') && /cita|realiz/i.test(f.key));
    return recCard(r, { av: avatar(txt(r, 'solicitante') || name), cls: `cd-rec${closed ? ' cd-closed' : ''}`, name,
      sub: [`Nº ${r.number}`, txt(r, 'solicitante'), coName(r)].filter(Boolean).join(' · '),
      right: sk && has(r, sk) ? cellValue(r, sk) : null,
      lines: [desc ? h('div.gx-what', desc) : null, has(r, 'direccion') && line('📍', txt(r, 'direccion'), 'Dirección'),
        has(r, 'telefono') && line('📞', cellValue(r, 'telefono', { reveal: false }), 'Teléfono'), who && line('🛠', who, 'Asignado a')],
      foot: [prioF && has(r, 'prioridad') ? h('span.pv-stat.cd-prio', { style: { '--c': choiceColor(prioF, r.data.prioridad) } }, 'prioridad ', h('b', txt(r, 'prioridad'))) : null,
        limitF ? dateStat('límite', r.data[limitF.key], { warn: !closed }) : null,
        citaF && has(r, citaF.key) ? h('span.pv-stat', '📅 cita ', h('b', citaF.type === 'datetime' ? fmtDateTime(r.data[citaF.key]) : fmtDate(r.data[citaF.key]))) : null] });
  }
  /** Fichas: foto, nombre y apellidos, DNI y edad, estado, casa y centro, fecha de ingreso (y baja) y cuántos ingresos. */
  function personCard(r) {
    const tk = meta.app.title_field || 'nombre';
    const full = [txt(r, tk), txt(r, 'apellido1'), txt(r, 'apellido2')].filter(Boolean).join(' ') || `Nº ${r.number}`;
    const ph = meta.fields.find((f) => f.type === 'image' && r.data[f.key] && r.data[f.key].first);
    const av = ph ? h('span.pv-av.cd-photo', { 'aria-hidden': 'true' }, h('img', { src: `/api/apps/${key}/records/${r.id}/files/${r.data[ph.key].first}`, alt: '', loading: 'lazy' })) : avatar(full);
    const age = has(r, 'fecha_nacimiento') ? ageOf(r.data.fecha_nacimiento) : null;
    const doc = meta.fields.find((f) => f.type === 'docid' && has(r, f.key));
    const sk = statusKey();
    const place = [has(r, 'casa') ? txt(r, 'casa') : null, r.center_code || r.center_name || null].filter(Boolean).join(' · ');
    const ing = has(r, 'fecha_ingreso') ? r.data.fecha_ingreso : null, baja = has(r, 'fecha_baja') ? r.data.fecha_baja : null;
    const days = ing && !baja ? -daysTo(ing) : null;
    return recCard(r, { av, cls: 'cd-fic', name: full, label: `Abrir la ficha de ${full}`,
      sub: [doc ? txt(r, doc.key) : null, age !== null ? `${age} años` : null, coName(r)].filter(Boolean).join(' · '),
      right: sk && has(r, sk) ? cellValue(r, sk) : null,
      lines: [place && line('🏠', place, 'Casa y centro'),
        ing && line('📅', [`ingreso ${fmtDate(ing)}`, days !== null && days >= 0 ? `(${days === 0 ? 'hoy' : days === 1 ? 'hace 1 día' : `hace ${days.toLocaleString('es-ES')} días`})` : null, baja ? `· baja ${fmtDate(baja)}` : null].filter(Boolean).join(' '), 'Ingreso'),
        has(r, 'telefono') && line('📞', cellValue(r, 'telefono', { reveal: false }), 'Teléfono')],
      foot: [h('span.pv-stat', 'Nº ', h('b', String(r.number ?? ''))), r.episodes ? h('span.pv-stat', h('b', String(r.episodes)), r.episodes === 1 ? ' ingreso' : ' ingresos') : null,
        has(r, 'nacionalidad') ? h('span.pv-stat', h('b', txt(r, 'nacionalidad'))) : null] });
  }
  /**
   * Pre-ingresos: nombre y apellidos, documento y edad, estado, fecha de la solicitud, teléfono, quién lo deriva, centro y
   * casa asignados y fecha de ingreso. Sin el problema ni la situación (datos delicados: se ven al abrir la solicitud).
   */
  function preCard(r) {
    const tk = meta.app.title_field || 'nombre';
    const full = [txt(r, tk), txt(r, 'apellido1'), txt(r, 'apellido2')].filter(Boolean).join(' ') || `Nº ${r.number}`;
    const age = has(r, 'fecha_nacimiento') ? ageOf(r.data.fecha_nacimiento) : null;
    const doc = meta.fields.find((f) => f.type === 'docid' && has(r, f.key));
    const sk = statusKey();
    const solF = meta.fields.find((f) => f.type === 'date' && f.key === 'fecha') || null;
    const dest = [has(r, 'centro') ? cellValue(r, 'centro') : null, txt(r, 'casa')].filter((x) => typeof x === 'string' && x).join(' · ');
    const docsF = meta.fields.find((f) => f.type === 'file' && has(r, f.key));
    const nDocs = docsF ? (Array.isArray(r.data[docsF.key]) ? r.data[docsF.key].length : r.data[docsF.key].count || 0) : 0;
    const days = solF && has(r, solF.key) && !isClosed(r) ? -daysTo(r.data[solF.key]) : null;
    return recCard(r, { av: avatar(full), cls: `cd-pre${isClosed(r) ? ' cd-closed' : ''}`, name: full, label: `Abrir el pre-ingreso de ${full}`,
      sub: [doc ? txt(r, doc.key) : null, age !== null ? `${age} años` : null, coName(r)].filter(Boolean).join(' · '),
      right: sk && has(r, sk) ? cellValue(r, sk) : null,
      lines: [solF && has(r, solF.key) && line('📝', [`solicitud ${fmtDate(r.data[solF.key])}`, days !== null && days > 0 ? `(hace ${days.toLocaleString('es-ES')} día${days === 1 ? '' : 's'})` : null].filter(Boolean).join(' '), 'Solicitud'),
        has(r, 'telefono') && line('📞', cellValue(r, 'telefono', { reveal: false }), 'Teléfono'),
        has(r, 'derivacion_quien') ? line('↪', `deriva ${txt(r, 'derivacion_quien')}`, 'Derivación') : null,
        dest && line('🏠', dest, 'Centro y casa')],
      foot: [h('span.pv-stat', 'Nº ', h('b', String(r.number ?? ''))), has(r, 'fecha_ingreso') ? h('span.pv-stat', 'ingreso ', h('b', fmtDate(r.data.fecha_ingreso))) : null,
        r.data.ingresos_anteriores === 'Sí' ? h('span.pv-stat', h('b', 'ya estuvo antes')) : null,
        nDocs ? h('span.pv-stat', '📎 ', h('b', String(nDocs)), nDocs === 1 ? ' documento' : ' documentos') : null] });
  }
  /** Credenciales: servicio, categoría y dirección, usuario y correo, responsable y caducidad. La contraseña nunca sale en la tarjeta. */
  function credCard(r) {
    const tk = meta.app.title_field || 'servicio';
    const name = txt(r, tk) || `Nº ${r.number}`;
    const urlF = meta.fields.find((f) => f.type === 'url' && has(r, f.key));
    let host = ''; try { host = urlF ? new URL(String(r.data[urlF.key]).replace(/^(?!https?:\/\/)/, 'https://')).hostname.replace(/^www\./, '') : ''; } catch { host = ''; }
    const pw = meta.fields.find((f) => f.type === 'password');
    const mail = meta.fields.find((f) => f.type === 'email' && has(r, f.key));
    const resp = has(r, 'responsable') ? cellValue(r, 'responsable') : '';
    const cadF = meta.fields.find((f) => f.type === 'date' && /caduc|venc|expir/i.test(f.key));
    return recCard(r, { av: avatar(name), cls: 'cd-cre', name,
      sub: [txt(r, 'categoria'), host, coName(r)].filter(Boolean).join(' · '),
      right: urlF && /^https?:\/\//i.test(String(r.data[urlF.key])) ? h('a.btn.sm', { href: String(r.data[urlF.key]), target: '_blank', rel: 'noopener noreferrer', title: `Abrir ${host || 'la web'}`,
        onclick: (e) => e.stopPropagation(), onkeydown: (e) => e.stopPropagation() }, '↗ Abrir') : null,
      lines: [has(r, 'usuario') && line('👤', h('span.mono', txt(r, 'usuario')), 'Usuario'),
        pw ? line('🔑', has(r, pw.key) ? h('span.muted', '•••••••• (ábrela para verla)') : h('span.muted', 'sin contraseña'), 'Contraseña') : null,
        mail && line('✉️', txt(r, mail.key), 'Email asociado'), typeof resp === 'string' && resp ? line('🧑‍💼', resp, 'Responsable') : null],
      foot: [cadF ? dateStat('caduca', r.data[cadF.key]) : null] });
  }
  function drawCards() {
    if (boardKind === 'gastos') return drawExpenseCards();
    const one = { cli: clientCard, veh: vehicleCard, lin: lineCard, fib: fiberCard, rec: errandCard, fic: personCard, pre: preCard, cre: credCard }[cardKind];
    if (one) return clear(cardsGrid, st.rows.length ? st.rows.map(one) : emptyState());
    const titleKey = meta.app.title_field || (meta.fields[0] && meta.fields[0].key);
    const by = (fn) => meta.fields.find(fn);
    const nifF = by((f) => f.type === 'docid'), mailF = by((f) => f.type === 'email'), telF = by((f) => f.type === 'phone');
    const dirF = by((f) => /direcc|domicil/i.test(f.key)), catF = by((f) => /categor/i.test(f.key));
    const AV = ['#1f5c43', '#2f6f8f', '#8a5a1f', '#6b4f9e', '#9e3f5a', '#3f7d6b', '#7a6a2f', '#4f5d75'];
    const initials = (s) => String(s || '?').replace(/\b(S\.?L\.?U?|S\.?A\.?U?|S\.?COOP)\.?(?=\s|$)/gi, ' ').replace(/[,.]/g, ' ').trim()
      .split(/\s+/).filter((w) => !/^(de|del|la|las|los|el|y)$/i.test(w)).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || '?';
    const color = (s) => AV[[...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % AV.length];
    const y = new Date().getFullYear();
    clear(cardsGrid, st.rows.length ? st.rows.map((r) => {
      const name = String(r.data[titleKey] || `Nº ${r.number}`);
      const per = board && board.per ? board.per[r.id] : null;
      const lines = [[mailF, '✉️'], [telF, '📞'], [dirF, '📍']].filter(([f]) => f && r.data[f.key])
        .map(([f, ico]) => h('div.pv-line', h('span', { 'aria-hidden': 'true' }, ico), h('span', f === telF ? cellValue(r, f.key, { reveal: false }) : String(r.data[f.key]))));
      const sub = [nifF && r.data[nifF.key] ? String(r.data[nifF.key]) : null, catF && r.data[catF.key] ? String(r.data[catF.key]) : null,
        st.allCo && r.company_name ? r.company_name : null].filter(Boolean).join(' · ');
      return pressable(h('div.card.pv-card', { class: r.deleted_at ? 'deleted' : '', onclick: () => openRecord(r) },
        h('div.pv-top',
          h('span.pv-av', { style: { background: color(name) }, 'aria-hidden': 'true' }, initials(name)),
          h('div.pv-id', h('div.pv-name', name), h('div.pv-sub', sub || `Nº ${r.number}`)),
          r.deleted_at ? h('span.chip', '🗑 Papelera') : null),
        lines.length ? h('div.pv-lines', lines) : h('div.pv-lines.pv-none', 'Sin datos de contacto'),
        board && board.docs ? h('div.pv-foot',
          h('span.pv-stat', h('b', per ? String(per.docs) : '0'), per && per.docs === 1 ? ' documento' : ' documentos'),
          per && per.last ? h('span.pv-stat', 'último: ', h('b', String(per.last.tipo || 'documento').toLowerCase()), per.last.fecha ? ` · ${fmtDate(per.last.fecha)}` : '') : null,
          board.docs.amounts && per && per.year_total ? h('span.pv-stat.pv-amt', `${y}: `, h('b', eur(per.year_total))) : null) : null,
      ), { role: 'button', label: `Abrir ${name}` });
    }) : emptyState());
  }

  /**
   * Historial: una tarjeta por registro, de la más reciente a la más antigua. Fecha y km a la izquierda;
   * qué se hizo, tipo, piezas, taller y coste; y en un recuadro, lo próximo (fecha, km, qué toca).
   */
  // ----- estadísticas: totales y gráficos con los filtros actuales -----
  async function loadStats() {
    const qs = new URLSearchParams();
    if (st.q) qs.set('q', st.q);
    if (st.center) qs.set('center', st.center);
    appendFilters(qs);
    if (st.state) qs.set('state', st.state);
    if (st.mine) qs.set('mine', '1');
    if (st.overdue) qs.set('overdue', '1');
    if (st.allCo) qs.set('companies', 'all');
    if (st.statDim) qs.set('dim', st.statDim);
    clear(statsCard, h('p.muted', { role: 'status' }, 'Calculando…'));
    let d;
    try { d = await api(`/apps/${key}/stats?${qs}`); } catch (e) { clear(statsCard, h('div.card.card-pad', h('p.error', e.message))); return; }
    const nf = (n) => Number(n).toLocaleString('es-ES');
    const tile = (label, n, note, cls = '') => h('div.st-tile', { class: cls }, h('div.st-tile-n', nf(n)), h('div.st-tile-l', label), note ? h('div.muted.small', note) : null);
    const pct = (n) => (d.total ? `${Math.round((n / d.total) * 100)} %` : '');
    const otros = (k) => (k === '__otros' ? 'Otros' : k === '' ? '(vacío)' : k);
    /** Tarjeta de gráfico con «Ver tabla» (la misma información, para lectores de pantalla o para copiar). */
    const chartCard = (title, sub, chart, rows, extra) => {
      const tbl = h('table.table.st-table', { hidden: true }, h('thead', h('tr', h('th', 'Valor'), h('th.num', 'Registros'))),
        h('tbody', rows.map(([k, n]) => h('tr', h('td', k), h('td.num', nf(n))))));
      const tog = h('button.btn.sm.ghost', { type: 'button', 'aria-pressed': 'false', onclick: () => {
        const on = tbl.hidden; tbl.hidden = !on; chart.hidden = on; tog.textContent = on ? '📊 Ver gráfico' : '☷ Ver tabla'; tog.setAttribute('aria-pressed', String(on));
      } }, '☷ Ver tabla');
      return h('section.card.st-card', h('header.st-head', h('div', h('h3', title), sub ? h('div.muted.small', sub) : null), extra || null, tog), chart, tbl);
    };
    /** Barras horizontales con el valor al lado (una sola serie, un solo color). */
    const hbars = (items, { onPick, closed = [] } = {}) => {
      const max = Math.max(1, ...items.map((x) => x.n));
      if (!items.length) return h('div.empty.small', 'Sin datos con estos filtros.');
      return h('div.st-hbars', { role: 'list' }, items.map((x) => {
        const lbl = otros(x.key);
        const row = h(onPick && x.key !== '__otros' ? 'button.st-hrow' : 'div.st-hrow', { role: 'listitem', type: onPick ? 'button' : null, class: closed.includes(String(x.key).toLowerCase()) ? 'is-closed' : '',
          title: onPick && x.key !== '__otros' ? `Ver la lista de «${lbl}»` : null, 'aria-label': `${lbl}: ${nf(x.n)} (${pct(x.n)})`,
          onclick: onPick && x.key !== '__otros' ? () => onPick(x.key) : null },
        h('span.st-hl', lbl), h('span.st-htrack', h('span.st-hbar', { style: { width: `${Math.max(1.5, (x.n / max) * 100)}%` } })), h('span.st-hv', nf(x.n), h('span.muted', ` ${pct(x.n)}`)));
        return row;
      }));
    };
    /** Columnas por mes (SVG), con el valor al pasar el ratón o el foco y el máximo rotulado. */
    const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    const monthLbl = (k) => `${MES[Number(k.slice(5, 7)) - 1]} ${k.slice(2, 4)}`;
    const columnsChart = (items) => {
      // el ancho del dibujo es el de la tarjeta, para que el texto salga a su tamaño real
      const full = statsCard.clientWidth || 640;
      const W = Math.round(Math.max(300, Math.min(900, (full > 880 ? (full - 14) / 2 : full) - 34))), H = 220, padL = 34, padB = 26, padT = 18, n = items.length;
      const max = Math.max(1, ...items.map((x) => x.n));
      const nice = (() => { const p = 10 ** Math.floor(Math.log10(max)); const m = max / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; })();
      const ch = H - padB - padT, slot = (W - padL) / n, bw = Math.min(36, slot * 0.62);
      const svgNS = 'http://www.w3.org/2000/svg';
      const el = (tag, attrs, ...kids) => { const e = document.createElementNS(svgNS, tag); for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v); kids.forEach((c) => e.append(c)); return e; };
      const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'st-cols', role: 'img', 'aria-label': `Altas por mes: ${items.map((x) => `${monthLbl(x.key)} ${x.n}`).join(', ')}` });
      for (const t of [0, nice / 2, nice]) {
        const y = padT + ch - (t / nice) * ch;
        svg.append(el('line', { x1: padL, x2: W, y1: y, y2: y, class: t ? 'st-grid' : 'st-axis' }), el('text', { x: padL - 6, y: y + 4, class: 'st-tick', 'text-anchor': 'end' }, nf(t)));
      }
      const tip = h('div.st-tip', { hidden: true, role: 'status' });
      const peak = items.reduce((b, x, i) => (x.n > items[b].n ? i : b), 0);
      items.forEach((x, i) => {
        const cx = padL + slot * i + slot / 2, hgt = (x.n / nice) * ch, y = padT + ch - hgt;
        const r = Math.min(4, bw / 2, hgt);
        // barra con las puntas de arriba redondeadas, apoyada en la base
        const path = hgt > 0 ? `M${cx - bw / 2},${padT + ch} V${y + r} Q${cx - bw / 2},${y} ${cx - bw / 2 + r},${y} H${cx + bw / 2 - r} Q${cx + bw / 2},${y} ${cx + bw / 2},${y + r} V${padT + ch} Z` : '';
        const g = el('g', { class: 'st-col', tabindex: '0', 'aria-label': `${monthLbl(x.key)}: ${nf(x.n)} altas` },
          el('rect', { x: cx - slot / 2, y: padT, width: slot, height: ch, class: 'st-hit' }),
          path ? el('path', { d: path, class: 'st-colbar' }) : el('line', { x1: cx - bw / 2, x2: cx + bw / 2, y1: padT + ch, y2: padT + ch, class: 'st-zero' }),
          el('text', { x: cx, y: H - 8, class: 'st-tick', 'text-anchor': 'middle' }, (n - 1 - i) % (slot < 48 ? 2 : 1) === 0 ? monthLbl(x.key) : ''));
        if (i === peak && x.n) g.append(el('text', { x: cx, y: y - 5, class: 'st-peak', 'text-anchor': 'middle' }, nf(x.n)));
        const show = () => { tip.hidden = false; tip.textContent = `${monthLbl(x.key)} · ${nf(x.n)} alta${x.n === 1 ? '' : 's'}`; tip.style.left = `${(cx / W) * 100}%`; g.classList.add('on'); };
        const hide = () => { tip.hidden = true; g.classList.remove('on'); };
        g.addEventListener('mouseenter', show); g.addEventListener('mouseleave', hide); g.addEventListener('focus', show); g.addEventListener('blur', hide);
        svg.append(g);
      });
      return h('div.st-colwrap', svg, tip);
    };
    const pickStatus = (v) => {
      st.filters = { ...st.filters, [meta.app.status_field]: v }; st.state = '';
      if (stateSeg) [...stateSeg.children].forEach((b) => b.classList.toggle('on', b.dataset.v === ''));
      drawActiveFilters(); setView('list');
    };
    const dimSel = d.dims && d.dims.length > 1 ? h('select.st-dim', { 'aria-label': 'Dato para agrupar', onchange: (e) => { st.statDim = e.target.value; loadStats(); } },
      d.dims.map((x) => h('option', { value: x.key, selected: d.by_dim && d.by_dim.key === x.key }, x.label))) : null;
    const rowsOf = (items) => items.map((x) => [otros(x.key), x.n]);
    clear(statsCard,
      h('div.st-tiles',
        tile('Registros', d.total, 'con los filtros actuales'),
        d.open != null ? tile(OPEN_L, d.open, pct(d.open)) : null,
        d.closed != null ? tile(CLOSED_L, d.closed, pct(d.closed)) : null,
        d.overdue != null ? tile('Vencidos', d.overdue, d.overdue ? 'con una fecha de aviso pasada' : 'ninguno', d.overdue ? 'warn' : '') : null,
        tile('Nuevos (30 días)', d.last30, 'dados de alta')),
      h('div.st-grid2',
        chartCard('Altas por mes', 'Últimos 12 meses', columnsChart(d.by_month), d.by_month.map((x) => [monthLbl(x.key), x.n])),
        d.by_status ? chartCard(`Por ${d.by_status.label.toLowerCase()}`, 'Pulsa una barra para ver esos registros', hbars(d.by_status.items, { onPick: pickStatus, closed: d.by_status.closed.map((x) => String(x).toLowerCase()) }), rowsOf(d.by_status.items)) : null,
        d.by_owner ? chartCard(`Por ${d.by_owner.label.toLowerCase()}`, null, hbars(d.by_owner.items), rowsOf(d.by_owner.items)) : null,
        d.by_center && d.by_center.length > 1 ? chartCard('Por centro', null, hbars(d.by_center), rowsOf(d.by_center)) : null,
        d.by_dim ? chartCard(`Por ${d.by_dim.label.toLowerCase()}`, null, hbars(d.by_dim.items), rowsOf(d.by_dim.items), dimSel) : null),
      h('p.muted.small', `Los gráficos usan los mismos filtros que la lista (búsqueda, centro, ${OPEN_L.toLowerCase()}/${CLOSED_L.toLowerCase()}, míos y filtros). No incluyen la papelera.`));
    announce(`Estadísticas: ${d.total} registros`);
  }

  // ----- tablero (Kanban) por estado -----
  function drawKanban(max) {
    const f = kbField;
    const sf = f.key;
    const titleKey = meta.app.title_field || (meta.fields[0] && meta.fields[0].key);
    const recName = (r) => `Nº ${r.number}${r.data[titleKey] ? ', ' + String(r.data[titleKey]) : ''}`;
    let cols = [...(f.options.choices || [])];
    // con «Abiertos» o «Cerrados» solo salen las columnas de esos estados
    if (st.state === 'open') cols = cols.filter((c) => !closedVals.includes(c.toLowerCase()));
    if (st.state === 'closed') cols = cols.filter((c) => closedVals.includes(c.toLowerCase()));
    const rows = st.rows.filter((r) => !r.deleted_at);
    const known = new Set(f.options.choices || []);
    const orphan = rows.filter((r) => !known.has(String(r.data[sf] || '')));
    const canMove = (r) => P.edit && r.can && r.can.edit && (!st.allCo || !r.company_id || r.company_id === state.companyId);
    const move = async (r, to) => {
      if (String(r.data[sf] || '') === to) return;
      const from = r.data[sf];
      r.data[sf] = to; drawKanban(max); // se ve al instante; si falla, se deshace
      try {
        const res = await api(`/apps/${key}/bulk`, { method: 'POST', body: { action: 'set', ids: [r.id], field: sf, value: to } });
        if (res.errors.length) throw new Error(res.errors[0].replace(/^#\d+: /, ''));
        announce(`${recName(r)}: ${f.label} «${to}»`);
        onCountsChanged && onCountsChanged();
        load();
      } catch (e) { r.data[sf] = from; drawKanban(max); toastErr(e); }
    };
    let dragging = null;
    const card = (r) => {
      const owner = meta.app.owner_field && r.data[meta.app.owner_field] ? cellValue(r, meta.app.owner_field, { reveal: false }) : null;
      const due = dateFields.map((d) => [d, dueState(r, d)]).find(([, x]) => x);
      const others = cols.filter((c) => c !== String(r.data[sf] || ''));
      const moveBtn = canMove(r) && others.length ? dropdown(h('button.btn.sm.ghost.kb-move', { type: 'button', title: 'Mover a otro estado', 'aria-label': `Mover ${recName(r)} a otro estado`, onclick: (e) => e.stopPropagation() }, '⇄'),
        others.map((c) => ({ label: c, onclick: () => move(r, c) }))) : null;
      const el = h('article.kb-card', { class: [isClosed(r) ? 'closed' : '', due ? `due-${due[1]}` : ''].join(' '), draggable: canMove(r) ? 'true' : null, tabindex: '0', 'aria-label': recName(r),
        onclick: (e) => { if (!e.target.closest('.dropdown')) openRecord(r); },
        onkeydown: (e) => { if (e.key === 'Enter' && e.target === el) openRecord(r); },
        ondragstart: (e) => { dragging = r; el.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(r.id)); },
        ondragend: () => { dragging = null; el.classList.remove('dragging'); } },
      h('div.kb-card-top', h('span.num', `${r.number}`), h('strong.kb-title', String(r.data[titleKey] || '(sin título)')), moveBtn),
      h('div.kb-meta',
        owner ? h('span', '👤 ', owner) : null,
        r.center_code || r.center_name ? h('span', '🏢 ', r.center_code || r.center_name) : null,
        due ? h('span.kb-due', { class: due[1] }, `${due[1] === 'over' ? '⚠ Vencido' : '⏰ Vence'} ${fmtDate(r.data[due[0].key])}`) : null,
        st.allCo && r.company_name && r.company_id !== state.companyId ? h('span.chip.co-other', r.company_name) : null));
      return el;
    };
    const column = (name, list, label = name) => {
      const color = name ? choiceColor(f, name) : '#94a3b8';
      const body = h('div.kb-col-body', list.length ? list.map(card) : h('div.kb-empty.muted.small', 'Sin registros'));
      const col = h('section.kb-col', { style: { '--c': color }, 'aria-label': `${label}: ${list.length}` },
        h('header.kb-col-head', h('span.kb-dot', { 'aria-hidden': 'true' }), h('strong', label), h('span.count', String(list.length))), body);
      if (name !== null) {
        col.addEventListener('dragover', (e) => { if (dragging && String(dragging.data[sf] || '') !== name) { e.preventDefault(); col.classList.add('over'); } });
        col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('over'); });
        col.addEventListener('drop', (e) => { e.preventDefault(); col.classList.remove('over'); if (dragging) move(dragging, name); });
      }
      return col;
    };
    clear(kbCard,
      st.total > max ? h('p.kb-note.muted.small', `Se muestran ${max} de ${st.total} registros (los más recientes). Usa la búsqueda o los filtros para acotar.`) : null,
      h('div.kb-board', cols.map((c) => column(c, rows.filter((r) => String(r.data[sf] || '') === c))),
        orphan.length ? column(null, orphan, `Otros / sin ${f.label.toLowerCase()}`) : null),
      P.edit ? h('p.muted.small.kb-help', 'Arrastra una tarjeta a otra columna (o usa ⇄) para cambiar su estado. Cada cambio queda en el historial.') : null);
  }

  function drawTimeline() {
    const F = meta.fields.filter((f) => !['password', 'signature', 'image', 'file'].includes(f.type));
    const isNext = (f) => /proxim/.test(f.key);
    const kmF = F.find((f) => !isNext(f) && ['number', 'miles'].includes(f.type) && (f.key === 'km' || /kil[oó]metro/i.test(f.label)));
    // mantenimiento (kilómetros y «próxima»: p. ej. las revisiones del vehículo): vista de taller
    if (kmF && F.some(isNext)) return drawShop(F, isNext, kmF);
    const typeF = F.find((f) => f.type === 'select' && f.key !== meta.app.status_field && !isNext(f));
    const statusF = meta.app.status_field && fieldsByKey[meta.app.status_field];
    const costF = F.find((f) => ['decimal', 'importe'].includes(f.type) && !isNext(f));
    const titleF = fieldsByKey[meta.app.title_field];
    const used = new Set([tlDate.key, kmF && kmF.key, typeF && typeF.key, statusF && statusF.key, costF && costF.key, titleF && titleF.key].filter(Boolean));
    const money = (v) => `${Number(v || 0).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${costF && (/€/.test(costF.label) || costF.type === 'importe') ? ' €' : ''}`;
    const has = (r, f) => { const v = r.data[f.key]; return !(v === '' || v === null || v === undefined || v === false || (Array.isArray(v) && !v.length)); };
    const chips = (r, f) => h('span.tl-chips', (r.data[f.key] || []).map((x) => h('span.chip', x)));
    const kv = (r, f, label = f.label) => h('span.tl-kv', h('span.muted', `${label}: `), f.type === 'multiselect' ? chips(r, f)
      : ['number', 'miles'].includes(f.type) ? Number(r.data[f.key]).toLocaleString('es-ES', { useGrouping: 'always' }) : cellValue(r, f.key, { reveal: false }));
    const total = costF ? st.rows.reduce((a, r) => a + (Number(r.data[costF.key]) || 0), 0) : 0;
    const one = (r) => {
      const d = String(r.data[tlDate.key] || '').slice(0, 10);
      const dt = d ? new Date(d + 'T12:00:00') : null;
      const rest = F.filter((f) => !used.has(f.key) && !isNext(f) && has(r, f));
      const next = F.filter((f) => isNext(f) && has(r, f));
      const title = titleF && r.data[titleF.key] ? String(r.data[titleF.key]) : `Nº ${r.number}`;
      const plain = rest.filter((f) => !['multiselect', 'textarea'].includes(f.type));
      const el = h('article.tl-item', { class: [r.deleted_at ? 'deleted' : '', isClosed(r) ? 'closed' : ''].join(' '), onclick: () => openRecord(r) },
        h('div.tl-date', dt ? [h('strong', String(dt.getDate())), h('span', dt.toLocaleDateString('es-ES', { month: 'short', year: 'numeric' }))] : h('span.muted', 'Sin fecha'),
          kmF && has(r, kmF) ? h('span.tl-km', `${Number(r.data[kmF.key]).toLocaleString('es-ES')} km`) : null),
        h('div.tl-body',
          h('div.tl-head',
            typeF && has(r, typeF) ? h('span.chip.opt', { style: { '--c': choiceColor(typeF, r.data[typeF.key]) } }, r.data[typeF.key]) : null,
            h('strong.tl-title', title),
            !embedded && r.parent_title ? h('span.muted.small', `· ${r.parent_title}`) : null,
            statusF && has(r, statusF) ? h('span.chip.opt', { style: { '--c': choiceColor(statusF, r.data[statusF.key]) } }, r.data[statusF.key]) : null,
            h('span.spacer'),
            costF && has(r, costF) ? h('strong.tl-cost', money(r.data[costF.key])) : null),
          rest.filter((f) => f.type === 'multiselect').map((f) => h('div.tl-line', kv(r, f))),
          plain.length ? h('div.tl-line', plain.map((f) => kv(r, f))) : null,
          rest.filter((f) => f.type === 'textarea').map((f) => h('p.tl-notes', String(r.data[f.key]))),
          next.length ? h('div.tl-next', h('span.tl-next-t', '➡ Próxima'),
            next.filter((f) => f.type !== 'multiselect').sort((a, b) => (['date', 'datetime'].includes(b.type) ? 1 : 0) - (['date', 'datetime'].includes(a.type) ? 1 : 0))
              .map((f) => kv(r, f, f.type === 'date' || f.type === 'datetime' ? 'Fecha' : ['number', 'miles'].includes(f.type) ? 'Km' : f.label)),
            next.filter((f) => f.type === 'multiselect').map((f) => kv(r, f, 'Toca'))) : null));
      return pressable(el, { label: `${d ? fmtDate(d) : ''}: ${title}${costF && has(r, costF) ? ', ' + money(r.data[costF.key]) : ''}` });
    };
    clear(tlCard,
      st.rows.length ? h('div.tl-sum',
        h('span', `${st.total} registro${st.total === 1 ? '' : 's'}`),
        st.rows[0] && st.rows[0].data[tlDate.key] ? h('span', `Último: ${fmtDate(st.rows[0].data[tlDate.key])}`) : null,
        costF && total ? h('span', 'Coste total: ', h('strong', money(total)), st.total > st.rows.length ? ` (de los ${st.rows.length} más recientes)` : '') : null) : null,
      st.rows.length ? h('div.tl-list', st.rows.map(one)) : h('div.card', emptyState()));
  }

  /**
   * Historial de mantenimiento con aspecto de taller: arriba el plan (próxima revisión con semáforo y lo que falta en
   * días y kilómetros, lo que toca revisar y los totales) y debajo cada intervención como una orden de trabajo.
   */
  function drawShop(F, isNext, kmF) {
    const typeF = F.find((f) => f.type === 'select' && f.key !== meta.app.status_field && !isNext(f));
    const costF = F.find((f) => ['decimal', 'importe'].includes(f.type) && !isNext(f));
    const titleF = fieldsByKey[meta.app.title_field];
    const nextDateF = F.find((f) => isNext(f) && ['date', 'datetime'].includes(f.type));
    const nextKmF = F.find((f) => isNext(f) && ['number', 'miles'].includes(f.type));
    const nextMulti = F.filter((f) => isNext(f) && f.type === 'multiselect');
    const used = new Set([tlDate.key, kmF.key, typeF && typeF.key, costF && costF.key, titleF && titleF.key].filter(Boolean));
    const has = (r, f) => { const v = r.data[f.key]; return !(v === '' || v === null || v === undefined || v === false || (Array.isArray(v) && !v.length)); };
    const num = (v) => Number(v).toLocaleString('es-ES', { useGrouping: 'always' });
    const eur = (v) => `${Number(v || 0).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
    const rows = st.rows.filter((r) => !r.deleted_at);
    const today = new Date(); today.setHours(12, 0, 0, 0);
    const days = (d) => Math.round((new Date(String(d).slice(0, 10) + 'T12:00:00') - today) / 864e5);
    // kilómetros actuales: los del vehículo o, si no, los de la última intervención
    const kms = rows.map((r) => Number(r.data[kmF.key]) || 0).filter(Boolean);
    const pKm = opts.parent && opts.parent.data ? Number(opts.parent.data[kmF.key] ?? opts.parent.data.km) || 0 : 0;
    const curKm = Math.max(pKm, ...kms, 0);
    const total = costF ? rows.reduce((a, r) => a + (Number(r.data[costF.key]) || 0), 0) : 0;
    const span = kms.length > 1 ? Math.max(...kms) - Math.min(...kms) : 0;
    // la próxima: la de la intervención más reciente que la tenga
    const plan = rows.find((r) => (nextDateF && has(r, nextDateF)) || (nextKmF && has(r, nextKmF)));
    let status = null;
    if (plan) {
      const dl = nextDateF && has(plan, nextDateF) ? days(plan.data[nextDateF.key]) : null;
      const kl = nextKmF && has(plan, nextKmF) && curKm ? Number(plan.data[nextKmF.key]) - curKm : null;
      const lastKm = Number(plan.data[kmF.key]) || 0;
      const lastD = String(plan.data[tlDate.key] || '').slice(0, 10);
      // avance desde la última revisión (el que vaya más adelantado: fecha o kilómetros)
      const pr = [];
      if (kl !== null && lastKm && Number(plan.data[nextKmF.key]) > lastKm) pr.push((curKm - lastKm) / (Number(plan.data[nextKmF.key]) - lastKm));
      if (dl !== null && lastD) { const tot = days(plan.data[nextDateF.key]) - days(lastD); if (tot > 0) pr.push(1 - dl / tot); }
      const k = (dl !== null && dl < 0) || (kl !== null && kl < 0) ? 'over' : (dl !== null && dl <= 30) || (kl !== null && kl <= 1500) ? 'soon' : 'ok';
      status = { k, dl, kl, pct: pr.length ? Math.min(Math.max(Math.max(...pr), 0), 1) : null };
    }
    const LBL = { over: ['Revisión vencida', '⛔'], soon: ['Revisión próxima', '⚠'], ok: ['Al día', '✔'] };
    const left = (st0) => [st0.dl !== null ? (st0.dl < 0 ? `vencida hace ${-st0.dl} día${st0.dl === -1 ? '' : 's'}` : st0.dl === 0 ? 'hoy' : `faltan ${st0.dl} día${st0.dl === 1 ? '' : 's'}`) : '',
      st0.kl !== null ? (st0.kl < 0 ? `pasada en ${num(-st0.kl)} km` : `faltan ${num(st0.kl)} km`) : ''].filter(Boolean).join(' · ');
    const panel = h('section.ws-plan', { class: status ? 'st-' + status.k : '' },
      h('div.ws-plan-main',
        h('div.ws-plan-t', 'Plan de mantenimiento'),
        status ? [
          h('div.ws-status', h('span.ws-dot', LBL[status.k][1]), h('strong', LBL[status.k][0])),
          h('div.ws-next', h('span', '📅 ', nextDateF && has(plan, nextDateF) ? fmtDate(plan.data[nextDateF.key]) : '—'),
            nextKmF && has(plan, nextKmF) ? h('span.ws-odo', `${num(plan.data[nextKmF.key])} km`) : null),
          h('div.ws-left', left(status) || ' '),
          status.pct !== null ? h('div.ws-bar', { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(status.pct * 100), 'aria-label': 'Avance hasta la próxima revisión' },
            h('span', { style: { width: `${Math.round(status.pct * 100)}%` } })) : null]
          : h('p.muted', 'Sin próxima revisión programada.'),
        plan && nextMulti.some((f) => has(plan, f)) ? h('div.ws-todo', h('span.ws-lbl', 'Toca revisar'),
          nextMulti.flatMap((f) => plan.data[f.key] || []).map((x) => h('span.ws-tag', x))) : null),
      h('div.ws-kpis',
        h('div', h('span.ws-lbl', 'Km actuales'), h('strong.ws-odo', curKm ? num(curKm) : '—')),
        h('div', h('span.ws-lbl', 'Intervenciones'), h('strong', String(st.total))),
        costF && total ? h('div', h('span.ws-lbl', 'Coste total'), h('strong', eur(total))) : null,
        costF && span > 0 && total ? h('div', h('span.ws-lbl', 'Coste por 1.000 km'), h('strong', eur(total / span * 1000))) : null,
        rows[0] && rows[0].data[tlDate.key] ? h('div', h('span.ws-lbl', 'Último servicio'), h('strong', fmtDate(rows[0].data[tlDate.key]))) : null));
    const one = (r) => {
      const d = String(r.data[tlDate.key] || '').slice(0, 10);
      const dt = d ? new Date(d + 'T12:00:00') : null;
      const title = titleF && r.data[titleF.key] ? String(r.data[titleF.key]) : 'Intervención';
      const done = F.filter((f) => !used.has(f.key) && !isNext(f) && f.type === 'multiselect' && has(r, f));
      const meta2 = F.filter((f) => !used.has(f.key) && !isNext(f) && !['multiselect', 'textarea'].includes(f.type) && has(r, f));
      const notes = F.filter((f) => !used.has(f.key) && !isNext(f) && f.type === 'textarea' && has(r, f));
      const nx = F.filter((f) => isNext(f) && has(r, f));
      const isPlan = r === plan;
      const color = typeF && has(r, typeF) ? choiceColor(typeF, r.data[typeF.key]) : 'var(--primary)';
      const el = h('article.ws-order', { class: r.deleted_at ? 'deleted' : '', style: { '--c': color }, onclick: () => openRecord(r) },
        h('div.ws-when',
          dt ? [h('strong', String(dt.getDate()).padStart(2, '0')), h('span', dt.toLocaleDateString('es-ES', { month: 'short' }).replace('.', '')), h('span.ws-year', String(dt.getFullYear()))] : h('span', 'Sin fecha'),
          has(r, kmF) ? h('span.ws-odo', `${num(r.data[kmF.key])} km`) : null),
        h('div.ws-body',
          h('div.ws-head',
            h('div.ws-head-l',
              h('div.ws-ot', `OT Nº ${r.number}`, typeF && has(r, typeF) ? h('span.ws-type', r.data[typeF.key]) : null),
              h('strong.ws-title', title)),
            costF && has(r, costF) ? h('div.ws-amount', h('span.ws-lbl', 'Importe'), h('strong', eur(r.data[costF.key]))) : null),
          done.map((f) => h('div.ws-sec', h('span.ws-lbl', f.label), h('ul.ws-checks', (r.data[f.key] || []).map((x) => h('li', x))))),
          meta2.length ? h('div.ws-meta', meta2.map((f) => h('span', h('span.ws-lbl', f.label), ' ', ['number', 'miles'].includes(f.type) ? num(r.data[f.key]) : cellValue(r, f.key, { reveal: false })))) : null,
          notes.map((f) => h('blockquote.ws-notes', String(r.data[f.key]))),
          nx.length ? h('div.ws-nextrow', { class: isPlan && status ? 'st-' + status.k : 'past' },
            h('span.ws-lbl', isPlan ? 'Próxima revisión' : 'Próxima prevista'),
            nx.filter((f) => f.type !== 'multiselect').sort((a, b) => (['date', 'datetime'].includes(b.type) ? 1 : 0) - (['date', 'datetime'].includes(a.type) ? 1 : 0))
              .map((f) => ['date', 'datetime'].includes(f.type) ? h('span', `📅 ${fmtDate(r.data[f.key])}`) : h('span.ws-odo', `${num(r.data[f.key])} km`)),
            nx.filter((f) => f.type === 'multiselect').map((f) => h('span.ws-nexttags', (r.data[f.key] || []).map((x) => h('span.ws-tag', x))))) : null));
      return pressable(el, { label: `Orden ${r.number}, ${d ? fmtDate(d) : ''}: ${title}${costF && has(r, costF) ? ', ' + eur(r.data[costF.key]) : ''}` });
    };
    clear(tlCard, st.rows.length ? [panel, h('div.ws-list', st.rows.map(one))] : h('div.card', emptyState()));
  }

  function emptyState() {
    return h('div.empty', h('div.big', st.q || st.center ? '🔎' : meta.app.icon || '📁'),
      h('p', st.q || st.center ? 'No hay resultados con estos filtros.' : 'Todavía no hay registros.'),
      !st.q && P.create ? h('button.btn.primary', { onclick: () => openRecord(null) }, '＋ Crear el primero') : null);
  }

  function rowActions(r) {
    if (r.deleted_at) {
      return h('div.btn-group', { style: { flexWrap: 'nowrap' } },
        r.can.restore ? h('button.btn.sm.ok', { onclick: () => restoreRec(r) }, '↩ Restaurar') : null,
        r.can.purge ? h('button.btn.sm.danger', { title: 'Eliminar definitivamente', onclick: () => purgeRec(r) }, '✕') : null);
    }
    return r.can.delete ? h('button.btn.sm.ghost', { title: 'Enviar a la papelera', onclick: () => deleteRec(r) }, '🗑️') : null;
  }

  function drawBulk() {
    const ids = [...st.selected];
    bulkBar.hidden = !ids.length;
    if (!ids.length) return;
    const selRows = st.rows.filter((r) => st.selected.has(r.id));
    clear(bulkBar, h('strong', `${ids.length} seleccionado${ids.length > 1 ? 's' : ''}`),
      P.delete && selRows.some((r) => !r.deleted_at) ? h('button.btn.sm.danger', { onclick: () => bulk('delete') }, '🗑️ A la papelera') : null,
      P.restore && selRows.some((r) => r.deleted_at) ? h('button.btn.sm.ok', { onclick: () => bulk('restore') }, '↩ Restaurar') : null,
      P.purge && selRows.some((r) => r.deleted_at) ? h('button.btn.sm.danger', { onclick: () => bulk('purge') }, '✕ Eliminar definitivamente') : null,
      P.edit && selRows.some((r) => !r.deleted_at) && bulkFields().length ? h('button.btn.sm.primary', { onclick: () => bulkSet() }, '✎ Cambiar un dato') : null,
      P.edit && !meta.parent_app && selRows.some((r) => !r.deleted_at) && meta.centers.length > 1 ? h('button.btn.sm', { onclick: () => bulkCenter() }, '🏢 Cambiar de centro') : null,
      P.export ? h('button.btn.sm', { onclick: () => doExport('xlsx', false, ids) }, '⬇ Exportar selección') : null,
      templatesMenu(async () => st.rows.filter((r) => st.selected.has(r.id) && !r.deleted_at), '🖨 Con plantilla', { small: true }),
      h('button.btn.sm.ghost', { onclick: () => { st.selected.clear(); draw(); } }, 'Quitar selección'));
  }

  // ----- cambiar un dato en varios registros a la vez -----
  const BULK_TYPES = ['text', 'textarea', 'number', 'decimal', 'miles', 'importe', 'date', 'datetime', 'select', 'multiselect', 'checkbox', 'user', 'group', 'center', 'lookup', 'color', 'url', 'email'];
  const bulkFields = () => meta.fields.filter((f) => BULK_TYPES.includes(f.type) && !f.unique_value && f.key !== meta.app.title_field && !(f.options && f.options.readonly));
  function bulkSet() {
    const ids = [...st.selected];
    const fsel = h('select', { id: 'bk-field' }, h('option', { value: '' }, '— Elige el dato —'), bulkFields().map((f) => h('option', { value: f.key }, f.label)));
    const valBox = h('div');
    const empty = h('input', { type: 'checkbox' });
    const emptyLbl = h('label.check', empty, 'Dejarlo vacío');
    let get = () => '';
    const draw = () => {
      const f = fieldsByKey[fsel.value];
      emptyLbl.hidden = !f || f.type === 'checkbox';
      if (!f) { clear(valBox); return; }
      const opt = (list, cur) => [h('option', { value: '' }, '—'), ...list.map(([v, l]) => h('option', { value: v }, l))];
      let el;
      switch (f.type) {
        case 'select': el = h('select', opt((f.options.choices || []).map((c) => [c, c]))); break;
        case 'multiselect': el = h('select', { multiple: true, size: Math.min(8, (f.options.choices || []).length || 3) }, (f.options.choices || []).map((c) => h('option', { value: c }, c))); break;
        case 'lookup': {
          const lk = (meta.lookups || {})[f.options.list];
          if (!lk) { el = h('input', { type: 'text', placeholder: 'Contiene…' }); break; } // lista larga (municipios, vademécum)
          const depT = f.options.depends_on === '_center' ? 'center' : (fieldsByKey[f.options.depends_on] || {}).type;
          const pName = (p) => (depT === 'center' ? ((meta.company_centers || []).find((c) => String(c.id) === String(p)) || {}).name || null : p);
          const seenV = new Set();
          el = h('select', opt(lk.filter((x) => depT !== 'center' || pName(x.parent)).filter((x) => { const k = `${x.value}|${x.parent}`; if (seenV.has(k)) return false; seenV.add(k); return true; })
            .map((x) => [x.value, x.parent ? `${x.value} (${pName(x.parent)})` : x.value])));
          break;
        }
        case 'user': el = h('select', opt(meta.users.map((u) => [u.id, u.name]))); break;
        case 'group': el = h('select', opt((meta.groups || []).filter((g) => g.active).map((g) => [g.id, groupLabel(g)]))); break;
        case 'center': el = h('select', opt((meta.company_centers || []).filter((c) => !f.options.kind || c.kind === f.options.kind || c.kind === 'ambos').map((c) => [c.id, `${c.code ? c.code + ' · ' : ''}${c.name}`]))); break;
        case 'checkbox': el = h('select', h('option', { value: 'true' }, 'Sí'), h('option', { value: 'false' }, 'No')); break;
        case 'textarea': el = h('textarea', { rows: 3 }); break;
        case 'date': el = h('input', { type: 'date' }); break;
        case 'datetime': el = h('input', { type: 'datetime-local' }); break;
        case 'number': case 'decimal': el = h('input', { type: 'number', step: f.type === 'decimal' ? 'any' : '1' }); break;
        case 'miles': case 'importe': el = numInput(f, ''); break;
        default: el = h('input', { type: 'text' });
      }
      el.id = 'bk-val';
      get = () => (f.type === 'multiselect' ? [...el.selectedOptions].map((o) => o.value) : f.type === 'checkbox' ? el.value === 'true' : el.value);
      clear(valBox, h('div.field', h('label', { for: 'bk-val' }, 'Nuevo valor'), el));
      empty.onchange = () => { el.disabled = empty.checked; };
    };
    fsel.onchange = draw;
    const m = modal({ title: `✎ Cambiar un dato en ${ids.length} registro${ids.length > 1 ? 's' : ''}`, size: 'sm',
      content: h('div.stack',
        h('div.field', h('label', { for: 'bk-field' }, 'Dato'), fsel, h('div.help', 'Solo los datos comunes: no salen los únicos de cada registro (matrícula, bastidor, nº de línea, SIM…).')),
        valBox, emptyLbl,
        h('p.muted.small', 'Cada cambio queda en el historial de su registro.')),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
        const f = fieldsByKey[fsel.value];
        if (!f) return toast('Elige qué dato cambiar', 'error');
        const value = empty.checked ? '' : get();
        if (!empty.checked && (value === '' || (Array.isArray(value) && !value.length)) && f.type !== 'checkbox') return toast('Elige el nuevo valor (o marca «Dejarlo vacío»)', 'error');
        const shown = empty.checked ? 'vacío' : f.type === 'checkbox' ? (value ? 'Sí' : 'No') : Array.isArray(value) ? value.join(', ') : (valBox.querySelector('select') ? valBox.querySelector('select').selectedOptions[0].textContent : value);
        if (!(await confirmDlg(`¿Poner «${f.label}» = «${shown}» en ${ids.length} registro${ids.length > 1 ? 's' : ''}?`, { ok: 'Cambiar' }))) return;
        try {
          const r = await api(`/apps/${key}/bulk`, { method: 'POST', body: { action: 'set', ids, field: f.key, value } });
          m.close();
          toast(`${r.ok} registro${r.ok === 1 ? '' : 's'} cambiado${r.ok === 1 ? '' : 's'}${r.same ? ` · ${r.same} ya lo tenía${r.same === 1 ? '' : 'n'}` : ''}${r.errors.length ? ` · ${r.errors.length} con error: ${r.errors.slice(0, 3).join('; ')}` : ''}`, r.errors.length ? 'error' : 'ok');
          st.selected.clear(); load();
        } catch (e) { toastErr(e); }
      } }, 'Cambiar')] });
  }

  // ----- pasar varios registros a otro centro -----
  function bulkCenter() {
    const ids = [...st.selected];
    const sel = h('select', { id: 'bk-center' }, h('option', { value: '' }, '— Elige el centro —'),
      meta.centers.map((c) => h('option', { value: c.id }, `${c.code ? c.code + ' · ' : ''}${c.name}`)),
      meta.can_create_without_center ? h('option', { value: 'none' }, '(Sin centro)') : null);
    const m = modal({ title: `🏢 Cambiar de centro ${ids.length} registro${ids.length > 1 ? 's' : ''}`, size: 'sm',
      content: h('div.stack', h('div.field', h('label', { for: 'bk-center' }, 'Nuevo centro'), sel),
        meta.app.transfers ? h('p.muted.small', '⚠ Esta aplicación usa traspasos: salvo el super administrador, hay que usar «Traspasar» para que el centro de destino lo acepte.') : null,
        h('p.muted.small', 'Sus subapartados (documentos, revisiones…) pasan con ellos. Cada cambio queda en el historial.')),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
        if (!sel.value) return toast('Elige el centro', 'error');
        const name = sel.selectedOptions[0].textContent;
        if (!(await confirmDlg(`¿Pasar ${ids.length} registro${ids.length > 1 ? 's' : ''} a «${name}»?`, { ok: 'Cambiar' }))) return;
        try {
          const r = await api(`/apps/${key}/bulk`, { method: 'POST', body: { action: 'center', ids, center_id: sel.value === 'none' ? null : Number(sel.value) } });
          m.close();
          toast(`${r.ok} registro${r.ok === 1 ? '' : 's'} cambiado${r.ok === 1 ? '' : 's'} de centro${r.same ? ` · ${r.same} ya estaba${r.same === 1 ? '' : 'n'} allí` : ''}${r.errors.length ? ` · ${r.errors.length} con error: ${r.errors.slice(0, 3).join('; ')}` : ''}`, r.errors.length ? 'error' : 'ok');
          st.selected.clear(); load(); onCountsChanged && onCountsChanged();
        } catch (e) { toastErr(e); }
      } }, 'Cambiar')] });
  }

  async function bulk(action) {
    const ids = [...st.selected];
    const txt = { delete: `¿Enviar ${ids.length} registro(s) a la papelera?`, restore: `¿Restaurar ${ids.length} registro(s)?`, purge: `¿Eliminar DEFINITIVAMENTE ${ids.length} registro(s) de la papelera? Esta acción no se puede deshacer.` }[action];
    if (!(await confirmDlg(txt, { danger: action !== 'restore' }))) return;
    try {
      const r = await api(`/apps/${key}/bulk`, { method: 'POST', body: { action, ids } });
      toast(`${r.ok} registro(s) procesados${r.errors.length ? ` · ${r.errors.length} con error` : ''}`, r.errors.length ? 'error' : 'ok');
      st.selected.clear(); load(); onCountsChanged && onCountsChanged();
    } catch (e) { toastErr(e); }
  }
  async function deleteRec(r, after) {
    if (!(await confirmDlg('El registro se enviará a la papelera y podrá recuperarse.', { ok: 'Enviar a la papelera', danger: true }))) return;
    try { await api(`/apps/${key}/records/${r.id}`, { method: 'DELETE' }); toast('Enviado a la papelera', 'ok'); load(); after && after(); onCountsChanged && onCountsChanged(); } catch (e) { toastErr(e); }
  }
  async function restoreRec(r, after) {
    try { await api(`/apps/${key}/records/${r.id}/restore`, { method: 'POST' }); toast('Registro restaurado', 'ok'); load(); after && after(); onCountsChanged && onCountsChanged(); } catch (e) { toastErr(e); }
  }
  async function purgeRec(r, after) {
    if (!(await confirmDlg('Se eliminará definitivamente. Quedará constancia en la auditoría pero no podrá recuperarse.', { ok: 'Eliminar definitivamente', danger: true }))) return;
    try { await api(`/apps/${key}/records/${r.id}/purge`, { method: 'DELETE' }); toast('Eliminado definitivamente', 'ok'); load(); after && after(); } catch (e) { toastErr(e); }
  }

  function doExport(format, passwords = false, ids = null) {
    const qs = new URLSearchParams({ format });
    if (st.q) qs.set('q', st.q);
    if (st.center) qs.set('center', st.center);
    if (st.trash) qs.set('trash', '1');
    if (st.sort) { qs.set('sort', st.sort); qs.set('dir', st.dir); }
    appendFilters(qs);
    if (st.state) qs.set('state', st.state);
    if (st.mine) qs.set('mine', '1');
    if (st.overdue) qs.set('overdue', '1');
    if (passwords) qs.set('passwords', '1');
    if (st.allCo) qs.set('companies', 'all');
    if (ids) qs.set('ids', ids.join(','));
    download(`/apps/${key}/export?${qs}`, `${key}.${format}`);
  }

  // ----- columnas -----
  function openColumns() {
    const order = [...columns, ...allColKeys().filter((c) => !columns.includes(c))];
    const move = (item, dir) => {
      const sib = dir < 0 ? item.previousElementSibling : item.nextElementSibling;
      if (!sib) return;
      if (dir < 0) sib.before(item); else sib.after(item);
      item.querySelector(dir < 0 ? '.up' : '.down').focus();
      announce(`${colDef(item.dataset.col).label}: posición ${[...list.children].indexOf(item) + 1} de ${list.children.length}`);
    };
    const list = h('div.sort-list', order.map((c) => h('div.sort-item', { dataset: { col: c } },
      h('span.grip', '⋮⋮'), h('label.check.grow', h('input', { type: 'checkbox', checked: columns.includes(c) }), colDef(c).label),
      a11yOn() ? h('button.btn.ghost.sm.up', { type: 'button', 'aria-label': `Subir ${colDef(c).label}`, title: 'Subir', onclick: (e) => move(e.currentTarget.parentElement, -1) }, '▲') : null,
      a11yOn() ? h('button.btn.ghost.sm.down', { type: 'button', 'aria-label': `Bajar ${colDef(c).label}`, title: 'Bajar', onclick: (e) => move(e.currentTarget.parentElement, 1) }, '▼') : null)));
    sortable(list, { handle: '.grip' });
    const m = modal({
      title: 'Columnas visibles', size: 'sm',
      content: [h('p.muted.small', 'Marca las columnas que quieres ver y arrástralas para ordenarlas. El diseño se guarda para tu usuario.'), list],
      footer: [h('button.btn.ghost', { onclick: async () => { columns = defaultCols(); await api(`/apps/${key}/layout/list`, { method: 'PUT', body: { reset: true } }); m.close(); draw(); } }, 'Restablecer'),
        h('div.spacer'), h('button.btn.primary', { onclick: () => {
          columns = [...list.children].filter((el) => el.querySelector('input').checked).map((el) => el.dataset.col);
          saveColumns(); m.close(); draw();
        } }, 'Aplicar')],
    });
  }

  // ----- secciones del formulario -----
  /**
   * Grupos de campos según el diseño de la app (super admin). El primer grupo no tiene título (campos antes de
   * cualquier sección). Dentro de cada sección se aplica el orden personal del usuario («Mover campos»).
   */
  const buttonsById = {}; // botones de acción del diseño ('btn:id' → configuración)
  function formGroups() {
    let layout = {};
    try { layout = meta.app.form_layout ? JSON.parse(meta.app.form_layout) : {}; } catch { layout = {}; }
    const groups = [{ title: null, keys: [] }];
    const seen = new Set();
    for (const k of Object.keys(buttonsById)) delete buttonsById[k];
    for (const it of Array.isArray(layout.items) ? layout.items : []) {
      if (it && typeof it === 'object' && it.button) { const k = 'btn:' + it.button.id; buttonsById[k] = it.button; groups[groups.length - 1].keys.push(k); }
      else if (it && typeof it === 'object' && 'section' in it) groups.push({ title: String(it.section || 'Sección'), keys: [], child: typeof it.child === 'string' ? it.child : null });
      else if (typeof it === 'string' && fieldsByKey[it] && !seen.has(it)) { groups[groups.length - 1].keys.push(it); seen.add(it); }
    }
    groups[groups.length - 1].keys.push(...meta.fields.map((f) => f.key).filter((k) => !seen.has(k))); // campos nuevos, al final
    const hiddenF = new Set(meta.fields.filter((f) => f.options && f.options.hidden).map((f) => f.key)); // p. ej. el enlace a la ficha del cliente
    for (const g of groups) g.keys = g.keys.filter((k) => !hiddenF.has(k));
    const uo = meta.layouts.form && meta.layouts.form.order;
    if (Array.isArray(uo)) {
      const idx = Object.fromEntries(uo.map((k, i) => [k, i]));
      for (const g of groups) {
        // el orden personal solo mueve campos; los botones conservan su posición del diseño
        const btnPos = g.keys.map((k, i) => [k, i]).filter(([k]) => k.startsWith('btn:'));
        const fieldsOnly = g.keys.filter((k) => !k.startsWith('btn:')).map((k, i) => [k, idx[k] ?? 1e6 + i]).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
        for (const [k, i] of btnPos) fieldsOnly.splice(Math.min(i, fieldsOnly.length), 0, k);
        g.keys = fieldsOnly;
      }
    }
    return { groups: groups.filter((g) => g.keys.length || g.child), tabs: !!layout.tabs, labelSize: layout.label_size, inputSize: layout.input_size };
  }

  // ----- expediente: los periodos (estancias) de un registro, con sus botones -----
  async function loadDossier(rec, child, box, statusChip, autoNew) {
    const ep = child.episodes;
    const parent = { id: rec.id, title: String(rec.data[meta.app.title_field] || `Nº ${rec.number}`), center_id: rec.center_id };
    let handle = null;
    const sf = meta.app.status_field && fieldsByKey[meta.app.status_field];
    const today = () => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
    const docF = meta.fields.find((f) => f.type === 'docid'); const birthF = meta.fields.find((f) => f.type === 'date' && f.options && f.options.show_age);
    async function redraw(first = false) {
      const [fresh, list] = await Promise.all([api(`/apps/${key}/records/${rec.id}`), api(`/apps/${child.key}/records?parent=${rec.id}&size=500`)]);
      if (statusChip && sf) { const v = fresh.data[sf.key]; statusChip.textContent = v || ''; statusChip.hidden = !v; statusChip.style.setProperty('--c', choiceColor(sf, v)); }
      const age = birthF ? ageOf(fresh.data[birthF.key]) : null;
      const fullName = (ep.name || []).map((k) => fresh.data[k]).filter(Boolean).join(' ');
      const idLine = [`Nº ${fresh.number}`, docF && fresh.data[docF.key] ? `${docF.label.split(' ')[0]} ${fresh.data[docF.key]}` : null, age !== null ? `${age} años` : null].filter(Boolean).join(' · ');
      const ctx = {
        ficha: fresh, stays: list.rows, ep, cfields: handle.meta.fields, idLine, fullName,
        centerName: (id) => { const c = allCenters.find((x) => x.id === Number(id)) || meta.centers.find((x) => x.id === Number(id)); return c ? c.name : ''; },
        canNew: !!handle.meta.perms.create, canEdit: !!handle.meta.perms.edit,
        // títulos claros: «Nuevo ingreso · Jhon Restrepo», «Dar de baja · …», «Ingreso del 01/10/2024 · …»
        onNew: (prefill) => handle.openRecord(null, prefill, { hideSections: ep.close_section ? [ep.close_section] : [], title: `${ep.new_label || 'Nuevo'} · ${fullName || parent.title}` }),
        onOpen: (r, o = {}) => handle.openRecord(r, {}, { section: o.section || null, fill: o.closing ? { [ep.end]: today(), ...(ep.end_time ? { [ep.end_time]: new Date().toTimeString().slice(0, 5) } : {}) } : null,
          title: o.closing ? `${ep.close_label || 'Cerrar'} · ${fullName || parent.title}` : `${r.data && r.data[ep.start] ? `Ingreso del ${fmtDate(r.data[ep.start])}` : 'Ingreso'} · ${fullName || parent.title}` }),
      };
      paintDossier(box, ctx);
      // recién creada (o «darle un nuevo ingreso» desde el aviso): se abre directamente el formulario del ingreso
      if (first && autoNew && ctx.canNew && (autoNew === 'force' || !list.rows.length)) { const b = box.querySelector('.dos-acts .btn.primary'); if (b) b.click(); }
    }
    handle = await new Promise((resolve, reject) => { renderApp(h('div'), child.key, () => redraw().catch(toastErr), { parent, headless: resolve }).catch(reject); });
    await redraw(true);
  }

  // ----- formulario de registro -----
  async function openRecord(rec, prefill = {}, { tab = null, section = null, hideSections = [], fill = null, onSaved = null, autoNew = false, title: titleOverride = null } = {}) {
    // sin conexión y sin copia guardada de la ficha: se abre con lo que trae el listado
    if (rec) { try { rec = await api(`/apps/${key}/records/${rec.id}`); } catch (e) { if (!(isNetworkError(e) && rec.data)) return toastErr(e); } }
    // registro de otra empresa (desde «Todas mis empresas»): mientras está abierto, todo va con su empresa
    // (sus centros, usuarios, grupos y tus permisos en ella), sin cambiar la empresa activa
    let restoreCo = () => {};
    if (rec && rec.company_id && rec.company_id !== state.companyId) {
      const coId = rec.company_id;
      state.companyFor = { prefix: `/apps/${key}`, id: coId };
      let mb;
      try { mb = await api(`/apps/${key}`); } catch (e) { state.companyFor = null; return toastErr(e); }
      const KEYS = ['centers', 'users', 'company_centers', 'groups', 'user_names', 'link_apps', 'can_create_without_center', 'can_view_without_center'];
      const saved = Object.fromEntries(KEYS.map((k) => [k, meta[k]]));
      const savedP = { ...P }; const savedGroups = { ...groupsById };
      KEYS.forEach((k) => { meta[k] = mb[k]; }); Object.assign(P, mb.perms);
      (mb.groups || []).forEach((g) => { groupsById[g.id] = g; });
      (mb.users || []).forEach((u) => { if (!usersById[u.id]) usersById[u.id] = u; });
      restoreCo = () => {
        if (!state.companyFor || state.companyFor.id !== coId) return;
        state.companyFor = null; KEYS.forEach((k) => { meta[k] = saved[k]; });
        Object.keys(P).forEach((k) => delete P[k]); Object.assign(P, savedP);
        Object.keys(groupsById).forEach((k) => delete groupsById[k]); Object.assign(groupsById, savedGroups);
      };
    }
    const isNew = !rec;
    const editable = isNew ? P.create : rec.can.edit;
    // lectura de documentos de la app (p. ej. facturas en Gastos): qué campo recibe cada dato
    let docReader = null; try { docReader = meta.app.doc_reader ? JSON.parse(meta.app.doc_reader) : null; } catch { docReader = null; }
    const healthRole = (f) => (f.type !== 'text' ? '' : /tarjeta.?sanitaria|\btis\b|\bcip\b|\bsip\b/i.test(`${f.key} ${f.label}`) ? 'tarjeta'
      : /\bsns\b/i.test(`${f.key} ${f.label}`) ? 'sns' : /seguridad.?social|\bnss\b|afiliaci|\bnaf\b/i.test(`${f.key} ${f.label}`) ? 'nss' : '');
    const healthBtnKey = (meta.fields.find((f) => healthRole(f) === 'tarjeta') || meta.fields.find((f) => healthRole(f)) || {}).key;
    const inputs = {}; const dirtyPw = new Set();
    const hiddenVals = {}; // campos que no se ven en el formulario (p. ej. la ficha del cliente elegido)
    let pickedClient = null; // cliente elegido en las sugerencias (para saber qué ficha cambiar si se cambian sus datos)

    // subapartado: registro padre (fijo si ya existe o si se abre desde la ficha del padre; si no, se elige)
    let parentRef = rec && rec.parent_id ? { id: rec.parent_id, title: rec.parent_title || `Nº ${rec.parent_number}` }
      : embedded ? { id: opts.parent.id, title: opts.parent.title } : null;
    let parentBox = null;
    if (isChild) {
      if (parentRef) parentBox = h('div.field', h('label', meta.parent_app.name), h('div.parent-ref', h('strong', parentRef.title)));
      else {
        const dl = h('datalist', { id: 'dl-parent' });
        const found = new Map();
        const pin = h('input', { id: 'parent-pick', list: 'dl-parent', autocomplete: 'off', placeholder: `Escribe ${fieldsByKey[meta.parent_app.title_field] ? '' : ''}para buscar…`,
          oninput: debounce(async () => {
            const q = pin.value.trim();
            if (found.has(q)) { parentRef = found.get(q); return; }
            parentRef = null;
            if (q.length < 2) return;
            try {
              const r = await api(`/apps/${meta.parent_app.key}/records?q=${encodeURIComponent(q)}&size=15`);
              clear(dl, r.rows.map((x) => { const t = String(x.data[meta.parent_app.title_field] || `Nº ${x.number}`); found.set(t, { id: x.id, title: t }); return h('option', { value: t }, `Nº ${x.number}`); }));
              if (found.has(pin.value.trim())) parentRef = found.get(pin.value.trim());
            } catch { /* sin resultados */ }
          }, 250) });
        parentBox = h('div.field', h('label', { for: 'parent-pick' }, `${meta.parent_app.name} *`), pin, dl, h('div.help', 'Escribe la matrícula (o el Nº) y elígelo de la lista.'));
      }
    }
    const transfersOn = !!meta.app.transfers;
    const centerOpts = meta.centers.filter((c) => (isNew ? c.can_create : true) || (rec && rec.center_id === c.id));
    // con traspasos: al cambiar el centro y guardar se pide el traspaso (lo acepta el centro de destino)
    const centerSelect = h('select', { disabled: !editable || (transfersOn && !!(rec && rec.transfer_to)),
      title: transfersOn && !isNew ? 'Si lo cambias, al guardar se enviará un traspaso que tiene que aceptar el centro de destino' : '' },
      (isNew ? meta.can_create_without_center : true) ? h('option', { value: '' }, '— Sin centro —') : null,
      // destinos de traspaso: todos los centros de la empresa del tipo que usa la app
      (transfersOn && !isNew ? [...centerOpts, ...allCenters.filter((c) => !centerOpts.some((x) => x.id === c.id))] : centerOpts).map((c) => h('option', { value: c.id, selected: rec ? rec.center_id === c.id : String(st.center) === String(c.id) }, `${c.code ? c.code + ' · ' : ''}${c.name}`)));

    const fieldEls = {};
    let initialSnap = null; // datos al abrir (para saber si hay cambios sin guardar)
    const suggesters = []; // campos de enlace que avisan si el registro ya existe (p. ej. «ya estuvo en RETO»)
    const lookupSelects = []; // campos «Lista maestra» (marca, modelo…)
    const groupSelects = []; // campos «Grupo de trabajo»: solo los grupos de la sede elegida
    for (const f of meta.fields) fieldEls[f.key] = buildField(f);
    const fillGroups = () => {
      const cid = Number(centerSelect.value) || null;
      for (const sel of groupSelects) {
        const cur = sel.value || sel.dataset.current;
        const list = (meta.groups || []).filter((g) => (!cid || g.center_id === cid) && (g.active || String(g.id) === String(cur)));
        clear(sel, h('option', { value: '' }, list.length ? '—' : cid ? '— Esta sede no tiene grupos —' : '—'),
          list.map((g) => h('option', { value: g.id, selected: String(g.id) === String(cur) }, (cid ? g.name : groupLabel(g)) + (g.mine ? ' · mi grupo' : ''))));
        if (cur && !list.some((g) => String(g.id) === String(cur))) { sel.value = ''; if (sel.dataset.current) toast('El grupo de trabajo no es de la sede elegida: elige otro', 'error'); }
        sel.dataset.current = '';
      }
    };
    fillGroups();
    centerSelect.addEventListener('change', fillGroups);
    /** Valor del que depende una lista maestra: otro campo o el centro del propio registro («_center»). null = no depende. */
    const lookupParent = (f) => {
      const dep = f.options.depends_on;
      if (!dep) return null;
      if (dep === '_center') return centerSelect.value || (rec && rec.center_id ? String(rec.center_id) : '');
      return inputs[dep] ? String(inputs[dep].value ?? '') : '';
    };
    const fillLookup = ({ f, input, large }) => {
      const dep = f.options.depends_on;
      const depLabel = dep === '_center' ? 'el centro' : fieldsByKey[dep] ? fieldsByKey[dep].label.toLowerCase() : '';
      if (large) { if (dep && !input.disabled) input.placeholder = lookupParent(f) ? 'Escribe para buscar…' : `Elige antes ${depLabel}`; return; }
      const parentVal = dep ? lookupParent(f) : '';
      const cur = input.value || input.dataset.current;
      let all = ((meta.lookups || {})[f.options.list] || []).filter((x) => !dep || x.parent.toLowerCase() === String(parentVal).toLowerCase());
      // casas: solo las que el usuario tiene permitidas en ese centro (si su permiso es por casa)
      if (f.options.list === 'casa' && dep === '_center') {
        const c = (meta.centers || []).find((x) => String(x.id) === String(parentVal));
        const lim = c && c.houses && (rec ? c.houses.edit : c.houses.create);
        if (lim) all = all.filter((x) => lim.some((n) => n.toLowerCase() === x.value.toLowerCase()));
      }
      const hit = all.find((x) => x.value.toLowerCase() === String(cur).toLowerCase());
      clear(input, h('option', { value: '' }, dep && !parentVal ? `— Elige antes ${depLabel} —` : '—'),
        cur && !hit ? h('option', { value: cur, selected: true }, `${cur} (valor antiguo)`) : null,
        all.map((x) => h('option', { value: x.value, selected: hit && hit.value === x.value }, x.value)));
      input.dataset.current = '';
    };
    // marcas con logo (vehículos, aceites): el logo de la elegida, delante de la lista
    for (const ls of lookupSelects) {
      const logos = (meta.lookup_logos || {})[ls.f.options.list];
      if (!logos || ls.large || !ls.input.parentNode) continue;
      const img = h('img.cat-logo', { alt: '', width: 28, height: 28, hidden: true, onerror: () => { img.hidden = true; } });
      const wrapEl = h('div.lookup-logo');
      ls.input.parentNode.insertBefore(wrapEl, ls.input); wrapEl.append(img, ls.input);
      ls.logo = () => { const ref = logos[String(ls.input.value || '').toLowerCase()]; img.hidden = !ref; if (ref) { img.src = `/api/catalog-logo/${ref}`; img.alt = `Logo de ${ls.input.value}`; } };
      ls.input.addEventListener('change', ls.logo);
    }
    lookupSelects.forEach((ls) => { fillLookup(ls); if (ls.logo) ls.logo(); });
    for (const ls of lookupSelects) {
      const dep = ls.f.options.depends_on;
      const src = dep === '_center' ? centerSelect : inputs[dep];
      if (dep && src && src.addEventListener) src.addEventListener('change', () => { ls.input.value = ''; fillLookup(ls); if (ls.logo) ls.logo(); });
    }
    // al elegir un grupo sin sede, se pone la sede del grupo
    for (const sel of groupSelects) sel.addEventListener('change', () => {
      const g = groupsById[sel.value];
      if (g && !centerSelect.value && [...centerSelect.options].some((o) => o.value === String(g.center_id))) {
        centerSelect.value = String(g.center_id); fillGroups(); sel.value = String(g.id);
        toast(`Sede: ${centerById[g.center_id] ? centerById[g.center_id].name : ''}`, 'ok');
      }
    });
    let saveRef = null; // botón Guardar (lo usan los botones de acción «rellenar y guardar»)
    formGroups(); // carga los botones del diseño en buttonsById
    for (const [bk, b] of Object.entries(buttonsById)) fieldEls[bk] = buildActionButton(b);

    // ----- botones de acción configurados en el diseñador -----
    function valueOf(k, readable = false) {
      const f = fieldsByKey[k]; const i = inputs[k];
      if (!f || !i) return '';
      if (f.type === 'checkbox') return i.checked ? (readable ? 'Sí' : '1') : '';
      if (f.type === 'multiselect') return [...i.selectedOptions].map((o) => o.value).join(', ');
      if (f.type === 'image') { const n = i.value.length; return n ? String(n) : ''; }
      if (f.type === 'user' && readable) return usersById[i.value] ? usersById[i.value].name : '';
      if (f.type === 'group' && readable) return groupsById[i.value] ? groupsById[i.value].name : '';
      return i.value ?? '';
    }
    const today = () => new Date().toISOString().slice(0, 10);
    function token(v, f) {
      const t = String(v ?? '').trim();
      if (t === '{hoy}') return f && f.type === 'datetime' ? `${today()}T${new Date().toTimeString().slice(0, 5)}` : today();
      if (t === '{ahora}') return f && f.type === 'date' ? today() : `${today()}T${new Date().toTimeString().slice(0, 5)}`;
      if (t === '{usuario}') return f && f.type === 'user' ? String(state.me.id) : state.me.name;
      if (t === '{vacio}') return '';
      return t;
    }
    function setValue(f, raw) {
      const i = inputs[f.key]; if (!i) return;
      const v = token(raw, f);
      if (f.type === 'checkbox') i.checked = ['1', 'si', 'sí', 'true', 'x'].includes(v.toLowerCase());
      else if (f.type === 'multiselect') { const want = v.split(/[,;]/).map((x) => x.trim().toLowerCase()); [...i.options].forEach((o) => { o.selected = want.includes(o.value.toLowerCase()); }); if (i._sync) i._sync(); }
      else if (f.type === 'select') { const o = [...i.options].find((x) => x.value.toLowerCase() === v.toLowerCase()); i.value = o ? o.value : ''; }
      else if (f.type === 'user') { const u = meta.users.find((x) => String(x.id) === v || x.name.toLowerCase() === v.toLowerCase() || x.email.toLowerCase() === v.toLowerCase()); i.value = u ? u.id : ''; }
      else i.value = v;
      i.dispatchEvent(new Event('input', { bubbles: true }));
    }
    function conditionOk(b) {
      const c = b.condition; if (!c) return true;
      const val = String(valueOf(c.field)).trim().toLowerCase();
      const want = String(token(c.value, fieldsByKey[c.field])).trim().toLowerCase();
      return c.op === 'eq' ? val === want : c.op === 'ne' ? val !== want : c.op === 'empty' ? !val : !!val;
    }
    function fillTemplate(tpl, encode) {
      const vars = { numero: rec ? rec.number : '', app: meta.app.name, usuario: state.me.name };
      return String(tpl).replace(/\{([a-z0-9_]+)\}/g, (m, k) => {
        const v = k in vars ? vars[k] : fieldsByKey[k] ? valueOf(k, true) : m;
        return encode ? encodeURIComponent(v) : v;
      });
    }
    /**
     * Revisar el correo antes de enviarlo: destinatarios, asunto, mensaje, adjuntos (el parte, PDF fijos y otros que se añadan)
     * y la vista previa tal como llegará.
     */
    async function sendEmailDialog(b, r = rec) {
      const url = `/apps/${key}/records/${r.id}/action/${b.id}`;
      const pv = await api(url + '/preview', { method: 'POST', body: {} });
      const to = h('input', { id: 'ml-to', value: pv.to || '', placeholder: 'cliente@correo.com' });
      const cc = h('input', { id: 'ml-cc', value: pv.cc || '', placeholder: 'Opcional' });
      const subject = h('input', { id: 'ml-subject', value: pv.subject || '' });
      const msg = h('textarea', { id: 'ml-msg', rows: 6, value: pv.message || '' });
      const parte = h('input', { type: 'checkbox', checked: !!pv.parte });
      const tplCb = h('input', { type: 'checkbox', checked: !!pv.tpl });
      const fixed = pv.files.map((f) => ({ f, cb: h('input', { type: 'checkbox', checked: true }) }));
      const extra = []; // { name, data, size }
      const extraBox = h('div.stack', { style: { gap: '4px' } });
      const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
      const drawExtra = () => clear(extraBox, extra.map((x, i) => h('div.row', { style: { gap: '6px', flexWrap: 'nowrap' } },
        h('span.grow', `📎 ${x.name}`, h('span.muted.small', ` · ${kb(x.size)}`)), h('button.btn.sm.ghost', { type: 'button', 'aria-label': `Quitar ${x.name}`, onclick: () => { extra.splice(i, 1); drawExtra(); } }, '✕'))));
      const pick = h('input', { type: 'file', accept: 'application/pdf,.pdf', multiple: true, hidden: true, onchange: async () => {
        for (const file of [...pick.files]) {
          if (!/pdf$/i.test(file.type || file.name)) { toast(`«${file.name}» no es un PDF`, 'error'); continue; }
          if (file.size > 10 * 1024 * 1024) { toast(`«${file.name}» supera 10 MB`, 'error'); continue; }
          if (extra.length >= 5) { toast('Máximo 5 PDF añadidos', 'error'); break; }
          extra.push({ name: file.name, size: file.size, data: await new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(file); }) });
        }
        pick.value = ''; drawExtra();
      } });
      const frame = h('iframe.mail-preview', { title: 'Vista previa del correo', sandbox: '' });
      const showPreview = (p) => { frame.srcdoc = p.html || `<pre style="font:14px/1.5 sans-serif;white-space:pre-wrap;padding:16px">${esc(p.text || '')}</pre>`; };
      showPreview(pv);
      const refresh = debounce(async () => {
        try { showPreview(await api(url + '/preview', { method: 'POST', body: { to: to.value, cc: cc.value, subject: subject.value, message: msg.value } })); } catch { /* se queda la anterior */ }
      }, 500);
      [subject, msg].forEach((el) => el.addEventListener('input', refresh));
      const fld = (l, el) => h('div.field', h('label', { for: el.id }, l), el);
      const sendBtn = h('button.btn.primary', { onclick: async () => {
        if (!to.value.trim()) return toast('Indica a quién se envía', 'error');
        sendBtn.disabled = true;
        try {
          const body = { to: to.value, cc: cc.value, subject: subject.value, message: msg.value, include_parte: parte.checked, include_tpl: tplCb.checked,
            files: fixed.filter((x) => x.cb.checked).map((x) => x.f.id), extra: extra.map(({ name, data }) => ({ name, data })) };
          if (pv.parte && parte.checked) { toast('Generando el parte en PDF…'); body.pdf = await blobToBase64(await docPdf(await parteFor(r))); }
          if (pv.tpl && tplCb.checked) { toast(`Generando «${pv.tpl.name}» en PDF…`); body.tpl_pdf = await blobToBase64(await templatePdf(pv.tpl.id, r)); }
          const sent = await api(url, { method: 'POST', body });
          toast(`✉️ Correo enviado a ${sent.to}${sent.attachments.length ? ` con ${sent.attachments.length} PDF` : ''}`, 'ok');
          announce(`Correo enviado a ${sent.to}`);
          dm.close();
        } catch (e) { toastErr(e); sendBtn.disabled = false; }
      } }, '✉️ Enviar');
      const dm = modal({ title: `✉️ ${b.label}`, size: 'lg',
        content: h('div.mail-dialog',
          h('div.stack',
            fld('Para', to), fld('Con copia (CC)', cc), fld('Asunto', subject), fld('Mensaje', msg),
            h('div.field', h('label', 'Adjuntos'),
              pv.tpl ? h('label.check', tplCb, `📕 ${pv.tpl.name} (${pv.tpl.filename})`) : null,
              pv.parte ? h('label.check', parte, `📕 Parte en PDF (${pv.parte})`) : null,
              fixed.map((x) => h('label.check', x.cb, `📕 ${x.f.name}`)),
              extraBox,
              h('div', h('button.btn.sm', { type: 'button', onclick: () => pick.click() }, '📎 Añadir PDF'), pick))),
          h('div.mail-prev-col', h('div.muted.small', 'Así lo recibirá:'), frame)),
        footer: [h('div.muted.small', 'Las respuestas llegarán a tu correo.'), h('div.spacer'), h('button.btn', { onclick: () => dm.close() }, 'Cancelar'), sendBtn] });
    }

    /**
     * Clientes: al escribir en el nombre (solicitante) o en el teléfono salen los clientes que coinciden; al elegir uno
     * se rellenan sus datos y se enlaza su ficha. Al guardar, si no existe, se crea solo (en el servidor).
     */
    function attachClientSuggest(root) {
      let cfg = null; try { cfg = meta.app.client_sync ? JSON.parse(meta.app.client_sync) : null; } catch { cfg = null; }
      if (!cfg || !cfg.app || !cfg.map) return;
      const noun = cfg.noun || 'cliente'; const Noun = noun[0].toUpperCase() + noun.slice(1);
      const triggers = [cfg.map.nombre, cfg.map.telefono, cfg.map.dni].filter((k) => k && fieldsByKey[k]);
      let filledAt = 0; // al rellenar con un cliente no se vuelve a buscar
      for (const k of triggers) {
        const fieldEl = root.querySelector(`.field[data-key="${k}"]`);
        const inp = fieldEl && fieldEl.querySelector('input');
        if (!inp) continue;
        const list = h('div.sugg', { role: 'listbox', hidden: true, 'aria-label': `${Noun}es que coinciden` });
        fieldEl.style.position = 'relative'; fieldEl.append(list);
        let items = []; let active = -1;
        const close = () => { list.hidden = true; active = -1; inp.removeAttribute('aria-activedescendant'); };
        const choose = (c) => {
          close(); filledAt = Date.now();
          for (const [cf, rf] of Object.entries(cfg.map)) {
            const v = c.data[cf]; const i = inputs[rf];
            if (v === undefined || v === '' || !i) continue;
            if (i.tagName === 'INPUT' || i.tagName === 'TEXTAREA' || i.tagName === 'SELECT') { i.value = v; i.dispatchEvent(new Event('input')); } else i.value = v; // campos comprobados (teléfono, DNI…)
          }
          pickedClient = c.id;
          if (cfg.link) { if (inputs[cfg.link]) inputs[cfg.link].value = c.id; else hiddenVals[cfg.link] = c.id; }
          toast(`${Noun}: ${c.data.nombre || 'Nº ' + c.number}`, 'ok');
          announce(`Datos de ${c.data.nombre || 'el ' + noun} rellenados`);
        };
        const draw = () => {
          clear(list, items.map((c, i) => h('div.sugg-item', { role: 'option', id: `sg-${k}-${i}`, class: i === active ? 'on' : '', 'aria-selected': String(i === active),
            onmousedown: (e) => { e.preventDefault(); choose(c); } },
          h('strong', c.data.nombre || `Nº ${c.number}`),
          h('span.muted.small', [c.data.dni ? V.docInfo(c.data.dni).number : '', c.data.telefono ? V.phoneInfo(c.data.telefono).display : '', c.data.direccion || '', c.data.email || ''].filter(Boolean).join(' · ')))));
          list.hidden = !items.length;
          if (active >= 0) inp.setAttribute('aria-activedescendant', `sg-${k}-${active}`);
        };
        const search = debounce(async () => {
          const q = inp.value.trim();
          if (Date.now() - filledAt < 1500 || q.replace(/\s/g, '').length < 3) { items = []; close(); return; }
          // con los permisos de esta app: quien crea partes ve los clientes aunque no tenga acceso a la app Clientes
          try { items = (await api(`/apps/${key}/client-search?q=${encodeURIComponent(k === cfg.map.nombre ? q.replace(/\s+/g, ' ') : q.replace(/[\s-]+/g, ''))}`)).rows; active = -1; draw(); } catch { items = []; close(); }
        }, 250);
        inp.setAttribute('autocomplete', 'off');
        inp.addEventListener('input', search);
        inp.addEventListener('blur', () => setTimeout(close, 150));
        inp.addEventListener('keydown', (e) => {
          if (list.hidden) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % items.length; draw(); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); active = (active - 1 + items.length) % items.length; draw(); }
          else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(items[active]); }
          else if (e.key === 'Escape') { e.stopPropagation(); close(); }
        });
      }
    }

    function buildActionButton(b) {
      const allowed = { set_fields: editable, open_url: true, email: !!rec && P.email, print: !!rec, duplicate: P.create, convert: !!rec && editable }[b.action];
      const btn = h('button.btn.act', { type: 'button', class: 'act-' + (b.color || 'primary'), disabled: !allowed,
        title: !allowed ? (b.action === 'set_fields' ? 'Sin permiso de edición' : b.action === 'email' && rec ? 'Tu rol no tiene permiso para enviar por correo' : 'Guarda el registro primero') : '' },
      b.icon ? h('span', b.icon) : null, b.label);
      btn.addEventListener('click', async () => {
        if (b.confirm && !(await confirmDlg(fillTemplate(b.confirm), { ok: b.label, title: b.label }))) return;
        try {
          if (b.action === 'set_fields') {
            for (const st of b.sets || []) if (fieldsByKey[st.field]) setValue(fieldsByKey[st.field], st.value);
            evalButtons();
            if (b.save && saveRef) saveRef.click(); else toast('Campos actualizados: pulsa Guardar para confirmar', 'ok');
          } else if (b.action === 'open_url') {
            const url = fillTemplate(b.url, true);
            if (!/^(https?:\/\/|tel:|mailto:|sms:)/i.test(url)) return toast('Enlace no válido', 'error');
            if (/^https?:/i.test(url)) window.open(url, '_blank', 'noopener'); else location.href = url;
          } else if (b.action === 'email') {
            btn.disabled = true;
            if (b.review !== false) { await sendEmailDialog(b); return; }
            const body = {};
            if (b.attach_pdf !== false) { toast('Generando el parte en PDF…'); body.pdf = await blobToBase64(await docPdf(await parteFor(rec))); }
            if (b.template_id) { toast('Generando el PDF…'); body.tpl_pdf = await blobToBase64(await templatePdf(b.template_id, rec)); }
            const r = await api(`/apps/${key}/records/${rec.id}/action/${b.id}`, { method: 'POST', body });
            toast(`Correo enviado a ${r.to}${r.attachments.length ? ` con ${r.attachments.join(', ')}` : ''}`, 'ok');
          } else if (b.action === 'convert') {
            // p. ej. «Dar ingreso»: crea o actualiza la ficha (y el ingreso) con los datos guardados de este registro
            if (initialSnap !== null && JSON.stringify(collect().data) !== initialSnap) return toast('Hay cambios sin guardar: pulsa Guardar y vuelve a abrirlo', 'error');
            btn.disabled = true;
            const r = await api(`/apps/${key}/records/${rec.id}/convert/${b.id}`, { method: 'POST', body: {} });
            m.close();
            const msg = `${r.app_name}: ${r.created ? 'nueva' : 'actualizada'} Nº ${r.number}${r.created ? '' : ` (ya existía, por ${r.by})`}${r.child ? ` · ${r.child.app_name} Nº ${r.child.number} registrado` : ''}`;
            toast(msg, 'ok');
            load(); onCountsChanged && onCountsChanged();
            const go = await confirmDlg(`${msg}. ¿Abrir la ficha?`, { ok: 'Abrir', cancel: 'Seguir aquí', title: `✔ ${b.label}` });
            if (go) { try { sessionStorage.setItem('openRec', JSON.stringify({ app: r.app, id: r.id })); } catch { /* nada */ } location.hash = '#/app/' + r.app; }
          } else if (b.action === 'print') {
            printRecord(rec);
          } else if (b.action === 'duplicate') {
            const pre = {};
            for (const f of meta.fields) {
              if (['password', 'signature', 'image'].includes(f.type)) continue;
              const i = inputs[f.key]; if (!i) continue;
              pre[f.key] = f.type === 'checkbox' ? i.checked : f.type === 'multiselect' ? [...i.selectedOptions].map((o) => o.value) : i.value;
            }
            m.close(); openRecord(null, pre);
          }
        } catch (e) { toastErr(e); } finally { btn.disabled = !allowed; }
      });
      return h('div.field.btn-cell', { class: 'w-' + (b.width || 'sm'), dataset: { key: 'btn:' + b.id, cond: b.condition ? '1' : '' } }, h('label', '\u00a0'), btn);
    }
    /** Campo condicional (show_if): p. ej. «¿Cuáles?» solo si Alergias = «Sí». Si el campo del que depende está oculto, también. */
    function shownByCond(f, depth = 0) {
      const c = f.options && f.options.show_if;
      if (!c || !c.field || !fieldsByKey[c.field] || depth > 5) return true;
      const sf = fieldsByKey[c.field];
      if (!shownByCond(sf, depth + 1)) return false;
      const i = inputs[c.field];
      const have = (sf.type === 'multiselect' && i ? [...i.selectedOptions].map((o) => o.value) : sf.type === 'checkbox' ? (i && i.checked ? ['sí'] : []) : [valueOf(c.field)])
        .map((x) => String(x).trim().toLowerCase()).filter(Boolean);
      const want = (c.values || []).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
      if (!want.length) return have.length > 0;
      return have.some((x) => want.includes(x) || (sf.type === 'checkbox' && want.some((w) => ['si', 'sí', '1'].includes(w))));
    }
    const condFields = meta.fields.filter((f) => f.options && f.options.show_if && fieldEls[f.key]);
    // «al guardar»: casillas de los botones de correo con esa opción (p. ej. «Enviar certificado de donación»)
    const onSaveChecks = P.email ? Object.values(buttonsById).filter((b) => b.action === 'email' && b.on_save).map((b) => {
      const cb = h('input', { type: 'checkbox' });
      const el = h('label.check.on-save', { title: `Al guardar, ${b.label.toLowerCase()}` }, cb, ` ${b.icon || '✉️'} ${b.label}`);
      return { b, cb, el };
    }) : [];
    function evalButtons() {
      for (const x of onSaveChecks) { x.el.hidden = !conditionOk(x.b); if (x.el.hidden) x.cb.checked = false; }
      for (const [bk, b] of Object.entries(buttonsById)) fieldEls[bk].hidden = !conditionOk(b);
      for (const f of condFields) fieldEls[f.key].hidden = !shownByCond(f);
    }
    // una rejilla por sección; en modo pestañas, una pestaña por sección con título
    const { groups, tabs: asTabs, labelSize, inputSize } = formGroups();
    const grids = groups.map(() => h('div.form-grid'));
    // los botones de acción van en su propia barra (no mezclados con los campos)
    const drawGrids = (gs) => gs.forEach((g, i) => clear(grids[i], g.keys.filter((k) => !k.startsWith('btn:')).map((k) => fieldEls[k])));
    drawGrids(groups);
    const btnKeys = groups.flatMap((g) => g.keys.filter((k) => k.startsWith('btn:') && fieldEls[k]));
    const actionBar = btnKeys.length ? h('div.rec-actions', { role: 'toolbar', 'aria-label': 'Acciones' }, btnKeys.map((k) => fieldEls[k])) : null;
    const hasFields = (g) => g.keys.some((k) => !k.startsWith('btn:'));
    // subapartado dentro de una sección (p. ej. el historial de Estancias en la ficha)
    const inlineChildren = new Set();
    function childBox(g) {
      const c = g && g.child && (meta.children || []).find((x) => x.key === g.child);
      if (!c) return null;
      inlineChildren.add(c.key);
      if (!rec) return h('div.inline-child.muted.small', `${c.icon || ''} ${c.name}: guarda primero para poder añadirlas.`);
      const box = h('div.inline-child');
      const wrap = h('div.inline-child-wrap', h('h4.inline-child-title', `${c.icon || ''} ${c.name}`, c.description ? h('span.muted.small', ` · ${c.description}`) : null), box);
      // al guardar o cerrar una línea, lo que viene de ella (estado, casa, fechas…) se ve al momento en la ficha
      const refresh = async () => {
        try {
          const fresh = await api(`/apps/${key}/records/${rec.id}`);
          for (const f of meta.fields) {
            if (!(f.options && f.options.readonly) || !inputs[f.key]) continue;
            rec.data[f.key] = fresh.data[f.key];
            try { inputs[f.key].value = fresh.data[f.key] ?? ''; } catch { /* campo sin valor editable */ }
          }
        } catch { /* se verá al reabrir */ }
      };
      renderApp(box, c.key, refresh, { parent: { id: rec.id, title: String(rec.data[meta.app.title_field] || `Nº ${rec.number}`), center_id: rec.center_id, data: rec.data } }).catch(toastErr);
      return wrap;
    }
    const titled = groups.map((g, i) => ({ g, i })).filter((x) => x.g.title);
    let showSection = () => {};
    let formBody;
    if (asTabs && titled.length >= 2) {
      const btns = titled.map(({ g, i }) => h('button', { type: 'button', hidden: hideSections.includes(g.title), onclick: () => showSection(i) }, g.title));
      const panes = titled.map(({ i }) => h('div.sec-pane.form-card', grids[i], childBox(groups[i])));
      showSection = (i) => titled.forEach((t, n) => { const on = t.i === i; btns[n].classList.toggle('active', on); panes[n].hidden = !on; });
      formBody = [groups[0].title || !hasFields(groups[0]) ? null : h('section.form-card', grids[0]), h('div.form-subtabs', btns), panes];
      const first = titled.find((t) => t.g.title === section) || titled.find((t) => !hideSections.includes(t.g.title)) || titled[0];
      showSection(first.i);
    } else {
      const many = groups.filter(hasFields).length > 1;
      formBody = groups.map((g, i) => (hasFields(g) ? h('section.form-card',
        g.title || many ? h('h3.form-card-title', g.title || 'Datos generales') : null, grids[i], childBox(g)) : g.child ? h('section.form-card', g.title ? h('h3.form-card-title', g.title) : null, childBox(g)) : null));
    }

    // ----- leer una factura (foto o PDF) en una app de gastos: proveedor, NIF, número, fecha e importes -----
    function invoiceBanner() {
      if (!meta.ocr || !editable || !docReader || !['invoice', 'supplier'].includes(docReader.kind)) return null;
      if (docReader.kind === 'supplier') {
        return h('div.ocr-banner', h('span.ocr-banner-ico', { 'aria-hidden': 'true' }, '🧾'),
          h('div.grow', h('b', '¿Tienes una factura suya?'), h('div.muted.small', 'Hazle una foto o sube el PDF: se rellenan el nombre, el NIF/CIF, el teléfono, el email y la dirección del proveedor.')),
          h('button.btn.primary', { type: 'button', onclick: () => readInvoice() }, '📷 Leer factura'));
      }
      return h('div.ocr-banner', h('span.ocr-banner-ico', { 'aria-hidden': 'true' }, '🧾'),
        h('div.grow', h('b', '¿Tienes la factura?'), h('div.muted.small', 'Hazle una foto o sube el PDF: se rellenan el proveedor, su NIF, el número, la fecha y los importes, y se adjunta la factura.')),
        h('button.btn.primary', { type: 'button', onclick: () => readInvoice() }, '📷 Leer factura'));
    }
    async function readInvoice() {
      const file = await captureDocument({ title: '🧾 Leer factura', shape: 'invoice', pdf: true });
      if (!file) return;
      const fd = new FormData(); fd.append('imagen', file);
      let res;
      try { res = await api(`/apps/${key}/ocr/factura`, { method: 'POST', form: fd, busy: 'Leyendo la factura…' }); } catch (e) { toastErr(e); return; }
      if (!res.found) { toast('No se han encontrado datos de factura en la imagen. Prueba con más luz, de frente y que se vea entera.', 'error'); return; }
      const inv = res.invoice; const map = res.map || {}; const prov = res.provider;
      const money = (n) => (n === null || n === undefined ? '' : Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
      const fmtD = (x) => (x ? x.split('-').reverse().join('/') : '');
      const rows = [];
      const add = (role, value, shown) => { const k = map[role]; const f = k && fieldsByKey[k]; if (f && inputs[k] && value !== '' && value !== null && value !== undefined && !rows.some((r) => r.f === f)) rows.push({ f, value: String(value), shown: shown ?? String(value) }); };
      const supplier = docReader.kind === 'supplier';
      const ct = inv.contacto || {};
      if (supplier) { add('nombre', inv.proveedor); add('nif', inv.nif); add('telefono', ct.telefono); add('email', ct.email); add('direccion', ct.direccion); }
      add('proveedor', prov ? prov.nombre : inv.proveedor);
      add('nif', inv.nif);
      add('numero', inv.numero);
      add('fecha', inv.fecha, fmtD(inv.fecha));
      add('base', inv.base, inv.base !== null ? money(inv.base) + ' €' : '');
      add('iva', inv.iva, inv.iva !== null ? `${money(inv.iva)} €${inv.tipo_iva !== null ? ` (${String(inv.tipo_iva).replace('.', ',')} %)` : ''}` : '');
      add('total', inv.total, inv.total !== null ? money(inv.total) + ' €' : '');
      if (prov && prov.categoria && map.categoria) { const cf = fieldsByKey[map.categoria]; const ok = cf && (cf.type !== 'select' || ((cf.options && cf.options.choices) || []).includes(prov.categoria)); if (ok) add('categoria', prov.categoria); }
      const conc = map.concepto && fieldsByKey[map.concepto];
      if (conc && (inv.numero || inv.proveedor)) add('concepto', `Factura ${inv.numero || ''}${(prov ? prov.nombre : inv.proveedor) ? ` · ${prov ? prov.nombre : inv.proveedor}` : ''}`.replace('Factura  ·', 'Factura ·'));
      const fileF = !supplier && map.archivo && fieldsByKey[map.archivo] && inputs[map.archivo] && inputs[map.archivo].addFile ? fieldsByKey[map.archivo] : null;
      const editors = [];
      const tbl = h('table.data.ocr-review', h('thead', h('tr', h('th.nosort', { style: { width: '36px' } }, h('span.sr-only', 'Usar')), h('th.nosort', 'Campo'), h('th.nosort', 'Leído de la factura'), h('th.nosort', supplier ? 'Ahora en la ficha' : 'Ahora en el gasto'))),
        h('tbody', rows.map((r) => {
          const cur = String(valueOf(r.f.key) || '');
          const same = cur !== '' && (['decimal', 'number', 'miles', 'importe'].includes(r.f.type) ? Number(cur) === Number(r.value) : cur.replace(/^[A-Z]{2}:/, '').toUpperCase() === r.value.toUpperCase());
          const cb = h('input', { type: 'checkbox', checked: !cur && !same, disabled: same, 'aria-label': `Usar ${r.f.label}` });
          const ed = ['text', 'textarea', 'phone', 'email'].includes(r.f.type) ? h('input.ocr-edit', { type: 'text', value: r.value, 'aria-label': r.f.label, oninput: () => { cb.checked = true; } })
            : ['decimal', 'number', 'miles', 'importe'].includes(r.f.type) ? h('input.ocr-edit.num', { type: 'text', inputmode: 'decimal', value: money(r.value), 'aria-label': r.f.label, oninput: () => { cb.checked = true; } })
              : h('span', r.shown);
          editors.push({ cb, ed, r });
          const curShown = r.f.type === 'date' ? fmtD(cur) : ['decimal', 'number', 'miles', 'importe'].includes(r.f.type) && cur !== '' ? money(cur) : cur.replace(/^[A-Z]{2}:/, '');
          return h('tr', { class: same ? 'same' : cur ? 'differs' : '' }, h('td', cb), h('td', r.f.label), h('td', ed),
            h('td', same ? h('span.ok', '✔ ya coincide') : cur ? h('span.warn', curShown, h('span.muted.small', ' (se cambiaría)')) : h('span.muted', '— vacío —')));
        })));
      const copy = await scanCopy(file, { kind: 'invoice', small: false, name: `factura-${inv.numero || 'sin-numero'}`,
        title: `Factura ${inv.numero || ''}${inv.proveedor ? ' - ' + inv.proveedor : ''}`.replace('Factura  -', 'Factura -').trim(), field: fileF || undefined });
      // proveedor nuevo: se da de alta solo al rellenar (se puede desmarcar)
      const newProvCb = !supplier && inv.nif && !prov ? h('input', { type: 'checkbox', checked: true, id: 'ocr-newprov' }) : null;
      const contactTxt = [ct.telefono, ct.email, ct.direccion].filter(Boolean).join(' · ');
      const provBox = supplier ? (prov ? h('div.ocr-prov.new', '⚠ Este proveedor ya está dado de alta: ', h('a', { href: `#/app/proveedores/${prov.id}` }, `${prov.nombre || inv.nif} (Nº ${prov.number})`), '.') : null)
        : inv.nif ? (prov
          ? h('div.ocr-prov.known', '🏭 Proveedor ', h('b', prov.nombre || inv.nif), ` (Nº ${prov.number}): ya está en Proveedores.`)
          : h('div.ocr-prov.new', h('label.check', newProvCb, h('span', '🏭 ', h('b', inv.proveedor || inv.nif), ' no está en Proveedores: ', h('b', 'darlo de alta'), ' al rellenar el gasto.')),
            contactTxt ? h('div.muted.small', 'Con estos datos de la factura: ', contactTxt) : null)) : null;
      const srcTxt = inv.qr ? `Datos del código QR ${inv.qr} de la factura (oficiales).` : res.source === 'pdf' ? 'Datos del texto del PDF.' : 'Datos leídos de la foto.';
      const mm = modal({
        title: supplier ? '🧾 Datos del proveedor leídos de su factura' : '🧾 Factura leída', size: 'lg',
        content: h('div.stack.ocr-result',
          h('div.ocr-checks', supplier ? (inv.nif ? h('div.ocr-ok', `✔ NIF/CIF ${inv.nif} válido${inv.qr ? ' (del código QR tributario)' : ''}.`) : h('div.ocr-bad', '⚠ No se ha encontrado el NIF/CIF del proveedor: revisa los datos con la factura delante.'))
            : inv.ok ? h('div.ocr-ok', `✔ ${inv.qr ? 'NIF, número, fecha e importe vienen del código QR tributario.' : 'NIF válido y base + IVA = total: la lectura es coherente.'}`)
            : h('div.ocr-bad', '⚠ Revisa los datos con la factura delante.'),
          (inv.warnings || []).filter((w) => !supplier || /NIF/.test(w)).map((w) => h('div.warn.small', '• ', w)), h('div.muted.small', 'ℹ ', srcTxt)),
          provBox,
          rows.length ? tbl : h('p.muted', 'No hay campos en este formulario donde poner lo leído.'),
          h('p.muted.small', 'Solo se rellenan las casillas marcadas. Nada se guarda hasta que pulses «Guardar».')),
        footer: [h('div.spacer'), h('button.btn', { onclick: () => mm.close() }, 'Cancelar'),
          h('button.btn.primary', { onclick: async () => {
            let n = 0;
            for (const { cb, ed, r } of editors) {
              if (!cb.checked) continue;
              let v = ed.tagName === 'INPUT' ? ed.value.trim() : r.value;
              if (['decimal', 'number', 'miles', 'importe'].includes(r.f.type) && ed.tagName === 'INPUT') v = v.replace(/\s|€/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
              const inp = inputs[r.f.key]; if (!v || !inp) continue;
              try { inp.value = v; } catch { continue; }
              const el = [...document.querySelectorAll(`[id="f-${r.f.key}"]`)].pop() || (inp.dispatchEvent ? inp : null);
              if (el) { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
              n++;
            }
            if (newProvCb && newProvCb.checked) { // alta automática del proveedor, con lo que se haya corregido en la revisión
              const edited = (role) => { const e = editors.find((x) => x.r.f.key === map[role]); return e && e.ed.tagName === 'INPUT' ? e.ed.value.trim() : null; };
              try {
                const pr = await api(`/apps/${key}/ocr/proveedor`, { method: 'POST', body: { nombre: edited('proveedor') || inv.proveedor, nif: edited('nif') || inv.nif,
                  telefono: ct.telefono, email: ct.email, direccion: ct.direccion, center_id: centerSelect.value || null } });
                toast(pr.status === 'created' ? `🏭 ${pr.nombre} dado de alta en Proveedores (Nº ${pr.number})` : `🏭 ${pr.nombre} ya estaba en Proveedores`, 'ok');
              } catch (e) { toastErr(e); }
            }
            mm.close();
            if (n) { toast(`${n} dato${n === 1 ? '' : 's'} rellenado${n === 1 ? '' : 's'} desde la factura`, 'ok'); announce(`${n} datos rellenados desde la factura`); }
            // la factura en PDF: se pregunta siempre (en Proveedores, solo si su ficha tiene dónde guardarla)
            if (!supplier || copy.target) { if (await copy.ask()) toast('📄 Factura en PDF añadida: se guarda al pulsar «Guardar»', 'ok'); }
          } }, '✔ Rellenar los marcados')],
      });
    }

    // ----- leer el permiso de circulación o la ficha técnica en una app de vehículos -----
    function vehicleBanner() {
      if (!meta.ocr || !editable || !docReader || docReader.kind !== 'vehicle') return null;
      return h('div.ocr-banner', h('span.ocr-banner-ico', { 'aria-hidden': 'true' }, '🚗'),
        h('div.grow', h('b', rec ? '¿Completar con la documentación?' : '¿Tienes la documentación del vehículo?'),
          h('div.muted.small', 'Haz una foto del permiso de circulación o de la ficha técnica (o sube el PDF): se rellenan matrícula, bastidor, marca, modelo, fechas, masas y datos técnicos. Con la póliza del seguro, la aseguradora, el nº de póliza, las fechas y el importe; con el informe de la ITV, la próxima ITV y los kilómetros.')),
        h('div.row.ocr-banner-btns', h('button.btn.primary', { type: 'button', onclick: () => readVehicle() }, '📷 Leer permiso / ficha'),
          h('button.btn', { type: 'button', onclick: () => readPolicy() }, '📄 Leer póliza del seguro'),
          h('button.btn', { type: 'button', onclick: () => readItv() }, '🔧 Leer informe de la ITV')));
    }
    // ----- copia en PDF de lo escaneado (DNI, pasaporte, tarjeta sanitaria, permiso, ficha técnica, factura) -----
    // Se guarda en un campo de archivos de la ficha o, si no tiene (Vehículos), en su subapartado de documentos.
    // Si la ficha aún no existe, la copia del subapartado se crea al pulsar «Crear».
    const pendingChildDocs = [];
    const COPY_RE = { id: /copia|document|identi|dni|pasaporte/i, health: /copia|document|sanit|tarjeta/i, vehicle: /permiso|ficha|document|archiv/i,
      policy: /seguro|p[oó]liza|document|archiv/i, itv: /itv|inspecci|document|archiv/i, invoice: /factura|adjunt|archiv|document/i };
    async function copyTarget(kind) {
      const own = meta.fields.filter((f) => f.type === 'file' && f.active !== 0 && inputs[f.key] && inputs[f.key].addFile && !(f.options && f.options.readonly));
      const f = own.find((x) => COPY_RE[kind].test(x.key + ' ' + x.label)) || own[0];
      if (f) return { field: f, label: `«${f.label}»` };
      for (const c of meta.children || []) {
        if (c.episodes || !/document|archiv/i.test(`${c.key} ${c.name}`)) continue; // solo un apartado de documentos (no «Autorizados»…)
        let cm; try { cm = await api(`/apps/${c.key}`); } catch { continue; }
        const cf = (cm.fields || []).find((x) => x.type === 'file' && x.active !== 0);
        if (cf) return { child: c, childMeta: cm, field: cf, label: `el apartado «${c.name}»` };
      }
      return null;
    }
    /**
     * Copia en PDF de lo escaneado: se prepara al leer (dónde iría) y, al pulsar «Rellenar», ask() PREGUNTA siempre
     * si se guarda en la ficha (con una miniatura de la foto). Devuelve 1 si queda guardada o pendiente de «Guardar».
     * field: un campo concreto (p. ej. el de la factura en Gastos); si no, el que corresponde al tipo de documento.
     */
    async function scanCopy(file, { kind, small, name, title, docType, field, extra = {} }) {
      const target = field ? { field, label: `«${field.label}»` } : await copyTarget(kind).catch(() => null);
      const fname = `${name.replace(/[^\p{L}\d.-]+/gu, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') || 'documento'}.pdf`;
      async function save() {
        const pdf = await documentPdf(file, { small, title });
        if (!target.child) { await inputs[target.field.key].addFile(pdf, fname); return 1; }
        // subapartado (p. ej. Documentos del vehículo): un registro nuevo con la copia
        const data = await new Promise((ok, ko) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = () => ko(fr.error); fr.readAsDataURL(pdf); });
        const cf = target.childMeta.fields;
        const tipoF = cf.find((x) => x.type === 'select' && /tipo/i.test(x.key));
        const tipo = tipoF && docType ? ((tipoF.options && tipoF.options.choices) || []).find((c) => c.toLowerCase() === docType.toLowerCase()) : null;
        const descF = target.childMeta.app && cf.find((x) => x.key === target.childMeta.app.title_field && x.type === 'text');
        const fechaF = cf.find((x) => x.type === 'date' && /^fecha$/i.test(x.key));
        const today = new Date(); const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
        const row = { [target.field.key]: [{ data, name: fname }], ...(tipo ? { [tipoF.key]: tipo } : {}), ...(descF ? { [descF.key]: title } : {}), ...(fechaF ? { [fechaF.key]: day } : {}) };
        for (const [k, v] of Object.entries(extra)) if (v && cf.some((x) => x.key === k)) row[k] = v; // p. ej. el vencimiento de la póliza
        const send = (parentId) => api(`/apps/${target.child.key}/records`, { method: 'POST', body: { parent_id: parentId, data: row } });
        if (rec) { await send(rec.id); toast(`📄 Copia en PDF guardada en «${target.child.name}»`, 'ok'); return 1; }
        pendingChildDocs.push({ send, label: target.child.name });
        toast(`📄 La copia en PDF se guardará en «${target.child.name}» al crear la ficha`, 'ok');
        return 1;
      }
      return {
        target,
        ask: () => new Promise((resolve) => {
          if (!target) { // sin sitio donde guardarla: se dice, sin preguntar
            toast('No se guarda copia en PDF: esta aplicación no tiene ningún campo de archivos (pide que se añada uno de tipo «Archivos»)', 'error');
            resolve(0); return;
          }
          const thumb = h('div.ocr-thumb.lg');
          if (file.type === 'application/pdf') thumb.append(h('span', { 'aria-hidden': 'true' }, '📕'), h('span.small', 'PDF'));
          else { const fr = new FileReader(); fr.onload = () => thumb.append(h('img', { src: fr.result, alt: 'Documento escaneado' })); fr.readAsDataURL(file); }
          let done = false;
          const end = async (yes) => {
            if (done) return; done = true; q.close();
            if (!yes) { resolve(0); return; }
            try { resolve(await save()); } catch (e) { toastErr(e); resolve(0); }
          };
          const q = modal({
            title: '📄 ¿Guardar el documento en PDF?', size: 'sm',
            content: h('div.ocr-copy', thumb, h('div.grow',
              h('p', '¿Quieres guardar ', h('b', title || 'el documento escaneado'), ' como PDF en ', target.child ? h('span', target.label, ' de la ficha') : h('span', 'la ficha, en ', target.label), '?'),
              h('p.muted.small', file.type === 'application/pdf' ? 'Se guarda el PDF tal cual lo has subido.' : 'La foto se guarda como una página PDF.',
                ' Si dices que no, ', file.type === 'application/pdf' ? 'el PDF' : 'la foto', ' no se guarda en ningún sitio.'))),
            footer: [h('div.spacer'), h('button.btn', { type: 'button', onclick: () => end(false) }, 'No, solo los datos'),
              h('button.btn.primary', { type: 'button', onclick: () => end(true) }, '📄 Sí, guardar en PDF')],
            onClose: () => { if (!done) { done = true; resolve(0); } },
          });
          setTimeout(() => { const b = q.el && q.el.querySelector('.modal-foot .btn.primary'); if (b) b.focus(); }, 50);
        }),
      };
    }

    async function readVehicle() {
      const file = await captureDocument({ title: '🚗 Permiso de circulación o ficha técnica', shape: 'vehicle', pdf: true });
      if (!file) return;
      const fd = new FormData(); fd.append('imagen', file);
      let res;
      try { res = await api(`/apps/${key}/ocr/vehiculo`, { method: 'POST', form: fd, busy: 'Leyendo el documento…' }); } catch (e) { toastErr(e); return; }
      if (!res.found) { toast('No se han encontrado datos del vehículo en la imagen. Prueba con más luz, de frente y que se vea entero.', 'error'); return; }
      const ve = res.vehicle; const map = res.map || {};
      const fmtD = (x) => (x ? x.split('-').reverse().join('/') : '');
      const num = (n) => (n === null || n === undefined ? '' : Number(n).toLocaleString('es-ES'));
      const rows = []; const notes = [];
      const add = (role, value, shown) => { const k = map[role]; const f = k && fieldsByKey[k]; if (f && inputs[k] && value !== '' && value !== null && value !== undefined && !rows.some((r) => r.f === f)) rows.push({ f, value: String(value), shown: shown ?? String(value) }); };
      const choice = (role, wanted) => { // en un desplegable, solo un valor que exista
        const f = map[role] && fieldsByKey[map[role]];
        if (!f) return null;
        if (f.type !== 'select') return wanted[0] || null;
        const ch = (f.options && f.options.choices) || [];
        return wanted.map((w) => ch.find((c) => c.toLowerCase() === String(w).toLowerCase())).find(Boolean) || null;
      };
      const lookupVal = (role, raw, listed) => { // en una lista maestra, solo un valor de la lista
        const f = map[role] && fieldsByKey[map[role]];
        if (!f || !raw) return null;
        if (f.type !== 'lookup') return raw;
        if (listed) return listed;
        notes.push(`${f.label} leído: «${raw}». No está en la lista maestra: elígelo a mano o pide que se añada.`);
        return null;
      };
      add('matricula', ve.matricula);
      add('bastidor', ve.bastidor);
      add('marca', lookupVal('marca', ve.marca, ve.marca_lista));
      add('modelo', lookupVal('modelo', ve.modelo, ve.modelo_lista), ve.modelo_lista && ve.modelo_lista.toLowerCase() !== String(ve.modelo).toLowerCase() ? `${ve.modelo_lista} (leído: ${ve.modelo})` : undefined);
      const tipo = ve.tipos && ve.tipos.length ? choice('tipo', ve.tipos) : null;
      if (tipo) add('tipo', tipo, `${tipo} (categoría ${ve.categoria})`);
      add('fecha_matriculacion', ve.fecha_matriculacion, fmtD(ve.fecha_matriculacion) + (ve.fecha_primera && ve.fecha_primera !== ve.fecha_matriculacion ? ` (1ª en ${fmtD(ve.fecha_primera)})` : ''));
      add('tara', ve.masa, ve.masa ? `${num(ve.masa)} kg (masa en servicio)` : '');
      add('pma', ve.mma, ve.mma ? `${num(ve.mma)} kg` : '');
      const comb = ve.combustible ? choice('combustible', [ve.combustible, ve.combustible === 'Gasóleo' ? 'Diésel' : ve.combustible]) : null;
      if (comb) add('combustible', comb);
      add('potencia', ve.potencia_kw, ve.potencia_kw ? `${num(ve.potencia_kw)} kW (${num(Math.round(ve.potencia_kw * 1.35962))} CV)` : '');
      add('cilindrada', ve.cilindrada, ve.cilindrada ? `${num(ve.cilindrada)} cm³` : '');
      add('plazas', ve.plazas);
      const ex = res.existing && (!rec || res.existing.id !== rec.id) ? res.existing : null;
      const editors = [];
      const tbl = h('table.data.ocr-review', h('thead', h('tr', h('th.nosort', { style: { width: '36px' } }, h('span.sr-only', 'Usar')), h('th.nosort', 'Campo'), h('th.nosort', 'Leído del documento'), h('th.nosort', 'Ahora en la ficha'))),
        h('tbody', rows.map((r) => {
          const cur = String(valueOf(r.f.key) || '');
          const norm = (x) => String(x).replace(/^[A-Z]{2}:/, '').toUpperCase().replace(/[\s-]/g, '');
          const same = cur !== '' && (['decimal', 'number', 'miles', 'importe'].includes(r.f.type) ? Number(cur) === Number(r.value) : norm(cur) === norm(r.value));
          const cb = h('input', { type: 'checkbox', checked: !cur && !same, disabled: same, 'aria-label': `Usar ${r.f.label}` });
          const ed = ['text', 'plate', 'vin'].includes(r.f.type) ? h('input.ocr-edit', { type: 'text', value: r.value, 'aria-label': r.f.label, oninput: () => { cb.checked = true; } })
            : ['decimal', 'number', 'miles', 'importe'].includes(r.f.type) ? h('input.ocr-edit.num', { type: 'text', inputmode: 'decimal', value: r.value, 'aria-label': r.f.label, oninput: () => { cb.checked = true; } })
              : h('span', r.shown);
          const hint = ['decimal', 'number', 'miles', 'importe'].includes(r.f.type) && r.shown !== r.value ? h('div.muted.small', r.shown) : null;
          editors.push({ cb, ed, r });
          const curShown = r.f.type === 'date' ? fmtD(cur) : cur.replace(/^[A-Z]{2}:/, '');
          return h('tr', { class: same ? 'same' : cur ? 'differs' : '' }, h('td', cb), h('td', r.f.label), h('td', ed, hint),
            h('td', same ? h('span.ok', '✔ ya coincide') : cur ? h('span.warn', curShown, h('span.muted.small', ' (se cambiaría)')) : h('span.muted', '— vacío —')));
        })));
      const what = ve.kind === 'permiso' ? 'Permiso de circulación' : ve.kind === 'ficha' ? 'Ficha técnica' : 'Documento del vehículo';
      const copy = await scanCopy(file, { kind: 'vehicle', small: false, name: `${what}-${V.plateInfo(ve.matricula).number || ve.bastidor || ''}`, title: `${what}${ve.matricula ? ' ' + V.plateText(ve.matricula) : ''}`, docType: ve.kind ? what : 'Otro' });
      const okTxt = ve.checks.bastidor === 'control' ? 'Matrícula válida y el dígito de control del bastidor cuadra.' : 'Matrícula válida y bastidor con la forma correcta (17 caracteres).';
      const mm = modal({
        title: `🚗 ${what} leído`, size: 'lg',
        content: h('div.stack.ocr-result',
          h('div.ocr-checks', ve.ok ? h('div.ocr-ok', '✔ ', okTxt) : h('div.ocr-bad', '⚠ Revisa los datos con el documento delante.'),
            (ve.warnings || []).map((w) => h('div.warn.small', '• ', w)),
            ve.checks.marca_por_bastidor ? h('div.muted.small', 'ℹ La marca se ha deducido del bastidor.') : null,
            h('div.muted.small', 'ℹ ', res.source === 'pdf' ? 'Datos del texto del PDF.' : 'Datos leídos de la foto.', ' No se leen los datos del titular.')),
          ex ? h('div.ocr-prov.new', '⚠ Ya hay un vehículo con ', ex.by === 'bastidor' ? 'ese bastidor' : 'esa matrícula', ': ', h('a', { href: `#/app/${key}/${ex.id}` }, `Nº ${ex.number}`), '.') : null,
          notes.map((n) => h('div.muted.small', '• ', n)),
          rows.length ? tbl : h('p.muted', 'No hay campos en este formulario donde poner lo leído.'),
          h('p.muted.small', 'Solo se rellenan las casillas marcadas. Nada se guarda hasta que pulses «Guardar».')),
        footer: [h('div.spacer'), h('button.btn', { onclick: () => mm.close() }, 'Cancelar'),
          h('button.btn.primary', { onclick: async () => {
            let n = 0;
            for (const { cb, ed, r } of editors) {
              if (!cb.checked) continue;
              let v = ed.tagName === 'INPUT' ? ed.value.trim() : r.value;
              if (['decimal', 'number', 'miles', 'importe'].includes(r.f.type) && ed.tagName === 'INPUT') v = v.replace(/\s|kg|kw|cm³/gi, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
              const inp = inputs[r.f.key]; if (!v || !inp) continue;
              try { inp.value = v; } catch { continue; }
              const el = [...document.querySelectorAll(`[id="f-${r.f.key}"]`)].pop() || (inp.dispatchEvent ? inp : null);
              if (el) { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
              n++;
            }
            mm.close();
            if (n) { toast(`${n} dato${n === 1 ? '' : 's'} rellenado${n === 1 ? '' : 's'} desde el documento`, 'ok'); announce(`${n} datos rellenados desde el documento`); }
            await copy.ask();
          } }, '✔ Rellenar los marcados')],
      });
    }

    // ----- leer la póliza del seguro (o su recibo) en una app de vehículos -----
    async function readPolicy() {
      const file = await captureDocument({ title: '📄 Leer póliza del seguro', shape: 'policy', pdf: true });
      if (!file) return;
      const fd = new FormData(); fd.append('imagen', file);
      let res;
      try { res = await api(`/apps/${key}/ocr/poliza`, { method: 'POST', form: fd, busy: 'Leyendo la póliza…' }); } catch (e) { toastErr(e); return; }
      if (!res.found) { toast('No se han encontrado los datos de una póliza de seguro. Prueba con la hoja de las condiciones particulares, con luz y de frente, o con el PDF.', 'error'); return; }
      const po = res.policy; const map = res.map || {};
      const fmtD = (x) => (x ? x.split('-').reverse().join('/') : '');
      const money = (n) => Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      const rows = []; const notes = [];
      const add = (role, value, shown) => { const k = map[role]; const f = k && fieldsByKey[k]; if (f && inputs[k] && value !== '' && value !== null && value !== undefined && !rows.some((r) => r.f === f)) rows.push({ f, value: String(value), shown: shown ?? String(value) }); };
      // aseguradora: en un desplegable, solo una de la lista
      const af = map.aseguradora && fieldsByKey[map.aseguradora];
      if (po.aseguradora && af) {
        const ch = af.type === 'select' ? ((af.options && af.options.choices) || []) : null;
        const hit = ch ? ch.find((c) => fold(c) === fold(po.aseguradora)) || ch.find((c) => fold(po.aseguradora).startsWith(fold(c)) && c.length > 2) : po.aseguradora;
        if (hit) add('aseguradora', hit); else notes.push(`Aseguradora leída: «${po.aseguradora}». No está en la lista de «${af.label}»: elígela a mano o pide que se añada.`);
      }
      add('poliza', po.poliza);
      add('prima', po.prima, po.prima ? `${money(po.prima)} €` : '');
      add('efecto', po.efecto, fmtD(po.efecto));
      add('vencimiento', po.vencimiento, fmtD(po.vencimiento));
      // lo leído que no tiene dónde ir: se dice (p. ej. una ficha sin campo de vencimiento del seguro, y entonces no hay aviso)
      const NAMES = { poliza: 'Nº de póliza', prima: 'Importe', efecto: 'Fecha de efecto', vencimiento: 'Vencimiento' };
      for (const [role, val, shown] of [['poliza', po.poliza], ['prima', po.prima, po.prima ? `${money(po.prima)} €` : ''], ['efecto', po.efecto, fmtD(po.efecto)], ['vencimiento', po.vencimiento, fmtD(po.vencimiento)]]) {
        if (val && !(map[role] && fieldsByKey[map[role]] && inputs[map[role]])) notes.push(`${NAMES[role]} leído: ${shown || val}. Esta ficha no tiene un campo para el ${NAMES[role].toLowerCase()} del seguro${role === 'vencimiento' ? ', así que no habrá aviso de vencimiento: pide que se añada (tipo Fecha, en la sección del seguro)' : ''}.`);
      }
      // la matrícula: se propone si la ficha no tiene; si tiene otra, se avisa (¿es la póliza de otro vehículo?)
      const curPlate = map.matricula ? String(valueOf(map.matricula) || '') : '';
      const normP = (x) => String(x).toUpperCase().replace(/^[A-Z]{2}:/, '').replace(/[^A-Z0-9]/g, '');
      const otherCar = po.matricula && curPlate && normP(curPlate) !== normP(po.matricula);
      if (po.matricula && !curPlate) add('matricula', po.matricula);
      const ex = res.vehicle && (!rec || res.vehicle.id !== rec.id) ? res.vehicle : null;
      const editors = [];
      const tbl = h('table.data.ocr-review', h('thead', h('tr', h('th.nosort', { style: { width: '36px' } }, h('span.sr-only', 'Usar')), h('th.nosort', 'Campo'), h('th.nosort', 'Leído de la póliza'), h('th.nosort', 'Ahora en la ficha'))),
        h('tbody', rows.map((r) => {
          const cur = String(valueOf(r.f.key) || '');
          const same = cur !== '' && (['decimal', 'number', 'miles', 'importe'].includes(r.f.type) ? Number(cur) === Number(r.value) : normP(cur) === normP(r.value));
          // la póliza nueva sustituye a la anterior: también se marca lo que cambia (salvo si es de otro vehículo)
          const cb = h('input', { type: 'checkbox', checked: !same && !otherCar, disabled: same, 'aria-label': `Usar ${r.f.label}` });
          const ed = ['text', 'plate', 'vin'].includes(r.f.type) ? h('input.ocr-edit', { type: 'text', value: r.value, 'aria-label': r.f.label, oninput: () => { cb.checked = true; } })
            : ['decimal', 'number', 'miles', 'importe'].includes(r.f.type) ? h('input.ocr-edit.num', { type: 'text', inputmode: 'decimal', value: money(r.value), 'aria-label': r.f.label, oninput: () => { cb.checked = true; } })
              : h('span', r.shown);
          editors.push({ cb, ed, r });
          const curShown = r.f.type === 'date' ? fmtD(cur) : ['decimal', 'number', 'miles', 'importe'].includes(r.f.type) && cur !== '' ? money(cur) + ' €' : cur;
          return h('tr', { class: same ? 'same' : cur ? 'differs' : '' }, h('td', cb), h('td', r.f.label), h('td', ed),
            h('td', same ? h('span.ok', '✔ ya coincide') : cur ? h('span.warn', curShown, h('span.muted.small', ' (se cambiaría)')) : h('span.muted', '— vacío —')));
        })));
      const aseg = po.aseguradora || 'Seguro';
      const copy = await scanCopy(file, { kind: 'policy', small: false, name: `poliza-${aseg}-${po.poliza || ''}`, docType: 'Seguro / póliza',
        title: `Póliza ${aseg}${po.poliza ? ' ' + po.poliza : ''}${po.matricula ? ' - ' + V.plateInfo(po.matricula).number : ''}`,
        // el vencimiento va al campo de la ficha (el del aviso del seguro); en el documento, solo si la ficha no lo tiene (sin avisos repetidos)
        extra: { fecha: po.efecto, ...(map.vencimiento && inputs[map.vencimiento] ? {} : { vencimiento: po.vencimiento }) } });
      const mm = modal({
        title: `📄 Póliza de seguro leída${po.aseguradora ? ` · ${po.aseguradora}` : ''}`, size: 'lg',
        content: h('div.stack.ocr-result',
          h('div.ocr-checks', po.ok ? h('div.ocr-ok', '✔ Aseguradora, nº de póliza y fechas encontrados.') : h('div.ocr-bad', '⚠ Revisa los datos con la póliza delante.'),
            (po.warnings || []).map((w) => h('div.warn.small', '• ', w)),
            po.modalidad ? h('div.muted.small', `ℹ Modalidad: ${po.modalidad}.`) : null,
            po.matricula ? h('div.muted.small', `ℹ Vehículo asegurado: ${V.plateText(po.matricula)}.`) : null,
            h('div.muted.small', 'ℹ ', res.source === 'pdf' ? 'Datos del texto del PDF.' : 'Datos leídos de la foto.', ' No se leen los datos del tomador ni del conductor.')),
          otherCar ? h('div.ocr-prov.new', `⚠ La póliza es del vehículo ${V.plateText(po.matricula)} y esta ficha es de ${V.plateText(curPlate)}. No se ha marcado nada: revísalo.`) : null,
          ex ? h('div.ocr-prov.new', '⚠ Esa matrícula es de otro vehículo: ', h('a', { href: `#/app/${key}/${ex.id}` }, `Nº ${ex.number}`), '.') : null,
          notes.map((n) => h('div.muted.small', '• ', n)),
          rows.length ? tbl : h('p.muted', 'No hay campos del seguro en este formulario donde poner lo leído.'),
          h('p.muted.small', 'Solo se rellenan las casillas marcadas. Nada se guarda hasta que pulses «Guardar».')),
        footer: [h('div.spacer'), h('button.btn', { onclick: () => mm.close() }, 'Cancelar'),
          h('button.btn.primary', { onclick: async () => {
            let n = 0;
            for (const { cb, ed, r } of editors) {
              if (!cb.checked) continue;
              let v = ed.tagName === 'INPUT' ? ed.value.trim() : r.value;
              if (['decimal', 'number', 'miles', 'importe'].includes(r.f.type) && ed.tagName === 'INPUT') v = v.replace(/\s|€/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
              const inp = inputs[r.f.key]; if (!v || !inp) continue;
              try { inp.value = v; } catch { continue; }
              const el = [...document.querySelectorAll(`[id="f-${r.f.key}"]`)].pop() || (inp.dispatchEvent ? inp : null);
              if (el) { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
              n++;
            }
            mm.close();
            if (n) { toast(`${n} dato${n === 1 ? '' : 's'} rellenado${n === 1 ? '' : 's'} desde la póliza`, 'ok'); announce(`${n} datos rellenados desde la póliza`); }
            await copy.ask();
          } }, '✔ Rellenar los marcados')],
      });
    }

    // ----- leer el informe de la ITV en una app de vehículos -----
    async function readItv() {
      const file = await captureDocument({ title: '🔧 Leer informe de la ITV', shape: 'itv', pdf: true });
      if (!file) return;
      const fd = new FormData(); fd.append('imagen', file);
      let res;
      try { res = await api(`/apps/${key}/ocr/itv`, { method: 'POST', form: fd, busy: 'Leyendo el informe…' }); } catch (e) { toastErr(e); return; }
      if (!res.found) { toast('No se han encontrado los datos de un informe de la ITV. Prueba con la hoja del resultado, con luz y de frente, o con el PDF.', 'error'); return; }
      const it = res.itv; const map = res.map || {};
      const fmtD = (x) => (x ? x.split('-').reverse().join('/') : '');
      const num = (n) => Number(n).toLocaleString('es-ES');
      const normP = (x) => String(x).toUpperCase().replace(/^[A-Z]{2}:/, '').replace(/[^A-Z0-9]/g, '');
      const rows = []; const notes = [];
      const add = (role, value, shown) => { const k = map[role]; const f = k && fieldsByKey[k]; if (f && inputs[k] && value !== '' && value !== null && value !== undefined && !rows.some((r) => r.f === f)) rows.push({ f, value: String(value), shown: shown ?? String(value) }); };
      add('proxima', it.proxima, fmtD(it.proxima));
      add('fecha', it.fecha, fmtD(it.fecha));
      if (it.resultado && map.resultado) {
        const f = fieldsByKey[map.resultado];
        const ch = f && f.type === 'select' ? ((f.options && f.options.choices) || []) : null;
        const v = ch ? ch.find((c) => c.toLowerCase() === it.resultado.toLowerCase()) || ch.find((c) => it.resultado.toLowerCase().startsWith(c.toLowerCase())) : it.resultado;
        if (v) add('resultado', v);
      }
      // kilómetros: solo si no bajan (un cuentakilómetros no va hacia atrás)
      const curKm = map.km ? Number(valueOf(map.km) || 0) : 0;
      if (it.km && curKm && it.km < curKm) notes.push(`Kilómetros leídos: ${num(it.km)}, menos que los de la ficha (${num(curKm)}): no se proponen.`);
      else add('km', it.km, it.km ? `${num(it.km)} km` : '');
      if (it.proxima && !(map.proxima && inputs[map.proxima])) notes.push(`Próxima ITV leída: ${fmtD(it.proxima)}. Esta ficha no tiene un campo para la próxima ITV, así que no habrá aviso: pide que se añada (tipo Fecha).`);
      const curPlate = map.matricula ? String(valueOf(map.matricula) || '') : '';
      const otherCar = it.matricula && curPlate && normP(curPlate) !== normP(it.matricula);
      if (it.matricula && !curPlate) add('matricula', it.matricula);
      const ex = res.vehicle && (!rec || res.vehicle.id !== rec.id) ? res.vehicle : null;
      const editors = [];
      const tbl = h('table.data.ocr-review', h('thead', h('tr', h('th.nosort', { style: { width: '36px' } }, h('span.sr-only', 'Usar')), h('th.nosort', 'Campo'), h('th.nosort', 'Leído del informe'), h('th.nosort', 'Ahora en la ficha'))),
        h('tbody', rows.map((r) => {
          const cur = String(valueOf(r.f.key) || '');
          const same = cur !== '' && (['decimal', 'number', 'miles', 'importe'].includes(r.f.type) ? Number(cur) === Number(r.value) : normP(cur) === normP(r.value));
          const cb = h('input', { type: 'checkbox', checked: !same && !otherCar, disabled: same, 'aria-label': `Usar ${r.f.label}` });
          const ed = ['text', 'plate', 'vin'].includes(r.f.type) ? h('input.ocr-edit', { type: 'text', value: r.value, 'aria-label': r.f.label, oninput: () => { cb.checked = true; } })
            : ['decimal', 'number', 'miles', 'importe'].includes(r.f.type) ? h('input.ocr-edit.num', { type: 'text', inputmode: 'numeric', value: r.value, 'aria-label': r.f.label, oninput: () => { cb.checked = true; } })
              : h('span', r.shown);
          editors.push({ cb, ed, r });
          const curShown = r.f.type === 'date' ? fmtD(cur) : ['decimal', 'number', 'miles', 'importe'].includes(r.f.type) && cur !== '' ? num(cur) : cur;
          return h('tr', { class: same ? 'same' : cur ? 'differs' : '' }, h('td', cb), h('td', r.f.label), h('td', ed),
            h('td', same ? h('span.ok', '✔ ya coincide') : cur ? h('span.warn', curShown, h('span.muted.small', ' (se cambiaría)')) : h('span.muted', '— vacío —')));
        })));
      const plate = V.plateInfo(it.matricula || curPlate).number;
      const copy = await scanCopy(file, { kind: 'itv', small: false, name: `ITV-${plate || ''}-${it.fecha || ''}`, docType: 'ITV',
        title: `ITV ${it.resultado ? it.resultado.toLowerCase() + ' ' : ''}${plate ? plate + ' ' : ''}${it.fecha ? 'del ' + fmtD(it.fecha) : ''}`.trim(),
        // la próxima ITV va a la ficha (la del aviso); en el documento, solo si la ficha no la tiene (sin avisos repetidos)
        extra: { fecha: it.fecha, ...(map.proxima && inputs[map.proxima] ? {} : { vencimiento: it.proxima }) } });
      const resBox = it.resultado ? (it.favorable ? h('div.ocr-ok', `✔ Resultado: ${it.resultado}${it.tipo ? ` (inspección ${it.tipo.toLowerCase()})` : ''}.`)
        : h('div.ocr-bad', `⚠ Resultado: ${it.resultado.toUpperCase()}.`)) : h('div.ocr-bad', '⚠ No se ha leído el resultado: revísalo con el informe delante.');
      const mm = modal({
        title: `🔧 Informe de la ITV leído${it.fecha ? ` · ${fmtD(it.fecha)}` : ''}`, size: 'lg',
        content: h('div.stack.ocr-result',
          h('div.ocr-checks', resBox,
            (it.warnings || []).map((w) => h('div.warn.small', '• ', w)),
            it.estacion ? h('div.muted.small', `ℹ ${it.estacion}.`) : null,
            it.matricula ? h('div.muted.small', `ℹ Vehículo inspeccionado: ${V.plateText(it.matricula)}.`) : null,
            h('div.muted.small', 'ℹ ', res.source === 'pdf' ? 'Datos del texto del PDF.' : 'Datos leídos de la foto.')),
          otherCar ? h('div.ocr-prov.new', `⚠ El informe es del vehículo ${V.plateText(it.matricula)} y esta ficha es de ${V.plateText(curPlate)}. No se ha marcado nada: revísalo.`) : null,
          ex ? h('div.ocr-prov.new', '⚠ Esa matrícula es de otro vehículo: ', h('a', { href: `#/app/${key}/${ex.id}` }, `Nº ${ex.number}`), '.') : null,
          notes.map((n) => h('div.muted.small', '• ', n)),
          rows.length ? tbl : h('p.muted', 'No hay campos de la ITV en este formulario donde poner lo leído.'),
          h('p.muted.small', 'Solo se rellenan las casillas marcadas. Nada se guarda hasta que pulses «Guardar».')),
        footer: [h('div.spacer'), h('button.btn', { onclick: () => mm.close() }, 'Cancelar'),
          h('button.btn.primary', { onclick: async () => {
            let n = 0;
            for (const { cb, ed, r } of editors) {
              if (!cb.checked) continue;
              let v = ed.tagName === 'INPUT' ? ed.value.trim() : r.value;
              if (['decimal', 'number', 'miles', 'importe'].includes(r.f.type) && ed.tagName === 'INPUT') v = v.replace(/[\s.]|km/gi, '');
              const inp = inputs[r.f.key]; if (!v || !inp) continue;
              try { inp.value = v; } catch { continue; }
              const el = [...document.querySelectorAll(`[id="f-${r.f.key}"]`)].pop() || (inp.dispatchEvent ? inp : null);
              if (el) { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
              n++;
            }
            mm.close();
            if (n) { toast(`${n} dato${n === 1 ? '' : 's'} rellenado${n === 1 ? '' : 's'} desde el informe de la ITV`, 'ok'); announce(`${n} datos rellenados desde el informe de la ITV`); }
            await copy.ask();
          } }, '✔ Rellenar los marcados')],
      });
    }

    // ----- leer una multa en los documentos de un vehículo: sus datos y, por la matrícula, a qué vehículo (y sede) va -----
    let saveCompany = null; // la multa es de un vehículo de otra empresa del usuario: se guarda en esa empresa
    let fineRead = false;
    const isFineTipo = () => !!(docReader && docReader.kind === 'fine' && docReader.map && docReader.map.tipo && String(valueOf(docReader.map.tipo) || '').toLowerCase() === 'multa');
    function fineBanner() {
      if (!meta.ocr || !editable || !docReader || docReader.kind !== 'fine') return null;
      if (rec && String((rec.data || {})[docReader.map.tipo] || '').toLowerCase() !== 'multa') return null;
      return h('div.ocr-banner', h('span.ocr-banner-ico', { 'aria-hidden': 'true' }, '🚨'),
        h('div.grow', h('b', rec ? '¿Completar con la multa?' : '¿Es una multa?'),
          h('div.muted.small', 'Haz una foto de la notificación de la multa o sube el PDF: se rellenan el expediente, el organismo, la fecha, el lugar, el hecho, el importe, los puntos y el plazo, y por la matrícula se guarda en su vehículo (y llega a su sede).',
            rec ? '' : ' Si eliges «Multa» y adjuntas el archivo, se lee sola.')),
        h('div.row.ocr-banner-btns', h('button.btn.primary', { type: 'button', onclick: () => readFine() }, '📷 Leer la multa')));
    }
    async function readFine(given = null) {
      const file = given || await captureDocument({ title: '🚨 Leer la multa', shape: 'fine', pdf: true });
      if (!file) return;
      const fd = new FormData(); fd.append('imagen', file);
      let res;
      try { res = await api(`/apps/${key}/ocr/multa`, { method: 'POST', form: fd, busy: 'Leyendo la multa…' }); } catch (e) { toastErr(e); return; }
      if (!res.found) { toast('No se han encontrado los datos de una multa. Prueba con la hoja de la notificación entera, con luz y de frente, o con el PDF.', 'error'); return; }
      fineRead = true;
      const fi = res.fine; const map = res.map || {};
      const fmtD = (x) => (x ? x.split('-').reverse().join('/') : '');
      const eur = (n) => `${Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
      // ¿a qué vehículo va? fijo si el documento ya es de uno (o se abre desde su ficha); si no, el de la matrícula
      const fixed = isChild && (rec || embedded) && parentRef ? parentRef : null;
      const vehicles = res.vehicles || [];
      let chosen = fixed ? vehicles.find((v) => v.id === fixed.id) || null : vehicles.find((v) => v.can_create) || null;
      const mismatch = !!(fixed && fi.matricula && !vehicles.some((v) => v.id === fixed.id));
      const desc = `Multa${fi.organismo ? ` ${fi.organismo}` : ''}${fi.hecho ? `: ${fi.hecho.replace(/[.…]+$/, '').slice(0, 90)}` : ''}${fi.importe ? ` (${eur(fi.importe)})` : ''}`;
      const rows = []; const editors = [];
      const add = (role, value, shown) => { const k = map[role]; const f = k && fieldsByKey[k]; if (f && inputs[k] && value !== '' && value !== null && value !== undefined && !rows.some((r) => r.f === f)) rows.push({ f, value: String(value), shown: shown ?? String(value) }); };
      add('descripcion', desc);
      add('fecha', fi.fecha, fmtD(fi.fecha));
      add('vencimiento', fi.plazo, `${fmtD(fi.plazo)} (20 días ${fi.plazo_desde === 'notificacion' ? 'desde la notificación' : 'desde hoy'})`);
      add('expediente', fi.expediente); add('organismo', fi.organismo); add('hora', fi.hora); add('lugar', fi.lugar);
      add('hecho', fi.hecho); add('precepto', fi.precepto);
      add('importe', fi.importe, fi.importe ? eur(fi.importe) : ''); add('importe_reducido', fi.importe_reducido, fi.importe_reducido ? eur(fi.importe_reducido) : '');
      add('puntos', fi.puntos, fi.puntos === 0 ? 'Sin pérdida de puntos' : fi.puntos);
      if (map.estado && !valueOf(map.estado)) add('estado', 'Pendiente');
      const tbl = h('table.data.ocr-review', h('thead', h('tr', h('th.nosort', { style: { width: '36px' } }, h('span.sr-only', 'Usar')), h('th.nosort', 'Campo'), h('th.nosort', 'Leído de la multa'), h('th.nosort', 'Ahora'))),
        h('tbody', rows.map((r) => {
          const cur = String(valueOf(r.f.key) || '');
          const same = cur !== '' && (['decimal', 'number', 'miles', 'importe'].includes(r.f.type) ? Number(cur) === Number(r.value) : cur.trim().toLowerCase() === r.value.trim().toLowerCase());
          const cb = h('input', { type: 'checkbox', checked: !same && !mismatch, disabled: same, 'aria-label': `Usar ${r.f.label}` });
          const ed = ['text', 'textarea'].includes(r.f.type) ? h('input.ocr-edit', { type: 'text', value: r.value, 'aria-label': r.f.label, oninput: () => { cb.checked = true; } })
            : ['decimal', 'number', 'miles', 'importe'].includes(r.f.type) ? h('input.ocr-edit.num', { type: 'text', inputmode: 'decimal', value: String(r.value).replace('.', ','), 'aria-label': r.f.label, oninput: () => { cb.checked = true; } })
              : h('span', r.shown);
          editors.push({ cb, ed, r });
          return h('tr', { class: same ? 'same' : cur ? 'differs' : '' }, h('td', cb), h('td', r.f.label), h('td', ed),
            h('td', same ? h('span.ok', '✔ ya coincide') : cur ? h('span.warn', r.f.type === 'date' ? fmtD(cur) : cur, h('span.muted.small', ' (se cambiaría)')) : h('span.muted', '— vacío —')));
        })));
      // el vehículo y su sede
      const vLabel = (v) => `${V.plateText(v.matricula)} · ${v.center_name || 'sin centro'}${v.company_id !== state.companyId ? ` (${v.company_name})` : ''}`;
      let vehBox;
      if (fixed) {
        vehBox = mismatch ? h('div.ocr-prov.new', `⚠ La multa es del vehículo ${V.plateText(fi.matricula)} y este documento es de ${fixed.title}. No se ha marcado nada: revísalo.`)
          : h('div.ocr-ok', `✔ Vehículo ${fixed.title}${chosen && chosen.center_name ? ` · ${chosen.center_name}` : ''}: el aviso llega a los usuarios de su centro.`);
      } else if (!vehicles.length) {
        vehBox = h('div.ocr-prov.new', fi.matricula ? `⚠ La matrícula ${V.plateText(fi.matricula)} no está en ${meta.parent_app.name.toLowerCase()}${(state.me.companies || []).length > 1 ? ' de ninguna de tus empresas' : ''}: elige el vehículo a mano.` : '⚠ No se ha leído la matrícula: elige el vehículo a mano.');
      } else if (vehicles.length === 1) {
        const v = vehicles[0];
        vehBox = v.can_create ? h('div.ocr-ok', `✔ Vehículo ${vLabel(v)}: la multa se guarda en su ficha y avisa a los usuarios de ese centro.`)
          : h('div.ocr-prov.new', `⚠ El vehículo ${vLabel(v)} es de un centro donde no puedes añadir documentos: avisa a su responsable.`);
      } else {
        vehBox = h('div.stack', h('div.small', 'Hay varios vehículos con esa matrícula. ¿En cuál se guarda?'),
          vehicles.map((v) => h('label.row', h('input', { type: 'radio', name: 'fine-veh', checked: chosen === v, disabled: !v.can_create, onchange: () => { chosen = v; } }), ` ${vLabel(v)}${v.can_create ? '' : ' (sin permiso)'}`)));
      }
      const then = chosen && chosen.center_then ? h('div.warn.small', `• El día de la multa el vehículo estaba en ${chosen.center_then.name}; ahora está en ${chosen.center_name || 'otro centro'}. Se guarda en el vehículo (centro actual): revisa quién conducía.`) : null;
      const mm = modal({
        title: `🚨 Multa leída${fi.expediente ? ` · ${fi.expediente}` : ''}`, size: 'lg',
        content: h('div.stack.ocr-result',
          h('div.ocr-checks', vehBox, then,
            fi.clase ? h('div.muted.small', `ℹ ${fi.clase}${fi.organismo ? ` · ${fi.organismo}` : ''}.`) : null,
            /identificaci/i.test(fi.clase || '') ? h('div.warn.small', '• Hay que identificar al conductor dentro del plazo (si no, la multa es mayor): apúntalo en «Conductor».') : null,
            (fi.warnings || []).map((w) => h('div.warn.small', '• ', w)),
            h('div.muted.small', 'ℹ ', res.source === 'pdf' ? 'Datos del texto del PDF.' : 'Datos leídos de la foto.')),
          rows.length ? tbl : h('p.muted', 'No hay campos de la multa en este formulario donde poner lo leído.'),
          h('p.muted.small', 'Solo se rellenan las casillas marcadas. Nada se guarda hasta que pulses «Guardar».')),
        footer: [h('div.spacer'), h('button.btn', { onclick: () => mm.close() }, 'Cancelar'),
          h('button.btn.primary', { onclick: async () => {
            const setVal = (k, v) => {
              const inp = inputs[k]; if (!inp) return false;
              try { inp.value = v; } catch { return false; }
              const el = [...document.querySelectorAll(`[id="f-${k}"]`)].pop() || (inp.dispatchEvent ? inp : null);
              if (el) { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
              return true;
            };
            // tipo «Multa» primero (enseña los campos de la multa)
            if (map.tipo && !isFineTipo()) {
              const tf = fieldsByKey[map.tipo]; const c = ((tf && tf.options && tf.options.choices) || []).find((x) => x.toLowerCase() === 'multa');
              if (c) setVal(map.tipo, c);
            }
            let n = 0;
            for (const { cb, ed, r } of editors) {
              if (!cb.checked) continue;
              let v = ed.tagName === 'INPUT' ? ed.value.trim() : r.value;
              if (['decimal', 'number', 'miles', 'importe'].includes(r.f.type) && ed.tagName === 'INPUT') v = v.replace(/[\s€]/g, '').replace(/\.(?=\d{3}\b)/g, '').replace(',', '.');
              if (v !== '' && setVal(r.f.key, v)) n++;
            }
            try { evalButtons(); } catch { /* sin campos condicionales */ }
            // el vehículo: el documento va a su ficha (y con ella a su centro); si es de otra empresa, se guarda allí
            if (!fixed && chosen && chosen.can_create && isChild) {
              parentRef = { id: chosen.id, title: chosen.matricula };
              saveCompany = chosen.company_id !== state.companyId ? chosen.company_id : null;
              const pin = parentBox && parentBox.querySelector('input');
              if (pin) { pin.value = chosen.matricula; pin.readOnly = true; }
              const help = parentBox && parentBox.querySelector('.help');
              if (help) help.textContent = `${chosen.center_name ? `Centro: ${chosen.center_name}` : 'Sin centro'}${saveCompany ? ` · Empresa: ${chosen.company_name}` : ''} (por la matrícula de la multa)`;
            }
            mm.close();
            if (n) { toast(`${n} dato${n === 1 ? '' : 's'} rellenado${n === 1 ? '' : 's'} desde la multa`, 'ok'); announce(`${n} datos rellenados desde la multa`); }
            // el archivo de la multa: si se ha leído desde el botón, se adjunta (el PDF tal cual; la foto, en PDF)
            if (!given && map.archivos && inputs[map.archivos] && inputs[map.archivos].addFile) {
              try {
                const pdf = file.type === 'application/pdf' ? file : await documentPdf(file, { small: false, title: desc });
                await inputs[map.archivos].addFile(pdf, `multa-${String(fi.expediente || fi.matricula || 'sin-numero').replace(/[^\w.-]+/g, '_')}.pdf`);
                toast('📄 La multa queda adjunta: se guarda al pulsar «Guardar»', 'ok');
              } catch (e) { toastErr(e); }
            }
          } }, '✔ Rellenar los marcados')],
      });
    }

    // ----- leer la tarjeta sanitaria (autonómica o europea): nº de tarjeta, código SNS, nº de la Seguridad Social -----
    async function readHealthCard() {
      const file = await captureDocument({ title: '💳 Leer tarjeta sanitaria', shape: 'health' });
      if (!file) return;
      const fd = new FormData(); fd.append('imagen', file);
      let res;
      try { res = await api(`/apps/${key}/ocr/tarjeta`, { method: 'POST', form: fd, busy: 'Leyendo la tarjeta…' }); } catch (e) { toastErr(e); return; }
      if (!res.found) { toast(res.msg, 'error'); return; }
      const c = res.card;
      const fmt = (x) => (x ? x.split('-').reverse().join('/') : '');
      const title = (x) => String(x || '').toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()).replace(/\b(De|Del|La|Las|Los|Y)\b/g, (w) => w.toLowerCase());
      const byRole = (role) => meta.fields.find((f) => healthRole(f) === role && inputs[f.key]);
      const byType = (re, types) => meta.fields.find((f) => types.includes(f.type) && re.test(f.key + ' ' + f.label) && inputs[f.key]);
      const rows = [];
      const add = (f, value, shown = value, hint = null) => { if (f && value && inputs[f.key] && !rows.some((r) => r.f === f)) rows.push({ f, value, shown, hint }); };
      const tarF = byRole('tarjeta'); const snsF = byRole('sns');
      if (tarF) add(tarF, c.cip || c.sns, null, c.cip && c.sns && !snsF ? `Código SNS: ${c.sns}` : !c.cip && c.sns ? 'Es el código SNS (la tarjeta no muestra otro número)' : c.de_barras ? 'Leído del código de barras' : null);
      if (snsF) add(snsF, c.sns);
      add(byRole('nss'), c.nss, c.nss, 'Dígito de control correcto');
      // nombre: si la ficha ya lo tiene, se comprueba que la tarjeta sea suya; si está vacía, se propone (solo con el orden seguro)
      const nomF = byType(/^nombre\b|^nombre /i, ['text']);
      const ap1F = byType(/apellido_?1|primer apellido/i, ['text']); const ap2F = byType(/apellido_?2|segundo apellido/i, ['text']);
      const apsF = ap1F ? null : byType(/apellidos/i, ['text']);
      const fichaName = [nomF, ap1F, ap2F, apsF].filter(Boolean).map((f) => valueOf(f.key)).filter(Boolean).join(' ');
      const words = (x) => String(x).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !['de', 'del', 'la', 'las', 'los', 'y'].includes(w));
      let nameBox = null;
      if (c.nombre_completo && fichaName) {
        const A = words(fichaName); const B = words(c.nombre_completo);
        const same = A.filter((w) => B.includes(w)).length >= Math.min(A.length, B.length, 2);
        nameBox = same ? h('div.ocr-prov.known', '✔ La tarjeta es de ', h('b', title(c.nombre_completo)), ', como la ficha.')
          : h('div.ocr-prov.new', '⚠ La tarjeta es de ', h('b', title(c.nombre_completo)), ' y la ficha es de ', h('b', fichaName), '. Comprueba que sea la tarjeta de esta persona.');
      } else if (c.nombre || c.apellidos) {
        add(nomF, title(c.nombre));
        const ap = title(c.apellidos).split(/\s+/).filter(Boolean);
        if (ap1F && ap.length === 2) { add(ap1F, ap[0]); add(ap2F, ap[1]); } else if (ap1F && ap.length === 1) add(ap1F, ap[0]); else if (apsF) add(apsF, ap.join(' '));
        if (ap1F && ap.length > 2) nameBox = h('div.muted.small', `• Apellidos en la tarjeta: «${title(c.apellidos)}». Escríbelos a mano (no se sabe dónde empieza el segundo).`);
      } else if (c.nombre_completo) {
        nameBox = h('div.muted.small', '• Nombre en la tarjeta: ', h('b', title(c.nombre_completo)), ' (no se rellena: la tarjeta no indica qué es nombre y qué apellidos).');
      }
      const birth = meta.fields.find((f) => f.type === 'date' && inputs[f.key] && (/nacim/i.test(f.key + f.label) || (f.options && f.options.show_age)));
      if (c.fecha_nacimiento && birth && valueOf(birth.key) && valueOf(birth.key) !== c.fecha_nacimiento) {
        nameBox = h('div', nameBox, h('div.ocr-prov.new', `⚠ En la tarjeta la fecha de nacimiento es ${fmt(c.fecha_nacimiento)} y en la ficha ${fmt(valueOf(birth.key))}.`));
      } else add(birth, c.fecha_nacimiento, fmt(c.fecha_nacimiento));
      add(byType(/(caduc|validez).*(tarjeta|sanit)|(tarjeta|sanit).*(caduc|validez)/i, ['date']), c.caducidad, fmt(c.caducidad));

      const editors = [];
      const tbl = h('table.data.ocr-review', h('thead', h('tr', h('th.nosort', { style: { width: '36px' } }, h('span.sr-only', 'Usar')), h('th.nosort', 'Campo'), h('th.nosort', 'Leído de la tarjeta'), h('th.nosort', 'Ahora en la ficha'))),
        h('tbody', rows.map((r) => {
          const cur = String(valueOf(r.f.key) || '');
          const norm = (x) => String(x).toUpperCase().replace(/[\s/.-]/g, '');
          const same = cur !== '' && norm(cur) === norm(r.value);
          const cb = h('input', { type: 'checkbox', checked: !cur && !same, disabled: same, 'aria-label': `Usar ${r.f.label}` });
          const ed = r.f.type === 'text' ? h('input.ocr-edit', { type: 'text', value: r.value, 'aria-label': r.f.label, oninput: () => { cb.checked = true; } }) : h('span', r.shown);
          editors.push({ cb, ed, r });
          return h('tr', { class: same ? 'same' : cur ? 'differs' : '' }, h('td', cb), h('td', r.f.label), h('td', ed, r.hint ? h('div.muted.small', r.hint) : null),
            h('td', same ? h('span.ok', '✔ ya coincide') : cur ? h('span.warn', r.f.type === 'date' ? fmt(cur) : cur, h('span.muted.small', ' (se cambiaría)')) : h('span.muted', '— vacío —')));
        })));
      const what = c.kind === 'tse' ? 'Tarjeta sanitaria europea' : `Tarjeta sanitaria${c.comunidad ? ` · ${c.comunidad}` : ''}`;
      const copy = await scanCopy(file, { kind: 'health', small: true, name: `tarjeta-sanitaria-${c.cip || c.sns || c.nss || ''}`, title: `${what}${c.nombre_completo ? ' - ' + title(c.nombre_completo) : ''}` });
      const okTxt = [c.checks.nss ? 'el nº de la Seguridad Social tiene el control correcto' : '', c.checks.cip || c.checks.sns ? 'el número coincide con el código de barras' : ''].filter(Boolean).join(' y ');
      const mm = modal({
        title: `💳 ${what}`, size: 'lg',
        content: h('div.stack.ocr-result',
          h('div.ocr-checks', c.ok ? h('div.ocr-ok', `✔ Lectura comprobada: ${okTxt}.`) : h('div.ocr-bad', '⚠ Revisa los números con la tarjeta delante.'),
            (c.warnings || []).map((w) => h('div.warn.small', '• ', w)),
            c.caducidad && !(c.warnings || []).some((w) => /caducada/.test(w)) ? h('div.muted.small', `ℹ Válida hasta ${fmt(c.caducidad)}.`) : null),
          nameBox,
          rows.length ? tbl : h('p.muted', 'No hay campos en este formulario donde poner lo leído.'),
          h('p.muted.small', 'Solo se rellenan las casillas marcadas. Nada se guarda hasta que pulses «Guardar».')),
        footer: [h('div.spacer'), h('button.btn', { onclick: () => mm.close() }, 'Cancelar'),
          h('button.btn.primary', { onclick: async () => {
            let n = 0;
            for (const { cb, ed, r } of editors) {
              if (!cb.checked) continue;
              const v = ed.tagName === 'INPUT' ? ed.value.trim() : r.value;
              const inp = inputs[r.f.key]; if (!v || !inp) continue;
              try { inp.value = v; } catch { continue; }
              const el = [...document.querySelectorAll(`[id="f-${r.f.key}"]`)].pop() || (inp.dispatchEvent ? inp : null);
              if (el) { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
              n++;
            }
            mm.close();
            if (n) { toast(`${n} dato${n === 1 ? '' : 's'} rellenado${n === 1 ? '' : 's'} desde la tarjeta`, 'ok'); announce(`${n} datos rellenados desde la tarjeta sanitaria`); }
            if (await copy.ask()) toast('📄 Copia en PDF añadida: se guarda al pulsar «Guardar»', 'ok');
          } }, '✔ Rellenar los marcados')],
      });
    }

    // ----- leer un DNI / NIE / pasaporte con la cámara y proponer los datos (se revisan antes de rellenar) -----
    async function readDocument(docField) {
      const file = await captureDocument({ title: `📷 Leer documento · ${docField.label}` });
      if (!file) return;
      const fd = new FormData(); fd.append('imagen', file);
      let res;
      try { res = await api(`/apps/${key}/ocr/documento`, { method: 'POST', form: fd, busy: 'Leyendo el documento…' }); } catch (e) { toastErr(e); return; }
      if (!res.found) { toast(res.msg, 'error'); return; }
      const d = res.doc;
      const fmt = (x) => (x ? x.split('-').reverse().join('/') : '');
      const byType = (re, types) => meta.fields.find((f) => f.active !== 0 && types.includes(f.type) && re.test(f.key + ' ' + f.label) && inputs[f.key]);
      const choice = (f, tests) => ((f.options && f.options.choices) || []).find((c) => tests.some((t) => t.test(String(c))));
      const rows = []; // { f, value, shown }
      const add = (f, value, shown = value) => { if (f && value && inputs[f.key] && !rows.some((r) => r.f === f)) rows.push({ f, value, shown }); };
      if (d.doc_value) add(docField, d.doc_value, `${{ dni: 'DNI', nie: 'NIE', pas: 'Pasaporte' }[d.kind] || ''} ${d.numero}${d.kind === 'pas' && V.COUNTRIES[d.issuer] ? ` (${V.COUNTRIES[d.issuer]})` : ''}`);
      add(byType(/^nombre\b|^nombre /i, ['text']), d.nombre);
      const ap1 = byType(/apellido_?1|primer apellido/i, ['text']), ap2 = byType(/apellido_?2|segundo apellido/i, ['text']);
      if (ap1) { add(ap1, d.apellido1); add(ap2, d.apellido2); } else add(byType(/apellidos/i, ['text']), d.apellidos);
      const birth = meta.fields.find((f) => f.type === 'date' && inputs[f.key] && (/nacim/i.test(f.key + f.label) || (f.options && f.options.show_age)));
      add(birth, d.fecha_nacimiento, fmt(d.fecha_nacimiento));
      const sexF = byType(/sexo|g[eé]nero/i, ['select']);
      if (sexF && d.sexo) { const c = choice(sexF, d.sexo === 'M' ? [/^hombre/i, /^masc/i, /^var[oó]n/i, /^h$/i] : [/^mujer/i, /^fem/i, /^m$/i]); add(sexF, c); }
      const natF = byType(/nacionalidad/i, ['select', 'text']);
      if (natF && d.nacionalidad && V.COUNTRIES[d.nacionalidad]) { const n = V.COUNTRIES[d.nacionalidad]; add(natF, natF.type === 'select' ? choice(natF, [new RegExp(`^${n}$`, 'i')]) : n); }
      add(byType(/caduc|validez/i, ['date']), d.caducidad, fmt(d.caducidad));
      if (d.dni_en_pasaporte) { const other = meta.fields.find((f) => f.type === 'docid' && f !== docField && inputs[f.key]); add(other, d.dni_en_pasaporte); }

      const KIND = { dni: 'DNI español', nie: 'NIE / TIE', pas: 'Pasaporte', otro: 'Documento' }[d.kind] || 'Documento';
      const checksOk = d.ok;
      const who = [d.nombre, d.apellidos].filter(Boolean).join(' ');
      const short = { dni: 'DNI', nie: 'NIE', pas: 'Pasaporte' }[d.kind] || 'Documento';
      const copy = await scanCopy(file, { kind: 'id', small: true, name: `${short}-${d.numero || ''}${d.format === 'frente' ? '-delante' : ''}`, title: `${short} ${d.numero || ''}${who ? ' - ' + who : ''}` });
      const editors = {};
      const tbl = h('table.data.ocr-review', h('thead', h('tr', h('th.nosort', { style: { width: '36px' } }, h('span.sr-only', 'Usar')), h('th.nosort', 'Campo'), h('th.nosort', 'Leído del documento'), h('th.nosort', 'Ahora en la ficha'))),
        h('tbody', rows.map((r) => {
          const cur = String(valueOf(r.f.key) || '');
          const same = cur && String(r.value).replace(/^[A-Z]{2}:/, '') === cur.replace(/^[A-Z]{2}:/, '');
          const cb = h('input', { type: 'checkbox', checked: !cur && !same, disabled: same, 'aria-label': `Usar ${r.f.label}` });
          const ed = ['text'].includes(r.f.type) ? h('input.ocr-edit', { type: 'text', value: r.value, 'aria-label': r.f.label, oninput: () => { cb.checked = true; } }) : h('span', r.shown);
          editors[r.f.key] = { cb, ed, r };
          const curShown = r.f.type === 'date' ? fmt(cur) : r.f.type === 'docid' ? cur.replace(/^[A-Z]{2}:/, '') : cur;
          return h('tr', { class: same ? 'same' : cur ? 'differs' : '' }, h('td', cb), h('td', r.f.label), h('td', ed),
            h('td', same ? h('span.ok', '✔ ya coincide') : cur ? h('span.warn', curShown, h('span.muted.small', ' (se cambiaría)')) : h('span.muted', '— vacío —')));
        })));
      const mm = modal({
        title: `🪪 ${KIND} leído`, size: 'lg',
        content: h('div.stack.ocr-result',
          h('div.ocr-checks', d.format === 'frente'
            ? h('div.ocr-bad', '⚠ Leído por la cara de delante: revisa los datos con el documento delante.', d.checks && d.checks.letra ? ' La letra del número sí cuadra.' : '')
            : checksOk ? h('div.ocr-ok', '✔ Los dígitos de control del documento cuadran: la lectura es fiable.')
              : h('div.ocr-bad', '⚠ Algún control no cuadra: revisa los datos con el documento delante.'),
          (d.warnings || []).map((w) => h('div.warn.small', '• ', w)),
          d.note ? h('div.muted.small', 'ℹ ', d.note) : null),
          rows.length ? tbl : h('p.muted', 'No hay campos en este formulario donde poner lo leído.'),
          h('p.muted.small', 'Solo se rellenan las casillas marcadas. Los datos no se guardan hasta que pulses «Guardar» en la ficha.')),
        footer: [h('div.spacer'), h('button.btn', { onclick: () => mm.close() }, 'Cancelar'),
          h('button.btn.primary', { onclick: async () => {
            let n = 0;
            for (const { cb, ed, r } of Object.values(editors)) {
              if (!cb.checked) continue;
              const v = ed.tagName === 'INPUT' ? ed.value.trim() : r.value; const inp = inputs[r.f.key];
              if (!v || !inp) continue;
              try { inp.value = v; } catch { continue; }
              const el = [...document.querySelectorAll(`[id="f-${r.f.key}"]`)].pop() || (inp.dispatchEvent ? inp : null);
              if (el) { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
              n++;
            }
            mm.close();
            if (n) { toast(`${n} dato${n === 1 ? '' : 's'} rellenado${n === 1 ? '' : 's'} desde el documento`, 'ok'); announce(`${n} datos rellenados desde el documento`); }
            if (await copy.ask()) toast('📄 Copia en PDF añadida: se guarda al pulsar «Guardar»', 'ok');
          } }, '✔ Rellenar los marcados')],
      });
    }

    function buildField(f) {
      // valor por defecto de los nuevos: {hoy}, {ahora}, {usuario} o un texto fijo (p. ej. «En curso»)
      const defVal = () => { const d = f.options && f.options.default; if (!d) return f.type === 'checkbox' ? false : '';
        const now = new Date(); const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        if (d === '{hoy}') return f.type === 'datetime' ? `${day}T${now.toTimeString().slice(0, 5)}` : day;
        if (d === '{ahora}') return f.type === 'date' ? day : f.type === 'datetime' ? `${day}T${now.toTimeString().slice(0, 5)}` : now.toTimeString().slice(0, 5);
        if (d === '{usuario}') return f.type === 'user' ? String(state.me.id) : state.me.name;
        return d; };
      let v = rec ? rec.data[f.key] : f.options && f.options.readonly ? '' : (f.key in prefill ? prefill[f.key] : defVal());
      // línea nueva dentro de una ficha (p. ej. una estancia): su campo «Centro» empieza con el centro de la ficha
      if (!rec && embedded && f.type === 'center' && !v && opts.parent.center_id) v = String(opts.parent.center_id);
      let input; let extra = null;
      const dis = !editable || !!(f.options && f.options.readonly); // «se rellena solo» (p. ej. desde la estancia)
      switch (f.type) {
        case 'textarea': input = h('textarea', { value: v || '', disabled: dis }); break;
        case 'number': input = h('input', { type: 'number', step: '1', value: v ?? '', disabled: dis }); break;
        case 'decimal': input = h('input', { type: 'number', step: 'any', value: v ?? '', disabled: dis }); break;
        case 'miles': case 'importe': input = numInput(f, v, dis); extra = f.type === 'importe' && !/€/.test(f.label) ? h('span.num-unit', '€') : null; break;
        case 'date': {
          input = h('input', { type: 'date', value: v || '', disabled: dis });
          if (f.options && f.options.show_age) { // edad calculada (no se guarda: siempre al día)
            const ageEl = h('span.chip', { 'aria-live': 'polite' });
            const upd = () => { const a = ageOf(input.value); ageEl.textContent = a === null ? '' : `${a} años`; ageEl.hidden = a === null; };
            input.addEventListener('input', upd); input.addEventListener('change', upd); upd();
            extra = ageEl;
          }
          break;
        }
        case 'datetime': input = h('input', { type: 'datetime-local', value: v || '', 'data-ini': v || '', disabled: dis }); break; // (sin hora, el navegador lo vaciaría: data-ini)
        case 'email': input = h('input', { type: 'email', value: v || '', disabled: dis }); break;

        case 'url': input = h('input', { type: 'url', value: v || '', placeholder: 'https://', disabled: dis });
          extra = v ? h('a.btn.icon', { href: v, target: '_blank', rel: 'noopener', title: 'Abrir' }, '↗') : null; break;
        case 'color': input = h('input', { type: 'color', value: v || '#4f46e5', disabled: dis }); break;
        case 'image': {
          // lista de imágenes: guardadas { id, name } o nuevas { data, name } (se suben al guardar)
          const multiple = !!f.options.multiple;
          let list = Array.isArray(v) ? v.map((x) => ({ ...x })) : [];
          input = { tagName: 'IMAGES', changed: false, get value() { return list.map((x) => (x.id ? { id: x.id } : { data: x.data, name: x.name, w: x.w, h: x.h })); } };
          const urlOf = (x) => (x.id ? `/api/apps/${key}/records/${rec.id}/files/${x.id}` : x.data);
          const thumbs = h('div.img-thumbs');
          const add = async (files) => {
            for (const file of files) {
              if (!multiple && list.length) list = [];
              if (list.length >= (multiple ? 20 : 1)) { toast('Máximo de imágenes alcanzado', 'error'); break; }
              try { list.push(await prepareImage(file)); input.changed = true; } catch (e) { toastErr(e); }
            }
            draw();
          };
          const pick = (camera) => {
            const inp = h('input', { type: 'file', accept: 'image/*', multiple: multiple && !camera, capture: camera ? 'environment' : undefined, hidden: true,
              onchange: () => { add([...inp.files]); inp.remove(); } });
            document.body.append(inp); inp.click();
          };
          const takePhoto = async () => {
            if (canUseWebcam()) { const file = await webcamPhoto(); if (file) add([file]); } else pick(true); // móvil/tableta: cámara del dispositivo
          };
          const draw = () => {
            thumbs.classList.toggle('empty', !list.length);
            clear(thumbs, list.length ? list.map((x, i) => pressable(h('div.img-thumb', { class: (x.id ? '' : 'new') + ((x.mime || (x.data || '').slice(5, 14)) === 'image/png' ? ' fit' : ''), title: x.name || '', onclick: () => imageViewer(Object.assign(list.map(urlOf), { names: list.map((y, n) => y.name || `${f.label} ${n + 1}`) }), i) },
              h('img', { src: urlOf(x), alt: x.name || '', loading: 'lazy' }),
              !dis ? h('button.x', { type: 'button', title: 'Quitar', 'aria-label': `Quitar imagen ${i + 1}`, onclick: (e) => { e.stopPropagation(); list.splice(i, 1); input.changed = true; draw(); announce('Imagen quitada'); } }, '✕') : null),
              { label: `Ver imagen ${i + 1} de ${list.length}${x.name ? ': ' + x.name : ''}` }))
              : 'Sin imágenes');
          };
          draw();
          inputs[f.key] = input;
          const hgt = f.height || 1;
          return h('div.field', { class: 'w-' + ({ half: 'md', third: 'sm' }[f.width] || f.width || 'md') + (hgt > 1 ? ' tall' : ''), dataset: { key: f.key }, style: hgt > 1 ? { gridRow: `span ${hgt}` } : {} },
            h('label', f.label, f.required ? h('span.req', '*') : null),
            h('div.img-field', thumbs, !dis ? h('div.img-actions',
              h('button.btn.sm', { type: 'button', onclick: takePhoto }, '📷 Hacer foto'),
              h('button.btn.sm', { type: 'button', onclick: () => pick(false) }, multiple ? '🖼 Subir imágenes' : '🖼 Subir imagen')) : null),
            f.help ? h('div.help', f.help) : null);
        }
        case 'signature': {
          // valor: { img, at } o ''. Se edita con la ventana de firma.
          let val = v && v.img ? v : null;
          input = { tagName: 'SIGNATURE', get value() { return val ? val.img : ''; }, changed: false };
          const box = h('div.sig-field');
          const meta2 = h('div.sig-meta');
          const draw = () => {
            clear(box, val ? h('img', { src: val.img, alt: val.at ? `Firmado el ${fmtDateTime(val.at)}` : 'Firmado (pendiente de guardar)' }) : h('span.muted', 'Sin firmar'));
            clear(meta2, val && val.at ? h('span', `Firmado el ${fmtDateTime(val.at)}`) : null,
              !dis ? h('button.btn.sm.sig-btn', { type: 'button', onclick: async () => {
                const img = await signaturePad(f.label);
                if (img) { val = { img }; input.changed = true; draw(); meta2.querySelector('.sig-btn').focus(); announce(`${f.label}: firmado. Recuerda guardar.`); }
              } }, val ? '✍ Volver a firmar' : '✍ Firmar') : null,
              !dis && val ? h('button.btn.sm.ghost', { type: 'button', 'aria-label': `Borrar ${f.label}`, onclick: () => { val = null; input.changed = true; draw(); meta2.querySelector('.sig-btn').focus(); announce(`${f.label}: firma borrada`); } }, 'Borrar') : null);
          };
          draw();
          extra = null;
          inputs[f.key] = input;
          const lbl = h('label', f.label, f.required ? h('span.req', '*') : null);
          return h('div.field', { class: 'w-' + ({ half: 'md', third: 'sm' }[f.width] || f.width || 'md'), dataset: { key: f.key } }, lbl, box, meta2, f.help ? h('div.help', f.help) : null);
        }
        case 'qr': {
          // código QR del registro: lo genera el servidor; aquí se ve, se abre, se imprime y se puede cambiar
          let regen = false;
          input = { tagName: 'QR', get value() { return regen ? { regenerate: true } : undefined; }, changed: false };
          inputs[f.key] = input;
          const box = h('div.qr-field');
          const draw = async () => {
            if (!rec) { clear(box, h('span.muted', f.options.protect ? 'Se genera al guardar, con su código de 6 cifras' : 'Se genera al guardar')); return; }
            try {
              const q = await api(`/apps/${key}/records/${rec.id}/qr/${f.key}`);
              if (q.disabled) { // anulado en Seguridad › Enlaces activos: sin página pública
                clear(box, h('div.stack', { style: { gap: '6px' } },
                  h('span.chip.danger', '⛔ Anulado: el QR impreso no abre nada'),
                  q.disabled_at ? h('span.muted.small', `desde el ${fmtDateTime(q.disabled_at)}`) : null,
                  !dis ? h('button.btn.sm', { type: 'button', onclick: async () => {
                    if (!(await confirmDlg('¿Activar el código QR con un código nuevo? Habrá que imprimir el QR nuevo (el antiguo sigue sin funcionar). Se aplica al guardar.', { title: '🔄 Activar código QR', ok: 'Activar al guardar' }))) return;
                    regen = true; input.changed = true; clear(box, h('span.muted', 'Se generará un QR nuevo al guardar'));
                  } }, '🔄 Activar con un código nuevo') : null));
                return;
              }
              clear(box, h('img.qr-img', { src: `/api/apps/${key}/records/${rec.id}/qr/${f.key}?img=1&t=${encodeURIComponent(q.pin || '')}${regen ? '&r=1' : ''}`, alt: `Código QR de ${meta.app.name} Nº ${rec.number}`, width: 120, height: 120 }),
                h('div.stack', { style: { gap: '6px' } },
                  q.pin ? h('div', h('span.muted.small', 'Código: '), h('strong.qr-pin', q.pin)) : h('span.muted.small', 'Sin código (se ve con solo escanearlo)'),
                  h('a.small', { href: q.url, target: '_blank', rel: 'noopener' }, 'Abrir lo que ve el cliente ↗'),
                  q.inputs && q.inputs.length ? h('span.muted.small', `📲 Al escanearlo pueden enviar: ${q.inputs.join(', ')} (lo confirma quien edita la ficha)`) : null,
                  h('div.row', { style: { gap: '6px' } },
                    h('button.btn.sm', { type: 'button', onclick: () => copy(q.url) }, '📋 Copiar enlace'),
                    h('button.btn.sm', { type: 'button', title: 'Pegatina para el vehículo (85 × 55 mm) con el QR y la próxima revisión', onclick: () => printSticker(f).catch(toastErr) }, '🖨 Pegatina'),
                    !dis ? h('button.btn.sm.ghost', { type: 'button', onclick: async () => {
                      if (!(await confirmDlg('¿Cambiar el código QR? El que tiene impreso el cliente dejará de funcionar. Se aplica al guardar.', { title: '🔄 Nuevo código QR', ok: 'Cambiar al guardar' }))) return;
                      regen = true; input.changed = true; clear(box, h('span.muted', 'Se generará un QR nuevo al guardar'));
                    } }, '🔄 Nuevo código') : null)));
            } catch (e) { clear(box, h('span.muted', e.message)); }
          };
          draw();
          return h('div.field', { class: 'w-' + ({ half: 'md', third: 'sm' }[f.width] || f.width || 'md'), dataset: { key: f.key } }, h('label', f.label), box, f.help ? h('div.help', f.help) : null);
        }
        case 'ip': input = ipMask(h('input', { type: 'text', value: v || '', disabled: dis })); break;

        case 'checkbox': input = h('input', { type: 'checkbox', checked: !!v, disabled: dis }); break;
        case 'select': input = h('select', { disabled: dis }, h('option', { value: '' }, '—'), (f.options.choices || []).map((c) => h('option', { value: c, selected: c === v }, c)),
          v && !(f.options.choices || []).includes(v) ? h('option', { value: v, selected: true }, v) : null); break;
        case 'multiselect': {
          // varias opciones: etiquetas que se marcan con un clic (por debajo, la lista múltiple de siempre)
          input = h('select', { multiple: true, disabled: dis, hidden: true, tabIndex: -1, 'aria-hidden': 'true' }, (f.options.choices || []).map((c) => h('option', { value: c, selected: Array.isArray(v) && v.includes(c) }, c)),
            ...(Array.isArray(v) ? v.filter((x) => !(f.options.choices || []).includes(x)).map((x) => h('option', { value: x, selected: true }, x)) : []));
          const pills = h('div.pills', { role: 'group', 'aria-label': f.label });
          const sync = () => clear(pills, [...input.options].map((o) => h('label.pill', { class: o.selected ? 'on' : '' },
            h('input', { type: 'checkbox', checked: o.selected, disabled: dis, onchange: (e) => { o.selected = e.target.checked; e.target.parentElement.classList.toggle('on', o.selected); input.dispatchEvent(new Event('change')); } }), o.value)));
          input._sync = sync; sync();
          extra = pills;
          break;
        }
        case 'user': input = h('select', { disabled: dis }, h('option', { value: '' }, '—'), meta.users.map((u) => h('option', { value: u.id, selected: Number(v) === u.id }, u.name))); break;
        case 'center': { // otro centro (p. ej. el de trabajo); se puede elegir cualquiera de la empresa del tipo indicado
          const kind = f.options.kind;
          const list = (meta.company_centers || []).filter((c) => !kind || c.kind === kind || c.kind === 'ambos' || Number(v) === c.id);
          input = h('select', { disabled: dis }, h('option', { value: '' }, '—'), list.map((c) => h('option', { value: c.id, selected: Number(v) === c.id }, `${c.code ? c.code + ' · ' : ''}${c.name}`)));
          break;
        }
        case 'lookup': { // lista maestra; si depende de otro campo (modelo → marca), solo sus valores
          if (!((meta.lookups || {})[f.options.list])) {
            // lista larga (municipios, vademécum): se escribe y se eligen las coincidencias que da el servidor
            const dl = h('datalist', { id: `dl-${f.key}-${Math.random().toString(36).slice(2, 7)}` });
            input = h('input', { type: 'text', value: v || '', disabled: dis, autocomplete: 'off', list: dl.id, placeholder: 'Escribe para buscar…' });
            extra = dl;
            input.addEventListener('input', debounce(async () => {
              const q = input.value.trim();
              if (q.length < 2) return;
              const parent = lookupParent(f);
              try { const vals = await api(`/apps/${key}/lookup/${f.key}?q=${encodeURIComponent(q)}${parent !== null ? `&parent=${encodeURIComponent(parent)}` : ''}`); clear(dl, vals.map((x) => h('option', { value: x }))); } catch { /* sin sugerencias */ }
            }, 250));
            lookupSelects.push({ f, input, large: true });
            break;
          }
          input = h('select', { disabled: dis });
          input.dataset.current = v || '';
          lookupSelects.push({ f, input });
          break;
        }
        case 'file': {
          // documentos: guardados { id, name, mime, size } o nuevos { data, name } (se suben al guardar)
          let list = Array.isArray(v) ? v.map((x) => ({ ...x })) : [];
          input = { tagName: 'FILES', changed: false, get value() { return list.map((x) => (x.id ? { id: x.id } : { data: x.data, name: x.name })); },
            async addFile(file, name) { // p. ej. la factura leída con la cámara
              const data = await new Promise((ok, ko) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = () => ko(fr.error); fr.readAsDataURL(file); });
              list.push({ data, name: name || file.name, size: file.size, mime: file.type }); input.changed = true; draw();
            } };
          const box = h('div.file-list');
          const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
          const icon = (x) => (/pdf/.test(x.mime || x.name) ? '📕' : /image/.test(x.mime || '') ? '🖼' : /sheet|excel|xls|ods|csv/.test(x.mime || x.name) ? '📗' : /word|doc|odt/.test(x.mime || x.name) ? '📘' : '📄');
          const urlOf = (x) => `/api/apps/${key}/records/${rec.id}/files/${x.id}`;
          const draw = () => clear(box, list.length ? list.map((x, i) => h('div.file-row', { class: x.id ? '' : 'new' },
            h('span.file-ico', { 'aria-hidden': 'true' }, icon(x)),
            x.id ? h('a.file-name', { href: urlOf(x), target: '_blank', rel: 'noopener', title: 'Abrir' }, x.name) : h('span.file-name', x.name),
            h('span.muted.small', `${x.size ? kb(x.size) : ''}${x.id ? '' : ' · pendiente de guardar'}`),
            x.id ? h('a.btn.sm.ghost', { href: urlOf(x) + '?download=1', title: 'Descargar', 'aria-label': `Descargar ${x.name}` }, '⬇') : null,
            !dis ? h('button.btn.sm.ghost', { type: 'button', title: 'Quitar', 'aria-label': `Quitar ${x.name}`, onclick: () => { list.splice(i, 1); input.changed = true; draw(); } }, '✕') : null))
            : h('div.muted.small', 'Sin documentos'));
          const pick = h('input', { type: 'file', multiple: true, hidden: true, accept: '.pdf,image/*,.doc,.docx,.xls,.xlsx,.odt,.ods,.txt,.csv', onchange: async () => {
            for (const file of [...pick.files]) {
              if (file.size > 15 * 1024 * 1024) { toast(`«${file.name}» supera 15 MB`, 'error'); continue; }
              const data = await new Promise((ok, ko) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = () => ko(fr.error); fr.readAsDataURL(file); });
              list.push({ data, name: file.name, size: file.size, mime: file.type }); input.changed = true;
            }
            const picked = [...pick.files];
            pick.value = ''; draw();
            // documentos de vehículos: al adjuntar una multa (tipo «Multa»), se lee sola
            const fineFile = picked.find((x) => /pdf|image/.test(x.type));
            if (fineFile && meta.ocr && !fineRead && docReader && docReader.kind === 'fine' && docReader.map.archivos === f.key && isFineTipo()) readFine(fineFile);
          } });
          // arrastrar y soltar
          const zone = h('div.file-field', box, !dis ? h('div.file-actions', h('button.btn.sm', { type: 'button', onclick: () => pick.click() }, '📎 Añadir documentos'),
            h('span.muted.small', 'o arrástralos aquí · PDF, imagen, Word, Excel · máx. 15 MB'), pick) : null);
          if (!dis) {
            zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('drag'); });
            zone.addEventListener('dragleave', () => zone.classList.remove('drag'));
            zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('drag'); const dt = new DataTransfer(); [...e.dataTransfer.files].forEach((x) => dt.items.add(x)); pick.files = dt.files; pick.dispatchEvent(new Event('change')); });
          }
          draw();
          inputs[f.key] = input;
          return h('div.field', { class: 'w-' + ({ half: 'md', third: 'sm' }[f.width] || f.width || 'md'), dataset: { key: f.key } },
            h('label', f.label, f.required ? h('span.req', '*') : null), zone, f.help ? h('div.help', f.help) : null);
        }
        case 'group': input = h('select', { disabled: dis }); input.dataset.current = v || ''; groupSelects.push(input); break;
        case 'phone': case 'iban': { // teléfono (país, móvil o fijo con su provincia) y cuenta (banco): comprobados al escribir
          const isPhone = f.type === 'phone';
          const info = isPhone ? V.phoneInfo(v) : V.ibanInfo(v);
          let touched = false;
          const sid = 'vs-' + f.key;
          const badge = h('span.v-badge', { 'aria-hidden': 'true' });
          const txt = h('input', { id: 'f-' + f.key, type: isPhone ? 'tel' : 'text', value: v ? info.display : '', disabled: dis, autocomplete: 'off', spellcheck: 'false', 'aria-describedby': sid,
            inputmode: isPhone ? 'tel' : null, placeholder: isPhone ? '612 345 678 · +33 6 12 34 56 78' : 'ES91 2100 0418 4502 0005 1332',
            oninput: () => { touched = true; check(); },
            onblur: () => { const r = validate(); if (r && r.ok && touched) { txt.value = (isPhone ? V.phoneInfo(r.value) : V.ibanInfo(r.value)).display; check(); } } });
          const status = h('div.vstatus', { id: sid, role: 'status', 'aria-live': 'polite' });
          const validate = () => { const raw = txt.value.trim(); return raw ? (isPhone ? V.checkPhone(raw) : V.checkIban(raw)) : null; };
          function setBadge(r) {
            clear(badge); badge.className = 'v-badge';
            if (!r) return;
            if (!isPhone && r.bank) { badge.classList.add('bank'); badge.style.setProperty('--bk', r.bank.color); badge.title = r.bank.name; badge.append(r.bank.abbr); return; }
            if (r.country) { badge.title = V.COUNTRIES[r.country] || r.country; badge.append(h('img.flag', { src: `/vendor/flags/${r.country.toLowerCase()}.svg`, alt: '' })); }
          }
          function okText(r) {
            if (!isPhone) return r.bank ? `${r.bank.name} · cuenta válida` : `Cuenta válida (${V.COUNTRIES[r.country] || r.country})`;
            if (r.country !== 'ES') return `${V.COUNTRIES[r.country] || r.country} (+${r.dial})`;
            return r.kind === 'fijo' ? `Fijo · ${r.province}${r.region !== r.province ? ` (${r.region})` : ''}` : `${r.label} · España`;
          }
          function check() {
            const r = validate();
            txt.classList.remove('invalid', 'valid');
            if (!r) { clear(status); setBadge(null); return null; }
            setBadge(r.ok ? r : (r.country ? { country: r.country } : null));
            if (r.ok) { txt.classList.add('valid'); clear(status, h('span.ok', isPhone ? (r.kind === 'fijo' ? '☎ ' : r.kind === 'movil' ? '📱 ' : '✔ ') : '✔ ', okText(r))); }
            else if (!touched && v) clear(status, h('span.warn', '⚠ Valor antiguo sin comprobar: ', r.msg, '. Se comprobará si lo cambias.'));
            else {
              txt.classList.add('invalid');
              clear(status, h('span.bad', '✖ ', r.msg), r.hint && !dis ? h('button.btn.sm.ghost', { type: 'button', onmousedown: (e) => e.preventDefault(),
                onclick: () => { txt.value = r.hint.replace(/(.{4})/g, '$1 ').trim(); touched = true; check(); txt.focus(); } }, `Usar ${r.hint.replace(/(.{4})/g, '$1 ').trim()}`) : null);
            }
            return r;
          }
          input = { tagName: 'VALIDATED', get value() { if (!touched) return v || ''; const r = validate(); return r && r.ok ? r.value : txt.value.trim(); },
            set value(x) { txt.value = x || ''; touched = true; const r = validate(); if (r && r.ok) txt.value = (isPhone ? V.phoneInfo(r.value) : V.ibanInfo(r.value)).display; check(); } };
          check();
          inputs[f.key] = input;
          const callBtn = isPhone && v && info.ok ? h('a.btn.icon', { href: 'tel:' + v, title: 'Llamar', 'aria-label': `Llamar al ${info.display}` }, '📞') : null;
          return h('div.field', { class: 'w-' + ({ half: 'md', third: 'sm' }[f.width] || f.width || 'md'), dataset: { key: f.key } },
            h('label', { for: 'f-' + f.key }, f.label, f.required ? h('span.req', '*') : null),
            h('div.v-field', badge, txt, callBtn), status, f.help ? h('div.help', f.help) : null);
        }
        case 'vin': { // bastidor: comprobado al escribir (17 caracteres sin I, O ni Q; fabricante por sus tres primeros)
          let touched = false;
          const sid = 'vs-' + f.key;
          const status = h('div.vstatus', { id: sid, role: 'status', 'aria-live': 'polite' });
          const txt = h('input.mono', { id: 'f-' + f.key, type: 'text', value: v || '', disabled: dis, autocomplete: 'off', spellcheck: 'false', maxlength: 24, 'aria-describedby': sid,
            placeholder: 'VF1RFB00X56123456', style: { textTransform: 'uppercase' },
            oninput: () => { touched = true; check(); },
            onblur: () => { const r = V.checkVin(txt.value); if (r.ok && touched) { txt.value = r.value; check(); } } });
          function check() {
            const raw = txt.value.trim();
            txt.classList.remove('invalid', 'valid');
            if (!raw) { clear(status); return; }
            const r = V.checkVin(raw);
            if (r.ok && !r.old) {
              txt.classList.add('valid');
              clear(status, h('span.ok', '✔ Bastidor válido', r.maker ? ` · ${r.maker}` : '', r.checked ? ' · dígito de control correcto' : ''));
            } else if (r.ok) clear(status, h('span.warn', '⚠ ', r.msg));
            else if (!touched && v) clear(status, h('span.warn', '⚠ Valor antiguo sin comprobar: ', r.msg, '. Se comprobará si lo cambias.'));
            else {
              txt.classList.add('invalid');
              clear(status, h('span.bad', '✖ ', r.msg), r.hint && !dis ? h('button.btn.sm.ghost', { type: 'button', onmousedown: (e) => e.preventDefault(), onclick: () => { txt.value = r.hint; touched = true; check(); txt.focus(); } }, `Usar ${r.hint}`) : null);
            }
          }
          input = { tagName: 'VALIDATED', get value() { return touched ? txt.value.trim() : (v || ''); }, set value(x) { txt.value = x || ''; touched = true; check(); } };
          check();
          inputs[f.key] = input;
          return h('div.field', { class: 'w-' + ({ half: 'md', third: 'sm' }[f.width] || f.width || 'md'), dataset: { key: f.key } },
            h('label', { for: 'f-' + f.key }, f.label, f.required ? h('span.req', '*') : null), txt, status, f.help ? h('div.help', f.help) : null);
        }
        case 'docid': case 'plate': { // DNI / NIE / pasaporte o matrícula: comprobados al escribir, con la bandera del país
          const isDoc = f.type === 'docid';
          const allowed = (f.options.allowed && f.options.allowed.length) ? f.options.allowed : ['dni', 'nie', 'pas'];
          const info = isDoc ? V.docInfo(v) : V.plateInfo(v);
          let country = info.country || 'ES';
          let kind = isDoc && info.kind === 'pas' ? 'pas' : isDoc && !allowed.some((k) => k !== 'pas') ? 'pas' : 'auto';
          let chosen = !isDoc && !!v && country !== 'ES'; // matrícula: país elegido a mano (si no, se adivina por el formato)
          let touched = false;
          const sid = 'vs-' + f.key;
          const flag = h('img.flag', { alt: '', width: 24, height: 18, 'aria-hidden': 'true' });
          const txt = h('input', { id: 'f-' + f.key, type: 'text', value: info.number || '', disabled: dis, autocomplete: 'off', spellcheck: 'false', 'aria-describedby': sid,
            placeholder: isDoc ? (allowed.includes('dni') ? '12345678Z' : allowed.includes('cif') ? 'B12345674' : '') : '1234 BCD',
            oninput: () => { touched = true; check(); },
            onblur: () => { const r = validate(); if (r && r.ok && touched) { txt.value = String(r.value).replace(/^[A-Z]{2}:/, ''); check(); } } }); // al salir, en su formato
          const ctry = (sel) => Object.entries(V.COUNTRIES).map(([c, n]) => h('option', { value: c, selected: c === sel }, n));
          const countrySel = h('select.v-country', { disabled: dis, 'aria-label': isDoc ? 'País del pasaporte' : 'País de la matrícula', onchange: () => { country = countrySel.value; chosen = true; touched = true; check(); } }, ctry(country));
          const nonPas = allowed.filter((k) => k !== 'pas').map((k) => V.KINDS[k]).join(' / ');
          const kindSel = isDoc && allowed.includes('pas') && nonPas ? h('select.v-kind', { disabled: dis, 'aria-label': 'Tipo de documento', onchange: () => { kind = kindSel.value; touched = true; sync(); check(); } },
            h('option', { value: 'auto', selected: kind === 'auto' }, nonPas), h('option', { value: 'pas', selected: kind === 'pas' }, 'Pasaporte')) : null;
          const status = h('div.vstatus', { id: sid, role: 'status', 'aria-live': 'polite' });
          const sync = () => { countrySel.hidden = isDoc && kind !== 'pas'; };
          const composed = () => { const raw = txt.value.trim(); if (!raw) return ''; return (isDoc ? kind === 'pas' : chosen) ? `${country}:${raw}` : raw; };
          function setFlag(c) { flag.hidden = !c; if (c) { flag.src = `/vendor/flags/${c.toLowerCase()}.svg`; flag.title = V.COUNTRIES[c] || c; } }
          const validate = () => { const raw = composed(); return raw ? (isDoc ? V.checkDoc(raw, { allowed }) : V.checkPlate(raw)) : null; };
          function check() {
            const raw = composed();
            txt.classList.remove('invalid', 'valid');
            if (!raw) { clear(status); setFlag(isDoc && kind !== 'pas' ? '' : country); return null; }
            const r = isDoc ? V.checkDoc(raw, { allowed }) : V.checkPlate(raw);
            setFlag(r.country || (isDoc && kind !== 'pas' ? '' : country));
            if (!isDoc && !chosen) countrySel.value = r.ok ? r.country : 'ES'; // país adivinado a la vista (sin fijarlo)
            if (r.ok) {
              txt.classList.add('valid');
              const alt = !isDoc && r.guessed && !dis ? (r.alt || []).slice(0, 3).map((c) => h('button.btn.sm.ghost', { type: 'button', onmousedown: (e) => e.preventDefault(),
                onclick: () => { country = c; countrySel.value = c; chosen = true; touched = true; check(); } }, `Es de ${V.COUNTRIES[c]}`)) : [];
              clear(status, h('span.ok', '✔ ', isDoc ? `${V.KINDS[r.kind]} válido${r.kind === 'pas' ? ` (${V.COUNTRIES[r.country]})` : ''}` : `Matrícula ${r.country === 'ES' ? 'española' : `de ${V.COUNTRIES[r.country]}`} válida${r.guessed ? ' (país detectado por el formato)' : ''}`), ...alt);
            } else if (!touched && v) {
              clear(status, h('span.warn', '⚠ Valor antiguo sin comprobar: ', r.msg, '. Se comprobará si lo cambias.'));
            } else {
              txt.classList.add('invalid');
              clear(status, h('span.bad', '✖ ', r.msg), r.hint && !dis ? h('button.btn.sm.ghost', { type: 'button', onmousedown: (e) => e.preventDefault(), onclick: () => { txt.value = r.hint; touched = true; check(); txt.focus(); } }, `Usar ${r.hint}`) : null);
            }
            return r;
          }
          input = { tagName: 'VALIDATED', get value() { return touched ? composed() : (v || ''); },
            set value(x) { const i2 = isDoc ? V.docInfo(x) : V.plateInfo(x); txt.value = i2.number || ''; if (i2.country) { country = i2.country; countrySel.value = country; if (!isDoc) chosen = country !== 'ES'; } if (isDoc && i2.kind === 'pas') { kind = 'pas'; if (kindSel) kindSel.value = 'pas'; sync(); } touched = true; check(); } };
          sync(); check();
          inputs[f.key] = input;
          const ocrBtn = isDoc && meta.ocr && !dis && !['clientes', 'proveedores'].includes(meta.app.key) && !(docReader && docReader.map && docReader.map.nif === f.key) ? h('button.btn.sm.ghost.ocr-btn', { type: 'button', title: 'Leer el DNI, NIE o pasaporte con la cámara y rellenar los datos', 'aria-label': `Leer ${f.label} con la cámara`, onclick: () => readDocument(f) }, '📷 Leer') : null;
          const lbl = h('label', { for: 'f-' + f.key }, f.label, f.required ? h('span.req', '*') : null);
          return h('div.field', { class: 'w-' + ({ half: 'md', third: 'sm' }[f.width] || f.width || 'md'), dataset: { key: f.key } },
            ocrBtn ? h('div.lbl-row', lbl, ocrBtn) : lbl,
            h('div.v-field', flag, txt, kindSel, countrySel), status, f.help ? h('div.help', f.help) : null);
        }
        case 'link': { // registro de otra aplicación: se guarda solo la referencia y se muestran sus datos (sin copiarlos)
          const la = (meta.link_apps || {})[f.key];
          let cur = v ? ((rec && rec.links && rec.links[f.key]) || { id: Number(v), title: `#${v}`, show: [] }) : null;
          input = { tagName: 'LINK', get value() { return cur ? cur.id : ''; }, set value(x) { if (!x) { cur = null; draw(); } else if (/^\d+$/.test(String(x))) choose(Number(x), false); } };
          const box = h('div.link-field');
          // buscador propio (no un datalist: el navegador oculta las sugerencias que no contienen lo escrito, y el DNI no está en el título)
          const sugg = h('div.sugg', { role: 'listbox', hidden: true, id: 'sg-link-' + f.key, 'aria-label': la ? `Resultados en ${la.name}` : 'Resultados' });
          let items = []; let active = -1; let seq = 0;
          const closeS = () => { sugg.hidden = true; active = -1; pin.removeAttribute('aria-activedescendant'); pin.setAttribute('aria-expanded', 'false'); };
          const docOf = (x) => (la.doc_fields || []).map((k) => x.data[k]).filter((d) => d && typeof d !== 'object').map((d) => { const i = V.docInfo(d); return i.number ? `${V.KINDS[i.kind] || 'Doc.'} ${i.number}` : String(d); });
          const drawS = () => {
            clear(sugg, items.length ? items.map((x, i) => h('div.sugg-item', { role: 'option', id: `sg-link-${f.key}-${i}`, class: i === active ? 'on' : '', 'aria-selected': String(i === active),
              onmousedown: (e) => { e.preventDefault(); closeS(); choose(x.id); } },
            h('strong', `${String(x.data[la.title_field] || '')} ${(la.extra_fields || []).map((k) => x.data[k]).filter((v) => v != null && v !== '' && typeof v !== 'object').join(' ')}`.trim() || `Nº ${x.number}`),
            h('span.muted.small', [...docOf(x), `Nº ${x.number}`, x.center_code || x.center_name || ''].filter(Boolean).join(' · '))))
              : h('div.muted.small', { style: { padding: '7px 10px' } }, 'Sin resultados'));
            sugg.hidden = false; pin.setAttribute('aria-expanded', 'true');
            if (active >= 0) pin.setAttribute('aria-activedescendant', `sg-link-${f.key}-${active}`); else pin.removeAttribute('aria-activedescendant');
          };
          const pin = h('input', { id: 'f-' + f.key, type: 'search', autocomplete: 'off', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': sugg.id,
            disabled: dis || !la || !la.can_view,
            placeholder: !la ? 'Aplicación enlazada no disponible' : la.can_view ? `Busca en ${la.name}: nombre, Nº o ${(la.doc_fields || []).length ? 'DNI / NIE / pasaporte' : 'código'}…` : `Sin acceso a ${la.name}`,
            'aria-label': `${f.label}: buscar en ${la ? la.name : ''}`,
            oninput: debounce(async () => {
              let q = pin.value.trim();
              if (q.length < 2) { items = []; closeS(); return; }
              // parece un documento (tiene cifras): sin puntos, guiones, espacios ni prefijo de país, como se guarda en el índice
              if (/\d/.test(q) && !/\s\D{3,}/.test(q)) q = q.replace(/^[A-Z]{2}:/i, '').replace(/[^0-9A-Za-z]/g, '');
              const my = ++seq;
              try {
                const res = await api(`/apps/${la.key}/records?q=${encodeURIComponent(q)}&size=15`);
                if (my !== seq) return;
                items = res.rows; active = items.length ? 0 : -1; drawS();
              } catch { items = []; closeS(); }
            }, 250),
            onkeydown: (e) => {
              if (sugg.hidden || !items.length) return;
              if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % items.length; drawS(); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); active = (active - 1 + items.length) % items.length; drawS(); }
              else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); const x = items[active]; closeS(); choose(x.id); }
              else if (e.key === 'Escape') { e.stopPropagation(); closeS(); }
            },
            onblur: () => setTimeout(closeS, 150) });
          async function choose(id, recover = true) {
            try {
              cur = await api(`/apps/${key}/link/${f.key}/${id}`); pin.value = ''; draw(); announce(`${f.label}: ${cur.title}`);
              // vuelve a ingresar: se recuperan sus datos (solo en los campos aún vacíos; lo escrito no se pisa)
              if (recover && cur.fill && !dis) {
                let n = 0;
                for (const [k, v] of Object.entries(cur.fill)) {
                  const inp = inputs[k]; const ff = fieldsByKey[k];
                  if (!inp || !ff || inp.disabled || String(valueOf(k) || '') !== '') continue;
                  if (ff.type === 'multiselect' && inp.options) { const vs = new Set([].concat(v).map(String)); [...inp.options].forEach((o) => { o.selected = vs.has(o.value); }); } else inp.value = Array.isArray(v) ? v.join(', ') : v;
                  if (inp.dispatchEvent) { inp.dispatchEvent(new Event('change', { bubbles: true })); inp.dispatchEvent(new Event('input', { bubbles: true })); }
                  n++;
                }
                if (n) toast(`Datos recuperados de ${la ? la.name : 'la ficha'} Nº ${cur.number}: ${n} campo${n === 1 ? '' : 's'}`, 'ok');
              }
            } catch (e) { toastErr(e); }
          }
          function draw() {
            clear(box,
              cur ? h('div.link-card', { class: cur.deleted ? 'deleted' : '' },
                h('div.link-head', h('div.link-title', h('span', { 'aria-hidden': 'true' }, (la && la.icon) || '🔗'), ' ',
                  h('strong', cur.title), h('span.muted.small', ` · ${cur.app_name || (la && la.name) || ''} Nº ${cur.number ?? ''}`),
                  cur.deleted ? h('span.chip.warn', 'En la papelera') : null),
                  cur.can_view && cur.app_key ? h('a.btn.sm.ghost', { href: `#/app/${cur.app_key}/${cur.id}`, target: '_blank', rel: 'noopener', title: 'Abrir la ficha en otra pestaña', 'aria-label': `Abrir ${cur.title} en otra pestaña` }, '↗ Abrir') : null,
                  !dis ? h('button.btn.sm.ghost', { type: 'button', title: 'Quitar', 'aria-label': `Quitar ${cur.title}`, onclick: () => { cur = null; draw(); } }, '✕') : null),
                cur.show && cur.show.length ? h('dl.link-show', cur.show.map((x) => [h('dt', x.label), h('dd', x.value === '' || x.value == null ? '—' : String(x.value))])) : null,
                // trazabilidad: sus estancias (cuántas veces ha ingresado, dónde y cómo salió)
                cur.history ? h('div.link-history',
                  h('div.small', h('strong', `${cur.history.label}: ${cur.history.total}`), cur.history.total > cur.history.rows.length ? h('span.muted', ` (se ven las ${cur.history.rows.length} últimas)`) : null),
                  cur.history.rows.length ? h('div.table-wrap', h('table.tbl.small', h('thead', h('tr', cur.history.columns.map((c) => h('th', c)))),
                    h('tbody', cur.history.rows.map((r) => h('tr', r.map((v) => h('td', v || '—'))))))) : h('div.muted.small', 'Sin ingresos anteriores')) : null,
                cur.can_view === false ? h('div.muted.small', 'No tienes acceso a ese registro') : null)
                : null,
              !cur && !dis ? h('div', { style: { position: 'relative' } }, pin, sugg) : null,
              !cur && dis ? h('div.muted', '—') : null);
          }
          // aviso si ya existe: al escribir el DNI o el nombre se busca en la app enlazada y se ofrece vincularlo
          const hint = h('div.link-hint', { hidden: true, role: 'status' });
          const from = (f.options.suggest_from || []).filter((k) => fieldsByKey[k]);
          if (from.length && !dis && la && la.can_view) {
            suggesters.push(debounce(async (changed) => {
              if (cur || (changed && !from.includes(changed))) return;
              const seen = new Map();
              for (const k of from) {
                let q = String(valueOf(k) || '').trim();
                // documento: se busca por su parte numérica, así coincide aunque se guardara con guiones, puntos o en minúsculas
                if (['docid', 'plate', 'vin'].includes(fieldsByKey[k].type)) { q = q.replace(/^[A-Z]{2}:/, '').replace(/[^0-9A-Za-z]/g, ''); const m = q.match(/\d{5,}/); if (m) q = m[0]; }
                if (q.length < 4) continue;
                try { for (const x of (await api(`/apps/${la.key}/records?q=${encodeURIComponent(q)}&size=5`)).rows) seen.set(x.id, x); } catch { /* nada */ }
              }
              const list = [...seen.values()].slice(0, 4);
              hint.hidden = !list.length;
              clear(hint, list.length ? [h('strong', `⚠ Ya consta en ${la.name}:`),
                list.map((x) => h('div.row', { style: { gap: '6px', alignItems: 'center' } },
                  h('span', `${[x.data[la.title_field], ...(f.options.show || []).map((k) => x.data[k])].filter((v) => v != null && v !== '' && typeof v !== 'object').join(' ')} · Nº ${x.number}${x.center_name ? ` · ${x.center_code || x.center_name}` : ''}`),
                  h('button.btn.sm', { type: 'button', onclick: () => { hint.hidden = true; choose(x.id); } }, 'Vincular'),
                  h('a.btn.sm.ghost', { href: `#/app/${la.key}/${x.id}`, target: '_blank', rel: 'noopener' }, 'Ver historial ↗')))] : null);
            }, 500));
          }
          draw();
          if (cur && !cur.app_key && la && la.can_view) choose(cur.id, false); // copia de otro registro: se cargan sus datos
          inputs[f.key] = input;
          return h('div.field', { class: 'w-' + ({ half: 'md', third: 'sm' }[f.width] || f.width || 'md'), dataset: { key: f.key } },
            h('label', { for: 'f-' + f.key }, f.label, f.required ? h('span.req', '*') : null), box, hint,
            h('div.help', f.help || (la ? `Datos de ${la.name}: no se copian, se muestran siempre actualizados.` : '')));
        }
        case 'password': {
          const hasValue = v === MASK;
          input = h('input', { type: 'password', value: '', autocomplete: 'new-password', placeholder: hasValue ? MASK + '  (guardada)' : '', disabled: dis,
            oninput: () => dirtyPw.add(f.key) });
          const canSee = isNew || (rec && rec.can.view_passwords);
          const btns = [];
          if (hasValue && rec && rec.can.view_passwords) {
            btns.push(h('button.btn.icon', { type: 'button', title: 'Mostrar / ocultar', onclick: async () => {
              if (input.type === 'text') { input.type = 'password'; if (!dirtyPw.has(f.key)) input.value = ''; return; }
              if (!dirtyPw.has(f.key) && !input.value) {
                try { input.value = (await api(`/apps/${key}/records/${rec.id}/password/${f.key}`)).value; } catch (e) { return toastErr(e); }
              }
              input.type = 'text';
            } }, '👁'));
            btns.push(h('button.btn.icon', { type: 'button', title: 'Copiar', onclick: async () => {
              let val = input.value;
              if (!val && !dirtyPw.has(f.key)) { try { val = (await api(`/apps/${key}/records/${rec.id}/password/${f.key}`)).value; } catch (e) { return toastErr(e); } }
              copy(val);
            } }, '📋'));
          } else if (canSee) {
            btns.push(h('button.btn.icon', { type: 'button', title: 'Mostrar / ocultar', onclick: () => { input.type = input.type === 'text' ? 'password' : 'text'; } }, '👁'));
          }
          if (editable) btns.push(h('button.btn.icon', { type: 'button', title: 'Generar contraseña segura', onclick: () => { input.value = genPassword(); input.type = 'text'; dirtyPw.add(f.key); } }, '🎲'));
          if (hasValue && rec && rec.can.share_passwords) btns.push(h('button.btn.icon', { type: 'button', title: 'Enviar (email, WhatsApp, enlace…)', onclick: () => openShare(rec, f) }, '📤'));
          extra = btns;
          break;
        }
        default: input = h('input', { type: 'text', value: v ?? '', disabled: dis });
      }
      inputs[f.key] = input;
      let label = h('label', f.label, f.required ? h('span.req', '*') : null);
      if (f.key === healthBtnKey && meta.ocr && !dis) { // tarjeta sanitaria: leerla con la cámara
        label = h('div.lbl-row', label, h('button.btn.sm.ghost.ocr-btn', { type: 'button', title: 'Leer la tarjeta sanitaria con la cámara y rellenar sus números', 'aria-label': `Leer ${f.label} con la cámara`, onclick: () => readHealthCard() }, '📷 Leer'));
      }
      const body = f.type === 'checkbox' ? h('label.check', { style: { minHeight: '38px' } }, input, 'Sí')
        : f.type === 'multiselect' ? h('div', input, extra)
          : extra ? h('div.input-group', input, extra) : input;
      if (f.max_length && ['INPUT', 'TEXTAREA'].includes(input.tagName) && input.type !== 'checkbox') input.maxLength = f.max_length;
      const hgt = f.type === 'textarea' ? (f.height || 1) : 1; // altura en filas (diseñador)
      return h('div.field', { class: 'w-' + ({ half: 'md', third: 'sm' }[f.width] || f.width || 'md') + (hgt > 1 ? ' tall' : ''), dataset: { key: f.key },
        style: hgt > 1 ? { gridRow: `span ${hgt}` } : {} }, label, body, f.help ? h('div.help', f.help) : null);
    }

    const formOpKey = opKey();
    function collect() {
      const data = { ...hiddenVals }; // valores de campos ocultos (el cliente elegido)
      for (const f of meta.fields) {
        const i = inputs[f.key];
        if (!i) continue;
        if (f.type === 'password') { if (dirtyPw.has(f.key)) data[f.key] = i.value; continue; }
        if (f.type === 'signature' || f.type === 'image' || f.type === 'file') { if (i.changed || (isNew && f.type === 'file')) data[f.key] = i.value; continue; }
        if (f.type === 'qr') { if (i.changed) data[f.key] = i.value; continue; }
        if (f.type === 'checkbox') data[f.key] = i.checked;
        else if (f.type === 'multiselect') data[f.key] = [...i.selectedOptions].map((o) => o.value);
        else data[f.key] = i.value;
      }
      if (isChild) {
        if (!parentRef) throw new Error(`Elige a qué ${meta.parent_app.name.toLowerCase().replace(/s$/, '')} pertenece`);
        return { parent_id: parentRef.id, data };
      }
      return { center_id: centerSelect.value || null, data };
    }

    // diseño del formulario (por usuario)
    let sorter = null;
    const designBtn = h('button.btn.sm', { title: 'Mover campos', onclick: () => {
      const on = !grids[0].classList.contains('designing');
      grids.forEach((g) => g.classList.toggle('designing', on));
      designBtn.textContent = on ? '✔ Guardar diseño' : '✥ Mover campos';
      resetBtn.hidden = !on;
      if (on) sorter = grids.map((g, i) => sortable(g, { draggable: '.field', group: 'sec' + i })); // cada campo dentro de su sección
      else {
        (sorter || []).forEach((x) => x && x.destroy()); sorter = null;
        const formOrder = grids.flatMap((g) => [...g.children].map((el) => el.dataset.key));
        meta.layouts.form = { order: formOrder };
        api(`/apps/${key}/layout/form`, { method: 'PUT', body: { order: formOrder } }).then(() => toast('Diseño guardado', 'ok')).catch(toastErr);
      }
    } }, '✥ Mover campos');
    const resetBtn = h('button.btn.sm.ghost', { hidden: true, onclick: async () => {
      meta.layouts.form = null; drawGrids(formGroups().groups);
      await api(`/apps/${key}/layout/form`, { method: 'PUT', body: { reset: true } }).catch(toastErr);
    } }, 'Restablecer');

    // traspaso entre centros: lo pide el centro de origen y lo acepta el de destino
    let transferBox = null;
    if (rec && transfersOn && !rec.deleted_at && rec.center_id) {
      if (rec.transfer_to) {
        transferBox = h('div.transfer-banner', { role: 'status' }, `⇄ Traspaso pendiente a ${centerLabel(rec.transfer_to)}: esperando que lo acepte el centro de destino.`,
          rec.can.edit ? h('button.btn.sm', { onclick: async () => {
            try {
              const list = await api(`/apps/${key}/records/${rec.id}/transfers`);
              const t = list.find((x) => x.status === 'pending');
              if (!t || !(await confirmDlg('¿Anular el traspaso pendiente?', { ok: 'Anular traspaso' }))) return;
              await api(`/apps/${key}/transfers/${t.id}/cancel`, { method: 'POST', body: {} });
              toast('Traspaso anulado', 'ok'); m.close(); load();
            } catch (e) { toastErr(e); }
          } }, 'Anular') : null);
      } else if (rec.can.edit) {
        transferBox = h('div.muted.small.transfer-hint', '⇄ Para traspasarlo, elige otro centro y pulsa Guardar: el centro de destino tendrá que aceptarlo.');
      }
    }
    // expediente (p. ej. la ficha con sus estancias): situación, línea de tiempo y tabla de periodos, con sus botones
    const epChild = rec && !isChild && !rec.deleted_at ? (meta.children || []).find((c) => c.episodes) : null;
    const dossierBox = epChild ? h('section.dossier', { 'aria-label': `Historial de ${epChild.name.toLowerCase()}` }, h('div.muted.small', 'Cargando su historial…')) : null;
    // alta nueva con expediente (p. ej. una ficha sin pasar por el pre-ingreso): «¿ha estado antes?» al escribir el DNI o el nombre
    const seenBox = isNew && !isChild ? seenBefore() : null;
    const dataPane = h('div', { style: { ...(labelSize ? { '--lbl-fs': labelSize + 'px' } : {}), ...(inputSize ? { '--inp-fs': inputSize + 'px' } : {}) } },
      seenBox,
      rec && rec.deleted_at ? h('div.deleted-banner', `🗑️ Registro en la papelera desde ${fmtDateTime(rec.deleted_at)}${rec.deleted_by_name ? ' por ' + rec.deleted_by_name : ''}.`) : null,
      dossierBox,
      invoiceBanner(),
      vehicleBanner(),
      fineBanner(),
      h('div.form-top',
        isChild ? parentBox : meta.centers.length ? h('div.field', h('label', meta.app.center_kind === 'coste' ? 'Centro de coste' : 'Centro de trabajo / coste'), centerSelect) : null,
        transferBox,
        h('div.design-tools.desktop-only', designBtn, resetBtn)),
      actionBar,
      formBody,
      rec ? h('div.meta-line', h('span', `Nº ${rec.number}`), h('span', `Creado ${fmtDateTime(rec.created_at)}${rec.created_by_name ? ' por ' + rec.created_by_name : ''}`),
        h('span', `Modificado ${fmtDateTime(rec.updated_at)}${rec.updated_by_name ? ' por ' + rec.updated_by_name : ''}`)) : null);
    const historyPane = h('div', { hidden: true });

    // pestañas: Datos · subapartados (Revisiones, Siniestros…) · Traspasos · Historial
    let tabs = null; let defsKeys = [];
    const extraPanes = [];
    if (rec) {
      const defs = [{ label: 'Datos', pane: dataPane }];
      for (const c of meta.children || []) {
        if (inlineChildren.has(c.key) || c.episodes) continue; // ya se ve dentro de los datos (o en el expediente)
        const pane = h('div', { hidden: true });
        defs.push({ key: c.key, label: `${c.icon || ''} ${c.name}`, pane, load: () => renderApp(pane, c.key, null, { parent: { id: rec.id, title: String(rec.data[meta.app.title_field] || `Nº ${rec.number}`), center_id: rec.center_id, data: rec.data } }) });
      }
      if (transfersOn) { const pane = h('div', { hidden: true }); defs.push({ label: '⇄ Traspasos', pane, load: () => loadTransfers(rec, pane) }); }
      if (rec.can.view_history) defs.push({ label: '🕘 Historial', pane: historyPane, load: () => loadHistory(rec, historyPane) });
      if (defs.length > 1) {
        const btns = defs.map((d, i) => h('button', { class: i === 0 ? 'active' : '', onclick: () => switchTab(i) }, d.label));
        tabs = h('div.tabs', btns);
        defs.slice(1).forEach((d) => { if (d.pane !== historyPane) extraPanes.push(d.pane); });
        defsKeys = defs.map((d) => d.key || '');
        var switchTab = (i) => {
          defs.forEach((d, n) => { btns[n].classList.toggle('active', n === i); d.pane.hidden = n !== i; });
          if (defs[i].load) defs[i].load().catch?.(toastErr);
        };
      }
    }

    // sin título propio (p. ej. una estancia sin casa): «Estancia · Jorge»
    const title = titleOverride || (rec ? String(rec.data[meta.app.title_field] || (rec.parent_title ? `${meta.app.name.replace(/s$/, '')} · ${rec.parent_title}` : meta.app.name)) : `Nuevo · ${meta.app.name}`);
    // cabecera: número, título, estado y vencimiento
    const sf = meta.app.status_field && fieldsByKey[meta.app.status_field];
    const statusChip = rec && sf && rec.data[sf.key] ? h('span.chip.opt.head-chip', { style: { '--c': choiceColor(sf, rec.data[sf.key]) } }, rec.data[sf.key]) : null;
    const dueF = rec ? meta.fields.find((f) => f.type === 'date' && dueState(rec, f)) : null;
    const dueChip = dueF ? h('span.chip.head-chip', { class: dueState(rec, dueF) === 'over' ? 'danger' : 'warn' }, `${dueState(rec, dueF) === 'over' ? '⚠ Vencido' : 'Vence'} ${fmtDate(rec.data[dueF.key])}`) : null;
    const coChip = rec && rec.company_id && rec.company_id !== state.companyId ? h('span.chip.co-other', { title: 'Registro de otra de tus empresas' }, `🏢 ${rec.company_name}`) : null;
    const closeHooks = []; let draftDone = null; // borrador del alta (ver más abajo)
    const m = modal({ title: [h('span', { 'aria-hidden': 'true' }, meta.app.icon || ''), rec ? h('span.num-badge', `Nº ${rec.number}`) : null, h('span.head-title', title), coChip, statusChip, dueChip], size: 'lg', tabs, content: [dataPane, ...extraPanes, historyPane], onClose: () => { closeHooks.forEach((fn) => fn()); restoreCo(); } });
    m.el.classList.add('rec-modal');
    if (rec && !rec.deleted_at && meta.fields.some((f) => f.type === 'qr' && f.options && (f.options.inputs || []).length)) qrPendingBox();
    /** Datos enviados desde el código QR (p. ej. los km): aviso arriba con los pendientes y los últimos revisados. */
    async function qrPendingBox() {
      let r; try { r = await api(`/apps/${key}/records/${rec.id}/qr-inputs`); } catch { return; }
      const pend = r.items.filter((x) => x.status === 'pending');
      const done = r.items.filter((x) => x.status !== 'pending').slice(0, 3);
      if (!pend.length && !done.length) return;
      const box = h('div.qri-banner', { class: pend.length ? 'pending' : '', role: pend.length ? 'status' : null },
        pend.length ? h('div.row', h('span.qri-ico', { 'aria-hidden': 'true' }, '📲'),
          h('div.grow', h('strong', `${pend.length} dato${pend.length === 1 ? '' : 's'} enviado${pend.length === 1 ? '' : 's'} desde el código QR por confirmar`),
            h('div.small', pend[0].items.map((it) => `${it.label}: ${Number.isFinite(Number(it.value)) && it.type !== 'date' && it.type !== 'text' ? Number(it.value).toLocaleString('es-ES', { useGrouping: 'always' }) : it.value}`).join(' · '))),
          r.can_edit ? h('button.btn.primary', { type: 'button', onclick: () => reviewQrInputs(key, rec.id, title, async (changed) => {
            if (!changed) { box.remove(); qrPendingBox(); return; }
            m.close(); load();
            try { openRecord(await api(`/apps/${key}/records/${rec.id}`)); } catch (e) { toastErr(e); }
          }) }, 'Revisar') : h('span.muted.small', 'Lo confirma quien puede editar la ficha')) : null,
        done.length ? h('details.qri-done', h('summary.small', 'Últimos datos del QR revisados'), done.map(qrHistoryLine)) : null);
      dataPane.insertBefore(box, dataPane.firstChild);
    }
    /** Pegatina para el vehículo: QR, matrícula y la próxima revisión (en lugar de la tarjeta de siempre). */
    async function printSticker(f) {
      const q = await api(`/apps/${key}/records/${rec.id}/qr/${f.key}?plan=1`); // anulado: da error (no hay QR que imprimir)
      const p = q.plan || {};
      const nb = (v) => Number(v).toLocaleString('es-ES', { useGrouping: 'always' });
      const co = q.company || {};
      const img = `/api/apps/${key}/records/${rec.id}/qr/${f.key}?img=1&t=${encodeURIComponent(q.pin || '')}`;
      const page = `<div class="tpl-page stk"><div class="l">
        <div class="co">${co.logo ? `<img src="${esc(co.logo)}" alt="">` : ''}<span>${esc(co.name || '')}</span></div>
        <div class="t">Próxima revisión</div>
        <div class="rw"><span>Fecha</span><b>${p.next_date ? esc(fmtDate(p.next_date)) : '<i></i>'}</b></div>
        <div class="rw"><span>Km</span><b>${p.next_km ? esc(nb(p.next_km)) : '<i></i>'}</b></div>
        ${p.todo && p.todo.length ? `<div class="td">${esc(p.todo.slice(0, 4).join(' · '))}</div>` : ''}
        <div class="pl">${esc(title)}</div></div>
        <div class="r"><img class="qr" src="${img}" alt=""><div class="sc">${q.inputs && q.inputs.length ? 'Escanéame y<br>avísanos de los km' : 'Escanéame'}</div>${q.pin ? `<div class="pin">Código ${esc(q.pin)}</div>` : ''}</div></div>`;
      const css = `.stk { box-sizing: border-box; width: 85mm; height: 55mm; padding: 3.5mm; display: flex; gap: 3mm; font-family: Arial, Helvetica, sans-serif; color: #111; border: .3mm solid #111; border-radius: 3mm; overflow: hidden; }
        .stk .l { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1mm; }
        .stk .co { display: flex; align-items: center; gap: 1.5mm; font-size: 2.6mm; font-weight: 700; min-height: 6mm; }
        .stk .co img { max-height: 6mm; max-width: 18mm; object-fit: contain; }
        .stk .t { margin-top: .5mm; font-size: 2.6mm; font-weight: 800; letter-spacing: .3mm; text-transform: uppercase; background: #111; color: #fff; padding: .8mm 1.5mm; border-radius: 1mm; }
        .stk .rw { display: flex; align-items: baseline; gap: 2mm; border-bottom: .2mm solid #999; padding: .6mm 0; }
        .stk .rw span { font-size: 2.4mm; color: #444; width: 9mm; }
        .stk .rw b { font-size: 4.2mm; font-family: 'Courier New', monospace; flex: 1; }
        .stk .rw i { display: inline-block; width: 100%; height: 4mm; }
        .stk .td { font-size: 2.2mm; color: #333; line-height: 1.2; }
        .stk .pl { margin-top: auto; align-self: flex-start; font-family: 'Courier New', monospace; font-weight: 800; font-size: 3.6mm; letter-spacing: .4mm; border: .4mm solid #111; border-left: 2.5mm solid #1d4ed8; border-radius: 1mm; padding: .3mm 2mm; }
        .stk .r { width: 30mm; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1mm; text-align: center; }
        .stk .qr { width: 29mm; height: 29mm; image-rendering: pixelated; }
        .stk .sc { font-size: 2.5mm; font-weight: 700; line-height: 1.15; }
        .stk .pin { font-size: 2.3mm; font-family: 'Courier New', monospace; }`;
      await printPages({ title: `Pegatina ${title}`, pages: [page], w: 85, h: 55, css });
    }
    if (isChild && meta.app.timeline) workOrder();
    /**
     * Revisión del vehículo con aspecto de orden de trabajo de taller (subapartado con kilómetros y campos «próxima»):
     * cabecera con la OT, la matrícula y los datos del vehículo, la revisión anterior y lo que tocaba hacer (con un botón
     * para marcarlo), aviso si los km son menores que los de la anterior y botones rápidos para la próxima revisión.
     * Solo cambia la presentación: los campos y lo que se guarda son los de siempre.
     */
    function workOrder() {
      const F = meta.fields;
      const isNext = (f) => /proxim/.test(f.key);
      const kmF = F.find((f) => !isNext(f) && ['number', 'miles'].includes(f.type) && (f.key === 'km' || /kil[oó]metro/i.test(f.label)));
      const nextKmF = F.find((f) => isNext(f) && ['number', 'miles'].includes(f.type));
      const nextDateF = F.find((f) => isNext(f) && ['date', 'datetime'].includes(f.type));
      if (!kmF || !(nextKmF || nextDateF)) return;
      const doneF = F.find((f) => !isNext(f) && f.type === 'multiselect');
      const planF = F.find((f) => isNext(f) && f.type === 'multiselect');
      const costF = F.find((f) => ['decimal', 'importe'].includes(f.type) && !isNext(f));
      const typeF = F.find((f) => f.type === 'select' && !isNext(f) && f.key !== meta.app.status_field);
      const dateF = F.find((f) => f.key === 'fecha' && f.type === 'date') || F.find((f) => ['date', 'datetime'].includes(f.type) && !isNext(f));
      const num = (v) => Number(v).toLocaleString('es-ES', { useGrouping: 'always' });
      const nv = (k) => { const x = Number(inputs[k] && inputs[k].value); return Number.isFinite(x) ? x : 0; };
      const set = (k, v) => { const i = inputs[k]; if (!i) return; i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); };
      m.el.classList.add('ws-form');
      dataPane.querySelectorAll('.form-card-title').forEach((t, i) => t.prepend(h('span.ws-step', { 'aria-hidden': 'true' }, String(i + 1))));
      const mark = (f, c) => { if (f && fieldEls[f.key]) fieldEls[f.key].classList.add(c); };
      mark(kmF, 'ws-f-odo'); mark(nextKmF, 'ws-f-odo'); mark(costF, 'ws-f-cost'); mark(doneF, 'ws-f-done'); mark(planF, 'ws-f-plan');
      // tipo de intervención con su color
      if (typeF && inputs[typeF.key] && fieldEls[typeF.key]) {
        const s = inputs[typeF.key]; const el = fieldEls[typeF.key]; el.classList.add('ws-f-type');
        const paint = () => el.style.setProperty('--c', s.value ? choiceColor(typeF, s.value) : 'var(--border)');
        s.addEventListener('change', paint); paint();
      }
      const head = h('section.ws-wo', { 'aria-label': 'Orden de trabajo' });
      dataPane.insertBefore(head, dataPane.firstChild);
      if (parentRef && parentBox) parentBox.hidden = true; // la matrícula ya va en la cabecera
      // aviso de kilómetros por debajo de la revisión anterior (o del vehículo)
      const kmWarn = h('div.help.ws-warn', { hidden: true, role: 'status' });
      if (fieldEls[kmF.key]) fieldEls[kmF.key].append(kmWarn);
      let prevKm = 0;
      const checkKm = () => { const k = nv(kmF.key); kmWarn.hidden = !(k && prevKm && k < prevKm); kmWarn.textContent = `⚠ Son menos que en la revisión anterior (${num(prevKm)} km). Revisa el cuentakilómetros.`; };
      if (inputs[kmF.key]) inputs[kmF.key].addEventListener('input', checkKm);
      // botones rápidos para la próxima revisión
      if (editable && nextKmF && fieldEls[nextKmF.key]) {
        fieldEls[nextKmF.key].append(h('div.ws-quick', [10000, 15000, 20000, 30000].map((n) => h('button.btn.sm', { type: 'button', title: `Kilómetros de esta revisión + ${num(n)}`,
          onclick: () => { const k = nv(kmF.key); if (!k) { toast('Pon antes los kilómetros de esta revisión', 'warn'); return; } set(nextKmF.key, k + n); } }, `+${num(n / 1000)} mil`))));
      }
      if (editable && nextDateF && dateF && fieldEls[nextDateF.key]) {
        fieldEls[nextDateF.key].append(h('div.ws-quick', [[6, '+6 meses'], [12, '+1 año'], [24, '+2 años']].map(([mm, t]) => h('button.btn.sm', { type: 'button', title: 'Desde la fecha de esta revisión',
          onclick: () => {
            const b = String((inputs[dateF.key] && inputs[dateF.key].value) || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
            const d = new Date(b + 'T12:00:00'); d.setMonth(d.getMonth() + mm);
            set(nextDateF.key, d.toISOString().slice(0, 10));
          } }, t))));
      }
      const plate = (t) => h('span.ws-plate', h('span.ws-plate-eu', { 'aria-hidden': 'true' }, 'E'), h('span', t));
      const draw = (veh, prev) => {
        const vd = (veh && veh.data) || {};
        const vKm = Number(vd.km) || 0;
        prevKm = Math.max(Number(prev && prev.data[kmF.key]) || 0, isNew ? vKm : 0);
        checkKm();
        const desc = [vd.marca, vd.modelo].filter(Boolean).join(' ');
        const extra = [vd.tipo, vd.combustible].filter(Boolean).join(' · ');
        const todo = prev && planF ? (prev.data[planF.key] || []) : [];
        const doneNow = () => (doneF && inputs[doneF.key] ? [...inputs[doneF.key].selectedOptions].map((o) => o.value) : []);
        const tickAll = () => {
          const i = inputs[doneF.key];
          for (const x of todo) { let o = [...i.options].find((y) => y.value === x); if (!o) { o = h('option', { value: x }, x); i.append(o); } o.selected = true; }
          if (i._sync) i._sync(); i.dispatchEvent(new Event('change')); drawTodo();
        };
        const todoBox = h('div.ws-wo-todo');
        const drawTodo = () => {
          if (!todo.length) { todoBox.hidden = true; return; }
          const d = doneNow();
          clear(todoBox, h('span.ws-lbl', 'Tocaba en esta revisión'),
            todo.map((x) => h('span.ws-tag', { class: d.includes(x) ? 'ok' : '' }, d.includes(x) ? `✓ ${x}` : x)),
            editable && doneF && todo.some((x) => !d.includes(x)) ? h('button.btn.sm.ws-tickall', { type: 'button', onclick: tickAll }, '✓ Marcar todo como hecho') : null);
        };
        if (doneF && inputs[doneF.key]) inputs[doneF.key].addEventListener('change', drawTodo);
        drawTodo();
        clear(head,
          h('div.ws-wo-id',
            h('span.ws-lbl', 'Orden de trabajo'),
            h('strong.ws-wo-num', rec ? `OT Nº ${rec.number}` : 'Nueva'),
            rec && rec.created_by_name ? h('span.ws-wo-sub', `Abierta por ${rec.created_by_name}`) : null),
          h('div.ws-wo-veh',
            parentRef ? plate(parentRef.title) : h('span.ws-wo-sub', 'Elige el vehículo debajo'),
            desc || extra ? h('div.ws-wo-vdesc', desc ? h('strong', desc) : null, extra ? h('span', extra) : null) : null),
          h('div.ws-wo-kpis',
            h('div', h('span.ws-lbl', 'Km del vehículo'), h('strong.ws-odo', vKm ? num(vKm) : '—')),
            h('div', h('span.ws-lbl', 'Revisión anterior'), prev ? h('strong', `${fmtDate(prev.data[dateF.key])}${prev.data[kmF.key] ? ' · ' + num(prev.data[kmF.key]) + ' km' : ''}`) : h('strong', '—'))),
          todoBox);
      };
      draw(embedded && opts.parent && opts.parent.data ? { data: opts.parent.data } : null, null);
      (async () => {
        if (!parentRef) return;
        const veh = embedded && opts.parent && opts.parent.data ? { data: opts.parent.data }
          : await api(`/apps/${meta.parent_app.key}/records/${parentRef.id}`).catch(() => null);
        let prev = null;
        if (dateF) {
          const r = await api(`/apps/${key}/records?parent=${parentRef.id}&sort=${dateF.key}&dir=desc&size=20`).catch(() => ({ rows: [] }));
          const mine = rec ? String(rec.data[dateF.key] || '').slice(0, 10) : null;
          prev = (r.rows || []).find((x) => x.id !== (rec && rec.id) && !x.deleted_at && (!mine || String(x.data[dateF.key] || '').slice(0, 10) <= mine)) || null;
        }
        draw(veh, prev);
      })();
    }
    // pestañas que no caben → «Más (n)»
    const fitTabs = tabs ? overflowTabs(tabs) : null;
    // pantalla completa: botón en la cabecera, se recuerda por aplicación (en las que tienen expediente, como Fichas, de entrada)
    const fullKey = `recFull:${key}`;
    let full = false;
    try { const v = localStorage.getItem(fullKey); full = v === null ? (meta.children || []).some((c) => c.episodes) : v === '1'; } catch { /* sin almacenamiento */ }
    const fullBtn = h('button.btn.ghost.icon.desktop-only.rec-full', { type: 'button' });
    const paintFull = () => {
      m.el.classList.toggle('full', full); m.el.parentElement.classList.toggle('full-bg', full);
      fullBtn.textContent = full ? '⤡' : '⤢';
      fullBtn.title = full ? 'Volver al tamaño normal' : 'Ver a pantalla completa';
      fullBtn.setAttribute('aria-label', fullBtn.title); fullBtn.setAttribute('aria-pressed', String(full));
      if (fitTabs) requestAnimationFrame(fitTabs);
    };
    fullBtn.onclick = () => { full = !full; try { localStorage.setItem(fullKey, full ? '1' : '0'); } catch { /* nada */ } paintFull(); };
    m.el.querySelector('.modal-head').insertBefore(fullBtn, m.el.querySelector('.modal-head').lastElementChild);
    paintFull();
    if (editable) attachClientSuggest(m.el);
    // abierta desde un aviso de un subapartado (p. ej. la multa en Documentos): directamente en esa pestaña
    if (tab && typeof switchTab === 'function') { const i = defsKeys.indexOf(tab); if (i > 0) switchTab(i); }
    if (dossierBox) loadDossier(rec, epChild, dossierBox, statusChip, autoNew).catch((e) => { clear(dossierBox, h('div.muted.small', `No se pudo cargar el historial: ${e.message}`)); });
    // valores propuestos al abrir (p. ej. «Dar de baja»: la fecha de hoy), solo donde no hay nada
    if (fill) for (const [k, v] of Object.entries(fill)) if (inputs[k] && !(rec && rec.data[k])) { try { inputs[k].value = v; } catch { /* no editable */ } }
    function seenBefore() {
      const child = (meta.children || []).find((c) => c.episodes);
      if (!child) return null;
      const ep = child.episodes;
      const box = h('div.seen-box', { hidden: true, role: 'status', 'aria-live': 'polite' });
      const docF = meta.fields.find((f) => f.type === 'docid');
      const nameKeys = (ep.name || [meta.app.title_field]).slice(0, 2);
      const dismissed = new Set();
      let last = [];
      const nameOf = (x) => (ep.name || [meta.app.title_field]).map((k) => x.data[k]).filter(Boolean).join(' ') || `Nº ${x.number}`;
      const go = (x, autoNew) => { m.close(); openRecord({ id: x.id }, {}, { autoNew }); };
      function paint() {
        const list = last.filter((x) => !dismissed.has(x.id));
        box.hidden = !list.length;
        clear(box, list.length ? [
          h('div.seen-title', `⚠ ${list.length === 1 ? 'Esta persona ya consta' : 'Ya constan personas parecidas'} en ${meta.app.name}`),
          list.map((x) => {
            const d = x.data; const inside = d[ep.start] && !d[ep.end];
            const n = x.episodes ?? null;
            const where = [x.center_name, d.casa].filter(Boolean).join(' · ');
            const line = inside ? `Sigue en el programa: desde ${fmtDate(d[ep.start])}${where ? ` en ${where}` : ''}`
              : d[ep.end] ? `${n !== null ? `${n} ingreso${n === 1 ? '' : 's'} · ` : ''}último ${fmtDate(d[ep.start])}${where ? ` en ${where}` : ''} · baja ${fmtDate(d[ep.end])}${d[ep.how] ? ` (${String(d[ep.how]).toLowerCase()})` : ''}`
                : 'Sin ingresos todavía';
            return h('div.seen-row',
              h('div.seen-who', h('strong', nameOf(x)), h('span.muted.small', ` · Nº ${x.number}${docF && d[docF.key] ? ` · ${d[docF.key]}` : ''} · coincide ${x.by}`), h('div.small', line)),
              h('div.seen-acts',
                !inside && child.episodes ? h('button.btn.sm.primary', { type: 'button', onclick: () => go(x, 'force') }, `＋ Darle un ${String(ep.new_label || 'nuevo ingreso').toLowerCase()}`) : null,
                h('button.btn.sm', { type: 'button', onclick: () => go(x, false) }, 'Ver su expediente'),
                h('button.btn.sm.ghost', { type: 'button', onclick: () => { dismissed.add(x.id); paint(); } }, 'No es esta persona')));
          })] : null);
      }
      suggesters.push(debounce(async () => {
        const qs = [];
        if (docF) { const d = String(valueOf(docF.key) || '').replace(/^[A-Z]{2}:/, '').replace(/[^0-9A-Za-z]/g, ''); if (d.length >= 5) qs.push([d, `el ${docF.label.split(' ')[0]}`]); }
        const nm = nameKeys.map((k) => String(valueOf(k) || '').trim());
        if (nm.every(Boolean) && nm.join('').length >= 4) qs.push([nm.join(' '), 'el nombre']);
        const found = new Map();
        for (const [q, by] of qs) {
          try { for (const x of (await api(`/apps/${key}/records?q=${encodeURIComponent(q)}&size=5`)).rows) if (!found.has(x.id)) found.set(x.id, { ...x, by }); } catch { /* sin conexión: sin aviso */ }
        }
        last = [...found.values()].slice(0, 4); paint();
      }, 450));
      return box;
    }
    const footer = [];
    if (rec && rec.deleted_at) {
      if (rec.can.restore) footer.push(h('button.btn.ok', { onclick: () => restoreRec(rec, () => m.close()) }, '↩ Restaurar'));
      if (rec.can.purge) footer.push(h('button.btn.danger', { onclick: () => purgeRec(rec, () => m.close()) }, 'Eliminar definitivamente'));
    }
    if (rec) footer.push(h('button.btn', { title: 'Imprimir ficha', 'aria-label': 'Imprimir', onclick: () => printRecord(rec) }, '🖨', h('span.lbl', ' Imprimir')),
      h('button.btn', { title: 'Descargar el parte en PDF', 'aria-label': 'PDF', onclick: () => downloadPdf(rec) }, '⬇', h('span.lbl', ' PDF')), templatesMenu(async () => [rec], '📄 ▾', { up: true }));
    // «Otra empresa» y «Papelera» van en «⋯», lejos de Imprimir y PDF, para no pulsarlos sin querer
    if (rec && !rec.deleted_at) {
      const canMove = !isChild && !meta.app.no_company_move && !meta.shared && rec.can.edit && (state.me.companies || []).length > 1;
      const more = [
        canMove ? { label: '⇆ Pasar a otra empresa…', onclick: () => moveCompany(rec, () => m.close()) } : null,
        canMove && rec.can.delete ? '-' : null,
        rec.can.delete ? { label: '🗑️ Enviar a la papelera…', danger: true, onclick: () => deleteRec(rec, () => m.close()) } : null].filter(Boolean);
      if (more.length) { const dd = dropdown(h('button.btn.rec-more', { title: 'Más acciones', 'aria-label': 'Más acciones: otra empresa, papelera' }, '⋯'), more); dd.classList.add('up', 'left'); footer.push(dd); }
    }
    footer.push(h('div.spacer'), ...(editable && !(rec && rec.deleted_at) ? onSaveChecks.map((x) => x.el) : []), h('button.btn.foot-cancel', { onclick: () => m.close() }, editable ? 'Cancelar' : 'Cerrar'));
    if (editable && !(rec && rec.deleted_at)) {
      const saveBtn = h('button.btn.primary', { onclick: async () => {
        saveBtn.disabled = true;
        try {
          // fecha mal escrita (marcada en rojo): no se envía y se dice cuál es
          for (const f of meta.fields) {
            const i = inputs[f.key];
            if (!i || !['date', 'datetime'].includes(f.type) || i.disabled) continue;
            i.dispatchEvent(new Event('blur'));
            if (i.getAttribute('aria-invalid') === 'true') {
              throw new Error(`${f.label}: fecha no válida («${String(i.value).slice(0, 30)}»). Escríbela como dd/mm/aaaa${f.type === 'datetime' ? ' y, si quieres, la hora (hh:mm)' : ''}`);
            }
          }
          const body = collect();
          // cambio de centro con traspasos: se confirma y se envía la solicitud al centro de destino
          let transferTo = null, transferNote = '';
          if (transfersOn && !isNew && rec.center_id && body.center_id && Number(body.center_id) !== rec.center_id) {
            const ok = await transferConfirm(rec, Number(body.center_id));
            if (!ok) { saveBtn.disabled = false; return; }
            transferTo = Number(body.center_id); transferNote = ok.note;
            delete body.center_id; // el centro cambia cuando lo acepte el destino
          }
          let clientCfg = null; try { clientCfg = meta.app.client_sync ? JSON.parse(meta.app.client_sync) : null; } catch { clientCfg = null; }
          // al modificar, solo se mira el cliente si ha cambiado alguno de sus datos principales (nombre, teléfono, DNI)
          const cN = (clientCfg && clientCfg.noun) || 'cliente'; const cI = (clientCfg && clientCfg.icon) || '👤'; const cNs = cN + 'es';
          const primaryKeys = clientCfg && clientCfg.map ? ['nombre', 'telefono', 'dni'].map((k) => clientCfg.map[k]).filter(Boolean) : [];
          const primaryTouched = !isNew && body.data && primaryKeys.some((k) => k in body.data && String(body.data[k] ?? '') !== String(rec.data[k] ?? ''));
          if (clientCfg && body.data && (isNew || primaryTouched || pickedClient)) {
            const mt = await api(`/apps/${key}/client-match`, { method: 'POST', body: { data: body.data, center_id: body.center_id, client_id: pickedClient, record_id: isNew ? null : rec.id } }).catch(() => ({ applies: false }));
            if (mt.applies && mt.exists && (mt.changes || []).length) {
              // ya es cliente, pero ha cambiado su nombre, teléfono o DNI: ¿se cambia también en su ficha?
              const ok = await confirmDlg(h('div.stack', { style: { gap: '8px' } },
                h('p', `En la ficha del ${cN} «${mt.name}» (Nº ${mt.number}) estos datos son distintos:`),
                h('ul.client-chg', mt.changes.map((c) => h('li', h('strong', c.label + ': '), h('s.muted', c.from || '(vacío)'), ' → ', h('strong', c.to)))),
                (mt.conflicts || []).length ? h('p.muted.small', mt.conflicts.map((c) => `${c.label} ${c.to} ya es de otro ${cN} («${c.name}», Nº ${c.number}): ese no se cambia.`).join(' ')) : null,
                h('p', '¿Cambiarlos también en su ficha? Si dices que no, solo se guardan en este trabajo.')),
              { title: `${cI} ¿Cambiar los datos del ${cN}?`, ok: 'Sí, cambiar en su ficha', cancel: `No, solo en este ${cN === 'cliente' ? 'trabajo' : 'registro'}` });
              if (ok) body.update_client = mt.id;
            } else if (mt.applies && mt.exists && isNew) {
              toast(`${cI} «${mt.name}» ya es ${cN} (mismo ${mt.by}${mt.number ? `, Nº ${mt.number}` : ''}): no hace falta guardarlo`, 'ok');
              if ((mt.conflicts || []).length) toast(mt.conflicts.map((c) => `${c.label} ${c.to} es de otro ${cN} («${c.name}», Nº ${c.number})`).join(' · '), 'error');
            }
            if (isNew && mt.applies && !mt.exists && !mt.linked) {
              // trabajo nuevo: si el cliente no existe, se pregunta si se guarda como cliente
              body.save_client = await confirmDlg(`«${mt.name}» no está entre los ${cNs}. ¿Guardarlo como ${cN}? Así, la próxima vez, al escribir su nombre${cN === 'cliente' ? ', teléfono o DNI' : ' o NIF'} se rellenarán todos sus datos.`,
                { title: `${cI} ¿Guardar como ${cN}?`, ok: `Sí, guardar como ${cN}`, cancel: 'No' });
            }
          }
          // control de conflictos: cuándo se modificó lo que se abrió y qué valor tenían los campos que se cambian
          if (!isNew) body.base = baseOf(rec, body);
          if (isNew) body.op_key = formOpKey; // si se reenvía (sin conexión, doble clic…), no se duplica
          const path = isNew ? `/apps/${key}/records` : `/apps/${key}/records/${rec.id}`;
          const send = (b) => api(path, { method: isNew ? 'POST' : 'PUT', body: b, ...(saveCompany ? { company: saveCompany } : {}) });
          let res;
          try { res = await send(body); } catch (err) {
            if (isNetworkError(err) && offlineOn() && !transferTo) {
              // sin conexión: se guarda en este dispositivo y se envía al volver la red
              await enqueue({ method: isNew ? 'POST' : 'PUT', path, body, company_id: (rec && rec.company_id) || state.companyId,
                app_key: key, app_name: meta.app.name, rec_id: rec ? rec.id : null, number: rec ? rec.number : null,
                title: String((body.data && body.data[meta.app.title_field]) || (rec && rec.data[meta.app.title_field]) || '').slice(0, 80) });
              toast('📡 Sin conexión: guardado en este dispositivo. Se enviará en cuanto vuelva la red', 'ok');
              m.close();
              return;
            }
            if (err.status === 409 && err.data && err.data.conflict) {
              const keepMine = await conflictDialog(err.data.conflict, { title });
              if (!keepMine) { saveBtn.disabled = false; return; }
              res = await send(resolvedBody(body, err.data.conflict, keepMine));
            } else throw err;
          }
          if (res && res.client && res.client.status !== 'same') setTimeout(() => toast(res.client.status === 'created' ? `${cI} Guardado como ${cN}`
            : res.client.status === 'updated' ? `${cI} Ficha del ${cN} actualizada (${res.client.fields.join(', ')})` : `${cI} Ya era ${cN} (mismo ${res.client.by}): no se ha duplicado`, 'ok'), 300);
          // avisos automáticos que ha lanzado este guardado (p. ej. «Multa»): a cuántos ha llegado
          for (const n of (res && res.notified) || []) {
            const who = (n.names || []).length ? `: ${n.names.join(', ')}${n.count > n.names.length ? '…' : ''}` : '';
            if (n.fallback) {
              // el centro no tiene a nadie: se dice claro (no solo en un mensaje que desaparece)
              setTimeout(() => { const dm = modal({ title: `🔔 Aviso «${n.rule}»`, size: 'sm',
                content: h('div.stack', h('p', `Nadie${n.fallback === 'self' ? ' más' : ''} del centro ${n.center ? `«${n.center}» ` : ''}puede recibir este aviso: no tiene usuarios asignados con acceso a ${(meta.parent_app || meta.app).name}.`),
                  h('p', n.fallback === 'admins' ? `Se ha enviado a los super admin${who}.` : 'Se ha dejado en tus avisos para que no se pierda.'),
                  h('p.muted.small', 'Para que llegue a la sede, asigna a sus usuarios ese centro en Administración → Usuarios.')),
                footer: [h('div.spacer'), h('button.btn.primary', { onclick: () => dm.close() }, 'Entendido')] }); }, 400);
              continue;
            }
            setTimeout(() => toast(n.count ? `🔔 Aviso «${n.rule}» enviado${n.center ? ` al centro ${n.center}` : ''}${who || ` a ${n.count} usuario${n.count === 1 ? '' : 's'}`}${n.email ? ' (también por correo)' : ''}`
              : `🔔 Aviso «${n.rule}»: no hay a quién avisar (revisa sus destinatarios en Apps y campos → Avisos automáticos)`, n.count ? 'ok' : 'error'), 400);
          }
          // copias en PDF escaneadas antes de crear la ficha (p. ej. el permiso, en Documentos del vehículo)
          for (const d of pendingChildDocs.splice(0)) {
            const pid = (res && res.id) || (rec && rec.id);
            if (!pid) break;
            try { await d.send(pid); setTimeout(() => toast(`📄 Copia en PDF guardada en «${d.label}»`, 'ok'), 500); } catch (e) { toastErr(e); }
          }
          if (transferTo) {
            await api(`/apps/${key}/records/${rec.id}/transfer`, { method: 'POST', body: { to_center: transferTo, note: transferNote } });
            toast(`Cambios guardados y traspaso enviado a ${centerLabel(transferTo)}: queda pendiente de que lo acepten`, 'ok');
          } else toast(isNew ? 'Registro creado' : 'Cambios guardados', 'ok');
          // casillas «al guardar» marcadas (p. ej. enviar el certificado de donación): con el registro ya guardado
          const toSend = onSaveChecks.filter((x) => x.cb.checked && !x.el.hidden).map((x) => x.b);
          if (draftDone) draftDone();
          m.close(); load(); onCountsChanged && onCountsChanged();
          if (toSend.length) {
            (async () => {
              const saved = await api(`/apps/${key}/records/${(res && res.id) || rec.id}`);
              for (const b of toSend) {
                if (b.review !== false) { await sendEmailDialog(b, saved); continue; }
                const sb = {};
                if (b.attach_pdf !== false) sb.pdf = await blobToBase64(await docPdf(await parteFor(saved)));
                if (b.template_id) sb.tpl_pdf = await blobToBase64(await templatePdf(b.template_id, saved));
                const sent = await api(`/apps/${key}/records/${saved.id}/action/${b.id}`, { method: 'POST', body: sb });
                toast(`✉️ ${b.label}: enviado a ${sent.to}`, 'ok');
              }
            })().catch(toastErr);
          }
          if (onSaved) onSaved(res);
          // ficha nueva con expediente: se abre ya en su expediente, con el formulario de su primer ingreso
          else if (isNew && res && res.id && (meta.children || []).some((c) => c.episodes)) openRecord({ id: res.id }, {}, { autoNew: true });
        } catch (e) {
          toastErr(e); saveBtn.disabled = false;
          const bad = groups.findIndex((g) => g.keys.some((k) => fieldsByKey[k] && e.message.includes(fieldsByKey[k].label + ':')));
          if (bad >= 0) showSection(bad);
        }
      }, title: `${isNew ? 'Crear' : 'Guardar'} (${CTRL}+S)` }, isNew ? 'Crear' : 'Guardar');
      footer.push(saveBtn);
    }
    m.foot.hidden = false; footer.forEach((b) => m.foot.append(b));
    saveRef = m.foot.querySelector('.btn.primary');
    evalButtons();
    initialSnap = editable && rec ? JSON.stringify(collect().data) : null;
    // borrador: un alta a medias se guarda en este navegador (al escribir y al cerrar) y se ofrece al volver a pulsar «Nuevo»
    if (editable && isNew && !Object.keys(prefill).length && !fill) {
      const SKIP = ['password', 'signature', 'image', 'file', 'qr'];
      const dk = draftKey([state.me.id, state.companyId || '', key, (opts.parent && opts.parent.id) || '']);
      const snap = () => {
        const data = {};
        for (const f of meta.fields) {
          const i = inputs[f.key];
          if (!i || SKIP.includes(f.type)) continue;
          try { data[f.key] = f.type === 'checkbox' ? !!i.checked : f.type === 'multiselect' ? [...i.selectedOptions].map((o) => o.value) : i.value; } catch { /* campo que no se puede leer */ }
        }
        return { center: centerSelect.value || '', data };
      };
      const blank = JSON.stringify(snap());
      const old = readDraft(dk);
      let done = false;
      const save = () => {
        if (done) return false;
        const s = snap();
        if (JSON.stringify(s) === blank) return false;
        const t = meta.app.title_field && s.data[meta.app.title_field];
        writeDraft(dk, { ...s, title: t ? String(t).slice(0, 60) : '' });
        return true;
      };
      const saveSoon = debounce(save, 1200);
      dataPane.addEventListener('input', saveSoon); dataPane.addEventListener('change', saveSoon);
      closeHooks.push(() => { if (save()) toast('📝 Borrador guardado en este navegador: lo recuperarás al pulsar «Nuevo»', 'ok'); });
      draftDone = () => { done = true; dropDraft(dk); };
      if (old) {
        const restore = () => {
          if (old.center && [...centerSelect.options].some((o) => o.value === old.center)) { centerSelect.value = old.center; centerSelect.dispatchEvent(new Event('change', { bubbles: true })); }
          for (let pass = 0; pass < 2; pass++) { // dos pasadas: hay listas que dependen de otra (modelo según la marca)
            for (const f of meta.fields) {
              const i = inputs[f.key];
              if (!i || SKIP.includes(f.type) || !(f.key in old.data)) continue;
              const v = old.data[f.key];
              try {
                if (f.type === 'checkbox') { if (i.checked === !!v) continue; i.checked = !!v; }
                else if (f.type === 'multiselect') { if (!Array.isArray(v)) continue; [...i.options].forEach((o) => { o.selected = v.includes(o.value); }); }
                else { if (String(i.value ?? '') === String(v ?? '')) continue; i.value = v; }
                if (i instanceof Element) i.dispatchEvent(new Event('change', { bubbles: true }));
              } catch { /* ese campo se queda como está */ }
            }
          }
          dataPane.dispatchEvent(new Event('change'));
        };
        const banner = h('div.draft-banner', { role: 'status' }, h('span', { 'aria-hidden': 'true' }, '📝'),
          h('span.grow', 'Tienes un alta sin guardar de ', h('strong', hace(old.t)), old.title ? ` («${old.title}»)` : '', '.'),
          h('button.btn.sm.primary', { type: 'button', onclick: () => { banner.remove(); restore(); toast('Borrador recuperado: revísalo y pulsa ' + (saveRef ? saveRef.textContent : 'Crear'), 'ok'); } }, 'Recuperar'),
          h('button.btn.sm.ghost', { type: 'button', onclick: () => { banner.remove(); dropDraft(dk); } }, 'Descartar'));
        dataPane.prepend(banner);
      }
    }
    dataPane.addEventListener('input', evalButtons); dataPane.addEventListener('change', evalButtons);
    if (suggesters.length) {
      const run = (e) => { const el = e && e.target && e.target.closest && e.target.closest('[data-key]'); suggesters.forEach((fn) => fn(el ? el.dataset.key : null)); };
      dataPane.addEventListener('change', run); dataPane.addEventListener('input', run);
      if (isNew === false) run(null);
    }
  }

  // ----- traspasos entre centros -----
  const TR_STATUS = { pending: ['Pendiente', 'warn'], accepted: ['Aceptado', 'ok'], rejected: ['Rechazado', 'danger'], cancelled: ['Anulado', ''] };
  /** Confirmación del traspaso al guardar con otro centro. Devuelve { note } o null. */
  function transferConfirm(rec, to) {
    return new Promise((resolve) => {
      let out = null;
      const note = h('textarea', { id: 'tr-note2', rows: 3, placeholder: 'Motivo, quién lo lleva, cuándo llega… (opcional)' });
      const m = modal({ title: '⇄ ¿Traspasar a otro centro?', size: 'sm',
        content: h('div.stack', h('p', `${rec.data[meta.app.title_field] || 'Nº ' + rec.number} pasará de `, h('strong', centerLabel(rec.center_id)), ' a ', h('strong', centerLabel(to)), '.'),
          h('p.muted.small', 'Se guardan el resto de cambios y se envía el traspaso. Seguirá en su centro actual hasta que el centro de destino lo acepte desde su menú principal.'),
          h('div.field', h('label', { for: 'tr-note2' }, 'Nota para el centro de destino'), note)),
        footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: () => { out = { note: note.value }; m.close(); } }, 'Guardar y enviar traspaso')],
        onClose: () => resolve(out) });
    });
  }
  async function transferDlg(rec, after) {
    const dests = allCenters.filter((c) => c.id !== rec.center_id);
    if (!dests.length) return toast('No hay otro centro al que traspasar', 'error');
    const sel = h('select', { id: 'tr-to' }, h('option', { value: '' }, '— Elige el centro de destino —'), dests.map((c) => h('option', { value: c.id }, `${c.code ? c.code + ' · ' : ''}${c.name}`)));
    const note = h('textarea', { id: 'tr-note', rows: 3, placeholder: 'Motivo, quién lo lleva, cuándo llega… (opcional)' });
    const m = modal({ title: `⇄ Traspasar ${rec.data[meta.app.title_field] || 'Nº ' + rec.number}`, size: 'sm',
      content: h('div.stack', h('p.muted.small', `Ahora está en ${centerLabel(rec.center_id)}. El traspaso se hace cuando el centro de destino lo acepte desde su menú principal.`),
        h('div.field', h('label', { for: 'tr-to' }, 'Centro de destino *'), sel), h('div.field', h('label', { for: 'tr-note' }, 'Nota para el centro de destino'), note)),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
        if (!sel.value) return toast('Elige el centro de destino', 'error');
        try {
          await api(`/apps/${key}/records/${rec.id}/transfer`, { method: 'POST', body: { to_center: Number(sel.value), note: note.value } });
          toast(`Traspaso enviado a ${sel.selectedOptions[0].textContent}: pendiente de aceptar`, 'ok'); m.close(); after && after();
        } catch (e) { toastErr(e); }
      } }, 'Enviar traspaso')] });
  }
  async function loadTransfers(rec, pane) {
    clear(pane, h('p.muted', 'Cargando…'));
    try {
      const list = await api(`/apps/${key}/records/${rec.id}/transfers`);
      clear(pane, list.length ? h('div.table-wrap', h('table.data',
        h('thead', h('tr', ['Fecha', 'De', 'A', 'Estado', 'Solicitado por', 'Resuelto', 'Notas'].map((t) => h('th.nosort', { scope: 'col' }, t)))),
        h('tbody', list.map((t) => h('tr', { style: { cursor: 'default' } },
          h('td.small', fmtDateTime(t.requested_at)), h('td', t.from_name || '—'), h('td', t.to_name || '—'),
          h('td', h('span.chip', { class: (TR_STATUS[t.status] || [])[1] }, (TR_STATUS[t.status] || [t.status])[0])),
          h('td.small', t.requested_by_name || '—'), h('td.small', t.resolved_at ? `${fmtDateTime(t.resolved_at)}${t.resolved_by_name ? ' · ' + t.resolved_by_name : ''}` : '—'),
          h('td.small', { style: { whiteSpace: 'normal' } }, [t.note, t.response ? `Respuesta: ${t.response}` : ''].filter(Boolean).join(' · ') || '—'))))))
        : h('p.muted', 'Sin traspasos.'));
    } catch (e) { clear(pane, h('p.error', e.message)); }
  }

  async function loadHistory(rec, pane) {
    clear(pane, h('p.muted', 'Cargando…'));
    try {
      const rows = await api(`/apps/${key}/records/${rec.id}/history`);
      const label = (k) => (k === '_centro' ? 'Centro' : fieldsByKey[k] ? fieldsByKey[k].label : k);
      const centerName = (id) => { const c = meta.centers.find((x) => String(x.id) === String(id)); return c ? c.name : id; };
      const show = (field, v) => {
        if (field === '_centro') return v === '' || v === null ? '—' : centerName(v);
        const f = fieldsByKey[field];
        if (f && f.type === 'user' && usersById[v]) return usersById[v].name;
        if (f && f.type === 'group' && groupsById[v]) return groupsById[v].name;
        if (f && f.type === 'center' && v !== '' && v != null) return centerName(v);
        if (f && ['miles', 'importe'].includes(f.type) && v !== '' && v != null) return V.fmtNum(v, f.type);
        if (f && f.type === 'checkbox') return v === true || v === 1 ? 'Sí' : v === false || v === 0 ? 'No' : String(v);
        if (f && f.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(String(v))) return fmtDate(v);
        if (f && f.type === 'datetime' && v) return fmtDateTime(v);
        if (f && f.type === 'signature' && v) return String(v).startsWith('Firmado') ? `Firmado ${fmtDateTime(String(v).replace(/^Firmado \(|\)$/g, ''))}` : String(v);
        if (f && f.type === 'image' && v) return String(v).replace(/\s*\(.*\)$/, '');
        if (Array.isArray(v)) return v.join(', ');
        return v === '' || v === null || v === undefined ? '—' : String(v);
      };
      clear(pane, rows.length ? h('div.timeline', rows.map((r) => {
        const [lbl, cls] = ACTION_LABELS[r.action] || [r.action, ''];
        return h('div.tl-item',
          h('div.h', h('span.chip', { class: cls }, lbl), h('strong', r.user_name || ''), h('span.muted', fmtDateTime(r.ts)), h('span.muted.small', r.summary || '')),
          r.changes.length ? h('table', r.changes.map((c) => h('tr', h('td', { style: { width: '30%' } }, label(c.field)), h('td.from', show(c.field, c.from)), h('td.to', '→ ' + show(c.field, c.to))))) : null);
      })) : h('p.muted', 'Sin movimientos.'));
    } catch (e) { clear(pane, h('p.error', e.message)); }
  }

  // ----- enviar contraseña -----
  function openShare(rec, f) {
    const channel = h('select', ['link', 'email', 'whatsapp', 'sms'].map((c) => h('option', { value: c }, { link: '🔗 Enlace / código de un solo uso', email: '✉️ Correo electrónico', whatsapp: '💬 WhatsApp', sms: '📱 SMS' }[c])));
    const to = h('input', { placeholder: '' });
    const toField = h('div.field', h('label', 'Destinatario'), to);
    const hours = h('input', { type: 'number', min: 1, max: 720, value: 24 });
    const views = h('input', { type: 'number', min: 1, max: 20, value: 1 });
    const plain = h('input', { type: 'checkbox' });
    const pick = h('select', { onchange: () => { const u = meta.users.find((x) => String(x.id) === pick.value); if (u) to.value = channel.value === 'email' ? u.email : (u.phone || ''); } },
      h('option', { value: '' }, 'Elegir usuario…'), meta.users.map((u) => h('option', { value: u.id }, u.name)));
    const sync = () => {
      toField.hidden = channel.value === 'link';
      to.placeholder = channel.value === 'email' ? 'nombre@dominio.com' : '+34 600 000 000';
      to.type = channel.value === 'email' ? 'email' : 'tel';
    };
    channel.onchange = sync; sync();
    const out = h('div');
    const m = modal({
      title: `Enviar «${f.label}»`, size: 'sm',
      content: h('div.stack',
        h('p.muted.small', 'Por seguridad se envía un enlace que solo puede abrirse las veces indicadas y caduca. Toda acción queda registrada en el historial.'),
        h('div.field', h('label', 'Canal'), channel),
        toField, h('div.field', { style: {} }, h('label', 'Usuario (opcional)'), pick),
        h('div.two-col', h('div.field', h('label', 'Caduca en (horas)'), hours), h('div.field', h('label', 'Nº de aperturas'), views)),
        h('label.check', plain, 'Incluir la contraseña en claro en el mensaje (menos seguro)'),
        out),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cerrar'), h('button.btn.primary', { onclick: async () => {
        try {
          const r = await api(`/apps/${key}/records/${rec.id}/share`, { method: 'POST', body: { field: f.key, channel: channel.value, to: to.value, hours: hours.value, max_views: views.value, include_plain: plain.checked } });
          if (r.url) window.open(r.url, '_blank', 'noopener');
          if (r.sent) toast('Correo enviado', 'ok');
          clear(out, h('div.result-box', h('div.small.muted', 'Código: ', h('strong', r.code)), h('div', { style: { whiteSpace: 'pre-wrap', margin: '6px 0' } }, r.text),
            h('div.row', h('button.btn.sm', { onclick: () => copy(r.text) }, '📋 Copiar mensaje'), h('button.btn.sm', { onclick: () => copy(r.link) }, '🔗 Copiar enlace'))));
        } catch (e) { toastErr(e); }
      } }, 'Generar y enviar')],
    });
  }

  // ----- importación -----
  // palabras que suelen significar lo mismo en ficheros de otros programas (para proponer la opción)
  const IMPORT_SYN = [['hombre', 'varon', 'masculino', 'h', 'v', 'male'], ['mujer', 'femenino', 'f', 'm', 'female'],
    ['si', 's', 'yes', 'y', 'x', '1', 'true', 'verdadero'], ['no', 'n', '0', 'false', 'falso'],
    ['activo', 'alta', 'enactivo'], ['baja', 'inactivo', 'debaja']];
  function openImport() {
    const fileInp = h('input', { type: 'file', accept: '.csv,.xlsx,.txt' });
    const step = h('div.stack');
    const m = modal({ title: `Importar en ${meta.app.name}`, size: 'lg', content: step });
    const step1 = () => {
      clear(step,
        h('p', 'Sube un fichero Excel (.xlsx) o CSV con una fila de cabecera. Las columnas se asocian automáticamente por nombre y podrás revisarlas antes de importar.'),
        h('div.row', h('button.btn.sm', { onclick: () => download(`/apps/${key}/template?format=xlsx`, 'plantilla.xlsx') }, '📊 Plantilla Excel'),
          h('button.btn.sm', { onclick: () => download(`/apps/${key}/template?format=csv`, 'plantilla.csv') }, '📄 Plantilla CSV')),
        h('div.field', h('label', 'Fichero'), fileInp),
        h('div.row', h('div.spacer'), h('button.btn.primary', { onclick: preview }, 'Continuar →')));
    };
    async function preview() {
      if (!fileInp.files[0]) return toast('Selecciona un fichero', 'error');
      const fd = new FormData(); fd.append('file', fileInp.files[0]);
      try { step2(await api(`/apps/${key}/import/preview`, { method: 'POST', form: fd })); } catch (e) { toastErr(e); }
    }
    function step2(p) {
      const sels = p.header.map((hd, i) => h('select', { onchange: () => drawValues() }, h('option', { value: '' }, '— Ignorar —'), p.targets.map((t) => h('option', { value: t.key, selected: p.mapping[i] === t.key }, t.label))));
      const tByKey = Object.fromEntries(p.targets.map((t) => [t.key, t]));
      const nrm = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
      // valores que no están entre las opciones de una lista: a qué opción corresponde cada uno
      const valueMap = {}; // campo → { valor del fichero: opción ('' = vacío) }
      const valuesBox = h('div');
      function drawValues() {
        const blocks = [];
        sels.forEach((sel, i) => {
          const t = tByKey[sel.value];
          if (!t || !t.choices || !t.choices.length || !p.distinct[i]) return;
          const unknown = p.distinct[i].filter((v) => !t.choices.some((c) => c.toLowerCase() === v.toLowerCase()));
          if (!unknown.length) return;
          valueMap[t.key] = valueMap[t.key] || {};
          blocks.push(h('div.imp-vals', h('div.imp-vals-h', h('strong', t.label), h('span.muted.small', ` · columna «${p.header[i]}»`)),
            unknown.map((v) => {
              if (!(v in valueMap[t.key])) { // propuesta: la opción que se escribe igual sin tildes, o que contiene el valor (o al revés)
                const syn = IMPORT_SYN.find((g2) => g2.includes(nrm(v)));
                const g = t.choices.find((c) => nrm(c) === nrm(v)) || (syn && t.choices.find((c) => syn.includes(nrm(c))))
                  || t.choices.find((c) => nrm(v).length > 2 && (nrm(c).includes(nrm(v)) || nrm(v).includes(nrm(c))));
                valueMap[t.key][v] = g || '';
              }
              const sel2 = h('select', { onchange: (e) => { valueMap[t.key][v] = e.target.value; } }, h('option', { value: '' }, '— Dejarlo vacío —'),
                t.choices.map((c) => h('option', { value: c, selected: valueMap[t.key][v] === c }, c)));
              return h('div.imp-val', h('span.imp-from', `«${v}»`), h('span.muted', '→'), sel2);
            })));
        });
        clear(valuesBox, blocks.length ? h('div.card.card-pad.stack', h('div', h('strong', '⚠️ Valores que no están en la lista'),
          h('p.muted.small', 'Elige a qué opción corresponde cada uno. Si lo dejas vacío, el campo queda sin rellenar (el resto de la fila se importa).')), blocks) : null);
      }
      // fotos y documentos: se suben aquí y se asocian por el nombre que trae la columna o por el DNI
      const fileTargets = p.targets.filter((t) => t.type === 'image' || t.type === 'file');
      const imgTarget = p.targets.find((t) => t.type === 'image');
      const docF = meta.fields.find((f) => f.type === 'docid');
      const photoMatch = h('select', h('option', { value: '' }, 'No'), h('option', { value: '_id' }, 'Sí, por el Nº (1234.jpg)'),
        meta.fields.filter((f) => ['docid', 'text', 'plate', 'phone', 'email'].includes(f.type)).map((f) => h('option', { value: f.key, selected: docF && f.key === docF.key }, `Sí, por «${f.label}»${f.type === 'docid' ? ' (12345678Z.jpg)' : ''}`)));
      const upInfo = h('span.muted.small', 'Ningún archivo subido.');
      let uploading = 0;
      const pickFiles = h('input', { type: 'file', multiple: true, accept: 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp,.pdf,.doc,.docx,.xls,.xlsx,.odt,.ods,.txt', hidden: true, onchange: async () => {
        const list = [...pickFiles.files]; pickFiles.value = '';
        if (!list.length) return;
        uploading++; importBtn2.disabled = true;
        let done = 0; const rejected = [];
        try {
          for (let i = 0; i < list.length; i += 15) {
            const fd = new FormData(); fd.append('token', p.token);
            for (const f of list.slice(i, i + 15)) fd.append('files', await shrinkPhoto(f), f.name.replace(/\.(png|webp|jpe?g|heic)$/i, (x) => (f.type.startsWith('image/') ? '.jpg' : x)));
            const r = await api(`/apps/${key}/import/files`, { method: 'POST', form: fd });
            done = Math.min(list.length, i + 15); rejected.push(...r.rejected);
            upInfo.textContent = `Subiendo… ${done} de ${list.length} · ${r.total} archivo${r.total === 1 ? '' : 's'} en total`;
            if (done >= list.length) upInfo.textContent = `✔ ${r.total} archivo${r.total === 1 ? '' : 's'} subido${r.total === 1 ? '' : 's'}${rejected.length ? ` · no admitidos: ${rejected.slice(0, 5).join(', ')}${rejected.length > 5 ? '…' : ''}` : ''}`;
          }
        } catch (e) { toastErr(e); upInfo.textContent = `Se han subido ${done} de ${list.length}.`; } finally { uploading--; importBtn2.disabled = false; }
      } });
      const filesBox = fileTargets.length ? h('div.card.card-pad.stack', h('strong', '📷 Fotos y documentos'),
        h('p.muted.small', `Sube las fotos (y documentos) de las ${meta.app.name.toLowerCase()}: puedes elegir muchas a la vez. Cada una se asocia a su fila por el nombre de archivo que ponga la columna ${fileTargets.map((t) => `«${t.label.replace(/ \(.*\)$/, '')}»`).join(' o ')}${imgTarget ? ' o, si no lo pone, por el DNI u otro dato (p. ej. 12345678Z.jpg)' : ''}. Las fotos grandes se reducen antes de subirlas.`),
        h('div.row', { style: { gap: '10px', alignItems: 'center', flexWrap: 'wrap' } }, h('button.btn', { type: 'button', onclick: () => pickFiles.click() }, '📷 Añadir fotos o archivos…'), pickFiles, upInfo),
        imgTarget ? h('div.field', { style: { margin: 0, maxWidth: '420px' } }, h('label', `Si la fila no trae foto, buscarla por el nombre del archivo`), photoMatch) : null) : null;
      const defCenter = h('select', meta.can_create_without_center ? h('option', { value: '' }, '— Sin centro —') : null, meta.centers.filter((c) => c.can_create).map((c) => h('option', { value: c.id, selected: String(st.center) === String(c.id) }, `${c.code ? c.code + ' · ' : ''}${c.name}`)));
      const matchSel = h('select', h('option', { value: '' }, 'No: crear siempre registros nuevos'), meta.fields.filter((f) => f.type !== 'password').map((f) => h('option', { value: f.key, selected: f.unique_value }, `Sí, si coincide «${f.label}»`)));
      const result = h('div');
      const run = async (dry) => {
        try {
          if (uploading) return toast('Espera a que terminen de subirse las fotos', 'error');
          const r = await api(`/apps/${key}/import/commit`, { method: 'POST', body: { token: p.token, mapping: sels.map((s) => s.value), default_center: defCenter.value || null, match_field: matchSel.value, dry_run: dry,
            value_map: valueMap, photo_match: fileTargets.length ? photoMatch.value : '' } });
          clear(result, h('div.result-box',
            h('div.row', h('span.chip.ok', `${r.created} altas`), h('span.chip', `${r.updated} modificaciones`), h('span.chip', `${r.skipped} sin cambios`), r.photos ? h('span.chip.ok', `📷 ${r.photos} fotos/archivos`) : null, r.errors.length ? h('span.chip.danger', `${r.errors.length} errores`) : null,
              dry ? h('strong', '(simulación: no se ha guardado nada)') : h('strong', '✔ Importación completada')),
            r.errors.length ? h('ul.small', r.errors.slice(0, 200).map((e) => h('li', e))) : null));
          if (!dry) { load(); onCountsChanged && onCountsChanged(); importBtn2.disabled = true; }
        } catch (e) { toastErr(e); }
      };
      const importBtn2 = h('button.btn.primary', { onclick: () => run(false) }, 'Importar');
      drawValues();
      clear(step,
        h('p', `${p.total} filas detectadas. Revisa a qué campo corresponde cada columna:`),
        h('div.table-wrap', h('table.map-table', h('thead', h('tr', h('th', 'Columna del fichero'), h('th', 'Ejemplo'), h('th', 'Campo destino'))),
          h('tbody', p.header.map((hd, i) => h('tr', h('td', h('strong', hd || `(col. ${i + 1})`)), h('td.muted.small', String(p.sample[0] ? p.sample[0][i] ?? '' : '').slice(0, 40)), h('td', sels[i])))))),
        h('div.two-col',
          meta.centers.length ? h('div.field', h('label', 'Centro por defecto (si no viene en el fichero)'), defCenter) : h('div'),
          h('div.field', h('label', '¿Actualizar registros existentes?'), matchSel)),
        valuesBox, filesBox,
        result,
        h('div.row', h('button.btn', { onclick: step1 }, '← Volver'), h('div.spacer'), h('button.btn', { onclick: () => run(true) }, '🔍 Simular'), importBtn2));
    }
    step1();
  }
  /** Foto para importar: si es grande, se reduce a 1600 px en JPEG (los documentos van tal cual). */
  async function shrinkPhoto(f) {
    if (!/^image\/(jpeg|png|webp)$/.test(f.type) || f.size < 900 * 1024) return f;
    try {
      const bmp = await createImageBitmap(f);
      const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const b = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
      return b || f;
    } catch { return f; }
  }

  // sin listado: devuelve cómo abrir sus formularios (el expediente de la ficha abre así las estancias)
  if (opts.headless) { opts.headless({ openRecord, meta }); return; }
  await load();
  // abrir un registro concreto al llegar (desde la bandeja de traspasos o desde un subapartado)
  if (!embedded) {
    try {
      const o = JSON.parse(sessionStorage.getItem('openRec') || 'null');
      if (o && o.app === key) { sessionStorage.removeItem('openRec'); openRecord({ id: o.id }, {}, { tab: o.tab || null }); }
      if (sessionStorage.getItem('autoImport') === key) { sessionStorage.removeItem('autoImport'); if (P.import) openImport(); }
    } catch { /* nada */ }
  }
}
