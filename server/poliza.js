'use strict';
// Lectura de la póliza del seguro de un vehículo (o de su recibo / certificado): aseguradora, nº de póliza,
// fechas de efecto y vencimiento, prima total, matrícula asegurada y modalidad (terceros, todo riesgo…).
// No se leen los datos del tomador ni del conductor. Cada aseguradora maqueta la póliza a su manera, así que
// se buscan las etiquetas habituales («Nº de póliza», «Efecto», «Vencimiento», «Prima total»…) y se avisa
// de lo que no cuadre; siempre se revisa antes de rellenar.
const { plateIn, parseDate: dmy } = require('./vehiculo');

/** Aseguradoras que se reconocen en el texto (nombre comercial → cómo se escribe en el ERP). */
const INSURERS = [
  ['Mapfre', /\bmapfre\b/], ['Allianz', /\ballianz\b/], ['AXA', /\baxa\b/], ['Generali', /\bgenerali\b/], ['Zurich', /\bz[uü]rich\b/],
  ['Línea Directa', /l[ií]nea\s*directa/], ['Mutua Madrileña', /mutua\s*madrile[ñn]a/], ['Reale', /\breale\b/], ['Liberty', /\bliberty\b/],
  ['Pelayo', /\bpelayo\b/], ['Catalana Occidente', /catalana\s*occidente/], ['Plus Ultra', /plus\s*ultra/], ['Helvetia', /\bhelvetia\b/],
  ['Caser', /\bcaser\b/], ['FIATC', /\bfiatc\b/], ['Lagun Aro', /lagun\s*aro/], ['Fidelidade', /\bfidelidade\b/], ['Santalucía', /santa\s*luc[ií]a/],
  ['Verti', /\bverti\b/], ['Direct Seguros', /direct\s*seguros/], ['Qualitas Auto', /qualitas/], ['Seguros Bilbao', /seguros\s*bilbao/],
  ['Ocaso', /\bocaso\b/], ['Mutua General de Seguros', /mutua\s*general/], ['MMT Seguros', /\bmmt\b/], ['Hiscox', /\bhiscox\b/],
  ['Génesis', /\bg[eé]nesis\b/], ['Regal', /\bregal\b/], ['Balumba', /\bbalumba\b/], ['Occident', /\boccident\b/], ['UMAS', /\bumas\b/],
  ['Lepanto', /\blepanto\b/], ['Estrella', /estrella\s*seguros/], ['Winterthur', /\bwinterthur\b/], ['MAAF', /\bmaaf\b/],
  ['Mutua Valenciana', /mutua\s*valenciana/], ['Caja de Seguros Reunidos', /caja\s*de\s*seguros\s*reunidos|\bcaser\b/], ['Sensación Segur', /sensaci[oó]n\s*segur/],
  ['BAS', /\bbas\s*seguros\b/], ['Nationale-Nederlanden', /nationale/], ['Santander Seguros', /santander\s*seguros/], ['SegurCaixa Adeslas', /segurcaixa|adeslas/],
];
const MESES = { enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12 };
const pad2 = (n) => String(n).padStart(2, '0');
const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Las cajas del OCR, juntas por renglones y con espacios (un PDF ya viene por renglones). */
function rowsOf(lines) {
  const L = (Array.isArray(lines) ? lines : []).map((l) => (typeof l === 'string' ? { t: l } : l)).filter((l) => l && l.t);
  if (!L.every((l) => Array.isArray(l.b))) return L.map((l) => l.t);
  // foto algo girada: con la inclinación mediana de los renglones largos, cada caja se lleva a su altura «enderezada»
  const angs = L.filter((l) => typeof l.a === 'number' && l.b[2] > l.b[3] * 3).map((l) => l.a).sort((x, y) => x - y);
  const ang = angs.length >= 3 && Math.abs(angs[angs.length >> 1]) <= 15 ? angs[angs.length >> 1] : 0;
  const tan = Math.tan((ang * Math.PI) / 180);
  const yOf = (l) => l.b[1] + l.b[3] / 2 - (l.b[0] + l.b[2] / 2) * tan;
  const sorted = L.slice().sort((a, b) => yOf(a) - yOf(b));
  const rows = [];
  for (const l of sorted) {
    const cy = yOf(l);
    const row = rows.find((r) => Math.abs(r.cy - cy) < Math.min(r.h, l.b[3]) * 0.55);
    if (row) row.items.push(l); else rows.push({ cy, h: l.b[3], items: [l] });
  }
  return rows.map((r) => r.items.sort((a, b) => a.b[0] - b.b[0]).map((x) => x.t).join('  '));
}

/** Todas las fechas de un texto, en orden: «01/03/2026», «1-3-26», «1 de marzo de 2026». */
function datesIn(s) {
  const out = [];
  const t = String(s || '');
  // sin \b al final: el OCR a veces pega la palabra siguiente («01/03/2026a las 00:00»)
  for (const m of t.matchAll(/(?<!\d)\d{1,2}\s?[/.\-]\s?\d{1,2}\s?[/.\-]\s?(?:\d{4}|\d{2})(?!\d)/g)) { const d = dmy(m[0]); if (d) out.push({ at: m.index, d }); }
  for (const m of fold(t).matchAll(/\b(\d{1,2})\s+de\s+([a-z]+)\s+(?:de\s+|del\s+)?(\d{4})\b/g)) {
    const mo = MESES[m[2]]; const d = +m[1]; const y = +m[3];
    if (mo && d >= 1 && d <= 31 && new Date(Date.UTC(y, mo - 1, d)).getUTCDate() === d) out.push({ at: m.index, d: `${y}-${pad2(mo)}-${pad2(d)}` });
  }
  return out.sort((a, b) => a.at - b.at).map((x) => x.d);
}
/** Importe en euros: «1.234,56», «512,34 €», «512.34 EUR». */
function moneyIn(s) {
  const m = String(s || '').match(/(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2}|\d+\.\d{2})(?!\d)/);
  if (!m) return null;
  const v = m[1].includes(',') ? Number(m[1].replace(/\./g, '').replace(',', '.')) : Number(m[1]);
  return Number.isFinite(v) && v > 0 && v < 100000 ? v : null;
}
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;

// etiquetas (sin tildes, en minúsculas)
const RE = {
  poliza: /(?:n(?:[º°o.]|um(?:ero)?\.?)?\s*(?:de\s*)?(?:la\s*)?p[oó]liza|p[oó]liza\s*(?:n(?:[º°o.]|um(?:ero)?\.?)|numero)?)\s*[:.]?\s*/i,
  efecto: /fecha\s*de\s*efecto|\befecto\b|fecha\s*de\s*alta|\bdesde\b|inicio\s*(?:de\s*)?(?:la\s*)?(?:cobertura|poliza|vigencia)|toma\s*de\s*efecto/,
  venc: /vencimiento|\bhasta\b|fecha\s*(?:de\s*)?(?:fin|expiracion|termino)|fin\s*(?:de\s*)?(?:la\s*)?(?:cobertura|poliza|vigencia)|caduca|proximo\s*recibo|renovacion/,
  prima: /prima\s*total|total\s*(?:a\s*pagar|recibo|prima|anual|importe)|importe\s*(?:total|del\s*recibo|a\s*pagar)|prima\s*anual|total\s*\(?eur/,
  primaFlojo: /\bprima\b|\btotal\b|\bimporte\b/,
};

/**
 * lines: [{t, b}] o textos. Devuelve { found, aseguradora, aseguradora_leida, poliza, efecto, vencimiento, prima,
 * matricula, modalidad, checks, warnings, ok }.
 */
function parsePolicy({ lines }) {
  const rows = rowsOf(lines);
  const all = rows.join('\n'); const low = fold(all);
  const out = { warnings: [], checks: {} };

  // aseguradora: la que más se nombra (el membrete y el pie suelen repetirla)
  let best = null;
  for (const [name, re] of INSURERS) {
    const n = (low.match(new RegExp(re.source, 'g')) || []).length;
    if (n && (!best || n > best.n)) best = { name, n };
  }
  if (best) out.aseguradora = best.name;

  // nº de póliza: lo que sigue a su etiqueta (en el mismo renglón o en el de debajo)
  for (let i = 0; i < rows.length && !out.poliza; i++) {
    const r = rows[i]; const m = r.match(RE.poliza);
    if (!m) continue;
    const after = r.slice(m.index + m[0].length);
    const cands = [after, rows[i + 1] || ''];
    for (const c of cands) {
      const v = (c.match(/^\s*([A-Z0-9][A-Z0-9\-/.]{3,24}[A-Z0-9])/i) || [])[1];
      if (v && /\d{3}/.test(v) && !dmy(v)) { out.poliza = v.toUpperCase(); break; }
    }
  }

  // fechas: por su etiqueta; «desde … hasta …» en un renglón; si no, dos fechas a un año
  for (let i = 0; i < rows.length; i++) {
    const r = fold(rows[i]); const ds = datesIn(rows[i]);
    const next = datesIn(rows[i + 1] || '');
    const e = r.search(RE.efecto), v = r.search(RE.venc);
    if (e >= 0 && v >= 0 && ds.length >= 2) { // «Efecto: 01/03/2026  Vencimiento: 01/03/2027» o «desde … hasta …»
      const [a, b] = e < v ? [ds[0], ds[1]] : [ds[1], ds[0]];
      out.efecto ||= a; out.vencimiento ||= b; continue;
    }
    if (e >= 0 && !out.efecto) out.efecto = ds[0] || (r.slice(e).length < 40 ? next[0] : '') || undefined;
    if (v >= 0 && !out.vencimiento && !/proximo\s*recibo|renovacion/.test(r.slice(v, v + 20)) ) out.vencimiento = ds[ds.length - 1] || (r.slice(v).length < 40 ? next[0] : '') || undefined;
    if (v >= 0 && !out.vencimiento && /proximo\s*recibo|renovacion/.test(r)) out.vencimiento = ds[0] || undefined;
  }
  if (!out.efecto || !out.vencimiento) {
    // la pareja de fechas más parecida a un periodo de un año (o de seis meses)
    const ds = [...new Set(datesIn(all))].sort();
    let pair = null;
    for (let i = 0; i < ds.length; i++) {
      for (let j = i + 1; j < ds.length; j++) {
        const g = days(ds[i], ds[j]);
        const off = Math.min(Math.abs(g - 365), Math.abs(g - 182) + 3); // se prefiere el año
        if (off <= 35 && (!pair || off < pair.off)) pair = { a: ds[i], b: ds[j], off };
      }
    }
    if (pair) { out.efecto ||= pair.a; out.vencimiento ||= pair.b; }
  }
  if (out.efecto && out.vencimiento && out.efecto >= out.vencimiento) { out.warnings.push('El vencimiento leído es anterior al efecto: revisa las fechas'); out.vencimiento = undefined; }
  if (out.vencimiento && out.vencimiento < new Date().toISOString().slice(0, 10)) out.warnings.push(`La póliza venció el ${out.vencimiento.split('-').reverse().join('/')}: ¿es la última?`);

  // prima total: la etiqueta fuerte; si no hay, la floja (con el importe más alto de esos renglones)
  for (const re of [RE.prima, RE.primaFlojo]) {
    const cands = [];
    rows.forEach((r, i) => { if (re.test(fold(r))) { const v = moneyIn(r) ?? (fold(r).replace(re, '').trim().length < 4 ? moneyIn(rows[i + 1]) : null); if (v) cands.push(v); } });
    if (cands.length) { out.prima = re === RE.prima ? cands[cands.length - 1] : Math.max(...cands); break; }
  }

  // matrícula asegurada y modalidad
  // primero donde lo dice («Matrícula», «Vehículo asegurado»); fuera de ahí, solo el formato actual (0000 BBB),
  // porque un nº de póliza como «AB-778123» parece una matrícula antigua de provincia
  for (const r of rows) { if (/matr[ií]cula|veh[ií]culo|placa/i.test(r)) { const p = plateIn(r, { foreign: true }); if (p) { out.matricula = p; break; } } }
  if (!out.matricula) for (const r of rows) { const m = r.toUpperCase().match(/\b\d{4}\s?-?\s?[B-DF-HJ-NP-TV-Z]{3}\b/); const p = m && plateIn(m[0]); if (p) { out.matricula = p; break; } }
  const mod = low.match(/todo\s*riesgo(?:\s*con\s*franquicia(?:\s*de\s*[\d.,]+\s*(?:€|eur(?:os)?))?)?|terceros\s*ampliad[oa]|terceros\s*(?:basico|completo|plus)?|responsabilidad\s*civil\s*obligatoria/);
  if (mod) out.modalidad = mod[0].replace(/\s+/g, ' ').replace(/^./, (c) => c.toUpperCase());

  out.found = !!(out.poliza || out.vencimiento || out.aseguradora) && /p[oó]liza|seguro|asegura|tomador|prima/i.test(fold(all));
  if (!out.poliza) out.warnings.push('No se ha encontrado el nº de póliza');
  if (!out.vencimiento) out.warnings.push('No se ha encontrado la fecha de vencimiento');
  if (!out.aseguradora) out.warnings.push('No se ha reconocido la aseguradora');
  out.checks.fechas = !!(out.efecto && out.vencimiento);
  out.ok = !!(out.poliza && out.vencimiento && out.aseguradora) && !out.warnings.length;
  return out;
}

/**
 * Los campos del seguro en una app de vehículos. Por orden de preferencia:
 * 1) el vencimiento: el campo del aviso automático por fecha del seguro («Vencimiento del seguro»), para que
 *    la fecha leída caiga donde mira el aviso; 2) por su clave o su nombre («seguro_vencimiento», «Vto. póliza»…);
 * 3) los campos de la misma sección del formulario que el nº de póliza o la aseguradora («Seguro»), aunque se
 *    llamen solo «Vencimiento», «Alta» o «Importe».
 * rules: [{ name, date_field }] (avisos por fecha de la app); layout: el diseño del formulario ({ items }).
 */
function policyFields(fields, cfgMap = {}, { rules = [], layout = null } = {}) {
  const act = fields.filter((f) => f.active !== 0);
  const txt = (f) => fold(`${f.key} ${f.label}`);
  const pick = (re, types, extra = () => true, from = act) => (from.find((f) => types.includes(f.type) && re.test(txt(f)) && extra(f)) || {}).key || null;
  const seguro = (f) => /seguro|poliza|asegura/.test(txt(f));
  const out = {
    matricula: cfgMap.matricula || pick(/matricula/, ['plate', 'text']),
    aseguradora: pick(/asegurador|compan/, ['select', 'text', 'lookup'], seguro),
    poliza: pick(/poliza/, ['text']),
    prima: pick(/importe|prima|coste|precio/, ['decimal', 'number', 'miles', 'importe'], seguro),
    efecto: pick(/alta|efecto|inicio|desde/, ['date'], seguro),
    vencimiento: pick(/venc|vto|caduc|renov|hasta|\bfin\b/, ['date'], seguro),
  };
  // el aviso del seguro manda: su campo de fecha es el vencimiento
  const rule = rules.find((r) => r.date_field && /seguro|poliza/.test(fold(r.name)) && act.some((f) => f.key === r.date_field && ['date', 'datetime'].includes(f.type)));
  if (rule) out.vencimiento = rule.date_field;
  // lo que falte: en la sección del formulario donde están la póliza o la aseguradora
  const items = layout && Array.isArray(layout.items) ? layout.items : [];
  const anchor = [out.poliza, out.aseguradora].find((k) => k && items.includes(k));
  if (anchor) {
    const at = items.indexOf(anchor);
    let s0 = at; while (s0 > 0 && !(items[s0] && typeof items[s0] === 'object' && items[s0].section)) s0--;
    let s1 = at + 1; while (s1 < items.length && !(items[s1] && typeof items[s1] === 'object' && items[s1].section)) s1++;
    const keys = items.slice(s0, s1).filter((k) => typeof k === 'string');
    const sec = keys.map((k) => act.find((f) => f.key === k)).filter(Boolean);
    const used = () => Object.values(out);
    const free = (f) => !used().includes(f.key);
    out.vencimiento ||= pick(/venc|vto|caduc|renov|hasta|\bfin\b/, ['date'], free, sec);
    out.efecto ||= pick(/alta|efecto|inicio|desde|contrat/, ['date'], free, sec);
    out.prima ||= pick(/importe|prima|coste|precio|€/, ['decimal', 'number', 'miles', 'importe'], free, sec);
    out.aseguradora ||= pick(/asegurador|compan|entidad/, ['select', 'text', 'lookup'], free, sec);
  }
  if (out.efecto && out.efecto === out.vencimiento) out.efecto = null;
  return out;
}

module.exports = { parsePolicy, policyFields, datesIn, moneyIn, rowsOf, INSURERS };
