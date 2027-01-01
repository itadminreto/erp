'use strict';
// Texto de un PDF con pdftotext (poppler-utils) SIN bloquear el servidor: proceso aparte, asíncrono, con prioridad baja,
// tiempo máximo y tamaño de salida acotado. (Con spawnSync, mientras pdftotext trabaja se para todo Node: nadie
// puede entrar ni cargar nada.) Devuelve '' si no se puede leer o no hay pdftotext.
const { spawn } = require('child_process');
const fs = require('fs');

const NICE = ['/usr/bin/nice', '/bin/nice'].find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } });
let running = 0; const queue = [];
const MAX_PARALLEL = 2; // como mucho dos a la vez: el resto espera su turno
const MAX_OUT = 8 * 1024 * 1024;

function runOne(buf, { layout = false, timeout = 30000 } = {}) {
  return new Promise((resolve) => {
    const args = ['-q', ...(layout ? ['-layout'] : []), '-', '-'];
    let p;
    try { p = NICE ? spawn(NICE, ['-n', '15', 'pdftotext', ...args]) : spawn('pdftotext', args); } catch { return resolve(''); }
    const chunks = []; let size = 0; let done = false;
    const finish = (out) => { if (done) return; done = true; clearTimeout(t); resolve(out); };
    const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* ya terminado */ } finish(''); }, timeout);
    p.stdout.on('data', (c) => { size += c.length; if (size > MAX_OUT) { try { p.kill('SIGKILL'); } catch { /* nada */ } return finish(''); } chunks.push(c); });
    p.on('error', () => finish(''));
    p.on('close', (code) => finish(code === 0 ? Buffer.concat(chunks).toString('utf8') : ''));
    p.stdin.on('error', () => { /* pdftotext cerró antes de leerlo todo */ });
    p.stdin.end(buf);
  });
}

/** Texto del PDF (o ''). `layout`: conserva las columnas (para leer facturas). */
async function pdfToText(buf, opts = {}) {
  if (running >= MAX_PARALLEL) await new Promise((r) => queue.push(r));
  running++;
  try { return await runOne(buf, opts); } finally { running--; const next = queue.shift(); if (next) next(); }
}

module.exports = { pdfToText };
