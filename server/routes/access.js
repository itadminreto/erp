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

// ---------- Enlaces activos: todo lo que da acceso a datos del ERP sin entrar con usuario y contraseña ----------
// (contraseñas enviadas por enlace, páginas públicas de los códigos QR y claves de API; los códigos de acceso van aparte)
const { all, get, run } = require('../db');
const apikeys = require('../apikeys');
const titleOf = (r) => { try { const d = JSON.parse(r.data || '{}'); return String(d[r.title_field] ?? '').slice(0, 120); } catch { return ''; } };
async function links() {
  const shares = (await all(`SELECT s.code, s.record_id, s.field_key, s.created_at, s.expires_at, s.max_views, s.views, u.name created_by_name,
      r.number, r.data, r.company_id, co.name company_name, a.key app_key, a.name app_name, a.icon app_icon, a.title_field, f.label field_label
    FROM share_links s JOIN records r ON r.id = s.record_id AND r.deleted_at IS NULL JOIN apps a ON a.id = r.app_id
    LEFT JOIN fields f ON f.app_id = a.id AND f.\`key\` = s.field_key LEFT JOIN users u ON u.id = s.created_by
    LEFT JOIN companies co ON co.id = r.company_id
    WHERE s.expires_at > UTC_TIMESTAMP() AND s.views < s.max_views ORDER BY s.created_at DESC`))
    .map(({ data, title_field, ...r }) => ({ ...r, title: titleOf({ data, title_field }) }));
  const qrs = (await all(`SELECT t.token, t.record_id, t.field_key, t.created_at, r.number, r.data, r.company_id, co.name company_name,
      a.key app_key, a.name app_name, a.icon app_icon, a.title_field, f.label field_label, f.options,
      (SELECT COUNT(*) FROM qr_inputs i WHERE i.record_id = r.id AND i.status = 'pending') pending
    FROM qr_tokens t JOIN records r ON r.id = t.record_id AND r.deleted_at IS NULL JOIN apps a ON a.id = r.app_id AND a.active = 1
    JOIN fields f ON f.app_id = a.id AND f.\`key\` = t.field_key AND f.type = 'qr' AND f.active = 1
    LEFT JOIN companies co ON co.id = r.company_id ORDER BY a.name, r.number DESC LIMIT 5000`))
    .map(({ data, title_field, options, token, ...r }) => {
      let o = {}; try { o = JSON.parse(options || '{}'); } catch { o = {}; }
      return { ...r, id: `${r.record_id}:${r.field_key}`, token_end: String(token).slice(-4), title: titleOf({ data, title_field }), protected: !!o.protect, accepts_input: !!(o.inputs && o.inputs.length), pending: Number(r.pending || 0) };
    });
  const keys = (await apikeys.list()).filter((k) => k.active);
  return { shares, qrs, keys };
}
router.get('/links', wrap(async (req, res) => res.json(await links())));
/** Quita un enlace de contraseña (o todos con code = «todos»). */
router.delete('/links/share/:code', wrap(async (req, res) => {
  const all_ = req.params.code === 'todos';
  const r = all_ ? await run('DELETE FROM share_links WHERE expires_at > UTC_TIMESTAMP() AND views < max_views')
    : await run('DELETE FROM share_links WHERE code = ?', String(req.params.code).toUpperCase());
  if (!r.changes && !all_) throw httpError(404, 'El enlace ya no existe');
  await audit(req, { entity: 'record', action: 'share_revoke', summary: all_ ? `Quitados todos los enlaces de contraseña activos (${r.changes})` : `Quitado el enlace de contraseña ${req.params.code}` });
  res.json({ ok: true, removed: r.changes });
}));
/**
 * Anula el código QR de un registro: deja de tener página pública (el impreso ya no abre nada) y sale de la lista.
 * Se vuelve a activar desde la ficha («Activar con un código nuevo»), con otro código que habrá que imprimir.
 */
async function revokeQr(req, recordId, fieldKey) {
  const qr = require('../qr');
  const rec = await get('SELECT * FROM records WHERE id = ? AND deleted_at IS NULL', Number(recordId) || 0);
  if (!rec) throw httpError(404, 'Registro no encontrado');
  const app = await get('SELECT id, name FROM apps WHERE id = ?', rec.app_id);
  const fields = (await all('SELECT * FROM fields WHERE app_id = ? AND active = 1', rec.app_id)).map(require('../fields').parseField);
  const f = fields.find((x) => x.key === fieldKey && x.type === 'qr');
  if (!f) throw httpError(404, 'Campo de código QR no encontrado');
  const data = JSON.parse(rec.data || '{}');
  const cur = data[f.key] && typeof data[f.key] === 'object' ? data[f.key] : {};
  data[f.key] = { ...cur, disabled: true, disabled_at: new Date().toISOString() };
  await run('UPDATE records SET data = ?, updated_at = UTC_TIMESTAMP(), updated_by = ? WHERE id = ?', JSON.stringify(data), req.user.id, rec.id);
  await qr.index(rec.id, fields, data);
  await audit(req, { entity: 'record', entityId: rec.id, appId: app.id, companyId: rec.company_id, action: 'qr_revoke', summary: `Código QR anulado (${f.label}) en ${app.name} Nº ${rec.number}: ya no tiene página pública` });
}
router.post('/links/qr/:recordId/:fieldKey/revoke', wrap(async (req, res) => {
  await revokeQr(req, req.params.recordId, req.params.fieldKey);
  res.json({ ok: true });
}));
/** Anula varios a la vez: los indicados ({ items: [{ record_id, field_key }] }) o, con { all: true }, todos. */
router.post('/links/qr/revoke-all', wrap(async (req, res) => {
  const b = req.body || {};
  const items = b.all === true ? await all('SELECT record_id, field_key FROM qr_tokens')
    : (Array.isArray(b.items) ? b.items : []).slice(0, 10000);
  let n = 0;
  for (const it of items) { try { await revokeQr(req, it.record_id, String(it.field_key || '')); n++; } catch { /* ya no existe */ } }
  res.json({ ok: true, revoked: n });
}));
/** Anula todos los códigos de acceso que aún valen. */
router.delete('/links/codes', wrap(async (req, res) => {
  const r = await run('UPDATE access_codes SET revoked_at = UTC_TIMESTAMP() WHERE revoked_at IS NULL AND uses < max_uses AND expires_at > UTC_TIMESTAMP()');
  await audit(req, { entity: 'device', action: 'code_revoke', summary: `Anulados todos los códigos de acceso activos (${r.changes})` });
  res.json({ ok: true, revoked: r.changes });
}));
router.delete('/links/key/:id', wrap(async (req, res) => {
  await apikeys.revoke(req.params.id);
  await audit(req, { entity: 'api_key', entityId: Number(req.params.id), action: 'revoke', summary: `Clave de API revocada (#${req.params.id})` });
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
