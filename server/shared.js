'use strict';
// Aplicaciones comunes a todas las empresas (p. ej. Proveedores): una sola ficha por proveedor para todas. La ficha
// guarda la empresa en la que se dio de alta (company_id), pero se ve y se usa desde cualquier empresa en la que el
// usuario tenga permiso en la app; no lleva centro (un centro es de una sola empresa). Lo de cada empresa sigue
// separado: sus subapartados (p. ej. Proveedores › Documentos) y sus gastos llevan la empresa de cada uno.
const isShared = (app) => !!(app && Number(app.shared_all));
/**
 * Condición de empresa para una consulta: «r.company_id = ?» o, en una app común, una que se cumple siempre pero
 * sigue usando el «?» (así no cambian los parámetros de la consulta).
 */
const coEq = (app, alias = '') => { const c = `${alias ? `${alias}.` : ''}company_id = ?`; return isShared(app) ? `(${c} OR 1 = 1)` : c; };
/** En una app común los permisos no van por centro ni por casa (sus fichas no tienen): basta con tenerlos en la empresa. */
function flatGrants(g) {
  const out = {};
  for (const [k, list] of Object.entries(g)) out[k] = Array.isArray(list) ? list.map((x) => ({ ...x, center: null, house: null })) : list;
  return out;
}

// ---------- juntar fichas repetidas (al hacer común una app, o a mano desde «Posibles repetidos») ----------
const parse = (x) => { try { return typeof x === 'string' ? JSON.parse(x || '{}') : x || {}; } catch { return {}; } };
const blank = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
const normDoc = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// nombre comparable: sin tildes, mayúsculas, puntos ni la forma jurídica (Talleres García, S.L. = TALLERES GARCIA SL)
const normName = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[.,;:'"()\-]/g, ' ')
  .replace(/\b(s\s?l\s?u?|s\s?a\s?u?|s\s?c\s?o\s?o\s?p|s\s?coop|c\s?b|s\s?l\s?l)\s*$/, '').replace(/\s+/g, ' ').trim();
/** ¿El mismo nombre? Igual, uno dentro del otro (Garcia / Talleres Garcia) o con la misma primera palabra larga. */
function similarName(a, b) {
  if (!a || !b) return true; // sin nombre: manda el CIF
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const w = (s) => s.split(' ').find((x) => x.length >= 4) || '';
  return !!w(a) && w(a) === w(b);
}
const docKeys = (fields) => fields.filter((f) => f.type === 'docid' || /^(dni|nif|cif)$/.test(f.key)).map((f) => f.key);

/**
 * Junta en `keepId` las fichas `dupIds` de la app: los datos que le falten se copian, sus archivos y sus
 * subapartados (p. ej. documentos, cada uno con su empresa) pasan a la que se queda, los enlaces desde otras apps y los
 * avisos apuntan a ella, y las repetidas van a la papelera (quedan en la auditoría). Devuelve cuántas se juntaron.
 */
async function mergeRecords(req, app, keepId, dupIds) {
  const { get, all, run } = require('./db');
  const { appFields } = require('./fields');
  const keep = await get('SELECT * FROM records WHERE id = ? AND app_id = ? AND parent_id IS NULL AND deleted_at IS NULL', Number(keepId) || 0, app.id);
  if (!keep) { const e = new Error('La ficha que se queda no existe'); e.status = 400; throw e; }
  const fields = (await appFields(app.id)).filter((f) => /^[a-z][a-z0-9_]{0,49}$/.test(f.key));
  const data = parse(keep.data);
  const links = [];
  for (const a of await all('SELECT id FROM apps')) {
    for (const f of await appFields(a.id)) if (f.type === 'link' && f.options && f.options.app === app.key && /^[a-z][a-z0-9_]{0,49}$/.test(f.key)) links.push({ app: a.id, key: f.key });
  }
  let n = 0;
  for (const id of [...new Set(dupIds.map(Number))].filter((x) => x && x !== keep.id)) {
    const d = await get('SELECT * FROM records WHERE id = ? AND app_id = ? AND parent_id IS NULL AND deleted_at IS NULL', id, app.id);
    if (!d) continue;
    const dd = parse(d.data);
    for (const f of fields) {
      const v = dd[f.key];
      if (blank(v)) continue;
      if (['file', 'image'].includes(f.type)) { // los archivos de las dos fichas se quedan en la que sigue
        await run('UPDATE record_files SET record_id = ? WHERE record_id = ? AND field_key = ?', keep.id, d.id, f.key);
        data[f.key] = [...(Array.isArray(data[f.key]) ? data[f.key] : []), ...(Array.isArray(v) ? v : [])];
      } else if (f.type === 'textarea' && !blank(data[f.key]) && String(data[f.key]) !== String(v)) {
        data[f.key] = `${data[f.key]}\n${v}`.slice(0, 20000); // notas: se suman
      } else if (blank(data[f.key])) data[f.key] = v;
    }
    await run('UPDATE records SET parent_id = ? WHERE parent_id = ?', keep.id, d.id);
    for (const l of links) {
      await run(`UPDATE records SET data = JSON_SET(data, '$.${l.key}', ?) WHERE app_id = ? AND CAST(JSON_VALUE(data, '$.${l.key}') AS CHAR) = ?`, keep.id, l.app, String(d.id));
    }
    await run('UPDATE notifications SET link_record = ? WHERE link_app = ? AND link_record = ?', keep.id, app.key, d.id);
    await run('UPDATE notifications SET record_id = ? WHERE app_id = ? AND record_id = ?', keep.id, app.id, d.id);
    await run('UPDATE records SET deleted_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP() WHERE id = ?', d.id);
    await require('./audit').audit(req, { entity: 'record', entityId: d.id, action: 'delete', appId: app.id, companyId: d.company_id,
      summary: `Repetida: juntada con el Nº ${keep.number} (${app.name} común a todas las empresas)` });
    n++;
  }
  if (n) {
    await run('UPDATE records SET data = ?, search_text = NULL, updated_at = UTC_TIMESTAMP() WHERE id = ?', JSON.stringify(data), keep.id);
    await require('./audit').audit(req, { entity: 'record', entityId: keep.id, action: 'update', appId: app.id, companyId: keep.company_id,
      summary: `Juntadas ${n} ficha${n === 1 ? '' : 's'} repetida${n === 1 ? '' : 's'}` });
  }
  return n;
}

/**
 * Prepara una app que pasa a ser común: quita el centro de sus fichas y de sus subapartados, junta las repetidas por
 * su CIF / NIF (se queda la más antigua) y da otro número a las que lo tenían repetido en otra empresa.
 * Devuelve { merged, renumbered, review } (review: grupos con el mismo nombre y sin CIF que lo distinga).
 */
async function makeShared(req, app) {
  const { all, run, nextNumber } = require('./db');
  const { appFields } = require('./fields');
  await run('UPDATE apps SET shared_all = 1 WHERE id = ?', app.id);
  app = { ...app, shared_all: 1 };
  await run('UPDATE records SET center_id = NULL WHERE app_id = ? OR app_id IN (SELECT id FROM apps WHERE parent_app_id = ?)', app.id, app.id);
  const dk = docKeys(await appFields(app.id));
  const rows = await all('SELECT id, number, company_id, data FROM records WHERE app_id = ? AND parent_id IS NULL AND deleted_at IS NULL ORDER BY id', app.id);
  const tf = app.title_field || 'nombre';
  const byDoc = new Map();
  for (const r of rows) {
    const d = parse(r.data);
    const v = dk.map((k) => normDoc(d[k])).find((x) => x.length >= 5);
    if (!v) continue;
    if (!byDoc.has(v)) byDoc.set(v, []);
    byDoc.get(v).push({ id: r.id, name: normName(d[tf]) });
  }
  // mismo CIF y un nombre parecido: la misma entidad. Con el CIF igual y el nombre distinto puede ser un CIF mal
  // escrito: no se junta solo, queda en «Posibles repetidos» para que lo decida una persona.
  let merged = 0;
  for (const list of byDoc.values()) {
    if (list.length < 2) continue;
    const keep = list[0];
    const same = list.slice(1).filter((x) => similarName(keep.name, x.name)).map((x) => x.id);
    if (same.length) merged += await mergeRecords(req, app, keep.id, same);
  }
  // números repetidos (cada empresa tenía su numeración): la más antigua conserva el suyo
  let renumbered = 0;
  const seen = new Set();
  for (const r of await all('SELECT id, number FROM records WHERE app_id = ? AND parent_id IS NULL AND deleted_at IS NULL ORDER BY id', app.id)) {
    if (r.number !== null && !seen.has(r.number)) { seen.add(r.number); continue; }
    const num = await nextNumber(app.id, 0);
    await run('UPDATE records SET number = ? WHERE id = ?', num, r.id);
    seen.add(num); renumbered++;
  }
  return { merged, renumbered, review: (await nameDups(app)).length };
}

/**
 * Posibles repetidos: fichas con el mismo nombre (sin tildes ni forma jurídica) cuyo CIF no las distingue, y fichas
 * con el mismo CIF y otro nombre. [{ why: 'nombre'|'cif', items: [{ id, number, company, name, doc, phone, email, kids }] }]
 */
async function nameDups(app) {
  const { all } = require('./db');
  const { appFields } = require('./fields');
  const fields = await appFields(app.id);
  const dk = docKeys(fields);
  const tf = app.title_field || 'nombre';
  const rows = await all(`SELECT r.id, r.number, r.company_id, r.data, r.created_at, c.name company_name,
    (SELECT COUNT(*) FROM records k WHERE k.parent_id = r.id AND k.deleted_at IS NULL) kids
    FROM records r LEFT JOIN companies c ON c.id = r.company_id WHERE r.app_id = ? AND r.parent_id IS NULL AND r.deleted_at IS NULL ORDER BY r.id`, app.id);
  const byName = new Map(), byDoc = new Map();
  for (const r of rows) {
    const d = parse(r.data);
    const it = { id: r.id, number: r.number, company: r.company_name || '', name: String(d[tf] || ''), doc: String(dk.map((x) => d[x]).find((x) => !blank(x)) || ''),
      phone: String(d.telefono || ''), email: String(d.email || ''), kids: Number(r.kids || 0) };
    const k = normName(d[tf]);
    if (k.length >= 3) { if (!byName.has(k)) byName.set(k, []); byName.get(k).push(it); }
    const c = normDoc(it.doc);
    if (c.length >= 5) { if (!byDoc.has(c)) byDoc.set(c, []); byDoc.get(c).push(it); }
  }
  // mismo nombre y un CIF que no los distingue (falta en alguna o es el mismo), o mismo CIF con otro nombre
  const out = [...byName.values()].filter((g) => g.length > 1 && new Set(g.map((x) => normDoc(x.doc)).filter(Boolean)).size <= 1).map((g) => ({ why: 'nombre', items: g }));
  const seen = new Set(out.flatMap((g) => g.items.map((x) => x.id)));
  for (const g of byDoc.values()) if (g.length > 1 && !g.every((x) => seen.has(x.id))) out.push({ why: 'cif', items: g });
  return out.slice(0, 200);
}

module.exports = { isShared, coEq, flatGrants, mergeRecords, makeShared, nameDups, normName };
