'use strict';
// Lectura del correo: el ERP mira cada pocos minutos los buzones de los usuarios (Microsoft 365 o Google Workspace, con
// una app de empresa autorizada por su administrador) y, según las reglas de cada buzón (remitente, asunto, texto,
// adjunto PDF), hace una acción: guardar una multa en Documentos del vehículo, poner los datos de una ITV o de una póliza
// de seguro en la ficha del vehículo, o solo avisar en la campana.
// Solo lee (permisos de lectura): no borra, no mueve y no marca los correos como leídos.
// Las acciones se hacen COMO el usuario del buzón (internal.js): con sus permisos, sus avisos y su auditoría.
const crypto = require('crypto');
const { all, get, run } = require('./db');
const { encrypt, decrypt } = require('./crypto');

const ACTIONS = {
  multa: 'Multa de tráfico → Documentos del vehículo (y su aviso)',
  itv: 'Informe de la ITV → ficha del vehículo y Documentos',
  poliza: 'Póliza del seguro → ficha del vehículo y Documentos',
  proveedor: 'Facturas y documentos → su proveedor y su empresa (reconoce el tipo y a quién va)',
  adjunto: 'Guardar el adjunto en una ficha (p. ej. la factura en su proveedor)',
  aviso: 'Solo avisar en la campana',
};
const FIND = { from: 'La ficha cuyo correo es el del remitente (o su dominio)', nif: 'La ficha cuyo CIF / NIF aparece en el adjunto o en el correo', fixed: 'Siempre la misma ficha' };
const MAX_ATT = 5;
const PROVIDERS = { m365: 'Microsoft 365', google: 'Google Workspace' };
const MASK = '••••••••';
const MAX_PER_RUN = 25;
const MAX_PDF = 3;
const MAX_PDF_BYTES = 15 * 1024 * 1024;

const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const sqlDt = (d) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
const asDate = (v) => (v instanceof Date ? v : new Date(String(v).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(v)) ? '' : 'Z')));
const dmy = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const eur = (n) => `${Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const KEY_OK = /^[a-z][a-z0-9_]{0,49}$/;

// direcciones de los servicios (se pueden cambiar solo para las pruebas automáticas)
const URLS = () => ({
  msLogin: (process.env.MAIL_MS_LOGIN_URL || 'https://login.microsoftonline.com').replace(/\/$/, ''),
  graph: (process.env.MAIL_MS_GRAPH_URL || 'https://graph.microsoft.com').replace(/\/$/, ''),
  gToken: process.env.MAIL_GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
  gmail: (process.env.MAIL_GOOGLE_API_URL || 'https://gmail.googleapis.com').replace(/\/$/, ''),
});

// ---------- conexión de la empresa ----------
async function connOf(companyId) {
  const r = await get('SELECT * FROM mail_connect WHERE company_id = ?', companyId);
  if (!r) return null;
  let secret = '';
  try { secret = r.secret ? decrypt(r.secret) : ''; } catch { secret = ''; }
  let sa = null;
  if (r.provider === 'google') { try { sa = JSON.parse(secret || 'null'); } catch { sa = null; } }
  return { ...r, secret: r.provider === 'm365' ? secret : '', sa };
}
function connView(c) {
  if (!c) return { provider: '', tenant_id: '', client_id: '', secret: '', interval_min: 5, active: true };
  return {
    provider: c.provider, tenant_id: c.tenant_id || '', client_id: c.client_id || '', interval_min: c.interval_min, active: !!c.active,
    secret: (c.provider === 'm365' ? c.secret : c.sa) ? MASK : '', client_email: c.sa ? c.sa.client_email : '', updated_at: c.updated_at,
  };
}
async function saveConn(companyId, b, userId) {
  const provider = String(b.provider || '');
  if (!provider) { await run('DELETE FROM mail_connect WHERE company_id = ?', companyId); tokens.clear(); return null; }
  if (!PROVIDERS[provider]) throw httpError(400, 'Elige Microsoft 365 o Google Workspace');
  const before = await connOf(companyId);
  const interval = Math.min(120, Math.max(2, Math.round(Number(b.interval_min) || 5)));
  const active = b.active === false || b.active === 0 ? 0 : 1;
  let tenant = null; let client = null; let secret = null;
  if (provider === 'm365') {
    tenant = String(b.tenant_id || '').trim();
    client = String(b.client_id || '').trim();
    if (!/^[A-Za-z0-9.-]{3,100}$/.test(tenant)) throw httpError(400, 'Id. de inquilino (tenant) no válido: es un código como 72f988bf-86f1-41af-91ab-2d7cd011db47 o el dominio (empresa.onmicrosoft.com)');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(client)) throw httpError(400, 'Id. de la aplicación (cliente) no válido: es un código como 1b2c3d4e-…');
    const s = typeof b.secret === 'string' ? b.secret.trim() : '';
    if (s && s !== MASK) secret = encrypt(s);
    else if (before && before.provider === 'm365' && before.secret) secret = encrypt(before.secret);
    else throw httpError(400, 'Falta el secreto de la aplicación (el «valor» del secreto de cliente)');
  } else {
    const s = typeof b.secret === 'string' ? b.secret.trim() : '';
    let sa = null;
    if (s && s !== MASK) {
      try { sa = JSON.parse(s); } catch { throw httpError(400, 'Pega el archivo JSON de la clave de la cuenta de servicio, entero (empieza por «{»)'); }
      if (!sa || sa.type !== 'service_account' || !/@/.test(sa.client_email || '') || !/BEGIN [A-Z ]*PRIVATE KEY/.test(sa.private_key || '')) {
        throw httpError(400, 'Ese JSON no es la clave de una cuenta de servicio de Google (falta client_email o private_key)');
      }
      try { crypto.createPrivateKey(sa.private_key); } catch { throw httpError(400, 'La clave privada del JSON no es válida'); }
      sa = { client_email: sa.client_email, private_key: sa.private_key, client_id: sa.client_id || '' };
    } else if (before && before.provider === 'google' && before.sa) sa = before.sa;
    else throw httpError(400, 'Falta la clave de la cuenta de servicio (el archivo JSON)');
    secret = encrypt(JSON.stringify(sa));
    client = sa.client_id ? String(sa.client_id).slice(0, 300) : null;
  }
  await run(`INSERT INTO mail_connect (company_id, provider, tenant_id, client_id, secret, interval_min, active, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,UTC_TIMESTAMP())
    ON DUPLICATE KEY UPDATE provider = VALUES(provider), tenant_id = VALUES(tenant_id), client_id = VALUES(client_id), secret = VALUES(secret),
    interval_min = VALUES(interval_min), active = VALUES(active), updated_by = VALUES(updated_by), updated_at = UTC_TIMESTAMP()`,
  companyId, provider, tenant, client, secret, interval, active, userId || null);
  tokens.clear();
  return connOf(companyId);
}

// ---------- acceso a los servicios ----------
const tokens = new Map(); // clave → { token, exp }

async function jfetch(url, opts, what) {
  let r;
  try { r = await fetch(url, { ...opts, signal: AbortSignal.timeout(30e3) }); } catch (e) {
    throw httpError(502, `No se puede conectar con ${what} (${e.cause && e.cause.code ? e.cause.code : e.message}). ¿Tiene el servidor salida a Internet?`);
  }
  const text = await r.text();
  let j = {}; try { j = text ? JSON.parse(text) : {}; } catch { j = {}; }
  if (!r.ok) {
    const e = httpError(r.status >= 500 ? 502 : 400, '');
    e.remote = { status: r.status, code: (j.error && (j.error.code || j.error)) || '', msg: (j.error && j.error.message) || j.error_description || '' };
    throw e;
  }
  return j;
}

async function msToken(conn) {
  const k = `ms:${conn.company_id}`;
  const c = tokens.get(k);
  if (c && c.exp > Date.now() + 60e3) return c.token;
  const u = URLS();
  try {
    const j = await jfetch(`${u.msLogin}/${encodeURIComponent(conn.tenant_id)}/oauth2/v2.0/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: conn.client_id, client_secret: conn.secret, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }).toString(),
    }, 'Microsoft 365');
    tokens.set(k, { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 });
    return j.access_token;
  } catch (e) {
    if (!e.remote) throw e;
    const m = String(e.remote.msg || '');
    const why = /AADSTS7000215|AADSTS7000222/.test(m) ? 'el secreto de la aplicación no es correcto o ha caducado'
      : /AADSTS700016/.test(m) ? 'no existe una aplicación con ese id. en ese inquilino'
        : /AADSTS90002|AADSTS900023/.test(m) ? 'el id. de inquilino (tenant) no es correcto'
          : m.split(/\r?\n/)[0].slice(0, 200) || `error ${e.remote.status}`;
    throw httpError(400, `Microsoft 365 no acepta la conexión: ${why}`);
  }
}

function jwt(sa, sub, aud) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' });
  const claims = b64({ iss: sa.client_email, sub, scope: 'https://www.googleapis.com/auth/gmail.readonly', aud, iat: now, exp: now + 3600 });
  const sig = crypto.createSign('RSA-SHA256').update(`${head}.${claims}`).sign(sa.private_key).toString('base64url');
  return `${head}.${claims}.${sig}`;
}
async function gToken(conn, address) {
  const k = `g:${conn.company_id}:${address}`;
  const c = tokens.get(k);
  if (c && c.exp > Date.now() + 60e3) return c.token;
  const u = URLS();
  try {
    const j = await jfetch(u.gToken, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt(conn.sa, address, 'https://oauth2.googleapis.com/token') }).toString(),
    }, 'Google');
    tokens.set(k, { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 });
    return j.access_token;
  } catch (e) {
    if (!e.remote) throw e;
    const code = String(e.remote.code || '');
    const why = code === 'unauthorized_client' ? 'falta autorizar la cuenta de servicio en la consola de administración de Google (delegación de todo el dominio con el permiso https://www.googleapis.com/auth/gmail.readonly)'
      : code === 'invalid_grant' ? `el buzón ${address} no existe en Google Workspace o no se puede usar (¿está bien escrito?)`
        : `${code} ${e.remote.msg || ''}`.trim().slice(0, 200) || `error ${e.remote.status}`;
    throw httpError(400, `Google no acepta la conexión: ${why}`);
  }
}

function mailboxError(conn, address, e) {
  if (!e.remote) return e;
  const st = e.remote.status;
  if (conn.provider === 'm365') {
    if (st === 403 || st === 401) return httpError(400, `Sin permiso para leer el buzón ${address}: la aplicación necesita el permiso «Mail.Read» de tipo aplicación, con el consentimiento del administrador (y, si hay una directiva de acceso, que incluya este buzón)`);
    if (st === 404) return httpError(400, `El buzón ${address} no existe en Microsoft 365 (o no tiene buzón de correo)`);
  } else {
    if (st === 403 || st === 401) return httpError(400, `Sin permiso para leer el buzón ${address} en Google: revisa la delegación de todo el dominio (permiso gmail.readonly) y que la API de Gmail esté activada en el proyecto`);
    if (st === 400 && /precondition|failedPrecondition/i.test(`${e.remote.code} ${e.remote.msg}`)) return httpError(400, `El buzón ${address} no tiene Gmail activado`);
  }
  return httpError(502, `Error al leer el buzón ${address} (${st}${e.remote.msg ? `: ${String(e.remote.msg).slice(0, 150)}` : ''})`);
}

const isPdf = (a) => /pdf/i.test(a.mime || '') || /\.pdf$/i.test(a.name || '');

/** Correos de la bandeja de entrada recibidos desde «since» (los más antiguos primero, como mucho 25). */
async function listMessages(conn, address, since) {
  const u = URLS();
  try {
    if (conn.provider === 'm365') {
      const auth = { Authorization: `Bearer ${await msToken(conn)}` };
      const box = `${u.graph}/v1.0/users/${encodeURIComponent(address)}`;
      const q = new URLSearchParams({ $filter: `receivedDateTime ge ${new Date(since).toISOString()}`, $orderby: 'receivedDateTime asc', $top: String(MAX_PER_RUN),
        $select: 'id,subject,from,receivedDateTime,hasAttachments,body' });
      const j = await jfetch(`${box}/mailFolders/inbox/messages?${q}`, { headers: { ...auth, Prefer: 'outlook.body-content-type="text"' } }, 'Microsoft 365');
      const out = [];
      for (const m of j.value || []) {
        let atts = [];
        if (m.hasAttachments) {
          const a = await jfetch(`${box}/messages/${encodeURIComponent(m.id)}/attachments?$select=id,name,contentType,size`, { headers: auth }, 'Microsoft 365');
          atts = (a.value || []).filter((x) => !x.isInline).map((x) => ({ id: x.id, name: x.name || '', mime: x.contentType || '', size: Number(x.size) || 0 }));
        }
        const from = (m.from && m.from.emailAddress) || {};
        out.push({ id: m.id, from: String(from.address || '').toLowerCase(), from_name: from.name || '', subject: m.subject || '', received_at: new Date(m.receivedDateTime),
          text: String((m.body && m.body.content) || '').slice(0, 20000), attachments: atts });
      }
      return out;
    }
    // Google: la búsqueda es por segundos («after:») y devuelve primero los más nuevos
    const auth = { Authorization: `Bearer ${await gToken(conn, address)}` };
    const base = `${u.gmail}/gmail/v1/users/me/messages`;
    const ids = [];
    let page = '';
    for (let i = 0; i < 4; i++) {
      const q = new URLSearchParams({ q: `in:inbox after:${Math.floor(new Date(since).getTime() / 1000) - 1}`, maxResults: String(MAX_PER_RUN) });
      if (page) q.set('pageToken', page);
      const j = await jfetch(`${base}?${q}`, { headers: auth }, 'Google');
      ids.push(...(j.messages || []).map((m) => m.id));
      page = j.nextPageToken || '';
      if (!page) break;
    }
    const out = [];
    for (const id of ids) {
      const m = await jfetch(`${base}/${encodeURIComponent(id)}?format=full`, { headers: auth }, 'Google');
      const at = new Date(Number(m.internalDate) || 0);
      if (at < new Date(since)) continue;
      const hdr = (n) => ((m.payload && m.payload.headers) || []).find((x) => String(x.name).toLowerCase() === n);
      const fromH = String((hdr('from') || {}).value || '');
      const fm = fromH.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>/);
      let text = ''; let html = '';
      const atts = [];
      const walk = (p) => {
        if (!p) return;
        if (p.filename && p.body && p.body.attachmentId) atts.push({ id: p.body.attachmentId, name: p.filename, mime: p.mimeType || '', size: Number(p.body.size) || 0 });
        else if (p.mimeType === 'text/plain' && p.body && p.body.data && !text) text = Buffer.from(p.body.data, 'base64url').toString('utf8');
        else if (p.mimeType === 'text/html' && p.body && p.body.data && !html) html = Buffer.from(p.body.data, 'base64url').toString('utf8');
        (p.parts || []).forEach(walk);
      };
      walk(m.payload);
      if (!text && html) text = html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
      out.push({ id, from: String(fm ? fm[2] : fromH).trim().toLowerCase(), from_name: fm ? fm[1].trim() : '', subject: String((hdr('subject') || {}).value || ''),
        received_at: at, text: text.slice(0, 20000), attachments: atts });
    }
    return out.sort((a, b) => a.received_at - b.received_at).slice(0, MAX_PER_RUN);
  } catch (e) { throw mailboxError(conn, address, e); }
}

/** Contenido de un adjunto. */
async function attachment(conn, address, msgId, att) {
  const u = URLS();
  if (att.size > MAX_PDF_BYTES) throw httpError(400, `«${att.name}» es demasiado grande (más de 15 MB)`);
  try {
    if (conn.provider === 'm365') {
      const j = await jfetch(`${u.graph}/v1.0/users/${encodeURIComponent(address)}/messages/${encodeURIComponent(msgId)}/attachments/${encodeURIComponent(att.id)}`,
        { headers: { Authorization: `Bearer ${await msToken(conn)}` } }, 'Microsoft 365');
      return Buffer.from(String(j.contentBytes || ''), 'base64');
    }
    const j = await jfetch(`${u.gmail}/gmail/v1/users/me/messages/${encodeURIComponent(msgId)}/attachments/${encodeURIComponent(att.id)}`,
      { headers: { Authorization: `Bearer ${await gToken(conn, address)}` } }, 'Google');
    return Buffer.from(String(j.data || ''), 'base64url');
  } catch (e) { throw mailboxError(conn, address, e); }
}

/** Prueba de la conexión con un buzón: cuántos correos hay en los últimos 7 días (sin enseñar su contenido). */
async function testConn(companyId, address) {
  const conn = await connOf(companyId);
  if (!conn) throw httpError(400, 'Guarda primero la conexión');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(address || ''))) throw httpError(400, 'Escribe un buzón para probar (p. ej. multas@tuempresa.org)');
  const list = await listMessages(conn, String(address).trim().toLowerCase(), Date.now() - 7 * 86400e3);
  return { ok: true, provider: PROVIDERS[conn.provider], count: list.length, more: list.length >= MAX_PER_RUN };
}

// ---------- reglas ----------
const terms = (s) => String(s || '').split(/[,;\n]/).map((x) => fold(x).trim()).filter(Boolean);
function ruleMatches(rule, msg) {
  const from = terms(rule.match_from); const subj = terms(rule.match_subject); const txt = terms(rule.match_text);
  if (!from.length && !subj.length && !txt.length && !rule.need_pdf) return false; // una regla sin condiciones no hace nada
  if (from.length && !from.some((t) => fold(`${msg.from_name} <${msg.from}>`).includes(t))) return false;
  if (subj.length && !subj.some((t) => fold(msg.subject).includes(t))) return false;
  if (txt.length && !txt.some((t) => fold(`${msg.subject}\n${msg.text}`).includes(t))) return false;
  if (rule.need_pdf && !msg.attachments.some(isPdf)) return false;
  return true;
}
function cleanRule(b) {
  const s = (v, n = 500) => String(v || '').trim().slice(0, n) || null;
  const action = String(b.action || '');
  if (!ACTIONS[action]) throw httpError(400, 'Elige qué hacer con el correo');
  const r = { name: s(b.name, 120), match_from: s(b.match_from), match_subject: s(b.match_subject), match_text: s(b.match_text),
    need_pdf: b.need_pdf ? 1 : 0, action, active: b.active === false || b.active === 0 ? 0 : 1, sort: Math.round(Number(b.sort) || 0),
    notify_users: JSON.stringify([...new Set((Array.isArray(b.notify_users) ? b.notify_users : []).map(Number).filter((x) => x > 0))].slice(0, 50)) };
  if (!r.name) throw httpError(400, 'Ponle un nombre a la regla (p. ej. «Multas de la DGT»)');
  if (!r.match_from && !r.match_subject && !r.match_text && !r.need_pdf) throw httpError(400, 'Pon al menos una condición: remitente, asunto, texto o «con un PDF adjunto»');
  if (['multa', 'itv', 'poliza'].includes(action)) r.need_pdf = 1; // estas acciones leen el PDF
  r.target = null;
  if (action === 'proveedor') {
    const t = typeof b.target === 'string' ? (() => { try { return JSON.parse(b.target); } catch { return {}; } })() : (b.target || {});
    r.target = JSON.stringify({ missing: t.missing === 'create' ? 'create' : 'ask', only_invoices: !!t.only_invoices });
  }
  if (action === 'adjunto') {
    const t = typeof b.target === 'string' ? (() => { try { return JSON.parse(b.target); } catch { return {}; } })() : (b.target || {});
    const app_id = Math.round(Number(t.app_id) || 0);
    if (!app_id) throw httpError(400, 'Elige en qué aplicación se guarda el adjunto (p. ej. Proveedores)');
    const find = FIND[t.find] ? t.find : 'from';
    const record_id = find === 'fixed' ? Math.round(Number(t.record_id) || 0) : null;
    if (find === 'fixed' && !record_id) throw httpError(400, 'Elige la ficha en la que se guarda siempre');
    const dest = /^(child:\d+|field:[a-z][a-z0-9_]{0,49}|newfield)$/.test(String(t.dest || '')) ? String(t.dest) : '';
    if (!dest) throw httpError(400, 'Elige dónde se guarda el adjunto dentro de la ficha (un apartado de documentos o un campo de archivos)');
    r.target = JSON.stringify({ app_id, find, record_id, dest, tipo: String(t.tipo || '').trim().slice(0, 100) || null, only_pdf: t.only_pdf === false ? false : true });
  }
  return r;
}
const targetOf = (rule) => { try { return JSON.parse(rule.target || 'null'); } catch { return null; } };

/** Para el editor de reglas: cada aplicación con dónde puede ir un adjunto (apartados con archivos y campos de archivos). */
async function targetApps() {
  const apps = await all('SELECT id, `key`, name, icon FROM apps WHERE active = 1 AND parent_app_id IS NULL ORDER BY sort, name');
  const out = [];
  for (const a of apps) {
    const fs = (await fieldsOf(a.id)).filter((f) => f.active !== 0);
    const dests = fs.filter((f) => f.type === 'file').map((f) => ({ id: `field:${f.key}`, label: `Campo «${f.label}» de la ficha`, tipos: [] }));
    for (const k of await all('SELECT id, `key`, name FROM apps WHERE parent_app_id = ? AND active = 1 ORDER BY sort, id', a.id)) {
      const kf = (await fieldsOf(k.id)).filter((f) => f.active !== 0);
      if (!kf.some((f) => f.type === 'file')) continue;
      const tipoF = kf.find((f) => f.type === 'select' && /tipo|clase|categ/i.test(`${f.key} ${f.label}`));
      const opts = tipoF ? ((tipoF.options && tipoF.options.choices) || tipoF.choices || []).map((c) => (typeof c === 'string' ? c : c.value || c.label)).filter(Boolean) : [];
      dests.unshift({ id: `child:${k.id}`, label: `Apartado «${k.name}»`, tipos: opts, tipo_label: tipoF ? tipoF.label : null });
    }
    // sin sitio para documentos (p. ej. Proveedores recién creada): se le puede añadir un campo «Documentos» al guardar la regla
    if (!fs.some((f) => f.type === 'file' && f.key === 'documentos')) dests.push({ id: 'newfield', label: 'Campo nuevo «Documentos» en la ficha (se crea al guardar la regla)', tipos: [] });
    out.push({ id: a.id, key: a.key, name: a.name, icon: a.icon, dests,
      has_email: fs.some((f) => f.type === 'email'), has_nif: fs.some((f) => f.type === 'docid' || /nif|cif|dni/i.test(f.key)) });
  }
  return out;
}

/** «Campo nuevo»: añade a la app un campo de archivos «Documentos» (o usa el que ya tenga) y la regla apunta a él. */
async function resolveTarget(r) {
  if (!r.target || r.action !== 'adjunto') return r;
  const t = JSON.parse(r.target);
  const app = await get('SELECT id, name FROM apps WHERE id = ? AND parent_app_id IS NULL AND active = 1', t.app_id);
  if (!app) throw httpError(400, 'La aplicación elegida no existe');
  if (t.dest === 'newfield') {
    let f = await get("SELECT `key` FROM fields WHERE app_id = ? AND `key` = 'documentos' AND type = 'file'", app.id);
    if (!f) {
      let key = 'documentos'; let n = 2;
      while (await get('SELECT id FROM fields WHERE app_id = ? AND `key` = ?', app.id, key)) key = `documentos_${n++}`;
      const sort = ((await get('SELECT MAX(sort) m FROM fields WHERE app_id = ?', app.id)).m ?? -1) + 1;
      await run("INSERT INTO fields (app_id, `key`, label, type, width, sort, show_in_list, user_edited) VALUES (?, ?, 'Documentos', 'file', 'full', ?, 0, 1)", app.id, key, sort);
      f = { key, created: true };
    }
    t.dest = `field:${f.key}`;
    r.target = JSON.stringify(t);
    r.created_field = f.created ? `${app.name} › Documentos` : null;
  }
  return r;
}

// ---------- guardar un adjunto en una ficha ----------
const FREE_MAIL = /@(gmail|googlemail|hotmail|outlook|live|msn|yahoo|ymail|icloud|me|aol|gmx|proton|protonmail|telefonica|movistar)\./i;
const NIF_RE = /\b([A-HJ-NPQRSUVW][-\s.]?\d{7}[-\s.]?[0-9A-J]|\d{8}[-\s.]?[A-Z]|[XYZ][-\s.]?\d{7}[-\s.]?[A-Z])\b/g;
const normNif = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^ES(?=[A-Z0-9]{9}$)/, '');
const attMime = (a) => (isPdf(a) ? 'application/pdf' : String(a.mime || '').toLowerCase().split(';')[0]);

/** La ficha en la que va el adjunto (entre las empresas del usuario del buzón; la del buzón, primero). */
async function findTarget(box, app, t, msg, texts) {
  const comps = await userCompanyIds(box);
  const inC = `company_id IN (${comps.map(() => '?').join(',')})`;
  const pick = (rows, what) => {
    if (!rows.length) return null;
    const mine = rows.filter((r) => r.company_id === box.company_id);
    const list = mine.length ? mine : rows;
    if (list.length > 1) throw httpError(409, `Hay ${list.length} fichas en ${app.name} con ${what}: no se sabe en cuál guardarlo`);
    return list[0];
  };
  if (t.find === 'fixed') {
    const r = await get(`SELECT id, company_id FROM records WHERE id = ? AND app_id = ? AND deleted_at IS NULL AND ${inC}`, t.record_id, app.id, ...comps);
    if (!r) throw httpError(404, `La ficha elegida de ${app.name} ya no existe (o es de una empresa a la que no tiene acceso el usuario del buzón)`);
    return r;
  }
  const fs = (await fieldsOf(app.id)).filter((f) => f.active !== 0 && KEY_OK.test(f.key));
  if (t.find === 'nif') {
    const keys = fs.filter((f) => f.type === 'docid' || /nif|cif|dni/i.test(f.key)).map((f) => f.key);
    if (!keys.length) throw httpError(400, `${app.name} no tiene ningún campo de CIF / NIF donde buscar`);
    const own = new Set((await all('SELECT cif FROM companies WHERE cif IS NOT NULL')).map((c) => normNif(c.cif))); // el CIF propio sale en todas las facturas
    const found = [...new Set(texts.flatMap((x) => String(x || '').toUpperCase().match(NIF_RE) || []).map(normNif))].filter((n) => !own.has(n)).slice(0, 20);
    if (!found.length) throw httpError(400, 'No se ha encontrado ningún CIF / NIF en el adjunto ni en el correo (que no sea el de la propia empresa)');
    const cond = keys.map((k) => `UPPER(REPLACE(REPLACE(REPLACE(JSON_VALUE(data, '$.${k}'), '-', ''), ' ', ''), '.', '')) IN (${found.map(() => '?').join(',')})`).join(' OR ');
    const rows = await all(`SELECT id, company_id FROM records WHERE app_id = ? AND parent_id IS NULL AND deleted_at IS NULL AND ${inC} AND (${cond}) LIMIT 20`,
      app.id, ...comps, ...keys.flatMap(() => found));
    const r = pick(rows, `el CIF / NIF ${found.join(', ')}`);
    if (!r) throw httpError(404, `No hay ninguna ficha en ${app.name} con el CIF / NIF ${found.join(', ')}`);
    return r;
  }
  const keys = fs.filter((f) => f.type === 'email').map((f) => f.key);
  if (!keys.length) throw httpError(400, `${app.name} no tiene ningún campo de correo donde buscar al remitente`);
  const addr = String(msg.from || '').trim().toLowerCase();
  const val = (k) => `LOWER(TRIM(JSON_VALUE(data, '$.${k}')))`;
  let rows = await all(`SELECT id, company_id FROM records WHERE app_id = ? AND parent_id IS NULL AND deleted_at IS NULL AND ${inC} AND (${keys.map((k) => `${val(k)} = ?`).join(' OR ')}) LIMIT 20`,
    app.id, ...comps, ...keys.map(() => addr));
  let r = pick(rows, `el correo ${addr}`);
  if (!r && addr.includes('@') && !FREE_MAIL.test(addr)) { // mismo dominio (facturas@ y administracion@ del mismo proveedor)
    const dom = addr.split('@')[1];
    rows = await all(`SELECT id, company_id FROM records WHERE app_id = ? AND parent_id IS NULL AND deleted_at IS NULL AND ${inC} AND (${keys.map((k) => `${val(k)} LIKE ?`).join(' OR ')}) LIMIT 20`,
      app.id, ...comps, ...keys.map(() => `%@${dom.replace(/[%_\\]/g, '\\$&')}`));
    r = pick(rows, `correos de ${dom}`);
  }
  if (!r) throw httpError(404, `No hay ninguna ficha en ${app.name} con el correo ${addr}${FREE_MAIL.test(addr) ? '' : ' (ni de su dominio)'}: ponlo en el campo de correo de la ficha`);
  return r;
}

async function doAttach(box, conn, rule, msg) {
  const t = targetOf(rule);
  if (!t) throw httpError(400, 'La regla no dice en qué ficha guardar el adjunto: edítala');
  const app = await get('SELECT * FROM apps WHERE id = ? AND active = 1', t.app_id);
  if (!app) throw httpError(400, 'La aplicación de la regla ya no existe: edítala');
  // adjuntos que valen: PDF (o también imágenes y documentos de Office); fuera las imágenes pequeñas (firmas, logos)
  const DOC = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.oasis.opendocument.text', 'application/vnd.oasis.opendocument.spreadsheet'];
  const atts = msg.attachments.filter((a) => (t.only_pdf ? isPdf(a) : DOC.includes(attMime(a)) && !(/^image\//.test(attMime(a)) && (a.size || 0) < 30 * 1024)))
    .filter((a) => !a.size || a.size <= MAX_PDF_BYTES).slice(0, MAX_ATT);
  if (!atts.length) throw httpError(400, t.only_pdf ? 'El correo no trae ningún PDF' : 'El correo no trae ningún documento adjunto');
  const files = [];
  for (const a of atts) files.push({ att: a, buf: await attachment(conn, box.address, msg.id, a) });
  const texts = [msg.subject, msg.text];
  if (t.find === 'nif') for (const f of files) if (isPdf(f.att)) texts.push(await require('./oficial').pdfText(f.buf).catch(() => ''));
  const rec = await findTarget(box, app, t, msg, texts);
  const full = await callApi(box, rec.company_id, 'GET', `/apps/${app.key}/records/${rec.id}`);
  const title = (full.data && app.title_field && full.data[app.title_field]) || full.number || `#${rec.id}`;
  const items = files.map((f) => ({ data: `data:${attMime(f.att)};base64,${f.buf.toString('base64')}`, name: String(f.att.name || 'documento').slice(0, 200) }));
  let where;
  if (t.dest.startsWith('field:')) {
    const key = t.dest.slice(6);
    const f = (await fieldsOf(app.id)).find((x) => x.key === key && x.type === 'file' && x.active !== 0);
    if (!f) throw httpError(400, `El campo de archivos de la regla ya no está en ${app.name}: edítala`);
    const prev = Array.isArray(full.data[key]) ? full.data[key] : [];
    const fresh = items.filter((i) => !prev.some((p) => p.name === i.name)); // el mismo archivo dos veces, no
    if (fresh.length) await callApi(box, rec.company_id, 'PUT', `/apps/${app.key}/records/${rec.id}`, { json: { data: { [key]: [...prev.map((p) => ({ id: p.id })), ...fresh] } } });
    where = fresh.length ? `en el campo «${f.label}»` : `ya estaba${items.length > 1 ? 'n' : ''} en el campo «${f.label}»`;
  } else {
    const child = await get('SELECT * FROM apps WHERE id = ? AND parent_app_id = ? AND active = 1', Number(t.dest.slice(6)), app.id);
    if (!child) throw httpError(400, `El apartado de documentos de la regla ya no está en ${app.name}: edítala`);
    const kf = (await fieldsOf(child.id)).filter((f) => f.active !== 0);
    const fileF = kf.find((f) => f.type === 'file');
    if (!fileF) throw httpError(400, `${child.name} no tiene ningún campo de archivos`);
    const tipoF = kf.find((f) => f.type === 'select' && /tipo|clase|categ/i.test(`${f.key} ${f.label}`));
    const titleF = kf.find((f) => f.key === child.title_field && ['text', 'textarea'].includes(f.type)) || kf.find((f) => f.type === 'text');
    const dateF = kf.find((f) => f.type === 'date' && /^fecha/i.test(f.key)) || kf.find((f) => f.type === 'date' && !/venc|cadu|fin/i.test(f.key));
    const rows = [];
    for (const it of items) {
      const dup = await get(`SELECT id FROM records WHERE app_id = ? AND parent_id = ? AND deleted_at IS NULL AND JSON_SEARCH(data, 'one', ?, NULL, '$.${fileF.key}[*].name') IS NOT NULL LIMIT 1`, child.id, rec.id, it.name);
      if (dup) { rows.push(`«${it.name}» ya estaba`); continue; }
      const data = { [fileF.key]: [it] };
      if (tipoF && t.tipo) { const x = valFor(tipoF, t.tipo); if (x !== undefined) data[tipoF.key] = x; }
      if (titleF) data[titleF.key] = `${t.tipo ? `${t.tipo}: ` : ''}${msg.subject || it.name}`.slice(0, 200);
      if (dateF) data[dateF.key] = sqlDt(msg.received_at).slice(0, 10);
      await callApi(box, rec.company_id, 'POST', `/apps/${child.key}/records`, { json: { parent_id: rec.id, data } });
      rows.push(`«${it.name}»`);
    }
    where = `en ${child.name}${t.tipo ? ` como «${t.tipo}»` : ''}: ${rows.join(', ')}`;
  }
  return { status: 'ok', app_id: app.id, record_id: rec.id, link_app: app.key, link_record: rec.id,
    msg: `${items.length === 1 ? 'Adjunto guardado' : `${items.length} adjuntos guardados`} en ${app.name} › ${title} ${where}` };
}

// ---------- acciones ----------
const internal = () => require('./internal');
async function callApi(box, companyId, method, path, opts) {
  const r = await internal().call(box.user_id, companyId, method, `/api${path}`, opts);
  if (r.status >= 400) throw httpError(r.status, r.body.error || `Error ${r.status}`);
  return r.body;
}
const pdfData = (buf) => `data:application/pdf;base64,${buf.toString('base64')}`;
const safeName = (s) => `${String(s || 'documento').replace(/[^\p{L}\d.-]+/gu, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') || 'documento'}.pdf`;

/** Valor preparado para un campo (las opciones de un desplegable, solo si están en su lista). */
function valFor(f, v) {
  if (!f || v === null || v === undefined || v === '') return undefined;
  if (f.type === 'select') {
    const ch = (f.options && f.options.choices) || [];
    if (!ch.length) return String(v);
    const s = fold(v);
    return ch.find((c) => fold(c) === s) || ch.find((c) => c.length > 2 && s.startsWith(fold(c))) || undefined;
  }
  if (['number', 'miles'].includes(f.type)) return Number.isFinite(Number(v)) ? Math.round(Number(v)) : undefined;
  if (['decimal', 'importe'].includes(f.type)) return Number.isFinite(Number(v)) ? Number(v) : undefined;
  if (f.type === 'date') return /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : undefined;
  if (f.type === 'checkbox') return !!v;
  return String(v).slice(0, f.type === 'textarea' ? 5000 : 500);
}
async function fieldsOf(appId) { return require('./fields').appFields(appId); }
const readerOf = (app) => { try { return JSON.parse(app.doc_reader || 'null'); } catch { return null; } };

async function fineApp() {
  const rows = await all("SELECT * FROM apps WHERE active = 1 AND parent_app_id IS NOT NULL AND doc_reader LIKE '%fine%' ORDER BY id");
  return rows.find((a) => (readerOf(a) || {}).kind === 'fine') || null;
}
async function vehicleApp() {
  const rows = await all("SELECT * FROM apps WHERE active = 1 AND parent_app_id IS NULL AND doc_reader LIKE '%vehicle%' ORDER BY id");
  return rows.find((a) => (readerOf(a) || {}).kind === 'vehicle') || null;
}
/** El apartado de documentos de una app (p. ej. Documentos del vehículo) y su campo de archivos. */
async function docsChild(app) {
  const kids = await all('SELECT * FROM apps WHERE parent_app_id = ? AND active = 1 ORDER BY sort, id', app.id);
  for (const k of kids) {
    if (!/document|archiv/i.test(`${k.key} ${k.name}`)) continue;
    const fs = await fieldsOf(k.id);
    const file = fs.find((f) => f.type === 'file' && f.active !== 0);
    if (file) return { app: k, fields: fs, file };
  }
  return null;
}

/** Empresas del usuario del buzón (la del buzón primero). */
async function userCompanyIds(box) {
  const u = await get('SELECT * FROM users WHERE id = ?', box.user_id);
  const list = await require('./auth').userCompanies(u);
  return [box.company_id, ...list.map((c) => c.id).filter((id) => id && id !== box.company_id)];
}

async function doMulta(box, buf, att) {
  const app = await fineApp();
  if (!app) throw httpError(400, 'No hay ninguna aplicación preparada para leer multas (Documentos de Vehículos)');
  const r = await callApi(box, box.company_id, 'POST', `/apps/${app.key}/ocr/multa`, { file: { buffer: buf, name: att.name, mime: 'application/pdf' } });
  if (!r.found) throw httpError(400, `«${att.name}» no parece una multa: no se han encontrado sus datos`);
  const fi = r.fine; const map = r.map || {};
  const v = (r.vehicles || []).find((x) => x.can_create);
  if (!v) {
    throw httpError(400, fi.matricula ? (r.vehicles || []).length ? `El vehículo ${fi.matricula} es de un centro donde no puedes añadir documentos`
      : `La matrícula ${fi.matricula} no está en Vehículos (de ninguna de tus empresas)` : 'No se ha leído la matrícula en la multa');
  }
  const fs = await fieldsOf(app.id);
  const F = (role) => (map[role] ? fs.find((f) => f.key === map[role] && f.active !== 0) : null);
  const parent = await get('SELECT `key` FROM apps WHERE id = ?', app.parent_app_id);
  const links = { app_id: app.id, link_app: parent ? parent.key : app.key, link_record: v.id };
  // ¿ya está? (la misma multa que llega dos veces: notificación y recordatorio)
  if (fi.expediente && F('expediente') && KEY_OK.test(map.expediente)) {
    const ex = await get(`SELECT id, number FROM records WHERE app_id = ? AND parent_id = ? AND deleted_at IS NULL AND JSON_VALUE(data, '$.${map.expediente}') = ? LIMIT 1`, app.id, v.id, fi.expediente);
    if (ex) return { status: 'ok', ...links, record_id: ex.id, msg: `Multa ${fi.expediente} de ${v.matricula}: ya estaba guardada (no se repite)` };
  }
  const desc = `Multa${fi.organismo ? ` ${fi.organismo}` : ''}${fi.hecho ? `: ${String(fi.hecho).replace(/[.…]+$/, '').slice(0, 90)}` : ''}${fi.importe ? ` (${eur(fi.importe)})` : ''}`;
  const data = {};
  const put = (role, val) => { const f = F(role); const x = valFor(f, val); if (f && x !== undefined && !(f.key in data)) data[f.key] = x; };
  put('tipo', 'Multa'); put('descripcion', desc); put('fecha', fi.fecha); put('vencimiento', fi.plazo); put('expediente', fi.expediente);
  put('organismo', fi.organismo); put('hora', fi.hora); put('lugar', fi.lugar); put('hecho', fi.hecho); put('precepto', fi.precepto);
  put('importe', fi.importe); put('importe_reducido', fi.importe_reducido); put('puntos', fi.puntos); put('estado', 'Pendiente');
  const fileF = F('archivos') || fs.find((f) => f.type === 'file' && f.active !== 0);
  if (fileF) data[fileF.key] = [{ data: pdfData(buf), name: safeName(`multa-${fi.expediente || fi.matricula || 'sin-numero'}`) }];
  const rec = await callApi(box, v.company_id, 'POST', `/apps/${app.key}/records`, { json: { parent_id: v.id, data } });
  const sent = (rec.notified || []).filter((n) => n.count).map((n) => `aviso «${n.rule}» a ${n.count}`).join(', ');
  return { status: 'ok', ...links, record_id: rec.id,
    msg: `Multa${fi.expediente ? ` ${fi.expediente}` : ''} de ${v.matricula}${fi.importe ? ` (${eur(fi.importe)})` : ''} guardada en ${app.name}${v.center_name ? ` · ${v.center_name}` : ''}${sent ? ` · ${sent}` : ''}` };
}

/** ITV o póliza: datos a la ficha del vehículo (solo si son más nuevos) y el PDF a sus Documentos. */
async function doVehicleDoc(box, buf, att, kind) {
  const app = await vehicleApp();
  if (!app) throw httpError(400, 'No hay ninguna aplicación de vehículos preparada para leer documentos');
  const isItv = kind === 'itv';
  const path = `/apps/${app.key}/ocr/${isItv ? 'itv' : 'poliza'}`;
  let r = null; let company = null;
  for (const c of await userCompanyIds(box)) {
    const x = await callApi(box, c, 'POST', path, { file: { buffer: buf, name: att.name, mime: 'application/pdf' } });
    if (!x.found) throw httpError(400, `«${att.name}» no parece ${isItv ? 'un informe de la ITV' : 'una póliza de seguro'}: no se han encontrado sus datos`);
    r = x; company = c;
    if (x.vehicle || !(isItv ? x.itv.matricula : x.policy.matricula)) break;
  }
  const d = isItv ? r.itv : r.policy; const map = r.map || {};
  if (!r.vehicle) throw httpError(400, d.matricula ? `La matrícula ${d.matricula} no está en Vehículos` : `No se ha leído la matrícula en ${isItv ? 'el informe de la ITV' : 'la póliza'}`);
  const veh = await callApi(box, company, 'GET', `/apps/${app.key}/records/${r.vehicle.id}`);
  const cur = veh.data || {};
  const fs = await fieldsOf(app.id);
  const F = (role) => (map[role] ? fs.find((f) => f.key === map[role] && f.active !== 0 && !(f.options && f.options.readonly)) : null);
  const plate = cur[map.matricula] || d.matricula;
  const upd = {}; const notes = [];
  const set = (role, val) => { const f = F(role); const x = valFor(f, val); if (f && x !== undefined && String(cur[f.key] ?? '') !== String(x)) upd[f.key] = x; };
  if (isItv) {
    const newer = (role, val) => { const f = F(role); return f && val && (!cur[f.key] || String(val) > String(cur[f.key]).slice(0, 10)); };
    const fresh = !F('fecha') || !cur[F('fecha').key] || (d.fecha && String(d.fecha) >= String(cur[F('fecha').key]).slice(0, 10));
    if (newer('proxima', d.proxima)) set('proxima', d.proxima);
    else if (d.proxima && F('proxima')) notes.push(`la ficha ya tenía la próxima ITV el ${dmy(cur[F('proxima').key])}`);
    if (fresh) { set('fecha', d.fecha); set('resultado', d.resultado); }
    if (d.km && F('km') && Number(d.km) > (Number(cur[F('km').key]) || 0)) set('km', d.km); // los km no bajan
  } else {
    const vf = F('vencimiento');
    const newer = !vf || !cur[vf.key] || (d.vencimiento && String(d.vencimiento) > String(cur[vf.key]).slice(0, 10));
    if (newer) { set('aseguradora', d.aseguradora); set('poliza', d.poliza); set('prima', d.prima); set('efecto', d.efecto); set('vencimiento', d.vencimiento); }
    else notes.push(`la ficha ya tenía un seguro que vence el ${dmy(cur[vf.key])} (igual o posterior): no se cambia`);
  }
  if (Object.keys(upd).length) await callApi(box, company, 'PUT', `/apps/${app.key}/records/${r.vehicle.id}`, { json: { data: upd } });
  // el PDF, en Documentos del vehículo (sin repetir el mismo documento)
  const dc = await docsChild(app);
  let docId = null; let docMsg = '';
  if (dc) {
    const tipoF = dc.fields.find((f) => f.type === 'select' && /tipo/i.test(f.key));
    const tipo = tipoF ? valFor(tipoF, isItv ? 'ITV' : 'Seguro / póliza') || valFor(tipoF, 'Seguro') : undefined;
    const fechaF = dc.fields.find((f) => f.type === 'date' && /^fecha$/i.test(f.key));
    const venF = dc.fields.find((f) => f.type === 'date' && /^vencimiento$/i.test(f.key));
    const titleF = dc.fields.find((f) => f.key === dc.app.title_field && f.type === 'text');
    const dDate = isItv ? d.fecha : d.efecto;
    if (tipo && fechaF && dDate) {
      const ex = await get(`SELECT id FROM records WHERE app_id = ? AND parent_id = ? AND deleted_at IS NULL AND JSON_VALUE(data, '$.${tipoF.key}') = ? AND JSON_VALUE(data, '$.${fechaF.key}') = ? LIMIT 1`,
        dc.app.id, r.vehicle.id, tipo, dDate);
      if (ex) { docId = ex.id; docMsg = 'el PDF ya estaba en Documentos'; }
    }
    if (!docId) {
      const title = isItv ? `ITV ${d.resultado ? `${String(d.resultado).toLowerCase()} ` : ''}${plate}${d.fecha ? ` del ${dmy(d.fecha)}` : ''}`
        : `Póliza ${d.aseguradora || 'seguro'}${d.poliza ? ` ${d.poliza}` : ''} - ${plate}`;
      const row = { [dc.file.key]: [{ data: pdfData(buf), name: safeName(isItv ? `ITV-${plate}-${d.fecha || ''}` : `poliza-${d.aseguradora || 'seguro'}-${d.poliza || ''}`) }] };
      if (tipo) row[tipoF.key] = tipo;
      if (titleF) row[titleF.key] = title.slice(0, 200);
      if (fechaF) row[fechaF.key] = dDate || new Date().toISOString().slice(0, 10);
      // el vencimiento va a la ficha (la del aviso); en el documento, solo si la ficha no tiene ese campo
      const due = isItv ? d.proxima : d.vencimiento;
      if (venF && due && !F(isItv ? 'proxima' : 'vencimiento')) row[venF.key] = due;
      const doc = await callApi(box, company, 'POST', `/apps/${dc.app.key}/records`, { json: { parent_id: r.vehicle.id, data: row } });
      docId = doc.id; docMsg = `PDF guardado en ${dc.app.name}`;
    }
  }
  const what = isItv ? `ITV de ${plate}${d.resultado ? ` (${String(d.resultado).toLowerCase()})` : ''}${d.proxima ? `, próxima ${dmy(d.proxima)}` : ''}`
    : `Póliza de ${plate}${d.aseguradora ? ` (${d.aseguradora})` : ''}${d.vencimiento ? `, vence ${dmy(d.vencimiento)}` : ''}`;
  const changed = Object.keys(upd).length ? `${Object.keys(upd).length} dato${Object.keys(upd).length === 1 ? '' : 's'} puesto${Object.keys(upd).length === 1 ? '' : 's'} en la ficha` : 'la ficha no cambia';
  return { status: 'ok', app_id: app.id, record_id: r.vehicle.id, link_app: app.key, link_record: r.vehicle.id, msg: [what, changed, ...notes, docMsg].filter(Boolean).join(' · ') };
}

// ---------- revisar un buzón ----------
const running = new Set();

async function notifyBox(box, rule, n) {
  const { notify } = require('./notify');
  const extra = (() => { try { return JSON.parse(rule.notify_users || '[]'); } catch { return []; } })();
  const ids = [...new Set([box.user_id, ...extra.map(Number)])];
  const ok = (await all(`SELECT id FROM users WHERE active = 1 AND deleted_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`, ...ids)).map((u) => u.id);
  if (ok.length) await notify(ok, { company_id: box.company_id, kind: 'mail', ...n });
  return ok.length;
}

async function runRule(box, conn, rule, msg) {
  const from = msg.from_name ? `${msg.from_name} <${msg.from}>` : msg.from;
  if (rule.action === 'aviso') {
    const pdfs = msg.attachments.filter(isPdf).length;
    const n = await notifyBox(box, rule, { title: `📬 ${rule.name}: ${msg.subject || '(sin asunto)'}`.slice(0, 300),
      body: `De ${from}${pdfs ? ` · ${pdfs} PDF adjunto${pdfs === 1 ? '' : 's'}` : ''} · en el buzón ${box.address}` });
    return { status: 'ok', msg: `Aviso en la campana a ${n} usuario${n === 1 ? '' : 's'}` };
  }
  if (rule.action === 'proveedor') { // cada adjunto a su proveedor y a su empresa (o por revisar, con su propio aviso)
    const r = await require('./maildocs').handle(box, rule, msg, (att) => attachment(conn, box.address, msg.id, att));
    const saved = r.done.filter((x) => !x.pending); const first = saved[0] || {};
    const res = { status: r.done.length ? 'ok' : 'error', app_key: first.record_id ? 'proveedores' : null, record_id: first.record_id || null,
      msg: [...r.done.map((x) => x.msg), ...r.errs.map((x) => `⚠ ${x}`)].join(' · ') || 'Nada que guardar' };
    if (saved.length || r.errs.length) { // lo que queda por revisar ya tiene su aviso
      await notifyBox(box, rule, { title: `${saved.length ? '📬' : '⚠️'} ${rule.name}: ${saved.length ? 'hecho' : 'no se ha podido hacer'} · ${msg.subject || '(sin asunto)'}`.slice(0, 300),
        body: `${res.msg} · correo de ${from}`, company_id: first.company_id || box.company_id, link_app: first.record_id ? 'proveedores' : null, link_record: first.record_id || null });
    }
    return res;
  }
  const pdfs = rule.action === 'adjunto' ? [null] : msg.attachments.filter(isPdf).slice(0, MAX_PDF);
  if (!pdfs.length) throw httpError(400, 'El correo no trae ningún PDF');
  const done = []; const errs = [];
  for (const att of pdfs) {
    if (!att) { try { done.push(await doAttach(box, conn, rule, msg)); } catch (e) { errs.push(e.message); } continue; }
    try {
      const buf = await attachment(conn, box.address, msg.id, att);
      done.push(rule.action === 'multa' ? await doMulta(box, buf, att) : await doVehicleDoc(box, buf, att, rule.action));
    } catch (e) { errs.push(pdfs.length > 1 ? `${att.name}: ${e.message}` : e.message); }
  }
  const first = done[0] || {};
  const res = { status: done.length ? 'ok' : 'error', app_key: first.link_app || null, record_id: first.link_record || null,
    msg: [...done.map((x) => x.msg), ...errs.map((x) => `⚠ ${x}`)].join(' · ') };
  // quien tiene el buzón se entera de lo que se ha hecho (y, si no se ha podido, de por qué: lo hará a mano)
  await notifyBox(box, rule, {
    title: `${done.length ? '📬' : '⚠️'} ${rule.name}: ${done.length ? 'hecho' : 'no se ha podido hacer'} · ${msg.subject || '(sin asunto)'}`.slice(0, 300),
    body: `${res.msg} · correo de ${from}`, app_id: first.app_id || null, record_id: first.record_id || null, link_app: first.link_app || null, link_record: first.link_record || null,
  });
  return res;
}

/** Revisa un buzón: lee lo nuevo y aplica la primera regla que encaje con cada correo. */
async function checkBox(boxId) {
  if (running.has(boxId)) return { busy: true };
  running.add(boxId);
  const box = await get('SELECT * FROM mail_boxes WHERE id = ?', boxId);
  try {
    if (!box) throw httpError(404, 'Buzón no encontrado');
    const conn = await connOf(box.company_id);
    if (!conn) throw httpError(400, 'La empresa no tiene configurada la conexión con el correo');
    const owner = await get('SELECT id FROM users WHERE id = ? AND active = 1 AND deleted_at IS NULL', box.user_id);
    if (!owner) throw httpError(400, 'El usuario del buzón no está activo');
    const rules = await all('SELECT * FROM mail_rules WHERE box_id = ? AND active = 1 ORDER BY sort, id', box.id);
    const since = box.since_at ? asDate(box.since_at) : new Date();
    const msgs = await listMessages(conn, box.address, since);
    const out = [];
    let last = since;
    for (const msg of msgs) {
      if (msg.received_at > last) last = msg.received_at;
      if (await get('SELECT id FROM mail_log WHERE box_id = ? AND message_id = ?', box.id, String(msg.id).slice(0, 250))) continue;
      const rule = rules.find((r) => ruleMatches(r, msg));
      if (!rule) continue;
      let res;
      try { res = await runRule(box, conn, rule, msg); } catch (e) {
        res = { status: 'error', msg: e.message };
        await notifyBox(box, rule, { title: `⚠️ ${rule.name}: no se ha podido hacer · ${msg.subject || '(sin asunto)'}`.slice(0, 300), body: `${e.message} · correo de ${msg.from}` }).catch(() => {});
      }
      await run(`INSERT IGNORE INTO mail_log (box_id, message_id, rule_id, received_at, from_addr, subject, status, result, app_key, record_id) VALUES (?,?,?,?,?,?,?,?,?,?)`,
        box.id, String(msg.id).slice(0, 250), rule.id, sqlDt(msg.received_at), (msg.from_name ? `${msg.from_name} <${msg.from}>` : msg.from).slice(0, 300),
        String(msg.subject || '').slice(0, 300), res.status, String(res.msg || '').slice(0, 1000), res.app_key || null, res.record_id || null);
      await run('UPDATE mail_rules SET hits = hits + 1, last_hit_at = UTC_TIMESTAMP() WHERE id = ?', rule.id);
      out.push({ subject: msg.subject, rule: rule.name, ...res });
    }
    await run('UPDATE mail_boxes SET since_at = ?, last_check_at = UTC_TIMESTAMP(), last_ok_at = UTC_TIMESTAMP(), last_error = NULL WHERE id = ?', sqlDt(last), box.id);
    return { checked: msgs.length, done: out };
  } catch (e) {
    if (box) await run('UPDATE mail_boxes SET last_check_at = UTC_TIMESTAMP(), last_error = ? WHERE id = ?', String(e.message).slice(0, 500), box.id).catch(() => {});
    throw e;
  } finally { running.delete(boxId); }
}

/** Los buzones a los que les toca (activos, de empresas con conexión activa, cada «interval_min» minutos). */
async function tick() {
  try {
    const ha = await require('./ha').replicaCfg().catch(() => null);
    if (ha && ha.enabled) return; // en el servidor de réplica no: lo hace el principal
    const due = await all(`SELECT b.id FROM mail_boxes b JOIN mail_connect c ON c.company_id = b.company_id AND c.active = 1
      JOIN users u ON u.id = b.user_id AND u.active = 1 AND u.deleted_at IS NULL
      WHERE b.active = 1 AND EXISTS (SELECT 1 FROM mail_rules r WHERE r.box_id = b.id AND r.active = 1)
      AND (b.last_check_at IS NULL OR b.last_check_at < UTC_TIMESTAMP() - INTERVAL c.interval_min MINUTE) ORDER BY b.last_check_at`);
    for (const b of due) await checkBox(b.id).catch((e) => console.warn(`Buzón ${b.id}:`, e.message));
  } catch (e) { console.warn('Buzones:', e.message); }
}
let timer = null;
function start() {
  if (timer) return;
  setTimeout(tick, 45e3).unref();
  timer = setInterval(tick, 60e3); timer.unref();
}

module.exports = { saveFine: doMulta, ACTIONS, FIND, targetApps, resolveTarget, PROVIDERS, MASK, connOf, connView, saveConn, testConn, listMessages, ruleMatches, cleanRule, checkBox, tick, start, isPdf };
