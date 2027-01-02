'use strict';
// Registro de errores del servidor en un archivo propio (además de la salida normal del servicio):
// <DATA_DIR>/logs/errores.log, una línea JSON por error o aviso. Al pasar de 5 MB se rota (errores.log.1 … .4),
// así nunca ocupa más de unos 25 MB. El super admin lo ve en Sistema → «Errores del servidor».
const fs = require('fs');
const path = require('path');
const util = require('util');

const MAX = 5 * 1024 * 1024, KEEP = 4;
let dir = null, file = null, installed = false;
const recent = []; // últimos en memoria (para el contador de 24 h sin leer el archivo)

function setup(dataDir) {
  dir = path.join(dataDir, 'logs');
  file = path.join(dir, 'errores.log');
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o750 }); } catch { /* nada */ }
}

function rotate() {
  try {
    if (fs.statSync(file).size < MAX) return;
    for (let i = KEEP; i >= 1; i--) {
      const from = i === 1 ? file : `${file}.${i - 1}`;
      if (fs.existsSync(from)) fs.renameSync(from, `${file}.${i}`);
    }
  } catch { /* aún no existe */ }
}

/** Quita lo que no debe quedar en un registro (contraseñas en URLs de conexión, cabeceras de autorización). */
const scrub = (s) => String(s)
  .replace(/(\/\/[^:\s/]+:)[^@\s]+@/g, '$1***@')
  .replace(/(authorization|password|pass|secret|token)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1$2***')
  .replace(/erpk_[A-Za-z0-9_-]+/g, 'erpk_***')
  .slice(0, 8000);

function write(level, msg, extra = {}) {
  const entry = { ts: new Date().toISOString(), level, msg: scrub(msg), ...extra };
  recent.push({ ts: Date.now(), level });
  while (recent.length > 5000 || (recent.length && recent[0].ts < Date.now() - 864e5)) recent.shift();
  if (!file) return;
  try { rotate(); fs.appendFileSync(file, JSON.stringify(entry) + '\n', { mode: 0o640 }); } catch { /* sin disco: no se puede hacer nada */ }
}

/** Engancha console.error / console.warn y los errores no capturados. Una sola vez. */
function install(dataDir) {
  setup(dataDir);
  if (installed) return;
  installed = true;
  const fmt = (args) => util.formatWithOptions({ depth: 4, breakLength: Infinity }, ...args);
  const origErr = console.error.bind(console), origWarn = console.warn.bind(console);
  // los avisos del propio Node («(node:123) [X] Warning: … experimental», «DeprecationWarning») no son errores del ERP
  const nodeWarning = (m) => /^\(node:\d+\) (\[[\w-]+\] )?\w*Warning:/.test(m);
  console.error = (...a) => { origErr(...a); const m = fmt(a); write(nodeWarning(m) ? 'warn' : 'error', m, stackOf(a)); };
  console.warn = (...a) => { origWarn(...a); write('warn', fmt(a)); };
  process.on('unhandledRejection', (e) => { console.error('Promesa rechazada sin capturar:', e); });
}
const stackOf = (args) => { const e = args.find((x) => x instanceof Error); return e && e.stack ? { stack: scrub(e.stack).split('\n').slice(0, 12).join('\n') } : {}; };

/** Error de una petición (500): con ruta y usuario, sin el cuerpo. */
function requestError(req, e) {
  write('error', e && e.message ? e.message : String(e), { ...stackOf([e]), method: req.method, path: req.originalUrl.split('?')[0], user: req.user ? req.user.id : null });
}

/** Últimas entradas (las más recientes primero), leyendo el archivo actual y, si hace falta, los rotados. */
function tail({ limit = 200, level = '' } = {}) {
  const out = [];
  if (!file) return out;
  for (const f of [file, ...Array.from({ length: KEEP }, (_, i) => `${file}.${i + 1}`)]) {
    let txt; try { txt = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const lines = txt.split('\n').filter(Boolean).reverse();
    for (const l of lines) {
      let e; try { e = JSON.parse(l); } catch { continue; }
      if (level && e.level !== level) continue;
      out.push(e);
      if (out.length >= limit) return out;
    }
  }
  return out;
}
const count24h = (level = 'error') => recent.filter((x) => x.level === level && x.ts > Date.now() - 864e5).length;
const filePath = () => file;
function clearLog() { if (!file) return; for (const f of [file, ...Array.from({ length: KEEP }, (_, i) => `${file}.${i + 1}`)]) { try { fs.unlinkSync(f); } catch { /* nada */ } } recent.length = 0; }

module.exports = { install, write, requestError, tail, count24h, filePath, clearLog, scrub };
