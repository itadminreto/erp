'use strict';
// Tablón Edictal Único (BOE, Suplemento de Notificaciones): cuando una Administración no consigue entregar una
// notificación (p. ej. una multa), la publica aquí y, pasado el plazo, se da por notificada. El buscador público
// (www.boe.es/notificaciones/notificaciones.php) busca en el texto de los anuncios, que identifican a los interesados
// por su NIF: el ERP busca cada día el NIF de cada empresa (y los textos que se añadan, p. ej. matrículas) y guarda el
// PDF de cada anuncio nuevo. El buscador solo llega a los últimos 3 meses.
const BASE = () => (process.env.BOE_URL || 'https://www.boe.es').replace(/\/$/, '');
const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const UA = 'Mozilla/5.0 (compatible; ERP-notificaciones)';

const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const unesc = (s) => String(s).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&aacute;/g, 'á').replace(/&eacute;/g, 'é').replace(/&iacute;/g, 'í')
  .replace(/&oacute;/g, 'ó').replace(/&uacute;/g, 'ú').replace(/&ntilde;/g, 'ñ').replace(/&Aacute;/g, 'Á').replace(/&Eacute;/g, 'É').replace(/&Iacute;/g, 'Í')
  .replace(/&Oacute;/g, 'Ó').replace(/&Uacute;/g, 'Ú').replace(/&Ntilde;/g, 'Ñ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#(\d+);/g, (_, x) => String.fromCodePoint(Number(x))).replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

async function fetchBoe(pathAndQuery, { binary = false, timeout = 30000 } = {}) {
  const r = await fetch(BASE() + pathAndQuery, { headers: { 'User-Agent': UA, Accept: binary ? 'application/pdf,*/*' : 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(timeout) })
    .catch((e) => { throw httpError(502, `No se puede conectar con el BOE: ${e.cause ? e.cause.code || e.cause.message : e.message}`); });
  if (!r.ok) throw httpError(502, `El BOE ha contestado ${r.status}`);
  return binary ? Buffer.from(await r.arrayBuffer()) : r.text();
}

/** Lee los resultados del buscador: id (BOE-N-…), fecha, número, emisor, título y la ruta del PDF. */
function parseResults(html) {
  const out = [];
  const re = /<li class="resultado-busqueda">([\s\S]*?)<\/li>\s*<\/ul>\s*<\/li>/g;
  let m;
  while ((m = re.exec(html))) {
    const x = m[1];
    const dem = unesc((/<p class="linea-dem">([\s\S]*?)<\/p>/.exec(x) || [])[1] || '');
    const pub = unesc((/<p class="linea-pub">([\s\S]*?)<\/p>/.exec(x) || [])[1] || '');
    const ps = [...x.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((p) => unesc(p[1]));
    const href = (/href="([^"]*not\.php\?id=(BOE-N-\d{4}-\d+)[^"]*)"/.exec(x) || []);
    if (!href[2]) continue;
    const date = /(\d{2})\/(\d{2})\/(\d{4})/.exec(dem);
    out.push({
      id: href[2], path: href[1].replace(/&amp;/g, '&'),
      boletin: (/núm\.?\s*(\d+)/i.exec(dem) || [])[1] || '',
      fecha: date ? `${date[3]}-${date[2]}-${date[1]}` : null,
      emisor: pub, titulo: ps.join(' ').slice(0, 1000),
    });
  }
  const total = Number((/Resultados \d+ a \d+ de (\d+)/.exec(html) || [])[1] || out.length);
  return { items: out, total };
}

/** Busca un texto (NIF, matrícula…) en los anuncios publicados entre dos fechas (como mucho, los 3 últimos meses). */
async function search(text, { from, to = new Date() } = {}) {
  const min = new Date(Date.now() - 89 * 86400e3);
  const desde = from && new Date(from) > min ? new Date(from) : min;
  const q = new URLSearchParams();
  const set = (k, v) => q.append(k, v);
  set('campo[0]', 'DOC'); set('dato[0]', String(text).trim()); set('operador[0]', 'and');
  set('campo[1]', 'DEM'); set('dato[1]', ''); set('operador[1]', 'and');
  set('campo[2]', 'MATERIA'); set('dato[2]', ''); set('operador[2]', 'and');
  set('campo[3]', 'NBO'); set('dato[3]', ''); set('operador[4]', 'and');
  set('campo[4]', 'FPU'); set('dato[4][0]', ymd(desde)); set('dato[4][1]', ymd(to));
  set('page_hits', '200'); set('accion', 'Buscar');
  const html = await fetchBoe(`/notificaciones/notificaciones.php?${q}`);
  if (!/listadoResult|No se han encontrado documentos/.test(html)) throw httpError(502, 'El buscador del BOE ha cambiado o no ha contestado bien');
  return parseResults(html).items;
}

/** El PDF de un anuncio. */
async function pdf(item) {
  const p = item.path && item.path.startsWith('/') ? item.path : `/boe_n/dias/${String(item.fecha || '').replace(/-/g, '/')}/not.php?id=${item.id}`;
  const buf = await fetchBoe(p, { binary: true });
  if (buf.subarray(0, 4).toString() !== '%PDF') throw httpError(502, `El BOE no ha devuelto el PDF de ${item.id}`);
  return buf;
}

const publicUrl = (item) => `https://www.boe.es${item.path && item.path.startsWith('/') ? item.path : `/boe_n/dias/${String(item.fecha || '').replace(/-/g, '/')}/not.php?id=${item.id}`}`;

module.exports = { search, pdf, parseResults, publicUrl };
