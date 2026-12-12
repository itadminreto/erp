'use strict';
// Lectura de la zona MRZ (las líneas con «<<<» de DNI, TIE/NIE, pasaportes y otros documentos de viaje, ICAO 9303).
// Recibe las líneas que devuelve el OCR y saca los datos comprobando sus dígitos de control:
// si un dígito no cuadra se avisa y ese dato no se da por bueno.
const V = require('./validators');

/** Códigos ICAO de 3 letras → ISO de 2 (los países de la lista del ERP). */
const ISO3 = {
  ESP: 'ES', PRT: 'PT', FRA: 'FR', AND: 'AD', D: 'DE', DEU: 'DE', ITA: 'IT', GBR: 'GB', IRL: 'IE', NLD: 'NL', BEL: 'BE', LUX: 'LU', CHE: 'CH',
  AUT: 'AT', POL: 'PL', CZE: 'CZ', SVK: 'SK', HUN: 'HU', ROU: 'RO', BGR: 'BG', GRC: 'GR', HRV: 'HR', SVN: 'SI', SWE: 'SE', NOR: 'NO', DNK: 'DK',
  FIN: 'FI', LTU: 'LT', LVA: 'LV', EST: 'EE', UKR: 'UA', MDA: 'MD', RUS: 'RU', GEO: 'GE', ARM: 'AM', TUR: 'TR', MAR: 'MA', DZA: 'DZ', TUN: 'TN',
  SEN: 'SN', MLI: 'ML', GMB: 'GM', GIN: 'GN', GHA: 'GH', NGA: 'NG', MRT: 'MR', CMR: 'CM', GNQ: 'GQ', EGY: 'EG', CHN: 'CN', IND: 'IN', PAK: 'PK',
  BGD: 'BD', PHL: 'PH', SYR: 'SY', AFG: 'AF', USA: 'US', CAN: 'CA', MEX: 'MX', CUB: 'CU', DOM: 'DO', HND: 'HN', NIC: 'NI', SLV: 'SV', GTM: 'GT',
  CRI: 'CR', PAN: 'PA', COL: 'CO', VEN: 'VE', ECU: 'EC', PER: 'PE', BOL: 'BO', PRY: 'PY', URY: 'UY', ARG: 'AR', CHL: 'CL', BRA: 'BR',
};

const VAL = (c) => (c === '<' ? 0 : /\d/.test(c) ? Number(c) : c.charCodeAt(0) - 55);
/** Dígito de control ICAO (pesos 7, 3, 1). */
const checkDigit = (s) => String([...s].reduce((sum, c, i) => sum + VAL(c) * [7, 3, 1][i % 3], 0) % 10);

// Confusiones típicas del OCR según la posición sea de números o de letras
const TO_NUM = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', B: '8', G: '6', T: '7' };
const TO_ALPHA = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 8: 'B', 6: 'G' };
const num = (s) => [...s].map((c) => TO_NUM[c] || c).join('');
const alpha = (s) => [...s].map((c) => TO_ALPHA[c] || c).join('');

/** Normaliza una línea del OCR: mayúsculas, sin espacios, ««» y similares como «<». */
function norm(t) {
  let s = String(t || '').toUpperCase().replace(/\s+/g, '').replace(/[«‹＜〈<(\[{く]/g, '<').replace(/[^A-Z0-9<]/g, '');
  // relleno «<<<<» leído como «KKKK» (o «LLLL»): solo en renglones largos y pegado a otro «<» o al final
  if (s.length >= 26) s = s.replace(/[KL]{3,}(?=<|$)|(?<=<)[KL]{3,}/g, (m) => '<'.repeat(m.length));
  return s;
}
const fit = (s, n) => (s.length >= n ? s.slice(0, n) : s + '<'.repeat(n - s.length));

/** Busca el bloque MRZ entre las líneas: 3×30 (TD1, DNI/TIE), 2×36 (TD2) o 2×44 (TD3, pasaporte). */
function findBlock(lines) {
  const L = lines.map(norm).filter((s) => s.length >= 26 && /</.test(s));
  for (let i = 0; i < L.length; i++) {
    const a = L[i];
    if (a.length >= 40 && /^P/.test(a) && L[i + 1] && L[i + 1].length >= 38) return { format: 'TD3', rows: [fit(a, 44), fit(L[i + 1], 44)] };
    if (/^[ACI]/.test(a) && L[i + 1] && L[i + 2] && a.length <= 34) return { format: 'TD1', rows: [fit(a, 30), fit(L[i + 1], 30), fit(L[i + 2], 30)] };
    if (a.length >= 34 && a.length <= 39 && /^[ACIV]/.test(a) && L[i + 1]) return { format: 'TD2', rows: [fit(a, 36), fit(L[i + 1], 36)] };
  }
  // pasaporte con la primera línea mal leída: la segunda (44) es inconfundible
  const sec = L.findIndex((s) => s.length >= 42 && /^[A-Z0-9<]{9}\d[A-Z<]{3}\d{6}/.test(num(s.slice(0, 10)) + s.slice(10)));
  if (sec > 0) return { format: 'TD3', rows: [fit(L[sec - 1], 44), fit(L[sec], 44)] };
  return null;
}

/** «YYMMDD» → «YYYY-MM-DD». Nacimiento: siglo pasado si saldría futuro; caducidad: siempre 20xx. */
function date6(s, kind) {
  if (!/^\d{6}$/.test(s)) return '';
  const yy = Number(s.slice(0, 2)), mm = Number(s.slice(2, 4)), dd = Number(s.slice(4, 6));
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return '';
  const now = new Date().getFullYear() % 100;
  const year = kind === 'birth' ? (yy > now ? 1900 + yy : 2000 + yy) : 2000 + yy;
  return `${year}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}
const title = (s) => s.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase());
/** «APELLIDO1<APELLIDO2<<NOMBRE<COMPUESTO» → apellidos y nombre. */
function names(s) {
  const clean = alpha(s).replace(/<+$/, '');
  const [sur, giv = ''] = clean.split('<<');
  const surnames = sur.split('<').filter(Boolean).map(title);
  return { apellidos: surnames.join(' '), apellido1: surnames[0] || '', apellido2: surnames.slice(1).join(' '), nombre: giv.split('<').filter(Boolean).map(title).join(' ') };
}

/**
 * Lee la MRZ de las líneas del OCR. Devuelve null si no hay MRZ o
 * { format, doc_type, kind (dni|nie|pas|otro), country, numero, doc_value, apellido1, apellido2, apellidos, nombre,
 *   fecha_nacimiento, sexo ('M'|'F'|''), nacionalidad (ISO2), caducidad, checks: {campo: bool}, ok, warnings: [] }
 */
function parseMrz(lines) {
  const blk = findBlock(Array.isArray(lines) ? lines : String(lines).split(/\r?\n/));
  if (!blk) return null;
  const r = blk.rows; const out = { format: blk.format, checks: {}, warnings: [] };
  let docNo, docCd, opt1 = '', birth, birthCd, sex, exp, expCd, nat, nameLine, composite, compositeCd, issuer;
  if (blk.format === 'TD1') {
    out.doc_type = alpha(r[0].slice(0, 2)); issuer = alpha(r[0].slice(2, 5));
    docNo = r[0].slice(5, 14); docCd = num(r[0][14]); opt1 = r[0].slice(15, 30);
    birth = num(r[1].slice(0, 6)); birthCd = num(r[1][6]); sex = r[1][7]; exp = num(r[1].slice(8, 14)); expCd = num(r[1][14]);
    nat = alpha(r[1].slice(15, 18)); nameLine = r[2];
    composite = r[0].slice(5, 30) + r[1].slice(0, 7) + r[1].slice(8, 15) + r[1].slice(18, 29); compositeCd = num(r[1][29]);
  } else {
    const W = blk.format === 'TD3' ? 44 : 36;
    out.doc_type = alpha(r[0].slice(0, 2)); issuer = alpha(r[0].slice(2, 5)); nameLine = r[0].slice(5, W);
    docNo = r[1].slice(0, 9); docCd = num(r[1][9]); nat = alpha(r[1].slice(10, 13));
    birth = num(r[1].slice(13, 19)); birthCd = num(r[1][19]); sex = r[1][20]; exp = num(r[1].slice(21, 27)); expCd = num(r[1][27]);
    opt1 = r[1].slice(28, W === 44 ? 42 : 35);
    composite = r[1].slice(0, 10) + r[1].slice(13, 20) + r[1].slice(21, W - 1); compositeCd = num(r[1][W - 1]);
  }
  // corregir confusiones en el número de documento solo si así cuadra su dígito de control
  if (checkDigit(docNo) !== docCd) { for (const alt of [num(docNo), docNo.replace(/0/g, 'O')]) if (checkDigit(alt) === docCd) { docNo = alt; break; } }
  out.checks.numero = checkDigit(docNo) === docCd;
  out.checks.nacimiento = checkDigit(birth) === birthCd;
  out.checks.caducidad = checkDigit(exp) === expCd;
  out.checks.global = checkDigit(docNo + composite.slice(9)) === compositeCd;
  out.numero_soporte = docNo.replace(/<+$/, '');
  out.issuer = ISO3[issuer] || issuer.replace(/</g, '');
  out.nacionalidad = ISO3[nat] || '';
  out.nacionalidad_icao = nat.replace(/</g, '');
  out.fecha_nacimiento = out.checks.nacimiento ? date6(birth, 'birth') : '';
  out.caducidad = out.checks.caducidad ? date6(exp, 'exp') : '';
  out.sexo = sex === 'M' || sex === 'F' ? sex : '';
  Object.assign(out, names(nameLine));
  // Tipo de documento y número que interesa guardar
  const optClean = opt1.replace(/<+$/, '').replace(/</g, '');
  const isPassport = out.doc_type[0] === 'P';
  out.kind = 'otro';
  if (!isPassport && out.issuer === 'ES') {
    // DNI y TIE españoles: el número de soporte va en el primer campo; el DNI/NIE, en los datos opcionales
    const cand = optClean || out.numero_soporte;
    const c = V.checkDoc(num(cand.slice(0, 8)) + alpha(cand.slice(8, 9)), { allowed: ['dni', 'nie'] });
    const c2 = c.ok ? c : V.checkDoc(cand[0] + num(cand.slice(1, 8)) + alpha(cand.slice(8, 9)), { allowed: ['dni', 'nie'] });
    if (c2.ok) { out.kind = c2.kind; out.numero = c2.value; out.doc_value = c2.value; out.checks.letra = true; }
    else { out.kind = /^[XYZ]/.test(cand) ? 'nie' : 'dni'; out.numero = cand; out.checks.letra = false; out.warnings.push('La letra del DNI/NIE no cuadra: revisa el número'); }
  } else {
    out.kind = isPassport ? 'pas' : 'otro';
    out.numero = out.numero_soporte;
    const ctry = out.issuer.length === 2 ? out.issuer : out.nacionalidad;
    if (isPassport && ctry && V.COUNTRIES[ctry]) {
      const c = V.checkDoc(`${ctry}:${out.numero}`, { allowed: ['pas'] });
      out.doc_value = c.ok ? c.value : `${ctry}:${out.numero}`;
      if (!c.ok) out.warnings.push(c.msg);
    } else if (isPassport) {
      out.warnings.push(`País del pasaporte (${issuer.replace(/</g, '')}) no está en la lista: elígelo a mano`);
    }
    // pasaporte español: el DNI va en los datos opcionales
    if (isPassport && out.issuer === 'ES' && optClean) { const c = V.checkDoc(optClean, { allowed: ['dni', 'nie'] }); if (c.ok) out.dni_en_pasaporte = c.value; }
  }
  if (!out.checks.numero) out.warnings.push('El número del documento no cuadra con su dígito de control');
  if (!out.checks.nacimiento) out.warnings.push('No se ha podido leer bien la fecha de nacimiento');
  if (!out.checks.caducidad) out.warnings.push('No se ha podido leer bien la fecha de caducidad');
  if (out.caducidad && out.caducidad < new Date().toISOString().slice(0, 10)) out.warnings.push(`Documento caducado (${out.caducidad.split('-').reverse().join('/')})`);
  out.note = 'La banda no lleva tildes ni «ñ»: revisa el nombre y los apellidos';
  out.ok = out.checks.numero && out.checks.nacimiento && out.checks.caducidad && out.checks.letra !== false;
  return out;
}

module.exports = { parseMrz, checkDigit, ISO3, norm };
