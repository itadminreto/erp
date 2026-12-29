'use strict';
// Administración del acceso desde fuera (super admin): dispositivos de confianza, códigos, base de países y prueba del dominio.
const express = require('express');
const access = require('../access');
const geoip = require('../geoip');
const ldap = require('../ldap');
const { audit } = require('../audit');

const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const httpError = (status, msg) => Object.assign(new Error(msg), { status });

router.get('/', wrap(async (req, res) => {
  const ev = await access.evaluate(req);
  // detrás de Nginx sin TRUST_PROXY=1, todas las conexiones parecen venir del propio servidor (y serían «internas»)
  const proxied = !!req.headers['x-forwarded-for'];
  const proxyWarning = proxied && !req.app.get('trust proxy')
    ? 'El ERP está detrás de un proxy (Nginx) pero no se fía de la IP que le pasa: todas las conexiones parecen internas. Pon TRUST_PROXY=1 en /etc/erp/erp.env y reinicia el servicio.' : null;
  res.json({
    me: { ip: ev.ip, internal: ev.internal, country: ev.country, country_name: ev.country ? access.countryName(ev.country) : null, device: ev.dev ? { id: ev.dev.id, name: ev.dev.name, status: ev.dev.status, ok: ev.devOk } : null },
    proxy_warning: proxyWarning,
    // sin HTTPS, abrir el puerto a Internet dejaría pasar las contraseñas sin cifrar
    https_warning: req.secure ? null : 'Estás usando el ERP por http:// (sin cifrar). Antes de abrir un puerto del router hacia el ERP, activa HTTPS (sudo bash /opt/erp/deploy/https.sh) y abre solo el 443: si no, las contraseñas viajarían sin cifrar por Internet.',
    default_nets: access.DEFAULT_NETS,
    geoip: geoip.status(),
    devices: await access.listDevices(),
    codes: await access.listCodes(),
  });
}));

router.post('/codes', wrap(async (req, res) => {
  const r = await access.createCode(req.user, req.body || {});
  await audit(req, { entity: 'device', action: 'code', summary: `Código para dispositivo de confianza (${r.uses} uso${r.uses > 1 ? 's' : ''}, ${r.days} días)${req.body && req.body.note ? `: ${String(req.body.note).slice(0, 100)}` : ''}` });
  res.status(201).json(r);
}));
router.delete('/codes/:id', wrap(async (req, res) => {
  const { run } = require('../db');
  const r = await run('UPDATE access_codes SET revoked_at = UTC_TIMESTAMP() WHERE id = ? AND revoked_at IS NULL', Number(req.params.id) || 0);
  if (!r.changes) throw httpError(404, 'Código no encontrado o ya anulado');
  await audit(req, { entity: 'device', action: 'code_revoke', summary: `Código de acceso anulado (#${req.params.id})` });
  res.json({ ok: true });
}));

const ACTIONS = { approve: 'aprobado', deny: 'rechazado', revoke: 'retirada la confianza', rename: 'renombrado' };
router.post('/devices/:id/:action(approve|deny|revoke|rename)', wrap(async (req, res) => {
  const d = await access.decide(req.user, req.params.id, req.params.action, req.body || {});
  await audit(req, { entity: 'device', entityId: d.id, action: req.params.action, summary: `Dispositivo ${ACTIONS[req.params.action]}: ${d.name}${d.last_ip ? ` (${d.last_ip})` : ''}` });
  res.json({ ok: true });
}));
/** El administrador hace de confianza el dispositivo desde el que está (para él). */
router.post('/devices/this', wrap(async (req, res) => {
  const c = await access.createCode(req.user, { user_id: req.user.id, days: 1, uses: 1, note: 'Este dispositivo (administrador)' });
  const r = await access.enroll(req, res, { code: c.code, name: (req.body || {}).name });
  res.json(r);
}));

router.post('/geoip/update', wrap(async (req, res) => {
  const st = await geoip.download();
  await audit(req, { entity: 'settings', action: 'update', summary: `Base de países (GeoIP) descargada: ${st.rows} rangos` });
  res.json(st);
}));
router.post('/geoip/upload', express.raw({ type: () => true, limit: '200mb' }), wrap(async (req, res) => {
  if (!req.body || !req.body.length) throw httpError(400, 'Falta el archivo (el CSV de DB-IP «IP to Country Lite», .csv o .csv.gz)');
  const st = await geoip.install(req.body);
  await audit(req, { entity: 'settings', action: 'update', summary: `Base de países (GeoIP) subida a mano: ${st.rows} rangos` });
  res.json(st);
}));
router.get('/geoip/lookup', wrap(async (req, res) => {
  const ip = String(req.query.ip || '').trim();
  const cfg = await access.config(true);
  const c = geoip.country(ip);
  res.json({ ip, internal: access.inNets(ip, cfg.nets), country: c, country_name: c ? access.countryName(c) : null });
}));

router.post('/ldap/test', wrap(async (req, res) => {
  const cfg = await ldap.config();
  try {
    const r = await ldap.testLookup(cfg, String((req.body || {}).username || '').trim());
    res.json({ ok: true, ...r });
  } catch (e) { throw httpError(e.status || 400, e.message); }
}));

// ---------- importar personas del grupo del dominio ----------
router.get('/ldap/members', wrap(async (req, res) => {
  const cfg = await ldap.config();
  try { res.json(await ldap.groupMembers(cfg)); } catch (e) { throw httpError(e.status || 400, e.message); }
}));
router.post('/ldap/import', wrap(async (req, res) => {
  const { get } = require('../db');
  const b = req.body || {};
  const sams = Array.isArray(b.users) ? b.users.map(String).filter(Boolean).slice(0, 500) : [];
  if (!sams.length) throw httpError(400, 'Marca al menos una persona');
  const list = Array.isArray(b.assignments) ? b.assignments : [];
  if (!list.length) throw httpError(400, 'Indica al menos un acceso (empresa y rol)');
  const assignments = [];
  for (const a of list) {
    const company = await get('SELECT id FROM companies WHERE id = ? AND deleted_at IS NULL', Number(a.company_id) || 0);
    const role = await get('SELECT id FROM roles WHERE id = ? AND deleted_at IS NULL', Number(a.role_id) || 0);
    if (!company || !role) throw httpError(400, 'Cada acceso necesita una empresa y un rol válidos');
    const center = a.center_id ? await get('SELECT id FROM centers WHERE id = ? AND company_id = ?', Number(a.center_id) || 0, company.id) : null;
    if (a.center_id && !center) throw httpError(400, 'El centro no es de esa empresa');
    const house = a.house_id ? await get('SELECT id FROM houses WHERE id = ? AND center_id = ?', Number(a.house_id) || 0, center ? center.id : 0) : null;
    if (a.house_id && !house) throw httpError(400, 'La casa no es de ese centro');
    assignments.push({ company_id: company.id, center_id: center ? center.id : null, house_id: house ? house.id : null, role_id: role.id });
  }
  const cfg = await ldap.config();
  let r;
  try { r = await ldap.importMembers(cfg, sams, assignments, req.user, req); } catch (e) { throw httpError(e.status || 400, e.message); }
  res.json(r);
}));

module.exports = router;
