'use strict';
// País de una IP, con la base gratuita «IP to Country Lite» de DB-IP (CC BY 4.0, https://db-ip.com), en CSV:
// «primera IP,última IP,país». Se descarga sola cada mes (si el servidor tiene salida a download.db-ip.com) o se sube
// a mano en Ajustes. Se carga en memoria: rangos IPv4 en enteros y rangos IPv6 en BigInt, con búsqueda binaria.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const net = require('net');
const readline = require('readline');
const { DATA_DIR } = require('./db');

const DIR = () => path.join(DATA_DIR, 'geoip');
const FILE = () => path.join(DIR(), 'paises.csv.gz');
const URL_BASE = () => process.env.GEOIP_URL || 'https://download.db-ip.com/free/dbip-country-lite-{YYYY-MM}.csv.gz';

let db = null; // { v4s, v4e, v4c, v6s, v6e, v6c, codes, loadedAt, rows, file_date }
let loading = null;

function ip4(ip) { const p = ip.split('.').map(Number); return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3]; }
function ip6(ip) {
  // admite «::ffff:1.2.3.4» y abreviaturas
  let s = ip.toLowerCase();
  const m = s.match(/(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (m) { const n = ip4(m[2]); s = `${m[1]}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`; }
  const [a, b] = s.split('::');
  const A = a ? a.split(':') : [], B = b !== undefined && b ? b.split(':') : [];
  const parts = b === undefined ? A : [...A, ...Array(8 - A.length - B.length).fill('0'), ...B];
  return parts.reduce((acc, x) => (acc << 16n) + BigInt(parseInt(x || '0', 16)), 0n);
}

/** Carga el CSV (gz o no) desde un archivo. */
async function parse(file) {
  const v4 = [], v6 = [];
  const codes = new Map(); const names = [];
  const code = (c) => { if (!codes.has(c)) { codes.set(c, names.length); names.push(c); } return codes.get(c); };
  const raw = fs.createReadStream(file);
  const head = await new Promise((ok) => { const f = fs.openSync(file, 'r'); const b = Buffer.alloc(2); fs.readSync(f, b, 0, 2, 0); fs.closeSync(f); ok(b); });
  const input = head[0] === 0x1f && head[1] === 0x8b ? raw.pipe(zlib.createGunzip()) : raw;
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    const [a, b, c] = line.replace(/"/g, '').split(',');
    if (!a || !b || !/^[A-Z]{2}$/.test(String(c || '').trim())) continue;
    const cc = code(c.trim());
    if (net.isIPv4(a) && net.isIPv4(b)) v4.push([ip4(a), ip4(b), cc]);
    else if (net.isIPv6(a) && net.isIPv6(b)) v6.push([ip6(a), ip6(b), cc]);
  }
  if (v4.length + v6.length < 1) throw new Error('El archivo no tiene rangos de IP con país (¿es el CSV «IP to Country» de DB-IP?)');
  v4.sort((x, y) => x[0] - y[0]); v6.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  return {
    v4s: Uint32Array.from(v4, (r) => r[0]), v4e: Uint32Array.from(v4, (r) => r[1]), v4c: Uint16Array.from(v4, (r) => r[2]),
    v6s: v6.map((r) => r[0]), v6e: v6.map((r) => r[1]), v6c: Uint16Array.from(v6, (r) => r[2]),
    names, rows: v4.length + v6.length, loadedAt: new Date(), file_date: fs.statSync(file).mtime,
  };
}

function load() {
  if (loading) return loading;
  loading = (async () => {
    try { if (fs.existsSync(FILE())) db = await parse(FILE()); } catch (e) { console.warn('GeoIP: no se pudo cargar la base de países:', e.message); }
    finally { loading = null; }
    return db;
  })();
  return loading;
}

function search(starts, ends, x) {
  let lo = 0, hi = starts.length - 1, idx = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (starts[mid] <= x) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
  return idx >= 0 && x <= ends[idx] ? idx : -1;
}

/** País (código ISO de 2 letras) de la IP; null si no se sabe o no hay base cargada. */
function country(ip) {
  if (!db || !ip) return null;
  ip = String(ip).replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, '$1');
  if (net.isIPv4(ip)) { const i = search(db.v4s, db.v4e, ip4(ip)); return i < 0 ? null : db.names[db.v4c[i]]; }
  if (net.isIPv6(ip)) { const i = search(db.v6s, db.v6e, ip6(ip)); return i < 0 ? null : db.names[db.v6c[i]]; }
  return null;
}

const status = () => ({ loaded: !!db, rows: db ? db.rows : 0, file_date: db ? db.file_date : (fs.existsSync(FILE()) ? fs.statSync(FILE()).mtime : null),
  source: 'DB-IP «IP to Country Lite» (CC BY 4.0)' });

/** Guarda un archivo nuevo (de la descarga o subido), lo comprueba y lo carga. */
async function install(buf) {
  fs.mkdirSync(DIR(), { recursive: true });
  const gz = buf[0] === 0x1f && buf[1] === 0x8b ? buf : zlib.gzipSync(buf);
  const tmp = FILE() + '.nuevo';
  fs.writeFileSync(tmp, gz);
  let parsed;
  try { parsed = await parse(tmp); } catch (e) { fs.rmSync(tmp, { force: true }); throw Object.assign(new Error(e.message), { status: 400 }); }
  fs.renameSync(tmp, FILE());
  db = { ...parsed, file_date: new Date() };
  return status();
}

/** Descarga la base del mes (o la del mes anterior, si la de este aún no está publicada). */
async function download() {
  const now = new Date();
  const months = [0, 1].map((k) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - k, 1)); return d.toISOString().slice(0, 7); });
  let last;
  for (const ym of months) {
    const url = URL_BASE().replace('{YYYY-MM}', ym);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!r.ok) { last = new Error(`${url}: HTTP ${r.status}`); continue; }
      return await install(Buffer.from(await r.arrayBuffer()));
    } catch (e) { last = e; }
  }
  throw Object.assign(new Error(`No se pudo descargar la base de países de download.db-ip.com (${last && last.message}). Si el servidor no tiene salida a Internet, súbela a mano.`), { status: 502 });
}

/** Una vez al día: si hace más de 32 días de la última, descarga la nueva (solo si GeoIP está activado). */
function startUpdater(isEnabled) {
  const tick = async () => {
    try {
      if (!(await isEnabled())) return;
      const st = status();
      const age = st.file_date ? (Date.now() - new Date(st.file_date).getTime()) / 864e5 : Infinity;
      if (age > 32) { await download(); console.log('GeoIP: base de países actualizada'); }
    } catch (e) { console.warn('GeoIP:', e.message); }
  };
  setTimeout(tick, 90e3).unref();
  setInterval(tick, 864e5).unref();
}

module.exports = { load, country, status, install, download, startUpdater, ip4, ip6 };
