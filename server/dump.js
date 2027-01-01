'use strict';
// Volcado de la base de datos por flujo (fila a fila, sin cargarlo todo en memoria): sirve para las copias de seguridad
// y para llevar la aplicación a otro servidor. Formato: JSON por líneas comprimido (.json.gz):
//   1ª línea: cabecera { format: 'erp-dump', mode, tables, counts, ... }
//   resto:    { t: 'tabla', r: { fila } }   (los binarios van como { $b: base64 })
// Con «clave de traslado», las contraseñas y secretos se descifran con la clave de este servidor y se vuelven a cifrar
// con la del traslado, para que el servidor nuevo (que tiene otra APP_SECRET) pueda recuperarlos.
const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');
const crypto = require('crypto');
const { once } = require('events');
const { pool, all, run, tx, BACKUP_TABLES, assignMissingNumbers, syncCounters } = require('./db');
const { encrypt, decrypt } = require('./crypto');

const FORMAT = 'erp-dump';
const CANARY = 'erp-backup-canary';
/** Los datos del día a día; el resto (empresas, centros, usuarios, roles, apps, campos, listas, avisos, informes, ajustes) es la estructura. */
// stores va con los datos: con «solo la estructura» el destino se queda con su propio almacén de archivos
const DATA_TABLES = ['records', 'record_files', 'blobs', 'stores', 'record_transfers', 'record_counters', 'notifications', 'notify_sent', 'due_done', 'share_links', 'audit_log', 'qr_tokens', 'qr_inputs', 'mail_log', 'mail_docs', 'chat_conversations', 'chat_members', 'chat_messages', 'chat_files', 'oficial_notices',
  'tpv_counters', 'tpv_chain', 'tpv_sessions', 'tpv_tickets', 'tpv_lines', 'tpv_payments'];
const STRUCTURE_TABLES = BACKUP_TABLES.filter((t) => !DATA_TABLES.includes(t));
const tablesFor = (mode) => (mode === 'structure' ? STRUCTURE_TABLES : BACKUP_TABLES);
const httpError = (status, msg, extra = {}) => Object.assign(new Error(msg), { status, ...extra });

// ---------- clave de traslado ----------
const ENC = 'enc:v1:';
const MIG = 'mig:v1:';
const TRANSFER_CHECK = 'erp-transfer-check';
const transferKey = (pass, salt) => crypto.scryptSync(String(pass), Buffer.from(salt, 'base64'), 32);
function mEncrypt(key, plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return MIG + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
function mDecrypt(key, value) {
  const buf = Buffer.from(String(value).slice(MIG.length), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
}
/** Aplica `fn` a los valores cifrados (con `prefix`) de un texto: el propio valor o los de dentro de un JSON (p. ej. records.data). */
function mapSecrets(v, prefix, fn) {
  if (typeof v !== 'string' || !v.includes(prefix)) return v;
  if (v.startsWith(prefix)) return fn(v);
  let obj; try { obj = JSON.parse(v); } catch { return v; }
  const walk = (x) => (typeof x === 'string' ? (x.startsWith(prefix) ? fn(x) : x) : Array.isArray(x) ? x.map(walk)
    : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)])) : x);
  return JSON.stringify(walk(obj));
}

// ---------- escribir ----------
const encodeRow = (row) => {
  const o = {};
  for (const [k, v] of Object.entries(row)) o[k] = Buffer.isBuffer(v) ? { $b: v.toString('base64') } : v;
  return o;
};

/**
 * Escribe un volcado comprimido en el flujo `out` (un archivo o la respuesta HTTP del traslado directo).
 * mode: 'full' (todo) o 'structure' (sin registros, archivos ni auditoría). pass: clave de traslado (opcional).
 * onProgress({ table, done, total }).
 */
async function writeDumpTo(out, { mode = 'full', kind = 'backup', pass = null, onProgress = () => {} } = {}) {
  const tables = tablesFor(mode);
  const conn = await pool.getConnection();
  let closed = false;
  const gz = zlib.createGzip({ level: 6 });
  const ended = new Promise((resolve, reject) => {
    gz.on('error', reject); out.on('error', reject);
    out.on('finish', resolve);
    // el otro extremo se ha ido (p. ej. se corta la red en el traslado directo)
    out.on('close', () => { if (!out.writableFinished) { closed = true; gz.emit('drain'); reject(Object.assign(new Error('Conexión cortada'), { status: 499 })); } });
  });
  ended.catch(() => {});
  gz.pipe(out);
  try {
    // foto coherente de toda la base de datos aunque se siga trabajando mientras tanto
    await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    const counts = {};
    for (const t of tables) counts[t] = Number((await conn.query(`SELECT COUNT(*) n FROM \`${t}\``))[0].n);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const pkg = require('../package.json');
    const header = { format: FORMAT, version: 2, kind, mode, app_version: pkg.version, created_at: new Date().toISOString(), tables, counts, canary: encrypt(CANARY) };
    let key = null;
    if (pass) {
      const salt = crypto.randomBytes(16).toString('base64');
      key = transferKey(pass, salt);
      header.transfer = { salt, check: mEncrypt(key, TRANSFER_CHECK) };
    }
    const write = async (obj) => {
      if (closed) throw Object.assign(new Error('Conexión cortada'), { status: 499 });
      if (!gz.write(JSON.stringify(obj) + '\n')) await once(gz, 'drain');
    };
    await write(header);
    let done = 0;
    for (const t of tables) {
      onProgress({ table: t, done, total });
      // sin las columnas calculadas (índices de fechas): se regeneran solas en el destino
      const cols = (await conn.query(`SHOW COLUMNS FROM \`${t}\``)).filter((c) => !/VIRTUAL|STORED|GENERATED/i.test(c.Extra || '')).map((c) => '`' + c.Field + '`');
      const stream = conn.queryStream(`SELECT ${cols.join(', ')} FROM \`${t}\``);
      try {
        for await (const row of stream) {
          const r = encodeRow(row);
          if (key) {
            // los secretos cifrados con la clave de este servidor pasan a la clave del traslado
            for (const k of Object.keys(r)) r[k] = mapSecrets(r[k], ENC, (x) => { try { return mEncrypt(key, decrypt(x)); } catch { return ''; } });
          }
          await write({ t, r });
          if (++done % 2000 === 0) onProgress({ table: t, done, total });
        }
      } catch (e) { stream.destroy(); throw e; }
    }
    gz.end();
    await ended;
    onProgress({ table: '', done, total });
    return { header, total };
  } catch (e) {
    gz.destroy(); out.destroy();
    throw e;
  } finally {
    try { await conn.query('COMMIT'); } catch { /* nada */ }
    try { conn.release(); } catch { /* nada */ }
  }
}
/** Escribe un volcado en un archivo (primero como .part: si algo falla no queda un archivo a medias). */
async function writeDump(file, opts = {}) {
  const tmp = `${file}.part`;
  try {
    const r = await writeDumpTo(fs.createWriteStream(tmp, { mode: 0o600 }), opts);
    fs.renameSync(tmp, file);
    return r;
  } catch (e) { try { fs.unlinkSync(tmp); } catch { /* nada */ } throw e; }
}

// ---------- leer ----------
/** Cabecera de un archivo .gz (su primera línea) sin descomprimirlo entero. */
function peekHeader(file) {
  return new Promise((resolve, reject) => {
    const src = fs.createReadStream(file); const gun = zlib.createGunzip();
    let buf = ''; let done = false;
    const finish = (err, val) => { if (done) return; done = true; src.destroy(); gun.destroy(); err ? reject(err) : resolve(val); };
    const bad = () => finish(httpError(400, 'El archivo no es una copia ni un paquete de esta aplicación (.json.gz)'));
    src.on('error', bad); gun.on('error', bad);
    gun.on('data', (d) => {
      buf += d.toString('utf8');
      const i = buf.indexOf('\n');
      if (i >= 0) return decide(buf.slice(0, i));
      if (buf.length > 64 * 1024) { // la primera «línea» es enorme: copia antigua (un único JSON)
        return finish(null, /^\s*\{\s*"format"\s*:\s*"erp-backup"/.test(buf) ? { legacy: true } : null);
      }
    });
    gun.on('end', () => decide(buf));
    function decide(line) {
      let h; try { h = JSON.parse(line); } catch { return finish(null, /^\s*\{\s*"format"\s*:\s*"erp-backup"/.test(line) ? { legacy: true } : null); }
      if (h && h.format === FORMAT) return finish(null, h);
      if (h && h.format === 'erp-backup') return finish(null, { legacy: true });
      return finish(null, null);
    }
    src.pipe(gun);
  });
}

/** Filas del archivo, una a una: { t, r }. Admite el formato antiguo de copias (un único JSON, se carga en memoria). */
async function* rowsOf(file, header) {
  if (header.legacy) {
    const doc = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
    for (const t of Object.keys(doc.tables || {})) for (const r of doc.tables[t] || []) yield { t, r };
    return;
  }
  const gun = zlib.createGunzip(); let err = null;
  const rl = readline.createInterface({ input: fs.createReadStream(file).pipe(gun), crlfDelay: Infinity });
  gun.on('error', (e) => { err = e; rl.close(); });
  let first = true;
  for await (const line of rl) {
    if (!line.trim()) continue;
    if (first) { first = false; continue; }
    let row; try { row = JSON.parse(line); } catch { err = new Error('línea dañada'); break; }
    yield row;
  }
  if (err) throw httpError(400, 'El archivo está dañado o incompleto (se ha cortado la descarga o la copia)');
}

/** Lee la cabecera y la valida. Para el formato antiguo, la reconstruye. */
async function readHeader(file) {
  const h = await peekHeader(file);
  if (!h) throw httpError(400, 'El archivo no es una copia ni un paquete de esta aplicación');
  if (!h.legacy) return h;
  let doc;
  try { doc = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8')); } catch { throw httpError(400, 'El archivo no es una copia de seguridad válida (.json.gz)'); }
  if (!doc || doc.format !== 'erp-backup' || !doc.tables) throw httpError(400, 'El archivo no es una copia de seguridad de esta aplicación');
  const counts = Object.fromEntries(Object.entries(doc.tables).map(([t, rows]) => [t, Array.isArray(rows) ? rows.length : 0]));
  return { legacy: true, format: 'erp-backup', mode: 'full', kind: 'backup', created_at: doc.created_at, app_version: doc.app_version, tables: Object.keys(doc.tables), counts, canary: doc.canary };
}

const sameSecret = (h) => { try { return decrypt(h.canary) === CANARY; } catch { return false; } };
/** ¿La clave de traslado es la buena? */
function checkPass(h, pass) {
  if (!h.transfer) return true;
  try { return mDecrypt(transferKey(pass, h.transfer.salt), h.transfer.check) === TRANSFER_CHECK; } catch { return false; }
}

// ---------- aplicar ----------
const decodeVal = (v) => {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if (typeof v.$b === 'string') return Buffer.from(v.$b, 'base64');
    if (v.type === 'Buffer' && Array.isArray(v.data)) return Buffer.from(v.data); // copias antiguas
  }
  return v;
};

/**
 * Sustituye los datos de este servidor por los del archivo.
 *  · mode 'full': todo lo que trae el archivo.
 *  · mode 'structure': solo la estructura; los registros, archivos y auditoría de este servidor se vacían
 *    (la estructura nueva no casaría con ellos).
 * pass: clave de traslado (si el paquete la lleva). Sin ella (dropSecrets), las contraseñas guardadas quedan vacías.
 */
async function applyDump(file, { mode = 'full', pass = null, dropSecrets = false, force = false, keepSessions = false, onProgress = () => {} } = {}) {
  const h = await readHeader(file);
  if (mode === 'full' && h.mode === 'structure') throw httpError(400, 'El paquete solo trae la estructura: no se pueden pasar todos los datos');
  let key = null;
  if (h.transfer) {
    if (pass) {
      if (!checkPass(h, pass)) throw httpError(400, 'La clave del traslado no es correcta', { code: 'bad_pass' });
      key = transferKey(pass, h.transfer.salt);
    } else if (!dropSecrets) throw httpError(400, 'Indica la clave del traslado (o pasa los datos sin las contraseñas guardadas)', { code: 'need_pass' });
  } else if (!sameSecret(h) && !force) {
    throw httpError(409, 'La copia se hizo con otra clave APP_SECRET: las contraseñas guardadas no se podrán leer.', { code: 'secret_mismatch' });
  }
  const wanted = new Set(tablesFor(mode));
  const total = [...wanted].reduce((a, t) => a + (h.counts[t] || 0), 0);
  const counts = {};
  let done = 0;
  await tx(async () => {
    await run('SET FOREIGN_KEY_CHECKS = 0');
    try {
      // se vacía todo (también los datos al pasar solo la estructura) y se rellena con lo del archivo
      for (const t of BACKUP_TABLES) await run(`DELETE FROM \`${t}\``);
      const colsOf = {};
      let cur = null, batch = [], bytes = 0, keys = [];
      const flush = async () => {
        if (!batch.length || !keys.length) { batch = []; bytes = 0; return; }
        const ph = `(${keys.map(() => '?').join(',')})`;
        await run(`INSERT INTO \`${cur}\` (${keys.map((k) => '`' + k + '`').join(',')}) VALUES ${batch.map(() => ph).join(',')}`,
          ...batch.flatMap((r) => keys.map((k) => (r[k] === undefined ? null : r[k]))));
        batch = []; bytes = 0;
      };
      for await (const { t, r } of rowsOf(file, h)) {
        if (!wanted.has(t)) continue;
        if (t !== cur) {
          await flush();
          cur = t; keys = null;
          onProgress({ table: t, done, total });
        }
        if (!colsOf[t]) colsOf[t] = new Set((await all(`SHOW COLUMNS FROM \`${t}\``)).filter((c) => !/VIRTUAL|STORED|GENERATED/i.test(c.Extra || '')).map((c) => c.Field));
        const cols = colsOf[t];
        // copias antiguas: la cuenta corriente del centro iba en la columna centers.iban
        if (t === 'centers' && !cols.has('iban') && r.iban) { const x = r.extra ? JSON.parse(r.extra) : {}; x.iban = r.iban; r.extra = JSON.stringify(x); }
        const row = {};
        for (const [k, v] of Object.entries(r)) {
          if (!cols.has(k)) continue;
          let val = decodeVal(v);
          if (h.transfer) val = mapSecrets(val, MIG, (x) => { if (!key) return ''; try { return encrypt(mDecrypt(key, x)); } catch { return ''; } });
          row[k] = val;
        }
        if (!keys) keys = Object.keys(row);
        // las filas de una misma tabla tienen las mismas columnas; si alguna trae otras, va en su propio lote
        const rk = Object.keys(row);
        if (rk.length !== keys.length || rk.some((k, i) => k !== keys[i])) { await flush(); keys = rk; }
        const size = JSON.stringify(r).length;
        if (batch.length && (bytes + size > 4e6 || batch.length >= 500)) await flush();
        batch.push(row); bytes += size;
        counts[t] = (counts[t] || 0) + 1;
        if (++done % 2000 === 0) onProgress({ table: t, done, total });
      }
      await flush();
      if (!keepSessions) await run('DELETE FROM sessions'); // réplica: quien la esté mirando no tiene que volver a entrar
    } finally {
      await run('SET FOREIGN_KEY_CHECKS = 1');
    }
  });
  await assignMissingNumbers(); // copias anteriores a la numeración por app
  await syncCounters(); // la numeración sigue donde iba (las copias antiguas no traían los contadores)
  await require('./storage').afterRestore(); // almacén de archivos activo, carpetas de red montadas…
  onProgress({ table: '', done, total });
  return { counts, header: h, same_secret: sameSecret(h) };
}

module.exports = { writeDump, writeDumpTo, applyDump, readHeader, checkPass, sameSecret, STRUCTURE_TABLES, DATA_TABLES, tablesFor, FORMAT,
  // para la réplica incremental (syncdelta.js)
  encodeRow, decodeVal, mapSecrets, mEncrypt, mDecrypt, transferKey, ENC, MIG, CANARY, TRANSFER_CHECK };
