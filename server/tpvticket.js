'use strict';
// Diseño del ticket del TPV: una plantilla por empresa hecha de bloques (logo, textos con datos como {empresa} o {nif},
// datos del ticket, líneas, total, cobros, desglose del IVA, pie del terminal, rayas y líneas en blanco) que se
// ordenan y se cambian en ⚙ › Diseño del ticket.
// La plantilla se convierte en renglones de texto de ancho fijo (como los imprime una impresora de tickets) y de ahí:
//   - a ESC/POS en escpos.js (impresora de red o USB/serie);
//   - a HTML para el diálogo de imprimir del navegador y la vista previa (el navegador lo recibe como /js/tpv-ticket.js).
// Así la vista previa es igual que lo que sale por la impresora.
const C = require('./tpvcalc');

const TYPES = {
  logo: 'Logotipo', text: 'Texto', title: 'Título (TICKET / DEVOLUCIÓN)', info: 'Número, fecha, terminal y quién atiende',
  lines: 'Líneas (lo vendido)', total: 'Total', payments: 'Forma de pago y cambio', taxes: 'Desglose del IVA',
  footer: 'Pie del terminal', hr: 'Raya', blank: 'Línea en blanco',
};
/** Datos que se pueden poner en los textos. */
const FIELDS = {
  empresa: 'Nombre de la empresa', nif: 'NIF', direccion: 'Dirección', telefono: 'Teléfono', email: 'Correo', terminal: 'Terminal',
  centro: 'Centro', centro_direccion: 'Dirección del centro', usuario: 'Quién atiende', ticket: 'Nº del ticket', fecha: 'Fecha', hora: 'Hora', total: 'Total',
};
const DEFAULT_TEMPLATE = {
  blocks: [
    { type: 'text', text: '{empresa}', align: 'center', bold: true, big: true },
    { type: 'text', text: 'NIF {nif}\n{direccion}\nTel. {telefono}', align: 'center' },
    { type: 'hr' },
    { type: 'title' },
    { type: 'info', terminal: true, user: true },
    { type: 'hr' },
    { type: 'lines', vat: true, section: false },
    { type: 'hr' },
    { type: 'total', big: false },
    { type: 'payments', change: true },
    { type: 'hr' },
    { type: 'taxes' },
    { type: 'text', text: 'IVA incluido', align: 'center' },
    { type: 'footer' },
    { type: 'text', text: 'Ticket {ticket}', align: 'center' },
  ],
};
const ALIGNS = ['left', 'center', 'right'];
const LOGO_SIZES = { s: 0.4, m: 0.6, l: 1 };
/** Puntos de ancho del papel: 80 mm (48 o 42 letras) → 576; 58 mm (32 letras) → 384. */
const dotsFor = (width) => (Number(width) === 32 ? 384 : 576);

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const str = (v, max) => String(v ?? '').replace(/\r/g, '').slice(0, max);

/** Comprueba y limpia una plantilla (lanza un error 400 si algo no vale). */
function normalize(tpl) {
  const blocks = tpl && Array.isArray(tpl.blocks) ? tpl.blocks : null;
  if (!blocks) throw bad('Plantilla del ticket no válida');
  if (blocks.length > 40) throw bad('Demasiados bloques en el ticket (máximo 40)');
  const out = [];
  for (const b of blocks) {
    if (!b || !TYPES[b.type]) throw bad('Bloque del ticket no válido');
    const x = { type: b.type };
    if (['text', 'logo'].includes(b.type)) x.align = ALIGNS.includes(b.align) ? b.align : 'center';
    if (b.type === 'text') {
      x.text = str(b.text, 600);
      x.bold = !!b.bold; x.big = !!b.big;
    }
    if (b.type === 'hr') x.char = ['-', '=', '*', '.'].includes(b.char) ? b.char : '-';
    if (b.type === 'blank') x.n = Math.max(1, Math.min(5, Number(b.n) || 1));
    if (b.type === 'info') { x.terminal = b.terminal !== false; x.user = b.user !== false; }
    if (b.type === 'lines') { x.vat = b.vat !== false; x.section = !!b.section; }
    if (b.type === 'total') x.big = !!b.big;
    if (b.type === 'payments') x.change = b.change !== false;
    if (b.type === 'logo') {
      x.size = LOGO_SIZES[b.size] ? b.size : 'm';
      const img = String(b.img || '');
      if (!/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 700000) throw bad('El logotipo tiene que ser una imagen PNG o JPG de menos de 500 KB');
      x.img = img;
      x.threshold = Math.max(40, Math.min(230, Number(b.threshold) || 150));
      const pv = String(b.preview || '');
      x.preview = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(pv) && pv.length < 300000 ? pv : null;
      x.raster = {};
      for (const dots of ['576', '384']) {
        const r = b.raster && b.raster[dots];
        const w = Number(r && r.w), h = Number(r && r.h);
        if (!r || !(w > 0 && w <= Number(dots) && w % 8 === 0) || !(h > 0 && h <= 600) || typeof r.data !== 'string' || Buffer.from(r.data, 'base64').length !== (w / 8) * h) {
          throw bad('Falta la versión del logotipo para la impresora: vuelve a elegir la imagen');
        }
        x.raster[dots] = { w, h, data: r.data };
      }
    }
    out.push(x);
  }
  return { blocks: out };
}

// ---------------------------------------------------------------------------------------------- composición
const fmtDate = (utc, opts) => new Date(String(utc).replace(' ', 'T') + 'Z').toLocaleString('es-ES', { timeZone: 'Europe/Madrid', ...opts });
const dateOf = (utc) => fmtDate(utc, { day: '2-digit', month: '2-digit', year: 'numeric' });
const timeOf = (utc) => fmtDate(utc, { hour: '2-digit', minute: '2-digit' });

/** Corta un texto en renglones de `w` letras (por palabras; las palabras muy largas se parten). */
function wrap(s, w) {
  const out = [];
  for (const para of String(s).split('\n')) {
    let cur = '';
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (word.length > w) { if (cur) { out.push(cur); cur = ''; } out.push(word.slice(0, w)); word = word.slice(w); }
      if (!word) continue;
      if ((cur ? cur.length + 1 : 0) + word.length > w) { out.push(cur); cur = word; } else cur = cur ? `${cur} ${word}` : word;
    }
    if (cur) out.push(cur);
  }
  return out;
}
const lr = (l, r, w) => { const rr = String(r); const ll = String(l).slice(0, Math.max(0, w - rr.length - 1)); return ll + ' '.repeat(Math.max(1, w - ll.length - rr.length)) + rr; };
const pad = (s, w, right) => { const x = String(s).slice(0, w); return right ? x.padStart(w) : x.padEnd(w); };

/** Valores de los datos que se pueden poner en los textos. */
function values(t) {
  const co = t.company || {};
  return {
    empresa: co.name || '', nif: co.cif || '', direccion: co.address || '', telefono: co.phone || '', email: co.email || '',
    terminal: t.terminal_name || '', centro: t.center_name || '', usuario: t.user_name || '', ticket: t.code || '',
    fecha: t.issued_at ? dateOf(t.issued_at) : '', hora: t.issued_at ? timeOf(t.issued_at) : '', total: `${C.money(t.total, false)} €`,
    centro_direccion: '', centro_codigo: '',
    // datos de otras partes del ERP: {centro.telefono}, {empresa.iban}, {app.tiendas.horario}… (los calcula el servidor)
    ...Object.fromEntries(Object.entries(t.vars || {}).map(([k, v]) => [k.toLowerCase(), String(v ?? '')])),
  };
}
/** Sustituye {dato}. Un renglón con datos que están todos vacíos no sale (p. ej. «Tel. {telefono}» sin teléfono). */
function fill(text, vals) {
  return String(text).split('\n').flatMap((line) => {
    const keys = [...line.matchAll(/\{([\w.]+)\}/g)].map((m) => m[1].toLowerCase()).filter((k) => k in vals || /^(centro|empresa|app)\./.test(k));
    if (keys.length && keys.every((k) => !vals[k])) return [];
    // un dato de otra parte que no se ha podido leer sale vacío (no «{…}»)
    return [line.replace(/\{([\w.]+)\}/g, (m, k) => (k.toLowerCase() in vals ? vals[k.toLowerCase()] : /^(centro|empresa|app)\./i.test(k) ? '' : m))];
  }).join('\n');
}

/**
 * Plantilla + ticket → renglones: { s, align, bold, big } (texto ya cortado al ancho), { hr } o { logo }.
 * `width` son las letras por renglón (48, 42 o 32). Con `big` el texto es de doble ancho y alto (caben la mitad).
 */
function layout(tpl, t, { width = 48, copy = false } = {}) {
  const W = width; const rows = [];
  const vals = values(t);
  const ret = t.kind === 'return';
  const push = (s, o = {}) => rows.push({ s, align: o.align || 'left', bold: !!o.bold, big: !!o.big });
  for (const b of (tpl && tpl.blocks) || DEFAULT_TEMPLATE.blocks) {
    switch (b.type) {
      case 'logo': if (b.raster || b.img) rows.push({ logo: b, align: b.align || 'center' }); break;
      case 'text': {
        const txt = fill(b.text || '', vals);
        for (const s of wrap(txt, b.big ? Math.floor(W / 2) : W)) push(s, b);
        break;
      }
      case 'hr': rows.push({ hr: b.char || '-', s: (b.char || '-').repeat(W) }); break;
      case 'blank': for (let i = 0; i < (b.n || 1); i++) push(''); break;
      case 'title':
        push(ret ? 'DEVOLUCIÓN' : 'TICKET', { align: 'center', bold: true });
        if (copy) push('(copia)', { align: 'center' });
        break;
      case 'info':
        push(lr(`Nº ${t.code || ''}`, `${vals.fecha} ${vals.hora}`.trim(), W));
        if (b.terminal !== false || b.user !== false) {
          const left = b.terminal !== false ? `${vals.terminal}${vals.centro ? ` · ${vals.centro}` : ''}` : '';
          const right = b.user !== false ? vals.usuario : '';
          if (left || right) push(lr(left, right, W));
        }
        if (ret) {
          for (const s of wrap(`Ticket de la compra: ${t.original_code || ''}`, W)) push(s);
          if (t.reason) for (const s of wrap(`Motivo: ${t.reason}`, W)) push(s);
        }
        break;
      case 'lines':
        for (const l of t.lines || []) {
          const desc = `${l.description}${b.section && l.family && l.family !== l.description ? ` · ${l.family}` : ''}`;
          for (const s of wrap(desc, W)) push(s);
          const q = `  ${C.qtyText(Math.abs(l.qty))} x ${C.money(l.price, false)}${Number(l.discount) ? ` -${C.qtyText(l.discount)}%` : ''}${b.vat !== false ? `  IVA ${C.qtyText(l.vat)}%` : ''}`;
          push(lr(q, C.money(l.total, false), W));
        }
        break;
      case 'total': {
        const label = ret ? 'TOTAL DEVUELTO' : 'TOTAL'; const amount = `${C.money(t.total, false)} €`;
        const big = b.big && label.length + amount.length + 1 <= Math.floor(W / 2);
        push(lr(label, amount, big ? Math.floor(W / 2) : W), { bold: true, big });
        break;
      }
      case 'payments':
        for (const p of t.payments || []) {
          push(lr(C.METHODS[p.method] || p.method, C.money(p.amount, false), W));
          if (b.change !== false && p.given !== null && p.given !== undefined) { push(lr('Entregado', C.money(p.given, false), W)); push(lr('Cambio', C.money(p.change_given, false), W)); }
        }
        break;
      case 'taxes': {
        const taxes = t.taxes || [];
        if (!taxes.length) break;
        const cw = Math.floor((W - 6) / 3); const c0 = W - 3 * cw;
        push(pad('IVA', c0) + pad('Base', cw, true) + pad('Cuota', cw, true) + pad('Total', cw, true));
        for (const x of taxes) push(pad(`${C.qtyText(x.rate)}%`, c0) + pad(C.money(x.base, false), cw, true) + pad(C.money(x.tax, false), cw, true) + pad(C.money(x.total, false), cw, true));
        break;
      }
      case 'footer': if (t.footer) for (const s of wrap(t.footer, W)) push(s, { align: 'center' }); break;
      default: break;
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------- HTML
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Renglones → HTML (letra de ancho fijo: `width` letras en 72 mm, como en la impresora). */
function html(rows, { width = 48 } = {}) {
  const fs = (72 / width / 0.6).toFixed(3); // mm por letra ≈ 0,6 em en una letra monoespaciada
  const body = rows.map((r) => {
    if (r.logo) {
      const f = LOGO_SIZES[r.logo.size] || 0.6;
      return `<div class="tkl" style="text-align:${r.align}"><img src="${esc(r.logo.preview || r.logo.img)}" alt="" style="width:${Math.round(f * 100)}%"></div>`;
    }
    if (r.hr) return `<div class="tkr">${esc(r.s)}</div>`;
    const st = [`text-align:${r.align}`, r.bold ? 'font-weight:700' : '', r.big ? 'font-size:2em;line-height:1.1' : ''].filter(Boolean).join(';');
    return `<div class="tkr" style="${st}">${r.s ? esc(r.s) : '&nbsp;'}</div>`;
  }).join('');
  return `<div class="tk" style="font-size:${fs}mm;width:${width}ch">${body}</div>`; // el ancho, en letras: así siempre cabe
}
const CSS = `.tk { box-sizing: content-box; max-width: none; font-family: 'DejaVu Sans Mono', ui-monospace, Menlo, Consolas, monospace; line-height: 1.3; color: #000; background: #fff; }
  .tk .tkr { white-space: pre; overflow: hidden; } .tk .tkl { margin: 1mm 0; } .tk .tkl img { max-width: 100%; image-rendering: auto; }`;

/** Un ticket de ejemplo para la vista previa y la prueba de impresión. */
function sample(company = {}) {
  return {
    kind: 'sale', code: 'T1-2026-000123', issued_at: new Date().toISOString().slice(0, 19).replace('T', ' '), terminal_name: 'Mostrador', center_name: '',
    user_name: 'Ana', company, total: 23.6, footer: 'Gracias por su compra',
    lines: [{ description: 'Pantalón vaquero', family: 'Ropa', qty: 1, price: 12.5, discount: 0, total: 12.5, vat: 21 },
      { description: 'Libro de cuentos', family: 'Libros', qty: 2, price: 4.55, discount: 0, total: 9.1, vat: 4 },
      { description: 'Bocadillo', family: 'Otros', qty: 1, price: 2, discount: 0, total: 2, vat: 10 }],
    payments: [{ method: 'efectivo', amount: 23.6, given: 30, change_given: 6.4 }],
    taxes: C.totals([{ qty: 1, price: 12.5, vat: 21 }, { qty: 2, price: 4.55, vat: 4 }, { qty: 1, price: 2, vat: 10 }]).taxes,
  };
}

module.exports = { TYPES, FIELDS, DEFAULT_TEMPLATE, LOGO_SIZES, normalize, layout, html, CSS, sample, dotsFor, wrap, fill };
