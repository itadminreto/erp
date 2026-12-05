'use strict';
// Doble factor de acceso (opcional): código de 6 cifras de una app de autenticación (Google Authenticator,
// Microsoft Authenticator, FreeOTP…), según el estándar TOTP (RFC 6238, 30 s, SHA-1), sin dependencias.
// Cada usuario lo activa desde «Mi perfil». Se dan 10 códigos de recuperación de un solo uso por si pierde el móvil.
// El super admin puede quitárselo a un usuario. En Ajustes se puede exigir a los super admin (desactivado por defecto).
const crypto = require('crypto');
const { get, run } = require('./db');
const { encrypt, decrypt } = require('./crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;
const httpError = (status, msg, extra = {}) => Object.assign(new Error(msg), { status, ...extra });

function base32(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function unbase32(s) {
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const c of clean) { val = (val << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function hotp(key, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, '0');
}
const stepNow = (t = Date.now()) => Math.floor(t / 1000 / STEP);
/** Código para un instante (pruebas). */
const codeAt = (secretB32, t = Date.now()) => hotp(unbase32(secretB32), stepNow(t));
/** Devuelve el paso de tiempo que coincide (±1, por si el reloj del móvil va algo desfasado) o null. */
function matchStep(secretB32, code, t = Date.now()) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const key = unbase32(secretB32);
  const now = stepNow(t);
  for (const d of [0, -1, 1]) {
    const exp = hotp(key, now + d);
    if (crypto.timingSafeEqual(Buffer.from(exp), Buffer.from(c))) return now + d;
  }
  return null;
}

const hashCode = (c) => crypto.createHash('sha256').update(String(c).toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');
function newRecoveryCodes() {
  const codes = Array.from({ length: 10 }, () => {
    const s = base32(crypto.randomBytes(7)).slice(0, 10);
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
  return { codes, hashes: codes.map(hashCode) };
}

/** Comprueba el código (de la app o de recuperación) de un usuario con el doble factor activo. Evita reutilizarlo. */
async function verifyUser(u, code) {
  if (!u.totp_enabled || !u.totp_secret) return { ok: true };
  const c = String(code || '').trim();
  let secret; try { secret = decrypt(u.totp_secret); } catch { throw httpError(500, 'No se puede leer la clave del doble factor (¿ha cambiado APP_SECRET?). El super admin puede quitárselo al usuario.'); }
  const step = matchStep(secret, c);
  if (step !== null) {
    if (u.totp_last_step && step <= Number(u.totp_last_step)) return { ok: false, reason: 'Ese código ya se ha usado: espera al siguiente' };
    await run('UPDATE users SET totp_last_step = ? WHERE id = ?', step, u.id);
    return { ok: true, via: 'app' };
  }
  // código de recuperación (un solo uso)
  let list = []; try { list = JSON.parse(u.totp_recovery || '[]'); } catch { list = []; }
  const h = hashCode(c);
  if (c.length >= 10 && list.includes(h)) {
    const left = list.filter((x) => x !== h);
    await run('UPDATE users SET totp_recovery = ? WHERE id = ?', JSON.stringify(left), u.id);
    return { ok: true, via: 'recovery', left: left.length };
  }
  return { ok: false };
}

// ---------- segundo paso del acceso: entre la contraseña y el código, un «tique» de 5 minutos ----------
const tickets = new Map(); // tique → { userId, via, extension, expires, tries }
function newTicket(userId, extra = {}) {
  const t = crypto.randomBytes(24).toString('base64url');
  tickets.set(t, { userId, ...extra, expires: Date.now() + 5 * 60e3, tries: 0 });
  for (const [k, v] of tickets) if (v.expires < Date.now()) tickets.delete(k);
  return t;
}
function takeTicket(t) {
  const v = tickets.get(String(t || ''));
  if (!v || v.expires < Date.now()) { tickets.delete(String(t || '')); throw httpError(401, 'Ha pasado demasiado tiempo: vuelve a escribir tu contraseña', { code: 'ticket_expired' }); }
  return v;
}
const dropTicket = (t) => tickets.delete(String(t || ''));

// ---------- alta y baja desde «Mi perfil» ----------
async function setupStart(user, issuer) {
  const secret = base32(crypto.randomBytes(20));
  await run('UPDATE users SET totp_pending = ? WHERE id = ?', encrypt(secret), user.id);
  const label = encodeURIComponent(`${issuer}:${user.email}`);
  const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
  const qr = await require('qrcode').toDataURL(uri, { margin: 1, width: 220, errorCorrectionLevel: 'M' });
  return { secret: secret.match(/.{1,4}/g).join(' '), uri, qr };
}
async function setupConfirm(user, code) {
  const u = await get('SELECT totp_pending FROM users WHERE id = ?', user.id);
  if (!u || !u.totp_pending) throw httpError(400, 'Empieza de nuevo: pulsa «Activar» y escanea el código QR');
  const secret = decrypt(u.totp_pending);
  const step = matchStep(secret, code);
  if (step === null) throw httpError(400, 'El código no es correcto. Comprueba que la hora del móvil está bien y escribe el que aparece ahora.');
  const { codes, hashes } = newRecoveryCodes();
  await run('UPDATE users SET totp_secret = ?, totp_enabled = 1, totp_pending = NULL, totp_last_step = ?, totp_recovery = ? WHERE id = ?',
    encrypt(secret), step, JSON.stringify(hashes), user.id);
  return { recovery_codes: codes };
}
async function newRecovery(user) {
  const { codes, hashes } = newRecoveryCodes();
  await run('UPDATE users SET totp_recovery = ? WHERE id = ?', JSON.stringify(hashes), user.id);
  return { recovery_codes: codes };
}
const disable = (userId) => run('UPDATE users SET totp_secret = NULL, totp_enabled = 0, totp_pending = NULL, totp_last_step = NULL, totp_recovery = NULL WHERE id = ?', userId);
function status(u) {
  let left = 0; try { left = JSON.parse(u.totp_recovery || '[]').length; } catch { left = 0; }
  return { enabled: !!u.totp_enabled, recovery_left: u.totp_enabled ? left : 0 };
}

module.exports = { base32, unbase32, hotp, codeAt, matchStep, verifyUser, newTicket, takeTicket, dropTicket, setupStart, setupConfirm, newRecovery, disable, status };
