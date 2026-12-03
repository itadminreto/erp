'use strict';
// Llamadas desde el ERP con la centralita (Asterisk / FreePBX / Issabel…) por AMI (Asterisk Manager Interface):
// «Originate» hace sonar la extensión del usuario y, al descolgar, marca el número (click-to-call).
const net = require('net');
const { get } = require('./db');
const { decrypt } = require('./crypto');
const V = require('./validators');

const TECHS = ['PJSIP', 'SIP', 'IAX2', 'Local'];
const EXT_RE = /^[A-Za-z0-9_-]{1,20}$/;

/** Ajustes de la centralita (la contraseña, descifrada). */
async function amiConfig() {
  const rows = Object.fromEntries((await Promise.all(['ami_enabled', 'ami_host', 'ami_port', 'ami_user', 'ami_secret', 'ami_context', 'ami_tech', 'ami_prefix', 'ami_intl', 'ami_timeout', 'ami_cid_mode', 'ami_ddis']
    .map(async (k) => [k, ((await get('SELECT value FROM settings WHERE `key` = ?', k)) || {}).value || '']))));
  let secret = '';
  try { secret = rows.ami_secret ? decrypt(rows.ami_secret) : ''; } catch { secret = ''; }
  return {
    enabled: rows.ami_enabled === '1' && !!rows.ami_host && !!rows.ami_user,
    host: rows.ami_host, port: Number(rows.ami_port) || 5038, user: rows.ami_user, secret,
    context: rows.ami_context || 'from-internal', tech: TECHS.includes(rows.ami_tech) ? rows.ami_tech : 'PJSIP',
    prefix: rows.ami_prefix || '', intl: rows.ami_intl === '1', timeout: Math.min(Math.max(Number(rows.ami_timeout) || 30, 5), 120),
    // identificador de llamada saliente: el de cada extensión en la centralita ('ext') o un DDI por extensión fijado aquí ('ddi')
    cidMode: rows.ami_cid_mode === 'ddi' ? 'ddi' : 'ext', ddis: parseDdis(rows.ami_ddis),
  };
}
/** «201=942123456» por línea → { '201': '942123456' }. */
function parseDdis(txt) {
  const out = {};
  for (const line of String(txt || '').split(/[\r\n;,]+/)) {
    const m = line.trim().match(/^([A-Za-z0-9_-]{1,20})\s*[=:]\s*\+?([0-9]{3,15})$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** Paquete AMI (líneas «Clave: valor» y una línea en blanco; un valor lista = varias líneas, p. ej. Variable). */
const packet = (o) => Object.entries(o).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => `${k}: ${String(x).replace(/[\r\n]+/g, ' ')}`)).join('\r\n') + '\r\n\r\n';
const parse = (block) => Object.fromEntries(block.split('\r\n').map((l) => { const i = l.indexOf(':'); return i < 0 ? [l, ''] : [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));

/**
 * Abre una sesión AMI, entra con usuario y contraseña, ejecuta las acciones en orden y sale.
 * Devuelve las respuestas de cada acción. Errores con mensaje en español.
 */
function amiRun(cfg, actions, { timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: cfg.host, port: cfg.port });
    let buf = ''; let banner = null; let step = -1; const out = []; let done = false;
    const list = [{ Action: 'Login', Username: cfg.user, Secret: cfg.secret, Events: 'off' }, ...actions];
    const finish = (err, val) => {
      if (done) return; done = true; clearTimeout(timer);
      try { sock.write(packet({ Action: 'Logoff', ActionID: 'erp-bye' })); } catch { /* nada */ }
      sock.end(); setTimeout(() => sock.destroy(), 200);
      err ? reject(err) : resolve(val);
    };
    const fail = (msg) => finish(Object.assign(new Error(msg), { status: 502 }));
    const timer = setTimeout(() => fail(`La centralita ${cfg.host}:${cfg.port} no responde (tiempo agotado)`), timeoutMs);
    const next = () => {
      step++;
      if (step >= list.length) return finish(null, out);
      sock.write(packet({ ...list[step], ActionID: `erp-${step}` }));
    };
    sock.setEncoding('utf8');
    sock.on('data', (d) => {
      buf += d;
      if (banner === null) { // primera línea: «Asterisk Call Manager/x.y»
        const i = buf.indexOf('\r\n'); if (i < 0) return;
        banner = buf.slice(0, i); buf = buf.slice(i + 2);
        if (!/Call Manager/i.test(banner)) return fail(`En ${cfg.host}:${cfg.port} no contesta una interfaz AMI de Asterisk`);
        next();
      }
      let j;
      while ((j = buf.indexOf('\r\n\r\n')) >= 0) {
        const msg = parse(buf.slice(0, j)); buf = buf.slice(j + 4);
        if (msg.ActionID !== `erp-${step}` || !msg.Response) continue; // eventos u otras respuestas
        if (/^error$/i.test(msg.Response)) {
          return fail(step === 0 ? `La centralita rechaza el usuario o la contraseña AMI (${msg.Message || 'Authentication failed'})` : `La centralita no ha podido hacerlo: ${msg.Message || 'error'}`);
        }
        if (step > 0) out.push(msg);
        next();
      }
    });
    sock.on('error', (e) => fail(e.code === 'ECONNREFUSED' ? `La centralita ${cfg.host}:${cfg.port} rechaza la conexión (¿AMI activado y puerto correcto?)`
      : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? `No se llega a la centralita ${cfg.host}` : `Centralita: ${e.message}`));
    sock.on('close', () => { if (!done) fail('La centralita ha cerrado la conexión'); });
  });
}

/** Número tal como lo marca la centralita: prefijo de línea exterior + número (internacionales con 00). */
function dialString(cfg, phone) {
  const r = V.checkPhone(phone);
  if (!r.ok) throw Object.assign(new Error(`Número no válido: ${r.msg}`), { status: 400 });
  if (r.country !== 'ES' && !cfg.intl) throw Object.assign(new Error('Las llamadas internacionales están desactivadas en Ajustes → Centralita'), { status: 403 });
  return { dial: `${cfg.prefix}${r.country === 'ES' ? r.value : '00' + r.value.slice(1)}`, display: V.phoneInfo(r.value).display };
}

/** Llama: suena la extensión y, al descolgar, marca el número. */
async function originate(cfg, extension, phone) {
  if (!EXT_RE.test(String(extension || ''))) throw Object.assign(new Error('Extensión no válida'), { status: 400 });
  const { dial, display } = dialString(cfg, phone);
  const channel = cfg.tech === 'Local' ? `Local/${extension}@${cfg.context}` : `${cfg.tech}/${extension}`;
  // Identificador de llamada saliente:
  //  · 'ext': la llamada sale «como la extensión», y la centralita aplica el DDI que tiene configurado para ella
  //    (FreePBX / Issabel lo buscan con AMPUSER y REALCALLERIDNUM; sin ellas usan el de la troncal).
  //  · 'ddi': se fuerza el DDI de la tabla de Ajustes (si la extensión no está en la tabla, como 'ext').
  const ddi = cfg.cidMode === 'ddi' ? cfg.ddis[extension] : null;
  const cidNum = ddi || extension;
  const vars = ddi ? [] : [`AMPUSER=${extension}`, `REALCALLERIDNUM=${extension}`, `__AMPUSER=${extension}`];
  const [r] = await amiRun(cfg, [{
    Action: 'Originate', Channel: channel, Context: cfg.context, Exten: dial, Priority: 1,
    // en el teléfono del usuario se ve a quién va a llamar
    CallerID: `"${display}" <${cidNum}>`, ...(vars.length ? { Variable: vars } : {}), Timeout: cfg.timeout * 1000, Async: 'true', Account: 'ERP',
  }]);
  return { dial, display, channel, callerid: ddi ? `DDI ${ddi} (forzado en el ERP)` : `el de la extensión ${extension} en la centralita`, message: r && r.Message };
}

/**
 * ¿Existe la extensión en la centralita? true / false, o null si no se puede saber (centralita caída o sin permiso
 * para consultarlo): en ese caso no se bloquea al usuario.
 */
async function extensionExists(cfg, ext) {
  if (!EXT_RE.test(String(ext || ''))) return false;
  const action = cfg.tech === 'PJSIP' ? { Action: 'PJSIPShowEndpoint', Endpoint: ext }
    : cfg.tech === 'SIP' ? { Action: 'SIPshowpeer', Peer: ext }
      : { Action: 'ExtensionState', Exten: ext, Context: cfg.context };
  try {
    const [r] = await amiRun(cfg, [action], { timeoutMs: 5000 });
    if (action.Action === 'ExtensionState') return !(r && String(r.Status) === '-1'); // -1: no existe (sin «hint»)
    return true;
  } catch (e) {
    const m = String(e.message || '');
    if (/permission denied|privilege/i.test(m)) return null; // el usuario AMI no puede consultarlo
    if (/no ha podido hacerlo/.test(m)) return false; // la centralita responde «Error»: no existe
    return null; // caída, tiempo agotado…
  }
}

/** Prueba de conexión: entra y hace «Ping». */
async function testConnection(cfg) {
  const t0 = Date.now();
  const [r] = await amiRun(cfg, [{ Action: 'Ping' }]);
  return { ok: true, ms: Date.now() - t0, ping: r && (r.Ping || r.Response) };
}

module.exports = { amiConfig, amiRun, originate, testConnection, dialString, extensionExists, TECHS, EXT_RE };
