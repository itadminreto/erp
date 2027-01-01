'use strict';
// Administración (solo super admin): empresas, centros, usuarios, roles, aplicaciones, campos, ajustes y auditoría.
const express = require('express');
const { all, get, run, tx } = require('../db');
const { PERMS, hash } = require('../auth');
const { FIELD_TYPES, appFields, parseField, normalize } = require('../fields');
const { encrypt } = require('../crypto');
const { audit, diff } = require('../audit');
const { sendMail } = require('../mailer');
const { wrap, httpError, sendSheet, bumpData } = require('./records');
const multer = require('multer');
const backup = require('../backup');
const storage = require('../storage');

const uploadLogo = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } });
// las copias subidas van a disco (pueden ocupar varios GB)
const uploadBackup = multer({ dest: require('path').join(require('../db').DATA_DIR, 'traslados'), limits: { fileSize: 20 * 1024 ** 3 } });
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

const router = express.Router();
// cualquier cambio de administración (permisos, apps, campos…) refresca el menú con contadores
router.use((req, res, next) => { if (req.method !== 'GET') bumpData(); next(); });
const KEY_RE = /^[a-z][a-z0-9_]{0,40}$/;

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj && k in obj).map((k) => [k, obj[k]]));
const bool = (v) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);
const q = (c) => '`' + c + '`'; // escapa nombres de columna (p. ej. `key`)

/** CRUD genérico con borrado lógico y trazabilidad para tablas simples. */
const strip = (r) => { if (r) delete r.logo; return r; };

// ---------- campos dinámicos de empresas y centros ----------
const ENTITIES = { companies: 'Empresas', centers: 'Centros', work_groups: 'Grupos de trabajo', houses: 'Casas' };
// Claves reservadas (columnas fijas) que no pueden usarse como campo dinámico
const { normRegion } = require('../regions');
const RESERVED = ['id', 'name', 'cif', 'address', 'email', 'phone', 'notes', 'active', 'code', 'kind', 'company_id', 'center_id', 'logo', 'extra', 'region', 'created_at', 'deleted_at'];
const entityFields = async (entity, inactive = false) =>
  (await all(`SELECT * FROM entity_fields WHERE entity = ? ${inactive ? '' : 'AND active = 1'} ORDER BY sort, id`, entity)).map(parseField);
const parseExtra = (r) => { if (r) { try { r.extra = r.extra ? JSON.parse(r.extra) : {}; } catch { r.extra = {}; } } return r; };

/** Valida los datos extra (campos dinámicos) y devuelve el JSON resultante mezclado con el anterior. */
async function buildExtra(entity, table, input, before) {
  const fields = await entityFields(entity);
  const prev = before ? parseExtra({ extra: before.extra }).extra : {};
  const out = { ...prev };
  const errors = [];
  const users = await all('SELECT id, name, email FROM users WHERE deleted_at IS NULL');
  for (const f of fields) {
    if (!input || !(f.key in input)) continue;
    try { out[f.key] = normalize(f, input[f.key], { users }); } catch (e) { errors.push(e.message); }
  }
  for (const f of fields) {
    const v = out[f.key];
    if (f.required && (v === undefined || v === '' || v === null || (Array.isArray(v) && !v.length))) errors.push(`${f.label}: obligatorio`);
    if (f.unique_value && v !== '' && v !== undefined && v !== null) {
      const dup = await get(`SELECT id FROM ${table} WHERE deleted_at IS NULL AND id <> ? AND LOWER(JSON_VALUE(extra, '$.${f.key}')) = LOWER(?) LIMIT 1`,
        before ? before.id : 0, String(v));
      if (dup) errors.push(`${f.label}: ya existe otro registro con "${v}"`);
    }
  }
  if (errors.length) throw httpError(400, errors.join(' · '));
  return out;
}

/** CRUD genérico con borrado lógico, campos dinámicos (`extra`) y trazabilidad para tablas simples. */
function crud(entity, table, cols, { orderBy = 'id', validate = () => {}, listSql, labelOf = (r) => r.name, afterSave, afterTrash, decorate = async (rows) => rows } = {}) {
  const dynamic = !!ENTITIES[entity];
  const reload = async (id) => (await decorate([strip(parseExtra(await get(`SELECT * FROM ${table} WHERE id = ?`, id)))]))[0];
  router.get(`/${entity}`, wrap(async (req, res) => {
    const trash = req.query.trash === '1';
    const sql = listSql || `SELECT * FROM ${table}`;
    const rows = await all(`${sql} ${sql.includes('WHERE') ? 'AND' : 'WHERE'} ${trash ? '1' : `${table}.deleted_at IS NULL`} ORDER BY ${orderBy}`);
    res.json(await decorate(dynamic ? rows.map(parseExtra) : rows));
  }));
  router.post(`/${entity}`, wrap(async (req, res) => {
    const data = pick(req.body, cols);
    await validate(data, null);
    if (dynamic) data.extra = JSON.stringify(await buildExtra(entity, table, req.body.extra || {}, null));
    const keys = Object.keys(data);
    const id = Number((await run(`INSERT INTO ${table} (${keys.map(q).join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map((k) => data[k]))).lastInsertRowid);
    const shown = { ...data }; if (dynamic) { delete shown.extra; Object.assign(shown, JSON.parse(data.extra)); }
    if (afterSave) await afterSave(req, id, null);
    await audit(req, { entity, entityId: id, action: 'create', summary: `Alta: ${labelOf(data)}`, changes: diff({}, shown) });
    res.status(201).json(await reload(id));
  }));
  router.put(`/${entity}/:id`, wrap(async (req, res) => {
    const before = await get(`SELECT * FROM ${table} WHERE id = ?`, Number(req.params.id));
    if (!before) throw httpError(404, 'No encontrado');
    const data = pick(req.body, cols);
    await validate(data, before);
    let changes = diff(pick(before, Object.keys(data)), data);
    if (dynamic && req.body.extra && typeof req.body.extra === 'object') {
      const extra = await buildExtra(entity, table, req.body.extra, before);
      changes = changes.concat(diff(parseExtra({ extra: before.extra }).extra, extra));
      data.extra = JSON.stringify(extra);
    }
    const keys = Object.keys(data);
    if (keys.length) await run(`UPDATE ${table} SET ${keys.map((k) => `${q(k)} = ?`).join(',')} WHERE id = ?`, ...keys.map((k) => data[k]), before.id);
    if (afterSave) changes = changes.concat(await afterSave(req, before.id, before) || []);
    if (changes.length) await audit(req, { entity, entityId: before.id, action: 'update', summary: `Modificación: ${labelOf({ ...before, ...data })}`, changes });
    res.json(await reload(before.id));
  }));
  router.delete(`/${entity}/:id`, wrap(async (req, res) => {
    const r = await get(`SELECT * FROM ${table} WHERE id = ?`, Number(req.params.id));
    if (!r) throw httpError(404, 'No encontrado');
    await run(`UPDATE ${table} SET deleted_at = UTC_TIMESTAMP() WHERE id = ?`, r.id);
    if (afterTrash) await afterTrash(req, r.id);
    await audit(req, { entity, entityId: r.id, action: 'delete', summary: `Enviado a la papelera: ${labelOf(r)}` });
    res.json({ ok: true });
  }));
  router.post(`/${entity}/:id/restore`, wrap(async (req, res) => {
    const r = await get(`SELECT * FROM ${table} WHERE id = ?`, Number(req.params.id));
    if (!r) throw httpError(404, 'No encontrado');
    await run(`UPDATE ${table} SET deleted_at = NULL WHERE id = ?`, r.id);
    if (afterTrash) await afterTrash(req, r.id);
    await audit(req, { entity, entityId: r.id, action: 'restore', summary: `Restaurado: ${labelOf(r)}` });
    res.json({ ok: true });
  }));
}

// Definición de los campos dinámicos de empresas y centros (mismo editor que en las aplicaciones)
const checkEntity = (e) => { if (!ENTITIES[e]) throw httpError(404, 'Entidad no válida'); return e; };
router.get('/entity-fields/:entity', wrap(async (req, res) => res.json(await entityFields(checkEntity(req.params.entity), req.query.all === '1'))));
router.post('/entity-fields/:entity', wrap(async (req, res) => {
  const entity = checkEntity(req.params.entity);
  const d = fieldData(req.body || {}, true);
  if (['password', 'group', 'lookup', 'center', 'file', 'link'].includes(d.type)) throw httpError(400, 'Este tipo de campo solo puede usarse en las aplicaciones');
  let key = String(req.body.key || slug(d.label)).trim().toLowerCase();
  if (!KEY_RE.test(key)) throw httpError(400, 'Clave de campo no válida');
  if (RESERVED.includes(key)) key = `${key}_2`;
  let n = 2; const base = key;
  while (await get('SELECT id FROM entity_fields WHERE entity = ? AND `key` = ?', entity, key)) key = `${base}_${n++}`;
  d.type = d.type || 'text';
  d.sort = ((await get('SELECT MAX(sort) m FROM entity_fields WHERE entity = ?', entity)).m ?? -1) + 1;
  if (!d.width) d.width = d.type === 'textarea' ? 'full' : 'md';
  const keys = Object.keys(d);
  const id = Number((await run(`INSERT INTO entity_fields (entity, \`key\`, ${keys.map(q).join(',')}) VALUES (?, ?, ${keys.map(() => '?').join(',')})`, entity, key, ...keys.map((k) => d[k]))).lastInsertRowid);
  await audit(req, { entity: 'fields', entityId: id, action: 'create', summary: `Nuevo campo "${d.label}" (${d.type}) en ${ENTITIES[entity]}` });
  res.status(201).json({ id, key });
}));
router.put('/entity-fields/:entity/order', wrap(async (req, res) => {
  const entity = checkEntity(req.params.entity);
  await tx(async () => { for (const [i, id] of (Array.isArray(req.body.ids) ? req.body.ids : []).entries()) await run('UPDATE entity_fields SET sort = ? WHERE id = ? AND entity = ?', i, Number(id), entity); });
  res.json({ ok: true });
}));
router.put('/entity-fields/:entity/:id', wrap(async (req, res) => {
  const entity = checkEntity(req.params.entity);
  const before = await get('SELECT * FROM entity_fields WHERE id = ? AND entity = ?', Number(req.params.id), entity);
  if (!before) throw httpError(404, 'Campo no encontrado');
  const d = fieldData(req.body || {}, false);
  if (['password', 'group', 'lookup', 'center', 'file', 'link'].includes(d.type)) throw httpError(400, 'Este tipo de campo solo puede usarse en las aplicaciones');
  const keys = Object.keys(d);
  if (keys.length) await run(`UPDATE entity_fields SET ${keys.map((k) => q(k) + ' = ?').join(',')} WHERE id = ?`, ...keys.map((k) => d[k]), before.id);
  const changes = diff(pick(before, keys), d);
  if (changes.length) await audit(req, { entity: 'fields', entityId: before.id, action: 'update', summary: `Campo "${before.label}" de ${ENTITIES[entity]}`, changes });
  res.json({ ok: true });
}));

// ---------- empresas y centros ----------
crud('companies', 'companies', ['name', 'cif', 'address', 'email', 'phone', 'notes', 'active', 'accepts_donations'], {
  orderBy: 'name',
  listSql: "SELECT id, name, cif, address, email, phone, notes, active, accepts_donations, created_at, deleted_at, extra, (logo IS NOT NULL) has_logo, JSON_UNQUOTE(JSON_EXTRACT(smtp, '$.host')) smtp_host, JSON_UNQUOTE(JSON_EXTRACT(smtp, '$.from')) smtp_from, JSON_UNQUOTE(JSON_EXTRACT(smtp, '$.user')) smtp_user FROM companies",
  validate: (d, before) => { if ((!before || 'name' in d) && !String(d.name || '').trim()) throw httpError(400, 'El nombre es obligatorio'); if ('active' in d) d.active = bool(d.active); if ('accepts_donations' in d) d.accepts_donations = bool(d.accepts_donations); },
  // con qué correo está conectada para leer los buzones (Microsoft 365 / Google Workspace)
  decorate: async (rows) => {
    const mc = Object.fromEntries((await all('SELECT company_id, provider FROM mail_connect')).map((x) => [x.company_id, x.provider]));
    // notificaciones oficiales: certificado, DEHú y BOE
    const of = Object.fromEntries((await all('SELECT company_id, cert_pem IS NOT NULL has_cert, cert_until, dehu, boe FROM oficial_cfg')).map((x) => [x.company_id,
      { cert: !!x.has_cert, cert_until: x.cert_until, dehu: !!x.dehu, boe: !!x.boe }]));
    return rows.map((r) => ({ ...r, mail_provider: mc[r.id] || null, oficial: of[r.id] || null }));
  },
});
/** Miembros de los grupos de trabajo (usuarios). */
async function groupMembers(rows) {
  if (!rows.length) return rows;
  const ids = rows.map((r) => r.id);
  const m = await all(`SELECT gm.group_id, u.id, u.name FROM work_group_members gm JOIN users u ON u.id = gm.user_id
    WHERE gm.group_id IN (${ids.map(() => '?').join(',')}) ORDER BY u.name`, ...ids);
  return rows.map((r) => ({ ...r, members: m.filter((x) => x.group_id === r.id).map((x) => x.id), member_names: m.filter((x) => x.group_id === r.id).map((x) => x.name) }));
}
async function saveMembers(req, id) {
  if (!Array.isArray(req.body.members)) return [];
  const want = [...new Set(req.body.members.map(Number).filter(Boolean))].sort((x, y) => x - y);
  if (want.length && (await all(`SELECT id FROM users WHERE deleted_at IS NULL AND id IN (${want.map(() => '?').join(',')})`, ...want)).length !== want.length) {
    throw httpError(400, 'Algún miembro no existe');
  }
  const before = (await all('SELECT user_id FROM work_group_members WHERE group_id = ? ORDER BY user_id', id)).map((x) => x.user_id);
  await run('DELETE FROM work_group_members WHERE group_id = ?', id);
  for (const u of want) await run('INSERT INTO work_group_members (group_id, user_id) VALUES (?, ?)', id, u);
  const names = async (list) => (list.length ? (await all(`SELECT name FROM users WHERE id IN (${list.map(() => '?').join(',')}) ORDER BY name`, ...list)).map((x) => x.name).join(', ') : '');
  const a = await names(before), b = await names(want);
  return a === b ? [] : [{ field: 'Miembros', from: a, to: b }];
}
crud('work_groups', 'work_groups', ['center_id', 'code', 'name', 'notes', 'active'], {
  decorate: groupMembers,
  afterSave: (req, id) => saveMembers(req, id),
  orderBy: 'company_name, center_name, work_groups.name',
  listSql: `SELECT work_groups.*, centers.name center_name, centers.code center_code, centers.company_id, companies.name company_name
    FROM work_groups JOIN centers ON centers.id = work_groups.center_id JOIN companies ON companies.id = centers.company_id`,
  labelOf: (r) => `${r.code ? r.code + ' · ' : ''}${r.name}`,
  validate: async (d, before) => {
    if ((!before || 'name' in d) && !String(d.name || '').trim()) throw httpError(400, 'El nombre es obligatorio');
    if ((!before || 'center_id' in d) && !d.center_id) throw httpError(400, 'La sede (centro) es obligatoria');
    if ('center_id' in d) {
      d.center_id = Number(d.center_id);
      if (!(await get('SELECT id FROM centers WHERE id = ? AND deleted_at IS NULL', d.center_id))) throw httpError(400, 'La sede (centro) no existe');
    }
    if ('active' in d) d.active = bool(d.active);
  },
});
/**
 * Casas de acogida: cada una de un centro (como los grupos de trabajo). Lo que se elige en los formularios (campo «Casa»)
 * es la lista «casa», que se mantiene igual que esta tabla: al renombrar se cambia en los registros; al desactivar o
 * mandar a la papelera deja de ofrecerse (los registros la conservan).
 */
async function syncHouse(req, id, before) {
  const h = await get('SELECT * FROM houses WHERE id = ?', id);
  if (!h) return [];
  const on = h.active && !h.deleted_at ? 1 : 0;
  const P = String(h.center_id);
  if (before && before.name !== h.name && Number(before.center_id) === Number(h.center_id)) {
    const old = await get("SELECT id FROM catalog WHERE list_key = 'casa' AND parent = ? AND value = ?", P, before.name);
    if (old) {
      const n = await tx(async () => { await run('UPDATE catalog SET value = ? WHERE id = ?', h.name, old.id); return catalog.replaceInRecords('casa', before.name, h.name, P); });
      if (n) await audit(req, { entity: 'houses', entityId: id, action: 'update', summary: `Casa «${before.name}» → «${h.name}»: cambiada en ${n} registro${n === 1 ? '' : 's'}` });
    }
  } else if (before && Number(before.center_id) !== Number(h.center_id)) {
    await run("UPDATE catalog SET active = 0 WHERE list_key = 'casa' AND parent = ? AND value = ?", String(before.center_id), before.name);
  }
  const cur = await get("SELECT id FROM catalog WHERE list_key = 'casa' AND parent = ? AND value = ?", P, h.name);
  if (cur) await run('UPDATE catalog SET active = ? WHERE id = ?', on, cur.id);
  else await run("INSERT INTO catalog (list_key, value, parent, active) VALUES ('casa', ?, ?, ?)", h.name, P, on);
  return [];
}
crud('houses', 'houses', ['center_id', 'code', 'name', 'region', 'address', 'notes', 'active'], {
  orderBy: 'company_name, center_name, houses.name',
  listSql: `SELECT houses.*, centers.name center_name, centers.code center_code, centers.company_id, companies.name company_name
    FROM houses JOIN centers ON centers.id = houses.center_id JOIN companies ON companies.id = centers.company_id`,
  labelOf: (r) => r.name,
  afterSave: (req, id, before) => syncHouse(req, id, before),
  afterTrash: (req, id) => syncHouse(req, id, null),
  validate: async (d, before) => {
    if ('name' in d) d.name = String(d.name || '').trim().slice(0, 150);
    if ((!before || 'name' in d) && !d.name) throw httpError(400, 'El nombre es obligatorio');
    if ((!before || 'center_id' in d) && !d.center_id) throw httpError(400, 'El centro es obligatorio');
    if ('center_id' in d) {
      d.center_id = Number(d.center_id);
      if (!(await get('SELECT id FROM centers WHERE id = ? AND deleted_at IS NULL', d.center_id))) throw httpError(400, 'El centro no existe');
    }
    if ('region' in d) d.region = normRegion(d.region);
    if ('active' in d) d.active = bool(d.active);
    const name = 'name' in d ? d.name : before.name; const cid = 'center_id' in d ? d.center_id : before.center_id;
    if (await get('SELECT id FROM houses WHERE center_id = ? AND name = ? AND deleted_at IS NULL AND id <> ?', cid, name, before ? before.id : 0)) throw httpError(409, 'Ese centro ya tiene una casa con ese nombre');
  },
});
crud('centers', 'centers', ['company_id', 'code', 'name', 'kind', 'address', 'notes', 'active'], {
  orderBy: 'company_name, centers.code, centers.name',
  listSql: 'SELECT centers.*, companies.name company_name FROM centers JOIN companies ON companies.id = centers.company_id',
  labelOf: (r) => `${r.code ? r.code + ' · ' : ''}${r.name}`,
  validate: async (d, before) => {
    if ((!before || 'name' in d) && !String(d.name || '').trim()) throw httpError(400, 'El nombre es obligatorio');
    if (!before && !d.company_id) throw httpError(400, 'La empresa es obligatoria');
    if ('kind' in d && !['trabajo', 'coste', 'ambos'].includes(d.kind)) throw httpError(400, 'Tipo de centro no válido');
    if ('active' in d) d.active = bool(d.active);
    if ('company_id' in d) d.company_id = Number(d.company_id);
    if ('name' in d) d.name = String(d.name).trim().replace(/\s+/g, ' ');
    if ('code' in d) d.code = String(d.code || '').trim();
    // en una empresa no puede haber dos centros con el mismo nombre (ni con el mismo código); sin distinguir mayúsculas ni tildes
    const co = 'company_id' in d ? d.company_id : before.company_id;
    const name = 'name' in d ? d.name : before.name; const code = 'code' in d ? d.code : before.code;
    const other = before ? before.id : 0;
    const moved = !before || co !== before.company_id; // al cambiar de empresa se comprueba todo
    const dupN = (moved || name !== before.name) // un duplicado antiguo no impide cambiar otros datos
      ? await get('SELECT code, name FROM centers WHERE company_id = ? AND name = ? AND deleted_at IS NULL AND id <> ? LIMIT 1', co, name, other) : null;
    if (dupN) throw httpError(409, `Ya hay un centro «${dupN.name}»${dupN.code ? ` (${dupN.code})` : ''} en esta empresa: usa otro nombre`);
    if (code && (moved || code !== before.code)) {
      const dupC = await get('SELECT code, name FROM centers WHERE company_id = ? AND code = ? AND deleted_at IS NULL AND id <> ? LIMIT 1', co, code, other);
      if (dupC) throw httpError(409, `El código ${dupC.code} ya es del centro «${dupC.name}» en esta empresa`);
    }
  },
});

// Correo de envío propio de la empresa (servidor SMTP y remitente). Vacío: se usa el correo por defecto de Ajustes.
const MASK = '••••••••';
const mailView = (s) => ({ host: s.host || '', port: String(s.port || ''), secure: !!s.secure, user: s.user || '', pass: s.pass ? MASK : '', from: s.from || '' });
async function companyMailRow(id) {
  const c = await get('SELECT id, name, smtp FROM companies WHERE id = ? AND deleted_at IS NULL', Number(id));
  if (!c) throw httpError(404, 'Empresa no encontrada');
  let s = {}; try { s = c.smtp ? JSON.parse(c.smtp) || {} : {}; } catch { s = {}; }
  return { c, s };
}
router.get('/companies/:id/mail', wrap(async (req, res) => {
  const { s } = await companyMailRow(req.params.id);
  const d = await require('../mailer').defaultSmtp();
  res.json({ ...mailView(s), default_host: d ? d.host : '' });
}));
router.put('/companies/:id/mail', wrap(async (req, res) => {
  const { c, s: before } = await companyMailRow(req.params.id);
  const b = req.body || {};
  const host = String(b.host || '').trim().toLowerCase();
  if (host && !/^[a-z0-9.-]+$/.test(host)) throw httpError(400, 'Servidor de correo no válido');
  const port = String(b.port || '').trim();
  if (port && !(/^\d+$/.test(port) && Number(port) > 0 && Number(port) < 65536)) throw httpError(400, 'Puerto no válido');
  const user = String(b.user || '').trim().slice(0, 200);
  const from = String(b.from || '').trim().slice(0, 200);
  if (from && !/@/.test(from)) throw httpError(400, 'El remitente debe incluir una dirección de correo (p. ej. Asociación <envios@dominio.org>)');
  let pass = before.pass || '';
  if (typeof b.pass === 'string' && b.pass !== MASK) pass = b.pass ? encrypt(b.pass) : '';
  const s = host ? { host, port: port || '587', secure: !!b.secure && b.secure !== '0', user, pass, from } : null;
  await run('UPDATE companies SET smtp = ? WHERE id = ?', s ? JSON.stringify(s) : null, c.id);
  const show = (x) => (x && x.host ? `${x.host}:${x.port || 587}${x.user ? ` (${x.user})` : ''}${x.from ? ` · ${x.from}` : ''}` : 'correo por defecto');
  const changes = show(before) !== show(s) || (before.pass || '') !== pass ? [{ field: 'Correo de envío', from: show(before), to: show(s) + ((before.pass || '') !== pass ? ' · contraseña cambiada' : '') }] : [];
  if (changes.length) await audit(req, { entity: 'companies', entityId: c.id, action: 'update', summary: `Correo de envío: ${c.name}`, changes });
  res.json(mailView(s || {}));
}));
router.post('/companies/:id/mail/test', wrap(async (req, res) => {
  const { c } = await companyMailRow(req.params.id);
  const { resolveSmtp } = require('../mailer');
  const S = await resolveSmtp({ companyId: c.id });
  const to = String((req.body || {}).to || req.user.email);
  await sendMail({ to, companyId: c.id, subject: `Prueba de correo · ${c.name}`,
    text: `El correo de envío de ${c.name} funciona.\n\n${S && S.company ? `Enviado con el correo propio de la empresa (${S.host}).` : 'La empresa no tiene correo propio: se ha usado el correo por defecto de Ajustes.'}` });
  await audit(req, { entity: 'companies', entityId: c.id, action: 'update', summary: `Prueba del correo de envío de ${c.name} a ${to}` });
  res.json({ ok: true, own: !!(S && S.company) });
}));

// Logo de empresa (PNG, JPG, WebP o GIF; máx. 2 MB). Se guarda en la propia BD para que entre en las copias.
router.post('/companies/:id/logo', uploadLogo.single('file'), wrap(async (req, res) => {
  const c = await get('SELECT id, name FROM companies WHERE id = ?', Number(req.params.id));
  if (!c) throw httpError(404, 'Empresa no encontrada');
  if (!req.file) throw httpError(400, 'Adjunta una imagen');
  if (!LOGO_TYPES.includes(req.file.mimetype)) throw httpError(400, 'Formato no admitido: usa PNG, JPG, WebP o GIF');
  await run('UPDATE companies SET logo = ? WHERE id = ?', `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`, c.id);
  await audit(req, { entity: 'companies', entityId: c.id, action: 'update', summary: `Logo actualizado: ${c.name}` });
  res.json({ ok: true });
}));
router.delete('/companies/:id/logo', wrap(async (req, res) => {
  const c = await get('SELECT id, name FROM companies WHERE id = ?', Number(req.params.id));
  if (!c) throw httpError(404, 'Empresa no encontrada');
  await run('UPDATE companies SET logo = NULL WHERE id = ?', c.id);
  await audit(req, { entity: 'companies', entityId: c.id, action: 'update', summary: `Logo eliminado: ${c.name}` });
  res.json({ ok: true });
}));

// ---------- usuarios ----------
// quitar el doble factor a un usuario (p. ej., ha perdido el móvil y los códigos de recuperación)
router.post('/users/:id/totp-reset', wrap(async (req, res) => {
  const u = await get('SELECT id, name, totp_enabled FROM users WHERE id = ?', Number(req.params.id));
  if (!u) throw httpError(404, 'Usuario no encontrado');
  await require('../totp').disable(u.id);
  await audit(req, { entity: 'users', entityId: u.id, action: 'update', summary: `Doble factor quitado a ${u.name} por el super admin` });
  res.json({ ok: true });
}));
router.get('/users', wrap(async (req, res) => {
  const trash = req.query.trash === '1';
  const users = await all(`SELECT id, email, name, phone, is_superadmin, is_accessible, totp_enabled, totp_required, auth_method, radius_username, ad_username, active, must_change_password, created_at, last_login, deleted_at
                     FROM users ${trash ? '' : 'WHERE deleted_at IS NULL'} ORDER BY name`);
  const asg = await all(`SELECT a.*, r.name role_name, c.name company_name, ce.name center_name, ce.code center_code, h.name house_name
                   FROM user_assignments a JOIN roles r ON r.id = a.role_id JOIN companies c ON c.id = a.company_id
                   LEFT JOIN centers ce ON ce.id = a.center_id LEFT JOIN houses h ON h.id = a.house_id`);
  res.json(users.map(({ is_accessible, ...u }) => ({ ...u, accessible: is_accessible, assignments: asg.filter((a) => a.user_id === u.id) })));
}));

async function saveUser(req, before) {
  const b = req.body || {};
  const d = pick(b, ['email', 'name', 'phone', 'is_superadmin', 'accessible', 'active', 'must_change_password', 'totp_required', 'auth_method', 'radius_username', 'ad_username']);
  if ('auth_method' in d && !['', 'local', 'radius', 'ldap'].includes(d.auth_method)) throw httpError(400, 'Método de autenticación no válido');
  if ('ad_username' in d) {
    d.ad_username = String(d.ad_username || '').trim().replace(/^[^\\]+\\/, '') || null;
    if (d.ad_username && !/^[^\s"/\\\[\]:;|=,+*?<>]{1,104}$/.test(d.ad_username)) throw httpError(400, 'Usuario del dominio no válido (p. ej. ana.lopez)');
    if (d.ad_username && await get('SELECT id FROM users WHERE ad_username = ? AND id <> ? AND deleted_at IS NULL', d.ad_username, before ? before.id : 0)) throw httpError(409, 'Ese usuario del dominio ya está asignado a otra persona');
  }
  if ('radius_username' in d) {
    d.radius_username = String(d.radius_username || '').trim() || null;
    if (d.radius_username && await get('SELECT id FROM users WHERE radius_username = ? AND id <> ? AND deleted_at IS NULL', d.radius_username, before ? before.id : 0)) throw httpError(409, 'Ese usuario RADIUS ya está asignado a otra persona');
  }
  if ('accessible' in d) { d.is_accessible = d.accessible; delete d.accessible; } // «accessible» es palabra reservada en MariaDB
  if ('email' in d) { d.email = String(d.email).trim().toLowerCase(); if (!/^[^\s@]+@[^\s@]+$/.test(d.email)) throw httpError(400, 'Email no válido'); }
  if (!before && (!d.email || !String(d.name || '').trim())) throw httpError(400, 'Nombre y email obligatorios');
  for (const k of ['is_superadmin', 'is_accessible', 'active', 'must_change_password', 'totp_required']) if (k in d) d[k] = bool(d[k]);
  if (before && before.id === req.user.id && (d.is_superadmin === 0 || d.active === 0)) throw httpError(400, 'No puedes quitarte tus propios privilegios ni desactivarte');
  const dup = d.email && await get('SELECT id FROM users WHERE email = ? AND id <> ?', d.email, before ? before.id : 0);
  if (dup) throw httpError(409, 'Ya existe un usuario con ese email');
  if (b.password) { if (String(b.password).length < 8) throw httpError(400, 'La contraseña debe tener al menos 8 caracteres'); d.password_hash = hash(b.password); }
  const rcNow = await radius.radiusConfig();
  const am = { auth_method: d.auth_method ?? (before ? before.auth_method : '') };
  const viaRadius = radius.usesRadius(rcNow, am) || require('../ldap').usesLdap(await require('../ldap').config(), am, rcNow.enabled);
  if (!before && !d.password_hash && !viaRadius) throw httpError(400, 'Indica una contraseña inicial');

  return tx(async () => {
    let id;
    const keys = Object.keys(d);
    if (before) {
      id = before.id;
      if (keys.length) await run(`UPDATE users SET ${keys.map((k) => k + ' = ?').join(',')} WHERE id = ?`, ...keys.map((k) => d[k]), id);
    } else {
      id = Number((await run(`INSERT INTO users (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map((k) => d[k]))).lastInsertRowid);
    }
    const shown = { ...d }; delete shown.password_hash;
    const changes = diff(before ? pick(before, Object.keys(shown)) : {}, shown);
    if (d.password_hash) changes.push({ field: 'password', from: '', to: '•••• (cambiada)' });
    if (Array.isArray(b.assignments)) {
      const fmt = (l) => l.map((x) => `${x.company_id}/${x.center_id ?? '*'}${x.house_id ? `/casa ${x.house_id}` : ''}/${x.role_id}`).sort().join(', ');
      const prev = await all('SELECT role_id, company_id, center_id, house_id FROM user_assignments WHERE user_id = ?', id);
      await run('DELETE FROM user_assignments WHERE user_id = ?', id);
      for (const a of b.assignments) {
        if (!a.role_id || !a.company_id) continue;
        let center = a.center_id ? Number(a.center_id) : null; let house = null;
        // solo en una casa: su centro es el de la casa (y la casa tiene que ser de esa empresa)
        if (a.house_id) {
          const h = await get('SELECT h.id, h.center_id FROM houses h JOIN centers c ON c.id = h.center_id WHERE h.id = ? AND c.company_id = ? AND h.deleted_at IS NULL', Number(a.house_id), Number(a.company_id));
          if (!h) throw httpError(400, 'La casa no es de esa empresa');
          house = h.id; center = h.center_id;
        }
        await run('INSERT INTO user_assignments (user_id, role_id, company_id, center_id, house_id) VALUES (?,?,?,?,?)', id, Number(a.role_id), Number(a.company_id), center, house);
      }
      const now = await all('SELECT role_id, company_id, center_id, house_id FROM user_assignments WHERE user_id = ?', id);
      if (fmt(prev) !== fmt(now)) changes.push({ field: 'asignaciones (empresa/centro/casa/rol)', from: fmt(prev), to: fmt(now) });
    }
    if (d.active === 0) { await run('DELETE FROM sessions WHERE user_id = ?', id); require('../live').kickUser(id, 'disabled'); }
    if (changes.length) await audit(req, { entity: 'users', entityId: id, action: before ? 'update' : 'create', summary: `${before ? 'Modificación' : 'Alta'} usuario ${d.name || before.name}`, changes });
    return id;
  });
}
router.post('/users', wrap(async (req, res) => {
  // «Copiar usuario»: el formulario ya trae sus accesos; aquí se copian también sus grupos de trabajo y terminales del TPV
  const from = req.body && req.body.copy_from ? await get('SELECT id, name FROM users WHERE id = ? AND deleted_at IS NULL', Number(req.body.copy_from)) : null;
  if (req.body && req.body.copy_from && !from) throw httpError(400, 'El usuario que copias no existe');
  const id = await saveUser(req, null);
  if (from) {
    await run('INSERT IGNORE INTO work_group_members (group_id, user_id) SELECT group_id, ? FROM work_group_members WHERE user_id = ?', id, from.id);
    await run('INSERT IGNORE INTO tpv_terminal_users (terminal_id, user_id) SELECT terminal_id, ? FROM tpv_terminal_users WHERE user_id = ?', id, from.id);
    await audit(req, { entity: 'users', entityId: id, action: 'update', summary: `Usuario creado como copia de ${from.name} (accesos, grupos de trabajo y terminales del TPV)` });
  }
  res.status(201).json({ id });
}));
router.put('/users/:id', wrap(async (req, res) => {
  const before = await get('SELECT * FROM users WHERE id = ?', Number(req.params.id));
  if (!before) throw httpError(404, 'No encontrado');
  res.json({ id: await saveUser(req, before) });
}));
router.delete('/users/:id', wrap(async (req, res) => {
  const u = await get('SELECT * FROM users WHERE id = ?', Number(req.params.id));
  if (!u) throw httpError(404, 'No encontrado');
  if (u.id === req.user.id) throw httpError(400, 'No puedes borrarte a ti mismo');
  await run(`UPDATE users SET deleted_at = UTC_TIMESTAMP(), active = 0 WHERE id = ?`, u.id);
  await run('DELETE FROM sessions WHERE user_id = ?', u.id);
  require('../live').kickUser(u.id, 'disabled');
  await audit(req, { entity: 'users', entityId: u.id, action: 'delete', summary: `Usuario a la papelera: ${u.name}` });
  res.json({ ok: true });
}));
router.post('/users/:id/restore', wrap(async (req, res) => {
  const u = await get('SELECT * FROM users WHERE id = ?', Number(req.params.id));
  if (!u) throw httpError(404, 'No encontrado');
  await run('UPDATE users SET deleted_at = NULL, active = 1 WHERE id = ?', u.id);
  await audit(req, { entity: 'users', entityId: u.id, action: 'restore', summary: `Usuario restaurado: ${u.name}` });
  res.json({ ok: true });
}));

// ---------- roles y políticas por aplicación ----------
router.get('/roles', wrap(async (req, res) => {
  const roles = await all(`SELECT * FROM roles ${req.query.trash === '1' ? '' : 'WHERE deleted_at IS NULL'} ORDER BY name`);
  const perms = await all('SELECT * FROM role_permissions');
  // cuántas personas tienen cada rol (en alguna empresa o centro)
  const users = Object.fromEntries((await all(`SELECT a.role_id, COUNT(DISTINCT a.user_id) n FROM user_assignments a JOIN users u ON u.id = a.user_id
    WHERE u.deleted_at IS NULL AND u.active = 1 GROUP BY a.role_id`)).map((x) => [x.role_id, Number(x.n)]));
  res.json({ perms: PERMS, roles: roles.map((r) => ({ ...r, users: users[r.id] || 0, permissions: perms.filter((p) => p.role_id === r.id) })) });
}));
async function saveRole(req, before) {
  const b = req.body || {};
  if (!before && !String(b.name || '').trim()) throw httpError(400, 'El nombre es obligatorio');
  return tx(async () => {
    let id = before && before.id;
    if (before) await run('UPDATE roles SET name = COALESCE(?, name), description = COALESCE(?, description) WHERE id = ?', b.name ?? null, b.description ?? null, id);
    else id = Number((await run('INSERT INTO roles (name, description) VALUES (?,?)', b.name, b.description || '')).lastInsertRowid);
    const changes = before ? diff(pick(before, ['name', 'description']), pick(b, ['name', 'description'])) : [{ field: 'name', from: '', to: b.name }];
    // administrador de centro: ve y desbloquea a los usuarios de sus centros (Seguridad)
    if ('is_center_admin' in b) {
      await run('UPDATE roles SET is_center_admin = ? WHERE id = ?', bool(b.is_center_admin), id);
      if (bool(before && before.is_center_admin) !== bool(b.is_center_admin)) changes.push({ field: 'is_center_admin', from: before && before.is_center_admin ? 'sí' : 'no', to: bool(b.is_center_admin) ? 'sí' : 'no' });
    }
    // chat interno: si el rol puede usarlo, con quién (alcance) y a qué roles puede escribir
    if ('chat_enabled' in b || 'chat_scope' in b || 'chat_roles' in b) {
      const { SCOPES, parseRoles } = require('../chat');
      const en = 'chat_enabled' in b ? bool(b.chat_enabled) : bool(before ? before.chat_enabled : 1);
      const scope = 'chat_scope' in b ? String(b.chat_scope) : (before ? before.chat_scope : 'company');
      if (!SCOPES.includes(scope)) throw httpError(400, 'Alcance del chat no válido');
      const roles = 'chat_roles' in b ? (Array.isArray(b.chat_roles) ? parseRoles(JSON.stringify(b.chat_roles)) : []) : parseRoles(before && before.chat_roles);
      await run('UPDATE roles SET chat_enabled = ?, chat_scope = ?, chat_roles = ? WHERE id = ?', en, scope, roles.length ? JSON.stringify([...new Set(roles)]) : null, id);
      const prevRoles = parseRoles(before && before.chat_roles).join(',');
      if (!before || bool(before.chat_enabled) !== en || before.chat_scope !== scope || prevRoles !== roles.join(',')) {
        changes.push({ field: 'chat', from: before ? `${bool(before.chat_enabled) ? 'sí' : 'no'} · ${before.chat_scope} · ${prevRoles || 'todos'}` : '', to: `${en ? 'sí' : 'no'} · ${scope} · ${roles.join(',') || 'todos'}` });
      }
    }
    if (Array.isArray(b.permissions)) {
      const cols = [...PERMS.map((p) => 'can_' + p), 'only_own'];
      const prev = Object.fromEntries((await all('SELECT * FROM role_permissions WHERE role_id = ?', id)).map((p) => [p.app_id, p]));
      const appNames = Object.fromEntries((await all('SELECT id, name FROM apps')).map((a) => [a.id, a.name]));
      await run('DELETE FROM role_permissions WHERE role_id = ?', id);
      for (const p of b.permissions) {
        if (!p.app_id) continue;
        await run(`INSERT INTO role_permissions (role_id, app_id, ${cols.join(',')}) VALUES (?,?,${cols.map(() => '?').join(',')})`, id, Number(p.app_id), ...cols.map((c) => bool(p[c])));
        const old = prev[p.app_id] || {};
        for (const c of cols) if (bool(old[c]) !== bool(p[c])) changes.push({ field: `${appNames[p.app_id]}.${c}`, from: bool(old[c]) ? 'sí' : 'no', to: bool(p[c]) ? 'sí' : 'no' });
      }
    }
    if (changes.length) await audit(req, { entity: 'roles', entityId: id, action: before ? 'update' : 'create', summary: `${before ? 'Modificación' : 'Alta'} rol ${b.name || before.name}`, changes });
    return id;
  });
}
router.post('/roles', wrap(async (req, res) => res.status(201).json({ id: await saveRole(req, null) })));
router.put('/roles/:id', wrap(async (req, res) => {
  const before = await get('SELECT * FROM roles WHERE id = ?', Number(req.params.id));
  if (!before) throw httpError(404, 'No encontrado');
  res.json({ id: await saveRole(req, before) });
}));
router.delete('/roles/:id', wrap(async (req, res) => {
  const r = await get('SELECT * FROM roles WHERE id = ?', Number(req.params.id));
  if (!r) throw httpError(404, 'No encontrado');
  await run(`UPDATE roles SET deleted_at = UTC_TIMESTAMP() WHERE id = ?`, r.id);
  await audit(req, { entity: 'roles', entityId: r.id, action: 'delete', summary: `Rol a la papelera: ${r.name}` });
  res.json({ ok: true });
}));
router.post('/roles/:id/restore', wrap(async (req, res) => {
  await run('UPDATE roles SET deleted_at = NULL WHERE id = ?', Number(req.params.id));
  await audit(req, { entity: 'roles', entityId: Number(req.params.id), action: 'restore', summary: 'Rol restaurado' });
  res.json({ ok: true });
}));

// ---------- aplicaciones y campos dinámicos ----------
router.get('/field-types', (req, res) => res.json(FIELD_TYPES));
router.get('/apps', wrap(async (req, res) => {
  const apps = await all('SELECT * FROM apps ORDER BY sort, name');
  for (const a of apps) a.fields = await appFields(a.id, true);
  res.json(apps);
}));
router.post('/apps', wrap(async (req, res) => {
  const b = req.body || {};
  const key = String(b.key || '').trim().toLowerCase();
  if (!KEY_RE.test(key)) throw httpError(400, 'Clave no válida (minúsculas, números y _; empezar por letra)');
  if (!String(b.name || '').trim()) throw httpError(400, 'El nombre es obligatorio');
  if (await get('SELECT id FROM apps WHERE `key` = ?', key)) throw httpError(409, 'Ya existe una aplicación con esa clave');
  let parentId = null;
  if (b.parent_app_id) { // subapartado: solo de una app principal
    const p = await get('SELECT id, parent_app_id FROM apps WHERE id = ?', Number(b.parent_app_id));
    if (!p || p.parent_app_id) throw httpError(400, 'Un subapartado solo puede ir dentro de una aplicación principal');
    parentId = p.id;
  }
  const id = await tx(async () => {
    const sort = ((await get('SELECT MAX(sort) m FROM apps')).m || 0) + 1;
    const appId = Number((await run('INSERT INTO apps (`key`, name, icon, color, description, sort, title_field, parent_app_id, user_edited, layout_edited) VALUES (?,?,?,?,?,?,?,?,1,1)',
      key, b.name, b.icon || '📁', b.color || '#64748b', b.description || '', sort, 'nombre', parentId)).lastInsertRowid);
    await run("INSERT INTO fields (app_id, `key`, label, type, required, sort, user_edited) VALUES (?, 'nombre', 'Nombre', 'text', 1, 0, 1)", appId);
    return appId;
  });
  await audit(req, { entity: 'apps', entityId: id, action: 'create', summary: `Nueva aplicación: ${b.name}` });
  res.status(201).json({ id });
}));
router.put('/apps/:id', wrap(async (req, res) => {
  const before = await get('SELECT * FROM apps WHERE id = ?', Number(req.params.id));
  if (!before) throw httpError(404, 'No encontrada');
  const d = pick(req.body, ['name', 'icon', 'color', 'description', 'active', 'title_field', 'sort', 'calendar', 'number_start', 'status_field', 'closed_values', 'owner_field', 'voice_fields', 'transfers', 'center_kind', 'state_filter', 'timeline', 'client_sync', 'calendar_fields', 'open_label', 'closed_label', 'own_perms', 'audit_reads', 'single_open', 'no_company_move', 'shared_all']);
  if ('transfers' in d) d.transfers = bool(d.transfers);
  if ('timeline' in d) d.timeline = bool(d.timeline);
  // el historial de ingresos y bajas del expediente (p. ej. de Fichas) es parte de su app: sin él no hay alta, baja ni expediente
  if ('active' in d && !bool(d.active) && before.episodes && before.parent_app_id) {
    const p = await get('SELECT name FROM apps WHERE id = ?', before.parent_app_id);
    throw httpError(400, `«${before.name}» es el historial de ingresos y bajas de ${p ? p.name : 'su aplicación'}: sin él no funcionan «Dar ingreso», «Dar de baja» ni el expediente. No se puede desactivar.`);
  }
  if ('client_sync' in d) { // guardar clientes automáticamente: { app, link, map: { campo_cliente: campo_de_esta_app } }
    const c = d.client_sync && typeof d.client_sync === 'object' ? d.client_sync : null;
    if (!c || !c.app) d.client_sync = null;
    else {
      const tgt = await get('SELECT id FROM apps WHERE `key` = ?', String(c.app));
      if (!tgt) throw httpError(400, 'La aplicación de clientes no existe');
      const mine = Object.fromEntries((await appFields(before.id)).map((f) => [f.key, f]));
      const theirs = Object.fromEntries((await appFields(tgt.id)).map((f) => [f.key, f]));
      const map = Object.fromEntries(Object.entries(c.map || {}).filter(([cf, rf]) => theirs[cf] && mine[rf]));
      if (!map.nombre && !Object.keys(map).length) throw httpError(400, 'Indica qué datos se guardan en la ficha del cliente');
      const link = c.link && mine[c.link] && mine[c.link].type === 'link' ? c.link : null;
      d.client_sync = JSON.stringify({ app: String(c.app), link, map });
    }
  }
  if ('state_filter' in d) d.state_filter = bool(d.state_filter);
  if ('audit_reads' in d) d.audit_reads = bool(d.audit_reads);
  if ('no_company_move' in d) d.no_company_move = bool(d.no_company_move);
  // común a todas las empresas: al activarlo se quitan los centros y se juntan las fichas repetidas por su CIF
  let sharedResult = null;
  if ('shared_all' in d) {
    const on = before.parent_app_id ? 0 : bool(d.shared_all);
    delete d.shared_all;
    if (on && !Number(before.shared_all)) {
      if (before.transfers || before.episodes) throw httpError(400, `${before.name} trabaja con centros (traspasos o estancias): no puede ser común a todas las empresas`);
      sharedResult = await require('../shared').makeShared(req, before);
      await audit(req, { entity: 'apps', entityId: before.id, action: 'update', summary: `Aplicación ${before.name}: común a todas las empresas (${sharedResult.merged} repetidas juntadas)` });
    } else if (!on && Number(before.shared_all)) {
      await run('UPDATE apps SET shared_all = 0 WHERE id = ?', before.id);
      await audit(req, { entity: 'apps', entityId: before.id, action: 'update', summary: `Aplicación ${before.name}: cada empresa ve solo las fichas que dio de alta` });
    }
  }
  if ('single_open' in d) d.single_open = before.parent_app_id ? bool(d.single_open) : 0;
  if ('own_perms' in d) d.own_perms = before.parent_app_id ? bool(d.own_perms) : 0;
  for (const k of ['open_label', 'closed_label']) if (k in d) d[k] = String(d[k] || '').trim().slice(0, 40) || null;
  if ('center_kind' in d && !['', 'coste', 'trabajo'].includes(d.center_kind)) throw httpError(400, 'Tipo de centro no válido');
  const appF = Object.fromEntries((await appFields(before.id)).map((f) => [f.key, f]));
  if ('status_field' in d) { d.status_field = d.status_field || null; if (d.status_field && !(appF[d.status_field] && appF[d.status_field].type === 'select')) throw httpError(400, 'El campo de estado debe ser una lista desplegable de la aplicación'); }
  if ('owner_field' in d) { d.owner_field = d.owner_field || null; if (d.owner_field && !(appF[d.owner_field] && appF[d.owner_field].type === 'user')) throw httpError(400, 'El campo responsable debe ser de tipo usuario'); }
  if ('closed_values' in d) {
    const list = (Array.isArray(d.closed_values) ? d.closed_values : String(d.closed_values || '').split(/[,\n]/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 30);
    d.closed_values = JSON.stringify(list);
  }
  if ('voice_fields' in d) {
    const VOICE_TYPES = ['text', 'textarea', 'email', 'phone', 'url', 'number', 'decimal', 'miles', 'importe', 'date', 'datetime', 'select', 'multiselect', 'user', 'checkbox', 'ip', 'iban', 'group'];
    let list = (Array.isArray(d.voice_fields) ? d.voice_fields : []).map(String).filter((k, i, a) => a.indexOf(k) === i);
    if (list.includes('*')) list = ['*']; // todos los campos que se pueden contestar hablando
    for (const k of list.filter((x) => x !== '*')) if (!appF[k] || !VOICE_TYPES.includes(appF[k].type)) throw httpError(400, `El campo «${k}» no se puede preguntar por voz`);
    d.voice_fields = list.length ? JSON.stringify(list.slice(0, 30)) : null;
  }
  if ('calendar_fields' in d) {
    const list = (Array.isArray(d.calendar_fields) ? d.calendar_fields : []).map(String).filter((k, i, a) => a.indexOf(k) === i);
    for (const k of list) if (!['_center', '_num'].includes(k) && !appF[k]) throw httpError(400, `El campo «${k}» no existe en la aplicación`);
    d.calendar_fields = list.length ? JSON.stringify(list.slice(0, 12)) : null;
  }
  if ('number_start' in d) { d.number_start = Math.round(Number(d.number_start)); if (!Number.isFinite(d.number_start) || d.number_start < 0 || d.number_start > 1e9) throw httpError(400, 'Inicio de numeración no válido'); }
  if ('active' in d) d.active = bool(d.active);
  if ('calendar' in d) d.calendar = bool(d.calendar);
  const keys = Object.keys(d);
  if (keys.length) await run(`UPDATE apps SET ${keys.map((k) => q(k) + ' = ?').join(',')}, user_edited = 1 WHERE id = ?`, ...keys.map((k) => d[k]), before.id);
  const changes = diff(pick(before, keys), d);
  if (changes.length) await audit(req, { entity: 'apps', entityId: before.id, action: 'update', summary: `Aplicación ${before.name}`, changes });
  res.json({ ok: true, ...(sharedResult ? { shared: sharedResult } : {}) });
}));
// ---------- app común a todas las empresas: posibles repetidos (mismo nombre, sin CIF que los distinga) ----------
router.get('/apps/:id/duplicates', wrap(async (req, res) => {
  const app = await get('SELECT * FROM apps WHERE id = ? AND parent_app_id IS NULL', Number(req.params.id));
  if (!app) throw httpError(404, 'No encontrada');
  res.json({ groups: await require('../shared').nameDups(app) });
}));
router.post('/apps/:id/merge', wrap(async (req, res) => {
  const app = await get('SELECT * FROM apps WHERE id = ? AND parent_app_id IS NULL', Number(req.params.id));
  if (!app) throw httpError(404, 'No encontrada');
  if (!Number(app.shared_all)) throw httpError(400, 'Solo se juntan fichas de una aplicación común a todas las empresas');
  const b = req.body || {};
  const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter((x) => Number.isInteger(x) && x > 0).slice(0, 20);
  if (!ids.length) throw httpError(400, 'Elige qué fichas se juntan');
  let n;
  try { n = await require('../shared').mergeRecords(req, app, Number(b.keep), ids); } catch (e) { throw httpError(e.status || 500, e.message); }
  res.json({ merged: n });
}));
// ---------- estructura de una app (exportar / importar a otra instalación) ----------
const structure = require('../structure');
router.get('/apps/:id/structure', wrap(async (req, res) => {
  const out = await structure.exportStructure(Number(req.params.id));
  await audit(req, { entity: 'apps', entityId: Number(req.params.id), action: 'export', summary: `Estructura exportada: ${out.app.name}` });
  res.setHeader('Content-Disposition', `attachment; filename="estructura-${out.app.key}.json"`);
  res.json(out);
}));
router.post('/structure', wrap(async (req, res) => {
  const { structure: tpl, force_layout = false, dry_run = false } = req.body || {};
  structure.validate(tpl);
  const exists = await get('SELECT id, name FROM apps WHERE `key` = ?', tpl.app.key);
  if (dry_run) return res.json({ ok: true, exists: !!exists, name: tpl.app.name, fields: (tpl.app.fields || []).length, children: (tpl.app.children || []).map((c) => c.name), reports: (tpl.app.reports || []).length });
  const summary = await tx(() => structure.importStructure(tpl, { forceLayout: !!force_layout, userAsked: true }));
  await audit(req, { entity: 'apps', action: 'import', summary: `Estructura importada: ${tpl.app.name} (${summary.apps_created.length} apps creadas, ${summary.fields_added} campos añadidos)` });
  res.json({ ok: true, ...summary });
}));

// ---------- listas maestras (marcas y modelos…) ----------
const catalog = require('../catalog');
const checkList = (l) => { if (!catalog.LISTS[l]) throw httpError(404, 'Lista no encontrada'); return l; };
router.get('/catalog', wrap(async (req, res) => res.json(Object.entries(catalog.LISTS).map(([key, d]) => ({ key, ...d })))));
router.get('/catalog/:list', wrap(async (req, res) => {
  const list = checkList(req.params.list);
  // listas largas o con padre (casas de un centro, municipios de una provincia): búsqueda
  if (catalog.LISTS[list].large || catalog.LISTS[list].parent_kind) {
    const parent = req.query.parent !== undefined ? String(req.query.parent) : null;
    return res.json(await catalog.searchValues(list, req.query.q, parent, req.query.limit || 200, false));
  }
  res.json((await catalog.listValues(list)).items);
}));
/** Provincias (para elegir la de cada municipio). */
router.get('/catalog-provincias', wrap(async (req, res) => res.json(require('../templates/municipios.json').provincias)));
router.get('/catalog/:list/unknown', wrap(async (req, res) => res.json(await catalog.unknownValues(checkList(req.params.list)))));
const casaHere = (list) => { if (list === 'casa') throw httpError(400, 'Las casas se gestionan en Administración → Casas'); };
router.post('/catalog/:list', wrap(async (req, res) => {
  const list = checkList(req.params.list);
  casaHere(list);
  const value = String((req.body || {}).value || '').trim().slice(0, 150);
  const L = catalog.LISTS[list];
  const parent = catalog.hasParent(list) ? String((req.body || {}).parent || '').trim() : '';
  if (!value) throw httpError(400, 'Escribe el valor');
  if (L.parent && !(await get('SELECT id FROM catalog WHERE list_key = ? AND value = ?', L.parent, parent))) throw httpError(400, 'Elige primero a qué pertenece');
  if (L.parent_kind === 'center' && !(await get('SELECT id FROM centers WHERE id = ? AND deleted_at IS NULL', Number(parent) || 0))) throw httpError(400, 'Elige el centro');
  if (L.parent_kind === 'provincia' && !require('../templates/municipios.json').provincias.some((p) => p.name === parent)) throw httpError(400, 'Elige la provincia');
  if (await get('SELECT id FROM catalog WHERE list_key = ? AND parent = ? AND value = ?', list, parent, value)) throw httpError(409, 'Ya está en la lista');
  await catalog.addValues(list, [[value, parent]]);
  await audit(req, { entity: 'catalog', action: 'create', summary: `${catalog.LISTS[list].label}: añadido «${value}»${parent ? ` (${parent})` : ''}` });
  res.status(201).json({ ok: true });
}));
/** Renombrar: también en los registros que lo usan y, si es una marca, en sus modelos. */
router.put('/catalog/item/:id', wrap(async (req, res) => {
  const it = await get('SELECT * FROM catalog WHERE id = ?', Number(req.params.id));
  if (!it) throw httpError(404, 'No encontrado');
  casaHere(it.list_key);
  // activar / desactivar (p. ej. una casa que se cierra: deja de salir en los formularios, los registros la conservan)
  if ((req.body || {}).active !== undefined && (req.body || {}).value === undefined) {
    await run('UPDATE catalog SET active = ? WHERE id = ?', req.body.active ? 1 : 0, it.id);
    await audit(req, { entity: 'catalog', action: 'update', summary: `${catalog.LISTS[it.list_key] ? catalog.LISTS[it.list_key].label : it.list_key}: «${it.value}» ${req.body.active ? 'activado' : 'desactivado'}` });
    return res.json({ ok: true });
  }
  const value = String((req.body || {}).value || '').trim().slice(0, 150);
  if (!value) throw httpError(400, 'Escribe el valor');
  const dup = await get('SELECT id FROM catalog WHERE list_key = ? AND parent = ? AND value = ? AND id <> ?', it.list_key, it.parent, value, it.id);
  if (dup && value.toLowerCase() !== it.value.toLowerCase()) throw httpError(409, 'Ya existe: usa «Unificar»');
  const n = await tx(async () => {
    await run('UPDATE catalog SET value = ? WHERE id = ?', value, it.id);
    for (const c of catalog.childOf(it.list_key)) await run('UPDATE catalog SET parent = ? WHERE list_key = ? AND parent = ?', value, c, it.value);
    return catalog.replaceInRecords(it.list_key, it.value, value, catalog.hasParent(it.list_key) ? it.parent : null);
  });
  await audit(req, { entity: 'catalog', action: 'update', summary: `${catalog.LISTS[it.list_key].label}: «${it.value}» → «${value}» (${n} registros)` });
  res.json({ ok: true, records: n });
}));
/** Unificar: los registros con `from` pasan a `to` (p. ej. VOLKSWAGUEN → Volkswagen); `from` deja de existir. */
router.post('/catalog/:list/merge', wrap(async (req, res) => {
  const list = checkList(req.params.list);
  casaHere(list);
  const { from = '', to = '', parent = '' } = req.body || {};
  if (!from || !to) throw httpError(400, 'Indica qué valor unificar y con cuál');
  const n = await tx(() => catalog.mergeValues(list, from, to, parent));
  await audit(req, { entity: 'catalog', action: 'update', summary: `${catalog.LISTS[list].label}: unificado «${from}» con «${to}» (${n} registros)` });
  res.json({ ok: true, records: n });
}));
/** Unifica varios a la vez (las sugerencias). */
router.post('/catalog/:list/merge-many', wrap(async (req, res) => {
  const list = checkList(req.params.list);
  casaHere(list);
  const items = Array.isArray((req.body || {}).items) ? req.body.items.slice(0, 2000) : [];
  let n = 0;
  await tx(async () => { for (const it of items) if (it && it.from && it.to) n += await catalog.mergeValues(list, String(it.from), String(it.to), String(it.parent || '')); });
  await audit(req, { entity: 'catalog', action: 'update', summary: `${catalog.LISTS[list].label}: ${items.length} valores unificados (${n} registros)` });
  res.json({ ok: true, records: n, merged: items.length });
}));
router.delete('/catalog/item/:id', wrap(async (req, res) => {
  const it = await get('SELECT * FROM catalog WHERE id = ?', Number(req.params.id));
  if (!it) throw httpError(404, 'No encontrado');
  casaHere(it.list_key);
  const { items } = await catalog.listValues(it.list_key);
  const used = (items.find((x) => x.id === it.id) || {}).uses || 0;
  if (used) throw httpError(409, `Lo usan ${used} registros: usa «Unificar» para pasarlos a otro valor`);
  await run('DELETE FROM catalog WHERE id = ?', it.id);
  for (const c of catalog.childOf(it.list_key)) await run('DELETE FROM catalog WHERE list_key = ? AND parent = ?', c, it.value);
  await audit(req, { entity: 'catalog', action: 'delete', summary: `${catalog.LISTS[it.list_key].label}: eliminado «${it.value}»` });
  res.json({ ok: true });
}));
// Logo de una marca de la lista maestra (vehículos, aceites): PNG, JPG, WebP o GIF
router.post('/catalog/item/:id/logo', uploadLogo.single('file'), wrap(async (req, res) => {
  const it = await get('SELECT id, list_key, value FROM catalog WHERE id = ?', Number(req.params.id));
  if (!it || !(catalog.LISTS[it.list_key] || {}).logos) throw httpError(404, 'No encontrado');
  if (!req.file) throw httpError(400, 'Adjunta una imagen');
  if (!LOGO_TYPES.includes(req.file.mimetype)) throw httpError(400, 'Formato no admitido: usa PNG, JPG, WebP o GIF');
  if (req.file.size > 512 * 1024) throw httpError(400, 'El logo no puede pasar de 512 KB');
  await run('UPDATE catalog SET logo = ? WHERE id = ?', `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`, it.id);
  await audit(req, { entity: 'catalog', action: 'update', summary: `${catalog.LISTS[it.list_key].label}: logo de «${it.value}»` });
  res.json({ ok: true });
}));
router.delete('/catalog/item/:id/logo', wrap(async (req, res) => {
  const it = await get('SELECT id, list_key, value FROM catalog WHERE id = ?', Number(req.params.id));
  if (!it) throw httpError(404, 'No encontrado');
  await run('UPDATE catalog SET logo = NULL WHERE id = ?', it.id);
  await audit(req, { entity: 'catalog', action: 'update', summary: `${(catalog.LISTS[it.list_key] || {}).label || it.list_key}: quitado el logo de «${it.value}»` });
  res.json({ ok: true });
}));
/** Actualizar desde internet: marcas, modelos y logos de vehículos; aceites que falten. En segundo plano. */
const updJobs = {};
const UPD = ['vehiculo_marca', 'aceite_marca'];
router.get('/catalog/:list/update', wrap(async (req, res) => {
  if (!UPD.includes(req.params.list)) throw httpError(404, 'Esta lista no se actualiza');
  res.json(updJobs[req.params.list] || { running: false });
}));
router.post('/catalog/:list/update', wrap(async (req, res) => {
  const L = req.params.list;
  if (!UPD.includes(L)) throw httpError(404, 'Esta lista no se actualiza');
  if (updJobs[L] && updJobs[L].running) return res.status(202).json(updJobs[L]);
  const job = updJobs[L] = { running: true, step: '', brands: 0, models: 0, oils: 0, logos: 0, done: 0, total: 0, missing: [], warnings: [], error: '', done_at: null };
  const up = require('../catalog-update');
  (async () => {
    try {
      if (L === 'aceite_marca') { const r = await up.seedOils(); job.brands = r.brands; job.oils = r.oils; }
      else await up.updateVehicles(job, { force: !!(req.body || {}).force });
      await audit(req, { entity: 'catalog', action: 'import', summary: L === 'aceite_marca' ? `Aceites actualizados: ${job.brands} marcas y ${job.oils} aceites nuevos`
        : `Marcas y modelos actualizados desde internet: ${job.brands} marcas, ${job.models} modelos y ${job.logos} logos nuevos` });
    } catch (e) { job.error = `No se pudo actualizar: ${e.message}`; }
    job.running = false; job.done_at = new Date().toISOString();
  })();
  res.status(202).json(job);
}));
/** Vademécum: descarga los medicamentos comercializados del CIMA (AEMPS) en segundo plano. */
const cimaJob = { running: false, added: 0, page: 0, pages: 0, error: '', done_at: null };
router.get('/catalog/medicamento/cima', wrap(async (req, res) => res.json(cimaJob)));
router.post('/catalog/medicamento/cima', wrap(async (req, res) => {
  if (cimaJob.running) return res.status(202).json(cimaJob);
  Object.assign(cimaJob, { running: true, added: 0, page: 0, pages: 0, error: '', done_at: null });
  (async () => {
    try {
      for (let page = 1; ; page++) {
        let d = null;
        for (let i = 0; i < 4 && !d; i++) {
          try {
            const r = await fetch(`https://cima.aemps.es/cima/rest/medicamentos?comerc=1&pagina=${page}`, { signal: AbortSignal.timeout(60000) });
            if (!r.ok) throw new Error(`CIMA respondió ${r.status}`);
            d = await r.json();
          } catch (e) { if (i === 3) throw e; await new Promise((ok) => setTimeout(ok, 3000 * (i + 1))); }
        }
        const names = (Array.isArray(d.resultados) ? d.resultados : []).map((m) => String(m.nombre || '').replace(/\s+/g, ' ').trim()).filter((n) => n && n.length <= 150);
        cimaJob.added += await catalog.bulkAdd('medicamento', names.map((n) => [n, '']));
        cimaJob.page = page; cimaJob.pages = Math.ceil((Number(d.totalFilas) || 0) / (Number(d.tamanioPagina) || 200));
        if (page >= cimaJob.pages) break;
      }
      await audit(req, { entity: 'catalog', action: 'import', summary: `Vademécum actualizado desde el CIMA (AEMPS): ${cimaJob.added} medicamentos nuevos` });
    } catch (e) { cimaJob.error = `No se pudo descargar del CIMA: ${e.message}`; }
    cimaJob.running = false; cimaJob.done_at = new Date().toISOString();
  })();
  res.status(202).json(cimaJob);
}));
/** Importar pares «Marca;Modelo» (CSV pegado o fichero). */
router.post('/catalog/:list/import', wrap(async (req, res) => {
  const list = checkList(req.params.list);
  casaHere(list);
  const child = catalog.childOf(list)[0];
  const lines = String((req.body || {}).text || '').split(/\r?\n/).map((l) => l.split(/[;\t,]/).map((x) => x.trim())).filter((l) => l[0]);
  if (!lines.length) throw httpError(400, 'No hay filas');
  if (lines.length > 20000) throw httpError(400, 'Máximo 20.000 filas');
  const parents = await catalog.addValues(list, lines.map((l) => [l[0], '']));
  const children = child ? await catalog.addValues(child, lines.filter((l) => l[1]).map((l) => [l[1], l[0]])) : 0;
  // con la escritura de la lista (si la marca ya estaba con otras mayúsculas, los modelos cuelgan de ella)
  await audit(req, { entity: 'catalog', action: 'import', summary: `${catalog.LISTS[list].label}: importados ${parents} nuevos${child ? ` y ${children} ${catalog.LISTS[child].label.toLowerCase()}` : ''}` });
  res.json({ ok: true, added: parents, added_children: children });
}));
/** Corrige mayúsculas/minúsculas en los registros (RENAULT → Renault) cuando el valor ya está en la lista. */
router.post('/catalog/:list/fix-case', wrap(async (req, res) => {
  const list = checkList(req.params.list);
  casaHere(list);
  const n = await tx(async () => {
    let total = 0;
    for (const it of await all('SELECT value, parent FROM catalog WHERE list_key = ?', list)) {
      for (const f of await catalog.fieldsUsing(list)) {
        const r = await run(`UPDATE records SET search_text = NULL, data = JSON_SET(data, '$.${f.key}', ?) WHERE app_id = ? AND LOWER(JSON_VALUE(data, '$.${f.key}')) = LOWER(?)
          AND JSON_VALUE(data, '$.${f.key}') COLLATE utf8mb4_bin <> ? ${f.depends_on ? `AND LOWER(COALESCE(JSON_VALUE(data, '$.${f.depends_on}'), '')) = LOWER(?)` : ''}`,
        it.value, f.app_id, it.value, it.value, ...(f.depends_on ? [it.parent] : []));
        total += Number(r.changes || 0);
      }
    }
    return total;
  });
  await audit(req, { entity: 'catalog', action: 'update', summary: `${catalog.LISTS[list].label}: corregidas mayúsculas en ${n} registros` });
  res.json({ ok: true, records: n });
}));

// ---------- reglas de aviso de cada app ----------
const RULE_EVENTS = ['create', 'update', 'any', 'date'];
async function ruleInput(req, appId) {
  const b = req.body || {};
  const name = String(b.name || '').trim().slice(0, 150);
  if (!name) throw httpError(400, 'Pon un nombre al aviso (es el título que verán)');
  if (!RULE_EVENTS.includes(b.event)) throw httpError(400, 'Cuándo avisar: alta, modificación, ambas o por fecha');
  const fields = await appFields(appId);
  let dateField = null; let daysBefore = 30;
  if (b.event === 'date') { // por fecha: ITV, vencimiento del seguro…
    dateField = String(b.date_field || '');
    if (!fields.some((f) => f.key === dateField && ['date', 'datetime'].includes(f.type))) throw httpError(400, 'Elige el campo de fecha');
    daysBefore = Number(b.days_before);
    if (!Number.isInteger(daysBefore) || daysBefore < 0 || daysBefore > 365) throw httpError(400, 'Días de antelación: entre 0 y 365');
  }
  const condField = b.cond_field ? String(b.cond_field) : null;
  if (condField && !fields.some((f) => f.key === condField)) throw httpError(400, 'Campo de la condición no válido');
  const ids = (v) => JSON.stringify([...new Set((Array.isArray(v) ? v : []).map(Number).filter(Boolean))]);
  const out = { name, event: b.event, cond_field: condField, cond_value: condField ? String(b.cond_value ?? '').slice(0, 200) : null,
    date_field: dateField, days_before: daysBefore, latest_only: b.event === 'date' ? bool(b.latest_only) : 0,
    to_center: bool(b.to_center), roles: ids(b.roles), users: ids(b.users), email: bool(b.email), active: 'active' in b ? bool(b.active) : 1 };
  if (!out.to_center && out.roles === '[]' && out.users === '[]') throw httpError(400, 'Elige a quién avisar');
  return out;
}
router.get('/apps/:id/rules', wrap(async (req, res) => {
  res.json((await all('SELECT * FROM notify_rules WHERE app_id = ? ORDER BY id', Number(req.params.id))).map((r) => ({ ...r, roles: JSON.parse(r.roles || '[]'), users: JSON.parse(r.users || '[]') })));
}));
router.post('/apps/:id/rules', wrap(async (req, res) => {
  const app = await get('SELECT id, name FROM apps WHERE id = ?', Number(req.params.id));
  if (!app) throw httpError(404, 'Aplicación no encontrada');
  const d = await ruleInput(req, app.id);
  const keys = Object.keys(d);
  const id = Number((await run(`INSERT INTO notify_rules (app_id, ${keys.join(',')}) VALUES (?, ${keys.map(() => '?').join(',')})`, app.id, ...keys.map((k) => d[k]))).lastInsertRowid);
  await audit(req, { entity: 'apps', entityId: app.id, action: 'create', summary: `Aviso automático «${d.name}» en ${app.name}` });
  res.status(201).json({ id });
}));
router.put('/rules/:id', wrap(async (req, res) => {
  const r = await get('SELECT * FROM notify_rules WHERE id = ?', Number(req.params.id));
  if (!r) throw httpError(404, 'Aviso no encontrado');
  const d = await ruleInput(req, r.app_id);
  const keys = Object.keys(d);
  await run(`UPDATE notify_rules SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => d[k]), r.id);
  await audit(req, { entity: 'apps', entityId: r.app_id, action: 'update', summary: `Aviso automático «${d.name}» modificado` });
  res.json({ ok: true });
}));
// ---------- PDF fijos de una aplicación (para adjuntar en los correos) ----------
router.get('/apps/:id/files', wrap(async (req, res) => {
  res.json(await all('SELECT id, name, mime, size, created_at FROM app_files WHERE app_id = ? AND deleted_at IS NULL ORDER BY name', Number(req.params.id)));
}));
router.post('/apps/:id/files', wrap(async (req, res) => {
  const app = await get('SELECT id, name FROM apps WHERE id = ?', Number(req.params.id));
  if (!app) throw httpError(404, 'Aplicación no encontrada');
  const b = req.body || {};
  const m = String(b.data || '').match(/^data:application\/pdf;base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw httpError(400, 'Solo se admiten PDF');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.subarray(0, 5).toString() !== '%PDF-') throw httpError(400, 'El fichero no es un PDF válido');
  if (buf.length > 10 * 1024 * 1024) throw httpError(400, 'El PDF supera 10 MB');
  const name = String(b.name || 'documento.pdf').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 200);
  const blob = await storage.putFile(buf);
  const id = Number((await run('INSERT INTO app_files (app_id, name, mime, size, blob_hash) VALUES (?,?,?,?,?)', app.id, name, 'application/pdf', buf.length, blob)).lastInsertRowid);
  await audit(req, { entity: 'apps', entityId: app.id, appId: app.id, action: 'update', summary: `PDF para correos subido en ${app.name}: ${name}` });
  res.status(201).json({ id, name, size: buf.length });
}));
router.delete('/app-files/:id', wrap(async (req, res) => {
  const f = await get('SELECT * FROM app_files WHERE id = ? AND deleted_at IS NULL', Number(req.params.id));
  if (!f) throw httpError(404, 'No encontrado');
  await run('UPDATE app_files SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', f.id);
  await audit(req, { entity: 'apps', entityId: f.app_id, appId: f.app_id, action: 'update', summary: `PDF para correos retirado: ${f.name}` });
  res.json({ ok: true });
}));
// revisar ahora los avisos por fecha (también se hace solo cada hora)
router.post('/date-rules/run', wrap(async (req, res) => res.json({ sent: await require('../notify').runDateRules() })));
router.delete('/rules/:id', wrap(async (req, res) => {
  const r = await get('SELECT * FROM notify_rules WHERE id = ?', Number(req.params.id));
  if (!r) throw httpError(404, 'Aviso no encontrado');
  await run('DELETE FROM notify_rules WHERE id = ?', r.id);
  await audit(req, { entity: 'apps', entityId: r.app_id, action: 'delete', summary: `Aviso automático «${r.name}» eliminado` });
  res.json({ ok: true });
}));

// ---------- plantillas de impresión (PDF) de cada app ----------
const printtpl = require('../printtpl');
const tplRow = (r) => ({ id: r.id, app_id: r.app_id, name: r.name, is_default: !!r.is_default, config: JSON.parse(r.config), updated_at: r.updated_at || r.created_at });
router.get('/apps/:id/templates', wrap(async (req, res) => {
  res.json((await all('SELECT * FROM app_templates WHERE app_id = ? AND deleted_at IS NULL ORDER BY name', Number(req.params.id))).map(tplRow));
}));
router.get('/templates/:id', wrap(async (req, res) => {
  const r = await get('SELECT * FROM app_templates WHERE id = ? AND deleted_at IS NULL', Number(req.params.id));
  if (!r) throw httpError(404, 'Plantilla no encontrada');
  res.json(tplRow(r));
}));
async function templateInput(req, appId) {
  const app = await get('SELECT * FROM apps WHERE id = ?', appId);
  if (!app) throw httpError(404, 'Aplicación no encontrada');
  const b = req.body || {};
  const name = String(b.name || '').trim().slice(0, 150);
  if (!name) throw httpError(400, 'Pon un nombre a la plantilla');
  const kids = await all('SELECT id, `key` FROM apps WHERE parent_app_id = ? AND active = 1', app.id);
  const children = [];
  for (const k of kids) children.push({ key: k.key, fields: await appFields(k.id) });
  // en un subapartado (p. ej. un ingreso) también se pueden usar los datos de su registro principal: {{padre__nombre}}
  const parentFields = app.parent_app_id ? (await appFields(app.parent_app_id)).map((f) => ({ ...f, key: `padre__${f.key}` })) : [];
  const config = printtpl.cleanTemplate(b.config, [...await appFields(app.id), ...parentFields], children);
  return { app, name, config, isDefault: !!b.is_default };
}
const clearDefault = (appId, keep) => run('UPDATE app_templates SET is_default = 0 WHERE app_id = ? AND id <> ?', appId, keep);
router.post('/apps/:id/templates', wrap(async (req, res) => {
  const { app, name, config, isDefault } = await templateInput(req, Number(req.params.id));
  const id = Number((await run('INSERT INTO app_templates (app_id, name, config, is_default, created_by, user_edited) VALUES (?,?,?,?,?,1)', app.id, name, JSON.stringify(config), isDefault ? 1 : 0, req.user.id)).lastInsertRowid);
  if (isDefault) await clearDefault(app.id, id);
  await audit(req, { entity: 'apps', entityId: app.id, action: 'create', appId: app.id, summary: `Nueva plantilla de impresión «${name}» en ${app.name}` });
  res.status(201).json(tplRow(await get('SELECT * FROM app_templates WHERE id = ?', id)));
}));
router.put('/templates/:id', wrap(async (req, res) => {
  const before = await get('SELECT * FROM app_templates WHERE id = ? AND deleted_at IS NULL', Number(req.params.id));
  if (!before) throw httpError(404, 'Plantilla no encontrada');
  const { app, name, config, isDefault } = await templateInput(req, before.app_id);
  await run('UPDATE app_templates SET name = ?, config = ?, is_default = ?, user_edited = 1, updated_at = UTC_TIMESTAMP() WHERE id = ?', name, JSON.stringify(config), isDefault ? 1 : 0, before.id);
  if (isDefault) await clearDefault(app.id, before.id);
  await audit(req, { entity: 'apps', entityId: app.id, action: 'update', appId: app.id, summary: `Plantilla de impresión «${name}» modificada en ${app.name}` });
  res.json(tplRow(await get('SELECT * FROM app_templates WHERE id = ?', before.id)));
}));
router.delete('/templates/:id', wrap(async (req, res) => {
  const r = await get('SELECT * FROM app_templates WHERE id = ? AND deleted_at IS NULL', Number(req.params.id));
  if (!r) throw httpError(404, 'Plantilla no encontrada');
  await run('UPDATE app_templates SET deleted_at = UTC_TIMESTAMP(), is_default = 0 WHERE id = ?', r.id);
  await audit(req, { entity: 'apps', entityId: r.app_id, action: 'delete', appId: r.app_id, summary: `Plantilla de impresión «${r.name}» eliminada` });
  res.json({ ok: true });
}));

// ---------- informes de cada app ----------
const { cleanReport } = require('../reports');
router.get('/apps/:id/reports', wrap(async (req, res) => {
  const rows = await all('SELECT id, name, config, sort FROM app_reports WHERE app_id = ? AND deleted_at IS NULL ORDER BY sort, name', Number(req.params.id));
  res.json(rows.map((r) => ({ ...r, config: JSON.parse(r.config) })));
}));
async function reportInput(req, appId) {
  const app = await get('SELECT * FROM apps WHERE id = ?', appId);
  if (!app) throw httpError(404, 'Aplicación no encontrada');
  const name = String((req.body || {}).name || '').trim().slice(0, 150);
  if (!name) throw httpError(400, 'Pon un nombre al informe');
  let config;
  try { config = cleanReport((req.body || {}).config, await appFields(app.id), app); } catch (e) { throw httpError(400, e.message); }
  return { app, name, config };
}
router.post('/apps/:id/reports', wrap(async (req, res) => {
  const { app, name, config } = await reportInput(req, Number(req.params.id));
  const id = Number((await run('INSERT INTO app_reports (app_id, name, config) VALUES (?,?,?)', app.id, name, JSON.stringify(config))).lastInsertRowid);
  await audit(req, { entity: 'reports', entityId: id, action: 'create', appId: app.id, summary: `Nuevo informe «${name}» en ${app.name}` });
  res.status(201).json({ id, name, config });
}));
router.put('/reports/:id', wrap(async (req, res) => {
  const before = await get('SELECT * FROM app_reports WHERE id = ? AND deleted_at IS NULL', Number(req.params.id));
  if (!before) throw httpError(404, 'Informe no encontrado');
  const { app, name, config } = await reportInput(req, before.app_id);
  await run('UPDATE app_reports SET name = ?, config = ? WHERE id = ?', name, JSON.stringify(config), before.id);
  await audit(req, { entity: 'reports', entityId: before.id, action: 'update', appId: app.id, summary: `Informe «${name}» modificado en ${app.name}` });
  res.json({ id: before.id, name, config });
}));
router.delete('/reports/:id', wrap(async (req, res) => {
  const r = await get('SELECT * FROM app_reports WHERE id = ? AND deleted_at IS NULL', Number(req.params.id));
  if (!r) throw httpError(404, 'Informe no encontrado');
  await run('UPDATE app_reports SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', r.id);
  await audit(req, { entity: 'reports', entityId: r.id, action: 'delete', appId: r.app_id, summary: `Informe «${r.name}» eliminado` });
  res.json({ ok: true });
}));

/**
 * Diseño del formulario de una app (diseñador visual): orden de campos, secciones, anchos y modo pestañas.
 * body: { items: ['campo', { section: 'Título' }, 'campo2', ...], widths: { campo: 'md' }, tabs: bool }
 */
router.put('/apps/:id/design', wrap(async (req, res) => {
  const app = await get('SELECT * FROM apps WHERE id = ?', Number(req.params.id));
  if (!app) throw httpError(404, 'Aplicación no encontrada');
  const fields = await appFields(app.id, true);
  const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
  const { items = [], widths = {}, heights = {}, tabs = false, label_size = null, input_size = null } = req.body || {};
  const px = (v, min, max) => (v === null || v === '' || v === undefined ? null : Math.min(Math.max(Math.round(Number(v)) || min, min), max));
  if (!Array.isArray(items) || items.length > 500) throw httpError(400, 'Diseño no válido');
  const clean = []; const seen = new Set(); let sections = 0; let buttons = 0; const btnIds = new Set();
  for (const it of items) {
    if (it && typeof it === 'object' && it.button) {
      if (++buttons > 30) throw httpError(400, 'Demasiados botones (máx. 30)');
      const b = cleanButton(it.button, byKey);
      if (btnIds.has(b.id)) b.id = Math.random().toString(36).slice(2, 10);
      btnIds.add(b.id);
      clean.push({ button: b });
    } else if (it && typeof it === 'object' && 'section' in it) {
      const title = String(it.section || '').trim().slice(0, 80) || 'Sección';
      if (++sections > 50) throw httpError(400, 'Demasiadas secciones (máx. 50)');
      clean.push({ section: title });
    } else if (typeof it === 'string' && byKey[it] && !seen.has(it)) { clean.push(it); seen.add(it); }
  }
  await tx(async () => {
    const order = [...clean.filter((x) => typeof x === 'string'), ...fields.map((f) => f.key).filter((k) => !seen.has(k))];
    for (const [i, k] of order.entries()) {
      const w = widths[k];
      const hv = TALL_TYPES.includes(byKey[k].type) && heights[k] !== undefined ? Math.min(Math.max(Math.round(Number(heights[k])) || 1, 1), 8) : null;
      await run(`UPDATE fields SET sort = ?${WIDTHS.includes(w) ? ', width = ?' : ''}${hv ? ', height = ?' : ''} WHERE id = ?`,
        i, ...(WIDTHS.includes(w) ? [w] : []), ...(hv ? [hv] : []), byKey[k].id);
    }
    await run('UPDATE apps SET form_layout = ?, layout_edited = 1 WHERE id = ?', JSON.stringify({ tabs: bool(tabs) === 1, items: clean, label_size: px(label_size, 10, 22), input_size: px(input_size, 11, 24) }), app.id);
  });
  await audit(req, { entity: 'apps', entityId: app.id, appId: app.id, action: 'update',
    summary: `Diseño del formulario de ${app.name}: ${sections} sección/es, ${buttons} botón/es${bool(tabs) ? ', en pestañas' : ''}` });
  res.json({ ok: true });
}));

/**
 * Valida la configuración de un botón de acción del diseñador (sin código: acciones predefinidas).
 * Acciones: set_fields (rellenar campos y, opcionalmente, guardar), open_url (enlace con {campo}),
 * email (enviar resumen por correo), print (imprimir ficha), duplicate (copiar a un registro nuevo).
 */
const BUTTON_ACTIONS = ['set_fields', 'open_url', 'email', 'print', 'duplicate', 'convert'];
const BUTTON_COLORS = ['primary', 'ok', 'danger', 'warn', 'neutral'];
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
function cleanButton(b, byKey) {
  const str = (v, n) => String(v ?? '').trim().slice(0, n);
  const out = {
    id: /^[a-z0-9]{4,16}$/.test(String(b.id || '')) ? b.id : Math.random().toString(36).slice(2, 10),
    label: str(b.label, 40) || 'Botón', icon: str(b.icon, 8),
    color: BUTTON_COLORS.includes(b.color) ? b.color : 'primary',
    width: WIDTHS.includes(b.width) ? b.width : 'sm',
    action: BUTTON_ACTIONS.includes(b.action) ? b.action : 'print',
    confirm: str(b.confirm, 200),
  };
  if (b.condition && byKey[b.condition.field] && ['eq', 'ne', 'empty', 'filled'].includes(b.condition.op)) {
    out.condition = { field: b.condition.field, op: b.condition.op, value: str(b.condition.value, 200) };
  }
  if (out.action === 'set_fields') {
    out.sets = (Array.isArray(b.sets) ? b.sets : []).slice(0, 20)
      .filter((s) => byKey[s.field] && !['password', 'signature', 'image'].includes(byKey[s.field].type))
      .map((s) => ({ field: s.field, value: str(s.value, 200) }));
    if (!out.sets.length) throw httpError(400, `Botón «${out.label}»: indica al menos un campo a rellenar`);
    out.save = !!b.save;
  }
  if (out.action === 'convert') { // pasar a otra aplicación (p. ej. dar ingreso: crea o actualiza la ficha)
    const KEY = /^[a-z][a-z0-9_]{0,49}$/;
    out.target = KEY.test(String(b.target || '')) ? b.target : '';
    if (!out.target) throw httpError(400, `Botón «${out.label}»: elige la aplicación de destino`);
    out.child = KEY.test(String(b.child || '')) ? b.child : '';
    out.match = (Array.isArray(b.match) ? b.match : []).map(String).filter((k) => byKey[k]).slice(0, 5);
    out.link_field = byKey[b.link_field] && byKey[b.link_field].type === 'link' ? b.link_field : '';
    out.center_field = byKey[b.center_field] && byKey[b.center_field].type === 'center' ? b.center_field : '';
    out.sets = (Array.isArray(b.sets) ? b.sets : []).slice(0, 10).filter((s) => byKey[s.field] && ['select', 'text', 'checkbox', 'date'].includes(byKey[s.field].type)).map((s) => ({ field: s.field, value: str(s.value, 200) }));
    // valores fijos en el destino (p. ej. Estado = En programa, también al reingresar)
    for (const k of ['target_sets', 'child_sets']) {
      out[k] = (Array.isArray(b[k]) ? b[k] : []).slice(0, 10).filter((s) => s && KEY.test(String(s.field || ''))).map((s) => ({ field: s.field, value: str(s.value, 200) }));
    }
  }
  if (out.action === 'open_url') {
    out.url = str(b.url, 500);
    if (!/^(https?:\/\/|tel:|mailto:|sms:)/i.test(out.url)) throw httpError(400, `Botón «${out.label}»: el enlace debe empezar por https://, tel:, mailto: o sms:`);
  }
  if (out.action === 'email') {
    out.to_field = byKey[b.to_field] && byKey[b.to_field].type === 'email' ? b.to_field : '';
    out.to_fixed = str(b.to_fixed, 300).split(/[,;\s]+/).filter(Boolean).join(', ');
    if (out.to_fixed && !out.to_fixed.split(', ').every((e) => EMAIL_RE.test(e))) throw httpError(400, `Botón «${out.label}»: hay un email fijo no válido`);
    if (!out.to_field && !out.to_fixed) throw httpError(400, `Botón «${out.label}»: indica a quién se envía el correo`);
    out.subject = str(b.subject, 200) || '{app} Nº {numero}';
    out.body = String(b.body ?? '').slice(0, 4000);
    out.attach_pdf = b.attach_pdf !== false; // adjuntar el parte en PDF (por defecto sí)
    // PDF de una plantilla de la app (p. ej. el certificado de donación) y casilla «enviar al guardar» en el formulario
    out.template_id = Number(b.template_id) > 0 ? Number(b.template_id) : 0;
    out.on_save = !!b.on_save;
    // constructor del correo
    out.cc_fixed = str(b.cc_fixed, 300).split(/[,;\s]+/).filter(Boolean).join(', ');
    if (out.cc_fixed && !out.cc_fixed.split(', ').every((e) => EMAIL_RE.test(e))) throw httpError(400, `Botón «${out.label}»: hay un email de copia no válido`);
    out.style = b.style === 'plain' ? 'plain' : 'pro';
    if (b.outro !== undefined) out.outro = String(b.outro ?? '').slice(0, 2000);
    if (Array.isArray(b.fields)) out.fields = b.fields.map(String).filter((k, i, arr) => byKey[k] && !['password', 'signature', 'image', 'file'].includes(byKey[k].type) && arr.indexOf(k) === i).slice(0, 60);
    out.skip_empty = b.skip_empty !== false;
    out.review = b.review !== false;
    out.sign_name = !!b.sign_name; // firmar con el nombre de quien lo envía (por defecto, solo el centro)
    out.files = (Array.isArray(b.files) ? b.files : []).slice(0, 10).map((x) => ({ id: Number(x.id || x), name: str(x.name, 200) })).filter((x) => x.id);
  }
  return out;
}

router.put('/apps-order', wrap(async (req, res) => {
  await tx(async () => { for (const [i, id] of (Array.isArray(req.body.ids) ? req.body.ids : []).entries()) await run('UPDATE apps SET sort = ? WHERE id = ?', i, Number(id)); });
  res.json({ ok: true });
}));

const WIDTHS = ['xs', 'sm', 'md', 'lg', 'xl', 'full'];
const TALL_TYPES = ['textarea', 'multiselect', 'image']; // tipos que admiten altura (más líneas / opciones visibles)
function fieldData(b, isNew, prevOptions = {}) {
  const d = pick(b, ['label', 'type', 'required', 'unique_value', 'show_in_list', 'width', 'help', 'active', 'max_length', 'height']);
  if ((isNew || 'label' in d) && !String(d.label || '').trim()) throw httpError(400, 'La etiqueta es obligatoria');
  if ('type' in d && !FIELD_TYPES[d.type]) throw httpError(400, 'Tipo de campo no válido');
  for (const k of ['required', 'unique_value', 'show_in_list', 'active']) if (k in d) d[k] = bool(d[k]);
  if ('width' in d) d.width = ({ half: 'md', third: 'sm' })[d.width] || (WIDTHS.includes(d.width) ? d.width : 'md');
  if ('height' in d) d.height = Math.min(Math.max(Math.round(Number(d.height)) || 1, 1), 8);
  if ('max_length' in d) {
    const n = Number(d.max_length);
    if (d.max_length === '' || d.max_length === null || !n) d.max_length = null;
    else if (!Number.isInteger(n) || n < 1 || n > 65000) throw httpError(400, 'Máximo de caracteres: número entre 1 y 65000');
    else d.max_length = n;
  }
  if (['choices', 'multiple', 'due_alert', 'list', 'depends_on', 'kind', 'link_app', 'show', 'allowed', 'protect', 'public_fields', 'inputs', 'show_plan', 'show_if', 'suggest_from', 'show_age', 'default', 'unique_all'].some((k) => k in b)) {
    // se conservan las opciones que no vienen (colores, lista maestra…)
    const o = { ...(prevOptions || {}) };
    if ('choices' in b) o.choices = (Array.isArray(b.choices) ? b.choices : String(b.choices || '').split('\n')).map((s) => String(s).trim()).filter(Boolean);
    if ('multiple' in b) o.multiple = bool(b.multiple) === 1;
    if ('due_alert' in b) o.due_alert = bool(b.due_alert) === 1;
    if ('list' in b) { if (b.list && !require('../catalog').LISTS[b.list]) throw httpError(400, 'Lista maestra no válida'); o.list = b.list || undefined; }
    if ('depends_on' in b) o.depends_on = KEY_RE.test(String(b.depends_on || '')) || b.depends_on === '_center' ? b.depends_on : undefined; // «_center»: el centro del registro
    if ('unique_all' in b) o.unique_all = bool(b.unique_all) === 1 || undefined; // único en todas las empresas (no solo en la suya)
    if ('show_age' in b) o.show_age = bool(b.show_age) === 1 || undefined; // fecha de nacimiento: muestra la edad
    if ('default' in b) o.default = String(b.default ?? '').trim().slice(0, 100) || undefined; // valor de los nuevos ({hoy}, {ahora}, {usuario}…)
    if ('kind' in b) o.kind = ['trabajo', 'coste'].includes(b.kind) ? b.kind : undefined;
    // «Registro de otra aplicación»: app enlazada y campos suyos que se muestran (sin copiarlos)
    if ('link_app' in b) o.app = KEY_RE.test(String(b.link_app || '')) ? b.link_app : undefined;
    // DNI / NIE / CIF / pasaporte: qué documentos se admiten
    if ('allowed' in b) { o.allowed = (Array.isArray(b.allowed) ? b.allowed : []).filter((k) => ['dni', 'nie', 'cif', 'pas'].includes(k)); if (!o.allowed.length) throw httpError(400, 'Marca al menos un tipo de documento'); }
    // Código QR: protegido con código de 6 cifras y datos que ve el cliente al escanearlo
    if ('protect' in b) o.protect = bool(b.protect) === 1;
    if ('public_fields' in b) o.public_fields = (Array.isArray(b.public_fields) ? b.public_fields : []).map(String).filter((k) => KEY_RE.test(k)).slice(0, 20);
    // datos que puede enviar quien lo escanea (p. ej. los km): quedan pendientes hasta que alguien los acepta
    if ('inputs' in b) o.inputs = (Array.isArray(b.inputs) ? b.inputs : []).map(String).filter((k) => KEY_RE.test(k)).slice(0, 6);
    if ('show_plan' in b) o.show_plan = bool(b.show_plan) === 1 || undefined;
    if ('show' in b) o.show = (Array.isArray(b.show) ? b.show : []).map(String).filter((k) => KEY_RE.test(k)).slice(0, 12);
    if ('suggest_from' in b) o.suggest_from = (Array.isArray(b.suggest_from) ? b.suggest_from : []).map(String).filter((k) => KEY_RE.test(k)).slice(0, 4);
    // campo condicional: solo se ve si otro campo tiene ciertos valores (p. ej. «¿Cuáles?» si Alergias = «Sí»)
    if ('show_if' in b) {
      const c = b.show_if && typeof b.show_if === 'object' ? b.show_if : null;
      o.show_if = c && KEY_RE.test(String(c.field || '')) ? { field: String(c.field), values: (Array.isArray(c.values) ? c.values : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 30) } : undefined;
    }
    d.options = JSON.stringify(o);
  }
  return d;
}
/** Un campo «Registro de otra aplicación» tiene que apuntar a otra app que exista. */
async function checkLinkTarget(d, appId) {
  if (d.type !== 'link') return;
  const o = typeof d.options === 'string' ? JSON.parse(d.options || '{}') : d.options || {};
  if (!o.app) throw httpError(400, 'Elige la aplicación de la que se enlazan los registros');
  const t = await get('SELECT id FROM apps WHERE `key` = ?', o.app);
  if (!t) throw httpError(400, 'La aplicación enlazada no existe');
}
const slug = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'c_$1').slice(0, 40);

router.post('/apps/:id/fields', wrap(async (req, res) => {
  const app = await get('SELECT * FROM apps WHERE id = ?', Number(req.params.id));
  if (!app) throw httpError(404, 'Aplicación no encontrada');
  const d = fieldData(req.body || {}, true);
  await checkLinkTarget(d, app.id);
  let key = String(req.body.key || slug(d.label)).trim().toLowerCase();
  if (!KEY_RE.test(key)) throw httpError(400, 'Clave de campo no válida');
  let n = 2; const base = key;
  while (await get('SELECT id FROM fields WHERE app_id = ? AND `key` = ?', app.id, key)) key = `${base}_${n++}`;
  d.type = d.type || 'text';
  d.sort = ((await get('SELECT MAX(sort) m FROM fields WHERE app_id = ?', app.id)).m ?? -1) + 1;
  if (!d.width) d.width = d.type === 'textarea' ? 'full' : 'md';
  const keys = Object.keys(d);
  const id = Number((await run(`INSERT INTO fields (app_id, \`key\`, user_edited, ${keys.map(q).join(',')}) VALUES (?, ?, 1, ${keys.map(() => '?').join(',')})`, app.id, key, ...keys.map((k) => d[k]))).lastInsertRowid);
  await audit(req, { entity: 'fields', entityId: id, appId: app.id, action: 'create', summary: `Nuevo campo "${d.label}" (${d.type}) en ${app.name}` });
  res.status(201).json({ id, key });
}));
// Preparar una app para leer facturas con la cámara (campos que falten, enlace con Proveedores)
router.post('/apps/:id/vehicle-setup', wrap(async (req, res) => {
  const app = await get('SELECT * FROM apps WHERE id = ?', Number(req.params.id));
  if (!app) throw httpError(404, 'Aplicación no encontrada');
  let r;
  try { r = await require('../vehiculo').setupVehicleApp(app.id); } catch (e) { throw httpError(e.status || 500, e.message); }
  await audit(req, { entity: 'apps', entityId: app.id, appId: app.id, action: 'update',
    summary: `${app.name}: preparada para leer el permiso de circulación y la ficha técnica${r.added.length ? ` (campos nuevos: ${r.added.join(', ')})` : ''}` });
  res.json(r);
}));
router.post('/apps/:id/invoice-setup', wrap(async (req, res) => {
  const app = await get('SELECT * FROM apps WHERE id = ?', Number(req.params.id));
  if (!app) throw httpError(404, 'Aplicación no encontrada');
  let r;
  try { r = await require('../proveedores').setupInvoiceApp(app.id); } catch (e) { throw httpError(e.status || 500, e.message); }
  await audit(req, { entity: 'apps', entityId: app.id, appId: app.id, action: 'update',
    summary: `${app.name}: preparada para leer facturas${r.added.length ? ` (campos nuevos: ${r.added.join(', ')})` : ''}${r.providers_created ? '; creada la app Proveedores' : ''}` });
  res.json(r);
}));
router.put('/fields/:id', wrap(async (req, res) => {
  const before = await get('SELECT * FROM fields WHERE id = ?', Number(req.params.id));
  if (!before) throw httpError(404, 'Campo no encontrado');
  const d = fieldData(req.body || {}, false, parseField(before).options);
  await checkLinkTarget({ type: before.type, ...d, options: d.options || before.options }, before.app_id);
  if ('type' in d && d.type !== before.type && (d.type === 'password' || before.type === 'password')) {
    throw httpError(400, 'No se puede convertir un campo a/desde contraseña (crea un campo nuevo)');
  }
  const keys = Object.keys(d);
  // lo que cambia el administrador queda «a su manera»: las actualizaciones ya no lo tocan (salvo que desmarque «Mantenerlo así»)
  const mine = !(req.body && req.body.keep_mine === false) ? 1 : 0;
  await run(`UPDATE fields SET ${keys.map((k) => q(k) + ' = ?, ').join('')}user_edited = ? WHERE id = ?`, ...keys.map((k) => d[k]), mine, before.id);
  const changes = diff(pick(before, keys), d);
  if (changes.length) await audit(req, { entity: 'fields', entityId: before.id, appId: before.app_id, action: 'update', summary: `Campo "${before.label}"`, changes });
  if ('type' in d && d.type !== before.type || 'active' in d) await require('../search').invalidateApp(before.app_id);
  // al pasar a DNI / matrícula se revisan los datos que ya hay: los correctos se ponen en su formato; los erróneos se avisan (no se tocan)
  const nowType = d.type || before.type;
  if (['docid', 'plate', 'vin', 'phone', 'iban'].includes(nowType) && (d.type && d.type !== before.type || 'allowed' in (req.body || {}))) {
    res.json({ ok: true, review: await reviewValues(before.app_id, before.key, parseField({ ...before, ...d })) });
    return;
  }
  res.json({ ok: true });
}));
/** Revisar a petición los datos de un campo comprobado (teléfono, IBAN, DNI, matrícula). */
router.post('/fields/:id/review', wrap(async (req, res) => {
  const f = await get('SELECT * FROM fields WHERE id = ?', Number(req.params.id));
  if (!f) throw httpError(404, 'Campo no encontrado');
  if (!['docid', 'plate', 'vin', 'phone', 'iban'].includes(f.type)) throw httpError(400, 'Este tipo de campo no se comprueba');
  const review = await reviewValues(f.app_id, f.key, parseField(f));
  await audit(req, { entity: 'fields', entityId: f.id, appId: f.app_id, action: 'update', summary: `Revisión de «${f.label}»: ${review.converted} formateados, ${review.invalid_count} no válidos` });
  res.json({ review });
}));
/** Revisa los valores de un campo comprobado (DNI, matrícula, teléfono, IBAN) en todos los registros. */
async function reviewValues(appId, key, field) {
  const V = require('../validators');
  const rows = await all(`SELECT id, number, JSON_VALUE(data, '$.${key}') v FROM records WHERE app_id = ? AND deleted_at IS NULL AND JSON_VALUE(data, '$.${key}') <> ''`, appId);
  let converted = 0; const invalid = [];
  for (const r of rows) {
    const c = field.type === 'docid' ? V.checkDoc(r.v, { allowed: field.options.allowed }) : field.type === 'plate' ? V.checkPlate(r.v) : field.type === 'vin' ? V.checkVin(r.v)
      : field.type === 'phone' ? V.checkPhone(r.v) : V.checkIban(r.v);
    if (!c.ok) { invalid.push({ number: r.number, value: r.v, msg: c.msg }); continue; }
    if (c.value !== r.v) { await run(`UPDATE records SET search_text = NULL, data = JSON_SET(data, '$.${key}', ?) WHERE id = ?`, c.value, r.id); converted++; }
  }
  return { checked: rows.length, converted, invalid_count: invalid.length, invalid: invalid.slice(0, 50) };
}
router.put('/apps/:id/fields-order', wrap(async (req, res) => {
  await tx(async () => { for (const [i, id] of (Array.isArray(req.body.ids) ? req.body.ids : []).entries()) await run('UPDATE fields SET sort = ? WHERE id = ? AND app_id = ?', i, Number(id), Number(req.params.id)); });
  await run('UPDATE apps SET layout_edited = 1 WHERE id = ?', Number(req.params.id));
  await audit(req, { entity: 'apps', entityId: Number(req.params.id), appId: Number(req.params.id), action: 'update', summary: 'Reordenación de campos por defecto' });
  res.json({ ok: true });
}));

// ---------- ajustes ----------
const SETTINGS = ['public_url', 'smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'smtp_pass', 'smtp_from', 'app_name', 'ui_look', 'backup_auto', 'backup_keep',
  'radius_enabled', 'radius_host', 'radius_port', 'radius_host2', 'radius_port2', 'radius_secret', 'radius_timeout', 'radius_retries', 'radius_nas_id', 'radius_user_format', 'radius_fallback',
  'radius_nas_ip', 'radius_calling_station', 'radius_domain', 'session_hours', 'session_idle_minutes',
  'ami_enabled', 'ami_host', 'ami_port', 'ami_user', 'ami_secret', 'ami_context', 'ami_tech', 'ami_prefix', 'ami_intl', 'ami_timeout', 'ami_cid_mode', 'ami_ddis', 'totp_required_admins', 'notify_email_offline', 'audit_keep_months', 'offline_mode', 'login_title', 'login_subtitle', 'login_color',
  'login_notice_on', 'login_notice_title', 'login_notice_text', 'login_notice_mode', 'login_notice_accept', 'ext_notice_text',
  ...require('../ldap').KEYS, ...require('../access').KEYS];
const SECRET_SETTINGS = ['smtp_pass', 'radius_secret', 'ami_secret', 'ldap_bind_password'];
const radius = require('../radius');
// logo de la pantalla de acceso y del menú (PNG, JPG, WebP, GIF o SVG; máx. 2 MB), guardado en los ajustes
const isSafeSvg = (buf) => { const t = buf.toString('utf8'); return /<svg[\s>]/i.test(t) && !/<script|\son[a-z]+\s*=|javascript:|<foreignObject|<iframe|<embed|<object/i.test(t); };
router.post('/settings/login-logo', uploadLogo.single('file'), wrap(async (req, res) => {
  if (!req.file) throw httpError(400, 'Falta la imagen');
  const mime = req.file.mimetype === 'image/svg+xml' || /\.svg$/i.test(req.file.originalname || '') ? 'image/svg+xml' : req.file.mimetype;
  if (![...LOGO_TYPES, 'image/svg+xml'].includes(mime)) throw httpError(400, 'Formato no admitido: usa PNG, JPG, WebP, GIF o SVG');
  if (mime === 'image/svg+xml' && !isSafeSvg(req.file.buffer)) throw httpError(400, 'El SVG no es válido o lleva código (scripts): expórtalo de nuevo o usa PNG');
  await run('INSERT INTO settings (`key`, value) VALUES (?,?) ON DUPLICATE KEY UPDATE value = VALUES(value)', 'login_logo', `data:${mime};base64,${req.file.buffer.toString('base64')}`);
  await audit(req, { entity: 'settings', action: 'update', summary: 'Logo de la pantalla de acceso actualizado' });
  res.json({ ok: true });
}));
router.delete('/settings/login-logo', wrap(async (req, res) => {
  await run("DELETE FROM settings WHERE `key` = 'login_logo'");
  await audit(req, { entity: 'settings', action: 'update', summary: 'Logo de la pantalla de acceso quitado' });
  res.json({ ok: true });
}));
router.get('/settings', wrap(async (req, res) => {
  const out = Object.fromEntries(SETTINGS.map((k) => [k, '']));
  for (const r of await all('SELECT `key`, value FROM settings')) if (r.key in out) out[r.key] = r.value || '';
  for (const k of SECRET_SETTINGS) out[k] = out[k] ? '••••••••' : '';
  if (out.backup_auto === '') out.backup_auto = '1';
  if (out.backup_keep === '') out.backup_keep = '14';
  res.json(out);
}));
router.put('/settings', wrap(async (req, res) => {
  const changes = [];
  const b = req.body || {};
  // acceso desde fuera: que no te quedes fuera tú mismo al guardar
  const access = require('../access');
  if (access.KEYS.some((k) => k in b)) {
    const cur = Object.fromEntries((await all("SELECT `key`, value FROM settings WHERE `key` LIKE 'access\\_%'")).map((r) => [r.key, r.value || '']));
    const next = { ...cur, ...Object.fromEntries(access.KEYS.filter((k) => k in b).map((k) => [k, String(b[k] ?? '').trim()])) };
    access.parseNets(next.access_internal); // lanza 400 si alguna red no vale
    if (next.access_geo === '1' && !String(next.access_countries || '').split(/[\s,;]+/).some((c) => /^[A-Za-z]{2}$/.test(c))) throw httpError(400, 'Para limitar por país, elige al menos un país permitido');
    const lock = await access.wouldLockOut(req, next);
    if (lock) throw httpError(409, `No se ha guardado: te quedarías fuera, porque ${lock}. Añade tu red a «Redes internas», haz de confianza este dispositivo o guarda desde la oficina.`);
  }
  for (const k of SETTINGS) {
    if (!(k in (req.body || {}))) continue;
    let v = String(req.body[k] ?? '').trim();
    if (SECRET_SETTINGS.includes(k)) { if (v === '••••••••') continue; v = v ? encrypt(v) : ''; }
    if (['radius_host', 'radius_host2'].includes(k) && v && !/^[A-Za-z0-9.:\-]+$/.test(v)) throw httpError(400, 'Servidor RADIUS no válido (IP o nombre)');
    if (['radius_port', 'radius_port2'].includes(k) && v && !(Number(v) >= 1 && Number(v) <= 65535)) throw httpError(400, 'Puerto RADIUS no válido');
    if (k === 'radius_nas_ip' && v && !require('net').isIPv4(v)) throw httpError(400, 'NAS-IP-Address debe ser una IPv4 (la del servidor del ERP)');
    if (k === 'radius_domain' && v && !/^[A-Za-z0-9._-]{1,64}$/.test(v)) throw httpError(400, 'Dominio no válido (ej. ASOCIACION)');
    // centralita (AMI)
    if (k === 'audit_keep_months' && v && !(Number.isInteger(Number(v)) && (Number(v) === 0 || (Number(v) >= 3 && Number(v) <= 240)))) throw httpError(400, 'Meses de auditoría: 0 (guardar siempre) o entre 3 y 240');
    if (k === 'ami_host' && v && !/^[A-Za-z0-9.:\-]+$/.test(v)) throw httpError(400, 'IP o nombre de la centralita no válido');
    if (k === 'ami_port' && v && !(Number(v) >= 1 && Number(v) <= 65535)) throw httpError(400, 'Puerto AMI no válido (normalmente 5038)');
    if (k === 'ami_user' && v && !/^[A-Za-z0-9_.@-]{1,60}$/.test(v)) throw httpError(400, 'Usuario AMI no válido');
    if (k === 'ami_context' && v && !/^[A-Za-z0-9_.-]{1,60}$/.test(v)) throw httpError(400, 'Contexto no válido (p. ej. from-internal)');
    if (k === 'ami_tech' && v && !require('../ami').TECHS.includes(v)) throw httpError(400, 'Tecnología no válida');
    if (k === 'ami_prefix' && v && !/^[0-9*#]{1,5}$/.test(v)) throw httpError(400, 'Prefijo de línea exterior no válido (solo números, * o #)');
    if (k === 'ami_cid_mode' && v && !['ext', 'ddi'].includes(v)) throw httpError(400, 'Modo de identificador no válido');
    if (k === 'ami_ddis' && v) {
      const bad = v.split(/[\r\n]+/).map((l) => l.trim()).filter((l) => l && !/^[A-Za-z0-9_-]{1,20}\s*[=:]\s*\+?[0-9]{3,15}$/.test(l));
      if (bad.length) throw httpError(400, `DDI por extensión: «${bad[0]}» no es válido (una por línea: 201=942123456)`);
    }
    if (k === 'ami_timeout' && v && !(Number(v) >= 5 && Number(v) <= 120)) throw httpError(400, 'Tiempo de llamada a la extensión: entre 5 y 120 segundos');
    if (k === 'login_notice_mode' && v && !['once', 'every'].includes(v)) throw httpError(400, 'Cuándo mostrar el aviso: «once» o «every»');
    if (['login_notice_text', 'ext_notice_text'].includes(k) && v.length > 20000) throw httpError(400, 'El texto del aviso es demasiado largo (máx. 20.000 caracteres)');
    if (k === 'login_notice_title' && v.length > 120) throw httpError(400, 'El título del aviso es demasiado largo (máx. 120)');
    if (k === 'login_color' && v && !/^#[0-9a-fA-F]{6}$/.test(v)) throw httpError(400, 'Color no válido (formato #RRGGBB)');
    if (['login_title', 'login_subtitle'].includes(k) && v.length > (k === 'login_title' ? 80 : 300)) throw httpError(400, k === 'login_title' ? 'El nombre es demasiado largo (máx. 80)' : 'El texto es demasiado largo (máx. 300)');
    if (k === 'session_hours' && v && !(Number(v) >= 1 && Number(v) <= 2160)) throw httpError(400, 'Duración de sesión: entre 1 y 2160 horas');
    // dominio (Active Directory)
    if (k === 'ldap_url' && v && v.split(/[\s,;]+/).some((u) => !/^ldaps?:\/\/[A-Za-z0-9.\-[\]:]+(:\d{1,5})?\/?$/.test(u))) throw httpError(400, 'Dirección del dominio no válida: ldaps://dc1.asociacion.local (o ldap://…:389 con StartTLS); varias, separadas por espacios');
    if (['ldap_base_dn', 'ldap_bind_dn', 'ldap_group_dn'].includes(k) && v && (v.length > 500 || !/^[A-Za-z]+=/.test(v))) throw httpError(400, 'DN no válido (p. ej. DC=asociacion,DC=local o CN=ERP,OU=Grupos,DC=asociacion,DC=local)');
    if (k === 'ldap_ca' && v && !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/.test(v)) throw httpError(400, 'El certificado de la CA tiene que estar en formato PEM (-----BEGIN CERTIFICATE----- …)');
    if (k === 'ldap_timeout' && v && !(Number(v) >= 2 && Number(v) <= 30)) throw httpError(400, 'Espera del dominio: entre 2 y 30 segundos');
    if (['ldap_default_company', 'ldap_default_center', 'ldap_default_role'].includes(k) && v && !/^\d+$/.test(v)) throw httpError(400, 'Valor por defecto no válido');
    if (k === 'access_countries') v = v.toUpperCase().split(/[\s,;]+/).filter((c) => /^[A-Z]{2}$/.test(c)).join(',');
    if (k === 'access_device_days' && v && !(Number(v) >= 0 && Number(v) <= 3650)) throw httpError(400, 'Caducidad de los dispositivos: entre 0 (nunca) y 3650 días');
    if (k === 'session_idle_minutes' && v && !(Number(v) >= 0 && Number(v) <= 1440)) throw httpError(400, 'Inactividad: entre 0 (sin límite) y 1440 minutos');
    await run('INSERT INTO settings (`key`, value) VALUES (?,?) ON DUPLICATE KEY UPDATE value = VALUES(value)', k, v);
    changes.push({ field: k, from: '', to: SECRET_SETTINGS.includes(k) ? '••••' : v });
  }
  require('../auth').resetSessionConfig();
  access.forget();
  const lc = await require('../ldap').config();
  if (lc.enabled && (!lc.urls.length || !lc.baseDn || !lc.groupDn)) {
    await run("UPDATE settings SET value = '0' WHERE `key` = 'ldap_enabled'");
    throw httpError(400, 'Para activar el dominio indica el controlador, el DN base y el grupo que puede entrar (se ha dejado desactivado)');
  }
  if (lc.enabled && lc.autoCreate && !(lc.defCompany && lc.defRole)) {
    await run("UPDATE settings SET value = '0' WHERE `key` = 'ldap_auto_create'");
    throw httpError(400, 'Para crear los usuarios al entrar elige la empresa y el rol por defecto (se ha dejado sin crear)');
  }
  const rc = await radius.radiusConfig();
  if (rc.enabled && (!rc.servers.length || !rc.secret)) {
    await run("UPDATE settings SET value = '0' WHERE `key` = 'radius_enabled'");
    throw httpError(400, 'Para activar RADIUS indica el servidor y el secreto compartido (se ha dejado desactivado)');
  }
  await audit(req, { entity: 'settings', action: 'update', summary: 'Ajustes generales', changes });
  res.json({ ok: true });
}));
// ---------- panel del sistema (inicio del super admin) ----------
const { systemStatus } = require('../system');
router.get('/system', wrap(async (req, res) => {
  const s = await systemStatus();
  s.sessions = s.sessions.map((x) => ({ ...x, current: x.id === req.user.session_id }));
  const cfg = await require('../auth').sessionConfig();
  s.session_config = { hours: cfg.hours, idle_minutes: cfg.idle };
  s.me_id = req.user.id;
  res.json(s);
}));
// ---------- errores del servidor (archivo <datos>/logs/errores.log, con rotación) ----------
router.get('/system/errors', wrap(async (req, res) => {
  const errlog = require('../errlog');
  const level = ['error', 'warn'].includes(req.query.level) ? req.query.level : '';
  res.json({ items: errlog.tail({ limit: Math.min(Math.max(Number(req.query.limit) || 200, 1), 2000), level }), errors_24h: errlog.count24h('error'), warns_24h: errlog.count24h('warn') });
}));
router.get('/system/errors/download', wrap(async (req, res) => {
  const errlog = require('../errlog');
  const items = errlog.tail({ limit: 20000 }).reverse();
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="errores-${new Date().toISOString().slice(0, 10)}.log"`);
  res.send(items.map((e) => `${e.ts} [${e.level}]${e.method ? ` ${e.method} ${e.path}` : ''} ${e.msg}${e.stack ? `\n${e.stack}` : ''}`).join('\n'));
}));
router.delete('/system/errors', wrap(async (req, res) => {
  require('../errlog').clearLog();
  await audit(req, { entity: 'settings', action: 'update', summary: 'Vaciado el registro de errores del servidor' });
  res.json({ ok: true });
}));

// ---------- claves de API (integraciones) ----------
const apikeys = require('../apikeys');
router.get('/api-keys', wrap(async (req, res) => res.json(await apikeys.list())));
router.post('/api-keys', wrap(async (req, res) => {
  const b = req.body || {};
  const r = await apikeys.create({ userId: b.user_id, name: b.name, expiresDays: b.expires_days, ips: b.allow_ips }, req.user);
  await audit(req, { entity: 'users', entityId: Number(b.user_id) || null, action: 'create', summary: `Clave de API «${String(b.name || '').slice(0, 100)}» (${r.key_id}) para ${r.user}` });
  res.status(201).json(r);
}));
router.delete('/api-keys/:id', wrap(async (req, res) => {
  const k = await get('SELECT key_id, name, user_id FROM api_keys WHERE id = ?', Number(req.params.id) || 0);
  await apikeys.revoke(req.params.id);
  await audit(req, { entity: 'users', entityId: k ? k.user_id : null, action: 'update', summary: `Clave de API revocada: «${k ? k.name : ''}» (${k ? k.key_id : ''})` });
  res.json({ ok: true });
}));

// ---------- auditoría: archivos de lo antiguo (retención) ----------
router.get('/audit-archives', wrap(async (req, res) => {
  const ak = require('../auditkeep');
  const oldest = await get('SELECT MIN(ts) ts, COUNT(*) n FROM audit_log');
  res.json({ keep_months: await ak.keepMonths(), archives: ak.listArchives(), oldest: oldest.ts, rows: Number(oldest.n) });
}));
router.post('/audit-archives/run', wrap(async (req, res) => {
  const ak = require('../auditkeep');
  const months = Number((req.body || {}).months) || await ak.keepMonths();
  if (!months) throw httpError(400, 'Indica cuántos meses guardar (en Ajustes) antes de archivar');
  if (months < 3) throw httpError(400, 'Como mínimo se guardan 3 meses en la base de datos');
  const r = await ak.archive(months);
  await audit(req, { entity: 'settings', action: 'update', summary: `Auditoría archivada: ${r.archived} registro(s) de hace más de ${months} meses${r.file ? ` → ${r.file}` : ''}` });
  res.json(r);
}));
router.get('/audit-archives/:name', wrap(async (req, res) => {
  const p = require('../auditkeep').archivePath(req.params.name);
  if (!p) throw httpError(404, 'Archivo no encontrado');
  res.download(p, req.params.name);
}));

/** Cierra las sesiones sin actividad en las últimas N horas (por defecto 24). */
router.delete('/sessions', wrap(async (req, res) => {
  const hours = Math.min(Math.max(Number(req.query.idle_hours) || 24, 1), 24 * 90);
  const ids = (await all(`SELECT id FROM sessions WHERE id <> ? AND (COALESCE(last_seen, created_at) IS NULL OR COALESCE(last_seen, created_at) < UTC_TIMESTAMP() - INTERVAL ? HOUR)`,
    req.user.session_id || 0, hours)).map((x) => x.id);
  const r = ids.length ? await run(`DELETE FROM sessions WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids) : { changes: 0 };
  require('../live').kickSessions(ids, 'idle');
  await audit(req, { entity: 'users', action: 'logout_forced', summary: `Cerradas ${r.changes} sesiones sin actividad en ${hours} h` });
  res.json({ ok: true, closed: Number(r.changes || 0) });
}));
/** Desconectar: cierra una sesión concreta. */
router.delete('/sessions/:id', wrap(async (req, res) => {
  const s = await get('SELECT s.id, s.user_id, s.ip, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?', Number(req.params.id));
  if (!s) throw httpError(404, 'La sesión ya no existe');
  await run('DELETE FROM sessions WHERE id = ?', s.id);
  require('../live').kickSessions(s.id, 'admin');
  await audit(req, { entity: 'users', entityId: s.user_id, action: 'logout_forced', summary: `Sesión de ${s.name} cerrada por el administrador${s.ip ? ` (IP ${s.ip})` : ''}` });
  res.json({ ok: true });
}));
/** Desconectar a un usuario de todos sus dispositivos. */
router.delete('/users/:id/sessions', wrap(async (req, res) => {
  const u = await get('SELECT id, name FROM users WHERE id = ?', Number(req.params.id));
  if (!u) throw httpError(404, 'Usuario no encontrado');
  const keep = u.id === req.user.id ? req.user.session_id : 0; // a uno mismo se le deja la sesión actual
  const r = await run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', u.id, keep || 0);
  require('../live').kickUser(u.id, 'admin', keep);
  await audit(req, { entity: 'users', entityId: u.id, action: 'logout_forced', summary: `Todas las sesiones de ${u.name} cerradas por el administrador` });
  res.json({ ok: true, closed: Number(r.changes ?? r.affectedRows ?? 0) });
}));

// prueba de RADIUS con los ajustes guardados
// probar la centralita: entra por AMI y hace «Ping»; con extensión y número, además llama de prueba
router.post('/settings/test-ami', wrap(async (req, res) => {
  const ami = require('../ami');
  const cfg = await ami.amiConfig();
  if (!cfg.host || !cfg.user) throw httpError(400, 'Guarda primero la IP, el usuario y la contraseña de la centralita');
  const b = req.body || {};
  const out = await ami.testConnection(cfg);
  if (b.extension && b.number) out.call = await ami.originate(cfg, String(b.extension).trim(), b.number);
  await audit(req, { entity: 'settings', action: 'test', summary: `Prueba de la centralita ${cfg.host}:${cfg.port}${out.call ? ` con llamada desde ${b.extension}` : ''}` });
  res.json(out);
}));
router.post('/settings/test-radius', wrap(async (req, res) => {
  const cfg = await radius.radiusConfig();
  const { username = '', password = '' } = req.body || {};
  if (!cfg.servers.length || !cfg.secret) throw httpError(400, 'Guarda primero el servidor y el secreto compartido');
  if (!username || !password) throw httpError(400, 'Indica usuario y contraseña de prueba');
  // el usuario de prueba se envía tal cual o, si es un email/usuario del ERP, como se enviaría al iniciar sesión
  const erpUser = await get('SELECT * FROM users WHERE (email = ? OR radius_username = ?) AND deleted_at IS NULL', String(username).trim(), String(username).trim());
  const sentUser = erpUser ? radius.radiusUsername(cfg, erpUser) : String(username).trim();
  const source = await radius.sourceAddress(cfg.servers[0].host, cfg.servers[0].port);
  const sent = { username: sentUser, nas_identifier: cfg.nasId, nas_ip: cfg.nasIp || '(no se envía)', calling_station: cfg.sendCallingStation ? req.ip : '(no se envía)',
    method: 'PAP + Message-Authenticator', source_ip: source || '?', erp_user: erpUser ? erpUser.email : '' };
  const t0 = Date.now();
  let out;
  try {
    const r = await radius.authenticate({ ...cfg, username: sentUser, password: String(password), callingStation: req.ip });
    out = { result: r.code, message: r.message, server: r.server, ms: Date.now() - t0 };
  } catch (e) { out = { result: 'error', message: e.message, ms: Date.now() - t0 }; }
  out.sent = sent;
  await audit(req, { entity: 'settings', action: 'update', summary: `Prueba RADIUS con «${username}»: ${out.result}` });
  res.json(out);
}));
router.post('/settings/test-mail', wrap(async (req, res) => {
  await sendMail({ to: req.body.to || req.user.email, subject: 'Prueba de correo', text: 'El correo saliente está configurado correctamente.' });
  res.json({ ok: true });
}));

// ---------- copias de seguridad ----------
router.get('/backups', wrap(async (req, res) => res.json({ dir: backup.BACKUP_DIR, list: backup.listBackups() })));

// ---------- alta disponibilidad: almacén de copias y réplica en otro servidor ----------
const ha = require('../ha');
router.get('/ha', wrap(async (req, res) => {
  res.json({ backup_store: await ha.backupStoreConfig(), source: await ha.sourceView(), replica: await ha.replicaView(), intervals: ha.INTERVALS });
}));
router.put('/ha/backup-store', wrap(async (req, res) => {
  const b = req.body || {};
  const before = await ha.backupStoreConfig();
  const r = await ha.saveBackupStoreConfig({ store_id: b.store_id, keep_days: b.keep_days, files: b.files });
  await audit(req, { entity: 'backup', action: 'update', summary: r.store_id ? `Almacén de copias: ${r.store_name} (${r.keep_days} días${r.files ? ', con los archivos' : ''})` : 'Sin almacén de copias',
    changes: [{ field: 'almacén de copias', from: before.store_name || '—', to: r.store_name || '—' }] });
  if (r.store_id && r.store_id !== before.store_id) ha.syncOffsite();
  res.json(r);
}));
router.post('/ha/backup-store/run', wrap(async (req, res) => {
  if (!(await ha.backupStoreConfig()).store_id) throw httpError(400, 'Elige primero un almacén de copias');
  const p = ha.syncOffsite();
  if (req.query.wait === '1') return res.json(await p);
  res.json({ started: true });
}));
router.get('/ha/backup-store/copies', wrap(async (req, res) => res.json(await ha.listOffsite())));
router.post('/ha/backup-store/copies/:name/fetch', wrap(async (req, res) => {
  const name = await ha.fetchOffsite(req.params.name);
  await audit(req, { entity: 'backup', action: 'import', summary: `Copia traída del almacén de copias: ${req.params.name}` });
  res.json({ name });
}));
router.post('/ha/source', wrap(async (req, res) => {
  const r = await ha.createSourceKey(req.user, { allow_ips: (req.body || {}).allow_ips || '' });
  await audit(req, { entity: 'backup', action: 'update', summary: 'Réplica: nueva clave de sincronización en el principal' });
  res.json({ ...r, source: await ha.sourceView() });
}));
router.put('/ha/source', wrap(async (req, res) => res.json(await ha.updateSource(req.body || {}))));
router.delete('/ha/source', wrap(async (req, res) => {
  await ha.revokeSource();
  await audit(req, { entity: 'backup', action: 'update', summary: 'Réplica: clave de sincronización anulada (ninguna réplica puede traerse los datos)' });
  res.json({ ok: true });
}));
router.put('/ha/replica', wrap(async (req, res) => {
  const b = req.body || {};
  const r = await ha.configureReplica({ url: b.url, key: b.key, interval: b.interval, enabled: b.enabled !== false });
  await audit(req, { entity: 'backup', action: 'update', summary: `Réplica: este servidor copia del principal ${r.url} cada ${r.interval} min` });
  res.json(r);
}));
router.post('/ha/replica/run', wrap(async (req, res) => {
  if (!(await ha.replicaCfg())) throw httpError(400, 'Este servidor no es réplica');
  const p = ha.syncNow({ full: req.query.full === '1' });
  if (req.query.wait === '1') return res.json(await p);
  res.json({ started: true });
}));
router.post('/ha/replica/promote', wrap(async (req, res) => {
  const r = await ha.setReplicaEnabled(false);
  await audit(req, { entity: 'backup', action: 'update', summary: 'Réplica: este servidor pasa a principal (deja de copiar del otro)' });
  res.json(r);
}));
router.post('/ha/replica/resume', wrap(async (req, res) => {
  const r = await ha.setReplicaEnabled(true);
  await audit(req, { entity: 'backup', action: 'update', summary: 'Réplica: vuelve a copiar del principal' });
  res.json(r);
}));
router.delete('/ha/replica', wrap(async (req, res) => {
  await ha.removeReplica();
  await audit(req, { entity: 'backup', action: 'update', summary: 'Réplica: configuración quitada' });
  res.json({ ok: true });
}));
router.post('/backups', wrap(async (req, res) => {
  const b = await backup.createBackup('manual');
  await audit(req, { entity: 'backup', action: 'backup', summary: `Copia de seguridad creada: ${b.name}` });
  res.status(201).json(b);
}));
router.get('/backups/:name', wrap(async (req, res) => {
  const file = backup.backupPath(req.params.name);
  await audit(req, { entity: 'backup', action: 'export', summary: `Copia de seguridad descargada: ${req.params.name}` });
  res.download(file, req.params.name);
}));
router.delete('/backups/:name', wrap(async (req, res) => {
  backup.deleteBackup(req.params.name);
  await audit(req, { entity: 'backup', action: 'delete', summary: `Copia de seguridad borrada: ${req.params.name}` });
  res.json({ ok: true });
}));
async function doRestore(req, res, file, label) {
  const r = await backup.restoreBackup(file, { force: req.query.force === '1' || (req.body && req.body.force === true) });
  await audit(req, { entity: 'backup', action: 'restore', summary: `Restaurada la copia ${label} (del ${r.created_at}). Copia previa: ${r.safety}`, changes: Object.entries(r.counts).map(([k, v]) => ({ field: k, from: '', to: `${v} filas` })) });
  res.json(r);
}
router.post('/backups/:name/restore', wrap(async (req, res) => {
  await doRestore(req, res, backup.backupPath(req.params.name), req.params.name);
}));
router.post('/backups-upload', uploadBackup.single('file'), wrap(async (req, res) => {
  if (!req.file) throw httpError(400, 'Adjunta el archivo de copia (.json.gz)');
  const name = await backup.saveUploaded(req.file.path);
  if (req.query.restore === '1') return doRestore(req, res, backup.backupPath(name), req.file.originalname);
  res.status(201).json({ name });
}));
// subida por trozos (archivos grandes: el proxy del servidor admite como mucho 25 MB por petición)
router.post('/uploads/:id/chunk', express.raw({ type: () => true, limit: '12mb' }), wrap(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw httpError(400, 'Trozo vacío');
  res.json(migrate.uploadChunk(req.params.id, Number(req.query.index) || 0, req.body));
}));
router.post('/backups-upload-file', wrap(async (req, res) => {
  const { upload, restore, name: label } = req.body || {};
  const name = await backup.saveUploaded(migrate.uploadedFile(upload));
  if (restore) return doRestore(req, res, backup.backupPath(name), String(label || name).slice(0, 100));
  res.status(201).json({ name });
}));

// ---------- llevar la aplicación a otro servidor ----------
const migrate = require('../migrate');
router.get('/migration', wrap(async (req, res) => res.json({ packages: migrate.listPackages(), code: await migrate.codeStatus(), version: require('../../package.json').version })));
router.post('/migration/export', wrap(async (req, res) => {
  const { mode, pass } = req.body || {};
  const job = migrate.exportPackage({ mode, pass });
  await audit(req, { entity: 'backup', action: 'export', summary: `Paquete de traslado: ${mode === 'full' ? 'todos los datos' : 'solo la estructura'}` });
  res.status(202).json({ job: job.id });
}));
router.get('/migration/packages/:name', wrap(async (req, res) => {
  const f = migrate.packagePath(req.params.name);
  await audit(req, { entity: 'backup', action: 'export', summary: `Paquete de traslado descargado: ${req.params.name}` });
  res.download(f, req.params.name);
}));
router.delete('/migration/packages/:name', wrap(async (req, res) => { require('fs').unlinkSync(migrate.packagePath(req.params.name)); res.json({ ok: true }); }));
router.post('/migration/code', wrap(async (req, res) => {
  const c = await migrate.createCode(req.user, (req.body || {}).hours);
  await audit(req, { entity: 'backup', action: 'export', summary: `Traslado directo preparado (código válido hasta ${c.expires_at.slice(0, 16).replace('T', ' ')} UTC)` });
  res.json(c);
}));
router.delete('/migration/code', wrap(async (req, res) => {
  await migrate.revokeCode();
  await audit(req, { entity: 'backup', action: 'update', summary: 'Traslado directo anulado' });
  res.json({ ok: true });
}));
router.post('/migration/upload-info', wrap(async (req, res) => res.json(await migrate.describeFile(migrate.uploadedFile((req.body || {}).upload)))));
router.post('/migration/import', wrap(async (req, res) => {
  const { upload, mode, pass, drop_secrets } = req.body || {};
  const file = migrate.uploadedFile(upload);
  const job = migrate.importFile(file, { mode, pass, dropSecrets: !!drop_secrets, removeAfter: true });
  await audit(req, { entity: 'backup', action: 'restore', summary: `Traslado desde un paquete: ${mode === 'full' ? 'todos los datos' : 'solo la estructura'}` });
  res.status(202).json({ job: job.id });
}));
router.post('/migration/remote-info', wrap(async (req, res) => {
  const { url, code } = req.body || {};
  res.json(await migrate.remoteInfo(url, code));
}));
router.post('/migration/pull', wrap(async (req, res) => {
  const { url, code, mode } = req.body || {};
  await migrate.remoteInfo(url, code); // comprueba antes la dirección y el código
  const job = migrate.pullFrom(url, code, mode);
  await audit(req, { entity: 'backup', action: 'restore', summary: `Traslado directo desde ${url}: ${mode === 'full' ? 'todos los datos' : 'solo la estructura'}` });
  res.status(202).json({ job: job.id });
}));

// ---------- almacén de archivos (escaneos, PDF, fotos) ----------
const NET_TYPES = ['smb', 'nfs'];
const storeRow = async (id) => {
  const s = await get('SELECT * FROM stores WHERE id = ? AND deleted_at IS NULL', Number(id));
  if (!s) throw httpError(404, 'Almacén no encontrado');
  return s;
};
const storeName = (v) => { const n = String(v || '').trim().slice(0, 100); if (!n) throw httpError(400, 'Ponle un nombre al almacén'); return n; };
router.get('/storage', wrap(async (req, res) => res.json(await storage.overview())));
// probar una configuración antes de guardarla (las carpetas de red se prueban al guardarlas: hay que montarlas)
router.post('/storage/test', wrap(async (req, res) => {
  const { type, config, id } = req.body || {};
  if (NET_TYPES.includes(type)) throw httpError(400, 'Las carpetas de red se prueban después de guardarlas (hay que montarlas en el sistema)');
  const prev = id ? JSON.parse((await storeRow(id)).config || '{}') : {};
  const d = storage.makeDriver({ type, config: storage.cleanConfig(type, config, prev) });
  try { await d.test(); } finally { await d.close(); }
  res.json({ ok: true, message: 'Conexión correcta: se puede escribir, leer y borrar' });
}));
router.post('/storage', wrap(async (req, res) => {
  const { name, type, config } = req.body || {};
  const cfg = storage.cleanConfig(type, config);
  const id = Number((await run('INSERT INTO stores (name, type, config, active) VALUES (?,?,?,0)', storeName(name), type, JSON.stringify(cfg))).lastInsertRowid);
  await audit(req, { entity: 'settings', action: 'create', summary: `Almacén de archivos añadido: ${name} (${storage.TYPE_LABEL[type]}, ${storage.describeWhere(type, cfg)})` });
  let mount = null;
  if (NET_TYPES.includes(type)) { try { mount = { ok: true, message: await storage.mountHelper('mount', await storeRow(id)) }; } catch (e) { mount = { ok: false, message: e.message }; } }
  res.status(201).json({ id, mount });
}));
router.put('/storage/:id', wrap(async (req, res) => {
  const s = await storeRow(req.params.id);
  const b = req.body || {};
  const cfg = storage.cleanConfig(s.type, b.config || {}, JSON.parse(s.config || '{}'));
  const changed = JSON.stringify(cfg) !== s.config;
  await run('UPDATE stores SET name = ?, config = ? WHERE id = ?', storeName(b.name ?? s.name), JSON.stringify(cfg), s.id);
  await storage.forget(s.id);
  await audit(req, { entity: 'settings', action: 'update', summary: `Almacén de archivos modificado: ${b.name ?? s.name} (${storage.describeWhere(s.type, cfg)})` });
  let mount = null;
  if (changed && NET_TYPES.includes(s.type)) { try { mount = { ok: true, message: await storage.mountHelper('mount', await storeRow(s.id)) }; } catch (e) { mount = { ok: false, message: e.message }; } }
  res.json({ ok: true, mount });
}));
router.post('/storage/:id/mount', wrap(async (req, res) => {
  const s = await storeRow(req.params.id);
  if (!NET_TYPES.includes(s.type)) throw httpError(400, 'Solo se montan las carpetas de red (SMB / NFS)');
  const message = await storage.mountHelper('mount', s);
  await storage.forget(s.id);
  res.json({ ok: true, message });
}));
router.post('/storage/:id/test', wrap(async (req, res) => {
  const s = await storeRow(req.params.id);
  await storage.forget(s.id);
  await (await storage.driverFor(s.id)).test();
  res.json({ ok: true, message: 'Conexión correcta: se puede escribir, leer y borrar' });
}));
router.post('/storage/:id/activate', wrap(async (req, res) => {
  const s = await storeRow(req.params.id);
  await storage.forget(s.id);
  await (await storage.driverFor(s.id)).test(); // no se activa un almacén que no funciona
  await tx(async () => { await run('UPDATE stores SET active = 0'); await run('UPDATE stores SET active = 1 WHERE id = ?', s.id); });
  await audit(req, { entity: 'settings', action: 'update', summary: `Los archivos nuevos se guardan en: ${s.name}` });
  res.json({ ok: true });
}));
router.post('/storage/:id/move', wrap(async (req, res) => {
  const s = await storeRow(req.params.id);
  storage.moveAll(s.id);
  await audit(req, { entity: 'settings', action: 'update', summary: `Pasando todos los archivos al almacén: ${s.name}` });
  res.status(202).json({ ok: true });
}));
router.post('/storage/move/cancel', wrap(async (req, res) => { storage.cancelMove(); res.json({ ok: true }); }));
router.post('/storage/offload', wrap(async (req, res) => { storage.offloadFromDb(); res.status(202).json({ ok: true }); }));
router.delete('/storage/:id', wrap(async (req, res) => {
  const s = await storeRow(req.params.id);
  if (s.active) throw httpError(400, 'Es el almacén de los archivos nuevos: activa otro antes de quitarlo');
  const n = Number((await get('SELECT COUNT(*) n FROM blobs WHERE store_id = ?', s.id)).n);
  if (n) throw httpError(400, `Aún tiene ${n} archivo(s): pásalos antes a otro almacén`);
  if (NET_TYPES.includes(s.type)) { try { await storage.mountHelper('umount', s); } catch (e) { console.error(`Desmontar ${s.name}: ${e.message}`); } }
  await run('UPDATE stores SET deleted_at = UTC_TIMESTAMP(), active = 0 WHERE id = ?', s.id);
  await storage.forget(s.id);
  await audit(req, { entity: 'settings', action: 'delete', summary: `Almacén de archivos quitado: ${s.name}` });
  res.json({ ok: true });
}));

// ---------- auditoría global ----------
/**
 * Búsqueda de auditoría: además del resumen, los cambios y el usuario, busca en los datos ACTUALES del registro
 * afectado (número de línea, matrícula, correo, Nº…), sin contraseñas, firmas ni imágenes. Ignora espacios y guiones
 * (612 34 56 78 = 612345678; 1234-ABC = 1234ABC).
 */
// Categorías de la auditoría (filtro rápido y recuento): qué tipo de acción es cada una
const AUDIT_CATS = {
  datos: ['create', 'update', 'delete', 'restore', 'purge', 'import', 'transfer', 'convert'],
  accesos: ['login', 'notice_ok', 'notice_no'],
  sensibles: ['view', 'reveal', 'share', 'share_open', 'ocr'],
  envios: ['email', 'export', 'backup', 'call', 'test'],
  seguridad: ['login_failed', 'logout_forced', 'password', 'blocked', 'unblock'],
};
async function auditQuery(qs, { noCat = false } = {}) {
  const where = ['1'], params = [];
  if (qs.q) {
    const term = String(qs.q).trim();
    const compact = term.toLowerCase().replace(/[\s.\-]/g, '');
    const like = `%${term}%`;
    const conds = ['a.summary LIKE ?', 'a.changes LIKE ?', 'a.user_name LIKE ?'];
    const cp = [like, like, like];
    // registros cuyo contenido coincide
    const fields = await all(`SELECT app_id, \`key\` FROM fields WHERE active = 1 AND type NOT IN ('password', 'signature', 'image')`);
    const byApp = {};
    for (const f of fields) if (KEY_RE.test(f.key)) (byApp[f.app_id] = byApp[f.app_id] || []).push(f.key);
    const recConds = [], recParams = [];
    if (/^\d+$/.test(term)) { recConds.push('r.number = ?'); recParams.push(Number(term)); }
    for (const [appId, keys] of Object.entries(byApp)) {
      const parts = keys.map((k) => `JSON_VALUE(r.data, '$.${k}') LIKE ?`);
      recParams.push(Number(appId), ...keys.map(() => like));
      if (compact.length >= 3) { // también sin espacios, guiones ni puntos en el dato guardado
        for (const k of keys) parts.push(`REPLACE(REPLACE(REPLACE(LOWER(JSON_VALUE(r.data, '$.${k}')), ' ', ''), '-', ''), '.', '') LIKE ?`);
        recParams.push(...keys.map(() => `%${compact}%`));
      }
      recConds.push(`(r.app_id = ? AND (${parts.join(' OR ')}))`);
    }
    if (recConds.length) {
      conds.push(`(a.entity = 'record' AND a.entity_id IN (SELECT r.id FROM records r WHERE ${recConds.join(' OR ')}))`);
      cp.push(...recParams);
    }
    where.push(`(${conds.join(' OR ')})`); params.push(...cp);
  }
  if (qs.entity) { where.push('a.entity = ?'); params.push(qs.entity); }
  if (qs.action) { where.push('a.action = ?'); params.push(qs.action); }
  if (qs.cat && !noCat) {
    if (qs.cat === 'otros') { const all = Object.values(AUDIT_CATS).flat(); where.push(`a.action NOT IN (${all.map(() => '?').join(',')})`); params.push(...all); }
    else if (AUDIT_CATS[qs.cat]) { where.push(`a.action IN (${AUDIT_CATS[qs.cat].map(() => '?').join(',')})`); params.push(...AUDIT_CATS[qs.cat]); }
  }
  if (qs.company_id) { where.push('a.company_id = ?'); params.push(Number(qs.company_id)); }
  if (qs.app_id) { where.push('a.app_id = ?'); params.push(Number(qs.app_id)); }
  if (qs.user_id) { where.push('a.user_id = ?'); params.push(Number(qs.user_id)); }
  if (qs.from) { where.push('a.ts >= ?'); params.push(qs.from); }
  if (qs.to) { where.push('a.ts <= ?'); params.push(qs.to + ' 23:59:59'); }
  return { where: where.join(' AND '), params };
}
// con el registro afectado (Nº y su campo título, p. ej. la matrícula o el número de línea)
const AUDIT_SELECT = `SELECT a.*, ap.name app_name, c.name company_name, r.number rec_number,
  JSON_VALUE(r.data, CONCAT('$.', ap.title_field)) rec_title
  FROM audit_log a LEFT JOIN apps ap ON ap.id = a.app_id LEFT JOIN companies c ON c.id = a.company_id
  LEFT JOIN records r ON a.entity = 'record' AND r.id = a.entity_id`;
router.get('/audit', wrap(async (req, res) => {
  const { where, params } = await auditQuery(req.query);
  const size = Math.min(Number(req.query.size) || 100, 500), page = Math.max(Number(req.query.page) || 1, 1);
  const total = (await get(`SELECT COUNT(*) n FROM audit_log a WHERE ${where}`, ...params)).n;
  const rows = await all(`${AUDIT_SELECT} WHERE ${where} ORDER BY a.id DESC LIMIT ? OFFSET ?`, ...params, size, (page - 1) * size);
  res.json({ total, rows: rows.map((r) => ({ ...r, changes: r.changes ? JSON.parse(r.changes) : [] })) });
}));
// Recuento por categoría con los demás filtros (para los botones de categoría)
router.get('/audit/stats', wrap(async (req, res) => {
  const { where, params } = await auditQuery(req.query, { noCat: true });
  const rows = await all(`SELECT a.action, COUNT(*) n FROM audit_log a WHERE ${where} GROUP BY a.action`, ...params);
  const out = { total: 0, otros: 0, ...Object.fromEntries(Object.keys(AUDIT_CATS).map((k) => [k, 0])) };
  for (const r of rows) {
    const n = Number(r.n); out.total += n;
    const cat = Object.keys(AUDIT_CATS).find((k) => AUDIT_CATS[k].includes(r.action));
    out[cat || 'otros'] += n;
  }
  res.json(out);
}));
router.get('/audit/export', wrap(async (req, res) => {
  const { where, params } = await auditQuery(req.query);
  const rows = await all(`${AUDIT_SELECT} WHERE ${where} ORDER BY a.id DESC LIMIT 100000`, ...params);
  const header = ['Fecha', 'Usuario', 'Empresa', 'Aplicación', 'Registro', 'Entidad', 'ID', 'Acción', 'Resumen', 'Cambios', 'IP'];
  const matrix = rows.map((r) => [r.ts, r.user_name, r.company_name || '', r.app_name || '', r.rec_number ? `Nº ${r.rec_number}${r.rec_title ? ' · ' + r.rec_title : ''}` : '', r.entity, r.entity_id, r.action, r.summary,
    (r.changes ? JSON.parse(r.changes) : []).map((c) => `${c.field}: ${c.from} → ${c.to}`).join(' | '), r.ip]);
  await sendSheet(res, 'auditoria', header, matrix, req.query.format);
}));

module.exports = router;
