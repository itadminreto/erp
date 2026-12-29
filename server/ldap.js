'use strict';
// Inicio de sesión con la cuenta del dominio (Active Directory, por LDAP). Solo entra quien esté en el grupo elegido
// (también si está dentro de otro grupo que sea miembro). La primera vez, si está activado, se crea el usuario en el ERP
// con el rol, la empresa y el centro por defecto.
const { Client } = require('ldapts');
const { all, get, run } = require('./db');
const httpError = (status, msg) => Object.assign(new Error(msg), { status });

const KEYS = ['ldap_enabled', 'ldap_url', 'ldap_starttls', 'ldap_tls_verify', 'ldap_ca', 'ldap_base_dn', 'ldap_bind_dn', 'ldap_bind_password',
  'ldap_group_dn', 'ldap_nested', 'ldap_timeout', 'ldap_auto_create', 'ldap_default_company', 'ldap_default_center', 'ldap_default_role', 'ldap_domain'];

async function config() {
  const { decryptSafe } = require('./crypto');
  const s = Object.fromEntries((await all("SELECT `key`, value FROM settings WHERE `key` LIKE 'ldap\\_%'")).map((r) => [r.key, r.value || '']));
  return {
    enabled: s.ldap_enabled === '1',
    urls: String(s.ldap_url || '').split(/[\s,;]+/).filter(Boolean),
    startTls: s.ldap_starttls === '1',
    verify: s.ldap_tls_verify !== '0',
    ca: s.ldap_ca || '',
    baseDn: s.ldap_base_dn || '',
    bindDn: s.ldap_bind_dn || '',
    bindPassword: s.ldap_bind_password ? decryptSafe(s.ldap_bind_password, 'la contraseña de la cuenta de servicio del dominio') : '',
    groupDn: s.ldap_group_dn || '',
    nested: s.ldap_nested !== '0',
    timeout: Math.min(Math.max(Number(s.ldap_timeout) || 8, 2), 30) * 1000,
    autoCreate: s.ldap_auto_create === '1',
    defCompany: Number(s.ldap_default_company) || null,
    defCenter: Number(s.ldap_default_center) || null,
    defRole: Number(s.ldap_default_role) || null,
    domain: s.ldap_domain || '',
  };
}

/** ¿Este usuario del ERP entra con su cuenta del dominio? */
function usesLdap(cfg, user, radiusOn) {
  if (!cfg.enabled || !user) return false;
  if (user.auth_method === 'ldap') return true;
  return user.auth_method === '' && !radiusOn; // «Según Ajustes»: el dominio, si RADIUS no está activado
}

/** Escapa un valor para un filtro LDAP (RFC 4515). */
const esc = (v) => String(v).replace(/[\\*()\0]/g, (c) => `\\${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
/** «DOMINIO\ana» → «ana»; «ana@dominio.local» y «ana» se quedan igual. */
const bare = (ident) => String(ident).trim().replace(/^[^\\]+\\/, '');

/** Errores de LDAP/AD en español. */
function explain(e, stage) {
  const m = String(e && (e.message || e.code || e) || '');
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|timeout|Connection closed|socket/i.test(m)) return 'No se puede conectar con el controlador de dominio. Revisa la dirección, el puerto (636 para ldaps://) y el cortafuegos.';
  if (/certificate|self.signed|CERT_|unable to verify|altnames|DEPTH_ZERO/i.test(m)) return `El certificado del controlador de dominio no es de confianza (${m}). Pega el certificado de la entidad emisora (CA) o, solo para probar, desactiva la comprobación.`;
  if (/InvalidCredentials|data 52e/i.test(m) || (e && e.code === 49)) return stage === 'service' ? 'La cuenta de servicio o su contraseña no son correctas.' : 'Usuario o contraseña incorrectos';
  if (/data 532|data 773/i.test(m)) return 'La contraseña del dominio ha caducado o hay que cambiarla: cámbiala en Windows y vuelve a intentarlo.';
  if (/data 533/i.test(m)) return 'La cuenta del dominio está desactivada.';
  if (/data 775/i.test(m)) return 'La cuenta del dominio está bloqueada.';
  if ((/NoSuchObject/i.test(m) || (e && e.code === 32)) && stage === 'service') return 'No existe la cuenta de servicio con ese DN. Cópialo de: Get-ADUser svc-erp | Select-Object DistinguishedName';
  if (/NoSuchObject/i.test(m) || (e && e.code === 32)) return 'No existe la base de búsqueda (DN base) en el dominio. Revísala.';
  if (/confidentiality|StrongAuth/i.test(m) || (e && e.code === 8)) return 'El dominio exige conexión cifrada: usa ldaps:// o activa StartTLS.';
  return m;
}

async function connect(cfg, url) {
  const tlsOptions = { rejectUnauthorized: cfg.verify, ...(cfg.ca ? { ca: [cfg.ca] } : {}) };
  // ojo: con tlsOptions la librería conecta con TLS aunque sea ldap://; para ldap:// solo se usan con StartTLS
  const c = new Client({ url, timeout: cfg.timeout, connectTimeout: cfg.timeout, ...(url.startsWith('ldaps://') ? { tlsOptions } : {}) });
  if (cfg.startTls && url.startsWith('ldap://')) await c.startTLS(tlsOptions);
  return c;
}

/** Prueba cada controlador hasta que uno responda; `fn(client)` hace el trabajo. */
async function withDc(cfg, fn) {
  if (!cfg.urls.length) throw httpError(400, 'Falta la dirección del controlador de dominio (p. ej. ldaps://dc1.asociacion.local)');
  let last;
  for (const url of cfg.urls) {
    let c;
    try {
      c = await connect(cfg, url);
      if (cfg.bindDn) {
        try { await c.bind(cfg.bindDn, cfg.bindPassword); } catch (e) { throw Object.assign(new Error(explain(e, 'service')), { fatal: true }); }
      }
      return await fn(c, url);
    } catch (e) {
      last = e;
      if (e.fatal || e.status) throw e;
    } finally { if (c) c.unbind().catch(() => {}); }
  }
  throw Object.assign(new Error(explain(last)), { unreachable: true });
}

const ATTRS = ['distinguishedName', 'sAMAccountName', 'userPrincipalName', 'mail', 'displayName', 'givenName', 'sn', 'telephoneNumber', 'userAccountControl'];
const one = (v) => (Array.isArray(v) ? v[0] : v) || '';
/** Los nombres de atributo pueden venir con otras mayúsculas (según el servidor): se dejan como en ATTRS. */
const CANON = Object.fromEntries(ATTRS.map((a) => [a.toLowerCase(), a]));
const canon = (e) => {
  const out = {};
  for (const [k, v] of Object.entries(e)) { const c = CANON[k.toLowerCase()] || k; if (!(Array.isArray(v) && !v.length && out[c] !== undefined)) out[c] = v; }
  for (const [k, v] of Object.entries(e)) { const c = CANON[k.toLowerCase()] || k; if (Array.isArray(out[c]) && !out[c].length && !(Array.isArray(v) && !v.length)) out[c] = v; }
  return out;
};

async function findUser(c, cfg, ident) {
  const x = esc(bare(ident));
  const filter = `(&(objectCategory=person)(objectClass=user)(|(sAMAccountName=${x})(userPrincipalName=${x})(mail=${x})))`;
  const { searchEntries } = await c.search(cfg.baseDn, { scope: 'sub', filter, attributes: ATTRS, sizeLimit: 2 });
  if (searchEntries.length > 1) throw httpError(409, `Hay varias cuentas del dominio que coinciden con «${bare(ident)}»: entra con tu usuario (sAMAccountName).`);
  return searchEntries[0] ? canon(searchEntries[0]) : null;
}

async function inGroup(c, cfg, dn) {
  if (!cfg.groupDn) return true;
  const rule = cfg.nested ? 'memberOf:1.2.840.113556.1.4.1941:' : 'memberOf';
  const { searchEntries } = await c.search(cfg.baseDn, { scope: 'sub', filter: `(&(distinguishedName=${esc(dn)})(${rule}=${esc(cfg.groupDn)}))`, attributes: ['distinguishedName'], sizeLimit: 1 });
  return searchEntries.length > 0;
}

/**
 * Valida usuario y contraseña en el dominio. Devuelve { ok, entry, reason, server }.
 * Lanza un error con `unreachable` si no responde ningún controlador.
 */
async function authenticate(cfg, ident, password) {
  if (!password) return { ok: false, reason: 'sin contraseña' };
  return withDc(cfg, async (c, url) => {
    const e = await findUser(c, cfg, ident);
    if (!e) return { ok: false, reason: 'no existe en el dominio', server: url };
    const dn = one(e.distinguishedName) || e.dn;
    if (Number(one(e.userAccountControl)) & 2) return { ok: false, reason: 'cuenta desactivada en el dominio', server: url };
    if (!(await inGroup(c, cfg, dn))) return { ok: false, reason: 'no está en el grupo permitido', notInGroup: true, server: url };
    // la contraseña se comprueba con otra conexión, entrando como esa persona
    const uc = await connect(cfg, url);
    try { await uc.bind(dn, password); } catch (err) { return { ok: false, reason: explain(err, 'user'), server: url }; } finally { uc.unbind().catch(() => {}); }
    return { ok: true, entry: e, server: url };
  });
}

/** Busca la cuenta (sin contraseña) para la prueba de Ajustes. */
async function testLookup(cfg, ident) {
  return withDc(cfg, async (c, url) => {
    const out = { server: url };
    if (cfg.groupDn) {
      const g = await c.search(cfg.baseDn, { scope: 'sub', filter: `(distinguishedName=${esc(cfg.groupDn)})`, attributes: ['cn'], sizeLimit: 1 });
      if (g.searchEntries.length) out.group = 'encontrado';
      else {
        // el DN no existe: se buscan grupos con ese nombre para proponer el DN correcto
        const cn = (/^\s*CN=((?:\\,|[^,])+)/i.exec(cfg.groupDn) || [])[1] || '';
        const alt = cn ? (await c.search(cfg.baseDn, { scope: 'sub', filter: `(&(objectClass=group)(|(cn=${esc(cn)})(sAMAccountName=${esc(cn)})))`, attributes: ['distinguishedName'], sizeLimit: 5 })).searchEntries : [];
        const dns = alt.map((x) => one(canon(x).distinguishedName) || x.dn).filter(Boolean);
        out.group = dns.length ? `NO encontrado con ese DN. ¿Es este? ${dns.join(' · ')}` : 'NO encontrado (revisa el DN del grupo)';
        if (dns.length) out.group_suggest = dns;
      }
    }
    if (ident) {
      const e = await findUser(c, cfg, ident);
      if (!e) out.user = `«${bare(ident)}» no existe en el dominio`;
      else {
        out.user = `${one(e.displayName) || one(e.sAMAccountName)} (${one(e.mail) || one(e.userPrincipalName)})`;
        out.in_group = await inGroup(c, cfg, one(e.distinguishedName) || e.dn);
      }
    }
    return out;
  });
}

/** Datos del ERP a partir de la cuenta del dominio. */
function profile(e) {
  const sam = one(e.sAMAccountName);
  const mail = String(one(e.mail) || one(e.userPrincipalName) || '').toLowerCase();
  const name = one(e.displayName) || [one(e.givenName), one(e.sn)].filter(Boolean).join(' ') || sam;
  return { sam, mail, name: String(name).slice(0, 150), phone: String(one(e.telephoneNumber) || '').slice(0, 40) };
}

/** Usuario del ERP de esa cuenta (el enlazado o el de su correo), o null. */
async function findErpUser(p) {
  let u = await get('SELECT * FROM users WHERE ad_username = ? AND deleted_at IS NULL', p.sam);
  if (!u && p.mail) u = await get('SELECT * FROM users WHERE email = ? AND deleted_at IS NULL', p.mail);
  return u || null;
}

/** Crea el usuario del ERP de una cuenta del dominio con sus accesos (empresa › centro › casa › rol). */
async function createFromEntry(e, assignments, by, req) {
  const p = profile(e);
  if (!p.mail) throw httpError(400, `${p.name}: su cuenta del dominio no tiene correo`);
  if (await get('SELECT id FROM users WHERE email = ? AND deleted_at IS NULL', p.mail)) throw httpError(409, `${p.name}: ya hay un usuario con el correo ${p.mail}`);
  const id = Number((await run(`INSERT INTO users (email, name, phone, password_hash, auth_method, ad_username, is_superadmin, active, must_change_password)
    VALUES (?, ?, ?, NULL, 'ldap', ?, 0, 1, 0)`, p.mail, p.name, p.phone || null, p.sam)).lastInsertRowid);
  for (const a of assignments) {
    await run('INSERT INTO user_assignments (user_id, company_id, center_id, house_id, role_id) VALUES (?, ?, ?, ?, ?)', id, a.company_id, a.center_id || null, a.house_id || null, a.role_id);
  }
  const { audit } = require('./audit');
  const user = await get('SELECT * FROM users WHERE id = ?', id);
  await audit(by ? req : { user, ip: req.ip }, { entity: 'user', entityId: id, action: 'create', summary: `Usuario creado ${by ? 'desde el dominio' : 'al entrar con el dominio'}: ${p.name} (${p.sam})` });
  return user;
}

/** Personas del grupo permitido (también las de grupos dentro del grupo), con su usuario del ERP si lo tienen. */
async function groupMembers(cfg) {
  if (!cfg.groupDn) throw httpError(400, 'Falta el grupo que puede entrar (Ajustes › Dominio)');
  const rule = cfg.nested ? 'memberOf:1.2.840.113556.1.4.1941:' : 'memberOf';
  const entries = await withDc(cfg, async (c) => (await c.search(cfg.baseDn, { scope: 'sub', filter: `(&(objectCategory=person)(objectClass=user)(${rule}=${esc(cfg.groupDn)}))`,
    attributes: ATTRS, paged: { pageSize: 500 } })).searchEntries);
  const out = [];
  for (const raw of entries) {
    const e = canon(raw); const p = profile(e);
    const u = await findErpUser(p);
    out.push({ ...p, disabled: !!(Number(one(e.userAccountControl)) & 2), erp_user: u ? { id: u.id, name: u.name, email: u.email, active: !!u.active } : null });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

/** Da de alta en el ERP a las cuentas elegidas del grupo (se vuelven a leer del dominio, no se fía de lo que manda el navegador). */
async function importMembers(cfg, sams, assignments, by, req) {
  const members = await groupMembers(cfg);
  const bySam = new Map(members.map((m) => [m.sam.toLowerCase(), m]));
  const created = [], skipped = [];
  for (const sam of sams) {
    const m = bySam.get(String(sam).toLowerCase());
    if (!m) { skipped.push({ sam, reason: 'no está en el grupo' }); continue; }
    if (m.erp_user) { skipped.push({ sam, reason: `ya es usuario del ERP (${m.erp_user.name})` }); continue; }
    if (m.disabled) { skipped.push({ sam, reason: 'cuenta desactivada en el dominio' }); continue; }
    try {
      const e = { sAMAccountName: m.sam, mail: m.mail, displayName: m.name, telephoneNumber: m.phone };
      const u = await createFromEntry(e, assignments, by, req);
      created.push({ id: u.id, name: u.name, email: u.email });
    } catch (err) { if (!err.status) throw err; skipped.push({ sam, reason: err.message }); }
  }
  return { created, skipped };
}

/** Usuario del ERP de esa cuenta: el enlazado, o el que tiene su correo. Si no hay y se puede, lo crea. */
async function erpUserFor(cfg, e, req) {
  const p = profile(e);
  let u = await get('SELECT * FROM users WHERE ad_username = ? AND deleted_at IS NULL', p.sam);
  if (!u && p.mail) u = await get('SELECT * FROM users WHERE email = ? AND deleted_at IS NULL', p.mail);
  if (u) {
    if (!u.ad_username) await run('UPDATE users SET ad_username = ? WHERE id = ?', p.sam, u.id);
    return { user: { ...u, ad_username: u.ad_username || p.sam }, created: false };
  }
  if (!cfg.autoCreate) throw httpError(403, 'Tu cuenta del dominio es válida, pero todavía no tienes usuario en el ERP. Pide al administrador que te dé de alta (Usuarios › Importar del dominio).');
  if (!p.mail) throw httpError(403, 'Tu cuenta del dominio no tiene correo: el administrador tiene que darte de alta en el ERP.');
  const id = Number((await run(`INSERT INTO users (email, name, phone, password_hash, auth_method, ad_username, is_superadmin, active)
    VALUES (?, ?, ?, NULL, 'ldap', ?, 0, 1)`, p.mail, p.name, p.phone || null, p.sam)).lastInsertRowid);
  if (cfg.defCompany && cfg.defRole) {
    const comp = await get('SELECT id FROM companies WHERE id = ? AND deleted_at IS NULL', cfg.defCompany);
    const role = await get('SELECT id FROM roles WHERE id = ?', cfg.defRole);
    const cen = cfg.defCenter ? await get('SELECT id FROM centers WHERE id = ? AND company_id = ? AND deleted_at IS NULL', cfg.defCenter, cfg.defCompany) : null;
    if (comp && role) await run('INSERT INTO user_assignments (user_id, company_id, center_id, role_id) VALUES (?, ?, ?, ?)', id, comp.id, cen ? cen.id : null, role.id);
  }
  const { audit } = require('./audit');
  const user = await get('SELECT * FROM users WHERE id = ?', id);
  await audit({ user, ip: req.ip }, { entity: 'user', entityId: id, action: 'create', summary: `Usuario creado al entrar con el dominio: ${p.name} (${p.sam})` });
  return { user, created: true };
}

module.exports = { KEYS, config, usesLdap, authenticate, testLookup, erpUserFor, profile, esc, bare, explain, groupMembers, importMembers };
