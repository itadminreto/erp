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
  MA: [/^(\d{1,5})([A-Z])(\d{1,2})$/, (m) => `${m[1]}-${m[2]}-${m[3]}`, '12345-A-6'],
  RO: [/^(B)(\d{2,3})([A-Z]{3})$|^(AB|AR|AG|BC|BH|BN|BT|BV|BR|BZ|CS|CL|CJ|CT|CV|DB|DJ|GL|GR|GJ|HR|HD|IL|IS|IF|MM|MH|MS|NT|OT|PH|SM|SJ|SB|SV|TR|TM|TL|VS|VL|VN)(\d{2})([A-Z]{3})$/, (m) => m.slice(1).filter(Boolean).join(' '), 'B 123 ABC / CJ 12 ABC'],
  BG: [/^([ABCEHKMOPTXY]{1,2})(\d{4})([ABCEHKMOPTXY]{2})$/, (m) => `${m[1]} ${m[2]} ${m[3]}`, 'CA 1234 AB'],
  UA: [/^([A-Z]{2})(\d{4})([A-Z]{2})$/, (m) => `${m[1]} ${m[2]} ${m[3]}`, 'AA 1234 BB'],
  NL: [null, null, '12-ABC-3'], // se comprueba aparte (nlPlate)
  PL: [/^([A-Z]{2,3})([A-Z0-9]{4,5})$/, (m) => `${m[1]} ${m[2]}`, 'WA 12345'],
  CH: [/^(AG|AI|AR|BE|BL|BS|FR|GE|GL|GR|JU|LU|NE|NW|OW|SG|SH|SO|SZ|TG|TI|UR|VD|VS|ZG|ZH)(\d{1,6})$/, (m) => `${m[1]} ${m[2]}`, 'ZH 123456'],
  IE: [/^(\d{2,3})([A-Z]{1,2})(\d{1,6})$/, (m) => `${m[1]}-${m[2]}-${m[3]}`, '12-D-12345'],
  LU: [/^([A-Z]{2})(\d{4})$/, (m) => `${m[1]} ${m[2]}`, 'AB 1234'],
  AT: [/^([A-Z]{1,2})(\d{1,5}[A-Z]{0,2}|[A-Z]{1,3}\d{1,3})$/, (m) => `${m[1]} ${m[2]}`, 'W 12345A'],
  CZ: [/^(\d[A-Z][A-Z0-9])(\d{4})$/, (m) => `${m[1]} ${m[2]}`, '1AB 2345'],
  SK: [/^([A-Z]{2})(\d{3})([A-Z]{2})$/, (m) => `${m[1]}${m[2]}${m[3]}`, 'BA123AB'],
  HU: [/^([A-Z]{3})(\d{3})$|^([A-Z]{4})(\d{3})$/, (m) => m.slice(1).filter(Boolean).join('-'), 'ABC-123'],
  GR: [/^([A-Z]{3})(\d{4})$/, (m) => `${m[1]}-${m[2]}`, 'ABC-1234'],
  LT: [/^([A-Z]{3})(\d{3})$/, (m) => `${m[1]} ${m[2]}`, 'ABC 123'],
  SE: [/^([A-Z]{3})(\d{2}[A-Z0-9])$/, (m) => `${m[1]} ${m[2]}`, 'ABC 123'],
  FI: [/^([A-Z]{2,3})(\d{1,3})$/, (m) => `${m[1]}-${m[2]}`, 'ABC-123'],
  NO: [/^([A-Z]{2})(\d{4,5})$/, (m) => `${m[1]} ${m[2]}`, 'AB 12345'],
  DK: [/^([A-Z]{2})(\d{2})(\d{3})$/, (m) => `${m[1]} ${m[2]} ${m[3]}`, 'AB 12 345'],
  HR: [/^([A-Z]{2})(\d{3,4})([A-Z]{1,2})$/, (m) => `${m[1]} ${m[2]}-${m[3]}`, 'ZG 1234-AB'],
  TR: [/^(\d{2})([A-Z]{1,3})(\d{2,4})$/, (m) => `${m[1]} ${m[2]} ${m[3]}`, '34 ABC 123'],
  DZ: [/^(\d{5,6})(\d{3})(\d{2})$/, (m) => `${m[1]} ${m[2]} ${m[3]}`, '12345 116 16'],
};
/** Orden en que se prueban los países al adivinar (los más frecuentes en España primero). */
const PLATE_GUESS = ['PT', 'FR', 'MA', 'RO', 'GB', 'IT', 'DE', 'BE', 'NL', 'AD', 'BG', 'UA', 'CH', 'IE', 'PL', 'LU', 'CZ', 'HU', 'GR', 'TR', 'HR', 'AT', 'SK', 'LT', 'SE', 'FI', 'NO', 'DK', 'DZ'];
/** Países que van con guiones (si se escribe con guiones, se prefieren) y con espacios. */
const PLATE_DASH = ['FR', 'PT', 'NL', 'BE', 'MA', 'IE', 'HU', 'GR', 'FI', 'HR'];
/** Neerlandesas: seis caracteres en tres grupos separados por guiones (12-ABC-3, AB-123-C, 1-ABC-23…). */
function nlPlate(spaced) {
  const g = spaced.split(/[\s-]+/);
  if (g.length !== 3 || g.join('').length !== 6) return null;
  if (!g.every((x) => /^([A-Z]+|\d+)$/.test(x))) return null;
  if (!g.some((x) => /\d/.test(x)) || !g.some((x) => /[A-Z]/.test(x))) return null;
  if (/[^BDFGHJKLNPRSTVXZ\d]/.test(g.join(''))) return null; // sin vocales, C, M, Q, W ni Y
  return g.join('-');
}
/**
 * Adivina de qué país extranjero es una matrícula por su formato. Devuelve los países posibles, el más probable primero
 * (p. ej. AB-123-CD → Francia; AB 123 CD → Italia o Francia).
 */
function guessPlate(raw) {
  const t = String(raw ?? '').trim().toUpperCase();
  if (!t || /^[A-Z]{2}:/.test(t)) return [];
  const dash = /-/.test(t);
  const spaced = t.replace(/[._/]/g, ' ').replace(/\s+/g, ' ').trim();
  const out = [];
  for (const c of PLATE_GUESS) {
    if (c === 'DE' && !/ /.test(spaced.replace(/-/g, ' '))) continue; // alemana: solo si va con espacios (si no, se confunde con todo)
    if (['PL', 'AT', 'FI', 'NO', 'LU', 'SE', 'NL', 'DZ'].includes(c) && !/[\s-]/.test(t)) continue; // formatos muy abiertos: solo escritos con separador
    const r = checkPlate(`${c}:${t}`);
    if (r.ok) out.push({ country: c, value: r.value });
  }
  // el separador escrito decide el primero (AB-123-CD Francia, AB 123 CD Italia); los demás, por frecuencia
  const pref = dash ? out.findIndex((x) => PLATE_DASH.includes(x.country)) : / /.test(t) ? out.findIndex((x) => !PLATE_DASH.includes(x.country)) : -1;
  if (pref > 0) out.unshift(...out.splice(pref, 1));
  // AB12 CDE (Reino Unido) frente a CJ 12 ABC (Rumanía): el espacio tras las dos letras es rumano
  const gb = out.findIndex((x) => x.country === 'GB');
  if (gb > 0 && !/^[A-Z]{1,2}[\s-]\d/.test(t)) out.unshift(...out.splice(gb, 1));
  return out;
}
/**
 * Comprueba una matrícula. Sin país, se prueba como española (actual, provincial antigua, ciclomotor, remolque, histórico…)
 * y, si no lo es, se busca por su formato de qué país es (con `guessed` y los otros posibles en `alt`).
 * Con «ES:», solo española. Valor guardado: «1234 BCD» / «M-1234-AB» (España) o «FR:AB-123-CD» (extranjera, con su país).
 */
function checkPlate(raw, opts = {}) {
  let s = String(raw ?? '').trim().toUpperCase();
  let country = opts.country || '';
  const pre = s.match(/^([A-Z]{2}):\s*(.+)$/);
  if (pre) { country = pre[1]; s = pre[2]; }
  const rawUp = s;
  const spaced = s.replace(/[.\-_/]/g, ' ').replace(/\s+/g, ' ').trim();
  s = clean(s);
  if (!s) return { ok: false, msg: 'Vacía' };
  if (!country || country === 'ES') {
    let err = null;
    let m = s.match(/^([CREHPSTV]?)(\d{4})([A-Z]{3})$/); // actual: 1234 BCD (y C 1234 BCD ciclomotor, R remolque, E especial, H histórico…)
    if (m) {
      if ([...m[3]].some((c) => !CONS.includes(c))) err = { ok: false, country: 'ES', msg: 'Las matrículas actuales no llevan vocales, Ñ ni Q (p. ej. 1234 BCD)' };
      else return { ok: true, country: 'ES', value: `${m[1] ? m[1] + ' ' : ''}${m[2]} ${m[3]}` };
    }
    m = err ? null : s.match(/^([A-Z]{1,2})(\d{1,6})([A-Z]{0,2})$/); // provincial antigua: M-1234-AB, ZA-8244-F
    // sin letras al final (A-1234) solo si se escribe con guion: «A1234» es de Andorra
    if (m && PROVINCES.includes(m[1]) && ((m[3] && m[2].length === 4) || (!m[3] && m[2].length <= 6 && (country === 'ES' || /-/.test(rawUp))))) return { ok: true, country: 'ES', value: `${m[1]}-${m[2]}${m[3] ? '-' + m[3] : ''}` };
    if (!err && m && !PROVINCES.includes(m[1]) && m[3]) err = { ok: false, country: 'ES', msg: `«${m[1]}» no es una provincia (formato antiguo: M-1234-AB)` };
    if (!country) { // ¿extranjera?
      const g = guessPlate(rawUp);
      if (g.length) return { ok: true, country: g[0].country, value: g[0].value, guessed: true, alt: g.slice(1).map((x) => x.country) };
      return err || { ok: false, country: 'ES', msg: 'No es una matrícula española (1234 BCD o M-1234-AB) ni de un formato extranjero conocido. Si es extranjera, elige el país.' };
    }
    return err || { ok: false, country: 'ES', msg: 'No es una matrícula española válida (1234 BCD o M-1234-AB)' };
  }
  if (!COUNTRIES[country]) return { ok: false, msg: 'País no válido' };
  const f = PLATES[country];
  if (country === 'DE') { // en Alemania hace falta el espacio entre distrito y letras
    const m = spaced.match(/^([A-Z]{1,3}) ([A-Z]{1,2}) ?(\d{1,4}[EH]?)$/);
    return m ? { ok: true, country, value: `DE:${m[1]} ${m[2]} ${m[3]}` } : { ok: false, country, msg: 'Matrícula alemana no válida (p. ej. B AB 1234, con espacios)' };
  }
  if (country === 'NL') {
    const v = nlPlate(spaced) || (/^[A-Z0-9]{6}$/.test(s) && /\d/.test(s) && /[A-Z]/.test(s) && !/[^BDFGHJKLNPRSTVXZ\d]/.test(s) ? s : null);
    return v ? { ok: true, country, value: `NL:${v}` } : { ok: false, country, msg: 'Matrícula de Países Bajos no válida (p. ej. 12-ABC-3)' };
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
/** Matrícula para leer: «1234 BCD» o «AB-123-CD (Francia)». */
function plateText(v) {
  const p = plateInfo(v);
  return p.country && p.country !== 'ES' ? `${p.number} (${COUNTRIES[p.country] || p.country})` : p.number;
}

// ---------- bastidor (VIN, ISO 3779) ----------
const VIN_W = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
const VIN_V = Object.fromEntries([...'0123456789'].map((c, i) => [c, i]).concat(
  [...'ABCDEFGH'].map((c, i) => [c, i + 1]), [...'JKLMN'].map((c, i) => [c, i + 1]), [['P', 7], ['R', 9]], [...'STUVWXYZ'].map((c, i) => [c, i + 2])));
/** Bastidor con las confusiones típicas del OCR corregidas (en un VIN no hay I, O ni Q). */
const fixVin = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O|Q/g, '0').replace(/I/g, '1');
const isVin = (s) => /^[A-HJ-NPR-Z0-9]{17}$/.test(s) && /\d/.test(s) && /[A-Z]/.test(s.slice(0, 3)) && (s.match(/\d/g) || []).length >= 4;
/** Dígito de control (posición 9). Solo es obligatorio en vehículos para Norteamérica: si cuadra, la lectura es segura. */
function vinCheck(v) {
  if (!isVin(v)) return false;
  const sum = [...v].reduce((a, c, i) => a + VIN_V[c] * VIN_W[i], 0) % 11;
  return v[8] === (sum === 10 ? 'X' : String(sum));
}
/** Fabricante por los tres primeros caracteres del bastidor (los más habituales en España). */
const WMI = {
  VF1: 'Renault', VF6: 'Renault Trucks', VF3: 'Peugeot', VR3: 'Peugeot', VF7: 'Citroën', VR7: 'Citroën', VSS: 'Seat', VSK: 'Nissan', SJN: 'Nissan', VNK: 'Toyota', SB1: 'Toyota',
  WVW: 'Volkswagen', WV1: 'Volkswagen', WV2: 'Volkswagen', WV3: 'Volkswagen', WAU: 'Audi', WBA: 'BMW', WBS: 'BMW', WMW: 'Mini', TMB: 'Škoda', UU1: 'Dacia',
  WDB: 'Mercedes-Benz', WDD: 'Mercedes-Benz', WDF: 'Mercedes-Benz', WD3: 'Mercedes-Benz', WD4: 'Mercedes-Benz', W1K: 'Mercedes-Benz', W1N: 'Mercedes-Benz', W1V: 'Mercedes-Benz', W1T: 'Mercedes-Benz',
  WF0: 'Ford', WF1: 'Ford', W0L: 'Opel', W0V: 'Opel', VXK: 'Opel', ZFA: 'Fiat', ZFT: 'Fiat', ZCF: 'Iveco', WMA: 'MAN', YV1: 'Volvo', YV2: 'Volvo', YS2: 'Scania', XLR: 'DAF',
  KNA: 'Kia', KNE: 'Kia', U5Y: 'Kia', KMH: 'Hyundai', TMA: 'Hyundai', NLH: 'Hyundai', JMZ: 'Mazda', JHM: 'Honda', SHH: 'Honda', JMB: 'Mitsubishi', JSA: 'Suzuki', TSM: 'Suzuki',
  JTD: 'Toyota', JTE: 'Toyota', SAL: 'Land Rover', SAJ: 'Jaguar', ZAR: 'Alfa Romeo', ZAP: 'Piaggio', ZDM: 'Ducati', LGX: 'BYD', LRW: 'Tesla', '5YJ': 'Tesla', VSE: 'Suzuki',
};
const wmiMaker = (vin) => (vin ? WMI[vin.slice(0, 3)] || null : null);

/**
 * Comprueba un bastidor. 17 caracteres sin I, O ni Q; el dígito de control (posición 9) es obligatorio en los de
 * Norteamérica (empiezan por 1-5) y en el resto se comprueba si cuadra. Los de vehículos anteriores a 1981 pueden ser más
 * cortos: se aceptan con aviso (`old`). Valor guardado: en mayúsculas, sin espacios ni guiones.
 */
function checkVin(raw) {
  const s = String(raw ?? '').toUpperCase().replace(/[\s.\-_/]/g, '');
  if (!s) return { ok: false, msg: 'Vacío' };
  if (/[^A-Z0-9]/.test(s)) return { ok: false, msg: 'Solo letras y números' };
  if (/[IOQ]/.test(s)) {
    const hint = s.replace(/[OQ]/g, '0').replace(/I/g, '1');
    return { ok: false, msg: 'Los bastidores no llevan I, O ni Q (se confunden con 1 y 0)', hint: hint !== s ? hint : undefined };
  }
  if (s.length > 17) return { ok: false, msg: `Sobran caracteres: tiene ${s.length} y los bastidores tienen 17` };
  if (s.length < 17) {
    // con un fabricante actual delante (VF1…, WVW…) es uno moderno al que le faltan caracteres
    if (s.length >= 6 && /\d/.test(s) && !wmiMaker(s)) return { ok: true, value: s, old: true, msg: `Tiene ${s.length} caracteres: los actuales tienen 17 (solo vale en vehículos anteriores a 1981)` };
    return { ok: false, msg: `Faltan caracteres: tiene ${s.length} y los bastidores tienen 17` };
  }
  const maker = wmiMaker(s);
  const check = vinCheck(s);
  if (!check && /^[1-5]/.test(s)) return { ok: false, maker, msg: 'El dígito de control (posición 9) no cuadra: revisa el bastidor' };
  return { ok: true, value: s, maker, checked: check };
}

// ---------- teléfonos ----------
/** Prefijo internacional → país (los más habituales; el resto se acepta con su prefijo). */
const DIAL = { 34: 'ES', 351: 'PT', 33: 'FR', 376: 'AD', 49: 'DE', 39: 'IT', 44: 'GB', 353: 'IE', 31: 'NL', 32: 'BE', 352: 'LU', 41: 'CH', 43: 'AT', 48: 'PL',
  420: 'CZ', 421: 'SK', 36: 'HU', 40: 'RO', 359: 'BG', 30: 'GR', 385: 'HR', 386: 'SI', 46: 'SE', 47: 'NO', 45: 'DK', 358: 'FI', 370: 'LT', 371: 'LV', 372: 'EE',
  380: 'UA', 373: 'MD', 7: 'RU', 995: 'GE', 374: 'AM', 90: 'TR', 212: 'MA', 213: 'DZ', 216: 'TN', 221: 'SN', 223: 'ML', 220: 'GM', 224: 'GN', 233: 'GH',
  234: 'NG', 222: 'MR', 237: 'CM', 240: 'GQ', 20: 'EG', 86: 'CN', 91: 'IN', 92: 'PK', 880: 'BD', 63: 'PH', 963: 'SY', 93: 'AF', 1: 'US', 52: 'MX', 53: 'CU',
  504: 'HN', 505: 'NI', 503: 'SV', 502: 'GT', 506: 'CR', 507: 'PA', 57: 'CO', 58: 'VE', 593: 'EC', 51: 'PE', 591: 'BO', 595: 'PY', 598: 'UY', 54: 'AR', 56: 'CL', 55: 'BR' };
/** Longitud (sin el prefijo del país) de los más comunes. */
const DIAL_LEN = { PT: [9], FR: [9], IT: [6, 11], DE: [6, 13], GB: [10], MA: [9], RO: [9], US: [10], AD: [6], BE: [8, 9], NL: [9], DZ: [9], CO: [10], EC: [9], PE: [9], BO: [8], AR: [10, 11], VE: [10], MX: [10], UA: [9], BG: [8, 9], PL: [9] };
/** Prefijos de fijos españoles (9xx; los 8xx son la misma provincia) → provincia y comunidad autónoma. */
const AREAS = {
  91: ['Madrid', 'Comunidad de Madrid'], 93: ['Barcelona', 'Cataluña'], 920: ['Ávila', 'Castilla y León'], 921: ['Segovia', 'Castilla y León'],
  922: ['Santa Cruz de Tenerife', 'Canarias'], 923: ['Salamanca', 'Castilla y León'], 924: ['Badajoz', 'Extremadura'], 925: ['Toledo', 'Castilla-La Mancha'],
  926: ['Ciudad Real', 'Castilla-La Mancha'], 927: ['Cáceres', 'Extremadura'], 928: ['Las Palmas', 'Canarias'], 941: ['La Rioja', 'La Rioja'],
  942: ['Cantabria', 'Cantabria'], 943: ['Gipuzkoa', 'País Vasco'], 944: ['Bizkaia', 'País Vasco'], 945: ['Álava', 'País Vasco'], 946: ['Bizkaia', 'País Vasco'],
  947: ['Burgos', 'Castilla y León'], 948: ['Navarra', 'Navarra'], 949: ['Guadalajara', 'Castilla-La Mancha'], 950: ['Almería', 'Andalucía'],
  951: ['Málaga', 'Andalucía'], 952: ['Málaga', 'Andalucía'], 953: ['Jaén', 'Andalucía'], 954: ['Sevilla', 'Andalucía'], 955: ['Sevilla', 'Andalucía'],
  956: ['Cádiz', 'Andalucía'], 957: ['Córdoba', 'Andalucía'], 958: ['Granada', 'Andalucía'], 959: ['Huelva', 'Andalucía'], 960: ['Valencia', 'Comunidad Valenciana'],
  961: ['Valencia', 'Comunidad Valenciana'], 962: ['Valencia', 'Comunidad Valenciana'], 963: ['Valencia', 'Comunidad Valenciana'], 964: ['Castellón', 'Comunidad Valenciana'],
  965: ['Alicante', 'Comunidad Valenciana'], 966: ['Alicante', 'Comunidad Valenciana'], 967: ['Albacete', 'Castilla-La Mancha'], 968: ['Murcia', 'Región de Murcia'],
  969: ['Cuenca', 'Castilla-La Mancha'], 971: ['Illes Balears', 'Illes Balears'], 972: ['Girona', 'Cataluña'], 973: ['Lleida', 'Cataluña'], 974: ['Huesca', 'Aragón'],
  975: ['Soria', 'Castilla y León'], 976: ['Zaragoza', 'Aragón'], 977: ['Tarragona', 'Cataluña'], 978: ['Teruel', 'Aragón'], 979: ['Palencia', 'Castilla y León'],
  980: ['Zamora', 'Castilla y León'], 981: ['A Coruña', 'Galicia'], 982: ['Lugo', 'Galicia'], 983: ['Valladolid', 'Castilla y León'], 984: ['Asturias', 'Principado de Asturias'],
  985: ['Asturias', 'Principado de Asturias'], 986: ['Pontevedra', 'Galicia'], 987: ['León', 'Castilla y León'], 988: ['Ourense', 'Galicia'],
};
/** Tipo de un número español de 9 cifras (móvil, fijo con su provincia, gratuito, tarificación especial…). */
function esPhone(n) {
  if (/^(6\d|7[1-9])/.test(n)) return { kind: 'movil', label: 'Móvil' };
  if (/^(900|800)/.test(n)) return { kind: 'gratuito', label: 'Gratuito' };
  if (/^(901|902|905|803|806|807|70)/.test(n)) return { kind: 'especial', label: 'Tarificación especial' };
  if (/^[89]/.test(n)) {
    const k = n[0] === '8' ? '9' + n.slice(1) : n; // los 8xx son de la misma provincia que los 9xx
    const a = AREAS[k.slice(0, 2)] || AREAS[k.slice(0, 3)];
    if (a) return { kind: 'fijo', label: 'Fijo', province: a[0], region: a[1] };
  }
  return null;
}
/**
 * Comprueba un teléfono. Sin prefijo, español (9 cifras: móvil, fijo, 900…). Con +XX o 00XX, del país de ese prefijo.
 * Valor guardado: «612345678» (España) o «+33612345678».
 */
function checkPhone(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return { ok: false, msg: 'Vacío' };
  if (/[^\d\s+().\-/]/.test(s)) return { ok: false, msg: 'Solo números (y + para el prefijo de otro país)' };
  s = s.replace(/[\s().\-/]/g, '');
  let intl = false;
  if (s.startsWith('+')) { intl = true; s = s.slice(1); } else if (s.startsWith('00')) { intl = true; s = s.slice(2); }
  if (/\D/.test(s)) return { ok: false, msg: 'Solo números (y + para el prefijo de otro país)' };
  if (intl && s.startsWith('34')) { intl = false; s = s.slice(2); }
  if (!intl) {
    if (s.length !== 9) return { ok: false, country: 'ES', msg: `Un teléfono español tiene 9 cifras (tiene ${s.length}). Si es de otro país, empieza por + y su prefijo` };
    const t = esPhone(s);
    if (!t) return { ok: false, country: 'ES', msg: 'No es un teléfono español válido (móviles 6 o 7, fijos 8 o 9 con prefijo de provincia)' };
    return { ok: true, country: 'ES', value: s, ...t };
  }
  let code = null;
  for (const len of [3, 2, 1]) if (DIAL[s.slice(0, len)]) { code = s.slice(0, len); break; }
  if (!code) return { ok: false, msg: `Prefijo internacional +${s.slice(0, 3)} desconocido` };
  const country = DIAL[code];
  let rest = s.slice(code.length);
  if (['FR', 'IT', 'DE', 'GB', 'NL', 'BE'].includes(country) && rest.startsWith('0') && country !== 'IT') rest = rest.slice(1); // el 0 nacional no se marca desde fuera
  const L = DIAL_LEN[country];
  if (L ? (L.length === 1 ? rest.length !== L[0] : rest.length < L[0] || rest.length > L[1]) : rest.length < 6 || rest.length > 13) {
    return { ok: false, country, msg: `Teléfono de ${COUNTRIES[country] || country} no válido: ${L ? (L.length === 1 ? `${L[0]} cifras` : `de ${L[0]} a ${L[1]} cifras`) : 'de 6 a 13 cifras'} después del +${code}` };
  }
  return { ok: true, country, kind: 'intl', label: COUNTRIES[country] || country, dial: code, value: `+${code}${rest}` };
}
/** Datos de un teléfono guardado: país, tipo, provincia y comunidad, y cómo se escribe agrupado. */
function phoneInfo(v) {
  const s = String(v || '');
  const r = s ? checkPhone(s) : null;
  if (!r || !r.ok) return { ok: false, number: s, display: s, country: '' };
  const digits = r.country === 'ES' ? r.value : r.value.slice(1 + r.dial.length);
  const grouped = r.country === 'ES' ? digits.replace(/^(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3') : digits.replace(/(\d{3})(?=\d)/g, '$1 ');
  return { ...r, number: s, display: r.country === 'ES' ? grouped : `+${r.dial} ${grouped}` };
}

// ---------- cuentas bancarias (IBAN) ----------
/** Bancos españoles por su código de entidad: nombre, sigla y color de marca (para el distintivo). */
const BANKS = {
  '0049': ['Banco Santander', 'S', '#EC0000'], '0075': ['Banco Santander (Popular)', 'S', '#EC0000'], '0030': ['Banco Santander (Banesto)', 'S', '#EC0000'],
  '0073': ['Openbank', 'OB', '#E6001F'], '0182': ['BBVA', 'BBVA', '#004481'], '0057': ['BBVA (Depositario)', 'BBVA', '#004481'],
  '2100': ['CaixaBank', 'CX', '#007EAE'], '2038': ['CaixaBank (Bankia)', 'CX', '#007EAE'], '2077': ['CaixaBank (Bancaja)', 'CX', '#007EAE'], '2090': ['Banco Sabadell (CAM)', 'BS', '#006DFF'], '0133': ['MicroBank', 'MB', '#007EAE'],
  '0081': ['Banco Sabadell', 'BS', '#006DFF'], '0128': ['Bankinter', 'BK', '#FF6600'], '2080': ['Abanca', 'AB', '#0C2D83'],
  '2085': ['Ibercaja', 'IC', '#004B95'], '2095': ['Kutxabank', 'KB', '#E2001A'], '0237': ['Cajasur', 'CS', '#00A651'],
  '2103': ['Unicaja', 'UC', '#00A04A'], '2048': ['Unicaja (Liberbank)', 'UC', '#00A04A'], '1465': ['ING', 'ING', '#FF6200'],
  '0239': ['EVO Banco', 'EVO', '#00B0B9'], '3058': ['Cajamar', 'CM', '#00843D'], '3035': ['Laboral Kutxa', 'LK', '#E30613'],
  '0186': ['Banco Mediolanum', 'MD', '#0066B3'], '0019': ['Deutsche Bank', 'DB', '#0018A8'], '0061': ['Banca March', 'BM', '#00205B'],
  '0216': ['Targobank', 'TB', '#00296B'], '1491': ['Triodos Bank', 'TR', '#00A19A'], '0078': ['Banca Pueyo', 'BP', '#00508C'],
  '0083': ['Renta 4 Banco', 'R4', '#0B3B6B'], '0234': ['Banco Caminos', 'BC', '#003B71'], '0131': ['Novo Banco', 'NB', '#00A99D'],
  '0198': ['Banco Cooperativo Español', 'BCE', '#00843D'], '1544': ['Andbank', 'AN', '#004B87'], '0149': ['BNP Paribas', 'BNP', '#00915A'],
  '0108': ['Société Générale', 'SG', '#E9041E'], '0225': ['Banco Cetelem', 'CT', '#3DAE2B'], '0138': ['Bankoa', 'BKO', '#0D3D6B'],
  '3081': ['Eurocaja Rural', 'ER', '#009639'], '3187': ['Caja Rural del Sur', 'CR', '#009639'], '3023': ['Caja Rural de Granada', 'CR', '#009639'],
  '3008': ['Caja Rural de Navarra', 'CR', '#009639'], '3060': ['Caja Rural de Burgos, Fuentepelayo, Segovia y Castelldans', 'CR', '#009639'],
  '3076': ['Cajasiete', 'C7', '#009639'], '3159': ['Caixa Popular', 'CP', '#E2231A'], '3183': ['Arquia Bank', 'AQ', '#1D1D1B'],
  '2045': ['Caixa Ontinyent', 'CO', '#C8102E'], '2056': ['Colonya Caixa Pollença', 'CL', '#004F9F'], '0487': ['Banco Mare Nostrum', 'BMN', '#00A3AD'],
};
/** Dígitos de control de una cuenta española (CCC): entidad y oficina → 1.º; número de cuenta → 2.º. */
function cccDc(ent, ofi, cta) {
  const W = [1, 2, 4, 8, 5, 10, 9, 7, 3, 6];
  const dc = (digits) => { const r = 11 - ([...digits].reduce((a, d, i) => a + Number(d) * W[i], 0) % 11); return r === 11 ? 0 : r === 10 ? 1 : r; };
  return `${dc('00' + ent + ofi)}${dc(cta)}`;
}
const mod97 = (s) => { const num = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55)); let r = 0; for (const d of num) r = (r * 10 + Number(d)) % 97; return r; };
const IBAN_LEN = { ES: 24, PT: 25, FR: 27, DE: 22, IT: 27, AD: 24, GB: 22, NL: 18, BE: 16, IE: 22, LU: 20, CH: 21, AT: 20, PL: 28, RO: 24, MA: 28 };
/** IBAN de una cuenta española de 20 cifras (para proponerlo). */
function ibanFromCcc(ccc) { const c = 98 - mod97(`ES00${ccc}`); return `ES${String(c).padStart(2, '0')}${ccc}`; }
/**
 * Comprueba un IBAN (formato, longitud del país y control). En las españolas, también el control interno de la cuenta,
 * y se reconoce el banco. Si se escribe la cuenta de 20 cifras sin IBAN, se propone. Valor guardado: sin espacios.
 */
function checkIban(raw) {
  const s = String(raw ?? '').replace(/[\s.\-]/g, '').toUpperCase();
  if (!s) return { ok: false, msg: 'Vacío' };
  if (/^\d{20}$/.test(s)) { // cuenta española sin IBAN
    const hint = cccDc(s.slice(0, 4), s.slice(4, 8), s.slice(10)) === s.slice(8, 10) ? ibanFromCcc(s) : null;
    return { ok: false, country: 'ES', msg: hint ? 'Falta el IBAN delante de la cuenta' : 'Los dígitos de control de la cuenta no son correctos', hint };
  }
  const country = s.slice(0, 2);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return { ok: false, msg: 'El IBAN no tiene un formato válido (ej. ES91 2100 0418 4502 0005 1332)' };
  if (IBAN_LEN[country] && s.length !== IBAN_LEN[country]) return { ok: false, country, msg: `Un IBAN de ${COUNTRIES[country] || country} tiene ${IBAN_LEN[country]} caracteres (tiene ${s.length})` };
  if (mod97(s) !== 1) return { ok: false, country, msg: 'Los dígitos de control del IBAN no son correctos: revisa el número' };
  const out = { ok: true, country, value: s };
  if (country === 'ES') {
    const ent = s.slice(4, 8), ofi = s.slice(8, 12), dc = s.slice(12, 14), cta = s.slice(14);
    if (cccDc(ent, ofi, cta) !== dc) return { ok: false, country, msg: 'Los dígitos de control internos de la cuenta no son correctos' };
    const b = BANKS[ent];
    out.bank = b ? { code: ent, name: b[0], abbr: b[1], color: b[2] } : { code: ent, name: `Entidad ${ent}`, abbr: ent, color: '#64748b' };
  }
  return out;
}
/** Datos de un IBAN guardado: país, banco y cómo se escribe (en grupos de 4). */
function ibanInfo(v) {
  const s = String(v || '');
  const r = s ? checkIban(s) : null;
  return { ...(r && r.ok ? r : { ok: false, country: /^[A-Z]{2}/.test(s) ? s.slice(0, 2) : '' }), display: s.replace(/(.{4})/g, '$1 ').trim() };
}

// ---------- números con separador de miles (tipos «miles» e «importe») ----------
/**
 * Número escrito a la española o a la inglesa: «12.500», «1.234,56», «1234,5», «1,234.56», «12 500 km», «1.234,56 €».
 * Un punto (o coma) seguido de exactamente 3 cifras y sin otro separador decimal se toma como separador de miles.
 */
function parseNum(raw) {
  if (typeof raw === 'number') return raw;
  let s = String(raw).replace(/[\s\u00a0\u202f€$]|eur(os)?|km|kg/gi, '');
  const neg = /^[-−]/.test(s); s = s.replace(/^[-−+]/, '');
  if (!/^[\d.,']+$/.test(s)) return NaN;
  s = s.replace(/'/g, '');
  const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
  if (lc >= 0 && ld >= 0) s = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (lc >= 0) s = /^\d{1,3}(,\d{3})+$/.test(s) && (s.match(/,/g).length > 1) ? s.replace(/,/g, '') : s.replace(/,(?=.*,)/g, '').replace(',', '.');
  else if (ld >= 0 && (/^\d{1,3}(\.\d{3})+$/.test(s))) s = s.replace(/\./g, '');
  const n = Number(s);
  return neg ? -n : n;
}

/** 12500 → «12.500»; importe 1234.5 → «1.234,50 €» (con punto de miles también en números de 4 cifras). */
function fmtNum(v, type = 'miles') {
  const n = Number(v);
  if (v === '' || v == null || !Number.isFinite(n)) return v == null ? '' : String(v);
  const imp = type === 'importe';
  return n.toLocaleString('es-ES', { minimumFractionDigits: imp ? 2 : 0, maximumFractionDigits: imp ? 2 : 0, useGrouping: 'always' }) + (imp ? ' €' : '');
}


module.exports = { parseNum, fmtNum, checkVin, fixVin, isVin, vinCheck, wmiMaker, WMI, COUNTRIES, KINDS, checkDoc, docInfo, checkPlate, plateInfo, guessPlate, plateText, dniLetter, PASSPORT, PLATES, checkPhone, phoneInfo, checkIban, ibanInfo, BANKS, AREAS };
