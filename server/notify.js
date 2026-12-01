'use strict';
// Avisos: notificaciones a usuarios (campana del menú) y reglas automáticas por app
// («cuando se añada un documento de tipo Multa, avisar a los usuarios del centro del vehículo»).
const { all, get, run } = require('./db');

const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const plain = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/** Crea un aviso para cada usuario (sin repetir). Opcionalmente lo envía también por correo. */
async function notify(userIds, n, { email = false } = {}) {
  const ids = [...new Set(userIds.map(Number).filter(Boolean))];
  for (const uid of ids) {
    await run(`INSERT INTO notifications (user_id, company_id, app_id, record_id, kind, title, body, link_app, link_record) VALUES (?,?,?,?,?,?,?,?,?)`,
      uid, n.company_id || null, n.app_id || null, n.record_id || null, n.kind || 'rule', String(n.title).slice(0, 300), String(n.body || '').slice(0, 1000),
      n.link_app || null, n.link_record || null);
  }
  if (email && ids.length) {
    // por correo, sin bloquear el guardado (si falla el SMTP solo queda en el registro del servidor)
    const { sendMail, publicUrl } = require('./mailer');
    const users = await all(`SELECT email FROM users WHERE id IN (${ids.map(() => '?').join(',')}) AND active = 1 AND deleted_at IS NULL`, ...ids);
    const url = await publicUrl().catch(() => '');
    for (const u of users) {
      sendMail({ to: u.email, subject: n.title, text: `${n.body || ''}\n\n${url ? `${url}/#/avisos` : ''}` }).catch((e) => console.warn('Aviso por correo no enviado:', e.message));
    }
  }
  return ids.length;
}

/**
 * Usuarios de la empresa con permiso `perm` sobre esa app en ese centro (los que tienen toda la empresa también).
 * Los subapartados usan los permisos de su app padre.
 */
async function usersWith(appId, companyId, centerId, perm = 'view') {
  const app = await get('SELECT id, parent_app_id FROM apps WHERE id = ?', appId);
  const permApp = app && app.parent_app_id ? app.parent_app_id : appId;
  const col = perm === 'edit' ? 'rp.can_edit' : 'rp.can_view';
  const rows = await all(`SELECT DISTINCT a.user_id FROM user_assignments a
    JOIN roles r ON r.id = a.role_id AND r.deleted_at IS NULL
    JOIN role_permissions rp ON rp.role_id = a.role_id AND rp.app_id = ? AND ${col} = 1
    JOIN users u ON u.id = a.user_id AND u.active = 1 AND u.deleted_at IS NULL
    WHERE a.company_id = ? AND (a.center_id IS NULL OR a.center_id = ?)`, permApp, companyId, centerId || 0);
  return rows.map((r) => r.user_id);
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
  if (!rules.length) return 0;
  let sent = 0;
  for (const rule of rules) {
    if (!matches(rule, data)) continue;
    if (event === 'update' && before && rule.cond_field && matches(rule, before)) continue;
    const ids = [];
    if (rule.to_center) ids.push(...await usersWith(req.appDef.id, req.companyId, rec.center_id, 'view'));
    const roles = parse(rule.roles, []).map(Number).filter(Boolean);
    if (roles.length) {
      ids.push(...(await all(`SELECT DISTINCT a.user_id FROM user_assignments a JOIN users u ON u.id = a.user_id AND u.active = 1 AND u.deleted_at IS NULL
        WHERE a.company_id = ? AND a.role_id IN (${roles.map(() => '?').join(',')}) AND (a.center_id IS NULL OR a.center_id = ?)`, req.companyId, ...roles, rec.center_id || 0)).map((r) => r.user_id));
    }
    ids.push(...parse(rule.users, []).map(Number));
    const to = ids.filter((id) => id !== req.user.id); // quien lo hace ya lo sabe
    if (!to.length) continue;
    // texto: «Multa en vehículo 1234 ABC: Exceso de velocidad»
    const parent = req.parentApp && rec.parent_id ? await get('SELECT number, data FROM records WHERE id = ?', rec.parent_id) : null;
    const pTitle = parent ? String(parse(parent.data, {})[req.parentApp.title_field] || `Nº ${parent.number}`) : '';
    const title = String(data[req.appDef.title_field] || `Nº ${rec.number}`);
    const center = rec.center_id ? await get('SELECT name FROM centers WHERE id = ?', rec.center_id) : null;
    sent += await notify(to, {
      company_id: req.companyId, app_id: req.appDef.id, record_id: rec.id, kind: 'rule',
      title: `${rule.name}${pTitle ? `: ${req.parentApp.name.replace(/s$/, '').toLowerCase()} ${pTitle}` : `: ${title}`}`,
      body: [pTitle ? title : '', center ? `Centro: ${center.name}` : '', `${event === 'create' ? 'Añadido' : 'Modificado'} por ${req.user.name}`].filter(Boolean).join(' · '),
      link_app: req.parentApp ? req.parentApp.key : req.appDef.key, link_record: req.parentApp ? rec.parent_id : rec.id,
    }, { email: !!rule.email });
  }
  return sent;
}

module.exports = { notify, usersWith, fireRules };
