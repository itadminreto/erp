// Impresión: genera un documento en un iframe oculto con cabecera (logo y empresa) y lanza el diálogo de impresión.
import { state, fmtDateTime } from './core.js';

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `
  @page { size: A4 PORTRAIT; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  body { font: 11pt/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #111; margin: 0; }
  header { display: flex; align-items: center; gap: 14px; border-bottom: 2px solid #222; padding-bottom: 8px; margin-bottom: 14px; }
  header img { max-height: 48px; max-width: 160px; object-fit: contain; }
  header .t { flex: 1; }
  header h1 { font-size: 16pt; margin: 0; }
  header .sub { color: #555; font-size: 9.5pt; }
  header .meta { text-align: right; font-size: 8.5pt; color: #555; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #bbb; padding: 4px 6px; text-align: left; vertical-align: top; font-size: 9.5pt; }
  th { background: #eee; font-weight: 600; }
  tr { page-break-inside: avoid; }
  .ficha th { width: 32%; background: #f4f4f4; }
  .ficha td { white-space: pre-wrap; }
  .ficha th.sec { width: auto; background: #ddd; text-transform: uppercase; font-size: 8.5pt; letter-spacing: .05em; padding-top: 6px; }
  .firma { display: flex; gap: 30px; margin-top: 40px; }
  .firma div { flex: 1; border-top: 1px solid #333; padding-top: 4px; font-size: 9pt; color: #444; }
  .cal th { text-align: center; }
  .cal td { height: 23mm; width: 14.28%; font-size: 8pt; padding: 2px 3px; }
  .cal td.out { background: #f3f3f3; color: #999; }
  .cal .d { font-weight: 700; font-size: 9pt; }
  .cal .ev { margin-top: 2px; padding: 1px 3px; border-left: 3px solid #888; background: #f7f7f7; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .legend { margin-top: 8px; font-size: 8.5pt; display: flex; gap: 14px; flex-wrap: wrap; }
  .legend span::before { content: ""; display: inline-block; width: 10px; height: 10px; margin-right: 4px; background: var(--c); vertical-align: -1px; }
  .deleted td { color: #b00; text-decoration: line-through; }
  footer { margin-top: 12px; font-size: 8pt; color: #777; }

  /* ----- informes (listados configurables) ----- */
  .rgroup { margin-bottom: 14px; }
  .rgroup.pb { page-break-before: always; break-before: page; }
  .rg { font-size: 12pt; margin: 4px 0 6px; padding: 4px 8px; background: #eef0f5; border-left: 4px solid #4f46e5; }
  .rg span { font-size: 9pt; font-weight: 400; color: #555; margin-left: 6px; }
  table.rep th { font-size: 8.5pt; }
  table.rep td { font-size: 9pt; }
  table.rep td.num { font-weight: 700; white-space: nowrap; }
  table.rep th.blank { min-width: 22mm; background: #f7f7f7; }
  table.rep td.blank { height: 9mm; }
  .rcards { display: grid; gap: 6px; }
  .rcard { border: 1px solid #c9ced6; border-radius: 5px; padding: 5px 7px 7px; page-break-inside: avoid; }
  .rc-h { font-weight: 700; font-size: 10.5pt; margin-bottom: 4px; }
  .rep-empty { color: #666; font-style: italic; }
  table.rep .n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  table.rep tfoot td, table.rep tr.tot td { font-weight: 700; background: #eef0f5; border-top: 1.5px solid #4f46e5; }
  table.rep.sum { width: auto; min-width: 55%; }
  table.rep.sum td, table.rep.sum th { padding: 4px 10px; font-size: 10pt; }
  .rep-tot { margin: 6px 0 12px; font-size: 9.5pt; }
  .rep-notes { font-size: 8.5pt; color: #444; margin-top: 10px; white-space: pre-wrap; }

  /* ----- parte / ficha profesional ----- */
  .doc { color: #1f2937; }
  .doc-head { display: grid; grid-template-columns: 1fr auto; gap: 16px; align-items: stretch; padding-bottom: 10px; border-bottom: 3px solid var(--accent); }
  .doc-company { display: flex; gap: 12px; align-items: center; }
  .doc-company img { max-height: 56px; max-width: 170px; object-fit: contain; }
  .doc-company .nm { font-size: 13pt; font-weight: 700; }
  .doc-company .dt { font-size: 8.5pt; color: #555; line-height: 1.35; }
  .doc-id { border: 1.5px solid var(--accent); border-radius: 6px; min-width: 54mm; text-align: right; overflow: hidden; }
  .doc-id .ty { background: var(--accent); color: #fff; font-size: 8.5pt; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; padding: 4px 10px; }
  .doc-id .no { font-size: 20pt; font-weight: 800; padding: 2px 10px 0; font-variant-numeric: tabular-nums; }
  .doc-id .dd { font-size: 8.5pt; color: #555; padding: 0 10px 6px; }
  .doc-title { font-size: 14pt; font-weight: 700; margin: 12px 0 2px; }
  .doc-sub { font-size: 9pt; color: #555; margin-bottom: 8px; }
  .sec { margin-top: 10px; page-break-inside: avoid; }
  .sec-h { font-size: 8.5pt; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--accent); border-bottom: 1px solid var(--accent); padding-bottom: 2px; margin-bottom: 6px; }
  .grid { display: grid; grid-template-columns: repeat(12, 1fr); gap: 6px; }
  .box { border: 1px solid #c9ced6; border-radius: 4px; padding: 3px 7px 5px; min-height: 11mm; page-break-inside: avoid; }
  .box .l { font-size: 7pt; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: #6b7280; }
  .box .v { font-size: 10pt; white-space: pre-wrap; word-break: break-word; min-height: 12pt; }
  .box .v.nil { color: #c0c4cc; }
  .s2 { grid-column: span 2; } .s3 { grid-column: span 3; } .s4 { grid-column: span 4; } .s6 { grid-column: span 6; } .s8 { grid-column: span 8; } .s12 { grid-column: span 12; }
  .qr-in { display: flex; align-items: center; gap: 4mm; margin-top: 2px; }
  .qr-in img { width: 28mm; height: 28mm; image-rendering: pixelated; }
  .qr-t { font-size: 8.5pt; color: #374151; }
  .qr-c { font-size: 11pt; margin-top: 2mm; letter-spacing: .08em; }
  .pics { display: grid; grid-template-columns: repeat(auto-fill, minmax(38mm, 1fr)); gap: 4px; margin-top: 3px; }
  .pics img { width: 100%; max-height: 60mm; object-fit: contain; border: 1px solid #e5e7eb; border-radius: 3px; background: #fafafa; }
  .sigs { display: grid; grid-template-columns: repeat(auto-fit, minmax(55mm, 1fr)); gap: 10px; margin-top: 14px; page-break-inside: avoid; }
  .sig { border: 1px solid #c9ced6; border-radius: 4px; padding: 4px 8px 6px; }
  .sig .l { font-size: 7pt; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: #6b7280; }
  .sig .im { height: 26mm; display: flex; align-items: center; justify-content: center; border-bottom: 1px solid #9ca3af; margin: 2px 0 4px; }
  .sig .im img { max-height: 24mm; max-width: 100%; }
  .sig .d { font-size: 7.5pt; color: #6b7280; }
  .doc-foot { margin-top: 14px; padding-top: 5px; border-top: 1px solid #d1d5db; font-size: 7.5pt; color: #6b7280; display: flex; justify-content: space-between; gap: 10px; }
  .stamp { display: inline-block; border: 2px solid #b91c1c; color: #b91c1c; font-weight: 800; padding: 2px 8px; border-radius: 4px; transform: rotate(-4deg); margin-left: 8px; font-size: 9pt; }
`;

/** Imprime `bodyHtml` (HTML ya escapado) con cabecera corporativa. */
/** HTML completo del documento (cabecera corporativa opcional + cuerpo), el mismo para imprimir y para PDF. */
/** Contenido del documento: cabecera corporativa (salvo `bare`) + cuerpo. */
function docInner({ title, subtitle = '', bodyHtml, bare = false }) {
  const company = (state.me.companies || []).find((c) => c.id === state.companyId);
  const logo = company && company.has_logo ? `<img src="/api/companies/${company.id}/logo" alt="">` : '';
  return `${bare ? '' : `<header>${logo}<div class="t"><h1>${esc(title)}</h1><div class="sub">${esc(company ? company.name : '')}${subtitle ? ' · ' + esc(subtitle) : ''}</div></div>
    <div class="meta">${esc(fmtDateTime(new Date().toISOString()))}<br>${esc(state.me.name)}</div></header>`}
    ${bodyHtml}`;
}

/** HTML completo del documento, el mismo para imprimir y (con los estilos aislados) para PDF. */
export function docHtml(opts, { print = false } = {}) {
  // Al imprimir, la página no tiene margen arriba ni abajo: así el navegador no añade su cabecera y pie (fecha, título,
  // dirección de la aplicación, nº de página). El margen lo ponen una cabecera y un pie vacíos que se repiten en cada hoja.
  const css = CSS.replace('PORTRAIT', opts.landscape ? 'landscape' : 'portrait')
    + (print ? '\n@page { margin: 0 12mm; } table.pg { width: 100%; border-collapse: collapse; } table.pg > thead td, table.pg > tfoot td { height: 13mm; padding: 0; border: 0; } table.pg > tbody > tr > td { padding: 0; border: 0; font-size: inherit; vertical-align: top; }' : '');
  const inner = docInner(opts);
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${esc(opts.title)}</title>
    <style>${css}</style></head><body>${print ? `<table class="pg"><thead><tr><td></td></tr></thead><tfoot><tr><td></td></tr></tfoot><tbody><tr><td>${inner}</td></tr></tbody></table>` : inner}</body></html>`;
}

/**
 * Los mismos estilos de impresión, limitados a un contenedor `.erp-doc` para generar el PDF dentro de la
 * página sin que se mezclen con los estilos de la aplicación.
 */
const SCOPED_CSS = (() => {
  const out = [];
  for (const chunk of CSS.split('}')) {
    const i = chunk.indexOf('{');
    if (i < 0) continue;
    const sel = chunk.slice(0, i).trim(), decl = chunk.slice(i + 1);
    if (!sel || sel.startsWith('@') || sel.startsWith('/*')) continue;
    const scoped = sel.split(',').map((x) => {
      x = x.trim().replace(/^\/\*.*?\*\/\s*/s, '');
      return x === 'body' ? '.erp-doc' : x === '*' ? '.erp-doc, .erp-doc *' : `.erp-doc ${x}`;
    }).join(', ');
    out.push(`${scoped} {${decl}}`);
  }
  return out.join('\n') + '\n.erp-doc { background: #fff; color: #111; } .erp-doc img { max-width: 100%; }';
})();

/** Escribe el documento en un iframe oculto y espera a que carguen las imágenes (logo, fotos, firmas). */
function loadFrame(html) {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
    document.body.append(frame);
    const doc = frame.contentDocument;
    doc.open(); doc.write(html); doc.close();
    const imgs = [...doc.images];
    if (!imgs.length) return setTimeout(() => resolve(frame), 50);
    let pending = imgs.length;
    const done = () => { if (--pending === 0) resolve(frame); };
    imgs.forEach((i) => (i.complete ? done() : (i.onload = i.onerror = done)));
    setTimeout(() => { pending = -1; resolve(frame); }, 8000); // una imagen que no termina de cargar no lo deja esperando
  });
}

/**
 * En el móvil y la tableta, imprimir un marco oculto no funciona bien (se imprime la página entera o la pestaña se queda
 * colgada): allí el documento se abre en una pestaña nueva, con «Imprimir» y «Cerrar» (que no salen en el papel).
 */
const tabPrint = () => typeof matchMedia === 'function' && matchMedia('(max-width: 760px), (pointer: coarse)').matches;
const WAIT_HTML = '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Preparando…</title></head><body style="font:16px system-ui,sans-serif;padding:24px;color:#333">Preparando la impresión…</body></html>';
/**
 * Abre ya la pestaña de impresión (solo en el móvil o la tableta; si no, null). Hay que llamarla nada más pulsar,
 * antes de esperar a nada: si no, el navegador bloquea la ventana nueva. Se le pasa luego a printDoc como `win`.
 */
export function printWindow() {
  if (!tabPrint()) return null;
  const w = window.open('', '_blank');
  if (w) { w.document.open(); w.document.write(WAIT_HTML); w.document.close(); }
  return w;
}
const TAB_BAR = '<div class="erp-printbar" style="position:sticky;top:0;left:0;z-index:9;display:flex;gap:8px;justify-content:flex-start;padding:8px 12px;background:#f3f4f6;border-bottom:1px solid #ddd;font:15px system-ui,sans-serif">'
  + '<button type="button" id="erp-print" style="font:inherit;padding:8px 16px">🖨 Imprimir</button><button type="button" id="erp-close" style="font:inherit;padding:8px 16px">Cerrar</button></div>'
  + '<style>@media print { .erp-printbar { display: none !important; } }</style>';
async function printIn(win, html) {
  const d = win.document;
  d.open(); d.write(html.replace(/<body([^>]*)>/, `<body$1>${TAB_BAR}`)); d.close();
  // la pestaña hereda la política de seguridad: los botones se conectan desde aquí, no con código dentro
  const pr = d.getElementById('erp-print'), cl = d.getElementById('erp-close');
  if (pr) pr.addEventListener('click', () => win.print());
  if (cl) cl.addEventListener('click', () => win.close());
  await Promise.all([...d.images].map((i) => (i.complete ? null : new Promise((ok) => { i.onload = i.onerror = ok; setTimeout(ok, 8000); }))));
  win.focus();
  setTimeout(() => { try { win.print(); } catch { /* se imprime con el botón */ } }, 300);
}
async function printHtml(html, win) {
  if (win === undefined && tabPrint()) win = window.open('', '_blank');
  if (win && !win.closed) return printIn(win, html);
  const frame = await loadFrame(html);
  frame.contentWindow.focus();
  frame.contentWindow.print();
  setTimeout(() => frame.remove(), 60e3);
}
/** Imprime el documento. `win`: la pestaña ya abierta con printWindow() (móvil y tableta). */
export async function printDoc(opts, win) {
  return printHtml(docHtml(opts, { print: true }), win);
}

let pdfLib = null;
const loadPdfLib = () => pdfLib || (pdfLib = new Promise((ok, ko) => {
  const sc = document.createElement('script');
  sc.src = '/vendor/html2pdf.bundle.min.js';
  sc.onload = () => ok(window.html2pdf); sc.onerror = () => { pdfLib = null; ko(new Error('No se pudo cargar el generador de PDF')); };
  document.head.append(sc);
}));

/**
 * Genera el PDF (A4) del mismo documento que se imprime (mismos estilos, aislados en `.erp-doc`). Devuelve un Blob.
 */
export async function docPdf(opts) {
  const html2pdf = await loadPdfLib();
  const el = document.createElement('div');
  el.className = 'erp-doc';
  el.innerHTML = `<style>${SCOPED_CSS}</style>${docInner(opts)}`;
  // espera a que carguen logo, fotos y firmas
  await Promise.all([...el.querySelectorAll('img')].map((i) => (i.complete ? null : new Promise((ok) => { i.onload = i.onerror = ok; }))));
  {
    return await html2pdf().set({
      margin: [14, 12, 14, 12],
      image: { type: 'jpeg', quality: 0.95 },
      html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff' },
      jsPDF: { unit: 'mm', format: 'a4', orientation: opts.landscape ? 'landscape' : 'portrait' },
      pagebreak: { mode: ['css', 'legacy'], avoid: ['.box', '.sig', '.sec-h', 'tr'] },
    }).from(el).outputPdf('blob');
  }
}

// ---------- hojas de plantilla (tamaño exacto, sin márgenes: los pone la plantilla) ----------
function pagesDoc({ title, pages, w, h, css }) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    @page { size: ${w}mm ${h}mm; margin: 0; }
    html, body { margin: 0; padding: 0; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    ${css}
    .tpl-page { break-after: page; page-break-after: always; }
    .tpl-page:last-child { break-after: auto; page-break-after: auto; }
  </style></head><body>${pages.join('')}</body></html>`;
}
/** Imprime una o varias hojas de plantilla. */
export async function printPages(opts, win) {
  return printHtml(pagesDoc(opts), win);
}
/** PDF de las hojas de plantilla: cada hoja, una página del tamaño exacto. Devuelve un Blob. */
export async function pagesPdf({ pages, w, h, css }) {
  const html2pdf = await loadPdfLib();
  const holder = document.createElement('div');
  Object.assign(holder.style, { position: 'fixed', left: '-10000px', top: '0' });
  document.body.append(holder);
  try {
    const els = pages.map((p) => {
      const el = document.createElement('div');
      el.innerHTML = `<style>${css}</style>${p}`;
      // un pelo menos de alto que la hoja: así el redondeo nunca crea una página en blanco
      const pg = el.querySelector('.tpl-page'); if (pg) pg.style.height = `${h - 0.4}mm`;
      holder.append(el);
      return el;
    });
    await Promise.all([...holder.querySelectorAll('img')].map((i) => (i.complete ? null : new Promise((ok) => { i.onload = i.onerror = ok; }))));
    const opt = { margin: 0, image: { type: 'jpeg', quality: 0.95 }, html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff' },
      jsPDF: { unit: 'mm', format: [w, h], orientation: w > h ? 'landscape' : 'portrait' } };
    let worker = html2pdf().set(opt).from(els[0]).toPdf();
    for (const el of els.slice(1)) worker = worker.get('pdf').then((pdf) => { pdf.addPage([w, h], w > h ? 'landscape' : 'portrait'); }).from(el).toContainer().toCanvas().toPdf();
    return await worker.outputPdf('blob');
  } finally { holder.remove(); }
}

/** Blob → base64 (sin el prefijo data:). */
export const blobToBase64 = (blob) => new Promise((ok, ko) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => ko(r.error);
  r.readAsDataURL(blob);
});
