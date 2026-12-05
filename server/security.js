'use strict';
// Seguridad del acceso: bloqueos por intentos fallidos de usuario (cualquier IP) y de IP (cualquier usuario).
// Se guardan en la base de datos (sobreviven a reinicios), se ven en «Seguridad» y se pueden desbloquear:
// el super admin, todos; el administrador de centro (rol con esa casilla), los usuarios de sus centros.
const { all, get, run } = require('./db');

const RULES = {
  user: { max: 8, windowMin: 15, blockMin: 30 }, // 8 fallos en 15 min → usuario bloqueado 30 min
  ip: { max: 20, windowMin: 15, blockMin: 60 }, // 20 fallos en 15 min desde una IP → IP bloqueada 1 h
};
const ipOf = (req) => String(req.ip || '').replace(/^::ffff:/, '').slice(0, 64);

/** ¿Está bloqueado el usuario o la IP? Devuelve { kind, until } o null. */
async function blocked(ip, userId) {
  const rows = await all(`SELECT kind, blocked_until FROM security_blocks WHERE blocked_until > UTC_TIMESTAMP()
    AND ((kind = 'ip' AND target = ?) OR (kind = 'user' AND target = ?))`, ip, String(userId || 0));
  if (!rows.length) return null;
  const r = rows.find((x) => x.kind === 'user') || rows[0];
  return { kind: r.kind, until: r.blocked_until };
}

/** Un intento fallido: suma al usuario (si existe) y a la IP; si llega al máximo, queda bloqueado. Devuelve lo bloqueado ahora. */
async function failure(ip, user, ident) {
  const now = [];
  for (const [kind, target] of [['ip', ip], ...(user ? [['user', String(user.id)]] : [])]) {
    const R = RULES[kind];
    await run(`INSERT INTO security_blocks (kind, target, user_id, failures, window_start, last_at, last_ip, last_ident)
      VALUES (?,?,?,1,UTC_TIMESTAMP(),UTC_TIMESTAMP(),?,?)
      ON DUPLICATE KEY UPDATE
        failures = IF(window_start < UTC_TIMESTAMP() - INTERVAL ${R.windowMin} MINUTE, 1, failures + 1),
        window_start = IF(window_start < UTC_TIMESTAMP() - INTERVAL ${R.windowMin} MINUTE, UTC_TIMESTAMP(), window_start),
        last_at = UTC_TIMESTAMP(), last_ip = VALUES(last_ip), last_ident = VALUES(last_ident), user_id = VALUES(user_id)`,
    kind, target, user ? user.id : null, ip, String(ident || '').slice(0, 200));
    const r = await get('SELECT * FROM security_blocks WHERE kind = ? AND target = ?', kind, target);
    if (r.failures >= R.max && !(r.blocked_until && new Date(r.blocked_until) > new Date())) {
      await run(`UPDATE security_blocks SET blocked_until = UTC_TIMESTAMP() + INTERVAL ${R.blockMin} MINUTE, blocked_at = UTC_TIMESTAMP() WHERE id = ?`, r.id);
      now.push({ kind, target, minutes: R.blockMin });
    }
  }
  return now;
}

/** Acceso correcto: se borran los fallos del usuario y de la IP (si no están bloqueados). */
async function success(ip, userId) {
  await run(`DELETE FROM security_blocks WHERE (blocked_until IS NULL OR blocked_until <= UTC_TIMESTAMP())
    AND ((kind = 'ip' AND target = ?) OR (kind = 'user' AND target = ?))`, ip, String(userId));
}

/**
 * Ámbito de administración de centro: lista de { company_id, center_id } (center_id null = toda la empresa) de las
 * asignaciones del usuario con un rol de «administrador de centro». [] si no lo es.
 */
async function centerAdminScope(user) {
  if (!user || user.is_superadmin) return [];
  return all(`SELECT DISTINCT a.company_id, a.center_id FROM user_assignments a JOIN roles r ON r.id = a.role_id AND r.deleted_at IS NULL AND r.is_center_admin = 1
    WHERE a.user_id = ?`, user.id);
}
/** SQL para «el usuario u pertenece al ámbito» (tiene alguna asignación en esos centros / empresas). */
function scopeSql(scope, alias = 'u') {
  if (!scope.length) return { sql: '0', params: [] };
  const parts = [], params = [];
  for (const s of scope) {
    if (s.center_id === null) { parts.push('(x.company_id = ?)'); params.push(s.company_id); }
    else { parts.push('(x.company_id = ? AND x.center_id = ?)'); params.push(s.company_id, s.center_id); }
  }
  return { sql: `EXISTS (SELECT 1 FROM user_assignments x WHERE x.user_id = ${alias}.id AND (${parts.join(' OR ')}))`, params };
}

/** Bloqueos y fallos recientes que puede ver este usuario. */
async function list(user) {
  const rows = await all(`SELECT b.*, u.name user_name, u.email user_email, u.is_superadmin target_super,
      (b.blocked_until > UTC_TIMESTAMP()) is_blocked
    FROM security_blocks b LEFT JOIN users u ON u.id = b.user_id
    WHERE b.blocked_until > UTC_TIMESTAMP() OR b.last_at > UTC_TIMESTAMP() - INTERVAL 1 DAY
    ORDER BY is_blocked DESC, b.last_at DESC LIMIT 500`);
  let visible = rows;
  if (!user.is_superadmin) {
    const scope = await centerAdminScope(user);
    const sc = scopeSql(scope);
    const mine = new Set((await all(`SELECT u.id FROM users u WHERE ${sc.sql}`, ...sc.params)).map((r) => r.id));
    visible = rows.filter((r) => r.kind === 'user' && mine.has(r.user_id) && !r.target_super);
  }
  return visible.map((r) => ({ id: r.id, kind: r.kind, target: r.kind === 'ip' ? r.target : null, user_id: r.user_id, user_name: r.user_name, user_email: r.user_email,
    failures: r.failures, blocked: !!r.is_blocked, blocked_until: r.blocked_until, blocked_at: r.blocked_at, last_at: r.last_at, last_ip: r.last_ip, last_ident: r.last_ident }));
}

/** Desbloquear (y poner a cero los fallos). Comprueba que este usuario puede. Devuelve la fila desbloqueada. */
async function unblock(user, id) {
  const r = await get('SELECT b.*, u.is_superadmin target_super, u.name user_name FROM security_blocks b LEFT JOIN users u ON u.id = b.user_id WHERE b.id = ?', Number(id) || 0);
  if (!r) return null;
  if (!user.is_superadmin) {
    if (r.kind !== 'user' || r.target_super) return false;
    const sc = scopeSql(await centerAdminScope(user));
    if (!(await get(`SELECT u.id FROM users u WHERE u.id = ? AND ${sc.sql}`, r.user_id, ...sc.params))) return false;
  }
  await run('DELETE FROM security_blocks WHERE id = ?', r.id);
  return r;
}

module.exports = { RULES, ipOf, blocked, failure, success, centerAdminScope, scopeSql, list, unblock };
