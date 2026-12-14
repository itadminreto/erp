// Foto de un documento para leerlo (DNI, NIE, pasaporte…).
// Con HTTPS: cámara en directo con un marco donde encajar el documento (y se recorta a ese marco).
// Con HTTP (el navegador no deja usar la cámara en directo): se abre la cámara del móvil o se elige una imagen.
import { h, clear, modal, toast } from './core.js';

const SHAPES = {
  card: { label: 'Tarjeta (DNI, NIE/TIE)', ratio: 85.6 / 54, hint: 'Encaja el DNI o NIE dentro del marco: mejor la cara de atrás (la de «<<<»), que se comprueba sola' },
  passport: { label: 'Pasaporte', ratio: 125 / 88, hint: 'Encaja la página de la foto dentro del marco, con las dos líneas de abajo bien visibles' },
  health: { label: 'Tarjeta sanitaria', ratio: 85.6 / 54, hint: 'Encaja la tarjeta sanitaria por la cara del nombre y los números (con el código de barras, si lo tiene)', noband: true },
  vehicle: { label: 'Permiso o ficha técnica', ratio: 210 / 297, hint: 'Encaja el permiso de circulación o la ficha técnica entera, de frente y con luz', plain: true },
  itv: { label: 'Informe de la ITV', ratio: 210 / 297, hint: 'Encaja el informe de la inspección (la hoja con el resultado y la próxima fecha), entero y de frente', plain: true },
  policy: { label: 'Póliza de seguro', ratio: 210 / 297, hint: 'Encaja la póliza (la hoja de las condiciones particulares) o el recibo del seguro, entera y de frente', plain: true },
  fine: { label: 'Multa', ratio: 210 / 297, hint: 'Encaja la notificación de la multa entera (la hoja con la matrícula, el hecho y el importe), de frente y con luz', plain: true },
  invoice: { label: 'Factura', ratio: 210 / 297, hint: 'Encaja la factura entera, de frente y con luz (el código QR, si lo tiene, ayuda)', plain: true },
};

/** Reduce y pasa a JPEG (máx. 2000 px): menos que subir, y el lector no necesita más. */
async function toJpeg(source, crop = null) {
  const sw = source.videoWidth || source.naturalWidth || source.width, sh = source.videoHeight || source.naturalHeight || source.height;
  const r = crop || { x: 0, y: 0, w: sw, h: sh };
  const scale = Math.min(1, 2000 / Math.max(r.w, r.h));
  const c = document.createElement('canvas'); c.width = Math.round(r.w * scale); c.height = Math.round(r.h * scale);
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(source, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.9));
  return new File([blob], 'documento.jpg', { type: 'image/jpeg' });
}
async function fileToJpeg(file, pdf = false) {
  if (pdf && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name))) {
    if (file.size > 20 * 1024 * 1024) throw new Error('El PDF supera 20 MB');
    return new File([file], file.name || 'factura.pdf', { type: 'application/pdf' }); // el PDF tal cual (se lee su texto)
  }
  if (!/^image\//.test(file.type)) throw new Error(pdf ? 'Elige una foto o un PDF' : 'Elige una foto (JPG, PNG…)');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ko(new Error('No se puede abrir esa imagen')); i.src = url; });
    return await toJpeg(img);
  } finally { URL.revokeObjectURL(url); }
}

/**
 * Copia en PDF de lo escaneado: si ya es un PDF, tal cual; si es una foto (JPEG), una página A4 con la foto.
 * Las tarjetas (DNI, NIE, tarjeta sanitaria) y la página del pasaporte salen a un tamaño parecido al real, arriba;
 * los documentos enteros (factura, permiso, ficha técnica) ocupan la página. Sin librerías: la foto va tal cual (JPEG).
 */
export async function documentPdf(file, { small = false, title = '' } = {}) {
  if (file.type === 'application/pdf') return file;
  let jpeg = file;
  if (file.type !== 'image/jpeg') jpeg = await fileToJpeg(file);
  const bytes = new Uint8Array(await jpeg.arrayBuffer());
  const bmp = await createImageBitmap(jpeg);
  const iw = bmp.width, ih = bmp.height; if (bmp.close) bmp.close();
  const PW = 595.28, PH = 841.89, M = 42; // A4 en puntos, márgenes de 15 mm
  const maxW = small ? 340 : PW - 2 * M, maxH = small ? 300 : PH - 2 * M; // tarjeta: unos 12 cm de ancho como mucho
  const k = Math.min(maxW / iw, maxH / ih);
  const w = +(iw * k).toFixed(2), hh = +(ih * k).toFixed(2);
  const x = +((PW - w) / 2).toFixed(2), y = +(PH - M - hh).toFixed(2);
  const enc = new TextEncoder();
  const content = enc.encode(`q ${w} 0 0 ${hh} ${x} ${y} cm /Im0 Do Q\n`);
  // texto del PDF en UTF-16 (tildes y «ñ» en el título)
  const u16 = (t) => `<FEFF${[...String(t)].map((c) => { const n = c.codePointAt(0); return n > 0xffff ? '003F' : n.toString(16).toUpperCase().padStart(4, '0'); }).join('')}>`;
  const parts = []; const offs = []; let len = 0;
  const push = (b) => { const u = typeof b === 'string' ? enc.encode(b) : b; parts.push(u); len += u.length; };
  const obj = (n, head, stream) => {
    offs[n] = len;
    push(`${n} 0 obj\n${head}\n`);
    if (stream) { push('stream\n'); push(stream); push('\nendstream\n'); }
    push('endobj\n');
  };
  push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  obj(4, `<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>`, bytes);
  obj(5, `<< /Length ${content.length} >>`, content);
  obj(6, `<< /Title ${u16(title || 'Documento escaneado')} /Producer (ERP) /CreationDate (D:${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z) >>`);
  const xref = len;
  push(`xref\n0 7\n0000000000 65535 f \n${offs.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  push(`trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const name = (file.name || 'documento').replace(/\.[^.]+$/, '') + '.pdf';
  return new File(parts, name, { type: 'application/pdf' });
}

export const liveCameraPossible = () => !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

/**
 * Pide la foto del documento. Devuelve un File JPEG o null si se cancela.
 * opts: { title, shape: 'card' | 'passport' | 'health' | 'invoice', shapes?: [formas que se pueden elegir], pdf?: admite PDF }
 */
export function captureDocument(opts = {}) {
  return new Promise((resolve) => {
    let shape = opts.shape || 'card';
    let stream = null, done = false;
    const finish = (f) => { if (done) return; done = true; resolve(f); m.close(); };
    const fileIn = (capture) => h('input', { type: 'file', accept: capture || !opts.pdf ? 'image/*' : 'image/*,application/pdf,.pdf', ...(capture ? { capture: 'environment' } : {}), hidden: true,
      onchange: async (e) => { const f = e.target.files[0]; if (!f) return; try { finish(await fileToJpeg(f, !!opts.pdf)); } catch (err) { toast(err.message, 'error'); } } });
    const camIn = fileIn(true), picIn = fileIn(false);
    const isInv = shape === 'invoice';
    const isA4 = !!SHAPES[shape].plain; // documento entero (factura, permiso): admite PDF
    const privacy = h('p.muted.small.scan-privacy', isInv ? '🔒 Se lee en este servidor. Antes de rellenar nada verás lo leído; la factura solo se guarda si la adjuntas al gasto.'
      : '🔒 La foto solo se usa para leer los datos: no se guarda en el servidor salvo que, al revisar lo leído, elijas guardar una copia en PDF.');

    const video = h('video.scan-video', { autoplay: true, playsinline: true, muted: true });
    const frame = h('div.scan-frame');
    const hint = h('div.scan-hint');
    const stage = h('div.scan-stage', h('div.scan-view', video, h('div.scan-mask', frame), hint));
    // qué formas se pueden elegir: DNI ↔ pasaporte; la tarjeta sanitaria y la factura van solas
    const choices = opts.shapes || (['card', 'passport'].includes(shape) ? ['card', 'passport'] : [shape]);
    const seg = choices.length < 2 ? null : h('div.seg.scan-shape', { role: 'radiogroup', 'aria-label': 'Tipo de documento' }, Object.entries(SHAPES).filter(([k]) => choices.includes(k)).map(([k, s]) =>
      h('button', { type: 'button', role: 'radio', 'aria-checked': String(k === shape), class: k === shape ? 'on' : '', onclick: (e) => {
        shape = k; seg.querySelectorAll('button').forEach((b) => { const on = b === e.currentTarget; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }); layout();
      } }, s.label)));
    function layout() {
      const s = SHAPES[shape];
      frame.style.aspectRatio = String(s.ratio);
      frame.classList.toggle('plain', !!s.plain);
      frame.classList.toggle('noband', !!s.noband); // sin la banda «<<<» del DNI
      hint.textContent = s.hint;
    }
    const body = h('div.scan');
    const snap = h('button.btn.primary', { type: 'button', disabled: true, onclick: async () => {
      if (!video.videoWidth) return;
      if (SHAPES[shape].plain) { finish(await toJpeg(video)); return; } // factura: la imagen entera (el marco solo orienta)
      // el marco, de pantalla a píxeles del vídeo (con un poco de margen por si el documento asoma)
      const vr = video.getBoundingClientRect(), fr = frame.getBoundingClientRect();
      const k = video.videoWidth / vr.width; const pad = 0.06;
      const x = Math.max(0, (fr.left - vr.left - fr.width * pad) * k), y = Math.max(0, (fr.top - vr.top - fr.height * pad) * k);
      const w = Math.min(video.videoWidth - x, fr.width * (1 + 2 * pad) * k), hh = Math.min(video.videoHeight - y, fr.height * (1 + 2 * pad) * k);
      finish(await toJpeg(video, { x, y, w, h: hh }));
    } }, '📸 Capturar');

    function fallback(reason) {
      clear(body,
        h('div.scan-pick',
          h('div.scan-pick-icon', { invoice: '🧾', vehicle: '🚗', health: '💳', policy: '📄', itv: '🔧' }[shape] || '🪪'),
          isInv ? h('p', 'Haz una foto de la ', h('b', 'factura entera'), ' o sube el ', h('b', 'PDF'), ' que te ha enviado el proveedor.')
            : shape === 'vehicle' ? h('p', 'Haz una foto del ', h('b', 'permiso de circulación'), ' o de la ', h('b', 'ficha técnica'), ' (entera), o sube el ', h('b', 'PDF'), ' de la DGT.')
              : shape === 'itv' ? h('p', 'Haz una foto del ', h('b', 'informe de la ITV'), ' (la hoja con el resultado y la fecha de la próxima inspección), o sube el ', h('b', 'PDF'), '.')
              : shape === 'policy' ? h('p', 'Haz una foto de la ', h('b', 'póliza del seguro'), ' (las condiciones particulares) o del ', h('b', 'recibo'), ', o sube el ', h('b', 'PDF'), ' que envía la aseguradora.')
              : shape === 'health' ? h('p', 'Haz una foto de la ', h('b', 'tarjeta sanitaria'), ' por la cara del ', h('b', 'nombre y los números'), ' (vale también la tarjeta sanitaria europea).')
                : h('p', 'Haz una foto del ', h('b', 'DNI o NIE'), ' (mejor la cara de atrás, la de las líneas con «<<<», que se comprueba sola) o de la ', h('b', 'página de la foto del pasaporte'), '.'),
          h('p.muted.small', isA4 ? 'De frente, con luz y sin sombras. Con PDF es más fiable que con foto.' : 'Que se vea entero, con luz y sin reflejos, lo más recto posible.'),
          h('div.row.scan-pick-btns', h('button.btn.primary', { type: 'button', onclick: () => camIn.click() }, '📷 Hacer foto'), h('button.btn', { type: 'button', onclick: () => picIn.click() }, opts.pdf ? '📄 Elegir foto o PDF' : '🖼 Elegir imagen')),
          reason ? h('p.muted.small', reason) : null),
        privacy, camIn, picIn);
      snap.hidden = true;
    }

    const m = modal({
      title: opts.title || '📷 Leer documento', size: 'lg', content: body,
      footer: [h('div.spacer'), h('button.btn', { type: 'button', onclick: () => finish(null) }, 'Cancelar'), snap],
      onClose: () => { if (stream) stream.getTracks().forEach((t) => t.stop()); if (!done) { done = true; resolve(null); } },
    });

    if (!liveCameraPossible()) {
      fallback(location.protocol === 'http:' ? 'Con la conexión segura (HTTPS) se verá aquí la cámara en directo.' : '');
      return;
    }
    clear(body, seg, stage, h('div.row.scan-alt', privacy, h('button.btn.sm.ghost', { type: 'button', onclick: () => picIn.click() }, opts.pdf ? '📄 Subir foto o PDF' : '🖼 Subir una foto')), picIn);
    layout();
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then((s) => { if (done) { s.getTracks().forEach((t) => t.stop()); return; } stream = s; video.srcObject = s; video.onloadedmetadata = () => { snap.disabled = false; }; })
      .catch(() => fallback('No se ha podido abrir la cámara en directo (permiso denegado o sin cámara).'));
  });
}
