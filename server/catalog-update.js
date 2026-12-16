'use strict';
// Actualización de listas maestras desde internet, como el vademécum con el CIMA:
//  · Marcas y modelos de vehículo: añade marcas y modelos que falten (lista abierta car-list) y descarga el logo
//    de cada marca que no lo tenga (car-logos-dataset, MIT; los logos son de sus marcas y se usan solo para identificarlas).
//  · Aceites: añade los de la lista incluida en la aplicación (server/templates/aceites.js) que falten.
// Los logos se guardan en la BD (catalog.logo, data URI) para que entren en las copias y no dependan de internet.
const { all, get, run } = require('./db');

const SRC = {
  logos: 'https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/master/logos/data.json',
  logo: (slug) => `https://raw.githubusercontent.com/filippofilip95/car-logos-dataset/master/logos/thumb/${encodeURIComponent(slug)}.png`,
  models: 'https://raw.githubusercontent.com/matthlavacka/car-list/master/car-list.json',
};
const plain = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`${new URL(url).host} respondió ${r.status}`);
  return r.json();
}
async function getPng(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) return null;
  const b = Buffer.from(await r.arrayBuffer());
  return b.length < 400000 && b.subarray(0, 4).equals(PNG) ? b : null; // solo PNG pequeños
}

/** Aceites: añade los que falten de la lista incluida. `q(sql, ...params)` permite usarlo desde la migración. */
async function seedOils(q = run) {
  const { ACEITES } = require('./templates/aceites');
  let brands = 0, oils = 0;
  for (const [marca, list] of Object.entries(ACEITES)) {
    const r = await q('INSERT IGNORE INTO catalog (list_key, value, parent) VALUES (?,?,?)', 'aceite_marca', marca, '');
    brands += Number((r && (r.changes ?? r.affectedRows)) || 0);
    for (const a of list) {
      const r2 = await q('INSERT IGNORE INTO catalog (list_key, value, parent) VALUES (?,?,?)', 'aceite', a, marca);
      oils += Number((r2 && (r2.changes ?? r2.affectedRows)) || 0);
    }
  }
  return { brands, oils };
}

/** Marcas y modelos de vehículo con sus logos. `job` se va rellenando para ver el progreso. */
async function updateVehicles(job, { force = false } = {}) {
  const { ALIAS } = require('./templates/marcas');
  const canon = (name, known) => known.get(plain(name)) || known.get(plain(ALIAS[plain(name)] || '')) || null;
  // 1. modelos (y marcas) que falten
  job.step = 'Marcas y modelos';
  let brands = await all("SELECT id, value FROM catalog WHERE list_key = 'vehiculo_marca'");
  let known = new Map(brands.map((b) => [plain(b.value), b.value]));
  try {
    const list = await getJson(SRC.models);
    for (const it of Array.isArray(list) ? list : []) {
      if (!it || !it.brand) continue;
      let brand = canon(it.brand, known);
      if (!brand) {
        brand = String(it.brand).trim().slice(0, 150);
        await run("INSERT IGNORE INTO catalog (list_key, value, parent) VALUES ('vehiculo_marca', ?, '')", brand);
        known.set(plain(brand), brand); job.brands++;
      }
      const have = new Set((await all("SELECT value FROM catalog WHERE list_key = 'vehiculo_modelo' AND parent = ?", brand)).map((m) => plain(m.value)));
      for (const m of Array.isArray(it.models) ? it.models : []) {
        const v = String(m || '').trim().slice(0, 150);
        if (!v || have.has(plain(v))) continue; // «Cordoba» ya está como «Córdoba»
        have.add(plain(v));
        const r = await run("INSERT IGNORE INTO catalog (list_key, value, parent) VALUES ('vehiculo_modelo', ?, ?)", v, brand);
        job.models += Number(r.changes || 0);
      }
    }
  } catch (e) { job.warnings.push(`Modelos: ${e.message}`); }
  // 2. logos de las marcas que no lo tengan
  job.step = 'Logos';
  const data = await getJson(SRC.logos);
  const bySlug = new Map();
  for (const d of Array.isArray(data) ? data : []) if (d && d.name && d.slug) bySlug.set(plain(d.name), d.slug);
  brands = await all(`SELECT id, value FROM catalog WHERE list_key = 'vehiculo_marca' ${force ? '' : 'AND logo IS NULL'}`);
  job.total = brands.length;
  for (const b of brands) {
    job.done++;
    const slug = bySlug.get(plain(b.value)) || bySlug.get(plain(ALIAS[plain(b.value)] || ''));
    if (!slug) { job.missing.push(b.value); continue; }
    const png = await getPng(SRC.logo(slug)).catch(() => null);
    if (!png) { job.missing.push(b.value); continue; }
    await run('UPDATE catalog SET logo = ? WHERE id = ?', `data:image/png;base64,${png.toString('base64')}`, b.id);
    job.logos++;
  }
}

/** Para la lista de un campo: { valor en minúsculas → id del logo (con versión) } de las marcas que tienen logo. */
async function logoMap(list) {
  const rows = await all('SELECT id, value, CRC32(logo) v FROM catalog WHERE list_key = ? AND logo IS NOT NULL', list);
  return Object.fromEntries(rows.map((r) => [r.value.toLowerCase(), `${r.id}?v=${r.v}`]));
}

/** Logo guardado: { mime, data } o null. */
async function logoOf(id) {
  const r = await get('SELECT logo FROM catalog WHERE id = ?', Number(id));
  const m = r && r.logo && r.logo.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/);
  return m ? { mime: m[1], data: Buffer.from(m[2], 'base64') } : null;
}

module.exports = { seedOils, updateVehicles, logoMap, logoOf, SRC };
