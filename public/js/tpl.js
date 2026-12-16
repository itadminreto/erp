// Plantillas de impresión (PDF) por aplicación: dibujo de la hoja y diseñador visual.
// Una plantilla es una hoja (A4, A5, A6, carta o a medida, p. ej. etiquetas) con elementos colocados en mm.
// El mismo HTML sirve para la vista del diseñador, para imprimir y para el PDF.
import { api, h, clear, toast, toastErr, confirmDlg, fmtDate, fmtDateTime, state } from './core.js';
import { esc, printPages, pagesPdf } from './print.js';

const SIZES = { A4: [210, 297], A5: [148, 210], A6: [105, 148], letter: [216, 279] };
const SIZE_LABEL = { A4: 'A4 (210 × 297 mm)', A5: 'A5 (148 × 210 mm)', A6: 'A6 (105 × 148 mm)', letter: 'Carta (216 × 279 mm)', custom: 'A medida (etiquetas…)' };
const FONTS = { sans: 'Helvetica, Arial, sans-serif', serif: 'Georgia, "Times New Roman", serif', mono: '"Courier New", monospace' };
const META = { _number: 'Nº', _center: 'Centro', _created_at: 'Fecha de alta', _updated_at: 'Última modificación', _created_by: 'Creado por', _company: 'Empresa' };
const EXTRA = { _hoy: 'Fecha de hoy', _usuario: 'Quien imprime', _empresa: 'Nombre de la empresa', _cif: 'CIF de la empresa', _direccion: 'Dirección de la empresa', _app: 'Nombre de la aplicación' };

export function pageSize(page) {
  let [w, hh] = page.size === 'custom' ? [Number(page.w) || 100, Number(page.h) || 50] : SIZES[page.size] || SIZES.A4;
  if (page.orientation === 'landscape') [w, hh] = [hh, w];
  return [w, hh];
}

/** Texto de un campo para imprimir (formato genérico; records.js pasa el suyo, más completo). */
export function fmtField(f, v, ctx = {}) {
  if (v === null || v === undefined || v === '') return '';
  switch (f.type) {
    case 'date': return fmtDate(v);
    case 'datetime': return fmtDateTime(v);
    case 'checkbox': return v ? 'Sí' : 'No';
    case 'multiselect': return Array.isArray(v) ? v.join(', ') : String(v);
    case 'user': { const u = (ctx.users || []).find((x) => x.id === Number(v)); return u ? u.name : ''; }
    case 'password': return '••••••';
    case 'image': case 'file': return Array.isArray(v) ? `${v.length} archivo(s)` : '';
    case 'signature': return v && v.at ? `Firmado el ${fmtDateTime(v.at)}` : '';
    case 'qr': return v && v.pin ? String(v.pin) : '';
    case 'miles': case 'importe': return Number.isFinite(Number(v)) ? Number(v).toLocaleString('es-ES', { minimumFractionDigits: f.type === 'importe' ? 2 : 0, maximumFractionDigits: f.type === 'importe' ? 2 : 0, useGrouping: 'always' }) + (f.type === 'importe' ? ' €' : '') : String(v);
    case 'number': case 'decimal': case 'currency': return Number.isFinite(Number(v)) ? Number(v).toLocaleString('es-ES') : String(v);
    default: return typeof v === 'object' ? '' : String(v);
  }
}

/** Valor de una clave para la plantilla: campo, dato del registro ({{_number}}…) o dato general ({{_hoy}}…). */
function valueOf(key, ctx) {
  const { rec } = ctx;
  if (key in EXTRA) {
    const co = ctx.company || {};
    return { _hoy: fmtDate(new Date().toISOString().slice(0, 10)), _usuario: state.me ? state.me.name : '', _empresa: co.name || '', _cif: co.cif || '',
      _direccion: co.address || '', _app: ctx.appName || '' }[key];
  }
  if (!rec) return '';
  if (key === '_number') return rec.number != null ? String(rec.number) : '';
  if (key === '_center') return rec.center_name ? `${rec.center_code ? rec.center_code + ' · ' : ''}${rec.center_name}` : '';
  if (key === '_created_at') return rec.created_at ? fmtDateTime(rec.created_at) : '';
  if (key === '_updated_at') return rec.updated_at ? fmtDateTime(rec.updated_at) : '';
  if (key === '_created_by') return rec.created_by_name || '';
  if (key === '_company') return rec.company_name || (ctx.company && ctx.company.name) || '';
  return ctx.text ? ctx.text(key) : '';
}
const fill = (txt, ctx) => esc(String(txt || '')).replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_, k) => esc(valueOf(k, ctx)));

const box = (e) => [`left:${e.x}mm`, `top:${e.y}mm`, `width:${e.w}mm`, `height:${e.h}mm`,
  e.border ? `border:${e.border}mm solid ${e.border_color || '#333'}` : '', e.bg ? `background:${e.bg}` : '', e.radius ? `border-radius:${e.radius}mm` : ''].filter(Boolean).join(';');
const textStyle = (e) => [`font-size:${e.size || 10}pt`, e.bold ? 'font-weight:700' : '', e.italic ? 'font-style:italic' : '', `text-align:${e.align || 'left'}`,
  `color:${e.color || '#111'}`, `justify-content:${{ top: 'flex-start', middle: 'center', bottom: 'flex-end' }[e.valign || 'top']}`].filter(Boolean).join(';');

/** HTML de un elemento (posición absoluta en mm dentro de la hoja). */
export function elementHtml(e, ctx) {
  const { rec, fieldsByKey = {} } = ctx;
  const base = `class="te te-${e.type}" data-id="${esc(e.id)}"`;
  switch (e.type) {
    case 'text':
      return `<div ${base} style="${box(e)};${textStyle(e)}"><div class="tx">${fill(e.text, ctx)}</div></div>`;
    case 'field': {
      const label = e.label_text || (META[e.field] || (fieldsByKey[e.field] || {}).label || e.field);
      const v = valueOf(e.field, ctx);
      return `<div ${base} style="${box(e)};${textStyle(e)}"><div class="tx">${e.label ? `<div class="tl" style="font-size:${Math.max(5, (e.size || 10) * 0.72)}pt">${esc(label)}</div>` : ''}${esc(v) || (ctx.design ? `<span class="ph">${esc(label)}</span>` : '')}</div></div>`;
    }
    case 'logo': {
      const co = ctx.company || {};
      const src = co.id && co.has_logo ? `/api/companies/${co.id}/logo` : '';
      return `<div ${base} style="${box(e)}">${src ? `<img src="${src}" alt="">` : ctx.design ? '<span class="ph">Logotipo de la empresa</span>' : ''}</div>`;
    }
    case 'image': {
      const list = rec && Array.isArray(rec.data[e.field]) ? rec.data[e.field] : [];
      const it = list[e.index || 0];
      const src = it && rec ? `/api/apps/${esc(ctx.appKey)}/records/${rec.id}/files/${it.id}` : '';
      return `<div ${base} style="${box(e)}">${src ? `<img src="${src}" alt="">` : ctx.design ? `<span class="ph">🖼 ${esc((fieldsByKey[e.field] || {}).label || 'Imagen')}</span>` : ''}</div>`;
    }
    case 'signature': {
      const v = rec && rec.data[e.field];
      return `<div ${base} style="${box(e)}">${v && v.img ? `<img src="${esc(v.img)}" alt="">` : ctx.design ? `<span class="ph">✍ ${esc((fieldsByKey[e.field] || {}).label || 'Firma')}</span>` : ''}</div>`;
    }
    case 'stamp': // imagen fija subida en el diseñador (sello, firma escaneada…)
      return `<div ${base} style="${box(e)}">${/^data:image\/(png|jpeg|webp);base64,/.test(e.src || '') ? `<img src="${esc(e.src)}" alt="">` : ctx.design ? '<span class="ph">🖋 Sello o firma: elige la imagen</span>' : ''}</div>`;
    case 'qr': {
      const src = rec && rec.id && rec.data[e.field] ? `/api/apps/${esc(ctx.appKey)}/records/${rec.id}/qr/${esc(e.field)}?img=1` : '';
      return `<div ${base} style="${box(e)}">${src ? `<img src="${src}" alt="">` : ctx.design ? '<span class="ph">▦ QR</span>' : ''}</div>`;
    }
    case 'line': {
      const horiz = e.w >= e.h;
      return `<div ${base} style="left:${e.x}mm;top:${e.y}mm;width:${horiz ? e.w : 0}mm;height:${horiz ? 0 : e.h}mm;border-${horiz ? 'top' : 'left'}:${e.border || 0.3}mm solid ${e.border_color || '#333'}"></div>`;
    }
    case 'rect':
      return `<div ${base} style="${box(e)}"></div>`;
    case 'table': {
      const ch = (ctx.children || {})[e.child] || { rows: [], fields: [] };
      const fk = Object.fromEntries((ch.fields || []).map((f) => [f.key, f]));
      const head = e.columns.map((k) => `<th>${esc(k === '_number' ? 'Nº' : (fk[k] || {}).label || k)}</th>`).join('');
      let rows = (ch.rows || []).slice(0, e.max_rows || 30).map((r) => `<tr>${e.columns.map((k) => `<td>${esc(k === '_number' ? r.number : fmtField(fk[k] || {}, r.data[k], ch))}</td>`).join('')}</tr>`).join('');
      if (!rows && ctx.design) rows = `<tr>${e.columns.map(() => '<td class="ph">…</td>').join('')}</tr>`;
      return `<div ${base} style="${box(e)};${textStyle(e)}"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    default: return '';
  }
}

/** Estilos de la hoja (en mm: iguales en pantalla, impresión y PDF). */
export const PAGE_CSS = `
.tpl-page { position: relative; overflow: hidden; background: #fff; color: #111; box-sizing: border-box; }
.tpl-page * { box-sizing: border-box; }
.tpl-page .te { position: absolute; overflow: hidden; display: flex; flex-direction: column; }
.tpl-page .te .tx { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.25; }
.tpl-page .te .tl { color: #555; text-transform: uppercase; letter-spacing: .03em; margin-bottom: .4mm; }
.tpl-page .te img { width: 100%; height: 100%; object-fit: contain; display: block; }
.tpl-page .te-table table { width: 100%; border-collapse: collapse; font-size: inherit; }
.tpl-page .te-table th, .tpl-page .te-table td { border: .2mm solid #999; padding: .8mm 1.2mm; text-align: left; vertical-align: top; }
.tpl-page .te-table th { background: #f1f5f9; font-weight: 700; }
.tpl-page .ph { color: #94a3b8; font-style: italic; font-weight: 400; font-size: 9pt; margin: auto; text-align: center; }
`;

/** Una hoja completa para un registro. */
export function pageHtml(tpl, ctx) {
  const [w, hh] = pageSize(tpl.config.page);
  return `<div class="tpl-page" style="width:${w}mm;height:${hh}mm;font-family:${FONTS[tpl.config.font] || FONTS.sans}">${tpl.config.elements.map((e) => elementHtml(e, ctx)).join('')}</div>`;
}

/** Imprime (o descarga en PDF) la plantilla para uno o varios registros: una hoja por registro. */
export async function outputTemplate(tpl, ctxs, { pdf = false, filename = 'documento.pdf', title = tpl.name, download = true } = {}) {
  const [w, hh] = pageSize(tpl.config.page);
  const pages = ctxs.map((c) => pageHtml(tpl, c));
  const opts = { title, pages, w, h: hh, css: PAGE_CSS };
  if (!pdf) return printPages(opts);
  const blob = await pagesPdf(opts);
  if (!download) return blob; // p. ej. para adjuntarlo a un correo
  const a = h('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return blob;
}

// =====================================================================================
// Diseñador
// =====================================================================================
const NEW = {
  text: { w: 60, h: 8, text: 'Texto', size: 10 },
  field: { w: 60, h: 10, size: 10, label: true },
  logo: { w: 40, h: 18 },
  image: { w: 50, h: 40 },
  signature: { w: 60, h: 25, border: 0.2 },
  qr: { w: 25, h: 25 },
  line: { w: 80, h: 0.3, border: 0.3 },
  rect: { w: 60, h: 30, border: 0.3 },
  table: { w: 180, h: 60, size: 9, max_rows: 30 },
  stamp: { w: 45, h: 25 },
};
const TYPE_LABEL = { text: 'Texto', field: 'Campo', logo: 'Logotipo', image: 'Imagen', signature: 'Firma', qr: 'Código QR', line: 'Línea', rect: 'Recuadro', table: 'Tabla de subapartado', stamp: 'Sello o firma (imagen)' };
const TYPE_ICON = { text: '𝐓', field: '▭', logo: '🏢', image: '🖼', signature: '✍', qr: '▦', line: '―', rect: '▢', table: '▤', stamp: '🖋' };
const uid = () => Math.random().toString(36).slice(2, 10);

/**
 * Prepara la imagen de un sello o una firma escaneados: la reduce (máx. 1200 px) y, si se pide, vuelve
 * transparente el fondo blanco del papel para que se pueda poner encima de una línea o de un texto.
 * Devuelve { src (data: URI PNG/JPEG), w, h } con las medidas en píxeles.
 */
export async function prepareStamp(file, clearBg = true) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('Elige una imagen PNG, JPG o WebP');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ko(new Error('No se puede leer la imagen')); i.src = url; });
    for (const max of [1200, 900, 600, 400]) {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * k)), hgt = Math.max(1, Math.round(img.naturalHeight * k));
      const c = document.createElement('canvas'); c.width = w; c.height = hgt;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0, w, hgt);
      if (clearBg) {
        const d = g.getImageData(0, 0, w, hgt); const px = d.data;
        for (let i = 0; i < px.length; i += 4) {
          const light = Math.min(px[i], px[i + 1], px[i + 2]); // lo casi blanco, fuera; el borde, suavizado
          if (light >= 235) px[i + 3] = 0; else if (light > 200) px[i + 3] = Math.round(px[i + 3] * (235 - light) / 35);
        }
        g.putImageData(d, 0, 0);
      }
      let src = c.toDataURL('image/png');
      if (src.length > 900 * 1024 && !clearBg) src = c.toDataURL('image/jpeg', 0.85);
      if (src.length <= 900 * 1024) return { src, w, h: hgt };
    }
    throw new Error('La imagen es demasiado grande');
  } finally { URL.revokeObjectURL(url); }
}

/** Plantilla de ejemplo para empezar: cabecera con logo, Nº y fecha, y los primeros campos. */
function starter(app, fields) {
  const els = [
    { id: uid(), type: 'logo', x: 12, y: 10, w: 40, h: 18 },
    { id: uid(), type: 'text', x: 60, y: 10, w: 138, h: 8, text: '{{_empresa}}', size: 13, bold: true, align: 'right' },
    { id: uid(), type: 'text', x: 60, y: 18, w: 138, h: 10, text: `${app.name} Nº {{_number}}\nFecha: {{_created_at}}`, size: 9, align: 'right', color: '#475569' },
    { id: uid(), type: 'line', x: 12, y: 31, w: 186, h: 0.3, border: 0.4, border_color: '#334155' },
  ];
  let y = 36;
  const usable = fields.filter((f) => !['image', 'file', 'signature', 'qr', 'password'].includes(f.type)).slice(0, 12);
  usable.forEach((f, i) => {
    const col = i % 2;
    els.push({ id: uid(), type: 'field', field: f.key, x: 12 + col * 95, y, w: 91, h: f.type === 'textarea' ? 24 : 11, size: 10, label: true, border: 0.2, border_color: '#cbd5e1', radius: 1 });
    if (col === 1 || i === usable.length - 1) y += (f.type === 'textarea' ? 26 : 13);
  });
  return { page: { size: 'A4', orientation: 'portrait' }, font: 'sans', elements: els };
}

export async function renderTemplateDesigner(root, appId, tplId) {
  const apps = await api('/admin/apps');
  const app = apps.find((a) => a.id === Number(appId));
  if (!app) return clear(root, h('div.empty', 'Aplicación no encontrada'));
  // subapartado (p. ej. Ingresos de Fichas): también los datos del registro principal, como {{padre__nombre}}
  const parentApp = app.parent_app_id ? apps.find((a) => a.id === app.parent_app_id) : null;
  const pfields = parentApp ? parentApp.fields.filter((f) => f.active && !['image', 'file', 'signature', 'password'].includes(f.type))
    .map((f) => ({ ...f, key: `padre__${f.key}`, label: `${parentApp.name}: ${f.label}`, _pkey: f.key })) : [];
  const fields = [...app.fields.filter((f) => f.active), ...pfields];
  const fieldsByKey = Object.fromEntries(fields.map((f) => [f.key, f]));
  const children = apps.filter((a) => a.parent_app_id === app.id).map((c) => ({ key: c.key, name: c.name, fields: c.fields.filter((f) => f.active) }));
  let tpl = tplId && tplId !== 'nueva' ? await api(`/admin/templates/${tplId}`) : { id: null, name: `Parte de ${app.name.toLowerCase()}`, is_default: false, config: starter(app, fields) };
  let cfg = tpl.config;
  // registro de ejemplo para la vista previa
  let meta = null, samples = [], sample = null;
  try {
    meta = await api(`/apps/${app.key}`);
    samples = (await api(`/apps/${app.key}/records?size=30`)).rows || [];
  } catch { /* sin permiso para ver registros: vista sin datos */ }
  const company = (state.me.companies || []).find((c) => c.id === state.companyId) || {};
  const childData = {};
  let sampleParent = null;
  async function loadSample(id) {
    sample = samples.find((r) => r.id === Number(id)) || null;
    sampleParent = null;
    if (sample && parentApp && sample.parent_id) { try { sampleParent = await api(`/apps/${parentApp.key}/records/${sample.parent_id}`); } catch { /* sin acceso */ } }
    for (const c of children) {
      childData[c.key] = { fields: c.fields, users: meta && meta.users, rows: [] };
      if (sample) { try { childData[c.key].rows = (await api(`/apps/${c.key}/records?parent=${sample.id}&size=50`)).rows || []; } catch { /* nada */ } }
    }
  }
  const ctx = () => ({ rec: sample, appKey: app.key, appName: app.name, fieldsByKey, company, children: childData, users: meta && meta.users, design: true,
    text: (k) => (fieldsByKey[k] && fieldsByKey[k]._pkey ? (sampleParent ? fmtField(fieldsByKey[k], sampleParent.data[fieldsByKey[k]._pkey], {}) : '')
      : fieldsByKey[k] && sample ? fmtField(fieldsByKey[k], sample.data[k], { users: meta && meta.users }) : '') });

  // ----- estado: selección, deshacer, cambios -----
  let sel = null; // id del elemento seleccionado
  const undo = [], redo = [];
  let dirty = false;
  const snap = () => JSON.stringify({ cfg, name: tpl.name, is_default: tpl.is_default });
  let last = snap();
  const commit = () => { const s = snap(); if (s === last) return; undo.push(last); if (undo.length > 100) undo.shift(); redo.length = 0; last = s; setDirty(); };
  const restore = (s) => { const o = JSON.parse(s); cfg = o.cfg; tpl.name = o.name; tpl.is_default = o.is_default; last = s; if (sel && !cfg.elements.some((e) => e.id === sel)) sel = null; nameIn.value = tpl.name; setDirty(); draw(); };
  const setDirty = () => { dirty = true; saveBtn.disabled = false; status.textContent = 'Cambios sin guardar'; };
  const onLeave = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', onLeave);
  const offAll = () => { window.removeEventListener('beforeunload', onLeave); window.removeEventListener('hashchange', offAll); document.removeEventListener('keydown', onKey); };
  window.addEventListener('hashchange', offAll);

  // ----- cabecera -----
  const nameIn = h('input', { value: tpl.name, 'aria-label': 'Nombre de la plantilla', style: { maxWidth: '320px' }, oninput: () => { tpl.name = nameIn.value; setDirty(); }, onchange: commit });
  const status = h('span.muted.small', { role: 'status' }, tpl.id ? '' : 'Plantilla nueva (sin guardar)');
  const saveBtn = h('button.btn.primary', { disabled: !!tpl.id, onclick: save }, '💾 Guardar');
  async function save() {
    saveBtn.disabled = true;
    try {
      const body = { name: tpl.name, config: cfg, is_default: tpl.is_default };
      const r = tpl.id ? await api(`/admin/templates/${tpl.id}`, { method: 'PUT', body }) : await api(`/admin/apps/${app.id}/templates`, { method: 'POST', body });
      const wasNew = !tpl.id;
      tpl = r; cfg = r.config; last = snap(); dirty = false; status.textContent = 'Guardada'; toast('Plantilla guardada', 'ok');
      if (wasNew) history.replaceState(null, '', `#/admin/plantilla/${app.id}/${r.id}`);
      draw();
    } catch (e) { toastErr(e); saveBtn.disabled = false; }
  }
  const zoomSel = h('select', { 'aria-label': 'Zoom', onchange: () => draw() }, [['fit', 'Ajustar'], ['0.75', '75 %'], ['1', '100 %'], ['1.5', '150 %'], ['2', '200 %']].map(([v, l]) => h('option', { value: v }, l)));
  const sampleSel = h('select', { 'aria-label': 'Registro de ejemplo', onchange: async () => { await loadSample(sampleSel.value); draw(); } },
    h('option', { value: '' }, samples.length ? 'Vista previa sin datos' : 'No hay registros de ejemplo'), samples.map((r) => h('option', { value: r.id }, `Nº ${r.number} · ${String(r.data[app.title_field] || '').slice(0, 40)}`)));
  if (samples[0]) { sampleSel.value = String(samples[0].id); await loadSample(samples[0].id); } else await loadSample(null);

  // ----- paleta -----
  const palette = h('div.tpl-palette', h('div.muted.small.tpl-h', 'Añadir'),
    Object.keys(NEW).filter((t) => t !== 'table' || children.length).filter((t) => t !== 'image' || fields.some((f) => f.type === 'image'))
      .filter((t) => t !== 'signature' || fields.some((f) => f.type === 'signature')).filter((t) => t !== 'qr' || fields.some((f) => f.type === 'qr'))
      .map((t) => h('button.btn.sm.tpl-add', { onclick: () => add(t) }, h('span', { 'aria-hidden': 'true' }, TYPE_ICON[t]), ' ', TYPE_LABEL[t])),
    h('div.muted.small.tpl-h', { style: { marginTop: '12px' } }, 'Datos para los textos'),
    h('p.muted.small', 'Escribe {{clave}} en un texto (clic para copiar):'),
    h('div.tpl-keys', [...Object.entries(META), ...Object.entries(EXTRA), ...fields.filter((f) => !['image', 'file', 'signature', 'password'].includes(f.type)).map((f) => [f.key, f.label])]
      .map(([k, l]) => h('button.tpl-key', { type: 'button', title: `{{${k}}}`, onclick: () => insertKey(k) }, l))));
  function insertKey(k) {
    const e = cfg.elements.find((x) => x.id === sel);
    if (e && e.type === 'text') { e.text = `${e.text || ''}{{${k}}}`; commit(); draw(); return; }
    navigator.clipboard && navigator.clipboard.writeText(`{{${k}}}`).then(() => toast(`Copiado {{${k}}}`, 'ok')).catch(() => {});
  }
  function add(type) {
    const [W] = pageSize(cfg.page);
    const e = { id: uid(), type, x: 15, y: 15, ...NEW[type] };
    if (type === 'field') e.field = fields[0] ? fields[0].key : '_number';
    if (type === 'image') e.field = fields.find((f) => f.type === 'image').key;
    if (type === 'signature') e.field = fields.find((f) => f.type === 'signature').key;
    if (type === 'qr') e.field = fields.find((f) => f.type === 'qr').key;
    if (type === 'stamp') { e.src = ''; e.x = 120; e.y = 220; }
    if (type === 'table') { e.child = children[0].key; e.columns = children[0].fields.slice(0, 4).map((f) => f.key); e.w = Math.min(e.w, W - 30); }
    cfg.elements.push(e); sel = e.id; commit(); draw();
    if (type === 'stamp') { const pick = props.querySelector('.stamp-pick'); if (pick) pick.click(); }
  }

  // ----- hoja -----
  const pageWrap = h('div.tpl-stage');
  const props = h('div.tpl-props');
  const css = h('style', PAGE_CSS);
  clear(root, css,
    h('div.page-head.tpl-head',
      h('a.btn.ghost', { href: '#/admin/apps', title: 'Volver a Apps y campos' }, '←'),
      h('div', { style: { flex: 1, minWidth: 0 } }, h('h1', `🖨 Plantilla de impresión · ${app.name}`), h('div.row', { style: { gap: '8px' } }, nameIn, status))),
    h('div.row.tpl-bar',
      h('button.btn.sm', { title: 'Deshacer (Ctrl+Z)', onclick: () => { if (undo.length) { redo.push(last); restore(undo.pop()); } } }, '↶'),
      h('button.btn.sm', { title: 'Rehacer (Ctrl+Y)', onclick: () => { if (redo.length) { undo.push(last); restore(redo.pop()); } } }, '↷'),
      h('label.small', 'Zoom ', zoomSel), h('label.small', 'Ejemplo ', sampleSel), h('div.spacer'),
      h('button.btn', { onclick: () => preview(false) }, '🖨 Probar impresión'),
      h('button.btn', { onclick: () => preview(true) }, '⬇ Probar PDF'),
      saveBtn),
    h('div.tpl-layout', palette, pageWrap, props));

  async function preview(pdf) {
    try {
      const c = ctx(); c.design = false;
      await outputTemplate({ ...tpl, config: cfg }, [c], { pdf, filename: `${tpl.name || 'plantilla'}.pdf` });
    } catch (e) { toastErr(e); }
  }

  let scale = 1;
  function draw() {
    const [W, H] = pageSize(cfg.page);
    const avail = Math.max(240, pageWrap.clientWidth - 32);
    const mmPx = 96 / 25.4;
    scale = zoomSel.value === 'fit' ? Math.min(1.6, avail / (W * mmPx)) : Number(zoomSel.value);
    const page = h('div.tpl-page.tpl-edit', { style: { width: `${W}mm`, height: `${H}mm`, fontFamily: FONTS[cfg.font] || FONTS.sans, transform: `scale(${scale})`, transformOrigin: '0 0' } });
    page.innerHTML = cfg.elements.map((e) => elementHtml(e, ctx())).join('');
    for (const el of page.querySelectorAll('.te')) {
      const e = cfg.elements.find((x) => x.id === el.dataset.id);
      el.tabIndex = 0;
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label', `${TYPE_LABEL[e.type]}${e.field ? ': ' + ((fieldsByKey[e.field] || {}).label || META[e.field] || e.field) : ''}`);
      if (e.type === 'line') Object.assign(el.style, e.w >= e.h ? { height: '2mm', marginTop: '-1mm', borderTopWidth: `${e.border}mm` } : { width: '2mm', marginLeft: '-1mm' });
      if (e.id === sel) { el.classList.add('sel'); el.append(h('span.tpl-handle', { 'aria-hidden': 'true' })); }
      el.addEventListener('pointerdown', (ev) => startDrag(ev, e, ev.target.classList.contains('tpl-handle') ? 'resize' : 'move'));
      el.addEventListener('focus', () => { if (sel !== e.id) { sel = e.id; drawProps(); markSel(page); } });
    }
    page.addEventListener('pointerdown', (ev) => { if (ev.target === page) { sel = null; drawProps(); markSel(page); } });
    const holder = h('div.tpl-holder', { style: { width: `${W * mmPx * scale}px`, height: `${H * mmPx * scale}px` } }, page);
    clear(pageWrap, holder);
    drawProps();
  }
  function markSel(page) {
    for (const el of page.querySelectorAll('.te')) {
      const on = el.dataset.id === sel;
      el.classList.toggle('sel', on);
      const hd = el.querySelector('.tpl-handle');
      if (on && !hd) el.append(h('span.tpl-handle', { 'aria-hidden': 'true' })); else if (!on && hd) hd.remove();
    }
  }
  // arrastrar para mover o, desde la esquina, para cambiar el tamaño (con imán a 1 mm; Alt sin imán)
  function startDrag(ev, e, mode) {
    ev.preventDefault(); ev.stopPropagation();
    if (sel !== e.id) { sel = e.id; draw(); return startDragAfterDraw(ev, e, mode); }
    startDragAfterDraw(ev, e, mode);
  }
  function startDragAfterDraw(ev, e, mode) {
    const mm = 25.4 / 96 / scale;
    const sx = ev.clientX, sy = ev.clientY, ox = e.x, oy = e.y, ow = e.w, oh = e.h;
    const el = pageWrap.querySelector(`.te[data-id="${CSS.escape(e.id)}"]`);
    const snapV = (v, alt) => (alt ? Math.round(v * 10) / 10 : Math.round(v));
    let moved = false;
    const mv = (m) => {
      const dx = (m.clientX - sx) * mm, dy = (m.clientY - sy) * mm;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 0.5) return;
      moved = true;
      if (mode === 'move') { e.x = snapV(ox + dx, m.altKey); e.y = snapV(oy + dy, m.altKey); }
      else { e.w = Math.max(e.type === 'line' ? 0.3 : 3, snapV(ow + dx, m.altKey)); e.h = Math.max(e.type === 'line' ? 0.3 : 3, snapV(oh + dy, m.altKey)); }
      if (el) { el.style.left = `${e.x}mm`; el.style.top = `${e.y}mm`; if (e.type !== 'line' || mode === 'resize') { el.style.width = `${e.type === 'line' && e.w < e.h ? 2 : e.w}mm`; if (e.type !== 'line') el.style.height = `${e.h}mm`; } }
      posInfo();
    };
    const up = () => { document.removeEventListener('pointermove', mv); document.removeEventListener('pointerup', up); if (moved) { commit(); draw(); } };
    document.addEventListener('pointermove', mv); document.addEventListener('pointerup', up);
  }
  let posInfo = () => {};

  // ----- propiedades -----
  function drawProps() {
    const e = cfg.elements.find((x) => x.id === sel);
    const fld = (label, input) => h('div.field', h('label', label), input);
    const numIn = (obj, k, { step = 1, min = -10, max = 1000, after } = {}) => h('input', { type: 'number', step, min, max, value: obj[k] ?? '',
      onchange: (ev) => { obj[k] = Number(ev.target.value); after && after(); commit(); draw(); } });
    const chk = (obj, k, label) => h('label.check', h('input', { type: 'checkbox', checked: !!obj[k], onchange: (ev) => { obj[k] = ev.target.checked; commit(); draw(); } }), label);
    const selIn = (obj, k, opts) => h('select', { onchange: (ev) => { obj[k] = ev.target.value; commit(); draw(); } }, opts.map(([v, l]) => h('option', { value: v, selected: String(obj[k] ?? '') === String(v) }, l)));
    const colorIn = (obj, k, def, allowNone) => h('div.row', { style: { gap: '6px', flexWrap: 'nowrap' } },
      h('input', { type: 'color', value: obj[k] || def, style: { width: '46px', padding: '2px' }, onchange: (ev) => { obj[k] = ev.target.value; commit(); draw(); } }),
      allowNone && obj[k] ? h('button.btn.sm.ghost', { onclick: () => { obj[k] = null; commit(); draw(); } }, 'Sin color') : null);
    if (!e) {
      const pg = cfg.page;
      clear(props, h('div.tpl-h.muted.small', 'Hoja'),
        fld('Tamaño', selIn(pg, 'size', Object.entries(SIZE_LABEL))),
        pg.size === 'custom' ? h('div.two-col', fld('Ancho (mm)', numIn(pg, 'w', { min: 20 })), fld('Alto (mm)', numIn(pg, 'h', { min: 15 }))) : null,
        fld('Orientación', selIn(pg, 'orientation', [['portrait', 'Vertical'], ['landscape', 'Horizontal']])),
        fld('Letra', selIn(cfg, 'font', [['sans', 'Sin remates (Helvetica/Arial)'], ['serif', 'Con remates (Georgia/Times)'], ['mono', 'De máquina (Courier)']])),
        h('label.check', h('input', { type: 'checkbox', checked: !!tpl.is_default, onchange: (ev) => { tpl.is_default = ev.target.checked; commit(); } }),
          h('span', 'Usar al imprimir y en el PDF de la ficha', h('span.muted.small', ' — en lugar del parte estándar'))),
        h('p.muted.small', 'Haz clic en un elemento para cambiarlo. Arrástralo para moverlo; desde la esquina, para cambiar su tamaño (con Alt, sin imán). Con el teclado: flechas para mover (Mayús: 5 mm), Supr para quitar, Ctrl+D para duplicar.'),
        h('p.muted.small', `${cfg.elements.length} elemento(s).`));
      posInfo = () => {};
      return;
    }
    const pos = h('div.tpl-pos', fld('X (mm)', numIn(e, 'x')), fld('Y (mm)', numIn(e, 'y')), fld('Ancho', numIn(e, 'w', { min: 0.2, step: 0.5 })), fld('Alto', numIn(e, 'h', { min: 0.2, step: 0.5 })));
    posInfo = () => { const ins = pos.querySelectorAll('input'); [e.x, e.y, e.w, e.h].forEach((v, i) => { ins[i].value = v; }); };
    const fieldOpts = [...Object.entries(META), ...fields.filter((f) => !['image', 'signature', 'password'].includes(f.type)).map((f) => [f.key, f.label])];
    const textProps = ['text', 'field', 'table'].includes(e.type) ? [
      h('div.two-col', fld('Tamaño (pt)', numIn(e, 'size', { min: 5, max: 72 })), fld('Color', colorIn(e, 'color', '#111111'))),
      h('div.row', { style: { gap: '10px' } }, chk(e, 'bold', 'Negrita'), chk(e, 'italic', 'Cursiva')),
      h('div.two-col', fld('Alineación', selIn(e, 'align', [['left', 'Izquierda'], ['center', 'Centro'], ['right', 'Derecha']])),
        e.type !== 'table' ? fld('Vertical', selIn(e, 'valign', [['top', 'Arriba'], ['middle', 'En medio'], ['bottom', 'Abajo']])) : null),
    ] : [];
    const boxProps = e.type !== 'line' ? [
      h('div.two-col', fld('Borde (mm)', numIn(e, 'border', { min: 0, max: 3, step: 0.1 })), fld('Color del borde', colorIn(e, 'border_color', '#333333'))),
      h('div.two-col', fld('Fondo', colorIn(e, 'bg', '#f1f5f9', true)), fld('Esquinas (mm)', numIn(e, 'radius', { min: 0, max: 20, step: 0.5 }))),
    ] : [h('div.two-col', fld('Grosor (mm)', numIn(e, 'border', { min: 0.1, max: 3, step: 0.1 })), fld('Color', colorIn(e, 'border_color', '#333333')))];
    const specific = [];
    if (e.type === 'text') {
      const ta = h('textarea', { rows: 4, value: e.text || '', oninput: (ev) => { e.text = ev.target.value; const el = pageWrap.querySelector(`.te[data-id="${CSS.escape(e.id)}"] .tx`); if (el) el.innerHTML = fill(e.text, ctx()); }, onchange: () => { commit(); } });
      ta.value = e.text || '';
      specific.push(fld('Texto ({{clave}} para los datos)', ta));
    }
    if (e.type === 'field') {
      specific.push(fld('Campo', selIn(e, 'field', fieldOpts)), chk(e, 'label', 'Mostrar la etiqueta'),
        e.label ? fld('Etiqueta (vacía: la del campo)', h('input', { value: e.label_text || '', onchange: (ev) => { e.label_text = ev.target.value; commit(); draw(); } })) : null);
    }
    if (e.type === 'image') specific.push(fld('Campo de imagen', selIn(e, 'field', fields.filter((f) => f.type === 'image').map((f) => [f.key, f.label]))), fld('Nº de imagen (1 = la primera)', h('input', { type: 'number', min: 1, max: 50, value: (e.index || 0) + 1, onchange: (ev) => { e.index = Math.max(0, Number(ev.target.value) - 1); commit(); draw(); } })));
    if (e.type === 'signature') specific.push(fld('Campo de firma', selIn(e, 'field', fields.filter((f) => f.type === 'signature').map((f) => [f.key, f.label]))));
    if (e.type === 'stamp') {
      const clearBg = h('input', { type: 'checkbox', checked: true });
      const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: async () => {
        const f = file.files[0]; file.value = '';
        if (!f) return;
        try {
          const im = await prepareStamp(f, clearBg.checked);
          e.src = im.src; e.name = f.name.slice(0, 80);
          // encaja en el hueco que había, con la proporción de la imagen y centrada en él
          const r = Math.min(e.w / im.w, e.h / im.h), nw = Math.round(im.w * r * 10) / 10, nh = Math.round(im.h * r * 10) / 10;
          e.x = Math.round((e.x + (e.w - nw) / 2) * 10) / 10; e.y = Math.round((e.y + (e.h - nh) / 2) * 10) / 10; e.w = nw; e.h = nh;
          commit(); draw();
        } catch (err) { toastErr(err); }
      } });
      specific.push(h('div.field', h('label', 'Imagen fija (sello, firma escaneada…)'),
        e.src ? h('div.stamp-prev', h('img', { src: e.src, alt: '' }), h('span.muted.small', e.name || 'imagen')) : h('p.muted.small', 'Todavía no hay imagen.'),
        h('div.row', { style: { gap: '6px', flexWrap: 'wrap' } }, h('button.btn.sm.stamp-pick', { type: 'button', onclick: () => file.click() }, e.src ? '🖼 Cambiar imagen…' : '🖼 Elegir imagen…'), file),
        h('label.check', clearBg, 'Quitar el fondo blanco (para escaneos y fotos del papel)'),
        h('p.muted.small', 'Se guarda dentro de la plantilla: sale igual en todos los PDF. Mejor un PNG con fondo transparente.')));
    }
    if (e.type === 'qr') specific.push(fld('Campo QR', selIn(e, 'field', fields.filter((f) => f.type === 'qr').map((f) => [f.key, f.label]))));
    if (e.type === 'table') {
      const ch = children.find((c) => c.key === e.child) || children[0];
      specific.push(fld('Subapartado', h('select', { onchange: (ev) => { e.child = ev.target.value; const c = children.find((x) => x.key === e.child); e.columns = c.fields.slice(0, 4).map((f) => f.key); commit(); draw(); } },
        children.map((c) => h('option', { value: c.key, selected: c.key === e.child }, c.name)))),
      h('div.field', h('label', 'Columnas'), h('div.tpl-cols', [['_number', 'Nº'], ...ch.fields.map((f) => [f.key, f.label])].map(([k, l]) => h('label.check', h('input', { type: 'checkbox', checked: e.columns.includes(k),
        onchange: (ev) => { e.columns = ev.target.checked ? [...e.columns, k] : e.columns.filter((x) => x !== k); if (!e.columns.length) e.columns = [k]; commit(); draw(); } }), l)))),
      fld('Máximo de filas', numIn(e, 'max_rows', { min: 1, max: 200 })));
    }
    clear(props, h('div.row', h('div.tpl-h.muted.small', { style: { flex: 1 } }, `${TYPE_ICON[e.type]} ${TYPE_LABEL[e.type]}`),
      h('button.btn.sm.ghost', { title: 'Duplicar (Ctrl+D)', onclick: dup }, '⧉'),
      h('button.btn.sm.ghost', { title: 'Traer al frente', onclick: () => { cfg.elements = [...cfg.elements.filter((x) => x !== e), e]; commit(); draw(); } }, '⬆'),
      h('button.btn.sm.ghost', { title: 'Enviar al fondo', onclick: () => { cfg.elements = [e, ...cfg.elements.filter((x) => x !== e)]; commit(); draw(); } }, '⬇'),
      h('button.btn.sm.ghost', { title: 'Quitar (Supr)', 'aria-label': 'Quitar elemento', onclick: delSel }, '🗑️')),
    specific, pos, textProps, boxProps);
  }
  function dup() {
    const e = cfg.elements.find((x) => x.id === sel); if (!e) return;
    const c = { ...JSON.parse(JSON.stringify(e)), id: uid(), x: e.x + 4, y: e.y + 4 };
    cfg.elements.push(c); sel = c.id; commit(); draw();
  }
  function delSel() { cfg.elements = cfg.elements.filter((x) => x.id !== sel); sel = null; commit(); draw(); }
  function onKey(ev) {
    if (document.querySelector('.modal-bg')) return;
    const t = ev.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); if (!saveBtn.disabled) save(); return; }
    if (typing) return;
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') { ev.preventDefault(); if (undo.length) { redo.push(last); restore(undo.pop()); } return; }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'y') { ev.preventDefault(); if (redo.length) { undo.push(last); restore(redo.pop()); } return; }
    const e = cfg.elements.find((x) => x.id === sel);
    if (!e) return;
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'd') { ev.preventDefault(); dup(); return; }
    if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); delSel(); return; }
    const step = ev.shiftKey ? 5 : ev.altKey ? 0.1 : 1;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key];
    if (!d) return;
    ev.preventDefault();
    e.x = Math.round((e.x + d[0]) * 10) / 10; e.y = Math.round((e.y + d[1]) * 10) / 10;
    commit(); draw();
    const el = pageWrap.querySelector(`.te[data-id="${CSS.escape(e.id)}"]`); if (el) el.focus();
  }
  document.addEventListener('keydown', onKey);
  // clic fuera de la hoja: nada seleccionado (se ven las opciones de la hoja)
  pageWrap.addEventListener('pointerdown', (ev) => {
    if (ev.target === pageWrap || ev.target.classList.contains('tpl-holder')) { sel = null; drawProps(); const pg = pageWrap.querySelector('.tpl-page'); if (pg) markSel(pg); }
  });
  new ResizeObserver(() => { if (zoomSel.value === 'fit') draw(); }).observe(pageWrap);
  draw();
}

/** Lista de plantillas de una app en «Apps y campos». */
export function templatesBox(a) {
  const box = h('div');
  async function load() {
    let list = [];
    try { list = await api(`/admin/apps/${a.id}/templates`); } catch (e) { toastErr(e); }
    clear(box,
      h('div.row', { style: { marginTop: '10px' } }, h('h3', { style: { flex: 1 } }, 'Plantillas de impresión (PDF)'),
        h('a.btn.primary.sm', { href: `#/admin/plantilla/${a.id}/nueva` }, '＋ Nueva plantilla')),
      h('p.muted.small', 'Diseña cómo sale la ficha al imprimirla o en PDF: logotipo, textos, campos, firmas, QR y tablas de los subapartados, colocados donde quieras. También sirven para etiquetas (hoja a medida).'),
      list.length ? h('div.sort-list', list.map((t) => h('div.sort-item',
        h('span', '🖨'),
        h('div.grow', h('strong', t.name), t.is_default ? h('span.chip', { style: { marginLeft: '6px' } }, 'Se usa en la ficha') : null,
          h('div.muted.small', `${SIZE_LABEL[t.config.page.size] || t.config.page.size}${t.config.page.orientation === 'landscape' ? ', horizontal' : ''} · ${t.config.elements.length} elementos`)),
        h('a.btn.sm', { href: `#/admin/plantilla/${a.id}/${t.id}` }, 'Diseñar'),
        h('button.btn.sm.ghost', { title: 'Eliminar plantilla', 'aria-label': `Eliminar plantilla ${t.name}`, onclick: async () => {
          if (!(await confirmDlg(`¿Eliminar la plantilla «${t.name}»?`, { danger: true }))) return;
          try { await api(`/admin/templates/${t.id}`, { method: 'DELETE' }); load(); } catch (e) { toastErr(e); }
        } }, '🗑️'))))
        : h('p.muted', 'Todavía no hay plantillas: la ficha se imprime con el parte estándar.'));
  }
  load();
  return box;
}
