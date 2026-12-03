'use strict';
// Clientes: se guardan solos al hacer un parte (Recados) y luego se autocompletan por nombre o teléfono.
// La relación se configura por aplicación en apps.client_sync: { app, link, map: { campo_cliente: campo_de_la_app } }.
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
      f('email', 'Email', 'email', 'md'), f('direccion', 'Dirección', 'text', 'lg'), f('dni', 'DNI / NIE / CIF', 'docid', 'sm', { options: { allowed: ['dni', 'nie', 'cif', 'pas'] } }),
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
  // campo «Cliente» en Recados (enlace a la ficha del cliente), delante del solicitante
  if (!fields.some((x) => x.key === 'cliente_ficha')) {
    const sort = ((await get('SELECT MAX(sort) m FROM fields WHERE app_id = ?', rec.id)).m ?? -1) + 1;
    await run(`INSERT INTO fields (app_id, \`key\`, label, type, options, required, unique_value, show_in_list, width, height, help, sort)
      VALUES (?, 'cliente_ficha', 'Ficha del cliente', 'link', ?, 0, 0, 0, 'lg', 1, NULL, ?)`, rec.id, JSON.stringify({ app: 'clientes', show: [], hidden: true }), sort);
    const lay = parse(rec.form_layout, null);
    if (lay && Array.isArray(lay.items)) {
      lay.items = lay.items.filter((x) => x !== 'cliente_ficha');
      await run('UPDATE apps SET form_layout = ? WHERE id = ?', JSON.stringify(lay), rec.id);
    }
  }
  // el solicitante es el cliente
  if (map.nombre) await run("UPDATE fields SET label = 'Cliente' WHERE app_id = ? AND `key` = ? AND label = 'Solicitante'", rec.id, map.nombre);
  await run('UPDATE apps SET client_sync = ? WHERE id = ?', JSON.stringify({ app: 'clientes', link: 'cliente_ficha', map }), rec.id);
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
    const c = await get(`SELECT * FROM records WHERE app_id = ? AND company_id = ? AND deleted_at IS NULL AND UPPER(JSON_VALUE(data, '$.dni')) = UPPER(?) ${order}`, app.id, req.companyId, String(vals.dni), centerId);
    if (c) return { client: c, by: 'DNI' };
  }
  if (vals.telefono) {
    const t = digits(vals.telefono);
    const c = await get(`SELECT * FROM records WHERE app_id = ? AND company_id = ? AND deleted_at IS NULL
      AND (REGEXP_REPLACE(COALESCE(JSON_VALUE(data, '$.telefono'), ''), '[^0-9]', '') = ? OR REGEXP_REPLACE(COALESCE(JSON_VALUE(data, '$.telefono2'), ''), '[^0-9]', '') = ?) ${order}`,
    app.id, req.companyId, t, t, centerId);
    if (c) return { client: c, by: 'teléfono' };
  }
  if (vals.nombre) {
    const rows = await all(`SELECT * FROM records WHERE app_id = ? AND company_id = ? AND deleted_at IS NULL AND LOWER(JSON_VALUE(data, '$.nombre')) = LOWER(?) ORDER BY (center_id <=> ?) DESC, id DESC LIMIT 5`,
      app.id, req.companyId, String(vals.nombre).trim(), centerId);
    const c = rows.find((r) => plain(parse(r.data, {}).nombre) === plain(vals.nombre));
    if (c) return { client: c, by: 'nombre' };
  }
  return null;
}

/**
 * Al guardar un registro (p. ej. un parte), con su cliente:
 *  · si ya está enlazado, o existe uno con su DNI, teléfono o nombre: se enlaza y se completan los datos que le falten (nunca se cambian);
 *  · si no existe: solo se crea si el usuario ha dicho que sí (`create`).
 * Deja el enlace en `data[link]`. Devuelve { id, status: 'linked' | 'created' } o null.
 */
async function syncClient(req, data, centerId, { create = false } = {}) {
  const ctx = await clientCtx(req, data);
  if (!ctx) return null;
  const { cfg, app, vals } = ctx;
  if (!vals.nombre && !vals.telefono && !vals.dni) return null;
  let client = null;
  if (cfg.link && data[cfg.link]) client = await get('SELECT * FROM records WHERE id = ? AND app_id = ? AND company_id = ? AND deleted_at IS NULL', Number(data[cfg.link]), app.id, req.companyId);
  if (!client) { const f = await findClient(req, ctx, centerId); client = f ? f.client : null; }
  const { audit } = require('./audit');
  let status = 'linked';
  if (client) {
    const d = parse(client.data, {});
    const add = Object.entries(vals).filter(([k]) => d[k] === undefined || d[k] === '' || d[k] === null);
    if (add.length) {
      for (const [k, v] of add) d[k] = v;
      await run('UPDATE records SET data = ?, updated_by = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', JSON.stringify(d), req.user.id, client.id);
      await audit(req, { entity: 'record', entityId: client.id, action: 'update', appId: app.id, companyId: req.companyId,
        summary: `Datos completados desde ${req.appDef.name}: ${add.map(([k]) => k).join(', ')}` });
    }
  } else {
    if (!create) return null; // no se guarda si no se ha pedido
    if (!vals.nombre) vals.nombre = String(vals.telefono || vals.dni);
    const number = await nextNumber(app.id, req.companyId);
    const id = Number((await run('INSERT INTO records (app_id, company_id, number, center_id, data, created_by, updated_by) VALUES (?,?,?,?,?,?,?)',
      app.id, req.companyId, number, centerId, JSON.stringify(vals), req.user.id, req.user.id)).lastInsertRowid);
    await audit(req, { entity: 'record', entityId: id, action: 'create', appId: app.id, companyId: req.companyId, summary: `Alta desde ${req.appDef.name} · Nº ${number}` });
    client = { id }; status = 'created';
  }
  if (cfg.link) data[cfg.link] = client.id;
  return { id: client.id, status };
}

/** Antes de guardar: ¿este cliente ya existe? (para preguntar si se guarda como cliente). */
async function clientMatch(req, data, centerId) {
  const ctx = await clientCtx(req, data);
  if (!ctx || (!ctx.vals.nombre && !ctx.vals.telefono && !ctx.vals.dni)) return { applies: false };
  if (ctx.cfg.link && data[ctx.cfg.link]) return { applies: true, linked: true };
  const f = await findClient(req, ctx, centerId);
  if (!f) return { applies: true, exists: false, name: ctx.vals.nombre || ctx.vals.telefono || ctx.vals.dni };
  const d = parse(f.client.data, {});
  return { applies: true, exists: true, by: f.by, id: f.client.id, number: f.client.number, name: d.nombre || '' };
}

module.exports = { CLIENTES, ensureClientes, syncClient, clientMatch };
