'use strict';
const express = require('express');
const multer = require('multer');
const ExcelJS = require('exceljs');
const { all, get, run, tx, sqlDate, nextNumber } = require('../db');
const { todayLocal } = require('../datestatus');
const { grantsFor, can, summary, sqlFilter, permAppId, housesFor } = require('../auth');
const { isShared, coEq, flatGrants } = require('../shared');
const { appFields, normalize, toText, condShown } = require('../fields');
const { searchText } = require('../search');
const { encrypt, decryptSafe, decryptOrFail, shortCode } = require('../crypto');
const { audit, diff } = require('../audit');
const { parseCSV, toCSV } = require('../csv');
const { sendMail, publicUrl } = require('../mailer');
const storage = require('../storage');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const MASK = '••••••••';
const KEY_RE = /^[a-z][a-z0-9_]*$/;

// ---------- utilidades ----------
const httpError = (status, msg) => Object.assign(new Error(msg), { status });

/** Expresión SQL que extrae el valor escalar de un campo del JSON `data` (clave validada). */
function jv(key, alias = 'r') {
  if (!KEY_RE.test(key)) throw httpError(400, 'Clave de campo no válida');
  return `JSON_VALUE(${alias ? alias + '.' : ''}data, '$.${key}')`;
}

const activeUsers = () => all('SELECT id, name, email, phone FROM users WHERE deleted_at IS NULL ORDER BY name');
/** Usuarios que se ofrecen en los desplegables: solo los de la empresa activa (y uno mismo). */
/** Grupos de trabajo de la empresa (de cualquier sede, no borrados). */
const companyGroups = (companyId) => all(`SELECT g.id, g.code, g.name, g.center_id, g.active FROM work_groups g
  JOIN centers c ON c.id = g.center_id WHERE c.company_id = ? AND g.deleted_at IS NULL ORDER BY g.name`, companyId);
const groupsMap = async (companyId) => Object.fromEntries((await companyGroups(companyId)).map((g) => [g.id, g]));
/** Grupos de trabajo a los que pertenece el usuario. */
const myGroupIds = async (userId) => (await all('SELECT group_id FROM work_group_members WHERE user_id = ?', userId)).map((x) => x.group_id);
/**
 * Condición SQL de «míos»: el campo responsable soy yo o el trabajo está asignado a uno de mis grupos.
 * Devuelve null si la app no tiene ni responsable ni campos de grupo.
 */
/** Matrícula para comparar: sin país, espacios ni guiones (FR:AB-123-CD = AB123CD). */
const plateKeyOf = (p) => String(p || '').toUpperCase().replace(/^[A-Z]{2}:/, '').replace(/[^A-Z0-9]/g, '');
async function mineCondition(appDef, fields, user) {
  const parts = [], params = [];
  if (appDef.owner_field && fields.some((f) => f.key === appDef.owner_field)) { parts.push(`${jv(appDef.owner_field)} = ?`); params.push(String(user.id)); }
  const gf = fields.filter((f) => f.type === 'group');
  if (gf.length) {
    const mine = await myGroupIds(user.id);
    if (mine.length) for (const f of gf) { parts.push(`${jv(f.key)} IN (${mine.map(() => '?').join(',')})`); params.push(...mine.map(String)); }
  }
  if (!parts.length) return appDef.owner_field || gf.length ? { sql: '0', params: [] } : null;
  return { sql: `(${parts.join(' OR ')})`, params };
}
/** El grupo elegido tiene que ser de la sede (centro) del registro. */
function checkGroups(req, data, centerId, groups) {
  for (const f of req.fields.filter((x) => x.type === 'group')) {
    const v = data[f.key];
    if (v === '' || v === undefined || v === null) continue;
    const g = groups.find((x) => x.id === Number(v));
    if (!g) throw httpError(400, `${f.label}: grupo no encontrado`);
    if (centerId && g.center_id !== centerId) throw httpError(400, `${f.label}: el grupo «${g.name}» no pertenece a la sede elegida`);
  }
}
const companyUsers = (req) => all(`SELECT DISTINCT u.id, u.name, u.email, u.phone FROM users u
  LEFT JOIN user_assignments a ON a.user_id = u.id AND a.company_id = ?
  WHERE u.deleted_at IS NULL AND u.active = 1 AND (a.id IS NOT NULL OR u.id = ?) ORDER BY u.name`, req.companyId, req.user.id);
const closedValues = (app) => { try { const v = JSON.parse(app.closed_values || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };
const companyCenters = (companyId) => all('SELECT id, code, name, kind FROM centers WHERE company_id = ? AND deleted_at IS NULL AND active = 1 ORDER BY code, name', companyId);
/** Centros que el usuario puede ver en esta app (los de sus asignaciones; todos si tiene acceso a toda la empresa). */
/** ¿El centro es del tipo que usa la app? (p. ej. Vehículos solo en centros de coste: «coste» o «ambos»). */
const kindOk = (app, c) => !app.center_kind || c.kind === app.center_kind || c.kind === 'ambos';
const visibleCenters = async (req) => (await companyCenters(req.companyId))
  .filter((c) => kindOk(req.parentApp || req.appDef, c) && can(req.grants, 'view', req.user, { center_id: c.id }));

/** Carga la app, sus campos y los permisos del usuario en la empresa activa. */
router.param('appKey', async (req, res, next, key) => {
  try {
    const app = await get('SELECT * FROM apps WHERE `key` = ? AND active = 1', key);
    if (!app) return res.status(404).json({ error: 'Aplicación no encontrada' });
    if (!req.companyId) return res.status(403).json({ error: 'No tienes ninguna empresa asignada' });
    req.appDef = app;
    req.fields = await appFields(app.id);
    // Artículos del TPV en una empresa que no vende donaciones (p. ej. una cooperativa): sin «Origen» ni «Valor de la donación»
    if (app.key === 'tpv_articulos' && !(await require('../tpv').tpvOptions(req.companyId)).donations) {
      req.fields = req.fields.filter((f) => !['origen', 'valor_donacion'].includes(f.key));
    }
    // empresa que no acepta donaciones: sin el botón del certificado de donación (ni su casilla «al guardar»); es el
    // botón de la instalación (id certdonacion) o cualquier botón de correo que adjunte la plantilla del certificado
    if (app.form_layout && app.form_layout.includes('"button"')) {
      const co = await get('SELECT accepts_donations FROM companies WHERE id = ?', req.companyId);
      if (co && !Number(co.accepts_donations)) {
        const don = require('../donaciones');
        const tplIds = new Set((await all('SELECT id FROM app_templates WHERE app_id = ? AND name = ?', app.id, don.TEMPLATE_NAME)).map((t) => Number(t.id)));
        try {
          const lay = JSON.parse(app.form_layout);
          lay.items = (lay.items || []).filter((x) => !(x && x.button && (x.button.id === don.BUTTON_ID || tplIds.has(Number(x.button.template_id)))));
          req.appDef = { ...app, form_layout: JSON.stringify(lay) };
        } catch { /* diseño ilegible: se deja como está */ }
      }
    }
    // un subapartado (p. ej. Revisiones de Vehículos) usa los permisos de su app padre, salvo que tenga permisos propios
    // (p. ej. Curso clínico dentro de Fichas): entonces, además, solo ve el título del registro padre quien puede ver la app padre
    if (app.parent_app_id) req.parentApp = await get('SELECT * FROM apps WHERE id = ?', app.parent_app_id);
    req.grants = await grantsFor(req.user, req.companyId, permAppId(app));
    // común a todas las empresas (o subapartado de una): sin centros ni casas, que son de una sola empresa
    const flat = isShared(app) || isShared(req.parentApp);
    if (flat) req.grants = flatGrants(req.grants);
    if (req.parentApp && app.own_perms) req.parentGrants = await grantsFor(req.user, req.companyId, req.parentApp.id);
    if (flat && req.parentGrants) req.parentGrants = flatGrants(req.parentGrants);
    if (!req.grants.view.length) return res.status(403).json({ error: 'Sin acceso a esta aplicación' });
    // datos sensibles (curso clínico, jurídico…): el navegador no guarda copia para trabajar sin conexión
    if (app.audit_reads) res.set({ 'Cache-Control': 'no-store', 'X-Erp-Sensitive': '1' });
  } catch (e) { return next(e); }
  next();
});

/**
 * Registro de otra empresa del usuario (p. ej. abierto desde el listado de «Todas mis empresas»): las peticiones sobre
 * él (ver, guardar, fotos, historial…) se hacen con esa empresa y con los permisos que el usuario tiene en ella.
 */
router.use('/:appKey/records/:id', async (req, res, next) => {
  try {
    if (!req.appDef || isShared(req.appDef) || !/^\d{1,10}$/.test(req.params.id) || !req.companies || req.companies.length < 2) return next();
    const r = await get('SELECT company_id FROM records WHERE id = ? AND app_id = ?', Number(req.params.id), req.appDef.id);
    if (r && r.company_id !== req.companyId && req.companies.some((c) => c.id === r.company_id)) {
      const g = await grantsFor(req.user, r.company_id, permAppId(req.appDef));
      if (g.view.length) { req.companyId = r.company_id; req.grants = g; if (req.parentGrants) req.parentGrants = await grantsFor(req.user, r.company_id, req.parentApp.id); }
    }
  } catch (e) { return next(e); }
  next();
});

/** Enlaces de un registro ya resueltos (req.linkInfo) para la respuesta. */
const linksOf = (req, raw) => {
  let d; try { d = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {}; } catch { d = {}; }
  const o = {};
  for (const [k, m] of Object.entries(req.linkInfo)) if (m[Number(d[k])]) o[k] = m[Number(d[k])];
  return o;
};
const SELECT_REC = `SELECT r.*, c.name center_name, c.code center_code, uc.name created_by_name, uu.name updated_by_name, ud.name deleted_by_name,
  p.number parent_number, p.data parent_data, (SELECT co.name FROM companies co WHERE co.id = r.company_id) company_name,
  (SELECT t.to_center FROM record_transfers t WHERE t.record_id = r.id AND t.status = 'pending' LIMIT 1) transfer_to
  FROM records r LEFT JOIN centers c ON c.id = r.center_id LEFT JOIN records p ON p.id = r.parent_id
  LEFT JOIN users uc ON uc.id = r.created_by LEFT JOIN users uu ON uu.id = r.updated_by LEFT JOIN users ud ON ud.id = r.deleted_by`;

async function getRecord(req, id) {
  if (!/^\d{1,10}$/.test(String(id))) throw httpError(404, 'Registro no encontrado');
  const r = await get(`${SELECT_REC} WHERE r.id = ? AND r.app_id = ? AND ${coEq(req.appDef, 'r')}`, Number(id), req.appDef.id, req.companyId);
  if (!r) throw httpError(404, 'Registro no encontrado');
  const perm = r.deleted_at ? 'view_trash' : 'view';
  if (!can(req.grants, perm, req.user, r)) throw httpError(403, 'Sin permiso sobre este registro');
  return r;
}

/** Título del registro padre (p. ej. la matrícula del vehículo) para mostrarlo en el subapartado. */
function parentTitle(req, r) {
  if (!req.parentApp || !r.parent_data) return '';
  if (req.parentGrants && !req.parentGrants.view.length) return ''; // datos separados: sin acceso a la app padre solo se ve el Nº
  try { return String(JSON.parse(r.parent_data)[req.parentApp.title_field] ?? ''); } catch { return ''; }
}
function serialize(req, r, full = true) {
  const data = JSON.parse(r.data || '{}');
  const out = {};
  for (const f of req.fields) {
    const v = data[f.key];
    if (f.type === 'password') out[f.key] = v ? MASK : '';
    else if (f.type === 'signature') out[f.key] = v && v.img ? (full ? v : { signed: true, at: v.at }) : '';
    // en los listados, cuántas y la primera (la foto de la tarjeta, p. ej. en Fichas)
    else if (f.type === 'image') out[f.key] = Array.isArray(v) ? (full ? v : { count: v.length, ...(v[0] && v[0].id ? { first: v[0].id } : {}) }) : [];
    else if (f.type === 'file') out[f.key] = Array.isArray(v) ? (full ? v : { count: v.length }) : [];
    else out[f.key] = v ?? '';
  }
  const g = (req.grantsByCompany && req.grantsByCompany[r.company_id]) || req.grants, u = req.user; // con varias empresas, los permisos de la suya
  return {
    id: r.id, number: r.number, center_id: r.center_id, center_name: r.center_name, center_code: r.center_code, region: r.region || '',
    company_id: r.company_id, company_name: r.company_name,
    data: out,
    ...(r.parent_id ? { parent_id: r.parent_id, parent_number: r.parent_number, parent_title: parentTitle(req, r) } : {}),
    ...(r.transfer_to ? { transfer_to: r.transfer_to } : {}),
    ...(req.linkInfo ? { links: linksOf(req, r.data) } : {}),
    created_at: r.created_at, updated_at: r.updated_at, created_by_name: r.created_by_name, updated_by_name: r.updated_by_name,
    deleted_at: r.deleted_at, deleted_by_name: r.deleted_by_name,
    can: {
      edit: !r.deleted_at && can(g, 'edit', u, r),
      delete: !r.deleted_at && can(g, 'delete', u, r),
      restore: !!r.deleted_at && can(g, 'restore', u, r),
      purge: !!r.deleted_at && can(g, 'purge', u, r),
      view_passwords: can(g, 'view_passwords', u, r),
      share_passwords: can(g, 'share_passwords', u, r),
      view_history: can(g, 'view_history', u, r),
    },
  };
}

/** Valida y normaliza el payload de un registro. `existing` = datos actuales (cifrados). */
/** Campos «se rellenan solos» (options.readonly, p. ej. la casa y las fechas de la ficha, que vienen de su estancia): lo que mande el usuario se ignora. */
/** Permiso por casa: quien solo tiene una casa no puede guardar registros de otra (ni pasarlos a otra). */
function checkHouse(req, perm, centerId, data, grants = req.grants) {
  if (req.parentApp && grants === req.grants) return; // las líneas de un subapartado van con la casa de su registro padre
  if (!can(grants, perm, req.user, { center_id: centerId, data })) {
    const hs = housesFor(grants, perm, centerId);
    throw httpError(403, hs ? `Solo puedes ${perm === 'create' ? 'dar de alta' : 'guardar'} registros de ${hs.length > 1 ? 'las casas' : 'la casa'} ${hs.join(', ')}` : 'Sin permiso en ese centro');
  }
}
function dropReadonly(req, input, createIn = undefined) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const out = { ...input };
  for (const f of req.fields) if (f.options && f.options.readonly) delete out[f.key];
  // alta por quien solo tiene una o varias casas: la ficha nace en una de las suyas (luego la casa la lleva su estancia)
  if (createIn !== undefined && !req.parentApp) {
    const g = (req.grants.create || []).find((x) => x.house && x.houseKey);
    const hs = g && housesFor(req.grants, 'create', createIn);
    const hf = g && req.fields.find((f) => f.key === g.houseKey.key);
    if (hs && hf && hf.options && hf.options.readonly) {
      const want = String(input[hf.key] ?? '').trim();
      out[hf.key] = hs.find((h) => h.toLowerCase() === want.toLowerCase()) || (want ? want : hs[0]);
    }
  }
  return out;
}
function buildData(req, input, existing, ctx) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw httpError(400, 'Datos no válidos');
  const data = { ...(existing || {}) };
  const errors = [];
  const regenQr = new Set();
  for (const f of req.fields) {
    if (!(f.key in input)) continue;
    const v = input[f.key];
    if (f.type === 'qr') { if (v && typeof v === 'object' && v.regenerate === true) regenQr.add(f.key); continue; } // lo genera el servidor
    if (f.type === 'password') {
      if (v === MASK) continue; // sin cambios
      if (v && f.max_length && String(v).length > f.max_length) { errors.push(`${f.label}: máximo ${f.max_length} caracteres`); continue; }
      data[f.key] = v ? encrypt(String(v)) : '';
      continue;
    }
    if (f.type === 'image') {
      // lista de { id } (ya guardadas) o { data, name } (nuevas, se guardan tras grabar el registro)
      const prev = Array.isArray(existing && existing[f.key]) ? existing[f.key] : [];
      const items = Array.isArray(v) ? v : [];
      const max = f.options.multiple ? 20 : 1;
      if (items.length > max) { errors.push(`${f.label}: máximo ${max} imagen${max > 1 ? 'es' : ''}`); continue; }
      const out = [];
      for (const it of items) {
        if (it && it.id) { const old = prev.find((x) => x.id === Number(it.id)); if (old) out.push(old); continue; }
        const m = it && typeof it.data === 'string' && it.data.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
        if (!m) { errors.push(`${f.label}: imagen no válida (JPG, PNG o WebP)`); continue; }
        const size = Math.floor(m[2].length * 3 / 4);
        if (size > 4 * 1024 * 1024) { errors.push(`${f.label}: imagen demasiado grande (máx. 4 MB)`); continue; }
        out.push({ pending: true, mime: m[1], b64: m[2], size, name: String(it.name || 'imagen').slice(0, 200), w: Number(it.w) || null, h: Number(it.h) || null });
      }
      data[f.key] = out;
      continue;
    }
    if (f.type === 'file') {
      // documentos (PDF, imágenes, Office): { id } ya guardados o { data, name } nuevos
      const prev = Array.isArray(existing && existing[f.key]) ? existing[f.key] : [];
      const items = Array.isArray(v) ? v : [];
      if (items.length > 30) { errors.push(`${f.label}: máximo 30 documentos`); continue; }
      const out = [];
      for (const it of items) {
        if (it && it.id) { const old = prev.find((x) => x.id === Number(it.id)); if (old) out.push(old); continue; }
        const m = it && typeof it.data === 'string' && it.data.match(/^data:([a-z0-9.+\/-]+);base64,([A-Za-z0-9+/=]+)$/i);
        const mime = m ? m[1].toLowerCase() : '';
        if (!m || !DOC_TYPES[mime]) { errors.push(`${f.label}: «${(it && it.name) || 'archivo'}» no es un tipo admitido (PDF, imagen, Word, Excel, OpenOffice o texto)`); continue; }
        const size = Math.floor(m[2].length * 3 / 4);
        if (size > 15 * 1024 * 1024) { errors.push(`${f.label}: «${it.name}» es demasiado grande (máx. 15 MB)`); continue; }
        out.push({ pending: true, mime, b64: m[2], size, name: String(it.name || `documento.${DOC_TYPES[mime]}`).replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 200) });
      }
      data[f.key] = out;
      continue;
    }
    if (f.type === 'signature') {
      const img = v && typeof v === 'object' ? v.img : v;
      if (img && existing && existing[f.key] && existing[f.key].img === img) continue; // misma firma
      try { data[f.key] = normalize(f, img ? { img } : '', ctx); } catch (e) { errors.push(e.message); }
      continue;
    }
    // DNI / matrícula: si no cambia, se respeta el valor que ya tenía (datos antiguos sin comprobar)
    if (['docid', 'plate', 'vin', 'phone', 'iban'].includes(f.type) && existing && existing[f.key] !== undefined && String(existing[f.key]) === String(v ?? '')) continue;
    try { data[f.key] = normalize(f, v, ctx); } catch (e) { errors.push(e.message); }
  }
  // códigos QR: cada registro tiene el suyo (y su código de 6 cifras si el campo está protegido)
  for (const f of req.fields.filter((x) => x.type === 'qr')) data[f.key] = require('../qr').fill(f, data[f.key], regenQr.has(f.key));
  const byKey = Object.fromEntries(req.fields.map((x) => [x.key, x]));
  // valores automáticos: p. ej. Situación = «Finalizada» en cuanto hay fecha de baja
  // con `past` (una fecha), solo cuando esa fecha ya ha llegado: p. ej. un tratamiento «Hasta el 20» sigue en curso hasta el 20
  for (const f of req.fields.filter((x) => x.options && x.options.set_if && x.options.set_if.field)) {
    const si = f.options.set_if;
    const src = data[si.field];
    if (src === undefined || src === null || src === '' || (Array.isArray(src) && !src.length)) continue;
    if (si.past && String(src).slice(0, 10) > todayLocal()) {
      if (data[f.key] === si.value || !data[f.key]) data[f.key] = f.options.default ?? ''; // fecha futura: aún no ha terminado
      continue;
    }
    data[f.key] = si.value;
  }
  for (const f of req.fields) {
    const v = data[f.key];
    if (f.required && condShown(f, { ...(existing || {}), ...data }, byKey) && (v === undefined || v === '' || v === null || (Array.isArray(v) && !v.length))) errors.push(`${f.label}: obligatorio`);
  }
  if (errors.length) throw httpError(400, errors.join(' · '));
  return data;
}

async function checkUnique(req, data, exceptId = 0, before = null) {
  for (const f of req.fields.filter((x) => x.unique_value && x.type !== 'password')) {
    const v = data[f.key];
    if (v === '' || v === undefined || v === null) continue;
    if (before && String(before[f.key] ?? '') === String(v)) continue; // no ha cambiado: un duplicado antiguo no impide guardar lo demás
    // bastidor y matrícula: se comparan sin espacios, guiones ni país (VF1 RFB… = VF1RFB…)
    const loose = ['vin', 'plate'].includes(f.type);
    const norm = (x) => String(x).toUpperCase().replace(/^[A-Z]{2}:/, '').replace(/[^A-Z0-9]/g, '');
    // «único en todas las empresas» (p. ej. matrícula y bastidor): un vehículo no puede estar en dos empresas
    const all = !!(f.options && f.options.unique_all) || isShared(req.appDef); // en una app común, en todas
    const dup = await get(
      `SELECT r.id, r.number, r.data, r.company_id, c.name company_name FROM records r LEFT JOIN companies c ON c.id = r.company_id
       WHERE r.app_id = ? AND ${all ? '? = ?' : 'r.company_id = ?'} AND r.deleted_at IS NULL AND r.id <> ?
       AND ${loose ? `REGEXP_REPLACE(UPPER(${jv(f.key)}), '^[A-Z]{2}:|[^A-Z0-9]', '') = ?` : `LOWER(${jv(f.key)}) = LOWER(?)`} LIMIT 1`,
      req.appDef.id, ...(all ? [1, 1] : [req.companyId]), exceptId, loose ? norm(v) : String(v));
    if (dup) {
      let t = ''; try { t = String(JSON.parse(dup.data || '{}')[req.appDef.title_field] || ''); } catch { t = ''; }
      const shown = String(v).replace(/^[A-Z]{2}:/, '');
      const elsewhere = dup.company_id !== req.companyId;
      throw httpError(409, `${f.label}: «${shown}» ya existe${t && t !== shown ? ` en «${t}»` : ''} (Nº ${dup.number}${elsewhere ? `, empresa ${dup.company_name || dup.company_id}` : ''}). No se puede repetir${elsewhere ? ': si ha cambiado de empresa, trasládalo desde allí' : ''}`);
    }
  }
}

async function checkCenter(req, centerId, perm) {
  const c = centerId !== null ? await get('SELECT id, kind FROM centers WHERE id = ? AND company_id = ? AND deleted_at IS NULL', centerId, req.companyId) : null;
  if (centerId !== null && !c) throw httpError(400, 'Centro no válido para la empresa activa');
  if (c && !kindOk(req.appDef, c)) throw httpError(400, `En ${req.appDef.name} el centro tiene que ser de ${req.appDef.center_kind === 'coste' ? 'coste' : 'trabajo'}`);
  if (!can(req.grants, perm, req.user, { center_id: centerId })) {
    throw httpError(403, centerId === null ? 'Debes indicar un centro' : 'Sin permiso en ese centro');
  }
}

const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) { fail(res, e); }
};
function fail(res, e) {
  // archivo demasiado grande o mal enviado (multer): es un error de la petición, no del servidor
  if (e && e.name === 'MulterError') e = httpError(e.code === 'LIMIT_FILE_SIZE' ? 413 : 400, e.code === 'LIMIT_FILE_SIZE' ? 'El archivo es demasiado grande' : 'El archivo no se ha enviado bien: vuelve a intentarlo');
  if (!e.status) console.error(e);
  if (res.headersSent) return res.end();
  // los errores inesperados no se enseñan tal cual (pueden llevar SQL o rutas internas): quedan en el registro del servidor
  const body = { error: e.status ? e.message : 'Error interno del servidor. Si se repite, avisa al administrador.' };
  if (e.status && typeof e.code === 'string' && /^[a-z_]+$/.test(e.code)) body.code = e.code;
  res.status(e.status || 500).json(body);
}
const pwKeysOf = (req) => req.fields.filter((f) => f.type === 'password').map((f) => f.key);
/** Vista de los datos para la auditoría: las firmas se registran como «Firmado (fecha)», no la imagen. */
/** Tipos de documento admitidos y su extensión. */
/**
 * Política para los archivos subidos que se abren en el navegador: no pueden ejecutar nada ni cargar nada de fuera
 * (aunque alguien consiguiera colar un archivo con código). Los PDF se dejan como estaban: los abre el visor del navegador.
 */
const FILE_CSP = (mime) => (mime === 'application/pdf' ? null : "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
const DOC_TYPES = {
  'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'text/plain': 'txt', 'text/csv': 'csv',
  'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.oasis.opendocument.text': 'odt', 'application/vnd.oasis.opendocument.spreadsheet': 'ods',
};
const auditView = (req, data) => {
  const out = { ...data };
  for (const f of req.fields) {
    if (f.type === 'signature') out[f.key] = data[f.key] && data[f.key].img ? `Firmado (${data[f.key].at})` : '';
    if (f.type === 'image') {
      const l = Array.isArray(data[f.key]) ? data[f.key] : [];
      out[f.key] = l.length ? `${l.length} imagen${l.length > 1 ? 'es' : ''} (${l.map((x) => (x.pending ? 'nueva' : x.id)).join(', ')})` : '';
    }
    if (f.type === 'file') {
      const l = Array.isArray(data[f.key]) ? data[f.key] : [];
      out[f.key] = l.map((x) => x.name).join(', ');
    }
  }
  return out;
};

// ---------- catálogo de apps ----------
// Menú con contadores: se pide en cada navegación y, con cientos de miles de registros, contar cuesta.
// Se guarda 30 s por usuario y empresa; cualquier cambio de datos (petición que no sea GET) lo invalida al momento.
const menuCache = new Map(); let dataVersion = 0;
const bumpData = () => { dataVersion++; };
// ---------- lectura de documentos con la cámara (OCR local) ----------
// La foto solo pasa por memoria: no se guarda en el almacén, ni en la auditoría, ni en el registro de errores.
// En la auditoría queda que se leyó un documento, de qué tipo y si cuadraron los controles; nunca sus datos.
router.post('/:appKey/ocr/documento', upload.single('imagen'), wrap(async (req, res) => {
  if (!req.grants.scan.length) throw httpError(403, 'Tu rol no puede leer documentos con la cámara');
  if (!req.file || !req.file.buffer || !req.file.buffer.length) throw httpError(400, 'Falta la foto');
  if (req.file.size > 15 * 1024 * 1024) throw httpError(413, 'La foto es demasiado grande');
  const ocr = require('../ocr');
  if (!(await ocr.availableNow())) throw httpError(503, 'El lector de documentos no está instalado en este servidor');
  let out;
  try { out = await ocr.readIdDocument(req.file.buffer); } finally { req.file.buffer = null; }
  const m = out.mrz;
  await audit(req, { entity: 'record', action: 'ocr', appId: req.appDef.id,
    summary: m ? `Lectura de documento con la cámara: ${{ dni: 'DNI', nie: 'NIE/TIE', pas: 'pasaporte' }[m.kind] || 'documento'}${out.front ? ' (cara de delante)' : ''}${m.ok ? '' : ' (con avisos)'}` : 'Lectura de documento con la cámara: no se reconoció el documento' });
  if (!m) return res.json({ found: false, ms: out.ms, msg: 'No se ha reconocido el documento. Del DNI o NIE vale cualquiera de las dos caras (mejor la de atrás, la de las líneas con «<<<»); del pasaporte, la página de la foto. Que salga entero, con luz y sin reflejos.' });
  const keep = ['kind', 'numero', 'doc_value', 'dni_en_pasaporte', 'nombre', 'apellido1', 'apellido2', 'apellidos', 'fecha_nacimiento', 'sexo', 'nacionalidad', 'caducidad', 'issuer', 'checks', 'warnings', 'note', 'ok', 'format'];
  res.json({ found: true, ms: out.ms, doc: Object.fromEntries(keep.filter((k) => m[k] !== undefined).map((k) => [k, m[k]])) });
}));

// Factura (foto o PDF) en una app de gastos: datos propuestos y su proveedor (si ya existe, por su NIF).
router.post('/:appKey/ocr/factura', upload.single('imagen'), wrap(async (req, res) => {
  if (!req.grants.scan.length) throw httpError(403, 'Tu rol no puede leer documentos con la cámara');
  let cfg = null; try { cfg = JSON.parse(req.appDef.doc_reader || 'null'); } catch { cfg = null; }
  if (!cfg || !['invoice', 'supplier'].includes(cfg.kind)) throw httpError(400, 'Esta aplicación no está preparada para leer facturas');
  if (!req.file || !req.file.buffer || !req.file.buffer.length) throw httpError(400, 'Falta la foto o el PDF de la factura');
  const ocr = require('../ocr');
  if (!(await ocr.availableNow())) throw httpError(503, 'El lector de documentos no está instalado en este servidor');
  let out;
  try { out = await ocr.readInvoice(req.file.buffer); } finally { req.file.buffer = null; }
  const own = (await all('SELECT cif FROM companies WHERE cif IS NOT NULL')).map((c) => c.cif);
  const inv = require('../factura').parseInvoice({ lines: out.lines, qr: out.qr }, own);
  const prov = inv.nif ? await require('../proveedores').findByNif(req.companyId, inv.nif) : null;
  await audit(req, { entity: 'record', action: 'ocr', appId: req.appDef.id,
    summary: `Lectura de factura con la cámara${inv.qr ? ` (QR ${inv.qr})` : out.source === 'pdf' ? ' (PDF)' : ''}${inv.ok ? '' : ' (con avisos)'}${prov ? ' · proveedor ya existente' : inv.nif ? ' · proveedor nuevo' : ''}` });
  res.json({ found: !!(inv.nif || inv.total !== null || inv.fecha), ms: out.ms, source: out.source, map: cfg.map, invoice: inv, provider: prov });
}));

// Desde Gastos: al aceptar los datos de una factura, su proveedor se da de alta solo si no existe (por su NIF).
router.post('/:appKey/ocr/proveedor', wrap(async (req, res) => {
  if (!req.grants.scan.length) throw httpError(403, 'Tu rol no puede leer documentos con la cámara');
  let cfg = null; try { cfg = JSON.parse(req.appDef.doc_reader || 'null'); } catch { cfg = null; }
  if (!cfg || cfg.kind !== 'invoice') throw httpError(400, 'Esta aplicación no está preparada para leer facturas');
  const b = req.body || {};
  const nif = String(b.nif || '').trim();
  if (!nif || !require('../validators').checkDoc(nif, { allowed: ['cif', 'dni', 'nie'] }).ok) throw httpError(400, 'El NIF/CIF del proveedor no es válido');
  let centerId = Number(b.center_id) || null;
  if (centerId && !(await get('SELECT id FROM centers WHERE id = ? AND company_id = ? AND deleted_at IS NULL', centerId, req.companyId))) centerId = null;
  let r;
  try { r = await require('../proveedores').createFromInvoice(req, { ...b, nif }, centerId); } catch (e) { throw httpError(e.status || 500, e.message); }
  res.json(r);
}));

// Tarjeta sanitaria (autonómica o europea): nº de tarjeta (CIP), código SNS, nº de la Seguridad Social y, si vienen, nombre y fechas.
// Vale para cualquier app con un campo de tarjeta sanitaria o de Seguridad Social (el formulario decide dónde va cada dato).
router.post('/:appKey/ocr/tarjeta', upload.single('imagen'), wrap(async (req, res) => {
  if (!req.grants.scan.length) throw httpError(403, 'Tu rol no puede leer documentos con la cámara');
  if (!req.file || !req.file.buffer || !req.file.buffer.length) throw httpError(400, 'Falta la foto de la tarjeta');
  if (req.file.size > 15 * 1024 * 1024) throw httpError(413, 'La foto es demasiado grande');
  const ocr = require('../ocr');
  if (!(await ocr.availableNow())) throw httpError(503, 'El lector de documentos no está instalado en este servidor');
  let out;
  try { out = await ocr.readHealthCard(req.file.buffer); } finally { req.file.buffer = null; }
  const card = require('../sanitaria').parseHealthCard({ lines: out.lines, codes: out.codes });
  await audit(req, { entity: 'record', action: 'ocr', appId: req.appDef.id,
    summary: card.found ? `Lectura de tarjeta sanitaria${card.kind === 'tse' ? ' europea' : ''} con la cámara${card.ok ? '' : ' (con avisos)'}` : 'Lectura de tarjeta sanitaria con la cámara: no se encontró el número' });
  if (!card.found) return res.json({ found: false, ms: out.ms, msg: 'No se ve el número de la tarjeta. Fotografía la cara con el nombre y los números, de frente, con buena luz y sin reflejos.' });
  res.json({ found: true, ms: out.ms, card });
}));

// Informe de la ITV en una app de vehículos: resultado, fecha de la inspección, próxima ITV y kilómetros.
router.post('/:appKey/ocr/itv', upload.single('imagen'), wrap(async (req, res) => {
  if (!req.grants.scan.length) throw httpError(403, 'Tu rol no puede leer documentos con la cámara');
  let cfg = null; try { cfg = JSON.parse(req.appDef.doc_reader || 'null'); } catch { cfg = null; }
  if (!cfg || cfg.kind !== 'vehicle') throw httpError(400, 'Esta aplicación no está preparada para leer informes de la ITV');
  if (!req.file || !req.file.buffer || !req.file.buffer.length) throw httpError(400, 'Falta la foto o el PDF del informe');
  const ocr = require('../ocr');
  if (!(await ocr.availableNow())) throw httpError(503, 'El lector de documentos no está instalado en este servidor');
  let out;
  try { out = await ocr.readVehicleDoc(req.file.buffer); } finally { req.file.buffer = null; }
  const I = require('../itv');
  const itv = I.parseItv({ lines: out.lines });
  const rules = await all("SELECT name, date_field FROM notify_rules WHERE app_id = ? AND event = 'date' AND active = 1", req.appDef.id);
  const map = I.itvFields(await appFields(req.appDef.id), cfg.map, { rules });
  let vehicle = null;
  if (itv.matricula && map.matricula) {
    const r = await get(`SELECT id, number FROM records WHERE app_id = ? AND company_id = ? AND deleted_at IS NULL
      AND REGEXP_REPLACE(UPPER(JSON_VALUE(data, '$.${map.matricula}')), '^[A-Z]{2}:|[^A-Z0-9]', '') = ? LIMIT 1`, req.appDef.id, req.companyId, plateKeyOf(itv.matricula));
    if (r) vehicle = { id: r.id, number: r.number };
  }
  await audit(req, { entity: 'record', action: 'ocr', appId: req.appDef.id, summary: `Lectura del informe de la ITV con la cámara${out.source === 'pdf' ? ' (PDF)' : ''}${itv.ok ? '' : ' (con avisos)'}` });
  res.json({ found: itv.found, ms: out.ms, source: out.source, map, itv, vehicle });
}));

// Multa de tráfico en los documentos de los vehículos: datos de la multa y, por la matrícula, el vehículo (en cualquiera
// de las empresas del usuario) y su sede: el documento se guarda en ese vehículo y avisa a los usuarios de su centro.
router.post('/:appKey/ocr/multa', upload.single('imagen'), wrap(async (req, res) => {
  if (!req.grants.scan.length) throw httpError(403, 'Tu rol no puede leer documentos con la cámara');
  let cfg = null; try { cfg = JSON.parse(req.appDef.doc_reader || 'null'); } catch { cfg = null; }
  if (!cfg || cfg.kind !== 'fine' || !req.parentApp) throw httpError(400, 'Esta aplicación no está preparada para leer multas');
  if (!req.file || !req.file.buffer || !req.file.buffer.length) throw httpError(400, 'Falta la foto o el PDF de la multa');
  const ocr = require('../ocr');
  if (!(await ocr.availableNow())) throw httpError(503, 'El lector de documentos no está instalado en este servidor');
  let out;
  try { out = await ocr.readVehicleDoc(req.file.buffer); } finally { req.file.buffer = null; }
  const fine = require('../multa').parseFine({ lines: out.lines });
  let pcfg = null; try { pcfg = JSON.parse(req.parentApp.doc_reader || 'null'); } catch { pcfg = null; }
  const plateKey = (pcfg && pcfg.map && pcfg.map.matricula) || null;
  const vehicles = [];
  if (fine.matricula && plateKey && /^[a-z][a-z0-9_]{0,49}$/.test(plateKey)) {
    // en todas las empresas del usuario donde pueda ver los vehículos (la multa llega a quien lleva la flota)
    const comps = (req.companies || []).filter((c) => c.id);
    const rows = comps.length ? await all(`SELECT r.id, r.number, r.company_id, r.center_id, r.created_by, r.data, ce.name center_name FROM records r
      LEFT JOIN centers ce ON ce.id = r.center_id
      WHERE r.app_id = ? AND r.company_id IN (${comps.map(() => '?').join(',')}) AND r.deleted_at IS NULL
      AND REGEXP_REPLACE(UPPER(JSON_VALUE(r.data, '$.${plateKey}')), '^[A-Z]{2}:|[^A-Z0-9]', '') = ? ORDER BY r.company_id = ? DESC, r.id DESC LIMIT 10`,
    req.parentApp.id, ...comps.map((c) => c.id), plateKeyOf(fine.matricula), req.companyId) : [];
    for (const r of rows) {
      const g = r.company_id === req.companyId ? req.grants : await grantsFor(req.user, r.company_id, permAppId(req.appDef));
      if (!can(g, 'view', req.user, { center_id: r.center_id })) continue;
      let d = {}; try { d = JSON.parse(r.data || '{}'); } catch { d = {}; }
      const v = { id: r.id, number: r.number, company_id: r.company_id, company_name: (comps.find((c) => c.id === r.company_id) || {}).name || '',
        center_id: r.center_id, center_name: r.center_name || '', matricula: d[plateKey] || fine.matricula, can_create: can(g, 'create', req.user, { center_id: r.center_id }) };
      // ¿en qué sede estaba el día de la multa? (traspasos aceptados después de esa fecha)
      if (fine.fecha) {
        const t = await get(`SELECT t.from_center, c.name FROM record_transfers t LEFT JOIN centers c ON c.id = t.from_center
          WHERE t.record_id = ? AND t.status = 'accepted' AND t.resolved_at > ? ORDER BY t.resolved_at ASC LIMIT 1`, r.id, `${fine.fecha} 23:59:59`);
        if (t && t.from_center && t.from_center !== r.center_id) v.center_then = { id: t.from_center, name: t.name || '' };
      }
      vehicles.push(v);
    }
  }
  await audit(req, { entity: 'record', action: 'ocr', appId: req.appDef.id, summary: `Lectura de una multa con la cámara${out.source === 'pdf' ? ' (PDF)' : ''}${fine.ok ? '' : ' (con avisos)'}` });
  res.json({ found: fine.found, ms: out.ms, source: out.source, map: cfg.map, fine, vehicles });
}));

// Póliza del seguro (o su recibo) en una app de vehículos: aseguradora, nº de póliza, fechas y prima.
router.post('/:appKey/ocr/poliza', upload.single('imagen'), wrap(async (req, res) => {
  if (!req.grants.scan.length) throw httpError(403, 'Tu rol no puede leer documentos con la cámara');
  let cfg = null; try { cfg = JSON.parse(req.appDef.doc_reader || 'null'); } catch { cfg = null; }
  if (!cfg || cfg.kind !== 'vehicle') throw httpError(400, 'Esta aplicación no está preparada para leer pólizas de seguro');
  if (!req.file || !req.file.buffer || !req.file.buffer.length) throw httpError(400, 'Falta la foto o el PDF de la póliza');
  const ocr = require('../ocr');
  if (!(await ocr.availableNow())) throw httpError(503, 'El lector de documentos no está instalado en este servidor');
  let out;
  try { out = await ocr.readVehicleDoc(req.file.buffer); } finally { req.file.buffer = null; }
  const P = require('../poliza');
  const pol = P.parsePolicy({ lines: out.lines });
  let layout = null; try { layout = JSON.parse(req.appDef.form_layout || 'null'); } catch { layout = null; }
  const rules = await all("SELECT name, date_field FROM notify_rules WHERE app_id = ? AND event = 'date' AND active = 1", req.appDef.id);
  const map = P.policyFields(await appFields(req.appDef.id), cfg.map, { rules, layout });
  // ¿de qué vehículo es? (por la matrícula asegurada, en la empresa activa)
  let vehicle = null;
  if (pol.matricula && map.matricula) {
    const r = await get(`SELECT id, number FROM records WHERE app_id = ? AND company_id = ? AND deleted_at IS NULL
      AND REGEXP_REPLACE(UPPER(JSON_VALUE(data, '$.${map.matricula}')), '^[A-Z]{2}:|[^A-Z0-9]', '') = ? LIMIT 1`, req.appDef.id, req.companyId, plateKeyOf(pol.matricula));
    if (r) vehicle = { id: r.id, number: r.number };
  }
  await audit(req, { entity: 'record', action: 'ocr', appId: req.appDef.id, summary: `Lectura de póliza de seguro con la cámara${out.source === 'pdf' ? ' (PDF)' : ''}${pol.ok ? '' : ' (con avisos)'}` });
  res.json({ found: pol.found, ms: out.ms, source: out.source, map, policy: pol, vehicle });
}));

// Permiso de circulación o ficha técnica (foto o PDF) en una app de vehículos: datos propuestos.
// La marca y el modelo se casan con la lista maestra (VOLKSWAGEN → Volkswagen, «GOLF VARIANT» → Golf).
router.post('/:appKey/ocr/vehiculo', upload.single('imagen'), wrap(async (req, res) => {
  if (!req.grants.scan.length) throw httpError(403, 'Tu rol no puede leer documentos con la cámara');
  let cfg = null; try { cfg = JSON.parse(req.appDef.doc_reader || 'null'); } catch { cfg = null; }
  if (!cfg || cfg.kind !== 'vehicle') throw httpError(400, 'Esta aplicación no está preparada para leer el permiso de circulación');
  if (!req.file || !req.file.buffer || !req.file.buffer.length) throw httpError(400, 'Falta la foto o el PDF del documento');
  const ocr = require('../ocr');
  if (!(await ocr.availableNow())) throw httpError(503, 'El lector de documentos no está instalado en este servidor');
  let out;
  try { out = await ocr.readVehicleDoc(req.file.buffer); } finally { req.file.buffer = null; }
  const veh = require('../vehiculo').parseVehicleDoc({ lines: out.lines });
  // marca y modelo como están en la lista maestra (si los campos son «Lista maestra»)
  const fields = await appFields(req.appDef.id);
  const lists = {};
  for (const role of ['marca', 'modelo']) {
    const f = fields.find((x) => x.key === cfg.map[role]);
    if (f && f.type === 'lookup' && f.options && f.options.list) lists[role] = f.options.list;
  }
  const cat = require('../catalog');
  const { ALIAS } = require('../templates/marcas');
  if (veh.marca && lists.marca) {
    const cands = (await all('SELECT value FROM catalog WHERE list_key = ? AND active = 1', lists.marca)).map((r) => r.value);
    veh.marca_lista = cat.suggestFor(veh.marca, cands, ALIAS) || null;
  }
  if (veh.modelo && lists.modelo) {
    const parent = veh.marca_lista || veh.marca;
    const cands = (await all('SELECT value FROM catalog WHERE list_key = ? AND active = 1 AND LOWER(parent) = LOWER(?)', lists.modelo, parent)).map((r) => r.value);
    veh.modelo_lista = cat.suggestFor(veh.modelo, cands) || null;
  }
  // ¿ya está ese vehículo? (por matrícula o bastidor, en la empresa activa)
  let existing = null;
  for (const role of ['matricula', 'bastidor']) {
    const k = cfg.map[role]; const v = veh[role];
    if (!k || !v || existing) continue;
    const r = await get(`SELECT id, number FROM records WHERE app_id = ? AND company_id = ? AND deleted_at IS NULL
      AND UPPER(REPLACE(REPLACE(JSON_VALUE(data, '$.${k}'), ' ', ''), '-', '')) = ? LIMIT 1`, req.appDef.id, req.companyId, String(v).toUpperCase().replace(/[\s-]/g, ''));
    if (r) existing = { id: r.id, number: r.number, by: role };
  }
  await audit(req, { entity: 'record', action: 'ocr', appId: req.appDef.id,
    summary: `Lectura de ${veh.kind === 'permiso' ? 'permiso de circulación' : veh.kind === 'ficha' ? 'ficha técnica' : 'documentación del vehículo'} con la cámara${out.source === 'pdf' ? ' (PDF)' : ''}${veh.ok ? '' : ' (con avisos)'}` });
  res.json({ found: veh.found, ms: out.ms, source: out.source, map: cfg.map, vehicle: veh, existing });
}));

router.use((req, res, next) => { if (req.method !== 'GET') bumpData(); next(); });
router.get('/', wrap(async (req, res) => {
  if (!req.companyId) return res.json([]);
  const ck = `${req.user.id}|${req.companyId}`;
  const hit = menuCache.get(ck);
  if (hit && hit.v === dataVersion && Date.now() - hit.t < 30e3) return res.json(hit.out);
  const v0 = dataVersion;
  const apps = await all('SELECT * FROM apps WHERE active = 1 ORDER BY sort, name');
  const out = [];
  for (const a of apps.filter((x) => !x.parent_app_id)) {
    let g = await grantsFor(req.user, req.companyId, a.id);
    if (!g.view.length) continue;
    if (isShared(a)) g = flatGrants(g);
    const f = sqlFilter(g, 'view', req.user);
    const base = `FROM records r WHERE app_id = ? AND ${coEq(a, 'r')} AND deleted_at IS NULL AND ${f.sql}`;
    const bp = [a.id, req.companyId, ...f.params];
    const fields = await appFields(a.id);
    const closed = closedValues(a);
    const openCond = a.status_field && closed.length && fields.some((x) => x.key === a.status_field)
      ? `COALESCE(${jv(a.status_field)}, '') NOT IN (${closed.map(() => '?').join(',')})` : '';
    const dueF = fields.filter((x) => x.type === 'date' && x.options.due_alert);
    const mc = await mineCondition(a, fields, req.user);
    // un único recorrido de la tabla para todos los contadores (con muchos registros, cada recorrido cuesta)
    const cols = ['COUNT(*) n'], cp = [];
    const and = (...c) => c.filter(Boolean).join(' AND ') || '1';
    if (openCond && a.state_filter !== 0) { cols.push(`SUM(${openCond}) open_n`); cp.push(...closed); }
    if (dueF.length) { cols.push(`SUM(${and(openCond, `(${dueF.map((x) => `${jv(x.key)} < CURDATE()`).join(' OR ')})`)}) overdue`); if (openCond) cp.push(...closed); }
    if (mc) { cols.push(`SUM(${and(openCond, mc.sql)}) mine`); if (openCond) cp.push(...closed); cp.push(...mc.params); }
    const row = await get(`SELECT ${cols.join(', ')} ${base}`, ...cp, ...bp);
    const n = Number(row.n);
    const stats = {};
    if ('open_n' in row) stats.open = Number(row.open_n || 0);
    if ('overdue' in row) stats.overdue = Number(row.overdue || 0);
    if ('mine' in row) stats.mine = Number(row.mine || 0);
    delete a.form_layout; // no hace falta en el menú
    out.push({ ...a, count: n, stats, perms: summary(g) });
  }
  if (menuCache.size > 5000) menuCache.clear();
  menuCache.set(ck, { v: v0, t: Date.now(), out });
  res.json(out);
}));

// informes guardados de la app (los define el super admin)
// ---------- traspasos: consulta común ----------
const transferSelect = `SELECT t.*, a.\`key\` app_key, a.name app_name, a.icon app_icon, a.title_field, r.number, r.data rec_data, r.center_id rec_center,
    co.name from_name, co.code from_code, cd.name to_name, cd.code to_code, ur.name requested_by_name, us.name resolved_by_name
  FROM record_transfers t JOIN apps a ON a.id = t.app_id JOIN records r ON r.id = t.record_id
  LEFT JOIN centers co ON co.id = t.from_center LEFT JOIN centers cd ON cd.id = t.to_center
  LEFT JOIN users ur ON ur.id = t.requested_by LEFT JOIN users us ON us.id = t.resolved_by`;
const transferOut = (t) => {
  let title = '';
  try { title = String(JSON.parse(t.rec_data)[t.title_field] ?? ''); } catch { /* sin datos */ }
  const { rec_data, title_field, ...rest } = t;
  return { ...rest, title };
};
/**
 * Traspasos pendientes del usuario en todas las apps: «incoming» = puedo aceptarlos (soy del centro de destino),
 * «outgoing» = los ha pedido mi centro y esperan respuesta. Para el menú principal y el inicio.
 */
// ---------- búsqueda global: en todas las apps y empresas del usuario, con sus permisos ----------
router.get('/_search', wrap(async (req, res) => {
  const qs = String(req.query.q || '').trim();
  if (qs.length < 2) return res.json({ results: [] });
  const terms = qs.split(/\s+/).slice(0, 5);
  const per = Math.min(Math.max(Number(req.query.per) || 6, 1), 20);
  const apps = (await all('SELECT * FROM apps WHERE active = 1 AND parent_app_id IS NULL ORDER BY sort, name'));
  const out = [];
  const sharedDone = new Set(); // una app común se busca una sola vez (sus fichas salen en todas las empresas)
  for (const co of req.companies || []) {
    for (const a of apps) {
      if (isShared(a) && sharedDone.has(a.id)) continue;
      const g = co.id === req.companyId && req.grants && req.appDef && req.appDef.id === a.id ? req.grants : await grantsFor(req.user, co.id, a.id);
      if (!g.view.length) continue;
      const fields = await appFields(a.id);
      const f = sqlFilter(g, 'view', req.user);
      const text = fields.filter((x) => !['password', 'signature', 'image', 'user'].includes(x.type)).map((x) => (x.type === 'multiselect' ? `JSON_EXTRACT(r.data, '$.${x.key}')` : jv(x.key)));
      if (isShared(a)) sharedDone.add(a.id);
      const where = ['r.app_id = ?', coEq(a, 'r'), 'r.deleted_at IS NULL', isShared(a) ? sqlFilter(flatGrants(g), 'view', req.user).sql : f.sql];
      const params = [a.id, co.id, ...(isShared(a) ? sqlFilter(flatGrants(g), 'view', req.user).params : f.params)];
      for (const t of terms) {
        where.push(`(r.search_text LIKE ? OR (r.search_text IS NULL AND CONCAT_WS(' ', ${text.length ? text.join(', ') : "''"}) LIKE ?) OR CAST(r.number AS CHAR) = ? OR c.code LIKE ? OR c.name LIKE ?)`);
        params.push(`%${t}%`, `%${t}%`, t, `%${t}%`, `%${t}%`);
      }
      const rows = await all(`SELECT r.id, r.number, r.data, r.updated_at, c.name center_name, c.code center_code FROM records r LEFT JOIN centers c ON c.id = r.center_id
        WHERE ${where.join(' AND ')} ORDER BY r.updated_at DESC LIMIT ${per + 1}`, ...params);
      if (!rows.length) continue;
      const shown = fields.filter((x) => !['password', 'signature', 'image', 'file', 'qr', 'textarea'].includes(x.type) && x.key !== a.title_field).slice(0, 3);
      out.push({ app: { key: a.key, name: a.name, icon: a.icon, color: a.color }, company: { id: co.id, name: co.name }, more: rows.length > per,
        rows: rows.slice(0, per).map((r) => {
          let d = {}; try { d = JSON.parse(r.data || '{}'); } catch { d = {}; }
          return { id: r.id, number: r.number, title: String(d[a.title_field] ?? ''), status: a.status_field ? String(d[a.status_field] ?? '') : '',
            center: r.center_code || r.center_name || '', updated_at: r.updated_at,
            detail: shown.map((x) => {
              const v = d[x.key];
              if (v == null || v === '' || typeof v === 'object') return '';
              const m = ['date', 'datetime'].includes(x.type) && /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
              if (m) return `${m[3]}/${m[2]}/${m[1]}`; // 2026-12-10 → 10/12/2026
              return ['miles', 'importe', 'phone', 'docid', 'iban'].includes(x.type) ? String(toText(x, v)) : String(v);
            }).filter(Boolean).join(' · ').slice(0, 160) };
        }) });
    }
  }
  res.json({ results: out, multi: (req.companies || []).length > 1 });
}));

router.get('/_transfers/pending', wrap(async (req, res) => {
  const out = { incoming: [], outgoing: [] };
  if (!req.companyId) return res.json(out);
  const apps = await all('SELECT * FROM apps WHERE active = 1 AND transfers = 1 AND parent_app_id IS NULL');
  for (const a of apps) {
    const g = await grantsFor(req.user, req.companyId, a.id);
    if (!g.view.length) continue;
    const list = (await all(`${transferSelect} WHERE t.app_id = ? AND t.company_id = ? AND t.status = 'pending' ORDER BY t.id`, a.id, req.companyId)).map(transferOut);
    for (const t of list) {
      if (can(g, 'edit', req.user, { center_id: t.to_center })) out.incoming.push(t);
      else if (t.requested_by === req.user.id || can(g, 'edit', req.user, { center_id: t.from_center })) out.outgoing.push(t);
    }
  }
  res.json(out);
}));

/**
 * Próximos vencimientos (los de las reglas de aviso por fecha: ITV, seguro…) que el usuario puede ver, entre `from` y `to`.
 * Para el calendario de Avisos y el panel de inicio.
 */
router.get('/_due', wrap(async (req, res) => {
  const notify = require('../notify');
  if (!req.companyId) return res.json({ items: [] });
  const D = /^\d{4}-\d{2}-\d{2}$/;
  const today = notify.ymd();
  const from = D.test(req.query.from || '') ? req.query.from : today;
  const to = D.test(req.query.to || '') ? req.query.to : notify.ymd(new Date(), 60);
  const items = [];
  for (const rule of await notify.dateRules()) {
    const g = await grantsFor(req.user, req.companyId, permAppId({ id: rule.app_id, parent_app_id: rule.parent_app_id, own_perms: rule.own_perms }));
    if (!g.view.length) continue;
    const f = sqlFilter(g, 'view', req.user, 'r');
    for (const r of await notify.dueRecords(rule, from, to, `r.company_id = ? AND ${f.sql}`, [req.companyId, ...f.params])) {
      items.push({ date: r.due, rule: rule.name, rule_id: rule.id, rec_id: r.id, date_field: rule.date_field, can_done: can(g, 'edit', req.user, r), app_key: rule.app_key, app_name: rule.app_name, app_icon: (r.parent_app && r.parent_app.icon) || rule.app_icon,
        title: r.parent_title ? `${r.parent_title} · ${r.title}` : r.title, center: r.center_name || '', link_app: r.link_app, link_record: r.link_record,
        // para agrupar por registro padre (vehículo) y explicar qué vence
        main_title: r.parent_title || r.title, item_title: r.parent_title ? r.title : '', sub_app: r.parent_app ? rule.app_name : '', field_label: r.field_label,
        days: notify.daysBetween(today, r.due) });
    }
  }
  items.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  res.json({ from, to, items });
}));

/** Marca un vencimiento como hecho (deja de salir y de avisar). Hace falta poder modificar el registro. */
async function dueTarget(req) {
  const b = req.body || {};
  const rule = (await require('../notify').dateRules()).find((x) => x.id === Number(b.rule_id));
  if (!rule) throw httpError(404, 'Aviso no encontrado');
  const rec = await get('SELECT * FROM records WHERE id = ? AND app_id = ? AND company_id = ?', Number(b.record_id), rule.app_id, req.companyId);
  if (!rec) throw httpError(404, 'Registro no encontrado');
  const g = await grantsFor(req.user, req.companyId, permAppId({ id: rule.app_id, parent_app_id: rule.parent_app_id, own_perms: rule.own_perms }));
  if (!can(g, 'edit', req.user, rec)) throw httpError(403, 'Sin permiso para modificar ese registro');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.due || ''))) throw httpError(400, 'Fecha no válida');
  const d = JSON.parse(rec.data || '{}');
  return { rule, rec, due: b.due, title: String(d[rule.title_field] || `Nº ${rec.number}`) };
}
router.post('/_due/done', wrap(async (req, res) => {
  const { rule, rec, due, title } = await dueTarget(req);
  const note = String((req.body || {}).note || '').trim().slice(0, 300);
  await run('INSERT INTO due_done (rule_id, record_id, due, done_by, note) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE done_by = VALUES(done_by), done_at = UTC_TIMESTAMP(), note = VALUES(note)',
    rule.id, rec.id, due, req.user.id, note || null);
  // sus avisos de la campana quedan leídos para todos
  await run("UPDATE notifications SET read_at = UTC_TIMESTAMP() WHERE record_id = ? AND kind = 'date' AND read_at IS NULL", rec.id);
  await audit(req, { entity: 'record', entityId: rec.id, action: 'update', appId: rule.app_id, companyId: req.companyId,
    summary: `Vencimiento hecho: ${rule.name} (${due.split('-').reverse().join('/')}) de ${title}${note ? ` · ${note}` : ''}` });
  res.json({ ok: true });
}));
router.post('/_due/undo', wrap(async (req, res) => {
  const { rule, rec, due, title } = await dueTarget(req);
  await run('DELETE FROM due_done WHERE rule_id = ? AND record_id = ? AND due = ?', rule.id, rec.id, due);
  await audit(req, { entity: 'record', entityId: rec.id, action: 'update', appId: rule.app_id, companyId: req.companyId,
    summary: `Vencimiento vuelto a pendiente: ${rule.name} (${due.split('-').reverse().join('/')}) de ${title}` });
  res.json({ ok: true });
}));
/** Hechos recientes (para poder deshacerlos). */
router.get('/_due/done', wrap(async (req, res) => {
  const out = [];
  if (!req.companyId) return res.json({ items: out });
  const rows = await all(`SELECT x.*, u.name done_by_name, r.number, r.data, r.parent_id, r.center_id, r.created_by, r.app_id FROM due_done x
    JOIN records r ON r.id = x.record_id AND r.company_id = ? LEFT JOIN users u ON u.id = x.done_by
    WHERE x.done_at > UTC_TIMESTAMP() - INTERVAL 30 DAY ORDER BY x.done_at DESC LIMIT 100`, req.companyId);
  const rules = Object.fromEntries((await require('../notify').dateRules()).map((x) => [x.id, x]));
  for (const x of rows) {
    const rule = rules[x.rule_id]; if (!rule) continue;
    const g = await grantsFor(req.user, req.companyId, permAppId({ id: rule.app_id, parent_app_id: rule.parent_app_id, own_perms: rule.own_perms }));
    if (!can(g, 'view', req.user, x)) continue;
    let title = String(JSON.parse(x.data || '{}')[rule.title_field] || `Nº ${x.number}`);
    if (rule.parent_app_id && x.parent_id) {
      const p = await get('SELECT r.number, r.data, a.title_field FROM records r JOIN apps a ON a.id = r.app_id WHERE r.id = ?', x.parent_id);
      if (p) title = `${JSON.parse(p.data || '{}')[p.title_field] || `Nº ${p.number}`} · ${title}`;
    }
    out.push({ rule_id: x.rule_id, rule: rule.name, record_id: x.record_id, due: x.due, title, done_at: x.done_at, done_by: x.done_by_name, note: x.note, can_undo: can(g, 'edit', req.user, x) });
  }
  res.json({ items: out });
}));

// ---------- inicio configurable: paneles de cada usuario (totales, recuentos, vencimientos…) ----------
const HOME_TYPES = ['avisos', 'apps', 'system', 'voice', 'kpi', 'list', 'due', 'note', 'tpv'];
const NUMERIC = ['number', 'decimal', 'miles', 'importe'];
const GROUPABLE = ['select', 'lookup', 'user', 'center', 'group', 'checkbox', 'text'];
/** Limpia la configuración de un panel (solo claves y valores conocidos). */
function cleanWidget(w) {
  if (!w || !HOME_TYPES.includes(w.type)) return null;
  const s = (v, n = 100) => String(v ?? '').slice(0, n);
  const o = { id: /^[A-Za-z0-9_-]{1,20}$/.test(String(w.id || '')) ? String(w.id) : Math.random().toString(36).slice(2, 10), type: w.type, size: ['sm', 'md', 'lg'].includes(w.size) ? w.size : (w.type === 'kpi' ? 'sm' : 'lg') };
  if (w.title) o.title = s(w.title, 80);
  if (w.type === 'kpi') {
    Object.assign(o, { app: s(w.app, 60), metric: ['count', 'sum', 'avg', 'min', 'max'].includes(w.metric) ? w.metric : 'count', field: s(w.field, 50),
      period: s(w.period, 12), date_field: s(w.date_field, 50), only_open: !!w.only_open, group_by: s(w.group_by, 50),
      filter_field: s(w.filter_field, 50), filter_value: s(w.filter_value, 200), chart: ['donut', 'columns'].includes(w.chart) ? w.chart : 'bars', unit: s(w.unit, 10), color: /^#[0-9a-f]{6}$/i.test(w.color || '') ? w.color : '',
      conds: cleanConds(w.conds) });
  }
  if (w.type === 'list') { // lista de registros: «Personas en la Casa Norte», «Pre-ingresos pendientes»…
    Object.assign(o, { app: s(w.app, 60), conds: cleanConds(w.conds), only_open: !!w.only_open,
      columns: (Array.isArray(w.columns) ? w.columns : []).map((k) => s(k, 50)).filter((k) => /^[a-z_][a-z0-9_]*$/.test(k)).slice(0, 6),
      limit: Math.min(Math.max(Number(w.limit) || 10, 3), 50), sort: s(w.sort, 50), dir: w.dir === 'asc' ? 'asc' : 'desc' });
  }
  if (w.type === 'due') o.days = Math.min(Math.max(Number(w.days) || 30, 1), 365);
  if (w.type === 'tpv') Object.assign(o, require('../tpv').cleanHome(w));
  if (w.type === 'note') o.text = s(w.text, 2000);
  return o;
}
router.get('/_home', wrap(async (req, res) => {
  const r = req.companyId ? await get('SELECT config FROM user_home WHERE user_id = ? AND company_id = ?', req.user.id, req.companyId) : null;
  res.json(r ? JSON.parse(r.config) : { widgets: null }); // null = el inicio por defecto
}));
router.put('/_home', wrap(async (req, res) => {
  if (!req.companyId) throw httpError(400, 'Sin empresa');
  if (req.body && req.body.reset) { await run('DELETE FROM user_home WHERE user_id = ? AND company_id = ?', req.user.id, req.companyId); return res.json({ widgets: null }); }
  const widgets = (Array.isArray(req.body && req.body.widgets) ? req.body.widgets : []).slice(0, 40).map(cleanWidget).filter(Boolean);
  const sections = !(req.body && req.body.sections === false); // títulos por programa encima de sus paneles
  // paneles nuevos que ya se han añadido una vez a este inicio (para no volver a ponerlos si se quitan)
  const added = [...new Set((Array.isArray(req.body && req.body.added) ? req.body.added : []).map((x) => String(x)).filter((x) => /^[a-z_]{1,30}$/.test(x)))].slice(0, 20);
  const config = JSON.stringify({ widgets, sections, added });
  await run('INSERT INTO user_home (user_id, company_id, config) VALUES (?,?,?) ON DUPLICATE KEY UPDATE config = VALUES(config)', req.user.id, req.companyId, config);
  res.json({ widgets, sections, added });
}));
/** Aplicaciones (también subapartados) que el usuario puede ver, con los campos que sirven para los paneles. */
router.get('/_home/sources', wrap(async (req, res) => {
  const out = [];
  for (const a of await all('SELECT id, `key`, name, icon, parent_app_id, own_perms, status_field, closed_values, open_label, home_widgets FROM apps WHERE active = 1 ORDER BY sort, name')) {
    const g = await grantsFor(req.user, req.companyId, permAppId(a));
    if (!g.view.length) continue;
    const parent = a.parent_app_id ? await get('SELECT name FROM apps WHERE id = ?', a.parent_app_id) : null;
    const fields = (await appFields(a.id)).filter((f) => [...NUMERIC, 'date', 'datetime', ...GROUPABLE].includes(f.type))
      .map((f) => ({ key: f.key, label: f.label, type: f.type, choices: f.options.choices || null }));
    let home = [];
    try { home = (JSON.parse(a.home_widgets || '[]') || []).map(cleanWidget).filter(Boolean); } catch { /* nada */ }
    if (a.key === 'tpv' && !home.length) home = require('../tpv').HOME_DEFAULT.map(cleanWidget); // ventas de hoy por caja, estado de las cajas…
    out.push({ key: a.key, name: parent ? `${parent.name} › ${a.name}` : a.name, icon: a.icon, has_status: !!a.status_field, open_label: a.open_label || null, fields,
      parent: !!a.parent_app_id, home });
  }
  res.json(out);
}));
/** El super admin guarda unos paneles como inicio por defecto de quien usa una app (su programa). */
router.put('/_home/app-default', wrap(async (req, res) => {
  if (!req.user.is_superadmin) throw httpError(403, 'Solo el super admin');
  const app = await get('SELECT id, name FROM apps WHERE `key` = ? AND parent_app_id IS NULL', String((req.body || {}).app || ''));
  if (!app) throw httpError(404, 'Aplicación no encontrada');
  const widgets = (Array.isArray(req.body.widgets) ? req.body.widgets : []).slice(0, 20).map(cleanWidget).filter(Boolean);
  await run('UPDATE apps SET home_widgets = ? WHERE id = ?', widgets.length ? JSON.stringify(widgets) : null, app.id);
  await audit(req, { entity: 'apps', entityId: app.id, action: 'update', appId: app.id, summary: `Inicio por defecto de ${app.name}: ${widgets.length} panel${widgets.length === 1 ? '' : 'es'}` });
  res.json({ widgets });
}));
const { periodRange, shiftedRange, PERIOD_STEP, PERIOD_PREV_LABEL } = require('../periods');
/** Valor de un panel de totales: recuento, suma, media… de una app, con filtros y desglose opcional. */
router.post('/_home/kpi', wrap(async (req, res) => {
  const w = cleanWidget({ ...(req.body || {}), type: 'kpi' });
  const app = await get('SELECT * FROM apps WHERE `key` = ? AND active = 1', w.app);
  if (!app || !req.companyId) throw httpError(404, 'Aplicación no encontrada');
  const g = await grantsFor(req.user, req.companyId, permAppId(app));
  if (!g.view.length) throw httpError(403, 'Sin acceso a esa aplicación');
  const fields = await appFields(app.id);
  const fk = (k, types) => { const f = fields.find((x) => x.key === k); return f && (!types || types.includes(f.type)) ? f : null; };
  const jv = (k) => `JSON_VALUE(r.data, '$.${k}')`;
  const f = sqlFilter(g, 'view', req.user, 'r');
  const where = ['r.app_id = ?', coEq(app, 'r'), 'r.deleted_at IS NULL', f.sql]; const params = [app.id, req.companyId, ...f.params];
  // condiciones del panel (casa, comunidad, edad, datos de un subapartado…)
  const cw = await condsWhere(req.user, req.companyId, app, fields, w.conds);
  where.push(...cw.where); params.push(...cw.params);
  // periodo sobre una fecha del registro (o la de alta)
  const range = periodRange(w.period);
  const df = w.date_field === '_created_at' || !w.date_field ? null : fk(w.date_field, ['date', 'datetime']);
  const dateCol = df ? `LEFT(${jv(df.key)}, 10)` : 'DATE(r.created_at)';
  if (w.filter_field && fk(w.filter_field)) {
    const ff = fk(w.filter_field);
    if (ff.type === 'checkbox') where.push(['1', 'true', 'si', 'sí'].includes(w.filter_value.toLowerCase()) ? `${jv(ff.key)} = 'true'` : `(${jv(ff.key)} IS NULL OR ${jv(ff.key)} = 'false')`);
    else { where.push(`LOWER(${jv(ff.key)}) = LOWER(?)`); params.push(w.filter_value); }
  }
  if (w.only_open && app.status_field && KEY_RE.test(app.status_field)) {
    const closed = closedValues(app);
    if (closed.length) { where.push(`(${jv(app.status_field)} IS NULL OR ${jv(app.status_field)} NOT IN (${closed.map(() => '?').join(',')}))`); params.push(...closed); }
  }
  let expr = 'COUNT(*)';
  if (w.metric !== 'count') {
    const nf = fk(w.field, NUMERIC);
    if (!nf) throw httpError(400, 'Elige un campo numérico para sumar o promediar');
    expr = `${w.metric.toUpperCase()}(CAST(${jv(nf.key)} AS DECIMAL(18,4)))`;
  }
  const baseSql = where.join(' AND '); const baseParams = params.slice();
  const valueIn = async (rg) => {
    const x = await get(`SELECT ${expr} v, COUNT(*) n FROM records r LEFT JOIN centers c ON c.id = r.center_id WHERE ${baseSql}${rg ? ` AND ${dateCol} BETWEEN ? AND ?` : ''}`, ...baseParams, ...(rg || []));
    return { v: x.v === null ? 0 : Number(x.v), n: Number(x.n) };
  };
  if (range) { where.push(`${dateCol} BETWEEN ? AND ?`); params.push(...range); }
  const whereSql = where.join(' AND ');
  const tot = await valueIn(range);
  const out = { value: tot.v, count: tot.n, range, groups: [] };
  // comparación con el periodo anterior y evolución de los últimos 6 periodos (para la minigráfica)
  if (range && PERIOD_STEP[w.period]) {
    const series = [];
    for (let k = 5; k >= 0; k--) { const rg = shiftedRange(w.period, k); series.push({ from: rg[0], to: rg[1], value: k === 0 ? tot.v : (await valueIn(rg)).v }); }
    out.series = series;
    out.prev = series[4].value;
    out.prev_label = PERIOD_PREV_LABEL[w.period];
  }
  // desglose por centro o por un campo (los 10 mayores)
  const gb = w.group_by === '_center' || (w.group_by === '_region' && regionExpr(fields)) ? w.group_by : fk(w.group_by, GROUPABLE) ? w.group_by : '';
  if (gb) {
    const col = gb === '_center' ? 'r.center_id' : gb === '_region' ? regionExpr(fields) : jv(gb);
    const rows = await all(`SELECT ${col} k, ${expr} v FROM records r LEFT JOIN centers c ON c.id = r.center_id WHERE ${whereSql} GROUP BY ${col} ORDER BY v DESC LIMIT ${w.size === 'lg' ? 30 : 10}`, ...params);
    const gf = gb === '_center' ? { type: 'center' } : gb === '_region' ? { type: 'text' } : fk(gb);
    const users = Object.fromEntries((await activeUsers()).map((u) => [u.id, u]));
    const centers = Object.fromEntries((await all('SELECT id, name FROM centers WHERE company_id = ?', req.companyId)).map((c) => [c.id, c]));
    const groups = gf.type === 'group' ? await groupsMap(req.companyId) : {};
    // vacío: «Sin casa», «Sin comunidad (falta la casa)»… mejor que «(sin valor)»
    const none = gb === '_region' ? 'Sin comunidad (falta la casa)' : gf.label ? 'Sin ' + gf.label.toLocaleLowerCase('es') : '(sin valor)';
    out.groups = rows.map((x) => ({ label: x.k === null || x.k === '' ? none : String(toText(gf, gf.type === 'checkbox' ? x.k === 'true' : x.k, users, groups, centers)), value: x.v === null ? 0 : Number(x.v) }));
  }
  res.json(out);
}));

// plantillas de impresión de la app (las diseña el super admin en Apps y campos)
/** Búsqueda en una lista maestra de un campo de esta app (municipios, vademécum…), mientras se escribe. */
router.get('/:appKey/lookup/:field', wrap(async (req, res) => {
  const f = req.fields.find((x) => x.key === req.params.field && x.type === 'lookup' && x.options.list);
  if (!f) throw httpError(404, 'Campo no encontrado');
  const { searchValues, hasParent } = require('../catalog');
  const parent = f.options.depends_on || hasParent(f.options.list) ? String(req.query.parent ?? '') : null;
  const rows = await searchValues(f.options.list, req.query.q, parent, 40);
  res.json(rows.map((r) => r.value));
}));
router.get('/:appKey/templates', wrap(async (req, res) => {
  const rows = await all('SELECT id, name, config, is_default FROM app_templates WHERE app_id = ? AND deleted_at IS NULL ORDER BY is_default DESC, name', req.appDef.id);
  res.json(rows.map((r) => ({ id: r.id, name: r.name, is_default: !!r.is_default, config: JSON.parse(r.config) })));
}));

router.get('/:appKey/reports', wrap(async (req, res) => {
  const rows = await all('SELECT id, name, config FROM app_reports WHERE app_id = ? AND deleted_at IS NULL ORDER BY sort, name', req.appDef.id);
  res.json(rows.map((r) => ({ ...r, config: JSON.parse(r.config) })));
}));

router.get('/:appKey', wrap(async (req, res) => {
  const layouts = {};
  for (const l of await all('SELECT kind, config FROM user_layouts WHERE user_id = ? AND app_id = ?', req.user.id, req.appDef.id)) {
    layouts[l.kind] = JSON.parse(l.config);
  }
  // común a todas las empresas (o subapartado de una): sin centros
  const sharedApp = isShared(req.appDef) || isShared(req.parentApp);
  const centers = (sharedApp ? [] : await visibleCenters(req)).map((c) => ({
    ...c, can_create: can(req.grants, 'create', req.user, { center_id: c.id }),
    // permiso solo en algunas casas de ese centro: el formulario solo ofrece esas (null = todas)
    houses: { create: housesFor(req.grants, 'create', c.id), edit: housesFor(req.grants, 'edit', c.id) },
  }));
  res.json({
    app: req.appDef, fields: req.fields, perms: summary(req.grants), shared: sharedApp,
    // lector de documentos con la cámara: solo si el servicio está instalado y el rol lo permite
    ocr: !!(summary(req.grants).scan && require('../ocr').available()),
    // subapartados (Revisiones, Siniestros… dentro de Vehículos) y app padre
    // (los que tienen permisos propios, solo si el usuario puede verlos: p. ej. Curso clínico solo para el personal sanitario)
    children: await (async () => {
      const out = [];
      for (const c of await all('SELECT id, `key`, name, icon, color, title_field, own_perms, audit_reads, description, episodes FROM apps WHERE parent_app_id = ? AND active = 1 ORDER BY sort, name', req.appDef.id)) {
        if (c.own_perms && !(await grantsFor(req.user, req.companyId, c.id)).view.length) continue;
        let ep = null; try { ep = c.episodes ? JSON.parse(c.episodes) : null; } catch { ep = null; }
        out.push({ ...c, episodes: ep });
      }
      return out;
    })(),
    company_centers: await companyCenters(req.companyId),
    // comunidades autónomas de las casas de la empresa (para filtrar y agrupar), si la app tiene campo «Casa»
    regions: regionExpr(req.fields) ? (await all(`SELECT DISTINCT h.region FROM houses h JOIN centers c ON c.id = h.center_id
      WHERE c.company_id = ? AND h.deleted_at IS NULL AND h.region IS NOT NULL AND h.region <> '' ORDER BY h.region`, req.companyId)).map((x) => x.region) : [],
    lookups: await (async () => {
      // las listas largas (municipios, vademécum) no se mandan: se buscan al escribir
      const { LISTS } = require('../catalog');
      const lists = [...new Set(req.fields.filter((f) => f.type === 'lookup' && f.options.list && !(LISTS[f.options.list] || {}).large).map((f) => f.options.list))];
      if (!lists.length) return {};
      const rows = await all(`SELECT list_key, value, parent FROM catalog WHERE active = 1 AND list_key IN (${lists.map(() => '?').join(',')}) ORDER BY value`, ...lists);
      // casas: solo las de los centros de esta empresa
      const cIds = new Set((await companyCenters(req.companyId)).map((c) => String(c.id)));
      return Object.fromEntries(lists.map((l) => [l, rows.filter((x) => x.list_key === l && ((LISTS[l] || {}).parent_kind !== 'center' || cIds.has(String(x.parent))))
        .map((x) => ({ value: x.value, parent: x.parent }))]));
    })(),
    // logos de las listas maestras con logo (marcas de vehículo, de aceite): valor en minúsculas → id?v=versión
    lookup_logos: await (async () => {
      const { LISTS } = require('../catalog');
      const lists = [...new Set(req.fields.filter((f) => f.type === 'lookup' && (LISTS[f.options.list] || {}).logos).map((f) => f.options.list))];
      const { logoMap } = require('../catalog-update');
      return Object.fromEntries(await Promise.all(lists.map(async (l) => [l, await logoMap(l)])));
    })(),
    // «Registro de otra aplicación»: app enlazada de cada campo (y si el usuario puede ver registros suyos)
    link_apps: await (async () => {
      const out = {};
      for (const f of req.fields.filter((x) => x.type === 'link' && x.options.app)) {
        const t = await get('SELECT id, `key`, name, icon, title_field, parent_app_id, own_perms FROM apps WHERE `key` = ? AND active = 1', f.options.app);
        if (!t) continue;
        const g = await grantsFor(req.user, req.companyId, permAppId(t));
        // campos de documento (DNI / NIE / pasaporte) y los que se muestran, para enseñarlos en las sugerencias al buscar
        const tf = await appFields(t.id);
        const docs = tf.filter((x) => x.type === 'docid').map((x) => x.key);
        const extra = (f.options.show || []).filter((k) => !docs.includes(k) && tf.some((x) => x.key === k && !['password', 'signature', 'image', 'file'].includes(x.type))).slice(0, 2);
        out[f.key] = { key: t.key, name: t.name, icon: t.icon, title_field: t.title_field, can_view: g.view.length > 0, doc_fields: docs, extra_fields: extra };
      }
      return out;
    })(),
    siblings: req.parentApp ? await (async () => {
      const out = [];
      for (const c of await all('SELECT id, `key`, name, icon, own_perms, (episodes IS NOT NULL AND episodes <> \'\') episodes FROM apps WHERE parent_app_id = ? AND active = 1 ORDER BY sort, name', req.parentApp.id)) {
        if (c.id !== req.appDef.id && (await grantsFor(req.user, req.companyId, permAppId(c))).view.length === 0) continue;
        out.push(c);
      }
      return out;
    })() : [],
    parent_app: req.parentApp ? { id: req.parentApp.id, key: req.parentApp.key, name: req.parentApp.name, icon: req.parentApp.icon, title_field: req.parentApp.title_field } : null,
    can_create_without_center: can(req.grants, 'create', req.user, { center_id: null }),
    can_view_without_center: can(req.grants, 'view', req.user, { center_id: null }),
    centers, users: await companyUsers(req), layouts, closed_values: closedValues(req.appDef),
    // grupos de trabajo de las sedes visibles (para asignar trabajos); «mine» = soy miembro
    groups: await (async () => {
      const mine = new Set(await myGroupIds(req.user.id));
      const vis = new Set(centers.map((c) => c.id));
      return (await companyGroups(req.companyId)).filter((g) => vis.has(g.center_id)).map((g) => ({ ...g, mine: mine.has(g.id) }));
    })(),
    // nombres de todos los usuarios de la empresa (también desactivados) para mostrar registros antiguos
    user_names: Object.fromEntries((await all(`SELECT DISTINCT u.id, u.name FROM users u LEFT JOIN user_assignments a ON a.user_id = u.id AND a.company_id = ?
      WHERE a.user_id IS NOT NULL OR u.is_superadmin = 1`, req.companyId)).map((u) => [u.id, u.name])),
  });
}));

router.put('/:appKey/layout/:kind', wrap(async (req, res) => {
  const kind = req.params.kind;
  if (!['list', 'form'].includes(kind)) throw httpError(400, 'Tipo de diseño no válido');
  if (req.body && req.body.reset) {
    await run('DELETE FROM user_layouts WHERE user_id = ? AND app_id = ? AND kind = ?', req.user.id, req.appDef.id, kind);
  } else {
    const cfg = JSON.stringify(req.body || {});
    if (cfg.length > 200000) throw httpError(400, 'Diseño demasiado grande');
    await run(`INSERT INTO user_layouts (user_id, app_id, kind, config) VALUES (?,?,?,?)
         ON DUPLICATE KEY UPDATE config = VALUES(config)`,
      req.user.id, req.appDef.id, kind, cfg);
  }
  res.json({ ok: true });
}));

// ---------- listado ----------
/**
 * Empresas del listado: la activa o, con ?companies=all, todas las del usuario en las que puede ver la app (cada una
 * con sus permisos, y si se pide, solo las que tienen otro permiso, p. ej. exportar). Deja req.grantsByCompany.
 */
async function scopeCompanies(req, q, needPerm = null) {
  if (q.companies !== 'all' || !req.companies || req.companies.length < 2 || isShared(req.appDef)) {
    return needPerm && !req.grants[needPerm].length ? [] : [{ id: req.companyId, grants: req.grants }];
  }
  const appId = permAppId(req.appDef);
  const out = [];
  for (const c of req.companies) {
    const g = c.id === req.companyId ? req.grants : await grantsFor(req.user, c.id, appId);
    if (!g.view.length || (needPerm && !g[needPerm].length)) continue;
    out.push({ id: c.id, grants: g });
  }
  req.grantsByCompany = Object.fromEntries(out.map((x) => [x.id, x.grants]));
  req.scopeCompanies = out.map((x) => x.id);
  return out;
}

/**
 * Condición SQL de un filtro sobre un campo. Operadores: eq (es / contiene, según el tipo), not (no es), in (uno de,
 * separados por «|»), empty (1 = vacío, 0 = con valor), from / to (fechas), agemin / agemax (edad en años cumplidos
 * a partir de una fecha), min / max (números) y has / hasnot (listas de varias opciones).
 */
function fieldCond(f, op, v, alias) {
  v = String(v ?? '');
  if (v === '') return null;
  const x = jv(f.key, alias);
  const isDate = ['date', 'datetime'].includes(f.type);
  const exact = ['select', 'user', 'group', 'center', 'lookup'].includes(f.type);
  if (op === 'empty') {
    const e = f.type === 'multiselect' ? `COALESCE(JSON_LENGTH(${alias}.data, '$.${f.key}'), 0) = 0` : `COALESCE(${x}, '') = ''`;
    return { sql: v === '1' ? e : `NOT (${e})`, params: [] };
  }
  if (isDate && (op === 'from' || op === 'to')) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw httpError(400, 'Fecha de filtro no válida');
    return { sql: `LEFT(${x}, 10) ${op === 'from' ? '>=' : '<='} ?`, params: [v] };
  }
  if (isDate && (op === 'agemin' || op === 'agemax')) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 150) throw httpError(400, 'Edad de filtro no válida');
    return { sql: `(COALESCE(${x}, '') <> '' AND TIMESTAMPDIFF(YEAR, LEFT(${x}, 10), CURDATE()) ${op === 'agemin' ? '>=' : '<='} ?)`, params: [n] };
  }
  const numOf = (t) => (['miles', 'importe'].includes(f.type) ? require('../validators').parseNum(t) : Number(t.replace(',', '.'))); // «12.500» = doce mil quinientos
  if (op === 'min' || op === 'max') {
    const n = numOf(v);
    if (!Number.isFinite(n)) throw httpError(400, 'Número de filtro no válido');
    return { sql: `(COALESCE(${x}, '') <> '' AND CAST(${x} AS DECIMAL(20,6)) ${op === 'min' ? '>=' : '<='} ?)`, params: [n] };
  }
  if (f.type === 'multiselect') {
    const vals = op === 'in' ? v.split('|').filter(Boolean) : [v];
    const one = `JSON_CONTAINS(COALESCE(JSON_EXTRACT(${alias}.data, '$.${f.key}'), JSON_ARRAY()), JSON_QUOTE(?))`;
    const sql = `(${vals.map(() => one).join(' OR ')})`;
    return { sql: op === 'not' || op === 'hasnot' ? `NOT ${sql}` : sql, params: vals };
  }
  if (f.type === 'checkbox') return { sql: `${x} = ?`, params: [v === '1' || v === 'true' ? 'true' : 'false'] };
  if (['number', 'decimal', 'miles', 'importe'].includes(f.type) && op === 'eq') return { sql: `CAST(${x} AS DECIMAL(20,6)) = ?`, params: [numOf(v)] };
  if (op === 'in') {
    const vals = v.split('|').filter(Boolean).slice(0, 100);
    if (!vals.length) return null;
    return { sql: `COALESCE(${x}, '') IN (${vals.map(() => '?').join(',')})`, params: vals };
  }
  if (op === 'not') return exact ? { sql: `COALESCE(${x}, '') <> ?`, params: [v] } : { sql: `COALESCE(${x}, '') NOT LIKE ?`, params: [`%${v}%`] };
  return exact ? { sql: `${x} = ?`, params: [v] } : { sql: `${x} LIKE ?`, params: [`%${v}%`] };
}

/** EXISTS sobre los registros de un subapartado que cumplen las condiciones (solo si el usuario puede verlo). */
async function childExists(user, companyId, parentApp, ck, conds) {
  const ca = await get('SELECT * FROM apps WHERE `key` = ? AND parent_app_id = ? AND active = 1', ck, parentApp.id);
  if (!ca) throw httpError(400, 'Subapartado no válido en el filtro');
  const g = await grantsFor(user, companyId, permAppId(ca));
  if (!g.view.length) throw httpError(403, `No tienes acceso a ${ca.name}: no puedes filtrar por sus datos`);
  const cf = await appFields(ca.id);
  const fv = sqlFilter(g, 'view', user, 'ch');
  const sub = ['ch.parent_id = r.id', 'ch.app_id = ?', 'ch.deleted_at IS NULL', fv.sql];
  const sp = [ca.id, ...fv.params];
  for (const [fk, op, v] of conds) {
    const f = cf.find((x) => x.key === fk);
    if (!f || f.type === 'password') throw httpError(400, 'Campo de filtro no válido');
    const c = fieldCond(f, op, v, 'ch');
    if (c) { sub.push(c.sql); sp.push(...c.params); }
  }
  return { sql: `EXISTS (SELECT 1 FROM records ch WHERE ${sub.join(' AND ')})`, params: sp };
}
/**
 * Comunidad autónoma de un registro: la de su casa (Administración → Casas). Solo en apps con campo «Casa».
 * La casa se busca por su nombre en el centro del registro (o en el centro elegido en el propio registro).
 */
function regionExpr(fields, alias = 'r') {
  const f = fields.find((x) => x.type === 'lookup' && x.options && x.options.list === 'casa');
  if (!f) return null;
  const dep = f.options.depends_on;
  const parent = !dep || dep === '_center' ? `${alias}.center_id` : `CAST(${jv(dep, alias)} AS UNSIGNED)`;
  return `(SELECT hh.region FROM houses hh WHERE hh.deleted_at IS NULL AND hh.center_id = ${parent} AND hh.name = ${jv(f.key, alias)} LIMIT 1)`;
}
/** Operador de pantalla → operador del filtro (y su valor): «contiene», «incluye», «tiene valor»… */
const UI_OP = { like: 'eq', has: 'eq', notlike: 'not' };
/**
 * Condiciones guardadas ({ t, op, v }: campo, hija.campo o _region, la comunidad de la casa) → SQL sobre «r».
 * Las usan los paneles del inicio; los listados reciben lo mismo en la URL.
 */
async function condsWhere(user, companyId, app, fields, conds) {
  const where = [], params = [];
  const childConds = new Map();
  for (const x of conds || []) {
    let op = UI_OP[x.op] || x.op, v = String(x.v ?? '');
    if (x.op === 'empty') v = '1'; else if (x.op === 'filled') { op = 'empty'; v = '0'; }
    if (x.t === '_region') { if (v) { const re = regionExpr(fields); where.push(re ? `${re} = ?` : '0'); if (re) params.push(v); } continue; }
    const m = String(x.t).match(/^(?:([a-z][a-z0-9_]*)\.)?([a-z][a-z0-9_]*)$/);
    if (!m) continue;
    if (m[1]) { if (!childConds.has(m[1])) childConds.set(m[1], []); childConds.get(m[1]).push([m[2], op, v]); continue; }
    const f = fields.find((y) => y.key === m[2]);
    if (!f || f.type === 'password') continue;
    const c = fieldCond(f, op, v, 'r');
    if (c) { where.push(c.sql); params.push(...c.params); }
  }
  for (const [ck, cs] of childConds) { const c = await childExists(user, companyId, app, ck, cs); where.push(c.sql); params.push(...c.params); }
  return { where, params };
}
/** Condiciones válidas para guardar (paneles, informes). */
const COND_OPS = ['eq', 'not', 'in', 'like', 'notlike', 'has', 'hasnot', 'from', 'to', 'agemin', 'agemax', 'min', 'max', 'empty', 'filled'];
const cleanConds = (list) => (Array.isArray(list) ? list : []).slice(0, 12)
  .map((x) => ({ t: String((x && x.t) || '').slice(0, 120), op: String((x && x.op) || ''), v: String((x && x.v) ?? '').slice(0, 2000) }))
  .filter((x) => /^(_region|[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?)$/.test(x.t) && COND_OPS.includes(x.op));

async function listQuery(req, q, needPerm = null) {
  const where = ['r.app_id = ?'];
  const params = [req.appDef.id];
  // empresas y, en cada una, lo que el usuario puede ver (sus centros, solo lo suyo…)
  const trash = q.trash === '1' || q.trash === 'only';
  const vis = [];
  for (const sc of await scopeCompanies(req, q, needPerm)) {
    const g = sc.grants;
    const fv = sqlFilter(g, 'view', req.user);
    if (trash && g.view_trash.length) {
      const ft = sqlFilter(g, 'view_trash', req.user);
      if (q.trash === 'only') { vis.push(`(${coEq(req.appDef, 'r')} AND r.deleted_at IS NOT NULL AND ${ft.sql})`); params.push(sc.id, ...ft.params); }
      else { vis.push(`(${coEq(req.appDef, 'r')} AND ((r.deleted_at IS NULL AND ${fv.sql}) OR (r.deleted_at IS NOT NULL AND ${ft.sql})))`); params.push(sc.id, ...fv.params, ...ft.params); }
    } else {
      vis.push(`(${coEq(req.appDef, 'r')} AND r.deleted_at IS NULL AND ${fv.sql})`); params.push(sc.id, ...fv.params);
    }
  }
  where.push(vis.length ? `(${vis.join(' OR ')})` : '0');
  if (q.center) {
    if (q.center === 'none') where.push('r.center_id IS NULL');
    else {
      // varios centros separados por comas: la misma sede en varias empresas («Todas mis empresas»)
      const ids = [...new Set(String(q.center).split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50);
      where.push(ids.length ? `r.center_id IN (${ids.map(() => '?').join(',')})` : '0'); params.push(...ids);
    }
  }
  if (q.q) {
    // Se busca solo en el texto visible de cada campo: nunca dentro de contraseñas cifradas, firmas o imágenes
    const text = req.fields.filter((f) => !['password', 'signature', 'image', 'user'].includes(f.type))
      .map((f) => (f.type === 'multiselect' ? `JSON_EXTRACT(r.data, '$.${f.key}')` : jv(f.key)));
    const userF = req.fields.filter((f) => f.type === 'user');
    const terms = String(q.q).trim().split(/\s+/).slice(0, 5);
    for (const t of terms) {
      // texto buscable ya preparado; los registros sin él (antiguos o cambiados por otra vía) se buscan como antes
      const ors = [`(r.search_text LIKE ? OR (r.search_text IS NULL AND CONCAT_WS(' ', ${text.length ? text.join(', ') : "''"}) LIKE ?))`, 'c.name LIKE ?', 'c.code LIKE ?', 'CAST(r.number AS CHAR) = ?'];
      params.push(`%${t}%`, `%${t}%`, `%${t}%`, `%${t}%`, t);
      for (const f of userF) { ors.push(`EXISTS (SELECT 1 FROM users su WHERE su.id = ${jv(f.key)} AND su.name LIKE ?)`); params.push(`%${t}%`); }
      where.push(`(${ors.join(' OR ')})`);
    }
  }
  // abiertos / cerrados según el campo de estado de la app
  const closed = closedValues(req.appDef);
  if (req.appDef.status_field && closed.length && ['open', 'closed'].includes(q.state)) {
    const sv = `COALESCE(${jv(req.appDef.status_field)}, '')`;
    where.push(`${sv} ${q.state === 'open' ? 'NOT ' : ''}IN (${closed.map(() => '?').join(',')})`);
    params.push(...closed);
  }
  // vencidos: alguna fecha con aviso de vencimiento ya pasada
  if (q.overdue === '1') {
    const dueF = req.fields.filter((f) => f.type === 'date' && f.options.due_alert);
    where.push(dueF.length ? `(${dueF.map((f) => `${jv(f.key)} < CURDATE()`).join(' OR ')})` : '0');
  }
  // «míos»: el campo responsable soy yo o está asignado a uno de mis grupos de trabajo
  if (q.parent) { where.push('r.parent_id = ?'); params.push(Number(q.parent) || 0); }
  if (q.mine === '1') {
    const mc = await mineCondition(req.appDef, req.fields, req.user);
    if (mc) { where.push(mc.sql); params.push(...mc.params); }
  }
  // rango de fechas (vista calendario): date_field, from, to (AAAA-MM-DD)
  if (q.date_field) {
    const f = req.fields.find((x) => x.key === q.date_field && ['date', 'datetime'].includes(x.type));
    if (!f) throw httpError(400, 'Campo de fecha no válido');
    const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
    where.push(`LEFT(${jv(f.key)}, 10) BETWEEN ? AND ?`);
    params.push(ok(q.from) ? q.from : '0000-01-01', ok(q.to) ? q.to : '9999-12-31');
  }
  // filtros por columna: f_<campo>[__operador]=valor (varios del mismo tipo se suman con Y)
  for (const [k, raw] of Object.entries(q)) {
    if (!k.startsWith('f_')) continue;
    const m = k.slice(2).match(/^([a-z][a-z0-9_]*?)(?:__([a-z]+))?$/);
    if (!m) continue;
    const f = req.fields.find((x) => x.key === m[1]);
    if (!f || f.type === 'password') continue;
    for (const v of [].concat(raw)) {
      const c = fieldCond(f, m[2] || 'eq', v, 'r');
      if (c) { where.push(c.sql); params.push(...c.params); }
    }
  }
  // comunidad autónoma de la casa: region=<nombre>
  if (q.region) { const re = regionExpr(req.fields); where.push(re ? `${re} = ?` : '0'); if (re) params.push(String(q.region)); }
  // filtros por un subapartado: c.<app hija>.<campo>[__operador]=valor → tiene algún registro hijo que cumple
  // (p. ej. «consume cocaína» en el curso clínico). Solo si el usuario puede ver ese subapartado.
  const childConds = new Map();
  for (const [k, raw] of Object.entries(q)) {
    const m = k.match(/^c\.([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*?)(?:__([a-z]+))?$/);
    if (!m) continue;
    if (!childConds.has(m[1])) childConds.set(m[1], []);
    for (const v of [].concat(raw)) childConds.get(m[1]).push([m[2], m[3] || 'eq', v]);
  }
  for (const [ck, conds] of childConds) {
    const c = await childExists(req.user, req.companyId, req.appDef, ck, conds);
    where.push(c.sql); params.push(...c.params);
  }
  let order = 'r.updated_at DESC';
  const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
  if (q.sort) {
    const f = req.fields.find((x) => x.key === q.sort && x.type !== 'password');
    if (['id', 'number', 'created_at', 'updated_at', 'deleted_at'].includes(q.sort)) order = `r.${q.sort} ${dir}`;
    else if (q.sort === 'center') order = `c.code ${dir}, c.name ${dir}`;
    else if (q.sort === 'company') order = `company_name ${dir}`;
    else if (f) {
      order = ['number', 'decimal', 'miles', 'importe'].includes(f.type) ? `CAST(${jv(f.key)} AS DECIMAL(20,6)) ${dir}`
        : f.type === 'ip' ? `LENGTH(INET6_ATON(SUBSTRING_INDEX(${jv(f.key)}, '/', 1))) ${dir}, INET6_ATON(SUBSTRING_INDEX(${jv(f.key)}, '/', 1)) ${dir}`
        : `${jv(f.key)} ${dir}`;
    }
  }
  return { where: where.join(' AND '), params, order };
}

/**
 * Estadísticas de la app con los mismos filtros que el listado: totales, por estado, altas por mes (12 meses),
 * por centro, por responsable y por el dato que se elija (?dim=<campo de lista>).
 */
const STAT_DIM_TYPES = ['select', 'user', 'group', 'center', 'lookup', 'checkbox'];
router.get('/:appKey/stats', wrap(async (req, res) => {
  const { where, params } = await listQuery(req, { ...req.query, trash: '' });
  const from = 'FROM records r LEFT JOIN centers c ON c.id = r.center_id';
  const one = async (extra = '1', p = []) => Number((await get(`SELECT COUNT(*) n ${from} WHERE ${where} AND ${extra}`, ...params, ...p)).n);
  const out = { total: await one() };
  const closed = closedValues(req.appDef);
  const sf = req.appDef.status_field && req.fields.find((f) => f.key === req.appDef.status_field);
  if (sf && closed.length) {
    out.closed = await one(`COALESCE(${jv(sf.key)}, '') IN (${closed.map(() => '?').join(',')})`, closed);
    out.open = out.total - out.closed;
  }
  const dueF = req.fields.filter((f) => f.type === 'date' && f.options.due_alert);
  if (dueF.length) {
    const notClosed = sf && closed.length ? ` AND COALESCE(${jv(sf.key)}, '') NOT IN (${closed.map(() => '?').join(',')})` : '';
    out.overdue = await one(`(${dueF.map((f) => `${jv(f.key)} < CURDATE()`).join(' OR ')})${notClosed}`, notClosed ? closed : []);
  }
  out.last30 = await one('r.created_at >= UTC_TIMESTAMP() - INTERVAL 30 DAY');
  const group = async (expr, limit = 12) => {
    const rows = await all(`SELECT ${expr} k, COUNT(*) n ${from} WHERE ${where} GROUP BY k ORDER BY n DESC LIMIT 500`, ...params);
    const list = rows.map((r) => ({ key: r.k == null || r.k === '' ? '' : String(r.k), n: Number(r.n) }));
    if (list.length <= limit) return list;
    const rest = list.slice(limit - 1).reduce((a, x) => a + x.n, 0);
    return [...list.slice(0, limit - 1), { key: '__otros', n: rest }];
  };
  if (sf) {
    const counts = Object.fromEntries((await group(jv(sf.key), 100)).map((x) => [x.key, x.n]));
    const order = sf.type === 'select' ? (sf.options.choices || []) : [];
    out.by_status = { label: sf.label, closed, items: [...order.filter((c) => counts[c]).map((c) => ({ key: c, n: counts[c] })),
      ...Object.keys(counts).filter((k) => !order.includes(k)).map((k) => ({ key: k, n: counts[k] }))] };
  }
  // altas por mes, últimos 12 meses (incluido el actual), con los meses sin altas a 0
  const months = []; const now = new Date();
  for (let i = 11; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`); }
  const mrows = await all(`SELECT DATE_FORMAT(r.created_at, '%Y-%m') k, COUNT(*) n ${from} WHERE ${where} AND r.created_at >= ? GROUP BY k`, ...params, `${months[0]}-01`);
  const mc = Object.fromEntries(mrows.map((r) => [r.k, Number(r.n)]));
  out.by_month = months.map((m) => ({ key: m, n: mc[m] || 0 }));
  if (!req.parentApp) out.by_center = (await group("COALESCE(NULLIF(c.code, ''), c.name)")).map((x) => ({ ...x, key: x.key || '(sin centro)' }));
  const userName = async (list) => {
    const ids = list.map((x) => Number(x.key)).filter(Boolean);
    const names = ids.length ? Object.fromEntries((await all(`SELECT id, name FROM users WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids)).map((u) => [String(u.id), u.name])) : {};
    return list.map((x) => ({ ...x, key: x.key === '__otros' ? x.key : x.key ? (names[x.key] || `usuario ${x.key}`) : '(sin asignar)' }));
  };
  const of = req.appDef.owner_field && req.fields.find((f) => f.key === req.appDef.owner_field && f.type === 'user');
  if (of) out.by_owner = { label: of.label, items: await userName(await group(jv(of.key))) };
  // dato elegido
  const dims = req.fields.filter((f) => STAT_DIM_TYPES.includes(f.type) && f.key !== (sf && sf.key) && f.key !== (of && of.key));
  out.dims = dims.map((f) => ({ key: f.key, label: f.label }));
  const df = dims.find((f) => f.key === req.query.dim) || dims[0];
  if (df) {
    let items = await group(jv(df.key));
    if (df.type === 'user') items = await userName(items);
    else if (df.type === 'group') {
      const g = Object.fromEntries((await companyGroups(req.companyId)).map((x) => [String(x.id), x.name]));
      items = items.map((x) => ({ ...x, key: x.key === '__otros' ? x.key : g[x.key] || (x.key ? `grupo ${x.key}` : '(vacío)') }));
    } else if (df.type === 'center') {
      const cs = Object.fromEntries((await companyCenters(req.companyId)).map((x) => [String(x.id), x.code || x.name]));
      items = items.map((x) => ({ ...x, key: x.key === '__otros' ? x.key : cs[x.key] || (x.key ? `centro ${x.key}` : '(vacío)') }));
    } else if (df.type === 'checkbox') items = items.map((x) => ({ ...x, key: x.key === 'true' ? 'Sí' : x.key === 'false' ? 'No' : x.key === '__otros' ? x.key : '(vacío)' }));
    else items = items.map((x) => ({ ...x, key: x.key || '(vacío)' }));
    out.by_dim = { key: df.key, label: df.label, items };
  }
  res.json(out);
}));

router.get('/:appKey/records', wrap(async (req, res) => {
  const { where, params, order } = await listQuery(req, req.query);
  const size = Math.min(Math.max(Number(req.query.size) || 50, 1), 1000);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const total = (await get(`SELECT COUNT(*) n FROM records r LEFT JOIN centers c ON c.id = r.center_id WHERE ${where}`, ...params)).n;
  const rows = await all(`${SELECT_REC} WHERE ${where} ORDER BY ${order}, r.id DESC LIMIT ? OFFSET ?`, ...params, size, (page - 1) * size);
  req.linkInfo = await resolveLinks(req, rows);
  const childVals = await childValues(req, rows, req.query.child_vals);
  const re = regionExpr(req.fields);
  if (re && rows.length) {
    const regs = Object.fromEntries((await all(`SELECT r.id, ${re} reg FROM records r WHERE r.id IN (${rows.map(() => '?').join(',')})`, ...rows.map((r) => r.id))).map((x) => [x.id, x.reg]));
    for (const r of rows) r.region = regs[r.id] || '';
  }
  // expediente (p. ej. Fichas con sus Estancias): cuántos periodos tiene cada registro
  const epApp = rows.length && await get("SELECT id FROM apps WHERE parent_app_id = ? AND active = 1 AND COALESCE(episodes, '') <> ''", req.appDef.id);
  if (epApp) {
    const cnt = Object.fromEntries((await all(`SELECT parent_id, COUNT(*) n FROM records WHERE app_id = ? AND deleted_at IS NULL AND parent_id IN (${rows.map(() => '?').join(',')}) GROUP BY parent_id`,
      epApp.id, ...rows.map((r) => r.id))).map((x) => [x.parent_id, Number(x.n)]));
    for (const r of rows) r.episodes = cnt[r.id] || 0;
  }
  // con varias empresas: nombres de los usuarios de todas (para los campos «Usuario» de registros de otra empresa)
  const userNames = req.scopeCompanies && req.scopeCompanies.length > 1 ? Object.fromEntries((await all(`SELECT DISTINCT u.id, u.name FROM users u
    LEFT JOIN user_assignments a ON a.user_id = u.id AND a.company_id IN (${req.scopeCompanies.map(() => '?').join(',')})
    WHERE a.user_id IS NOT NULL OR u.is_superadmin = 1`, ...req.scopeCompanies)).map((u) => [u.id, u.name])) : undefined;
  res.json({ total, page, size, rows: rows.map((r) => ({ ...serialize(req, r, false), ...(childVals ? { child_vals: childVals.get(r.id) || {} } : {}), ...(r.episodes !== undefined ? { episodes: r.episodes } : {}) })), ...(userNames ? { user_names: userNames } : {}) });
}));
/**
 * Valores de campos de los subapartados de cada registro (p. ej. los consumos del curso clínico), para los informes
 * agrupados por ellos: ?child_vals=fichas_clinico.adicciones,… → { 'fichas_clinico.adicciones': [valores sin repetir] }.
 * Solo de los subapartados que el usuario puede ver; si son datos sensibles, la consulta queda registrada.
 */
async function childValues(req, rows, spec) {
  if (!spec || !rows.length) return null;
  const want = new Map();
  for (const x of String(spec).split(',').slice(0, 5)) {
    const m = x.trim().match(/^([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)$/);
    if (!m) throw httpError(400, 'Subapartado no válido');
    if (!want.has(m[1])) want.set(m[1], []);
    want.get(m[1]).push(m[2]);
  }
  const out = new Map(rows.map((r) => [r.id, {}]));
  for (const [ck, keys] of want) {
    const ca = await get('SELECT * FROM apps WHERE `key` = ? AND parent_app_id = ? AND active = 1', ck, req.appDef.id);
    if (!ca) throw httpError(400, 'Subapartado no válido');
    const g = await grantsFor(req.user, req.companyId, permAppId(ca));
    if (!g.view.length) throw httpError(403, `No tienes acceso a ${ca.name}`);
    const cf = await appFields(ca.id);
    for (const k of keys) if (!cf.some((f) => f.key === k && f.type !== 'password')) throw httpError(400, 'Campo no válido');
    const fv = sqlFilter(g, 'view', req.user, 'ch');
    const ids = rows.map((r) => r.id);
    const kids = await all(`SELECT ch.parent_id, ch.data FROM records ch WHERE ch.app_id = ? AND ch.deleted_at IS NULL AND ch.parent_id IN (${ids.map(() => '?').join(',')}) AND ${fv.sql}`,
      ca.id, ...ids, ...fv.params);
    for (const k of keys) for (const r of rows) out.get(r.id)[`${ck}.${k}`] = [];
    for (const kd of kids) {
      const d = JSON.parse(kd.data || '{}');
      for (const k of keys) {
        const arr = out.get(kd.parent_id)[`${ck}.${k}`];
        for (const v of [].concat(d[k] ?? [])) if (v !== '' && v != null && typeof v !== 'object' && !arr.includes(String(v))) arr.push(String(v));
      }
    }
    if (ca.audit_reads) await audit(req, { entity: 'app', entityId: ca.id, appId: ca.id, companyId: req.companyId, action: 'view',
      summary: `Consulta de ${ca.name} (${keys.join(', ')}) para un informe de ${rows.length} registro${rows.length === 1 ? '' : 's'} de ${req.appDef.name}` });
  }
  return out;
}

// Cifras de la cabecera (como las tarjetas del Inicio): Proveedores (y los datos de cada tarjeta: documentos, el último
// y lo facturado este año) y Gastos (la app con lectura de facturas: gastado este mes y año, IVA, proveedor principal…)
router.get('/:appKey/board', wrap(async (req, res) => {
  if (req.appDef.parent_app_id) throw httpError(404, 'Sin cifras en esta aplicación');
  if (req.appDef.key === 'proveedores') {
    const ids = String(req.query.ids || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
    return res.json({ kind: 'prov', ...(await require('../proveedores').board(req, ids)) });
  }
  let cfg = null; try { cfg = JSON.parse(req.appDef.doc_reader || 'null'); } catch { cfg = null; }
  if (!cfg || cfg.kind !== 'invoice' || !cfg.map) throw httpError(404, 'Sin cifras en esta aplicación');
  res.json(await require('../proveedores').expenseBoard(req, cfg.map));
}));

router.get('/:appKey/records/:id', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id);
  // datos sensibles (p. ej. curso clínico): queda anotado quién consulta cada registro
  if (req.appDef.audit_reads) await audit(req, { entity: 'record', entityId: rec.id, appId: req.appDef.id, companyId: req.companyId, action: 'view', summary: `Consulta de ${req.appDef.name} Nº ${rec.number}` });
  req.linkInfo = await resolveLinks(req, [rec], { detail: true });
  res.json(serialize(req, rec));
}));

// ---------- alta / modificación ----------
/**
 * Guarda en record_files las imágenes nuevas del registro, borra las que ya no están y deja en el JSON solo
 * las referencias { id, name, w, h, at }. Devuelve los datos finales.
 */
async function storeImages(req, recId, data) {
  const imgFields = req.fields.filter((f) => f.type === 'image' || f.type === 'file');
  if (!imgFields.length) return data;
  let changed = false;
  for (const f of imgFields) {
    const list = Array.isArray(data[f.key]) ? data[f.key] : [];
    const out = [];
    for (const it of list) {
      if (!it.pending) { out.push(it); continue; }
      // el contenido va al almacén de archivos (disco, NAS, S3…); aquí solo queda su huella
      const blob = await storage.putFile(Buffer.from(String(it.b64 || ''), 'base64'));
      const id = Number((await run(`INSERT INTO record_files (record_id, field_key, name, mime, size, width, height, blob_hash, created_by) VALUES (?,?,?,?,?,?,?,?,?)`,
        recId, f.key, it.name, it.mime, it.size, it.w, it.h, blob, req.user.id)).lastInsertRowid);
      out.push({ id, name: it.name, mime: it.mime, ...(f.type === 'file' ? { size: it.size } : { w: it.w, h: it.h }), at: new Date().toISOString() });
      changed = true;
    }
    data[f.key] = out;
    const keep = out.map((x) => x.id);
    const del = await run(`DELETE FROM record_files WHERE record_id = ? AND field_key = ?${keep.length ? ` AND id NOT IN (${keep.map(() => '?').join(',')})` : ''}`, recId, f.key, ...keep);
    if (del.changes) changed = true;
  }
  if (changed) await run('UPDATE records SET data = ?, search_text = NULL WHERE id = ?', JSON.stringify(data), recId);
  return data;
}

/** ¿El registro está abierto (su estado no es de los «cerrados»)? */
const isOpenData = (app, data) => !app.status_field || !closedValues(app).includes(String((data || {})[app.status_field] ?? ''));
/**
 * Subapartado con «uno abierto a la vez» (p. ej. Estancias: no se puede abrir otra mientras siga una en curso).
 */
async function checkSingleOpen(req, parentId, data, exceptId = 0) {
  if (!req.appDef.single_open || !parentId || !req.appDef.status_field || !isOpenData(req.appDef, data)) return;
  for (const r of await all('SELECT id, number, data FROM records WHERE app_id = ? AND parent_id = ? AND deleted_at IS NULL AND id <> ?', req.appDef.id, parentId, exceptId)) {
    if (isOpenData(req.appDef, JSON.parse(r.data || '{}'))) {
      const one = req.appDef.name.toLowerCase().replace(/s$/, '');
      throw httpError(409, `Ya tiene una ${one} abierta (Nº ${r.number}): ciérrala (fecha de baja) antes de abrir otra`);
    }
  }
}
/**
 * Campos que pasan al registro padre (p. ej. la casa y las fechas de la estancia a la ficha), solo desde el más reciente.
 */
async function syncToParent(req, id, parentId, data) {
  const fs = req.fields.filter((f) => f.options && f.options.to_parent && /^[a-z][a-z0-9_]*$/.test(f.options.to_parent));
  if (!parentId || !fs.length) return;
  // la actual: la que sigue abierta (en curso) y, si no hay, la de fecha más reciente (p. ej. la de ingreso), no la última
  // grabada: así importar estancias antiguas no pisa la actual
  const df = fs.find((f) => ['date', 'datetime'].includes(f.type));
  const sf = req.appDef.status_field; const closed = closedValues(req.appDef);
  const openSql = sf && KEY_RE.test(sf) && closed.length ? `COALESCE(JSON_VALUE(data, '$.${sf}'), '') NOT IN (${closed.map(() => '?').join(',')}) DESC, ` : '';
  const last = await get(`SELECT id m FROM records WHERE app_id = ? AND parent_id = ? AND deleted_at IS NULL
    ORDER BY ${openSql}${df ? `COALESCE(JSON_VALUE(data, '$.${df.key}'), '') DESC, ` : ''}id DESC LIMIT 1`, req.appDef.id, parentId, ...(openSql ? closed : []));
  if (!last || Number(last.m) !== Number(id)) return;
  const p = await get('SELECT id, center_id, data FROM records WHERE id = ?', parentId);
  if (!p) return;
  const pd = JSON.parse(p.data || '{}'); const changes = [];
  for (const f of fs) {
    const v = data[f.key] ?? '';
    if (String(pd[f.options.to_parent] ?? '') !== String(v)) { changes.push({ field: f.options.to_parent, from: pd[f.options.to_parent] ?? '', to: v }); pd[f.options.to_parent] = v; }
  }
  if (!changes.length) return;
  // quien solo tiene permiso en una casa no puede llevar a la persona a otra desde la estancia
  if (!req.appDef.own_perms && (req.grants.edit || []).some((g) => g.house) && !can(req.grants, 'edit', req.user, { center_id: p.center_id, data: pd })) {
    const hs = housesFor(req.grants, 'edit', p.center_id);
    throw httpError(403, hs ? `Solo puedes trabajar con ${hs.length > 1 ? 'las casas' : 'la casa'} ${hs.join(', ')}` : 'Sin permiso en ese centro');
  }
  await run('UPDATE records SET data = ?, search_text = NULL, updated_at = UTC_TIMESTAMP(), updated_by = ? WHERE id = ?', JSON.stringify(pd), req.user.id, parentId);
  await audit(req, { entity: 'record', entityId: parentId, action: 'update', appId: req.appDef.parent_app_id, companyId: req.companyId,
    summary: `Actualizado desde ${req.appDef.name}`, changes });
}
async function insertRecord(req, centerId, data, summaryText, parentId = null) {
  await checkSingleOpen(req, parentId, data);
  const number = await nextNumber(req.appDef.id, req.companyId);
  const id = Number((await run(`INSERT INTO records (app_id, company_id, number, center_id, parent_id, data, search_text, created_by, updated_by) VALUES (?,?,?,?,?,?,?,?,?)`,
    req.appDef.id, req.companyId, number, centerId, parentId, JSON.stringify(data), searchText(req.fields, data), req.user.id, req.user.id)).lastInsertRowid);
  await storeImages(req, id, data);
  await require('../qr').index(id, req.fields, data);
  await audit(req, { entity: 'record', entityId: id, action: 'create', appId: req.appDef.id, companyId: req.companyId,
    summary: `${summaryText} · Nº ${number}`, changes: diff({}, { ...auditView(req, data), _centro: centerId }, pwKeysOf(req)) });
  await syncToParent(req, id, parentId, data);
  return id;
}
async function updateRecord(req, rec, centerId, data, summaryText) {
  const changes = diff({ ...auditView(req, JSON.parse(rec.data)), _centro: rec.center_id }, { ...auditView(req, data), _centro: centerId }, pwKeysOf(req));
  if (!changes.length) return false;
  await checkSingleOpen(req, rec.parent_id, data, rec.id);
  await run(`UPDATE records SET data = ?, search_text = ?, center_id = ?, updated_by = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?`,
    JSON.stringify(data), searchText(req.fields, data), centerId, req.user.id, rec.id);
  await storeImages(req, rec.id, data);
  await require('../qr').index(rec.id, req.fields, data);
  await audit(req, { entity: 'record', entityId: rec.id, action: 'update', appId: req.appDef.id, companyId: req.companyId,
    summary: summaryText || `Modificación (${changes.length} campo/s)`, changes });
  await syncToParent(req, rec.id, rec.parent_id, data);
  return true;
}

const sameVal = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  || (a !== null && a !== undefined && b !== null && b !== undefined && typeof a !== 'object' && typeof b !== 'object' && String(a) === String(b));
/** Campos que el usuario ha cambiado y que, entretanto, otro ha cambiado de otra forma. null si no hay conflicto. */
function conflictsOf(req, rec, body) {
  const base = body.base;
  if (!base || typeof base !== 'object' || body.force === true || !base.updated_at) return null;
  const at = (x) => new Date(x).getTime();
  if (!rec.updated_at || at(rec.updated_at) === at(base.updated_at)) return null; // nadie lo ha tocado desde entonces
  const cur = JSON.parse(rec.data);
  const input = body.data && typeof body.data === 'object' ? body.data : {};
  const fields = [];
  for (const [k, was] of Object.entries(base.values && typeof base.values === 'object' ? base.values : {})) {
    const f = req.fields.find((x) => x.key === k);
    if (!f || ['password', 'qr'].includes(f.type) || (f.options && f.options.readonly) || !(k in input)) continue;
    if (sameVal(cur[k], was)) continue; // el otro no lo ha tocado
    if (sameVal(cur[k], input[k])) continue; // los dos han puesto lo mismo
    fields.push({ key: k, label: f.label, type: f.type, base: was ?? null, theirs: cur[k] ?? null, mine: input[k] ?? null });
  }
  if ('center_id' in body && 'center_id' in base && !sameVal(rec.center_id, base.center_id) && !sameVal(rec.center_id, body.center_id)) {
    fields.push({ key: '_centro', label: 'Centro', type: 'center', base: base.center_id ?? null, theirs: rec.center_id, mine: body.center_id ?? null });
  }
  if (!fields.length) return null;
  return { error: `Otra persona (${rec.updated_by_name || 'otro usuario'}) ha cambiado este registro mientras tanto: ${fields.map((x) => x.label).join(', ')}`,
    conflict: { fields, updated_at: rec.updated_at, updated_by_name: rec.updated_by_name || null, number: rec.number } };
}

/** Busca el registro padre por Nº o por su campo título, sin distinguir espacios, guiones ni mayúsculas (0225 HNK = 0225-hnk). */
async function findParent(req, ref) {
  const v = String(ref ?? '').trim();
  if (!v) throw new Error(`falta ${req.parentApp.name}`);
  const tf = req.parentApp.title_field;
  const compact = v.toUpperCase().replace(/[\s.\-]/g, '');
  const p = (tf && KEY_RE.test(tf) ? await get(`SELECT * FROM records WHERE app_id = ? AND ${coEq(req.parentApp)} AND deleted_at IS NULL
      AND REPLACE(REPLACE(REPLACE(UPPER(JSON_VALUE(data, '$.${tf}')), ' ', ''), '-', ''), '.', '') = ? ORDER BY id DESC LIMIT 1`, req.parentApp.id, req.companyId, compact) : null)
    || (/^\d+$/.test(v) ? await get(`SELECT * FROM records WHERE app_id = ? AND ${coEq(req.parentApp)} AND deleted_at IS NULL AND number = ?`, req.parentApp.id, req.companyId, Number(v)) : null)
    || await byUniqueField();
  // también por un dato único del registro padre (p. ej. el DNI de la ficha), escrito con o sin puntos ni guiones
  async function byUniqueField() {
    for (const f of (await appFields(req.parentApp.id)).filter((x) => (x.unique_value || x.type === 'docid') && KEY_RE.test(x.key))) {
      const r = await get(`SELECT * FROM records WHERE app_id = ? AND company_id = ? AND deleted_at IS NULL
        AND REPLACE(REPLACE(REPLACE(UPPER(JSON_VALUE(data, '$.${f.key}')), ' ', ''), '-', ''), '.', '') = ? ORDER BY id DESC LIMIT 1`, req.parentApp.id, req.companyId, compact);
      if (r) return r;
    }
    return null;
  }
  if (!p) throw new Error(`${req.parentApp.name} «${v}» no encontrado`);
  if (!can(req.grants, 'view', req.user, p)) throw new Error(`sin permiso sobre ${req.parentApp.name} «${v}»`);
  return { ...p, title: v };
}
/**
 * Campos «Lista maestra» (marcas, modelos…): el valor tiene que estar en la lista (y en la de su campo padre, p. ej.
 * el modelo dentro de la marca). Los valores antiguos que no estén se respetan mientras no se cambien.
 */
async function checkLookups(req, data, existing = {}, centerId = null, oldCenterId = centerId) {
  const errs = [];
  for (const f of req.fields.filter((x) => x.type === 'lookup' && x.options.list)) {
    const v = data[f.key];
    if (v === '' || v === null || v === undefined) continue;
    const dep = f.options.depends_on;
    // «_center»: depende del centro del propio registro (p. ej. la casa de una ficha)
    const parent = dep === '_center' ? String(centerId ?? '') : dep ? String(data[dep] ?? '') : '';
    const sameParent = !dep || (dep === '_center' ? String(oldCenterId ?? '') === parent : existing[dep] === data[dep]);
    if (existing && existing[f.key] === v && sameParent) continue;
    const row = await get('SELECT value FROM catalog WHERE list_key = ? AND parent = ? AND value = ? AND active = 1', f.options.list, parent, String(v));
    const depName = dep === '_center' ? 'este centro' : parent || `(sin ${(req.fields.find((x) => x.key === dep) || {}).label || dep})`;
    if (!row) errs.push(`${f.label}: «${v}» no está en la lista${dep ? ` de ${dep === '_center' || (req.fields.find((x) => x.key === dep) || {}).type === 'center' ? (dep === '_center' ? 'este centro' : 'ese centro') : depName}` : ''} (el administrador puede añadirlo en Listas maestras)`);
    else data[f.key] = row.value; // con las mayúsculas de la lista
  }
  if (errs.length) throw httpError(400, errs.join(' · '));
}
// ---------- campos «Registro de otra aplicación» (enlaces sin duplicar datos) ----------
/**
 * Datos de los registros enlazados (título y campos a mostrar), con los permisos del usuario sobre la app de destino:
 * si no puede ver el registro enlazado, solo se muestra su Nº. Devuelve { campo: { id: info } }.
 */
/**
 * Resuelve los campos «Registro de otra aplicación». Con `detail` (un solo registro: ficha abierta o recién vinculada)
 * añade además el historial de un subapartado del enlazado (options.history, p. ej. sus estancias: cuántas veces ha
 * ingresado y dónde) y los datos que se pueden recuperar de él (options.fill, p. ej. los datos personales).
 */
async function resolveLinks(req, rows, { detail = false } = {}) {
  const out = {};
  const lf = req.fields.filter((f) => f.type === 'link' && f.options.app);
  if (!lf.length || !rows.length) return out;
  let maps = null;
  for (const f of lf) {
    const ids = [...new Set(rows.map((r) => Number((typeof r.data === 'string' ? JSON.parse(r.data || '{}') : r.data || {})[f.key])).filter(Boolean))];
    if (!ids.length) continue;
    const target = await get('SELECT * FROM apps WHERE `key` = ? AND active = 1', f.options.app);
    if (!target) continue;
    const recs = await all(`SELECT id, number, center_id, created_by, data, deleted_at FROM records WHERE app_id = ? AND ${coEq(target)} AND id IN (${ids.map(() => '?').join(',')})`, target.id, req.companyId, ...ids);
    let grants = await grantsFor(req.user, req.companyId, permAppId(target));
    if (isShared(target)) grants = flatGrants(grants);
    const tf = await appFields(target.id);
    const show = (f.options.show || []).map((k) => tf.find((x) => x.key === k)).filter((x) => x && !['password', 'signature', 'image', 'file'].includes(x.type));
    if (show.length && !maps) {
      maps = { users: Object.fromEntries((await activeUsers()).map((u) => [u.id, u])), groups: await groupsMap(req.companyId),
        centers: Object.fromEntries((await companyCenters(req.companyId)).map((c) => [c.id, c])) };
    }
    out[f.key] = {};
    for (const rec of recs) {
      const canView = can(grants, 'view', req.user, rec);
      const d = JSON.parse(rec.data || '{}');
      out[f.key][rec.id] = {
        id: rec.id, number: rec.number, app_key: target.key, app_name: target.name, app_icon: target.icon, can_view: canView, deleted: !!rec.deleted_at,
        title: canView ? String(d[target.title_field] || `Nº ${rec.number}`) : `Nº ${rec.number}`,
        show: canView ? show.map((x) => ({ label: x.label, value: toText(x, d[x.key], maps.users, maps.groups, maps.centers) })) : [],
      };
      if (detail && canView) Object.assign(out[f.key][rec.id], await linkDetail(req, f, target, tf, rec, d));
    }
  }
  return out;
}
async function linkDetail(req, f, target, tf, rec, d) {
  const o = {};
  // datos que se recuperan al vincular (solo los que existen en las dos aplicaciones)
  const fill = Array.isArray(f.options.fill) ? f.options.fill : [];
  if (fill.length) {
    o.fill = {};
    for (const k of fill) {
      const a = req.fields.find((x) => x.key === k), b = tf.find((x) => x.key === k);
      if (!a || !b || ['password', 'signature', 'image', 'file', 'link', 'qr'].includes(b.type)) continue;
      const v = d[k];
      if (v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)) o.fill[k] = v;
    }
  }
  const hs = f.options.history;
  if (hs && hs.app) {
    const ca = await get('SELECT * FROM apps WHERE `key` = ? AND parent_app_id = ? AND active = 1', hs.app, target.id);
    if (!ca) return o;
    const g = await grantsFor(req.user, req.companyId, permAppId(ca));
    if (!g.view.length) return o;
    const cf = await appFields(ca.id);
    const cols = (hs.columns || []).map((k) => (k === '_center' ? { key: '_center', label: 'Centro', type: 'center' } : cf.find((x) => x.key === k))).filter((x) => x && !['password', 'signature', 'image', 'file'].includes(x.type));
    const fv = sqlFilter(g, 'view', req.user, 'ch');
    const kids = await all(`SELECT ch.id, ch.number, ch.center_id, ch.data FROM records ch WHERE ch.app_id = ? AND ch.parent_id = ? AND ch.deleted_at IS NULL AND ${fv.sql} ORDER BY ch.id DESC`, ca.id, rec.id, ...fv.params);
    const users = Object.fromEntries((await activeUsers()).map((u) => [u.id, u]));
    const centers = Object.fromEntries((await companyCenters(req.companyId)).map((c) => [c.id, c]));
    const groups = await groupsMap(req.companyId);
    o.history = { label: hs.label || ca.name, app_name: ca.name, total: kids.length, columns: cols.map((c) => c.label),
      rows: kids.slice(0, 30).map((k) => {
        const kd = JSON.parse(k.data || '{}');
        const fmt = (c, v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) && ['date', 'datetime'].includes(c.type) ? `${String(v).slice(0, 10).split('-').reverse().join('/')}${c.type === 'datetime' && String(v).length > 10 ? ' ' + String(v).slice(11, 16) : ''}` : String(toText(c, v, users, groups, centers) ?? ''));
        return cols.map((c) => (c.key === '_center' ? (centers[k.center_id] || {}).name || '' : fmt(c, kd[c.key])));
      }) };
    if (ca.audit_reads) await audit(req, { entity: 'record', entityId: rec.id, appId: ca.id, companyId: req.companyId, action: 'view', summary: `Consulta del historial de ${ca.name} de ${target.name} Nº ${rec.number}` });
  }
  return o;
}
/** Comprueba y resuelve los enlaces (id desde el formulario; Nº o título al importar). El usuario tiene que poder ver el registro enlazado. */
async function checkLinks(req, data, existing = {}, { byId = true } = {}) {
  const errs = [];
  for (const f of req.fields.filter((x) => x.type === 'link' && x.options.app)) {
    const v = data[f.key];
    if (v === '' || v === null || v === undefined) continue;
    if (existing && existing[f.key] !== undefined && String(existing[f.key]) === String(v)) { data[f.key] = existing[f.key]; continue; }
    const target = await get('SELECT * FROM apps WHERE `key` = ? AND active = 1', f.options.app);
    if (!target) { errs.push(`${f.label}: la aplicación enlazada ya no existe`); continue; }
    const s = String(v).trim();
    let rec = byId && /^\d+$/.test(s) ? await get(`SELECT * FROM records WHERE id = ? AND app_id = ? AND ${coEq(target)} AND deleted_at IS NULL`, Number(s), target.id, req.companyId) : null;
    if (!rec && !byId) {
      const tf = target.title_field && KEY_RE.test(target.title_field) ? target.title_field : null;
      rec = (tf ? await get(`SELECT * FROM records WHERE app_id = ? AND ${coEq(target)} AND deleted_at IS NULL
          AND REPLACE(REPLACE(REPLACE(UPPER(JSON_VALUE(data, '$.${tf}')), ' ', ''), '-', ''), '.', '') = ? ORDER BY id DESC LIMIT 1`, target.id, req.companyId, s.toUpperCase().replace(/[\s.-]/g, '')) : null)
        || (/^\d+$/.test(s) ? await get(`SELECT * FROM records WHERE app_id = ? AND ${coEq(target)} AND deleted_at IS NULL AND number = ?`, target.id, req.companyId, Number(s)) : null);
    }
    if (!rec) { errs.push(`${f.label}: «${s}» no encontrado en ${target.name}`); continue; }
    let grants = await grantsFor(req.user, req.companyId, permAppId(target));
    if (isShared(target)) grants = flatGrants(grants);
    if (!can(grants, 'view', req.user, rec)) { errs.push(`${f.label}: no tienes acceso a ese registro de ${target.name}`); continue; }
    data[f.key] = rec.id;
  }
  if (errs.length) throw httpError(400, errs.join(' · '));
}
/** Antes de guardar: ¿el cliente (solicitante) ya existe? Para preguntar si se guarda como cliente. */
router.post('/:appKey/client-match', wrap(async (req, res) => {
  const b = req.body || {};
  const g = summary(req.grants);
  if (!g.create && !g.edit) throw httpError(403, 'Sin permiso');
  // solo los datos del cliente (cada uno en su formato; los que no sean válidos no cuentan)
  let cfg = null; try { cfg = JSON.parse(req.appDef.client_sync || 'null'); } catch { cfg = null; }
  const data = {};
  for (const rf of Object.values((cfg && cfg.map) || {})) {
    const f = req.fields.find((x) => x.key === rf);
    if (!f || !b.data || b.data[rf] === undefined) continue;
    try { data[rf] = normalize(f, b.data[rf], {}); } catch { /* no válido: no cuenta */ }
  }
  // al modificar un trabajo, su cliente es el de los datos que tenía antes
  let before = null;
  if (b.record_id) {
    const r = await get(`SELECT * FROM records WHERE id = ? AND app_id = ? AND ${coEq(req.appDef)}`, Number(b.record_id) || 0, req.appDef.id, req.companyId);
    if (r && can(req.grants, 'view', req.user, r)) before = JSON.parse(r.data || '{}');
  }
  res.json(await require('../clientes').clientMatch(req, data, b.center_id ? Number(b.center_id) : null, { clientId: b.client_id || null, before }));
}));
/** Sugerencias de clientes al escribir (con los permisos de esta app: no hace falta acceso a Clientes). */
router.get('/:appKey/client-search', wrap(async (req, res) => {
  const g = summary(req.grants);
  if (!g.create && !g.edit) throw httpError(403, 'Sin permiso');
  res.json({ rows: await require('../clientes').clientSearch(req, req.query.q) });
}));
/** Vista previa de un enlace al elegirlo en el formulario. */
router.get('/:appKey/link/:field/:id', wrap(async (req, res) => {
  const f = req.fields.find((x) => x.key === req.params.field && x.type === 'link');
  if (!f) throw httpError(404, 'Campo no encontrado');
  const info = (await resolveLinks(req, [{ data: { [f.key]: Number(req.params.id) } }], { detail: true }))[f.key] || {};
  const it = info[Number(req.params.id)];
  if (!it || !it.can_view || it.deleted) throw httpError(404, 'Registro no encontrado o sin acceso');
  res.json(it);
}));
/** Avisos automáticos de la app: un fallo aquí nunca impide guardar. */
async function safeRules(req, event, rec, data, before) {
  try { await assignNotice(req, rec, data, before); } catch (e) { console.warn('Aviso de asignación:', e.message); }
  try { return await require('../notify').fireRules(req, event, rec, data, before); } catch (e) { console.warn('Avisos:', e.message); return []; }
}
/**
 * «Te han asignado…»: si el campo responsable de la app pasa a ser otra persona, se le avisa (al momento si tiene el
 * ERP abierto; si no, también por correo, si está activado en Ajustes). Uno mismo no se avisa.
 */
async function assignNotice(req, rec, data, before) {
  const k = req.appDef.owner_field;
  if (!k || !req.fields.some((f) => f.key === k && f.type === 'user')) return;
  const to = Number(data[k]) || 0;
  if (!to || to === req.user.id || (before && Number(before[k]) === to)) return;
  const title = String(data[req.appDef.title_field] || `Nº ${rec.number}`);
  await require('../notify').notify([to], {
    company_id: rec.company_id || req.companyId, app_id: req.appDef.id, record_id: rec.id, kind: 'assign',
    title: `Te han asignado: ${title}`.slice(0, 300),
    body: `${req.appDef.name} · Nº ${rec.number} · por ${req.user.name}`,
    link_app: req.parentApp ? req.parentApp.key : req.appDef.key, link_record: req.parentApp ? rec.parent_id : rec.id,
  }, { email: 'offline' });
}
/** Registro padre de un subapartado (debe existir, ser de la empresa y poder verse). */
async function parentRecord(req, id) {
  const p = await get(`SELECT * FROM records WHERE id = ? AND app_id = ? AND ${coEq(req.parentApp)} AND deleted_at IS NULL`, Number(id) || 0, req.parentApp.id, req.companyId);
  if (!p) throw httpError(400, `Indica a qué registro de ${req.parentApp.name} pertenece`);
  if (!can(req.grants, 'view', req.user, p)) throw httpError(403, 'Sin permiso sobre ese registro');
  return p;
}
router.post('/:appKey/records', wrap(async (req, res) => {
  const body = req.body || {};
  // alta guardada sin conexión que se reenvía (p. ej. se perdió la respuesta): no se duplica
  const opKey = typeof body.op_key === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.op_key) ? body.op_key : null;
  if (opKey) {
    const done = await get('SELECT record_id FROM client_ops WHERE op_key = ? AND user_id = ?', opKey, req.user.id);
    if (done) {
      const saved = await getRecord(req, done.record_id);
      req.linkInfo = await resolveLinks(req, [saved]);
      return res.status(200).json({ ...serialize(req, saved), replayed: true, notified: [], client: null });
    }
  }
  let centerId = body.center_id && !isShared(req.appDef) ? Number(body.center_id) : null; // una app común no lleva centro
  let parentId = null;
  if (req.parentApp) {
    // subapartado: va con el registro padre y en su mismo centro
    const p = await parentRecord(req, body.parent_id);
    parentId = p.id; centerId = p.center_id;
    if (!can(req.grants, 'create', req.user, { center_id: centerId, created_by: p.created_by })) throw httpError(403, 'Sin permiso para añadir en ese centro');
  } else await checkCenter(req, centerId, 'create');
  const groups = await companyGroups(req.companyId);
  const data = buildData(req, dropReadonly(req, body.data || {}, centerId), {}, { users: await activeUsers(), groups, centerId, centers: await companyCenters(req.companyId) });
  await checkLookups(req, data, {}, centerId);
  await checkLinks(req, data, {});
  checkGroups(req, data, centerId, groups);
  checkHouse(req, 'create', centerId, data);
  // cliente nuevo: se guarda solo si el usuario ha dicho que sí (y si no existe ya)
  // cliente que ya existe y cuyo nombre, teléfono o DNI ha cambiado: se cambia en su ficha si el usuario ha dicho que sí
  let client = body.save_client === true ? await require('../clientes').syncClient(req, data, centerId, { create: true }) : null;
  const id = await tx(async () => {
    await checkUnique(req, data);
    const newId = await insertRecord(req, centerId, data, `Alta en ${req.appDef.name}`, parentId);
    if (opKey) await run('INSERT INTO client_ops (op_key, user_id, record_id) VALUES (?,?,?)', opKey, req.user.id, newId);
    return newId;
  });
  if (!client && body.update_client) client = await require('../clientes').updateClient(req, data, body.update_client);
  const saved = await getRecord(req, id);
  const notified = await safeRules(req, 'create', saved, data);
  req.linkInfo = await resolveLinks(req, [saved]);
  res.status(201).json({ ...serialize(req, saved), notified, client });
}));

router.put('/:appKey/records/:id', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id);
  if (rec.deleted_at) throw httpError(400, 'El registro está en la papelera: restáuralo primero');
  if (!can(req.grants, 'edit', req.user, rec)) throw httpError(403, 'Sin permiso de edición');
  const body = req.body || {};
  let centerId = rec.center_id;
  if ('center_id' in body && !req.parentApp && !isShared(req.appDef)) { // el centro de un subapartado es siempre el de su registro padre
    centerId = body.center_id ? Number(body.center_id) : null;
    if (centerId !== rec.center_id) {
      // con traspasos activados, el cambio de centro se hace con un traspaso (lo acepta el centro de destino)
      if (req.appDef.transfers && rec.center_id && !req.user.is_superadmin) throw httpError(400, 'Para cambiar de centro usa «Traspasar»: el centro de destino tiene que aceptarlo');
      await checkCenter(req, centerId, 'edit');
    }
  }
  // control de conflictos: el navegador manda cuándo se modificó el registro que tenía y el valor que tenían los
  // campos que ha cambiado. Si otro lo ha modificado después y ha tocado esos mismos campos (con otro valor),
  // no se guarda: se devuelve 409 con los campos en conflicto para que el usuario decida (body.force = quedarse con lo suyo).
  const conflict = conflictsOf(req, rec, body);
  if (conflict) return res.status(409).json(conflict);
  const groups = await companyGroups(req.companyId);
  const data = buildData(req, dropReadonly(req, body.data || {}), JSON.parse(rec.data), { users: await activeUsers(), groups, centerId, centers: await companyCenters(req.companyId) });
  await checkLookups(req, data, JSON.parse(rec.data), centerId, rec.center_id);
  await checkLinks(req, data, JSON.parse(rec.data));
  checkGroups(req, data, centerId, groups);
  checkHouse(req, 'edit', centerId, data);
  await tx(async () => {
    await checkUnique(req, data, rec.id, JSON.parse(rec.data));
    await updateRecord(req, rec, centerId, data);
    if (centerId !== rec.center_id) await run('UPDATE records SET center_id = ? WHERE parent_id = ?', centerId, rec.id); // sus subapartados le siguen
  });
  // en las modificaciones solo se cambia la ficha del cliente si el usuario lo ha confirmado
  const client = body.update_client ? await require('../clientes').updateClient(req, data, body.update_client) : null;
  const saved = await getRecord(req, rec.id);
  const notified = await safeRules(req, 'update', saved, data, JSON.parse(rec.data));
  req.linkInfo = await resolveLinks(req, [saved]);
  res.json({ ...serialize(req, saved), notified, client });
}));

// ---------- traspasos entre centros (los solicita el centro de origen y los acepta el de destino) ----------
/** Centros de destino posibles: todos los de la empresa del tipo que usa la app (no hace falta poder verlos). */
router.get('/:appKey/transfer-centers', wrap(async (req, res) => {
  res.json((await companyCenters(req.companyId)).filter((c) => kindOk(req.appDef, c)));
}));
router.get('/:appKey/records/:id/transfers', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id);
  res.json((await all(`${transferSelect} WHERE t.record_id = ? ORDER BY t.id DESC`, rec.id)).map(transferOut));
}));
// ---------- pasar un registro a otra empresa (p. ej. una línea o un vehículo que cambia de empresa) ----------
/** Empresas y centros a los que el usuario puede pasar registros de esta aplicación (puede crear allí). */
async function moveTargets(req) {
  const out = [];
  for (const c of await require('../auth').userCompanies(req.user)) {
    if (c.id === req.companyId) continue;
    const g = await grantsFor(req.user, c.id, req.appDef.id);
    if (!g.create.length) continue;
    const centers = (await companyCenters(c.id)).filter((x) => kindOk(req.appDef, x) && can(g, 'create', req.user, { center_id: x.id }));
    const noCenter = can(g, 'create', req.user, { center_id: null });
    if (centers.length || noCenter) out.push({ id: c.id, name: c.name, centers: centers.map((x) => ({ id: x.id, code: x.code, name: x.name })), no_center: noCenter });
  }
  return out;
}
/** «Todas mis empresas»: los centros que el usuario puede ver en cada una (para el filtro por centro). */
router.get('/:appKey/scope-centers', wrap(async (req, res) => {
  const out = [];
  for (const sc of await scopeCompanies(req, { companies: 'all' })) {
    const co = (req.companies || []).find((c) => c.id === sc.id);
    const centers = (await companyCenters(sc.id)).filter((c) => kindOk(req.parentApp || req.appDef, c) && can(sc.grants, 'view', req.user, { center_id: c.id }));
    if (centers.length) out.push({ id: sc.id, name: co ? co.name : `Empresa ${sc.id}`, centers: centers.map((c) => ({ id: c.id, code: c.code, name: c.name })) });
  }
  res.json(out);
}));
router.get('/:appKey/move-targets', wrap(async (req, res) => { res.json(req.parentApp ? [] : await moveTargets(req)); }));
router.post('/:appKey/records/:id/move-company', wrap(async (req, res) => {
  if (req.parentApp) throw httpError(400, `Se pasa con su ${req.parentApp.name.toLowerCase().replace(/s$/, '')}`);
  if (req.appDef.no_company_move || isShared(req.appDef)) throw httpError(400, isShared(req.appDef) ? `${req.appDef.name} es común a todas las empresas` : `${req.appDef.name} no se pasa a otra empresa`);
  const rec = await getRecord(req, req.params.id);
  if (rec.deleted_at) throw httpError(400, 'El registro está en la papelera');
  if (!can(req.grants, 'edit', req.user, rec)) throw httpError(403, 'Sin permiso para modificarlo');
  const b = req.body || {};
  const target = (await moveTargets(req)).find((c) => c.id === Number(b.company_id));
  if (!target) throw httpError(403, 'No puedes pasar registros a esa empresa (necesitas poder crear en ella)');
  const centerId = b.center_id ? Number(b.center_id) : null;
  if (centerId ? !target.centers.some((c) => c.id === centerId) : !target.no_center) throw httpError(400, 'Elige un centro de la empresa de destino');
  if (await get("SELECT id FROM record_transfers WHERE record_id = ? AND status = 'pending'", rec.id)) throw httpError(400, 'Tiene un traspaso entre centros pendiente: anúlalo primero');
  const source = (req.companies || []).find((c) => c.id === req.companyId) || { name: `empresa ${req.companyId}` };
  // datos que dependen de la empresa: centros, grupos de trabajo y enlaces a registros de la empresa de origen se vacían
  const data = JSON.parse(rec.data || '{}'); const cleared = [];
  for (const f of req.fields) {
    if (['center', 'group', 'link'].includes(f.type) && data[f.key]) { data[f.key] = ''; cleared.push(f.label); }
  }
  // únicos (matrícula, nº de línea…): no pueden repetirse en la empresa de destino
  await checkUnique({ appDef: req.appDef, fields: req.fields, companyId: target.id }, data, rec.id);
  const result = await tx(async () => {
    const number = await nextNumber(req.appDef.id, target.id);
    await run('UPDATE records SET search_text = NULL, company_id = ?, center_id = ?, number = ?, data = ?, updated_by = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
      target.id, centerId, number, JSON.stringify(data), req.user.id, rec.id);
    // sus subapartados (revisiones, documentos…) van con él, con su numeración en la nueva empresa
    const kids = await all('SELECT id, app_id FROM records WHERE parent_id = ?', rec.id);
    for (const k of kids) await run('UPDATE records SET company_id = ?, center_id = ?, number = ? WHERE id = ?', target.id, centerId, await nextNumber(k.app_id, target.id), k.id);
    const where = centerId ? (target.centers.find((c) => c.id === centerId) || {}).name : 'sin centro';
    await audit(req, { entity: 'record', entityId: rec.id, action: 'update', appId: req.appDef.id, companyId: req.companyId,
      summary: `Pasado a la empresa ${target.name} (${where}) · allí es el Nº ${number}${kids.length ? ` · con ${kids.length} registro(s) de sus apartados` : ''}${cleared.length ? ` · vaciados: ${cleared.join(', ')}` : ''}` });
    await audit(req, { entity: 'record', entityId: rec.id, action: 'update', appId: req.appDef.id, companyId: target.id,
      summary: `Recibido de la empresa ${source.name} (allí era el Nº ${rec.number})` });
    return { number, kids: kids.length };
  });
  res.json({ ok: true, company: target.name, number: result.number, children: result.kids, cleared });
}));

router.post('/:appKey/records/:id/transfer', wrap(async (req, res) => {
  if (!req.appDef.transfers) throw httpError(400, 'Esta aplicación no tiene traspasos');
  const rec = await getRecord(req, req.params.id);
  if (rec.deleted_at) throw httpError(400, 'El registro está en la papelera');
  if (!can(req.grants, 'edit', req.user, rec)) throw httpError(403, 'Solo el centro de origen (con permiso de edición) puede traspasar');
  const to = Number((req.body || {}).to_center) || 0;
  const dest = await get('SELECT * FROM centers WHERE id = ? AND company_id = ? AND deleted_at IS NULL AND active = 1', to, req.companyId);
  if (!dest || !kindOk(req.appDef, dest)) throw httpError(400, 'Centro de destino no válido');
  if (dest.id === rec.center_id) throw httpError(400, 'Ya está en ese centro');
  if (await get("SELECT id FROM record_transfers WHERE record_id = ? AND status = 'pending'", rec.id)) throw httpError(409, 'Ya tiene un traspaso pendiente de aceptar');
  const note = String((req.body || {}).note || '').trim().slice(0, 1000);
  const id = Number((await run(`INSERT INTO record_transfers (app_id, company_id, record_id, from_center, to_center, note, requested_by, requested_at) VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP())`,
    req.appDef.id, req.companyId, rec.id, rec.center_id, dest.id, note, req.user.id)).lastInsertRowid);
  await audit(req, { entity: 'record', entityId: rec.id, action: 'transfer', appId: req.appDef.id, companyId: req.companyId,
    summary: `Traspaso solicitado: Nº ${rec.number} de ${rec.center_name || 'sin centro'} a ${dest.name}${note ? ` (${note})` : ''}` });
  try {
    const { notify, usersWith } = require('../notify');
    const title = String(JSON.parse(rec.data)[req.appDef.title_field] || `Nº ${rec.number}`);
    await notify((await usersWith(req.appDef.id, req.companyId, dest.id, 'edit')).filter((u) => u !== req.user.id), {
      company_id: req.companyId, app_id: req.appDef.id, record_id: rec.id, kind: 'transfer',
      title: `Traspaso por aceptar: ${title}`, body: `${rec.center_name || 'Sin centro'} → ${dest.name} · lo envía ${req.user.name}${note ? ` · «${note}»` : ''}`,
      link_app: req.appDef.key, link_record: rec.id,
    });
  } catch (e) { console.warn('Avisos:', e.message); }
  res.status(201).json(transferOut(await get(`${transferSelect} WHERE t.id = ?`, id)));
}));
/** Aceptar / rechazar (centro de destino) o anular (centro de origen). */
router.post('/:appKey/transfers/:tid/:action(accept|reject|cancel)', wrap(async (req, res) => {
  const t = await get("SELECT * FROM record_transfers WHERE id = ? AND app_id = ? AND company_id = ? AND status = 'pending'", Number(req.params.tid), req.appDef.id, req.companyId);
  if (!t) throw httpError(404, 'El traspaso ya no está pendiente');
  const rec = await get(`${SELECT_REC} WHERE r.id = ?`, t.record_id);
  const action = req.params.action;
  const response = String((req.body || {}).note || '').trim().slice(0, 1000);
  if (action === 'cancel') {
    if (!(t.requested_by === req.user.id || can(req.grants, 'edit', req.user, { center_id: t.from_center }))) throw httpError(403, 'Solo el centro de origen puede anularlo');
  } else if (!can(req.grants, 'edit', req.user, { center_id: t.to_center })) {
    throw httpError(403, 'Solo el centro de destino puede aceptarlo o rechazarlo');
  }
  const dest = await get('SELECT name FROM centers WHERE id = ?', t.to_center);
  await tx(async () => {
    const status = { accept: 'accepted', reject: 'rejected', cancel: 'cancelled' }[action];
    await run('UPDATE record_transfers SET status = ?, response = ?, resolved_by = ?, resolved_at = UTC_TIMESTAMP() WHERE id = ?', status, response, req.user.id, t.id);
    if (action === 'accept') {
      await run('UPDATE records SET center_id = ?, updated_by = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', t.to_center, req.user.id, t.record_id);
      await run('UPDATE records SET center_id = ? WHERE parent_id = ?', t.to_center, t.record_id); // y sus subapartados
      await transferOpenChildren(req, t.record_id, t.from_center, t.to_center);
      // las casas son de cada centro: la del origen no vale en el destino (allí se le asigna la suya)
      const hf = req.fields.filter((f) => f.type === 'lookup' && f.options.list === 'casa' && (!f.options.depends_on || f.options.depends_on === '_center'));
      if (hf.length) {
        const cur = await get('SELECT data FROM records WHERE id = ?', t.record_id);
        const d = JSON.parse(cur.data || '{}');
        if (hf.some((f) => d[f.key])) { for (const f of hf) d[f.key] = ''; await run('UPDATE records SET data = ?, search_text = NULL WHERE id = ?', JSON.stringify(d), t.record_id); }
      }
    }
    const verb = { accept: 'aceptado', reject: 'rechazado', cancel: 'anulado' }[action];
    await audit(req, { entity: 'record', entityId: t.record_id, action: 'transfer', appId: req.appDef.id, companyId: req.companyId,
      summary: `Traspaso ${verb}: Nº ${rec.number} de ${rec.center_name || 'sin centro'} a ${dest ? dest.name : '?'}${response ? ` (${response})` : ''}`,
      changes: action === 'accept' ? [{ field: '_centro', from: t.from_center ?? '', to: t.to_center }] : [] });
  });
  if (action !== 'cancel' && t.requested_by && t.requested_by !== req.user.id) {
    try {
      const title = String(JSON.parse(rec.data)[req.appDef.title_field] || `Nº ${rec.number}`);
      await require('../notify').notify([t.requested_by], {
        company_id: req.companyId, app_id: req.appDef.id, record_id: t.record_id, kind: 'transfer',
        title: `Traspaso ${action === 'accept' ? 'aceptado' : 'rechazado'}: ${title}`,
        body: `${dest ? dest.name : ''} · ${req.user.name}${response ? ` · «${response}»` : ''}`, link_app: req.appDef.key, link_record: t.record_id,
      });
    } catch (e) { console.warn('Avisos:', e.message); }
  }
  res.json({ ok: true });
}));

// ---------- papelera ----------
async function softDelete(req, rec) {
  if (rec.deleted_at) return;
  if (!can(req.grants, 'delete', req.user, rec)) throw httpError(403, 'Sin permiso para borrar');
  await run(`UPDATE records SET deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ?`, req.user.id, rec.id);
  // sus subapartados (revisiones, documentos…) van con él: dejan de avisar y de contar en paneles e informes
  const kids = await run('UPDATE records SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?, deleted_with = ? WHERE parent_id = ? AND deleted_at IS NULL', req.user.id, rec.id, rec.id);
  const nk = Number(kids.changes ?? kids.affectedRows ?? 0);
  await audit(req, { entity: 'record', entityId: rec.id, action: 'delete', appId: req.appDef.id, companyId: req.companyId, summary: `Enviado a la papelera${nk ? ` (con ${nk} apartado${nk === 1 ? '' : 's'})` : ''}` });
}
async function restore(req, rec) {
  if (!rec.deleted_at) return;
  if (!can(req.grants, 'restore', req.user, rec)) throw httpError(403, 'Sin permiso para restaurar');
  await checkUnique(req, JSON.parse(rec.data), rec.id);
  await run(`UPDATE records SET deleted_at = NULL, deleted_by = NULL, deleted_with = NULL, updated_at = UTC_TIMESTAMP(), updated_by = ? WHERE id = ?`, req.user.id, rec.id);
  // vuelven los subapartados que se borraron con él (no los que ya estaban en la papelera antes)
  await run('UPDATE records SET deleted_at = NULL, deleted_by = NULL, deleted_with = NULL WHERE parent_id = ? AND deleted_with = ?', rec.id, rec.id);
  await audit(req, { entity: 'record', entityId: rec.id, action: 'restore', appId: req.appDef.id, companyId: req.companyId, summary: 'Restaurado desde la papelera' });
}
async function purge(req, rec) {
  if (!rec.deleted_at) throw httpError(400, 'Solo se pueden eliminar definitivamente registros de la papelera');
  if (!can(req.grants, 'purge', req.user, rec)) throw httpError(403, 'Sin permiso para eliminar definitivamente');
  await audit(req, { entity: 'record', entityId: rec.id, action: 'purge', appId: req.appDef.id, companyId: req.companyId,
    summary: `Eliminado definitivamente (Nº ${rec.number})`, changes: diff(auditView(req, JSON.parse(rec.data)), {}, pwKeysOf(req)) });
  const kids = (await all('SELECT id FROM records WHERE parent_id = ?', rec.id)).map((k) => k.id);
  for (const id of [...kids, rec.id]) await run('DELETE FROM share_links WHERE record_id = ?', id);
  if (kids.length) await run(`DELETE FROM records WHERE id IN (${kids.map(() => '?').join(',')})`, ...kids);
  await run('DELETE FROM records WHERE id = ?', rec.id);
}

router.delete('/:appKey/records/:id', wrap(async (req, res) => { const r = await getRecord(req, req.params.id); await tx(() => softDelete(req, r)); res.json({ ok: true }); }));
router.post('/:appKey/records/:id/restore', wrap(async (req, res) => { const r = await getRecord(req, req.params.id); await tx(() => restore(req, r)); res.json({ ok: true }); }));
router.delete('/:appKey/records/:id/purge', wrap(async (req, res) => { const r = await getRecord(req, req.params.id); await tx(() => purge(req, r)); res.json({ ok: true }); }));

/** Campos que se pueden cambiar en bloque: los comunes (no únicos ni identificadores de cada registro). */
const BULK_TYPES = ['text', 'textarea', 'number', 'decimal', 'miles', 'importe', 'date', 'datetime', 'select', 'multiselect', 'checkbox', 'user', 'group', 'center', 'lookup', 'color', 'url', 'email'];
const bulkable = (req, f) => f && BULK_TYPES.includes(f.type) && !f.unique_value && f.key !== req.appDef.title_field && !(f.options && f.options.readonly);
router.post('/:appKey/bulk', wrap(async (req, res) => {
  const { action } = req.body || {};
  const ids = Array.isArray((req.body || {}).ids) ? req.body.ids : [];
  if (action === 'set') { // cambiar un dato en varios registros a la vez (p. ej. el operador, el tipo de vehículo)
    const f = req.fields.find((x) => x.key === (req.body || {}).field);
    if (!bulkable(req, f)) throw httpError(400, 'Ese dato no se puede cambiar en bloque (es único o propio de cada registro)');
    const value = (req.body || {}).value;
    const groups = await companyGroups(req.companyId); const users = await activeUsers(); const centers = await companyCenters(req.companyId);
    let changed = 0, same = 0; const errors = [];
    for (const id of ids.slice(0, 1000)) {
      try {
        const rec = await getRecord(req, id);
        if (rec.deleted_at) throw new Error('está en la papelera');
        if (!can(req.grants, 'edit', req.user, rec)) throw new Error('sin permiso de edición');
        const before = JSON.parse(rec.data);
        const data = buildData(req, { [f.key]: value }, before, { users, groups, centerId: rec.center_id, centers });
        await checkLookups(req, data, before, rec.center_id);
        checkGroups(req, data, rec.center_id, groups);
        if (!rec.parent_id && !can(req.grants, 'edit', req.user, { center_id: rec.center_id, data })) throw new Error('sin permiso en esa casa');
        const did = await tx(() => updateRecord(req, rec, rec.center_id, data, `Cambio en bloque: ${f.label}`));
        if (did) { changed++; await safeRules(req, 'update', await getRecord(req, id), data, before); } else same++;
      } catch (e) { errors.push(`#${id}: ${e.message}`); }
    }
    return res.json({ ok: changed, same, errors });
  }
  if (action === 'center') { // pasar varios registros a otro centro (mismas comprobaciones que al editar uno)
    if (req.parentApp) throw httpError(400, 'Los subapartados van siempre en el centro de su registro');
    const raw = (req.body || {}).center_id;
    const centerId = raw ? Number(raw) : null;
    await checkCenter(req, centerId, 'edit');
    const groups = await companyGroups(req.companyId);
    let changed = 0, same = 0; const errors = [];
    for (const id of ids.slice(0, 1000)) {
      try {
        const rec = await getRecord(req, id);
        if (rec.deleted_at) throw new Error('está en la papelera');
        if (!can(req.grants, 'edit', req.user, rec)) throw new Error('sin permiso de edición');
        if (rec.center_id === centerId) { same++; continue; }
        if (req.appDef.transfers && rec.center_id && !req.user.is_superadmin) throw new Error('con traspasos: el centro de destino tiene que aceptarlo («Traspasar»)');
        const data = JSON.parse(rec.data);
        checkGroups(req, data, centerId, groups); // un grupo de otra sede no puede quedarse
        await tx(async () => {
          await updateRecord(req, rec, centerId, data, 'Cambio de centro en bloque');
          await run('UPDATE records SET center_id = ? WHERE parent_id = ?', centerId, rec.id);
        });
        changed++;
      } catch (e) { errors.push(`#${id}: ${e.message}`); }
    }
    return res.json({ ok: changed, same, errors });
  }
  const fn = { delete: softDelete, restore, purge }[action];
  if (!fn) throw httpError(400, 'Acción no válida');
  let ok = 0; const errors = [];
  for (const id of ids.slice(0, 1000)) {
    try { const r = await getRecord(req, id); await tx(() => fn(req, r)); ok++; } catch (e) { errors.push(`#${id}: ${e.message}`); }
  }
  res.json({ ok, errors });
}));

// ---------- imágenes ----------
router.get('/:appKey/records/:id/files/:fid', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id); // comprueba permisos sobre el registro
  const f = await get('SELECT name, mime, data, blob_hash FROM record_files WHERE id = ? AND record_id = ?', Number(req.params.fid), rec.id);
  if (!f) throw httpError(404, 'Archivo no encontrado');
  const content = f.blob_hash ? await storage.getFile(f.blob_hash) : Buffer.from(f.data || '', 'base64'); // (los antiguos, aún en la BD)
  res.setHeader('Content-Type', f.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // PDF e imágenes se abren en el navegador; el resto se descarga
  const inline = /^(application\/pdf|image\/)/.test(f.mime) && req.query.download !== '1';
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name || 'archivo')}`);
  if (FILE_CSP(f.mime)) res.setHeader('Content-Security-Policy', FILE_CSP(f.mime));
  res.setHeader('Cache-Control', 'private, max-age=86400'); // el id de una imagen no cambia de contenido
  res.send(content);
}));

// ---------- botones de acción: enviar por correo ----------
/** Sustituye {campo} por su valor legible (las contraseñas nunca se incluyen). */
async function renderTemplate(req, rec, tpl) {
  const data = JSON.parse(rec.data || '{}');
  const users = Object.fromEntries((await activeUsers()).map((u) => [u.id, u]));
  const vars = { numero: rec.number, app: req.appDef.name, centro: rec.center_name || '', fecha: String(rec.created_at).slice(0, 10), usuario: req.user.name };
  const groups = await groupsMap(req.companyId);
  const centers = Object.fromEntries((await companyCenters(req.companyId)).map((c) => [c.id, c]));
  const links = await resolveLinks(req, [rec]);
  for (const f of req.fields) if (f.type !== 'password') vars[f.key] = toText(f, data[f.key], users, groups, centers, links);
  return String(tpl || '').replace(/\{([a-z0-9_]+)\}/g, (m, k) => (k in vars ? String(vars[k] ?? '') : m));
}
// ---------- correo con diseño profesional (botón «Enviar por correo» del formulario) ----------
const escH = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const emailList = (v) => String(v || '').split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
/** Botón de correo del diseño del formulario. */
function emailButton(req) {
  let layout = {};
  try { layout = req.appDef.form_layout ? JSON.parse(req.appDef.form_layout) : {}; } catch { layout = {}; }
  const item = (layout.items || []).find((x) => x && x.button && x.button.id === req.params.bid);
  if (!item || item.button.action !== 'email') throw httpError(404, 'Acción no encontrada');
  return item.button;
}
/**
 * Centro desde el que se envía (cabecera y firma del correo): el centro de coste del usuario. Si tiene varios, el del
 * propio registro si es uno de ellos (si no, el primero de coste); si no tiene ninguno asignado, el centro del registro.
 * Con su dirección y los datos de contacto que tenga (teléfono, email, web…).
 */
async function senderCenter(req, rec) {
  const mine = await all(`SELECT DISTINCT c.* FROM user_assignments a JOIN centers c ON c.id = a.center_id AND c.deleted_at IS NULL AND c.active = 1
    WHERE a.user_id = ? AND a.company_id = ? ORDER BY c.code, c.name`, req.user.id, req.companyId || 0);
  const coste = mine.filter((c) => ['coste', 'ambos'].includes(c.kind));
  const pool = coste.length ? coste : mine;
  let c = pool.find((x) => x.id === rec.center_id) || pool[0];
  if (!c && rec.center_id) c = await get('SELECT * FROM centers WHERE id = ? AND deleted_at IS NULL', rec.center_id);
  if (!c) return null;
  // datos de contacto de los campos propios de los centros (teléfono, email, web)
  let extra = {}; try { extra = JSON.parse(c.extra || '{}'); } catch { extra = {}; }
  const ef = await all("SELECT `key`, label, type FROM entity_fields WHERE entity = 'centers' AND active = 1 AND type IN ('phone', 'email', 'url') ORDER BY sort, id");
  const V = require('../validators');
  const contact = ef.filter((f) => extra[f.key]).map((f) => ({ type: f.type, label: f.label, value: f.type === 'phone' ? V.phoneInfo(extra[f.key]).display : String(extra[f.key]) }));
  return { name: c.name, code: c.code || '', address: c.address || '', contact };
}
/**
 * Prepara el correo de un registro según el botón: destinatarios, asunto, mensaje, tabla con los campos elegidos,
 * HTML profesional (logo, datos, firma) y texto alternativo. `ov`: lo que el usuario cambia al revisarlo.
 */
async function buildEmail(req, rec, b, ov = {}) {
  const data = JSON.parse(rec.data || '{}');
  const company = req.companyId ? await get('SELECT name, cif, address, phone, email, logo FROM companies WHERE id = ?', req.companyId) : null;
  const appName = await require('../mailer').getSetting('app_name').catch(() => '') || 'Gestión de Aplicaciones';
  const to = ov.to !== undefined ? ov.to : [b.to_field ? data[b.to_field] : '', b.to_fixed].filter(Boolean).join(', ');
  const cc = ov.cc !== undefined ? ov.cc : (b.cc_fixed || '');
  const subject = ov.subject !== undefined ? String(ov.subject) : await renderTemplate(req, rec, b.subject || '{app} Nº {numero}');
  const defIntro = b.body !== undefined && b.body !== '' ? b.body : 'Buenos días:\n\nLe enviamos los datos de su solicitud.';
  const message = ov.message !== undefined ? String(ov.message) : await renderTemplate(req, rec, defIntro);
  const outro = await renderTemplate(req, rec, b.outro !== undefined ? b.outro : 'Quedamos a su disposición para cualquier consulta.\n\nUn cordial saludo.');
  // campos: los elegidos (en ese orden); los antiguos botones con texto propio no llevaban tabla
  const usable = req.fields.filter((f) => !['password', 'signature', 'image', 'file'].includes(f.type));
  const keys = Array.isArray(b.fields) ? b.fields : (b.body ? [] : usable.map((f) => f.key));
  const users = Object.fromEntries((await activeUsers()).map((u) => [u.id, u]));
  const groups = await groupsMap(req.companyId);
  const centers = Object.fromEntries((await companyCenters(req.companyId)).map((c) => [c.id, c]));
  const links = await resolveLinks(req, [rec]);
  const rows = [];
  if (b.show_number === true && keys.length) rows.push(['Nº', String(rec.number)]); // el Nº ya va en el asunto
  for (const k of keys) {
    const f = usable.find((x) => x.key === k); if (!f) continue;
    const v = toText(f, data[k], users, groups, centers, links);
    if ((v === '' || v === null || v === undefined) && b.skip_empty !== false) continue;
    const money = (n, dec) => `${Number(n).toLocaleString('es-ES', { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: 'always' })}${/€|eur|importe|precio|coste|valor/i.test(f.label) && f.type === 'decimal' ? ' €' : ''}`;
    rows.push([f.label, f.type === 'date' ? String(v).split('-').reverse().join('/') : f.type === 'datetime' ? String(v).replace(/^(\d{4})-(\d{2})-(\d{2})T?/, '$3/$2/$1 ').trim()
      : f.type === 'decimal' && v !== '' && !Number.isNaN(Number(v)) ? money(v, 2) : f.type === 'number' && v !== '' && !Number.isNaN(Number(v)) ? money(v, 0) : String(v ?? '')]);
  }
  const color = /^#[0-9a-f]{6}$/i.test(req.appDef.color || '') ? req.appDef.color : '#4f46e5';
  const logo = company && company.logo && company.logo.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/);
  const nl2br = (t) => escH(t).replace(/\r?\n/g, '<br>');
  const center = await senderCenter(req, rec);
  // firma: quien envía, su centro (o la empresa) y sus datos de contacto
  const sender = [b.sign_name ? req.user.name : '', center ? `${center.name}${company ? ` · ${company.name}` : ''}` : (company ? company.name : '')].filter(Boolean);
  const contact = center ? [center.address, ...center.contact.map((x) => x.value)].filter(Boolean).join(' · ')
    : company ? [company.phone, company.email, company.address].filter(Boolean).join(' · ') : '';
  const plain = b.style === 'plain';
  const html = plain ? null : `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;padding:0;background:#f3f4f8;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#1c2233">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f8;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e3e6ee">
<tr><td style="height:5px;background:${color}"></td></tr>
<tr><td style="padding:22px 28px 6px">
  <table role="presentation" width="100%"><tr>
    <td style="vertical-align:middle">${logo ? `<img src="cid:logo@erp" alt="${escH(company.name)}" style="max-height:48px;max-width:180px;display:block">` : `<div style="font-size:18px;font-weight:700">${escH(company ? company.name : appName)}</div>`}</td>
    <td style="text-align:right;vertical-align:middle;font-size:12px;line-height:1.5;color:#6b7386">${center
      ? `<b style="font-size:14px;color:#1c2233">${escH(center.name)}</b>${center.code ? ` <span style="color:#8a91a3">(${escH(center.code)})</span>` : ''}${center.address ? `<br>${escH(center.address)}` : ''}${center.contact.length ? `<br>${center.contact.map((x) => escH(x.value)).join(' · ')}` : ''}`
      : `${escH(req.appDef.name)}<br><b style="font-size:15px;color:#1c2233">Nº ${escH(rec.number)}</b>`}</td>
  </tr></table>
</td></tr>

<tr><td style="padding:10px 28px 0"><h1 style="margin:0;font-size:19px;line-height:1.3;color:#1c2233">${escH(subject)}</h1></td></tr>
<tr><td style="padding:14px 28px 4px;font-size:14px;line-height:1.6">${nl2br(message)}</td></tr>
${rows.length ? `<tr><td style="padding:10px 28px 4px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13.5px;border:1px solid #e3e6ee;border-radius:8px">
  ${rows.map(([l, v], i) => `<tr style="background:${i % 2 ? '#ffffff' : '#f8f9fc'}"><td style="padding:9px 12px;color:#6b7386;width:38%;vertical-align:top;border-bottom:1px solid #eef0f4">${escH(l)}</td><td style="padding:9px 12px;font-weight:600;vertical-align:top;border-bottom:1px solid #eef0f4">${nl2br(v)}</td></tr>`).join('')}
  </table></td></tr>` : ''}
${outro ? `<tr><td style="padding:14px 28px 4px;font-size:14px;line-height:1.6">${nl2br(outro)}</td></tr>` : ''}
<tr><td style="padding:14px 28px 22px;font-size:13px;line-height:1.5;color:#1c2233"><b>${escH(sender[0] || '')}</b>${sender[1] ? `<br><span style="color:#6b7386">${escH(sender[1])}</span>` : ''}${contact ? `<br><span style="color:#6b7386">${escH(contact)}</span>` : ''}</td></tr>
<tr><td style="padding:12px 28px;background:#f8f9fc;border-top:1px solid #eef0f4;font-size:11px;color:#8a91a3">${company ? `${escH(company.name)}${company.cif ? ` · CIF ${escH(company.cif)}` : ''}` : `Mensaje enviado desde ${escH(appName)}`}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [message, rows.length ? rows.map(([l, v]) => `${l}: ${v}`).join('\n') : '', outro, [sender.join(' · '), contact].filter(Boolean).join('\n')].filter(Boolean).join('\n\n');
  const files = Array.isArray(b.files) && b.files.length
    ? await all(`SELECT id, name, size FROM app_files WHERE app_id = ? AND deleted_at IS NULL AND id IN (${b.files.map(() => '?').join(',')})`, req.appDef.id, ...b.files.map((x) => Number(x.id || x)))
    : [];
  const parteName = `${req.appDef.name}_${rec.number}`.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9_-]+/g, '_') + '.pdf';
  // PDF de una plantilla (p. ej. «Certificado de donación»): lo dibuja el navegador, como el parte
  const tp = b.template_id ? await get('SELECT id, name FROM app_templates WHERE id = ? AND app_id = ? AND deleted_at IS NULL', b.template_id, req.appDef.id) : null;
  const tpl = tp ? { id: tp.id, name: tp.name, filename: `${tp.name}_${rec.number}`.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9_-]+/g, '_') + '.pdf' } : null;
  return { to, cc, subject, message, html, text, files, parte: b.attach_pdf !== false ? parteName : null, tpl, logo, rows };
}
/** Membrete del parte (impresión y PDF): empresa con su CIF y el centro de coste de quien lo imprime (como en el correo). */
/**
 * Código QR de un registro: { url, pin } o la imagen (?img=1). Si el registro aún no tiene (el campo se añadió después),
 * se le genera ahora.
 */
router.get('/:appKey/records/:id/qr/:field', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id);
  const f = req.fields.find((x) => x.key === req.params.field && x.type === 'qr');
  if (!f) throw httpError(404, 'Campo no encontrado');
  const qr = require('../qr');
  const data = JSON.parse(rec.data || '{}');
  const v = qr.fill(f, data[f.key]);
  if (JSON.stringify(v) !== JSON.stringify(data[f.key])) {
    data[f.key] = v;
    await run('UPDATE records SET data = ?, search_text = NULL WHERE id = ?', JSON.stringify(data), rec.id);
    await qr.index(rec.id, req.fields, data);
  }
  // anulado (Seguridad › Enlaces activos): sin página pública hasta que se active con un código nuevo
  if (v.disabled) { if (req.query.img || req.query.plan) throw httpError(409, 'El código QR está anulado. Ábrelo en la ficha y pulsa «Activar con un código nuevo».'); return res.json({ disabled: true, disabled_at: v.disabled_at || null }); }
  const url = await qr.urlFor(req, v.token);
  if (req.query.img) { res.setHeader('Content-Type', 'image/png'); res.setHeader('Cache-Control', 'private, max-age=300'); return res.send(await qr.png(url)); }
  // para la pegatina: la próxima revisión (si tiene revisiones con «próxima») y el logo de la empresa
  const co = rec.company_id ? await get('SELECT name, phone, (logo IS NOT NULL) has_logo FROM companies WHERE id = ?', rec.company_id) : null;
  res.json({ url, pin: v.pin || '', protect: !!f.options.protect, inputs: qr.inputFields(req.fields, f).map((x) => x.label),
    plan: req.query.plan ? await qr.maintenancePlan(rec, req.appDef, req.fields, data) : undefined,
    company: co ? { name: co.name, phone: co.phone, logo: co.has_logo ? `/api/public/qr/${v.token}/logo` : null } : null });
}));
/**
 * Datos enviados desde el código QR (p. ej. los km que escribe el conductor): los pendientes y los últimos resueltos,
 * con el valor que tiene ahora el registro y avisos (menos km que ahora, un salto muy grande).
 */
async function qrInputsOut(req, rec) {
  const data = JSON.parse(rec.data || '{}');
  const rows = await all(`SELECT q.*, u.name resolved_by_name FROM qr_inputs q LEFT JOIN users u ON u.id = q.resolved_by
    WHERE q.record_id = ? AND (q.status = 'pending' OR q.resolved_at > UTC_TIMESTAMP() - INTERVAL 90 DAY) ORDER BY q.status = 'pending' DESC, q.id DESC LIMIT 30`, rec.id);
  const { toText } = require('../fields');
  return rows.map((q) => {
    const vals = JSON.parse(q.data || '{}');
    return { id: q.id, status: q.status, created_at: q.created_at, sender: q.sender, note: q.note, response: q.response, resolved_at: q.resolved_at, resolved_by_name: q.resolved_by_name,
      applied: q.applied ? JSON.parse(q.applied) : null,
      items: Object.entries(vals).map(([k, v]) => {
        const f = req.fields.find((x) => x.key === k);
        if (!f) return null;
        const cur = data[k];
        const num = ['number', 'miles', 'decimal', 'importe'].includes(f.type);
        const warn = num && Number(cur) && Number(v) < Number(cur) ? (/kil[oó]metro|^km$/i.test(f.key + ' ' + f.label) ? `Es menos que lo que hay ahora (${toText(f, cur)}): no se puede aceptar así; corrígelo o recházalo` : `Es menos que lo que hay ahora (${toText(f, cur)})`)
          : num && /kil[oó]metro|^km$/i.test(f.key + ' ' + f.label) && Number(cur) && Number(v) - Number(cur) > 100000 ? `Son ${(Number(v) - Number(cur)).toLocaleString('es-ES')} km más que ahora: revísalo` : '';
        return { key: k, label: f.label, type: f.type, value: v, current: cur ?? null, current_text: cur == null || cur === '' ? '' : String(toText(f, cur) ?? ''), warn };
      }).filter(Boolean) };
  });
}
router.get('/:appKey/records/:id/qr-inputs', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id);
  res.json({ can_edit: !rec.deleted_at && can(req.grants, 'edit', req.user, rec), items: await qrInputsOut(req, rec) });
}));
/** Aceptar (se aplican al registro, con lo que corrija quien lo revisa) o rechazar un dato enviado desde el QR. */
router.post('/:appKey/records/:id/qr-inputs/:iid/:action(accept|reject)', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id);
  if (rec.deleted_at) throw httpError(400, 'El registro está en la papelera');
  if (!can(req.grants, 'edit', req.user, rec)) throw httpError(403, 'Solo quien puede editar el registro puede confirmar estos datos');
  const q = await get("SELECT * FROM qr_inputs WHERE id = ? AND record_id = ? AND status = 'pending'", Number(req.params.iid), rec.id);
  if (!q) throw httpError(404, 'Ese dato ya no está pendiente (lo ha revisado otra persona)');
  const response = String((req.body || {}).note || '').trim().slice(0, 500);
  const sent = JSON.parse(q.data || '{}');
  const fieldsOk = Object.keys(sent).filter((k) => req.fields.some((f) => f.key === k && !(f.options && f.options.readonly)));
  if (req.params.action === 'reject') {
    await run("UPDATE qr_inputs SET status = 'rejected', response = ?, resolved_by = ?, resolved_at = UTC_TIMESTAMP() WHERE id = ?", response || null, req.user.id, q.id);
    await audit(req, { entity: 'record', entityId: rec.id, action: 'update', appId: req.appDef.id, companyId: req.companyId,
      summary: `Dato enviado desde el QR rechazado (${fieldsOk.map((k) => req.fields.find((f) => f.key === k).label).join(', ')})${response ? `: ${response}` : ''}` });
  } else {
    // lo que se aplica: lo enviado o lo que haya corregido quien lo revisa (solo esos mismos campos)
    const fix = (req.body && typeof req.body.values === 'object' && req.body.values) || {};
    const input = Object.fromEntries(fieldsOk.map((k) => [k, k in fix ? fix[k] : sent[k]]));
    const before = JSON.parse(rec.data);
    const data = buildData(req, input, before, { users: await activeUsers(), groups: await companyGroups(req.companyId), centerId: rec.center_id, centers: await companyCenters(req.companyId) });
    // los km no pueden bajar (p. ej. si mientras tanto se han guardado más en la ficha o en una revisión)
    const floor = await require('../qr').kmFloor(rec, req.appDef, req.fields, before);
    if (floor && fieldsOk.includes(floor.field.key) && (Number(data[floor.field.key]) || 0) < floor.min) {
      throw httpError(400, `No se pueden guardar menos kilómetros de los que ya tenía (${floor.min.toLocaleString('es-ES', { useGrouping: 'always' })} km). Corrígelo o recházalo.`);
    }
    await tx(async () => {
      await updateRecord(req, rec, rec.center_id, data, `Dato enviado desde el QR, confirmado por ${req.user.name}`);
      await run("UPDATE qr_inputs SET status = 'accepted', applied = ?, response = ?, resolved_by = ?, resolved_at = UTC_TIMESTAMP() WHERE id = ?",
        JSON.stringify(Object.fromEntries(fieldsOk.map((k) => [k, data[k]]))), response || null, req.user.id, q.id);
    });
    await safeRules(req, 'update', await getRecord(req, rec.id), data, before);
  }
  // sin pendientes: los avisos de la campana de ese registro quedan leídos para todos
  const left = Number((await get("SELECT COUNT(*) c FROM qr_inputs WHERE record_id = ? AND status = 'pending'", rec.id)).c);
  if (!left) await run("UPDATE notifications SET read_at = UTC_TIMESTAMP() WHERE kind = 'qr' AND record_id = ? AND read_at IS NULL", rec.id);
  res.json({ ok: true, pending: left });
}));
router.get('/:appKey/records/:id/letterhead', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id);
  const company = req.companyId ? await get('SELECT id, name, cif, address, phone, email, (logo IS NOT NULL) has_logo FROM companies WHERE id = ?', req.companyId) : null;
  res.json({ company, center: await senderCenter(req, rec) });
}));
/** Vista previa del correo (para revisarlo antes de enviarlo). */
router.post('/:appKey/records/:id/action/:bid/preview', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id);
  const b = emailButton(req);
  if (!can(req.grants, 'email', req.user, rec)) throw httpError(403, 'Tu rol no tiene permiso para enviar por correo en esta aplicación');
  const e = await buildEmail(req, rec, b, req.body || {});
  // en la vista previa el logo va incrustado (en el correo, como imagen adjunta)
  const html = e.html && e.logo ? e.html.replace('cid:logo@erp', `data:${e.logo[1]};base64,${e.logo[2]}`) : e.html;
  res.json({ to: e.to, cc: e.cc, subject: e.subject, message: e.message, html, text: e.text, files: e.files, parte: e.parte, tpl: e.tpl, review: b.review !== false });
}));
/**
 * Acción «Pasar a otra aplicación» (p. ej. en Pre-ingresos, «Dar ingreso»): busca el registro de destino (por el campo
 * de enlace o por DNI…) y si no existe lo crea; copia los datos que tienen la misma clave en las dos apps (los que vienen
 * rellenos actualizan los que ya tenía: p. ej. el estado civil); opcionalmente añade un registro en un subapartado del
 * destino (el ingreso, con su fecha, casa…); y deja el origen enlazado y con los valores indicados (Estado = Ingresado).
 * Usa los permisos del usuario en cada app.
 */
const COPY_TYPES = ['text', 'textarea', 'number', 'decimal', 'miles', 'importe', 'date', 'datetime', 'email', 'phone', 'url', 'select', 'multiselect', 'checkbox', 'docid', 'center', 'color', 'iban', 'lookup', 'user'];
/**
 * Al aceptar un traspaso: en los subapartados con «uno abierto a la vez» (p. ej. Estancias) se cierra el abierto y se
 * abre otro en el centro de destino. Qué se pone lo dicen las opciones de cada campo:
 * on_transfer_close / on_transfer_open = valor o {hoy}, {ahora}, {destino}, {origen}, {copiar}.
 */
async function transferOpenChildren(req, recordId, fromCenter, toCenter) {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const hm = now.toTimeString().slice(0, 5);
  const tok = (v, old, f) => (v === '{hoy}' ? day : v === '{ahora}' ? (f.type === 'datetime' ? `${day}T${hm}` : hm) : v === '{destino}' ? toCenter
    : v === '{origen}' ? fromCenter : v === '{copiar}' ? old[f.key] : v);
  for (const child of await all('SELECT * FROM apps WHERE parent_app_id = (SELECT app_id FROM records WHERE id = ?) AND single_open = 1 AND active = 1', recordId)) {
    const C = await asApp(req, child);
    const rows = await all('SELECT * FROM records WHERE app_id = ? AND parent_id = ? AND deleted_at IS NULL ORDER BY id DESC', child.id, recordId);
    const open = rows.find((r) => isOpenData(child, JSON.parse(r.data || '{}')));
    if (!open) continue;
    const old = JSON.parse(open.data || '{}');
    const ctx = { users: await activeUsers(), groups: await companyGroups(req.companyId), centerId: toCenter, centers: await companyCenters(req.companyId) };
    const closeVals = {}; const openVals = {};
    for (const f of C.fields) {
      if (f.options.on_transfer_close !== undefined) closeVals[f.key] = tok(f.options.on_transfer_close, old, f);
      if (f.options.on_transfer_open !== undefined) openVals[f.key] = tok(f.options.on_transfer_open, old, f);
    }
    if (!Object.keys(closeVals).length) continue;
    const dest = await get('SELECT name FROM centers WHERE id = ?', toCenter);
    await updateRecord(C, open, toCenter, buildData(C, closeVals, old, ctx), `Traspaso a ${dest ? dest.name : 'otro centro'}: ${child.name.toLowerCase().replace(/s$/, '')} cerrada`);
    if (Object.keys(openVals).length) {
      const data = buildData(C, openVals, {}, ctx);
      await insertRecord(C, toCenter, data, `Traspaso desde otro centro: ${child.name.toLowerCase().replace(/s$/, '')} nueva`, recordId);
    }
  }
}
async function asApp(req, app) {
  const r = Object.create(req);
  r.appDef = app; r.fields = await appFields(app.id); r.linkInfo = {};
  r.parentApp = app.parent_app_id ? await get('SELECT * FROM apps WHERE id = ?', app.parent_app_id) : null;
  r.grants = await grantsFor(req.user, req.companyId, permAppId(app)); r.parentGrants = undefined;
  return r;
}
function layoutButton(req, action) {
  let layout = {};
  try { layout = req.appDef.form_layout ? JSON.parse(req.appDef.form_layout) : {}; } catch { layout = {}; }
  const item = (layout.items || []).find((x) => x && x.button && x.button.id === req.params.bid);
  if (!item || item.button.action !== action) throw httpError(404, 'Acción no encontrada');
  return item.button;
}
router.post('/:appKey/records/:id/convert/:bid', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id);
  if (rec.deleted_at) throw httpError(400, 'El registro está en la papelera');
  const b = layoutButton(req, 'convert');
  if (!can(req.grants, 'edit', req.user, rec)) throw httpError(403, 'Sin permiso de edición');
  const target = await get('SELECT * FROM apps WHERE `key` = ? AND active = 1 AND parent_app_id IS NULL', b.target);
  if (!target) throw httpError(400, 'La aplicación de destino no existe');
  const T = await asApp(req, target);
  const childApp = b.child ? await get('SELECT * FROM apps WHERE `key` = ? AND active = 1 AND parent_app_id = ?', b.child, target.id) : null;
  const C = childApp ? await asApp(req, childApp) : null;
  const src = JSON.parse(rec.data || '{}');
  const empty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
  /** Datos del origen con la misma clave y tipo que en el destino (solo los rellenos). */
  const pickFor = (fields) => {
    const o = {};
    for (const tf of fields) {
      const sf = req.fields.find((x) => x.key === tf.key);
      if (!sf || sf.type !== tf.type || !COPY_TYPES.includes(tf.type) || empty(src[tf.key])) continue;
      if (tf.type === 'lookup' && (sf.options.list !== tf.options.list)) continue;
      const ch = (tf.options.choices || []).map((c) => String(c).toLowerCase());
      if (tf.type === 'select' && ch.length && !ch.includes(String(src[tf.key]).toLowerCase())) continue;
      if (tf.type === 'multiselect' && ch.length) { const v = (Array.isArray(src[tf.key]) ? src[tf.key] : []).filter((x) => ch.includes(String(x).toLowerCase())); if (v.length) o[tf.key] = v; continue; }
      o[tf.key] = src[tf.key];
    }
    return o;
  };
  // centro del destino: el del campo indicado (p. ej. «Centro asignado») o el del propio registro
  const cf = b.center_field && req.fields.find((x) => x.key === b.center_field && x.type === 'center');
  const centerId = cf && src[cf.key] ? Number(src[cf.key]) : rec.center_id;
  // ¿ya existe? por el campo de enlace del origen o por los campos de búsqueda (DNI…)
  let existing = null, by = '';
  const lf = b.link_field && req.fields.find((x) => x.key === b.link_field && x.type === 'link');
  if (lf && src[lf.key]) { existing = await get(`SELECT * FROM records WHERE id = ? AND app_id = ? AND ${coEq(target)} AND deleted_at IS NULL`, Number(src[lf.key]), target.id, req.companyId); by = 'enlace'; }
  for (const mk of (b.match || [])) {
    if (existing) break;
    if (!/^[a-z][a-z0-9_]*$/.test(mk) || empty(src[mk]) || !T.fields.some((x) => x.key === mk)) continue;
    const norm = (s) => String(s).toUpperCase().replace(/[\s.-]/g, '');
    existing = await get(`SELECT * FROM records WHERE app_id = ? AND ${coEq(target)} AND deleted_at IS NULL
      AND REPLACE(REPLACE(REPLACE(UPPER(JSON_VALUE(data, '$.${mk}')), ' ', ''), '-', ''), '.', '') = ? ORDER BY id DESC LIMIT 1`, target.id, req.companyId, norm(src[mk]));
    if (existing) by = (req.fields.find((x) => x.key === mk) || {}).label || mk;
  }
  const users = await activeUsers();
  const ctxFor = async (cid) => ({ users, groups: await companyGroups(req.companyId), centerId: cid, centers: await companyCenters(req.companyId) });
  const out = { app: target.key, app_name: target.name, created: !existing, by };
  await tx(async () => {
    const vals = pickFor(T.fields);
    for (const s of b.target_sets || []) {
      if (!T.fields.some((x) => x.key === s.field) || (s.if_empty && !empty(vals[s.field]))) continue;
      vals[s.field] = s.value === '{hoy}' ? new Date().toISOString().slice(0, 10) : s.value;
    }
    if (existing) {
      if (!can(T.grants, 'edit', req.user, existing)) throw httpError(403, `No tienes permiso para modificar ${target.name} Nº ${existing.number}`);
      // p. ej. dar ingreso a quien sigue en programa: primero hay que darle de baja
      if (b.block_open && target.status_field && isOpenData(target, JSON.parse(existing.data || '{}'))) {
        throw httpError(409, `${target.name} Nº ${existing.number} sigue abierta (${JSON.parse(existing.data || '{}')[target.status_field] || 'en curso'}): ponle antes la fecha de baja`);
      }
      const cid = centerId || existing.center_id;
      if (cid !== existing.center_id && !can(T.grants, 'edit', req.user, { center_id: cid })) throw httpError(403, `No tienes permiso en el centro de destino de ${target.name}`);
      const data = buildData(T, vals, JSON.parse(existing.data || '{}'), await ctxFor(cid));
      checkHouse(T, 'edit', cid, data, T.grants);
      await checkUnique(T, data, existing.id);
      await updateRecord(T, existing, cid, data, `Actualizado desde ${req.appDef.name} Nº ${rec.number}`);
      if (cid !== existing.center_id) await run('UPDATE records SET center_id = ? WHERE parent_id = ?', cid, existing.id);
      out.id = existing.id; out.number = existing.number;
    } else {
      if (!can(T.grants, 'create', req.user, { center_id: centerId })) throw httpError(403, `No tienes permiso para dar de alta en ${target.name} en ese centro`);
      const data = buildData(T, vals, {}, await ctxFor(centerId));
      checkHouse(T, 'create', centerId, data, T.grants);
      await checkUnique(T, data);
      out.id = await insertRecord(T, centerId, data, `Alta desde ${req.appDef.name} Nº ${rec.number}`);
      out.number = (await get('SELECT number FROM records WHERE id = ?', out.id)).number;
    }
    if (C) {
      const parent = await get('SELECT * FROM records WHERE id = ?', out.id);
      if (!can(C.grants, 'create', req.user, { center_id: parent.center_id, created_by: parent.created_by })) throw httpError(403, `No tienes permiso para añadir en ${childApp.name}`);
      const cvals = pickFor(C.fields);
      // valores de la estancia que no vengan del origen (p. ej. Situación = En curso; fecha de ingreso = hoy si no se indicó)
      for (const s of b.child_sets || []) if (C.fields.some((x) => x.key === s.field) && empty(cvals[s.field])) cvals[s.field] = s.value === '{hoy}' ? new Date().toISOString().slice(0, 10) : s.value;
      const cdata = buildData(C, cvals, {}, await ctxFor(parent.center_id));
      await checkUnique(C, cdata);
      const cid = await insertRecord(C, parent.center_id, cdata, `Alta desde ${req.appDef.name} Nº ${rec.number}`, parent.id);
      out.child = { app: childApp.key, app_name: childApp.name, id: cid, number: (await get('SELECT number FROM records WHERE id = ?', cid)).number };
    }
    // el origen queda enlazado y con los valores de la acción (p. ej. Estado = Ingresado)
    const upd = {};
    if (lf) upd[lf.key] = out.id;
    for (const s of b.sets || []) if (req.fields.some((x) => x.key === s.field)) upd[s.field] = s.value;
    if (Object.keys(upd).length) {
      const sdata = buildData(req, upd, src, await ctxFor(rec.center_id));
      await updateRecord(req, rec, rec.center_id, sdata, `${b.label}: ${target.name} Nº ${out.number}`);
    }
  });
  res.json(out);
}));

router.post('/:appKey/records/:id/action/:bid', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id);
  const b = emailButton(req);
  if (!can(req.grants, 'email', req.user, rec)) throw httpError(403, 'Tu rol no tiene permiso para enviar por correo en esta aplicación');
  const body = req.body || {};
  const ov = {};
  // al revisarlo se pueden cambiar destinatarios, asunto y mensaje
  for (const k of ['to', 'cc', 'subject', 'message']) if (typeof body[k] === 'string') ov[k] = body[k].slice(0, k === 'message' ? 5000 : 500);
  const e = await buildEmail(req, rec, b, ov);
  const to = emailList(e.to); const cc = emailList(e.cc);
  if (!to.length) throw httpError(400, 'El registro no tiene email de destino');
  const bad = [...to, ...cc].find((x) => !EMAIL_RE.test(x));
  if (bad) throw httpError(400, `Dirección de correo no válida: ${bad}`);
  if (to.length + cc.length > 20) throw httpError(400, 'Demasiados destinatarios (máx. 20)');
  const attachments = [];
  const pdfOf = (b64, what) => {
    const buf = Buffer.from(String(b64 || '').replace(/^data:application\/pdf;base64,/, ''), 'base64');
    if (buf.subarray(0, 5).toString() !== '%PDF-' || buf.length > 15 * 1024 * 1024) throw httpError(400, `${what} no es un PDF válido (o supera 15 MB)`);
    return buf;
  };
  // 1) el parte en PDF (generado en el navegador con el diseño de la impresión)
  if (e.parte && body.pdf && body.include_parte !== false) attachments.push({ filename: e.parte, content: pdfOf(body.pdf, 'El parte'), contentType: 'application/pdf' });
  // 1 bis) el PDF de la plantilla del botón (p. ej. el certificado de donación)
  if (e.tpl && body.tpl_pdf && body.include_tpl !== false) attachments.push({ filename: e.tpl.filename, content: pdfOf(body.tpl_pdf, `«${e.tpl.name}»`), contentType: 'application/pdf' });
  // 2) PDF fijos del botón (los que el usuario deja marcados)
  const keep = Array.isArray(body.files) ? body.files.map(Number) : e.files.map((f) => f.id);
  for (const f of e.files.filter((x) => keep.includes(x.id))) {
    const row = await get('SELECT name, data, blob_hash FROM app_files WHERE id = ?', f.id);
    attachments.push({ filename: row.name, content: row.blob_hash ? await storage.getFile(row.blob_hash) : row.data, contentType: 'application/pdf' });
  }
  // 3) PDF añadidos en el momento
  for (const x of (Array.isArray(body.extra) ? body.extra : []).slice(0, 5)) {
    attachments.push({ filename: String(x.name || 'documento.pdf').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 200), content: pdfOf(x.data, `«${x.name}»`), contentType: 'application/pdf' });
  }
  if (attachments.reduce((a, x) => a + x.content.length, 0) > 20 * 1024 * 1024) throw httpError(400, 'Los adjuntos superan 20 MB en total');
  if (e.html && e.logo) attachments.push({ filename: 'logo', content: Buffer.from(e.logo[2], 'base64'), contentType: e.logo[1], cid: 'logo@erp' });
  await sendMail({ to: to.join(', '), cc: cc.join(', '), replyTo: req.user.email, subject: e.subject, text: e.text, html: e.html, attachments, companyId: rec.company_id || req.companyId });
  const pdfs = attachments.filter((a) => !a.cid).map((a) => a.filename);
  await audit(req, { entity: 'record', entityId: rec.id, action: 'email', appId: req.appDef.id, companyId: req.companyId,
    summary: `Correo «${b.label}» enviado a ${to.join(', ')}${cc.length ? ` (CC ${cc.join(', ')})` : ''}${pdfs.length ? ` con ${pdfs.length} PDF (${pdfs.join(', ')})` : ''}` });
  res.json({ ok: true, to: to.join(', '), attachments: pdfs });
}));

// ---------- historial ----------
router.get('/:appKey/records/:id/history', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id);
  if (!can(req.grants, 'view_history', req.user, rec)) throw httpError(403, 'Sin permiso para ver el historial');
  const rows = await all(`SELECT id, ts, user_name, action, summary, changes, ip FROM audit_log WHERE entity = 'record' AND entity_id = ? ORDER BY id DESC`, rec.id);
  res.json(rows.map((r) => ({ ...r, changes: r.changes ? JSON.parse(r.changes) : [] })));
}));

// ---------- contraseñas ----------
function passwordField(req, key) {
  const f = req.fields.find((x) => x.key === key && x.type === 'password');
  if (!f) throw httpError(400, 'Campo de contraseña no válido');
  return f;
}
router.get('/:appKey/records/:id/password/:field', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id);
  const f = passwordField(req, req.params.field);
  if (!can(req.grants, 'view_passwords', req.user, rec)) throw httpError(403, 'Sin permiso para ver contraseñas');
  const value = decryptOrFail(JSON.parse(rec.data)[f.key]);
  await audit(req, { entity: 'record', entityId: rec.id, action: 'reveal', appId: req.appDef.id, companyId: req.companyId, summary: `Contraseña consultada: ${f.label}` });
  res.json({ value });
}));

router.post('/:appKey/records/:id/share', wrap(async (req, res) => {
  const rec = await getRecord(req, req.params.id);
  if (rec.deleted_at) throw httpError(400, 'El registro está en la papelera');
  const f = passwordField(req, (req.body || {}).field);
  if (!can(req.grants, 'share_passwords', req.user, rec)) throw httpError(403, 'Sin permiso para enviar contraseñas');
  const { channel, to = '', hours = 24, include_plain = false, max_views = 1 } = req.body;
  const data = JSON.parse(rec.data);
  const secret = decryptOrFail(data[f.key]);
  if (!secret) throw httpError(400, 'La contraseña está vacía');
  const title = data[req.appDef.title_field] || `Nº ${rec.number}`;
  const code = shortCode(10);
  const h = Math.min(Math.max(Number(hours) || 24, 1), 24 * 30);
  await run(`INSERT INTO share_links (code, record_id, field_key, created_by, expires_at, max_views) VALUES (?,?,?,?,?,?)`,
    code, rec.id, f.key, req.user.id, sqlDate(Date.now() + h * 3600e3), Math.min(Math.max(Number(max_views) || 1, 1), 20));
  const link = `${await publicUrl(req)}/s/${code}`;
  const text = include_plain
    ? `${req.appDef.name} · ${title}\n${f.label}: ${secret}`
    : `${req.appDef.name} · ${title}\nConsulta "${f.label}" en este enlace de un solo uso (caduca en ${h} h):\n${link}`;
  const result = { code, link, expires_hours: h, text };
  if (channel === 'email') {
    if (!to) throw httpError(400, 'Indica el email de destino');
    await sendMail({ to, subject: `${req.appDef.name}: ${title}`, text, companyId: rec.company_id || req.companyId });
    result.sent = true;
  } else if (channel === 'whatsapp') {
    result.url = `https://wa.me/${String(to).replace(/[^\d]/g, '')}?text=${encodeURIComponent(text)}`;
  } else if (channel === 'sms') {
    result.url = `sms:${String(to).replace(/[^\d+]/g, '')}?body=${encodeURIComponent(text)}`;
  }
  await audit(req, { entity: 'record', entityId: rec.id, action: 'share', appId: req.appDef.id, companyId: req.companyId,
    summary: `Contraseña "${f.label}" compartida por ${channel || 'enlace'}${to ? ' a ' + to : ''}${include_plain ? ' (en claro)' : ' (enlace de un solo uso)'}` });
  res.json(result);
}));

// ---------- exportación ----------
async function exportRows(req) {
  const { where, params, order } = await listQuery(req, req.query, 'export');
  const ids = req.query.ids ? String(req.query.ids).split(',').map(Number).filter(Boolean) : null;
  let rows = await all(`${SELECT_REC} WHERE ${where} ORDER BY ${order}, r.id DESC`, ...params);
  if (ids) rows = rows.filter((r) => ids.includes(r.id));
  return rows;
}
async function sendSheet(res, name, header, matrix, format, numFmts = []) {
  const fname = `${name}_${new Date().toISOString().slice(0, 10)}`;
  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}.csv"`);
    return res.send('﻿' + toCSV([header, ...matrix], ';'));
  }
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(name.slice(0, 31));
  ws.addRow(header).font = { bold: true };
  matrix.forEach((r) => ws.addRow(r));
  ws.columns.forEach((c, i) => { c.width = Math.min(Math.max(String(header[i] || '').length + 4, 12), 50); if (numFmts[i]) c.numFmt = numFmts[i]; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: header.length } };
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${fname}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
}

router.get('/:appKey/export', wrap(async (req, res) => {
  const multi = req.query.companies === 'all' && req.companies && req.companies.length > 1; // todas mis empresas
  if (!multi && !req.grants.export.length) throw httpError(403, 'Sin permiso de exportación');
  const rows = await exportRows(req);
  if (multi && !req.scopeCompanies.length) throw httpError(403, 'Sin permiso de exportación');
  const gOf = (r) => (req.grantsByCompany && req.grantsByCompany[r.company_id]) || req.grants;
  const withPw = req.query.passwords === '1' && (multi ? Object.values(req.grantsByCompany).some((g) => g.view_passwords.length) : req.grants.view_passwords.length > 0);
  const users = Object.fromEntries((await activeUsers()).map((u) => [u.id, u]));
  const cids = multi ? req.scopeCompanies : [req.companyId];
  const groups = {}; const centersById = {};
  for (const cid of cids) { Object.assign(groups, await groupsMap(cid)); for (const c of await companyCenters(cid)) centersById[c.id] = c; }
  const fields = req.fields.filter((f) => f.type !== 'password' || withPw);
  const links = await resolveLinks(req, rows);
  const header = ['Nº', ...(multi ? ['Empresa'] : []), ...(req.parentApp ? [req.parentApp.name] : []), 'Centro', ...fields.map((f) => f.label), 'Creado', 'Modificado', 'Estado del registro'];
  const matrix = rows.map((r) => {
    const d = JSON.parse(r.data);
    const rowCanPw = withPw && can(gOf(r), 'view_passwords', req.user, r);
    return [r.number, ...(multi ? [r.company_name || ''] : []), ...(req.parentApp ? [parentTitle(req, r) || (r.parent_number ? `Nº ${r.parent_number}` : '')] : []), r.center_code || r.center_name || '',
      ...fields.map((f) => (f.type === 'password' ? (rowCanPw ? decryptSafe(d[f.key], 'alguna contraseña de la exportación') : '')
        : ['miles', 'importe'].includes(f.type) && req.query.format !== 'csv' && d[f.key] !== '' && d[f.key] != null && Number.isFinite(Number(d[f.key])) ? Number(d[f.key]) // en Excel, número con formato
          : toText(f, d[f.key], users, groups, centersById, links))),
      r.created_at, r.updated_at, r.deleted_at ? 'BORRADO' : 'Activo'];
  });
  await audit(req, { entity: 'app', entityId: req.appDef.id, action: 'export', appId: req.appDef.id, companyId: req.companyId,
    summary: `Exportación ${req.query.format === 'csv' ? 'CSV' : 'Excel'} de ${rows.length} registros${withPw ? ' (con contraseñas)' : ''}` });
  const lead = header.length - fields.length - 3;
  const fmts = fields.map((f) => (f.type === 'miles' ? '#,##0' : f.type === 'importe' ? '#,##0.00 "€"' : null));
  await sendSheet(res, req.appDef.key, header, matrix, req.query.format, [...Array(lead).fill(null), ...fmts]);
}));

router.get('/:appKey/template', wrap(async (req, res) => {
  const header = ['Centro', ...req.fields.map((f) => f.label)];
  const example = ['CC01', ...req.fields.map((f) => ({
    select: (f.options.choices || [''])[0], multiselect: (f.options.choices || []).slice(0, 2).join(', '),
    date: '31/12/2026', checkbox: 'Sí', number: '1', decimal: '1,5', miles: '12.500', importe: '1.234,56', email: 'nombre@dominio.com',
  }[f.type] ?? ''))];
  await sendSheet(res, `plantilla_${req.appDef.key}`, header, [example], req.query.format);
}));

// ---------- importación ----------
const pendingImports = new Map(); // token -> { rows, header, userId, expires, files }
const IMPORT_DIR = require('path').join(require('os').tmpdir(), 'erp-import');
const dropImport = (token) => {
  const p = pendingImports.get(token);
  pendingImports.delete(token);
  if (p && p.files && p.files.size) require('fs').promises.rm(require('path').join(IMPORT_DIR, token), { recursive: true, force: true }).catch(() => {});
};
setInterval(() => { const n = Date.now(); for (const [k, v] of pendingImports) if (v.expires < n) dropImport(k); }, 60e3).unref();
// nombre de archivo para buscarlo: sin carpeta, en minúsculas, sin tildes; también sin la extensión
const fileKey = (s) => String(s || '').split(/[\\/]/).pop().trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const stemKey = (s) => fileKey(s).replace(/\.[a-z0-9]{1,5}$/, '');
const compactKey = (s) => stemKey(s).replace(/[^a-z0-9]/g, '');
const MIME_BY_EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet' };
const uploadImportFiles = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 50 } });

async function readSheet(file, app = null) {
  const name = (file.originalname || '').toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.txt') || file.mimetype === 'text/csv') {
    return parseCSV(file.buffer.toString('utf8'));
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(file.buffer);
  // con varias hojas, la que se llame como la aplicación (p. ej. «Fichas» y «Estancias» en el mismo libro); si no, la primera
  const n = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  const ws = (app && wb.worksheets.find((w) => [n(app.name), n(app.key)].includes(n(w.name)))) || wb.worksheets[0];
  if (!ws) return [];
  const out = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const vals = [];
    for (let i = 1; i <= ws.columnCount; i++) {
      let v = row.getCell(i).value;
      if (v && typeof v === 'object' && !(v instanceof Date)) v = v.text ?? v.result ?? (v.richText ? v.richText.map((t) => t.text).join('') : v.hyperlink ?? '');
      vals.push(v ?? '');
    }
    out.push(vals);
  });
  return out;
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

router.post('/:appKey/import/preview', upload.single('file'), wrap(async (req, res) => {
  if (!req.grants.import.length) throw httpError(403, 'Sin permiso de importación');
  if (!req.file) throw httpError(400, 'Adjunta un fichero CSV o Excel');
  const matrix = (await readSheet(req.file, req.appDef)).filter((r) => r.some((c) => String(c).trim() !== ''));
  if (matrix.length < 2) throw httpError(400, 'El fichero no contiene datos (se espera una fila de cabecera y al menos una fila)');
  const header = matrix[0].map((h) => String(h).trim());
  const rows = matrix.slice(1);
  const targets = [{ key: '_id', label: 'Nº (actualizar existente)' },
    ...(req.parentApp ? [{ key: '_parent', label: `${req.parentApp.name} (Nº o ${req.parentApp.title_field})` }] : [{ key: '_center', label: 'Centro (código o nombre)' }]),
    ...req.fields.filter((f) => f.type !== 'signature')
      .map((f) => ({ key: f.key, label: f.label + (f.type === 'image' ? ' (nombre de la foto)' : f.type === 'file' ? ' (nombre del archivo)' : ''), type: f.type,
        ...(['select', 'multiselect'].includes(f.type) ? { choices: f.options.choices || [] } : {}) }))];
  // columnas que solo pone la exportación: no son datos que importar
  const EXPORT_ONLY = ['estadodelregistro', 'creado', 'modificado', 'empresa'];
  const used = new Set();
  const mapping = header.map((h) => {
    const t = guess(h);
    if (!t || used.has(t)) return ''; // la misma columna dos veces (p. ej. «Estado» en un fichero exportado antes): solo la primera
    used.add(t); return t;
  });
  function guess(h) {
    const n = norm(h);
    if (EXPORT_ONLY.includes(n)) return '';
    if (['id', 'n', 'no', 'numero', 'num', 'nparte', 'numerodetrabajo', 'ntrabajo'].includes(n)) return '_id';
    if (req.parentApp && [norm(req.parentApp.name), norm(req.parentApp.title_field), norm(req.parentApp.key), 'mat', 'matricula'].includes(n)) return '_parent';
    if (!req.parentApp && ['centro', 'center', 'centrodetrabajo', 'centrodecoste', 'cc'].includes(n)) return '_center';
    const f = req.fields.find((x) => x.type !== 'signature' && (norm(x.label) === n || norm(x.key) === n));
    return f ? f.key : '';
  }
  // valores distintos de cada columna (hasta 60), para emparejar los que no están entre las opciones de una lista
  const distinct = header.map((_, i) => {
    const set = new Set();
    for (const r of rows) { const v = String(r[i] ?? '').trim(); if (v) { for (const x of v.split(/\s*[,;|]\s*/)) if (x) set.add(x); if (set.size > 60) return null; } }
    return [...set];
  });
  const token = shortCode(16);
  pendingImports.set(token, { header, rows, userId: req.user.id, appId: req.appDef.id, companyId: req.companyId, expires: Date.now() + 30 * 60e3 });
  res.json({ token, header, mapping, targets, total: rows.length, sample: rows.slice(0, 5), distinct });
}));

// Fotos y documentos para la importación: se suben aparte (varias tandas) y se asocian a cada fila al importar
router.post('/:appKey/import/files', uploadImportFiles.array('files', 50), wrap(async (req, res) => {
  if (!req.grants.import.length) throw httpError(403, 'Sin permiso de importación');
  const token = String((req.body || {}).token || '');
  const p = pendingImports.get(token);
  if (!p || p.userId !== req.user.id || p.appId !== req.appDef.id || p.companyId !== req.companyId) throw httpError(400, 'La importación ha caducado, vuelve a subir el fichero');
  p.files = p.files || new Map();
  const fs = require('fs').promises, path = require('path');
  const dir = path.join(IMPORT_DIR, token);
  await fs.mkdir(dir, { recursive: true });
  const bad = [];
  for (const f of req.files || []) {
    const name = String(f.originalname || '').split(/[\\/]/).pop().replace(/[\r\n"<>|:*?]+/g, '_').slice(0, 200);
    const ext = (name.match(/\.([a-z0-9]{1,5})$/i) || [])[1];
    const mime = MIME_BY_EXT[String(ext || '').toLowerCase()];
    if (!mime) { bad.push(name); continue; }
    if (p.files.size >= 5000) throw httpError(400, 'Como mucho 5.000 archivos por importación');
    const file = path.join(dir, `${p.files.size}.bin`);
    await fs.writeFile(file, f.buffer);
    p.files.set(fileKey(name), { path: file, name, mime, size: f.buffer.length });
  }
  p.expires = Date.now() + 30 * 60e3;
  res.json({ total: p.files.size, rejected: bad });
}));

router.post('/:appKey/import/commit', wrap(async (req, res) => {
  if (!req.grants.import.length) throw httpError(403, 'Sin permiso de importación');
  const { token, mapping = [], default_center = null, match_field = '', dry_run = false, value_map = {}, photo_match = '' } = req.body || {};
  const p = pendingImports.get(token);
  if (!p || p.userId !== req.user.id || p.appId !== req.appDef.id || p.companyId !== req.companyId) throw httpError(400, 'La importación ha caducado, vuelve a subir el fichero');
  const centers = await visibleCenters(req);
  const users = await activeUsers();
  const groups = await companyGroups(req.companyId);
  const allCenters = await companyCenters(req.companyId);
  const findCenter = (v) => {
    const s = norm(v);
    if (!s) return undefined;
    const c = centers.find((x) => norm(x.code) === s || norm(x.name) === s || String(x.id) === String(v).trim());
    if (!c) throw new Error(`Centro "${v}" no encontrado`);
    return c.id;
  };
  const matchF = match_field ? req.fields.find((f) => f.key === match_field && f.type !== 'password') : null;
  const result = { created: 0, updated: 0, skipped: 0, errors: [], photos: 0 };
  const byKey = Object.fromEntries(req.fields.map((f) => [f.key, f]));
  // valores de una lista que no estaban entre sus opciones: a qué opción corresponde cada uno ('' = dejarlo vacío)
  const vmap = {};
  for (const [k, m] of Object.entries(value_map && typeof value_map === 'object' ? value_map : {})) {
    if (!byKey[k] || !m || typeof m !== 'object') continue;
    vmap[k] = Object.fromEntries(Object.entries(m).map(([a, b]) => [String(a).trim().toLowerCase(), String(b ?? '')]));
  }
  const mapVal = (k, v) => {
    const m = vmap[k]; if (!m) return v;
    if (byKey[k].type === 'multiselect') return String(v ?? '').split(/\s*[,;|]\s*/).map((x) => (x.trim().toLowerCase() in m ? m[x.trim().toLowerCase()] : x)).filter(Boolean).join(', ');
    const s = String(v ?? '').trim().toLowerCase();
    return s in m ? m[s] : v;
  };
  // fotos y documentos subidos: por el nombre que trae la columna o, si no trae, por el valor de otro campo (p. ej. el DNI)
  const files = p.files || new Map();
  const byStem = new Map(); const byCompact = new Map();
  for (const [k, f] of files) { if (!byStem.has(stemKey(k))) byStem.set(stemKey(k), f); if (!byCompact.has(compactKey(k))) byCompact.set(compactKey(k), f); }
  const photoBy = photo_match && byKey[photo_match] ? photo_match : (photo_match === '_id' ? '_id' : '');
  const photoField = req.fields.find((f) => f.type === 'image');
  const readFile = async (f, field) => {
    const buf = await require('fs').promises.readFile(f.path);
    if (field.type === 'image' && !/^image\/(jpeg|png|webp)$/.test(f.mime)) throw new Error(`${field.label}: «${f.name}» no es una imagen JPG, PNG o WebP`);
    return { data: `data:${f.mime};base64,${buf.toString('base64')}`, name: f.name };
  };
  const findFile = (name) => files.get(fileKey(name)) || byStem.get(stemKey(name)) || null;

  // Cada fila va en su propio SAVEPOINT; en simulación se deshace todo al final.
  const DRY = Symbol('dry');
  try {
    await tx(async () => {
      for (let i = 0; i < p.rows.length; i++) {
        const row = p.rows[i];
        await run(`SAVEPOINT fila`);
        try {
          const input = {}; let centerId; let recId = null; let parentRef; const fileRefs = {}; let rowPhotos = 0;
          for (const [col, target] of mapping.entries()) {
            if (!target) continue;
            const v = row[col];
            if (target === '_id') { if (String(v).trim()) recId = Number(v); }
            else if (target === '_center') centerId = findCenter(v);
            else if (target === '_parent') parentRef = v;
            else if (byKey[target] && ['image', 'file'].includes(byKey[target].type)) { if (String(v ?? '').trim()) (fileRefs[target] = fileRefs[target] || []).push(...String(v).split(/\s*[,;|\n]\s*/).filter(Boolean)); }
            else input[target] = vmap[target] ? mapVal(target, v) : (v ?? '');
          }
          // fotos y archivos de la fila
          const newFiles = {};
          if (files.size) {
            for (const [k, names] of Object.entries(fileRefs)) {
              for (const n of names) {
                if (/^\d+\s+(imagen|imagenes|imágenes|documento)/i.test(n)) continue; // texto de una exportación («1 imagen»)
                const f = findFile(n);
                if (!f) throw new Error(`${byKey[k].label}: no está «${n}» entre las fotos y archivos subidos`);
                (newFiles[k] = newFiles[k] || []).push(await readFile(f, byKey[k]));
              }
            }
            if (photoBy && photoField && !newFiles[photoField.key]) {
              const v = photoBy === '_id' ? (recId ? String(recId) : '') : String(input[photoBy] ?? '').replace(/^[A-Z]{2}:/, '');
              const f = v.trim() && (byStem.get(stemKey(v)) || byCompact.get(compactKey(v)));
              if (f) newFiles[photoField.key] = [await readFile(f, photoField)];
            }
          }
          let existing = null;
          if (recId) existing = await get(`SELECT * FROM records WHERE number = ? AND app_id = ? AND ${coEq(req.appDef)} AND deleted_at IS NULL`, recId, req.appDef.id, req.companyId);
          if (!existing && matchF && input[matchF.key] !== undefined && String(input[matchF.key]).trim()) {
            const v = normalize(matchF, input[matchF.key], { users });
            existing = await get(`SELECT * FROM records WHERE app_id = ? AND ${coEq(req.appDef)} AND deleted_at IS NULL
              AND LOWER(${jv(matchF.key, '')}) = LOWER(?) LIMIT 1`, req.appDef.id, req.companyId, String(v));
          }
          for (const [k, list] of Object.entries(newFiles)) {
            const f = byKey[k];
            const prev = existing ? (JSON.parse(existing.data)[k] || []) : [];
            const keep = f.type === 'file' || (f.type === 'image' && f.options.multiple) ? prev.filter((x) => x && x.id && !list.some((n) => n.name === x.name)).map((x) => ({ id: x.id })) : [];
            input[k] = [...keep, ...list];
            rowPhotos += list.length;
          }
          if (existing) {
            if (!can(req.grants, 'edit', req.user, existing)) throw new Error('sin permiso para modificar este registro');
            const newCenter = centerId === undefined ? existing.center_id : centerId;
            if (newCenter !== existing.center_id) await checkCenter(req, newCenter, 'edit');
            const data = buildData(req, input, JSON.parse(existing.data), { users, groups, centerId: newCenter, centers: allCenters });
            await checkLookups(req, data, JSON.parse(existing.data), newCenter, existing.center_id);
            await checkLinks(req, data, JSON.parse(existing.data), { byId: false });
            checkGroups(req, data, newCenter, groups);
            if (!existing.parent_id && !can(req.grants, 'edit', req.user, { center_id: newCenter, data })) throw new Error('sin permiso en esa casa');
            await checkUnique(req, data, existing.id);
            if (await updateRecord(req, existing, newCenter, data, 'Modificación por importación')) result.updated++;
            else result.skipped++;
          } else if (req.parentApp) {
            // subapartado: se cuelga del registro padre (por Nº o por su campo título, p. ej. la matrícula)
            const p = await findParent(req, parentRef);
            if (!can(req.grants, 'create', req.user, { center_id: p.center_id })) throw new Error('sin permiso en el centro de ' + (p.title || 'ese registro'));
            const data = buildData(req, input, {}, { users, groups, centerId: p.center_id, centers: allCenters });
            await checkLookups(req, data, {}, p.center_id);
            await checkLinks(req, data, {}, { byId: false });
            await checkUnique(req, data);
            await insertRecord(req, p.center_id, data, 'Alta por importación', p.id);
            result.created++;
          } else {
            const cId = centerId === undefined ? (default_center ? Number(default_center) : null) : centerId;
            await checkCenter(req, cId, 'create');
            const data = buildData(req, input, {}, { users, groups, centerId: cId, centers: allCenters });
            await checkLookups(req, data, {}, cId);
            await checkLinks(req, data, {}, { byId: false });
            checkGroups(req, data, cId, groups);
            if (!can(req.grants, 'create', req.user, { center_id: cId, data })) throw new Error('sin permiso en esa casa');
            await checkUnique(req, data);
            await insertRecord(req, cId, data, 'Alta por importación');
            result.created++;
          }
          await run(`RELEASE SAVEPOINT fila`);
          result.photos += rowPhotos;
        } catch (e) {
          await run(`ROLLBACK TO SAVEPOINT fila`);
          result.errors.push(`Fila ${i + 2}: ${e.message}`);
        }
      }
      if (dry_run) throw DRY;
    });
  } catch (e) { if (e !== DRY) throw e; }

  if (!dry_run) {
    dropImport(token);
    await audit(req, { entity: 'app', entityId: req.appDef.id, action: 'import', appId: req.appDef.id, companyId: req.companyId,
      summary: `Importación: ${result.created} altas, ${result.updated} modificaciones${result.photos ? `, ${result.photos} fotos/archivos` : ''}, ${result.errors.length} errores` });
  }
  res.json(result);
}));

/**
 * Una vez (al actualizar el programa de fichas): lo que se apuntó en la ficha mientras el ingreso y la baja estuvieron en ella
 * (`keys`: motivo, normas, pertenencias, datos de la baja…) pasa a su estancia (la abierta o la de esa fecha de ingreso; si no
 * hay, se abre) y se quita de la ficha. La ficha conserva solo lo que le viene de la estancia (estado, casa, fechas).
 */
async function fichaToStays(appKey, keys) {
  const app = await get('SELECT * FROM apps WHERE `key` = ? AND active = 1', appKey);
  const admin = await get('SELECT * FROM users WHERE is_superadmin = 1 AND deleted_at IS NULL ORDER BY id LIMIT 1');
  const child = app && await get("SELECT * FROM apps WHERE parent_app_id = ? AND active = 1 AND COALESCE(episodes, '') <> ''", app.id);
  if (!app || !admin || !child) return 0;
  const ep = JSON.parse(child.episodes);
  const filled = (v) => !(v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length));
  let n = 0;
  for (const r of await all('SELECT * FROM records WHERE app_id = ? AND parent_id IS NULL', app.id)) {
    const pd = JSON.parse(r.data || '{}');
    if (!keys.some((k) => k in pd)) continue; // nada que pasar (o ya se pasó)
    const req = { user: { ...admin, name: 'Sistema (paso a estancias)' }, companyId: r.company_id, ip: '', appDef: app, fields: await appFields(app.id), linkInfo: {} };
    if (!r.deleted_at && filled(pd[ep.start])) {
      const C = await asApp(req, child); C.companyId = r.company_id;
      const rows = await all('SELECT * FROM records WHERE app_id = ? AND parent_id = ? AND deleted_at IS NULL ORDER BY id', child.id, r.id);
      const dOf = (x) => JSON.parse(x.data || '{}');
      const target = rows.filter((x) => !filled(dOf(x)[ep.end])).pop() || rows.filter((x) => String(dOf(x)[ep.start] ?? '') === String(pd[ep.start])).pop() || null;
      const data = target ? dOf(target) : { centro: r.center_id };
      const src = { ...pd, etapa: pd.estado };
      for (const k of [...keys, 'casa', ep.start, 'hora_ingreso', ep.end, 'tipo_baja', 'etapa']) {
        const f = C.fields.find((x) => x.key === k);
        if (!f || !(k in src) || ['image', 'file'].includes(f.type)) continue;
        data[k] = src[k];
      }
      if (child.status_field) { const sf = C.fields.find((x) => x.key === child.status_field); if (sf && sf.options.set_if) data[sf.key] = filled(data[sf.options.set_if.field]) ? sf.options.set_if.value : (sf.options.default ?? ''); }
      let id = target ? target.id : null;
      if (!target) id = await insertRecord(C, r.center_id, data, `Abierta al pasar el ingreso de ${app.name}`, r.id);
      // fotos y archivos: copia propia en la estancia (mismo contenido)
      for (const f of C.fields.filter((x) => ['image', 'file'].includes(x.type) && Array.isArray(pd[x.key]) && pd[x.key].length)) {
        const out = [];
        for (const it of pd[f.key]) {
          const rf = it && it.id && await get('SELECT * FROM record_files WHERE id = ?', it.id);
          if (!rf) continue;
          if (rf.record_id === id) { out.push(it); continue; }
          const nid = Number((await run('INSERT INTO record_files (record_id, field_key, name, mime, size, width, height, blob_hash, created_by) VALUES (?,?,?,?,?,?,?,?,?)',
            id, f.key, rf.name, rf.mime, rf.size, rf.width, rf.height, rf.blob_hash, admin.id)).lastInsertRowid);
          out.push({ ...it, id: nid });
        }
        data[f.key] = out;
      }
      const cur = await get('SELECT * FROM records WHERE id = ?', id);
      await updateRecord(C, cur, cur.center_id, data, `Datos del ingreso pasados desde ${app.name}`);
    }
    for (const k of keys) delete pd[k];
    await run('UPDATE records SET data = ?, search_text = NULL WHERE id = ?', JSON.stringify(pd), r.id);
    n++;
  }
  return n;
}
module.exports = { FILE_CSP, router, wrap, httpError, fail, sendSheet, bumpData, fichaToStays };
