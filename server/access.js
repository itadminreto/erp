'use strict';
// Acceso desde fuera de la red: las conexiones desde las redes internas (oficina, VPN) entran como siempre; desde fuera
// (p. ej. con el reenvío de puertos del router) se puede exigir, por separado:
//  · estar en un país permitido (GeoIP), y
//  · usar un dispositivo de confianza (cookie `erp_dev`, que se consigue con un código del administrador o pidiendo
//    acceso y esperando a que el administrador lo apruebe).
const crypto = require('crypto');
const net = require('net');
const { all, get, run } = require('./db');
const geoip = require('./geoip');

const httpError = (status, msg, extra = {}) => Object.assign(new Error(msg), { status, ...extra });
const COOKIE = 'erp_dev';
const KEYS = ['access_internal', 'access_geo', 'access_countries', 'access_device', 'access_device_any_country', 'access_device_days', 'access_mail_approve'];
const DEFAULT_NETS = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '::1/128', 'fc00::/7', 'fe80::/10'];
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const ipOf = (req) => String(req.ip || '').replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, '$1');

// ---------- redes (CIDR) ----------
function parseCidr(s) {
  const t = String(s).trim();
  if (!t) return null;
  const [addr, bitsRaw] = t.split('/');
  if (net.isIPv4(addr)) {
    const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
    if (!Number.isInteger(bits) || bits < 0 || bits > 32) return null;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return { v: 4, base: (geoip.ip4(addr) & mask) >>> 0, mask, text: `${addr}/${bits}` };
  }
  if (net.isIPv6(addr)) {
    const bits = bitsRaw === undefined ? 128 : Number(bitsRaw);
    if (!Number.isInteger(bits) || bits < 0 || bits > 128) return null;
    const mask = bits === 0 ? 0n : ((1n << 128n) - 1n) ^ ((1n << BigInt(128 - bits)) - 1n);
    return { v: 6, base: geoip.ip6(addr) & mask, mask, text: `${addr}/${bits}` };
  }
  return null;
}
/** Lista de redes de Ajustes (una por línea o separadas por comas). Lanza 400 si alguna no vale. */
function parseNets(text) {
  const out = [];
  // se admiten comentarios: «10.8.0.0/24  # VPN» o «192.168.50.0/24 (oficina 2)»
  const clean = String(text || '').split('\n').map((l) => l.replace(/#.*$/, '').replace(/\([^)]*\)/g, '')).join('\n');
  for (const raw of clean.split(/[\s,;]+/).filter(Boolean)) {
    const c = parseCidr(raw);
    if (!c) throw httpError(400, `Red no válida: «${raw}» (usa el formato 192.168.1.0/24 o una IP sola)`);
    out.push(c);
  }
  return out;
}
function inNets(ip, nets) {
  ip = String(ip || '').replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, '$1');
  if (net.isIPv4(ip)) { const x = geoip.ip4(ip); return nets.some((c) => c.v === 4 && ((x & c.mask) >>> 0) === c.base); }
  if (net.isIPv6(ip)) { const x = geoip.ip6(ip); return nets.some((c) => c.v === 6 && (x & c.mask) === c.base); }
  return false;
}

// ---------- configuración (con caché corta) ----------
let cache = null, cacheAt = 0;
async function config(fresh = false) {
  if (!fresh && cache && Date.now() - cacheAt < 15000) return cache;
  const s = Object.fromEntries((await all("SELECT `key`, value FROM settings WHERE `key` LIKE 'access\\_%'")).map((r) => [r.key, r.value || '']));
  let nets; try { nets = parseNets(s.access_internal); } catch { nets = []; }
  cache = {
    internalText: s.access_internal || '',
    nets: [...DEFAULT_NETS.map(parseCidr), ...nets],
    geo: s.access_geo === '1',
    countries: String(s.access_countries || '').toUpperCase().split(/[\s,;]+/).filter((c) => /^[A-Z]{2}$/.test(c)),
    device: s.access_device === '1',
    deviceAnyCountry: s.access_device_any_country === '1',
    deviceDays: Math.max(0, Number(s.access_device_days) || 0), // 0 = sin caducidad
    mailApprove: s.access_mail_approve !== '0', // las solicitudes llegan por correo a los super admin, con Aprobar / Rechazar
  };
  cacheAt = Date.now();
  return cache;
}
const forget = () => { cache = null; devCache.clear(); };

// ---------- dispositivos ----------
const devCache = new Map(); // hash → { row, at }
async function deviceOf(req) {
  const t = require('./auth').parseCookies(req.headers.cookie)[COOKIE];
  if (!t || t.length < 20 || t.length > 100) return null;
  const hsh = sha(t);
  const c = devCache.get(hsh);
  if (c && Date.now() - c.at < 30000) return c.row;
  const row = await get(`SELECT d.*, u.name user_name FROM trusted_devices d LEFT JOIN users u ON u.id = d.user_id
    WHERE d.token_hash = ?`, hsh);
  devCache.set(hsh, { row: row || null, at: Date.now() });
  if (devCache.size > 5000) devCache.clear();
  return row || null;
}
const activeDevice = (d) => d && d.status === 'active' && (!d.expires_at || new Date(String(d.expires_at).replace(' ', 'T') + 'Z') > new Date());

function setDeviceCookie(res, token) {
  const secure = process.env.COOKIE_SECURE === '1' || (res.req && res.req.secure);
  res.append('Set-Cookie', `${COOKIE}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${400 * 86400}${secure ? '; Secure' : ''}`);
}
const newToken = () => crypto.randomBytes(32).toString('base64url');

/** Lo que se sabe de esta conexión (para la pantalla de acceso y para Ajustes). */
async function evaluate(req) {
  const cfg = await config();
  const ip = ipOf(req);
  const internal = inNets(ip, cfg.nets);
  const country = internal ? null : geoip.country(ip);
  const dev = await deviceOf(req);
  // un dispositivo de confianza de una persona solo vale para esa persona
  const devOk = !!(activeDevice(dev) && !(dev.user_id && req.user && req.user.id !== dev.user_id));
  const geoLoaded = geoip.status().loaded;
  const geoOk = !!(internal || !cfg.geo || !geoLoaded || (country && cfg.countries.includes(country)) || (devOk && cfg.deviceAnyCountry));
  const deviceNeeded = !internal && cfg.device;
  return { cfg, ip, internal, country, dev, devOk, geoOk, geoLoaded, deviceOk: !deviceNeeded || devOk };
}

// rutas que no piden dispositivo de confianza (páginas públicas, la propia pantalla de acceso, servidor a servidor)
const OPEN = /^\/api\/(access\/|public\/|share\/|sync\/|migration\/|health$|login-options$|login-logo$)/;

const BLOCKED_HTML = (msg) => `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Acceso no permitido</title></head>
<body style="font:16px system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:0 20px;color:#222"><h1 style="font-size:1.4rem">🔒 Acceso no permitido</h1><p>${msg}</p></body></html>`;

/** Middleware: se pone después de cargar la sesión (para saber quién es). */
async function guard(req, res, next) {
  try {
    const cfg = await config();
    if (!cfg.geo && !cfg.device) return next();
    const ev = await evaluate(req);
    req.access = ev;
    if (ev.internal) return next();
    if (!ev.geoOk) {
      // de viaje: si los dispositivos de confianza valen desde cualquier país, puede ver la pantalla de acceso y meter un código
      const travel = cfg.device && cfg.deviceAnyCountry;
      if (travel && (!req.path.startsWith('/api/') || /^\/api\/access\/(status|enroll)$/.test(req.path))) return next();
      const where = ev.country ? `desde ${countryName(ev.country)}` : 'desde una ubicación desconocida';
      const msg = `No se puede entrar en el ERP ${where}. ${travel ? 'Si estás de viaje, entra con un dispositivo de confianza o pide un código al administrador.' : 'Si estás de viaje, pide al administrador que añada el país.'}`;
      if (req.path.startsWith('/api/')) return res.status(403).json({ error: msg, code: 'access_geo', country: ev.country });
      return res.status(403).type('html').send(BLOCKED_HTML(msg));
    }
    if (!ev.deviceOk && req.path.startsWith('/api/') && !OPEN.test(req.path) && !req.apiKey) {
      return res.status(403).json({ error: 'Estás conectando desde fuera de la red y este dispositivo no es de confianza.', code: 'access_device' });
    }
    if (ev.devOk) touch(ev.dev, ev).catch(() => {});
    next();
  } catch (e) { next(e); }
}
async function touch(d, ev) {
  if (d.last_seen_at && Date.now() - new Date(String(d.last_seen_at).replace(' ', 'T') + 'Z').getTime() < 10 * 60e3 && d.last_ip === ev.ip) return;
  await run('UPDATE trusted_devices SET last_seen_at = UTC_TIMESTAMP(), last_ip = ?, last_country = ? WHERE id = ?', ev.ip, ev.country, d.id);
  devCache.delete(d.token_hash);
}

/** Al entrar desde fuera con un dispositivo de confianza de otra persona: no. */
function checkUserDevice(req, u) {
  const ev = req.access;
  if (!ev || ev.internal || !ev.cfg.device) return;
  if (ev.dev && activeDevice(ev.dev) && ev.dev.user_id && ev.dev.user_id !== u.id) {
    throw httpError(403, `Este dispositivo es de confianza solo para ${ev.dev.user_name || 'otra persona'}.`, { code: 'access_device' });
  }
}

// ---------- códigos para hacer de confianza un dispositivo ----------
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genCode = () => { const b = crypto.randomBytes(10); let s = ''; for (let i = 0; i < 10; i++) s += ALPHA[b[i] % 32]; return `${s.slice(0, 5)}-${s.slice(5)}`; };
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

async function createCode(by, { user_id, note, days, uses }) {
  const uid = Number(user_id) || null;
  if (uid && !(await get('SELECT id FROM users WHERE id = ? AND deleted_at IS NULL', uid))) throw httpError(400, 'Usuario no encontrado');
  const d = Math.min(Math.max(Number(days) || 7, 1), 90);
  const n = Math.min(Math.max(Number(uses) || 1, 1), 50);
  const code = genCode();
  const id = Number((await run(`INSERT INTO access_codes (code_hash, user_id, note, max_uses, expires_at, created_by)
    VALUES (?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? DAY), ?)`, sha(normCode(code)), uid, String(note || '').trim().slice(0, 200) || null, n, d, by.id)).lastInsertRowid);
  return { id, code, days: d, uses: n };
}
const listCodes = () => all(`SELECT c.id, c.user_id, u.name user_name, c.note, c.max_uses, c.uses, c.expires_at, c.created_at, c.revoked_at, cb.name created_by_name,
    (c.revoked_at IS NULL AND c.uses < c.max_uses AND c.expires_at > UTC_TIMESTAMP()) active
  FROM access_codes c LEFT JOIN users u ON u.id = c.user_id LEFT JOIN users cb ON cb.id = c.created_by
  ORDER BY active DESC, c.id DESC LIMIT 200`).then((r) => r.map((x) => ({ ...x, active: !!Number(x.active) })));

const devName = (b, req) => String(b.name || '').trim().slice(0, 80) || uaName(req);
function uaName(req) {
  const ua = String(req.headers['user-agent'] || '');
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iPhone/iPad' : /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'Dispositivo';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return `${os}${br ? ` · ${br}` : ''}`;
}

/** El dispositivo pasa a ser de confianza con un código. */
async function enroll(req, res, b) {
  const security = require('./security');
  const ip = security.ipOf(req);
  if (await security.blocked(ip, 0)) throw httpError(429, 'Demasiados intentos fallidos desde esta conexión: espera un rato o avisa al administrador.');
  const c = await get(`SELECT * FROM access_codes WHERE code_hash = ? AND revoked_at IS NULL AND uses < max_uses AND expires_at > UTC_TIMESTAMP()`, sha(normCode(b.code)));
  if (!c) {
    await security.failure(ip, null, 'código de acceso');
    throw httpError(400, 'Código no válido, ya usado o caducado');
  }
  const cfg = await config(true);
  const token = newToken();
  const ev = await evaluate(req);
  const id = Number((await run(`INSERT INTO trusted_devices (token_hash, user_id, name, status, via, user_agent, last_ip, last_country, last_seen_at, created_by, decided_by, decided_at, expires_at)
    VALUES (?, ?, ?, 'active', 'code', ?, ?, ?, UTC_TIMESTAMP(), ?, ?, UTC_TIMESTAMP(), ${cfg.deviceDays ? 'DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? DAY)' : 'NULL'})`,
  sha(token), c.user_id, devName(b, req), String(req.headers['user-agent'] || '').slice(0, 300), ev.ip, ev.country, c.created_by, c.created_by, ...(cfg.deviceDays ? [cfg.deviceDays] : []))).lastInsertRowid);
  await run('UPDATE access_codes SET uses = uses + 1, last_used_at = UTC_TIMESTAMP() WHERE id = ?', c.id);
  setDeviceCookie(res, token);
  const { audit } = require('./audit');
  await audit(req, { entity: 'device', entityId: id, action: 'trust', summary: `Dispositivo de confianza con código: ${devName(b, req)} (${ev.ip}${ev.country ? ` · ${ev.country}` : ''})` });
  devCache.clear();
  return { ok: true, id };
}

/** Pide acceso para este dispositivo (ya se ha comprobado usuario y contraseña): queda pendiente de aprobar. */
async function request(req, res, u, b) {
  const pend = await get("SELECT COUNT(*) n FROM trusted_devices WHERE user_id = ? AND status = 'pending'", u.id);
  if (Number(pend.n) >= 3) throw httpError(429, 'Ya tienes 3 solicitudes pendientes: espera a que el administrador las revise.');
  const ev = await evaluate(req);
  const token = newToken();
  const name = devName(b, req);
  const note = String(b.note || '').trim().slice(0, 300) || null;
  const id = Number((await run(`INSERT INTO trusted_devices (token_hash, user_id, name, status, via, note, user_agent, last_ip, last_country, last_seen_at)
    VALUES (?, ?, ?, 'pending', 'request', ?, ?, ?, ?, UTC_TIMESTAMP())`, sha(token), u.id, name, note, String(req.headers['user-agent'] || '').slice(0, 300), ev.ip, ev.country)).lastInsertRowid);
  setDeviceCookie(res, token);
  const admins = (await all('SELECT id FROM users WHERE is_superadmin = 1 AND active = 1 AND deleted_at IS NULL')).map((x) => x.id);
  const { notify } = require('./notify');
  if (admins.length) {
    await notify(admins, { kind: 'access', title: `🔐 ${u.name} pide acceso desde fuera`.slice(0, 300),
      body: `${name} · ${ev.ip}${ev.country ? ` (${countryName(ev.country)})` : ''}${note ? ` · «${note}»` : ''}. Apruébalo o recházalo en Seguridad › Dispositivos de confianza.`.slice(0, 1000) });
  }
  mailAdmins(id, u, ev).catch((e) => console.warn('Solicitud de acceso: correo a los administradores no enviado:', e.message));
  const { audit } = require('./audit');
  await audit({ user: u, ip: req.ip }, { entity: 'device', entityId: id, action: 'request', summary: `Solicitud de acceso desde fuera: ${name} (${ev.ip}${ev.country ? ` · ${ev.country}` : ''})` });
  devCache.clear();
  return { ok: true, id, status: 'pending' };
}

// ---------- aprobar o rechazar por correo ----------
// Cada super admin recibe su enlace firmado (dispositivo + administrador + la solicitud concreta). Vale mientras la
// solicitud esté pendiente y como mucho MAIL_DAYS días. Abrirlo no decide nada (los antivirus del correo abren los
// enlaces): muestra la solicitud y hay que pulsar Aprobar o Rechazar. La dirección es la de Ajustes (nunca la que
// manda quien pide el acceso, que podría llevar el enlace a otra web).
const MAIL_DAYS = 3;
const mailSigText = (d, adminId) => `access-mail:${d.id}:${adminId}:${d.token_hash}`;
async function mailAdmins(id, u, ev) {
  const cfg = await config();
  if (!cfg.mailApprove) return 0;
  const M = require('./mailer');
  const base = String((await M.getSetting('public_url')) || process.env.PUBLIC_URL || '').replace(/\/$/, '');
  if (!base || !(await M.mailAvailable(null))) return 0;
  const d = await get('SELECT * FROM trusted_devices WHERE id = ?', id);
  const admins = await all("SELECT id, name, email FROM users WHERE is_superadmin = 1 AND active = 1 AND deleted_at IS NULL AND email LIKE '%@%'");
  const where = `${ev.ip}${ev.country ? ` (${countryName(ev.country)})` : ''}`;
  let n = 0;
  for (const a of admins) {
    const link = `${base}/acceso/decidir?d=${d.id}&u=${a.id}&s=${require('./crypto').sign(mailSigText(d, a.id))}`;
    await M.sendMail({ to: a.email, userId: a.id, subject: `🔐 ${u.name} pide acceso al ERP desde fuera`,
      text: `${u.name} (${u.email}) pide entrar en el ERP desde fuera de la red.\n\nDispositivo: ${d.name}\nDesde: ${where}${d.note ? `\nMotivo: «${d.note}»` : ''}\n\n`
        + `Para aprobarlo o rechazarlo, abre este enlace (vale ${MAIL_DAYS} días y solo una vez; la solicitud se muestra antes de decidir):\n${link}\n\n`
        + `También puedes hacerlo en el ERP: Seguridad › Dispositivos de confianza.\nSi no conoces esta solicitud, recházala.` }).then(() => { n++; }, (e) => console.warn(`Solicitud de acceso: correo a ${a.email} no enviado:`, e.message));
  }
  return n;
}
/** La solicitud y el administrador de un enlace del correo (o el motivo por el que ya no vale). */
async function mailLink(q) {
  const d = await get(`SELECT d.*, u.name user_name, u.email user_email, d.created_at < UTC_TIMESTAMP() - INTERVAL ${MAIL_DAYS} DAY mail_expired
    FROM trusted_devices d LEFT JOIN users u ON u.id = d.user_id WHERE d.id = ?`, Number(q.d) || 0);
  const admin = await get('SELECT * FROM users WHERE id = ? AND is_superadmin = 1 AND active = 1 AND deleted_at IS NULL', Number(q.u) || 0);
  if (!d || !admin || !require('./crypto').signOk(mailSigText(d, admin.id), q.s)) return { error: 'El enlace no es válido.' };
  if (d.status !== 'pending') {
    const by = d.decided_by ? await get('SELECT name FROM users WHERE id = ?', d.decided_by) : null;
    return { error: `Esta solicitud ya está resuelta: ${{ active: 'aprobada', denied: 'rechazada', revoked: 'retirada' }[d.status] || d.status}${by ? ` por ${by.name}` : ''}.` };
  }
  if (Number(d.mail_expired)) {
    return { error: `El enlace ha caducado (vale ${MAIL_DAYS} días). Resuélvela en el ERP: Seguridad › Dispositivos de confianza.` };
  }
  return { d, admin };
}

/** Lo que ve la pantalla de acceso del dispositivo. */
async function status(req) {
  const ev = await evaluate(req);
  return {
    internal: ev.internal, ip: ev.ip, country: ev.country, country_name: ev.country ? countryName(ev.country) : null,
    rules: { geo: ev.cfg.geo, device: ev.cfg.device }, allowed: ev.geoOk && ev.deviceOk, geo_ok: ev.geoOk,
    device: ev.dev ? { name: ev.dev.name, status: activeDevice(ev.dev) ? 'active' : ev.dev.status === 'active' ? 'expired' : ev.dev.status, user_name: ev.dev.user_name || null } : null,
  };
}

// ---------- administración ----------
const listDevices = () => all(`SELECT d.id, d.user_id, u.name user_name, u.email user_email, d.name, d.status, d.via, d.note, d.last_ip, d.last_country, d.last_seen_at,
    d.created_at, d.expires_at, d.decided_at, db.name decided_by_name, d.user_agent
  FROM trusted_devices d LEFT JOIN users u ON u.id = d.user_id LEFT JOIN users db ON db.id = d.decided_by
  ORDER BY FIELD(d.status, 'pending', 'active', 'denied', 'revoked'), d.id DESC LIMIT 500`)
  .then((r) => r.map((x) => ({ ...x, expired: x.status === 'active' && !activeDevice(x) })));

async function decide(by, id, action, b = {}) {
  const d = await get('SELECT * FROM trusted_devices WHERE id = ?', Number(id) || 0);
  if (!d) throw httpError(404, 'Dispositivo no encontrado');
  const cfg = await config(true);
  if (action === 'approve') {
    if (d.status !== 'pending') throw httpError(409, 'Esta solicitud ya está resuelta');
    const days = b.days !== undefined ? Math.max(0, Number(b.days) || 0) : cfg.deviceDays;
    await run(`UPDATE trusted_devices SET status = 'active', decided_by = ?, decided_at = UTC_TIMESTAMP(), expires_at = ${days ? 'DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? DAY)' : 'NULL'} WHERE id = ?`,
      by.id, ...(days ? [days] : []), d.id);
  } else if (action === 'deny') {
    if (d.status !== 'pending') throw httpError(409, 'Esta solicitud ya está resuelta');
    await run("UPDATE trusted_devices SET status = 'denied', decided_by = ?, decided_at = UTC_TIMESTAMP() WHERE id = ?", by.id, d.id);
  } else if (action === 'revoke') {
    await run("UPDATE trusted_devices SET status = 'revoked', decided_by = ?, decided_at = UTC_TIMESTAMP() WHERE id = ?", by.id, d.id);
  } else if (action === 'rename') {
    const name = String(b.name || '').trim().slice(0, 80);
    if (!name) throw httpError(400, 'Pon un nombre al dispositivo');
    await run('UPDATE trusted_devices SET name = ? WHERE id = ?', name, d.id);
  } else throw httpError(400, 'Acción no válida');
  devCache.clear();
  if (['approve', 'deny'].includes(action) && d.user_id) {
    const { notify } = require('./notify');
    await notify([d.user_id], { kind: 'access', title: action === 'approve' ? `🔐 Acceso aprobado: ${d.name}` : `🔐 Acceso rechazado: ${d.name}`,
      body: action === 'approve' ? 'Ya puedes entrar en el ERP desde ese dispositivo, también desde fuera de la oficina.' : 'El administrador no ha aprobado el acceso desde ese dispositivo.' }).catch(() => {});
  }
  return d;
}

/** ¿Te quedarías fuera con estos ajustes? (se comprueba al guardar). */
async function wouldLockOut(req, next) {
  const ip = ipOf(req);
  const nets = [...DEFAULT_NETS.map(parseCidr), ...parseNets(next.access_internal)];
  if (inNets(ip, nets)) return null;
  const dev = await deviceOf(req);
  const devOk = activeDevice(dev) && !(dev.user_id && req.user && req.user.id !== dev.user_id);
  if (next.access_geo === '1' && geoip.status().loaded) {
    const c = geoip.country(ip);
    const list = String(next.access_countries || '').toUpperCase().split(/[\s,;]+/);
    if (!(c && list.includes(c)) && !(devOk && next.access_device_any_country === '1')) return `estás conectando desde ${c ? countryName(c) : 'un país desconocido'} (${ip}), que no estaría permitido`;
  }
  if (next.access_device === '1' && !devOk) return `estás conectando desde fuera (${ip}) y este dispositivo no es de confianza`;
  return null;
}

let names = null;
function countryName(cc) {
  try { names = names || new Intl.DisplayNames(['es'], { type: 'region' }); return names.of(cc) || cc; } catch { return cc; }
}

module.exports = { mailLink, mailAdmins, COOKIE, KEYS, DEFAULT_NETS, parseNets, inNets, config, forget, guard, evaluate, checkUserDevice, createCode, listCodes, enroll, request, status,
  listDevices, decide, wouldLockOut, countryName, normCode, uaName };
