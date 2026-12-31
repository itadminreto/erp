'use strict';
// DEHú (Dirección Electrónica Habilitada única): servicio web LEMA para «Grandes Destinatarios».
// El ERP consulta con el certificado de cada empresa las notificaciones y comunicaciones que tiene pendientes
// (localiza) y, cuando alguien lo decide, accede a una (peticionAcceso), que la DA POR NOTIFICADA a efectos legales.
// Especificación: «PUNotificaciones Especificaciones - LEMA» (administracionelectronica.gob.es/ctt/dehu → Descargas).
// - SOAP 1.1 document/literal sobre HTTPS, firmado con WS-Security: BinarySecurityToken X.509, firma RSA-SHA512 del
//   cuerpo y del sello de tiempo (exc-c14n, resumen SHA-512).
// - Cabeceras Content-Length y «Expect: 100-continue», sin «chunked».
// - Los documentos llegan como adjuntos (SOAP with Attachments o MTOM) o como enlace.
// - El certificado tiene que ser del NIF dado de alta como Gran Destinatario en dehu.redsara.es.
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const httpError = (status, msg) => Object.assign(new Error(msg), { status });

// ---------- certificado ----------
const PEM_RE = (label) => new RegExp(`-----BEGIN ${label}-----[\\s\\S]+?-----END ${label}-----`, 'g');

/** Datos del certificado X.509: nombre, NIF (de la entidad o de la persona), emisor y caducidad. */
function certInfo(certPem) {
  const x = new crypto.X509Certificate(certPem);
  const parts = {};
  for (const line of String(x.subject).split('\n')) {
    const i = line.indexOf('='); if (i < 0) continue;
    parts[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  // persona jurídica: organizationIdentifier (2.5.4.97) «VATES-B12345678»; persona física: serialNumber «IDCES-12345678Z»
  const org = parts.organizationIdentifier || parts['2.5.4.97'] || '';
  const ser = parts.serialNumber || parts.SERIALNUMBER || '';
  const clean = (v) => String(v).toUpperCase().replace(/^(VAT|IDC|PAS|IDN)[A-Z]{2}-/, '').replace(/[^A-Z0-9]/g, '');
  const nif = org ? clean(org) : ser ? clean(ser) : '';
  return {
    subject: parts.CN || x.subject.split('\n').join(', '),
    org: parts.O || '',
    nif,
    person_nif: org && ser ? clean(ser) : '',
    issuer: (String(x.issuer).split('\n').find((l) => l.startsWith('CN=')) || '').slice(3) || x.issuer.split('\n').join(', '),
    valid_from: new Date(x.validFrom).toISOString(),
    valid_to: new Date(x.validTo).toISOString(),
    fingerprint: x.fingerprint256,
  };
}

/** Del certificado .p12/.pfx (o un PEM con la clave y el certificado) saca la clave privada y su certificado. */
function readCertificate(buf, password) {
  let text = '';
  const head = buf.subarray(0, 64).toString('latin1');
  if (/-----BEGIN /.test(head) || /-----BEGIN /.test(buf.toString('latin1'))) text = buf.toString('utf8');
  else {
    // PKCS#12 con openssl (está en el servidor); la contraseña va por variable de entorno, nunca en la línea de órdenes
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-p12-'));
    const f = path.join(dir, 'c.p12');
    try {
      fs.writeFileSync(f, buf, { mode: 0o600 });
      const run = (legacy) => spawnSync('openssl', ['pkcs12', '-in', f, '-nodes', '-passin', 'env:ERP_P12_PASS', ...(legacy ? ['-legacy'] : [])],
        { env: { PATH: process.env.PATH, ERP_P12_PASS: String(password || '') }, encoding: 'utf8', timeout: 20000 });
      let r = run(false);
      // los .p12 antiguos (RC2/3DES, p. ej. algunos de la FNMT) piden el proveedor «legacy» en OpenSSL 3
      if (r.status !== 0 && /unsupported|RC2|legacy|digital envelope/i.test(r.stderr || '')) r = run(true);
      if (r.error && r.error.code === 'ENOENT') throw httpError(500, 'Falta el programa openssl en el servidor (apt install openssl)');
      if (r.status !== 0) {
        throw httpError(400, /mac verify|invalid password|bad decrypt/i.test(r.stderr || '') ? 'La contraseña del certificado no es correcta'
          : 'No se ha podido leer el certificado: tiene que ser un archivo .p12 o .pfx con su clave privada');
      }
      text = r.stdout;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  const keyPem = (text.match(PEM_RE('(?:RSA |EC |ENCRYPTED )?PRIVATE KEY')) || [])[0];
  if (!keyPem) throw httpError(400, 'El archivo no trae la clave privada del certificado (expórtalo con la clave, como .p12 o .pfx)');
  let key;
  try { key = crypto.createPrivateKey(/ENCRYPTED/.test(keyPem) ? { key: keyPem, passphrase: String(password || '') } : keyPem); } catch {
    throw httpError(400, 'No se ha podido abrir la clave privada (¿contraseña?)');
  }
  if (key.asymmetricKeyType !== 'rsa') throw httpError(400, 'La DEHú pide un certificado con clave RSA');
  const pub = crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
  const certs = text.match(PEM_RE('CERTIFICATE')) || [];
  const certPem = certs.find((c) => { try { return new crypto.X509Certificate(c).publicKey.export({ type: 'spki', format: 'der' }).toString('base64') === pub; } catch { return false; } });
  if (!certPem) throw httpError(400, 'El archivo no trae el certificado de esa clave privada');
  return { certPem, keyPem: key.export({ type: 'pkcs8', format: 'pem' }), info: certInfo(certPem) };
}

// ---------- SOAP con WS-Security ----------
const NS = {
  soap: 'http://schemas.xmlsoap.org/soap/envelope/',
  wsse: 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd',
  wsu: 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd',
  ds: 'http://www.w3.org/2000/09/xmldsig#',
  loc: 'http://administracion.gob.es/punto-unico-notificaciones/localiza',
  pac: 'http://administracion.gob.es/punto-unico-notificaciones/peticionAcceso',
  pcap: 'http://administracion.gob.es/punto-unico-notificaciones/consultaAcusePdf',
  cre: 'http://administracion.gob.es/punto-unico-notificaciones/consultaRealizadas',
};
const ACTION = 'https://administracionelectronica.gob.es/notifica/ws/lema/';
const C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const B64 = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary';
const X509 = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-x509-token-profile-1.0#X509v3';
/** Texto escapado como lo deja la canonicalización (así lo firmado y lo enviado son idénticos). */
const xt = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;');

/**
 * Elementos del cuerpo: [nombre, valor | lista de hijos, atributos]. Se escriben ya en forma canónica (exc-c14n):
 * el espacio de nombres declarado en el elemento raíz de la operación, sin espacios entre etiquetas.
 */
function op(prefix, name, children) {
  const ser = (p, items) => items.filter((x) => x && x[1] !== undefined && x[1] !== null && x[1] !== '').map(([n, v, attrs]) => {
    const a = attrs ? Object.entries(attrs).map(([k, val]) => ` ${k}="${xt(val).replace(/"/g, '&quot;')}"`).join('') : '';
    return `<${p}:${n}${a}>${Array.isArray(v) ? ser(p, v) : xt(v)}</${p}:${n}>`;
  }).join('');
  return `<${prefix}:${name} xmlns:${prefix}="${NS[prefix]}">${ser(prefix, children)}</${prefix}:${name}>`;
}

/** Sobre SOAP firmado (cuerpo y sello de tiempo) con el certificado. */
function envelope(bodyXml, cert) {
  const id = () => crypto.randomBytes(10).toString('hex').toUpperCase();
  const bodyId = `id-${id()}`; const tsId = `TS-${id()}`; const certId = `X509-${id()}`;
  const now = new Date(); const exp = new Date(now.getTime() + 5 * 60e3);
  const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, '.000Z');
  // forma canónica de cada parte firmada (exc-c14n): xmlns visibles en el elemento raíz, atributos ordenados
  const ts = `<wsu:Timestamp xmlns:wsu="${NS.wsu}" wsu:Id="${tsId}"><wsu:Created>${iso(now)}</wsu:Created><wsu:Expires>${iso(exp)}</wsu:Expires></wsu:Timestamp>`;
  const body = `<soapenv:Body xmlns:soapenv="${NS.soap}" xmlns:wsu="${NS.wsu}" wsu:Id="${bodyId}">${bodyXml}</soapenv:Body>`;
  const dig = (s) => crypto.createHash('sha512').update(s, 'utf8').digest('base64');
  const ref = (uri, d) => `<ds:Reference URI="#${uri}"><ds:Transforms><ds:Transform Algorithm="${C14N}"></ds:Transform></ds:Transforms>`
    + `<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha512"></ds:DigestMethod><ds:DigestValue>${d}</ds:DigestValue></ds:Reference>`;
  const signedInfo = `<ds:SignedInfo xmlns:ds="${NS.ds}"><ds:CanonicalizationMethod Algorithm="${C14N}"></ds:CanonicalizationMethod>`
    + `<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha512"></ds:SignatureMethod>${ref(bodyId, dig(body))}${ref(tsId, dig(ts))}</ds:SignedInfo>`;
  const sig = crypto.sign('sha512', Buffer.from(signedInfo, 'utf8'), cert.keyPem).toString('base64');
  const der = cert.certPem.replace(/-----[^-]+-----|\s+/g, '');
  return `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="${NS.soap}"><soapenv:Header>`
    + `<wsse:Security xmlns:wsse="${NS.wsse}" xmlns:wsu="${NS.wsu}" soapenv:mustUnderstand="1">${ts}`
    + `<wsse:BinarySecurityToken EncodingType="${B64}" ValueType="${X509}" wsu:Id="${certId}">${der}</wsse:BinarySecurityToken>`
    + `<ds:Signature xmlns:ds="${NS.ds}">${signedInfo}<ds:SignatureValue>${sig}</ds:SignatureValue>`
    + `<ds:KeyInfo><wsse:SecurityTokenReference><wsse:Reference URI="#${certId}" ValueType="${X509}"></wsse:Reference></wsse:SecurityTokenReference></ds:KeyInfo>`
    + `</ds:Signature></wsse:Security></soapenv:Header>${body}</soapenv:Envelope>`;
}

// ---------- transporte ----------
const ENDPOINTS = { pro: 'https://gd-dehuws.redsara.es/ws/v2/lema', se: 'https://se-gd-dehuws.redsara.es/ws/v2/lema' };
const endpoint = (env) => process.env.DEHU_URL || ENDPOINTS[env === 'se' ? 'se' : 'pro'];
// las ya realizadas (aceptadas, rechazadas o leídas) van por otro servicio: /ws/v1/realizadas
const endpointRealizadas = (env) => endpoint(env).replace(/\/ws\/v2\/lema\/?$/, '/ws/v1/realizadas');

/** POST con Content-Length y «Expect: 100-continue» (lo pide la DEHú); devuelve { status, headers, body: Buffer }. */
function post(url, action, xml, { timeout = 60000 } = {}) {
  const u = new URL(url);
  const data = Buffer.from(xml, 'utf8');
  const lib = u.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const req = lib.request({ method: 'POST', hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, timeout,
      headers: { 'Content-Type': 'text/xml; charset=UTF-8', SOAPAction: `"${ACTION}${action}"`, 'Content-Length': data.length, Expect: '100-continue' } }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > 40 * 1024 * 1024) { req.destroy(httpError(502, 'Respuesta de la DEHú demasiado grande')); return; } chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    let sent = false;
    const send = () => { if (!sent) { sent = true; req.end(data); } };
    req.on('continue', send);
    setTimeout(send, 3000).unref(); // si el servidor no contesta al «100-continue», se manda igualmente
    req.on('timeout', () => req.destroy(httpError(504, 'La DEHú no contesta (tiempo agotado)')));
    req.on('error', (e) => reject(e.status ? e : httpError(502, `No se puede conectar con la DEHú: ${e.code || e.message}`)));
  });
}

/** Separa una respuesta multipart (SwA / MTOM): { xml, parts: Map(content-id → Buffer) }. */
function splitMultipart(res) {
  const ct = String(res.headers['content-type'] || '');
  const m = /boundary="?([^";]+)"?/i.exec(ct);
  if (!/multipart\//i.test(ct) || !m) return { xml: res.body.toString('utf8'), parts: new Map() };
  const sep = Buffer.from(`--${m[1]}`);
  const parts = new Map(); let xml = null;
  let pos = res.body.indexOf(sep);
  while (pos >= 0) {
    const start = pos + sep.length;
    if (res.body.subarray(start, start + 2).toString() === '--') break;
    const next = res.body.indexOf(sep, start);
    const chunk = res.body.subarray(start, next < 0 ? res.body.length : next);
    const hEnd = chunk.indexOf('\r\n\r\n');
    if (hEnd >= 0) {
      const head = chunk.subarray(0, hEnd).toString('latin1');
      let content = chunk.subarray(hEnd + 4);
      if (content.subarray(-2).toString() === '\r\n') content = content.subarray(0, -2);
      const cid = (/content-id:\s*<?([^>\r\n]+)>?/i.exec(head) || [])[1];
      if (/content-transfer-encoding:\s*base64/i.test(head)) content = Buffer.from(content.toString('latin1').replace(/\s+/g, ''), 'base64');
      if (xml === null && /xml/i.test(head)) xml = content.toString('utf8'); else if (cid) parts.set(cid.trim(), content);
    }
    pos = next;
  }
  return { xml: xml || '', parts };
}

// lectura sencilla de XML por nombre local (sin importar el prefijo)
const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCodePoint(parseInt(x, 16))).replace(/&#(\d+);/g, (_, x) => String.fromCodePoint(Number(x))).replace(/&amp;/g, '&');
function blocks(xml, name) {
  const re = new RegExp(`<(?:[\\w.-]+:)?${name}(\\s[^>]*)?(?:/>|>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}>)`, 'g');
  const out = []; let m;
  while ((m = re.exec(xml))) out.push({ attrs: m[1] || '', inner: m[2] || '' });
  return out;
}
const tag = (xml, name) => { const b = blocks(xml, name)[0]; return b ? unesc(b.inner.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim() : ''; };

/** Llama a una operación; si la DEHú devuelve un error (SOAP Fault o código ≠ 200), lanza su texto. */
async function call(cfg, action, bodyXml, url = endpoint(cfg.env)) {
  const res = await post(url, action, envelope(bodyXml, cfg.cert));
  const { xml, parts } = splitMultipart(res);
  const fault = blocks(xml, 'Fault')[0];
  if (fault || res.status >= 400) {
    const msg = fault ? tag(fault.inner, 'faultstring') || tag(fault.inner, 'Text') : `HTTP ${res.status}`;
    throw httpError(502, `DEHú: ${msg || 'error sin descripción'}${/^(4101|4102|1107|3004|3016)\b/.test(msg) ? ' (¿está dada de alta la empresa como Gran Destinatario en la DEHú con este certificado?)' : ''}`);
  }
  const code = tag(xml, 'codigoRespuesta');
  if (code && !/^(0|200)$/.test(code)) {
    throw Object.assign(httpError(502, `DEHú ${code}: ${tag(xml, 'descripcionRespuesta') || 'error'}`), { dehuCode: code });
  }
  return { xml, parts };
}

const iso8601 = (d) => {
  const z = new Date(d); const p = (n) => String(n).padStart(2, '0');
  return `${z.getUTCFullYear()}-${p(z.getUTCMonth() + 1)}-${p(z.getUTCDate())}T${p(z.getUTCHours())}:${p(z.getUTCMinutes())}:${p(z.getUTCSeconds())}+00:00`;
};

/** Notificaciones y comunicaciones pendientes de la empresa (titular o destinatario). Recorre todas las páginas. */
async function localiza(cfg, { nif, since = null, maxPages = 10 } = {}) {
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    let xml;
    try {
      ({ xml } = await call(cfg, 'Localiza', op('loc', 'Localiza', [
        ['nifTitular', nif], ['nifDestinatario', nif], ['fechaDesde', since ? iso8601(since) : null], ['fechaHasta', since ? iso8601(new Date()) : null],
        page > 1 ? ['opcionesLocaliza', [['opcion', String(page), { tipo: 'dehu.paginador.pagina' }]]] : null,
      ])));
    } catch (e) {
      // 1216 «el número de página excede el máximo»: la DEHú lo da cuando no hay nada pendiente (0 páginas) o se acabaron las páginas
      if (e.dehuCode === '1216' || /^DEHú: 1216\b/.test(e.message)) break;
      throw e;
    }
    for (const it of blocks(blocks(xml, 'envios')[0] ? blocks(xml, 'envios')[0].inner : '', 'item')) {
      const x = it.inner;
      const org = blocks(x, 'organismoEmisor')[0]; const root = blocks(x, 'organismoEmisorRaiz')[0]; const tit = blocks(x, 'titular')[0];
      out.push({
        identificador: tag(x, 'identificador'), codigoOrigen: tag(x, 'codigoOrigen'), concepto: tag(x, 'concepto'), descripcion: tag(x, 'descripcion'),
        organismo: org ? tag(org.inner, 'nombreOrganismo') : '', organismo_codigo: org ? tag(org.inner, 'codigoOrganismo') : '',
        organismo_raiz: root ? tag(root.inner, 'nombreOrganismo') : '',
        fecha: tag(x, 'fechaPuestaDisposicion'), tipoEnvio: tag(x, 'tipoEnvio'), vinculo: tag(x, 'vinculo'),
        titular: tit ? tag(tit.inner, 'nombreTitular') : '', titular_nif: tit ? tag(tit.inner, 'nifTitular') : '',
      });
    }
    if (!/^(1|true)$/i.test(tag(xml, 'hayMasResultados'))) break;
  }
  return out;
}

/** Contenido de un adjunto referenciado (cid:…, xop:Include) o en línea en base64. */
function attachmentOf(block, parts) {
  const href = (/href="cid:([^"]+)"/i.exec(block) || [])[1];
  if (href) { const k = decodeURIComponent(href); return parts.get(k) || parts.get(`<${k}>`) || [...parts.entries()].find(([c]) => c.includes(k))?.[1] || null; }
  // en línea: el <contenido> (puede ir dentro de otro <contenido>, como en ConsultaRealizadas) que solo lleva base64
  const inner = (/<(?:[\w-]+:)?contenido(?:\s[^>]*)?>([A-Za-z0-9+/=\s]+)<\//.exec(block) || [])[1];
  if (inner && inner.trim()) return Buffer.from(inner.replace(/\s+/g, ''), 'base64');
  return null;
}

/**
 * Accede a una notificación o comunicación: la DA POR NOTIFICADA (comparecencia). Devuelve el documento
 * { name, mime, buffer | link }, la fecha del evento y el CSV del acuse.
 */
async function peticionAcceso(cfg, env, receptor) {
  const { xml, parts } = await call(cfg, 'PeticionAcceso', op('pac', 'PeticionAcceso', [
    ['identificador', env.identificador], ['codigoOrigen', env.codigoOrigen], ['nifReceptor', receptor.nif], ['nombreReceptor', receptor.name],
    ['evento', '1'], ['concepto', env.concepto],
  ]));
  return docOf(xml, parts);
}

/** Documento, anexos, fecha y CSV de una respuesta de PeticionAcceso o ConsultaRealizadas. */
function docOf(xml, parts) {
  const doc = blocks(xml, 'documento')[0];
  const out = { fecha: tag(xml, 'fechaEvento'), csv: tag(xml, 'csvResguardo'), acuse_ref: tag(xml, 'referenciaPdfAcuse'), doc: null, anexos: [] };
  if (doc) {
    const d = doc.inner;
    out.doc = { name: tag(d, 'nombre') || 'notificacion.pdf', mime: tag(d, 'mimeType') || '', buffer: attachmentOf(d, parts), link: tag(d, 'enlaceDocumento') || null };
    if (out.doc.buffer && !out.doc.mime) out.doc.mime = out.doc.buffer.subarray(0, 4).toString() === '%PDF' ? 'application/pdf' : out.doc.buffer.subarray(0, 2).toString() === 'PK' ? 'application/zip' : 'application/octet-stream';
  }
  for (const a of blocks(xml, 'anexoUrl')) out.anexos.push({ name: tag(a.inner, 'nombre'), link: tag(a.inner, 'enlaceDocumento') });
  for (const a of blocks(xml, 'anexoReferencia')) out.anexos.push({ name: tag(a.inner, 'nombre'), ref: tag(a.inner, 'referenciaDocumento') });
  return out;
}

/**
 * Contenido de una notificación YA REALIZADA (aceptada o rechazada) o de una comunicación ya leída. No comparece ni
 * cambia nada en la DEHú: sirve para traer el documento de las que se abrieron por otra vía (web de la DEHú, sede…).
 */
async function consultaRealizadas(cfg, env, receptor) {
  const { xml, parts } = await call(cfg, 'ConsultaRealizadas', op('cre', 'ConsultaRealizadas', [
    ['identificador', env.identificador], ['codigoOrigen', env.codigoOrigen], ['nifPeticion', receptor.nif], ['nombrePeticion', receptor.name],
    ['concepto', env.concepto],
  ]), endpointRealizadas(cfg.env));
  return docOf(xml, parts);
}

/** El acuse en PDF de una comparecencia (por su CSV o su referencia). */
async function acusePdf(cfg, env, nif, { csv, ref }) {
  const { xml, parts } = await call(cfg, 'ConsultaAcusePdf', op('pcap', 'ConsultaAcusePdf', [
    ['nifReceptor', nif], ['identificador', env.identificador], ['codigoOrigen', env.codigoOrigen],
    ['identificadorAcusePdf', [csv ? ['csvResguardo', csv] : ['referencia', ref]]],
  ]));
  const a = blocks(xml, 'acusePdf')[0];
  return a ? { name: tag(a.inner, 'nombreAcuse') || 'acuse.pdf', buffer: attachmentOf(a.inner, parts) } : null;
}

module.exports = { readCertificate, certInfo, envelope, op, localiza, peticionAcceso, consultaRealizadas, acusePdf, splitMultipart, blocks, tag, ENDPOINTS, endpoint };
