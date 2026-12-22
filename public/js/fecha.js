// Interpretación de fechas escritas a mano en los campos de fecha (sin DOM: se prueba con node:test).
// Acepta: «hoy», «ayer», «mañana», «anteayer», «pasado mañana», «+7», «-2s», «15», «15/3», «15/3/26»,
// «15-03-2026», «150326», «15032026», «15 mar», «15 de marzo de 2026», «2026-03-15»;
// y en fecha con hora, además «… 10:30», «10:30» (hoy a esa hora) o «ahora».

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export const MESES_LARGOS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const p2 = (n) => String(n).padStart(2, '0');
export const isoDia = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const horaDe = (d) => `${p2(d.getHours())}:${p2(d.getMinutes())}`;

/** «2026-03-15» → «15/03/2026»; «2026-03-15T10:30» → «15/03/2026 10:30». Lo que no entiende lo devuelve tal cual. */
export function fmtFecha(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?/);
  if (!m) return String(iso || '');
  return `${m[3]}/${m[2]}/${m[1]}${m[4] ? ' ' + m[4] : ''}`;
}

function valida(y, m, d) {
  if (y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1) return null;
  const f = new Date(y, m - 1, d);
  return f.getFullYear() === y && f.getMonth() === m - 1 && f.getDate() === d ? `${y}-${p2(m)}-${p2(d)}` : null;
}
// año de dos cifras: hasta 10 años por delante es de este siglo; si no, del anterior (fechas de nacimiento)
const anio = (s, now) => { const y = Number(s); if (s.length > 2) return y; const c = now.getFullYear() % 100; return (y <= c + 10 ? 2000 : 1900) + y; };

function parteDia(s, now) {
  const d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const mas = (dias) => { const d = new Date(d0); d.setDate(d.getDate() + dias); return isoDia(d); };
  const palabras = { hoy: 0, h: 0, ahora: 0, ayer: -1, anteayer: -2, antes_de_ayer: -2, manana: 1, pasado_manana: 2 };
  const k = s.replace(/\s+/g, '_');
  if (k in palabras) return mas(palabras[k]);
  let m = s.match(/^([+-])\s*(\d{1,4})\s*(d|dias?|s|sem|semanas?|m|mes|meses|a|anos?)?$/);
  if (m) {
    const n = Number(m[2]) * (m[1] === '-' ? -1 : 1); const u = (m[3] || 'd')[0];
    if (u === 'd') return mas(n);
    if (u === 's') return mas(n * 7);
    const d = new Date(d0); const dia = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() + (u === 'm' ? n : n * 12));
    d.setDate(Math.min(dia, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); // 31/1 + 1 mes → 28/2
    return isoDia(d);
  }
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) return valida(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})[/.\- ](\d{1,2})(?:[/.\- ](\d{2}|\d{4}))?$/))) return valida(m[3] ? anio(m[3], now) : now.getFullYear(), +m[2], +m[1]);
  if ((m = s.match(/^\d+$/))) {
    if (s.length <= 2) return valida(now.getFullYear(), now.getMonth() + 1, +s);
    if (s.length === 4) return valida(now.getFullYear(), +s.slice(2), +s.slice(0, 2));
    if (s.length === 6 || s.length === 8) return valida(anio(s.slice(4), now), +s.slice(2, 4), +s.slice(0, 2));
    return null;
  }
  if ((m = s.match(/^(\d{1,2})\s*(?:de\s+)?([a-z]{3,})\.?(?:\s*(?:de|del)?\s*(\d{2}|\d{4}))?$/))) {
    const mes = MESES.indexOf(m[2].slice(0, 3) === 'set' ? 'sep' : m[2].slice(0, 3));
    if (mes < 0 || !MESES_LARGOS[mes].startsWith(m[2]) && !(m[2] === 'set' || m[2].startsWith('setiembre'))) return null;
    return valida(m[3] ? anio(m[3], now) : now.getFullYear(), mes + 1, +m[1]);
  }
  return null;
}

/**
 * Interpreta lo escrito. Devuelve null si no se entiende; { iso: '' } si está vacío;
 * si no, { iso } con «AAAA-MM-DD» (o «AAAA-MM-DDTHH:MM» con conHora).
 * Con conHora la hora es opcional: sin hora escrita queda solo la fecha («AAAA-MM-DD»); «hoy» y «ahora» ponen la hora actual.
 */
export function parseFecha(txt, { now = new Date(), conHora = false, horaPrevia = '' } = {}) {
  let s = String(txt ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
  if (!s) return { iso: '' };
  if (!conHora) { const d = parteDia(s, now); return d ? { iso: d } : null; }
  let hora = null;
  const m = s.match(/^(.*?)(?:^|[ ,t]+|(?<=\d{4}-\d{2}-\d{2})t)(\d{1,2})(?::|\.|h)(\d{2})\s*h?$/) || s.match(/^(.*?)(?:^|[ ,]+)(\d{1,2})\s*h$/);
  if (m) {
    const hh = Number(m[2]); const mm = m[3] === undefined ? 0 : Number(m[3]);
    if (hh > 23 || mm > 59) return null;
    hora = `${p2(hh)}:${p2(mm)}`; s = m[1].trim().replace(/[ ,]+$/, '');
  }
  const d = s ? parteDia(s, now) : isoDia(now);
  if (!d) return null;
  if (!hora && /^(hoy|h|ahora)$/.test(s)) hora = horaDe(now);
  void horaPrevia; // (antes se reutilizaba la hora anterior; ahora, sin hora escrita, no hay hora)
  return { iso: hora ? `${d}T${hora}` : d };
}
