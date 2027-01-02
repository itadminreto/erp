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
    if (v && v.token && !v.disabled) await run('INSERT INTO qr_tokens (token, record_id, field_key) VALUES (?,?,?) ON DUPLICATE KEY UPDATE record_id = VALUES(record_id), field_key = VALUES(field_key)', v.token, recordId, f.key);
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
  if (!field || !data[field.key] || data[field.key].token !== token || data[field.key].disabled) return null; // anulado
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
    // datos que puede enviar (sin su valor actual) y, si tiene, el plan de mantenimiento
    inputs: inputFields(fields, field).map((f) => ({ key: f.key, label: f.label, type: f.type, km: f === kmOf(fields) })),
    plan: inputFields(fields, field).length || field.options.show_plan ? await maintenancePlan(rec, app, fields, data) : null,
  };
}

// ---------- datos que puede enviar quien escanea (p. ej. los km del vehículo), pendientes de aceptar ----------
const INPUT_TYPES = ['number', 'miles', 'decimal', 'importe', 'text', 'textarea', 'date'];
const isNum = (t) => ['number', 'miles', 'decimal', 'importe'].includes(t);
const isNext = (f) => /proxim/.test(f.key);
const kmOf = (fields) => fields.find((f) => !isNext(f) && ['number', 'miles'].includes(f.type) && (f.key === 'km' || /kil[oó]metro/i.test(f.label)));

/** Campos del registro que se pueden enviar desde el QR (los elegidos en el campo, de tipos sencillos). */
function inputFields(fields, field) {
  const keys = Array.isArray(field.options.inputs) ? field.options.inputs : [];
  return keys.map((k) => fields.find((f) => f.key === k)).filter((f) => f && INPUT_TYPES.includes(f.type) && !(f.options && f.options.readonly));
}

/**
 * Plan de mantenimiento del registro (si tiene un subapartado con kilómetros y «próxima», como las Revisiones del
 * vehículo): próxima revisión (fecha y km), lo que toca y los km confirmados.
 */
async function maintenancePlan(rec, app, fields, data) {
  const kmF = kmOf(fields);
  const kids = await all('SELECT * FROM apps WHERE parent_app_id = ? AND active = 1 ORDER BY sort, id', app.id);
  for (const k of kids) {
    const kf = (await all('SELECT * FROM fields WHERE app_id = ? AND active = 1 ORDER BY sort, id', k.id)).map(require('./fields').parseField);
    const ckm = kmOf(kf);
    const nDate = kf.find((f) => isNext(f) && ['date', 'datetime'].includes(f.type));
    const nKm = kf.find((f) => isNext(f) && ['number', 'miles'].includes(f.type));
    const nTodo = kf.find((f) => isNext(f) && f.type === 'multiselect');
    const dateF = kf.find((f) => f.key === 'fecha' && f.type === 'date') || kf.find((f) => ['date', 'datetime'].includes(f.type) && !isNext(f));
    if (!ckm || !(nDate || nKm) || !dateF) continue;
    const rows = (await all('SELECT data FROM records WHERE parent_id = ? AND app_id = ? AND deleted_at IS NULL', rec.id, k.id)).map((r) => JSON.parse(r.data || '{}'))
      .sort((a, b) => String(b[dateF.key] || '').localeCompare(String(a[dateF.key] || '')));
    const last = rows[0] || null;
    const plan = rows.find((r) => (nDate && r[nDate.key]) || (nKm && Number(r[nKm.key])));
    const km = Math.max(kmF ? Number(data[kmF.key]) || 0 : 0, ...rows.map((r) => Number(r[ckm.key]) || 0), 0);
    return {
      name: k.name, km: km || null,
      last_date: last ? String(last[dateF.key] || '').slice(0, 10) || null : null, last_km: last ? Number(last[ckm.key]) || null : null,
      next_date: plan && nDate ? String(plan[nDate.key] || '').slice(0, 10) || null : null,
      next_km: plan && nKm ? Number(plan[nKm.key]) || null : null,
      todo: plan && nTodo && Array.isArray(plan[nTodo.key]) ? plan[nTodo.key].slice(0, 30) : [],
    };
  }
  return null;
}

/**
 * Kilómetros mínimos que se pueden poner desde el QR: los que ya tiene el vehículo (en la ficha o en su última
 * revisión). Devuelve { field, min } o null si el registro no tiene campo de km.
 */
async function kmFloor(rec, app, fields, data) {
  const f = kmOf(fields);
  if (!f) return null;
  let min = Number(data[f.key]) || 0;
  try { const p = await maintenancePlan(rec, app, fields, data); if (p && p.km) min = Math.max(min, p.km); } catch { /* sin plan */ }
  return { field: f, min };
}

/** Pendientes de un registro (para el aviso y la ficha). */
const pendingOf = (recordId) => all("SELECT * FROM qr_inputs WHERE record_id = ? AND status = 'pending' ORDER BY id", recordId);

/**
 * Guarda lo que envía quien escanea (sin aplicarlo) y avisa en la campana a quien puede editar el registro.
 * Límites: 10 envíos por hora desde una conexión y 20 pendientes por registro.
 */
async function submit(hit, body, ip) {
  const httpError = (status, msg) => Object.assign(new Error(msg), { status });
  const { rec, app, fields, field, data } = hit;
  const allowed = inputFields(fields, field);
  if (!allowed.length) throw httpError(400, 'Este código no admite enviar datos');
  const vals = (body && typeof body.values === 'object' && body.values) || {};
  const out = {};
  for (const f of allowed) {
    let v = vals[f.key];
    if (v === undefined || v === null || String(v).trim() === '') continue;
    v = String(v).trim();
    if (isNum(f.type)) {
      const n = Number(v.replace(/\s|€/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
      if (!Number.isFinite(n) || n < 0 || n > 99999999) throw httpError(400, `${f.label}: escribe un número válido`);
      out[f.key] = ['decimal', 'importe'].includes(f.type) ? Math.round(n * 100) / 100 : Math.round(n);
    } else if (f.type === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(new Date(v + 'T12:00:00'))) throw httpError(400, `${f.label}: fecha no válida`);
      out[f.key] = v;
    } else out[f.key] = v.slice(0, f.type === 'textarea' ? 1000 : 200);
  }
  if (!Object.keys(out).length) throw httpError(400, 'Escribe al menos un dato');
  // los km no pueden bajar: ni menos de los que tiene la ficha ni de los de su última revisión
  const floor = await kmFloor(rec, app, fields, data);
  if (floor && floor.field.key in out && out[floor.field.key] < floor.min) {
    throw httpError(400, `No puede tener menos kilómetros de los que ya tenía (${floor.min.toLocaleString('es-ES', { useGrouping: 'always' })} km). Revisa el cuentakilómetros.`);
  }
  const recent = await get('SELECT COUNT(*) n FROM qr_inputs WHERE ip = ? AND created_at > UTC_TIMESTAMP() - INTERVAL 1 HOUR', ip || '');
  if (Number(recent.n) >= 10) throw httpError(429, 'Demasiados envíos desde esta conexión. Inténtalo más tarde.');
  const pend = await pendingOf(rec.id);
  if (pend.length >= 20) throw httpError(429, 'Ya hay muchos datos pendientes de revisar para este código. Inténtalo más tarde.');
  if (pend.some((p) => p.data === JSON.stringify(out))) return { ok: true, duplicate: true };
  const note = String((body && body.note) || '').trim().slice(0, 500);
  const sender = String((body && body.name) || '').trim().slice(0, 120);
  const id = Number((await run('INSERT INTO qr_inputs (record_id, app_id, company_id, field_key, data, note, sender, ip, created_at) VALUES (?,?,?,?,?,?,?,?,UTC_TIMESTAMP())',
    rec.id, app.id, rec.company_id, field.key, JSON.stringify(out), note || null, sender || null, ip || null)).lastInsertRowid);
  // aviso: a quien puede editar el registro en su centro (según sus roles)
  try {
    const { notify, usersWith, canSeeRecord } = require('./notify');
    const { toText } = require('./fields');
    const title = app.title_field ? String(toText(fields.find((f) => f.key === app.title_field) || { type: 'text' }, data[app.title_field]) || '') : '';
    const what = allowed.filter((f) => f.key in out).map((f) => `${f.label}: ${isNum(f.type) ? Number(out[f.key]).toLocaleString('es-ES') : out[f.key]}`).join(' · ');
    const ids = await canSeeRecord(await usersWith(app.id, rec.company_id, rec.center_id, 'edit'), app.id, rec.company_id, rec.id);
    await notify(ids, { company_id: rec.company_id, app_id: app.id, record_id: rec.id, kind: 'qr',
      title: `Dato por confirmar: ${title || `${app.name} Nº ${rec.number}`}`,
      body: `${what} · enviado desde el código QR${sender ? ` por ${sender}` : ''}${note ? ` · «${note}»` : ''}`, link_app: app.key, link_record: rec.id });
  } catch (e) { console.warn('Avisos (QR):', e.message); }
  return { ok: true, id };
}

module.exports = { TOKEN_RE, fill, index, urlFor, png, lookup, publicView, newPin, INPUT_TYPES, inputFields, maintenancePlan, pendingOf, submit, kmFloor };
