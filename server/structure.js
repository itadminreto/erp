'use strict';
// Estructura de una aplicación (app + campos + diseño + informes + subapartados) en un fichero JSON:
// se exporta desde una instalación y se importa en otra (o se usa para instalar plantillas como Vehículos).
// Al importar sobre una app existente NUNCA se borra nada: se añaden campos, opciones, subapartados e informes.
// Lo que el administrador cambió a mano (campos con user_edited, ajustes de la app con user_edited, diseño con
// layout_edited) no se toca: las actualizaciones solo añaden lo que falta.
const { all, get, run } = require('./db');
const { FIELD_TYPES } = require('./fields');

const FORMAT = 'erp-app-structure';
const KEY_RE = /^[a-z][a-z0-9_]{0,40}$/;
const APP_PROPS = ['title_field', 'calendar', 'status_field', 'closed_values', 'owner_field', 'number_start', 'voice_fields', 'transfers', 'center_kind', 'state_filter', 'timeline', 'calendar_fields', 'open_label', 'closed_label', 'own_perms', 'audit_reads', 'single_open', 'no_company_move', 'home_widgets', 'episodes'];
const FIELD_PROPS = ['label', 'type', 'options', 'required', 'unique_value', 'show_in_list', 'width', 'max_length', 'height', 'help'];
const parse = (s, def) => { try { return s ? JSON.parse(s) : def; } catch { return def; } };

/** Estructura de una app (y sus subapartados) lista para guardar en un fichero. */
async function exportStructure(appId) {
  const a = await get('SELECT * FROM apps WHERE id = ?', appId);
  if (!a) throw Object.assign(new Error('Aplicación no encontrada'), { status: 404 });
  const one = async (app) => ({
    key: app.key, name: app.name, icon: app.icon, color: app.color, description: app.description || '',
    ...Object.fromEntries(APP_PROPS.map((k) => [k, ['closed_values', 'voice_fields', 'calendar_fields', 'home_widgets', 'episodes'].includes(k) ? parse(app[k], null) : app[k]])),
    form_layout: parse(app.form_layout, null),
    fields: (await all('SELECT * FROM fields WHERE app_id = ? AND active = 1 ORDER BY sort, id', app.id)).map((f) => ({
      key: f.key, ...Object.fromEntries(FIELD_PROPS.map((k) => [k, k === 'options' ? parse(f.options, {}) : f[k]])),
    })),
    reports: (await all('SELECT name, config FROM app_reports WHERE app_id = ? AND deleted_at IS NULL ORDER BY sort, name', app.id)).map((r) => ({ name: r.name, config: parse(r.config, {}) })),
    // avisos automáticos (sin roles ni usuarios concretos, que dependen de cada instalación)
    rules: (await all('SELECT name, event, cond_field, cond_value, date_field, days_before, latest_only, to_center, email, active FROM notify_rules WHERE app_id = ? ORDER BY id', app.id)),
  });
  const out = { format: FORMAT, version: 1, exported_at: new Date().toISOString(), app: await one(a) };
  out.app.children = [];
  for (const c of await all('SELECT * FROM apps WHERE parent_app_id = ? ORDER BY sort, name', a.id)) out.app.children.push(await one(c));
  return out;
}

/** Comprueba que el fichero tiene el formato correcto (claves, tipos) antes de tocar nada. */
function validate(tpl) {
  if (!tpl || tpl.format !== FORMAT || !tpl.app) throw Object.assign(new Error('El fichero no es una estructura de aplicación válida'), { status: 400 });
  const check = (app, where) => {
    if (!KEY_RE.test(app.key || '')) throw Object.assign(new Error(`${where}: clave de aplicación no válida`), { status: 400 });
    if (!String(app.name || '').trim()) throw Object.assign(new Error(`${where}: falta el nombre`), { status: 400 });
    for (const f of app.fields || []) {
      if (!KEY_RE.test(f.key || '')) throw Object.assign(new Error(`${app.name}: clave de campo no válida «${f.key}»`), { status: 400 });
      if (!FIELD_TYPES[f.type]) throw Object.assign(new Error(`${app.name}: tipo de campo no válido «${f.type}»`), { status: 400 });
    }
  };
  check(tpl.app, 'Aplicación');
  for (const c of tpl.app.children || []) check(c, 'Subapartado');
}

/**
 * Crea o completa una app según la estructura. Devuelve un resumen de lo hecho.
 * `forceLayout`: aplica el diseño del fichero aunque la app ya tenga uno con secciones (si el diseño se cambió a mano,
 * solo cuando lo pide el administrador al importar: `userAsked`).
 */
async function importStructure(tpl, { forceLayout = false, userAsked = false } = {}) {
  validate(tpl);
  const summary = { apps_created: [], apps_updated: [], fields_added: 0, fields_changed: 0, fields_kept: 0, reports_added: 0 };
  const one = async (t, parentId = null) => {
    let app = await get('SELECT * FROM apps WHERE `key` = ?', t.key);
    if (!app) {
      const sort = ((await get('SELECT MAX(sort) m FROM apps')).m ?? -1) + 1;
      const id = Number((await run('INSERT INTO apps (`key`, name, icon, color, description, sort, parent_app_id) VALUES (?,?,?,?,?,?,?)',
        t.key, String(t.name).slice(0, 100), t.icon || '📁', t.color || '#64748b', t.description || '', sort, parentId)).lastInsertRowid);
      app = await get('SELECT * FROM apps WHERE id = ?', id);
      summary.apps_created.push(t.name);
    } else {
      summary.apps_updated.push(app.name);
      if (parentId && app.parent_app_id !== parentId) await run('UPDATE apps SET parent_app_id = ? WHERE id = ?', parentId, app.id);
    }
    // campos: se añaden los que faltan; en los existentes se suman opciones (y texto → lista si el fichero lo pide)
    const cur = Object.fromEntries((await all('SELECT * FROM fields WHERE app_id = ?', app.id)).map((f) => [f.key, f]));
    let sort = ((await get('SELECT MAX(sort) m FROM fields WHERE app_id = ?', app.id)).m ?? -1) + 1;
    for (const f of t.fields || []) {
      const opts = f.options && typeof f.options === 'object' ? f.options : {};
      const ex = cur[f.key];
      if (!ex) {
        await run(`INSERT INTO fields (app_id, \`key\`, label, type, options, required, unique_value, show_in_list, width, max_length, height, help, sort)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, app.id, f.key, String(f.label || f.key).slice(0, 150), f.type, Object.keys(opts).length ? JSON.stringify(opts) : null,
        f.required ? 1 : 0, f.unique_value ? 1 : 0, f.show_in_list === 0 || f.show_in_list === false ? 0 : 1, f.width || 'md', f.max_length || null, f.height || 1, f.help || null, sort++);
        summary.fields_added++;
        continue;
      }
      if (ex.user_edited) { summary.fields_kept++; continue; } // cambiado a mano: se queda como lo dejó el administrador
      const exOpts = parse(ex.options, {});
      let type = ex.type; let changed = false;
      if (ex.type === 'text' && ['select', 'multiselect'].includes(f.type)) {
        // texto → lista: las opciones incluyen los valores que ya hay escritos
        const used = (await all(`SELECT DISTINCT JSON_VALUE(data, '$.${ex.key}') v FROM records WHERE app_id = ? AND JSON_VALUE(data, '$.${ex.key}') <> ''`, app.id)).map((r) => r.v);
        exOpts.choices = [...new Set([...(opts.choices || []), ...used])];
        type = f.type; changed = true;
      } else if (ex.type === 'text' && ['lookup', 'center'].includes(f.type)) {
        // texto → lista maestra o centro: los valores ya escritos se respetan (las listas maestras admiten los antiguos)
        Object.assign(exOpts, opts); type = f.type; changed = true;
      } else if (['select', 'multiselect'].includes(ex.type) && Array.isArray(opts.choices)) {
        const merged = [...new Set([...(exOpts.choices || []), ...opts.choices])];
        if (merged.length !== (exOpts.choices || []).length) { exOpts.choices = merged; changed = true; }
      }
      for (const k of ['due_alert', 'multiple', 'colors']) if (opts[k] !== undefined && exOpts[k] === undefined) { exOpts[k] = opts[k]; changed = true; }
      if (!ex.active) { await run('UPDATE fields SET active = 1 WHERE id = ?', ex.id); changed = true; }
      if (changed) { await run('UPDATE fields SET type = ?, options = ? WHERE id = ?', type, JSON.stringify(exOpts), ex.id); summary.fields_changed++; }
    }
    // propiedades de la app (título, estado, traspasos, tipo de centro…)
    const props = {};
    for (const k of APP_PROPS) {
      if (t[k] === undefined || t[k] === null) continue;
      if (k === 'home_widgets' && app.home_widgets) continue; // los paneles por defecto que haya guardado el super admin no se pisan
      if (app.user_edited && !userAsked && app[k] !== null && app[k] !== undefined && app[k] !== '') continue; // ajustes cambiados a mano
      props[k] = ['closed_values', 'voice_fields', 'calendar_fields', 'home_widgets', 'episodes'].includes(k) ? (t[k] == null ? null : JSON.stringify(t[k])) : ['calendar', 'transfers', 'state_filter', 'timeline', 'own_perms', 'audit_reads', 'single_open', 'no_company_move'].includes(k) ? (t[k] ? 1 : 0) : t[k];
    }
    // el diseño (secciones) se aplica si la app no tiene uno propio con secciones, o si se pide
    const lay = parse(app.form_layout, {});
    const hasSections = Array.isArray(lay.items) && lay.items.some((it) => it && typeof it === 'object' && 'section' in it);
    const layoutOk = app.layout_edited ? forceLayout && userAsked : forceLayout || !hasSections; // diseño hecho a mano: no se pisa
    if (t.form_layout && layoutOk) props.form_layout = JSON.stringify(t.form_layout);
    if (layoutOk) { // con el diseño, también los anchos y altos de los campos (menos los cambiados a mano)
      let order = 0;
      for (const f of t.fields || []) {
        await run('UPDATE fields SET sort = ? WHERE app_id = ? AND `key` = ?', order++, app.id, f.key); // orden de los campos (y de las columnas)
        const keep = userAsked ? '' : ' AND user_edited = 0';
        if (f.width) await run(`UPDATE fields SET width = ?, height = ? WHERE app_id = ? AND \`key\` = ?${keep}`, f.width, f.height || 1, app.id, f.key);
        if (f.show_in_list !== undefined) await run(`UPDATE fields SET show_in_list = ? WHERE app_id = ? AND \`key\` = ?${keep}`, f.show_in_list ? 1 : 0, app.id, f.key); // columnas por defecto
      }
    }
    const keys = Object.keys(props);
    if (keys.length) await run(`UPDATE apps SET ${keys.map((k) => `\`${k}\` = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => props[k]), app.id);
    // avisos automáticos que no existan con ese nombre
    for (const r of t.rules || []) {
      if (!r || !r.name || !['create', 'update', 'any', 'date'].includes(r.event)) continue;
      if (r.event === 'date' && !KEY_RE.test(r.date_field || '')) continue;
      if (await get('SELECT id FROM notify_rules WHERE app_id = ? AND name = ?', app.id, r.name)) continue;
      // no duplicar un aviso por fecha que ya exista sobre el mismo campo (aunque tenga otro nombre)
      if (r.event === 'date' && await get("SELECT id FROM notify_rules WHERE app_id = ? AND event = 'date' AND date_field = ?", app.id, r.date_field)) continue;
      await run('INSERT INTO notify_rules (app_id, name, event, cond_field, cond_value, date_field, days_before, latest_only, to_center, email, active, roles, users) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        app.id, String(r.name).slice(0, 150), r.event, r.cond_field || null, r.cond_value ?? null, r.event === 'date' ? r.date_field : null,
        Math.min(Math.max(Number(r.days_before) || 0, 0), 365), r.latest_only ? 1 : 0, r.to_center ? 1 : 0, r.email ? 1 : 0, r.active === 0 ? 0 : 1, '[]', '[]');
      summary.rules_added = (summary.rules_added || 0) + 1;
    }
    // informes que no existan con ese nombre
    for (const r of t.reports || []) {
      if (!r || !r.name) continue;
      if (await get('SELECT id FROM app_reports WHERE app_id = ? AND name = ? AND deleted_at IS NULL', app.id, r.name)) continue;
      await run('INSERT INTO app_reports (app_id, name, config) VALUES (?,?,?)', app.id, String(r.name).slice(0, 150), JSON.stringify(r.config || {}));
      summary.reports_added++;
    }
    return app;
  };
  const root = await one(tpl.app);
  for (const c of tpl.app.children || []) await one(c, root.id);
  return summary;
}

module.exports = { exportStructure, importStructure, validate, FORMAT };
