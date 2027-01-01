'use strict';
// Administración de la lectura del correo (solo super admin): conexión de cada empresa con Microsoft 365 / Google
// Workspace, buzones de cada usuario, sus reglas, lo que se ha hecho con cada correo y «Revisar ahora».
const express = require('express');
const { all, get, run } = require('../db');
const { audit } = require('../audit');
const { wrap, httpError } = require('./records');
const B = require('../buzon');

const router = express.Router();
const isMail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || ''));

const company = async (id) => {
  const c = await get('SELECT id, name FROM companies WHERE id = ? AND deleted_at IS NULL', Number(id));
  if (!c) throw httpError(404, 'Empresa no encontrada');
  return c;
};
const boxOf = async (id) => {
  const b = await get('SELECT * FROM mail_boxes WHERE id = ?', Number(id));
  if (!b) throw httpError(404, 'Buzón no encontrado');
  return b;
};
const ruleOf = async (id) => {
  const r = await get('SELECT * FROM mail_rules WHERE id = ?', Number(id));
  if (!r) throw httpError(404, 'Regla no encontrada');
  return r;
};
const ruleOut = (r) => ({ ...r, active: !!r.active, need_pdf: !!r.need_pdf, target: (() => { try { return JSON.parse(r.target || 'null'); } catch { return null; } })(), notify_users: (() => { try { return JSON.parse(r.notify_users || '[]'); } catch { return []; } })() });
const userName = async (id) => ((await get('SELECT name FROM users WHERE id = ?', id)) || {}).name || `usuario ${id}`;

// ----- conexión de la empresa -----
router.get('/connect', wrap(async (req, res) => {
  const comps = await all('SELECT id, name FROM companies WHERE deleted_at IS NULL ORDER BY name');
  const out = [];
  for (const c of comps) {
    const v = B.connView(await B.connOf(c.id));
    const n = await get('SELECT COUNT(*) n FROM mail_boxes WHERE company_id = ?', c.id);
    out.push({ company_id: c.id, company_name: c.name, ...v, boxes: Number(n.n) });
  }
  res.json({ items: out, actions: B.ACTIONS, providers: B.PROVIDERS });
}));
router.get('/connect/:cid', wrap(async (req, res) => {
  const c = await company(req.params.cid);
  res.json({ company_id: c.id, company_name: c.name, ...B.connView(await B.connOf(c.id)) });
}));
router.put('/connect/:cid', wrap(async (req, res) => {
  const c = await company(req.params.cid);
  const saved = await B.saveConn(c.id, req.body || {}, req.user.id);
  await audit(req, { entity: 'company', entityId: c.id, action: 'update', companyId: c.id,
    summary: saved ? `Lectura del correo: conexión con ${B.PROVIDERS[saved.provider]}${saved.active ? '' : ' (en pausa)'}` : 'Lectura del correo: conexión quitada' });
  res.json({ company_id: c.id, company_name: c.name, ...B.connView(saved) });
}));
router.post('/connect/:cid/test', wrap(async (req, res) => {
  const c = await company(req.params.cid);
  res.json(await B.testConn(c.id, String((req.body || {}).address || '').trim().toLowerCase()));
}));

// ----- buzones de un usuario -----
router.get('/users', wrap(async (req, res) => {
  // resumen para la lista de usuarios: cuántos buzones y si alguno tiene error
  const rows = await all('SELECT user_id, COUNT(*) n, SUM(last_error IS NOT NULL) errs FROM mail_boxes GROUP BY user_id');
  res.json(Object.fromEntries(rows.map((r) => [r.user_id, { boxes: Number(r.n), errors: Number(r.errs) || 0 }])));
}));
router.get('/users/:uid', wrap(async (req, res) => {
  const u = await get('SELECT id, name, email FROM users WHERE id = ? AND deleted_at IS NULL', Number(req.params.uid));
  if (!u) throw httpError(404, 'Usuario no encontrado');
  const boxes = await all(`SELECT b.*, c.name company_name, mc.provider FROM mail_boxes b JOIN companies c ON c.id = b.company_id
    LEFT JOIN mail_connect mc ON mc.company_id = b.company_id WHERE b.user_id = ? ORDER BY b.id`, u.id);
  for (const b of boxes) {
    b.active = !!b.active;
    b.rules = (await all('SELECT * FROM mail_rules WHERE box_id = ? ORDER BY sort, id', b.id)).map(ruleOut);
    b.log = await all('SELECT l.*, r.name rule_name FROM mail_log l LEFT JOIN mail_rules r ON r.id = l.rule_id WHERE l.box_id = ? ORDER BY l.id DESC LIMIT 30', b.id);
  }
  const comps = await all(`SELECT c.id, c.name, mc.provider, mc.active FROM companies c LEFT JOIN mail_connect mc ON mc.company_id = c.id WHERE c.deleted_at IS NULL ORDER BY c.name`);
  res.json({ user: u, boxes, companies: comps.map((c) => ({ ...c, active: c.active === null ? null : !!c.active })), actions: B.ACTIONS, providers: B.PROVIDERS });
}));
router.post('/users/:uid/boxes', wrap(async (req, res) => {
  const u = await get('SELECT id, name, email FROM users WHERE id = ? AND deleted_at IS NULL', Number(req.params.uid));
  if (!u) throw httpError(404, 'Usuario no encontrado');
  const b = req.body || {};
  const c = await company(b.company_id);
  const address = String(b.address || u.email || '').trim().toLowerCase();
  if (!isMail(address)) throw httpError(400, 'Escribe la dirección del buzón (p. ej. multas@tuempresa.org)');
  const dup = await get('SELECT b.id, u.name FROM mail_boxes b JOIN users u ON u.id = b.user_id WHERE b.company_id = ? AND b.address = ?', c.id, address);
  if (dup) throw httpError(409, `El buzón ${address} ya lo tiene ${dup.name}: un mismo buzón no puede estar en dos usuarios (se haría todo dos veces)`);
  // desde ahora (lo que ya estaba en el buzón no se toca) o desde los días que se pidan
  const days = Math.min(60, Math.max(0, Math.round(Number(b.days_back) || 0)));
  const id = Number((await run('INSERT INTO mail_boxes (company_id, user_id, address, since_at) VALUES (?,?,?,UTC_TIMESTAMP() - INTERVAL ? DAY)', c.id, u.id, address, days)).lastInsertRowid);
  await audit(req, { entity: 'user', entityId: u.id, action: 'update', companyId: c.id, summary: `Lectura del correo: buzón ${address} para ${u.name}` });
  res.status(201).json({ id });
}));
router.put('/boxes/:id', wrap(async (req, res) => {
  const box = await boxOf(req.params.id);
  const b = req.body || {};
  const address = 'address' in b ? String(b.address || '').trim().toLowerCase() : box.address;
  if (!isMail(address)) throw httpError(400, 'Dirección del buzón no válida');
  if (address !== box.address && await get('SELECT id FROM mail_boxes WHERE company_id = ? AND address = ? AND id <> ?', box.company_id, address, box.id)) throw httpError(409, `El buzón ${address} ya está en otro usuario`);
  const active = 'active' in b ? (b.active ? 1 : 0) : box.active;
  await run('UPDATE mail_boxes SET address = ?, active = ? WHERE id = ?', address, active, box.id);
  if (b.days_back !== undefined && b.days_back !== null && b.days_back !== '') {
    // volver a mirar los correos de los últimos días (los ya hechos no se repiten)
    const days = Math.min(60, Math.max(0, Math.round(Number(b.days_back) || 0)));
    await run('UPDATE mail_boxes SET since_at = UTC_TIMESTAMP() - INTERVAL ? DAY WHERE id = ?', days, box.id);
  }
  await audit(req, { entity: 'user', entityId: box.user_id, action: 'update', companyId: box.company_id,
    summary: `Lectura del correo: buzón ${address}${active ? '' : ' (en pausa)'}${b.days_back ? ` · volver a mirar ${b.days_back} días` : ''}` });
  res.json({ ok: true });
}));
router.delete('/boxes/:id', wrap(async (req, res) => {
  const box = await boxOf(req.params.id);
  await run('DELETE FROM mail_rules WHERE box_id = ?', box.id);
  await run('DELETE FROM mail_log WHERE box_id = ?', box.id);
  await run('DELETE FROM mail_boxes WHERE id = ?', box.id);
  await audit(req, { entity: 'user', entityId: box.user_id, action: 'update', companyId: box.company_id, summary: `Lectura del correo: buzón ${box.address} quitado` });
  res.json({ ok: true });
}));
router.post('/boxes/:id/check', wrap(async (req, res) => {
  const box = await boxOf(req.params.id);
  const r = await B.checkBox(box.id);
  if (r.busy) throw httpError(409, 'Ya se está revisando este buzón: espera un momento');
  res.json(r);
}));

// ----- reglas -----
router.post('/boxes/:id/rules', wrap(async (req, res) => {
  const box = await boxOf(req.params.id);
  const r = await B.resolveTarget(B.cleanRule(req.body || {}));
  const n = await get('SELECT COALESCE(MAX(sort), 0) + 1 s FROM mail_rules WHERE box_id = ?', box.id);
  const id = Number((await run(`INSERT INTO mail_rules (box_id, name, sort, active, match_from, match_subject, match_text, need_pdf, action, notify_users, target) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    box.id, r.name, Number(n.s), r.active, r.match_from, r.match_subject, r.match_text, r.need_pdf, r.action, r.notify_users, r.target)).lastInsertRowid);
  await audit(req, { entity: 'user', entityId: box.user_id, action: 'update', companyId: box.company_id, summary: `Lectura del correo (${box.address}): regla «${r.name}» → ${B.ACTIONS[r.action]}${r.created_field ? ` (campo nuevo: ${r.created_field})` : ''}` });
  res.status(201).json({ id, created_field: r.created_field || null });
}));
router.put('/rules/:id', wrap(async (req, res) => {
  const old = await ruleOf(req.params.id);
  const box = await boxOf(old.box_id);
  const r = await B.resolveTarget(B.cleanRule({ ...ruleOut(old), ...(req.body || {}) }));
  await run(`UPDATE mail_rules SET name = ?, sort = ?, active = ?, match_from = ?, match_subject = ?, match_text = ?, need_pdf = ?, action = ?, notify_users = ?, target = ? WHERE id = ?`,
    r.name, 'sort' in (req.body || {}) ? r.sort : old.sort, r.active, r.match_from, r.match_subject, r.match_text, r.need_pdf, r.action, r.notify_users, r.target, old.id);
  await audit(req, { entity: 'user', entityId: box.user_id, action: 'update', companyId: box.company_id, summary: `Lectura del correo (${box.address}): regla «${r.name}» cambiada${r.active ? '' : ' (desactivada)'}` });
  res.json({ ok: true });
}));
router.delete('/rules/:id', wrap(async (req, res) => {
  const old = await ruleOf(req.params.id);
  const box = await boxOf(old.box_id);
  await run('DELETE FROM mail_rules WHERE id = ?', old.id);
  await audit(req, { entity: 'user', entityId: box.user_id, action: 'update', companyId: box.company_id, summary: `Lectura del correo (${box.address}): regla «${old.name}» borrada` });
  res.json({ ok: true });
}));
/** Para el editor de reglas: aplicaciones donde se puede guardar un adjunto, y fichas para «siempre la misma». */
router.get('/targets', wrap(async (req, res) => { res.json({ apps: await B.targetApps(), find: B.FIND }); }));
router.get('/targets/:appId/records', wrap(async (req, res) => {
  const app = await get('SELECT id, title_field FROM apps WHERE id = ? AND parent_app_id IS NULL', Number(req.params.appId));
  if (!app) throw httpError(404, 'Aplicación no encontrada');
  const q = String(req.query.q || '').trim().slice(0, 100);
  const rows = await all(`SELECT r.id, r.number, c.name company, ${/^[a-z][a-z0-9_]{0,49}$/.test(app.title_field || '') ? `JSON_VALUE(r.data, '$.${app.title_field}')` : 'NULL'} title
    FROM records r JOIN companies c ON c.id = r.company_id WHERE r.app_id = ? AND r.parent_id IS NULL AND r.deleted_at IS NULL ${q ? 'AND r.search_text LIKE ?' : ''} ORDER BY r.id DESC LIMIT 30`,
    app.id, ...(q ? [`%${q.toLowerCase()}%`] : []));
  res.json({ items: rows });
}));
/** Para el editor de reglas: usuarios a los que también se puede avisar (los activos de la empresa del buzón). */
router.get('/boxes/:id/people', wrap(async (req, res) => {
  const box = await boxOf(req.params.id);
  const rows = await all(`SELECT DISTINCT u.id, u.name FROM users u JOIN user_assignments a ON a.user_id = u.id
    WHERE a.company_id = ? AND u.active = 1 AND u.deleted_at IS NULL ORDER BY u.name`, box.company_id);
  res.json({ items: rows, owner: await userName(box.user_id) });
}));

module.exports = router;
