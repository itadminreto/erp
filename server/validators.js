'use strict';
// Validación de documentos de identidad (DNI, NIE, CIF, pasaporte) y matrículas, con su país.
// Este mismo fichero lo usan el servidor (comprobación definitiva) y el navegador (aviso al escribir):
// se sirve en /js/validators.js envuelto como módulo. No debe usar require.

/** Países (código ISO y nombre) para pasaportes y matrículas extranjeras. */
const COUNTRIES = {
  ES: 'España', PT: 'Portugal', FR: 'Francia', AD: 'Andorra', DE: 'Alemania', IT: 'Italia', GB: 'Reino Unido', IE: 'Irlanda', NL: 'Países Bajos',
  BE: 'Bélgica', LU: 'Luxemburgo', CH: 'Suiza', AT: 'Austria', PL: 'Polonia', CZ: 'Chequia', SK: 'Eslovaquia', HU: 'Hungría', RO: 'Rumanía',
  BG: 'Bulgaria', GR: 'Grecia', HR: 'Croacia', SI: 'Eslovenia', SE: 'Suecia', NO: 'Noruega', DK: 'Dinamarca', FI: 'Finlandia', LT: 'Lituania',
  LV: 'Letonia', EE: 'Estonia', UA: 'Ucrania', MD: 'Moldavia', RU: 'Rusia', GE: 'Georgia', AM: 'Armenia', TR: 'Turquía', MA: 'Marruecos',
  DZ: 'Argelia', TN: 'Túnez', SN: 'Senegal', ML: 'Malí', GM: 'Gambia', GN: 'Guinea', GH: 'Ghana', NG: 'Nigeria', MR: 'Mauritania',
  CM: 'Camerún', GQ: 'Guinea Ecuatorial', EG: 'Egipto', CN: 'China', IN: 'India', PK: 'Pakistán', BD: 'Bangladés', PH: 'Filipinas',
  SY: 'Siria', AF: 'Afganistán', US: 'Estados Unidos', CA: 'Canadá', MX: 'México', CU: 'Cuba', DO: 'República Dominicana', HN: 'Honduras',
  NI: 'Nicaragua', SV: 'El Salvador', GT: 'Guatemala', CR: 'Costa Rica', PA: 'Panamá', CO: 'Colombia', VE: 'Venezuela', EC: 'Ecuador',
  PE: 'Perú', BO: 'Bolivia', PY: 'Paraguay', UY: 'Uruguay', AR: 'Argentina', CL: 'Chile', BR: 'Brasil',
};
const clean = (s) => String(s ?? '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[\s.\-_/]/g, '');
const DNI_LETTERS = 'TRWAGMYFPDXBNJZSQVHLCKE';
const dniLetter = (n) => DNI_LETTERS[Number(n) % 23];

// ---------- documentos de identidad ----------
/** Letra o dígito de control de un CIF (NIF de empresa). */
function cifControl(letter, digits) {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const d = Number(digits[i]);
    if (i % 2 === 0) { const x = d * 2; sum += Math.floor(x / 10) + (x % 10); } else sum += d;
  }
  const c = (10 - (sum % 10)) % 10;
  return { digit: String(c), letter: 'JABCDEFGHI'[c] };
}
/** Formatos de pasaporte conocidos; el resto, de 5 a 12 letras y números. */
const PASSPORT = {
  ES: [/^[A-Z]{3}\d{6}$/, '3 letras y 6 números (p. ej. PAA123456)'],
  FR: [/^\d{2}[A-Z]{2}\d{5}$/, '2 números, 2 letras y 5 números (p. ej. 12AB34567)'],
  IT: [/^[A-Z]{2}\d{7}$/, '2 letras y 7 números'],
  PT: [/^[A-Z]{1,2}\d{6}$/, '1 o 2 letras y 6 números'],
  DE: [/^[CFGHJKLMNPRTVWXYZ0-9]{9}$/, '9 letras y números'],
  GB: [/^\d{9}$/, '9 números'],
  US: [/^([A-Z]\d{8}|\d{9})$/, '9 números (o 1 letra y 8 números)'],
  MA: [/^[A-Z]{1,2}\d{6,7}$/, '1 o 2 letras y 6 o 7 números'],
  RO: [/^\d{8,9}$/, '8 o 9 números'],
};
const KINDS = { dni: 'DNI', nie: 'NIE', cif: 'CIF', pas: 'Pasaporte' };

/**
 * Comprueba un documento. `opts.allowed`: tipos admitidos (dni, nie, cif, pas); `opts.kind`: 'pas' para pasaporte;
 * `opts.country`: país del pasaporte. Devuelve { ok, value, kind, country, msg }.
 * El valor guardado es «12345678Z» (DNI/NIE/CIF) o «FR:12AB34567» (pasaporte, con su país).
 */
function checkDoc(raw, opts = {}) {
  const allowed = opts.allowed && opts.allowed.length ? opts.allowed : ['dni', 'nie', 'pas'];
  let s = String(raw ?? '').trim().toUpperCase();
  let country = opts.country || '';
  const pre = s.match(/^([A-Z]{2}):\s*(.+)$/); // «FR:12AB34567»
  let kind = opts.kind || '';
  if (pre) { country = pre[1]; s = pre[2]; kind = 'pas'; }
  s = clean(s);
  if (!s) return { ok: false, msg: 'Vacío' };
  const not = (k) => ({ ok: false, kind: k, msg: `Aquí no se admite ${KINDS[k]} (se admite: ${allowed.map((x) => KINDS[x]).join(', ')})` });
  if (kind !== 'pas') {
    let m = s.match(/^(\d{1,8})([A-Z]?)$/);
    if (m && (m[1].length >= 7 || m[2])) { // DNI (se completan los ceros a la izquierda)
      if (!allowed.includes('dni')) return not('dni');
      const num = m[1].padStart(8, '0'); const L = dniLetter(num);
      if (!m[2]) return { ok: false, kind: 'dni', msg: `Falta la letra del DNI: sería ${num}${L}`, hint: num + L };
      if (m[2] !== L) return { ok: false, kind: 'dni', msg: `La letra del DNI no es correcta: con ${num} corresponde la ${L}`, hint: num + L };
      return { ok: true, kind: 'dni', country: 'ES', value: num + L };
    }
    m = s.match(/^([XYZ])(\d{1,7})([A-Z]?)$/);
    if (m) {
      if (!allowed.includes('nie')) return not('nie');
      const num = m[2].padStart(7, '0'); const L = dniLetter(String('XYZ'.indexOf(m[1])) + num);
      if (!m[3]) return { ok: false, kind: 'nie', msg: `Falta la letra del NIE: sería ${m[1]}${num}${L}`, hint: m[1] + num + L };
      if (m[3] !== L) return { ok: false, kind: 'nie', msg: `La letra del NIE no es correcta: corresponde la ${L}`, hint: m[1] + num + L };
      return { ok: true, kind: 'nie', country: 'ES', value: m[1] + num + L };
    }
    m = s.match(/^([ABCDEFGHJNPQRSUVW])(\d{7})([0-9A-J])$/);
    if (m && allowed.includes('cif')) {
      const c = cifControl(m[1], m[2]);
      const onlyLetter = 'KPQRSNW'.includes(m[1]) || m[2].startsWith('00'); const onlyDigit = 'ABEH'.includes(m[1]);
      const good = onlyLetter ? m[3] === c.letter : onlyDigit ? m[3] === c.digit : (m[3] === c.letter || m[3] === c.digit);
      if (!good) return { ok: false, kind: 'cif', msg: `El dígito de control del CIF no es correcto: corresponde ${onlyLetter ? c.letter : c.digit}`, hint: m[1] + m[2] + (onlyLetter ? c.letter : c.digit) };
      return { ok: true, kind: 'cif', country: 'ES', value: m[1] + m[2] + m[3] };
    }
    if (!allowed.includes('pas')) {
      return { ok: false, msg: `No es un ${allowed.map((x) => KINDS[x]).join(' / ')} válido` + (allowed.includes('dni') ? ' (DNI: 8 números y letra; NIE: X, Y o Z, 7 números y letra)' : '') };
    }
    kind = 'pas';
  }
  if (!allowed.includes('pas')) return not('pas');
  country = country || 'ES';
  if (!COUNTRIES[country]) return { ok: false, kind: 'pas', msg: 'Elige el país del pasaporte' };
  const f = PASSPORT[country];
  if (f ? !f[0].test(s) : !/^[A-Z0-9]{5,12}$/.test(s)) {
    return { ok: false, kind: 'pas', country, msg: `Pasaporte de ${COUNTRIES[country]} no válido: ${f ? f[1] : 'de 5 a 12 letras y números'}` };
  }
  return { ok: true, kind: 'pas', country, value: `${country}:${s}` };
}
/** Datos para mostrar un documento guardado: tipo, país y número. */
function docInfo(v) {
  const s = String(v || '');
  const m = s.match(/^([A-Z]{2}):(.+)$/);
  if (m) return { kind: 'pas', label: 'Pasaporte', country: m[1], number: m[2] };
  if (/^\d{8}[A-Z]$/.test(s)) return { kind: 'dni', label: 'DNI', country: 'ES', number: s };
  if (/^[XYZ]\d{7}[A-Z]$/.test(s)) return { kind: 'nie', label: 'NIE', country: 'ES', number: s };
  if (/^[A-Z]\d{7}[0-9A-J]$/.test(s)) return { kind: 'cif', label: 'CIF', country: 'ES', number: s };
  return { kind: '', label: '', country: '', number: s };
}

// ---------- matrículas ----------
const PROVINCES = ['A', 'AB', 'AL', 'AV', 'B', 'BA', 'BI', 'BU', 'C', 'CA', 'CC', 'CE', 'CO', 'CR', 'CS', 'CU', 'GC', 'GE', 'GI', 'GR', 'GU', 'H', 'HU', 'IB', 'J',
  'L', 'LE', 'LO', 'LR', 'LU', 'M', 'MA', 'ML', 'MU', 'NA', 'O', 'OR', 'OU', 'P', 'PM', 'PO', 'S', 'SA', 'SE', 'SG', 'SO', 'SS', 'T', 'TE', 'TF', 'TO', 'V', 'VA', 'VI', 'Z', 'ZA'];
const CONS = 'BCDFGHJKLMNPRSTVWXYZ'; // las matrículas actuales no llevan vocales, Ñ ni Q
/** Formatos de matrícula por país: [expresión sobre el texto sin espacios, cómo se escribe, ejemplo]. */
const PLATES = {
  PT: [/^([A-Z]{2})(\d{2})([A-Z]{2})$|^(\d{2})([A-Z]{2})(\d{2})$|^(\d{2})(\d{2})([A-Z]{2})$|^([A-Z]{2})(\d{2})(\d{2})$/, (m) => m.slice(1).filter(Boolean).join('-'), 'AA-00-AA'],
  FR: [/^([A-Z]{2})(\d{3})([A-Z]{2})$/, (m) => `${m[1]}-${m[2]}-${m[3]}`, 'AB-123-CD'],
  IT: [/^([A-Z]{2})(\d{3})([A-Z]{2})$/, (m) => `${m[1]} ${m[2]} ${m[3]}`, 'AB 123 CD'],
  GB: [/^([A-Z]{2}\d{2})([A-Z]{3})$/, (m) => `${m[1]} ${m[2]}`, 'AB12 CDE'],
  BE: [/^(\d)([A-Z]{3})(\d{3})$/, (m) => `${m[1]}-${m[2]}-${m[3]}`, '1-ABC-123'],
  AD: [/^([A-Z])(\d{4})$/, (m) => `${m[1]}${m[2]}`, 'A1234'],
  DE: [/^([A-Z]{1,3})([A-Z]{1,2})(\d{1,4}[EH]?)$/, (m) => `${m[1]} ${m[2]} ${m[3]}`, 'B AB 1234'],
};
/**
 * Comprueba una matrícula. Sin país, de España (actual, provincial antigua, ciclomotor, remolque, histórico…).
 * Valor guardado: «1234 BCD» / «M-1234-AB» (España) o «FR:AB-123-CD» (extranjera, con su país).
 */
function checkPlate(raw, opts = {}) {
  let s = String(raw ?? '').trim().toUpperCase();
  let country = opts.country || '';
  const pre = s.match(/^([A-Z]{2}):\s*(.+)$/);
  if (pre) { country = pre[1]; s = pre[2]; }
  const spaced = s.replace(/[.\-_/]/g, ' ').replace(/\s+/g, ' ').trim();
  s = clean(s);
  if (!s) return { ok: false, msg: 'Vacía' };
  if (!country || country === 'ES') {
    let m = s.match(/^([CREHPSTV]?)(\d{4})([A-Z]{3})$/); // actual: 1234 BCD (y C 1234 BCD ciclomotor, R remolque, E especial, H histórico…)
    if (m) {
      if ([...m[3]].some((c) => !CONS.includes(c))) return { ok: false, country: 'ES', msg: 'Las matrículas actuales no llevan vocales, Ñ ni Q (p. ej. 1234 BCD)' };
      return { ok: true, country: 'ES', value: `${m[1] ? m[1] + ' ' : ''}${m[2]} ${m[3]}` };
    }
    m = s.match(/^([A-Z]{1,2})(\d{1,6})([A-Z]{0,2})$/); // provincial antigua: M-1234-AB, ZA-8244-F
    if (m && PROVINCES.includes(m[1]) && (m[3] || m[2].length <= 6)) return { ok: true, country: 'ES', value: `${m[1]}-${m[2]}${m[3] ? '-' + m[3] : ''}` };
    if (m && !PROVINCES.includes(m[1]) && m[3]) return { ok: false, country: 'ES', msg: `«${m[1]}» no es una provincia (formato antiguo: M-1234-AB)` };
    if (!country) return { ok: false, country: 'ES', msg: 'No es una matrícula española válida (1234 BCD o M-1234-AB). Si es extranjera, elige el país.' };
    return { ok: false, country: 'ES', msg: 'No es una matrícula española válida (1234 BCD o M-1234-AB)' };
  }
  if (!COUNTRIES[country]) return { ok: false, msg: 'País no válido' };
  const f = PLATES[country];
  if (country === 'DE') { // en Alemania hace falta el espacio entre distrito y letras
    const m = spaced.match(/^([A-Z]{1,3}) ([A-Z]{1,2}) ?(\d{1,4}[EH]?)$/);
    return m ? { ok: true, country, value: `DE:${m[1]} ${m[2]} ${m[3]}` } : { ok: false, country, msg: 'Matrícula alemana no válida (p. ej. B AB 1234, con espacios)' };
  }
  if (f) {
    const m = s.match(f[0]);
    return m ? { ok: true, country, value: `${country}:${f[1](m)}` } : { ok: false, country, msg: `Matrícula de ${COUNTRIES[country]} no válida (p. ej. ${f[2]})` };
  }
  if (!/^[A-Z0-9]{2,10}$/.test(s)) return { ok: false, country, msg: 'Matrícula no válida: de 2 a 10 letras y números' };
  return { ok: true, country, value: `${country}:${spaced}` };
}
/** Datos para mostrar una matrícula guardada: país y texto. */
function plateInfo(v) {
  const s = String(v || '');
  const m = s.match(/^([A-Z]{2}):(.+)$/);
  return m ? { country: m[1], number: m[2] } : { country: s ? 'ES' : '', number: s };
}

module.exports = { COUNTRIES, KINDS, checkDoc, docInfo, checkPlate, plateInfo, dniLetter, PASSPORT, PLATES };
