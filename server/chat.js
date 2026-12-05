'use strict';
// Comunicaciones: chat interno entre usuarios.
// Quién puede hablar con quién se decide por rol (Roles y políticas):
//   chat_enabled  — el rol puede usar el chat
//   chat_scope    — 'center' (sus centros), 'company' (sus empresas) o 'all' (cualquier empresa)
//   chat_roles    — a qué roles puede escribir (JSON con ids; 0 = super administradores; vacío = a todos)
// Un usuario puede escribir a otro si alguna de sus asignaciones (empresa, centro, rol) lo permite frente a
// alguna asignación del otro con el chat activado. El super admin puede escribir a todos.
// En una conversación ya abierta, sus miembros pueden contestar mientras tengan el chat activado.
const express = require('express');
const { all, get, run, tx } = require('./db');

const SCOPES = ['center', 'company', 'all'];
const MAX_BODY = 4000;
const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

const parseRoles = (v) => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a.map(Number).filter((n) => Number.isInteger(n) && n >= 0) : []; } catch { return []; } };

async function assignments() {
  return (await all(`SELECT a.user_id, a.company_id, a.center_id, a.role_id, r.chat_enabled, r.chat_scope, r.chat_roles
    FROM user_assignments a JOIN roles r ON r.id = a.role_id AND r.deleted_at IS NULL
    JOIN users u ON u.id = a.user_id AND u.active = 1 AND u.deleted_at IS NULL`))
    .map((a) => ({ ...a, chat_enabled: !!a.chat_enabled, roles: parseRoles(a.chat_roles) }));
}

/** ¿Puede usar el chat? (super admin o algún rol con el chat activado) */
async function canUse(user) {
  if (user.is_superadmin) return true;
  return !!(await get(`SELECT 1 x FROM user_assignments a JOIN roles r ON r.id = a.role_id AND r.deleted_at IS NULL
    WHERE a.user_id = ? AND r.chat_enabled = 1 LIMIT 1`, user.id));
}

/** Usuarios a los que `user` puede escribir: [{ id, name, email, is_superadmin, companies }] */
async function contactsFor(user) {
  const users = await all('SELECT id, name, email, is_superadmin FROM users WHERE active = 1 AND deleted_at IS NULL AND id <> ? ORDER BY name', user.id);
  const asg = await assignments();
  const byUser = {};
  for (const a of asg) (byUser[a.user_id] = byUser[a.user_id] || []).push(a);
  const companies = Object.fromEntries((await all('SELECT id, name FROM companies WHERE deleted_at IS NULL')).map((c) => [c.id, c.name]));
  const mine = (byUser[user.id] || []).filter((a) => a.chat_enabled);
  const allowed = (v) => {
    if (user.is_superadmin) return true;
    if (!mine.length) return false;
    if (v.is_superadmin) return mine.some((a) => !a.roles.length || a.roles.includes(0));
    const theirs = (byUser[v.id] || []).filter((b) => b.chat_enabled);
    return mine.some((a) => theirs.some((b) => {
      if (a.roles.length && !a.roles.includes(b.role_id)) return false;
      const scope = SCOPES.includes(a.chat_scope) ? a.chat_scope : 'company';
      if (scope === 'all') return true;
      if (a.company_id !== b.company_id) return false;
      return scope === 'company' || !a.center_id || !b.center_id || a.center_id === b.center_id;
    }));
  };
  return users.filter(allowed).map((v) => ({
    id: v.id, name: v.name, email: v.email, is_superadmin: !!v.is_superadmin,
    companies: [...new Set((byUser[v.id] || []).map((a) => companies[a.company_id]).filter(Boolean))],
  }));
}

async function membership(convId, userId) {
  const m = await get(`SELECT c.*, m.last_read_id, m.left_at FROM chat_conversations c JOIN chat_members m ON m.conversation_id = c.id AND m.user_id = ?
    WHERE c.id = ?`, userId, convId);
  if (!m || m.left_at) throw httpError(404, 'Conversación no encontrada');
  return m;
}

async function unreadTotal(userId) {
  const r = await get(`SELECT COUNT(*) n FROM chat_members m JOIN chat_messages x ON x.conversation_id = m.conversation_id
    WHERE m.user_id = ? AND m.left_at IS NULL AND x.id > m.last_read_id AND x.deleted_at IS NULL AND (x.user_id IS NULL OR x.user_id <> ?)`, userId, userId);
  return Number(r.n) || 0;
}

const router = express.Router();
router.use((req, _res, next) => { canUse(req.user).then((ok) => { req.chatOk = ok; next(); }, next); });

router.get('/unread', wrap(async (req, res) => {
  const last = await get(`SELECT MAX(x.id) id FROM chat_members m JOIN chat_messages x ON x.conversation_id = m.conversation_id
    WHERE m.user_id = ? AND m.left_at IS NULL AND (x.user_id IS NULL OR x.user_id <> ?)`, req.user.id, req.user.id);
  const from = last && last.id ? await get('SELECT u.name FROM chat_messages x LEFT JOIN users u ON u.id = x.user_id WHERE x.id = ?', last.id) : null;
  res.json({ enabled: req.chatOk, unread: await unreadTotal(req.user.id), last: Number(last && last.id) || 0, from: from ? from.name : null });
}));

router.get('/contacts', wrap(async (req, res) => {
  if (!req.chatOk) return res.json([]);
  res.json(await contactsFor(req.user));
}));

router.get('/conversations', wrap(async (req, res) => {
  const convs = await all(`SELECT c.id, c.kind, c.title, c.created_by, c.created_at, c.last_message_at, m.last_read_id,
      (SELECT COUNT(*) FROM chat_messages x WHERE x.conversation_id = c.id AND x.id > m.last_read_id AND x.deleted_at IS NULL AND (x.user_id IS NULL OR x.user_id <> ?)) unread
    FROM chat_conversations c JOIN chat_members m ON m.conversation_id = c.id AND m.user_id = ? AND m.left_at IS NULL
    ORDER BY COALESCE(c.last_message_at, c.created_at) DESC LIMIT 300`, req.user.id, req.user.id);
  const ids = convs.map((c) => c.id);
  const members = ids.length ? await all(`SELECT m.conversation_id, u.id, u.name FROM chat_members m JOIN users u ON u.id = m.user_id
    WHERE m.left_at IS NULL AND m.conversation_id IN (${ids.map(() => '?').join(',')}) ORDER BY u.name`, ...ids) : [];
  const lasts = ids.length ? await all(`SELECT x.conversation_id, x.id, x.body, x.user_id, x.created_at, x.deleted_at FROM chat_messages x
    JOIN (SELECT conversation_id, MAX(id) id FROM chat_messages WHERE conversation_id IN (${ids.map(() => '?').join(',')}) GROUP BY conversation_id) l ON l.id = x.id`, ...ids) : [];
  const lastBy = Object.fromEntries(lasts.map((l) => [l.conversation_id, l]));
  res.json({
    enabled: req.chatOk,
    conversations: convs.map((c) => {
      const mem = members.filter((m) => m.conversation_id === c.id).map((m) => ({ id: m.id, name: m.name }));
      const others = mem.filter((m) => m.id !== req.user.id);
      const l = lastBy[c.id];
      return { id: c.id, kind: c.kind, title: c.kind === 'group' ? c.title : (others[0] ? others[0].name : 'Conversación'), members: mem,
        unread: Number(c.unread) || 0, last_at: c.last_message_at || c.created_at, created_by: c.created_by,
        last: l ? { user_id: l.user_id, body: l.deleted_at ? '(mensaje borrado)' : String(l.body).slice(0, 140), created_at: l.created_at } : null };
    }),
  });
}));

/** Abre (o recupera) una conversación. { user_ids: [..], title } — uno = directa; varios o con título = grupo */
router.post('/conversations', wrap(async (req, res) => {
  if (!req.chatOk) throw httpError(403, 'Tu rol no tiene acceso a Comunicaciones');
  const b = req.body || {};
  const ids = [...new Set((Array.isArray(b.user_ids) ? b.user_ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n !== req.user.id))];
  if (!ids.length) throw httpError(400, 'Elige al menos una persona');
  if (ids.length > 100) throw httpError(400, 'Demasiadas personas para un grupo');
  const allowed = new Set((await contactsFor(req.user)).map((c) => c.id));
  const bad = ids.filter((i) => !allowed.has(i));
  if (bad.length) throw httpError(403, 'No tienes permiso para escribir a alguna de esas personas');
  const title = String(b.title || '').trim().slice(0, 200);
  const group = ids.length > 1 || !!title;
  if (!group) {
    const key = [req.user.id, ids[0]].sort((x, y) => x - y).join('-');
    const ex = await get('SELECT id FROM chat_conversations WHERE direct_key = ?', key);
    if (ex) {
      await run('UPDATE chat_members SET left_at = NULL WHERE conversation_id = ?', ex.id);
      return res.json({ id: ex.id, existing: true });
    }
    const id = await tx(async () => {
      const cid = Number((await run("INSERT INTO chat_conversations (kind, direct_key, created_by, created_at) VALUES ('direct', ?, ?, UTC_TIMESTAMP())", key, req.user.id)).lastInsertRowid);
      for (const u of [req.user.id, ids[0]]) await run('INSERT INTO chat_members (conversation_id, user_id, joined_at) VALUES (?,?,UTC_TIMESTAMP())', cid, u);
      return cid;
    });
    return res.status(201).json({ id });
  }
  if (!title) throw httpError(400, 'Pon un nombre al grupo');
  const id = await tx(async () => {
    const cid = Number((await run("INSERT INTO chat_conversations (kind, title, created_by, created_at) VALUES ('group', ?, ?, UTC_TIMESTAMP())", title, req.user.id)).lastInsertRowid);
    for (const u of [req.user.id, ...ids]) await run('INSERT INTO chat_members (conversation_id, user_id, joined_at) VALUES (?,?,UTC_TIMESTAMP())', cid, u);
    await run('INSERT INTO chat_messages (conversation_id, user_id, body, created_at) VALUES (?, NULL, ?, UTC_TIMESTAMP())', cid, `${req.user.name} ha creado el grupo «${title}»`);
    await run('UPDATE chat_conversations SET last_message_at = UTC_TIMESTAMP() WHERE id = ?', cid);
    return cid;
  });
  res.status(201).json({ id });
}));

const msgOut = (m) => ({ id: Number(m.id), user_id: m.user_id, user_name: m.user_name, body: m.deleted_at ? '' : m.body, deleted: !!m.deleted_at, created_at: m.created_at, system: m.user_id == null });

/** Mensajes: ?after=<id> (nuevos, para el sondeo) o ?before=<id> (más antiguos). Marca como leído. */
router.get('/conversations/:id/messages', wrap(async (req, res) => {
  const conv = await membership(Number(req.params.id), req.user.id);
  const after = Number(req.query.after) || 0, before = Number(req.query.before) || 0;
  const lim = 100;
  let rows;
  if (after) rows = await all(`SELECT x.*, u.name user_name FROM chat_messages x LEFT JOIN users u ON u.id = x.user_id WHERE x.conversation_id = ? AND x.id > ? ORDER BY x.id LIMIT ${lim}`, conv.id, after);
  else rows = (await all(`SELECT x.*, u.name user_name FROM chat_messages x LEFT JOIN users u ON u.id = x.user_id WHERE x.conversation_id = ? ${before ? 'AND x.id < ?' : ''} ORDER BY x.id DESC LIMIT ${lim}`, conv.id, ...(before ? [before] : []))).reverse();
  const maxId = rows.reduce((m, r) => Math.max(m, Number(r.id)), 0);
  if (maxId > Number(conv.last_read_id)) await run('UPDATE chat_members SET last_read_id = ? WHERE conversation_id = ? AND user_id = ? AND last_read_id < ?', maxId, conv.id, req.user.id, maxId);
  // hasta dónde ha leído cada uno (para el «visto»)
  const reads = await all('SELECT m.user_id, m.last_read_id, u.name FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? AND m.left_at IS NULL', conv.id);
  res.json({ messages: rows.map(msgOut), more: !after && rows.length === lim, can_write: req.chatOk,
    reads: reads.filter((r) => r.user_id !== req.user.id).map((r) => ({ user_id: r.user_id, name: r.name, last_read_id: Number(r.last_read_id) })) });
}));

router.post('/conversations/:id/messages', wrap(async (req, res) => {
  const conv = await membership(Number(req.params.id), req.user.id);
  if (!req.chatOk) throw httpError(403, 'Tu rol no tiene acceso a Comunicaciones');
  const body = String((req.body || {}).body || '').replace(/\r\n/g, '\n').trim();
  if (!body) throw httpError(400, 'El mensaje está vacío');
  if (body.length > MAX_BODY) throw httpError(400, `El mensaje es demasiado largo (máximo ${MAX_BODY} caracteres)`);
  const id = Number((await run('INSERT INTO chat_messages (conversation_id, user_id, body, created_at) VALUES (?,?,?,UTC_TIMESTAMP())', conv.id, req.user.id, body)).lastInsertRowid);
  await run('UPDATE chat_conversations SET last_message_at = UTC_TIMESTAMP() WHERE id = ?', conv.id);
  await run('UPDATE chat_members SET last_read_id = ? WHERE conversation_id = ? AND user_id = ?', id, conv.id, req.user.id);
  // en una directa, si el otro la había cerrado, vuelve a verla
  if (conv.kind === 'direct') await run('UPDATE chat_members SET left_at = NULL WHERE conversation_id = ?', conv.id);
  const m = await get('SELECT x.*, u.name user_name FROM chat_messages x LEFT JOIN users u ON u.id = x.user_id WHERE x.id = ?', id);
  res.status(201).json(msgOut(m));
}));

/** Borrar un mensaje propio (queda «mensaje borrado») */
router.delete('/messages/:id', wrap(async (req, res) => {
  const m = await get('SELECT * FROM chat_messages WHERE id = ?', Number(req.params.id));
  if (!m) throw httpError(404, 'Mensaje no encontrado');
  await membership(m.conversation_id, req.user.id);
  if (m.user_id !== req.user.id) throw httpError(403, 'Solo puedes borrar tus mensajes');
  await run("UPDATE chat_messages SET deleted_at = UTC_TIMESTAMP(), body = '' WHERE id = ?", m.id);
  res.json({ ok: true });
}));

/** Añadir personas a un grupo (cualquier miembro, solo personas a las que puede escribir) */
router.post('/conversations/:id/members', wrap(async (req, res) => {
  const conv = await membership(Number(req.params.id), req.user.id);
  if (conv.kind !== 'group') throw httpError(400, 'Solo se añaden personas a los grupos');
  if (!req.chatOk) throw httpError(403, 'Tu rol no tiene acceso a Comunicaciones');
  const ids = [...new Set((Array.isArray((req.body || {}).user_ids) ? req.body.user_ids : []).map(Number).filter((n) => n > 0))];
  const allowed = new Set((await contactsFor(req.user)).map((c) => c.id));
  if (!ids.length || ids.some((i) => !allowed.has(i))) throw httpError(403, 'No tienes permiso para escribir a alguna de esas personas');
  const names = [];
  for (const u of ids) {
    await run(`INSERT INTO chat_members (conversation_id, user_id, joined_at) VALUES (?,?,UTC_TIMESTAMP())
      ON DUPLICATE KEY UPDATE left_at = NULL`, conv.id, u);
    names.push((await get('SELECT name FROM users WHERE id = ?', u)).name);
  }
  await run('INSERT INTO chat_messages (conversation_id, user_id, body, created_at) VALUES (?, NULL, ?, UTC_TIMESTAMP())', conv.id, `${req.user.name} ha añadido a ${names.join(', ')}`);
  await run('UPDATE chat_conversations SET last_message_at = UTC_TIMESTAMP() WHERE id = ?', conv.id);
  res.json({ ok: true });
}));

/** Salir de un grupo, o quitar de la lista una conversación directa (vuelve si llega un mensaje) */
router.post('/conversations/:id/leave', wrap(async (req, res) => {
  const conv = await membership(Number(req.params.id), req.user.id);
  await run('UPDATE chat_members SET left_at = UTC_TIMESTAMP() WHERE conversation_id = ? AND user_id = ?', conv.id, req.user.id);
  if (conv.kind === 'group') {
    await run('INSERT INTO chat_messages (conversation_id, user_id, body, created_at) VALUES (?, NULL, ?, UTC_TIMESTAMP())', conv.id, `${req.user.name} ha salido del grupo`);
    await run('UPDATE chat_conversations SET last_message_at = UTC_TIMESTAMP() WHERE id = ?', conv.id);
  }
  res.json({ ok: true });
}));

/** Renombrar un grupo (cualquier miembro) */
router.put('/conversations/:id', wrap(async (req, res) => {
  const conv = await membership(Number(req.params.id), req.user.id);
  if (conv.kind !== 'group') throw httpError(400, 'Solo los grupos tienen nombre');
  const title = String((req.body || {}).title || '').trim().slice(0, 200);
  if (!title) throw httpError(400, 'Pon un nombre al grupo');
  await run('UPDATE chat_conversations SET title = ? WHERE id = ?', title, conv.id);
  await run('INSERT INTO chat_messages (conversation_id, user_id, body, created_at) VALUES (?, NULL, ?, UTC_TIMESTAMP())', conv.id, `${req.user.name} ha cambiado el nombre a «${title}»`);
  res.json({ ok: true });
}));

module.exports = { router, contactsFor, canUse, unreadTotal, SCOPES, parseRoles };
