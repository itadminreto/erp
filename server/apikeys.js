'use strict';
// Acceso por API con clave: para integraciones (otro programa, un script, Power Automate…) que leen o escriben
// registros sin iniciar sesión. El super admin crea la clave para un usuario y la integración actúa como ese
// usuario, con sus permisos (empresas, centros y aplicaciones). Se envía en la cabecera
//   Authorization: Bearer erpk_<id>_<secreto>
// La clave solo se muestra al crearla (se guarda su huella), puede caducar, limitarse a unas IP y revocarse.
// Las peticiones con clave no necesitan la cabecera X-Requested-With (no hay cookie que robar).
// Una clave no sirve para gestionar claves, ni para la cuenta del usuario (contraseña, doble factor).
const crypto = require('crypto');
const { all, get, run } = require('./db');

const RE = /^erpk_([A-Za-z0-9]{8})_([A-Za-z0-9_-]{32,64})$/;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const httpError = (status, msg) => Object.assign(new Error(msg), { status });
/** Rutas que una clave no puede usar. */
const FORBIDDEN = /^\/api\/(admin\/api-keys|me\/(totp|password)|login|logout|live)(\/|$)/;

const parseIps = (v) => String(v || '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 50);
const ipOf = (req) => String(req.ip || '').replace(/^::ffff:/, '');

async function create({ userId, name, expiresDays = 0, ips = '' }, by) {
  const u = await get('SELECT id, name FROM users WHERE id = ? AND deleted_at IS NULL', Number(userId) || 0);
  if (!u) throw httpError(400, 'Elige el usuario con el que actuará la clave');
  const nm = String(name || '').trim().slice(0, 100);
  if (!nm) throw httpError(400, 'Pon un nombre a la clave (para qué es, p. ej. «Integración contabilidad»)');
  const list = parseIps(ips);
  for (const ip of list) if (!/^[0-9a-fA-F:.]{3,45}$/.test(ip)) throw httpError(400, `IP no válida: ${ip}`);
  const days = Math.max(0, Math.min(3650, Number(expiresDays) || 0));
  const id = crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x').slice(0, 8);
  const secret = crypto.randomBytes(30).toString('base64url');
  const key = `erpk_${id}_${secret}`;
  await run(`INSERT INTO api_keys (key_id, name, user_id, hash, allow_ips, expires_at, created_by, created_at)
    VALUES (?,?,?,?,?,${days ? 'UTC_TIMESTAMP() + INTERVAL ? DAY' : 'NULL'},?,UTC_TIMESTAMP())`,
  ...[id, nm, u.id, sha(key), list.join(', ') || null, ...(days ? [days] : []), by.id]);
  return { key, key_id: id, user: u.name };
}

const list = () => all(`SELECT k.id, k.key_id, k.name, k.user_id, u.name user_name, u.email user_email, k.allow_ips, k.expires_at, k.created_at,
    k.last_used_at, k.last_ip, k.uses, k.revoked_at, c.name created_by_name,
    (k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > UTC_TIMESTAMP())) active
  FROM api_keys k LEFT JOIN users u ON u.id = k.user_id LEFT JOIN users c ON c.id = k.created_by ORDER BY k.revoked_at IS NULL DESC, k.id DESC`)
  .then((rows) => rows.map((r) => ({ ...r, active: !!Number(r.active), uses: Number(r.uses || 0) })));

async function revoke(id) {
  const r = await run('UPDATE api_keys SET revoked_at = UTC_TIMESTAMP() WHERE id = ? AND revoked_at IS NULL', Number(id) || 0);
  if (!r.changes) throw httpError(404, 'Clave no encontrada o ya revocada');
}

/**
 * Si la petición trae una clave de API, devuelve el usuario (como loadUser) o lanza 401/403.
 * null si no trae clave (sigue el acceso normal por cookie).
 */
async function authenticate(req) {
  const h = String(req.headers.authorization || '');
  if (!/^Bearer\s+erpk_/i.test(h)) return null;
  const key = h.replace(/^Bearer\s+/i, '').trim();
  const security = require('./security');
  const ip = security.ipOf(req);
  if (await security.blocked(ip, 0)) throw httpError(429, 'Demasiados intentos fallidos desde esta IP: espera un rato');
  const m = key.match(RE);
  const row = m ? await get(`SELECT k.*, (k.expires_at IS NOT NULL AND k.expires_at <= UTC_TIMESTAMP()) expired FROM api_keys k WHERE k.key_id = ?`, m[1]) : null;
  const okHash = row && crypto.timingSafeEqual(Buffer.from(sha(key)), Buffer.from(row.hash));
  if (!okHash || row.revoked_at || Number(row.expired)) {
    await security.failure(ip, null, 'clave de API');
    throw httpError(401, !okHash ? 'Clave de API no válida' : row.revoked_at ? 'La clave de API está revocada' : 'La clave de API ha caducado');
  }
  const ips = parseIps(row.allow_ips);
  if (ips.length && !ips.includes(ipOf(req))) throw httpError(403, 'Esta clave de API no se puede usar desde esta IP');
  const user = await get('SELECT * FROM users WHERE id = ? AND active = 1 AND deleted_at IS NULL', row.user_id);
  if (!user) throw httpError(403, 'El usuario de esta clave de API está desactivado');
  run('UPDATE api_keys SET uses = uses + 1, last_ip = ?, last_used_at = UTC_TIMESTAMP() WHERE id = ?', ip, row.id).catch(() => {});
  return { user, apiKey: { id: row.id, key_id: row.key_id, name: row.name } };
}

module.exports = { create, list, revoke, authenticate, FORBIDDEN, RE };
