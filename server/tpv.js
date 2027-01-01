'use strict';
// TPV: venta en mostrador como una caja registradora (importe + sección, con una descripción opcional) o con artículos
// dados de alta; devoluciones sobre las líneas de un ticket, apertura y cierre de caja, y exportación a Excel por fechas
// (para hacer el asiento del día en la contabilidad). El TPV no hace facturas: se facturan con otro programa.
//
// Permisos: los de la aplicación «TPV» (clave tpv) en Roles y permisos, por centro del terminal:
//   Ver       → consultar tickets y cierres de caja
//   Crear     → vender, devolver, abrir y cerrar la caja (y estar entre los usuarios de la caja)
//   Editar    → configurar el TPV: terminales, usuarios, secciones, IVA y diseño del ticket
//   Exportar  → exportar los tickets a Excel
// Los artículos son una aplicación normal del ERP («Artículos», clave tpv_articulos).
//
// Los tickets no se modifican ni se borran: un error se corrige con una devolución. Cada ticket lleva la numeración
// por serie y año sin huecos y la huella encadenada con el anterior de la empresa (SHA-256, con el formato del registro
// de VeriFactu), para poder comprobar que no falta ni se ha cambiado ninguno. No se envía nada a la AEAT.
const express = require('express');
const crypto = require('crypto');
const { all, get, run, tx, sqlDate } = require('./db');
const { grantsFor, can } = require('./auth');
const { audit } = require('./audit');
const ExcelJS = require('exceljs');
const C = require('./tpvcalc');
const ESC = require('./escpos');
const TK = require('./tpvticket');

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

/** Secciones de la registradora (teclas de departamento): nombre y color. El IVA se elige en cada venta. */
const DEFAULT_SECTIONS = [{ name: 'Otros', color: '#64748b' }];
/** Origen de lo vendido. */
const ORIGINS = { donado: 'Donado', comprado: 'Comprado' };
const originOf = (v) => { const k = String(v || '').trim().toLowerCase(); return ORIGINS[k] ? k : null; };
/** Tipos de IVA que se pueden elegir al vender (dados de alta en ⚙) y el que sale marcado. */
const DEFAULT_VAT = { rates: [21, 10], default: 21 };
const SECTION_COLORS = ['#64748b', '#2563eb', '#16a34a', '#d97706', '#db2777', '#7c3aed', '#0891b2', '#dc2626'];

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
  // impresora de tickets y cajón de cada terminal (JSON; ver server/escpos.js)
  await q('ALTER TABLE tpv_terminals ADD COLUMN IF NOT EXISTS printer TEXT NULL');
  // usuarios de cada terminal (si un terminal tiene, solo ellos venden en él; quien lo configura, siempre)
  await q(`CREATE TABLE IF NOT EXISTS tpv_terminal_users (
    terminal_id INT NOT NULL, user_id INT NOT NULL, PRIMARY KEY (terminal_id, user_id), KEY idx_tpvtu_user (user_id),
    CONSTRAINT fk_tpvtu_term FOREIGN KEY (terminal_id) REFERENCES tpv_terminals(id) ON DELETE CASCADE,
    CONSTRAINT fk_tpvtu_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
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
    kind VARCHAR(10) NOT NULL DEFAULT 'sale',            -- sale (venta) | return (devolución)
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
  // origen de lo vendido (donado / comprado) y valor por el que está apuntada la donación (del total de la línea)
  await q('ALTER TABLE tpv_lines ADD COLUMN IF NOT EXISTS origin VARCHAR(10) NULL');
  await q('ALTER TABLE tpv_lines ADD COLUMN IF NOT EXISTS donation_value DECIMAL(12,2) NULL');
  // precio de compra (sin IVA, la unidad) del artículo al venderlo: para sacar el coste y el margen (opcional)
  await q('ALTER TABLE tpv_lines ADD COLUMN IF NOT EXISTS cost DECIMAL(12,4) NULL');
  // caja «emparejada» de otra empresa: el mismo puesto (un cajón) en el que se vende por las dos empresas
  await q('ALTER TABLE tpv_terminals ADD COLUMN IF NOT EXISTS pair_id INT NULL');
  // caja eliminada guardando sus tickets: ya no se usa ni se configura, pero sus tickets siguen en las consultas y el Excel
  await q('ALTER TABLE tpv_terminals ADD COLUMN IF NOT EXISTS deleted_at DATETIME NULL');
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
      { key: 'origen', label: 'Origen', type: 'select', width: 'sm', options: { choices: ['Donado', 'Comprado'], colors: { Donado: '#db2777', Comprado: '#0891b2' } },
        help: 'Donado o comprado. Si se deja vacío, el de la sección.' },
      { key: 'valor_donacion', label: 'Valor de la donación', type: 'importe', width: 'sm',
        help: 'Valor por el que está apuntada la donación en la contabilidad. Si se deja vacío, se toma el precio de venta. Si se vende por menos (regateo), el Excel saca la diferencia.' },
      { key: 'precio_compra', label: 'Precio de compra (sin IVA)', type: 'importe', width: 'sm',
        help: 'Opcional. Lo que costó la unidad, sin IVA. Si lo pones, el Excel del TPV saca el coste y el margen de lo vendido.' },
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
  ['TPV · Cajero/a', 'Vender, hacer devoluciones, abrir y cerrar la caja y consultar los tickets. Ve los artículos.', { tpv: P(1, 1), [ART_APP]: P(1) }],
  ['TPV · Encargado/a', 'Todo el TPV: vender y devolver, configurar (terminales, usuarios, secciones, IVA, ticket) y exportar a Excel; y mantener los artículos.',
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
/**
 * Ver o usar un terminal: el permiso en el centro del terminal y estar entre sus usuarios asignados (también quien
 * configura el TPV: configura todas las cajas de su centro, pero solo ve y vende en las suyas). El super administrador
 * las ve todas.
 */
const assigned = (req, t) => !!req.user.is_superadmin || (t.users || []).includes(req.user.id);
// (de una caja eliminada que guardó sus tickets, los ve quien tiene el permiso en su centro: ya no tiene usuarios)
const canSee = (c, perm, req, t) => canAt(c, perm, req, t.center_id) && (!!t.deleted_at || assigned(req, t));
/** ¿Puede ver este ticket (por el centro y los usuarios de su terminal)? */
async function ticketVisible(c, req, t, perms) {
  const del = await get('SELECT deleted_at FROM tpv_terminals WHERE id = ?', t.terminal_id);
  const term = { center_id: t.center_id, deleted_at: del ? del.deleted_at : null, users: (await all('SELECT user_id FROM tpv_terminal_users WHERE terminal_id = ?', t.terminal_id)).map((r) => r.user_id) };
  return perms.some((p) => canSee(c, p, req, term));
}
function need(c, perm, req, centerId, msg) { if (!canAt(c, perm, req, centerId)) throw httpError(403, msg || 'No tienes permiso para esto en el TPV de este centro'); }

async function terminal(c, req, id) {
  const t = await get('SELECT * FROM tpv_terminals WHERE id = ? AND company_id = ? AND deleted_at IS NULL', Number(id), req.companyId);
  if (!t) throw httpError(404, 'Terminal no encontrado');
  t.users = (await all('SELECT user_id FROM tpv_terminal_users WHERE terminal_id = ?', t.id)).map((r) => r.user_id);
  return t;
}
/** Usuarios asignados a los terminales de una empresa: { terminal_id: [user_id…] }. */
async function terminalUsers(companyId) {
  const out = {};
  for (const r of await all('SELECT tu.terminal_id, tu.user_id FROM tpv_terminal_users tu JOIN tpv_terminals t ON t.id = tu.terminal_id WHERE t.company_id = ?', companyId)) {
    (out[r.terminal_id] = out[r.terminal_id] || []).push(r.user_id);
  }
  return out;
}
/** Vender, abrir/cerrar la caja y el cajón: permiso de crear y estar entre los usuarios del terminal. */
const canSell = (c, req, t) => canAt(c, 'create', req, t.center_id) && assigned(req, t);
/** Permisos del TPV de quien pide en otra empresa suya (caja emparejada); null si no tiene esa empresa. */
async function ctxFor(req, c, companyId) {
  if (!(req.companies || []).some((x) => x.id === Number(companyId))) return null;
  return { appId: c.appId, grants: await grantsFor(req.user, Number(companyId), c.appId) };
}
/**
 * La caja emparejada (de otra empresa, en el mismo puesto) de un terminal, con su empresa, su color y si quien pide puede
 * vender en ella (tiene esa empresa, el permiso de vender en su centro y está entre sus usuarios). null si no hay.
 */
async function pairOf(req, c, t) {
  if (!t.pair_id) return null;
  const p = await get(`SELECT t.*, co.name company_name, (co.logo IS NOT NULL) has_logo, ce.name center_name FROM tpv_terminals t JOIN companies co ON co.id = t.company_id AND co.deleted_at IS NULL
    LEFT JOIN centers ce ON ce.id = t.center_id WHERE t.id = ? AND t.company_id <> ? AND t.deleted_at IS NULL`, t.pair_id, t.company_id);
  if (!p) return null;
  p.users = (await all('SELECT user_id FROM tpv_terminal_users WHERE terminal_id = ?', p.id)).map((r) => r.user_id);
  const pc = await ctxFor(req, c, p.company_id);
  p.sell = !!(pc && p.active && canSell(pc, req, p));
  p.color = (await tpvOptions(p.company_id)).color;
  return p;
}
const pairInfo = (p) => p && { id: p.id, name: p.name, center_name: p.center_name || null, company_id: p.company_id, company_name: p.company_name, has_logo: !!p.has_logo, color: p.color, usable: p.sell };
function needSell(c, req, t, msg) {
  if (canSell(c, req, t)) return;
  if (canAt(c, 'create', req, t.center_id)) throw httpError(403, `No estás entre los usuarios de la caja «${t.name}»: pide a quien lleva el TPV que te asigne`);
  throw httpError(403, msg || 'No tienes permiso para esto en el TPV de este centro');
}
async function sections(companyId) {
  const r = await get('SELECT value FROM settings WHERE `key` = ?', `tpv_secciones_${companyId}`);
  const v = parse(r && r.value, null);
  return Array.isArray(v) && v.length ? v : DEFAULT_SECTIONS;
}
/**
 * Opciones del TPV de la empresa: si vende donaciones (donado/comprado y valor de la donación; una empresa que compra
 * y vende, como una cooperativa, no) y el color con el que se distingue en el TPV (cajas de dos empresas en un puesto).
 */
const CO_COLORS = ['#4f46e5', '#0d9488', '#d97706', '#db2777', '#2563eb', '#16a34a', '#9333ea', '#dc2626'];
async function tpvOptions(companyId) {
  const r = await get('SELECT value FROM settings WHERE `key` = ?', `tpv_opciones_${companyId}`);
  const v = parse(r && r.value, {}) || {};
  return { donations: v.donations !== false, color: /^#[0-9a-f]{6}$/i.test(v.color || '') ? v.color : CO_COLORS[(Number(companyId) - 1) % CO_COLORS.length] };
}
/** Diseño del ticket de la empresa (o el de serie). */
async function ticketTemplate(companyId) {
  const r = await get('SELECT value FROM settings WHERE `key` = ?', `tpv_ticket_${companyId}`);
  const v = parse(r && r.value, null);
  return v && Array.isArray(v.blocks) ? v : null;
}
async function vatConfig(companyId) {
  const r = await get('SELECT value FROM settings WHERE `key` = ?', `tpv_iva_${companyId}`);
  const v = parse(r && r.value, null);
  return v && Array.isArray(v.rates) && v.rates.length ? v : DEFAULT_VAT;
}
const validRate = (v) => Number.isFinite(v) && v >= 0 && v <= 30 && Math.round(v * 100) === v * 100;
/** Impresora del terminal (con los valores por defecto). */
function printerOf(t) { try { return ESC.normalize(parse(t.printer, {})); } catch { return { ...ESC.DEFAULTS }; } }
function printerFromBody(b) { try { return ESC.normalize(b); } catch (e) { throw httpError(400, e.message); } }
/** Manda bytes a la impresora del terminal: de red, desde el servidor; USB/serie, se devuelven para que los envíe el navegador. */
async function output(t, bytes) {
  const cfg = printerOf(t);
  if (cfg.mode === 'network') { await ESC.sendNetwork(cfg, bytes); return { ok: true, sent: 'network' }; }
  if (cfg.mode === 'serial') return { ok: true, sent: 'serial', baud: cfg.baud, bytes: bytes.toString('base64') };
  throw httpError(400, 'Este terminal imprime con el navegador (sin órdenes para la impresora ni el cajón)');
}
const openSession = (terminalId) => get('SELECT * FROM tpv_sessions WHERE terminal_id = ? AND closed_at IS NULL ORDER BY id DESC LIMIT 1', terminalId);
/** Día (hora de Madrid) en que se abrió una caja. */
const openedDate = (s) => localDate(new Date(String(s.opened_at).replace(' ', 'T') + (String(s.opened_at).length <= 19 ? 'Z' : '')));
/** Caja que se quedó abierta de un día anterior: hay que cerrarla antes de seguir (el cierre es el de ese día). */
const isStale = (s) => !!s && openedDate(s) < localDate();
function needFresh(s) {
  if (isStale(s)) {
    const d = openedDate(s).split('-').reverse().join('/');
    throw Object.assign(httpError(409, `La caja sigue abierta desde el ${d}: ciérrala (cuenta el cajón) antes de seguir vendiendo`), { code: 'stale_session' });
  }
}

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
    await run(`INSERT INTO tpv_lines (ticket_id, line_no, article_id, code, description, family, qty, price, discount, vat, total, orig_line_id, origin, donation_value, cost)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, ++n, l.article_id || null, l.code || null, l.description, l.family || null, l.qty, l.price, l.discount || 0, l.vat, l.total, l.orig_line_id || null,
    l.origin || null, l.donation_value ?? null, l.cost ?? null);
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

// ---------- datos de otras partes del ERP en el ticket: {centro_direccion}, {centro.telefono}, {empresa.iban},
// {app.<app>.<campo>} (el registro de esa app del centro del ticket; si no hay, el de la empresa sin centro)
const VAR_RE = /\{((?:centro|empresa|app)\.[\w.]+|centro_direccion|centro_codigo)\}/gi;
const NO_TEXT = ['file', 'image', 'signature', 'password', 'qr'];
/** Datos de ese tipo que usa una plantilla (en sus textos). */
function varKeys(tpl) {
  const out = new Set();
  for (const b of (tpl && tpl.blocks) || []) if (b.type === 'text') for (const m of String(b.text || '').matchAll(VAR_RE)) out.add(m[1].toLowerCase());
  return [...out];
}
/** Valores (en texto) de esos datos para un centro de la empresa. */
async function ticketVars(companyId, centerId, keys) {
  const vals = {};
  if (!keys || !keys.length) return vals;
  const { appFields, parseField, toText } = require('./fields');
  const ex = (r) => parse(r && r.extra, {}) || {};
  const ce = centerId ? await get('SELECT code, name, address, extra FROM centers WHERE id = ? AND company_id = ?', centerId, companyId) : null;
  const co = await get('SELECT extra FROM companies WHERE id = ?', companyId);
  let users = null; const usersById = async () => (users = users || Object.fromEntries((await all('SELECT id, name FROM users')).map((u) => [u.id, u])));
  const centersById = Object.fromEntries((await all('SELECT id, name FROM centers WHERE company_id = ?', companyId)).map((x) => [x.id, x]));
  const txt = async (f, v) => {
    if (v === undefined || v === null || v === '' || NO_TEXT.includes(f.type)) return '';
    if (f.type === 'date') return String(v).slice(0, 10).split('-').reverse().join('/');
    if (f.type === 'datetime') return `${String(v).slice(0, 10).split('-').reverse().join('/')} ${String(v).slice(11, 16)}`.trim();
    const s = toText(f, v, f.type === 'user' ? await usersById() : {}, {}, centersById);
    return s === null || s === undefined || typeof s === 'object' ? '' : String(s);
  };
  const ef = {}; const entFields = async (ent) => (ef[ent] = ef[ent] || (await all('SELECT * FROM entity_fields WHERE entity = ? AND active = 1', ent)).map(parseField));
  const apps = {};
  for (const k of keys) {
    vals[k] = '';
    if (k === 'centro_direccion') { vals[k] = (ce && ce.address) || ''; continue; }
    if (k === 'centro_codigo') { vals[k] = (ce && ce.code) || ''; continue; }
    const [kind, a, b] = k.split('.');
    if (kind === 'centro' || kind === 'empresa') {
      const f = (await entFields(kind === 'centro' ? 'centers' : 'companies')).find((x) => x.key.toLowerCase() === a);
      if (f) vals[k] = await txt(f, ex(kind === 'centro' ? ce : co)[f.key]);
    } else if (kind === 'app' && a && b) {
      if (!(a in apps)) {
        const app = await get('SELECT id FROM apps WHERE `key` = ?', a);
        let rec = null;
        if (app) {
          const q = (cond, ...p) => get(`SELECT data FROM records WHERE app_id = ? AND company_id = ? AND deleted_at IS NULL AND ${cond} ORDER BY updated_at DESC, id DESC LIMIT 1`, app.id, companyId, ...p);
          rec = (centerId ? await q('center_id = ?', centerId) : null) || await q('center_id IS NULL');
        }
        apps[a] = app ? { fields: await appFields(app.id), data: rec ? parse(rec.data, {}) : {} } : null;
      }
      const A = apps[a]; const f = A && A.fields.find((x) => x.key.toLowerCase() === b);
      if (f) vals[k] = await txt(f, A.data[f.key]);
    }
  }
  return vals;
}
/** Datos que se pueden poner en el ticket, agrupados (para el diseñador). */
async function ticketFieldList(companyId, user) {
  const { appFields, parseField } = require('./fields');
  const ents = async (ent) => (await all('SELECT * FROM entity_fields WHERE entity = ? AND active = 1 ORDER BY sort, id', ent)).map(parseField).filter((f) => !NO_TEXT.includes(f.type));
  const groups = [{ group: 'Centro', items: [{ key: 'centro', label: 'Nombre del centro' }, { key: 'centro_direccion', label: 'Dirección del centro' }, { key: 'centro_codigo', label: 'Código del centro' },
    ...(await ents('centers')).map((f) => ({ key: `centro.${f.key}`, label: `${f.label} (centro)` }))] }];
  const ce = await ents('companies');
  if (ce.length) groups.push({ group: 'Empresa', items: ce.map((f) => ({ key: `empresa.${f.key}`, label: `${f.label} (empresa)` })) });
  // solo las apps que puede ver quien diseña el ticket (no se sacan en el ticket datos que no ve)
  for (const a of await all("SELECT id, `key`, name FROM apps WHERE active = 1 AND parent_app_id IS NULL AND `key` NOT IN ('tpv', ?) ORDER BY name", ART_APP)) {
    if (!(await grantsFor(user, companyId, a.id)).view.length) continue;
    const fs = (await appFields(a.id)).filter((f) => !NO_TEXT.includes(f.type));
    if (fs.length) groups.push({ group: `App «${a.name}» (el registro del centro)`, items: fs.map((f) => ({ key: `app.${a.key}.${f.key}`, label: f.label })) });
  }
  return groups;
}

async function ticketFull(id, companyId) {
  const t = await get(`SELECT t.*, tm.name terminal_name, tm.footer, (tm.deleted_at IS NOT NULL) terminal_deleted, c.name center_name, o.code original_code, o.issued_at original_issued_at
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
  t.vars = await ticketVars(companyId, t.center_id, varKeys(await ticketTemplate(companyId)));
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
    WHERE t.company_id = ? AND t.deleted_at IS NULL ORDER BY t.active DESC, t.name`, req.companyId);
  const tu = await terminalUsers(req.companyId);
  terms.forEach((t) => { t.users = tu[t.id] || []; });
  // las suyas (mine) y, para quien configura, también las demás de su centro (solo para configurarlas)
  const visible = terms.filter((t) => ['view', 'edit', 'export'].some((p) => canSee(c, p, req, t)) || canSell(c, req, t) || canAt(c, 'edit', req, t.center_id))
    .map((t) => ({ ...t, printer: printerOf(t), mine: assigned(req, t),
      can: { sell: canSell(c, req, t), ret: canSell(c, req, t), view: canSee(c, 'view', req, t), export: canSee(c, 'export', req, t), config: canAt(c, 'edit', req, t.center_id) } }));
  const fam = c.art ? await get("SELECT options FROM fields WHERE app_id = ? AND `key` = 'familia'", c.art.id) : null;
  const fo = parse(fam && fam.options, {});
  const centers = (await all('SELECT id, name FROM centers WHERE company_id = ? AND deleted_at IS NULL AND active = 1 ORDER BY name', req.companyId))
    .filter((ce) => canAt(c, 'edit', req, ce.id));
  for (const t of visible) t.pair = pairInfo(await pairOf(req, c, t));
  const opts = await tpvOptions(req.companyId);
  res.json({
    donations: opts.donations, color: opts.color,
    terminals: visible,
    terminals_total: terms.filter((t) => t.active).length,
    can: { config: anyGrant(c, 'edit'), export: anyGrant(c, 'export'), sell: anyGrant(c, 'create'), ret: anyGrant(c, 'create') },
    config_centers: centers, can_config_without_center: canAt(c, 'edit', req, null),
    company: await get('SELECT id, name, cif, address, phone, email, (logo IS NOT NULL) has_logo FROM companies WHERE id = ?', req.companyId),
    families: (fo.choices || []).map((n) => ({ name: n, color: (fo.colors || {})[n] || null })),
    sections: await sections(req.companyId),
    vat: await vatConfig(req.companyId),
    ticket_template: await ticketTemplate(req.companyId), // null = el de serie
    ticket_fields: anyGrant(c, 'edit') ? await ticketFieldList(req.companyId, req.user) : undefined, // datos para el diseñador
    company_id: req.companyId,
    articles_app: c.art ? ART_APP : null,
  });
}));

router.get('/articles', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.query.terminal);
  needSell(c, req, t);
  if (!c.art) return res.json([]);
  const rows = await all(`SELECT id, center_id, data FROM records WHERE app_id = ? AND company_id = ? AND deleted_at IS NULL AND (center_id IS NULL OR center_id <=> ?)`,
    c.art.id, req.companyId, t.center_id);
  const out = [];
  for (const r of rows) {
    const d = parse(r.data, {});
    if (d.activo === false || d.activo === 0 || d.activo === '0') continue;
    const foto = Array.isArray(d.foto) && d.foto[0] && d.foto[0].id ? `/api/apps/${ART_APP}/records/${r.id}/files/${d.foto[0].id}` : null;
    out.push({ id: r.id, name: String(d.nombre || '').trim() || `Artículo ${r.id}`, code: String(d.codigo || '').trim(), family: d.familia || '', price: C.r2(d.precio),
      vat: Number(d.iva ?? 21) || 0, color: d.color || null, photo: foto, stock: d.control_stock ? Number(d.stock) || 0 : null,
      origin: originOf(d.origen), donation_value: d.valor_donacion === undefined || d.valor_donacion === null || d.valor_donacion === '' ? null : C.r2(d.valor_donacion) });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'es'));
  res.json(out);
}));

// terminales (puntos de venta) y secciones de la registradora
/** Usuarios que pueden vender en el TPV de la empresa (para asignarlos a los terminales). */
async function sellers(companyId) {
  return all(`SELECT DISTINCT u.id, u.name, u.email, a.center_id, rp.can_edit FROM users u
    JOIN user_assignments a ON a.user_id = u.id AND a.company_id = ?
    JOIN roles r ON r.id = a.role_id AND r.deleted_at IS NULL
    JOIN role_permissions rp ON rp.role_id = a.role_id AND rp.can_create = 1
    JOIN apps ap ON ap.id = rp.app_id AND ap.\`key\` = 'tpv'
    WHERE u.deleted_at IS NULL AND u.active = 1 AND u.is_superadmin = 0 ORDER BY u.name`, companyId);
}
async function saveUsers(req, termId, users) {
  if (!Array.isArray(users)) throw httpError(400, 'Lista de usuarios no válida');
  const ok = new Set((await sellers(req.companyId)).map((u) => u.id));
  const ids = [...new Set(users.map(Number))];
  const bad = ids.filter((id) => !ok.has(id));
  if (bad.length) throw httpError(400, 'Algún usuario no puede vender en el TPV de esta empresa');
  await run('DELETE FROM tpv_terminal_users WHERE terminal_id = ?', termId);
  for (const id of ids) await run('INSERT INTO tpv_terminal_users (terminal_id, user_id) VALUES (?, ?)', termId, id);
}
router.get('/users', wrap(async (req, res) => {
  const c = await ctx(req);
  if (!anyGrant(c, 'edit')) throw httpError(403, 'No puedes configurar el TPV');
  const map = new Map();
  for (const u of await sellers(req.companyId)) {
    const x = map.get(u.id) || { id: u.id, name: u.name, email: u.email, centers: [], manages: [] };
    x.centers.push(u.center_id); if (u.can_edit) x.manages.push(u.center_id); map.set(u.id, x);
  }
  res.json([...map.values()]);
}));

/** Cuadro «usuarios × cajas»: guarda de una vez quién vende en cada terminal ({ terminals: [{ id, users: [...] }] }). */
router.put('/terminal-users', wrap(async (req, res) => {
  const c = await ctx(req);
  const list = Array.isArray(req.body && req.body.terminals) ? req.body.terminals.slice(0, 500) : null;
  if (!list) throw httpError(400, 'Faltan los terminales');
  const done = [];
  await tx(async () => {
    for (const x of list) {
      const t = await terminal(c, req, x.id);
      need(c, 'edit', req, t.center_id, `No puedes configurar el terminal «${t.name}»`);
      await saveUsers(req, t.id, Array.isArray(x.users) ? x.users : []);
      done.push(`${t.name}: ${(x.users || []).length ? `${x.users.length} usuario${x.users.length === 1 ? '' : 's'}` : 'nadie'}`);
    }
  });
  if (done.length) await audit(req, { entity: 'tpv', entityId: null, action: 'update', summary: `Usuarios de las cajas · ${done.join(' · ')}`.slice(0, 1000), companyId: req.companyId, appId: c.appId });
  res.json({ ok: true, changed: done.length });
}));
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
  const printer = printerFromBody(req.body.printer);
  const id = Number((await run('INSERT INTO tpv_terminals (company_id, center_id, name, serie, footer, printer) VALUES (?,?,?,?,?,?)',
    req.companyId, centerId, name, serie, String(req.body.footer || '').slice(0, 500) || null, JSON.stringify(printer))).lastInsertRowid);
  if (req.body.users !== undefined) await saveUsers(req, id, req.body.users);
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
  const printer = req.body.printer !== undefined ? printerFromBody(req.body.printer) : printerOf(t);
  // emparejar con la caja de otra empresa (el mismo puesto): hay que poder configurarla también
  let pair;
  if (req.body.pair_id !== undefined && Number(req.body.pair_id || 0) !== Number(t.pair_id || 0)) {
    if (req.body.pair_id) {
      const p = await get('SELECT * FROM tpv_terminals WHERE id = ? AND company_id <> ? AND active = 1 AND deleted_at IS NULL', Number(req.body.pair_id), req.companyId);
      const pc = p && await ctxFor(req, c, p.company_id);
      if (!p || !pc || !canAt(pc, 'edit', req, p.center_id)) throw httpError(403, 'No puedes emparejar con esa caja: tiene que ser de otra empresa tuya en la que configures el TPV');
      pair = p;
    } else pair = null;
  }
  await tx(async () => {
    await run('UPDATE tpv_terminals SET name = ?, footer = ?, active = ?, printer = ? WHERE id = ?', name, footer, active, JSON.stringify(printer), t.id);
    if (pair !== undefined) {
      const ids = [t.id, t.pair_id, pair && pair.id, pair && pair.pair_id].filter(Boolean);
      await run(`UPDATE tpv_terminals SET pair_id = NULL WHERE id IN (${IN(ids)}) OR pair_id IN (${IN(ids)})`, ...ids, ...ids);
      if (pair) { await run('UPDATE tpv_terminals SET pair_id = ? WHERE id = ?', pair.id, t.id); await run('UPDATE tpv_terminals SET pair_id = ? WHERE id = ?', t.id, pair.id); }
    }
    if (req.body.users !== undefined) await saveUsers(req, t.id, req.body.users);
  });
  if (pair !== undefined) {
    await audit(req, { entity: 'tpv', entityId: t.id, action: 'update', summary: pair ? `Caja «${name}» emparejada con «${pair.name}» de otra empresa (mismo puesto)` : `Caja «${name}» ya no está emparejada`, companyId: req.companyId, appId: c.appId });
    if (pair) await audit(req, { entity: 'tpv', entityId: pair.id, action: 'update', summary: `Caja «${pair.name}» emparejada con «${name}» de otra empresa (mismo puesto)`, companyId: pair.company_id, appId: c.appId });
  }
  await audit(req, { entity: 'tpv', entityId: t.id, action: 'update', summary: `Terminal de TPV «${name}»${active ? '' : ' (desactivado)'}`, companyId: req.companyId, appId: c.appId });
  res.json({ ok: true });
}));

/** Lo que tiene una caja (para preguntar qué hacer con ello al eliminarla). */
router.get('/terminals/:id/usage', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.params.id);
  need(c, 'edit', req, t.center_id);
  const n = await get("SELECT COUNT(*) n, SUM(kind = 'return') r, MIN(issued_date) first, MAX(issued_date) last FROM tpv_tickets WHERE terminal_id = ?", t.id);
  res.json({ can_delete_all: !!req.user.is_superadmin || !Number(n.n), tickets: Number(n.n) || 0, returns: Number(n.r) || 0, first: n.first, last: n.last,
    sessions: Number((await get('SELECT COUNT(*) n FROM tpv_sessions WHERE terminal_id = ?', t.id)).n) || 0, open: !!(await openSession(t.id)) });
}));

/**
 * Eliminar una caja: ?tickets=keep la quita guardando sus tickets, cierres y cobros (siguen en las consultas y el Excel;
 * su serie queda reservada); ?tickets=delete la borra con todo lo suyo. Tiene que estar cerrada.
 */
router.delete('/terminals/:id', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.params.id);
  need(c, 'edit', req, t.center_id, 'No puedes eliminar este terminal');
  const mode = req.query.tickets;
  if (!['keep', 'delete'].includes(mode)) throw httpError(400, 'Di si se guardan o se borran los tickets de la caja');
  if (await openSession(t.id)) throw httpError(409, 'La caja está abierta: ciérrala antes de eliminarla');
  const n = Number((await get('SELECT COUNT(*) n FROM tpv_tickets WHERE terminal_id = ?', t.id)).n) || 0;
  // borrar ventas ya registradas: solo el super administrador (cajas de prueba o creadas por error)
  if (mode === 'delete' && n && !req.user.is_superadmin) throw httpError(403, 'Solo el super administrador puede borrar una caja con sus tickets: elimínala guardando sus tickets');
  if (mode === 'delete') {
    const ext = await get('SELECT o.code FROM tpv_tickets x JOIN tpv_tickets o ON o.id = x.original_id WHERE o.terminal_id = ? AND x.terminal_id <> ? LIMIT 1', t.id, t.id);
    if (ext) throw httpError(409, `Otra caja ha hecho devoluciones de tickets de esta (por ejemplo, del ${ext.code}): elimínala guardando sus tickets`);
    // y al revés: si esta devolvió tickets de otra caja, borrarla los dejaría otra vez «sin devolver» (se podrían devolver dos veces)
    const own = await get('SELECT o.code FROM tpv_tickets x JOIN tpv_tickets o ON o.id = x.original_id WHERE x.terminal_id = ? AND o.terminal_id <> ? LIMIT 1', t.id, t.id);
    if (own) throw httpError(409, `Esta caja ha hecho devoluciones de tickets de otra caja (por ejemplo, del ${own.code}): elimínala guardando sus tickets`);
    await tx(async () => {
      await run('DELETE p FROM tpv_payments p JOIN tpv_tickets k ON k.id = p.ticket_id WHERE k.terminal_id = ?', t.id);
      await run('DELETE l FROM tpv_lines l JOIN tpv_tickets k ON k.id = l.ticket_id WHERE k.terminal_id = ?', t.id);
      await run('DELETE FROM tpv_tickets WHERE terminal_id = ?', t.id);
      await run('DELETE FROM tpv_sessions WHERE terminal_id = ?', t.id);
      await run('DELETE FROM tpv_counters WHERE company_id = ? AND serie IN (?, ?)', req.companyId, t.serie, t.serie + 'R');
      await run('UPDATE tpv_terminals SET pair_id = NULL WHERE pair_id = ?', t.id);
      await run('DELETE FROM tpv_terminal_users WHERE terminal_id = ?', t.id);
      await run('DELETE FROM tpv_terminals WHERE id = ?', t.id);
      // la huella encadenada sigue desde el último ticket que queda
      const last = await get('SELECT id, hash FROM tpv_tickets WHERE company_id = ? ORDER BY id DESC LIMIT 1', req.companyId);
      await run('UPDATE tpv_chain SET last_hash = ?, last_ticket_id = ? WHERE company_id = ?', last ? last.hash : null, last ? last.id : null, req.companyId);
    });
  } else {
    await tx(async () => {
      await run('UPDATE tpv_terminals SET deleted_at = UTC_TIMESTAMP(), active = 0, pair_id = NULL WHERE id = ?', t.id);
      await run('UPDATE tpv_terminals SET pair_id = NULL WHERE pair_id = ?', t.id);
    });
  }
  await audit(req, { entity: 'tpv', entityId: t.id, action: 'delete', companyId: req.companyId, appId: c.appId,
    summary: mode === 'delete' ? `Caja «${t.name}» (serie ${t.serie}) eliminada con sus ${n} tickets, cierres y cobros` : `Caja «${t.name}» (serie ${t.serie}) eliminada; se guardan sus ${n} tickets` });
  res.json({ ok: true, mode, tickets: n });
}));

router.put('/sections', wrap(async (req, res) => {
  const c = await ctx(req);
  if (!anyGrant(c, 'edit')) throw httpError(403, 'No puedes cambiar las secciones del TPV');
  const list = Array.isArray(req.body.sections) ? req.body.sections : [];
  const out = []; const seen = new Set();
  for (const [i, x] of list.entries()) {
    const name = String((x && x.name) || '').trim().slice(0, 40);
    if (!name) continue;
    if (seen.has(name.toLowerCase())) throw httpError(400, `La sección «${name}» está repetida`);
    const color = /^#[0-9a-f]{6}$/i.test(String(x.color || '')) ? x.color : SECTION_COLORS[i % SECTION_COLORS.length];
    const origin = originOf(x.origin);
    seen.add(name.toLowerCase()); out.push(origin ? { name, color, origin } : { name, color });
  }
  if (!out.length) throw httpError(400, 'Tiene que haber al menos una sección');
  if (out.length > 24) throw httpError(400, 'Como mucho 24 secciones');
  await run('REPLACE INTO settings (`key`, value) VALUES (?, ?)', `tpv_secciones_${req.companyId}`, JSON.stringify(out));
  await audit(req, { entity: 'tpv', action: 'update', summary: `Secciones del TPV: ${out.map((x) => x.name).join(', ')}`, companyId: req.companyId, appId: c.appId });
  res.json(out);
}));

/** Opciones de la empresa en el TPV: si vende donaciones y su color. */
router.put('/options', wrap(async (req, res) => {
  const c = await ctx(req);
  if (!anyGrant(c, 'edit')) throw httpError(403, 'No puedes cambiar las opciones del TPV');
  const cur = await tpvOptions(req.companyId);
  const out = { donations: req.body.donations === undefined ? cur.donations : !!req.body.donations,
    color: /^#[0-9a-f]{6}$/i.test(String(req.body.color || '')) ? req.body.color : cur.color };
  await run('REPLACE INTO settings (`key`, value) VALUES (?, ?)', `tpv_opciones_${req.companyId}`, JSON.stringify(out));
  await audit(req, { entity: 'tpv', action: 'update', summary: `Opciones del TPV: ${out.donations ? 'vende donaciones (donado/comprado)' : 'no vende donaciones (todo es comprado)'}`, companyId: req.companyId, appId: c.appId });
  res.json(out);
}));

/** Cajas de las otras empresas de quien configura (en las que puede configurar) con las que emparejar un terminal. */
router.get('/pair-candidates', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.query.terminal);
  need(c, 'edit', req, t.center_id);
  const out = [];
  for (const co of req.companies || []) {
    if (co.id === req.companyId) continue;
    const pc = await ctxFor(req, c, co.id);
    for (const x of await all(`SELECT t.id, t.name, t.center_id, t.pair_id, ce.name center_name FROM tpv_terminals t LEFT JOIN centers ce ON ce.id = t.center_id
      WHERE t.company_id = ? AND t.active = 1 AND t.deleted_at IS NULL ORDER BY t.name`, co.id)) {
      if (canAt(pc, 'edit', req, x.center_id)) out.push({ ...x, company_id: co.id, company_name: co.name });
    }
  }
  res.json(out);
}));

router.put('/vat', wrap(async (req, res) => {
  const c = await ctx(req);
  if (!anyGrant(c, 'edit')) throw httpError(403, 'No puedes cambiar los tipos de IVA del TPV');
  const rates = [...new Set((Array.isArray(req.body.rates) ? req.body.rates : []).map((x) => Number(C.parseAmount(x))))];
  if (!rates.length) throw httpError(400, 'Tiene que haber al menos un tipo de IVA');
  if (rates.length > 6) throw httpError(400, 'Como mucho 6 tipos de IVA');
  for (const r of rates) if (!validRate(r)) throw httpError(400, `Tipo de IVA no válido: ${r}`);
  rates.sort((a, b) => b - a);
  const def = Number(C.parseAmount(req.body.default));
  const out = { rates, default: rates.includes(def) ? def : rates[0] };
  await run('REPLACE INTO settings (`key`, value) VALUES (?, ?)', `tpv_iva_${req.companyId}`, JSON.stringify(out));
  await audit(req, { entity: 'tpv', action: 'update', summary: `Tipos de IVA del TPV: ${rates.map((r) => C.qtyText(r) + ' %').join(', ')} (marcado: ${C.qtyText(out.default)} %)`, companyId: req.companyId, appId: c.appId });
  res.json(out);
}));

// caja
router.get('/terminals/:id/session', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.params.id);
  if (!['view', 'create'].some((p) => canSee(c, p, req, t))) throw httpError(403, 'No tienes acceso a este terminal');
  const s = await openSession(t.id);
  res.json(s ? { ...s, summary: await sessionSummary(s), stale: isStale(s), opened_date: openedDate(s) } : null);
}));

router.post('/terminals/:id/open', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.params.id);
  needSell(c, req, t, 'No puedes abrir la caja de este terminal');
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
  needSell(c, req, t, 'No puedes cerrar la caja de este terminal');
  if (s.closed_at) throw httpError(409, 'Esta caja ya está cerrada');
  const counted = C.r2(req.body.counted_cash);
  if (!Number.isFinite(counted) || counted < 0) throw httpError(400, 'Escribe el efectivo contado');
  const notes = String(req.body.notes || '').trim();
  const close = async (sx, sum, cnt, note) => {
    sum.counted_cash = cnt; sum.difference = C.r2(cnt - sum.expected_cash);
    const r = await run(`UPDATE tpv_sessions SET closed_by = ?, closed_by_name = ?, closed_at = ?, expected_cash = ?, counted_cash = ?, notes = ?, summary = ?
      WHERE id = ? AND closed_at IS NULL`, req.user.id, req.user.name, sqlDate(Date.now()), sum.expected_cash, cnt, note.slice(0, 1000) || null, JSON.stringify(sum), sx.id);
    if (!r.changes) throw httpError(409, 'Esta caja ya está cerrada');
  };
  const sum = await sessionSummary(s);
  if (!req.body.joint) {
    await close(s, sum, counted, notes);
    await audit(req, { entity: 'tpv', entityId: s.id, action: 'close', summary: `Cierre de caja en «${t.name}»: ${C.money(sum.total)}; descuadre ${C.money(sum.difference)}`, companyId: req.companyId, appId: c.appId });
    return res.json({ ...(await get('SELECT * FROM tpv_sessions WHERE id = ?', s.id)), summary: sum, terminal_name: t.name, center_id: t.center_id });
  }
  // cierre del puesto: un solo cajón con el dinero de las dos empresas. A cada una le toca su fondo y su efectivo
  // cobrado; el descuadre se apunta en la que se elija.
  const p = await pairOf(req, c, t);
  if (!p || !p.sell) throw httpError(403, 'No puedes cerrar la caja emparejada de la otra empresa');
  const ps = await openSession(p.id);
  if (!ps) throw httpError(409, `La caja «${p.name}» (${p.company_name}) ya está cerrada: cierra esta sola`);
  const psum = await sessionSummary(ps);
  const diff = C.r2(counted - sum.expected_cash - psum.expected_cash);
  const toPair = req.body.difference_to === 'pair';
  const mine = C.r2(sum.expected_cash + (toPair ? 0 : diff)); const theirs = C.r2(psum.expected_cash + (toPair ? diff : 0));
  if (mine < 0 || theirs < 0) throw httpError(400, 'Falta más dinero del que tiene esa empresa en el cajón: apunta el descuadre en la otra');
  const co = await get('SELECT name FROM companies WHERE id = ?', req.companyId);
  const both = `Cierre conjunto del puesto: «${t.name}» (${co.name}) y «${p.name}» (${p.company_name}). Contado en el cajón: ${C.money(counted)}; descuadre ${C.money(diff)}, apuntado en ${toPair ? p.company_name : co.name}.`;
  await tx(async () => {
    await close(s, sum, mine, [notes, both].filter(Boolean).join(' · '));
    await close(ps, psum, theirs, [notes, both].filter(Boolean).join(' · '));
  });
  await audit(req, { entity: 'tpv', entityId: s.id, action: 'close', summary: `Cierre de caja en «${t.name}»: ${C.money(sum.total)}; descuadre ${C.money(sum.difference)}. ${both}`.slice(0, 1000), companyId: req.companyId, appId: c.appId });
  await audit(req, { entity: 'tpv', entityId: ps.id, action: 'close', summary: `Cierre de caja en «${p.name}»: ${C.money(psum.total)}; descuadre ${C.money(psum.difference)}. ${both}`.slice(0, 1000), companyId: p.company_id, appId: c.appId });
  res.json({ ...(await get('SELECT * FROM tpv_sessions WHERE id = ?', s.id)), summary: sum, terminal_name: t.name, center_id: t.center_id,
    pair: { ...(await get('SELECT * FROM tpv_sessions WHERE id = ?', ps.id)), summary: psum, terminal_name: p.name, terminal_id: p.id, company_id: p.company_id, company_name: p.company_name } });
}));

router.get('/sessions', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.query.terminal);
  if (!canSee(c, 'view', req, t)) throw httpError(403, 'No tienes permiso para esto en el TPV de este centro');
  const rows = await all('SELECT * FROM tpv_sessions WHERE terminal_id = ? ORDER BY id DESC LIMIT 60', t.id);
  res.json(rows.map((s) => ({ ...s, summary: parse(s.summary, null) })));
}));

// venta
router.post('/sales', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.body.terminal_id);
  needSell(c, req, t, 'No puedes vender en este terminal');
  if (!t.active) throw httpError(400, 'Este terminal está desactivado');
  const raw = Array.isArray(req.body.lines) ? req.body.lines : [];
  if (!raw.length) throw httpError(400, 'El ticket no tiene líneas');
  if (raw.length > 300) throw httpError(400, 'Demasiadas líneas en un ticket');
  const vc = await vatConfig(req.companyId);
  const secs = await sections(req.companyId);
  const opts = await tpvOptions(req.companyId);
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
    const vat = l.vat === undefined || l.vat === null || l.vat === '' ? (art ? Number(art.iva ?? vc.default) : Number(vc.default)) : Number(l.vat);
    const description = String(l.description || (art && art.nombre) || '').trim().slice(0, 200);
    if (!description) throw httpError(400, 'Una línea no tiene descripción');
    if (!(qty > 0) || qty > 99999) throw httpError(400, `Cantidad no válida en «${description}»`);
    if (!Number.isFinite(price) || price < 0 || price > 999999) throw httpError(400, `Precio no válido en «${description}»`);
    if (!(discount >= 0 && discount <= 100)) throw httpError(400, `Descuento no válido en «${description}»`);
    if (!(C.VAT_RATES.includes(vat) || vc.rates.includes(vat)) || !validRate(vat)) throw httpError(400, `IVA no válido en «${description}»`);
    const line = { article_id: art ? art.id : null, code: art ? String(art.codigo || '').slice(0, 60) || null : null, family: art ? String(art.familia || '').slice(0, 100) || null : String(l.family || '').trim().slice(0, 100) || null,
      description, qty, price: Math.round(price * 10000) / 10000, discount, vat };
    line.total = C.lineTotal(line);
    // origen: el elegido en la línea; si no, el del artículo o el de la sección
    const sec = secs.find((x) => x.name === line.family);
    // (en la registradora, sin artículo: donado salvo que la sección sea «comprado»)
    line.origin = originOf(l.origin) || (art ? originOf(art.origen) || (sec && originOf(sec.origin)) || null : (sec && sec.origin === 'comprado' ? 'comprado' : 'donado'));
    if (!opts.donations) line.origin = 'comprado'; // empresa que no vende donaciones: todo es comprado
    // precio de compra del artículo (sin IVA, la unidad), si lo tiene: coste y margen en el Excel
    const pc = art && art.precio_compra !== undefined && art.precio_compra !== null && art.precio_compra !== '' ? Number(C.parseAmount(art.precio_compra)) : NaN;
    line.cost = Number.isFinite(pc) && pc >= 0 ? Math.round(pc * 10000) / 10000 : null;
    // valor de la donación: el escrito en la línea (por unidad); si no, el del artículo (o su precio) por la cantidad;
    // sin artículo, lo cobrado
    if (line.origin === 'donado') {
      const given = !(l.donation_unit === undefined || l.donation_unit === null || l.donation_unit === '');
      const typed = given ? Number(C.parseAmount(l.donation_unit)) : NaN;
      if (given && !(typed >= 0 && typed <= 999999)) throw httpError(400, `Valor de la donación no válido en «${description}»`);
      const ref = !Number.isNaN(typed) ? typed : art ? (art.valor_donacion !== undefined && art.valor_donacion !== null && art.valor_donacion !== '' ? Number(C.parseAmount(art.valor_donacion)) : Number(C.parseAmount(art.precio))) : NaN;
      line.donation_value = Number.isFinite(ref) && ref >= 0 ? C.r2(ref * qty) : line.total;
    } else line.donation_value = null;
    lines.push(line);
  }
  const total = C.totals(lines).total;
  const payments = cleanPayments(req.body.payments, total);
  const out = await tx(async () => {
    await get('SELECT id FROM tpv_terminals WHERE id = ? FOR UPDATE', t.id);
    const s = await openSession(t.id);
    if (!s) throw httpError(409, 'La caja está cerrada: ábrela antes de vender');
    needFresh(s);
    return saveTicket(req, { term: t, session: s, kind: 'sale', lines, payments });
  });
  await audit(req, { entity: 'tpv', entityId: out.id, action: 'sale', summary: `Ticket ${out.code}: ${C.money(out.total)}`, companyId: req.companyId, appId: c.appId });
  res.json(await ticketFull(out.id, req.companyId));
}));

// devolución sobre las líneas de un ticket
router.post('/returns', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.body.terminal_id);
  // devolver va con vender (permiso de crear y estar entre los usuarios de la caja); configurar es aparte
  needSell(c, req, t, 'No tienes permiso para hacer devoluciones en este terminal');
  const want = (Array.isArray(req.body.lines) ? req.body.lines : []).map((l) => ({ id: Number(l.line_id), qty: C.r3(l.qty) })).filter((l) => l.qty > 0);
  if (!want.length) throw httpError(400, 'Elige qué líneas y cuántas unidades se devuelven');
  const reason = String(req.body.reason || '').trim().slice(0, 300) || null;
  const out = await tx(async () => {
    const orig = await get("SELECT * FROM tpv_tickets WHERE id = ? AND company_id = ? AND kind = 'sale' FOR UPDATE", Number(req.body.original_id), req.companyId);
    if (!orig) throw httpError(404, 'Ticket no encontrado');
    if (!canAt(c, 'create', req, orig.center_id)) throw httpError(403, 'Ese ticket es de un centro en el que no puedes hacer devoluciones');
    await get('SELECT id FROM tpv_terminals WHERE id = ? FOR UPDATE', t.id);
    const s = await openSession(t.id);
    if (!s) throw httpError(409, 'La caja está cerrada: ábrela antes de hacer la devolución');
    needFresh(s);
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
      // el valor de la donación vuelve en proporción a lo devuelto
      const dv = o.donation_value === null || o.donation_value === undefined ? null : -C.r2(Number(o.donation_value) * w.qty / Number(o.qty));
      lines.push({ article_id: o.article_id, code: o.code, family: o.family, description: o.description, qty: -w.qty, price: Number(o.price), discount: Number(o.discount), vat: Number(o.vat), total: -totalBack, orig_line_id: o.id,
        origin: o.origin || null, donation_value: dv, cost: o.cost === null || o.cost === undefined ? null : Number(o.cost) });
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
  const tu = await terminalUsers(req.companyId);
  terms.forEach((t) => { t.users = tu[t.id] || []; });
  let list = terms.filter((t) => canSee(c, perm, req, t));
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
  const t = await get('SELECT id, center_id, terminal_id FROM tpv_tickets WHERE company_id = ? AND code = ?', req.companyId, code);
  if (!t || !(await ticketVisible(c, req, t, ['view', 'edit', 'create']))) throw httpError(404, `No hay ningún ticket ${code}`);
  res.json(await ticketFull(t.id, req.companyId));
}));

router.get('/tickets/:id', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await ticketFull(Number(req.params.id), req.companyId);
  if (!t || !(await ticketVisible(c, req, t, ['view', 'edit', 'create']))) throw httpError(404, 'Ticket no encontrado');
  res.json(t);
}));

// enviar el ticket por correo (el mismo diseño que el impreso)
router.post('/tickets/:id/email', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await ticketFull(Number(req.params.id), req.companyId);
  if (!t || !(await ticketVisible(c, req, t, ['view', 'edit', 'create']))) throw httpError(404, 'Ticket no encontrado');
  const to = String(req.body.to || '').trim().toLowerCase();
  if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(to) || to.length > 200) throw httpError(400, 'Escribe un correo válido (nombre@dominio.es)');
  const term = await get('SELECT * FROM tpv_terminals WHERE id = ? AND company_id = ?', t.terminal_id, req.companyId);
  if (term) { t.footer = term.footer; t.terminal_name = t.terminal_name || term.name; }
  const width = 42;
  let body = TK.html(TK.layout((await ticketTemplate(req.companyId)) || TK.DEFAULT_TEMPLATE, t, { width }), { width });
  // el logo va como imagen adjunta (muchos correos no enseñan imágenes «data:»)
  const attachments = [];
  body = body.replace(/src="data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)"/g, (m, mime, b64) => {
    const cid = `logo${attachments.length}@tpv`;
    attachments.push({ filename: `logo.${mime.split('/')[1]}`, content: Buffer.from(b64, 'base64'), contentType: mime, cid });
    return `src="cid:${cid}"`;
  });
  const co = await get('SELECT name FROM companies WHERE id = ?', req.companyId);
  const name = (co && co.name) || 'Ticket';
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${TK.CSS} .tk { font-size: 13px !important; width: auto !important; }</style></head>
    <body style="background:#f3f4f6;padding:16px"><div style="background:#fff;display:inline-block;padding:16px 20px;border-radius:8px">${body}</div></body></html>`;
  const text = TK.layout((await ticketTemplate(req.companyId)) || TK.DEFAULT_TEMPLATE, t, { width }).filter((r) => !r.logo).map((r) => r.s || '').join('\n');
  const { sendMail } = require('./mailer');
  await sendMail({ to, subject: `${name}: ${t.kind === 'return' ? 'devolución' : 'ticket'} ${t.code}`, text, html, attachments, companyId: req.companyId, userId: req.user.id });
  await audit(req, { entity: 'tpv', entityId: t.id, action: 'email', summary: `Ticket ${t.code} enviado por correo`, companyId: req.companyId, appId: c.appId });
  res.json({ ok: true, to });
}));

// impresora de tickets y cajón portamonedas
/** Imprime un ticket en la impresora del terminal y, si se pide, abre el cajón. */
router.post('/tickets/:id/print', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await ticketFull(Number(req.params.id), req.companyId);
  if (!t || !(await ticketVisible(c, req, t, ['view', 'edit', 'create']))) throw httpError(404, 'Ticket no encontrado');
  const term = await terminal(c, req, req.body.terminal_id || t.terminal_id);
  const drawer = !!req.body.drawer;
  if (drawer) needSell(c, req, term, 'No puedes abrir el cajón de este terminal');
  else if (!['view', 'create'].some((p) => canSee(c, p, req, term))) throw httpError(403, 'No puedes imprimir en este terminal');
  const print = req.body.print !== false;
  if (!print && !drawer) return res.json({ ok: true });
  t.footer = term.footer; t.terminal_name = t.terminal_name || term.name;
  const bytes = print ? ESC.ticketBytes(t, printerOf(term), { drawer, copy: !!req.body.copy, template: await ticketTemplate(req.companyId) }) : ESC.drawerBytes(printerOf(term));
  res.json(await output(term, bytes));
}));

/** Diseño del ticket (plantilla por bloques de la empresa). `template: null` vuelve al de serie. */
router.put('/ticket-template', wrap(async (req, res) => {
  const c = await ctx(req);
  if (!anyGrant(c, 'edit')) throw httpError(403, 'No puedes configurar el TPV');
  const key = `tpv_ticket_${req.companyId}`;
  if (req.body.template === null) {
    await run('DELETE FROM settings WHERE `key` = ?', key);
    await audit(req, { entity: 'tpv', action: 'update', summary: 'Diseño del ticket del TPV: el de serie', companyId: req.companyId, appId: c.appId });
    return res.json({ template: null });
  }
  const tpl = TK.normalize(req.body.template);
  // datos de otras apps: solo de las que puede ver quien guarda el diseño
  for (const k of varKeys(tpl).filter((x) => x.startsWith('app.'))) {
    const app = await get('SELECT id, name FROM apps WHERE `key` = ?', k.split('.')[1]);
    if (!app) throw httpError(400, `El dato {${k}} es de una aplicación que no existe`);
    if (!(await grantsFor(req.user, req.companyId, app.id)).view.length) throw httpError(403, `No puedes poner en el ticket datos de «${app.name}»: no tienes acceso a esa aplicación`);
  }
  await run('INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', key, JSON.stringify(tpl));
  await audit(req, { entity: 'tpv', action: 'update', summary: `Diseño del ticket del TPV (${tpl.blocks.length} bloques${tpl.blocks.some((b) => b.type === 'logo') ? ', con logotipo' : ''})`, companyId: req.companyId, appId: c.appId });
  res.json({ template: tpl });
}));
/** Valores de datos del ticket (centro, empresa, otras apps) para la vista previa del diseñador. */
router.post('/ticket-vars', wrap(async (req, res) => {
  const c = await ctx(req);
  if (!anyGrant(c, 'edit')) throw httpError(403, 'No puedes configurar el TPV');
  const t = req.body.terminal_id ? await terminal(c, req, req.body.terminal_id) : null;
  const keys = (Array.isArray(req.body.keys) ? req.body.keys : []).map((k) => String(k).toLowerCase()).filter((k) => /^((centro|empresa|app)\.[\w.]+|centro_direccion|centro_codigo)$/.test(k)).slice(0, 50);
  res.json(await ticketVars(req.companyId, t ? t.center_id : null, keys));
}));
/** Ticket de ejemplo con un diseño (aún sin guardar) por la impresora del terminal. */
router.post('/ticket-template/test', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.body.terminal_id);
  need(c, 'edit', req, t.center_id);
  const tpl = req.body.template ? TK.normalize(req.body.template) : await ticketTemplate(req.companyId);
  const company = await get('SELECT name, cif, address, phone, email FROM companies WHERE id = ?', req.companyId);
  const sample = { ...TK.sample(company || {}), terminal_name: t.name, footer: t.footer || '', center_name: (await get('SELECT name FROM centers WHERE id = ?', t.center_id) || {}).name || '',
    vars: await ticketVars(req.companyId, t.center_id, varKeys(tpl)) };
  res.json(await output(t, ESC.ticketBytes(sample, printerOf(t), { template: tpl })));
}));

/** Abrir el cajón sin venta (queda en la auditoría). */
router.post('/terminals/:id/drawer', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.params.id);
  needSell(c, req, t, 'No puedes abrir el cajón de este terminal');
  const out = await output(t, ESC.drawerBytes(printerOf(t)));
  await audit(req, { entity: 'tpv', entityId: t.id, action: 'drawer', summary: `Apertura del cajón sin venta en «${t.name}»${req.body && req.body.reason ? `: ${String(req.body.reason).slice(0, 200)}` : ''}`, companyId: req.companyId, appId: c.appId });
  res.json(out);
}));

/** Página de prueba (con la configuración que se está escribiendo, aún sin guardar). */
router.post('/terminals/:id/test', wrap(async (req, res) => {
  const c = await ctx(req);
  const t = await terminal(c, req, req.params.id);
  need(c, 'edit', req, t.center_id);
  const cfg = req.body.printer ? printerFromBody(req.body.printer) : printerOf(t);
  const bytes = req.body.drawer ? ESC.drawerBytes(cfg) : ESC.testBytes(cfg, t.name);
  res.json(await output({ ...t, printer: JSON.stringify(cfg) }, bytes));
}));

/** Reimprimir el cierre de una caja en la impresora del terminal. */
router.post('/sessions/:id/print', wrap(async (req, res) => {
  const c = await ctx(req);
  const s = await get('SELECT s.* FROM tpv_sessions s JOIN tpv_terminals t ON t.id = s.terminal_id WHERE s.id = ? AND t.company_id = ?', Number(req.params.id), req.companyId);
  if (!s) throw httpError(404, 'Caja no encontrada');
  const t = await terminal(c, req, s.terminal_id);
  if (!['view', 'create'].some((p) => canSee(c, p, req, t))) throw httpError(403, 'No puedes imprimir en este terminal');
  s.summary = parse(s.summary, null) || await sessionSummary(s);
  const company = await get('SELECT name FROM companies WHERE id = ?', req.companyId);
  res.json(await output(t, ESC.closingBytes(s, t, company || {}, printerOf(t))));
}));

// exportación para la contabilidad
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
const nameRange = ({ from, to }) => (from === to ? from : `${from}_${to}`);

/**
 * Excel con los tickets de unas fechas, para hacer el asiento del día:
 *  «Por terminal e IVA»: ventas, devoluciones, total, base y cuota de cada tipo de IVA por terminal (con subtotales);
 *  «Por día y terminal»: ventas, devoluciones, total, cobrado por forma de pago y base/IVA por tipo;
 *  «Tickets»: un renglón por ticket; «Líneas»: un renglón por línea (descripción, sección, cantidad, precio…).
 */
router.get('/export/tickets.xlsx', wrap(async (req, res) => {
  const c = await ctx(req);
  const d = await exportData(c, req);
  const lines = d.tickets.length ? await all(`SELECT * FROM tpv_lines WHERE ticket_id IN (${IN(d.tickets)}) ORDER BY ticket_id, line_no`, ...d.tickets.map((t) => t.id)) : [];
  const byId = Object.fromEntries(d.tickets.map((t) => [t.id, t]));
  const rates = [...new Set(d.tickets.flatMap((t) => t.taxes.map((x) => Number(x.rate))))].sort((a, b) => b - a);
  const methods = Object.keys(C.METHODS);
  const wb = new ExcelJS.Workbook(); wb.creator = 'ERP · TPV';
  const EUR = '#,##0.00 [$€-es-ES];[Red]-#,##0.00 [$€-es-ES]';
  const sheet = (name, cols) => {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = cols.map(([header, key, width, money]) => ({ header, key, width, style: money ? { numFmt: EUR } : {} }));
    ws.getRow(1).font = { bold: true }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
    return ws;
  };
  const termName = (id) => (d.terminals[id] || {}).name || '';
  const termCenter = (id) => d.centers[(d.terminals[id] || {}).center_id] || 'Todos';
  const termOrder = (a, b) => termName(a).localeCompare(termName(b), 'es') || a - b;
  // por terminal y tipo de IVA (todo el periodo)
  const byTerm = new Map();
  for (const t of d.tickets) {
    const m = byTerm.get(t.terminal_id) || new Map(); byTerm.set(t.terminal_id, m);
    for (const x of t.taxes) {
      const g = m.get(Number(x.rate)) || { ventas: 0, devol: 0, total: 0, base: 0, iva: 0 };
      g[t.kind === 'sale' ? 'ventas' : 'devol'] = C.r2(g[t.kind === 'sale' ? 'ventas' : 'devol'] + Number(x.total));
      g.total = C.r2(g.total + Number(x.total)); g.base = C.r2(g.base + Number(x.base)); g.iva = C.r2(g.iva + Number(x.tax));
      m.set(Number(x.rate), g);
    }
  }
  const ws0 = sheet('Por terminal e IVA', [['Terminal', 'term', 20], ['Centro', 'centro', 20], ['IVA %', 'rate', 8], ['Ventas', 'ventas', 13, 1], ['Devoluciones', 'devol', 13, 1],
    ['Total', 'total', 13, 1], ['Base imponible', 'base', 14, 1], ['Cuota IVA', 'iva', 13, 1]]);
  const add = (a, g) => { for (const k of ['ventas', 'devol', 'total', 'base', 'iva']) a[k] = C.r2((a[k] || 0) + g[k]); return a; };
  const grand = new Map();
  for (const id of [...byTerm.keys()].sort(termOrder)) {
    const m = byTerm.get(id); const sub = { term: `Total ${termName(id)}` };
    for (const r of [...m.keys()].sort((a, b) => b - a)) {
      const g = m.get(r);
      ws0.addRow({ term: termName(id), centro: termCenter(id), rate: r, ...g });
      add(sub, g); grand.set(r, add(grand.get(r) || {}, g));
    }
    ws0.addRow(sub).font = { bold: true };
  }
  if (byTerm.size > 1) {
    ws0.addRow({});
    const all = { term: 'TOTAL' };
    for (const r of [...grand.keys()].sort((a, b) => b - a)) { ws0.addRow({ term: 'Todos los terminales', rate: r, ...grand.get(r) }); add(all, grand.get(r)); }
    ws0.addRow(all).font = { bold: true };
  }
  // resumen por día y terminal
  const days = new Map();
  for (const t of d.tickets) {
    const key = `${t.issued_date}|${termName(t.terminal_id)}|${t.terminal_id}`;
    const g = days.get(key) || { fecha: fmtD(t.issued_date), term: termName(t.terminal_id), n: 0, nd: 0, ventas: 0, devol: 0, total: 0, first: '', last: '' };
    g.total = C.r2(g.total + Number(t.total));
    if (t.kind === 'sale') { g.n++; if (!g.first) g.first = t.code; g.last = t.code; } else g.nd++;
    if (t.kind === 'sale') g.ventas = C.r2(g.ventas + Number(t.total)); else g.devol = C.r2(g.devol + Number(t.total));
    for (const p of t.pays) g['m_' + p.method] = C.r2((g['m_' + p.method] || 0) + Number(p.amount));
    for (const x of t.taxes) {
      g['b' + x.rate] = C.r2((g['b' + x.rate] || 0) + Number(x.base)); g['i' + x.rate] = C.r2((g['i' + x.rate] || 0) + Number(x.tax));
    }
    days.set(key, g);
  }
  const ws1 = sheet('Por día y terminal', [['Fecha', 'fecha', 12], ['Terminal', 'term', 18], ['Nº ventas', 'n', 10], ['Primer ticket', 'first', 18], ['Último ticket', 'last', 18], ['Nº devoluciones', 'nd', 14],
    ['Ventas', 'ventas', 13, 1], ['Devoluciones', 'devol', 13, 1], ['Total', 'total', 13, 1],
    ...methods.map((m) => [C.METHODS[m], 'm_' + m, 13, 1]),
    ...rates.flatMap((r) => [[`Base ${C.qtyText(r)} %`, 'b' + r, 13, 1], [`IVA ${C.qtyText(r)} %`, 'i' + r, 12, 1]])]);
  const dayRows = [...days.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, g]) => g);
  for (const g of dayRows) ws1.addRow(g);
  if (dayRows.length > 1) {
    const tot = { fecha: 'TOTAL' };
    for (const g of dayRows) for (const [k, v] of Object.entries(g)) if (typeof v === 'number') tot[k] = C.r2((tot[k] || 0) + v);
    ws1.addRow(tot).font = { bold: true };
  }
  // tickets
  const ws2 = sheet('Tickets', [['Fecha', 'fecha', 12], ['Hora', 'hora', 8], ['Ticket', 'code', 18], ['Tipo', 'tipo', 12], ['Devolución de', 'orig', 18],
    ['Terminal', 'term', 16], ['Centro', 'centro', 18], ['Total', 'total', 12, 1], ['Forma de pago', 'pago', 22], ['Atendió', 'user', 20], ['Motivo', 'reason', 28]]);
  for (const t of d.tickets) {
    ws2.addRow({ fecha: fmtD(t.issued_date), hora: fmtT(t.issued_at), code: t.code, tipo: t.kind === 'sale' ? 'Venta' : 'Devolución', orig: t.original_code || '',
      term: (d.terminals[t.terminal_id] || {}).name || '', centro: d.centers[t.center_id] || '', total: Number(t.total),
      pago: t.pays.map((p) => C.METHODS[p.method] || p.method).join(' + '), user: t.user_name || '', reason: t.reason || '' });
  }
  // líneas
  // donaciones: solo si la empresa las vende (o hay alguna en las fechas); coste y margen: si algo tiene precio de compra
  const don = (await tpvOptions(req.companyId)).donations || lines.some((l) => l.origin === 'donado');
  const hasCost = lines.some((l) => l.cost !== null);
  const baseOf = (l) => C.r2(Number(l.total) / (1 + Number(l.vat) / 100));
  const costOf = (l) => (l.cost === null ? null : C.r2(Number(l.cost) * Number(l.qty)));
  const ws3 = sheet('Líneas', [['Fecha', 'fecha', 12], ['Terminal', 'term', 16], ['Ticket', 'code', 18], ['Tipo', 'tipo', 12], ['Descripción', 'desc', 34], ['Sección', 'fam', 16], ['Código', 'cod', 14],
    ['Cantidad', 'qty', 10], ['Precio', 'price', 12, 1], ['Dto. %', 'disc', 8], ['Importe', 'total', 12, 1], ['IVA %', 'vat', 8],
    ...(don ? [['Origen', 'origin', 11], ['Valor de la donación', 'dv', 14, 1], ['Diferencia', 'diff', 12, 1]] : []),
    ...(hasCost ? [['Base (sin IVA)', 'base', 13, 1], ['Coste (compra)', 'cost', 13, 1], ['Margen', 'margin', 12, 1]] : [])]);
  for (const l of lines) {
    const t = byId[l.ticket_id]; const cost = costOf(l);
    ws3.addRow({ fecha: fmtD(t.issued_date), term: termName(t.terminal_id), code: t.code, tipo: t.kind === 'sale' ? 'Venta' : 'Devolución', desc: l.description, fam: l.family || '', cod: l.code || '',
      qty: Number(l.qty), price: Number(l.price), disc: Number(l.discount) || null, total: Number(l.total), vat: Number(l.vat),
      origin: ORIGINS[l.origin] || '', dv: l.donation_value === null ? null : Number(l.donation_value), diff: l.donation_value === null ? null : C.r2(Number(l.total) - Number(l.donation_value)),
      base: baseOf(l), cost, margin: cost === null ? null : C.r2(baseOf(l) - cost) });
  }
  // coste y margen por terminal y sección (de lo que tiene precio de compra; lo demás, aparte)
  if (hasCost) {
    const cm = new Map();
    for (const l of lines) {
      const t = byId[l.ticket_id];
      const key = `${termName(t.terminal_id)}|${t.terminal_id}|${l.family || ''}`;
      const g = cm.get(key) || { term: termName(t.terminal_id), centro: termCenter(t.terminal_id), fam: l.family || '', n: 0, base: 0, cost: 0, margin: 0, nocost: 0 };
      if (l.cost === null) g.nocost = C.r2(g.nocost + baseOf(l));
      else { g.n = C.r3(g.n + Number(l.qty)); g.base = C.r2(g.base + baseOf(l)); g.cost = C.r2(g.cost + costOf(l)); g.margin = C.r2(g.base - g.cost); }
      cm.set(key, g);
    }
    const ws5 = sheet('Coste y margen', [['Terminal', 'term', 20], ['Centro', 'centro', 18], ['Sección', 'fam', 16], ['Unidades', 'n', 10], ['Vendido sin IVA', 'base', 15, 1],
      ['Coste (compra)', 'cost', 14, 1], ['Margen', 'margin', 13, 1], ['Margen %', 'pct', 10], ['Vendido sin precio de compra (sin IVA)', 'nocost', 20, 1]]);
    const rows = [...cm.entries()].sort((a, b) => a[0].localeCompare(b[0], 'es', { numeric: true })).map(([, g]) => g);
    const pct = (g) => (g.base ? C.r2((g.margin / g.base) * 100) : null);
    for (const g of rows) ws5.addRow({ ...g, pct: pct(g) });
    const tot = { term: 'TOTAL', n: 0, base: 0, cost: 0, margin: 0, nocost: 0 };
    for (const g of rows) { for (const k of ['base', 'cost', 'margin', 'nocost']) tot[k] = C.r2(tot[k] + g[k]); tot.n = C.r3(tot.n + g.n); }
    ws5.addRow({ ...tot, pct: pct(tot) }).font = { bold: true };
    ws5.addRow({});
    ws5.addRow({ term: 'El margen es lo vendido sin IVA menos el precio de compra (sin IVA) de lo que lo tiene. Las devoluciones restan.' });
  }
  // donado / comprado por terminal e IVA: lo cobrado, su base y cuota y, en lo donado, el valor de la donación y la diferencia
  const og = new Map();
  for (const l of lines) {
    const t = byId[l.ticket_id]; const o = l.origin || '';
    const key = `${termName(t.terminal_id)}|${t.terminal_id}|${o === 'donado' ? 0 : o === 'comprado' ? 1 : 2}|${-Number(l.vat)}`;
    const g = og.get(key) || { term: termName(t.terminal_id), centro: termCenter(t.terminal_id), origin: ORIGINS[o] || 'Sin indicar', rate: Number(l.vat), n: 0, total: 0, base: 0, iva: 0, dv: null, diff: null };
    const tot = Number(l.total); const b = C.r2(tot / (1 + Number(l.vat) / 100));
    g.n = C.r3(g.n + Number(l.qty)); g.total = C.r2(g.total + tot); g.base = C.r2(g.base + b); g.iva = C.r2(g.total - g.base);
    if (l.donation_value !== null) { g.dv = C.r2((g.dv || 0) + Number(l.donation_value)); g.diff = C.r2(g.total - g.dv); }
    og.set(key, g);
  }
  const ws4 = don && sheet('Donado y comprado', [['Terminal', 'term', 20], ['Centro', 'centro', 18], ['Origen', 'origin', 12], ['IVA %', 'rate', 8], ['Unidades', 'n', 10],
    ['Cobrado', 'total', 13, 1], ['Base imponible', 'base', 14, 1], ['Cuota IVA', 'iva', 12, 1], ['Valor de la donación', 'dv', 16, 1], ['Diferencia', 'diff', 13, 1]]);
  const oRows = [...og.entries()].sort((a, b) => a[0].localeCompare(b[0], 'es', { numeric: true })).map(([, g]) => g);
  if (ws4) for (const g of oRows) ws4.addRow(g);
  if (ws4 && oRows.length) {
    ws4.addRow({});
    for (const [o, label] of [['Donado', 'TOTAL DONADO'], ['Comprado', 'TOTAL COMPRADO'], ['Sin indicar', 'TOTAL SIN INDICAR']]) {
      const rs = oRows.filter((g) => g.origin === o); if (!rs.length) continue;
      const tot = { term: label, n: 0, total: 0, base: 0, iva: 0 };
      for (const g of rs) { for (const k of ['total', 'base', 'iva']) tot[k] = C.r2(tot[k] + g[k]); tot.n = C.r3(tot.n + g.n); if (g.dv !== null) { tot.dv = C.r2((tot.dv || 0) + g.dv); tot.diff = C.r2(tot.total - tot.dv); } }
      ws4.addRow(tot).font = { bold: true };
    }
  }
  await audit(req, { entity: 'tpv', action: 'export', summary: `Exportación del TPV a Excel (${fmtD(d.from)} – ${fmtD(d.to)}, ${d.tickets.length} tickets)`, companyId: req.companyId, appId: c.appId });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="tpv-${nameRange(d)}.xlsx"`);
  await wb.xlsx.write(res); res.end();
}));


// ------------------------------------------------------------------------------------------------ panel de inicio
// Panel «🛒 Ventas del TPV» del inicio configurable: totales con desglose (por caja, centro, usuario, forma de pago,
// IVA, sección, artículo, día u hora), estado de las cajas o los últimos tickets. Solo cuenta los terminales que el
// usuario puede ver (permiso Ver del TPV en el centro de cada terminal).
const HOME_VIEWS = ['total', 'cajas', 'tickets'];
const HOME_METRICS = ['net', 'sales', 'returns', 'count', 'avg', 'base', 'tax', 'units'];
const HOME_GROUPS = ['', 'terminal', 'center', 'user', 'method', 'vat', 'family', 'origin', 'article', 'day', 'hour'];
const GROUP_LEVEL = { terminal: 'ticket', center: 'ticket', user: 'ticket', day: 'ticket', hour: 'ticket', method: 'pay', vat: 'line', family: 'line', origin: 'line', article: 'line' };
/** Paneles del TPV que salen por defecto en el inicio de quien tiene acceso (si el super admin no ha puesto otros). */
const HOME_DEFAULT = [
  { type: 'tpv', app: 'tpv', view: 'total', metric: 'net', period: 'today', group_by: 'terminal', size: 'sm', title: 'Ventas de hoy por caja' },
  { type: 'tpv', app: 'tpv', view: 'total', metric: 'net', period: 'month', group_by: 'method', size: 'sm', title: 'Ventas del mes por forma de pago' },
  { type: 'tpv', app: 'tpv', view: 'cajas', size: 'md', title: 'Estado de las cajas' },
  { type: 'tpv', app: 'tpv', view: 'tickets', period: 'today', limit: 8, size: 'lg', title: 'Tickets de hoy' },
];
/** Configuración de un panel del TPV (solo valores conocidos). */
function cleanHome(w) {
  const o = { app: 'tpv', view: HOME_VIEWS.includes(w.view) ? w.view : 'total', metric: HOME_METRICS.includes(w.metric) ? w.metric : 'net',
    period: String(w.period ?? 'today').slice(0, 12), group_by: HOME_GROUPS.includes(w.group_by) ? w.group_by : '',
    terminals: (Array.isArray(w.terminals) ? w.terminals : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 50),
    center: Number.isInteger(Number(w.center)) && Number(w.center) > 0 ? Number(w.center) : null,
    limit: Math.min(Math.max(Number(w.limit) || 10, 3), 50), chart: ['donut', 'columns'].includes(w.chart) ? w.chart : 'bars', color: /^#[0-9a-f]{6}$/i.test(w.color || '') ? w.color : '' };
  if (GROUP_LEVEL[o.group_by] === 'pay' && ['base', 'tax', 'units'].includes(o.metric)) o.group_by = '';
  return o;
}
/** Expresión SQL de la métrica según dónde se cuenta: tickets, líneas o pagos. */
function metricExpr(metric, level) {
  const col = { ticket: 't.total', line: 'l.total', pay: 'p.amount' }[level];
  const S = "t.kind = 'sale'"; const R = "t.kind = 'return'";
  const nSales = `COUNT(DISTINCT CASE WHEN ${S} THEN t.id END)`;
  switch (metric) {
    case 'sales': return `SUM(CASE WHEN ${S} THEN ${col} ELSE 0 END)`;
    case 'returns': return `-SUM(CASE WHEN ${R} THEN ${col} ELSE 0 END)`;
    case 'count': return nSales;
    case 'avg': return `SUM(CASE WHEN ${S} THEN ${col} ELSE 0 END) / NULLIF(${nSales}, 0)`;
    case 'base': return level === 'line' ? 'SUM(l.total / (1 + l.vat / 100))' : 'SUM(t.base)';
    case 'tax': return level === 'line' ? 'SUM(l.total - l.total / (1 + l.vat / 100))' : 'SUM(t.tax)';
    case 'units': return 'SUM(l.qty)';
    default: return `SUM(${col})`;
  }
}
const FROM_LEVEL = { ticket: 'tpv_tickets t', line: 'tpv_lines l JOIN tpv_tickets t ON t.id = l.ticket_id', pay: 'tpv_payments p JOIN tpv_tickets t ON t.id = p.ticket_id' };

router.post('/home', wrap(async (req, res) => {
  const c = await ctx(req);
  const w = cleanHome(req.body || {});
  const { periodRange, shiftedRange, PERIOD_STEP, PERIOD_PREV_LABEL } = require('./periods');
  const all0 = await all(`SELECT t.*, ce.name center_name FROM tpv_terminals t LEFT JOIN centers ce ON ce.id = t.center_id WHERE t.company_id = ? ORDER BY t.name`, req.companyId);
  const tu = await terminalUsers(req.companyId);
  all0.forEach((t) => { t.users = tu[t.id] || []; });
  // la empresa aún no tiene cajas: el panel sale a cero (con su aviso) en vez de desaparecer del inicio
  if (!all0.length) return res.json({ none: true, terminals: [], all: true, value: 0, count: 0, sum: 0, total: 0, groups: [], rows: [], cajas: [] });
  const visible = all0.filter((t) => canSee(c, 'view', req, t));
  if (!visible.length) throw httpError(403, 'No puedes ver las ventas de ningún terminal');
  let terms = visible;
  if (w.terminals.length) terms = terms.filter((t) => w.terminals.includes(t.id));
  if (w.center) terms = terms.filter((t) => t.center_id === w.center);
  const ids = terms.map((t) => t.id);
  const scope = { terminals: terms.map((t) => ({ id: t.id, name: t.name })), all: terms.length === visible.length };
  if (!ids.length) return res.json({ ...scope, value: 0, count: 0, groups: [], rows: [], cajas: [] });
  const base = `t.company_id = ? AND t.terminal_id IN (${IN(ids)})`; const bp = [req.companyId, ...ids];
  const range = periodRange(w.period, new Date(localDate() + 'T12:00:00'));

  if (w.view === 'cajas') {
    const today = localDate();
    const day = await all(`SELECT terminal_id, SUM(total) v, SUM(kind = 'sale') n FROM tpv_tickets t WHERE ${base} AND issued_date = ? GROUP BY terminal_id`, ...bp, today);
    const byT = Object.fromEntries(day.map((r) => [r.terminal_id, r]));
    const cajas = [];
    for (const t of terms.filter((x) => x.active)) {
      const s = await openSession(t.id);
      const sum = s ? await sessionSummary(s) : null;
      const last = s ? null : await get('SELECT closed_at, closed_by_name, counted_cash, expected_cash FROM tpv_sessions WHERE terminal_id = ? AND closed_at IS NOT NULL ORDER BY id DESC LIMIT 1', t.id);
      cajas.push({ id: t.id, name: t.name, center_name: t.center_name, open: !!s, stale: isStale(s), opened_at: s && s.opened_at, opened_by: s && s.opened_by_name,
        session_total: sum ? sum.total : 0, session_sales: sum ? sum.sales : 0, expected_cash: sum ? sum.expected_cash : null, methods: sum ? sum.methods : null,
        today_total: byT[t.id] ? C.r2(byT[t.id].v) : 0, today_count: byT[t.id] ? Number(byT[t.id].n) : 0,
        last_closed_at: last && last.closed_at, last_closed_by: last && last.closed_by_name,
        last_diff: last && last.counted_cash !== null && last.expected_cash !== null ? C.r2(last.counted_cash - last.expected_cash) : null });
    }
    return res.json({ ...scope, cajas });
  }

  if (w.view === 'tickets') {
    const rows = await all(`SELECT t.id, t.kind, t.code, t.issued_at, t.total, t.user_name, t.terminal_id FROM tpv_tickets t WHERE ${base}${range ? ' AND t.issued_date BETWEEN ? AND ?' : ''}
      ORDER BY t.id DESC LIMIT ${w.limit}`, ...bp, ...(range || []));
    const cnt = await get(`SELECT COUNT(*) n, SUM(total) v FROM tpv_tickets t WHERE ${base}${range ? ' AND t.issued_date BETWEEN ? AND ?' : ''}`, ...bp, ...(range || []));
    const pays = rows.length ? await all(`SELECT ticket_id, method FROM tpv_payments WHERE ticket_id IN (${IN(rows)})`, ...rows.map((r) => r.id)) : [];
    const names = Object.fromEntries(terms.map((t) => [t.id, t.name]));
    return res.json({ ...scope, range, total: Number(cnt.n), sum: C.r2(cnt.v || 0),
      rows: rows.map((r) => ({ ...r, total: Number(r.total), terminal_name: names[r.terminal_id], methods: [...new Set(pays.filter((p) => p.ticket_id === r.id).map((p) => C.METHODS[p.method] || p.method))] })) });
  }

  // totales
  const level = w.metric === 'units' ? 'line' : 'ticket';
  const valueIn = async (rg) => {
    const x = await get(`SELECT ${metricExpr(w.metric, level)} v, COUNT(DISTINCT CASE WHEN t.kind = 'sale' THEN t.id END) n FROM ${FROM_LEVEL[level]}
      WHERE ${base}${rg ? ' AND t.issued_date BETWEEN ? AND ?' : ''}`, ...bp, ...(rg || []));
    return { v: x.v === null ? 0 : C.r2(Number(x.v)), n: Number(x.n || 0) };
  };
  const tot = await valueIn(range);
  const out = { ...scope, value: tot.v, count: tot.n, range, groups: [] };
  if (range && PERIOD_STEP[w.period]) {
    const series = [];
    for (let k = 5; k >= 0; k--) {
      const rg = k === 0 ? range : shiftedRange(w.period, k);
      series.push({ from: rg[0], to: rg[1], value: k === 0 ? tot.v : (await valueIn(rg)).v });
    }
    out.series = series; out.prev = series[4].value; out.prev_label = PERIOD_PREV_LABEL[w.period];
  }
  if (w.group_by) {
    const gl = GROUP_LEVEL[w.group_by];
    const off = Number(isoMadrid().slice(-6, -3)) * 60;
    const col = { terminal: 't.terminal_id', center: 't.center_id', user: 't.user_id', day: 't.issued_date', hour: `HOUR(DATE_ADD(t.issued_at, INTERVAL ${off} MINUTE))`,
      method: 'p.method', vat: 'l.vat', family: 'l.family', origin: 'l.origin', article: 'l.description' }[w.group_by];
    const n = w.size === 'lg' ? 31 : w.group_by === 'day' ? 14 : 10;
    const order = w.group_by === 'hour' ? 'k ASC' : w.group_by === 'day' ? 'k DESC' : 'v DESC';
    let rows = await all(`SELECT ${col} k, ${metricExpr(w.metric, gl)} v, MAX(t.user_name) un FROM ${FROM_LEVEL[gl]}
      WHERE ${base}${range ? ' AND t.issued_date BETWEEN ? AND ?' : ''} GROUP BY ${col} ORDER BY ${order} LIMIT ${w.group_by === 'hour' ? 24 : n}`, ...bp, ...(range || []));
    if (w.group_by === 'day') rows = rows.reverse();
    const tn = Object.fromEntries(all0.map((t) => [t.id, t.name]));
    const cn = Object.fromEntries((await all('SELECT id, name FROM centers WHERE company_id = ?', req.companyId)).map((x) => [x.id, x.name]));
    const label = (r) => {
      const k = r.k;
      switch (w.group_by) {
        case 'terminal': return tn[k] || `Terminal ${k}`;
        case 'center': return k ? cn[k] || `Centro ${k}` : 'Sin centro';
        case 'user': return r.un || 'Sin usuario';
        case 'day': { const d = typeof k === 'string' ? k : localDate(new Date(k)); return `${d.slice(8, 10)}/${d.slice(5, 7)}`; }
        case 'hour': return `${String(k).padStart(2, '0')}:00`;
        case 'method': return C.METHODS[k] || k;
        case 'vat': return `IVA ${Number(k).toLocaleString('es-ES')} %`;
        case 'family': return k || 'Sin sección';
        case 'origin': return ORIGINS[k] || 'Sin indicar';
        default: return k || '(sin nombre)';
      }
    };
    out.groups = rows.map((r) => ({ label: label(r), value: r.v === null ? 0 : C.r2(Number(r.v)), key: r.k }));
  }
  res.json(out);
}));

/** Campos «Origen» y «Valor de la donación» en Artículos (instalaciones anteriores). */
async function addDonationFields() { await require('./structure').importStructure(ARTICULOS); }
/** Instalaciones anteriores: añade «Precio de compra» a Artículos y lo coloca detrás del precio de venta (también en el diseño del formulario). */
async function addCostField() {
  await require('./structure').importStructure(ARTICULOS);
  const app = await get('SELECT id, form_layout FROM apps WHERE `key` = ?', ART_APP);
  if (!app) return;
  const precio = await get("SELECT sort FROM fields WHERE app_id = ? AND `key` = 'precio'", app.id);
  if (precio) {
    await run("UPDATE fields SET sort = sort + 1 WHERE app_id = ? AND sort > ? AND `key` <> 'precio_compra'", app.id, precio.sort);
    await run("UPDATE fields SET sort = ? WHERE app_id = ? AND `key` = 'precio_compra'", precio.sort + 1, app.id);
  }
  const lay = parse(app.form_layout, null);
  if (lay && Array.isArray(lay.items) && !lay.items.includes('precio_compra')) {
    const i = lay.items.indexOf('precio');
    if (i >= 0) { lay.items.splice(i + 1, 0, 'precio_compra'); await run('UPDATE apps SET form_layout = ? WHERE id = ?', JSON.stringify(lay), app.id); }
  }
}

module.exports = { router, ensureTables, install, addDonationFields, addCostField, tpvOptions, fingerprint, isoMadrid, DEFAULT_SECTIONS, DEFAULT_VAT, cleanHome, HOME_DEFAULT };
