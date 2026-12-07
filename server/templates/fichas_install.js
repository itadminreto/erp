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
const { FICHAS, PREINGRESOS, TEMPLATES, ROLES, RETIRED } = require('./fichas');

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
 * Campos que pasan de la ficha a cada estancia (motivo, vía de acceso, derivación…): lo que tenga la ficha se copia a su
 * última estancia (solo si ahí está vacío; las observaciones se añaden) y el campo deja de usarse en la ficha.
 * Si la persona no tiene ninguna estancia, el dato sigue guardado en la ficha.
 */
async function retireToStay() {
  const out = { moved: 0 };
  const ficha = await get('SELECT id FROM apps WHERE `key` = ?', 'fichas');
  const est = await get('SELECT id FROM apps WHERE `key` = ?', 'fichas_estancias');
  const keys = RETIRED.fichas || [];
  if (!ficha || !est || !keys.length) return out;
  const active = (await all(`SELECT \`key\` FROM fields WHERE app_id = ? AND active = 1 AND \`key\` IN (${keys.map(() => '?').join(',')})`, ficha.id, ...keys)).map((x) => x.key);
  if (!active.length) return out;
  const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);
  for (const r of await all('SELECT id, data FROM records WHERE app_id = ?', ficha.id)) {
    let d = {}; try { d = JSON.parse(r.data || '{}'); } catch { continue; }
    const have = active.filter((k) => !isEmpty(d[k]));
    if (!have.length) continue;
    const st = await get(`SELECT id, data FROM records WHERE parent_id = ? AND app_id = ? AND deleted_at IS NULL
      ORDER BY JSON_VALUE(data, '$.fecha_ingreso') DESC, id DESC LIMIT 1`, r.id, est.id);
    if (!st) continue;
    let sd = {}; try { sd = JSON.parse(st.data || '{}'); } catch { sd = {}; }
    let changed = false;
    for (const k of have) {
      if (isEmpty(sd[k])) { sd[k] = d[k]; changed = true; }
      else if (typeof sd[k] === 'string' && typeof d[k] === 'string' && !sd[k].includes(d[k])) { sd[k] = `${sd[k]}\n${d[k]}`; changed = true; }
    }
    if (changed) { await run('UPDATE records SET data = ?, search_text = NULL WHERE id = ?', JSON.stringify(sd), st.id); out.moved++; }
  }
  await run(`UPDATE fields SET active = 0 WHERE app_id = ? AND \`key\` IN (${active.map(() => '?').join(',')})`, ficha.id, ...active);
  return out;
}

async function installFichas({ update = false } = {}) {
  const summary = { structure: [], templates: 0, roles: 0, catalogs: null };
  summary.catalogs = await loadCatalogs();
  summary.structure.push(await importStructure(FICHAS, { forceLayout: update })); // primero Fichas: el pre-ingreso enlaza con ella
  summary.structure.push(await importStructure(PREINGRESOS, { forceLayout: update }));
  if (update) { await syncFields(FICHAS.app); await syncFields(PREINGRESOS.app); summary.retired = await retireToStay(); }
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
