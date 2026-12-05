'use strict';
// Retención de la auditoría (historial de cambios, accesos…): la tabla crece sin parar. Si en Ajustes se indica
// «guardar N meses», cada noche lo anterior se pasa a un archivo comprimido (<datos>/auditoria/*.jsonl.gz, una línea
// JSON por registro, se puede abrir con cualquier editor tras descomprimirlo) y se borra de la base de datos.
// Por defecto (0) no se borra nunca nada. Los archivos se pueden descargar desde Ajustes y entran en la copia completa.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { all, get, run, DATA_DIR } = require('./db');

const DIR = () => path.join(DATA_DIR, 'auditoria');
const NAME_RE = /^auditoria-[0-9a-z-]+\.jsonl\.gz$/;
const BATCH = 2000;
let running = null;

async function keepMonths() {
  const r = await get("SELECT value FROM settings WHERE `key` = 'audit_keep_months'");
  return Math.max(0, Math.min(240, Number(r && r.value) || 0));
}

/** Archiva y borra lo anterior a `months` meses. Devuelve { archived, file }. */
function archive(months) {
  if (running) return running;
  running = (async () => {
    const m = months === undefined ? await keepMonths() : Math.max(0, Number(months) || 0);
    if (!m) return { archived: 0, file: null };
    const cut = await get('SELECT DATE_FORMAT(UTC_TIMESTAMP() - INTERVAL ? MONTH, \'%Y-%m-%d\') d', m);
    const first = await get('SELECT COUNT(*) n FROM audit_log WHERE ts < ?', cut.d);
    if (!Number(first.n)) return { archived: 0, file: null };
    fs.mkdirSync(DIR(), { recursive: true, mode: 0o750 });
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const name = `auditoria-hasta-${cut.d}-${stamp}.jsonl.gz`.toLowerCase();
    const tmp = path.join(DIR(), `.${name}.tmp`);
    const gz = zlib.createGzip({ level: 9 });
    const out = fs.createWriteStream(tmp, { mode: 0o640 });
    gz.pipe(out);
    const done = new Promise((ok, ko) => { out.on('finish', ok); out.on('error', ko); gz.on('error', ko); });
    let lastId = 0, n = 0; const ids = [];
    for (;;) {
      const rows = await all(`SELECT * FROM audit_log WHERE ts < ? AND id > ? ORDER BY id LIMIT ${BATCH}`, cut.d, lastId);
      if (!rows.length) break;
      for (const r of rows) {
        if (!gz.write(JSON.stringify(r) + '\n')) await new Promise((ok) => gz.once('drain', ok));
        ids.push(r.id);
      }
      lastId = rows[rows.length - 1].id; n += rows.length;
    }
    gz.end();
    await done;
    fs.renameSync(tmp, path.join(DIR(), name));
    // solo se borra una vez escrito el archivo
    for (let i = 0; i < ids.length; i += BATCH) {
      const part = ids.slice(i, i + BATCH);
      await run(`DELETE FROM audit_log WHERE id IN (${part.map(() => '?').join(',')})`, ...part);
    }
    console.log(`Auditoría: ${n} registro(s) anteriores al ${cut.d} archivados en ${name}`);
    return { archived: n, file: name };
  })().finally(() => { running = null; });
  return running;
}

function listArchives() {
  try {
    return fs.readdirSync(DIR()).filter((f) => NAME_RE.test(f)).map((f) => {
      const st = fs.statSync(path.join(DIR(), f));
      return { name: f, size: st.size, created_at: st.mtime.toISOString() };
    }).sort((a, b) => b.name.localeCompare(a.name));
  } catch { return []; }
}
function archivePath(name) {
  if (!NAME_RE.test(String(name))) return null;
  const p = path.join(DIR(), name);
  return fs.existsSync(p) ? p : null;
}

let timer = null;
function start() {
  clearInterval(timer);
  const tick = () => {
    archive().catch((e) => console.error('Retención de la auditoría:', e.message));
    run('DELETE FROM client_ops WHERE created_at < UTC_TIMESTAMP() - INTERVAL 60 DAY').catch(() => {}); // altas sin conexión ya enviadas
  };
  setTimeout(tick, 60e3).unref();
  timer = setInterval(tick, 24 * 3600e3); timer.unref();
}

module.exports = { archive, listArchives, archivePath, keepMonths, start, NAME_RE };
