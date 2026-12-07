'use strict';
// Instala el Programa de fichas: estructura (apps y subapartados), plantillas PDF y roles propuestos.
// Es idempotente: lo que ya existe (por clave o por nombre) no se duplica.
const { get, all, run } = require('../db');
const { importStructure } = require('../structure');
const { cleanTemplate } = require('../printtpl');
const { PERMS } = require('../auth');
const { FICHAS, PREINGRESOS, TEMPLATES, ROLES } = require('./fichas');

const fieldsOf = async (appId) => (await all('SELECT `key`, type, label, options FROM fields WHERE app_id = ? AND active = 1', appId))
  .map((f) => ({ ...f, options: (() => { try { return JSON.parse(f.options || '{}') || {}; } catch { return {}; } })() }));

async function installFichas() {
  const summary = { structure: [], templates: 0, roles: 0 };
  summary.structure.push(await importStructure(FICHAS)); // primero Fichas: el pre-ingreso enlaza con ella
  summary.structure.push(await importStructure(PREINGRESOS));
  for (const t of TEMPLATES) {
    const app = await get('SELECT id FROM apps WHERE `key` = ?', t.app);
    if (!app || await get('SELECT id FROM app_templates WHERE app_id = ? AND name = ? AND deleted_at IS NULL', app.id, t.name)) continue;
    const children = [];
    for (const c of await all('SELECT id, `key` FROM apps WHERE parent_app_id = ?', app.id)) children.push({ key: c.key, fields: await fieldsOf(c.id) });
    const cfg = cleanTemplate(t.config, await fieldsOf(app.id), children);
    await run('INSERT INTO app_templates (app_id, name, config) VALUES (?,?,?)', app.id, t.name, JSON.stringify(cfg));
    summary.templates++;
  }
  for (const [name, desc, perms] of ROLES) {
    if (await get('SELECT id FROM roles WHERE name = ? AND deleted_at IS NULL', name)) continue;
    const roleId = Number((await run('INSERT INTO roles (name, description) VALUES (?,?)', name, desc)).lastInsertRowid);
    for (const [appKey, p] of Object.entries(perms)) {
      const app = await get('SELECT id FROM apps WHERE `key` = ?', appKey);
      if (!app) continue;
      const cols = PERMS.filter((k) => p[k]).map((k) => 'can_' + k);
      await run(`INSERT INTO role_permissions (role_id, app_id${cols.map((c) => ', ' + c).join('')}) VALUES (?, ?${cols.map(() => ', 1').join('')})`, roleId, app.id);
    }
    summary.roles++;
  }
  return summary;
}

module.exports = { installFichas };
