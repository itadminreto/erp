'use strict';
const path = require('path');
const express = require('express');
const db = require('./db');
const { get, run, all, tx } = db;
require('./errlog').install(db.DATA_DIR); // errores y avisos también en <datos>/logs/errores.log (Sistema → Errores)
const { loadUser, requireAuth, requireSuper, createSession, destroySession, verify, hash, userCompanies } = require('./auth');
const { seed } = require('./seed');
const { audit } = require('./audit');
const { decryptOrFail } = require('./crypto');
const { getSetting } = require('./mailer');
const radius = require('./radius');
const ldap = require('./ldap');
const access = require('./access');
const { router: recordsRouter, wrap, httpError, fail } = require('./routes/records');
const adminRouter = require('./routes/admin');

const app = express();
// Detrás de Nginx/Apache en la misma máquina: solo se confía en la cabecera X-Forwarded-For del proxy local.
app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 'loopback' : false);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  // Política de seguridad de contenido: solo scripts de este servidor (nada en línea ni de fuera), sin incrustar en otras webs
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:",
    "connect-src 'self'", "media-src 'self' blob:", "frame-src 'self' blob: data:", "worker-src 'self'", "manifest-src 'self'",
    "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '));
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self), payment=()');
  // HTTPS: el navegador no volverá a usar http con este servidor (detrás de Nginx, con TRUST_PROXY=1)
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  next();
});

// La base de datos debe estar lista antes de atender peticiones.
app.ready = (async () => {
  if (require.main === module) console.log(`Arrancando: conectando con MariaDB en ${process.env.DB_HOST || '127.0.0.1'}:${process.env.DB_PORT || 3306} (base de datos ${db.DB_NAME})…`);
  await db.init();
  await require('./geoip').load(); // base de países (si está descargada), antes de atender a nadie
  if (require.main === module) console.log('Base de datos preparada; cargando los datos iniciales…');
  await seed();
})();
app.use((req, res, next) => app.ready.then(() => next(), next));
app.use(loadUser);
// cuerpo JSON: hasta 80 MB con sesión (varias fotos en un mismo guardado); sin sesión, como mucho 256 KB
// (entrar, códigos, QR, réplica…), para que nadie de fuera pueda saturar el servidor con envíos enormes
const jsonBig = express.json({ limit: '80mb' }), jsonSmall = express.json({ limit: '256kb' });
app.use((req, res, next) => (req.user || (req.path === '/api/sync/delta' && req.headers['x-sync-key']) ? jsonBig : jsonSmall)(req, res, next));
// acceso desde fuera de la red: país permitido y dispositivo de confianza (ver server/access.js)
app.use(access.guard);

// Protección CSRF básica: las peticiones de la API que modifican datos deben venir de la propia app.
app.use('/api', (req, res, next) => {
  // con clave de API: no hay cookie que se pueda aprovechar desde otra web; pero no vale para todo
  if (req.apiKey) {
    if (require('./apikeys').FORBIDDEN.test(req.originalUrl.split('?')[0])) return res.status(403).json({ error: 'Esto no se puede hacer con una clave de API' });
    return next();
  }
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.headers['x-requested-with'] !== 'erp') return res.status(403).json({ error: 'Petición no permitida' });
  next();
});

// Comprobación de estado (para instaladores y monitorización)
app.get('/api/health', wrap(async (req, res) => { await get('SELECT 1 ok'); res.json({ ok: true }); }));

// ---------- autenticación ----------
const security = require('./security');
// opciones de la pantalla de acceso (sin sesión): si hay centralita, se puede indicar la extensión
const loginLogoVer = async () => { const l = await getSetting('login_logo', ''); return l ? require('crypto').createHash('sha1').update(l).digest('hex').slice(0, 10) : ''; };
// aviso al iniciar sesión (texto legal, normas de uso…): Ajustes → Pantalla de acceso. La versión cambia con el texto.
async function loginNotice(u) {
  if ((await getSetting('login_notice_on', '0')) !== '1') return null;
  const title = (await getSetting('login_notice_title', '')) || 'Aviso';
  const text = await getSetting('login_notice_text', '');
  if (!text.trim()) return null;
  const ver = require('crypto').createHash('sha1').update(`${title}\n${text}`).digest('hex').slice(0, 12);
  return { title, text, ver, mode: (await getSetting('login_notice_mode', 'once')) === 'every' ? 'every' : 'once',
    accept: (await getSetting('login_notice_accept', '0')) === '1', acked: !!u && u.notice_ack === ver };
}
// pantalla de acceso: lo que se ve antes de entrar (nombre, texto, color y si hay logo propio)
app.get('/api/login-options', wrap(async (req, res) => {
  res.json({ ami: (await require('./ami').amiConfig()).enabled,
    title: (await getSetting('login_title', '')) || (await getSetting('app_name', '')) || 'Gestión de Aplicaciones',
    subtitle: await getSetting('login_subtitle', ''), color: await getSetting('login_color', ''),
    look: (await getSetting('ui_look', 'verde')) === 'clasico' ? 'clasico' : 'verde',
    logo: await loginLogoVer() });
}));
app.get('/api/login-logo', wrap(async (req, res) => {
  const m = (await getSetting('login_logo', '')).match(/^data:(image\/(?:png|jpeg|webp|gif|svg\+xml));base64,(.+)$/);
  if (!m) throw httpError(404, 'Sin logo');
  res.setHeader('Content-Type', m[1]); res.setHeader('Cache-Control', 'public, max-age=86400');
  if (m[1] === 'image/svg+xml') res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  res.send(Buffer.from(m[2], 'base64'));
}));
/**
 * Comprueba usuario y contraseña (local, RADIUS o dominio). Devuelve { u, via }; si no valen, apunta el intento
 * fallido (bloqueos) y lanza 401. La usan el inicio de sesión y la solicitud de acceso desde fuera.
 */
async function checkCredentials(req, ident, password) {
  const ip = security.ipOf(req);
  const rcfg = await radius.radiusConfig();
  const lcfg = await ldap.config();
  // se entra con el email o, si RADIUS o el dominio están activos, también con ese usuario (ana, DOMINIO\ana, ana@dominio.local)
  let u = await get('SELECT * FROM users WHERE email = ? AND deleted_at IS NULL', ident);
  if (!u && rcfg.enabled && ident) u = await get('SELECT * FROM users WHERE radius_username = ? AND deleted_at IS NULL', ident);
  if (!u && lcfg.enabled && ident) u = await get('SELECT * FROM users WHERE ad_username = ? AND deleted_at IS NULL', ldap.bare(ident));
  // bloqueado por intentos fallidos (el usuario desde cualquier sitio, o esta IP): se ve y se desbloquea en «Seguridad»
  const bl = await security.blocked(ip, u && u.id);
  if (bl) {
    const hm = new Date(String(bl.until).replace(' ', 'T') + (String(bl.until).includes('Z') ? '' : 'Z')).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });
    throw httpError(429, bl.kind === 'user' ? `Usuario bloqueado por demasiados intentos fallidos hasta las ${hm}. Pide a tu administrador que te desbloquee.`
      : `Demasiados intentos fallidos desde esta conexión: bloqueada hasta las ${hm}. Pide al administrador que la desbloquee.`);
  }
  const failed = async (detail, msg) => {
    const now = await security.failure(ip, u, ident);
    await audit(req, { entity: 'auth', action: 'login_failed', summary: `Acceso fallido: ${ident}${detail ? ` (${detail})` : ''}` });
    for (const b of now) await audit(req, { entity: 'auth', entityId: b.kind === 'user' ? u.id : null, action: 'blocked', summary: b.kind === 'user' ? `Usuario bloqueado ${b.minutes} min por intentos fallidos: ${ident}` : `IP ${ip} bloqueada ${b.minutes} min por intentos fallidos` });
    throw httpError(401, msg || 'Usuario o contraseña incorrectos');
  };
  const viaLdap = async () => {
    try {
      const r = await ldap.authenticate(lcfg, u && u.ad_username ? u.ad_username : ident, password);
      if (!r.ok) await failed(`dominio ${r.server || ''}: ${r.reason}`, r.notInGroup ? 'Tu cuenta del dominio no está en el grupo que puede entrar en el ERP' : undefined);
      return r;
    } catch (e) {
      if (e.status) throw e;
      await audit(req, { entity: 'auth', action: 'login_failed', summary: `Acceso fallido: ${ident} (dominio: ${e.message})` });
      throw httpError(503, 'No se puede contactar con el dominio (Active Directory). Inténtalo en unos minutos o avisa al administrador.');
    }
  };
  // sin usuario en el ERP: con el dominio activo, puede ser alguien del grupo que entra por primera vez
  if (!u && lcfg.enabled && ident && password) {
    const r = await viaLdap();
    const { user, created } = await ldap.erpUserFor(lcfg, r.entry, req);
    u = user;
    if (!u.active) await failed('usuario desactivado');
    return { u, via: `dominio ${r.server}${created ? ', usuario creado' : ''}` };
  }
  if (!u || !u.active || !password) await failed(u && !u.active ? 'usuario desactivado' : '');
  let ok = false, via = 'local';
  if (u.is_superadmin && verify(password, u.password_hash)) ok = true; // el super admin siempre puede entrar en local (emergencia)
  else if (ldap.usesLdap(lcfg, u, rcfg.enabled)) {
    const r = await viaLdap();
    ok = r.ok; via = r.local ? 'local (dominio sin respuesta)' : `dominio ${r.server}`;
    if (ok && r.entry && !u.ad_username) await run('UPDATE users SET ad_username = ? WHERE id = ?', ldap.profile(r.entry).sam, u.id);
  } else if (radius.usesRadius(rcfg, u)) {
    try {
      const r = await radius.authenticate({ ...rcfg, username: radius.radiusUsername(rcfg, u), password, callingStation: req.ip });
      if (!r.ok) console.warn(`RADIUS ${r.server}: ${r.code} para «${radius.radiusUsername(rcfg, u)}»${r.message ? ` (${r.message})` : ''}`);
      ok = r.ok; via = `RADIUS ${r.server}`;
      if (!ok) await failed(`${r.code === 'challenge' ? 'RADIUS pide un segundo factor, no admitido' : 'rechazado por RADIUS'} ${r.server} como «${radius.radiusUsername(rcfg, u)}»${r.message ? `: ${r.message}` : ''}`);
    } catch (e) {
      if (e.status) throw e;
      if (rcfg.fallback && u.password_hash) { ok = verify(password, u.password_hash); via = 'local (RADIUS sin respuesta)'; }
      else {
        await audit(req, { entity: 'auth', action: 'login_failed', summary: `Acceso fallido: ${ident} (${e.message})` });
        throw httpError(503, 'No se puede contactar con el servidor de autenticación (RADIUS). Inténtalo en unos minutos o avisa al administrador.');
      }
    }
  } else ok = verify(password, u.password_hash);
  if (!ok) await failed();
  return { u, via };
}
// pantalla de acceso desde fuera: qué pasa con esta conexión, código del administrador o solicitud de acceso
app.get('/api/access/status', wrap(async (req, res) => res.json(await access.status(req))));
app.post('/api/access/enroll', wrap(async (req, res) => {
  const b = req.body || {};
  if (!access.normCode(b.code)) throw httpError(400, 'Escribe el código que te ha dado el administrador');
  res.json(await access.enroll(req, res, b));
}));
app.post('/api/access/request', wrap(async (req, res) => {
  const b = req.body || {};
  const { u } = await checkCredentials(req, String(b.email || '').trim(), b.password || '');
  await security.success(security.ipOf(req), u.id);
  res.json(await access.request(req, res, u, b));
}));
app.post('/api/login', wrap(async (req, res) => {
  const { email = '', password = '' } = req.body || {};
  const ident = String(email).trim().slice(0, 254); // un email no pasa de 254 caracteres
  if (typeof password !== 'string' || password.length > 1024) throw httpError(400, 'Usuario o contraseña incorrectos');
  const ip = security.ipOf(req);
  const { u, via } = await checkCredentials(req, ident, password);
  // desde fuera, un dispositivo de confianza de otra persona no vale
  access.checkUserDevice(req, u);
  // extensión indicada al entrar: tiene que existir en la centralita
  const ext = String((req.body || {}).extension || '').trim();
  if (ext) await checkExtension(ext);
  // doble factor activado: falta el código de la app (o uno de recuperación)
  if (u.totp_enabled) return res.json({ need_totp: true, ticket: totp.newTicket(u.id, { via, extension: ext, ident }) });
  await security.success(ip, u.id);
  await finishLogin(req, res, u, via);
}));
async function finishLogin(req, res, u, via, extra = '') {
  await createSession(res, u.id, req);
  await run(`UPDATE users SET last_login = UTC_TIMESTAMP() WHERE id = ?`, u.id);
  await run('DELETE FROM sessions WHERE expires_at < UTC_TIMESTAMP()');
  await audit({ user: u, ip: req.ip }, { entity: 'auth', entityId: u.id, action: 'login', summary: `Inicio de sesión${via === 'local' ? '' : ` (${via})`}${extra}` });
  res.json({ ok: true });
}
// segundo paso: código del doble factor
const totp = require('./totp');
app.post('/api/login/totp', wrap(async (req, res) => {
  const { ticket, code } = req.body || {};
  const ip = security.ipOf(req);
  const t = totp.takeTicket(ticket);
  const u = await get('SELECT * FROM users WHERE id = ? AND active = 1 AND deleted_at IS NULL', t.userId);
  if (!u) { totp.dropTicket(ticket); throw httpError(401, 'Usuario no válido'); }
  if (await security.blocked(ip, u.id)) { totp.dropTicket(ticket); throw httpError(429, 'Demasiados intentos fallidos: espera o pide al administrador que te desbloquee.'); }
  const r = await totp.verifyUser(u, code);
  if (!r.ok) {
    t.tries++;
    if (t.tries >= 5) totp.dropTicket(ticket);
    await security.failure(ip, u, t.ident);
    await audit(req, { entity: 'auth', action: 'login_failed', summary: `Acceso fallido: ${t.ident} (código del doble factor incorrecto)` });
    throw httpError(401, r.reason || (t.tries >= 5 ? 'Demasiados códigos incorrectos: vuelve a escribir tu contraseña' : 'Código incorrecto'), t.tries >= 5 ? { code: 'ticket_expired' } : {});
  }
  totp.dropTicket(ticket);
  await security.success(ip, u.id);
  // la extensión se guarda en la sesión al crearla: se pasa como si viniera en esta petición
  req.body = { ...(req.body || {}), extension: t.extension };
  await finishLogin(req, res, u, t.via, r.via === 'recovery' ? ` con código de recuperación (quedan ${r.left})` : ' con doble factor');
}));
// doble factor del propio usuario (opcional)
app.get('/api/me/totp', requireAuth, wrap(async (req, res) => res.json(totp.status(req.user))));
app.post('/api/me/totp/setup', requireAuth, wrap(async (req, res) => {
  res.json(await totp.setupStart(req.user, await getSetting('app_name', 'ERP')));
}));
app.post('/api/me/totp/enable', requireAuth, wrap(async (req, res) => {
  const r = await totp.setupConfirm(req.user, (req.body || {}).code);
  await audit(req, { entity: 'users', entityId: req.user.id, action: 'update', summary: 'Doble factor activado' });
  res.json(r);
}));
app.post('/api/me/totp/recovery', requireAuth, wrap(async (req, res) => {
  if (!req.user.totp_enabled) throw httpError(400, 'No tienes el doble factor activado');
  const ok = await totp.verifyUser(req.user, (req.body || {}).code);
  if (!ok.ok) throw httpError(400, 'Código incorrecto');
  await audit(req, { entity: 'users', entityId: req.user.id, action: 'update', summary: 'Códigos de recuperación del doble factor renovados' });
  res.json(await totp.newRecovery(req.user));
}));
/** ¿Tiene que usar el doble factor? (marcado en su ficha o super admin con el ajuste «exigir a los super administradores») */
const totpRequired = async (u) => !!u.totp_required || (!!u.is_superadmin && (await getSetting('totp_required_admins', '0')) === '1');
app.post('/api/me/totp/disable', requireAuth, wrap(async (req, res) => {
  if (!req.user.totp_enabled) return res.json({ ok: true });
  if (await totpRequired(req.user)) throw httpError(400, req.user.totp_required ? 'El administrador ha marcado que tu usuario debe tener la verificación en dos pasos' : 'Los super administradores deben tener el doble factor (Ajustes)');
  const ok = await totp.verifyUser(req.user, (req.body || {}).code);
  if (!ok.ok) throw httpError(400, 'Código incorrecto');
  await totp.disable(req.user.id);
  await audit(req, { entity: 'users', entityId: req.user.id, action: 'update', summary: 'Doble factor desactivado' });
  res.json({ ok: true });
}));
app.post('/api/logout', wrap(async (req, res) => { const uid = req.user && req.user.id; await destroySession(req, res); if (uid) require('./live').disconnect(uid); res.json({ ok: true }); }));
// tiempo real: mensajes y avisos al momento (las demás pestañas del usuario se reconectan solas)
app.get('/api/live', requireAuth, (req, res) => require('./live').handler(req, res));

app.get('/api/me', requireAuth, wrap(async (req, res) => {
  const u = req.user;
  res.json({
    id: u.id, name: u.name, email: u.email, phone: u.phone, is_superadmin: u.is_superadmin,
    ...(await (async () => {
      const managed = radius.usesRadius(await radius.radiusConfig(), u); // contraseña gestionada por RADIUS
      return { must_change_password: !!u.must_change_password && !managed, password_managed: managed ? 'radius' : '' };
    })()),
    accessible: !!u.is_accessible,
    font_size: FONT_SIZES.includes(u.font_size) ? u.font_size : 'normal', // tamaño de letra elegido por el usuario
    totp: !!u.totp_enabled,
    totp_required: await totpRequired(u),
    must_setup_totp: !u.totp_enabled && (await totpRequired(u)),
    center_admin: !u.is_superadmin && (await security.centerAdminScope(u)).length > 0,
    extension: u.session_extension || '', ami: (await require('./ami').amiConfig()).enabled,
    roles: u.is_superadmin ? ['Super administrador'] : (await all(`SELECT DISTINCT r.name FROM user_assignments a JOIN roles r ON r.id = a.role_id AND r.deleted_at IS NULL
      WHERE a.user_id = ? AND a.company_id = ? ORDER BY r.name`, u.id, req.companyId || 0)).map((r) => r.name),
    companies: req.companies, company_id: req.companyId,
    app_name: (await getSetting('app_name', '')) || 'Gestión de Aplicaciones',
    // estilo de la interfaz (Ajustes › Plataforma): «verde» (por defecto) o «clasico» (el de antes)
    ui_look: (await getSetting('ui_look', 'verde')) === 'clasico' ? 'clasico' : 'verde',
    login_notice: await loginNotice(u),
    ext_notice: await getSetting('ext_notice_text', ''), // texto del aviso al poner la extensión (vacío: el de siempre)
    brand_logo: await loginLogoVer(), // logo de la organización (Ajustes → Pantalla de acceso): versión para la caché
    // trabajar sin conexión: ver lo ya abierto y guardar cambios que se envían al volver la red
    offline_mode: (await getSetting('offline_mode', '1')) !== '0',
    // documentos de proveedores llegados por correo que esperan (el proveedor no estaba)
    mail_docs: await require('./maildocs').countFor(u).catch(() => 0),
    // notificaciones oficiales (DEHú y BOE) de las empresas en las que es responsable o avisado: cuántas hay sin revisar
    oficial: await (async () => {
      const of = require('./oficial');
      const scope = await of.scopeFor(u).catch(() => []);
      if (!scope.length) return null;
      const sc = of.scopeSql(scope);
      const r = await get(`SELECT COUNT(*) n FROM oficial_notices n WHERE ${sc.sql} AND n.state <> 'descartado' AND n.done_at IS NULL`, ...sc.args);
      return { pending: Number(r.n) };
    })(),
    // servidor réplica: los cambios que se hagan aquí se pierden en la próxima sincronización
    replica: await (async () => { const c = await require('./ha').replicaCfg(); return c && c.enabled ? { last_ok_at: c.last_ok_at || null, interval: c.interval, source: u.is_superadmin ? c.url : null } : null; })(),
  });
}));
app.put('/api/me', requireAuth, wrap(async (req, res) => {
  const { name, phone, current_password, new_password } = req.body || {};
  if (name !== undefined) await run('UPDATE users SET name = ? WHERE id = ?', String(name).trim().slice(0, 120) || req.user.name, req.user.id);
  if (phone !== undefined) await run('UPDATE users SET phone = ? WHERE id = ?', String(phone).trim().slice(0, 40), req.user.id);
  if (new_password) {
    if (radius.usesRadius(await radius.radiusConfig(), req.user)) throw httpError(400, 'Tu contraseña se gestiona en el servidor RADIUS (la de la red de la organización): cámbiala allí.');
    if (req.apiKey) throw httpError(403, 'La contraseña no se puede cambiar con una clave de API');
    if (await security.blocked(security.ipOf(req), req.user.id)) throw httpError(429, 'Demasiados intentos fallidos: espera o pide al administrador que te desbloquee.');
    if (!verify(String(current_password || ''), req.user.password_hash)) {
      await security.failure(security.ipOf(req), req.user, `${req.user.email} (contraseña actual al cambiarla)`);
      throw httpError(400, 'La contraseña actual no es correcta');
    }
    if (String(new_password).length < 8) throw httpError(400, 'La nueva contraseña debe tener al menos 8 caracteres');
    if (String(new_password).length > 1024) throw httpError(400, 'La nueva contraseña es demasiado larga');
    await run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hash(new_password), req.user.id);
    // si alguien conocía la contraseña anterior, pierde sus sesiones abiertas (esta se mantiene)
    await run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', req.user.id, req.user.session_id || 0);
    await audit(req, { entity: 'users', entityId: req.user.id, action: 'password', summary: 'Cambio de contraseña propia' });
  }
  res.json({ ok: true });
}));

// ---------- seguridad: bloqueos por intentos fallidos (super admin: todos; administrador de centro: los de sus centros) ----------
const requireSecurity = (req, res, next) => {
  if (req.user.is_superadmin) return next();
  security.centerAdminScope(req.user).then((sc) => (sc.length ? next() : res.status(403).json({ error: 'Solo administradores' })), (e) => fail(res, e));
};
app.get('/api/security/blocks', requireAuth, requireSecurity, wrap(async (req, res) => {
  res.json({ rows: await security.list(req.user), rules: security.RULES, super: !!req.user.is_superadmin });
}));
app.post('/api/security/blocks/:id/unblock', requireAuth, requireSecurity, wrap(async (req, res) => {
  const r = await security.unblock(req.user, req.params.id);
  if (r === null) throw httpError(404, 'Ya no está bloqueado');
  if (r === false) throw httpError(403, 'Solo puedes desbloquear a los usuarios de tus centros');
  await audit(req, { entity: 'auth', entityId: r.user_id, action: 'unblock', summary: r.kind === 'user' ? `Usuario desbloqueado: ${r.user_name || r.last_ident}` : `IP desbloqueada: ${r.target}` });
  res.json({ ok: true });
}));

// ---------- llamadas con la centralita (AMI) ----------
/** La extensión tiene que existir en la centralita (si no se puede comprobar, se deja pasar). */
async function checkExtension(ext) {
  const ami = require('./ami');
  const cfg = await ami.amiConfig();
  if (!cfg.enabled) return;
  if ((await ami.extensionExists(cfg, ext)) === false) throw httpError(400, `La extensión ${ext} no existe en la centralita`);
}
/** Cambiar o quitar la extensión de esta sesión. */
// aceptar (o no) el aviso al iniciar sesión: queda en la auditoría; si no lo acepta, el navegador cierra la sesión
app.post('/api/me/notice', requireAuth, wrap(async (req, res) => {
  const n = await loginNotice(req.user);
  if (!n) return res.json({ ok: true });
  const accepted = !!(req.body || {}).accepted;
  if (String((req.body || {}).ver || '') !== n.ver) throw httpError(409, 'El aviso ha cambiado: recarga la página');
  if (accepted && !n.acked) await run('UPDATE users SET notice_ack = ? WHERE id = ?', n.ver, req.user.id);
  if (n.accept || !accepted) await audit(req, { entity: 'auth', entityId: req.user.id, action: accepted ? 'notice_ok' : 'notice_no',
    summary: `${accepted ? 'Aceptó' : 'No aceptó'} el aviso «${n.title}» (versión ${n.ver})` });
  res.json({ ok: true });
}));
const FONT_SIZES = ['xs', 'sm', 'normal', 'lg', 'xl'];
/** Tamaño de la letra de la interfaz: lo elige cada usuario y le sigue en cualquier ordenador. */
app.put('/api/me/font', requireAuth, wrap(async (req, res) => {
  const v = String((req.body || {}).font_size || 'normal');
  if (!FONT_SIZES.includes(v)) throw httpError(400, 'Tamaño de letra no válido');
  await run('UPDATE users SET font_size = ? WHERE id = ?', v === 'normal' ? null : v, req.user.id);
  res.json({ font_size: v });
}));
app.put('/api/me/extension', requireAuth, wrap(async (req, res) => {
  const ext = String((req.body || {}).extension || '').trim();
  if (ext && !require('./ami').EXT_RE.test(ext)) throw httpError(400, 'Extensión no válida (números o letras, sin espacios)');
  if (ext) await checkExtension(ext);
  await run('UPDATE sessions SET extension = ? WHERE token = ?', ext || null, req.user.session_token);
  res.json({ extension: ext });
}));
const lastCall = new Map(); // usuario → última llamada (para no lanzar varias seguidas por error)
/** Llamar: suena la extensión del usuario y, al descolgar, la centralita marca el número. */
app.post('/api/call', requireAuth, wrap(async (req, res) => {
  const ami = require('./ami');
  const cfg = await ami.amiConfig();
  if (!cfg.enabled) throw httpError(400, 'La centralita no está configurada (Ajustes → Centralita)');
  const ext = req.user.session_extension;
  if (!ext) throw httpError(400, 'Indica tu extensión para poder llamar');
  const now = Date.now();
  if (now - (lastCall.get(req.user.id) || 0) < 4000) throw httpError(429, 'Espera unos segundos entre llamadas');
  lastCall.set(req.user.id, now);
  const r = await ami.originate(cfg, ext, (req.body || {}).number);
  await audit(req, { entity: 'call', action: 'call', summary: `Llamada desde la extensión ${ext} a ${r.display}` });
  res.json({ ok: true, extension: ext, number: r.display });
}));

// ---------- avisos del usuario (campana) ----------
const notifScope = (req) => ['user_id = ? AND (company_id IS NULL OR company_id = ?)', [req.user.id, req.companyId || 0]];
app.get('/api/notifications', requireAuth, wrap(async (req, res) => {
  const [w, p] = notifScope(req);
  const nw = w.replace(/user_id|company_id/g, (m) => 'n.' + m);
  // filtros: solo sin leer y tipo (date = vencimientos, rule = altas y cambios, transfer = traspasos)
  const extra = []; const ep = [];
  if (req.query.unread === '1') extra.push('n.read_at IS NULL');
  if (['date', 'rule', 'transfer', 'qr', 'mail', 'access', 'oficial', 'maildoc'].includes(req.query.kind)) { extra.push('n.kind = ?'); ep.push(req.query.kind); }
  const items = await all(`SELECT n.*, a.name app_name, a.icon app_icon, a.\`key\` rec_app_key,
      (SELECT 1 FROM due_done x WHERE x.rule_id = n.rule_id AND x.record_id = n.record_id AND x.due = n.due) done,
      -- el registro al que lleva (o el propio, p. ej. el documento de la multa) ya no existe o está en la papelera
      (n.link_record IS NOT NULL AND NOT EXISTS (SELECT 1 FROM records lr WHERE lr.id = n.link_record AND lr.deleted_at IS NULL))
        OR (n.record_id IS NOT NULL AND n.kind NOT IN ('oficial', 'maildoc') AND NOT EXISTS (SELECT 1 FROM records rr WHERE rr.id = n.record_id AND rr.deleted_at IS NULL)) gone
    FROM notifications n LEFT JOIN apps a ON a.id = n.app_id
    WHERE ${nw}${extra.map((x) => ' AND ' + x).join('')} ORDER BY n.id DESC LIMIT ?`, ...p, ...ep, Math.min(Number(req.query.limit) || 50, 300));
  // vencimientos: datos para poder marcarlos como hechos desde aquí
  const rules = Object.fromEntries((await require('./notify').dateRules()).map((r) => [r.id, r]));
  const { ymd, daysBetween } = require('./notify');
  const grantCache = {};
  const { grantsFor: gf, can: canDo } = require('./auth');
  for (const n of items) {
    n.done = !!n.done; n.gone = !!Number(n.gone);
    // ¿sigue pudiendo verlo? (p. ej. el vehículo se traspasó a otro centro)
    if (!n.gone && n.link_app && n.link_record) {
      const lr = await get('SELECT r.center_id, r.created_by, a.id app_id, a.parent_app_id, a.own_perms FROM records r JOIN apps a ON a.id = r.app_id WHERE r.id = ?', n.link_record);
      if (lr) {
        const pa = require('./auth').permAppId({ id: lr.app_id, parent_app_id: lr.parent_app_id, own_perms: lr.own_perms });
        grantCache[pa] = grantCache[pa] || await gf(req.user, req.companyId, pa);
        n.no_access = !canDo(grantCache[pa], 'view', req.user, lr);
      }
    }
    // dato enviado desde el QR: cuántos quedan por confirmar en ese registro (se aceptan o rechazan desde el aviso)
    if (n.kind === 'qr' && n.record_id && !n.gone && !n.no_access) n.qr_pending = Number((await get("SELECT COUNT(*) c FROM qr_inputs WHERE record_id = ? AND status = 'pending'", n.record_id)).c);
    // subapartado (p. ej. la multa está en Documentos): al abrir, la ficha del vehículo en esa pestaña
    n.link_tab = n.rec_app_key && n.link_app && n.rec_app_key !== n.link_app ? n.rec_app_key : null;
    const r = n.kind === 'date' && n.rule_id && rules[n.rule_id];
    if (r && n.due && !n.done && !n.gone && !n.no_access) {
      const f = await get('SELECT label FROM fields WHERE app_id = ? AND `key` = ?', r.app_id, r.date_field);
      n.due_item = { rule_id: r.id, rule: r.name, rec_id: n.record_id, app_key: r.app_key, date_field: r.date_field, date: n.due,
        field_label: f ? f.label : r.date_field, main_title: n.title.replace(/^[^:]*:\s*/, ''), item_title: '', days: daysBetween(ymd(), n.due) };
    }
  }
  const unread = (await get(`SELECT COUNT(*) n FROM notifications WHERE ${w} AND read_at IS NULL`, ...p)).n;
  const kinds = Object.fromEntries((await all(`SELECT kind, COUNT(*) n, SUM(read_at IS NULL) u FROM notifications WHERE ${w} GROUP BY kind`, ...p))
    .map((k) => [k.kind, { total: Number(k.n), unread: Number(k.u) }]));
  res.json({ unread: Number(unread), kinds, items });
}));
app.get('/api/notifications/count', requireAuth, wrap(async (req, res) => {
  const [w, p] = notifScope(req);
  const r = await get(`SELECT COUNT(*) n, MAX(id) last FROM notifications WHERE ${w} AND read_at IS NULL`, ...p);
  res.json({ unread: Number(r.n), last: r.last ? Number(r.last) : 0 });
}));
app.post('/api/notifications/:id/read', requireAuth, wrap(async (req, res) => {
  await run('UPDATE notifications SET read_at = UTC_TIMESTAMP() WHERE id = ? AND user_id = ? AND read_at IS NULL', Number(req.params.id), req.user.id);
  res.json({ ok: true });
}));
app.post('/api/notifications/:id/unread', requireAuth, wrap(async (req, res) => {
  await run('UPDATE notifications SET read_at = NULL WHERE id = ? AND user_id = ?', Number(req.params.id), req.user.id);
  res.json({ ok: true });
}));
app.delete('/api/notifications/:id', requireAuth, wrap(async (req, res) => {
  await run('DELETE FROM notifications WHERE id = ? AND user_id = ?', Number(req.params.id), req.user.id);
  res.json({ ok: true });
}));
/** Borra los avisos ya leídos (de esta empresa). */
app.post('/api/notifications/clear-read', requireAuth, wrap(async (req, res) => {
  const [w, p] = notifScope(req);
  const r = await run(`DELETE FROM notifications WHERE ${w} AND read_at IS NOT NULL`, ...p);
  res.json({ ok: true, deleted: r.changes });
}));
app.post('/api/notifications/read-all', requireAuth, wrap(async (req, res) => {
  const [w, p] = notifScope(req);
  await run(`UPDATE notifications SET read_at = UTC_TIMESTAMP() WHERE ${w} AND read_at IS NULL`, ...p);
  // limpieza: los leídos de hace más de 6 meses
  await run('DELETE FROM notifications WHERE user_id = ? AND read_at < UTC_TIMESTAMP() - INTERVAL 180 DAY', req.user.id);
  res.json({ ok: true });
}));

// ---------- enlaces de un solo uso para contraseñas compartidas ----------
app.post('/api/share/:code', wrap(async (req, res) => {
  const out = await tx(async () => {
    const s = await get(`SELECT * FROM share_links WHERE code = ? AND expires_at > UTC_TIMESTAMP() AND views < max_views FOR UPDATE`,
      String(req.params.code).toUpperCase());
    if (!s) throw httpError(410, 'El enlace no existe, ha caducado o ya se ha utilizado');
    const rec = await get('SELECT r.*, a.name app_name, a.title_field FROM records r JOIN apps a ON a.id = r.app_id WHERE r.id = ? AND r.deleted_at IS NULL', s.record_id);
    if (!rec) throw httpError(410, 'El registro ya no está disponible');
    const f = await get('SELECT label FROM fields WHERE app_id = ? AND `key` = ?', rec.app_id, s.field_key);
    const data = JSON.parse(rec.data);
    await run('UPDATE share_links SET views = views + 1 WHERE code = ?', s.code);
    await audit(req, { entity: 'record', entityId: rec.id, appId: rec.app_id, companyId: rec.company_id, action: 'share_open', summary: `Enlace de contraseña abierto (${s.code}) desde ${req.ip}` });
    return { app: rec.app_name, title: data[rec.title_field] || '', label: f ? f.label : s.field_key, value: decryptOrFail(data[s.field_key]), remaining: s.max_views - s.views - 1 };
  });
  res.json(out);
}));
app.get('/s/:code', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'share.html')));
// Aprobar o rechazar por correo una solicitud de acceso desde fuera (enlace firmado a cada super admin, ver access.js)
const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const accessPage = (title, body) => `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${escHtml(title)}</title></head><body style="font:16px/1.5 system-ui,sans-serif;max-width:560px;margin:10vh auto;padding:0 20px;color:#1e2823;background:#f3f1ea">
<div style="background:#fffdf8;border-radius:18px;padding:26px 28px;box-shadow:0 10px 28px rgba(45,38,20,.08)"><h1 style="font-size:1.35rem;margin:0 0 12px">${escHtml(title)}</h1>${body}</div></body></html>`;
app.get('/acceso/decidir', wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const l = await access.mailLink(req.query);
  if (l.error) return res.status(l.error.startsWith('El enlace no es') ? 404 : 410).type('html').send(accessPage('🔐 Solicitud de acceso', `<p>${escHtml(l.error)}</p>`));
  const { d, admin } = l;
  const hid = ['d', 'u', 's'].map((k) => `<input type="hidden" name="${k}" value="${escHtml(req.query[k])}">`).join('');
  const btn = (a, label, bg) => `<button name="a" value="${a}" style="font:inherit;font-weight:600;border:0;border-radius:10px;padding:10px 18px;cursor:pointer;color:#fff;background:${bg}">${label}</button>`;
  res.type('html').send(accessPage('🔐 Solicitud de acceso desde fuera', `
<p><strong>${escHtml(d.user_name || 'Usuario')}</strong>${d.user_email ? ` (${escHtml(d.user_email)})` : ''} pide entrar en el ERP desde fuera de la red.</p>
<ul style="padding-left:20px"><li>Dispositivo: ${escHtml(d.name)}</li><li>Desde: ${escHtml(d.last_ip || '')}${d.last_country ? ` (${escHtml(access.countryName(d.last_country))})` : ''}</li>
${d.note ? `<li>Motivo: «${escHtml(d.note)}»</li>` : ''}<li>Pedido: ${escHtml(String(d.created_at).slice(0, 16))} (UTC)</li></ul>
<p style="color:#6b766f;font-size:.9rem">Decides como ${escHtml(admin.name)}. Si no conoces esta solicitud, recházala.</p>
<form method="post" action="/acceso/decidir" style="display:flex;gap:10px;flex-wrap:wrap">${hid}${btn('approve', '✔ Aprobar', '#1f5c43')}${btn('deny', '✖ Rechazar', '#b42318')}</form>`));
}));
app.post('/acceso/decidir', express.urlencoded({ extended: false, limit: '4kb' }), wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const b = req.body || {};
  const l = await access.mailLink(b);
  if (l.error) return res.status(410).type('html').send(accessPage('🔐 Solicitud de acceso', `<p>${escHtml(l.error)}</p>`));
  const action = b.a === 'approve' ? 'approve' : b.a === 'deny' ? 'deny' : null;
  if (!action) return res.status(400).type('html').send(accessPage('🔐 Solicitud de acceso', '<p>Elige Aprobar o Rechazar.</p>'));
  const d = await access.decide(l.admin, l.d.id, action);
  await audit({ user: l.admin, ip: req.ip, headers: req.headers }, { entity: 'device', entityId: d.id, action,
    summary: `Dispositivo ${action === 'approve' ? 'aprobado' : 'rechazado'} desde el correo: ${d.name}${d.last_ip ? ` (${d.last_ip})` : ''} de ${l.d.user_name || 'usuario'}` });
  res.type('html').send(accessPage(action === 'approve' ? '✔ Acceso aprobado' : '✖ Acceso rechazado',
    `<p>${action === 'approve' ? `${escHtml(l.d.user_name || 'El usuario')} ya puede entrar desde «${escHtml(d.name)}», también desde fuera de la red. Se le ha avisado.` : `Se ha rechazado el acceso de ${escHtml(l.d.user_name || 'el usuario')} desde «${escHtml(d.name)}». Se le ha avisado.`}</p>
<p style="color:#6b766f;font-size:.9rem">Puedes retirar la confianza cuando quieras en Seguridad › Dispositivos de confianza.</p>`));
}));

// ---------- réplica (alta disponibilidad): el servidor réplica se trae los datos con la clave de sincronización ----------
const ha = require('./ha');
app.get('/api/sync/info', wrap(async (req, res) => {
  await ha.verifySourceKey(req);
  const pkg = require('../package.json');
  const co = await get('SELECT name FROM companies WHERE deleted_at IS NULL ORDER BY id LIMIT 1');
  res.json({ app_version: pkg.version, name: (await getSetting('app_name', '')) || (co ? co.name : '') });
}));
app.get('/api/sync/pull', wrap(async (req, res) => {
  const { cfg, key, ip } = await ha.verifySourceKey(req);
  await ha.markPulled(cfg, ip);
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('X-Accel-Buffering', 'no');
  await require('./dump').writeDumpTo(res, { mode: 'full', kind: 'migration', pass: key });
}));
// réplica incremental: la réplica manda las huellas de bloques que conoce y recibe solo los que han cambiado
app.post('/api/sync/delta', wrap(async (req, res) => {
  const { cfg, key, ip } = await ha.verifySourceKey(req);
  await ha.markPulled(cfg, ip);
  const b = req.body || {};
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('X-Accel-Buffering', 'no');
  await require('./syncdelta').writeDeltaTo(res, { known: b.known && typeof b.known === 'object' ? b.known : {}, full: !!b.full, pass: key });
}));
app.get('/api/sync/blob/:hash', wrap(async (req, res) => {
  await ha.verifySourceKey(req);
  if (!/^[a-f0-9]{64}$/.test(req.params.hash)) throw httpError(400, 'Huella no válida');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.send(await require('./storage').getFile(req.params.hash));
}));

// ---------- traslado directo a otro servidor (sin sesión: con el código de traslado del origen) ----------
const migrate = require('./migrate');
app.get('/api/migration/info', wrap(async (req, res) => {
  await migrate.verifyCode(req.headers['x-migration-code']);
  res.json(await migrate.sourceInfo());
}));
app.get('/api/migration/pull', wrap(async (req, res) => {
  const code = req.headers['x-migration-code'];
  await migrate.verifyCode(code);
  const mode = migrate.MODES.includes(req.query.mode) ? req.query.mode : 'full';
  await migrate.markUsed();
  await audit(req, { entity: 'backup', action: 'export', summary: `Traslado directo: ${mode === 'full' ? 'todos los datos' : 'la estructura'} enviados a ${req.ip}` });
  await migrate.streamTo(res, mode, code);
}));
// un archivo del almacén del origen (lo pide el destino tras traerse los datos)
app.get('/api/migration/blob/:hash', wrap(async (req, res) => {
  await migrate.keepAlive(await migrate.verifyCode(req.headers['x-migration-code']));
  if (!/^[a-f0-9]{64}$/.test(req.params.hash)) throw httpError(400, 'Huella no válida');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.send(await require('./storage').getFile(req.params.hash));
}));
// estado de un traslado en marcha (sin sesión: al aplicarlo se cierran todas las sesiones; el id es aleatorio)
app.get('/api/migration/jobs/:id', wrap(async (req, res) => {
  const j = migrate.jobStatus(req.params.id);
  res.json({ id: j.id, kind: j.kind, state: j.state, step: j.step, done: j.done, total: j.total, bytes: j.bytes || 0, error: j.error, code: j.code, result: j.result });
}));

// ---------- API ----------
app.use('/api/apps', requireAuth, recordsRouter);
app.use('/api/admin/mail', requireSuper, require('./routes/buzon'));
// notificaciones oficiales de las empresas (DEHú con su certificado y Tablón Edictal del BOE)
app.use('/api/oficial', requireAuth, require('./routes/oficial'));
app.use('/api/mail-docs', requireAuth, require('./routes/maildocs'));
app.use('/api/admin/access', requireSuper, require('./routes/access'));
app.use('/api/admin', requireSuper, adminRouter);
app.use('/api/chat', requireAuth, require('./chat').router);
app.use('/api/tpv', requireAuth, require('./tpv').router);
app.get('/api/companies/:id/centers', requireAuth, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!(await userCompanies(req.user)).some((c) => c.id === id)) throw httpError(403, 'Sin acceso');
  // Solo los centros asignados al usuario (todos si es super admin o tiene acceso a toda la empresa)
  const full = req.user.is_superadmin || await get('SELECT 1 FROM user_assignments WHERE user_id = ? AND company_id = ? AND center_id IS NULL LIMIT 1', req.user.id, id);
  res.json(await all(`SELECT id, code, name, kind FROM centers WHERE company_id = ? AND deleted_at IS NULL
    ${full ? '' : 'AND id IN (SELECT center_id FROM user_assignments WHERE user_id = ? AND company_id = ?)'} ORDER BY code, name`,
  ...(full ? [id] : [id, req.user.id, id])));
}));
app.get('/api/companies/:id/logo', requireAuth, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!(await userCompanies(req.user)).some((c) => c.id === id)) throw httpError(403, 'Sin acceso');
  const row = await get('SELECT logo FROM companies WHERE id = ?', id);
  const m = row && row.logo && row.logo.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/);
  if (!m) throw httpError(404, 'Sin logo');
  res.setHeader('Content-Type', m[1]);
  res.setHeader('Cache-Control', 'private, no-cache');
  res.send(Buffer.from(m[2], 'base64'));
}));
// logo de una marca de una lista maestra (vehículos, aceites): lo ve cualquiera que haya entrado
app.get('/api/catalog-logo/:id', requireAuth, wrap(async (req, res) => {
  const l = await require('./catalog-update').logoOf(req.params.id);
  if (!l) throw httpError(404, 'Sin logo');
  res.setHeader('Content-Type', l.mime);
  res.setHeader('Cache-Control', 'private, max-age=86400'); // la URL lleva la versión (?v=)
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.send(l.data);
}));
// ---------- código QR (público): lo que ve el cliente al escanear el QR de su parte ----------
async function qrHit(req) {
  const ip = security.ipOf(req);
  if (await security.blocked(ip, null)) throw httpError(429, 'Demasiados intentos desde esta conexión. Inténtalo más tarde.');
  const hit = await require('./qr').lookup(req.params.token);
  if (!hit) { await security.failure(ip, null, 'QR'); throw httpError(404, 'Código no válido o el documento ya no existe'); }
  return hit;
}
app.get('/api/public/qr/:token', wrap(async (req, res) => {
  const hit = await qrHit(req);
  const pin = hit.data[hit.field.key].pin;
  if (hit.field.options.protect && pin) {
    const co = await get('SELECT name FROM companies WHERE id = ?', hit.rec.company_id);
    return res.json({ protected: true, company: co ? { name: co.name } : null, app: { name: hit.app.name, icon: hit.app.icon, color: hit.app.color } });
  }
  res.json(await require('./qr').publicView(hit));
}));
app.post('/api/public/qr/:token', wrap(async (req, res) => {
  const hit = await qrHit(req);
  const pin = hit.data[hit.field.key].pin;
  if (hit.field.options.protect && pin && String((req.body || {}).pin || '').replace(/\D/g, '') !== pin) {
    await security.failure(security.ipOf(req), null, 'código QR');
    throw httpError(401, 'El código no es correcto. Lo tienes impreso junto al QR.');
  }
  res.json(await require('./qr').publicView(hit));
}));
// datos que envía quien escanea (p. ej. los km): quedan pendientes hasta que alguien con permiso los acepta
app.post('/api/public/qr/:token/report', wrap(async (req, res) => {
  const hit = await qrHit(req);
  const pin = hit.data[hit.field.key].pin;
  if (hit.field.options.protect && pin && String((req.body || {}).pin || '').replace(/\D/g, '') !== pin) {
    await security.failure(security.ipOf(req), null, 'código QR');
    throw httpError(401, 'El código no es correcto. Lo tienes impreso junto al QR.');
  }
  res.status(201).json(await require('./qr').submit(hit, req.body || {}, security.ipOf(req)));
}));
app.get('/api/public/qr/:token/logo', wrap(async (req, res) => {
  const hit = await require('./qr').lookup(req.params.token);
  const row = hit && await get('SELECT logo FROM companies WHERE id = ?', hit.rec.company_id);
  const m = row && row.logo && row.logo.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/);
  if (!m) throw httpError(404, 'Sin logo');
  res.setHeader('Content-Type', m[1]); res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(Buffer.from(m[2], 'base64'));
}));
app.use('/api', (req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));

// ---------- frontend ----------
app.use('/vendor/sortable.min.js', (req, res) => res.sendFile(require.resolve('sortablejs/Sortable.min.js')));
// banderas (SVG) para documentos y matrículas
app.use('/vendor/flags', express.static(path.join(path.dirname(require.resolve('flag-icons/package.json')), 'flags', '4x3'), { maxAge: '30d', immutable: true }));
// las mismas reglas de validación (DNI, NIE, matrículas…) para el navegador, como módulo
const validatorsJs = `const module = { exports: {} };\n${require('fs').readFileSync(path.join(__dirname, 'validators.js'), 'utf8').replace("'use strict';", '')}\nexport default module.exports;\n`;
app.get('/js/validators.js', (req, res) => { res.type('application/javascript').send(validatorsJs); });
const tpvCalcJs = `const module = { exports: {} };\n${require('fs').readFileSync(path.join(__dirname, 'tpvcalc.js'), 'utf8').replace("'use strict';", '')}\nexport default module.exports;\n`;
app.get('/js/tpv-calc.js', (req, res) => { res.type('application/javascript').send(tpvCalcJs); });
// el diseño del ticket (plantilla por bloques → renglones → HTML), el mismo que usa la impresora
const tpvTicketJs = `import CALC from './tpv-calc.js';\nconst require = () => CALC;\nconst Buffer = { from: (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) };\nconst module = { exports: {} };\n${require('fs').readFileSync(path.join(__dirname, 'tpvticket.js'), 'utf8').replace("'use strict';", '')}\nexport default module.exports;\n`;
app.get('/js/tpv-ticket.js', (req, res) => { res.type('application/javascript').send(tpvTicketJs); });
app.use('/vendor/html2pdf.bundle.min.js', (req, res) => res.sendFile(path.join(path.dirname(require.resolve('html2pdf.js/package.json')), 'dist', 'html2pdf.bundle.min.js')));
app.get('/qr/:token', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'qr.html')));
// el service worker y el manifiesto se revisan siempre (si no, una versión vieja podría quedarse en el móvil)
app.get('/manifest.webmanifest', (req, res, next) => { res.setHeader('Cache-Control', 'no-cache'); res.type('application/manifest+json'); next(); });
// El service worker lleva la lista de ficheros de la interfaz y una versión: al actualizar el ERP cambia y se renueva la copia sin conexión.
let swCache = null;
const fs = require('fs');
app.get('/sw.js', (req, res) => {
  if (!swCache || process.env.NODE_ENV !== 'production') {
    const pub = path.join(__dirname, '..', 'public');
    const files = ['/', '/css/app.css', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/iconos.svg',
      ...fs.readdirSync(path.join(pub, 'js')).filter((f) => f.endsWith('.js') && !/-page\.js$/.test(f)).map((f) => `/js/${f}`), '/js/validators.js', '/js/tpv-calc.js', '/js/tpv-ticket.js'];
    const h = require('crypto').createHash('sha1');
    for (const f of files.slice(1)) { if (f === '/js/validators.js' || f === '/js/tpv-calc.js' || f === '/js/tpv-ticket.js') continue; try { h.update(fs.readFileSync(path.join(pub, f))); } catch { /* nada */ } }
    h.update(validatorsJs + tpvCalcJs + tpvTicketJs); // los que se generan desde el servidor también cuentan para la versión
    swCache = fs.readFileSync(path.join(pub, 'sw.js'), 'utf8')
      .replace("'__VERSION__'", JSON.stringify(h.digest('hex').slice(0, 10)))
      .replace("'__FILES__'", JSON.stringify(files));
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.type('application/javascript').send(swCache);
});
app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

// Errores no controlados → JSON
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => fail(res, err));

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || undefined; // p. ej. 127.0.0.1 para escuchar solo detrás del proxy
if (require.main === module) {
  app.ready
    .then(() => { require('./backup').startScheduler(); require('./notify').startDateScheduler(); require('./storage').start(); require('./ha').start(); require('./search').start(); require('./chat').startMailer(); require('./auditkeep').start(); require('./datestatus').start(); require('./auth').startIdleSweeper(); require('./buzon').start(); require('./oficial').start(); require('./geoip').startUpdater(async () => (await access.config(true)).geo); return app.listen(PORT, HOST, () => console.log(`ERP escuchando en http://${HOST || 'localhost'}:${PORT} (MariaDB: ${db.DB_NAME})`)); })
    .catch((e) => { console.error('No se pudo conectar a MariaDB:', e.message); process.exit(1); });
}
module.exports = app;
