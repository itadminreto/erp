'use strict';
// Proveedores: igual que Clientes, pero para los gastos. Al guardar un gasto con un proveedor que no existe
// se pregunta si se guarda; al escribir su nombre o NIF se rellenan sus datos. La relación es la misma de Clientes
// (apps.client_sync), y además la app de gastos lleva la lectura de facturas (apps.doc_reader).
const { all, get, run } = require('./db');

const f = (key, label, type, width = 'md', extra = {}) => ({ key, label, type, width, show_in_list: 1, required: 0, unique_value: 0, height: 1, options: {}, ...extra });

/** Aplicación «Proveedores». Las claves nombre / dni / telefono son las que usa el mecanismo de Clientes. */
const PROVEEDORES = {
  format: 'erp-app-structure', version: 1,
  app: {
    key: 'proveedores', name: 'Proveedores', icon: '🏭', color: '#f59e0b', description: 'Empresas y profesionales que nos facturan (se guardan solos desde los gastos)',
    title_field: 'nombre', state_filter: 0,
    fields: [
      f('nombre', 'Nombre o razón social', 'text', 'lg', { required: 1 }),
      f('dni', 'NIF / CIF', 'docid', 'sm', { unique_value: 1, options: { allowed: ['cif', 'dni', 'nie', 'pas'] } }),
      f('telefono', 'Teléfono', 'phone', 'sm'), f('email', 'Email', 'email', 'md'), f('direccion', 'Dirección', 'text', 'lg'),
      f('iban', 'Cuenta (IBAN)', 'iban', 'md', { show_in_list: 0 }),
      f('categoria', 'Categoría habitual', 'text', 'sm', { show_in_list: 0, help: 'Para proponerla en sus gastos' }),
      f('notas', 'Notas', 'textarea', 'full', { show_in_list: 0, height: 2 }),
    ],
    form_layout: { items: [{ section: 'Proveedor' }, 'nombre', 'dni', 'telefono', 'email', 'direccion', { section: 'Pago y notas' }, 'iban', 'categoria', 'notas'] },
  },
};

/** Campos que necesita una app de gastos para guardar una factura (se añaden los que falten; nunca se quita nada). */
const INVOICE_FIELDS = [
  { role: 'proveedor', find: (x) => x.type === 'text' && /proveedor|emisor/i.test(x.key + ' ' + x.label), add: f('proveedor', 'Proveedor', 'text', 'md') },
  { role: 'nif', find: (x) => x.type === 'docid', add: f('nif_proveedor', 'NIF / CIF del proveedor', 'docid', 'sm', { show_in_list: 0, options: { allowed: ['cif', 'dni', 'nie', 'pas'] } }) },
  { role: 'numero', find: (x) => x.type === 'text' && /factura|n[uú]mero|num_?fra/i.test(x.key + ' ' + x.label), add: f('num_factura', 'Nº de factura', 'text', 'sm') },
  { role: 'fecha', find: (x) => x.type === 'date' && /fecha/i.test(x.key + ' ' + x.label), add: f('fecha', 'Fecha', 'date', 'sm') },
  { role: 'base', find: (x) => ['decimal', 'number', 'miles', 'importe'].includes(x.type) && /base/i.test(x.key + ' ' + x.label), add: f('base_imponible', 'Base imponible (€)', 'decimal', 'sm', { show_in_list: 0 }) },
  { role: 'iva', find: (x) => ['decimal', 'number', 'miles', 'importe'].includes(x.type) && /iva|cuota/i.test(x.key + ' ' + x.label), add: f('cuota_iva', 'IVA (€)', 'decimal', 'sm', { show_in_list: 0 }) },
  { role: 'total', find: (x) => ['decimal', 'number', 'miles', 'importe'].includes(x.type) && /importe|total/i.test(x.key + ' ' + x.label) && !/base|iva/i.test(x.key + ' ' + x.label), add: f('importe', 'Importe total (€)', 'decimal', 'sm') },
  { role: 'concepto', find: (x) => ['text', 'textarea'].includes(x.type) && /concepto|descrip/i.test(x.key + ' ' + x.label), add: null },
  { role: 'categoria', find: (x) => ['select', 'text'].includes(x.type) && /categor|tipo de gasto/i.test(x.key + ' ' + x.label), add: null },
  { role: 'archivo', find: (x) => x.type === 'file', add: f('factura', 'Factura (foto o PDF)', 'file', 'full', { show_in_list: 0 }) },
];

/** Crea «Proveedores» si no existe (permisos: los mismos que la app de gastos). */
async function ensureProveedoresApp(fromApp) {
  let prov = await get("SELECT id FROM apps WHERE `key` = 'proveedores'");
  if (prov) return { id: prov.id, created: false };
  await require('./structure').importStructure(PROVEEDORES);
  prov = await get("SELECT id FROM apps WHERE `key` = 'proveedores'");
  // común a todas las empresas: una sola ficha por proveedor (server/shared.js); sus documentos, de cada empresa
  await run('UPDATE apps SET shared_all = 1 WHERE id = ?', prov.id);
  if (fromApp) {
    for (const p of await all('SELECT * FROM role_permissions WHERE app_id = ?', fromApp.id)) {
      const cols = Object.keys(p).filter((k) => k.startsWith('can_') || k === 'only_own');
      await run(`INSERT INTO role_permissions (role_id, app_id, ${cols.join(',')}) VALUES (?,?,${cols.map(() => '?').join(',')})`, p.role_id, prov.id, ...cols.map((k) => p[k]));
    }
  }
  return { id: prov.id, created: true };
}

/**
 * Prepara una app de gastos para leer facturas: crea Proveedores, añade los campos que falten,
 * la enlaza con Proveedores (como Recados con Clientes) y guarda qué campo recibe cada dato de la factura.
 * Idempotente. Devuelve { added: [etiquetas], map, providers_created }.
 */
async function setupInvoiceApp(appId) {
  const app = await get('SELECT * FROM apps WHERE id = ?', appId);
  if (!app || app.parent_app_id) throw Object.assign(new Error('Elige una aplicación principal (no un subapartado)'), { status: 400 });
  if (app.key === 'proveedores') throw Object.assign(new Error('Proveedores ya lee facturas para dar de alta proveedores'), { status: 400 });
  const prov = await ensureProveedoresApp(app);
  let fields = await all('SELECT id, `key`, label, type, sort FROM fields WHERE app_id = ? AND active = 1 ORDER BY sort, id', app.id);
  const map = {}; const added = [];
  let sort = (await get('SELECT MAX(sort) m FROM fields WHERE app_id = ?', app.id)).m ?? -1;
  for (const spec of INVOICE_FIELDS) {
    const ex = fields.find((x) => spec.find(x) && !Object.values(map).includes(x.key));
    if (ex) { map[spec.role] = ex.key; continue; }
    if (!spec.add) continue;
    let key = spec.add.key; let n = 2;
    while (await get('SELECT id FROM fields WHERE app_id = ? AND `key` = ?', app.id, key)) key = `${spec.add.key}_${n++}`;
    const d = spec.add;
    await run('INSERT INTO fields (app_id, `key`, label, type, width, show_in_list, required, unique_value, height, options, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      app.id, key, d.label, d.type, d.width, d.show_in_list, 0, 0, 1, JSON.stringify(d.options || {}), ++sort);
    map[spec.role] = key; added.push(d.label);
    fields = await all('SELECT id, `key`, label, type, sort FROM fields WHERE app_id = ? AND active = 1 ORDER BY sort, id', app.id);
  }
  // diseño del formulario: si no tenía, uno ordenado (factura / importes / documento); si tenía, los campos nuevos van al final
  if (!app.form_layout) {
    const sec = (title, roles) => [{ section: title }, ...roles.map((r) => map[r]).filter(Boolean)];
    const used = new Set(Object.values(map));
    const rest = fields.map((x) => x.key).filter((k) => !used.has(k));
    const items = [...sec('Factura', ['fecha', 'proveedor', 'nif', 'numero']), ...sec('Gasto', ['concepto', 'categoria']), ...rest,
      ...sec('Importes', ['base', 'iva', 'total']), ...sec('Documento', ['archivo'])];
    await run('UPDATE apps SET form_layout = ? WHERE id = ?', JSON.stringify({ items }), app.id);
  }
  // enlace con Proveedores (si la app no está ya enlazada con otra, p. ej. Clientes)
  let cs = null; try { cs = app.client_sync ? JSON.parse(app.client_sync) : null; } catch { cs = null; }
  if (!cs || cs.app === 'proveedores') {
    const m = { nombre: map.proveedor, dni: map.nif }; Object.keys(m).forEach((k) => { if (!m[k]) delete m[k]; });
    await run('UPDATE apps SET client_sync = ? WHERE id = ?', JSON.stringify({ app: 'proveedores', link: null, map: m, noun: 'proveedor', icon: '🏭' }), app.id);
  }
  await run('UPDATE apps SET doc_reader = ? WHERE id = ?', JSON.stringify({ kind: 'invoice', map }), app.id);
  await require('./search').invalidateApp(app.id).catch(() => {});
  return { added, map, providers_created: prov.created };
}

/** Lo que se lee de una factura en la propia app Proveedores (para darlo de alta desde su factura). */
const SUPPLIER_READER = { kind: 'supplier', map: { nombre: 'nombre', nif: 'dni', telefono: 'telefono', email: 'email', direccion: 'direccion', categoria: 'categoria' } };

/** La app de gastos: la de clave «gastos» o, si no, la primera que se llame «Gastos…». */
async function findGastosApp() {
  return (await get("SELECT * FROM apps WHERE `key` = 'gastos' AND parent_app_id IS NULL"))
    || get("SELECT * FROM apps WHERE parent_app_id IS NULL AND active = 1 AND LOWER(name) LIKE 'gasto%' ORDER BY id LIMIT 1");
}

/**
 * Proveedores siempre existe (con la lectura de facturas para darlos de alta) y, si hay app de gastos, queda enlazada
 * con ella: al leer una factura en Gastos el proveedor nuevo se da de alta solo. Idempotente.
 */
async function ensureGastos() {
  const g = await findGastosApp();
  const from = g || (await get("SELECT * FROM apps WHERE `key` = 'clientes' AND parent_app_id IS NULL"));
  const prov = await ensureProveedoresApp(from);
  const pa = await get('SELECT doc_reader FROM apps WHERE id = ?', prov.id);
  if (!pa.doc_reader) await run('UPDATE apps SET doc_reader = ? WHERE id = ?', JSON.stringify(SUPPLIER_READER), prov.id);
  if (!g) return { providers_created: prov.created, gastos: null };
  return { ...(await setupInvoiceApp(g.id)), gastos: g.id };
}

/**
 * Alta de un proveedor leído de una factura (desde Gastos). Si ya existe (mismo NIF) no se toca.
 * Los datos pasan por la misma validación que el formulario. Devuelve { status: 'created'|'exists', id, number }.
 */
async function createFromInvoice(req, d, centerId) {
  const app = await get("SELECT * FROM apps WHERE `key` = 'proveedores' AND active = 1");
  if (!app) { const e = new Error('No existe la app Proveedores'); e.status = 400; throw e; }
  const nif = String(d.nif || '').toUpperCase().replace(/[\s-]/g, '');
  const ex = nif ? await findByNif(req.companyId, nif) : null;
  if (ex) return { status: 'exists', id: ex.id, number: ex.number, nombre: ex.nombre };
  const nombre = String(d.nombre || '').trim();
  if (!nombre) { const e = new Error('Falta el nombre del proveedor'); e.status = 400; throw e; }
  const { appFields, normalize } = require('./fields');
  const fields = await appFields(app.id);
  const data = {};
  for (const [k, v] of Object.entries({ nombre, dni: nif, telefono: d.telefono, email: d.email, direccion: d.direccion, categoria: d.categoria })) {
    const f = fields.find((x) => x.key === k);
    if (!f || v === undefined || v === null || String(v).trim() === '') continue;
    try { data[k] = normalize(f, String(v).trim(), {}); } catch { /* dato leído no válido: se deja vacío */ }
  }
  if (!data.nombre) data.nombre = nombre.slice(0, 200);
  const { nextNumber } = require('./db');
  const number = await nextNumber(app.id, req.companyId);
  const id = Number((await run('INSERT INTO records (app_id, company_id, number, center_id, data, created_by, updated_by) VALUES (?,?,?,?,?,?,?)',
    app.id, req.companyId, number, (!require('./shared').isShared(app) && centerId) || null, JSON.stringify(data), req.user.id, req.user.id)).lastInsertRowid);
  await require('./audit').audit(req, { entity: 'record', entityId: id, action: 'create', appId: app.id, companyId: req.companyId, summary: `Alta desde una factura leída en ${req.appDef.name} · Nº ${number}` });
  return { status: 'created', id, number, nombre: data.nombre };
}

/** Proveedor por NIF (de la empresa activa; si Proveedores es común, de cualquiera). */
async function findByNif(companyId, nif) {
  if (!nif) return null;
  const app = await get("SELECT id, shared_all FROM apps WHERE `key` = 'proveedores' AND active = 1");
  if (!app) return null;
  const r = await get(`SELECT id, number, data FROM records WHERE app_id = ? AND ${require('./shared').coEq(app)} AND deleted_at IS NULL
    AND UPPER(REPLACE(REPLACE(JSON_VALUE(data, '$.dni'), '-', ''), ' ', '')) = ? ORDER BY id DESC LIMIT 1`, app.id, companyId, String(nif).toUpperCase().replace(/[\s-]/g, ''));
  if (!r) return null;
  let d = {}; try { d = JSON.parse(r.data || '{}'); } catch { d = {}; }
  return { id: r.id, number: r.number, nombre: d.nombre || '', categoria: d.categoria || '' };
}

/**
 * Cifras de la pantalla de Proveedores (como las tarjetas del Inicio) y los datos de cada tarjeta de proveedor
 * (`ids`: los de la página que se ve). Todo con los permisos del usuario en la empresa: los proveedores que ve y,
 * si ve su apartado de documentos, cuántos tiene, el último y lo facturado este año (tipo «Factura…»).
 */
async function board(req, ids) {
  const { grantsFor, sqlFilter, permAppId } = require('./auth');
  const { appFields } = require('./fields');
  const prov = req.appDef;
  const f = sqlFilter(req.grants, 'view', req.user);
  const out = { suppliers: Number((await get(`SELECT COUNT(*) n FROM records r WHERE r.app_id = ? AND ${require('./shared').coEq(prov, 'r')} AND r.parent_id IS NULL AND r.deleted_at IS NULL AND ${f.sql}`,
    prov.id, req.companyId, ...f.params)).n), docs: null, per: {} };
  const pend = await get(`SELECT COUNT(*) n FROM mail_docs WHERE status = 'pending' AND company_id = ? ${req.user.is_superadmin ? '' : 'AND user_id = ?'}`,
    req.companyId, ...(req.user.is_superadmin ? [] : [req.user.id]));
  out.pending_mail = Number(pend.n);
  out.shared = require('./shared').isShared(prov);
  // posibles repetidos (mismo nombre sin CIF que los distinga, o mismo CIF con otro nombre): los junta un super admin
  if (out.shared && req.user.is_superadmin) out.dups = (await require('./shared').nameDups(prov)).length;
  const kids = await all('SELECT * FROM apps WHERE parent_app_id = ? AND active = 1 ORDER BY (`key` = ?) DESC, sort, id', prov.id, 'proveedores_documentos');
  let docs = null, kf = [];
  for (const k of kids) { kf = (await appFields(k.id)).filter((x) => x.active !== 0); if (kf.some((x) => x.type === 'file')) { docs = k; break; } }
  if (!docs) return out;
  let g = await grantsFor(req.user, req.companyId, permAppId(docs));
  if (require('./shared').isShared(prov)) g = require('./shared').flatGrants(g);
  if (!g.view.length) return out;
  const { tipoF, dateF, amtF } = require('./maildocs').docFields(kf, docs);
  const ok = (x) => x && /^[a-z][a-z0-9_]{0,49}$/.test(x.key);
  const dv = ok(dateF) ? `COALESCE(JSON_VALUE(d.data, '$.${dateF.key}'), DATE(d.created_at))` : 'DATE(d.created_at)';
  const tv = ok(tipoF) ? `COALESCE(JSON_VALUE(d.data, '$.${tipoF.key}'), '')` : "''";
  const av = ok(amtF) ? `CAST(NULLIF(JSON_VALUE(d.data, '$.${amtF.key}'), '') AS DECIMAL(14,2))` : 'NULL';
  const isInv = ok(tipoF) ? `${tv} LIKE 'factura%'` : '1';
  const fd = sqlFilter(g, 'view', req.user, 'd');
  const base = `FROM records d JOIN records p ON p.id = d.parent_id AND p.deleted_at IS NULL WHERE d.app_id = ? AND d.company_id = ? AND d.deleted_at IS NULL AND ${fd.sql}`;
  const bp = [docs.id, req.companyId, ...fd.params];
  const k = await get(`SELECT SUM(${dv} >= DATE_FORMAT(CURDATE(), '%Y-%m-01')) month_n, SUM(CASE WHEN ${isInv} AND YEAR(${dv}) = YEAR(CURDATE()) THEN ${av} END) year_total,
    SUM(${isInv} AND YEAR(${dv}) = YEAR(CURDATE())) year_n ${base}`, ...bp);
  out.docs = { key: docs.key, name: docs.name, month: Number(k.month_n || 0), year_total: Number(k.year_total || 0), year_invoices: Number(k.year_n || 0), amounts: !!ok(amtF) };
  const want = [...new Set(ids)].slice(0, 200);
  if (!want.length) return out;
  const ph = want.map(() => '?').join(',');
  for (const r of await all(`SELECT d.parent_id pid, COUNT(*) n, SUM(CASE WHEN ${isInv} AND YEAR(${dv}) = YEAR(CURDATE()) THEN ${av} END) year_total ${base} AND d.parent_id IN (${ph}) GROUP BY d.parent_id`, ...bp, ...want)) {
    out.per[r.pid] = { docs: Number(r.n), year_total: Number(r.year_total || 0) };
  }
  for (const r of await all(`SELECT pid, tipo, fecha FROM (SELECT d.parent_id pid, ${tv} tipo, ${dv} fecha, ROW_NUMBER() OVER (PARTITION BY d.parent_id ORDER BY ${dv} DESC, d.id DESC) rn
    ${base} AND d.parent_id IN (${ph})) x WHERE rn = 1`, ...bp, ...want)) {
    if (out.per[r.pid]) out.per[r.pid].last = { tipo: r.tipo || '', fecha: r.fecha ? String(r.fecha instanceof Date ? r.fecha.toISOString() : r.fecha).slice(0, 10) : '' };
  }
  return out;
}

/**
 * Cifras de la pantalla de Gastos (la app con lectura de facturas): gastado este mes (y el anterior, para comparar),
 * este año, IVA soportado, el proveedor al que más se ha pagado este año y los gastos del año sin la factura adjunta.
 * Con los permisos del usuario en la empresa. Los campos son los que la preparación de Gastos apuntó (doc_reader.map).
 */
async function expenseBoard(req, map) {
  const { sqlFilter } = require('./auth');
  const keys = new Set(req.fields.filter((x) => x.active !== 0).map((x) => x.key));
  const k = (role) => (map[role] && keys.has(map[role]) && /^[a-z][a-z0-9_]{0,49}$/.test(map[role]) ? map[role] : null);
  const num = (key) => `CAST(NULLIF(JSON_VALUE(r.data, '$.${key}'), '') AS DECIMAL(14,2))`;
  const amt = k('total') ? num(k('total')) : k('base') ? `(COALESCE(${num(k('base'))}, 0) + COALESCE(${k('iva') ? num(k('iva')) : '0'}, 0))` : null;
  const dv = k('fecha') ? `COALESCE(JSON_VALUE(r.data, '$.${k('fecha')}'), DATE(r.created_at))` : 'DATE(r.created_at)';
  const f = sqlFilter(req.grants, 'view', req.user);
  const base = `FROM records r WHERE r.app_id = ? AND r.company_id = ? AND r.parent_id IS NULL AND r.deleted_at IS NULL AND ${f.sql}`;
  const bp = [req.appDef.id, req.companyId, ...f.params];
  const inMonth = `${dv} >= DATE_FORMAT(CURDATE(), '%Y-%m-01') AND ${dv} < DATE_FORMAT(CURDATE() + INTERVAL 1 MONTH, '%Y-%m-01')`;
  const prevMonth = `${dv} >= DATE_FORMAT(CURDATE() - INTERVAL 1 MONTH, '%Y-%m-01') AND ${dv} < DATE_FORMAT(CURDATE(), '%Y-%m-01')`;
  const inYear = `YEAR(${dv}) = YEAR(CURDATE())`;
  const a = amt || '0';
  const noFile = k('archivo') ? `COALESCE(SUM(${inYear} AND COALESCE(JSON_LENGTH(r.data, '$.${k('archivo')}'), 0) = 0), 0)` : 'NULL';
  const row = await get(`SELECT SUM(CASE WHEN ${inMonth} THEN ${a} END) month_total, SUM(${inMonth}) month_n, SUM(CASE WHEN ${prevMonth} THEN ${a} END) prev_total,
    SUM(CASE WHEN ${inYear} THEN ${a} END) year_total, SUM(${inYear}) year_n, ${k('iva') ? `COALESCE(SUM(CASE WHEN ${inYear} THEN ${num(k('iva'))} END), 0)` : 'NULL'} year_iva,
    ${noFile} no_file ${base}`, ...bp);
  const out = { kind: 'gastos', amounts: !!amt, month: { total: Number(row.month_total || 0), n: Number(row.month_n || 0), prev: Number(row.prev_total || 0) },
    year: { total: Number(row.year_total || 0), n: Number(row.year_n || 0), iva: row.year_iva === null ? null : Number(row.year_iva || 0) },
    no_file: row.no_file === null ? null : Number(row.no_file || 0), top: null, file_key: k('archivo') };
  if (k('proveedor') && amt) {
    const pv = `TRIM(JSON_VALUE(r.data, '$.${k('proveedor')}'))`;
    const t = await get(`SELECT ${pv} name, SUM(${amt}) total, COUNT(*) n ${base} AND ${inYear} AND COALESCE(${pv}, '') <> '' GROUP BY ${pv} ORDER BY total DESC LIMIT 1`, ...bp);
    if (t) out.top = { name: t.name, total: Number(t.total || 0), n: Number(t.n) };
  }
  return out;
}

module.exports = { board, expenseBoard, PROVEEDORES, SUPPLIER_READER, setupInvoiceApp, ensureGastos, ensureProveedoresApp, findByNif, findGastosApp, createFromInvoice };
