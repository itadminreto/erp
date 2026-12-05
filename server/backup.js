'use strict';
// Copias de seguridad de la aplicación: volcado de todas las tablas a JSON comprimido y restauración.
// No depende de mariadb-dump, así que funciona igual en servidor, Docker o desarrollo.
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./db');
const { getSetting } = require('./mailer');
const dump = require('./dump');

const BACKUP_DIR = process.env.BACKUP_DIR_APP || path.join(DATA_DIR, 'backups');
const NAME_RE = /^erp_\d{4}-\d{2}-\d{2}_\d{6}_(manual|auto|antes-restaurar|subida)\.json\.gz$/;
const KINDS = { manual: 'Manual', auto: 'Automática', 'antes-restaurar': 'Antes de restaurar', subida: 'Archivo subido' };

const httpError = (status, msg, extra = {}) => Object.assign(new Error(msg), { status, ...extra });

function ensureDir() { fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 }); }
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15)
  .replace(/^(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');

/** Crea una copia (por flujo: no carga los datos en memoria) y la guarda en el servidor. Devuelve su descripción. */
async function createBackup(kind = 'manual') {
  if (!KINDS[kind]) throw new Error('Tipo de copia no válido');
  ensureDir();
  const name = `erp_${stamp()}_${kind}.json.gz`;
  await dump.writeDump(path.join(BACKUP_DIR, name), { mode: 'full', kind: 'backup' });
  // y también al almacén de copias, si hay uno elegido (en segundo plano)
  setImmediate(() => { require('./ha').backupStoreConfig().then((c) => { if (c.store_id) require('./ha').syncOffsite(); }).catch(() => {}); });
  return describe(name);
}

function describe(name) {
  const st = fs.statSync(path.join(BACKUP_DIR, name));
  const kind = name.match(NAME_RE)[1];
  return { name, kind, kind_label: KINDS[kind], size: st.size, created_at: st.mtime.toISOString() };
}

function listBackups() {
  ensureDir();
  return fs.readdirSync(BACKUP_DIR).filter((n) => NAME_RE.test(n)).map(describe)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

function backupPath(name) {
  if (!NAME_RE.test(String(name))) throw httpError(400, 'Nombre de copia no válido');
  const file = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(file)) throw httpError(404, 'La copia no existe');
  return file;
}

function deleteBackup(name) { fs.unlinkSync(backupPath(name)); }

/** Guarda un archivo subido (ya en disco) como copia, para poder restaurarlo y conservarlo. */
async function saveUploaded(tmpFile) {
  try {
    const h = await dump.readHeader(tmpFile); // valida antes de guardar
    if (h.kind === 'migration') throw httpError(400, 'Es un paquete de traslado: súbelo en Ajustes → «Llevar a otro servidor»');
  } catch (e) { try { fs.unlinkSync(tmpFile); } catch { /* nada */ } throw e; }
  ensureDir();
  const name = `erp_${stamp()}_subida.json.gz`;
  fs.renameSync(tmpFile, path.join(BACKUP_DIR, name));
  fs.chmodSync(path.join(BACKUP_DIR, name), 0o600);
  return name;
}

/**
 * Restaura una copia sustituyendo todos los datos. Antes guarda una copia de seguridad del estado actual.
 * Cierra todas las sesiones (los usuarios tienen que volver a entrar).
 */
async function restoreBackup(file, { force = false } = {}) {
  const h = await dump.readHeader(file);
  if (!dump.sameSecret(h) && !force && !h.transfer) {
    throw httpError(409, 'La copia se hizo con otra clave APP_SECRET: las contraseñas guardadas no se podrán leer.', { code: 'secret_mismatch' });
  }
  const safety = await createBackup('antes-restaurar');
  const r = await dump.applyDump(file, { mode: 'full', force: true });
  return { counts: r.counts, safety: safety.name, created_at: h.created_at, same_secret: r.same_secret };
}

/** Copia automática diaria según los ajustes (backup_auto, backup_keep). */
async function autoBackupTick() {
  try {
    if ((await getSetting('backup_auto', '1')) !== '1') return;
    const keepDays = Math.max(Number(await getSetting('backup_keep', '14')) || 14, 1);
    const list = listBackups();
    const lastAuto = list.find((b) => b.kind === 'auto');
    if (!lastAuto || Date.now() - new Date(lastAuto.created_at).getTime() > 23.5 * 3600e3) await createBackup('auto');
    const limit = Date.now() - keepDays * 864e5;
    for (const b of listBackups()) {
      if (['auto', 'antes-restaurar'].includes(b.kind) && new Date(b.created_at).getTime() < limit) deleteBackup(b.name);
    }
  } catch (e) {
    console.error('Copia automática:', e.message);
  }
}
function startScheduler() {
  setTimeout(autoBackupTick, 60e3).unref();
  setInterval(autoBackupTick, 30 * 60e3).unref();
}

module.exports = { createBackup, listBackups, backupPath, deleteBackup, saveUploaded, restoreBackup, startScheduler, autoBackupTick, BACKUP_DIR };
