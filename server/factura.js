'use strict';
// Datos de una factura a partir de lo que devuelve el lector (texto del PDF o del OCR, y sus códigos QR).
// Orden de confianza: 1) QR tributario (Veri*Factu de la AEAT o TicketBAI de las haciendas vascas): NIF del emisor,
// número, fecha e importe exactos; 2) el texto: NIF (con su letra o dígito de control), número, fecha, base, IVA y total,
// comprobando que base + IVA = total. Nada se da por bueno sin que el usuario lo revise.
const V = require('./validators');

const MONTHS = { ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, sep: 9, set: 9, oct: 10, nov: 11, dic: 12 };
const pad2 = (n) => String(n).padStart(2, '0');
const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const round2 = (n) => Math.round(n * 100) / 100;

/** «dd/mm/aaaa», «dd-mm-aa», «aaaa-mm-dd», «3 de diciembre de 2026», «03-dic-2026» → «aaaa-mm-dd» (o ''). */
function parseDate(s) {
  const t = plain(s);
  let m = t.match(/\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4}|\d{2})\b/);
  let d, mo, y;
  if (m) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else if ((m = t.match(/\b(\d{4})[/.\-](\d{1,2})[/.\-](\d{1,2})\b/))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = t.match(/\b(\d{1,2})\s*(?:de\s+|[\-/.\s])([a-z]{3})[a-z]*\.?\s*(?:de\s+|[\-/.\s])(\d{4}|\d{2})\b/)) && MONTHS[m[2]]) { d = +m[1]; mo = MONTHS[m[2]]; y = +m[3]; }
  else return '';
  if (y < 100) y += 2000;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return '';
  return `${y}-${pad2(mo)}-${pad2(d)}`;
}

/** Importes de un texto: «1.234,56», «243,09 €», «243.09», «-12,00». Excluye porcentajes (21 %). */
function amounts(s) {
  const out = [];
  const re = /(-?\d{1,3}(?:[.\s]\d{3})+(?:,\d{1,2})|-?\d+,\d{1,2}|-?\d{1,3}(?:,\d{3})+\.\d{1,2}|-?\d+\.\d{2})(?!\d)(\s*%)?/g;
  let m;
  while ((m = re.exec(s))) {
    if (m[2]) continue; // es un tipo (21 %)
    let x = m[1].replace(/\s/g, '');
    if (/,\d{1,2}$/.test(x)) x = x.replace(/\./g, '').replace(',', '.'); else x = x.replace(/,/g, '');
    const n = Number(x);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

/** Agrupa las cajas del OCR en filas (mismo renglón: etiqueta a la izquierda, importe a la derecha). */
function toRows(lines) {
  const ls = (lines || []).filter((l) => l && l.t && String(l.t).trim());
  if (!ls.length) return [];
  if (ls.every((l) => !l.b || !l.b[3])) return ls.map((l) => String(l.t).trim()); // texto de un PDF: ya viene por renglones
  const sorted = ls.map((l) => ({ t: String(l.t).trim(), x: l.b[0], y: l.b[1], h: l.b[3] || 20, cy: l.b[1] + (l.b[3] || 20) / 2 })).sort((a, b) => a.cy - b.cy);
  const rows = [];
  for (const l of sorted) {
    const r = rows.find((row) => Math.abs(row.cy - l.cy) < Math.min(row.h, l.h) * 0.55);
    if (r) { r.items.push(l); r.cy = (r.cy * (r.items.length - 1) + l.cy) / r.items.length; } else rows.push({ cy: l.cy, h: l.h, items: [l] });
  }
  return rows.sort((a, b) => a.cy - b.cy).map((r) => r.items.sort((a, b) => a.x - b.x).map((i) => i.t).join('  '));
}

/** QR tributario: Veri*Factu (AEAT) o TicketBAI. */
function parseQr(codes) {
  for (const raw of codes || []) {
    let u; try { u = new URL(String(raw).trim()); } catch { continue; }
    const p = u.searchParams;
    if (/agenciatributaria/i.test(u.hostname) && p.get('nif')) {
      const f = (p.get('fecha') || '').match(/^(\d{2})-(\d{2})-(\d{4})$/);
      return { kind: 'Veri*Factu', nif: p.get('nif').toUpperCase(), numero: p.get('numserie') || '', fecha: f ? `${f[3]}-${f[2]}-${f[1]}` : '', total: p.get('importe') ? Number(p.get('importe')) : null };
    }
    const id = p.get('id') || '';
    const t = id.match(/^TBAI-([A-Z0-9]{9})-(\d{2})(\d{2})(\d{2})-/i);
    if (t) {
      return { kind: 'TicketBAI', nif: t[1].toUpperCase(), numero: `${p.get('s') || ''}${p.get('nf') || ''}`, fecha: `20${t[4]}-${t[3]}-${t[2]}`, total: p.get('i') ? Number(p.get('i')) : null };
    }
  }
  return null;
}

const NIF_RE = /(?:^|[^A-Z0-9])(?:ES)?([ABCDEFGHJNPQRSUVW]\d{7}[0-9A-J]|\d{8}[A-Z]|[XYZ]\d{7}[A-Z])(?![A-Z0-9])/g;
/** NIF/CIF válidos de un texto (con su control comprobado). */
function nifsIn(s) {
  const t = String(s).toUpperCase();
  // «B-12.345.674», «12 345 678-Z»: se juntan las cifras separadas por puntos, guiones o espacios
  const t2 = t.replace(/(?<![A-Z0-9])([A-Z])[\s.\-](?=\d)/g, '$1').replace(/(\d)[\s.\-](?=\d)/g, '$1').replace(/(\d)[\s.\-](?=[A-Z](?![A-Z0-9]))/g, '$1');
  const out = [];
  for (const x of [t, t2]) {
    let m; NIF_RE.lastIndex = 0;
    while ((m = NIF_RE.exec(x))) { const c = V.checkDoc(m[1], { allowed: ['cif', 'dni', 'nie'] }); if (c.ok && !out.includes(c.value)) out.push(c.value); }
  }
  return out;
}

const COMPANY_RE = /\b(s\.?\s?l\.?\s?u?\.?|s\.?\s?a\.?\s?u?\.?|s\.?\s?coop\.?|c\.?\s?b\.?|s\.?\s?c\.?|sociedad|cooperativa|asociaci[oó]n|fundaci[oó]n)(\s|$|,)/i;
const NOISE_RE = /^(factura|invoice|fra\.?|cliente|datos|nif|cif|fecha|n[ºo°]|pag|p[aá]gina|tel|tlf|email|e-mail|www\.|http)/i;

/**
 * Lee una factura. `own`: NIF de nuestras empresas (no son el proveedor).
 * Devuelve { proveedor, nif, numero, fecha, base, iva, tipo_iva, total, qr, checks, warnings, ok }.
 */
function parseInvoice({ lines = [], qr = [] } = {}, own = []) {
  const rows = toRows(lines);
  const ownSet = new Set(own.map((x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '')).filter(Boolean));
  const out = { checks: {}, warnings: [] };
  const q = parseQr(qr);
  if (q) out.qr = q.kind;

  // NIF del proveedor: el primero válido que no sea nuestro ni esté en el bloque del cliente
  const nifRows = rows.map((r, i) => ({ i, r, nifs: nifsIn(r) })).filter((x) => x.nifs.length);
  const clientBlock = rows.findIndex((r) => /\b(cliente|destinatario|facturar a|datos del cliente|bill to)\b/i.test(plain(r)));
  let provNif = '', provRow = -1;
  for (const x of nifRows) {
    for (const n of x.nifs) {
      if (ownSet.has(n)) continue;
      const inClient = clientBlock >= 0 && x.i >= clientBlock && x.i <= clientBlock + 3 && /cliente|destinatario|facturar/i.test(plain(rows.slice(clientBlock, x.i + 1).join(' ')));
      if (inClient && nifRows.some((y) => y.nifs.some((m) => m !== n && !ownSet.has(m)))) continue;
      provNif = n; provRow = x.i; break;
    }
    if (provNif) break;
  }
  if (q && q.nif) { const c = V.checkDoc(q.nif, { allowed: ['cif', 'dni', 'nie'] }); if (c.ok) { if (provNif && provNif !== c.value) out.warnings.push(`El NIF del QR (${c.value}) no coincide con el del texto (${provNif})`); provNif = c.value; provRow = nifRows.findIndex((x) => x.nifs.includes(c.value)) >= 0 ? nifRows.find((x) => x.nifs.includes(c.value)).i : provRow; } }
  out.nif = provNif;
  out.checks.nif = !!provNif;

  // Nombre del proveedor: en las filas de arriba del NIF, la que parece una razón social (S.L., S.A.…); si no, la primera con letras
  const clean = (s) => s.replace(/\s{2,}.*$/, (m) => (/factura|invoice/i.test(m) ? '' : m)).replace(/\b(factura|invoice)\b.*$/i, '').replace(/\b(cif|nif|n\.i\.f\.|c\.i\.f\.)\s*[:.]?.*$/i, '').replace(/[\s,;:·-]+$/, '').trim();
  const from = Math.max(0, (provRow >= 0 ? provRow : 6) - 4);
  const top = rows.slice(from, provRow >= 0 ? provRow + 1 : 6).map((r, k) => ({ r: clean(r), i: from + k }))
    .filter((x) => clientBlock < 0 || x.i < clientBlock || x.i > clientBlock + 3 || provRow >= clientBlock && provRow <= clientBlock + 3).map((x) => x.r);
  let name = top.find((r) => COMPANY_RE.test(r) && !/^(cliente|destinatario)/i.test(r));
  if (!name && provRow >= 0) { const before = clean(rows[provRow].split(/\b(?:cif|nif)\b/i)[0] || ''); if (/[a-z]{3}/i.test(before)) name = before; }
  if (!name) name = top.find((r) => /[a-záéíóúñ]{3}/i.test(r) && !NOISE_RE.test(r) && !/\d{5}/.test(r));
  out.proveedor = name ? name.replace(/\s+/g, ' ').slice(0, 120) : '';

  // Contacto del proveedor (para darlo de alta): solo en los renglones de su cabecera, nunca en el bloque del cliente
  const near = rows.map((r, i) => ({ r, i })).filter(({ i }) => (provRow >= 0 ? i >= provRow - 4 && i <= provRow + 3 : i < 8)
    && !(clientBlock >= 0 && i >= clientBlock && i <= clientBlock + 3));
  const contacto = { telefono: '', email: '', direccion: '' };
  for (const { r } of near) {
    if (!contacto.email) { const m = r.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/); if (m) contacto.email = m[0].toLowerCase(); }
    if (!contacto.telefono) { const m = r.replace(/\b(?:cif|nif)\s*[:.]?\s*[A-Z0-9]{9}\b/gi, '').match(/(?:\+34\s?)?(?<!\d)([6789]\d{2})[\s.]?(\d{3})[\s.]?(\d{3})(?!\d)|(?<!\d)([6789]\d{2})[\s.](\d{2})[\s.](\d{2})[\s.](\d{2})(?!\d)/);
      if (m) contacto.telefono = m[0].replace(/^\+34\s?/, '').replace(/\D/g, '').replace(/^(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3'); }
    if (!contacto.direccion) {
      for (const seg of r.split(/\s{2,}/).map((x) => x.replace(/\b(?:cif|nif|tel[eé]?f?\.?|tlf\.?)\b.*$/i, '').trim())) {
        if (/(^|\s)(c\/|calle|avda|avenida|av\.|plaza|pza|paseo|ctra|carretera|pol[ií]gono|pg\.|camino|ronda|traves[ií]a|urb\.)|\b\d{5}\b/i.test(seg)
          && !/@|factura|\d+,\d{2}/i.test(seg) && /[a-z]{3}/i.test(seg)) { contacto.direccion = seg.replace(/\s*·\s*/g, ', ').replace(/[\s,;]+$/, '').slice(0, 150); break; }
      }
    }
  }
  out.contacto = contacto;

  // Número de factura
  let numero = '';
  for (const r of rows) {
    if (/\b(total|importe|base|iva|cuota|rectifica)/i.test(r)) continue; // «TOTAL FACTURA 243,09» no es un número de factura
    const m = r.match(/(?:n[ºo°.]?\s*(?:de\s*)?(?:factura|fra\.?)|(?:factura|fra\.?|invoice)\s*(?:n[ºo°.]*|num\.?|n[uú]mero|no\.?|#)?)\s*[:#]?\s*([A-Z0-9][A-Z0-9\-/.]{1,24})/i);
    if (!m || !/\d/.test(m[1]) || parseDate(m[1])) continue;
    const rest = r.slice(m.index + m[0].length);
    if (/^,\d/.test(rest) || /^\s*(€|eur)/i.test(rest)) continue; // es un importe
    numero = m[1].replace(/[.\-/]+$/, ''); break;
  }
  if (q && q.numero) { if (numero && numero.replace(/\W/g, '') !== q.numero.replace(/\W/g, '')) out.warnings.push(`El número del QR (${q.numero}) no coincide con el del texto (${numero})`); numero = q.numero; }
  out.numero = numero;

  // Fecha: la de la fila «Fecha (de factura / emisión)», sin la de vencimiento
  let fecha = '';
  for (const r of rows) { if (/fecha/i.test(r) && !/venc|vto|pago|entrega|pedido|albar/i.test(plain(r))) { fecha = parseDate(r.replace(/^.*?fecha[^0-9]*/i, '')) || parseDate(r); if (fecha) break; } }
  if (!fecha) for (const r of rows) { if (/venc|vto/i.test(plain(r))) continue; fecha = parseDate(r); if (fecha) break; }
  if (q && q.fecha) fecha = q.fecha;
  out.fecha = fecha;

  // Importes
  const after = (i) => { for (let k = i; k < Math.min(rows.length, i + 2); k++) { const a = amounts(rows[k].replace(/^.*?(total|base|iva|cuota)/i, '')); if (a.length) return a[a.length - 1]; } return null; };
  let total = null, base = null, iva = null, tipo = null;
  const totals = [];
  rows.forEach((r, i) => {
    const p = plain(r);
    if (/\btotal\b/.test(p) && !/subtotal|total\s*(base|iva|imp|bruto|neto|dto|descuento|lineas)/.test(p)) { const a = after(i); if (a !== null) totals.push({ a, strong: /total\s*(factura|a\s*pagar|eur|€|general)|importe\s*total/.test(p) }); }
    if (base === null && /base\s*(imponible|imp\.?)?/.test(p) && !/retenc/.test(p)) base = after(i);
    if (/\b(i\.?v\.?a\.?|cuota)\b/.test(p) && !/sin iva|iva incl|base/.test(p)) {
      const a = amounts(r.replace(/^.*?(i\.?v\.?a\.?|cuota)/i, '')); const tm = r.match(/(\d{1,2}(?:[.,]\d+)?)\s*%/);
      if (a.length) { iva = round2((iva || 0) + a[a.length - 1]); if (tm && tipo === null) tipo = Number(tm[1].replace(',', '.')); }
    }
  });
  const strong = totals.filter((x) => x.strong);
  if (strong.length) total = strong[strong.length - 1].a; else if (totals.length) total = Math.max(...totals.map((x) => x.a));
  if (q && Number.isFinite(q.total)) { if (total !== null && Math.abs(total - q.total) > 0.01) out.warnings.push(`El importe del QR (${q.total}) no coincide con el del texto (${total})`); total = q.total; }
  // si falta algo, se deduce de lo otro
  if (base !== null && iva !== null && total === null) total = round2(base + iva);
  if (total !== null && base !== null && iva === null && total >= base) iva = round2(total - base);
  if (total !== null && iva !== null && base === null && total >= iva) base = round2(total - iva);
  Object.assign(out, { base, iva, tipo_iva: tipo, total });
  out.checks.cuadra = base !== null && iva !== null && total !== null && Math.abs(round2(base + iva) - total) <= 0.02;
  if (base !== null && iva !== null && total !== null && !out.checks.cuadra) out.warnings.push(`Base + IVA (${round2(base + iva)}) no da el total (${total}): puede haber retención, recargo o varios tipos de IVA`);
  if (!provNif) out.warnings.push('No se ha encontrado el NIF/CIF del proveedor');
  if (!fecha) out.warnings.push('No se ha encontrado la fecha');
  if (total === null) out.warnings.push('No se ha encontrado el total');
  if (fecha && fecha > new Date(Date.now() + 86400e3 * 2).toISOString().slice(0, 10)) out.warnings.push('La fecha es futura: revísala');
  out.ok = !!(provNif && fecha && total !== null && (q || out.checks.cuadra));
  return out;
}

module.exports = { parseInvoice, parseQr, parseDate, amounts, nifsIn, toRows };
