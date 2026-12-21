'use strict';
// Impresoras de tickets ESC/POS (Epson TM y compatibles: la mayoría de las de 58 y 80 mm) y cajón portamonedas.
// El cajón va conectado a la impresora (conector RJ11/RJ12 «DK») y se abre con la orden ESC p m t1 t2, que aquí se
// puede cambiar por terminal (algunas marcas usan otra orden o el segundo conector).
//
// Formas de conectar la impresora (por terminal, en tpv_terminals.printer):
//   browser  → la del sistema, con el diálogo de imprimir del navegador (el cajón lo abre el controlador)
//   network  → impresora de red: el servidor le manda los bytes al puerto 9100 (RAW)
//   serial   → USB/serie desde Chrome o Edge (Web Serial): el servidor genera los bytes y el navegador los envía
const net = require('net');
const C = require('./tpvcalc');

const DEFAULTS = { mode: 'browser', host: '', port: 9100, width: 48, codepage: 'pc858', drawer: 'cash', drawer_code: '27,112,0,25,250', cut: true, baud: 9600, feed: 4 };
const CODEPAGES = { pc858: 19, pc850: 2, ascii: null };

// caracteres de PC850/PC858 que hacen falta en español (y algunos más); el resto se escribe sin acento
const CP850 = { 'Ç': 0x80, 'ü': 0x81, 'é': 0x82, 'â': 0x83, 'ä': 0x84, 'à': 0x85, 'ç': 0x87, 'ê': 0x88, 'ë': 0x89, 'è': 0x8a, 'ï': 0x8b, 'î': 0x8c,
  'ì': 0x8d, 'Ä': 0x8e, 'É': 0x90, 'ô': 0x93, 'ö': 0x94, 'ò': 0x95, 'û': 0x96, 'ù': 0x97, 'Ö': 0x99, 'Ü': 0x9a, 'á': 0xa0, 'í': 0xa1, 'ó': 0xa2,
  'ú': 0xa3, 'ñ': 0xa4, 'Ñ': 0xa5, 'ª': 0xa6, 'º': 0xa7, '¿': 0xa8, '¡': 0xad, 'Á': 0xb5, 'Â': 0xb6, 'À': 0xb7, 'Ê': 0xd2, 'Ë': 0xd3, 'È': 0xd4,
  'Í': 0xd6, 'Î': 0xd7, 'Ï': 0xd8, 'Ì': 0xde, 'Ó': 0xe0, 'Ô': 0xe2, 'Ò': 0xe3, 'Ú': 0xe9, 'Û': 0xea, 'Ù': 0xeb, '·': 0xfa, '°': 0xf8 };

/** Texto → bytes en la tabla de caracteres elegida. */
function encode(text, codepage) {
  const out = [];
  for (const ch of String(text)) {
    const c = ch.codePointAt(0);
    if (c >= 32 && c < 127) { out.push(c); continue; }
    if (ch === '\n') { out.push(10); continue; }
    if (ch === '€') { if (codepage === 'pc858') out.push(0xd5); else out.push(...Buffer.from('EUR')); continue; }
    if (codepage !== 'ascii' && CP850[ch] !== undefined) { out.push(CP850[ch]); continue; }
    if (ch === '×') { out.push(0x78); continue; }
    if (ch === '−' || ch === '–' || ch === '—') { out.push(0x2d); continue; }
    const plain = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    out.push(...[...plain].map((x) => (x.codePointAt(0) < 127 ? x.codePointAt(0) : 0x3f)));
  }
  return out;
}

/** «27,112,0,25,250», «1B 70 00 19 FA» o «0x1b,0x70…» → bytes. Vacío → la orden de Epson. */
function parseCode(s) {
  const t = String(s ?? '').trim();
  if (!t) return parseCode(DEFAULTS.drawer_code);
  const parts = t.split(/[\s,;]+/).filter(Boolean);
  const hex = parts.every((p) => /^(0x)?[0-9a-f]{2}$/i.test(p)) && parts.some((p) => /[a-f]|^0x/i.test(p) || (p.length === 2 && /^0\d$/.test(p)));
  const bytes = parts.map((p) => (hex || /^0x/i.test(p) ? parseInt(p.replace(/^0x/i, ''), 16) : Number(p)));
  if (!bytes.length || bytes.length > 16 || bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) throw new Error('Código del cajón no válido: escribe los bytes separados por comas (27,112,0,25,250) o en hexadecimal (1B 70 00 19 FA)');
  return bytes;
}

const PRIVATE = [/^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^169\.254\./, /^127\./];
/** Comprueba y completa la configuración de la impresora de un terminal. */
function normalize(p) {
  const x = { ...DEFAULTS, ...(p && typeof p === 'object' ? p : {}) };
  if (!['browser', 'network', 'serial'].includes(x.mode)) throw new Error('Forma de conectar la impresora no válida');
  x.host = String(x.host || '').trim();
  x.port = Number(x.port) || 9100;
  if (x.mode === 'network') {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(x.host) || x.host.split('.').some((n) => Number(n) > 255)) throw new Error('Escribe la dirección IP de la impresora (por ejemplo, 192.168.1.50)');
    if (!PRIVATE.some((r) => r.test(x.host))) throw new Error('La impresora tiene que estar en la red local (192.168.x.x, 10.x.x.x o 172.16-31.x.x)');
    if (!(x.port >= 1024 && x.port <= 65535)) throw new Error('Puerto no válido (las impresoras de tickets usan el 9100)');
  }
  x.width = [32, 42, 48].includes(Number(x.width)) ? Number(x.width) : 48;
  x.codepage = CODEPAGES[x.codepage] !== undefined ? x.codepage : 'pc858';
  x.drawer = ['cash', 'always', 'never'].includes(x.drawer) ? x.drawer : 'cash';
  x.drawer_code = String(x.drawer_code || DEFAULTS.drawer_code).trim().slice(0, 80);
  parseCode(x.drawer_code); // valida
  x.cut = x.cut !== false && x.cut !== 0 && x.cut !== '0';
  x.baud = [9600, 19200, 38400, 57600, 115200].includes(Number(x.baud)) ? Number(x.baud) : 9600;
  x.feed = Math.max(0, Math.min(10, Number(x.feed ?? 4) || 0));
  return { mode: x.mode, host: x.host, port: x.port, width: x.width, codepage: x.codepage, drawer: x.drawer, drawer_code: x.drawer_code, cut: x.cut, baud: x.baud, feed: x.feed };
}

/** Constructor de documentos ESC/POS. */
function doc(cfg) {
  const W = cfg.width; const b = [];
  const raw = (...x) => { b.push(...x.flat()); return api; };
  const text = (s) => raw(encode(s, cfg.codepage));
  const api = {
    raw, text,
    line: (s = '') => text(s + '\n'),
    align: (a) => raw(0x1b, 0x61, { left: 0, center: 1, right: 2 }[a] || 0),
    bold: (on) => raw(0x1b, 0x45, on ? 1 : 0),
    size: (dw, dh) => raw(0x1d, 0x21, (dw ? 0x10 : 0) | (dh ? 0x01 : 0)),
    hr: (ch = '-') => api.line(ch.repeat(W)),
    /** Texto a la izquierda y a la derecha en la misma línea (corta la izquierda si no cabe). */
    lr: (l, r, w = W) => { const rr = String(r); const ll = String(l).slice(0, Math.max(0, w - rr.length - 1)); return api.line(ll + ' '.repeat(Math.max(1, w - ll.length - rr.length)) + rr); },
    wrap: (s, w = W) => { const words = String(s).split(/\s+/); let cur = ''; for (const wd of words) { if ((cur + ' ' + wd).trim().length > w) { if (cur) api.line(cur); cur = wd.slice(0, w); } else cur = (cur + ' ' + wd).trim(); } if (cur) api.line(cur); return api; },
    feed: (n) => raw(0x1b, 0x64, n),
    cut: () => raw(0x1d, 0x56, 0x42, 0x00), // corte parcial dejando un poco de papel
    drawer: () => raw(parseCode(cfg.drawer_code)),
    bytes: () => Buffer.from(b),
  };
  raw(0x1b, 0x40); // reinicio
  if (CODEPAGES[cfg.codepage] !== null) raw(0x1b, 0x74, CODEPAGES[cfg.codepage]);
  return api;
}
const eur = (n, cfg) => `${C.money(n, false)}${cfg.codepage === 'pc858' ? ' €' : ' EUR'}`;
const fmtDT = (utc) => new Date(String(utc).replace(' ', 'T') + 'Z').toLocaleString('es-ES', { timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function finish(d, cfg, { drawer } = {}) {
  if (drawer) d.drawer(); // primero el cajón: se abre mientras sale el papel
  d.feed(cfg.feed);
  if (cfg.cut) d.cut();
  return d.bytes();
}

/** Ticket de venta o devolución (con la apertura del cajón si `drawer`). */
function ticketBytes(t, cfg, { drawer = false, copy = false } = {}) {
  const d = doc(cfg); const W = cfg.width; const co = t.company || {};
  const ret = t.kind === 'return';
  const multi = new Set(t.lines.map((l) => Number(l.vat))).size > 1;
  d.align('center').bold(true).size(true, true).wrap(co.name || '', Math.floor(W / 2)).size(false, false).bold(false);
  if (co.cif) d.line(`NIF ${co.cif}`);
  if (co.address) d.wrap(co.address);
  if (co.phone) d.line(`Tel. ${co.phone}`);
  d.align('left').hr();
  d.align('center').bold(true).line(ret ? 'DEVOLUCIÓN' : 'TICKET').bold(false).align('left');
  if (copy) d.align('center').line('(copia)').align('left');
  d.lr(`Nº ${t.code}`, fmtDT(t.issued_at));
  d.lr(t.terminal_name || '', t.user_name || '');
  if (ret) { d.line(`Ticket de la compra: ${t.original_code || ''}`); if (t.reason) d.wrap(`Motivo: ${t.reason}`); }
  d.hr();
  for (const l of t.lines) {
    d.wrap(l.description);
    const q = `  ${C.qtyText(Math.abs(l.qty))} x ${C.money(l.price, false)}${Number(l.discount) ? ` -${C.qtyText(l.discount)}%` : ''}${multi ? `  IVA ${C.qtyText(l.vat)}%` : ''}`;
    d.lr(q, C.money(l.total, false));
  }
  d.hr();
  d.bold(true).size(false, true).lr(ret ? 'TOTAL DEVUELTO' : 'TOTAL', eur(t.total, cfg)).size(false, false).bold(false);
  for (const p of t.payments || []) {
    d.lr(C.METHODS[p.method] || p.method, C.money(p.amount, false));
    if (p.given !== null && p.given !== undefined) { d.lr('Entregado', C.money(p.given, false)); d.lr('Cambio', C.money(p.change_given, false)); }
  }
  if (multi) {
    d.hr();
    for (const x of t.taxes || []) d.lr(`IVA ${C.qtyText(x.rate)}%  base ${C.money(x.base, false)}`, `cuota ${C.money(x.tax, false)}`);
  }
  d.hr().align('center').line('IVA incluido');
  if (t.footer) d.wrap(t.footer);
  d.align('left');
  return finish(d, cfg, { drawer });
}

/** Cierre de caja. */
function closingBytes(s, term, company, cfg) {
  const d = doc(cfg); const m = s.summary || {};
  d.align('center').bold(true).line(company.name || '').line('CIERRE DE CAJA').bold(false).align('left').hr();
  d.lr('Terminal', term.name).lr('Apertura', fmtDT(s.opened_at)).lr('Cierre', s.closed_at ? fmtDT(s.closed_at) : '').lr('Cerrada por', s.closed_by_name || '');
  d.hr().lr('Ventas', `${m.sales} · ${C.money(m.sales_total, false)}`).lr('Devoluciones', `${m.returns} · ${C.money(m.returns_total, false)}`).bold(true).lr('Total', eur(m.total, cfg)).bold(false);
  d.hr(); Object.entries(m.methods || {}).filter(([, v]) => v).forEach(([k, v]) => d.lr(C.METHODS[k] || k, C.money(v, false)));
  d.hr(); (m.taxes || []).forEach((x) => d.lr(`IVA ${C.qtyText(x.rate)}%  base ${C.money(x.base, false)}`, `cuota ${C.money(x.tax, false)}`));
  d.hr().lr('Fondo inicial', C.money(m.opening_cash, false)).lr('Efectivo esperado', C.money(m.expected_cash, false))
    .lr('Efectivo contado', C.money(m.counted_cash, false)).bold(true).lr('Descuadre', C.money(m.difference, false)).bold(false);
  if (s.notes) d.hr().wrap(s.notes);
  return finish(d, cfg);
}

/** Solo abrir el cajón. */
const drawerBytes = (cfg) => { const d = doc(cfg); d.drawer(); return d.bytes(); };

/** Página de prueba: caracteres, ancho del papel y corte. */
function testBytes(cfg, termName) {
  const d = doc(cfg);
  d.align('center').bold(true).size(true, true).line('PRUEBA').size(false, false).bold(false).line(termName || '').align('left').hr();
  d.line('Acentos: á é í ó ú ü ñ Ñ ¿? ¡! º ª €');
  d.line('1234567890'.repeat(Math.ceil(cfg.width / 10)).slice(0, cfg.width));
  d.lr('Izquierda', 'Derecha').hr('=');
  d.line(`Ancho: ${cfg.width} caracteres`).line(`Tabla: ${cfg.codepage}`).line(`Cajón: ${cfg.drawer_code}`);
  return finish(d, cfg);
}

/** Envía bytes a una impresora de red (RAW, puerto 9100). */
function sendNetwork(cfg, bytes, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: cfg.host, port: cfg.port });
    let done = false;
    const fail = (msg) => { if (done) return; done = true; sock.destroy(); reject(Object.assign(new Error(msg), { status: 502 })); };
    sock.setTimeout(timeout, () => fail(`La impresora ${cfg.host}:${cfg.port} no contesta. ¿Está encendida y en la red?`));
    sock.on('error', (e) => fail(`No se puede conectar con la impresora ${cfg.host}:${cfg.port} (${e.code || e.message}). ¿Está encendida y en la red?`));
    sock.on('connect', () => sock.end(bytes, () => { if (!done) { done = true; resolve(); } }));
  });
}

module.exports = { DEFAULTS, normalize, parseCode, encode, ticketBytes, closingBytes, drawerBytes, testBytes, sendNetwork };
