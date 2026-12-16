'use strict';
// Certificado de donación en Recados: cuando un recado es la recogida de una donación (muebles, ropa…), se apuntan
// los bienes donados y su valoración y se envía al donante el certificado en PDF.
// Todo es editable: los campos (Apps y campos), el texto del certificado (diseñador de plantillas PDF) y el correo
// (botón «Enviar certificado de donación»: destinatario, asunto, mensaje y la casilla «al guardar»).
const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const TEMPLATE_NAME = 'Certificado de donación';
const BUTTON_ID = 'certdonacion';

/** Campos que se añaden si la app no tiene ya uno equivalente. role → definición. */
const DONATION_FIELDS = [
  ['dni', { key: 'donante_dni', label: 'DNI / NIF del donante', type: 'docid', width: 'md' }],
  ['fecha', { key: 'fecha_donacion', label: 'Fecha de la donación', type: 'date', width: 'sm' }],
  ['bienes', { key: 'bienes_donados', label: 'Relación de bienes donados', type: 'textarea', width: 'full', height: 3 }],
  ['valoracion', { key: 'valoracion', label: 'Valoración de la donación (€)', type: 'importe', width: 'sm' }],
];

const T = (id, x, y, w, h, text, more = {}) => ({ id, type: 'text', x, y, w, h, text, size: 11, ...more });
/** Hueco para el sello o la firma escaneados: vacío hasta que se elige la imagen en el diseñador. */
const STAMP = { id: 'sello', type: 'stamp', x: 125, y: 239, w: 60, h: 18, src: '' };

/** Plantilla del certificado (se edita después en el diseñador). `k`: claves de los campos de la app. */
function certificateConfig(k) {
  const v = (role, fallback = '') => (k[role] ? `{{${k[role]}}}` : fallback);
  return {
    page: { size: 'A4', orientation: 'portrait' }, font: 'sans', elements: [
      { id: 'logo', type: 'logo', x: 15, y: 12, w: 45, h: 20 },
      T('ref', 120, 14, 75, 6, 'Certificado Nº {{_number}}', { size: 10, align: 'right' }),
      T('emp', 120, 20, 75, 12, '{{_empresa}}\nCIF {{_cif}}', { size: 9, align: 'right', color: '#444444' }),
      T('tit', 15, 44, 180, 10, 'CERTIFICADO DE DONACIÓN', { size: 16, bold: true, align: 'center' }),
      T('p1', 15, 62, 180, 14, '{{_empresa}}, con CIF {{_cif}} y domicilio social en {{_direccion}},', {}),
      T('cert', 15, 78, 180, 7, 'CERTIFICA:', { bold: true }),
      T('p2', 15, 88, 180, 22, `Que D./Dña. ${v('nombre')}, con documento de identidad ${v('dni')} y domicilio en ${v('direccion')}, ha donado a esta entidad, de forma libre, pura, simple e irrevocable, los siguientes bienes:`, {}),
      { id: 'bienes', type: 'field', x: 15, y: 112, w: 180, h: 58, field: k.bienes, size: 11, label: false, border: 0.2 },
      T('val', 15, 176, 180, 8, `Valoración de los bienes donados: ${v('valoracion')} €`, { bold: true, size: 12 }),
      T('fec', 15, 185, 180, 7, `Fecha de la donación: ${v('fecha', '{{_hoy}}')}`, {}),
      T('p3', 15, 196, 180, 16, 'Los bienes donados se destinarán única y exclusivamente al cumplimiento de los fines sociales de la entidad.', {}),
      T('p4', 15, 214, 180, 12, 'Y para que conste a los efectos oportunos, se expide el presente certificado a {{_hoy}}.', {}),
      T('fdo', 115, 232, 80, 6, 'Por {{_empresa}}', { size: 10, align: 'center' }),
      STAMP,
      { id: 'linea', type: 'line', x: 120, y: 258, w: 70, h: 0.3, border: 0.3 },
      T('fdo2', 115, 260, 80, 6, 'Firma y sello', { size: 9, align: 'center', color: '#444444' }),
      T('rgpd', 15, 272, 180, 14, 'Protección de datos: {{_empresa}} es responsable del tratamiento de sus datos personales, que se tratan para gestionar los donativos y aportaciones recibidas y cumplir las obligaciones legales. Puede ejercer sus derechos de acceso, rectificación, supresión, oposición, limitación y portabilidad dirigiéndose a la entidad.', { size: 7, color: '#555555' }),
    ],
  };
}

/** Botón de correo que envía el certificado (con la casilla «al guardar»). */
const certificateButton = (k, templateId) => ({
  id: BUTTON_ID, label: 'Enviar certificado de donación', icon: '🧾', color: 'primary', width: 'md', action: 'email', confirm: '',
  condition: { field: k.valoracion, op: 'filled', value: '' },
  to_field: k.email || '', to_fixed: '', cc_fixed: '',
  subject: 'Certificado de donación Nº {numero}',
  body: 'Buenos días:\n\nMuchas gracias por su donación. Le adjuntamos el certificado de donación con la valoración de los bienes donados.',
  outro: 'Quedamos a su disposición para cualquier consulta.\n\nUn cordial saludo.',
  style: 'pro', fields: [], skip_empty: true, review: true, files: [],
  attach_pdf: false, template_id: templateId, on_save: true,
});

/**
 * Prepara una app de recados para el certificado de donación: campos que falten (sección «Donación»), la plantilla
 * del certificado y el botón de envío. Idempotente: no duplica ni pisa lo que ya exista (si se cambió, se respeta).
 */
/** Plantillas del certificado ya creadas: se les añade el hueco del sello y la firma (si no tienen ya una imagen fija). */
async function addStampSlot() {
  const { all, run } = require('./db');
  for (const t of await all('SELECT id, config FROM app_templates WHERE name = ? AND deleted_at IS NULL', TEMPLATE_NAME)) {
    let cfg; try { cfg = JSON.parse(t.config); } catch { continue; }
    if (!Array.isArray(cfg.elements) || cfg.elements.some((e) => e && e.type === 'stamp')) continue;
    cfg.elements.push({ ...STAMP });
    await run('UPDATE app_templates SET config = ? WHERE id = ?', JSON.stringify(cfg), t.id);
  }
}

async function setupDonationApp(appId) {
  const { all, get, run } = require('./db');
  const app = await get('SELECT * FROM apps WHERE id = ?', appId);
  if (!app) return null;
  const load = () => all('SELECT `key`, label, type FROM fields WHERE app_id = ? AND active = 1 ORDER BY sort, id', app.id);
  let fields = await load();
  const has = (key) => fields.some((f) => f.key === key);
  const find = (re, types) => (fields.find((f) => types.includes(f.type) && re.test(fold(`${f.key} ${f.label}`))) || {}).key;
  const k = {
    nombre: has('solicitante') ? 'solicitante' : find(/cliente|donante|nombre|solicitante/, ['text']),
    direccion: has('direccion') ? 'direccion' : find(/direcc|domicil/, ['text']),
    email: (fields.find((f) => f.type === 'email') || {}).key,
    dni: (fields.find((f) => f.type === 'docid') || {}).key,
    fecha: has('fecha_donacion') ? 'fecha_donacion' : null,
    bienes: has('bienes_donados') ? 'bienes_donados' : null,
    valoracion: has('valoracion') ? 'valoracion' : find(/valoraci/, ['decimal', 'number', 'miles', 'importe']),
  };
  const added = [];
  for (const [role, d] of DONATION_FIELDS) {
    if (k[role]) continue;
    const sort = (await get('SELECT MAX(sort) m FROM fields WHERE app_id = ?', app.id)).m ?? -1;
    await run('INSERT INTO fields (app_id, `key`, label, type, width, show_in_list, required, unique_value, height, options, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      app.id, d.key, d.label, d.type, d.width, 0, 0, 0, d.height || 1, '{}', sort + 1);
    k[role] = d.key; added.push(d.key);
    fields = await load();
  }
  // plantilla del certificado (si no existe ya una con ese nombre)
  let tpl = await get('SELECT id FROM app_templates WHERE app_id = ? AND name = ? AND deleted_at IS NULL', app.id, TEMPLATE_NAME);
  if (!tpl) {
    const id = Number((await run('INSERT INTO app_templates (app_id, name, config) VALUES (?,?,?)', app.id, TEMPLATE_NAME, JSON.stringify(certificateConfig(k)))).lastInsertRowid);
    tpl = { id };
  }
  // diseño: sección «Donación» con los campos nuevos y el botón (si no está)
  let lay = null; try { lay = JSON.parse(app.form_layout || 'null'); } catch { lay = null; }
  if (lay && Array.isArray(lay.items)) {
    const inLay = new Set(lay.items.filter((x) => typeof x === 'string'));
    const keys = [k.dni && added.includes(k.dni) ? k.dni : null, k.fecha, k.bienes, k.valoracion].filter((x) => x && !inLay.has(x));
    if (keys.length) lay.items.push({ section: 'Donación' }, ...keys);
    if (!lay.items.some((x) => x && x.button && x.button.id === BUTTON_ID)) {
      const lastBtn = lay.items.map((x) => !!(x && x.button)).lastIndexOf(true);
      lay.items.splice(lastBtn + 1, 0, { button: certificateButton(k, tpl.id) });
    }
    await run('UPDATE apps SET form_layout = ? WHERE id = ?', JSON.stringify(lay), app.id);
  } else {
    // sin diseño propio: se crea uno con todos los campos (en su orden) y el botón
    const items = [{ button: certificateButton(k, tpl.id) }, { section: 'Datos' }, ...fields.map((f) => f.key).filter((x) => !added.includes(x)),
      { section: 'Donación' }, ...added];
    await run('UPDATE apps SET form_layout = ? WHERE id = ?', JSON.stringify({ tabs: false, items }), app.id);
  }
  await require('./search').invalidateApp(app.id).catch(() => {});
  return { added, template_id: tpl.id, map: k };
}

/** Migración e instalación nueva: Recados queda con el certificado de donación. */
async function ensureDonaciones() {
  const { get } = require('./db');
  const a = await get("SELECT id FROM apps WHERE `key` = 'recados' AND parent_app_id IS NULL");
  return a ? setupDonationApp(a.id) : null;
}

module.exports = { setupDonationApp, ensureDonaciones, addStampSlot, certificateConfig, TEMPLATE_NAME, BUTTON_ID };
