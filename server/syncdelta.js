'use strict';
// Réplica incremental: en vez de traerse toda la base de datos en cada sincronización, la réplica solo recibe
// los «bloques» de filas que han cambiado desde la última vez.
//
//  · Cada tabla se parte en bloques por su clave primaria: las de id numérico, de 500 en 500 ids; las de clave
//    de texto o compuesta, en 256 grupos según la huella de la clave.
//  · El principal calcula una huella de cada bloque (número de filas + suma y XOR de la huella de cada fila),
//    dentro de una foto coherente de la base de datos.
//  · La réplica guarda las huellas que le dio el principal la última vez (<datos>/replica-estado.json) y se las
//    manda; el principal devuelve solo los bloques cuya huella ha cambiado y los que ya no existen (borrados).
//  · La réplica borra esos bloques y los rellena con lo recibido, todo en una transacción.
// Así detecta altas, cambios y también borrados (sin necesidad de fechas de modificación ni «lápidas»).
// Una vez por semana, al cambiar de versión o de principal, o si se pide, se hace una sincronización completa.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const crypto = require('crypto');
const { once } = require('events');
const { pool, all, run, tx, BACKUP_TABLES, DATA_DIR, assignMissingNumbers, syncCounters } = require('./db');
const { encrypt, decrypt } = require('./crypto');
const dump = require('./dump');

const FORMAT = 'erp-delta';
const INT_CHUNK = 500;
const FULL_EVERY_MS = 7 * 864e5;
const STATE_FILE = () => path.join(DATA_DIR, 'replica-estado.json');
const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const q = (c) => '`' + String(c).replace(/`/g, '') + '`';
const IDENT = /^[A-Za-z0-9_]{1,64}$/;

// ---------- bloques ----------
async function tableSpec(conn, t) {
  const cols = (await conn.query(`SHOW COLUMNS FROM ${q(t)}`)).filter((c) => !/VIRTUAL|STORED|GENERATED/i.test(c.Extra || ''));
  const pk = cols.filter((c) => c.Key === 'PRI').map((c) => c.Field);
  const intPk = pk.length === 1 && /^(tiny|small|medium|big)?int/i.test(cols.find((c) => c.Field === pk[0]).Type);
  return { cols: cols.map((c) => c.Field), spec: pk.length ? (intPk ? { kind: 'int', pk, size: INT_CHUNK } : { kind: 'md5', pk }) : { kind: 'all', pk: [] } };
}
/** Expresión SQL del bloque de una fila. */
function chunkExpr(spec) {
  if (spec.kind === 'int') return `FLOOR(${q(spec.pk[0])} / ${Number(spec.size)})`;
  if (spec.kind === 'md5') return `LEFT(MD5(CONCAT_WS(0x1f, ${spec.pk.map(q).join(', ')})), 2)`;
  return "'0'";
}
/** Condición SQL (y parámetros) que abarca esos bloques. */
function chunkWhere(spec, chunks) {
  if (spec.kind === 'int') {
    const size = Number(spec.size);
    return { sql: chunks.map(() => `(${q(spec.pk[0])} >= ? AND ${q(spec.pk[0])} < ?)`).join(' OR '), params: chunks.flatMap((c) => [Number(c) * size, (Number(c) + 1) * size]) };
  }
  if (spec.kind === 'md5') return { sql: `${chunkExpr(spec)} IN (${chunks.map(() => '?').join(',')})`, params: chunks.map(String) };
  return { sql: '1 = 1', params: [] };
}
/** Huellas de los bloques de una tabla: { bloque: 'filas.suma.xor' }. */
async function manifestOf(conn, t, spec, cols) {
  const rowHash = `MD5(CONCAT_WS(0x1f, ${cols.map((c) => `COALESCE(${q(c)}, 0x00)`).join(', ')}))`;
  const rows = await conn.query(`SELECT c, COUNT(*) n, SUM(CONV(LEFT(m, 8), 16, 10)) s, BIT_XOR(CAST(CONV(SUBSTRING(m, 9, 15), 16, 10) AS UNSIGNED)) x
    FROM (SELECT ${chunkExpr(spec)} c, ${rowHash} m FROM ${q(t)}) z GROUP BY c`);
  const out = {};
  for (const r of rows) out[String(r.c)] = `${r.n}.${String(r.s).replace(/\.0+$/, '')}.${r.x}`;
  return out;
}

// ---------- en el principal ----------
/**
 * Escribe en `out` (comprimido, una línea JSON por elemento) lo que la réplica necesita:
 * cabecera (con las huellas de todos los bloques), y por cada tabla con cambios { t, del: [bloques] | '*' }
 * seguido de sus filas { t, r }. `known`: huellas que tiene la réplica. `full`: mandarlo todo.
 */
async function writeDeltaTo(out, { known = {}, full = false, pass }) {
  const conn = await pool.getConnection();
  let closed = false;
  const gz = zlib.createGzip({ level: 6 });
  const ended = new Promise((resolve, reject) => {
    gz.on('error', reject); out.on('error', reject); out.on('finish', resolve);
    out.on('close', () => { if (!out.writableFinished) { closed = true; gz.emit('drain'); reject(Object.assign(new Error('Conexión cortada'), { status: 499 })); } });
  });
  ended.catch(() => {});
  gz.pipe(out);
  const write = async (obj) => {
    if (closed) throw Object.assign(new Error('Conexión cortada'), { status: 499 });
    if (!gz.write(JSON.stringify(obj) + '\n')) await once(gz, 'drain');
  };
  try {
    await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    const specs = {}, manifest = {}, changed = {};
    let rows = 0;
    for (const t of BACKUP_TABLES) {
      const { cols, spec } = await tableSpec(conn, t);
      specs[t] = { ...spec, cols };
      manifest[t] = await manifestOf(conn, t, spec, cols);
      const k = (!full && known && known[t] && typeof known[t] === 'object') ? known[t] : null;
      if (!k) { changed[t] = '*'; continue; }
      const ch = Object.keys(manifest[t]).filter((c) => k[c] !== manifest[t][c]);
      const gone = Object.keys(k).filter((c) => !(c in manifest[t]));
      if (ch.length || gone.length) changed[t] = { send: ch, del: [...ch, ...gone] };
    }
    const salt = crypto.randomBytes(16).toString('base64');
    const key = dump.transferKey(pass, salt);
    const pkg = require('../package.json');
    await write({ format: FORMAT, version: 1, app_version: pkg.version, created_at: new Date().toISOString(), full: !!full,
      specs: Object.fromEntries(Object.entries(specs).map(([t, s]) => [t, { kind: s.kind, pk: s.pk, size: s.size }])),
      manifest, transfer: { salt, check: dump.mEncrypt(key, dump.TRANSFER_CHECK) } });
    for (const [t, c] of Object.entries(changed)) {
      const s = specs[t];
      await write({ t, del: c === '*' ? '*' : c.del });
      const send = c === '*' ? null : c.send;
      if (send && !send.length) continue;
      // de 200 en 200 bloques (para no pasar una consulta enorme)
      const groups = send ? Array.from({ length: Math.ceil(send.length / 200) }, (_, i) => send.slice(i * 200, i * 200 + 200)) : [null];
      for (const g of groups) {
        const w = g ? chunkWhere(s, g) : { sql: '1 = 1', params: [] };
        const stream = conn.queryStream(`SELECT ${s.cols.map(q).join(', ')} FROM ${q(t)} WHERE ${w.sql}`, w.params);
        try {
          for await (const row of stream) {
            const r = dump.encodeRow(row);
            for (const k of Object.keys(r)) r[k] = dump.mapSecrets(r[k], dump.ENC, (x) => { try { return dump.mEncrypt(key, decrypt(x)); } catch { return ''; } });
            await write({ t, r });
            rows++;
          }
        } catch (e) { stream.destroy(); throw e; }
      }
    }
    await write({ end: true, rows });
    gz.end();
    await ended;
    return { rows };
  } catch (e) {
    gz.destroy(); out.destroy();
    throw e;
  } finally {
    try { await conn.query('COMMIT'); } catch { /* nada */ }
    try { conn.release(); } catch { /* nada */ }
  }
}

// ---------- en la réplica ----------
function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE(), 'utf8')); } catch { return null; }
}
function writeState(st) {
  const tmp = STATE_FILE() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(st), { mode: 0o600 });
  fs.renameSync(tmp, STATE_FILE());
}
const clearState = () => { try { fs.unlinkSync(STATE_FILE()); } catch { /* nada */ } };

/** ¿Toca sincronización completa? Devuelve el motivo o null. */
function needsFull(url, force) {
  if (force) return 'pedida a mano';
  const st = readState();
  if (!st || !st.manifest) return 'primera sincronización';
  if (st.url !== url) return 'ha cambiado el servidor principal';
  if (st.app_version !== require('../package.json').version) return 'este servidor se ha actualizado';
  if (!st.full_at || Date.now() - new Date(st.full_at).getTime() > FULL_EVERY_MS) return 'repaso semanal completo';
  return null;
}

async function* linesOf(file) {
  const gun = zlib.createGunzip(); let err = null;
  const rl = readline.createInterface({ input: fs.createReadStream(file).pipe(gun), crlfDelay: Infinity });
  gun.on('error', (e) => { err = e; rl.close(); });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { err = new Error('línea dañada'); break; }
    yield o;
  }
  if (err) throw httpError(502, 'Los cambios han llegado dañados o incompletos (se ha cortado la descarga)');
}

/**
 * Aplica un archivo de cambios recibido del principal.
 * keepSettings: ajustes propios de este servidor que no se tocan. Devuelve { rows, tables, blobs, full }.
 */
async function applyDelta(file, { pass, url, keepSettings = [], dropSettings = [], onProgress = () => {} }) {
  const it = linesOf(file)[Symbol.asyncIterator]();
  const first = await it.next();
  const h = first.value;
  if (!h || h.format !== FORMAT) throw httpError(502, 'El servidor principal no ha enviado cambios válidos');
  const pkg = require('../package.json');
  if (require('./ha').cmpVersion(h.app_version, pkg.version) > 0) throw httpError(400, `El principal tiene una versión más nueva (${h.app_version}): actualiza este servidor (actualizar.sh)`);
  const key = dump.transferKey(pass, h.transfer.salt);
  if (dump.mDecrypt(key, h.transfer.check) !== dump.TRANSFER_CHECK) throw httpError(400, 'La clave de sincronización no coincide');
  const mine = new Set(BACKUP_TABLES);
  const skipKeys = new Set([...keepSettings, ...dropSettings]);
  const res = { rows: 0, tables: {}, blobs: [], full: !!h.full, complete: false };
  await tx(async () => {
    await run('SET FOREIGN_KEY_CHECKS = 0');
    try {
      if (h.full) {
        // completa: se vacía todo lo de esta réplica (menos sus propios ajustes) y se rellena con lo recibido
        for (const t of BACKUP_TABLES) {
          if (t === 'settings') await run(`DELETE FROM settings WHERE \`key\` NOT IN (${keepSettings.map(() => '?').join(',') || "''"})`, ...keepSettings);
          else await run(`DELETE FROM ${q(t)}`);
        }
      }
      const colsOf = {};
      let cur = null, keys = null, batch = [], bytes = 0;
      const flush = async () => {
        if (!batch.length || !keys || !keys.length) { batch = []; bytes = 0; return; }
        const ph = `(${keys.map(() => '?').join(',')})`;
        await run(`INSERT INTO ${q(cur)} (${keys.map(q).join(',')}) VALUES ${batch.map(() => ph).join(',')}`,
          ...batch.flatMap((r) => keys.map((k) => (r[k] === undefined ? null : r[k]))));
        batch = []; bytes = 0;
      };
      for (;;) {
        const { value: o, done } = await it.next();
        if (done) break;
        if (o.end) { res.complete = true; break; }
        if (!mine.has(o.t)) continue;
        const t = o.t;
        if (o.del !== undefined) {
          await flush();
          cur = t; keys = null;
          const spec = h.specs[t];
          if (!spec || !['int', 'md5', 'all'].includes(spec.kind) || !spec.pk.every((c) => IDENT.test(c))) throw httpError(502, `Descripción de la tabla ${t} no válida`);
          res.tables[t] = 0;
          onProgress({ table: t, done: res.rows });
          if (h.full) continue; // ya vaciada
          let w;
          if (o.del === '*') w = { sql: '1 = 1', params: [] };
          else if (Array.isArray(o.del) && o.del.length) w = chunkWhere(spec, o.del.map(String).filter((c) => /^[0-9a-f-]{1,20}$/i.test(c)));
          if (w && w.sql) {
            const extra = t === 'settings' && keepSettings.length ? ` AND \`key\` NOT IN (${keepSettings.map(() => '?').join(',')})` : '';
            await run(`DELETE FROM ${q(t)} WHERE (${w.sql})${extra}`, ...w.params, ...(extra ? keepSettings : []));
          }
          continue;
        }
        if (!o.r) continue;
        if (t !== cur) { await flush(); cur = t; keys = null; }
        if (t === 'settings' && skipKeys.has(o.r.key)) continue;
        if (!colsOf[t]) colsOf[t] = new Set((await all(`SHOW COLUMNS FROM ${q(t)}`)).filter((c) => !/VIRTUAL|STORED|GENERATED/i.test(c.Extra || '')).map((c) => c.Field));
        const row = {};
        for (const [k, v] of Object.entries(o.r)) {
          if (!colsOf[t].has(k)) continue;
          row[k] = dump.mapSecrets(dump.decodeVal(v), dump.MIG, (x) => { try { return encrypt(dump.mDecrypt(key, x)); } catch { return ''; } });
        }
        const rk = Object.keys(row);
        if (!keys) keys = rk;
        if (rk.length !== keys.length || rk.some((k, i) => k !== keys[i])) { await flush(); keys = rk; }
        const size = JSON.stringify(o.r).length;
        if (batch.length && (bytes + size > 4e6 || batch.length >= 500)) await flush();
        batch.push(row); bytes += size;
        if (t === 'blobs' && row.hash) res.blobs.push(row.hash);
        res.tables[t] = (res.tables[t] || 0) + 1;
        if (++res.rows % 2000 === 0) onProgress({ table: t, done: res.rows });
      }
      await flush();
      if (!res.complete) throw httpError(502, 'Los cambios han llegado incompletos (se ha cortado la descarga)');
      if (dropSettings.length) await run(`DELETE FROM settings WHERE \`key\` IN (${dropSettings.map(() => '?').join(',')})`, ...dropSettings);
    } finally {
      await run('SET FOREIGN_KEY_CHECKS = 1');
    }
  });
  if (h.full || 'records' in res.tables) { await assignMissingNumbers(); await syncCounters(); }
  if (h.full || 'stores' in res.tables) await require('./storage').afterRestore();
  const prev = readState();
  writeState({ url, app_version: pkg.version, source_version: h.app_version, at: new Date().toISOString(),
    full_at: h.full ? new Date().toISOString() : (prev && prev.full_at) || null, manifest: h.manifest });
  return res;
}

module.exports = { writeDeltaTo, applyDelta, needsFull, readState, clearState, FORMAT, INT_CHUNK };
