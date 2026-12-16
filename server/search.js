'use strict';
// Búsqueda rápida: cada registro guarda en `search_text` el texto buscable de sus campos (nunca contraseñas cifradas,
// firmas ni imágenes). Buscar es un LIKE sobre una sola columna en vez de extraer y unir todos los campos del JSON
// de cada registro. Si un registro aún no tiene el texto (antiguo, o cambiado por otra vía), se busca como antes
// y se rellena en segundo plano.
const { all, run } = require('./db');

const SKIP = ['password', 'signature', 'image', 'file', 'user', 'qr'];
const MAX = 60000;

/** Texto buscable de un registro. */
function searchText(fields, data) {
  const out = [];
  for (const f of fields) {
    if (SKIP.includes(f.type)) continue;
    const v = data ? data[f.key] : null;
    if (v == null || v === '') continue;
    if (Array.isArray(v)) out.push(v.filter((x) => typeof x !== 'object').join(' '));
    else if (typeof v === 'object') continue;
    else {
      out.push(String(v));
      // DNI / NIE / matrícula: también sin puntos, guiones ni espacios, para encontrarlo se escriba como se escriba
      if (f.type === 'docid' || f.type === 'plate' || f.type === 'vin') { const c = String(v).replace(/^[A-Z]{2}:/, '').replace(/[^0-9A-Za-z]/g, ''); if (c && c !== String(v)) out.push(c); }
    }
  }
  return out.join(' • ').slice(0, MAX);
}

let running = null;
/** Rellena el texto buscable de los registros que no lo tienen (por lotes, sin bloquear). */
function backfill() {
  if (running) { running.again = true; return running.p; }
  running = { again: false };
  running.p = (async () => {
    const { appFields } = require('./fields');
    let total = 0;
    try {
      do {
        running.again = false;
        for (const app of await all('SELECT DISTINCT app_id FROM records WHERE search_text IS NULL')) {
          const fields = await appFields(app.app_id);
          for (;;) {
            const rows = await all('SELECT id, data FROM records WHERE app_id = ? AND search_text IS NULL LIMIT 500', app.app_id);
            if (!rows.length) break;
            for (const r of rows) {
              let d = {}; try { d = JSON.parse(r.data || '{}'); } catch { d = {}; }
              await run('UPDATE records SET search_text = ? WHERE id = ?', searchText(fields, d), r.id);
            }
            total += rows.length;
            await new Promise((ok) => setImmediate(ok));
          }
        }
      } while (running.again);
    } catch (e) { console.error('Índice de búsqueda:', e.message); }
    if (total > 200) console.log(`Índice de búsqueda: ${total} registro(s) preparados`);
    running = null;
    return total;
  })();
  return running.p;
}
/** Al cambiar los campos de una app (p. ej. un texto pasa a contraseña), se rehace su texto buscable. */
async function invalidateApp(appId) {
  await run('UPDATE records SET search_text = NULL WHERE app_id = ?', appId);
  setTimeout(backfill, 500).unref();
}
function start() {
  setTimeout(backfill, 3000).unref();
  setInterval(backfill, 10 * 60e3).unref(); // por si algo cambió los datos por otra vía
}

module.exports = { searchText, backfill, invalidateApp, start, SKIP };
