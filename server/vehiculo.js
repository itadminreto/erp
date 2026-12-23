'use strict';
// Lectura del permiso de circulación y de la ficha técnica (tarjeta ITV) a partir del texto que da el OCR.
// Los dos documentos usan los códigos armonizados de la UE (Directiva 1999/37/CE): A matrícula, B fecha de primera
// matriculación, D.1 marca, D.3 denominación comercial, E bastidor, F.1/F.2 masas máximas, G masa en servicio, J categoría,
// P.1 cilindrada, P.2 potencia, P.3 combustible, S.1 plazas… Las fichas antiguas usan palabras («Marca», «Tara»,
// «Cilindrada»), que también se reconocen. Los datos del titular (C.1) no se leen: no hacen falta para la flota.
const V = require('./validators');
const { toRows } = require('./factura');

const pad2 = (n) => String(n).padStart(2, '0');
const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Fecha dd/mm/aaaa (o con puntos o guiones) → aaaa-mm-dd. Admite vehículos antiguos (desde 1950). */
function parseDate(s) {
  const m = String(s || '').match(/\b(\d{1,2})\s?[/.\-]\s?(\d{1,2})\s?[/.\-]\s?(\d{4}|\d{2})\b/);
  if (!m) return '';
  let y = +m[3]; const mo = +m[2]; const d = +m[1];
  if (y < 100) y += y > 50 ? 1900 : 2000;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1950 || y > 2100) return '';
  if (new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d) return ''; // 31/02 no existe
  return `${y}-${pad2(mo)}-${pad2(d)}`;
}

/** Número entero de un texto («1.968», «1 968», «2.500 kg»); null si no hay. */
function intIn(s) {
  const m = String(s || '').match(/(\d{1,3}(?:[.\s]\d{3})+|\d+)(?:[,.](\d+))?/);
  if (!m) return null;
  return Number(m[1].replace(/[.\s]/g, '')) + (m[2] && m[2].length <= 2 ? Number(`0.${m[2]}`) : 0);
}

// ---------- bastidor (VIN, ISO 3779): en validators.js (también lo usa el navegador) ----------
const { fixVin, isVin, vinCheck, wmiMaker } = V;

// ---------- categoría y combustible ----------
/** Categoría J (M1, N1, L3e…) → tipo de vehículo de la app (se propone solo si la app tiene ese valor). */
function tipoFromCategory(cat) {
  const c = String(cat || '').toUpperCase().replace(/\s/g, '');
  if (/^M1G/.test(c)) return ['Todo terreno', 'Turismo'];
  if (/^M1/.test(c)) return ['Turismo'];
  if (/^M[23]/.test(c)) return ['Autobús', 'Vehículo pesado'];
  if (/^N1/.test(c)) return ['Furgoneta', 'Vehículo ligero'];
  if (/^N[23]/.test(c)) return ['Camión', 'Vehículo pesado'];
  if (/^L[12]E?/.test(c)) return ['Ciclomotor', 'Moto'];
  if (/^L[345]E?/.test(c)) return ['Motocicleta', 'Moto'];
  if (/^L[67]E?/.test(c)) return ['Cuadriciclo'];
  if (/^O[12]/.test(c)) return ['Remolque'];
  if (/^O[34]/.test(c)) return ['Semirremolque', 'Remolque'];
  if (/^T/.test(c)) return ['Tractor'];
  return [];
}
const FUELS = [
  [/h[ií]brid|hev|phev/, 'Híbrido'], [/el[eé]ctric|bev|\belec\b/, 'Eléctrico'], [/gas[oó]leo|gasoil|diesel|di[eé]sel|\bgo\b/, 'Gasóleo'],
  [/gasolina|\bgaso\b|petrol/, 'Gasolina'], [/\bglp\b|lpg|autogas/, 'GLP'], [/\bgnc\b|\bgnl\b|cng|gas natural|metano/, 'Gas natural'], [/hidr[oó]geno|\bh2\b/, 'Hidrógeno'],
];
function fuelIn(s) {
  const t = plain(s);
  for (const [re, v] of FUELS) if (re.test(t)) return v;
  const one = String(s || '').trim().toUpperCase(); // código de una letra del permiso: D gasóleo, G gasolina, E eléctrico
  return { D: 'Gasóleo', G: 'Gasolina', E: 'Eléctrico', GL: 'GLP', GN: 'Gas natural' }[one] || '';
}

// ---------- matrícula ----------
const PLATE_RE = /(?<![A-Z0-9])([CREHPSTV]\s?)?(\d{4})\s?-?\s?([BCDFGHJKLMNPRSTVWXYZ]{3})(?![A-Z0-9])/;
const OLD_PLATE_RE = /(?<![A-Z0-9])([A-Z]{1,2})\s?-\s?(\d{4,6})\s?-?\s?([A-Z]{1,2})?(?![A-Z0-9])/;
/** Nombre o código de país en el renglón («Francia», «(F)», «PT»…), para no tener que adivinarlo. */
const PLATE_HINT = { F: 'FR', P: 'PT', I: 'IT', D: 'DE', B: 'BE', NL: 'NL', AND: 'AD', MA: 'MA', RO: 'RO', BG: 'BG', UA: 'UA', CH: 'CH', IRL: 'IE', PL: 'PL', L: 'LU', A: 'AT', CZ: 'CZ', SK: 'SK', H: 'HU', GR: 'GR', LT: 'LT', S: 'SE', FIN: 'FI', N: 'NO', DK: 'DK', HR: 'HR', TR: 'TR', DZ: 'DZ', GB: 'GB', UK: 'GB' };
function countryHint(t) {
  const p = plain(t);
  for (const [c, n] of Object.entries(V.COUNTRIES)) if (c !== 'ES' && new RegExp(`\\b${plain(n)}\\b`).test(p)) return c;
  const m = t.match(/\((F|P|I|D|B|NL|AND|MA|RO|BG|UA|CH|IRL|PL|L|A|CZ|SK|H|GR|LT|S|FIN|N|DK|HR|TR|DZ|GB|UK)\)|PA[IÍ]S\s*:?\s*([A-Z]{1,3})\b/);
  return m ? PLATE_HINT[m[1] || m[2]] || (V.COUNTRIES[m[2]] ? m[2] : '') : '';
}
/**
 * Matrícula en un texto. Primero las españolas; con `foreign` (renglones que dicen «matrícula» o el código A del permiso),
 * también las de otros países: el país sale del propio renglón si lo pone, o de su formato. Devuelve «1234 BCD» o «FR:AB-123-CD».
 */
function plateIn(s, { foreign = false } = {}) {
  const t = String(s || '').toUpperCase();
  for (const re of [PLATE_RE, OLD_PLATE_RE]) {
    const m = t.match(re);
    if (!m) continue;
    const c = V.checkPlate(m[0].replace(/\s/g, ''));
    if (c.ok && c.country === 'ES') return c.value;
  }
  if (!foreign) return '';
  const after = t.replace(/^.*?\b(MATR[IÍ]CULA|PLACA|KENNZEICHEN|IMMATRICULATION|TARGA|REGISTRATION|REG\.?\s*NO|MATR\.)\b/, '');
  const hint = countryHint(t);
  let toks = after.split(/[\s:;,()[\]]+/).filter((x) => x && !/^(N[ºO°]?|NUM(ERO)?|DEL?|VEH[IÍ]CULO|PA[IÍ]S)$/.test(x));
  if (after === t && toks.length > 3) return ''; // sin la palabra «matrícula» solo vale un valor suelto (el código A del permiso)
  toks = toks.slice(0, 6);
  const odd = toks.findIndex((x) => !/^[A-Z0-9-]+$/.test(x));
  if (odd >= 0) toks = toks.slice(0, odd); // hasta la primera palabra rara («1.5», «12/03»)
  for (let i = 0; i < toks.length; i++) {
    for (let n = Math.min(3, toks.length - i); n >= 1; n--) {
      const cand = toks.slice(i, i + n).join(' ');
      if (!/\d/.test(cand) || !/[A-Z]/.test(cand) || cand.replace(/[^A-Z0-9]/g, '').length < 4) continue;
      const c = hint ? V.checkPlate(`${hint}:${cand}`) : V.checkPlate(cand);
      if (c.ok) return c.value;
    }
  }
  return '';
}

// ---------- códigos armonizados ----------
/** Qué admite cada código: si el valor no encaja, no es ese código (una «A» o una «E» sueltas pueden ser texto). */
const CODES = {
  A: (v) => plateIn(v, { foreign: true }) || null,
  B: (v) => parseDate(v) || null,
  I: (v) => parseDate(v) || null,
  'D.1': (v) => (/[A-Z]{2}/i.test(v) ? v : null),
  'D.2': (v) => (v.length >= 2 ? v : null),
  'D.3': (v) => (/[A-Z0-9]{1,}/i.test(v) ? v : null),
  E: (v) => { const x = fixVin(v.split(/\s{2,}/)[0]); return isVin(x) ? x : (isVin(fixVin(v)) ? fixVin(v) : null); },
  'F.1': (v) => { const n = intIn(v); return n && n >= 100 && n <= 80000 ? Math.round(n) : null; },
  'F.2': (v) => { const n = intIn(v); return n && n >= 100 && n <= 80000 ? Math.round(n) : null; },
  G: (v) => { const n = intIn(v); return n && n >= 50 && n <= 60000 ? Math.round(n) : null; },
  J: (v) => { const m = String(v).toUpperCase().replace(/\s/g, '').match(/^([MNO][1-4]G?|L[1-7]E?|T\d?[A-Z]?)/); return m ? m[1] : null; },
  'P.1': (v) => { const n = intIn(v); return n && n >= 40 && n <= 20000 ? Math.round(n) : null; },
  'P.2': (v) => { const n = intIn(v); return n && n >= 1 && n <= 1000 ? Math.round(n * 10) / 10 : null; },
  'P.3': (v) => fuelIn(v) || null,
  'S.1': (v) => { const n = intIn(v); return n && n >= 1 && n <= 99 && Number.isInteger(n) ? n : null; },
};
// «D.1», «D1», «D 1», «D.l» (una l por un 1), «P.1.1»… y la letra suelta para los de una letra
const CODE_RE = /(?<![A-Z0-9.])(?:([CDFPSV])\s?[.,]?\s?([1-9lI])(?:\s?[.,]\s?(\d))?|([ABEGIJ]))(?=[.:)]?\s|[.:)]?$)[.:)]?\s*/g;
const normCode = (m) => (m[4] ? m[4] : `${m[1]}.${m[2].replace(/[lI]/, '1')}${m[3] ? `.${m[3]}` : ''}`);

/** Parte un renglón en pares (código, valor). Una letra suelta cuyo valor no encaja vuelve a ser texto del par anterior. */
function codedPairs(row) {
  const hits = [];
  let m;
  CODE_RE.lastIndex = 0;
  while ((m = CODE_RE.exec(row))) hits.push({ code: normCode(m), at: m.index, start: m.index + m[0].length, single: !!m[4] });
  const valueOf = (i) => row.slice(hits[i].start, i + 1 < hits.length ? hits[i + 1].at : row.length).trim();
  // una «A» o una «E» dentro de un texto («CLASE A 180») no es un código: se quita y el texto sigue en el anterior
  for (let i = hits.length - 1; i >= 0; i--) {
    if (!hits[i].single) continue;
    const ok = CODES[hits[i].code] && CODES[hits[i].code](valueOf(i).split(/\s{2,}/)[0]) !== null;
    if (!ok && i > 0) hits.splice(i, 1);
  }
  return hits.map((h, i) => ({ code: h.code, value: valueOf(i).replace(/^[^:\d]{2,45}:\s*/, '') })); // «Marca: VOLKSWAGEN» → «VOLKSWAGEN»
}

// ---------- fichas con palabras (formato antiguo) ----------
const WORDS = [
  ['D.1', /^marca\b\.?\s*:?\s*(.*)$/],
  ['D.3', /denominaci[oó]n\s+comercial\s*:?\s*(.*)$/],
  ['D.2', /^tipo(?:\s*\/\s*variante.*?)?\s*:\s*(.*)$/],
  ['E', /(?:n[ºo°.]*\s*(?:de\s+)?)?(?:bastidor|identificaci[oó]n\s+del\s+veh[ií]culo|\bvin\b)\s*:?\s*(.*)$/],
  ['G', /\b(?:tara|masa\s+en\s+(?:orden\s+de\s+marcha|servicio))\b[^\d]*(.*)$/],
  ['F.2', /\b(?:m\.?\s?m\.?\s?a\.?|p\.?\s?m\.?\s?a\.?|masa\s+m[aá]xima(?:\s+autorizada)?|peso\s+m[aá]ximo)\b[^\d]*(.*)$/],
  ['P.1', /\bcilindrada\b[^\d]*(.*)$/],
  ['P.2', /\bpotencia(?!\s+fiscal)(?:\s+(?:neta\s+)?m[aá]xima)?\b[^\d]*(.*)$/],
  ['P.3', /\b(?:combustible|carburante|tipo\s+de\s+energ[ií]a)\b\s*:?\s*(.*)$/],
  ['S.1', /\b(?:n[ºo°.]*\s*(?:de\s+)?)?plazas(?!\s+de\s+pie)(?:\s+(?:de\s+)?asiento)?\b[^\d]*(.*)$/],
  ['B', /fecha\s+(?:de\s+)?(?:1[ªa]|primera)\s+matriculaci[oó]n\s*:?\s*(.*)$/],
  ['I', /fecha\s+(?:de\s+)?matriculaci[oó]n\s*:?\s*(.*)$/],
  ['A', /\bmatr[ií]cula\b\s*:?\s*(.*)$/],
  ['J', /\bcategor[ií]a\b\s*:?\s*(.*)$/],
];

/**
 * Datos del vehículo a partir del texto del OCR ({t, c, b}) o del texto de un PDF.
 * Devuelve { kind: 'permiso'|'ficha'|'', matricula, bastidor, marca, modelo, variante, categoria, tipos, fecha_primera,
 * fecha_matriculacion, mma, mmta, masa, cilindrada, potencia_kw, combustible, plazas, checks, warnings, ok }.
 */
function parseVehicleDoc({ lines = [] } = {}, today = new Date()) {
  const rows = toRows(lines);
  const all = rows.join('\n');
  const t = plain(all);
  const got = {};
  const put = (code, raw) => {
    if (got[code] !== undefined || raw === undefined || raw === null) return;
    const v = CODES[code] ? CODES[code](String(raw).trim()) : null;
    if (v !== null && v !== undefined && v !== '') got[code] = v;
  };
  // 1) códigos armonizados, renglón a renglón
  for (const row of rows) for (const p of codedPairs(row)) put(p.code, p.value);
  // 2) etiquetas con palabras (y valor en el renglón siguiente si la etiqueta va sola)
  rows.forEach((row, i) => {
    const r = row.replace(/\s{2,}/g, '  ');
    for (const [code, re] of WORDS) {
      if (got[code] !== undefined) continue;
      const m = plain(r).match(re);
      if (!m) continue;
      const cut = r.length - m[1].length; // el valor con su escritura original
      let v = r.slice(cut).trim().split(/\s{2,}/)[0];
      if (!v && rows[i + 1]) v = rows[i + 1].split(/\s{2,}/)[0];
      put(code, v);
    }
  });
  // 3) sin etiqueta: el bastidor y la matrícula se reconocen por su forma
  if (got.E === undefined) {
    for (const row of rows) {
      const tok = row.toUpperCase().split(/[^A-Z0-9]+/).map(fixVin).find(isVin)
        || (row.toUpperCase().match(/[A-Z0-9][A-Z0-9\s]{15,22}[A-Z0-9]/g) || []).map(fixVin).find((x) => isVin(x));
      if (tok) { got.E = tok; break; }
    }
  }
  // permiso: si se pierden las letras B e I, sus fechas quedan solas en un renglón (B la primera, I la segunda)
  if (got.B === undefined && got.I === undefined && /permiso\s+de\s+circulaci/.test(t)) {
    const ds = rows.map((r) => r.trim()).filter((r) => /^\d{1,2}\s?[/.\-]\s?\d{1,2}\s?[/.\-]\s?\d{2,4}$/.test(r)).map(parseDate).filter(Boolean);
    if (ds[0]) got.B = ds[0];
    if (ds[1]) got.I = ds[1];
  }
  if (got.J === undefined) { // la «J» es pequeña y a veces el OCR no la ve: un renglón que es solo una categoría
    const c = rows.map((r) => r.trim().toUpperCase()).find((r) => /^(M[1-3]G?|N[1-3]G?|L[1-7]E|O[1-4])$/.test(r));
    if (c) got.J = c;
  }
  if (got.A === undefined) for (const row of rows) { const p = plateIn(row, { foreign: /matr[ií]cula|placa/i.test(row) }); if (p) { got.A = p; break; } }
  if (got['P.3'] === undefined) { const f = fuelIn(all.split(/\n/).find((r) => /gasoil|gas[oó]leo|di[eé]sel|gasolina|el[eé]ctrico|h[ií]brido/i.test(r)) || ''); if (f) got['P.3'] = f; }

  const kind = /permiso\s+de\s+circulaci/.test(t) ? 'permiso' : /ficha\s+t[eé]cnica|tarjeta\s+(?:de\s+)?inspecci|inspecci[oó]n\s+t[eé]cnica/.test(t) ? 'ficha' : '';
  const out = {
    kind,
    matricula: got.A || '',
    bastidor: got.E || '',
    marca: got['D.1'] ? tidy(got['D.1']) : '',
    modelo: got['D.3'] ? tidy(got['D.3']) : '',
    variante: got['D.2'] ? tidy(got['D.2']) : '',
    categoria: got.J || '',
    tipos: tipoFromCategory(got.J),
    fecha_primera: got.B || '',
    fecha_matriculacion: got.I || got.B || '',
    mma: got['F.2'] || got['F.1'] || null,
    mmta: got['F.1'] || null,
    masa: got.G || null,
    cilindrada: got['P.1'] || null,
    potencia_kw: got['P.2'] || null,
    combustible: got['P.3'] || '',
    plazas: got['S.1'] || null,
    checks: {}, warnings: [],
  };
  // comprobaciones
  const maker = wmiMaker(out.bastidor);
  if (out.bastidor) {
    out.checks.bastidor = vinCheck(out.bastidor) ? 'control' : 'forma';
    if (!out.marca && maker) { out.marca = maker; out.checks.marca_por_bastidor = true; }
    else if (maker && out.marca && plain(out.marca).replace(/[^a-z]/g, '').slice(0, 4) !== plain(maker).replace(/[^a-z]/g, '').slice(0, 4)
      && !(plain(maker).startsWith('mercedes') && /mercedes|daimler/.test(plain(out.marca)))) {
      out.warnings.push(`El bastidor empieza por ${out.bastidor.slice(0, 3)} (${maker}) y la marca leída es ${out.marca}: revísalos.`);
    }
  }
  if (out.matricula) out.checks.matricula = true;
  const now = today.toISOString().slice(0, 10);
  if (out.fecha_matriculacion && out.fecha_matriculacion > now) { out.warnings.push('La fecha de matriculación leída es posterior a hoy: revísala.'); out.fecha_matriculacion = ''; }
  if (out.fecha_primera && out.fecha_matriculacion && out.fecha_primera > out.fecha_matriculacion) out.warnings.push('La fecha de primera matriculación es posterior a la de matriculación: revísalas.');
  if (out.mma && out.masa && out.masa > out.mma) out.warnings.push('La masa en servicio leída es mayor que la masa máxima: revísalas.');
  if (!out.matricula) out.warnings.push('No se ha encontrado la matrícula.');
  if (!out.bastidor) out.warnings.push('No se ha encontrado el número de bastidor (17 caracteres).');
  out.ok = !!(out.matricula && out.bastidor && out.warnings.length === 0);
  out.found = !!(out.matricula || out.bastidor || out.marca || out.cilindrada || out.mma);
  return out;
}
/** «VOLKSWAGEN» → «Volkswagen»; deja las siglas cortas (BMW, MAN, DAF) y los códigos con números como están. */
function tidy(s) {
  return String(s).replace(/\s+/g, ' ').trim().slice(0, 80).split(' ').map((w) => (/\d/.test(w) || w.length <= 3 || w !== w.toUpperCase() ? w : w[0] + w.slice(1).toLowerCase())).join(' ');
}

// ---------- preparar una app de vehículos ----------
const fd = (key, label, type, width = 'sm', extra = {}) => ({ key, label, type, width, show_in_list: 0, required: 0, unique_value: 0, height: 1, options: {}, ...extra });
const COMBUSTIBLES = ['Gasóleo', 'Gasolina', 'Híbrido', 'Eléctrico', 'GLP', 'Gas natural', 'Hidrógeno'];
const txt = (x) => `${x.key} ${x.label}`;
/** Qué campo recibe cada dato. Los cuatro técnicos se añaden si faltan; los demás se usan si la app los tiene. */
const VEHICLE_FIELDS = [
  { role: 'matricula', find: (x) => x.type === 'plate' || (x.type === 'text' && /matr[ií]cula/i.test(txt(x))) },
  { role: 'bastidor', find: (x) => x.type === 'vin' || (x.type === 'text' && /bastidor|\bvin\b|identificaci/i.test(txt(x))) },
  { role: 'marca', find: (x) => ['lookup', 'text', 'select'].includes(x.type) && /marca/i.test(txt(x)) },
  { role: 'modelo', find: (x) => ['lookup', 'text', 'select'].includes(x.type) && /modelo|denominaci/i.test(txt(x)) },
  { role: 'tipo', find: (x) => x.type === 'select' && /tipo|clase|categor/i.test(txt(x)) && !/combustible|carburante/i.test(txt(x)) },
  { role: 'fecha_matriculacion', find: (x) => x.type === 'date' && /matricul/i.test(txt(x)) },
  { role: 'tara', find: (x) => ['number', 'decimal', 'miles', 'importe'].includes(x.type) && /tara|masa en/i.test(txt(x)) },
  { role: 'pma', find: (x) => ['number', 'decimal', 'miles', 'importe'].includes(x.type) && /p\.?m\.?a|m\.?m\.?a|masa m[aá]x|peso m[aá]x/i.test(txt(x)) },
  { role: 'combustible', find: (x) => ['select', 'text'].includes(x.type) && /combustible|carburante|energ/i.test(txt(x)) && !/tarjeta|pin|gasto|consumo/i.test(txt(x)), add: fd('combustible', 'Combustible', 'select', 'sm', { options: { choices: COMBUSTIBLES } }) },
  { role: 'potencia', find: (x) => ['number', 'decimal', 'miles', 'importe'].includes(x.type) && /potencia/i.test(txt(x)) && !/fiscal/i.test(txt(x)), add: fd('potencia_kw', 'Potencia (kW)', 'number', 'xs') },
  { role: 'cilindrada', find: (x) => ['number', 'decimal', 'miles', 'importe'].includes(x.type) && /cilindrada/i.test(txt(x)), add: fd('cilindrada', 'Cilindrada (cm³)', 'number', 'xs') },
  { role: 'plazas', find: (x) => ['number'].includes(x.type) && /plazas/i.test(txt(x)), add: fd('plazas', 'Plazas', 'number', 'xs') },
];

/**
 * Prepara una app para leer el permiso de circulación y la ficha técnica: añade los campos técnicos que falten
 * (combustible, potencia, cilindrada, plazas; detrás de los de identificación) y guarda qué campo recibe cada dato.
 * Idempotente. Devuelve { added: [etiquetas], map }.
 */
async function setupVehicleApp(appId) {
  const { all, get, run } = require('./db');
  const app = await get('SELECT * FROM apps WHERE id = ?', appId);
  if (!app || app.parent_app_id) throw Object.assign(new Error('Elige una aplicación principal (no un subapartado)'), { status: 400 });
  const load = () => all('SELECT id, `key`, label, type, sort FROM fields WHERE app_id = ? AND active = 1 ORDER BY sort, id', app.id);
  let fields = await load();
  const map = {}; const added = []; const newKeys = [];
  for (const spec of VEHICLE_FIELDS) {
    const ex = fields.find((x) => spec.find(x) && !Object.values(map).includes(x.key));
    if (ex) { map[spec.role] = ex.key; continue; }
    if (!spec.add) continue;
    let key = spec.add.key; let n = 2;
    while (await get('SELECT id FROM fields WHERE app_id = ? AND `key` = ?', app.id, key)) key = `${spec.add.key}_${n++}`;
    const d = spec.add;
    const sort = (await get('SELECT MAX(sort) m FROM fields WHERE app_id = ?', app.id)).m ?? -1;
    await run('INSERT INTO fields (app_id, `key`, label, type, width, show_in_list, required, unique_value, height, options, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      app.id, key, d.label, d.type, d.width, 0, 0, 0, 1, JSON.stringify(d.options || {}), sort + 1);
    map[spec.role] = key; added.push(d.label); newKeys.push(key);
    fields = await load();
  }
  if (!map.matricula && !map.bastidor) throw Object.assign(new Error('La aplicación no tiene campo de matrícula ni de bastidor'), { status: 400 });
  // en el diseño del formulario, los campos nuevos van detrás del último de identificación (si no, al final)
  if (newKeys.length && app.form_layout) {
    let lay = null; try { lay = JSON.parse(app.form_layout); } catch { lay = null; }
    if (lay && Array.isArray(lay.items)) {
      const anchor = ['pma', 'tara', 'fecha_matriculacion', 'bastidor', 'matricula'].map((r) => map[r]).find((k) => k && lay.items.includes(k));
      const at = anchor ? lay.items.indexOf(anchor) + 1 : lay.items.length;
      lay.items.splice(at, 0, ...newKeys.filter((k) => !lay.items.includes(k)));
      await run('UPDATE apps SET form_layout = ? WHERE id = ?', JSON.stringify(lay), app.id);
    }
  }
  await run('UPDATE apps SET doc_reader = ? WHERE id = ?', JSON.stringify({ kind: 'vehicle', map }), app.id);
  await require('./search').invalidateApp(app.id).catch(() => {});
  return { added, map };
}
/** Migración e instalación nueva: la app «Vehículos» (si existe) queda lista para leer su documentación. */
async function ensureVehiculos() {
  const { get } = require('./db');
  const a = await get("SELECT id, doc_reader FROM apps WHERE `key` = 'vehiculos' AND parent_app_id IS NULL");
  if (!a || a.doc_reader) return null;
  return setupVehicleApp(a.id);
}

/**
 * La app «Vehículos» (si existe y aún no tiene un campo «Código QR»): añade «Código QR (pegatina)» detrás de los
 * kilómetros. Quien lo escanea ve la matrícula, la marca, el modelo y la próxima revisión, y puede enviar los km.
 */
async function ensureVehicleQr() {
  const { get, run } = require('./db');
  const a = await get("SELECT id, form_layout FROM apps WHERE `key` = 'vehiculos' AND parent_app_id IS NULL");
  if (!a || await get("SELECT id FROM fields WHERE app_id = ? AND type = 'qr'", a.id)) return false;
  const km = await get("SELECT `key` FROM fields WHERE app_id = ? AND active = 1 AND type IN ('miles', 'number') AND (`key` = 'km' OR label LIKE 'Kil%metro%') ORDER BY `key` = 'km' DESC LIMIT 1", a.id);
  if (!km) return false;
  let key = 'qr'; let n = 2;
  while (await get('SELECT id FROM fields WHERE app_id = ? AND `key` = ?', a.id, key)) key = `qr_${n++}`;
  const pub = [];
  for (const k of ['matricula', 'marca', 'modelo']) if (await get('SELECT id FROM fields WHERE app_id = ? AND `key` = ? AND active = 1', a.id, k)) pub.push(k);
  const sort = (await get('SELECT MAX(sort) m FROM fields WHERE app_id = ?', a.id)).m ?? -1;
  await run('INSERT INTO fields (app_id, `key`, label, type, width, show_in_list, required, unique_value, height, options, help, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    a.id, key, 'Código QR (pegatina)', 'qr', 'md', 0, 0, 0, 1, JSON.stringify({ inputs: [km.key], public_fields: pub }),
    'Imprime la pegatina y ponla en el vehículo: al escanearla se ve la próxima revisión y se pueden enviar los km (los confirma el taller).', sort + 1);
  let lay = null; try { lay = a.form_layout ? JSON.parse(a.form_layout) : null; } catch { lay = null; }
  if (lay && Array.isArray(lay.items) && !lay.items.includes(key)) {
    const at = lay.items.indexOf(km.key);
    lay.items.splice(at >= 0 ? at + 1 : lay.items.length, 0, key);
    await run('UPDATE apps SET form_layout = ? WHERE id = ?', JSON.stringify(lay), a.id);
  }
  return true;
}

module.exports = { ensureVehicleQr, parseVehicleDoc, parseDate, fixVin, isVin, vinCheck, wmiMaker, tipoFromCategory, fuelIn, plateIn, codedPairs, setupVehicleApp, ensureVehiculos, COMBUSTIBLES };
