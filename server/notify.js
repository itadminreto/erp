'use strict';
// Avisos: notificaciones a usuarios (campana del menú) y reglas automáticas por app
// («cuando se añada un documento de tipo Multa, avisar a los usuarios del centro del vehículo»).
const { all, get, run } = require('./db');

const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const plain = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/**
 * Crea un aviso para cada usuario (sin repetir) y se lo hace llegar al momento si tiene el ERP abierto.
 * email: true = también por correo; 'offline' = por correo solo a quien no lo tiene abierto (si está activado en Ajustes).
 */
async function notify(userIds, n, { email = false } = {}) {
  let ids = [...new Set(userIds.map(Number).filter(Boolean))];
  for (const uid of ids) {
    await run(`INSERT INTO notifications (user_id, company_id, app_id, record_id, kind, title, body, link_app, link_record, rule_id, due) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      uid, n.company_id || null, n.app_id || null, n.record_id || null, n.kind || 'rule', String(n.title).slice(0, 300), String(n.body || '').slice(0, 1000),
      n.link_app || null, n.link_record || null, n.rule_id || null, n.due || null);
  }
  const live = require('./live');
  live.publish(ids, 'notif', { title: String(n.title).slice(0, 300) });
  if (email === 'offline') {
    const { getSetting } = require('./mailer');
    const on = (await getSetting('notify_email_offline', '1')) === '1' && await require('./mailer').mailAvailable(n.company_id || null);
    ids = on ? ids.filter((id) => !live.isOnline(id)) : [];
  }
  if (email && ids.length) {
    // por correo, sin bloquear el guardado (si falla el SMTP solo queda en el registro del servidor)
    const { sendMail } = require('./mailer');
    const users = await all(`SELECT id, email FROM users WHERE id IN (${ids.map(() => '?').join(',')}) AND active = 1 AND deleted_at IS NULL`, ...ids);
    const url = String((await require('./mailer').getSetting('public_url')) || process.env.PUBLIC_URL || '').replace(/\/$/, '');
    for (const u of users) {
      sendMail({ to: u.email, companyId: n.company_id || null, userId: u.id, subject: n.title, text: `${n.body || ''}\n\n${url ? `${url}/#/avisos` : ''}` }).catch((e) => console.warn('Aviso por correo no enviado:', e.message));
    }
  }
  return userIds.length ? new Set(userIds.map(Number).filter(Boolean)).size : 0;
}

/**
 * Usuarios de la empresa con permiso `perm` sobre esa app en ese centro (los que tienen toda la empresa también).
 * Los subapartados usan los permisos de su app padre.
 */
async function usersWith(appId, companyId, centerId, perm = 'view') {
  const app = await get('SELECT id, parent_app_id, own_perms FROM apps WHERE id = ?', appId);
  const permApp = app ? require('./auth').permAppId(app) : appId;
  const col = perm === 'edit' ? 'rp.can_edit' : 'rp.can_view';
  const rows = await all(`SELECT DISTINCT a.user_id FROM user_assignments a
    JOIN roles r ON r.id = a.role_id AND r.deleted_at IS NULL
    JOIN role_permissions rp ON rp.role_id = a.role_id AND rp.app_id = ? AND ${col} = 1
    JOIN users u ON u.id = a.user_id AND u.active = 1 AND u.deleted_at IS NULL
    WHERE a.company_id = ? AND (a.center_id IS NULL OR a.center_id = ?)`, permApp, companyId, centerId || 0);
  return rows.map((r) => r.user_id);
}

/**
 * De unos usuarios, los que pueden ver ese registro según sus roles: el centro, «solo los suyos» y las casas
 * (en un subapartado, los permisos de su app padre y la casa del registro padre). El super administrador, siempre.
 */
async function canSeeRecord(ids, appId, companyId, recId) {
  ids = [...new Set(ids.map(Number).filter(Boolean))];
  if (!ids.length) return [];
  const { grantsFor, can, permAppId } = require('./auth');
  const rec = await get(`SELECT r.id, r.center_id, r.created_by, r.data, r.parent_id, p.data parent_data FROM records r
    LEFT JOIN records p ON p.id = r.parent_id WHERE r.id = ?`, recId);
  if (!rec) return [];
  const app = await get('SELECT id, parent_app_id, own_perms FROM apps WHERE id = ?', appId);
  const permApp = app ? permAppId(app) : appId;
  const users = await all(`SELECT id, is_superadmin FROM users WHERE id IN (${ids.map(() => '?').join(',')}) AND active = 1 AND deleted_at IS NULL`, ...ids);
  const out = [];
  for (const u of users) {
    const user = { ...u, is_superadmin: !!u.is_superadmin };
    if (user.is_superadmin || can(await grantsFor(user, companyId, permApp), 'view', user, rec)) out.push(u.id);
  }
  return ids.filter((id) => out.includes(id));
}

/** ¿Cumple la condición de la regla? (campo = valor, sin distinguir mayúsculas ni tildes). */
const matches = (rule, data) => !rule.cond_field || plain(data[rule.cond_field]) === plain(rule.cond_value);

/**
 * Lanza las reglas de aviso de la app tras guardar un registro.
 * event: 'create' | 'update'. En una modificación solo avisa si la condición pasa a cumplirse (antes no se cumplía).
 */
async function fireRules(req, event, rec, data, before = null) {
  const rules = (await all('SELECT * FROM notify_rules WHERE app_id = ? AND active = 1', req.appDef.id))
    .filter((r) => r.event === 'any' || r.event === event);
  const out = []; // resumen para quien guarda: «Aviso «Multa» enviado a 3 usuarios»
  if (!rules.length) return out;
  for (const rule of rules) {
    if (!matches(rule, data)) continue;
    if (event === 'update' && before && rule.cond_field && matches(rule, before)) continue;
    // solo a quien puede ver ese registro (centro, «solo los suyos», casas)
    const ids = await canSeeRecord(await recipients(rule, req.companyId, rec.center_id), rule.app_id, req.companyId, rec.id);
    // quien lo hace ya lo sabe, salvo que esté puesto a mano en el aviso
    const explicit = parse(rule.users, []).map(Number);
    let to = [...new Set(ids)].filter((id) => id !== req.user.id || explicit.includes(id));
    // nadie en el centro (p. ej. una sede sin usuarios asignados todavía): el aviso no se pierde. Va a los super admin
    // y, si quien guarda es el único, a él mismo (queda en su campana como pendiente).
    let fallback = '';
    if (!to.length && rule.to_center) {
      const admins = (await all('SELECT id FROM users WHERE is_superadmin = 1 AND active = 1 AND deleted_at IS NULL')).map((u) => u.id);
      to = admins.filter((id) => id !== req.user.id);
      fallback = to.length ? 'admins' : 'self';
      if (!to.length) to = [req.user.id];
    }
    if (!to.length) { out.push({ rule: rule.name, count: 0 }); continue; }
    // texto: «Multa en vehículo 1234 ABC: Exceso de velocidad»
    const parent = req.parentApp && rec.parent_id ? await get('SELECT number, data FROM records WHERE id = ?', rec.parent_id) : null;
    const pTitle = parent ? String(parse(parent.data, {})[req.parentApp.title_field] || `Nº ${parent.number}`) : '';
    const title = String(data[req.appDef.title_field] || `Nº ${rec.number}`);
    const center = rec.center_id ? await get('SELECT name FROM centers WHERE id = ?', rec.center_id) : null;
    const n = await notify(to, {
      company_id: req.companyId, app_id: req.appDef.id, record_id: rec.id, kind: 'rule',
      title: `${rule.name}${pTitle ? `: ${req.parentApp.name.replace(/s$/, '').toLowerCase()} ${pTitle}` : `: ${title}`}`,
      body: [pTitle ? title : '', center ? `Centro: ${center.name}` : '', `${event === 'create' ? 'Añadido' : 'Modificado'} por ${req.user.name}`,
        fallback ? `Nadie más del centro${center ? ` ${center.name}` : ''} tiene acceso: asígnale usuarios en Administración` : ''].filter(Boolean).join(' · '),
      link_app: req.parentApp ? req.parentApp.key : req.appDef.key, link_record: req.parentApp ? rec.parent_id : rec.id,
    }, { email: !!rule.email });
    const names = (await all(`SELECT name FROM users WHERE id IN (${to.map(() => '?').join(',')}) ORDER BY name`, ...to)).map((u) => u.name);
    out.push({ rule: rule.name, count: n, email: !!rule.email, names: names.slice(0, 12), center: center ? center.name : '', fallback });
  }
  return out;
}

// ---------- avisos por fecha (ITV, seguro, documentos que vencen…) ----------
const KEY_RE = /^[a-z][a-z0-9_]*$/;
const pad = (n) => String(n).padStart(2, '0');
/** Fecha local AAAA-MM-DD (+ días). */
const ymd = (d = new Date(), add = 0) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + add); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
const fmtEs = (s) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
const daysBetween = (a, b) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 864e5);
const closedOf = (app) => { try { return app.status_field ? JSON.parse(app.closed_values || '[]').map(plain) : []; } catch { return []; } };

/** Reglas por fecha activas, con su app. */
const dateRules = () => all(`SELECT r.*, a.\`key\` app_key, a.name app_name, a.icon app_icon, a.title_field, a.parent_app_id, a.own_perms, a.status_field, a.closed_values, a.doc_reader
  FROM notify_rules r JOIN apps a ON a.id = r.app_id AND a.active = 1 WHERE r.event = 'date' AND r.active = 1 AND r.date_field IS NOT NULL`);

/**
 * Registros de una regla por fecha cuya fecha cae entre `from` y `to` (sin borrar, sin cerrar —p. ej. vehículos de baja— y que cumplen la condición).
 * `extraSql`/`params` permiten limitar por empresa y permisos.
 */
/**
 * Columna virtual indexada con la fecha de un campo (p. ej. dx_itv_proxima): así buscar lo que vence no tiene que
 * leer el JSON de todos los registros. MariaDB la calcula sola; no ocupa datos, solo el índice. null si no se puede.
 */
const dueCols = new Set(); let dueColsLoaded = false;
async function dueColumn(key) {
  if (!KEY_RE.test(key) || key.length > 50) return null;
  const col = `dx_${key}`;
  try {
    if (!dueColsLoaded) { for (const c of await all("SHOW COLUMNS FROM records LIKE 'dx\\_%'")) dueCols.add(c.Field); dueColsLoaded = true; }
    if (!dueCols.has(col)) {
      await run(`ALTER TABLE records ADD COLUMN IF NOT EXISTS \`${col}\` VARCHAR(10) AS (LEFT(JSON_VALUE(data, '$.${key}'), 10)) VIRTUAL`);
      await run(`ALTER TABLE records ADD INDEX IF NOT EXISTS \`ix_${col}\` (app_id, \`${col}\`)`);
      dueCols.add(col);
    }
    return col;
  } catch (e) { console.error('Índice de vencimientos:', e.message); return null; }
}

async function dueRecords(rule, from, to, extraSql = '1', extraParams = []) {
  if (!KEY_RE.test(rule.date_field)) return [];
  const col = await dueColumn(rule.date_field);
  const dj = (a) => (col ? `${a}.\`${col}\`` : `LEFT(JSON_VALUE(${a}.data, '$.${rule.date_field}'), 10)`);
  // «solo el más reciente de cada vehículo»: se descartan los que tienen otro hermano con una fecha posterior
  const latest = rule.latest_only && rule.parent_app_id ? `AND NOT EXISTS (SELECT 1 FROM records s WHERE s.app_id = r.app_id AND s.parent_id = r.parent_id
      AND s.deleted_at IS NULL AND s.id <> r.id AND (${dj('s')} > ${dj('r')} OR (${dj('s')} = ${dj('r')} AND s.id > r.id)))` : '';
  const rows = await all(`SELECT r.id, r.number, r.company_id, r.center_id, r.parent_id, r.created_by, r.data, c.name center_name,
      ${dj('r')} due
    FROM records r LEFT JOIN centers c ON c.id = r.center_id
    WHERE r.app_id = ? AND r.deleted_at IS NULL AND ${dj('r')} BETWEEN ? AND ? AND ${extraSql} ${latest}
      AND NOT EXISTS (SELECT 1 FROM due_done x WHERE x.rule_id = ? AND x.record_id = r.id AND x.due = ${dj('r')})
    ORDER BY due, r.id LIMIT 2000`, rule.app_id, from, to, ...extraParams, rule.id);
  const closed = closedOf(rule);
  const out = [];
  for (const r of rows) {
    const data = parse(r.data, {});
    if (!matches(rule, data)) continue;
    if (closed.length && closed.includes(plain(data[rule.status_field]))) continue;
    out.push({ ...r, data });
  }
  // título del registro (y del padre en los subapartados: «Documento que vence: vehículo 1234 ABC»)
  const parentApp = rule.parent_app_id ? await get('SELECT `key`, name, icon, title_field, status_field, closed_values FROM apps WHERE id = ?', rule.parent_app_id) : null;
  const pClosed = parentApp ? closedOf(parentApp) : [];
  const fl = await get('SELECT label FROM fields WHERE app_id = ? AND `key` = ?', rule.app_id, rule.date_field);
  const keep = [];
  for (const r of out) {
    r.field_label = fl ? fl.label : rule.date_field;
    r.title = String(r.data[rule.title_field] || `Nº ${r.number}`);
    if (parentApp && r.parent_id) {
      const p = await get('SELECT number, data, deleted_at FROM records WHERE id = ?', r.parent_id);
      // el vehículo borrado o de baja ya no avisa de sus revisiones ni documentos
      if (!p || p.deleted_at) continue;
      const pd = parse(p.data, {});
      if (pClosed.length && pClosed.includes(plain(pd[parentApp.status_field]))) continue;
      r.parent_title = String(pd[parentApp.title_field] || `Nº ${p.number}`);
    }
    r.link_app = parentApp ? parentApp.key : rule.app_key;
    r.link_record = parentApp ? r.parent_id : r.id;
    r.parent_app = parentApp;
    keep.push(r);
  }
  return keep;
}

/** Destinatarios de una regla para un registro. */
async function recipients(rule, companyId, centerId) {
  const ids = [];
  if (rule.to_center) ids.push(...await usersWith(rule.app_id, companyId, centerId, 'view'));
  const roles = parse(rule.roles, []).map(Number).filter(Boolean);
  if (roles.length) {
    ids.push(...(await all(`SELECT DISTINCT a.user_id FROM user_assignments a JOIN users u ON u.id = a.user_id AND u.active = 1 AND u.deleted_at IS NULL
      WHERE a.company_id = ? AND a.role_id IN (${roles.map(() => '?').join(',')}) AND (a.center_id IS NULL OR a.center_id = ?)`, companyId, ...roles, centerId || 0)).map((r) => r.user_id));
  }
  ids.push(...parse(rule.users, []).map(Number));
  return ids;
}

/**
 * Revisa las reglas por fecha y avisa (una sola vez por registro, fecha y momento):
 * «pre» al entrar en los días de antelación y «day» el mismo día. Si la fecha cambia (ITV renovada), vuelve a avisar en su momento.
 */
async function runDateRules(now = new Date()) {
  const today = ymd(now);
  let sent = 0;
  for (const rule of await dateRules()) {
    const days = Math.max(Number(rule.days_before) || 0, 0);
    for (const r of await dueRecords(rule, today, ymd(now, days))) {
      const left = daysBetween(today, r.due);
      const stage = left === 0 ? 'day' : 'pre';
      const ins = await run('INSERT IGNORE INTO notify_sent (rule_id, record_id, due, stage) VALUES (?,?,?,?)', rule.id, r.id, r.due, stage);
      if (!ins.changes) continue;
      // solo a quien puede ver ese vehículo o documento según sus roles (centro, «solo los suyos», casas)
      let to = await canSeeRecord(await recipients(rule, r.company_id, r.center_id), rule.app_id, r.company_id, r.id);
      // vehículos (ITV, seguro, tarjeta de transporte) y sus documentos (multas…) de una sede sin usuarios:
      // el aviso no se pierde, va a los super admin
      let noCenter = false;
      if (!to.length && rule.to_center && /"kind":"(?:fine|vehicle)"/.test(rule.doc_reader || '')) {
        to = (await all('SELECT id FROM users WHERE is_superadmin = 1 AND active = 1 AND deleted_at IS NULL')).map((u) => u.id);
        noCenter = true;
      }
      if (!to.length) continue;
      const who = r.parent_title ? `${r.parent_app.name.replace(/s$/, '').toLowerCase()} ${r.parent_title}` : r.title;
      sent += await notify(to, {
        company_id: r.company_id, app_id: rule.app_id, record_id: r.id, kind: 'date', rule_id: rule.id, due: r.due,
        title: `${rule.name}: ${who}`,
        body: [`${r.field_label}: ${left === 0 ? `vence hoy (${fmtEs(r.due)})` : `vence el ${fmtEs(r.due)} (en ${left} día${left === 1 ? '' : 's'})`}`,
          r.parent_title ? r.title : '', r.center_name ? `Centro: ${r.center_name}` : '',
          noCenter ? `Nadie del centro${r.center_name ? ` ${r.center_name}` : ''} tiene acceso: asígnale usuarios en Administración` : ''].filter(Boolean).join(' · '),
        link_app: r.link_app, link_record: r.link_record,
      }, { email: !!rule.email });
    }
  }
  // limpieza de lo ya pasado hace más de un año
  await run("DELETE FROM notify_sent WHERE due < ?", ymd(now, -400));
  return sent;
}

let timer = null;
function startDateScheduler() {
  const tick = () => runDateRules().catch((e) => console.warn('Avisos por fecha:', e.message));
  setTimeout(tick, 20e3).unref();
  timer = setInterval(tick, 60 * 60e3); timer.unref();
}

module.exports = { notify, usersWith, canSeeRecord, fireRules, runDateRules, startDateScheduler, dateRules, dueRecords, ymd, daysBetween };
