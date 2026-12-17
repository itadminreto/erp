'use strict';
// Instala o actualiza el Programa de fichas: estructura (apps y subapartados), listas maestras (municipios del INE y
// vademécum de la AEMPS), plantillas PDF y roles propuestos. Es idempotente: lo que ya existe no se duplica.
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const { get, all, run } = require('../db');
const { importStructure } = require('../structure');
const { cleanTemplate } = require('../printtpl');
const { PERMS } = require('../auth');
const catalog = require('../catalog');
const { FICHAS, PREINGRESOS, TEMPLATES, ROLES } = require('./fichas');

const fieldsOf = async (appId) => (await all('SELECT `key`, type, label, options FROM fields WHERE app_id = ? AND active = 1', appId))
  .map((f) => ({ ...f, options: (() => { try { return JSON.parse(f.options || '{}') || {}; } catch { return {}; } })() }));

/** Municipios (por provincia) y medicamentos comercializados: se cargan si la lista está vacía. */
async function loadCatalogs() {
  const out = { municipios: 0, medicamentos: 0 };
  if (!(await get("SELECT 1 x FROM catalog WHERE list_key = 'municipio' LIMIT 1"))) {
    const M = require('./municipios.json');
    const prov = Object.fromEntries(M.provincias.map((p) => [p.code, p.name]));
    out.municipios = await catalog.bulkAdd('municipio', M.municipios.map(([name, code]) => [name, prov[code.slice(0, 2)]]));
  }
  if (!(await get("SELECT 1 x FROM catalog WHERE list_key = 'medicamento' LIMIT 1"))) {
    const d = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'medicamentos.json.gz'))).toString('utf8'));
    out.medicamentos = await catalog.bulkAdd('medicamento', d.items.map((n) => [n, '']));
  }
  return out;
}

/**
 * Pone los campos de las apps de fichas como en la plantilla (etiqueta, tipo, opciones…). Solo para actualizar instalaciones.
 * Los campos que el administrador ha cambiado a mano (user_edited) no se tocan; si cambió el diseño, tampoco los anchos.
 */
async function syncFields(t, parentId = null) {
  const app = await get('SELECT id, layout_edited FROM apps WHERE `key` = ?', t.key);
  if (!app) return;
  for (const f of t.fields || []) {
    await run(`UPDATE fields SET label = ?, type = ?, options = ?, help = ?, required = ?, unique_value = ?, active = 1 WHERE app_id = ? AND \`key\` = ? AND user_edited = 0`,
      f.label, f.type, Object.keys(f.options || {}).length ? JSON.stringify(f.options) : null, f.help || null, f.required ? 1 : 0, f.unique_value ? 1 : 0, app.id, f.key);
    if (!app.layout_edited) await run('UPDATE fields SET width = ?, height = ? WHERE app_id = ? AND `key` = ? AND user_edited = 0', f.width || 'md', f.height || 1, app.id, f.key);
  }
  for (const c of t.children || []) await syncFields(c, app.id);
}

// Campos de ingreso y baja que tuvo la ficha: ahora son de cada estancia (sus datos ya se han pasado a la estancia actual)
const OLD_FICHA_KEYS = ['motivo_ingreso', 'via_acceso', 'derivacion_quien', 'obs_ingreso', 'normas_entregadas', 'normas_documento', 'normas_firma',
  'proteccion_datos_firma', 'obs_normas', 'pertenencias', 'pertenencias_fotos', 'pertenencias_firma', 'obs_pertenencias', 'hora_baja', 'motivo_terapeutica',
  'motivo_otros', 'pertenencias_devueltas', 'baja_firma', 'se_niega', 'testigo1', 'testigo1_firma', 'testigo2', 'testigo2_firma', 'obs_baja', 'voluntario_desde'];

/** Fichas sin estado (de antes de que tuviera valor por defecto): «Baja» si tienen fecha de baja; si no, «En programa». */
async function fillEstado() {
  const app = await get("SELECT id FROM apps WHERE `key` = 'fichas'");
  if (!app) return 0;
  const r = await run(`UPDATE records SET data = JSON_SET(data, '$.estado', IF(COALESCE(JSON_UNQUOTE(JSON_EXTRACT(data, '$.fecha_baja')), '') NOT IN ('', 'null'), 'Baja', 'En programa')),
    search_text = NULL WHERE app_id = ? AND deleted_at IS NULL AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(data, '$.estado')), '') IN ('', 'null')`, app.id);
  return r.changes || 0;
}

async function installFichas({ update = false } = {}) {
  const summary = { structure: [], templates: 0, roles: 0, catalogs: null };
  summary.catalogs = await loadCatalogs();
  summary.structure.push(await importStructure(FICHAS, { forceLayout: update })); // primero Fichas: el pre-ingreso enlaza con ella
  summary.structure.push(await importStructure(PREINGRESOS, { forceLayout: update }));
  if (update) {
    for (const c of [FICHAS.app, ...(FICHAS.app.children || [])]) if (c.description) await run("UPDATE apps SET description = ? WHERE `key` = ? AND description LIKE '%estancias%' AND user_edited = 0", c.description, c.key);
    const est = FICHAS.app.children.find((c) => c.key === 'fichas_estancias');
    await run("UPDATE apps SET active = 1, description = ? WHERE `key` = 'fichas_estancias' AND user_edited = 0", est.description);
    await run("UPDATE apps SET name = ? WHERE `key` = 'fichas_estancias' AND name = 'Estancias' AND user_edited = 0", est.name); // nombre más claro: es el historial del expediente
    await syncFields(FICHAS.app); await syncFields(PREINGRESOS.app);
    // lo que se apuntó en la ficha mientras no hubo estancias pasa a su estancia actual (o abre una); luego esos campos salen de la ficha
    summary.stays = await require('../routes/records').fichaToStays('fichas', OLD_FICHA_KEYS);
    const ficha = await get("SELECT id FROM apps WHERE `key` = 'fichas'");
    await run(`UPDATE fields SET active = 0 WHERE app_id = ? AND \`key\` IN (${OLD_FICHA_KEYS.map(() => '?').join(',')})`, ficha.id, ...OLD_FICHA_KEYS);
    // las plantillas de baja e inventario son de la estancia (con los datos de la persona)
    await run("UPDATE app_templates SET deleted_at = UTC_TIMESTAMP() WHERE app_id = ? AND name IN ('Baja voluntaria', 'Inventario de pertenencias') AND deleted_at IS NULL", ficha.id);
    summary.estado = await fillEstado();
  }
  for (const t of TEMPLATES) {
    const app = await get('SELECT id FROM apps WHERE `key` = ?', t.app);
    if (!app) continue;
    const ex = await get('SELECT id, user_edited FROM app_templates WHERE app_id = ? AND name = ? AND deleted_at IS NULL', app.id, t.name);
    if (ex && !(update && t.refresh && !ex.user_edited)) continue; // la plantilla PDF cambiada a mano no se vuelve a poner como venía
    const children = [];
    for (const c of await all('SELECT id, `key` FROM apps WHERE parent_app_id = ?', app.id)) children.push({ key: c.key, fields: await fieldsOf(c.id) });
    const cfg = JSON.stringify(cleanTemplate(t.config, await fieldsOf(app.id), children));
    if (ex) await run('UPDATE app_templates SET config = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', cfg, ex.id);
    else await run('INSERT INTO app_templates (app_id, name, config) VALUES (?,?,?)', app.id, t.name, cfg);
    summary.templates++;
  }
  // roles: los que falten se crean; a los que ya existen se les añaden las apps nuevas (sin tocar lo que ya tengan)
  for (const [name, desc, perms] of ROLES) {
    const ex = await get('SELECT id FROM roles WHERE name = ? AND deleted_at IS NULL', name);
    const roleId = ex ? ex.id : Number((await run('INSERT INTO roles (name, description) VALUES (?,?)', name, desc)).lastInsertRowid);
    if (!ex) summary.roles++;
    else if (update) await run("UPDATE roles SET description = ? WHERE id = ? AND description LIKE '%estancias%'", desc, ex.id); // textos de antes de quitar Estancias
    for (const [appKey, p] of Object.entries(perms)) {
      const app = await get('SELECT id FROM apps WHERE `key` = ?', appKey);
      if (!app || await get('SELECT 1 x FROM role_permissions WHERE role_id = ? AND app_id = ?', roleId, app.id)) continue;
      const cols = PERMS.filter((k) => p[k]).map((k) => 'can_' + k);
      await run(`INSERT INTO role_permissions (role_id, app_id${cols.map((c) => ', ' + c).join('')}) VALUES (?, ?${cols.map(() => ', 1').join('')})`, roleId, app.id);
    }
  }
  return summary;
}

module.exports = { installFichas, loadCatalogs };
