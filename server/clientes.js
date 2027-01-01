'use strict';
// Clientes: se guardan solos al hacer un parte (Recados) y luego se autocompletan por nombre o teléfono.
// La relación se configura por aplicación en apps.client_sync: { app, link, map: { campo_cliente: campo_de_la_app } }.
const { coEq, isShared } = require('./shared');
const { all, get, run, nextNumber } = require('./db');

const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const f = (key, label, type, width = 'md', extra = {}) => ({ key, label, type, width, show_in_list: 1, required: 0, unique_value: 0, height: 1, options: {}, ...extra });

/** Aplicación «Clientes». */
const CLIENTES = {
  format: 'erp-app-structure', version: 1,
  app: {
    key: 'clientes', name: 'Clientes', icon: '👤', color: '#0ea5e9', description: 'Personas y empresas a las que hacemos trabajos (se guardan solas desde los partes)',
    title_field: 'nombre', state_filter: 0,
    fields: [
      f('nombre', 'Nombre', 'text', 'lg', { required: 1 }), f('telefono', 'Teléfono', 'phone', 'sm'), f('telefono2', 'Otro teléfono', 'phone', 'sm', { show_in_list: 0 }),
      f('email', 'Email', 'email', 'md'), f('direccion', 'Dirección', 'text', 'lg'), f('dni', 'DNI / NIE / CIF', 'docid', 'sm', { unique_value: 1, options: { allowed: ['dni', 'nie', 'cif', 'pas'] } }),
      f('notas', 'Notas', 'textarea', 'full', { show_in_list: 0, height: 2 }),
    ],
    form_layout: { items: [{ section: 'Cliente' }, 'nombre', 'dni', 'telefono', 'telefono2', 'email', 'direccion', { section: 'Notas' }, 'notas'] },
  },
};

/**
 * Crea «Clientes» (si no existe) y la enlaza con Recados: campo «Cliente» y correspondencia de datos
 * (nombre ← solicitante, teléfono, email, dirección, DNI). Los permisos de Clientes, los mismos que los de Recados.
 */
async function ensureClientes() {
  const rec = await get("SELECT * FROM apps WHERE `key` = 'recados'");
  if (!rec || await get("SELECT id FROM apps WHERE `key` = 'clientes'")) return false;
  await require('./structure').importStructure(CLIENTES);
  const cli = await get("SELECT id FROM apps WHERE `key` = 'clientes'");
  for (const p of await all('SELECT * FROM role_permissions WHERE app_id = ?', rec.id)) {
    const cols = Object.keys(p).filter((k) => k.startsWith('can_') || k === 'only_own');
    await run(`INSERT INTO role_permissions (role_id, app_id, ${cols.join(',')}) VALUES (?,?,${cols.map(() => '?').join(',')})`, p.role_id, cli.id, ...cols.map((k) => p[k]));
  }
  const fields = await all('SELECT `key`, type, label FROM fields WHERE app_id = ? AND active = 1 ORDER BY sort, id', rec.id);
  const find = (test) => (fields.find(test) || {}).key;
  const map = {
    nombre: find((x) => x.key === 'solicitante') || find((x) => /solicitante|cliente|nombre/i.test(x.label) && x.type === 'text'),
    telefono: find((x) => x.type === 'phone'), email: find((x) => x.type === 'email'),
    direccion: find((x) => /direcci/i.test(x.label) && ['text', 'textarea'].includes(x.type)), dni: find((x) => x.type === 'docid'),
  };
  Object.keys(map).forEach((k) => { if (!map[k]) delete map[k]; });
  // el solicitante es el cliente
  if (map.nombre) await run("UPDATE fields SET label = 'Cliente' WHERE app_id = ? AND `key` = ? AND label = 'Solicitante' AND user_edited = 0", rec.id, map.nombre);
  await run('UPDATE apps SET client_sync = ? WHERE id = ?', JSON.stringify({ app: 'clientes', link: null, map }), rec.id);
  return true;
}

const digits = (s) => String(s || '').replace(/\D/g, '');
const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Configuración y datos del cliente que trae un registro (según la correspondencia). */
async function clientCtx(req, data) {
  const cfg = parse(req.appDef.client_sync, null);
  if (!cfg || !cfg.app || !cfg.map) return null;
  const app = await get('SELECT * FROM apps WHERE `key` = ? AND active = 1', cfg.app);
  if (!app) return null;
  const vals = {};
  for (const [cf, rf] of Object.entries(cfg.map)) if (data[rf] !== undefined && data[rf] !== '' && data[rf] !== null) vals[cf] = data[rf];
  return { cfg, app, vals };
}
/**
 * Busca si el cliente ya existe por sus datos únicos: DNI, teléfono (cualquiera de los suyos) o nombre exacto
 * (sin mayúsculas ni tildes). Devuelve { client, by } o null.
 */
async function findClient(req, ctx, centerId) {
  const { app, vals } = ctx;
  const order = 'ORDER BY (center_id <=> ?) DESC, id DESC LIMIT 1';
  if (vals.dni) {
    const c = await get(`SELECT * FROM records WHERE app_id = ? AND ${coEq(app)} AND deleted_at IS NULL AND UPPER(JSON_VALUE(data, '$.dni')) = UPPER(?) ${order}`, app.id, req.companyId, String(vals.dni), centerId);
    if (c) return { client: c, by: 'DNI' };
  }
  if (vals.telefono) {
    const t = digits(vals.telefono);
    const c = await get(`SELECT * FROM records WHERE app_id = ? AND ${coEq(app)} AND deleted_at IS NULL
      AND (REGEXP_REPLACE(COALESCE(JSON_VALUE(data, '$.telefono'), ''), '[^0-9]', '') = ? OR REGEXP_REPLACE(COALESCE(JSON_VALUE(data, '$.telefono2'), ''), '[^0-9]', '') = ?) ${order}`,
    app.id, req.companyId, t, t, centerId);
    if (c) return { client: c, by: 'teléfono' };
  }
  if (vals.nombre) {
    const rows = await all(`SELECT * FROM records WHERE app_id = ? AND ${coEq(app)} AND deleted_at IS NULL AND LOWER(JSON_VALUE(data, '$.nombre')) = LOWER(?) ORDER BY (center_id <=> ?) DESC, id DESC LIMIT 5`,
      app.id, req.companyId, String(vals.nombre).trim(), centerId);
    const c = rows.find((r) => plain(parse(r.data, {}).nombre) === plain(vals.nombre));
    if (c) return { client: c, by: 'nombre' };
  }
  return null;
}

/**
 * Guardar como cliente (el usuario ha dicho que sí al guardar un trabajo nuevo): solo si no existe ya
 * (mismo DNI, teléfono o nombre). Nunca se duplica ni se cambia un cliente existente. Devuelve { id, status } o null.
 */
async function syncClient(req, data, centerId) {
  const ctx = await clientCtx(req, data);
  if (!ctx) return null;
  const { app, vals } = ctx;
  if (!vals.nombre && !vals.telefono && !vals.dni) return null;
  const found = await findClient(req, ctx, centerId);
  if (found) return { id: found.client.id, status: 'exists', by: found.by };
  if (!vals.nombre) vals.nombre = String(vals.telefono || vals.dni);
  if (isShared(app)) centerId = null; // común a todas las empresas (Proveedores): sin centro
  const number = await nextNumber(app.id, req.companyId);
  const id = Number((await run('INSERT INTO records (app_id, company_id, number, center_id, data, created_by, updated_by) VALUES (?,?,?,?,?,?,?)',
    app.id, req.companyId, number, centerId, JSON.stringify(vals), req.user.id, req.user.id)).lastInsertRowid);
  await require('./audit').audit(req, { entity: 'record', entityId: id, action: 'create', appId: app.id, companyId: req.companyId, summary: `Alta desde ${req.appDef.name} · Nº ${number}` });
  return { id, status: 'created' };
}

/** Datos principales del cliente: si cambian en el trabajo se pregunta si se cambian también en su ficha. */
const PRIMARY = { nombre: 'Nombre', telefono: 'Teléfono', dni: 'DNI / NIE / CIF' };
const docKey = (s) => String(s || '').toUpperCase().replace(/[\s.-]/g, '');
const sameVal = (k, a, b) => (k === 'telefono' ? digits(a) === digits(b) : k === 'dni' ? docKey(a) === docKey(b) : plain(a) === plain(b));

/** Ficha de cliente por su id (de la app de clientes y de la empresa). */
async function clientById(req, app, id) {
  return get(`SELECT * FROM records WHERE id = ? AND app_id = ? AND ${coEq(app)} AND deleted_at IS NULL`, Number(id) || 0, app.id, req.companyId);
}

/**
 * Qué datos principales (nombre, teléfono, DNI) del trabajo son distintos de los de la ficha del cliente. Solo cuentan los
 * que se han escrito (un dato vacío no borra el de la ficha). Si el nuevo teléfono o DNI ya es de otro cliente, no se
 * propone (iría a parar a dos fichas): se devuelve en «conflicts».
 */
async function primaryChanges(req, ctx, client) {
  const cd = parse(client.data, {});
  const changes = [], conflicts = [];
  for (const k of Object.keys(PRIMARY)) {
    if (!ctx.cfg.map[k]) continue;
    const to = ctx.vals[k];
    if (to === undefined || to === null || String(to).trim() === '') continue;
    if (sameVal(k, cd[k], to) || (k === 'telefono' && cd.telefono2 && sameVal(k, cd.telefono2, to))) continue;
    if (k !== 'nombre') {
      const other = await findClient(req, { app: ctx.app, vals: { [k]: to } }, null);
      if (other && other.client.id !== client.id) { conflicts.push({ field: k, label: PRIMARY[k], to: String(to), number: other.client.number, name: parse(other.client.data, {}).nombre || '' }); continue; }
    }
    changes.push({ field: k, label: PRIMARY[k], from: cd[k] === undefined || cd[k] === null ? '' : String(cd[k]), to: String(to) });
  }
  return { changes, conflicts };
}

/**
 * Antes de guardar: ¿este cliente ya existe? (para preguntar si se guarda como cliente) y, si existe, ¿han cambiado
 * su nombre, teléfono o DNI? (para preguntar si se cambian en su ficha). El cliente es el elegido en las sugerencias
 * (clientId), el del trabajo antes de modificarlo (before) o, si no, el que coincide con los datos escritos.
 */
async function clientMatch(req, data, centerId, { clientId = null, before = null } = {}) {
  const ctx = await clientCtx(req, data);
  if (!ctx || (!ctx.vals.nombre && !ctx.vals.telefono && !ctx.vals.dni)) return { applies: false };
  let f = null;
  if (clientId) { const c = await clientById(req, ctx.app, clientId); if (c) f = { client: c, by: 'cliente elegido' }; }
  if (!f && before) { const bctx = await clientCtx(req, before); if (bctx && (bctx.vals.nombre || bctx.vals.telefono || bctx.vals.dni)) f = await findClient(req, bctx, centerId); }
  if (!f) f = await findClient(req, ctx, centerId);
  if (!f) return { applies: true, exists: false, name: ctx.vals.nombre || ctx.vals.telefono || ctx.vals.dni };
  const d = parse(f.client.data, {});
  const { changes, conflicts } = await primaryChanges(req, ctx, f.client);
  return { applies: true, exists: true, by: f.by, id: f.client.id, number: f.client.number, name: d.nombre || '', changes, conflicts };
}

/**
 * Cambiar en la ficha del cliente los datos principales que han cambiado en el trabajo (el usuario ha dicho que sí).
 * Solo nombre, teléfono y DNI, y nunca un teléfono o DNI que ya sea de otro cliente. Devuelve { id, status, fields } o null.
 */
async function updateClient(req, data, clientId) {
  const ctx = await clientCtx(req, data);
  if (!ctx) return null;
  const client = await clientById(req, ctx.app, clientId);
  if (!client) return null;
  const { changes } = await primaryChanges(req, ctx, client);
  if (!changes.length) return { id: client.id, status: 'same', fields: [] };
  const cd = parse(client.data, {});
  for (const c of changes) cd[c.field] = ctx.vals[c.field];
  await run('UPDATE records SET data = ?, search_text = NULL, updated_by = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', JSON.stringify(cd), req.user.id, client.id);
  await require('./audit').audit(req, { entity: 'record', entityId: client.id, action: 'update', appId: ctx.app.id, companyId: req.companyId,
    summary: `Datos cambiados desde ${req.appDef.name}`, changes: changes.map((c) => ({ field: c.field, from: c.from, to: c.to })) });
  return { id: client.id, number: client.number, status: 'updated', fields: changes.map((c) => c.label) };
}

/**
 * Sugerencias de clientes al escribir en el formulario de la app (nombre, teléfono o DNI). Se usa con los permisos de
 * la app que guarda clientes (p. ej. Recados): quien crea partes ve los datos de contacto de los clientes de su empresa
 * aunque no tenga acceso a la aplicación Clientes. Solo devuelve los campos de la correspondencia.
 */
async function clientSearch(req, q) {
  const cfg = parse(req.appDef.client_sync, null);
  if (!cfg || !cfg.app || !cfg.map) return [];
  const app = await get('SELECT * FROM apps WHERE `key` = ? AND active = 1', cfg.app);
  if (!app) return [];
  const term = String(q || '').trim().slice(0, 100);
  if (term.replace(/\s/g, '').length < 3) return [];
  const d = digits(term);
  const conds = ["LOWER(JSON_VALUE(data, '$.nombre')) LIKE ?"], params = [`%${term.toLowerCase().replace(/\s+/g, ' ')}%`];
  if (d.length >= 3) {
    conds.push("REGEXP_REPLACE(COALESCE(JSON_VALUE(data, '$.telefono'), ''), '[^0-9]', '') LIKE ?", "REGEXP_REPLACE(COALESCE(JSON_VALUE(data, '$.telefono2'), ''), '[^0-9]', '') LIKE ?");
    params.push(`%${d}%`, `%${d}%`);
  }
  conds.push("UPPER(REPLACE(REPLACE(COALESCE(JSON_VALUE(data, '$.dni'), ''), '-', ''), ' ', '')) LIKE ?"); params.push(`${term.toUpperCase().replace(/[\s-]/g, '')}%`);
  const rows = await all(`SELECT id, number, data FROM records WHERE app_id = ? AND ${coEq(app)} AND deleted_at IS NULL AND (${conds.join(' OR ')})
    ORDER BY updated_at DESC LIMIT 8`, app.id, req.companyId, ...params);
  const keys = Object.keys(cfg.map);
  return rows.map((r) => { const dd = parse(r.data, {}); return { id: r.id, number: r.number, data: Object.fromEntries(keys.filter((k) => dd[k] !== undefined).map((k) => [k, dd[k]])) }; });
}

module.exports = { CLIENTES, ensureClientes, syncClient, clientMatch, clientSearch, updateClient };
