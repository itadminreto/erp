'use strict';
// Peticiones internas: el propio servidor llama a su API «como» un usuario (p. ej. el buzón de correo guarda una multa
// en Documentos del vehículo con los mismos permisos, avisos, auditoría y comprobaciones que si lo hiciera esa persona).
// Van por un servidor HTTP propio, solo en 127.0.0.1 y en un puerto aleatorio; la cabecera de usuario solo se acepta
// en las conexiones de ESE servidor (las que llegan por el puerto normal la ignoran), con un token de un solo uso.
const http = require('http');
const crypto = require('crypto');

let srv = null;
let base = null;
let starting = null;
const tokens = new Map(); // token → { userId, exp }

async function ensure() {
  if (base) return base;
  if (!starting) {
    starting = new Promise((resolve, reject) => {
      const s = http.createServer(require('./index'));
      s.on('error', reject);
      s.listen(0, '127.0.0.1', () => { s.unref(); srv = s; base = `http://127.0.0.1:${s.address().port}`; resolve(base); });
    }).finally(() => { starting = null; });
  }
  return starting;
}

/** ¿Es una petición interna válida? Devuelve el id del usuario o null. El token se gasta al usarlo. */
function userOf(req) {
  if (!srv || !req.socket || req.socket.server !== srv) return null;
  const t = String(req.headers['x-erp-internal'] || '');
  const hit = t && tokens.get(t);
  if (!hit) return null;
  tokens.delete(t);
  return hit.exp > Date.now() ? hit.userId : null;
}

/**
 * Llama a la API como el usuario userId, en la empresa companyId.
 * opts.json: cuerpo JSON; opts.file: { buffer, name, mime, field } para un formulario con un archivo.
 * Devuelve { status, body }.
 */
async function call(userId, companyId, method, path, opts = {}) {
  const b = await ensure();
  const t = crypto.randomBytes(24).toString('base64url');
  tokens.set(t, { userId, exp: Date.now() + 120e3 });
  for (const [k, v] of tokens) if (v.exp < Date.now()) tokens.delete(k);
  const headers = { 'x-erp-internal': t, 'X-Requested-With': 'erp', 'X-Company-Id': String(companyId || '') };
  let body;
  if (opts.file) {
    const fd = new FormData();
    fd.append(opts.file.field || 'imagen', new Blob([opts.file.buffer], { type: opts.file.mime || 'application/octet-stream' }), opts.file.name || 'documento');
    body = fd;
  } else if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  }
  try {
    const r = await fetch(b + path, { method, headers, body, signal: AbortSignal.timeout(opts.timeout || 120e3) });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, body: j };
  } finally { tokens.delete(t); }
}

function close() { if (srv) { srv.close(); srv = null; base = null; } }

module.exports = { call, userOf, close };
