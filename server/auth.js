'use strict';
const bcrypt = require('bcryptjs');
const { all, get, run, sqlDate } = require('./db');
const { token } = require('./crypto');

const COOKIE = 'erp_session';

// Duración máxima de la sesión y cierre por inactividad (Ajustes del panel del super admin), con caché de 30 s
let sessCfg = null, sessCfgAt = 0;
async function sessionConfig() {
  if (sessCfg && Date.now() - sessCfgAt < 30e3) return sessCfg;
  const rows = await all("SELECT `key`, value FROM settings WHERE `key` IN ('session_hours', 'session_idle_minutes')");
  const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  sessCfg = {
    hours: Math.min(Math.max(Number(s.session_hours) || 168, 1), 24 * 90),
    idle: Math.min(Math.max(Number(s.session_idle_minutes) || 0, 0), 24 * 60),
  };
  sessCfgAt = Date.now();
  return sessCfg;
}
const resetSessionConfig = () => { sessCfg = null; };

const PERMS = [
  'view', 'create', 'edit', 'delete', 'view_trash', 'restore', 'purge',
  'import', 'export', 'email', 'view_passwords', 'share_passwords', 'view_history', 'scan',
];

function parseCookies(header = '') {
  const out = {};
  header.split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

async function createSession(res, userId, req) {
  const t = token();
  const { hours } = await sessionConfig();
  const exp = sqlDate(Date.now() + hours * 3600e3);
  // extensión telefónica elegida al entrar (para llamar con la centralita)
  const ext = req && req.body && /^[A-Za-z0-9_-]{1,20}$/.test(String(req.body.extension || '').trim()) ? String(req.body.extension).trim() : null;
  await run(`INSERT INTO sessions (token, user_id, expires_at, created_at, last_seen, ip, user_agent, extension) VALUES (?,?,?,UTC_TIMESTAMP(),UTC_TIMESTAMP(),?,?,?)`,
    t, userId, exp, req ? req.ip : null, req ? String(req.headers['user-agent'] || '').slice(0, 300) : null, ext);
  res.setHeader('Set-Cookie', `${COOKIE}=${t}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${hours * 3600}${process.env.COOKIE_SECURE === '1' || (req && req.secure) ? '; Secure' : ''}`); // por https (también tras Nginx con TRUST_PROXY), siempre Secure
}
async function destroySession(req, res) {
  const t = parseCookies(req.headers.cookie)[COOKIE];
  if (t) await run('DELETE FROM sessions WHERE token = ?', t);
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; Path=/; Max-Age=0`);
}

/** Middleware: carga req.user y req.companyId (empresa activa) si hay sesión. */
async function loadUser(req, _res, next) {
  try {
    // peticiones internas del propio servidor (p. ej. el buzón de correo), solo por su puerto interno: ver internal.js
    const internalId = require('./internal').userOf(req);
    if (internalId) {
      const user = await get('SELECT * FROM users WHERE id = ? AND active = 1 AND deleted_at IS NULL', internalId);
      if (user) {
        req.user = user; req.internal = true;
        req.user.is_superadmin = !!user.is_superadmin;
        req.companies = await userCompanies(req.user);
        const wanted = Number(req.headers['x-company-id']) || null;
        req.companyId = req.companies.some((c) => c.id === wanted) ? wanted : (req.companies[0] ? req.companies[0].id : null);
        return next();
      }
    }
    // integraciones: clave de API en «Authorization: Bearer erpk_…» (actúa como el usuario de la clave)
    const byKey = await require('./apikeys').authenticate(req);
    if (byKey) {
      req.user = byKey.user; req.apiKey = byKey.apiKey;
      req.user.is_superadmin = !!byKey.user.is_superadmin;
      req.companies = await userCompanies(req.user);
      const wanted = Number(req.headers['x-company-id']) || null;
      req.companyId = req.companies.some((c) => c.id === wanted) ? wanted : (req.companies[0] ? req.companies[0].id : null);
      return next();
    }
    const t = parseCookies(req.headers.cookie)[COOKIE];
    if (t) {
      let row = await get(
        `SELECT u.*, s.id session_id, s.token session_token, s.extension session_extension, TIMESTAMPDIFF(SECOND, COALESCE(s.last_seen, s.created_at, UTC_TIMESTAMP()), UTC_TIMESTAMP()) session_idle_s
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token = ? AND s.expires_at > UTC_TIMESTAMP() AND u.active = 1 AND u.deleted_at IS NULL`, t);
      if (row) {
        const { idle } = await sessionConfig();
        // las consultas automáticas de la página (avisos, chat, panel del sistema…) llevan «X-Background» y no
        // cuentan como actividad: si no, con la pestaña abierta nunca se cerraría por inactividad
        const background = req.headers['x-background'] === '1' || req.path === '/api/live';
        if (idle && row.session_idle_s > idle * 60) { // cierre por inactividad
          await run('DELETE FROM sessions WHERE token = ?', t);
          require('./live').kickSessions(row.session_id, 'idle');
          req.sessionEnded = 'idle';
          row = null;
        } else if (!background && row.session_idle_s >= 60) { // última actividad (como mucho una escritura por minuto)
          await run('UPDATE sessions SET last_seen = UTC_TIMESTAMP(), ip = ? WHERE token = ?', req.ip, t);
        }
      }
      if (row) {
        delete row.session_idle_s;
        req.user = row;
        req.user.is_superadmin = !!row.is_superadmin;
        const companies = await userCompanies(row);
        req.companies = companies;
        const wanted = Number(req.headers['x-company-id']) || null;
        req.companyId = companies.some((c) => c.id === wanted) ? wanted : (companies[0] ? companies[0].id : null);
      }
    }
  } catch (e) { return next(e); }
  next();
}

const ENDED = { idle: 'Tu sesión se ha cerrado por inactividad. Vuelve a entrar.' };
function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: ENDED[req.sessionEnded] || 'No autenticado', reason: req.sessionEnded || 'expired' });
  next();
}
function requireSuper(req, res, next) {
  if (!req.user) return res.status(401).json({ error: ENDED[req.sessionEnded] || 'No autenticado', reason: req.sessionEnded || 'expired' });
  if (!req.user.is_superadmin) return res.status(403).json({ error: 'Solo super administrador' });
  next();
}

async function userCompanies(user) {
  if (user.is_superadmin) {
    return all('SELECT id, name, cif, address, phone, email, (logo IS NOT NULL) has_logo FROM companies WHERE deleted_at IS NULL AND active = 1 ORDER BY name');
  }
  return all(
    `SELECT DISTINCT c.id, c.name, c.cif, c.address, c.phone, c.email, (c.logo IS NOT NULL) has_logo FROM user_assignments a JOIN companies c ON c.id = a.company_id
     WHERE a.user_id = ? AND c.deleted_at IS NULL AND c.active = 1 ORDER BY c.name`, user.id
  );
}

/**
 * Concesiones de un usuario para una app dentro de una empresa.
 * Devuelve { perm: [{center: id|null, own: bool, house?: nombre, houseKey?: campo}] } — null center = todos los centros.
 * Una asignación con casa (p. ej. «Casa Norte» del centro Santander) solo da acceso a los registros de esa casa: los que
 * tienen esa casa en su campo «Casa» (o los de un subapartado cuyo registro padre la tiene).
 */
async function grantsFor(user, companyId, appId) {
  const grants = Object.fromEntries(PERMS.map((p) => [p, []]));
  if (user.is_superadmin) {
    PERMS.forEach((p) => grants[p].push({ center: null, own: false }));
    return grants;
  }
  const rows = await all(
    `SELECT a.center_id, a.house_id, h.name house_name, h.center_id house_center, rp.* FROM user_assignments a
     JOIN roles r ON r.id = a.role_id AND r.deleted_at IS NULL
     JOIN role_permissions rp ON rp.role_id = a.role_id AND rp.app_id = ?
     LEFT JOIN houses h ON h.id = a.house_id
     WHERE a.user_id = ? AND a.company_id = ?`, appId, user.id, companyId
  );
  const houseKey = rows.some((r) => r.house_id) ? await houseFieldKey(appId) : null;
  for (const r of rows) {
    if (r.house_id && !r.house_name) continue; // casa borrada: esa asignación ya no da acceso
    const scoped = r.house_id && houseKey ? { center: r.house_center, house: r.house_name, houseKey } : { center: r.center_id };
    if (r.house_id && !houseKey) scoped.center = r.house_center; // app sin campo «Casa»: vale para todo su centro
    for (const p of PERMS) {
      if (r['can_' + p]) grants[p].push({ ...scoped, own: !!r.only_own && !['view_passwords', 'share_passwords'].includes(p) });
    }
  }
  return grants;
}
/** Campo «Casa» (lista maestra casa) de la app o, si es un subapartado, de su app padre. */
async function houseFieldKey(appId) {
  for (let id = appId, i = 0; id && i < 3; i++) {
    // solo la casa del propio registro (la que depende de su centro); en un pre-ingreso la casa aún no está decidida
    const f = await get(`SELECT \`key\` FROM fields WHERE app_id = ? AND active = 1 AND type = 'lookup' AND JSON_VALUE(options, '$.list') = 'casa'
      AND COALESCE(JSON_VALUE(options, '$.depends_on'), '_center') = '_center' ORDER BY sort, id LIMIT 1`, id);
    if (f) return { key: f.key, own: id === appId };
    const a = await get('SELECT parent_app_id FROM apps WHERE id = ?', id);
    id = a && a.parent_app_id;
  }
  return null;
}

/**
 * App cuyos permisos se aplican: un subapartado usa los de su app padre, salvo que tenga permisos propios
 * (p. ej. Curso clínico dentro de Fichas, que solo ve el personal sanitario).
 */
const permAppId = (app) => (app.parent_app_id && !app.own_perms ? app.parent_app_id : app.id);
/** Casa de un registro: la suya o la de su registro padre. undefined = no se sabe (p. ej. solo se comprueba un centro). */
function houseOf(rec, hk) {
  const parse = (d) => { if (d && typeof d === 'object') return d; try { return JSON.parse(d || '{}') || {}; } catch { return {}; } };
  if (rec.parent_id) return rec.parent_data != null ? String(parse(rec.parent_data)[hk.key] ?? '') : undefined; // línea de un subapartado
  return rec.data !== undefined ? String(parse(rec.data)[hk.key] ?? '') : undefined;
}
/** ¿Tiene permiso `perm` sobre el registro (o sobre un centro, si se pasa un objeto parcial)? */
function can(grants, perm, user, rec = {}) {
  return (grants[perm] || []).some((g) =>
    (g.center === null || g.center === rec.center_id) &&
    (!g.own || rec.created_by === undefined || rec.created_by === user.id) &&
    (!g.house || (() => { const h = houseOf(rec, g.houseKey); return h === undefined || h.toLowerCase() === g.house.toLowerCase(); })()));
}
/** Resumen booleano (al menos en algún centro) para la UI. */
function summary(grants) {
  return Object.fromEntries(PERMS.map((p) => [p, grants[p].length > 0]));
}
/** Casas a las que se limita una concesión en un centro (null = a ninguna: todo el centro). Para los formularios. */
function housesFor(grants, perm, centerId) {
  const list = (grants[perm] || []).filter((g) => g.center === null || g.center === Number(centerId));
  if (!list.length || list.some((g) => !g.house)) return null;
  return [...new Set(list.map((g) => g.house))];
}
/** Fragmento SQL para filtrar registros visibles según una concesión. */
function sqlFilter(grants, perm, user, alias = 'r') {
  const list = grants[perm] || [];
  if (!list.length) return { sql: '0', params: [] };
  const parts = [], params = [];
  for (const g of list) {
    const c = [];
    if (g.center !== null) { c.push(`${alias}.center_id = ?`); params.push(g.center); }
    if (g.own) { c.push(`${alias}.created_by = ?`); params.push(user.id); }
    if (g.house) {
      const k = g.houseKey.key;
      const own = `LOWER(COALESCE(JSON_VALUE(${alias}.data, '$.${k}'), ''))`;
      const par = `LOWER(COALESCE((SELECT JSON_VALUE(hp.data, '$.${k}') FROM records hp WHERE hp.id = ${alias}.parent_id), ''))`;
      c.push(`(CASE WHEN ${alias}.parent_id IS NULL THEN ${own} ELSE ${par} END) = LOWER(?)`); params.push(g.house);
    }
    if (!c.length) return { sql: '1', params: [] };
    parts.push('(' + c.join(' AND ') + ')');
  }
  return { sql: '(' + parts.join(' OR ') + ')', params };
}

const hash = (p) => bcrypt.hashSync(p, 10);
const verify = (p, h) => !!h && bcrypt.compareSync(p, h);

/**
 * Cada minuto: cierra las sesiones sin actividad más allá del límite de Ajustes y avisa a sus pestañas abiertas,
 * que vuelven a la pantalla de acceso aunque la persona no toque nada.
 */
let idleTimer = null;
function startIdleSweeper() {
  clearInterval(idleTimer);
  idleTimer = setInterval(async () => {
    try {
      const { idle } = await sessionConfig();
      if (!idle) return;
      const old = await all('SELECT id FROM sessions WHERE COALESCE(last_seen, created_at) < UTC_TIMESTAMP() - INTERVAL ? MINUTE', idle);
      if (!old.length) return;
      await run(`DELETE FROM sessions WHERE id IN (${old.map(() => '?').join(',')})`, ...old.map((x) => x.id));
      require('./live').kickSessions(old.map((x) => x.id), 'idle');
    } catch { /* se reintenta en el siguiente minuto */ }
  }, 60e3);
  idleTimer.unref();
}

module.exports = {
  startIdleSweeper, PERMS, loadUser, requireAuth, requireSuper, createSession, destroySession, sessionConfig, resetSessionConfig, COOKIE, parseCookies,
  grantsFor, can, summary, sqlFilter, permAppId, userCompanies, hash, verify, housesFor,
};
