'use strict';
// Correo saliente. Cada empresa puede tener su propio servidor y remitente (Empresas → Correo de envío); si no lo
// tiene, se usa el correo por defecto de Ajustes (o las variables SMTP_* del servidor).
const nodemailer = require('nodemailer');
const { get, all } = require('./db');
const { decryptSafe } = require('./crypto');

async function getSetting(key, def = '') {
  const r = await get('SELECT value FROM settings WHERE `key` = ?', key);
  return r && r.value !== null ? r.value : def;
}

async function publicUrl(req) {
  const s = (await getSetting('public_url')) || process.env.PUBLIC_URL;
  if (s) return s.replace(/\/$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

/** Correo de envío propio de una empresa ({ host, port, secure, user, pass (cifrada), from }) o null. */
async function companySmtp(companyId) {
  if (!companyId) return null;
  const c = await get('SELECT id, name, smtp FROM companies WHERE id = ? AND deleted_at IS NULL', Number(companyId));
  if (!c || !c.smtp) return null;
  let s; try { s = JSON.parse(c.smtp); } catch { return null; }
  return s && s.host ? { ...s, company: c.name, company_id: c.id } : null;
}

/** Correo por defecto (Ajustes o variables de entorno), o null si no hay. */
async function defaultSmtp() {
  const S = {};
  for (const k of ['smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'smtp_pass', 'smtp_from']) S[k] = await getSetting(k);
  const host = S.smtp_host || process.env.SMTP_HOST;
  if (!host) return null;
  return {
    host, port: S.smtp_port || process.env.SMTP_PORT || 587, secure: (S.smtp_secure || process.env.SMTP_SECURE) === '1',
    user: S.smtp_user || process.env.SMTP_USER || '', pass: S.smtp_pass || '', envPass: process.env.SMTP_PASS || '',
    from: S.smtp_from || process.env.SMTP_FROM || '',
  };
}

/**
 * Qué correo usar: el de la empresa (`companyId`); si no se sabe la empresa, el de la primera empresa de `userId` que
 * tenga uno; y si no, el de Ajustes.
 */
async function resolveSmtp({ companyId, userId } = {}) {
  let s = await companySmtp(companyId);
  if (!s && !companyId && userId) {
    for (const r of await all('SELECT DISTINCT company_id FROM user_assignments WHERE user_id = ? ORDER BY company_id', Number(userId))) {
      if ((s = await companySmtp(r.company_id))) break;
    }
  }
  return s || defaultSmtp();
}

/** ¿Se puede enviar correo (de esa empresa o con el de Ajustes)? Sin empresa: si hay alguno configurado. */
async function mailAvailable(companyId) {
  if (await resolveSmtp({ companyId })) return true;
  if (companyId) return false;
  return (await all('SELECT smtp FROM companies WHERE smtp IS NOT NULL AND deleted_at IS NULL')).some((c) => { try { return !!JSON.parse(c.smtp).host; } catch { return false; } });
}

async function sendMail({ to, cc, replyTo, subject, text, html, attachments, companyId, userId, smtp }) {
  const S = smtp || await resolveSmtp({ companyId, userId });
  if (!S) throw Object.assign(new Error('El correo de envío (SMTP) no está configurado. Configúralo en Empresas (correo de la empresa) o en Ajustes (correo por defecto).'), { status: 400 });
  const transport = nodemailer.createTransport({
    host: S.host,
    port: Number(S.port || 587),
    secure: S.secure === true || S.secure === '1',
    auth: S.user ? { user: S.user, pass: decryptSafe(S.pass, 'la contraseña del correo (SMTP)') || S.envPass || '' } : undefined,
  });
  // remitente: el indicado; si no, el usuario con el nombre de la empresa
  const from = S.from || (S.user && S.company ? `"${String(S.company).replace(/["\\\r\n]/g, '')}" <${S.user}>` : S.user);
  try {
    await transport.sendMail({ from, to, cc: cc || undefined, replyTo: replyTo || undefined, subject, text, html: html || undefined, attachments });
  } catch (e) {
    throw Object.assign(new Error(`No se pudo enviar el correo${S.company ? ` (correo de ${S.company})` : ''}: ${e.message}`), { status: 502 });
  }
}

module.exports = { sendMail, getSetting, publicUrl, companySmtp, defaultSmtp, resolveSmtp, mailAvailable };
