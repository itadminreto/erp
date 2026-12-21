'use strict';
// TPV: venta en mostrador con tickets (facturas simplificadas), devoluciones sobre las líneas de un ticket
// (tickets rectificativos), apertura y cierre de caja, y exportación del día para el asiento contable.
//
// Permisos: los de la aplicación «TPV» (clave tpv) en Roles y políticas, por centro del terminal:
//   Ver       → consultar tickets y cierres de caja
//   Crear     → vender, abrir y cerrar la caja
//   Editar    → hacer devoluciones y configurar terminales y cuentas contables
//   Exportar  → exportar tickets, resumen y asiento contable
// Los artículos son una aplicación normal del ERP («Artículos», clave tpv_articulos).
//
// Los tickets no se modifican ni se borran: un error se corrige con una devolución. Cada ticket lleva la numeración
// por serie y año sin huecos y la huella encadenada con el anterior de la empresa (SHA-256, con los datos del registro
// de alta de VeriFactu). No se envía nada a la AEAT: la empresa está en el SII; queda preparado por si un día hace falta.
const express = require('express');
const crypto = require('crypto');
const { all, get, run, tx, sqlDate } = require('./db');
const { grantsFor, can } = require('./auth');
const { audit } = require('./audit');
const { toCSV } = require('./csv');
const C = require('./tpvcalc');

const TZ = 'Europe/Madrid';
const ART_APP = 'tpv_articulos';
const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const parse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
const localDate = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: TZ }); // AAAA-MM-DD
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const IN = (a) => a.map(() => '?').join(','); // marcadores para «IN (…)»

/** «2026-12-21T10:30:00+01:00» (hora de Madrid con su desfase), como pide el registro de VeriFactu. */
function isoMadrid(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const off = Math.round((local - Math.floor(d.getTime() / 1000) * 1000) / 60000);
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0'); const mm = String(Math.abs(off) % 60).padStart(2, '0');
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${off < 0 ? '-' : '+'}${hh}:${mm}`;
}
const amt = (n) => C.r2(n).toFixed(2); // importes de la huella: con punto y dos decimales
const es = (n) => C.r2(n).toFixed(2).replace('.', ','); // importes del CSV: con coma (Excel en español)

/**
 * Huella del registro de alta (VeriFactu): SHA-256 en hexadecimal (mayúsculas) de
 * IDEmisorFactura=…&NumSerieFactura=…&FechaExpedicionFactura=dd-mm-aaaa&TipoFactura=…&CuotaTotal=…&ImporteTotal=…&Huella=<anterior>&FechaHoraHusoGenRegistro=…
 */
function fingerprint({ nif, code, date, type, tax, total, prev, ts }) {
  const [y, m, d] = date.split('-');
  const s = `IDEmisorFactura=${String(nif || '').trim().toUpperCase()}&NumSerieFactura=${code}&FechaExpedicionFactura=${d}-${m}-${y}`
    + `&TipoFactura=${type}&CuotaTotal=${amt(tax)}&ImporteTotal=${amt(total)}&Huella=${prev || ''}&FechaHoraHusoGenRegistro=${ts}`;
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex').toUpperCase();
}

const DEFAULT_ACCOUNTS = {
  efectivo: '570000', tarjeta: '572000', bizum: '572000', otro: '572000',
  ventas: { 21: '700000', 10: '700000', 4: '700000', 0: '700000' },
  iva: { 21: '477000', 10: '477000', 4: '477000', 0: '477000' },
};

// ------------------------------------------------------------------------------------------------ tablas
async function ensureTables(pool) {
  const q = (s) => pool.query(s);
  await q(`CREATE TABLE IF NOT EXISTS tpv_terminals (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL, center_id INT NULL,
    name VARCHAR(100) NOT NULL,
    serie VARCHAR(10) NOT NULL,
    footer VARCHAR(500) NULL,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_tpv_serie (company_id, serie)
  )`);
  await q(`CREATE TABLE IF NOT EXISTS tpv_counters (
    company_id INT NOT NULL, serie VARCHAR(12) NOT NULL, year SMALLINT NOT NULL, last INT NOT NULL DEFAULT 0,
    PRIMARY KEY (company_id, serie, year)
  )`);
  await q(`CREATE TABLE IF NOT EXISTS tpv_chain (
    company_id INT PRIMARY KEY, last_hash CHAR(64) NULL, last_ticket_id INT NULL
  )`);
  await q(`CREATE TABLE IF NOT EXISTS tpv_sessions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    terminal_id INT NOT NULL,
    opened_by INT NULL, opened_by_name VARCHAR(200), opened_at DATETIME NOT NULL,
    opening_cash DECIMAL(12,2) NOT NULL DEFAULT 0,
    closed_by INT NULL, closed_by_name VARCHAR(200), closed_at DATETIME NULL,
    expected_cash DECIMAL(12,2) NULL, counted_cash DECIMAL(12,2) NULL,
    notes VARCHAR(1000) NULL, summary LONGTEXT NULL,
    KEY ix_tpv_sess (terminal_id, closed_at)
  )`);
  await q(`CREATE TABLE IF NOT EXISTS tpv_tickets (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL, center_id INT NULL, terminal_id INT NOT NULL, session_id INT NOT NULL,
    kind VARCHAR(10) NOT NULL DEFAULT 'sale',            -- sale (F2, factura simplificada) | return (R5, rectificativa de simplificada)
    serie VARCHAR(12) NOT NULL, year SMALLINT NOT NULL, number INT NOT NULL, code VARCHAR(30) NOT NULL,
    issued_at DATETIME NOT NULL, issued_date DATE NOT NULL,
    user_id INT NULL, user_name VARCHAR(200),
    total DECIMAL(12,2) NOT NULL, base DECIMAL(12,2) NOT NULL, tax DECIMAL(12,2) NOT NULL, taxes TEXT NOT NULL,
    original_id INT NULL, reason VARCHAR(300) NULL,
    prev_hash CHAR(64) NULL, hash CHAR(64) NOT NULL, hash_ts VARCHAR(30) NOT NULL,
    UNIQUE KEY uq_tpv_num (company_id, serie, year, number),
    UNIQUE KEY uq_tpv_code (company_id, code),
    KEY ix_tpv_date (company_id, issued_date),
    KEY ix_tpv_orig (original_id)
  )`);
  await q(`CREATE TABLE IF NOT EXISTS tpv_lines (
    id INT AUTO_INCREMENT PRIMARY KEY,
    ticket_id INT NOT NULL, line_no SMALLINT NOT NULL,
    article_id INT NULL, code VARCHAR(60) NULL, description VARCHAR(200) NOT NULL, family VARCHAR(100) NULL,
    qty DECIMAL(10,3) NOT NULL, price DECIMAL(12,4) NOT NULL, discount DECIMAL(5,2) NOT NULL DEFAULT 0,
    vat DECIMAL(5,2) NOT NULL, total DECIMAL(12,2) NOT NULL,
    orig_line_id INT NULL,
    KEY ix_tpv_lines (ticket_id), KEY ix_tpv_lines_orig (orig_line_id)
  )`);
  await q(`CREATE TABLE IF NOT EXISTS tpv_payments (
    id INT AUTO_INCREMENT PRIMARY KEY,
    ticket_id INT NOT NULL, method VARCHAR(20) NOT NULL,
    amount DECIMAL(12,2) NOT NULL, given DECIMAL(12,2) NULL, change_given DECIMAL(12,2) NULL,
    KEY ix_tpv_pay (ticket_id)
  )`);
}

// ------------------------------------------------------------------------------------------------ apps y roles
const P = (v, c = 0, e = 0, more = {}) => ({ view: v, create: c, edit: e, ...more });
const ARTICULOS = {
  format: 'erp-app-structure', version: 1,
  app: {
    key: ART_APP, name: 'Artículos', icon: '🏷', color: '#0891b2', title_field: 'nombre',
    description: 'Catálogo del TPV: nombre, foto o color, familia, código de barras, precio con IVA y existencias',
    fields: [
      { key: 'nombre', label: 'Nombre', type: 'text', required: 1, width: 'lg' },
      { key: 'codigo', label: 'Código de barras o referencia', type: 'text', width: 'md', help: 'Con el lector de códigos, pásalo por aquí. También vale una referencia corta para escribirla en el TPV.' },
      { key: 'familia', label: 'Familia', type: 'select', width: 'sm', options: { choices: ['General', 'Bebidas', 'Comida', 'Ropa', 'Hogar', 'Libros', 'Otros'],
          colors: { General: '#6366f1', Bebidas: '#0ea5e9', Comida: '#f59e0b', Ropa: '#ec4899', Hogar: '#10b981', Libros: '#8b5cf6', Otros: '#64748b' }, default: 'General' },
        help: 'Agrupa los botones del TPV. Las familias y su color se cambian en Apps y campos.' },
      { key: 'precio', label: 'Precio de venta (IVA incluido)', type: 'importe', required: 1, width: 'sm' },
      { key: 'iva', label: 'IVA %', type: 'select', width: 'sm', options: { choices: ['21', '10', '4', '0'], default: '21' } },
      { key: 'activo', label: 'A la venta', type: 'checkbox', width: 'sm', options: { default: true } },
      { key: 'foto', label: 'Foto', type: 'image', width: 'sm', show_in_list: 0 },
      { key: 'color', label: 'Color del botón (si no tiene foto)', type: 'color', width: 'sm', show_in_list: 0 },
      { key: 'control_stock', label: 'Controlar existencias', type: 'checkbox', width: 'sm', show_in_list: 0 },
      { key: 'stock', label: 'Existencias', type: 'number', width: 'sm', help: 'Si se controlan, el TPV las resta al vender y las suma al devolver.' },
      { key: 'observaciones', label: 'Observaciones', type: 'textarea', width: 'full', show_in_list: 0 },
    ],
  },
};
const TPV_APP = {
  format: 'erp-app-structure', version: 1,
  app: { key: 'tpv', name: 'TPV', icon: '🛒', color: '#16a34a', description: 'Venta en mostrador: tickets, devoluciones, caja y exportación para la contabilidad', fields: [] },
};
const ROLES = [
  ['TPV · Cajero/a', 'Vender, abrir y cerrar la caja y consultar los tickets. Ve los artículos.', { tpv: P(1, 1), [ART_APP]: P(1) }],
  ['TPV · Encargado/a', 'Todo el TPV: vender, devoluciones, terminales, cuentas contables y exportación; y mantener los artículos.',
    { tpv: P(1, 1, 1, { export: 1 }), [ART_APP]: P(1, 1, 1, { delete: 1, import: 1, export: 1, view_history: 1 }) }],
];

async function install() {
  const { importStructure } = require('./structure');
  const { PERMS } = require('./auth');
  await importStructure(ARTICULOS);
  await importStructure(TPV_APP);
  for (const [name, desc, perms] of ROLES) {
    const ex = await get('SELECT id FROM roles WHERE name = ? AND deleted_at IS NULL', name);
    const roleId = ex ? ex.id : Number((await run('INSERT INTO roles (name, description) VALUES (?,?)', name, desc)).lastInsertRowid);
    for (const [appKey, p] of Object.entries(perms)) {
      const app = await get('SELECT id FROM apps WHERE `key` = ?', appKey);
      if (!app || await get('SELECT 1 x FROM role_permissions WHERE role_id = ? AND app_id = ?', roleId, app.id)) continue;
      const cols = PERMS.filter((k) => p[k]).map((k) => 'can_' + k);
      await run(`INSERT INTO role_permissions (role_id, app_id${cols.map((c) => ', ' + c).join('')}) VALUES (?, ?${cols.map(() => ', 1').join('')})`, roleId, app.id);
    }
  }
}

// ------------------------------------------------------------------------------------------------ ayudas
async function ctx(req) {
  const app = await get("SELECT id, active FROM apps WHERE `key` = 'tpv'");
  if (!app || !app.active) throw httpError(404, 'El TPV no está activado');
  if (!req.companyId) throw httpError(400, 'No tienes ninguna empresa asignada');
  const grants = await grantsFor(req.user, req.companyId, app.id);
  const art = await get('SELECT id FROM apps WHERE `key` = ? AND active = 1', ART_APP);
  return { appId: app.id, grants, art };
}
const canAt = (c, perm, req, centerId) => can(c.grants, perm, req.user, { center_id: centerId ?? null });
const anyGrant = (c, perm) => (c.grants[perm] || []).length > 0;
function need(c, perm, req, centerId, msg) { if (!canAt(c, perm, req, centerId)) throw httpError(403, msg || 'No tienes permiso para esto en el TPV de este centro'); }

async function terminal(c, req, id) {
  const t = await get('SELECT * FROM tpv_terminals WHERE id = ? AND company_id = ?', Number(id), req.companyId);
  if (!t) throw httpError(404, 'Terminal no encontrado');
  return t;
}
async function accounts(companyId) {
  const r = await get('SELECT value FROM settings WHERE `key` = ?', `tpv_cuentas_${companyId}`);
  const v = parse(r && r.value, {});
  return { ...DEFAULT_ACCOUNTS, ...v, ventas: { ...DEFAULT_ACCOUNTS.ventas, ...(v.ventas || {}) }, iva: { ...DEFAULT_ACCOUNTS.iva, ...(v.iva || {}) } };
}
const openSession = (terminalId) => get('SELECT * FROM tpv_sessions WHERE terminal_id = ? AND closed_at IS NULL ORDER BY id DESC LIMIT 1', terminalId);

/** Siguiente número de la serie en el año (bloquea la fila hasta terminar la transacción). */
async function nextNumber(companyId, serie, year) {
  await run('INSERT IGNORE INTO tpv_counters (company_id, serie, year, last) VALUES (?,?,?,0)', companyId, serie, year);
  const r = await get('SELECT last FROM tpv_counters WHERE company_id = ? AND serie = ? AND year = ? FOR UPDATE', companyId, serie, year);
  const n = r.last + 1;
  await run('UPDATE tpv_counters SET last = ? WHERE company_id = ? AND serie = ? AND year = ?', n, companyId, serie, year);
  return n;
}

/** Guarda un ticket con sus líneas y pagos (dentro de una transacción): numeración, huella encadenada y existencias. */
async function saveTicket(req, { term, session, kind, lines, payments, original = null, reason = null }) {
  const sums = C.totals(lines);
  const now = new Date();
  const date = localDate(now); const year = Number(date.slice(0, 4));
  const serie = kind === 'return' ? term.serie + 'R' : term.serie;
  const number = await nextNumber(req.companyId, serie, year);
  const code = `${serie}-${year}-${String(number).padStart(6, '0')}`;
  const company = await get('SELECT cif FROM companies WHERE id = ?', req.companyId);
  await run('INSERT IGNORE INTO tpv_chain (company_id) VALUES (?)', req.companyId);
  const chain = await get('SELECT last_hash FROM tpv_chain WHERE company_id = ? FOR UPDATE', req.companyId);
  const ts = isoMadrid(now);
  const hash = fingerprint({ nif: company && company.cif, code, date, type: kind === 'return' ? 'R5' : 'F2', tax: sums.tax, total: sums.total, prev: chain.last_hash, ts });
  const id = Number((await run(`INSERT INTO tpv_tickets (company_id, center_id, terminal_id, session_id, kind, serie, year, number, code, issued_at, issued_date,
      user_id, user_name, total, base, tax, taxes, original_id, reason, prev_hash, hash, hash_ts) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  req.companyId, term.center_id, term.id, session.id, kind, serie, year, number, code, sqlDate(now), date,
  req.user.id, req.user.name, sums.total, sums.base, sums.tax, JSON.stringify(sums.taxes), original ? original.id : null, reason, chain.last_hash, hash, ts)).lastInsertRowid);
  await run('UPDATE tpv_chain SET last_hash = ?, last_ticket_id = ? WHERE company_id = ?', hash, id, req.companyId);
  let n = 0;
  for (const l of lines) {
    await run(`INSERT INTO tpv_lines (ticket_id, line_no, article_id, code, description, family, qty, price, discount, vat, total, orig_line_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, id, ++n, l.article_id || null, l.code || null, l.description, l.family || null, l.qty, l.price, l.discount || 0, l.vat, l.total, l.orig_line_id || null);
    // existencias: se restan al vender y se suman al devolver (solo si el artículo las controla)
    if (l.article_id) {
      await run(`UPDATE records SET data = JSON_SET(data, '$.stock', CAST(COALESCE(CAST(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.stock')), 'null') AS DECIMAL(12,3)), 0) - ? AS DOUBLE)),
        search_text = NULL WHERE id = ? AND JSON_VALUE(data, '$.control_stock') IN ('true', '1')`, l.qty, l.article_id);
    }
  }
  for (const p of payments) {
    await run('INSERT INTO tpv_payments (ticket_id, method, amount, given, change_given) VALUES (?,?,?,?,?)', id, p.method, p.amount, p.given ?? null, p.change ?? null);
  }
  return { id, code, total: sums.total };
}

function cleanPayments(payments, total) {
  const list = (Array.isArray(payments) ? payments : []).map((p) => {
    const method = String(p.method || '');
    if (!C.METHODS[method]) throw httpError(400, 'Forma de pago no válida');
    const amount = C.r2(p.amount);
    if (!Number.isFinite(amount)) throw httpError(400, 'Importe de pago no válido');
    const given = p.given === undefined || p.given === null || p.given === '' ? null : C.r2(p.given);
    if (given !== null && (method !== 'efectivo' || given < amount)) throw httpError(400, 'El dinero entregado no cubre el importe');
    return { method, amount, given, change: given !== null ? C.r2(given - amount) : null };
  }).filter((p) => p.amount !== 0);
  if (!list.length && total !== 0) throw httpError(400, 'Falta la forma de pago');
  const paid = C.r2(list.reduce((s, p) => s + p.amount, 0));
  if (Math.abs(paid - total) > 0.004) throw httpError(400, `Los pagos (${C.money(paid)}) no coinciden con el total (${C.money(total)})`);
  return list;
}

/** Líneas devueltas por línea original: { orig_line_id: { qty, total } } (cantidades y totales en positivo). */
async function returnedOf(ticketId) {
  const rows = await all(`SELECT l.orig_line_id id, -SUM(l.qty) qty, -SUM(l.total) total FROM tpv_lines l JOIN tpv_tickets t ON t.id = l.ticket_id
    WHERE t.original_id = ? AND l.orig_line_id IS NOT NULL GROUP BY l.orig_line_id`, ticketId);
  return Object.fromEntries(rows.map((r) => [r.id, { qty: Number(r.qty), total: Number(r.total) }]));
}

async function ticketFull(id, companyId) {
  const t = await get(`SELECT t.*, tm.name terminal_name, tm.footer, c.name center_name, o.code original_code, o.issued_at original_issued_at
    FROM tpv_tickets t JOIN tpv_terminals tm ON tm.id = t.terminal_id LEFT JOIN centers c ON c.id = t.center_id LEFT JOIN tpv_tickets o ON o.id = t.original_id
    WHERE t.id = ? AND t.company_id = ?`, id, companyId);
  if (!t) return null;
  t.taxes = parse(t.taxes, []);
  t.lines = await all('SELECT * FROM tpv_lines WHERE ticket_id = ? ORDER BY line_no', id);
  t.payments = await all('SELECT method, amount, given, change_given FROM tpv_payments WHERE ticket_id = ? ORDER BY id', id);
  if (t.kind === 'sale') {
    const ret = await returnedOf(id);
    t.lines.forEach((l) => { l.returned = ret[l.id] ? ret[l.id].qty : 0; l.returned_total = ret[l.id] ? ret[l.id].total : 0; });
    t.returns = await all('SELECT id, code, issued_at, total FROM tpv_tickets WHERE original_id = ? ORDER BY id', id);
  }
  t.company = await get('SELECT name, cif, address, phone, email FROM companies WHERE id = ?', companyId);
  return t;
}

/** Resumen de una caja: tickets, devoluciones, cobros por forma de pago e IVA. */
async function sessionSummary(s) {
  const tickets = await all('SELECT id, kind, total, taxes FROM tpv_tickets WHERE session_id = ?', s.id);
  const pays = await all('SELECT p.method, SUM(p.amount) amount FROM tpv_payments p JOIN tpv_tickets t ON t.id = p.ticket_id WHERE t.session_id = ? GROUP BY p.method', s.id);
  const methods = Object.fromEntries(Object.keys(C.METHODS).map((m) => [m, 0]));
  pays.forEach((p) => { methods[p.method] = C.r2(p.amount); });
  const taxes = {};
  for (const t of tickets) for (const x of parse(t.taxes, [])) {
    const k = String(x.rate); taxes[k] = taxes[k] || { rate: x.rate, base: 0, tax: 0, total: 0 };
    taxes[k].base = C.r2(taxes[k].base + x.base); taxes[k].tax = C.r2(taxes[k].tax + x.tax); taxes[k].total = C.r2(taxes[k].total + x.total);
  }
  const sales = tickets.filter((t) => t.kind === 'sale'); const rets = tickets.filter((t) => t.kind === 'return');
  return {
    sales: sales.length, sales_total: C.r2(sales.reduce((a, t) => a + t.total, 0)),
    returns: rets.length, returns_total: C.r2(rets.reduce((a, t) => a + t.total, 0)),
    total: C.r2(tickets.reduce((a, t) => a + t.total, 0)), methods,
    taxes: Object.values(taxes).sort((a, b) => b.rate - a.rate),
    opening_cash: Number(s.opening_cash), expected_cash: C.r2(Number(s.opening_cash) + methods.efectivo),
  };
}

// ------------------------------------------------------------------------------------------------ rutas
const router = express.Router();

router.get('/config', wrap(async (req, res) => {
  const c = await ctx(req);
  if (!['view', 'create', 'edit', 'export'].some((p) => anyGrant(c, p))) throw httpError(403, 'No tienes acceso al TPV');
  const terms = await all(`SELECT t.*, ce.name center_name FROM tpv_terminals t LEFT JOIN centers ce ON ce.id = t.center_id
    WHERE t.company_id = ? ORDER BY t.active DESC, t.name`, req.companyId);
  const visible = terms.filter((t) => ['view', 'create', 'edit', 'export'].some((p) => canAt(c, p, req, t.center_id)))
    .map((t) => ({ ...t, can: { sell: canAt(c, 'create', req, t.center_id), ret: canAt(c, 'edit', req, t.center_id), view: canAt(c, 'view', req, t.center_id), export: canAt(c, 'export', req, t.center_id), config: canAt(c, 'edit', req, t.center_id) } }));
  const fam = c.art ? await get("SELECT options FROM fields WHERE app_id = ? AND `key` = 'familia'", c.art.id) : null;
  const fo = parse(fam && fam.options, {});
  const centers = (await all('SELECT id, name FROM centers WHERE company_id = ? AND deleted_at IS NULL AND active = 1 ORDER BY name', req.companyId))
    .filter((ce) => canAt(c, 'edit', req, ce.id));
  res.json({
    terminals: visible,
    can: { config: anyGrant(c, 'edit'), export: anyGrant(c, 'export'), sell: anyGrant(c, 'create'), ret: anyGrant(c, 'edit') },
    config_centers: centers, can_config_without_center: canAt(c, 'edit', req, null),
    company: await get('SELECT name, cif, address, phone, email FROM companies WHERE id = ?', req.companyId),
    families: (fo.choices || []).map((n) => ({ name: n, color: (fo.colors || {})[n] || null })),
    accounts: anyGrant(c, 'edit') || anyGrant(c, 'export') ? await accounts(req.companyId) : null,
    articles_app: c.art ? ART_APP : null,
  });
}));

router.get('/articles', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.query.terminal);
  need(c, 'create', req, t.center_id);
  if (!c.art) return res.json([]);
  const rows = await all(`SELECT id, center_id, data FROM records WHERE app_id = ? AND company_id = ? AND deleted_at IS NULL AND (center_id IS NULL OR center_id <=> ?)`,
    c.art.id, req.companyId, t.center_id);
  const out = [];
  for (const r of rows) {
    const d = parse(r.data, {});
    if (d.activo === false || d.activo === 0 || d.activo === '0') continue;
    const foto = Array.isArray(d.foto) && d.foto[0] && d.foto[0].id ? `/api/apps/${ART_APP}/records/${r.id}/files/${d.foto[0].id}` : null;
    out.push({ id: r.id, name: String(d.nombre || '').trim() || `Artículo ${r.id}`, code: String(d.codigo || '').trim(), family: d.familia || '', price: C.r2(d.precio),
      vat: Number(d.iva ?? 21) || 0, color: d.color || null, photo: foto, stock: d.control_stock ? Number(d.stock) || 0 : null });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'es'));
  res.json(out);
}));

// terminales (puntos de venta) y cuentas contables
router.post('/terminals', wrap(async (req, res) => {
  const c = await ctx(req);
  const centerId = req.body.center_id ? Number(req.body.center_id) : null;
  need(c, 'edit', req, centerId, 'No puedes crear terminales en ese centro');
  if (centerId && !(await get('SELECT 1 x FROM centers WHERE id = ? AND company_id = ?', centerId, req.companyId))) throw httpError(400, 'Centro no válido');
  const name = String(req.body.name || '').trim().slice(0, 100);
  const serie = String(req.body.serie || '').trim().toUpperCase();
  if (!name) throw httpError(400, 'Falta el nombre del terminal');
  if (!/^[A-Z0-9]{1,8}$/.test(serie)) throw httpError(400, 'La serie lleva de 1 a 8 letras o números (por ejemplo, T1)');
  if (await get('SELECT 1 x FROM tpv_terminals WHERE company_id = ? AND (serie = ? OR CONCAT(serie, \'R\') = ? OR serie = ?)', req.companyId, serie, serie, serie + 'R')) {
    throw httpError(409, `La serie ${serie} ya la usa otro terminal (las devoluciones usan la serie seguida de R)`);
  }
  const id = Number((await run('INSERT INTO tpv_terminals (company_id, center_id, name, serie, footer) VALUES (?,?,?,?,?)',
    req.companyId, centerId, name, serie, String(req.body.footer || '').slice(0, 500) || null)).lastInsertRowid);
  await audit(req, { entity: 'tpv', entityId: id, action: 'create', summary: `Terminal de TPV «${name}» (serie ${serie})`, companyId: req.companyId, appId: c.appId });
  res.json({ id });
}));

router.put('/terminals/:id', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.params.id);
  need(c, 'edit', req, t.center_id);
  const name = req.body.name !== undefined ? String(req.body.name).trim().slice(0, 100) : t.name;
  if (!name) throw httpError(400, 'Falta el nombre del terminal');
  const footer = req.body.footer !== undefined ? String(req.body.footer || '').slice(0, 500) || null : t.footer;
  const active = req.body.active !== undefined ? (req.body.active ? 1 : 0) : t.active;
  await run('UPDATE tpv_terminals SET name = ?, footer = ?, active = ? WHERE id = ?', name, footer, active, t.id);
  await audit(req, { entity: 'tpv', entityId: t.id, action: 'update', summary: `Terminal de TPV «${name}»${active ? '' : ' (desactivado)'}`, companyId: req.companyId, appId: c.appId });
  res.json({ ok: true });
}));

router.put('/accounts', wrap(async (req, res) => {
  const c = await ctx(req);
  if (!anyGrant(c, 'edit')) throw httpError(403, 'No puedes cambiar las cuentas contables');
  const acc = /^[0-9A-Za-z.]{1,20}$/;
  const b = req.body || {}; const v = { ventas: {}, iva: {} };
  for (const m of Object.keys(C.METHODS)) { const x = String(b[m] ?? '').trim(); if (x && !acc.test(x)) throw httpError(400, `Cuenta no válida: ${x}`); v[m] = x || DEFAULT_ACCOUNTS[m]; }
  for (const k of ['ventas', 'iva']) for (const r of C.VAT_RATES) {
    const x = String((b[k] || {})[r] ?? '').trim(); if (x && !acc.test(x)) throw httpError(400, `Cuenta no válida: ${x}`);
    v[k][r] = x || DEFAULT_ACCOUNTS[k][r];
  }
  await run('REPLACE INTO settings (`key`, value) VALUES (?, ?)', `tpv_cuentas_${req.companyId}`, JSON.stringify(v));
  await audit(req, { entity: 'tpv', action: 'update', summary: 'Cuentas contables del TPV', changes: v, companyId: req.companyId, appId: c.appId });
  res.json(v);
}));

// caja
router.get('/terminals/:id/session', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.params.id);
  if (!['view', 'create'].some((p) => canAt(c, p, req, t.center_id))) throw httpError(403, 'No tienes acceso a este terminal');
  const s = await openSession(t.id);
  res.json(s ? { ...s, summary: await sessionSummary(s) } : null);
}));

router.post('/terminals/:id/open', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.params.id);
  need(c, 'create', req, t.center_id, 'No puedes abrir la caja de este terminal');
  if (!t.active) throw httpError(400, 'Este terminal está desactivado');
  const cash = C.r2(req.body.opening_cash || 0);
  if (!(cash >= 0)) throw httpError(400, 'Fondo de caja no válido');
  const id = await tx(async () => {
    await get('SELECT id FROM tpv_terminals WHERE id = ? FOR UPDATE', t.id);
    if (await openSession(t.id)) throw httpError(409, 'La caja de este terminal ya está abierta');
    return Number((await run('INSERT INTO tpv_sessions (terminal_id, opened_by, opened_by_name, opened_at, opening_cash) VALUES (?,?,?,?,?)',
      t.id, req.user.id, req.user.name, sqlDate(Date.now()), cash)).lastInsertRowid);
  });
  await audit(req, { entity: 'tpv', entityId: id, action: 'open', summary: `Apertura de caja en «${t.name}» con ${C.money(cash)}`, companyId: req.companyId, appId: c.appId });
  res.json({ id });
}));

router.post('/sessions/:id/close', wrap(async (req, res) => {
  const c = await ctx(req);
  const s = await get('SELECT s.* FROM tpv_sessions s JOIN tpv_terminals t ON t.id = s.terminal_id WHERE s.id = ? AND t.company_id = ?', Number(req.params.id), req.companyId);
  if (!s) throw httpError(404, 'Caja no encontrada');
  const t = await terminal(c, req, s.terminal_id);
  need(c, 'create', req, t.center_id, 'No puedes cerrar la caja de este terminal');
  if (s.closed_at) throw httpError(409, 'Esta caja ya está cerrada');
  const counted = C.r2(req.body.counted_cash);
  if (!Number.isFinite(counted) || counted < 0) throw httpError(400, 'Escribe el efectivo contado');
  const sum = await sessionSummary(s);
  sum.counted_cash = counted; sum.difference = C.r2(counted - sum.expected_cash);
  const r = await run(`UPDATE tpv_sessions SET closed_by = ?, closed_by_name = ?, closed_at = ?, expected_cash = ?, counted_cash = ?, notes = ?, summary = ?
    WHERE id = ? AND closed_at IS NULL`, req.user.id, req.user.name, sqlDate(Date.now()), sum.expected_cash, counted, String(req.body.notes || '').slice(0, 1000) || null, JSON.stringify(sum), s.id);
  if (!r.changes) throw httpError(409, 'Esta caja ya está cerrada');
  await audit(req, { entity: 'tpv', entityId: s.id, action: 'close', summary: `Cierre de caja en «${t.name}»: ${C.money(sum.total)}; descuadre ${C.money(sum.difference)}`, companyId: req.companyId, appId: c.appId });
  res.json({ ...(await get('SELECT * FROM tpv_sessions WHERE id = ?', s.id)), summary: sum, terminal_name: t.name, center_id: t.center_id });
}));

router.get('/sessions', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.query.terminal);
  need(c, 'view', req, t.center_id);
  const rows = await all('SELECT * FROM tpv_sessions WHERE terminal_id = ? ORDER BY id DESC LIMIT 60', t.id);
  res.json(rows.map((s) => ({ ...s, summary: parse(s.summary, null) })));
}));

// venta
router.post('/sales', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.body.terminal_id);
  need(c, 'create', req, t.center_id, 'No puedes vender en este terminal');
  if (!t.active) throw httpError(400, 'Este terminal está desactivado');
  const raw = Array.isArray(req.body.lines) ? req.body.lines : [];
  if (!raw.length) throw httpError(400, 'El ticket no tiene líneas');
  if (raw.length > 300) throw httpError(400, 'Demasiadas líneas en un ticket');
  const lines = [];
  for (const l of raw) {
    let art = null;
    if (l.article_id) {
      if (!c.art) throw httpError(400, 'Artículo no encontrado');
      const r = await get('SELECT id, data FROM records WHERE id = ? AND app_id = ? AND company_id = ? AND deleted_at IS NULL', Number(l.article_id), c.art.id, req.companyId);
      if (!r) throw httpError(400, 'Uno de los artículos ya no existe: quítalo del ticket');
      art = { id: r.id, ...parse(r.data, {}) };
    }
    const qty = C.r3(l.qty); const price = Number(C.parseAmount(l.price));
    const discount = C.r2(l.discount || 0);
    const vat = art && (l.vat === undefined || l.vat === null) ? Number(art.iva ?? 21) : Number(l.vat);
    const description = String(l.description || (art && art.nombre) || '').trim().slice(0, 200);
    if (!description) throw httpError(400, 'Una línea no tiene descripción');
    if (!(qty > 0) || qty > 99999) throw httpError(400, `Cantidad no válida en «${description}»`);
    if (!Number.isFinite(price) || price < 0 || price > 999999) throw httpError(400, `Precio no válido en «${description}»`);
    if (!(discount >= 0 && discount <= 100)) throw httpError(400, `Descuento no válido en «${description}»`);
    if (!C.VAT_RATES.includes(vat)) throw httpError(400, `IVA no válido en «${description}»`);
    const line = { article_id: art ? art.id : null, code: art ? String(art.codigo || '').slice(0, 60) || null : null, family: art ? String(art.familia || '').slice(0, 100) || null : null,
      description, qty, price: Math.round(price * 10000) / 10000, discount, vat };
    line.total = C.lineTotal(line);
    lines.push(line);
  }
  const total = C.totals(lines).total;
  const payments = cleanPayments(req.body.payments, total);
  const out = await tx(async () => {
    await get('SELECT id FROM tpv_terminals WHERE id = ? FOR UPDATE', t.id);
    const s = await openSession(t.id);
    if (!s) throw httpError(409, 'La caja está cerrada: ábrela antes de vender');
    return saveTicket(req, { term: t, session: s, kind: 'sale', lines, payments });
  });
  await audit(req, { entity: 'tpv', entityId: out.id, action: 'sale', summary: `Ticket ${out.code}: ${C.money(out.total)}`, companyId: req.companyId, appId: c.appId });
  res.json(await ticketFull(out.id, req.companyId));
}));

// devolución sobre las líneas de un ticket
router.post('/returns', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.body.terminal_id);
  need(c, 'edit', req, t.center_id, 'No tienes permiso para hacer devoluciones en este terminal');
  const want = (Array.isArray(req.body.lines) ? req.body.lines : []).map((l) => ({ id: Number(l.line_id), qty: C.r3(l.qty) })).filter((l) => l.qty > 0);
  if (!want.length) throw httpError(400, 'Elige qué líneas y cuántas unidades se devuelven');
  const reason = String(req.body.reason || '').trim().slice(0, 300) || null;
  const out = await tx(async () => {
    const orig = await get("SELECT * FROM tpv_tickets WHERE id = ? AND company_id = ? AND kind = 'sale' FOR UPDATE", Number(req.body.original_id), req.companyId);
    if (!orig) throw httpError(404, 'Ticket no encontrado');
    if (!canAt(c, 'edit', req, orig.center_id)) throw httpError(403, 'Ese ticket es de un centro en el que no puedes hacer devoluciones');
    await get('SELECT id FROM tpv_terminals WHERE id = ? FOR UPDATE', t.id);
    const s = await openSession(t.id);
    if (!s) throw httpError(409, 'La caja está cerrada: ábrela antes de hacer la devolución');
    const olines = Object.fromEntries((await all('SELECT * FROM tpv_lines WHERE ticket_id = ?', orig.id)).map((l) => [l.id, l]));
    const ret = await returnedOf(orig.id);
    const lines = [];
    for (const w of want) {
      const o = olines[w.id];
      if (!o) throw httpError(400, 'Esa línea no es de este ticket');
      const done = ret[o.id] || { qty: 0, total: 0 };
      const left = C.r3(Number(o.qty) - done.qty);
      if (w.qty > left + 1e-9) throw httpError(400, `De «${o.description}» solo quedan ${C.qtyText(left)} por devolver`);
      // si se devuelve todo lo que queda, el importe es exactamente lo que queda (sin diferencias de redondeo)
      const totalBack = Math.abs(w.qty - left) < 1e-9 ? C.r2(Number(o.total) - done.total) : C.lineTotal({ qty: w.qty, price: o.price, discount: o.discount });
      lines.push({ article_id: o.article_id, code: o.code, family: o.family, description: o.description, qty: -w.qty, price: Number(o.price), discount: Number(o.discount), vat: Number(o.vat), total: -totalBack, orig_line_id: o.id });
    }
    const total = C.totals(lines).total;
    const opays = await all('SELECT method FROM tpv_payments WHERE ticket_id = ? ORDER BY amount DESC', orig.id);
    const method = C.METHODS[req.body.method] ? req.body.method : (opays[0] ? opays[0].method : 'efectivo');
    return saveTicket(req, { term: t, session: s, kind: 'return', lines, payments: total ? [{ method, amount: total }] : [], original: orig, reason });
  });
  await audit(req, { entity: 'tpv', entityId: out.id, action: 'return', summary: `Devolución ${out.code}: ${C.money(out.total)}`, companyId: req.companyId, appId: c.appId });
  res.json(await ticketFull(out.id, req.companyId));
}));

// consulta de tickets
function rangeOf(q) {
  const today = localDate();
  const from = DATE_RE.test(q.from || '') ? q.from : today;
  const to = DATE_RE.test(q.to || '') ? q.to : from;
  if (to < from) throw httpError(400, 'La fecha «hasta» es anterior a «desde»');
  return { from, to };
}
/** Terminales de la consulta según el permiso: uno concreto o todos los que se pueden ver. */
async function termsFor(c, req, perm) {
  const terms = await all('SELECT * FROM tpv_terminals WHERE company_id = ?', req.companyId);
  let list = terms.filter((t) => canAt(c, perm, req, t.center_id));
  if (req.query.terminal) list = list.filter((t) => t.id === Number(req.query.terminal));
  if (req.query.center) list = list.filter((t) => t.center_id === Number(req.query.center));
  return list;
}

router.get('/tickets', wrap(async (req, res) => {
  const c = await ctx(req);
  const terms = await termsFor(c, req, 'view');
  if (!terms.length) return res.json([]);
  const q = String(req.query.q || '').trim();
  let rows;
  if (q) { // por número de ticket: sin límite de fechas
    rows = await all(`SELECT t.id, t.kind, t.code, t.issued_at, t.total, t.user_name, t.terminal_id, t.original_id FROM tpv_tickets t
      WHERE t.company_id = ? AND t.terminal_id IN (${IN(terms)}) AND t.code LIKE ? ORDER BY t.id DESC LIMIT 50`, req.companyId, ...terms.map((t) => t.id), `%${q.replace(/[%_\\]/g, '\\$&')}%`);
  } else {
    const { from, to } = rangeOf(req.query);
    rows = await all(`SELECT t.id, t.kind, t.code, t.issued_at, t.total, t.user_name, t.terminal_id, t.original_id FROM tpv_tickets t
      WHERE t.company_id = ? AND t.terminal_id IN (${IN(terms)}) AND t.issued_date BETWEEN ? AND ? ORDER BY t.id DESC LIMIT 1000`, req.companyId, ...terms.map((t) => t.id), from, to);
  }
  const pays = rows.length ? await all(`SELECT ticket_id, method, amount FROM tpv_payments WHERE ticket_id IN (${IN(rows)})`, ...rows.map((r) => r.id)) : [];
  const names = Object.fromEntries(terms.map((t) => [t.id, t.name]));
  res.json(rows.map((r) => ({ ...r, terminal_name: names[r.terminal_id], methods: [...new Set(pays.filter((p) => p.ticket_id === r.id).map((p) => p.method))] })));
}));

router.get('/tickets/find', wrap(async (req, res) => {
  const c = await ctx(req);
  const code = String(req.query.code || '').trim().toUpperCase();
  const t = await get('SELECT id, center_id FROM tpv_tickets WHERE company_id = ? AND code = ?', req.companyId, code);
  if (!t || !['view', 'edit'].some((p) => canAt(c, p, req, t.center_id))) throw httpError(404, `No hay ningún ticket ${code}`);
  res.json(await ticketFull(t.id, req.companyId));
}));

router.get('/tickets/:id', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await ticketFull(Number(req.params.id), req.companyId);
  if (!t || !['view', 'edit', 'create'].some((p) => canAt(c, p, req, t.center_id))) throw httpError(404, 'Ticket no encontrado');
  res.json(t);
}));

// exportación para la contabilidad
const KIND = { sale: 'F2', return: 'R5' };
async function exportData(c, req) {
  const terms = await termsFor(c, req, 'export');
  if (!terms.length) throw httpError(403, 'No tienes permiso para exportar las ventas del TPV');
  const { from, to } = rangeOf(req.query);
  const tickets = await all(`SELECT t.*, o.code original_code FROM tpv_tickets t LEFT JOIN tpv_tickets o ON o.id = t.original_id
    WHERE t.company_id = ? AND t.terminal_id IN (${IN(terms)}) AND t.issued_date BETWEEN ? AND ? ORDER BY t.issued_date, t.serie, t.number`, req.companyId, ...terms.map((t) => t.id), from, to);
  const pays = tickets.length ? await all(`SELECT ticket_id, method, amount FROM tpv_payments WHERE ticket_id IN (${IN(tickets)})`, ...tickets.map((t) => t.id)) : [];
  const byT = {}; pays.forEach((p) => { (byT[p.ticket_id] = byT[p.ticket_id] || []).push(p); });
  const terminals = Object.fromEntries(terms.map((t) => [t.id, t]));
  const centers = Object.fromEntries((await all('SELECT id, name FROM centers WHERE company_id = ?', req.companyId)).map((x) => [x.id, x.name]));
  tickets.forEach((t) => { t.taxes = parse(t.taxes, []); t.pays = byT[t.id] || []; });
  return { from, to, tickets, terminals, centers };
}
const fmtD = (d) => { const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${dd}/${m}/${y}`; };
const fmtT = (utc) => new Date(String(utc).replace(' ', 'T') + 'Z').toLocaleTimeString('es-ES', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
function sendCSV(res, name, rows) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send('\ufeff' + toCSV(rows));
}
const nameRange = ({ from, to }) => (from === to ? from : `${from}_${to}`);

/** Detalle: una fila por ticket y tipo de IVA. */
router.get('/export/tickets.csv', wrap(async (req, res) => {
  const c = await ctx(req);
  const d = await exportData(c, req);
  const rows = [['Fecha', 'Hora', 'Ticket', 'Tipo', 'Rectifica a', 'Terminal', 'Centro', 'IVA %', 'Base', 'Cuota IVA', 'Total', 'Formas de pago', 'Atendido por', 'Motivo']];
  for (const t of d.tickets) {
    const pay = t.pays.map((p) => `${C.METHODS[p.method] || p.method} ${es(p.amount)}`).join(' · ');
    for (const x of t.taxes) {
      rows.push([fmtD(t.issued_date), fmtT(t.issued_at), t.code, KIND[t.kind], t.original_code || '', (d.terminals[t.terminal_id] || {}).name || '', d.centers[t.center_id] || '',
        es(x.rate), es(x.base), es(x.tax), es(x.total), pay, t.user_name || '', t.reason || '']);
    }
  }
  sendCSV(res, `tpv-tickets-${nameRange(d)}.csv`, rows);
}));

/** Resumen por día y serie (primer y último número), como el asiento resumen de facturas simplificadas del SII. */
router.get('/export/resumen.csv', wrap(async (req, res) => {
  const c = await ctx(req);
  const d = await exportData(c, req);
  const groups = new Map();
  for (const t of d.tickets) {
    const k = `${t.issued_date}|${t.serie}`;
    const g = groups.get(k) || { date: t.issued_date, serie: t.serie, kind: t.kind, first: t.code, last: t.code, n: 0, taxes: {} };
    g.last = t.code; g.n++;
    for (const x of t.taxes) {
      const r = g.taxes[x.rate] || (g.taxes[x.rate] = { base: 0, tax: 0, total: 0 });
      r.base = C.r2(r.base + x.base); r.tax = C.r2(r.tax + x.tax); r.total = C.r2(r.total + x.total);
    }
    groups.set(k, g);
  }
  const rows = [['Fecha', 'Serie', 'Tipo', 'Primer ticket', 'Último ticket', 'Nº tickets', 'IVA %', 'Base', 'Cuota IVA', 'Total']];
  for (const g of groups.values()) {
    for (const [rate, x] of Object.entries(g.taxes).sort((a, b) => b[0] - a[0])) rows.push([fmtD(g.date), g.serie, KIND[g.kind], g.first, g.last, g.n, es(rate), es(x.base), es(x.tax), es(x.total)]);
  }
  sendCSV(res, `tpv-resumen-${nameRange(d)}.csv`, rows);
}));

/** Asiento propuesto por día: cobros por forma de pago al debe; ventas e IVA repercutido por tipo al haber. */
router.get('/export/asiento.csv', wrap(async (req, res) => {
  const c = await ctx(req);
  const d = await exportData(c, req);
  const acc = await accounts(req.companyId);
  const days = new Map();
  for (const t of d.tickets) {
    const day = days.get(t.issued_date) || { debe: new Map(), haber: new Map(), series: new Map() };
    const add = (side, account, concept, v) => { const k = `${account}|${concept}`; side.set(k, C.r2((side.get(k) || 0) + v)); };
    for (const p of t.pays) add(day.debe, acc[p.method] || acc.otro, `Cobros TPV · ${C.METHODS[p.method] || p.method}`, Number(p.amount));
    for (const x of t.taxes) {
      add(day.haber, acc.ventas[x.rate] || acc.ventas[21], `Ventas TPV IVA ${C.qtyText(x.rate)} %`, x.base);
      if (x.tax) add(day.haber, acc.iva[x.rate] || acc.iva[21], `IVA repercutido ${C.qtyText(x.rate)} %`, x.tax);
    }
    const s = day.series.get(t.serie) || { first: t.code, last: t.code }; s.last = t.code; day.series.set(t.serie, s);
    days.set(t.issued_date, day);
  }
  const rows = [['Fecha', 'Asiento', 'Cuenta', 'Concepto', 'Debe', 'Haber', 'Documentos']];
  let n = 0;
  for (const [date, day] of days) {
    n++;
    const docs = [...day.series.values()].map((s) => (s.first === s.last ? s.first : `${s.first} a ${s.last}`)).join(' · ');
    const push = (side, k, v) => {
      const [account, concept] = k.split('|');
      if (!v) return;
      // un importe negativo (más devoluciones que ventas) va al otro lado
      const debe = (side === 'debe') === (v > 0);
      rows.push([fmtD(date), n, account, concept, debe ? es(Math.abs(v)) : '', debe ? '' : es(Math.abs(v)), docs]);
    };
    for (const [k, v] of day.debe) push('debe', k, v);
    for (const [k, v] of day.haber) push('haber', k, v);
  }
  sendCSV(res, `tpv-asiento-${nameRange(d)}.csv`, rows);
}));

module.exports = { router, ensureTables, install, fingerprint, isoMadrid, DEFAULT_ACCOUNTS };
