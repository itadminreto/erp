'use strict';
// Notificaciones oficiales de cada empresa: DEHú (con su certificado digital) y Tablón Edictal Único del BOE.
// - DEHú: cada pocas horas se miran las notificaciones y comunicaciones pendientes. NO se abren solas (abrir una la da
//   por notificada y empiezan a correr los plazos): se avisa a los responsables, que deciden; si la empresa lo activa,
//   las de Tráfico se abren y se guardan como multa en Documentos del vehículo sin esperar.
// - BOE: una vez al día se busca el NIF de la empresa (y los textos que se añadan, p. ej. matrículas) en los anuncios
//   de notificación de los últimos días; se comprueba que el NIF está en el PDF y se avisa (un anuncio publicado ya
//   cuenta como notificado al cabo del plazo que diga).
// Las acciones sobre registros (guardar la multa) se hacen como el usuario responsable de la empresa (internal.js).
const { all, get, run } = require('./db');
const { encrypt, decrypt } = require('./crypto');
const dehu = require('./dehu');
const teu = require('./teu');

const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const sqlDt = (d) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const DEHU_DAYS = 10; // días naturales para abrir una notificación en la DEHú; después se entiende rechazada
const TRAFFIC = /trafico|circulacion|seguridad vial|multa|denuncia|sancion(?:ador)? de trafico|jefatura (?:provincial|central) de trafico|\bdgt\b|policia local|guardia urbana|ora\b|estacionamiento/;
const isTraffic = (...s) => TRAFFIC.test(fold(s.join(' ')));
const normId = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// ---------- configuración de cada empresa ----------
async function cfgRow(companyId) {
  return get('SELECT * FROM oficial_cfg WHERE company_id = ?', companyId);
}
const ids = (v) => { try { return [...new Set((JSON.parse(v || '[]') || []).map(Number).filter(Boolean))]; } catch { return []; } };
const termsOf = (v) => String(v || '').split(/\r?\n/).map((t) => t.replace(/#.*$/, '').trim()).filter((t) => t.length >= 4).slice(0, 30);

function cfgView(r, company) {
  const c = r || {};
  const until = c.cert_until ? new Date(String(c.cert_until).replace(' ', 'T') + 'Z') : null;
  return {
    company_id: company.id, company_name: company.name, company_cif: company.cif || '',
    cert: c.cert_pem ? { subject: c.cert_subject, nif: c.cert_nif, issuer: c.cert_issuer, valid_to: until ? until.toISOString() : null,
      expired: until ? until < new Date() : false, days_left: until ? Math.floor((until - Date.now()) / 86400e3) : null,
      nif_mismatch: !!(company.cif && c.cert_nif && normId(company.cif) !== normId(c.cert_nif)) } : null,
    dehu: !!c.dehu, dehu_env: c.dehu_env || 'pro', interval_h: c.interval_h || 4, auto_open: !!c.auto_open,
    boe: !!c.boe, terms: c.terms || '', user_id: c.user_id || null, notify_ids: ids(c.notify_ids),
    last_dehu_at: c.last_dehu_at || null, last_dehu_error: c.last_dehu_error || null,
    last_boe_at: c.last_boe_at || null, last_boe_error: c.last_boe_error || null,
  };
}
async function companyOf(id) {
  const c = await get('SELECT id, name, cif FROM companies WHERE id = ? AND deleted_at IS NULL', Number(id));
  if (!c) throw httpError(404, 'Empresa no encontrada');
  return c;
}
async function ensureRow(companyId) {
  await run('INSERT IGNORE INTO oficial_cfg (company_id) VALUES (?)', companyId);
}

async function saveCfg(companyId, b, userId) {
  const company = await companyOf(companyId);
  await ensureRow(company.id);
  const cur = await cfgRow(company.id);
  const uid = b.user_id ? Number(b.user_id) : null;
  if (uid && !(await get('SELECT id FROM users WHERE id = ? AND active = 1 AND deleted_at IS NULL', uid))) throw httpError(400, 'El usuario responsable no existe o no está activo');
  if ((b.dehu || b.boe) && !uid) throw httpError(400, 'Elige el usuario responsable: recibe los avisos y con sus permisos se guardan las multas');
  if (b.dehu && !cur.cert_pem) throw httpError(400, 'Para la DEHú hace falta el certificado digital de la empresa');
  if (b.boe && !normId(cur.cert_nif || company.cif) && !termsOf(b.terms).length) throw httpError(400, 'Para buscar en el BOE hace falta el NIF de la empresa (en su ficha o en el certificado)');
  const notifyIds = [...new Set((Array.isArray(b.notify_ids) ? b.notify_ids : []).map(Number).filter(Boolean))].slice(0, 30);
  await run(`UPDATE oficial_cfg SET dehu = ?, dehu_env = ?, interval_h = ?, auto_open = ?, boe = ?, terms = ?, user_id = ?, notify_ids = ?, updated_by = ?, updated_at = UTC_TIMESTAMP()
    WHERE company_id = ?`, b.dehu ? 1 : 0, b.dehu_env === 'se' ? 'se' : 'pro', Math.min(Math.max(Number(b.interval_h) || 4, 1), 24), b.auto_open ? 1 : 0,
  b.boe ? 1 : 0, String(b.terms || '').slice(0, 2000), uid, JSON.stringify(notifyIds), userId || null, company.id);
  return cfgView(await cfgRow(company.id), company);
}

async function saveCert(companyId, buf, password, userId) {
  const company = await companyOf(companyId);
  if (!buf || !buf.length) throw httpError(400, 'Sube el archivo del certificado (.p12 o .pfx)');
  if (buf.length > 64 * 1024) throw httpError(400, 'El archivo es demasiado grande para ser un certificado');
  const c = dehu.readCertificate(buf, password);
  if (new Date(c.info.valid_to) < new Date()) throw httpError(400, `El certificado caducó el ${c.info.valid_to.slice(0, 10).split('-').reverse().join('/')}`);
  await ensureRow(company.id);
  await run(`UPDATE oficial_cfg SET cert_pem = ?, key_enc = ?, cert_nif = ?, cert_subject = ?, cert_issuer = ?, cert_until = ?, updated_by = ?, updated_at = UTC_TIMESTAMP() WHERE company_id = ?`,
    c.certPem, encrypt(c.keyPem), c.info.nif.slice(0, 20), c.info.subject.slice(0, 500), c.info.issuer.slice(0, 500), sqlDt(c.info.valid_to), userId || null, company.id);
  return { view: cfgView(await cfgRow(company.id), company), info: c.info };
}
async function dropCert(companyId) {
  const company = await companyOf(companyId);
  await run('UPDATE oficial_cfg SET cert_pem = NULL, key_enc = NULL, cert_nif = NULL, cert_subject = NULL, cert_issuer = NULL, cert_until = NULL, dehu = 0, updated_at = UTC_TIMESTAMP() WHERE company_id = ?', company.id);
  return cfgView(await cfgRow(company.id), company);
}

/** Lo necesario para llamar a la DEHú con el certificado de la empresa. */
function dehuCfg(r) {
  if (!r || !r.cert_pem || !r.key_enc) throw httpError(400, 'La empresa no tiene certificado digital');
  let keyPem;
  try { keyPem = decrypt(r.key_enc); } catch { throw httpError(400, 'No se puede descifrar la clave del certificado (¿se ha cambiado APP_SECRET?): vuelve a subirlo'); }
  return { env: r.dehu_env, cert: { certPem: r.cert_pem, keyPem } };
}

// ---------- quién lo ve ----------
/** Empresas cuyas notificaciones puede ver el usuario: todas (super admin) o en las que es responsable o avisado. */
async function companiesFor(user) {
  const rows = await all('SELECT company_id, user_id, notify_ids FROM oficial_cfg WHERE dehu = 1 OR boe = 1 OR cert_pem IS NOT NULL');
  if (user.is_superadmin) return rows.map((r) => r.company_id);
  return rows.filter((r) => r.user_id === user.id || ids(r.notify_ids).includes(user.id)).map((r) => r.company_id);
}
const recipients = (r) => [...new Set([r.user_id, ...ids(r.notify_ids)].filter(Boolean))];

async function notifyCompany(r, n) {
  const { notify } = require('./notify');
  const list = recipients(r);
  const ok = list.length ? (await all(`SELECT id FROM users WHERE active = 1 AND deleted_at IS NULL AND id IN (${list.map(() => '?').join(',')})`, ...list)).map((u) => u.id) : [];
  if (ok.length) await notify(ok, { company_id: r.company_id, kind: 'oficial', ...n }, { email: 'offline' });
  return ok.length;
}

// ---------- texto de un PDF (para comprobar que el anuncio del BOE es de verdad de esta empresa) ----------
async function pdfText(buf) {
  const { spawnSync } = require('child_process');
  const r = spawnSync('pdftotext', ['-q', '-', '-'], { input: buf, encoding: 'utf8', timeout: 30000, maxBuffer: 20 * 1024 * 1024 });
  if (!r.error && r.status === 0 && r.stdout.trim()) return r.stdout;
  try { // si no está poppler-utils, el lector de documentos (también saca el texto de los PDF)
    const ocr = require('./ocr');
    if (await ocr.availableNow()) return (await ocr.readVehicleDoc(buf)).lines.map((l) => l.t).join('\n');
  } catch { /* sin lector */ }
  return null;
}

// ---------- guardar archivos ----------
async function keepFile(buf) { return require('./storage').putFile(buf); }

// ---------- DEHú ----------
async function checkDehu(companyId, { manual = false } = {}) {
  const r = await cfgRow(companyId);
  if (!r || !r.dehu) throw httpError(400, 'La DEHú no está activada en esta empresa');
  const company = await companyOf(companyId);
  try {
    const cfg = dehuCfg(r);
    const nif = normId(r.cert_nif || company.cif);
    if (nif.length !== 9) throw httpError(400, 'El certificado no trae un NIF válido de 9 caracteres');
    const list = await dehu.localiza(cfg, { nif });
    const seen = new Set();
    const fresh = [];
    for (const e of list) {
      if (!e.identificador) continue;
      const ext = `${e.codigoOrigen}:${e.identificador}`.slice(0, 120);
      seen.add(ext);
      const pub = e.fecha ? new Date(e.fecha) : new Date();
      const kind = e.tipoEnvio === '1' ? 'comunicacion' : 'notificacion';
      const traffic = isTraffic(e.organismo, e.organismo_raiz, e.concepto, e.descripcion);
      const ins = await run(`INSERT IGNORE INTO oficial_notices (company_id, source, ext_id, origin, kind, concepto, descripcion, organismo, organismo_raiz, titular, published_at, expires_at, traffic, state)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, 'pendiente')`, companyId, 'dehu', ext, String(e.codigoOrigen || '').slice(0, 20), kind, e.concepto.slice(0, 500),
      (e.descripcion || '').slice(0, 1000), (e.organismo || '').slice(0, 300), (e.organismo_raiz || '').slice(0, 300), `${e.titular}${e.titular_nif ? ` (${e.titular_nif})` : ''}`.slice(0, 300),
      sqlDt(pub), kind === 'notificacion' ? sqlDt(new Date(pub.getTime() + DEHU_DAYS * 86400e3)) : null, traffic ? 1 : 0);
      if (ins.changes) fresh.push({ id: Number(ins.lastInsertRowid), ...e, kind, traffic, pub });
    }
    // las pendientes que ya no salen: caducadas (no se abrieron a tiempo) o abiertas por otra vía (sede, DEHú web)
    const gone = await all("SELECT id, ext_id, expires_at FROM oficial_notices WHERE company_id = ? AND source = 'dehu' AND state = 'pendiente'", companyId);
    for (const g of gone) {
      if (seen.has(g.ext_id)) continue;
      const exp = g.expires_at && new Date(String(g.expires_at).replace(' ', 'T') + 'Z') < new Date();
      await run('UPDATE oficial_notices SET state = ?, result = ? WHERE id = ?', exp ? 'caducada' : 'fuera', exp
        ? `No se abrió en ${DEHU_DAYS} días: se entiende rechazada (el procedimiento sigue)` : 'Ya no está pendiente en la DEHú: se abrió por otra vía (sede electrónica o la web de la DEHú)', g.id);
    }
    for (const f of fresh) {
      let auto = null;
      if (r.auto_open && f.traffic && f.kind === 'notificacion') {
        auto = await openNotice(f.id, null, { auto: true }).catch((e) => ({ error: e.message }));
      }
      const left = f.kind === 'notificacion' ? `Tienes hasta el ${new Date(f.pub.getTime() + DEHU_DAYS * 86400e3).toLocaleDateString('es-ES', { timeZone: 'Europe/Madrid' })} para abrirla.` : '';
      await notifyCompany(r, {
        title: `📮 DEHú · ${company.name}: ${f.kind === 'notificacion' ? 'notificación' : 'comunicación'} de ${f.organismo || 'la Administración'}`.slice(0, 300),
        body: auto && !auto.error ? `${f.concepto} · Abierta automáticamente (Tráfico). ${auto.result || ''}`
          : `${f.concepto}${f.descripcion ? ` · ${f.descripcion}` : ''}. ${auto && auto.error ? `No se ha podido abrir sola: ${auto.error}. ` : ''}${left}`,
        ...(auto && auto.link_app ? { link_app: auto.link_app, link_record: auto.link_record } : {}),
      });
    }
    await run('UPDATE oficial_cfg SET last_dehu_at = UTC_TIMESTAMP(), last_dehu_error = NULL WHERE company_id = ?', companyId);
    return { found: list.length, new: fresh.length };
  } catch (e) {
    await run('UPDATE oficial_cfg SET last_dehu_at = UTC_TIMESTAMP(), last_dehu_error = ? WHERE company_id = ?', String(e.message).slice(0, 500), companyId);
    // el fallo de una revisión automática se avisa una vez (no cada pocas horas)
    if (!manual && r.last_dehu_error !== String(e.message).slice(0, 500)) {
      await notifyCompany(r, { title: `⚠️ DEHú · ${company.name}: no se han podido consultar las notificaciones`.slice(0, 300), body: e.message }).catch(() => {});
    }
    throw e;
  }
}

/**
 * Abre una notificación de la DEHú (comparecencia: queda notificada) y guarda su documento. Si es de Tráfico, intenta
 * guardarla como multa en Documentos del vehículo.
 */
async function openNotice(id, user, { auto = false } = {}) {
  const n = await get('SELECT * FROM oficial_notices WHERE id = ?', id);
  if (!n) throw httpError(404, 'Notificación no encontrada');
  if (n.source !== 'dehu') throw httpError(400, 'Los anuncios del BOE no se abren: ya están publicados');
  if (n.state !== 'pendiente') throw httpError(409, 'Esta notificación ya no está pendiente');
  const r = await cfgRow(n.company_id);
  const company = await companyOf(n.company_id);
  const cfg = dehuCfg(r);
  const info = dehu.certInfo(r.cert_pem);
  const [codigoOrigen, ...rest] = n.ext_id.split(':');
  const env = { identificador: rest.join(':'), codigoOrigen, concepto: n.concepto };
  const res = await dehu.peticionAcceso(cfg, env, { nif: normId(r.cert_nif || company.cif), name: (info.org || company.name || info.subject).slice(0, 200) });
  let hash = null; let name = null; let mime = null;
  if (res.doc && res.doc.buffer) { hash = await keepFile(res.doc.buffer); name = res.doc.name; mime = res.doc.mime; }
  let acuse = null;
  if (res.csv || res.acuse_ref) acuse = await dehu.acusePdf(cfg, env, normId(r.cert_nif || company.cif), { csv: res.csv, ref: res.acuse_ref }).catch(() => null);
  const acuseHash = acuse && acuse.buffer ? await keepFile(acuse.buffer) : null;
  const links = res.doc && res.doc.link ? [{ name: res.doc.name, link: res.doc.link }] : [];
  for (const a of res.anexos) if (a.link) links.push(a);
  await run(`UPDATE oficial_notices SET state = 'abierta', opened_at = ?, opened_by = ?, file_hash = ?, file_name = ?, file_mime = ?, acuse_hash = ?, acuse_csv = ?, links = ?, result = ? WHERE id = ?`,
    sqlDt(res.fecha ? new Date(res.fecha) : new Date()), user ? user.id : null, hash, name ? String(name).slice(0, 200) : null, mime ? String(mime).slice(0, 100) : null, acuseHash,
    res.csv ? String(res.csv).slice(0, 200) : null, links.length ? JSON.stringify(links).slice(0, 4000) : null,
    auto ? 'Abierta automáticamente (Tráfico)' : `Abierta por ${user ? user.name : 'el ERP'}`, id);
  await require('./audit').audit(user ? { user, ip: '' } : null, { entity: 'companies', entityId: n.company_id, companyId: n.company_id, action: 'update',
    summary: `DEHú: notificación abierta${auto ? ' automáticamente' : ''} (queda notificada) · ${n.organismo}: ${n.concepto}`.slice(0, 500) }).catch(() => {});
  let out = { ok: true, result: null };
  if (n.traffic && hash && /pdf/i.test(mime || '')) {
    out = await toFine(id, user).catch((e) => ({ ok: true, result: `No se ha guardado como multa: ${e.message}` }));
  }
  return out;
}

/** Guarda el PDF de la notificación como multa (lector de multas → Documentos del vehículo), como el responsable. */
async function toFine(id, user) {
  const n = await get('SELECT * FROM oficial_notices WHERE id = ?', id);
  if (!n || !n.file_hash) throw httpError(400, 'Esta notificación no tiene documento');
  const r = await cfgRow(n.company_id);
  const actor = user && user.id ? user.id : r.user_id;
  if (!actor) throw httpError(400, 'La empresa no tiene usuario responsable');
  const buf = await require('./storage').getFile(n.file_hash);
  const done = await require('./buzon').saveFine({ user_id: actor, company_id: n.company_id }, buf, { name: n.file_name || 'multa.pdf' });
  await run('UPDATE oficial_notices SET result = ?, link_app = ?, link_record = ? WHERE id = ?', done.msg.slice(0, 1000), done.link_app || null, done.link_record || null, id);
  return { ok: true, result: done.msg, link_app: done.link_app, link_record: done.link_record };
}

// ---------- BOE ----------
async function checkBoe(companyId, { manual = false } = {}) {
  const r = await cfgRow(companyId);
  if (!r || !r.boe) throw httpError(400, 'La búsqueda en el BOE no está activada en esta empresa');
  const company = await companyOf(companyId);
  try {
    const nif = normId(r.cert_nif || company.cif);
    const terms = [...new Set([nif, ...termsOf(r.terms)].filter((t) => normId(t).length >= 4))];
    // desde la última búsqueda (con margen) o, la primera vez, los últimos 3 meses
    const from = r.last_boe_ok ? new Date(new Date(String(r.last_boe_ok).replace(' ', 'T') + 'Z').getTime() - 4 * 86400e3) : null;
    const fresh = [];
    for (const term of terms) {
      const items = await teu.search(term, { from });
      for (const it of items) {
        if (await get("SELECT id FROM oficial_notices WHERE company_id = ? AND source = 'boe' AND ext_id = ?", companyId, it.id)) continue;
        const buf = await teu.pdf(it);
        const text = await pdfText(buf);
        // el buscador del BOE es aproximado: solo cuenta si el NIF (o el texto buscado) está de verdad en el anuncio
        const found = text === null ? null : normId(text).includes(normId(term));
        const traffic = isTraffic(it.emisor, it.titulo, text || '');
        const hash = found === false ? null : await keepFile(buf);
        const ins = await run(`INSERT IGNORE INTO oficial_notices (company_id, source, ext_id, origin, kind, concepto, organismo, published_at, traffic, state, file_hash, file_name, file_mime, result, links)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, companyId, 'boe', it.id, it.boletin, 'edicto', it.titulo.slice(0, 500), it.emisor.slice(0, 300),
        it.fecha ? `${it.fecha} 00:00:00` : sqlDt(new Date()), traffic ? 1 : 0, found === false ? 'descartado' : 'pendiente', hash, hash ? `${it.id}.pdf` : null, hash ? 'application/pdf' : null,
        found === false ? `El buscador lo devolvía con «${term}», pero el anuncio no lo contiene` : found === null ? `No se ha podido leer el PDF para comprobar que sale «${term}» (instala poppler-utils): revísalo` : `Sale «${term}» en el anuncio`,
        JSON.stringify([{ name: 'Anuncio en el BOE', link: teu.publicUrl(it) }]));
        if (ins.changes && found !== false) fresh.push({ ...it, term, traffic });
      }
    }
    for (const f of fresh) {
      await notifyCompany(r, {
        title: `📰 BOE · ${company.name}: anuncio de notificación de ${f.emisor || 'una Administración'}`.slice(0, 300),
        body: `${f.titulo} (${f.id}, publicado el ${String(f.fecha || '').split('-').reverse().join('/')}). Un anuncio en el Tablón Edictal cuenta como notificación: revisa el plazo que indica.`,
      });
    }
    await run('UPDATE oficial_cfg SET last_boe_at = UTC_TIMESTAMP(), last_boe_ok = UTC_TIMESTAMP(), last_boe_error = NULL WHERE company_id = ?', companyId);
    return { terms: terms.length, new: fresh.length };
  } catch (e) {
    await run('UPDATE oficial_cfg SET last_boe_at = UTC_TIMESTAMP(), last_boe_error = ? WHERE company_id = ?', String(e.message).slice(0, 500), companyId);
    if (!manual && r.last_boe_error !== String(e.message).slice(0, 500)) {
      await notifyCompany(r, { title: `⚠️ BOE · ${company.name}: no se ha podido buscar en el Tablón Edictal`.slice(0, 300), body: e.message }).catch(() => {});
    }
    throw e;
  }
}

// ---------- revisión periódica ----------
let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const ha = await require('./ha').replicaCfg().catch(() => null);
    if (ha && ha.enabled) return; // en la réplica no: lo hace el principal
    const due = await all(`SELECT company_id, dehu, boe FROM oficial_cfg WHERE
      (dehu = 1 AND (last_dehu_at IS NULL OR last_dehu_at < UTC_TIMESTAMP() - INTERVAL interval_h HOUR))
      OR (boe = 1 AND (last_boe_at IS NULL OR last_boe_at < UTC_TIMESTAMP() - INTERVAL 12 HOUR))`);
    for (const d of due) {
      const r = await cfgRow(d.company_id);
      const dueDehu = r.dehu && (!r.last_dehu_at || new Date(String(r.last_dehu_at).replace(' ', 'T') + 'Z') < new Date(Date.now() - r.interval_h * 3600e3));
      const dueBoe = r.boe && (!r.last_boe_at || new Date(String(r.last_boe_at).replace(' ', 'T') + 'Z') < new Date(Date.now() - 12 * 3600e3));
      if (dueDehu) await checkDehu(d.company_id).catch((e) => console.warn(`DEHú empresa ${d.company_id}:`, e.message));
      if (dueBoe) await checkBoe(d.company_id).catch((e) => console.warn(`BOE empresa ${d.company_id}:`, e.message));
    }
    // certificados a punto de caducar: aviso a 30, 15 y 3 días
    for (const c of await all('SELECT * FROM oficial_cfg WHERE cert_until IS NOT NULL AND (dehu = 1 OR boe = 1)')) {
      const days = Math.floor((new Date(String(c.cert_until).replace(' ', 'T') + 'Z') - Date.now()) / 86400e3);
      const mark = [30, 15, 3].find((x) => days <= x);
      if (mark === undefined || Number(c.cert_warned) === mark) continue;
      const company = await companyOf(c.company_id).catch(() => null);
      if (!company) continue;
      await notifyCompany(c, { title: `🔑 ${company.name}: el certificado digital caduca ${days < 0 ? 'ya ha caducado' : `en ${days} día${days === 1 ? '' : 's'}`}`,
        body: 'Renuévalo y súbelo en Empresas → Notificaciones oficiales; sin él no se pueden consultar las notificaciones de la DEHú.' });
      await run('UPDATE oficial_cfg SET cert_warned = ? WHERE company_id = ?', mark, c.company_id);
    }
  } catch (e) { console.warn('Notificaciones oficiales:', e.message); } finally { busy = false; }
}
let timer = null;
function start() {
  if (timer) return;
  setTimeout(tick, 90e3).unref();
  timer = setInterval(tick, 10 * 60e3); timer.unref();
}

module.exports = { cfgRow, cfgView, companyOf, saveCfg, saveCert, dropCert, companiesFor, checkDehu, checkBoe, openNotice, toFine, tick, start, isTraffic, pdfText, DEHU_DAYS };
