'use strict';
// Campo «Código QR»: cada registro lleva un código propio (se genera solo). Al escanearlo, el cliente ve en una página
// pública los datos que se elijan del registro (estado, fechas…). Con «Proteger con código», además tiene que escribir
// un código de 6 cifras que va impreso junto al QR en el parte que se le entrega.
const crypto = require('crypto');
const QRCode = require('qrcode');
const { all, get, run } = require('./db');
const { getSetting } = require('./mailer');

const TOKEN_RE = /^[A-Za-z0-9_-]{20,40}$/;
const newToken = () => crypto.randomBytes(16).toString('base64url'); // 22 caracteres
const newPin = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');

/** Valor nuevo (o completado) del campo: { token, pin? }. */
function fill(field, prev, regenerate = false) {
  const v = !regenerate && prev && typeof prev === 'object' && TOKEN_RE.test(prev.token || '') ? { ...prev } : { token: newToken() };
  if (field.options && field.options.protect) { if (regenerate || !/^\d{6}$/.test(v.pin || '')) v.pin = newPin(); } else delete v.pin;
  return v;
}

/** Guarda (o actualiza) los códigos de un registro en el índice para encontrarlo al escanear. */
async function index(recordId, fields, data) {
  for (const f of fields.filter((x) => x.type === 'qr')) {
    const v = data[f.key];
    await run('DELETE FROM qr_tokens WHERE record_id = ? AND field_key = ?', recordId, f.key);
    if (v && v.token) await run('INSERT INTO qr_tokens (token, record_id, field_key) VALUES (?,?,?) ON DUPLICATE KEY UPDATE record_id = VALUES(record_id), field_key = VALUES(field_key)', v.token, recordId, f.key);
  }
}

async function baseUrl(req) {
  const s = (await getSetting('public_url')) || process.env.PUBLIC_URL;
  return s ? s.replace(/\/$/, '') : `${req.protocol}://${req.get('host')}`;
}
const urlFor = async (req, token) => `${await baseUrl(req)}/qr/${token}`;

/** Imagen PNG del QR (con margen, para imprimir). */
const png = (text) => QRCode.toBuffer(text, { type: 'png', errorCorrectionLevel: 'M', margin: 2, scale: 8 });

/** Registro y campo de un código escaneado (o null). */
async function lookup(token) {
  if (!TOKEN_RE.test(String(token || ''))) return null;
  const t = await get('SELECT * FROM qr_tokens WHERE token = ?', token);
  if (!t) return null;
  const rec = await get('SELECT * FROM records WHERE id = ? AND deleted_at IS NULL', t.record_id);
  if (!rec) return null;
  const app = await get('SELECT * FROM apps WHERE id = ? AND active = 1', rec.app_id);
  if (!app) return null;
  const fields = (await all('SELECT * FROM fields WHERE app_id = ? AND active = 1 ORDER BY sort, id', app.id)).map(require('./fields').parseField);
  const field = fields.find((f) => f.key === t.field_key && f.type === 'qr');
  const data = JSON.parse(rec.data || '{}');
  if (!field || !data[field.key] || data[field.key].token !== token) return null;
  return { rec, app, fields, field, data };
}

/** Datos que se enseñan al escanear: los elegidos en el campo o, si no, el título, el estado y las fechas. */
async function publicView(hit) {
  const { rec, app, fields, field, data } = hit;
  const NEVER = ['password', 'signature', 'image', 'file', 'qr', 'iban', 'docid'];
  let keys = Array.isArray(field.options.public_fields) && field.options.public_fields.length ? field.options.public_fields
    : fields.filter((f) => f.key === app.title_field || f.key === app.status_field || ['date', 'datetime'].includes(f.type)).map((f) => f.key);
  keys = keys.filter((k) => fields.some((f) => f.key === k && !NEVER.includes(f.type)));
  const { toText } = require('./fields');
  const users = Object.fromEntries((await all('SELECT id, name FROM users')).map((u) => [u.id, u]));
  const centers = Object.fromEntries((await all('SELECT id, name FROM centers WHERE company_id = ?', rec.company_id)).map((c) => [c.id, c]));
  const groups = Object.fromEntries((await all('SELECT id, name FROM work_groups')).map((g) => [g.id, g]));
  const company = await get('SELECT id, name, phone, email, (logo IS NOT NULL) has_logo FROM companies WHERE id = ?', rec.company_id);
  const closed = (() => { try { return JSON.parse(app.closed_values || '[]').map((x) => String(x).toLowerCase()); } catch { return []; } })();
  const status = app.status_field ? String(data[app.status_field] || '') : '';
  return {
    company: company ? { name: company.name, phone: company.phone, email: company.email, logo: company.has_logo ? `/api/public/qr/${hit.data[field.key].token}/logo` : null } : null,
    app: { name: app.name, icon: app.icon, color: app.color }, number: rec.number,
    title: app.title_field ? String(toText(fields.find((f) => f.key === app.title_field) || { type: 'text' }, data[app.title_field]) || '') : '',
    status, closed: !!status && closed.includes(status.toLowerCase()),
    created_at: rec.created_at, updated_at: rec.updated_at,
    fields: keys.filter((k) => k !== app.title_field && k !== app.status_field).map((k) => { const f = fields.find((x) => x.key === k); return { label: f.label, value: String(toText(f, data[k], users, groups, centers) ?? '') }; }).filter((x) => x.value),
  };
}

module.exports = { TOKEN_RE, fill, index, urlFor, png, lookup, publicView, newPin };
