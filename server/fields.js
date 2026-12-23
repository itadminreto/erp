'use strict';
// Tipos de campo dinámicos, validación y conversión desde/hacia texto (importación/exportación).
const { all } = require('./db');

const FIELD_TYPES = {
  text: 'Texto', textarea: 'Texto largo', number: 'Número entero', decimal: 'Número decimal',
  miles: 'Número con separador de miles (12.500)', importe: 'Importe en euros (1.234,56 €)',
  date: 'Fecha', datetime: 'Fecha y hora', email: 'Email', phone: 'Teléfono', url: 'URL',
  select: 'Lista desplegable', multiselect: 'Selección múltiple', checkbox: 'Sí / No',
  password: 'Contraseña (cifrada)', user: 'Usuario', color: 'Color', iban: 'Cuenta bancaria (IBAN)', ip: 'Dirección IP', signature: 'Firma (en pantalla)', image: 'Imagen / foto', group: 'Grupo de trabajo',
  file: 'Documentos (PDF, Office…)', center: 'Centro (de trabajo o de coste)', lookup: 'Lista maestra (marcas, modelos…)',
  link: 'Registro de otra aplicación (sin duplicar datos)',
  docid: 'DNI / NIE / pasaporte (comprobado)', plate: 'Matrícula (comprobada, con país)', vin: 'Bastidor / VIN (comprobado)',
  qr: 'Código QR (se genera solo; el cliente lo escanea)',
};
const V = require('./validators');

function parseField(f) {
  let options = {};
  try { options = f.options ? JSON.parse(f.options) : {}; } catch { options = {}; }
  return { ...f, options, max_length: f.max_length ? Number(f.max_length) : null, height: Math.min(Math.max(Number(f.height) || 1, 1), 8), required: !!f.required, unique_value: !!f.unique_value, show_in_list: !!f.show_in_list, active: !!f.active };
}
async function appFields(appId, includeInactive = false) {
  const fs = (await all(`SELECT * FROM fields WHERE app_id = ? ${includeInactive ? '' : 'AND active = 1'} ORDER BY sort, id`, appId)).map(parseField);
  // «Depende de» sin sentido en una lista maestra (p. ej. «Aceite» que depende del «Tipo»): se usa el correcto
  const { validDep } = require('./catalog');
  for (const f of fs) {
    if (f.type !== 'lookup' || !f.options || !f.options.depends_on) continue;
    const ok = validDep(f, fs);
    if (ok !== f.options.depends_on) { f.options = { ...f.options }; if (ok) f.options.depends_on = ok; else delete f.options.depends_on; }
  }
  return fs;
}

const YES = ['1', 'si', 'sí', 's', 'yes', 'y', 'true', 'x', 'verdadero'];

/**
 * Campo condicional (options.show_if = { field, values }): solo se muestra (y solo es obligatorio) si el otro campo
 * tiene alguno de esos valores (en selección múltiple, si tiene marcado alguno); sin valores, si no está vacío.
 * Ej.: «¿Cuáles?» solo si Alergias = «Sí». Encadenado: si el campo del que depende está oculto, este también.
 */
function condShown(f, data, byKey, depth = 0) {
  const c = f.options && f.options.show_if;
  if (!c || !c.field || !byKey[c.field] || depth > 5) return true;
  const src = byKey[c.field];
  if (!condShown(src, data, byKey, depth + 1)) return false;
  const raw = data[c.field];
  const have = (Array.isArray(raw) ? raw : raw === true ? ['sí'] : raw === false || raw == null || raw === '' ? [] : [raw]).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  const want = (Array.isArray(c.values) ? c.values : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  if (!want.length) return have.length > 0;
  return have.some((x) => want.includes(x) || (src.type === 'checkbox' && ['si', 'sí', '1'].includes(x) && want.some((w) => ['si', 'sí', '1'].includes(w))));
}

// fecha que existe de verdad (ni 31/02 ni mes 13); año entre 1000 y 9999
function realDate(y, m, d) {
  y = Number(y); m = Number(m); d = Number(d);
  if (!(y >= 1000 && y <= 9999 && m >= 1 && m <= 12 && d >= 1)) return null;
  const f = new Date(Date.UTC(y, m - 1, d));
  return f.getUTCMonth() === m - 1 && f.getUTCDate() === d ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
}
/** Fecha «AAAA-MM-DD» (o null). Con `rest`, devuelve también lo que va detrás de la fecha (la hora). */
function toDateStr(v, { rest = false } = {}) {
  if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  const out = (d, after) => (!d ? null : rest ? { d, after: after.trim() } : after.trim() && !/^[T ]?\d{1,2}[:.h]\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.test(after.trim()) ? null : d);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(.*)$/);
  if (m) return out(realDate(m[1], m[2], m[3]), m[4]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)(.*)$/); // dd/mm/aaaa
  if (m) return out(realDate(m[3].length === 2 ? '20' + m[3] : m[3], m[2], m[1]), m[4]);
  if (/^\d+(\.\d+)?$/.test(s)) { // número de serie de Excel
    const d = new Date(Math.round((Number(s) - 25569) * 864e5));
    if (!isNaN(d)) return d.toISOString().slice(0, 10);
  }
  return null;
}

/**
 * Normaliza un valor según el tipo de campo. Lanza Error con mensaje legible si no es válido.
 * `ctx.users` = lista de usuarios ({id, name, email}) para validar campos de tipo usuario.
 */
function normalize(field, raw, ctx = {}) {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    if (field.type === 'checkbox') return false;
    if (field.type === 'multiselect') return [];
    return '';
  }
  const L = field.label;
  if (field.max_length && ['text', 'textarea', 'email', 'phone', 'url', 'password'].includes(field.type) && String(raw).trim().length > field.max_length) {
    throw new Error(`${L}: máximo ${field.max_length} caracteres (tiene ${String(raw).trim().length})`);
  }
  switch (field.type) {
    case 'number': {
      const n = Number(String(raw).replace(/\./g, '').replace(',', '.'));
      if (!Number.isFinite(n)) throw new Error(`${L}: número no válido`);
      return Math.round(n);
    }
    case 'decimal': {
      let s = String(raw).trim();
      if (typeof raw !== 'number' && s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
      const n = Number(s);
      if (!Number.isFinite(n)) throw new Error(`${L}: número no válido`);
      return n;
    }
    case 'miles':
    case 'importe': {
      const n = V.parseNum(raw);
      if (!Number.isFinite(n)) throw new Error(`${L}: número no válido`);
      return field.type === 'miles' ? Math.round(n) : Math.round(n * 100) / 100;
    }
    case 'checkbox': return typeof raw === 'boolean' ? raw : YES.includes(String(raw).trim().toLowerCase());
    case 'date': { const d = toDateStr(raw); if (!d) throw new Error(`${L}: fecha no válida («${String(raw).trim().slice(0, 30)}»). Escríbela como dd/mm/aaaa`); return d; }
    case 'datetime': {
      // fecha y hora «AAAA-MM-DDTHH:MM»; la hora es opcional: sin hora se guarda solo la fecha
      if (raw instanceof Date) return raw.toISOString().slice(0, 16);
      const r = toDateStr(raw, { rest: true });
      if (!r || typeof r !== 'object') throw new Error(`${L}: fecha no válida («${String(raw).trim().slice(0, 30)}»). Escríbela como dd/mm/aaaa y, si quieres, la hora (hh:mm)`);
      if (!r.after) return r.d;
      const t = r.after.match(/^[T ]?(\d{1,2})[:.h](\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i);
      if (!t || Number(t[1]) > 23 || Number(t[2]) > 59) throw new Error(`${L}: hora no válida («${r.after.slice(0, 20)}»). Escríbela como hh:mm o déjala en blanco`);
      return `${r.d}T${t[1].padStart(2, '0')}:${t[2]}`;
    }
    case 'email': {
      const s = String(raw).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new Error(`${L}: email no válido`);
      return s;
    }
    case 'select': {
      const s = String(raw).trim();
      const choices = field.options.choices || [];
      const hit = choices.find((c) => c.toLowerCase() === s.toLowerCase());
      if (choices.length && !hit) throw new Error(`${L}: "${s}" no está entre las opciones`);
      return hit || s;
    }
    case 'multiselect': {
      const arr = Array.isArray(raw) ? raw : String(raw).split(/[,;|]/);
      const choices = field.options.choices || [];
      return arr.map((x) => String(x).trim()).filter(Boolean).map((s) => {
        const hit = choices.find((c) => c.toLowerCase() === s.toLowerCase());
        if (choices.length && !hit) throw new Error(`${L}: "${s}" no está entre las opciones`);
        return hit || s;
      });
    }
    case 'user': {
      const list = ctx.users || [];
      if (typeof raw === 'number' || /^\d+$/.test(String(raw))) {
        const u = list.find((x) => x.id === Number(raw));
        if (u) return u.id;
      }
      const s = String(raw).trim().toLowerCase();
      const u = list.find((x) => x.email.toLowerCase() === s || x.name.toLowerCase() === s);
      if (!u) throw new Error(`${L}: usuario "${raw}" no encontrado`);
      return u.id;
    }
    case 'group': {
      // grupo de trabajo (de una sede): por id, código o nombre (importación)
      const list = ctx.groups || [];
      if (typeof raw === 'number' || /^\d+$/.test(String(raw))) {
        const g = list.find((x) => x.id === Number(raw));
        if (g) return g.id;
      }
      const s = String(raw).trim().toLowerCase();
      const hits = list.filter((x) => (x.code && x.code.toLowerCase() === s) || x.name.toLowerCase() === s);
      if (hits.length > 1 && ctx.centerId) { const g = hits.find((x) => x.center_id === ctx.centerId); if (g) return g.id; }
      if (hits.length !== 1) throw new Error(`${L}: grupo de trabajo "${raw}" ${hits.length ? 'repetido en varias sedes' : 'no encontrado'}`);
      return hits[0].id;
    }
    case 'center': {
      // otro centro de la empresa (p. ej. el centro de trabajo de un vehículo, además de su centro de coste)
      const list = ctx.centers || [];
      const s = String(raw).trim();
      const c = list.find((x) => String(x.id) === s) || list.find((x) => (x.code && x.code.toLowerCase() === s.toLowerCase()) || x.name.toLowerCase() === s.toLowerCase());
      if (!c) throw new Error(`${L}: centro "${raw}" no encontrado`);
      if (field.options && field.options.kind && c.kind !== field.options.kind && c.kind !== 'ambos') throw new Error(`${L}: el centro «${c.name}» no es de ${field.options.kind}`);
      return c.id;
    }
    case 'lookup': return String(raw).trim().slice(0, 150); // se comprueba contra la lista maestra al guardar
    case 'link': return typeof raw === 'number' ? raw : String(raw).trim().slice(0, 150); // se resuelve al guardar (id, Nº o título)
    case 'iban': { // IBAN con su control; en las españolas, también el control interno de la cuenta
      const r = V.checkIban(raw);
      if (!r.ok) throw new Error(`${L}: ${r.msg}${r.hint ? ` (sería ${r.hint.replace(/(.{4})/g, '$1 ').trim()})` : ''}`);
      return r.value;
    }
    case 'phone': { // España (móvil, fijo de su provincia, 900…) o de otro país con su prefijo
      const r = V.checkPhone(raw);
      if (!r.ok) throw new Error(`${L}: ${r.msg}`);
      return r.value;
    }
    case 'docid': { // DNI, NIE, CIF o pasaporte: letra / control comprobados
      const r = V.checkDoc(raw, { allowed: field.options.allowed });
      if (!r.ok) throw new Error(`${L}: ${r.msg}`);
      return r.value;
    }
    case 'plate': { // matrícula española o extranjera (con su país)
      const r = V.checkPlate(raw);
      if (!r.ok) throw new Error(`${L}: ${r.msg}`);
      return r.value;
    }
    case 'vin': { // bastidor: 17 caracteres sin I, O ni Q (los anteriores a 1981, más cortos)
      const r = V.checkVin(raw);
      if (!r.ok) throw new Error(`${L}: ${r.msg}`);
      return r.value;
    }
    case 'ip': return normIp(raw, L);
    case 'signature': {
      // imagen PNG dibujada en pantalla; se guarda como { img, at }
      const img = typeof raw === 'object' && raw ? raw.img : raw;
      if (!img) return '';
      if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(String(img)) || String(img).length > 400000) throw new Error(`${L}: firma no válida`);
      return { img: String(img), at: (raw && raw.at) || new Date().toISOString() };
    }
    case 'url': {
      let s = String(raw).trim();
      if (!/^[a-z]+:\/\//i.test(s)) s = 'https://' + s;
      if (/\s/.test(s) || !/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*[a-z0-9]/i.test(s)) throw new Error(`${L}: dirección web no válida («${String(raw).trim().slice(0, 40)}»)`);
      return s;
    }
    default: return String(raw).trim();
  }
}

/** Valida un IBAN (longitud por país y dígitos de control ISO 13616). Devuelve el IBAN sin espacios. */
function normIban(v, label = 'IBAN') {
  const s = String(v || '').replace(/[\s.-]/g, '').toUpperCase();
  if (!s) return '';
  const LEN = { ES: 24, PT: 25, FR: 27, DE: 22, IT: 27, AD: 24, GB: 22, NL: 18, BE: 16, IE: 22, LU: 20, CH: 21, AT: 20 };
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s) || (LEN[s.slice(0, 2)] && s.length !== LEN[s.slice(0, 2)])) {
    throw new Error(`${label}: el IBAN no tiene un formato válido (ej. ES91 2100 0418 4502 0005 1332)`);
  }
  const num = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rem = 0;
  for (const d of num) rem = (rem * 10 + Number(d)) % 97;
  if (rem !== 1) throw new Error(`${label}: los dígitos de control del IBAN no son correctos (revisa el número)`);
  return s;
}
/** Valida una IP v4 o v6, con máscara CIDR opcional (/24). Quita ceros a la izquierda: 192.168.001.010 → 192.168.1.10 */
function normIp(v, label = 'IP') {
  const s = String(v || '').trim().replace(/\s+/g, '');
  if (!s) return '';
  const err = () => new Error(`${label}: dirección IP no válida (ej. 192.168.1.10 o 10.0.0.0/24)`);
  const [addr, mask, extra] = s.split('/');
  if (extra !== undefined) throw err();
  const net = require('net');
  let out;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(addr)) {
    const parts = addr.split('.').map(Number);
    if (parts.some((n) => n > 255)) throw err();
    out = parts.join('.');
    if (mask !== undefined && !(/^\d{1,2}$/.test(mask) && Number(mask) <= 32)) throw err();
  } else if (net.isIPv6(addr)) {
    out = addr.toLowerCase();
    if (mask !== undefined && !(/^\d{1,3}$/.test(mask) && Number(mask) <= 128)) throw err();
  } else throw err();
  return mask !== undefined ? `${out}/${Number(mask)}` : out;
}
const fmtIban = (s) => String(s || '').replace(/(.{4})/g, '$1 ').trim();

/** Convierte un valor almacenado a texto legible (para exportar). */
function toText(field, v, usersById = {}, groupsById = {}, centersById = {}, links = null) {
  if (v === undefined || v === null || v === '') return '';
  switch (field.type) {
    case 'link': { const l = links && links[field.key] && links[field.key][Number(v)]; return l ? l.title : `#${v}`; }
    case 'checkbox': return v ? 'Sí' : 'No';
    case 'multiselect': return Array.isArray(v) ? v.join(', ') : String(v);
    case 'user': return usersById[v] ? usersById[v].name : String(v);
    case 'group': return groupsById[v] ? groupsById[v].name : String(v);
    case 'center': return centersById[v] ? centersById[v].name : String(v);
    case 'file': return Array.isArray(v) && v.length ? v.map((x) => x.name).join(', ') : '';
    case 'iban': return fmtIban(v);
    case 'miles': case 'importe': return V.fmtNum(v, field.type);
    case 'phone': return V.phoneInfo(v).display;
    case 'docid': { const d = V.docInfo(v); return d.kind === 'pas' ? `Pasaporte ${d.country} ${d.number}` : d.number; }
    case 'plate': { const p = V.plateInfo(v); return p.country && p.country !== 'ES' ? `${p.number} (${p.country})` : p.number; }
    case 'signature': return v && v.img ? `Firmado ${String(v.at || '').slice(0, 10)}` : '';
    case 'image': return Array.isArray(v) && v.length ? `${v.length} imagen${v.length > 1 ? 'es' : ''}` : '';
    case 'qr': return v && v.token ? (v.pin ? `QR · código ${v.pin}` : 'QR') : '';
    default: return v;
  }
}

module.exports = { condShown, FIELD_TYPES, appFields, parseField, normalize, toText, normIban, normIp };
