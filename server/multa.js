'use strict';
// Lectura de una multa de tráfico (notificación de denuncia o de sanción de la DGT, de un ayuntamiento o de una
// comunidad autónoma): organismo, nº de expediente, fecha, hora y lugar, hecho denunciado, precepto, importe (y con la
// reducción del 50 %), puntos y matrícula. Con la matrícula se busca el vehículo: la multa va a su ficha y, con ella,
// a su sede (los usuarios de esa sede reciben el aviso «Multa»).
// Del titular o del conductor no se lee nada (datos personales que no hacen falta).
const { plateIn } = require('./vehiculo');
const { rowsOf, datesIn, moneyIn } = require('./poliza');

const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const pad2 = (n) => String(n).padStart(2, '0');
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** Plazo para pagar con reducción o identificar al conductor: 20 días naturales desde el siguiente a la notificación. */
const PLAZO_DIAS = 20;

const RE = {
  expediente: /n[º°o.]*\s*(?:de\s*)?expediente|expediente\s*n[º°o.]*|\bexpediente\b|n[º°o.]*\s*(?:de\s*)?(?:boletin|denuncia)|boletin\s*n[º°o.]*|referencia\s*(?:del\s*)?expediente/,
  fecha: /fecha\s*(?:y\s*hora\s*)?(?:de\s*(?:la\s*)?)?(?:denuncia|infraccion|los\s*hechos|hecho)|fecha\s*:/,
  hora: /\bhora\b/,
  lugar: /\blugar\b|\bvia\b|\bcalle\b|carretera|punto\s*kilometrico|\bp\.?\s*k\.?\b|localidad|municipio/,
  hecho: /hechos?\s*denunciad[oa]s?|hechos?\s*:|descripcion\s*(?:de\s*la\s*)?infraccion|infraccion\s*:|motivo\s*:/,
  precepto: /precepto|norma\s*infringida|articulo|\bart\.|calificacion/,
  importe: /importe|cuantia|sancion\s*(?:economica|pecuniaria)?\s*:|multa\s*:|total\s*a\s*pagar/,
  reducido: /reduccion|reducid|pronto\s*pago|bonificad|descuento|50\s*%/,
  puntos: /puntos/,
  notificacion: /fecha\s*(?:de\s*(?:la\s*)?)?(?:notificacion|puesta\s*a\s*disposicion|acceso|recepcion)/,
};
const ORGANISMOS = [
  [/direccion\s*general\s*de\s*trafico|\bd\.?g\.?t\.?\b|jefatura\s*(?:provincial|local)\s*de\s*trafico/, 'DGT'],
  [/servei\s*catala\s*de\s*transit|\bsct\b/, 'Servei Català de Trànsit'],
  [/trafikoko\s*zuzendaritza|direccion\s*de\s*trafico\s*(?:del\s*)?gobierno\s*vasco/, 'Tráfico del Gobierno Vasco'],
];

/** Hora «10:45», «10.45 h». */
const horaIn = (s) => { const m = String(s || '').match(/(?<!\d)([01]?\d|2[0-3])[:.h]\s?([0-5]\d)(?!\d)/); return m ? `${pad2(m[1])}:${m[2]}` : ''; };
/** Lo que va detrás de la etiqueta (en el renglón) o, si está vacío, el renglón siguiente. */
function after(rows, i, re) {
  const r = rows[i]; const m = fold(r).match(re);
  const tail = r.slice((m ? m.index + m[0].length : 0)).replace(/^[\s:.\-–]+/, '').trim();
  return tail.length >= 3 ? tail : String(rows[i + 1] || '').trim();
}
const cut = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trim()}…` : t; };

/**
 * lines: [{t, b, a}] o textos (del OCR o del PDF). Devuelve { found, organismo, expediente, fecha, hora, lugar, hecho,
 * precepto, importe, importe_reducido, puntos, matricula, notificacion, plazo, clase, warnings, ok }.
 */
function parseFine({ lines }) {
  const rows = rowsOf(lines).map((r) => String(r).trim()).filter(Boolean);
  const all = rows.join('\n'); const low = fold(all);
  const out = { warnings: [] };

  // ¿qué es? denuncia, sanción (resolución) o requerimiento para identificar al conductor
  out.clase = /requerimiento\s*(?:de\s*)?identificacion|identificar\s*al\s*conductor/.test(low) && !/notificacion\s*de\s*(?:la\s*)?denuncia/.test(low) ? 'Requerimiento de identificación del conductor'
    : /resolucion\s*sancionadora|notificacion\s*de\s*(?:la\s*)?sancion|resolucion\s*del\s*expediente/.test(low) ? 'Resolución sancionadora'
      : /denuncia|boletin/.test(low) ? 'Notificación de denuncia' : '';

  // organismo: DGT / tráfico autonómico / ayuntamiento («Ayuntamiento de Santander», «Policía Local de Gijón»)
  for (const [re, name] of ORGANISMOS) if (re.test(low)) { out.organismo = name; break; }
  if (!out.organismo) {
    for (const r of rows) {
      const m = r.match(/(?:excelent[ií]simo\s+|excmo\.?\s+|ilustr[ií]simo\s+|ilmo\.?\s+)?(ayuntamiento|concello|ajuntament|udala)\s+(?:de\s+|d['’]\s*)?([A-ZÁÉÍÓÚÑ][\p{L}' -]{2,40})/iu);
      if (m) { out.organismo = `Ayuntamiento de ${m[2].replace(/\s+(?:policia|servicio|area|negociado|departamento)\b.*$/i, '').trim().replace(/\b\p{L}+/gu, (w) => (/^(de|del|la|las|el|los|y)$/i.test(w) ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()))}`; break; }
      const pl = r.match(/polic[ií]a\s+(?:local|municipal)\s+de\s+([A-ZÁÉÍÓÚÑ][\p{L} -]{2,30})/iu);
      if (pl) { out.organismo = `Ayuntamiento de ${pl[1].trim().replace(/\b\p{L}+/gu, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase())}`; break; }
    }
  }
  if (!out.organismo && /guardia\s*civil|agrupacion\s*de\s*trafico/.test(low)) out.organismo = 'DGT';

  for (let i = 0; i < rows.length; i++) {
    const r = fold(rows[i]);
    // nº de expediente o de boletín: el primer código con 6 o más cifras (admite guiones, puntos y barras)
    if (!out.expediente && RE.expediente.test(r)) {
      const s = after(rows, i, RE.expediente);
      const m = s.match(/[A-Z]{0,4}[-\s]?\d[\d.\-/ ]{4,}\d[A-Z]?/i);
      if (m && m[0].replace(/\D/g, '').length >= 6) out.expediente = m[0].replace(/\s+/g, '').replace(/[.\-/]$/, '');
    }
    // fecha y hora de la infracción
    if (!out.fecha && RE.fecha.test(r) && !RE.notificacion.test(r)) {
      const ds = datesIn(rows[i]); const s = ds.length ? rows[i] : rows[i + 1] || '';
      out.fecha = ds[0] || datesIn(s)[0];
      if (out.fecha && !out.hora) out.hora = horaIn(s.replace(/\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/g, ' '));
    }
    if (!out.hora && RE.hora.test(r)) out.hora = horaIn(after(rows, i, RE.hora));
    if (!out.notificacion && RE.notificacion.test(r)) out.notificacion = datesIn(rows[i])[0] || datesIn(rows[i + 1] || '')[0];
    // lugar: vía y punto kilométrico, calle o localidad
    if (!out.lugar && RE.lugar.test(r) && !/titular|domicilio|notificacion|direccion\s*(?:postal|de\s*envio)/.test(r)) {
      const s = after(rows, i, /\blugar\b(?:\s*de\s*(?:la\s*)?(?:denuncia|infraccion))?|\bvia\b|localidad|municipio/);
      if (/[a-z]{3}|\d/i.test(s)) out.lugar = cut(s.replace(/^(?:de\s*la\s*(?:denuncia|infraccion)\s*)/i, ''), 120);
    }
    // hecho denunciado (puede ocupar dos renglones)
    if (!out.hecho && RE.hecho.test(r)) {
      let s = after(rows, i, RE.hecho);
      const nx = rows[i + 2] || '';
      if (s.length < 70 && nx && !Object.values(RE).some((re) => re.test(fold(nx))) && !/\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/.test(nx)) s = `${s} ${nx}`;
      if (/[a-z]{4}/i.test(s)) out.hecho = cut(s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(), 300);
    }
    if (!out.precepto && RE.precepto.test(r)) {
      const m = rows[i].match(/(?:art(?:[ií]culo|\.)?\s*)(\d{1,3}(?:\.\d{1,3})*(?:\s*[.,]?\s*(?:apartado|apdo\.?)?\s*\d{1,3}[a-z]?)?)(?:[^\n]{0,40}?\b(RGC|RGCir|LSV|LTSV|RDL\s*6\/2015|Reglamento\s*General\s*de\s*Circulaci[oó]n|Ley\s*de\s*(?:Tr[aá]fico|Seguridad\s*Vial)|Ordenanza[\p{L} ]{0,30}))?/iu);
      if (m) out.precepto = cut(`Art. ${m[1].replace(/\s+/g, ' ')}${m[2] ? ` ${m[2].replace(/reglamento\s*general\s*de\s*circulaci[oó]n/i, 'RGC')}` : ''}`, 80);
    }
    if (out.puntos === undefined && RE.puntos.test(r)) {
      const m = r.match(/puntos[^0-9]{0,40}(\d{1,2})\b/) || r.match(/(\d{1,2})\s*puntos/);
      if (m) out.puntos = Number(m[1]);
      else if (/sin\s*(?:perdida|detraccion)\s*de\s*puntos|no\s*(?:supone|conlleva)\s*(?:la\s*)?(?:perdida|detraccion)/.test(r)) out.puntos = 0;
    }
  }

  // importes: el reducido es el de la línea con «reducción», «pronto pago»…; el otro, el de «importe»/«cuantía»
  const money = [];
  rows.forEach((row, i) => {
    const r = fold(row);
    const v = moneyIn(row) ?? (() => { const m = row.match(/(?<![\d.,])(\d{2,4})\s*(?:€|eur(?:os)?\b)/i); return m ? Number(m[1]) : null; })();
    if (v !== null) money.push({ i, v, red: RE.reducido.test(r) || RE.reducido.test(fold(rows[i - 1] || '')), imp: RE.importe.test(r) || RE.importe.test(fold(rows[i - 1] || '')) });
  });
  const red = money.find((x) => x.red);
  const imp = money.find((x) => x.imp && !x.red) || money.find((x) => !x.red && red && Math.abs(x.v - red.v * 2) < 0.01);
  if (imp) out.importe = imp.v;
  if (red) out.importe_reducido = red.v;
  if (out.importe && !out.importe_reducido && /reduccion\s*(?:del\s*)?50|50\s*%/.test(low)) out.importe_reducido = Math.round(out.importe * 50) / 100;
  if (!out.importe && out.importe_reducido) out.importe = Math.round(out.importe_reducido * 200) / 100;
  if (out.importe && out.importe_reducido && Math.abs(out.importe_reducido * 2 - out.importe) > 0.01) out.warnings.push('El importe reducido no es la mitad del importe: revísalos');

  // matrícula: en el renglón de «matrícula» o «vehículo»; si no, la primera matrícula válida del documento
  for (const r of rows) { if (/matr[ií]cula|veh[ií]culo/i.test(r)) { const p = plateIn(r, { foreign: true }); if (p) { out.matricula = p; break; } } }
  if (!out.matricula) for (const r of rows) { const m = r.toUpperCase().match(/\b\d{4}\s?-?\s?[B-DF-HJ-NP-TV-Z]{3}\b/); const p = m && plateIn(m[0]); if (p) { out.matricula = p; break; } }

  // sin etiqueta de fecha: la primera fecha que no sea de notificación ni futura
  const today = new Date().toISOString().slice(0, 10);
  if (!out.fecha) out.fecha = datesIn(all).find((d) => d <= today && d !== out.notificacion);
  if (out.fecha && out.fecha > today) { out.warnings.push('La fecha de la infracción leída es futura: revísala'); out.fecha = undefined; }

  // plazo de 20 días naturales: desde la notificación (si consta en el documento); si no, desde hoy, que es cuando
  // llega al ERP (hay que comprobarlo con la fecha en que se recibió)
  out.plazo = addDays(out.notificacion || today, PLAZO_DIAS);
  out.plazo_desde = out.notificacion ? 'notificacion' : 'hoy';

  out.found = /multa|denuncia|sancion|infraccion|boletin|trafico|expediente\s*sancionador/.test(low) && !!(out.matricula || out.importe || out.expediente);
  if (!out.matricula) out.warnings.push('No se ha encontrado la matrícula: elige el vehículo a mano');
  if (!out.importe) out.warnings.push('No se ha encontrado el importe');
  if (!out.fecha) out.warnings.push('No se ha encontrado la fecha de la infracción');
  if (!out.notificacion) out.warnings.push(`El plazo de ${PLAZO_DIAS} días para pagar con reducción o identificar al conductor se ha contado desde hoy: si la multa se recibió antes, corrígelo`);
  out.ok = !!(out.matricula && out.importe && out.fecha && out.expediente) && out.warnings.length <= 1;
  return out;
}

// ---------- campos de la multa en el apartado «Documentos» de los vehículos ----------
const fd = (key, label, type, width = 'sm', extra = {}) => ({ key, label, type, width, options: {}, ...extra });
const MULTA_ESTADOS = ['Pendiente', 'Conductor identificado', 'Pagada', 'Recurrida', 'Anulada'];
/** Los campos propios de la multa (solo se ven si el tipo de documento es «Multa»). role → definición. */
const FINE_FIELDS = [
  ['expediente', fd('multa_expediente', 'Nº de expediente / boletín', 'text', 'sm')],
  ['organismo', fd('multa_organismo', 'Organismo', 'text', 'md')],
  ['hora', fd('multa_hora', 'Hora', 'text', 'xs')],
  ['lugar', fd('multa_lugar', 'Lugar', 'text', 'lg')],
  ['hecho', fd('multa_hecho', 'Hecho denunciado', 'textarea', 'full')],
  ['precepto', fd('multa_precepto', 'Precepto infringido', 'text', 'md')],
  ['importe', fd('multa_importe', 'Importe (€)', 'decimal', 'sm')],
  ['importe_reducido', fd('multa_importe_reducido', 'Con reducción del 50 % (€)', 'decimal', 'sm')],
  ['puntos', fd('multa_puntos', 'Puntos', 'number', 'xs')],
  ['conductor', fd('multa_conductor', 'Conductor', 'text', 'md', { help: 'Quién conducía: hay que identificarlo dentro del plazo si la multa lo pide' })],
  ['estado', fd('multa_estado', 'Situación de la multa', 'select', 'sm', { options: { choices: MULTA_ESTADOS,
    colors: { Pendiente: '#f59e0b', 'Conductor identificado': '#0ea5e9', Pagada: '#10b981', Recurrida: '#8b5cf6', Anulada: '#94a3b8' } } })],
];

/**
 * Prepara un apartado de documentos de vehículos para leer multas: añade los campos de la multa que falten
 * (visibles solo con el tipo «Multa», detrás de «Vence») y guarda qué campo recibe cada dato. Idempotente.
 * Devuelve { added: [etiquetas], map } o null si el apartado no es de documentos con tipo «Multa».
 */
async function setupFineApp(appId) {
  const { all, get, run } = require('./db');
  const app = await get('SELECT * FROM apps WHERE id = ?', appId);
  if (!app || !app.parent_app_id) return null;
  const load = () => all('SELECT id, `key`, label, type, options, sort FROM fields WHERE app_id = ? AND active = 1 ORDER BY sort, id', app.id);
  let fields = await load();
  const opts = (f) => { try { return JSON.parse(f.options || '{}'); } catch { return {}; } };
  const tipo = fields.find((f) => f.type === 'select' && /tipo/i.test(`${f.key} ${f.label}`) && (opts(f).choices || []).some((c) => fold(c) === 'multa'));
  const file = fields.find((f) => f.type === 'file');
  if (!tipo || !file) return null;
  const multa = (opts(tipo).choices || []).find((c) => fold(c) === 'multa');
  const date = (re) => (fields.find((f) => f.type === 'date' && re.test(fold(`${f.key} ${f.label}`))) || {}).key || null;
  const map = { tipo: tipo.key, archivos: file.key, fecha: date(/^fecha\b|fecha$/), vencimiento: date(/venc|plazo|limite/),
    descripcion: app.title_field && fields.some((f) => f.key === app.title_field && f.type === 'text') ? app.title_field : null,
    observaciones: (fields.find((f) => f.type === 'textarea' && /observ|nota/i.test(f.key)) || {}).key || null };
  const added = []; const newKeys = [];
  const showIf = { field: tipo.key, values: [multa] };
  for (const [role, d] of FINE_FIELDS) {
    const ex = fields.find((f) => f.key === d.key);
    if (ex) { map[role] = ex.key; continue; }
    const sort = (await get('SELECT MAX(sort) m FROM fields WHERE app_id = ?', app.id)).m ?? -1;
    await run('INSERT INTO fields (app_id, `key`, label, type, width, show_in_list, required, unique_value, height, options, help, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      app.id, d.key, d.label, d.type, d.width, 0, 0, 0, d.type === 'textarea' ? 2 : 1, JSON.stringify({ ...d.options, show_if: showIf }), d.help || null, sort + 1);
    map[role] = d.key; added.push(d.label); newKeys.push(d.key);
    fields = await load();
  }
  // en el diseño del formulario: detrás de «Vence» (o de la fecha), antes de los archivos
  if (newKeys.length && app.form_layout) {
    let lay = null; try { lay = JSON.parse(app.form_layout); } catch { lay = null; }
    if (lay && Array.isArray(lay.items)) {
      const anchor = [map.vencimiento, map.fecha, map.tipo].find((k) => k && lay.items.includes(k));
      const at = anchor ? lay.items.indexOf(anchor) + 1 : lay.items.length;
      lay.items.splice(at, 0, ...newKeys.filter((k) => !lay.items.includes(k)));
      await run('UPDATE apps SET form_layout = ? WHERE id = ?', JSON.stringify(lay), app.id);
    }
  }
  await run('UPDATE apps SET doc_reader = ? WHERE id = ?', JSON.stringify({ kind: 'fine', map }), app.id);
  await require('./search').invalidateApp(app.id).catch(() => {});
  return { added, map };
}
/** Migración e instalación nueva: los «Documentos» de cada app de vehículos quedan listos para leer multas. */
async function ensureMultas() {
  const { all } = require('./db');
  const out = [];
  for (const c of await all(`SELECT c.id FROM apps c JOIN apps p ON p.id = c.parent_app_id
    WHERE p.doc_reader LIKE '%"vehicle"%' AND (c.doc_reader IS NULL OR c.doc_reader = '') AND c.active = 1`)) {
    const r = await setupFineApp(c.id);
    if (r) out.push(r);
  }
  return out;
}

module.exports = { parseFine, setupFineApp, ensureMultas, FINE_FIELDS, MULTA_ESTADOS, PLAZO_DIAS };
