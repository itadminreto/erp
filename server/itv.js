'use strict';
// Lectura del informe de la ITV (inspección técnica de vehículos): fecha de la inspección, resultado
// (favorable, desfavorable, negativa), fecha límite para la próxima, kilómetros, estación y matrícula.
// Cada estación maqueta el informe a su manera: se buscan las etiquetas habituales y se avisa de lo que no cuadre.
const { plateIn } = require('./vehiculo');
const { rowsOf, datesIn } = require('./poliza');

const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const months = (a, b) => (Date.parse(b) - Date.parse(a)) / (86400000 * 30.44);

const RE = {
  proxima: /proxima\s*(?:inspeccion|itv|revision)|fecha\s*limite|valid[ao]?\s*hasta|validez|antes\s*del?\b|caducidad|vencimiento|siguiente\s*inspeccion|presentarse\s*antes/,
  fecha: /fecha\s*(?:de\s*)?(?:la\s*)?inspeccion|fecha\s*(?:de\s*)?realizacion|realizada\s*el|inspeccionado\s*el|fecha\s*(?:y\s*hora)?\s*:/,
  km: /kilometr|cuentakil|lectura\s*(?:del\s*)?(?:contador|odometro)|\bkm\b|odometro/,
  estacion: /estacion(?:\s*itv)?(?:\s*n[º°o.]*)?/,
};

/** Kilómetros de un renglón: «145.230 km», «145230», «Lectura: 145 230». */
function kmIn(s) {
  const m = String(s || '').match(/(\d{1,3}(?:[.\s]\d{3})+|\d{3,7})(?!\s*[,/]\d)(?:\s*km)?/i);
  if (!m) return null;
  const v = Number(m[1].replace(/[.\s]/g, ''));
  return v > 0 && v < 3000000 ? v : null;
}

/**
 * lines: [{t, b, a}] o textos. Devuelve { found, fecha, resultado, favorable, proxima, km, estacion, matricula,
 * tipo, warnings, ok }.
 */
function parseItv({ lines }) {
  const rows = rowsOf(lines);
  const all = rows.join('\n'); const low = fold(all);
  const out = { warnings: [] };

  // resultado (desfavorable/negativa antes que favorable: «desfavorable» contiene «favorable»)
  if (/\bnegativ[ao]\b/.test(low)) out.resultado = 'Negativa';
  else if (/desfavorable/.test(low)) out.resultado = 'Desfavorable';
  else if (/favorable\s*con\s*defectos\s*leves/.test(low)) out.resultado = 'Favorable con defectos leves';
  else if (/\bfavorable\b|\bapto\b/.test(low)) out.resultado = 'Favorable';
  out.favorable = out.resultado ? /^Favorable/.test(out.resultado) : null;
  const tipo = low.match(/inspeccion[\s:]*(periodica|previa\s*a\s*(?:la\s*)?matriculacion|por\s*reforma|voluntaria|segunda\s*inspeccion)/);
  const TIPOS = { periodica: 'Periódica', voluntaria: 'Voluntaria', 'segunda inspeccion': 'Segunda inspección' };
  if (tipo) { const k = tipo[1].replace(/\s+/g, ' '); out.tipo = TIPOS[k] || (/reforma/.test(k) ? 'Por reforma' : 'Previa a la matriculación'); }

  // fechas por su etiqueta (en el renglón o en el de debajo)
  for (let i = 0; i < rows.length; i++) {
    const r = fold(rows[i]); const ds = datesIn(rows[i]); const next = datesIn(rows[i + 1] || '');
    const p = r.search(RE.proxima), f = r.search(RE.fecha);
    if (p >= 0 && f >= 0 && ds.length >= 2) { const [a, b] = f < p ? ds : [ds[1], ds[0]]; out.fecha ||= a; out.proxima ||= b; continue; }
    if (p >= 0 && !out.proxima) out.proxima = ds[ds.length - 1] || (r.slice(p).length < 45 ? next[0] : undefined);
    else if (f >= 0 && !out.fecha) out.fecha = ds[0] || (r.slice(f).length < 45 ? next[0] : undefined);
  }
  // sin etiquetas: la inspección y una fecha posterior a 6, 12, 24 o 48 meses (o 2 meses si es desfavorable)
  const ds = [...new Set(datesIn(all))].sort();
  if (!out.proxima || !out.fecha) {
    let best = null;
    for (let i = 0; i < ds.length; i++) for (let j = i + 1; j < ds.length; j++) {
      const g = months(ds[i], ds[j]);
      const off = Math.min(...[2, 6, 12, 24, 48].map((t) => Math.abs(g - t)));
      if (off <= 1 && (!best || off < best.off)) best = { a: ds[i], b: ds[j], off };
    }
    if (best) { out.fecha ||= best.a; out.proxima ||= best.b; }
  }
  if (out.fecha && out.proxima && out.proxima <= out.fecha) { out.warnings.push('La fecha de la próxima ITV es anterior a la de la inspección: revísala'); out.proxima = undefined; }
  const today = new Date().toISOString().slice(0, 10);
  if (out.fecha && out.fecha > today) out.warnings.push('La fecha de la inspección leída es futura: revísala');
  if (out.proxima && out.proxima < today) out.warnings.push(`El plazo de esta ITV acabó el ${out.proxima.split('-').reverse().join('/')}: ¿es el último informe?`);

  // kilómetros: el renglón de la etiqueta (o el de debajo); se descartan fechas y la matrícula
  for (let i = 0; i < rows.length && out.km === undefined; i++) {
    const r = fold(rows[i]); const k = r.search(RE.km);
    if (k < 0) continue;
    const clean = (s) => String(s || '').replace(/\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/g, ' ').replace(/\b\d{4}\s?-?\s?[a-z]{3}\b/gi, ' ');
    const v = kmIn(clean(rows[i].slice(Math.max(0, k - 25)))) ?? kmIn(clean(rows[i + 1]));
    if (v !== null) out.km = v;
  }

  // estación y matrícula
  for (const r of rows) {
    const m = fold(r).match(RE.estacion);
    if (m && /\d|[a-z]{4}/.test(r.slice(m.index + m[0].length))) { out.estacion = r.slice(m.index).replace(/\s+/g, ' ').trim().slice(0, 80); break; }
  }
  for (const r of rows) { if (/matr[ií]cula|veh[ií]culo/i.test(r)) { const p = plateIn(r, { foreign: true }); if (p) { out.matricula = p; break; } } }
  if (!out.matricula) for (const r of rows) { const m = r.toUpperCase().match(/\b\d{4}\s?-?\s?[B-DF-HJ-NP-TV-Z]{3}\b/); const p = m && plateIn(m[0]); if (p) { out.matricula = p; break; } }

  out.found = /\bitv\b|inspeccion\s*tecnica|inspeccion\s*periodica|estacion\s*de\s*inspeccion/.test(low) && !!(out.proxima || out.fecha || out.resultado);
  if (!out.proxima) out.warnings.push('No se ha encontrado la fecha de la próxima ITV');
  if (!out.resultado) out.warnings.push('No se ha encontrado el resultado de la inspección');
  if (out.favorable === false) out.warnings.unshift(`Resultado ${out.resultado.toLowerCase()}: el vehículo no ha pasado la ITV${out.resultado === 'Negativa' ? ' y no puede circular (salvo para ir al taller o a la estación)' : '; hay que corregir los defectos y volver dentro del plazo'}`);
  out.ok = !!(out.proxima && out.resultado && out.favorable) && out.warnings.length === 0;
  return out;
}

/**
 * Campos de la ITV en una app de vehículos: la próxima ITV es la fecha del aviso automático de la ITV (si lo hay);
 * si no, un campo de fecha con ITV en el nombre; los kilómetros, el campo numérico de km de la ficha.
 */
function itvFields(fields, cfgMap = {}, { rules = [], layout = null } = {}) {
  const act = fields.filter((f) => f.active !== 0);
  const txt = (f) => fold(`${f.key} ${f.label}`);
  const pick = (re, types, extra = () => true, from = act) => (from.find((f) => types.includes(f.type) && re.test(txt(f)) && extra(f)) || {}).key || null;
  const itv = (f) => /\bitv|inspec/.test(txt(f));
  const out = {
    matricula: cfgMap.matricula || pick(/matricula/, ['plate', 'text']),
    proxima: pick(/prox|venc|siguiente|limite|caduc|valid/, ['date'], itv) || pick(/\bitv\b|itv_|_itv/, ['date'], (f) => !/ultima|pasada|realiz/.test(txt(f))),
    fecha: pick(/ultima|pasada|realiz|fecha_itv|inspeccion/, ['date'], (f) => itv(f) && !/prox|venc|siguiente|limite/.test(txt(f))),
    resultado: pick(/resultado/, ['select', 'text'], itv),
    km: pick(/\bkm\b|^km|kilometr/, ['number', 'decimal', 'miles', 'importe']),
  };
  const rule = rules.find((r) => r.date_field && /\bitv\b|inspeccion/.test(fold(r.name)) && act.some((f) => f.key === r.date_field && ['date', 'datetime'].includes(f.type)));
  if (rule) out.proxima = rule.date_field;
  if (out.fecha === out.proxima) out.fecha = null;
  void layout;
  return out;
}

module.exports = { parseItv, itvFields, kmIn };
