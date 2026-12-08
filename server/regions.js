'use strict';
/** Comunidad autónoma de una casa: siempre con el nombre de la lista oficial (así no se parten los recuentos por comunidad). */
const REGION_ALIAS = { 'comunidad valenciana': 'Comunitat Valenciana', valencia: 'Comunitat Valenciana', catalunya: 'Cataluña', euskadi: 'País Vasco',
  'pais vasco': 'País Vasco', 'islas baleares': 'Illes Balears', baleares: 'Illes Balears', asturias: 'Principado de Asturias', madrid: 'Comunidad de Madrid',
  murcia: 'Región de Murcia', navarra: 'Comunidad Foral de Navarra', galiza: 'Galicia', 'castilla la mancha': 'Castilla-La Mancha', rioja: 'La Rioja' };
const plainRegion = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
function normRegion(v) {
  const raw = String(v || '').trim();
  if (!raw) return null;
  const official = [...new Set(require('./templates/municipios.json').provincias.map((p) => p.ccaa))];
  const k = plainRegion(raw);
  const hit = official.find((r) => plainRegion(r) === k) || REGION_ALIAS[k];
  if (!hit) throw Object.assign(new Error(`Comunidad autónoma desconocida: «${raw.slice(0, 60)}»`), { status: 400 });
  return hit;
}

module.exports = { normRegion };
