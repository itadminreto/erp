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
const { FICHAS, PREINGRESOS, TEMPLATES, ROLES, FROM_STAY } = require('./fichas');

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

/** Pone los campos de las apps de fichas como en la plantilla (etiqueta, tipo, opciones…). Solo para actualizar instalaciones. */
async function syncFields(t, parentId = null) {
  const app = await get('SELECT id FROM apps WHERE `key` = ?', t.key);
  if (!app) return;
  for (const f of t.fields || []) {
    await run(`UPDATE fields SET label = ?, type = ?, options = ?, help = ?, required = ?, unique_value = ?, width = ?, height = ?, active = 1 WHERE app_id = ? AND \`key\` = ?`,
      f.label, f.type, Object.keys(f.options || {}).length ? JSON.stringify(f.options) : null, f.help || null, f.required ? 1 : 0, f.unique_value ? 1 : 0,
      f.width || 'md', f.height || 1, app.id, f.key);
  }
  for (const c of t.children || []) await syncFields(c, app.id);
}

/**
 * La ficha lleva su ingreso (centro y casa), normas, pertenencias y baja. Lo que tenía su estancia actual (la que sigue en
 * curso o, si no hay, la de fecha más reciente) se copia a la ficha donde esté vacío.
 */
async function staysToFicha() {
  const out = { fichas: 0 };
  const ficha = await get('SELECT id FROM apps WHERE `key` = ?', 'fichas');
  const est = await get('SELECT id, active FROM apps WHERE `key` = ?', 'fichas_estancias');
  if (!ficha || !est || !est.active) return out;
  const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);
  for (const r of await all('SELECT id, data FROM records WHERE app_id = ?', ficha.id)) {
    const st = await get(`SELECT data FROM records WHERE parent_id = ? AND app_id = ? AND deleted_at IS NULL
      ORDER BY COALESCE(JSON_VALUE(data, '$.situacion'), '') <> 'Finalizada' DESC, COALESCE(JSON_VALUE(data, '$.fecha_ingreso'), '') DESC, id DESC LIMIT 1`, r.id, est.id);
    if (!st) continue;
    let d = {}; let sd = {};
    try { d = JSON.parse(r.data || '{}'); sd = JSON.parse(st.data || '{}'); } catch { continue; }
    let changed = false;
    for (const k of FROM_STAY) if (isEmpty(d[k]) && !isEmpty(sd[k])) { d[k] = sd[k]; changed = true; }
    if (sd.etapa === 'Voluntario' && d.estado !== 'Voluntario' && isEmpty(sd.fecha_baja)) { d.estado = 'Voluntario'; changed = true; }
    if (changed) { await run('UPDATE records SET data = ?, search_text = NULL WHERE id = ?', JSON.stringify(d), r.id); out.fichas++; }
  }
  return out;
}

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
    for (const c of [FICHAS.app, ...(FICHAS.app.children || [])]) if (c.description) await run("UPDATE apps SET description = ? WHERE `key` = ? AND description LIKE '%estancias%'", c.description, c.key);
  }
  if (update) {
    // Estancias: vuelven como historial automático (se llevan solas desde la ficha); se ponen al día con cada ficha
    const est = FICHAS.app.children.find((c) => c.key === 'fichas_estancias');
    await run("UPDATE apps SET active = 1, description = ? WHERE `key` = 'fichas_estancias'", est.description);
  }
  if (update) { await syncFields(FICHAS.app); await syncFields(PREINGRESOS.app); summary.stays = await staysToFicha(); summary.estado = await fillEstado(); summary.episodes = await require('../routes/records').syncAllEpisodes('fichas'); }
  for (const t of TEMPLATES) {
    const app = await get('SELECT id FROM apps WHERE `key` = ?', t.app);
    if (!app) continue;
    const ex = await get('SELECT id FROM app_templates WHERE app_id = ? AND name = ? AND deleted_at IS NULL', app.id, t.name);
    if (ex && !(update && t.refresh)) continue;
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
