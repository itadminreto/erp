'use strict';
// Cálculo de importes del TPV. Lo usan el servidor (que es quien manda: recalcula todo) y la pantalla, que lo recibe
// como /js/tpv-calc.js (módulo ES generado al arrancar, como validators.js).
// Los precios llevan el IVA incluido. El desglose se hace por tipo de IVA sobre el total del ticket
// (base = total / (1 + tipo), cuota = total − base), como en una factura simplificada.

/** Redondeo a céntimos, simétrico (−1,005 → −1,01 igual que 1,005 → 1,01). */
const r2 = (n) => { const x = Number(n) || 0; const s = x < 0 ? -1 : 1; return s * Math.round((Math.abs(x) + 1e-9) * 100) / 100; };
const r3 = (n) => { const x = Number(n) || 0; const s = x < 0 ? -1 : 1; return s * Math.round((Math.abs(x) + 1e-9) * 1000) / 1000; };

const VAT_RATES = [21, 10, 4, 0];
const METHODS = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', bizum: 'Bizum', otro: 'Otro' };

/** Importe de una línea (IVA incluido): cantidad × precio − descuento %. */
const lineTotal = (l) => r2(r3(l.qty) * Number(l.price || 0) * (1 - Math.min(Math.max(Number(l.discount) || 0, 0), 100) / 100));

/** Totales del ticket: { total, base, tax, taxes: [{ rate, base, tax, total }] } (tipos de mayor a menor). */
function totals(lines) {
  const by = new Map();
  for (const l of lines) {
    const rate = Number(l.vat) || 0;
    by.set(rate, r2((by.get(rate) || 0) + (l.total !== undefined ? Number(l.total) : lineTotal(l))));
  }
  const taxes = [...by.entries()].sort((a, b) => b[0] - a[0]).map(([rate, total]) => {
    const base = r2(total / (1 + rate / 100));
    return { rate, base, tax: r2(total - base), total };
  });
  const sum = (k) => r2(taxes.reduce((s, t) => s + t[k], 0));
  return { total: sum('total'), base: sum('base'), tax: sum('tax'), taxes };
}

/** «12,5» / «12.50» / «1.234,56» → número (o NaN). */
function parseAmount(s) {
  let t = String(s ?? '').trim().replace(/\s|€/g, '');
  if (!t) return NaN;
  if (/,\d{1,3}$/.test(t) || (t.includes(',') && !t.includes('.'))) t = t.replace(/\./g, '').replace(',', '.');
  else t = t.replace(/,/g, '');
  return /^-?\d*\.?\d+$/.test(t) ? Number(t) : NaN;
}

/** 1234.5 → «1.234,50 €» */
const money = (n, cur = true) => (Number(n) || 0).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' }) + (cur ? ' €' : '');
/** Cantidad sin ceros sobrantes: 2 → «2»; 0,5 → «0,5». */
const qtyText = (n) => (Number(n) || 0).toLocaleString('es-ES', { maximumFractionDigits: 3 });

module.exports = { r2, r3, VAT_RATES, METHODS, lineTotal, totals, parseAmount, money, qtyText };
