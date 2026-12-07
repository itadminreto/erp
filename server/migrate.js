'use strict';
// Llevar la aplicación a otro servidor:
//  · por archivo: «paquete de traslado» (.json.gz) que se descarga aquí y se sube en el servidor nuevo, o
//  · directo: el servidor de origen da un código de traslado y el nuevo se trae los datos por la red con él.
// En los dos casos se elige qué pasar: solo la estructura o todos los datos.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { get, run, DATA_DIR } = require('./db');
const dump = require('./dump');
const { shortCode } = require('./crypto');

const DIR = path.join(DATA_DIR, 'traslados');
const NAME_RE = /^erp_traslado_\d{4}-\d{2}-\d{2}_\d{6}_(estructura|todo)\.json\.gz$/;
const httpError = (status, msg, extra = {}) => Object.assign(new Error(msg), { status, ...extra });
const ensureDir = () => fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15).replace(/^(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
const MODE_NAME = { structure: 'estructura', full: 'todo' };
const MODES = ['structure', 'full'];

// ---------- tareas en segundo plano (el traslado puede tardar minutos) ----------
const jobs = new Map();
function startJob(kind, fn) {
  const id = crypto.randomBytes(8).toString('hex');
  const job = { id, kind, state: 'running', step: 'Preparando…', done: 0, total: 0, started_at: new Date().toISOString(), result: null, error: null };
  jobs.set(id, job);
  const progress = ({ table, done, total }) => { job.done = done; job.total = total; if (table) job.step = TABLE_LABEL[table] || table; };
  Promise.resolve().then(() => fn(job, progress))
    .then((r) => { job.state = 'done'; job.result = r; job.step = 'Terminado'; })
    .catch((e) => { job.state = 'error'; job.error = e.message; job.code = e.code || null; if (!e.status) console.error('Traslado:', e); });
  // se olvidan al cabo de un día
  for (const [k, j] of jobs) if (Date.now() - new Date(j.started_at).getTime() > 864e5) jobs.delete(k);
  return job;
}
const jobStatus = (id) => { const j = jobs.get(String(id)); if (!j) throw httpError(404, 'Tarea no encontrada (¿se ha reiniciado el servidor?)'); return j; };
const busy = () => [...jobs.values()].some((j) => j.state === 'running' && ['import', 'pull'].includes(j.kind));

const TABLE_LABEL = {
  companies: 'Empresas', centers: 'Centros', work_groups: 'Grupos de trabajo', work_group_members: 'Grupos de trabajo', houses: 'Casas', users: 'Usuarios', apps: 'Aplicaciones',
  fields: 'Campos', roles: 'Roles', role_permissions: 'Permisos', user_assignments: 'Asignaciones', records: 'Registros', audit_log: 'Auditoría',
  user_layouts: 'Vistas de usuario', settings: 'Ajustes', share_links: 'Enlaces compartidos', entity_fields: 'Campos de empresas y centros',
  record_files: 'Archivos y fotos', app_reports: 'Informes', record_transfers: 'Traspasos', catalog: 'Listas maestras', notify_rules: 'Reglas de avisos',
  notifications: 'Avisos', notify_sent: 'Avisos enviados', user_home: 'Paneles de inicio', due_done: 'Vencimientos hechos', app_files: 'PDF fijos', record_counters: 'Numeración',
};

// ---------- paquetes en este servidor ----------
function describe(name) {
  const st = fs.statSync(path.join(DIR, name));
  return { name, mode: name.includes('_todo.') ? 'full' : 'structure', size: st.size, created_at: st.mtime.toISOString() };
}
function listPackages() {
  ensureDir();
  // los paquetes llevan todos los datos: se borran solos a las 48 h
  for (const n of fs.readdirSync(DIR)) {
    const f = path.join(DIR, n);
    try { if (Date.now() - fs.statSync(f).mtimeMs > 48 * 3600e3) fs.unlinkSync(f); } catch { /* nada */ }
  }
  return fs.readdirSync(DIR).filter((n) => NAME_RE.test(n)).map(describe).sort((a, b) => b.created_at.localeCompare(a.created_at));
}
function packagePath(name) {
  if (!NAME_RE.test(String(name))) throw httpError(400, 'Nombre de paquete no válido');
  const f = path.join(DIR, name);
  if (!fs.existsSync(f)) throw httpError(404, 'El paquete ya no existe');
  return f;
}
const checkPass = (pass) => {
  if (String(pass || '').length < 8) throw httpError(400, 'La clave del traslado debe tener al menos 8 caracteres');
};

/** Crea un paquete de traslado (en segundo plano). */
function exportPackage({ mode, pass }) {
  if (!MODES.includes(mode)) throw httpError(400, 'Elige qué pasar: estructura o todo');
  checkPass(pass);
  ensureDir();
  return startJob('export', async (job, progress) => {
    const name = `erp_traslado_${stamp()}_${MODE_NAME[mode]}.json.gz`;
    const { total } = await dump.writeDump(path.join(DIR, name), { mode, kind: 'migration', pass, onProgress: progress });
    return { ...describe(name), rows: total };
  });
}

// ---------- subir un archivo grande por trozos (el proxy del servidor limita cada petición a 25 MB) ----------
const UP_RE = /^[a-f0-9]{16}$/;
const upPath = (id) => { if (!UP_RE.test(String(id))) throw httpError(400, 'Subida no válida'); ensureDir(); return path.join(DIR, `subida_${id}.part`); };
function uploadChunk(id, index, buf) {
  const f = upPath(id);
  if (Number(index) === 0) fs.writeFileSync(f, buf, { mode: 0o600 });
  else {
    if (!fs.existsSync(f)) throw httpError(400, 'Falta el principio del archivo: vuelve a subirlo');
    fs.appendFileSync(f, buf);
  }
  return { size: fs.statSync(f).size };
}
const uploadedFile = (id) => { const f = upPath(id); if (!fs.existsSync(f)) throw httpError(404, 'No se ha recibido el archivo'); return f; };

/** Qué trae un paquete (para preguntar qué se quiere pasar). */
async function describeFile(file) {
  const h = await dump.readHeader(file);
  const pkg = require('../package.json');
  const c = h.counts || {};
  return {
    kind: h.kind, mode: h.mode, created_at: h.created_at, app_version: h.app_version, local_version: pkg.version,
    newer: cmpVersion(h.app_version, pkg.version) > 0, has_pass: !!h.transfer, same_secret: dump.sameSecret(h),
    summary: { empresas: c.companies || 0, centros: c.centers || 0, usuarios: c.users || 0, aplicaciones: c.apps || 0, registros: c.records || 0, archivos: c.record_files || 0, auditoria: c.audit_log || 0 },
  };
}
function cmpVersion(a, b) {
  const pa = String(a || '0').split('.').map(Number), pb = String(b || '0').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

/**
 * Aplica un paquete en este servidor (en segundo plano): antes guarda una copia de seguridad del estado actual.
 * Se conservan la dirección pública de este servidor y no se copia el código de traslado del origen.
 */
function importFile(file, { mode, pass, dropSecrets, removeAfter = false, nested = false }) {
  if (!MODES.includes(mode)) throw httpError(400, 'Elige qué pasar: estructura o todo');
  if (!nested && busy()) throw httpError(409, 'Ya hay un traslado en marcha');
  return startJob('import', async (job, progress) => {
    try {
      const info = await describeFile(file);
      if (info.newer) throw httpError(400, `El paquete es de una versión más nueva (${info.app_version}) que este servidor (${info.local_version}): actualiza primero este servidor`);
      if (mode === 'full' && info.mode === 'structure') throw httpError(400, 'El paquete solo trae la estructura');
      const h = await dump.readHeader(file);
      if (h.transfer && pass && !dump.checkPass(h, pass)) throw httpError(400, 'La clave del traslado no es correcta', { code: 'bad_pass' });
      if (h.transfer && !pass && !dropSecrets) throw httpError(400, 'Indica la clave del traslado (o pásalo sin las contraseñas guardadas)', { code: 'need_pass' });
      job.step = 'Copia de seguridad de este servidor…';
      const safety = await require('./backup').createBackup('antes-restaurar');
      const keep = await get("SELECT value FROM settings WHERE `key` = 'public_url'");
      const r = await dump.applyDump(file, { mode, pass: pass || null, dropSecrets: !!dropSecrets, force: true, onProgress: progress });
      if (keep && keep.value) await run("INSERT INTO settings (`key`, value) VALUES ('public_url', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", keep.value);
      await run("DELETE FROM settings WHERE `key` = 'migr_pull'");
      require('./auth').resetSessionConfig();
      return { counts: r.counts, safety: safety.name, mode, from: r.header.created_at };
    } finally {
      if (removeAfter) { try { fs.unlinkSync(file); } catch { /* nada */ } }
    }
  });
}

// ---------- traslado directo: código en el origen, el destino se trae los datos ----------
const hash = (code) => crypto.createHash('sha256').update(String(code).toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');
async function pullConfig() {
  const r = await get("SELECT value FROM settings WHERE `key` = 'migr_pull'");
  let c = null; try { c = r ? JSON.parse(r.value) : null; } catch { c = null; }
  if (c && new Date(c.expires_at).getTime() < Date.now()) c = null;
  return c;
}
/** Genera el código de traslado (sirve también de clave para las contraseñas). Caduca en `hours` horas. */
async function createCode(user, hours = 2) {
  const h = Math.min(Math.max(Number(hours) || 2, 1), 24);
  const raw = shortCode(20);
  const code = raw.match(/.{4}/g).join('-');
  const cfg = { hash: hash(code), expires_at: new Date(Date.now() + h * 3600e3).toISOString(), created_by: user.name, created_at: new Date().toISOString(), fails: 0, uses: 0 };
  await run("INSERT INTO settings (`key`, value) VALUES ('migr_pull', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", JSON.stringify(cfg));
  return { code, expires_at: cfg.expires_at };
}
const revokeCode = () => run("DELETE FROM settings WHERE `key` = 'migr_pull'");
async function codeStatus() {
  const c = await pullConfig();
  return c ? { active: true, expires_at: c.expires_at, created_by: c.created_by, uses: c.uses } : { active: false };
}
/** Comprueba el código que manda el otro servidor. Tras 10 fallos, el código se anula. */
async function verifyCode(code) {
  const c = await pullConfig();
  if (!c) throw httpError(403, 'No hay ningún traslado preparado en el servidor de origen (o el código ha caducado)');
  const ok = crypto.timingSafeEqual(Buffer.from(c.hash, 'hex'), Buffer.from(hash(code), 'hex'));
  if (!ok) {
    c.fails = (c.fails || 0) + 1;
    if (c.fails >= 10) await revokeCode();
    else await run("UPDATE settings SET value = ? WHERE `key` = 'migr_pull'", JSON.stringify(c));
    throw httpError(403, c.fails >= 10 ? 'Código incorrecto demasiadas veces: el traslado se ha anulado en el origen' : 'Código de traslado incorrecto');
  }
  return c;
}
/**
 * Mientras el destino sigue copiando archivos (con un millón de escaneos son horas), el código no caduca:
 * se alarga de hora en hora, como mucho hasta 7 días después de crearlo.
 */
async function keepAlive(c) {
  const left = new Date(c.expires_at).getTime() - Date.now();
  const limit = new Date(c.created_at || Date.now()).getTime() + 7 * 24 * 3600e3;
  if (left > 30 * 60e3 || Date.now() > limit) return;
  c.expires_at = new Date(Math.min(Date.now() + 3600e3, limit)).toISOString();
  await run("UPDATE settings SET value = ? WHERE `key` = 'migr_pull'", JSON.stringify(c));
}
async function markUsed() {
  const c = await pullConfig();
  if (c) { c.uses = (c.uses || 0) + 1; await run("UPDATE settings SET value = ? WHERE `key` = 'migr_pull'", JSON.stringify(c)); }
}

/** Origen: lo que hay para trasladar (para que el destino pregunte qué traer). */
async function sourceInfo() {
  const pkg = require('../package.json');
  const n = async (t) => Number((await get(`SELECT COUNT(*) n FROM \`${t}\``)).n);
  const company = await get('SELECT name FROM companies WHERE deleted_at IS NULL ORDER BY id LIMIT 1');
  return {
    app_version: pkg.version, company: company ? company.name : '',
    summary: { empresas: await n('companies'), centros: await n('centers'), usuarios: await n('users'), aplicaciones: await n('apps'), registros: await n('records'), archivos: await n('record_files'), auditoria: await n('audit_log') },
  };
}

/** Origen: envía el volcado por la red, cifrando los secretos con el código. */
async function streamTo(res, mode, code) {
  // se lee y se envía a la vez (los datos salen según se leen, sin esperar a tenerlo todo ni cargarlo en memoria)
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', 'attachment; filename="traslado.json.gz"');
  res.setHeader('X-Accel-Buffering', 'no');
  return dump.writeDumpTo(res, { mode, kind: 'migration', pass: code });
}

/** Destino: normaliza la dirección del servidor de origen. */
function sourceUrl(u) {
  let s = String(u || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  let url; try { url = new URL(s); } catch { throw httpError(400, 'Dirección del servidor de origen no válida (p. ej. http://192.168.0.201)'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw httpError(400, 'La dirección debe empezar por http:// o https://');
  return url.origin + url.pathname.replace(/\/+$/, '');
}
async function remote(urlBase, p, code, opts = {}) {
  let r;
  try {
    r = await fetch(`${urlBase}/api/migration/${p}`, { ...opts, headers: { 'X-Migration-Code': code, 'X-Requested-With': 'erp', ...(opts.headers || {}) }, signal: opts.signal });
  } catch (e) {
    throw httpError(502, `No se llega al servidor de origen ${urlBase} (${(e.cause && e.cause.code) || e.message})`);
  }
  if (!r.ok) {
    let msg = `El servidor de origen responde ${r.status}`;
    try { const j = await r.json(); if (j.error) msg = `Servidor de origen: ${j.error}`; } catch { /* nada */ }
    if (r.status === 404) msg = 'El servidor de origen no tiene esta función: actualízalo primero (actualizar.sh)';
    throw httpError(r.status === 403 ? 403 : 502, msg);
  }
  return r;
}
async function remoteInfo(url, code) {
  const base = sourceUrl(url);
  const info = await (await remote(base, 'info', code)).json();
  const pkg = require('../package.json');
  return { ...info, url: base, local_version: pkg.version, newer: cmpVersion(info.app_version, pkg.version) > 0 };
}
/** Destino: se trae los datos del origen y los aplica. */
function pullFrom(url, code, mode) {
  if (!MODES.includes(mode)) throw httpError(400, 'Elige qué traer: estructura o todo');
  if (busy()) throw httpError(409, 'Ya hay un traslado en marcha');
  const base = sourceUrl(url);
  return startJob('pull', async (job) => {
    ensureDir();
    const tmp = path.join(DIR, `recibido_${crypto.randomBytes(6).toString('hex')}.json.gz`);
    try {
      job.step = 'Descargando del servidor de origen…';
      const r = await remote(base, `pull?mode=${mode}`, code);
      const out = fs.createWriteStream(tmp, { mode: 0o600 });
      let bytes = 0;
      for await (const chunk of r.body) { bytes += chunk.length; job.bytes = bytes; if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok)); }
      await new Promise((ok, ko) => { out.on('error', ko); out.end(ok); });
      job.step = 'Aplicando en este servidor…';
      const inner = importFile(tmp, { mode, pass: code, nested: true });
      // se espera a la tarea interna y se refleja su progreso
      while (inner.state === 'running') { job.done = inner.done; job.total = inner.total; job.step = inner.step; await new Promise((ok) => setTimeout(ok, 300)); }
      jobs.delete(inner.id);
      if (inner.state === 'error') throw httpError(400, inner.error);
      // los archivos (escaneos, PDF, fotos) que el origen guarda en su propio disco no van en el volcado: se copian
      // ahora uno a uno (los de un NAS o S3 ya están allí: este servidor los lee directamente)
      const files = mode === 'full' ? await copyFiles(job, base, code) : null;
      return { ...inner.result, bytes, source: base, files };
    } finally { try { fs.unlinkSync(tmp); } catch { /* nada */ } }
  });
}

/** Destino: copia del origen los archivos de sus almacenes en disco local que aún no estén aquí. */
async function copyFiles(job, base, code) {
  const storage = require('./storage');
  const { all: allRows } = require('./db');
  const r = { copied: 0, present: 0, failed: 0, error: null };
  job.step = 'Copiando los archivos (escaneos, PDF, fotos)…';
  job.done = 0;
  job.total = Number((await get("SELECT COUNT(*) n FROM blobs b JOIN stores s ON s.id = b.store_id WHERE s.type = 'local'")).n);
  let after = '';
  for (;;) {
    const rows = await allRows(`SELECT b.hash, b.store_id FROM blobs b JOIN stores s ON s.id = b.store_id
      WHERE s.type = 'local' AND b.hash > ? ORDER BY b.hash LIMIT 200`, after);
    if (!rows.length) break;
    after = rows[rows.length - 1].hash;
    let i = 0;
    const worker = async () => {
      while (i < rows.length) {
        const b = rows[i++];
        try {
          const d = await storage.driverFor(b.store_id);
          if (await d.has(b.hash)) { r.present++; continue; }
          const res = await remote(base, `blob/${b.hash}`, code);
          const buf = Buffer.from(await res.arrayBuffer());
          if (storage.sha256(buf) !== b.hash) throw new Error('el archivo ha llegado dañado');
          await d.put(b.hash, buf);
          r.copied++;
        } catch (e) { r.failed++; r.error = e.message; } finally { job.done++; }
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker)); // 6 a la vez: aprovecha la red sin saturar el origen
  }
  return r;
}

module.exports = {
  exportPackage, listPackages, packagePath, uploadChunk, uploadedFile, describeFile, importFile, jobStatus,
  createCode, revokeCode, codeStatus, verifyCode, keepAlive, markUsed, sourceInfo, streamTo, remoteInfo, pullFrom, MODES,
};
