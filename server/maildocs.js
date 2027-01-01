'use strict';
// Documentos de proveedores que llegan por correo (acción «📄 Documentos de proveedores» de las reglas del buzón):
// cada adjunto se lee (texto del PDF o lector de documentos), se reconoce qué es (factura, albarán, presupuesto…),
// a qué empresa va dirigido (su CIF o su nombre en el documento) y de qué proveedor es (su CIF, o el correo del
// remitente). Se guarda en Proveedores › Documentos de esa empresa. Si el proveedor no está, según la regla, se da de
// alta solo o queda «por revisar» (tabla mail_docs) con un aviso: quien lo recibe lo da de alta, lo guarda en otro
// proveedor o lo descarta (pantalla #/documentos-correo). Todo se hace como el usuario: con sus permisos y su auditoría.
const { all, get, run } = require('./db');

const TIPOS = ['Factura', 'Factura rectificativa', 'Albarán', 'Presupuesto', 'Pedido', 'Contrato', 'Recibo', 'Otro'];
const MISSING = { ask: 'Preguntar: aviso para darlo de alta (o guardarlo en otro)', create: 'Darlo de alta solo con los datos del documento' };
const MAX_DOCS = 5;
const MAX_BYTES = 15 * 1024 * 1024;
const DOCS_KEY = 'proveedores_documentos';

const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const normNif = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^ES(?=[A-Z0-9]{9}$)/, '');
const FREE_MAIL = /@(gmail|googlemail|hotmail|outlook|live|msn|yahoo|ymail|icloud|me|aol|gmx|proton|protonmail|telefonica|movistar)\./i;
const isPdf = (a) => /pdf/i.test(a.mime || '') || /\.pdf$/i.test(a.name || '');
const isImage = (a) => /^image\/(jpeg|png|webp)/i.test(a.mime || '') || /\.(jpe?g|png|webp)$/i.test(a.name || '');
const mimeOf = (a) => (isPdf(a) ? 'application/pdf' : String(a.mime || 'application/octet-stream').split(';')[0].toLowerCase());

// ---------- qué es el documento ----------
const KINDS = [
  ['Factura rectificativa', /\b(factura\s+rectificativa|rectificativa|factura\s+de\s+abono|nota\s+de\s+abono|credit\s+note)\b/],
  ['Factura', /\b(factura|fra\.|invoice)\b/],
  ['Albarán', /\b(albaran|nota\s+de\s+entrega|delivery\s+note)\b/],
  ['Presupuesto', /\b(presupuesto|oferta\s+comercial|cotizacion|proforma|quotation)\b/],
  ['Pedido', /\b(pedido|orden\s+de\s+compra|hoja\s+de\s+pedido|purchase\s+order)\b/],
  ['Contrato', /\b(contrato|acuerdo\s+de\s+prestacion)\b/],
  ['Recibo', /\b(recibo|justificante\s+de\s+pago|comprobante\s+de\s+pago)\b/],
];
/**
 * Tipo del documento: 1) el título (un renglón de arriba que empieza por «Factura», «Albarán»…), 2) el nombre del
 * archivo, 3) lo que antes aparece en el texto, 4) el asunto del correo. Si no, «Otro».
 */
function classify({ lines = [], name = '', subject = '' } = {}) {
  const rows = lines.map((l) => fold(typeof l === 'string' ? l : l.t).trim()).filter(Boolean);
  const first = (s) => { for (const [k, re] of KINDS) if (re.test(s)) return k; return null; };
  for (const r of rows.slice(0, 25)) {
    const head = r.replace(/^[^a-z]+/, '').slice(0, 40);
    for (const [k, re] of KINDS) { const m = head.match(re); if (m && m.index === 0) return k; }
  }
  const byName = first(fold(name).replace(/[_\-.]+/g, ' '));
  if (byName) return byName;
  const text = rows.slice(0, 80).join('\n');
  let best = null;
  for (const [k, re] of KINDS) { const m = text.match(re); if (m && (best === null || m.index < best.i)) best = { k, i: m.index }; }
  if (best) return best.k;
  return first(fold(subject)) || 'Otro';
}

/** Número de un albarán, presupuesto, pedido… («ALBARÁN Nº A-555», «Presupuesto 77»): el de la factura lo lee factura.js. */
function docNumber(rows) {
  for (const r of rows.slice(0, 40)) {
    const m = r.match(/\b(?:albar[aá]n|presupuesto|pedido|contrato|recibo|proforma|factura|abono)\s*(?:n[ºo°.]*|num\.?|n[uú]mero|no\.?|#)?\s*[:#]?\s*([A-Z0-9][A-Z0-9\-/.]{0,24})/i);
    if (m && /\d/.test(m[1]) && !/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(m[1])) return m[1].replace(/[.\-/]+$/, '');
  }
  return '';
}

/**
 * Renglones del documento. Primero el texto del PDF (pdftotext: rápido, en un proceso aparte que no bloquea el servidor);
 * solo si no trae texto (PDF escaneado) o es una foto se pasa por el lector de documentos, que gasta mucha CPU.
 */
async function readDoc(buf, att) {
  if (isPdf(att)) {
    const text = await require('./pdftext').pdfToText(buf, { layout: true });
    const lines = text.split('\n').map((t) => t.replace(/\s+$/, '')).filter((t) => t.trim());
    if (lines.join('').replace(/\s/g, '').length >= 40) return { lines: lines.map((t) => ({ t })), qr: [] };
  }
  const ocr = require('./ocr');
  if (await ocr.availableNow().catch(() => false)) {
    try { const r = await ocr.readInvoice(buf); if (r.lines && r.lines.length) return { lines: r.lines, qr: r.qr || [] }; } catch { /* sin lectura */ }
  }
  return { lines: [], qr: [] };
}

// ---------- a qué empresa va ----------
/** La empresa a la que va dirigido: la del usuario cuyo CIF sale en el documento (o su nombre); si no, la del buzón. */
async function destCompany(box, rows) {
  const u = await get('SELECT * FROM users WHERE id = ?', box.user_id);
  const mine = await require('./auth').userCompanies(u);
  const text = rows.join('\n');
  const nifs = new Set(require('./factura').nifsIn(text).map(normNif));
  let c = mine.find((x) => x.cif && nifs.has(normNif(x.cif)));
  if (c) return { id: c.id, name: c.name, why: `por su CIF ${normNif(c.cif)}` };
  const ft = fold(text).replace(/\s+/g, ' ');
  const named = mine.filter((x) => fold(x.name).length >= 6 && ft.includes(fold(x.name).replace(/\s+/g, ' ')));
  if (named.length === 1) return { id: named[0].id, name: named[0].name, why: 'por su nombre' };
  c = mine.find((x) => x.id === box.company_id) || (await get('SELECT id, name FROM companies WHERE id = ?', box.company_id));
  return { id: c.id, name: c.name, why: 'la del buzón' };
}

// ---------- Proveedores y su apartado de documentos ----------
const fld = (key, label, type, width = 'md', extra = {}) => ({ key, label, type, width, show_in_list: 1, required: 0, unique_value: 0, height: 1, options: {}, ...extra });
const DOCS_APP = {
  key: DOCS_KEY, name: 'Documentos', icon: '📄', color: '#f59e0b', description: 'Facturas, albaranes, presupuestos… del proveedor (también los que llegan por correo)',
  title_field: 'titulo',
  fields: [
    fld('tipo', 'Tipo', 'select', 'sm', { options: { choices: TIPOS } }), fld('titulo', 'Título', 'text', 'lg', { required: 1 }),
    fld('fecha', 'Fecha', 'date', 'sm'), fld('numero', 'Número', 'text', 'sm'), fld('importe', 'Importe total (€)', 'decimal', 'sm'),
    fld('archivo', 'Archivo', 'file', 'full', { show_in_list: 0 }), fld('origen', 'Origen', 'text', 'lg', { show_in_list: 0 }),
  ],
  form_layout: { items: ['tipo', 'titulo', 'fecha', 'numero', 'importe', 'archivo', 'origen'] },
};
/** Proveedores (se crea si no está) y su apartado con archivos: el que ya tenga o «Documentos», que se crea. */
async function ensureDocsApp() {
  const P = require('./proveedores');
  await P.ensureProveedoresApp(await P.findGastosApp());
  const prov = await get("SELECT * FROM apps WHERE `key` = 'proveedores'");
  const { appFields } = require('./fields');
  const kids = await all('SELECT * FROM apps WHERE parent_app_id = ? AND active = 1 ORDER BY (`key` = ?) DESC, sort, id', prov.id, DOCS_KEY);
  for (const k of kids) if ((await appFields(k.id)).some((f) => f.type === 'file' && f.active !== 0)) return { prov, docs: k };
  await require('./structure').importStructure({ format: 'erp-app-structure', version: 1, app: { ...P.PROVEEDORES.app, children: [DOCS_APP] } });
  await require('./search').invalidateApp(prov.id).catch(() => {});
  return { prov, docs: await get('SELECT * FROM apps WHERE `key` = ?', DOCS_KEY), created: true };
}

async function callAs(userId, companyId, method, path, opts) {
  const r = await require('./internal').call(userId, companyId, method, `/api${path}`, opts);
  if (r.status >= 400) throw httpError(r.status, r.body.error || `Error ${r.status}`);
  return r.body;
}

/** El proveedor del documento en esa empresa (o en cualquiera si Proveedores es común): por su CIF; si no, por el correo del remitente (o su dominio). */
async function findSupplier(companyId, nif, from) {
  const prov = await get("SELECT id, shared_all FROM apps WHERE `key` = 'proveedores' AND active = 1");
  if (!prov) return null;
  const fs = (await require('./fields').appFields(prov.id)).filter((f) => f.active !== 0 && /^[a-z][a-z0-9_]{0,49}$/.test(f.key));
  const base = `SELECT id FROM records WHERE app_id = ? AND ${require('./shared').coEq(prov)} AND parent_id IS NULL AND deleted_at IS NULL`; // común: en todas
  const nk = fs.filter((f) => f.type === 'docid' || /nif|cif|dni/i.test(f.key)).map((f) => f.key);
  if (nif && nk.length) {
    const rows = await all(`${base} AND (${nk.map((k) => `UPPER(REPLACE(REPLACE(REPLACE(JSON_VALUE(data, '$.${k}'), '-', ''), ' ', ''), '.', '')) = ?`).join(' OR ')}) ORDER BY id LIMIT 2`,
      prov.id, companyId, ...nk.map(() => normNif(nif)));
    if (rows.length) return { id: rows[0].id, by: `su CIF ${normNif(nif)}` };
  }
  const ek = fs.filter((f) => f.type === 'email').map((f) => f.key);
  const addr = String(from || '').trim().toLowerCase();
  if (!ek.length || !addr.includes('@')) return null;
  const val = (k) => `LOWER(TRIM(JSON_VALUE(data, '$.${k}')))`;
  let rows = await all(`${base} AND (${ek.map((k) => `${val(k)} = ?`).join(' OR ')}) ORDER BY id LIMIT 2`, prov.id, companyId, ...ek.map(() => addr));
  if (rows.length === 1) return { id: rows[0].id, by: `el correo ${addr}` };
  if (!rows.length && !FREE_MAIL.test(addr)) {
    const dom = addr.split('@')[1];
    rows = await all(`${base} AND (${ek.map((k) => `${val(k)} LIKE ?`).join(' OR ')}) ORDER BY id LIMIT 2`, prov.id, companyId, ...ek.map(() => `%@${dom.replace(/[%_\\]/g, '\\$&')}`));
    if (rows.length === 1) return { id: rows[0].id, by: `el dominio ${dom}` };
  }
  return null;
}

/** Da de alta un proveedor con los datos leídos (como el usuario; pasa por la validación del formulario). */
async function createSupplier(userId, companyId, s) {
  const prov = await get("SELECT * FROM apps WHERE `key` = 'proveedores' AND active = 1");
  if (!prov) throw httpError(400, 'No existe la aplicación Proveedores');
  const nombre = String(s.nombre || '').trim().slice(0, 200);
  if (!nombre) throw httpError(400, 'Falta el nombre del proveedor');
  const fs = await require('./fields').appFields(prov.id);
  const has = (k) => fs.some((f) => f.key === k && f.active !== 0);
  const data = { nombre };
  for (const k of ['dni', 'email', 'telefono', 'direccion']) if (has(k) && String(s[k] || '').trim()) data[k] = String(s[k]).trim().slice(0, 200);
  try { return (await callAs(userId, companyId, 'POST', '/apps/proveedores/records', { json: { data } })).id; } catch (e) {
    if (e.status !== 400) throw e;
    // algún dato leído no vale (un teléfono raro…): se da de alta solo con el nombre y el CIF
    return (await callAs(userId, companyId, 'POST', '/apps/proveedores/records', { json: { data: { nombre, ...(data.dni ? { dni: data.dni } : {}) } } })).id;
  }
}

/** Qué campo del apartado de documentos guarda cada dato (el de la plantilla o uno parecido si lo han cambiado). */
function docFields(kf, docs) {
  const pick = (fn) => kf.find(fn);
  const fileF = pick((f) => f.type === 'file');
  const tipoF = pick((f) => f.type === 'select' && /tipo|clase|categ/i.test(`${f.key} ${f.label}`));
  const titleF = pick((f) => f.key === docs.title_field && ['text', 'textarea'].includes(f.type)) || pick((f) => f.type === 'text');
  const dateF = pick((f) => f.type === 'date' && /^fecha/i.test(f.key)) || pick((f) => f.type === 'date' && !/venc|cadu|fin/i.test(f.key));
  const numF = pick((f) => f.type === 'text' && /n[uú]mero|^num|factura/i.test(`${f.key} ${f.label}`) && f !== titleF);
  const amtF = pick((f) => ['decimal', 'number', 'miles', 'importe'].includes(f.type) && /importe|total/i.test(`${f.key} ${f.label}`));
  const orgF = pick((f) => f.type === 'text' && /origen|correo|remit/i.test(`${f.key} ${f.label}`) && f !== titleF && f !== numF);
  return { fileF, tipoF, titleF, dateF, numF, amtF, orgF };
}

/** Guarda el documento en Proveedores › Documentos del proveedor (sin repetirlo). Devuelve el texto de lo hecho. */
async function saveDoc(userId, companyId, supplierId, d) {
  const { docs } = await ensureDocsApp();
  const kf = (await require('./fields').appFields(docs.id)).filter((f) => f.active !== 0);
  const { fileF, tipoF, titleF, dateF, numF, amtF, orgF } = docFields(kf, docs);
  const dup = await get(`SELECT id FROM records WHERE app_id = ? AND parent_id = ? AND deleted_at IS NULL AND JSON_SEARCH(data, 'one', ?, NULL, '$.${fileF.key}[*].name') IS NOT NULL LIMIT 1`,
    docs.id, supplierId, d.name);
  if (dup) return { record_id: dup.id, dup: true };
  const i = d.info || {};
  const data = { [fileF.key]: [{ data: `data:${d.mime};base64,${d.buf.toString('base64')}`, name: d.name }] };
  if (tipoF) { const ch = (tipoF.options && tipoF.options.choices) || []; const v = ch.find((c) => fold(c) === fold(d.tipo)) || (ch.length ? ch.find((c) => fold(c) === 'otro') : d.tipo); if (v) data[tipoF.key] = v; }
  if (titleF) data[titleF.key] = `${d.tipo}${i.numero ? ` ${i.numero}` : ''}${d.subject ? ` · ${d.subject}` : ''}`.slice(0, 200);
  if (dateF) data[dateF.key] = i.fecha || String(d.received_at || new Date().toISOString()).slice(0, 10);
  if (numF && i.numero) data[numF.key] = String(i.numero).slice(0, 100);
  if (amtF && Number.isFinite(Number(i.total)) && i.total !== null) data[amtF.key] = Number(i.total);
  if (orgF) data[orgF.key] = `Correo de ${d.from || '?'}${d.subject ? `: ${d.subject}` : ''}`.slice(0, 200);
  const r = await callAs(userId, companyId, 'POST', `/apps/${docs.key}/records`, { json: { parent_id: supplierId, data } });
  return { record_id: r.id };
}
const supplierName = async (id) => { const r = await get('SELECT data FROM records WHERE id = ?', id); try { return JSON.parse(r.data).nombre || `#${id}`; } catch { return `#${id}`; } };

// ---------- regla del buzón ----------
/**
 * Lee los adjuntos de un correo y guarda cada documento en su proveedor y su empresa. `get(att)` trae un adjunto.
 * Devuelve { done: [{ msg, ... }], pending: n, errs: [] }.
 */
async function handle(box, rule, msg, fetchAtt) {
  let t = {}; try { t = JSON.parse(rule.target || '{}') || {}; } catch { t = {}; }
  const ocrOk = await require('./ocr').availableNow().catch(() => false);
  // los PDF; las fotos (que hay que pasar por el lector, costoso) solo si el correo no trae ningún PDF, grandes (no logos
  // ni firmas) y como mucho dos
  const pdfAtts = msg.attachments.filter((a) => isPdf(a) && (!a.size || a.size <= MAX_BYTES));
  const atts = pdfAtts.length ? pdfAtts.slice(0, MAX_DOCS)
    : ocrOk ? msg.attachments.filter((a) => isImage(a) && (a.size || 0) >= 80 * 1024 && a.size <= MAX_BYTES).slice(0, 2) : [];
  if (!atts.length) throw httpError(400, ocrOk ? 'El correo no trae ningún PDF ni foto de un documento' : 'El correo no trae ningún PDF');
  await ensureDocsApp();
  const own = (await all('SELECT cif FROM companies WHERE cif IS NOT NULL')).map((c) => c.cif);
  const out = { done: [], pending: 0, errs: [] };
  for (const att of atts) {
    const name = String(att.name || 'documento').slice(0, 200);
    try {
      const buf = await fetchAtt(att);
      const rd = await readDoc(buf, att);
      const rows = require('./factura').toRows(rd.lines);
      const tipo = classify({ lines: rows, name, subject: msg.subject });
      if (t.only_invoices && !/^Factura/.test(tipo)) { out.errs.push(`«${name}» es ${tipo === 'Otro' ? 'otro tipo de documento' : `un ${tipo.toLowerCase()}`}: la regla solo guarda facturas`); continue; }
      const inv = rows.length ? require('./factura').parseInvoice({ lines: rd.lines, qr: rd.qr }, own) : { contacto: {} };
      const dest = await destCompany(box, rows);
      const info = { nif: inv.nif || '', nombre: inv.proveedor || '', numero: inv.numero || docNumber(rows), fecha: inv.fecha || '', total: inv.total ?? null,
        email: (inv.contacto && inv.contacto.email) || '', telefono: (inv.contacto && inv.contacto.telefono) || '', direccion: (inv.contacto && inv.contacto.direccion) || '' };
      if (!info.email && msg.from && !FREE_MAIL.test(msg.from)) info.email = String(msg.from).toLowerCase();
      if (!info.nombre && msg.from_name) info.nombre = msg.from_name;
      const doc = { buf, name, mime: mimeOf(att), tipo, info, subject: msg.subject || '', from: msg.from_name ? `${msg.from_name} <${msg.from}>` : msg.from, received_at: msg.received_at ? new Date(msg.received_at).toISOString() : null };
      const sup = await findSupplier(dest.id, info.nif, msg.from);
      const what = `${tipo}${info.numero ? ` ${info.numero}` : ''}`;
      if (sup) {
        const r = await saveDoc(box.user_id, dest.id, sup.id, doc);
        out.done.push({ company_id: dest.id, record_id: sup.id, msg: `${what} ${r.dup ? 'ya estaba' : 'guardado'} en Proveedores › ${await supplierName(sup.id)} (${sup.by}) de ${dest.name}` });
        continue;
      }
      if (t.missing === 'create' && info.nombre) {
        const id = await createSupplier(box.user_id, dest.id, { nombre: info.nombre, dni: info.nif, email: info.email, telefono: info.telefono, direccion: info.direccion });
        await saveDoc(box.user_id, dest.id, id, doc);
        out.done.push({ company_id: dest.id, record_id: id, msg: `Proveedor nuevo «${info.nombre}»${info.nif ? ` (${info.nif})` : ''} en ${dest.name}, con su ${what.toLowerCase()}` });
        continue;
      }
      // queda por revisar: el archivo se guarda en el almacén y se avisa
      const hash = await require('./storage').putFile(buf);
      const id = Number((await run(`INSERT INTO mail_docs (box_id, user_id, company_id, rule_id, message_id, from_addr, subject, received_at, file_hash, file_name, mime, doc_type, info)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, box.id, box.user_id, dest.id, rule.id, String(msg.id || '').slice(0, 250), String(doc.from || '').slice(0, 300),
      String(msg.subject || '').slice(0, 300), doc.received_at ? doc.received_at.slice(0, 19).replace('T', ' ') : null, hash, name, doc.mime, tipo, JSON.stringify(info))).lastInsertRowid);
      out.pending++;
      const quien = info.nombre ? `«${info.nombre}»${info.nif ? ` (${info.nif})` : ''}` : (doc.from || 'un remitente');
      const extra = (() => { try { return JSON.parse(rule.notify_users || '[]'); } catch { return []; } })();
      const ids = [...new Set([box.user_id, ...extra.map(Number)])];
      const ok = (await all(`SELECT id FROM users WHERE active = 1 AND deleted_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`, ...ids)).map((u) => u.id);
      await require('./notify').notify(ok, { company_id: dest.id, kind: 'maildoc', record_id: id,
        title: `📄 ${what} de ${quien} para ${dest.name}: el proveedor no está en Proveedores`.slice(0, 300),
        body: `Ábrelo para darlo de alta y guardar el documento, guardarlo en otro proveedor o descartarlo · «${name}» · correo de ${doc.from}`.slice(0, 1000) });
      out.done.push({ company_id: dest.id, pending: true, msg: `${what} de ${quien} para ${dest.name}: por revisar (el proveedor no está)` });
    } catch (e) { out.errs.push(`«${name}»: ${e.message}`); }
  }
  return out;
}

// ---------- los que esperan ----------
const view = async (d) => {
  let info = {}; try { info = JSON.parse(d.info || '{}'); } catch { info = {}; }
  const c = await get('SELECT name FROM companies WHERE id = ?', d.company_id);
  return { id: d.id, company_id: d.company_id, company: c ? c.name : '', user_id: d.user_id, from: d.from_addr, subject: d.subject, received_at: d.received_at,
    file_name: d.file_name, mime: d.mime, tipo: d.doc_type, info, status: d.status, created_at: d.created_at };
};
async function pendingFor(user) {
  const rows = await all(`SELECT * FROM mail_docs WHERE status = 'pending' ${user.is_superadmin ? '' : 'AND user_id = ?'} ORDER BY id DESC LIMIT 200`, ...(user.is_superadmin ? [] : [user.id]));
  return Promise.all(rows.map(view));
}
async function countFor(user) {
  return (await get(`SELECT COUNT(*) n FROM mail_docs WHERE status = 'pending' ${user.is_superadmin ? '' : 'AND user_id = ?'}`, ...(user.is_superadmin ? [] : [user.id]))).n;
}
async function mine(user, id) {
  const d = await get('SELECT * FROM mail_docs WHERE id = ?', id);
  if (!d || (!user.is_superadmin && d.user_id !== user.id)) throw httpError(404, 'Documento no encontrado');
  return d;
}
async function fileOf(user, id) { const d = await mine(user, id); return { d, buf: await require('./storage').getFile(d.file_hash) }; }

/** Sus avisos de la campana, leídos (ya está resuelto). */
const readNotifs = (id) => run("UPDATE notifications SET read_at = UTC_TIMESTAMP() WHERE kind = 'maildoc' AND record_id = ? AND read_at IS NULL", id);

/** Resuelve uno pendiente: `create` (alta del proveedor con los datos revisados), `assign` (a uno que ya existe) o `discard`. */
async function resolve(user, id, action, b = {}) {
  const d = await mine(user, id);
  if (d.status !== 'pending') throw httpError(409, 'Este documento ya está resuelto');
  const tipo = TIPOS.includes(b.tipo) ? b.tipo : d.doc_type;
  let info = {}; try { info = JSON.parse(d.info || '{}'); } catch { info = {}; }
  if (action === 'discard') {
    await run("UPDATE mail_docs SET status = 'discarded', done_by = ?, done_at = UTC_TIMESTAMP() WHERE id = ?", user.id, d.id);
    await readNotifs(d.id);
    return { status: 'discarded' };
  }
  let supplierId;
  if (action === 'create') supplierId = await createSupplier(user.id, d.company_id, b);
  else if (action === 'assign') {
    const prov = await get("SELECT id, shared_all FROM apps WHERE `key` = 'proveedores'");
    const r = await get(`SELECT id FROM records WHERE id = ? AND app_id = ? AND ${require('./shared').coEq(prov)} AND parent_id IS NULL AND deleted_at IS NULL`, Number(b.record_id) || 0, prov && prov.id, d.company_id);
    if (!r) throw httpError(400, 'Elige un proveedor de esa empresa');
    supplierId = r.id;
  } else throw httpError(400, 'Acción no válida');
  const buf = await require('./storage').getFile(d.file_hash);
  await saveDoc(user.id, d.company_id, supplierId, { buf, name: d.file_name, mime: d.mime, tipo, info, subject: d.subject, from: d.from_addr, received_at: d.received_at ? new Date(d.received_at).toISOString() : null });
  await run("UPDATE mail_docs SET status = 'done', record_id = ?, doc_type = ?, done_by = ?, done_at = UTC_TIMESTAMP() WHERE id = ?", supplierId, tipo, user.id, d.id);
  await readNotifs(d.id);
  return { status: 'done', record_id: supplierId, nombre: await supplierName(supplierId) };
}

/** Proveedores de la empresa del documento, para elegir uno (con los permisos del usuario). */
async function suppliers(user, id, q) {
  const d = await mine(user, id);
  const r = await callAs(user.id, d.company_id, 'GET', `/apps/proveedores/records?size=20${q ? `&q=${encodeURIComponent(String(q).slice(0, 80))}` : ''}`);
  return (r.rows || r.records || []).map((x) => ({ id: x.id, nombre: (x.data && x.data.nombre) || `#${x.id}`, nif: (x.data && x.data.dni) || '', email: (x.data && x.data.email) || '' }));
}

module.exports = { TIPOS, MISSING, classify, docNumber, docFields, readDoc, destCompany, ensureDocsApp, findSupplier, createSupplier, saveDoc, handle, pendingFor, countFor, fileOf, resolve, suppliers, DOCS_KEY };
