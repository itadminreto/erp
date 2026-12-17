'use strict';
// Alta disponibilidad:
//  1) Almacén de copias: cada copia de seguridad se guarda también en otro almacén (NAS, SFTP, FTP, S3…), distinto
//     del de los datos, con su propia retención. Opcionalmente se copian allí también los archivos (escaneos, PDF,
//     fotos), solo los nuevos cada vez.
//  2) Réplica: un segundo servidor se trae del principal, cada X minutos, todos los datos y los archivos nuevos.
//     Si el principal cae, en la réplica se pulsa «Pasar a principal» y se sigue trabajando allí.
//     El principal da una clave de sincronización (permanente, se puede cambiar o anular); la réplica la usa.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { all, get, run, DATA_DIR } = require('./db');
const { encrypt, decryptSafe, decryptOrFail, token } = require('./crypto');
const dump = require('./dump');

const httpError = (status, msg, extra = {}) => Object.assign(new Error(msg), { status, ...extra });
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const COPIES_DIR = 'copias';
const BACKUP_RE = /^erp_(\d{4}-\d{2}-\d{2})_\d{6}_[a-z-]+\.json\.gz$/;

async function getJson(key) {
  const r = await get('SELECT value FROM settings WHERE `key` = ?', key);
  try { return r ? JSON.parse(r.value) : null; } catch { return null; }
}
const setJson = (key, v) => run('INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', key, JSON.stringify(v));
const setVal = (key, v) => run('INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', key, String(v));
const getVal = async (key, def = '') => { const r = await get('SELECT value FROM settings WHERE `key` = ?', key); return r && r.value != null && r.value !== '' ? r.value : def; };

// =====================================================================
// 1) Almacén de copias
// =====================================================================
const offsite = { running: false, again: false, state: null };

async function backupStoreConfig() {
  const id = Number(await getVal('backup_store_id', '')) || null;
  const store = id ? await get('SELECT id, name, type FROM stores WHERE id = ? AND deleted_at IS NULL', id) : null;
  return {
    store_id: store ? store.id : null, store_name: store ? store.name : null, store_type: store ? store.type : null,
    keep_days: Math.max(Number(await getVal('backup_store_keep', '30')) || 30, 1),
    files: (await getVal('backup_store_files', '1')) === '1',
    state: offsite.state || (await getJson('backup_store_state')),
    running: offsite.running,
  };
}

async function saveBackupStoreConfig({ store_id, keep_days, files }) {
  if (store_id !== undefined) {
    const id = store_id ? Number(store_id) : null;
    if (id && !(await get('SELECT id FROM stores WHERE id = ? AND deleted_at IS NULL', id))) throw httpError(400, 'El almacén elegido no existe');
    await setVal('backup_store_id', id || '');
  }
  if (keep_days !== undefined) {
    const d = Number(keep_days);
    if (!(d >= 1 && d <= 3650)) throw httpError(400, 'Días que se guardan las copias: entre 1 y 3650');
    await setVal('backup_store_keep', Math.round(d));
  }
  if (files !== undefined) await setVal('backup_store_files', files ? '1' : '0');
  return backupStoreConfig();
}

/**
 * Sube al almacén de copias las copias locales que aún no estén, borra allí las que pasen de los días elegidos
 * y (si se ha pedido) copia los archivos nuevos. Se ejecuta tras cada copia y una vez cada pocas horas.
 */
function syncOffsite() {
  if (offsite.running) { offsite.again = true; return offsite.promise; }
  offsite.running = true;
  offsite.promise = (async () => {
    const st = { started_at: new Date().toISOString(), ok: true, uploaded: 0, deleted: 0, files_copied: 0, files_failed: 0, error: null };
    offsite.state = { ...st, step: 'Empezando…' };
    try {
      const cfg = await backupStoreConfig();
      if (!cfg.store_id) return null;
      const storage = require('./storage');
      const backup = require('./backup');
      const d = await storage.driverFor(cfg.store_id);
      if (!d.putNamed) throw httpError(400, 'Este tipo de almacén no admite copias');
      offsite.state.step = 'Subiendo las copias…';
      const remote = await d.listNamed(COPIES_DIR);
      const have = new Map(remote.map((r) => [r.name, r]));
      for (const b of backup.listBackups()) {
        const r = have.get(b.name);
        if (r && Number(r.size) === Number(b.size)) continue;
        await d.putNamed(`${COPIES_DIR}/${b.name}`, backup.backupPath(b.name));
        st.uploaded++;
      }
      // retención en el almacén de copias
      const limit = Date.now() - cfg.keep_days * 864e5;
      for (const r of await d.listNamed(COPIES_DIR)) {
        const m = r.name.match(BACKUP_RE);
        if (!m) continue;
        const t = new Date(r.mtime || `${m[1]}T00:00:00Z`).getTime();
        if (t < limit) { await d.delNamed(`${COPIES_DIR}/${r.name}`); st.deleted++; }
      }
      if (cfg.files) {
        offsite.state.step = 'Copiando los archivos nuevos…';
        Object.assign(st, await mirrorBlobs(cfg.store_id, d));
        if (st.files_failed) { st.ok = false; st.error = `${st.files_failed} archivo(s) no se han podido copiar: ${st.files_error}`; }
      }
    } catch (e) {
      st.ok = false; st.error = e.message;
      console.error('Almacén de copias:', e.message);
    } finally {
      st.finished_at = new Date().toISOString();
      offsite.state = st;
      await setJson('backup_store_state', st).catch(() => {});
      offsite.running = false;
      if (offsite.again) { offsite.again = false; setImmediate(syncOffsite); }
    }
    return st;
  })();
  return offsite.promise;
}

/** Copia al almacén de copias los archivos que aún no estén (se apunta cuáles ya están en blob_copies). */
async function mirrorBlobs(storeId, d) {
  const storage = require('./storage');
  const r = { files_copied: 0, files_failed: 0, files_error: null };
  let after = '';
  for (;;) {
    const rows = await all(`SELECT b.hash, b.store_id FROM blobs b JOIN stores s ON s.id = b.store_id LEFT JOIN blob_copies c ON c.hash = b.hash AND c.store_id = ?
      WHERE c.hash IS NULL AND b.store_id <> ? AND b.hash > ? ORDER BY b.hash LIMIT 200`, storeId, storeId, after);
    if (!rows.length) break;
    after = rows[rows.length - 1].hash;
    for (const b of rows) {
      try {
        if (!(await d.has(b.hash))) {
          const buf = await (await storage.driverFor(b.store_id)).get(b.hash);
          if (storage.sha256(buf) !== b.hash) throw new Error('el archivo original está dañado');
          await d.put(b.hash, buf);
        }
        await run('INSERT IGNORE INTO blob_copies (hash, store_id) VALUES (?, ?)', b.hash, storeId);
        r.files_copied++;
      } catch (e) { r.files_failed++; r.files_error = e.message; }
    }
  }
  return r;
}

/** Copias que hay en el almacén de copias */
async function listOffsite() {
  const cfg = await backupStoreConfig();
  if (!cfg.store_id) return [];
  const d = await require('./storage').driverFor(cfg.store_id);
  const local = new Set(require('./backup').listBackups().map((b) => b.name));
  return (await d.listNamed(COPIES_DIR)).filter((r) => BACKUP_RE.test(r.name))
    .map((r) => ({ ...r, here: local.has(r.name) }))
    .sort((a, b) => b.name.localeCompare(a.name));
}

/** Trae a este servidor una copia del almacén de copias (para restaurarla). */
async function fetchOffsite(name) {
  if (!BACKUP_RE.test(String(name))) throw httpError(400, 'Nombre de copia no válido');
  const backup = require('./backup');
  if (backup.listBackups().some((b) => b.name === name)) return name;
  const cfg = await backupStoreConfig();
  if (!cfg.store_id) throw httpError(400, 'No hay almacén de copias');
  const d = await require('./storage').driverFor(cfg.store_id);
  const tmp = path.join(backup.BACKUP_DIR, `.trayendo-${process.pid}-${Date.now()}`);
  fs.mkdirSync(backup.BACKUP_DIR, { recursive: true, mode: 0o700 });
  try {
    await d.getNamed(`${COPIES_DIR}/${name}`, tmp);
    return await backup.saveUploaded(tmp);
  } finally { try { fs.unlinkSync(tmp); } catch { /* nada */ } }
}

// =====================================================================
// 2) Réplica en otro servidor
// =====================================================================
// --- en el principal ---
async function sourceView() {
  const c = await getJson('sync_source');
  if (!c) return { active: false };
  return { active: true, created_at: c.created_at, created_by: c.created_by, last_pull_at: c.last_pull_at || null, last_pull_ip: c.last_pull_ip || null, pulls: c.pulls || 0, allow_ips: c.allow_ips || '' };
}
const IP_LIST_RE = /^[0-9a-fA-F:.,\s/]*$/;
async function createSourceKey(user, { allow_ips = '' } = {}) {
  if (!IP_LIST_RE.test(String(allow_ips))) throw httpError(400, 'Lista de IP no válida (separadas por comas)');
  const key = `erpsync_${token(30)}`;
  await setJson('sync_source', { hash: sha(key), created_at: new Date().toISOString(), created_by: user.name, allow_ips: String(allow_ips).replace(/\s+/g, ''), pulls: 0 });
  return { key };
}
async function updateSource({ allow_ips }) {
  const c = await getJson('sync_source');
  if (!c) throw httpError(404, 'No hay clave de sincronización');
  if (!IP_LIST_RE.test(String(allow_ips || ''))) throw httpError(400, 'Lista de IP no válida (separadas por comas)');
  c.allow_ips = String(allow_ips || '').replace(/\s+/g, '');
  await setJson('sync_source', c);
  return sourceView();
}
const revokeSource = () => run("DELETE FROM settings WHERE `key` = 'sync_source'");

/** Comprueba la clave que manda la réplica (y, si se ha puesto, su IP). Los fallos cuentan para el bloqueo por IP. */
async function verifySourceKey(req) {
  const security = require('./security');
  const ip = security.ipOf(req);
  if (await security.blocked(ip, null)) throw httpError(429, 'Demasiados intentos desde esta conexión. Inténtalo más tarde.');
  const c = await getJson('sync_source');
  const k = String(req.headers['x-sync-key'] || '');
  const ok = c && k && crypto.timingSafeEqual(Buffer.from(c.hash, 'hex'), Buffer.from(sha(k), 'hex'));
  if (!ok) {
    await security.failure(ip, null, 'sincronización');
    throw httpError(403, c ? 'Clave de sincronización incorrecta' : 'Este servidor no tiene activada la sincronización (no es principal)');
  }
  if (c.allow_ips) {
    const list = c.allow_ips.split(',').filter(Boolean);
    const plain = ip.replace(/^::ffff:/, '');
    if (!list.includes(plain) && !list.includes(ip)) throw httpError(403, `La IP ${plain} no está autorizada para sincronizar`);
  }
  return { cfg: c, key: k, ip };
}
async function markPulled(cfg, ip) {
  cfg.last_pull_at = new Date().toISOString(); cfg.last_pull_ip = ip.replace(/^::ffff:/, ''); cfg.pulls = (cfg.pulls || 0) + 1;
  await setJson('sync_source', cfg);
}

// --- en la réplica ---
const INTERVALS = [5, 15, 30, 60, 120, 240, 720, 1440];
// ajustes propios de cada servidor: no se pisan con los del principal
const LOCAL_SETTINGS = ['public_url', 'sync_replica', 'backup_auto', 'backup_keep', 'backup_store_id', 'backup_store_keep', 'backup_store_files', 'backup_store_state'];
const replica = { running: false, job: null };

function normUrl(u) {
  let s = String(u || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  let url; try { url = new URL(s); } catch { throw httpError(400, 'Dirección del servidor principal no válida (p. ej. https://erp.miempresa.es o http://192.168.0.201)'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw httpError(400, 'La dirección debe empezar por http:// o https://');
  return url.origin + url.pathname.replace(/\/+$/, '');
}
async function remote(base, p, key, opts = {}) {
  let r;
  try {
    r = await fetch(`${base}/api/sync/${p}`, { ...opts, headers: { ...(opts.headers || {}), 'X-Sync-Key': key, 'X-Requested-With': 'erp' }, signal: opts.signal || AbortSignal.timeout(opts.timeout || 30000) });
  } catch (e) { throw httpError(502, `No se llega al servidor principal ${base} (${(e.cause && e.cause.code) || e.message})`); }
  if (!r.ok) {
    let msg = `El servidor principal responde ${r.status}`;
    try { const j = await r.json(); if (j.error) msg = `Servidor principal: ${j.error}`; } catch { /* nada */ }
    if (r.status === 404) msg = 'El servidor principal no tiene esta función: actualízalo primero (actualizar.sh)';
    throw Object.assign(httpError(r.status === 403 ? 403 : r.status === 400 ? 400 : 502, msg), { remoteStatus: r.status });
  }
  return r;
}

async function replicaCfg() { return (await getJson('sync_replica')) || null; }
async function replicaView() {
  const c = await replicaCfg();
  if (!c) return { configured: false, running: replica.running, job: replica.job };
  return { configured: true, url: c.url, enabled: !!c.enabled, interval: c.interval, last: c.last || null, last_ok_at: c.last_ok_at || null, promoted_at: c.promoted_at || null,
    source_name: c.source_name || null, running: replica.running, job: replica.job, last_full_at: lastFullAt(c) };
}
function lastFullAt(c) { const st = require('./syncdelta').readState(); return (st && st.url === c.url && st.full_at) || null; }

/** Configura este servidor como réplica (comprueba antes que llega al principal con esa clave). */
async function configureReplica({ url, key, interval, enabled = true }) {
  const prev = await replicaCfg();
  const base = normUrl(url || (prev && prev.url));
  const k = key ? String(key).trim() : (prev ? decryptSafe(prev.key, 'la clave de sincronización') : '');
  if (!/^erpsync_[A-Za-z0-9_-]{20,}$/.test(k)) throw httpError(400, 'Pega la clave de sincronización que da el servidor principal (empieza por erpsync_)');
  const iv = Number(interval || (prev && prev.interval) || 15);
  if (!INTERVALS.includes(iv)) throw httpError(400, 'Intervalo no válido');
  const info = await (await remote(base, 'info', k)).json();
  const pkg = require('../package.json');
  if (cmpVersion(info.app_version, pkg.version) > 0) throw httpError(400, `El principal tiene una versión más nueva (${info.app_version}) que este servidor (${pkg.version}): actualiza primero este servidor`);
  const c = { ...(prev || {}), url: base, key: encrypt(k), interval: iv, enabled: !!enabled, source_name: info.name || null, configured_at: (prev && prev.configured_at) || new Date().toISOString() };
  if (enabled) delete c.promoted_at;
  await setJson('sync_replica', c);
  return { ...(await replicaView()), info };
}
async function setReplicaEnabled(enabled) {
  const c = await replicaCfg();
  if (!c) throw httpError(404, 'Este servidor no es réplica');
  c.enabled = !!enabled;
  if (!enabled) c.promoted_at = new Date().toISOString(); else delete c.promoted_at;
  await setJson('sync_replica', c);
  return replicaView();
}
async function removeReplica() { await run("DELETE FROM settings WHERE `key` = 'sync_replica'"); require('./syncdelta').clearState(); }

function cmpVersion(a, b) {
  const pa = String(a || '0').split('.').map(Number), pb = String(b || '0').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

/**
 * Trae del principal lo que ha cambiado desde la última vez (réplica incremental, ver syncdelta.js) y los archivos
 * nuevos. `full`: traerlo todo. Si el principal es de una versión anterior sin esta función, se lo trae todo.
 */
function syncNow({ full = false } = {}) {
  if (replica.running) throw httpError(409, 'Ya se está sincronizando');
  replica.running = true;
  const job = { started_at: new Date().toISOString(), step: 'Conectando con el principal…', done: 0, total: 0 };
  replica.job = job;
  const p = (async () => {
    const c = await replicaCfg();
    const res = { ok: false, at: job.started_at };
    const tmpDir = path.join(DATA_DIR, 'traslados');
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    const tmp = path.join(tmpDir, `replica_${crypto.randomBytes(6).toString('hex')}.json.gz`);
    const download = async (r) => {
      const out = fs.createWriteStream(tmp, { mode: 0o600 });
      let bytes = 0;
      for await (const chunk of r.body) { bytes += chunk.length; job.bytes = bytes; if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok)); }
      await new Promise((ok, ko) => { out.on('error', ko); out.end(ok); });
      return bytes;
    };
    try {
      if (!c) throw httpError(400, 'Este servidor no es réplica');
      const key = decryptOrFail(c.key, 'La clave de sincronización');
      const sd = require('./syncdelta');
      const why = sd.needsFull(c.url, full);
      const st = sd.readState();
      job.step = why ? `Descargando todos los datos del principal (${why})…` : 'Descargando los cambios del principal…';
      let r = null;
      try {
        r = await remote(c.url, 'delta', key, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ full: !!why, known: why ? {} : st.manifest }), signal: AbortSignal.timeout(6 * 3600e3) });
      } catch (e) { if (e.remoteStatus !== 404) throw e; }
      if (r) {
        res.bytes = await download(r);
        job.step = why ? 'Aplicando los datos…' : 'Aplicando los cambios…';
        const applied = await sd.applyDelta(tmp, { pass: key, url: c.url, keepSettings: LOCAL_SETTINGS, dropSettings: ['sync_source', 'migr_pull'],
          onProgress: ({ done }) => { job.done = done; } });
        require('./auth').resetSessionConfig();
        res.mode = applied.full ? 'full' : 'incremental';
        if (why) res.reason = why;
        res.rows = applied.rows;
        res.tables = applied.tables;
        res.files = await copyBlobs(job, c.url, key, applied.full ? null : applied.blobs);
      } else {
        // principal de una versión anterior: volcado completo
        res.mode = 'full'; res.reason = 'el principal no admite la sincronización por cambios: actualízalo';
        job.step = 'Descargando los datos del principal…';
        res.bytes = await download(await remote(c.url, 'pull', key, { signal: AbortSignal.timeout(6 * 3600e3) }));
        const h = await dump.readHeader(tmp);
        const pkg = require('../package.json');
        if (cmpVersion(h.app_version, pkg.version) > 0) throw httpError(400, `El principal tiene una versión más nueva (${h.app_version}): actualiza este servidor (actualizar.sh)`);
        job.step = 'Aplicando los datos…';
        const keep = await all(`SELECT \`key\`, value FROM settings WHERE \`key\` IN (${LOCAL_SETTINGS.map(() => '?').join(',')})`, ...LOCAL_SETTINGS);
        const applied = await dump.applyDump(tmp, { mode: 'full', pass: key, force: true, keepSessions: true,
          onProgress: ({ done, total }) => { job.done = done; job.total = total; } });
        await run(`DELETE FROM settings WHERE \`key\` IN (${[...LOCAL_SETTINGS, 'sync_source', 'migr_pull'].map(() => '?').join(',')})`, ...LOCAL_SETTINGS, 'sync_source', 'migr_pull');
        for (const k of keep) await run('INSERT INTO settings (`key`, value) VALUES (?, ?)', k.key, k.value);
        require('./auth').resetSessionConfig();
        sd.clearState();
        res.rows = Object.values(applied.counts).reduce((a, b) => a + b, 0);
        res.files = await copyBlobs(job, c.url, key);
      }
      res.ok = res.files.failed === 0;
      if (!res.ok) res.error = `${res.files.failed} archivo(s) no se han podido copiar: ${res.files.error}`;
    } catch (e) {
      res.error = e.message;
      if (!e.status) console.error('Réplica:', e);
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* nada */ }
      res.finished_at = new Date().toISOString();
      const cur = (await replicaCfg()) || c;
      if (cur) {
        cur.last = res;
        if (res.ok || (res.rows !== undefined && res.files)) cur.last_ok_at = res.finished_at;
        await setJson('sync_replica', cur).catch(() => {});
      }
      replica.running = false; replica.job = null;
    }
    return res;
  })();
  replica.promise = p;
  return p;
}

/** Copia del principal los archivos de sus almacenes en disco local que aún no tenga esta réplica. */
async function copyBlobs(job, base, key, only = null) {
  const storage = require('./storage');
  const r = { copied: 0, present: 0, failed: 0, error: null };
  job.step = 'Copiando los archivos nuevos…';
  job.done = 0;
  // incremental: solo los de los bloques recibidos; si no, todos
  const list = only ? [...new Set(only)].sort() : null;
  if (list && !list.length) return r;
  job.total = list ? list.length : Number((await get("SELECT COUNT(*) n FROM blobs b JOIN stores s ON s.id = b.store_id WHERE s.type = 'local'")).n);
  let after = '', pos = 0;
  for (;;) {
    let rows;
    if (list) {
      const part = list.slice(pos, pos + 200); pos += 200;
      if (!part.length) break;
      rows = await all(`SELECT b.hash, b.store_id FROM blobs b JOIN stores s ON s.id = b.store_id
        WHERE s.type = 'local' AND b.hash IN (${part.map(() => '?').join(',')})`, ...part);
      if (!rows.length) continue;
    } else {
      rows = await all(`SELECT b.hash, b.store_id FROM blobs b JOIN stores s ON s.id = b.store_id
        WHERE s.type = 'local' AND b.hash > ? ORDER BY b.hash LIMIT 200`, after);
      if (!rows.length) break;
      after = rows[rows.length - 1].hash;
    }
    let i = 0;
    const worker = async () => {
      while (i < rows.length) {
        const b = rows[i++];
        try {
          const d = await storage.driverFor(b.store_id);
          if (await d.has(b.hash)) { r.present++; continue; }
          const res = await remote(base, `blob/${b.hash}`, key, { timeout: 600e3 });
          const buf = Buffer.from(await res.arrayBuffer());
          if (storage.sha256(buf) !== b.hash) throw new Error('el archivo ha llegado dañado');
          await d.put(b.hash, buf);
          r.copied++;
        } catch (e) { r.failed++; r.error = e.message; } finally { job.done++; }
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
  }
  return r;
}

/** Programador: réplica según su intervalo; almacén de copias, cada 6 horas (además de tras cada copia). */
let lastOffsite = 0;
async function tick() {
  try {
    const c = await replicaCfg();
    if (c && c.enabled && !replica.running) {
      const last = c.last ? new Date(c.last.at).getTime() : 0;
      if (Date.now() - last >= c.interval * 60e3) syncNow().catch(() => {});
    }
  } catch (e) { console.error('Réplica:', e.message); }
  if (Date.now() - lastOffsite > 6 * 3600e3) {
    lastOffsite = Date.now();
    try { if ((await backupStoreConfig()).store_id) syncOffsite(); } catch { /* nada */ }
  }
}
function start() {
  setTimeout(() => { lastOffsite = Date.now() - 5.5 * 3600e3; tick(); }, 90e3).unref(); // a la media hora, la primera subida
  setInterval(tick, 60e3).unref();
}

module.exports = {
  backupStoreConfig, saveBackupStoreConfig, syncOffsite, listOffsite, fetchOffsite, COPIES_DIR,
  sourceView, createSourceKey, updateSource, revokeSource, verifySourceKey, markPulled,
  replicaView, configureReplica, setReplicaEnabled, removeReplica, syncNow, INTERVALS, replicaCfg, start, cmpVersion, LOCAL_SETTINGS,
  _state: { offsite, replica },
};
