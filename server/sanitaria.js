'use strict';
// Lectura de la tarjeta sanitaria a partir del texto del OCR y de sus códigos de barras.
// - Tarjeta sanitaria individual (de cada comunidad): CIP autonómico (el «nº de tarjeta»; en Valencia, SIP), código SNS
//   (16 caracteres, común a todo el Sistema Nacional de Salud) y, en algunas, el nº de la Seguridad Social (NAF).
// - Tarjeta sanitaria europea (TSE): campos numerados 3 apellidos, 4 nombre, 5 nacimiento, 6 nº personal (NAF),
//   7 institución, 8 nº de tarjeta, 9 caducidad.
// El nº de la Seguridad Social se comprueba con su dígito de control (módulo 97). Nada se guarda: solo se propone.
const { toRows } = require('./factura');

const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const pad2 = (n) => String(n).padStart(2, '0');

/** Nº de la Seguridad Social (NAF): 2 de provincia + 8 + 2 de control. Devuelve «28/12345678/40» o ''. */
function checkNss(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length !== 12) return '';
  const prov = Number(d.slice(0, 2)); const num = Number(d.slice(2, 10)); const ctl = Number(d.slice(10));
  if (prov < 1 || prov > 66) return '';
  const base = num < 10000000 ? prov * 10000000 + num : Number(d.slice(0, 10));
  return base % 97 === ctl ? `${d.slice(0, 2)}/${d.slice(2, 10)}/${d.slice(10)}` : '';
}
/** NAF dentro de un texto (con o sin barras, puntos o espacios); el primero cuyo control cuadra. */
function nssIn(s) {
  const t = String(s || '').replace(/[Oo](?=\d)|(?<=\d)[Oo]/g, '0');
  const re = /(?<!\d)(\d{2})[\s/.\-]?(\d{8})[\s/.\-]?(\d{2})(?!\d)/g;
  let m;
  while ((m = re.exec(t))) { const v = checkNss(m[1] + m[2] + m[3]); if (v) return v; }
  return '';
}

/** Fecha dd/mm/aaaa → aaaa-mm-dd; «mm/aa» o «mm/aaaa» (caducidad) → último día de ese mes. */
function parseDate(s, monthOnly = false) {
  const t = String(s || '');
  let m = t.match(/\b(\d{1,2})\s?[/.\-]\s?(\d{1,2})\s?[/.\-]\s?(\d{4}|\d{2})\b/);
  if (m) {
    let y = +m[3]; if (y < 100) y += y > 50 ? 1900 : 2000;
    const mo = +m[2]; const d = +m[1];
    if (mo < 1 || mo > 12 || d < 1 || y < 1900 || y > 2100 || new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d) return '';
    return `${y}-${pad2(mo)}-${pad2(d)}`;
  }
  if (!monthOnly) return '';
  m = t.match(/\b(\d{1,2})\s?[/.\-]\s?(\d{4}|\d{2})\b/);
  if (!m) return '';
  let y = +m[2]; if (y < 100) y += 2000;
  const mo = +m[1]; if (mo < 1 || mo > 12) return '';
  return `${y}-${pad2(mo)}-${pad2(new Date(Date.UTC(y, mo, 0)).getUTCDate())}`;
}

const COMUNIDADES = [
  [/servicio\s+c[aá]ntabro|cantabria/, 'Cantabria'], [/sespa|principado\s+de\s+asturias|asturias/, 'Asturias'], [/sermas|comunidad\s+de\s+madrid|madrid/, 'Madrid'],
  [/osakidetza|euskadi|pa[ií]s\s+vasco/, 'País Vasco'], [/catsalut|catalunya|cataluña|generalitat\s+de\s+catalunya/, 'Cataluña'],
  [/servicio\s+andaluz|andaluc[ií]a|junta\s+de\s+andaluc/, 'Andalucía'], [/sacyl|castilla\s+y\s+le[oó]n/, 'Castilla y León'], [/sergas|galicia|xunta/, 'Galicia'],
  [/osasunbidea|navarra/, 'Navarra'], [/generalitat\s+valenciana|comunitat\s+valenciana|\bsip\b/, 'Comunidad Valenciana'], [/ib-?salut|illes\s+balears|baleares/, 'Illes Balears'],
  [/sescam|castilla-?la\s+mancha/, 'Castilla-La Mancha'], [/servicio\s+murciano|regi[oó]n\s+de\s+murcia|murcia/, 'Región de Murcia'], [/arag[oó]n/, 'Aragón'],
  [/rioja\s+salud|la\s+rioja/, 'La Rioja'], [/extremadura|\bses\b/, 'Extremadura'], [/servicio\s+canario|canarias/, 'Canarias'], [/ingesa|ceuta|melilla/, 'Ceuta / Melilla'],
];
// palabras que no son nombres (cabeceras de la tarjeta)
const STOP = /tarjeta|sanitaria|individual|servicio|salud|sanidad|sanitario|gobierno|comunidad|consejer|junta|generalitat|xunta|region|principado|codigo|sistema|nacional|europea|european|insurance|health|card|valida|caduc|fecha|instituto|seguridad|social|ministerio|espana|españa|osakidetza|sacyl|sergas|sespa|sermas|catsalut|ib-salut|sescam|osasun|apellidos|nombre/;

/**
 * Datos de una tarjeta sanitaria: { kind: 'tsi'|'tse'|'', comunidad, cip, sns, nss, nombre_completo, nombre, apellidos,
 * fecha_nacimiento, caducidad, institucion, de_barras, checks, warnings, ok, found }.
 */
function parseHealthCard({ lines = [], codes = [] } = {}, today = new Date()) {
  const rows = toRows(lines).map((r) => r.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const all = rows.join('\n');
  const t = plain(all);
  const out = { kind: /europea|european|\bcarte\s+europ|\btse\b/.test(t) ? 'tse' : /tarjeta|sanitari|salud|osasun|cip\b/.test(t) ? 'tsi' : '',
    comunidad: '', cip: '', sns: '', nss: '', nombre_completo: '', nombre: '', apellidos: '', fecha_nacimiento: '', caducidad: '', institucion: '',
    de_barras: false, checks: {}, warnings: [] };
  for (const [re, n] of COMUNIDADES) if (re.test(t)) { out.comunidad = n; break; }

  // valor de una etiqueta: lo que sigue en el renglón o, si va sola, el renglón siguiente
  const after = (re) => {
    for (let i = 0; i < rows.length; i++) {
      const m = plain(rows[i]).match(re);
      if (!m) continue;
      const rest = rows[i].slice(m.index + m[0].length).replace(/^[\s:.\-–]+/, '').trim();
      if (rest) return rest;
      if (rows[i + 1]) return rows[i + 1];
    }
    return '';
  };
  const token = (s, min, max) => { // primer «código» de una línea: letras y números (se quitan espacios internos si forman uno)
    const c = String(s || '').toUpperCase();
    const joined = c.replace(/[\s.\-/]/g, '');
    const whole = joined.match(new RegExp(`^[A-Z0-9]{${min},${max}}`));
    if (whole && joined.length <= max) return whole[0];
    const m = c.match(new RegExp(`[A-Z0-9]{${min},${max}}`));
    return m ? m[0] : '';
  };

  // nº de la Seguridad Social: etiquetado o en cualquier parte (su control evita confusiones)
  out.nss = nssIn(after(/(?:n[ºo°.]*\s*)?(?:de\s+)?(?:la\s+)?seguridad\s+social|\bn\.?\s?a\.?\s?f\.?\b|\bnss\b|afiliaci[oó]n|6\.?\s*n[uú]mero\s+de\s+identificaci[oó]n\s+personal/)) || nssIn(all);
  if (out.nss) out.checks.nss = true;

  if (out.kind === 'tse') {
    const f = (n, re) => after(new RegExp(`(?:^|\\s)${n}[.)]?\\s*${re.source}`));
    out.apellidos = f(3, /apellidos?|surname|name/).replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ' -]/g, '').trim();
    out.nombre = f(4, /nombres?|given\s+names?|forenames?/).replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ' -]/g, '').trim();
    out.fecha_nacimiento = parseDate(f(5, /fecha\s+de\s+nacimiento|date\s+of\s+birth/));
    out.institucion = f(7, /n[uú]mero\s+de\s+identificaci[oó]n\s+de\s+la\s+instituci[oó]n|instituci[oó]n|institution/).slice(0, 60);
    out.cip = token(f(8, /n[uú]mero\s+de\s+identificaci[oó]n\s+de\s+la\s+tarjeta|n[uú]mero\s+de\s+(?:la\s+)?tarjeta|card/), 8, 20);
    out.caducidad = parseDate(f(9, /fecha\s+de\s+caducidad|expiry\s+date/), true);
    if (!out.nss) { const p = token(f(6, /n[uú]mero\s+de\s+identificaci[oó]n\s+personal|personal\s+identification/), 6, 20); if (p) out.nss = checkNss(p) || ''; }
    if (out.apellidos || out.nombre) out.nombre_completo = `${out.nombre} ${out.apellidos}`.trim();
  } else {
    // código SNS: 16 caracteres, etiquetado «Cód. SNS» o suelto (letras y números)
    const snsRaw = after(/c[oó]d(?:igo|\.)?\s*(?:de\s+)?(?:identificaci[oó]n\s+)?sns|\bsns\b/);
    const is16 = (x) => /^[A-Z0-9]{16}$/.test(x) && (x.match(/[A-Z]/g) || []).length >= 4 && (x.match(/\d/g) || []).length >= 4;
    out.sns = [token(snsRaw, 16, 16)].find(is16) || rows.map((r) => r.toUpperCase().split(/[^A-Z0-9]+/).find(is16)).find(Boolean) || '';
    // CIP autonómico: «CIP», «Nº tarjeta», «TIS», «SIP», «Código de identificación personal»
    const cipRaw = after(/\bcip(?:\s*-?\s*a(?:ut(?:on[oó]mico)?)?)?\b|c[oó]digo\s+de\s+identificaci[oó]n\s+personal|n[ºo°.]*\s*(?:de\s+)?tarjeta(?:\s+sanitaria)?\b|\btis\b|\bsip\b|n[ºo°.]*\s*(?:de\s+)?historia/);
    out.cip = token(cipRaw, 6, 20);
    if (out.cip && out.cip === out.sns) out.cip = '';
    if (out.cip && out.nss && out.cip.replace(/\D/g, '') === out.nss.replace(/\D/g, '')) out.cip = '';
    out.fecha_nacimiento = parseDate(after(/fecha\s+(?:de\s+)?nacimiento|f\.?\s*nac(?:imiento)?\.?|nacid[oa]/));
    out.caducidad = parseDate(after(/caduc(?:idad|a)|v[aá]lid[ao]\s+hasta|validez|fecha\s+de\s+fin/), true);
    // nombre: el primer renglón de 2 a 6 palabras solo con letras que no sea una cabecera
    const named = after(/\bnombre\b|\btitular\b/);
    const cand = [named, ...rows].map((r) => String(r || '').trim()).find((r) => /^[A-ZÁÉÍÓÚÜÑ][A-ZÁÉÍÓÚÜÑ' -]+(?:,\s*[A-ZÁÉÍÓÚÜÑ' -]+)?$/i.test(r)
      && r === r.toUpperCase() && r.split(/[\s,]+/).filter(Boolean).length >= 2 && r.split(/[\s,]+/).filter(Boolean).length <= 6 && !STOP.test(plain(r)));
    if (cand) {
      out.nombre_completo = cand.replace(/\s*,\s*/, ', ');
      const c = cand.split(/\s*,\s*/);
      if (c.length === 2) { out.apellidos = c[0]; out.nombre = c[1]; } // «APELLIDOS, NOMBRE»: el orden es seguro
    }
  }

  // códigos de barras: suelen llevar el CIP (o el código SNS)
  const bar = (codes || []).map((c) => String(c).trim().toUpperCase().replace(/\s/g, '')).filter((c) => /^[A-Z0-9]{6,24}$/.test(c));
  for (const b of bar) {
    if (out.sns && b === out.sns) { out.checks.sns = true; continue; }
    if (out.cip && (b === out.cip || b.endsWith(out.cip) || out.cip.endsWith(b))) { out.checks.cip = true; continue; }
    if (!out.sns && /^[A-Z0-9]{16}$/.test(b) && /[A-Z]{4}/.test(b) && /\d{4}/.test(b)) { out.sns = b; out.checks.sns = true; continue; }
    if (!out.cip && !checkNss(b)) { out.cip = b; out.de_barras = true; out.checks.cip = true; }
  }

  const now = today.toISOString().slice(0, 10);
  if (out.caducidad && out.caducidad < now) out.warnings.push('La tarjeta está caducada.');
  if (out.fecha_nacimiento && out.fecha_nacimiento > now) { out.warnings.push('La fecha de nacimiento leída es posterior a hoy: revísala.'); out.fecha_nacimiento = ''; }
  if (!out.cip && !out.sns && !out.nss) out.warnings.push('No se ha encontrado el número de la tarjeta.');
  out.found = !!(out.cip || out.sns || out.nss);
  out.ok = out.found && out.warnings.length === 0 && !!(out.checks.nss || out.checks.cip || out.checks.sns);
  return out;
}

/** ¿Es el mismo nombre? Compara palabras sin tildes ni mayúsculas (el orden da igual). */
function sameName(a, b) {
  const w = (s) => plain(s).replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((x) => x.length > 1 && !['de', 'del', 'la', 'las', 'los', 'y'].includes(x));
  const A = w(a); const B = w(b);
  if (!A.length || !B.length) return null;
  const common = A.filter((x) => B.includes(x)).length;
  return common >= Math.min(A.length, B.length, 2);
}

module.exports = { parseHealthCard, checkNss, nssIn, parseDate, sameName };
