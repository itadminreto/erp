'use strict';
// Lectura de la cara de DELANTE del DNI (3.0 y 4.0) y de la TIE, la de la foto: no tiene la banda «<<<».
// Se leen las etiquetas impresas («APELLIDOS», «NOMBRE», «FECHA DE NACIMIENTO»…) y el valor que va debajo
// o a su derecha. No hay dígitos de control como en la banda: lo único comprobable es la letra del DNI/NIE,
// así que siempre se pide revisar lo leído. A cambio, el nombre sale con sus tildes y su «ñ».
const V = require('./validators');

const LABELS = {
  apellidos: /^APELLIDOS?\b/,
  apellido1: /PRIMER\s*APELLIDO/,
  apellido2: /SEGUNDO\s*APELLIDO/,
  nombre: /^NOMBRE\b/,
  sexo: /^SEXO\b/,
  nacionalidad: /^NACIONALIDAD\b/,
  nacimiento: /FECHA\s*DE\s*NACIMIENTO/,
  validez: /^VALIDEZ\b|V[AÁ]LIDO\s*HASTA|FECHA\s*DE\s*CADUCIDAD/,
};
// textos impresos que no son datos de la persona
const OTHER = /DOCUMENTO\s*NACIONAL|^ESPA[ÑN]A$|^REINO\s*DE|SOPORT|^CAN\b|DOMICILIO|^IDESP|^DNI\b|^NIE\b|PERMISO|RESIDENCIA|^TIPO\b|OBSERVACIONES|LUGAR\s*DE|EXPEDICI|^FIRMA|COGNOMS|ABIZENAK|^NOM\b|IZENA/;

const up = (s) => String(s || '').toUpperCase().replace(/\s+/g, ' ').trim();
const isLabel = (t) => { const u = up(t); return Object.values(LABELS).some((re) => re.test(u)) || OTHER.test(u); };
const title = (s) => s.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase()).replace(/\b(De|Del|La|Las|Los|Y|I)\b/g, (m) => m.toLowerCase()).replace(/^\p{L}/u, (m) => m.toUpperCase());
const cleanName = (s) => up(s).replace(/[^\p{L}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim();

/** «01 01 1980», «01.01.1980», «01/01/1980» (con las confusiones típicas del OCR) → «1980-01-01». */
function dateIn(t) {
  const s = up(t).replace(/[OQD]/g, '0').replace(/[IL]/g, '1');
  const m = s.match(/\b(\d{2})[\s./-]*(\d{2})[\s./-]*((?:19|20)\d{2})\b/);
  if (!m) return '';
  const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** DNI o NIE con su letra bien puesta, en cualquier sitio del texto. */
function docIn(texts) {
  for (const t of texts) {
    const s = up(t).replace(/[^A-Z0-9]/g, ' ');
    const cands = [];
    for (const m of s.matchAll(/(?:^|[^A-Z0-9])([XYZ]?)\s?([0-9OILSB]{7,8})\s?-?\s?([A-Z])(?![A-Z0-9])/g)) cands.push(m[1] + m[2].replace(/O/g, '0').replace(/[IL]/g, '1').replace(/S/g, '5').replace(/B/g, '8') + m[3]);
    for (const c of cands) {
      const r = V.checkDoc(c, { allowed: ['dni', 'nie'] });
      if (r.ok) return r;
    }
  }
  return null;
}

/** El texto que acompaña a una etiqueta: lo que sigue en la misma caja, o las cajas de debajo (alineadas con ella). */
function valuesFor(items, label, max = 1) {
  const re = LABELS[label];
  const lab = items.find((x) => re.test(up(x.t)));
  if (!lab) return { found: false, values: [] };
  const rest = up(lab.t).replace(re, '').replace(/^[\s/:.-]+/, '').replace(/\/.*$/, '').trim(); // «SEXO F», «NOMBRE / NOM / IZENA»
  if (rest && !isLabel(rest) && rest.length <= 40) return { found: true, values: [rest] };
  const [lx, ly, lw, lh] = lab.b;
  const out = [];
  let bottom = ly + lh;
  const below = items.filter((x) => x !== lab && x.b[1] > ly + lh * 0.5 && x.b[0] >= lx - lh * 1.2 && x.b[0] <= lx + Math.min(lw, lh * 4) * 0.6 + lh)
    .sort((a, b) => a.b[1] - b.b[1]);
  for (const x of below) {
    if (x.b[1] - bottom > lh * 2.2) break; // demasiado lejos: ya no es de esta etiqueta
    if (isLabel(x.t)) break;
    out.push(up(x.t)); bottom = x.b[1] + x.b[3];
    if (out.length >= max) break;
  }
  return { found: true, values: out };
}

/**
 * items: [{t, b:[x,y,w,h]}] (lo que devuelve el OCR, ya en su giro). Devuelve null si no parece la cara
 * de delante de un DNI/TIE, o los datos con la misma forma que la lectura de la banda (format 'frente').
 */
function parseDniFront(items) {
  const L = (Array.isArray(items) ? items : []).filter((x) => x && x.t && Array.isArray(x.b));
  if (!L.length) return null;
  const texts = L.map((x) => x.t);
  const labels = Object.keys(LABELS).filter((k) => L.some((x) => LABELS[k].test(up(x.t))));
  const doc = docIn(texts);
  // sin número válido, solo si se ven bastantes etiquetas del documento (para no confundirlo con otro papel)
  if (!doc && labels.length < 3) return null;
  if (!doc && labels.length < 4 && !/DOCUMENTO\s*NACIONAL|PERMISO|RESIDENCIA|ESPA[ÑN]A/.test(up(texts.join(' ')))) return null;

  const out = { format: 'frente', checks: {}, warnings: [], issuer: 'ES' };
  if (doc) { out.kind = doc.kind; out.numero = doc.value; out.doc_value = doc.value; out.checks.letra = true; }
  else { out.kind = 'dni'; out.numero = ''; out.warnings.push('No se ha podido leer el número del DNI/NIE con su letra: escríbelo a mano'); }
  const soporte = up(texts.join(' ')).match(/\b([A-Z]{3}\s?\d{6})\b/);
  if (soporte) out.numero_soporte = soporte[1].replace(/\s/g, '');

  // apellidos: DNI 4.0 «APELLIDOS» con uno debajo de otro; DNI 3.0 «PRIMER / SEGUNDO APELLIDO»
  let ap1 = '', ap2 = '';
  if (labels.includes('apellido1')) {
    ap1 = cleanName(valuesFor(L, 'apellido1').values[0]); ap2 = cleanName(valuesFor(L, 'apellido2').values[0]);
  } else if (labels.includes('apellidos')) {
    const v = valuesFor(L, 'apellidos', 2).values.map(cleanName).filter(Boolean);
    if (v.length >= 2) [ap1, ap2] = v;
    else if (v.length === 1) { const p = v[0].split(' '); ap1 = p[0]; ap2 = p.slice(1).join(' '); if (p.length > 2) out.warnings.push('Revisa dónde acaba el primer apellido y empieza el segundo'); }
  }
  out.apellido1 = ap1 ? title(ap1) : '';
  out.apellido2 = ap2 ? title(ap2) : '';
  out.apellidos = [out.apellido1, out.apellido2].filter(Boolean).join(' ');
  const nom = cleanName(valuesFor(L, 'nombre').values[0]);
  out.nombre = nom ? title(nom) : '';

  const sx = up(valuesFor(L, 'sexo').values[0]).replace(/[^MFH]/g, '');
  out.sexo = sx === 'M' || sx === 'H' ? 'M' : sx === 'F' ? 'F' : '';
  const nat = up(valuesFor(L, 'nacionalidad').values[0]).replace(/[^A-Z]/g, '');
  out.nacionalidad = nat === 'ESP' || nat === 'ESPANOLA' || nat === 'ESPAÑOLA' ? 'ES' : '';
  out.nacionalidad_icao = nat.slice(0, 3);
  if (!out.nacionalidad && nat.length === 3) {
    try { const { ISO3 } = require('./mrz'); out.nacionalidad = ISO3[nat] || ''; } catch { /* sin tabla */ }
  }
  if (!out.nacionalidad && out.kind === 'dni') out.nacionalidad = 'ES'; // el DNI solo lo tienen españoles

  // fechas: por su etiqueta; si no, la más antigua es el nacimiento y la más nueva la validez
  const fromLabel = (k) => dateIn(valuesFor(L, k).values[0]);
  out.fecha_nacimiento = fromLabel('nacimiento');
  out.caducidad = fromLabel('validez');
  const all = [...new Set(texts.map(dateIn).filter(Boolean))].sort();
  if (!out.fecha_nacimiento && all.length >= 2) out.fecha_nacimiento = all[0];
  if (!out.caducidad && all.length >= 2) out.caducidad = all[all.length - 1];
  if (out.caducidad && out.caducidad === out.fecha_nacimiento) out.caducidad = '';
  const today = new Date().toISOString().slice(0, 10);
  if (out.fecha_nacimiento && out.fecha_nacimiento > today) { out.warnings.push('La fecha de nacimiento leída es futura: no se usa'); out.fecha_nacimiento = ''; }
  if (out.caducidad && out.caducidad < today) out.warnings.push(`Documento caducado (${out.caducidad.split('-').reverse().join('/')})`);

  if (!out.nombre) out.warnings.push('No se ha leído el nombre');
  if (!out.apellidos) out.warnings.push('No se han leído los apellidos');
  if (!out.fecha_nacimiento) out.warnings.push('No se ha leído la fecha de nacimiento');
  out.ok = false; // sin dígitos de control: siempre hay que revisarlo
  out.note = 'Esta cara no lleva dígitos de control. Por la cara de atrás (la de las líneas con «<<<») la lectura se comprueba sola.';
  if (!out.numero && !out.nombre && !out.apellidos) return null;
  return out;
}

/**
 * Migración: las Fichas guardan la copia en PDF del DNI, pasaporte o tarjeta sanitaria leídos con la cámara.
 * Si la app «fichas» no tiene ningún campo de archivos, se le añade «Copias de los documentos» en Datos personales.
 */
async function ensureFichasCopias() {
  const { get, run } = require('./db');
  const app = await get("SELECT id, form_layout FROM apps WHERE `key` = 'fichas' AND parent_app_id IS NULL");
  if (!app) return null;
  if (await get("SELECT id FROM fields WHERE app_id = ? AND type = 'file' AND active = 1", app.id)) return null;
  let key = 'documentos_archivos'; let n = 2;
  while (await get('SELECT id FROM fields WHERE app_id = ? AND `key` = ?', app.id, key)) key = `documentos_archivos_${n++}`;
  const sort = (await get('SELECT MAX(sort) m FROM fields WHERE app_id = ?', app.id)).m ?? -1;
  await run('INSERT INTO fields (app_id, `key`, label, type, width, show_in_list, required, unique_value, height, options, help, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    app.id, key, 'Copias de los documentos', 'file', 'full', 0, 0, 0, 1, '{}',
    'DNI, pasaporte, tarjeta sanitaria… (al leerlos con la cámara se puede guardar aquí su copia en PDF)', sort + 1);
  let lay = null; try { lay = JSON.parse(app.form_layout || 'null'); } catch { lay = null; }
  if (lay && Array.isArray(lay.items)) {
    const anchor = ['nss', 'tarjeta_sanitaria', 'nacionalidad', 'dni'].find((k) => lay.items.includes(k));
    // sin ninguno de esos: al final de la primera sección (antes de la segunda)
    const second = lay.items.findIndex((x, i) => i > 0 && x && typeof x === 'object' && x.section);
    const at = anchor ? lay.items.indexOf(anchor) + 1 : second > 0 ? second : lay.items.length;
    lay.items.splice(at, 0, key);
    await run('UPDATE apps SET form_layout = ? WHERE id = ?', JSON.stringify(lay), app.id);
  }
  await require('./search').invalidateApp(app.id).catch(() => {});
  return key;
}

module.exports = { parseDniFront, dateIn, ensureFichasCopias };
