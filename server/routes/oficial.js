'use strict';
// Notificaciones oficiales (DEHú y BOE). Configuración y certificado: solo super admin. La lista y las acciones: el
// super admin y el responsable de cada empresa (todo) y las personas que tengan marcados los tipos (Tráfico, Hacienda…).
const express = require('express');
const { all, get, run } = require('../db');
const { audit } = require('../audit');
const of = require('../oficial');
const { wrap, httpError } = require('./records');

const router = express.Router();
const superOnly = (req, res, next) => (req.user && req.user.is_superadmin ? next() : next(httpError(403, 'Solo el super administrador')));

// ---------- configuración de cada empresa ----------
router.get('/config', superOnly, wrap(async (req, res) => {
  const companies = await all('SELECT id, name, cif FROM companies WHERE deleted_at IS NULL ORDER BY name');
  const rows = await all('SELECT * FROM oficial_cfg');
  res.json(companies.map((c) => of.cfgView(rows.find((r) => r.company_id === c.id), c)));
}));
router.get('/config/:id', superOnly, wrap(async (req, res) => {
  const c = await of.companyOf(req.params.id);
  res.json(of.cfgView(await of.cfgRow(c.id), c));
}));
router.put('/config/:id', superOnly, wrap(async (req, res) => {
  const v = await of.saveCfg(req.params.id, req.body || {}, req.user.id);
  await audit(req, { entity: 'companies', entityId: v.company_id, companyId: v.company_id, action: 'update',
    summary: `Notificaciones oficiales de ${v.company_name}: DEHú ${v.dehu ? `sí${v.read_only ? ' (solo consultar)' : v.auto_open ? ' (abre solas las de Tráfico)' : ''}` : 'no'}, BOE ${v.boe ? 'sí' : 'no'}; ven: ${Object.entries(v.access).map(([u, c]) => `#${u} ${c.join('+')}`).join(', ') || 'solo el responsable'}`.slice(0, 1000) });
  res.json(v);
}));
// certificado: { data: base64 del .p12/.pfx, password }. La contraseña no se guarda (la clave se guarda cifrada).
router.post('/config/:id/cert', superOnly, wrap(async (req, res) => {
  const b = req.body || {};
  const raw = String(b.data || '').replace(/^data:[^,]*,/, '');
  if (!raw || raw.length > 100000) throw httpError(400, 'Sube el archivo del certificado (.p12 o .pfx)');
  const { view, info } = await of.saveCert(req.params.id, Buffer.from(raw, 'base64'), String(b.password || ''), req.user.id);
  await audit(req, { entity: 'companies', entityId: view.company_id, companyId: view.company_id, action: 'update',
    summary: `Certificado digital de ${view.company_name}: ${info.subject} (NIF ${info.nif || '¿?'}, caduca el ${info.valid_to.slice(0, 10).split('-').reverse().join('/')})` });
  res.json(view);
}));
router.delete('/config/:id/cert', superOnly, wrap(async (req, res) => {
  const v = await of.dropCert(req.params.id);
  await audit(req, { entity: 'companies', entityId: v.company_id, companyId: v.company_id, action: 'update', summary: `Certificado digital de ${v.company_name} quitado` });
  res.json(v);
}));

// ---------- consultar ahora ----------
async function allowedCompany(req, id) {
  const list = await of.companiesFor(req.user);
  if (!list.includes(Number(id))) throw httpError(403, 'No tienes acceso a las notificaciones de esa empresa');
  return Number(id);
}
router.post('/check/:id', wrap(async (req, res) => {
  const id = await allowedCompany(req, req.params.id);
  const r = await of.cfgRow(id);
  const out = {};
  if (r.dehu) out.dehu = await of.checkDehu(id, { manual: true }).catch((e) => ({ error: e.message }));
  if (r.boe) out.boe = await of.checkBoe(id, { manual: true }).catch((e) => ({ error: e.message }));
  if (!r.dehu && !r.boe) throw httpError(400, 'Activa la DEHú o el BOE para esta empresa');
  res.json(out);
}));

// ---------- lista y acciones ----------
const VIEW = `SELECT n.id, n.company_id, c.name company_name, n.source, n.ext_id, n.kind, n.concepto, n.descripcion, n.organismo, n.organismo_raiz, n.titular,
  n.published_at, n.expires_at, n.traffic, n.category, o.read_only, n.state, n.opened_at, u.name opened_by_name, n.file_hash IS NOT NULL has_file, n.file_name, n.acuse_hash IS NOT NULL has_acuse,
  n.acuse_csv, n.links, n.result, n.link_app, n.link_record, n.done_at, d.name done_by_name, n.created_at
  FROM oficial_notices n JOIN companies c ON c.id = n.company_id LEFT JOIN oficial_cfg o ON o.company_id = n.company_id LEFT JOIN users u ON u.id = n.opened_by LEFT JOIN users d ON d.id = n.done_by`;
const shape = (r, scope) => ({ ...r, traffic: !!r.traffic, read_only: !!r.read_only, can_edit: !!scope && scope.some((s) => s.company_id === r.company_id && !s.cats), has_file: !!r.has_file, has_acuse: !!r.has_acuse, links: (() => { try { return JSON.parse(r.links || '[]'); } catch { return []; } })() });

router.get('/notices', wrap(async (req, res) => {
  const scope = await of.scopeFor(req.user);
  const companies = scope.map((s) => s.company_id);
  if (!companies.length) return res.json({ rows: [], companies: [], pending: 0, cats: {} });
  const sc = of.scopeSql(scope);
  const where = [sc.sql]; const args = [...sc.args];
  if (of.CATS[req.query.cat]) { where.push('n.category = ?'); args.push(req.query.cat); }
  if (req.query.company && companies.includes(Number(req.query.company))) { where.push('n.company_id = ?'); args.push(Number(req.query.company)); }
  if (['dehu', 'boe'].includes(req.query.source)) { where.push('n.source = ?'); args.push(req.query.source); }
  const st = String(req.query.state || 'todas');
  if (st === 'pendientes') where.push("n.state <> 'descartado' AND n.done_at IS NULL");
  else if (st === 'descartados') where.push("n.state = 'descartado'");
  else where.push("n.state <> 'descartado'");
  const q = String(req.query.q || '').trim();
  if (q) { where.push('CONCAT_WS(\' \', n.concepto, n.descripcion, n.organismo, n.ext_id, n.result) LIKE ?'); args.push(`%${q.slice(0, 100)}%`); }
  const rows = await all(`${VIEW} WHERE ${where.join(' AND ')} ORDER BY (n.state <> 'descartado' AND n.done_at IS NULL) DESC, (n.state = 'pendiente') DESC, n.published_at DESC, n.id DESC LIMIT 500`, ...args);
  const cos = await all(`SELECT c.id, c.name, o.dehu, o.boe, o.read_only, o.last_dehu_at, o.last_dehu_error, o.last_boe_at, o.last_boe_error FROM companies c JOIN oficial_cfg o ON o.company_id = c.id
    WHERE c.id IN (${companies.map(() => '?').join(',')}) ORDER BY c.name`, ...companies);
  const pending = (await get(`SELECT COUNT(*) n FROM oficial_notices n WHERE ${sc.sql} AND n.state <> 'descartado' AND n.done_at IS NULL`, ...sc.args)).n;
  // los tipos que ve (para el filtro)
  const seen = scope.some((s) => !s.cats) ? Object.keys(of.CATS) : [...new Set(scope.flatMap((s) => s.cats))];
  res.json({ rows: rows.map((r) => shape(r, scope)), companies: cos.map((c) => { const s = scope.find((x) => x.company_id === c.id);
    return { ...c, dehu: !!c.dehu, boe: !!c.boe, read_only: !!c.read_only, full: !s.cats, cats: s.cats || Object.keys(of.CATS) }; }),
  pending: Number(pending), cats: Object.fromEntries(Object.entries(of.CATS).filter(([k]) => seen.includes(k))) });
}));

async function noticeFor(req) {
  const n = await get('SELECT * FROM oficial_notices WHERE id = ?', Number(req.params.id));
  if (!n) throw httpError(404, 'Notificación no encontrada');
  req.ofScope = await of.scopeFor(req.user);
  // solo los tipos que tiene marcados (p. ej. quien lleva vehículos ve Tráfico, no Hacienda)
  if (!of.canSee(req.ofScope, n)) throw httpError(403, 'No tienes acceso a esta notificación');
  return n;
}
const rowOf = async (req, id) => shape(await get(`${VIEW} WHERE n.id = ?`, id), req.ofScope);
router.post('/notices/:id/open', wrap(async (req, res) => {
  const n = await noticeFor(req);
  const out = await of.openNotice(n.id, req.user);
  res.json({ ...out, row: await rowOf(req, n.id) });
}));
// documento de una ya realizada (abierta por otra vía): no cambia nada en la DEHú
router.post('/notices/:id/realizada', wrap(async (req, res) => {
  const n = await noticeFor(req);
  const out = await of.fetchDone(n.id, req.user);
  res.json({ ...out, row: await rowOf(req, n.id) });
}));
router.post('/notices/:id/multa', wrap(async (req, res) => {
  const n = await noticeFor(req);
  const out = await of.toFine(n.id, req.user);
  res.json({ ...out, row: await rowOf(req, n.id) });
}));
// cambiar el tipo (si se ha clasificado mal): el super admin o el responsable de la empresa
router.post('/notices/:id/category', wrap(async (req, res) => {
  const n = await noticeFor(req);
  const cat = String((req.body || {}).category || '');
  if (!of.CATS[cat]) throw httpError(400, 'Tipo no válido');
  if (!req.ofScope.some((s) => s.company_id === n.company_id && !s.cats)) throw httpError(403, 'Solo el responsable de la empresa o el super admin cambian el tipo');
  await run('UPDATE oficial_notices SET category = ?, traffic = ? WHERE id = ?', cat, cat === 'trafico' ? 1 : 0, n.id);
  await audit(req, { entity: 'companies', entityId: n.company_id, companyId: n.company_id, action: 'update',
    summary: `Notificación oficial ${n.ext_id}: tipo ${of.CATS[n.category] || '—'} → ${of.CATS[cat]}`.slice(0, 500) });
  res.json({ ok: true, row: await rowOf(req, n.id) });
}));
router.post('/notices/:id/done', wrap(async (req, res) => {
  const n = await noticeFor(req);
  const done = !!(req.body || {}).done;
  await run('UPDATE oficial_notices SET done_at = ?, done_by = ? WHERE id = ?', done ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null, done ? req.user.id : null, n.id);
  if (done) await of.readNotifs(n.id); // su aviso de la campana, leído
  res.json({ ok: true, row: await rowOf(req, n.id) });
}));
router.get('/notices/:id/:which(file|acuse)', wrap(async (req, res) => {
  const n = await noticeFor(req);
  const hash = req.params.which === 'acuse' ? n.acuse_hash : n.file_hash;
  if (!hash) throw httpError(404, 'No hay documento');
  const buf = await require('../storage').getFile(hash);
  const mime = req.params.which === 'acuse' ? 'application/pdf' : (n.file_mime || 'application/octet-stream');
  const safe = /^(application\/pdf|application\/zip|image\/(png|jpeg))$/.test(mime) ? mime : 'application/octet-stream';
  const name = req.params.which === 'acuse' ? `acuse-${n.id}.pdf` : (n.file_name || `notificacion-${n.id}`);
  res.setHeader('Content-Type', safe);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${safe === 'application/pdf' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buf);
}));

module.exports = router;
