'use strict';
// Cliente del servicio local de lectura de documentos (ocr/servicio.py, en 127.0.0.1).
// Es opcional: si no está instalado o no responde, el ERP oculta el botón de la cámara.
// Las imágenes solo pasan por memoria: no se guardan, ni se escriben en el registro.
const { parseMrz } = require('./mrz');
const { parseDniFront } = require('./dnifrente');

/** Une las cajas que el OCR ha partido en un mismo renglón (la banda «<<<» a veces sale en dos o tres trozos). */
function joinRows(lines) {
  const L = lines.filter((l) => Array.isArray(l.b)).slice().sort((a, b) => a.b[1] - b.b[1]);
  const rows = [];
  for (const l of L) {
    const cy = l.b[1] + l.b[3] / 2;
    const row = rows.find((r) => Math.abs(r.cy - cy) < Math.min(r.h, l.b[3]) * 0.5);
    if (row) row.items.push(l); else rows.push({ cy, h: l.b[3], items: [l] });
  }
  return rows.map((r) => r.items.sort((a, b) => a.b[0] - b.b[0]).map((x) => x.t).join(''));
}

const URL_BASE = () => (process.env.OCR_URL || 'http://127.0.0.1:8765').replace(/\/$/, '');
let cache = { at: 0, ok: false, info: null };
let checking = null;

async function check() {
  try {
    const r = await fetch(`${URL_BASE()}/salud`, { signal: AbortSignal.timeout(3000) });
    const j = await r.json();
    cache = { at: Date.now(), ok: !!(r.ok && j.ok), info: j };
  } catch { cache = { at: Date.now(), ok: false, info: null }; }
  checking = null;
  return cache.ok;
}
/** ¿Está el servicio? Respuesta inmediata con lo último que se sabe (se vuelve a mirar cada 30 s, sin esperar). */
function available() {
  if (Date.now() - cache.at > 30000 && !checking) checking = check();
  return cache.ok;
}
/** Igual, pero esperando la comprobación si es antigua (para la propia lectura y para el estado del sistema). */
async function availableNow() { if (Date.now() - cache.at > 30000) await (checking || (checking = check())); return cache.ok; }

/** Texto de una imagen: [{t, c, b}] y el giro aplicado. */
async function readImage(buf, mode = 'texto') {
  let r;
  try {
    r = await fetch(`${URL_BASE()}/leer?modo=${encodeURIComponent(mode)}`, {
      method: 'POST', body: buf, headers: { 'Content-Type': 'application/octet-stream' }, signal: AbortSignal.timeout(60000),
    });
  } catch (e) {
    cache = { at: Date.now(), ok: false, info: null };
    const err = new Error('El lector de documentos no responde en este servidor'); err.status = 503; throw err;
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const err = new Error(j.error || 'No se pudo leer la imagen'); err.status = r.status === 413 ? 413 : r.status === 400 ? 400 : 502; throw err; }
  return j;
}

/** Documento de identidad (DNI, NIE/TIE, pasaporte): datos de su banda MRZ. */
async function readIdDocument(buf) {
  const res = await readImage(buf, 'mrz');
  const lines = res.lineas || [];
  const mrz = parseMrz(lines.map((l) => l.t)) || parseMrz(joinRows(lines));
  // sin banda: ¿es la cara de delante (la de la foto)?
  const front = mrz ? null : parseDniFront(lines);
  return { mrz: mrz || front, front: !!front, ms: res.ms, lines: lines.length };
}

/** Factura (foto o PDF): texto, códigos QR y de dónde sale el texto (pdf | ocr). */
async function readInvoice(buf) {
  const res = await readImage(buf, 'factura');
  return { lines: res.lineas || [], qr: res.qr || [], source: res.fuente || 'ocr', ms: res.ms };
}

/** Permiso de circulación o ficha técnica (foto o PDF): el texto, renglón a renglón. */
async function readVehicleDoc(buf) {
  const res = await readImage(buf, 'texto');
  return { lines: res.lineas || [], source: res.fuente || 'ocr', ms: res.ms };
}

/** Tarjeta sanitaria (foto): el texto y sus códigos de barras o QR. */
async function readHealthCard(buf) {
  const res = await readImage(buf, 'tarjeta');
  return { lines: res.lineas || [], codes: res.codigos || res.qr || [], ms: res.ms };
}

module.exports = { joinRows, readHealthCard, readVehicleDoc, readInvoice, available, availableNow, readImage, readIdDocument, status: () => ({ ...cache }), reset: () => { cache = { at: 0, ok: false, info: null }; } };
