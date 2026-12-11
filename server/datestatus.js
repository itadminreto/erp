'use strict';
// Estados que dependen de una fecha (set_if con `past`): p. ej. un tratamiento «Hasta el 20» pasa a «Finalizado» el día 20,
// aunque nadie lo abra. Y si la fecha se apuntó hacia el futuro y se quedó «Finalizado» por error, vuelve a «En curso».
const { all, run } = require('./db');

const KEY_RE = /^[a-z][a-z0-9_]*$/;
/** Hoy en España (YYYY-MM-DD), que es el día que ven los usuarios. */
const todayLocal = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });

async function tick() {
  const fields = await all("SELECT f.app_id, f.`key`, f.options FROM fields f JOIN apps a ON a.id = f.app_id WHERE f.active = 1 AND a.active = 1 AND f.options LIKE '%\"past\":true%'");
  const day = todayLocal();
  let changed = 0;
  for (const f of fields) {
    let o; try { o = JSON.parse(f.options || '{}'); } catch { continue; }
    const si = o.set_if;
    if (!si || !si.past || !KEY_RE.test(si.field) || !KEY_RE.test(f.key)) continue;
    const src = `COALESCE(JSON_VALUE(data, '$.${si.field}'), '')`;
    const cur = `COALESCE(JSON_VALUE(data, '$.${f.key}'), '')`;
    // ha llegado la fecha: pasa al valor (p. ej. Finalizado)
    const a = await run(`UPDATE records SET data = JSON_SET(data, '$.${f.key}', ?), search_text = NULL, updated_at = UTC_TIMESTAMP()
      WHERE app_id = ? AND deleted_at IS NULL AND ${src} <> '' AND LEFT(${src}, 10) <= ? AND ${cur} <> ?`, String(si.value), f.app_id, day, String(si.value));
    // fecha aún por llegar pero ya marcado: vuelve al valor por defecto
    const b = await run(`UPDATE records SET data = JSON_SET(data, '$.${f.key}', ?), search_text = NULL, updated_at = UTC_TIMESTAMP()
      WHERE app_id = ? AND deleted_at IS NULL AND ${src} <> '' AND LEFT(${src}, 10) > ? AND ${cur} = ?`, String(o.default ?? ''), f.app_id, day, String(si.value));
    changed += Number(a.changes || a.affectedRows || 0) + Number(b.changes || b.affectedRows || 0);
  }
  return changed;
}

let timer = null;
function start() {
  clearInterval(timer);
  const go = () => tick().catch((e) => console.warn('Estados por fecha:', e.message));
  setTimeout(go, 5e3).unref();
  timer = setInterval(go, 3600e3); timer.unref(); // cada hora: el cambio de día se nota como mucho una hora tarde
}

module.exports = { tick, start, todayLocal };
