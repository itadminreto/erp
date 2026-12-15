'use strict';
// Estado del sistema para el panel del super admin: servidor, disco, base de datos, sesiones, actividad y copias.
const os = require('os');
const fs = require('fs');
const path = require('path');
const { all, get, DATA_DIR, DB_NAME } = require('./db');

const pkg = (() => { try { return require('../package.json'); } catch { return {}; } })();

/** Memoria del servidor: en Linux «disponible» (MemAvailable) es lo realista; si no, la libre. */
function memory() {
  const total = os.totalmem();
  let available = os.freemem();
  try {
    const m = fs.readFileSync('/proc/meminfo', 'utf8').match(/^MemAvailable:\s+(\d+) kB/m);
    if (m) available = Number(m[1]) * 1024;
  } catch { /* no es Linux */ }
  const p = process.memoryUsage();
  return { total, available, used: total - available, process_rss: p.rss, process_heap: p.heapUsed };
}

function disk(dir) {
  try {
    const s = fs.statfsSync(dir);
    const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
    return { path: dir, total, free, used: total - free };
  } catch (e) { return { path: dir, error: e.message }; }
}

function dirSize(dir) {
  let n = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) n += dirSize(p); else if (e.isFile()) n += fs.statSync(p).size;
    }
  } catch { /* no existe */ }
  return n;
}

async function database() {
  const tables = await all(`SELECT table_name name, table_rows \`rows\`, data_length + index_length size, data_free free
    FROM information_schema.tables WHERE table_schema = ? ORDER BY size DESC`, DB_NAME);
  const v = await get('SELECT VERSION() v');
  const st = Object.fromEntries((await all("SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime', 'Threads_connected', 'Max_used_connections', 'Questions', 'Slow_queries')"))
    .map((r) => [r.Variable_name, Number(r.Value)]));
  const maxConn = await get("SHOW VARIABLES LIKE 'max_connections'");
  const cfg = await get('SELECT @@innodb_buffer_pool_size pool, @@max_allowed_packet packet');
  const tuned = require('fs').existsSync('/etc/mysql/mariadb.conf.d/90-erp.cnf') || require('fs').existsSync('/etc/my.cnf.d/90-erp.cnf');
  const counts = await get(`SELECT (SELECT COUNT(*) FROM records WHERE deleted_at IS NULL) records, (SELECT COUNT(*) FROM records WHERE deleted_at IS NOT NULL) trash,
    (SELECT COUNT(*) FROM audit_log) audit, (SELECT COUNT(*) FROM record_files) files, (SELECT COALESCE(SUM(size), 0) FROM record_files) files_size,
    (SELECT COUNT(*) FROM users WHERE deleted_at IS NULL AND active = 1) users, (SELECT COUNT(*) FROM companies WHERE deleted_at IS NULL) companies`);
  return {
    name: DB_NAME, version: v.v, size: tables.reduce((a, t) => a + Number(t.size || 0), 0),
    tables: tables.map((t) => ({ name: t.name, rows: Number(t.rows || 0), size: Number(t.size || 0) })),
    uptime: st.Uptime || 0, connections: st.Threads_connected || 0, max_used: st.Max_used_connections || 0,
    max_connections: maxConn ? Number(maxConn.Value) : null,
    // memoria de MariaDB para datos e índices: con la de serie (128 MB) va lento en cuanto crecen los datos
    pool: Number(cfg.pool), packet: Number(cfg.packet), ram: require('os').totalmem(), tuned, queries: st.Questions || 0, slow_queries: st.Slow_queries || 0,
    counts: Object.fromEntries(Object.entries(counts).map(([k, x]) => [k, Number(x)])),
  };
}

/** Sesiones abiertas; «en línea» = actividad en los últimos 5 minutos. */
async function sessions() {
  return (await all(`SELECT s.id, s.user_id, u.name, u.email, u.is_superadmin, s.ip, s.user_agent, s.created_at, s.last_seen, s.expires_at,
      TIMESTAMPDIFF(SECOND, COALESCE(s.last_seen, s.created_at), UTC_TIMESTAMP()) idle_s
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.expires_at > UTC_TIMESTAMP()
    ORDER BY COALESCE(s.last_seen, s.created_at) DESC LIMIT 500`)).map((r) => ({ ...r, idle_s: r.idle_s === null ? null : Number(r.idle_s), online: r.idle_s !== null && Number(r.idle_s) < 300 }));
}

async function activity() {
  const rows = await all(`SELECT action, COUNT(*) n FROM audit_log WHERE ts > UTC_TIMESTAMP() - INTERVAL 1 DAY GROUP BY action`);
  const byApp = await all(`SELECT ap.name, COUNT(*) n FROM audit_log a JOIN apps ap ON ap.id = a.app_id
    WHERE a.ts > UTC_TIMESTAMP() - INTERVAL 1 DAY AND a.action IN ('create', 'update', 'delete') GROUP BY ap.name ORDER BY n DESC LIMIT 6`);
  const failed = await all(`SELECT summary, ip, ts FROM audit_log WHERE action = 'login_failed' AND ts > UTC_TIMESTAMP() - INTERVAL 1 DAY ORDER BY id DESC LIMIT 5`);
  return { actions: Object.fromEntries(rows.map((r) => [r.action, Number(r.n)])), by_app: byApp.map((r) => ({ name: r.name, n: Number(r.n) })), failed };
}

/**
 * Resumen de salud: una lista de comprobaciones con su estado (ok, warn = conviene mirarlo, bad = hay que actuar,
 * info) y qué hacer. Es lo primero que ve el super admin en Sistema.
 */
async function health({ server, disk: dk, database: db, backups }) {
  const out = [];
  const add = (level, title, detail = '') => out.push({ level, title, detail });
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const fmtGB = (n) => `${(n / 1024 ** 3).toFixed(1)} GB`;
  const hoursAgo = (d) => (d ? (Date.now() - new Date(d).getTime()) / 3600e3 : Infinity);
  // disco
  if (dk.data && dk.data.total) {
    const freeP = pct(dk.data.free, dk.data.total);
    add(freeP < 5 ? 'bad' : freeP < 12 ? 'warn' : 'ok', `Disco de datos: ${freeP} % libre`, `${fmtGB(dk.data.free)} libres de ${fmtGB(dk.data.total)}${freeP < 12 ? '. Borra copias antiguas o amplía el disco: sin espacio no se puede guardar.' : ''}`);
  }
  const mem = server.memory;
  const memP = pct(mem.available, mem.total);
  add(memP < 8 ? 'bad' : memP < 15 ? 'warn' : 'ok', `Memoria: ${memP} % disponible`, `${fmtGB(mem.available)} de ${fmtGB(mem.total)}`);
  // copias
  const lastH = backups.last ? hoursAgo(backups.last.created_at) : Infinity;
  if (!backups.count) add('bad', 'No hay ninguna copia de seguridad', 'Haz una ahora en Ajustes → Copias de seguridad.');
  else add(lastH > 50 ? 'bad' : lastH > 30 ? 'warn' : 'ok', `Última copia de seguridad: hace ${lastH < 1 ? 'menos de 1 hora' : lastH < 48 ? `${Math.round(lastH)} h` : `${Math.round(lastH / 24)} días`}`,
    backups.auto ? '' : 'Las copias automáticas están desactivadas.');
  try {
    const ha = require('./ha');
    const off = await ha.backupStoreConfig();
    if (!off.store_id) add('info', 'Sin almacén de copias separado', 'Las copias solo están en este servidor. Configura un almacén (NAS, SFTP, S3…) en Ajustes → Alta disponibilidad.');
    else if (off.state && off.state.ok === false) add('bad', 'El almacén de copias falló en la última copia', off.state.error || '');
    else if (off.state && hoursAgo(off.state.finished_at) > 50) add('warn', 'El almacén de copias no se actualiza desde hace días', `Última vez: ${off.state.finished_at}`);
    else add('ok', `Copias también en «${off.store_name}»`, off.state && off.state.finished_at ? `Última: ${off.state.finished_at}` : '');
    const rep = await ha.replicaView();
    if (rep.configured && rep.promoted_at) add('warn', 'Este servidor es una réplica que ha pasado a principal', 'Recuerda volver a dejarla como réplica cuando el principal funcione.');
    else if (rep.configured && rep.enabled) {
      const lag = hoursAgo(rep.last_ok_at) * 60;
      const iv = Number(rep.interval) || 60;
      add(lag > iv * 3 ? 'bad' : lag > iv * 1.5 ? 'warn' : 'ok', `Réplica: última sincronización ${rep.last_ok_at ? `hace ${Math.round(lag)} min` : 'nunca'}`, rep.last && rep.last.error ? rep.last.error : '');
    }
  } catch (e) { add('warn', 'No se ha podido comprobar la alta disponibilidad', e.message); }
  // errores del servidor
  const errlog = require('./errlog');
  const errs = errlog.count24h('error');
  add(errs > 20 ? 'bad' : errs ? 'warn' : 'ok', errs ? `${errs} error(es) del servidor en 24 h` : 'Sin errores del servidor en 24 h', errs ? 'Míralos en «Errores del servidor», más abajo.' : '');
  // base de datos
  if (!db.tuned && db.pool <= 160 * 1024 * 1024 && db.ram >= 3 * 1024 ** 3) add('warn', 'MariaDB usa la memoria de serie (128 MB)', 'Con muchos datos irá lento. Ejecuta «sudo bash deploy/mariadb-ajustes.sh».');
  const pend = await get('SELECT COUNT(*) n FROM records WHERE search_text IS NULL AND deleted_at IS NULL');
  if (Number(pend.n)) add('info', `Preparando la búsqueda rápida: ${Number(pend.n)} registro(s) pendientes`, 'Se hace solo, en segundo plano.');
  // bloqueos de seguridad activos
  const blk = await get('SELECT COUNT(*) n FROM security_blocks WHERE blocked_until > UTC_TIMESTAMP()');
  if (Number(blk.n)) add('warn', `${Number(blk.n)} bloqueo(s) de seguridad activos`, 'Usuarios o IP con demasiados intentos fallidos (menú Seguridad).');
  // correo y dirección pública (avisos por correo, enlaces)
  const S = Object.fromEntries((await all("SELECT `key`, value FROM settings WHERE `key` IN ('smtp_host', 'public_url', 'audit_keep_months')")).map((r) => [r.key, r.value]));
  if (!S.smtp_host && !process.env.SMTP_HOST) {
    const own = (await all("SELECT name, smtp FROM companies WHERE deleted_at IS NULL AND active = 1")).filter((c) => { try { return !!JSON.parse(c.smtp || '{}').host; } catch { return false; } });
    if (!own.length) add('info', 'Correo de envío sin configurar', 'Sin él no se envían avisos ni documentos por correo (Empresas → Correo de envío, o Ajustes → Correo por defecto).');
  }
  if (!S.public_url && !process.env.PUBLIC_URL) add('info', 'Falta la URL pública', 'Los enlaces de los correos no llevan dirección (Ajustes → General).');
  const auditRows = Number(db.counts.audit || 0);
  if (auditRows > 2e6 && !Number(S.audit_keep_months)) add('info', `La auditoría tiene ${auditRows.toLocaleString('es-ES')} registros`, 'Puedes archivar los antiguos (Ajustes → Auditoría: guardar N meses).');
  // lector de documentos con la cámara (opcional)
  if (await require('./ocr').availableNow()) add('ok', 'Lector de documentos (cámara) en marcha', 'DNI, NIE, pasaportes y facturas se leen en este servidor; las fotos de documentos de identidad no se guardan.');
  else add('info', 'Lector de documentos (cámara) no instalado', 'Opcional. Para leer DNI, NIE, pasaportes y facturas con la cámara: «sudo bash deploy/ocr-instalar.sh».');
  const live = require('./live').stats();
  add('info', `${live.users} usuario(s) conectados ahora`, `${live.connections} pestaña(s) con avisos en tiempo real`);
  const order = { bad: 0, warn: 1, info: 2, ok: 3 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}

async function systemStatus() {
  const backup = require('./backup');
  const backups = backup.listBackups();
  const out = {
    now: new Date().toISOString(),
    server: {
      hostname: os.hostname(), platform: `${os.type()} ${os.release()}`, arch: os.arch(), node: process.version, app_version: pkg.version || '',
      uptime: os.uptime(), process_uptime: process.uptime(), cpus: os.cpus().length, cpu_model: (os.cpus()[0] || {}).model || '', load: os.loadavg(),
      memory: memory(),
    },
    disk: { data: disk(DATA_DIR), root: disk('/'), data_dir_size: dirSize(DATA_DIR), backups_size: backups.reduce((a, b) => a + (b.size || 0), 0) },
    database: await database(),
    sessions: await sessions(),
    activity: await activity(),
    backups: { count: backups.length, last: backups[0] || null, auto: (await get("SELECT value FROM settings WHERE `key` = 'backup_auto'") || {}).value !== '0' },
  };
  try { out.health = await health(out); } catch (e) { out.health = [{ level: 'warn', title: 'No se ha podido hacer el resumen de salud', detail: e.message }]; }
  out.errors_24h = require('./errlog').count24h('error');
  return out;
}

module.exports = { systemStatus, sessions };
