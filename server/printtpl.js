'use strict';
// Plantillas de impresión (PDF) diseñadas por el administrador para cada aplicación: una hoja (A4, A5, carta o
// a medida, p. ej. etiquetas) con elementos colocados en milímetros: textos con {{campos}}, campos con su
// etiqueta, logotipo, imágenes, firmas, QR, líneas, recuadros, la tabla de un subapartado y una imagen fija
// (`stamp`: el sello o la firma escaneados, guardados dentro de la plantilla).
// Aquí solo se valida y se limpia la configuración; el dibujo lo hace el navegador (public/js/tpl.js).
const httpError = (status, msg) => Object.assign(new Error(msg), { status });

const SIZES = { A4: [210, 297], A5: [148, 210], A6: [105, 148], letter: [216, 279] };
const TYPES = ['text', 'field', 'logo', 'image', 'signature', 'qr', 'line', 'rect', 'table', 'stamp'];
const STAMP_MAX = 900 * 1024; // caracteres del data: URI de cada imagen fija (~650 KB de imagen)
const STAMP_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const num = (v, min, max, def) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n * 10) / 10)) : def; };
const color = (v, def) => (/^#[0-9a-fA-F]{6}$/.test(String(v || '')) ? String(v).toLowerCase() : def);
const str = (v, max) => String(v ?? '').slice(0, max);

/** Tamaño de la hoja en mm, ya girada. */
function pageSize(page) {
  let [w, h] = page.size === 'custom' ? [page.w, page.h] : SIZES[page.size] || SIZES.A4;
  if (page.orientation === 'landscape') [w, h] = [h, w];
  return [w, h];
}

/**
 * Valida y normaliza la plantilla. `fields`: campos de la app; `children`: subapartados [{ key, fields }].
 */
function cleanTemplate(input, fields, children = []) {
  const c = input && typeof input === 'object' ? input : {};
  const p = c.page && typeof c.page === 'object' ? c.page : {};
  const page = {
    size: ['A4', 'A5', 'A6', 'letter', 'custom'].includes(p.size) ? p.size : 'A4',
    orientation: p.orientation === 'landscape' ? 'landscape' : 'portrait',
  };
  if (page.size === 'custom') { page.w = num(p.w, 20, 1000, 100); page.h = num(p.h, 15, 1000, 50); }
  const [W, H] = pageSize(page);
  const keys = new Set(fields.map((f) => f.key));
  const META = ['_number', '_center', '_created_at', '_updated_at', '_created_by', '_company'];
  const elements = [];
  let stamps = 0;
  const list = Array.isArray(c.elements) ? c.elements : [];
  if (list.length > 300) throw httpError(400, 'Demasiados elementos en la plantilla (máximo 300)');
  for (const e of list) {
    if (!e || !TYPES.includes(e.type)) continue;
    const o = { id: str(e.id, 20).replace(/[^A-Za-z0-9_-]/g, '') || Math.random().toString(36).slice(2, 10), type: e.type,
      x: num(e.x, -10, W, 10), y: num(e.y, -10, H, 10), w: num(e.w, 0.2, W + 10, 40), h: num(e.h, 0.2, H + 10, 8) };
    if (['text', 'field', 'table'].includes(e.type)) {
      o.size = num(e.size, 5, 72, 10);
      o.bold = !!e.bold; o.italic = !!e.italic;
      o.align = ['left', 'center', 'right'].includes(e.align) ? e.align : 'left';
      o.valign = ['top', 'middle', 'bottom'].includes(e.valign) ? e.valign : 'top';
      o.color = color(e.color, '#111111');
    }
    if (['text', 'field', 'rect', 'logo', 'image', 'signature', 'qr', 'table', 'stamp'].includes(e.type)) {
      o.border = num(e.border, 0, 3, 0);
      o.border_color = color(e.border_color, '#333333');
      o.bg = e.bg ? color(e.bg, null) : null;
      o.radius = num(e.radius, 0, 20, 0);
    }
    if (e.type === 'line') { o.border = num(e.border, 0.1, 3, 0.3); o.border_color = color(e.border_color, '#333333'); }
    if (e.type === 'text') o.text = str(e.text, 4000);
    if (e.type === 'field' || e.type === 'image' || e.type === 'signature' || e.type === 'qr') {
      const k = str(e.field, 64);
      const f = fields.find((x) => x.key === k);
      const want = { image: ['image'], signature: ['signature'], qr: ['qr'] }[e.type];
      if (e.type === 'field' ? !(keys.has(k) || META.includes(k)) : !(f && want.includes(f.type))) {
        throw httpError(400, `Elemento «${e.type}»: elige un campo válido`);
      }
      o.field = k;
    }
    if (e.type === 'field') { o.label = e.label !== false; o.label_text = str(e.label_text, 100); }
    if (e.type === 'image') o.index = num(e.index, 0, 50, 0);
    if (e.type === 'stamp') {
      const src = String(e.src || '');
      if (src && (src.length > STAMP_MAX || !STAMP_RE.test(src))) throw httpError(400, 'Sello o firma: la imagen debe ser PNG, JPG o WebP y ocupar menos de 650 KB');
      if (src && ++stamps > 10) throw httpError(400, 'Como mucho 10 imágenes fijas por plantilla');
      o.src = src; o.name = str(e.name, 80);
    }
    if (e.type === 'table') {
      const ch = children.find((x) => x.key === e.child);
      if (!ch) throw httpError(400, 'Tabla: elige un subapartado');
      o.child = ch.key;
      const cols = (Array.isArray(e.columns) ? e.columns : []).map((x) => str(x, 64)).filter((k) => ch.fields.some((f) => f.key === k) || k === '_number');
      if (!cols.length) throw httpError(400, 'Tabla: elige al menos una columna');
      o.columns = cols.slice(0, 12);
      o.max_rows = num(e.max_rows, 1, 200, 30);
    }
    elements.push(o);
  }
  return { page, font: ['sans', 'serif', 'mono'].includes(c.font) ? c.font : 'sans', elements };
}

module.exports = { cleanTemplate, pageSize, SIZES, TYPES };
