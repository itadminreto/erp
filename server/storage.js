'use strict';
// Almacén de archivos (escaneos, PDF, fotos…) fuera de la base de datos.
// Cada archivo se guarda UNA vez por contenido: su nombre es la huella SHA-256 (ab/cd/abcdef…), así que un mismo PDF
// subido dos veces no ocupa el doble y un archivo guardado nunca cambia (las copias incrementales son triviales).
// La base de datos solo guarda la huella, el nombre, el tipo y el tamaño.
//
// Tipos de almacén:
//   local  carpeta del propio servidor (o un disco montado)
//   smb    carpeta compartida de Windows / NAS (la monta el sistema: deploy/almacen-montar.js)
//   nfs    carpeta NFS de un NAS (ídem)
//   sftp   servidor SSH/SFTP
//   ftp    servidor FTP o FTPS
//   s3     S3 de Amazon o compatible (MinIO, Wasabi, Backblaze B2, Cloudflare R2…)
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { all, get, run } = require('./db');
const { encrypt, decrypt } = require('./crypto');

const TYPES = ['local', 'smb', 'nfs', 'sftp', 'ftp', 's3'];
const TYPE_LABEL = { local: 'Disco de este servidor', smb: 'Carpeta compartida (SMB / Windows / NAS)', nfs: 'Carpeta NFS (NAS)', sftp: 'SFTP (SSH)', ftp: 'FTP / FTPS', s3: 'S3 / MinIO' };
const SECRET_KEYS = ['password', 'secret_key', 'private_key'];
const MOUNT_ROOT = '/mnt/erp';
const MARKER = '.erp-almacen';
const HASH_RE = /^[a-f0-9]{64}$/;
const httpError = (status, msg) => Object.assign(new Error(msg), { status });
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const rel = (hash) => `${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}`;
const parse = (s) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
const mountName = (id) => `almacen-${id}`;
const mountPath = (id) => `${MOUNT_ROOT}/${mountName(id)}`;

// ---------- configuración ----------
const S = (v, n = 300) => String(v ?? '').trim().slice(0, n);
const HOST_RE = /^[A-Za-z0-9.\-:\[\]]{1,253}$/;
/** Valida y limpia la configuración de un almacén según su tipo. Los secretos se guardan cifrados. */
function cleanConfig(type, c = {}, prev = {}) {
  if (!TYPES.includes(type)) throw httpError(400, 'Tipo de almacén no válido');
  const secret = (k) => { const v = c[k]; if (v === undefined || v === '••••••••') return prev[k] || ''; return v ? encrypt(String(v)) : ''; };
  const host = () => { const h = S(c.host, 253); if (!HOST_RE.test(h)) throw httpError(400, 'Servidor no válido (IP o nombre)'); return h; };
  const port = (d) => { const p = Number(c.port || d); if (!(p >= 1 && p <= 65535)) throw httpError(400, 'Puerto no válido'); return p; };
  const dir = (d = '') => { const p = S(c.path ?? d, 300).replace(/\\/g, '/'); if (p.split('/').includes('..')) throw httpError(400, 'Ruta no válida'); return p; };
  switch (type) {
    case 'local': {
      const p = dir();
      if (!path.isAbsolute(p)) throw httpError(400, 'Indica la ruta completa de la carpeta (p. ej. /srv/archivos)');
      return { path: path.normalize(p) };
    }
    case 'smb': {
      const share = S(c.share, 200).replace(/\\/g, '/').replace(/^\/+/, '');
      if (!/^[^/]+(\/[^/]+)*$/.test(share)) throw httpError(400, 'Carpeta compartida no válida (p. ej. archivos o escaneos/erp)');
      const user = S(c.user, 100);
      if (user && !/^[^\s,=]{1,100}$/.test(user)) throw httpError(400, 'Usuario no válido');
      const domain = S(c.domain, 60);
      if (domain && !/^[A-Za-z0-9._-]{1,60}$/.test(domain)) throw httpError(400, 'Dominio no válido');
      const vers = ['3.1.1', '3.0', '2.1', '2.0', '1.0'].includes(c.vers) ? c.vers : '3.0';
      return { host: host(), share, user, password: secret('password'), domain, vers };
    }
    case 'nfs': {
      const p = dir();
      if (!p.startsWith('/')) throw httpError(400, 'Ruta exportada no válida (p. ej. /volume1/erp)');
      return { host: host(), path: p, vers: ['4.2', '4.1', '4', '3'].includes(c.vers) ? c.vers : '4.1' };
    }
    case 'sftp':
      return { host: host(), port: port(22), user: S(c.user, 100), password: secret('password'), private_key: secret('private_key'), path: dir('/') || '/' };
    case 'ftp':
      return { host: host(), port: port(21), user: S(c.user, 100) || 'anonymous', password: secret('password'), path: dir('/') || '/',
        secure: ['no', 'explicit', 'implicit'].includes(c.secure) ? c.secure : 'explicit', insecure_cert: !!c.insecure_cert };
    case 's3': {
      const endpoint = S(c.endpoint, 300).replace(/\/+$/, '');
      if (!/^https?:\/\/[^\s/]+$/.test(endpoint)) throw httpError(400, 'Dirección del servicio no válida (p. ej. https://s3.eu-west-1.amazonaws.com o http://192.168.0.50:9000)');
      const bucket = S(c.bucket, 63);
      if (!/^[a-z0-9][a-z0-9.-]{1,62}$/.test(bucket)) throw httpError(400, 'Nombre del contenedor (bucket) no válido');
      return { endpoint, region: S(c.region, 40) || 'us-east-1', bucket, access_key: S(c.access_key, 200), secret_key: secret('secret_key'),
        prefix: S(c.prefix, 200).replace(/^\/+|\/+$/g, ''), path_style: c.path_style !== false };
    }
  }
}
/** Configuración para enseñar (sin secretos). */
function publicConfig(cfg) {
  const o = { ...cfg };
  for (const k of SECRET_KEYS) if (k in o) o[k] = o[k] ? '••••••••' : '';
  return o;
}
const plainSecret = (v) => { try { return v ? decrypt(v) : ''; } catch { return ''; } };
/** Dónde está, para leerlo de un vistazo. */
function describeWhere(type, c) {
  switch (type) {
    case 'local': return c.path;
    case 'smb': return `\\\\${c.host}\\${c.share.replace(/\//g, '\\')}`;
    case 'nfs': return `${c.host}:${c.path}`;
    case 'sftp': return `sftp://${c.user ? c.user + '@' : ''}${c.host}:${c.port}${c.path}`;
    case 'ftp': return `ftp${c.secure !== 'no' ? 's' : ''}://${c.user ? c.user + '@' : ''}${c.host}:${c.port}${c.path}`;
    case 's3': return `${c.endpoint}/${c.bucket}${c.prefix ? '/' + c.prefix : ''}`;
    default: return '';
  }
}

/** Errores de conexión habituales, en español. */
function netMessage(what, host, e) {
  const m = String((e && e.message) || e);
  const code = (e && (e.code || (e.cause && e.cause.code))) || '';
  let t = m;
  if (/authentication|530|login incorrect|permission denied/i.test(m)) t = 'usuario o contraseña incorrectos';
  else if (code === 'ECONNREFUSED' || /ECONNREFUSED/.test(m)) t = 'el servidor rechaza la conexión (¿puerto equivocado o servicio parado?)';
  else if (['ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code) || /timed? ?out|EHOSTUNREACH|ENETUNREACH/i.test(m)) t = 'no se llega al servidor (¿apagado, IP equivocada o cortafuegos?)';
  else if (code === 'ENOTFOUND' || /ENOTFOUND|getaddrinfo/.test(m)) t = 'no se encuentra ese nombre de servidor';
  else if (/certificate|self.signed|TLS|SSL/i.test(m)) t = `problema con el certificado o el cifrado (${m})`;
  return `${what} ${host}: ${t}`;
}

// ---------- controladores ----------
/** Carpeta (local o montada). Escritura atómica: primero .tmp y luego se renombra. */
function folderDriver(root, { mounted = false, storeId } = {}) {
  const full = (hash) => path.join(root, rel(hash));
  const ready = async () => {
    if (!mounted) { await fsp.mkdir(root, { recursive: true }); return; }
    // carpeta de red: si no está montada, NO se escribe en el disco local por error
    try { await fsp.access(path.join(root, MARKER)); } catch {
      throw httpError(503, 'La carpeta de red del almacén no está disponible (¿NAS apagado o sin conexión?)');
    }
  };
  return {
    async put(hash, buf) {
      await ready();
      const f = full(hash);
      await fsp.mkdir(path.dirname(f), { recursive: true });
      const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
      await fsp.writeFile(tmp, buf, { mode: 0o640 });
      await fsp.rename(tmp, f);
    },
    async get(hash) { await ready(); return fsp.readFile(full(hash)); },
    async del(hash) { await ready(); await fsp.unlink(full(hash)).catch((e) => { if (e.code !== 'ENOENT') throw e; }); },
    async has(hash) { try { await fsp.access(full(hash)); return true; } catch { return false; } },
    // archivos con nombre (copias de seguridad): name = 'copias/erp_….json.gz'
    async putNamed(name, localFile) {
      await ready();
      const f = path.join(root, name);
      await fsp.mkdir(path.dirname(f), { recursive: true });
      const tmp = `${f}.${process.pid}.tmp`;
      await fsp.copyFile(localFile, tmp); await fsp.chmod(tmp, 0o600).catch(() => {}); await fsp.rename(tmp, f);
    },
    async listNamed(dir) {
      await ready();
      const d = path.join(root, dir);
      let names; try { names = await fsp.readdir(d); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
      const out = [];
      for (const n of names) { try { const st = await fsp.stat(path.join(d, n)); if (st.isFile()) out.push({ name: n, size: st.size, mtime: st.mtime.toISOString() }); } catch { /* nada */ } }
      return out;
    },
    async delNamed(name) { await ready(); await fsp.unlink(path.join(root, name)).catch((e) => { if (e.code !== 'ENOENT') throw e; }); },
    async getNamed(name, localFile) { await ready(); await fsp.copyFile(path.join(root, name), localFile); },
    async test() {
      if (mounted) {
        try { await fsp.access(path.join(root, MARKER)); } catch {
          // primera vez: si está montada, se deja la marca
          if (!(await isMountPoint(root))) throw httpError(503, 'La carpeta de red no está montada');
          await fsp.writeFile(path.join(root, MARKER), `almacén ${storeId} del ERP\n`);
        }
      } else await fsp.mkdir(root, { recursive: true });
      const probe = path.join(root, `.prueba-${Date.now()}`);
      await fsp.writeFile(probe, 'ok'); await fsp.readFile(probe); await fsp.unlink(probe);
      return true;
    },
    close() {},
  };
}
async function isMountPoint(p) {
  try { return (await fsp.readFile('/proc/mounts', 'utf8')).split('\n').some((l) => l.split(' ')[1] === p); } catch { return false; }
}

/** Ejecuta las operaciones de una en una sobre una conexión que se reutiliza (FTP/SFTP no admiten operaciones a la vez). */
function serialClient(connect, closeFn, { idleMs = 60e3 } = {}) {
  let client = null, chain = Promise.resolve(), timer = null;
  const drop = async () => { const c = client; client = null; if (c) try { await closeFn(c); } catch { /* nada */ } };
  const op = (fn) => {
    const p = chain.then(async () => {
      clearTimeout(timer);
      for (let attempt = 0; ; attempt++) {
        try {
          if (!client) client = await connect();
          return await fn(client);
        } catch (e) {
          if (e.status || attempt >= 1 || e.code === 'ENOENT' || e.code === 550 || /No such file|not found/i.test(e.message)) throw e;
          await drop(); // conexión caída: se reintenta una vez con una nueva
        }
      }
    }).finally(() => { clearTimeout(timer); timer = setTimeout(drop, idleMs); if (timer.unref) timer.unref(); });
    chain = p.catch(() => {});
    return p;
  };
  return { op, close: drop };
}

function sftpDriver(c) {
  const SftpClient = require('ssh2-sftp-client');
  const base = (c.path || '/').replace(/\/+$/, '') || '';
  const full = (hash) => `${base}/${rel(hash)}`;
  const sc = serialClient(async () => {
    const cl = new SftpClient();
    const opts = { host: c.host, port: c.port, username: c.user, readyTimeout: 15000, retries: 0 };
    const pw = plainSecret(c.password), key = plainSecret(c.private_key);
    if (key) opts.privateKey = key; else opts.password = pw;
    try { await cl.connect(opts); } catch (e) { throw httpError(502, netMessage('SFTP', c.host, e)); }
    return cl;
  }, (cl) => cl.end());
  const notFound = (e) => e.code === 2 || /No such file/i.test(e.message);
  return {
    put: (hash, buf) => sc.op(async (cl) => {
      const f = full(hash);
      await cl.mkdir(path.posix.dirname(f), true).catch(() => {});
      await cl.put(buf, `${f}.tmp`);
      await cl.rename(`${f}.tmp`, f).catch(async (e) => { if (await cl.exists(f)) await cl.delete(`${f}.tmp`).catch(() => {}); else throw e; });
    }),
    get: (hash) => sc.op((cl) => cl.get(full(hash))).catch((e) => { throw notFound(e) ? Object.assign(e, { code: 'ENOENT' }) : e; }),
    del: (hash) => sc.op((cl) => cl.delete(full(hash)).catch((e) => { if (!notFound(e)) throw e; })),
    has: (hash) => sc.op(async (cl) => !!(await cl.exists(full(hash)))),
    putNamed: (name, localFile) => sc.op(async (cl) => {
      const f = `${base}/${name}`;
      await cl.mkdir(path.posix.dirname(f), true).catch(() => {});
      await cl.fastPut(localFile, `${f}.tmp`);
      await cl.delete(f).catch(() => {});
      await cl.rename(`${f}.tmp`, f);
    }),
    listNamed: (dir) => sc.op(async (cl) => {
      const d = `${base}/${dir}`;
      if (!(await cl.exists(d))) return [];
      return (await cl.list(d)).filter((x) => x.type === '-').map((x) => ({ name: x.name, size: x.size, mtime: new Date(x.modifyTime).toISOString() }));
    }),
    delNamed: (name) => sc.op((cl) => cl.delete(`${base}/${name}`).catch((e) => { if (!notFound(e)) throw e; })),
    getNamed: (name, localFile) => sc.op((cl) => cl.fastGet(`${base}/${name}`, localFile)),
    test: () => sc.op(async (cl) => {
      const probe = `${base}/.prueba-erp-${Date.now()}`;
      await cl.mkdir(base || '/', true).catch(() => {});
      await cl.put(Buffer.from('ok'), probe); await cl.get(probe); await cl.delete(probe);
      return true;
    }),
    close: sc.close,
  };
}

function ftpDriver(c) {
  const ftp = require('basic-ftp');
  const { Writable, Readable } = require('stream');
  const base = (c.path || '/').replace(/\/+$/, '') || '';
  const full = (hash) => `${base}/${rel(hash)}`;
  const sc = serialClient(async () => {
    const cl = new ftp.Client(30000);
    try {
      await cl.access({ host: c.host, port: c.port, user: c.user, password: plainSecret(c.password),
        secure: c.secure === 'implicit' ? 'implicit' : c.secure === 'explicit', secureOptions: c.insecure_cert ? { rejectUnauthorized: false } : undefined });
    } catch (e) { cl.close(); throw httpError(502, netMessage('FTP', c.host, e)); }
    return cl;
  }, (cl) => cl.close());
  const missing = (e) => e.code === 550 || /550/.test(e.message);
  return {
    put: (hash, buf) => sc.op(async (cl) => {
      const f = full(hash);
      await cl.ensureDir(path.posix.dirname(f));
      await cl.cd('/');
      await cl.uploadFrom(Readable.from(buf), `${f}.tmp`);
      await cl.rename(`${f}.tmp`, f).catch(async () => { await cl.remove(f).catch(() => {}); await cl.rename(`${f}.tmp`, f); });
    }),
    get: (hash) => sc.op(async (cl) => {
      const parts = [];
      await cl.downloadTo(new Writable({ write(ch, _e, cb) { parts.push(ch); cb(); } }), full(hash));
      return Buffer.concat(parts);
    }).catch((e) => { throw missing(e) ? Object.assign(e, { code: 'ENOENT' }) : e; }),
    del: (hash) => sc.op((cl) => cl.remove(full(hash)).catch((e) => { if (!missing(e)) throw e; })),
    has: (hash) => sc.op(async (cl) => { try { await cl.size(full(hash)); return true; } catch { return false; } }),
    putNamed: (name, localFile) => sc.op(async (cl) => {
      const f = `${base}/${name}`;
      await cl.ensureDir(path.posix.dirname(f)); await cl.cd('/');
      await cl.uploadFrom(localFile, `${f}.tmp`);
      await cl.remove(f).catch(() => {});
      await cl.rename(`${f}.tmp`, f);
    }),
    listNamed: (dir) => sc.op(async (cl) => {
      try { return (await cl.list(`${base}/${dir}`)).filter((x) => x.isFile).map((x) => ({ name: x.name, size: x.size, mtime: x.modifiedAt ? x.modifiedAt.toISOString() : null })); } catch (e) { if (missing(e)) return []; throw e; }
    }),
    delNamed: (name) => sc.op((cl) => cl.remove(`${base}/${name}`).catch((e) => { if (!missing(e)) throw e; })),
    getNamed: (name, localFile) => sc.op((cl) => cl.downloadTo(localFile, `${base}/${name}`)),
    test: () => sc.op(async (cl) => {
      await cl.ensureDir(base || '/'); await cl.cd('/');
      const probe = `${base}/.prueba-erp-${Date.now()}`;
      await cl.uploadFrom(Readable.from(Buffer.from('ok')), probe); await cl.remove(probe);
      return true;
    }),
    close: sc.close,
  };
}

/** S3 (firma AWS v4, sin dependencias). */
function s3Driver(c) {
  const secret = plainSecret(c.secret_key);
  const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
  const keyOf = (hash) => `${c.prefix ? c.prefix + '/' : ''}${rel(hash)}`;
  const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
  async function req(method, key, body, { query = {}, timeout = 60000 } = {}) {
    const u = new URL(c.endpoint);
    const qs = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join('&');
    const host = c.path_style ? u.host : `${c.bucket}.${u.host}`;
    const p = (c.path_style ? `/${c.bucket}` : '') + (key ? '/' + key.split('/').map(enc).join('/') : '/');
    const now = new Date();
    const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const day = amzDate.slice(0, 8);
    const payloadHash = sha256(body || Buffer.alloc(0));
    const headers = { host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
    const names = Object.keys(headers).sort();
    const canonical = [method, p, qs, names.map((n) => `${n}:${headers[n]}\n`).join(''), names.join(';'), payloadHash].join('\n');
    const scope = `${day}/${c.region}/s3/aws4_request`;
    const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(Buffer.from(canonical))].join('\n');
    const kSign = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), c.region), 's3'), 'aws4_request');
    const sig = crypto.createHmac('sha256', kSign).update(toSign).digest('hex');
    const auth = `AWS4-HMAC-SHA256 Credential=${c.access_key}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}`;
    let r;
    try {
      r = await fetch(`${u.protocol}//${host}${p}${qs ? '?' + qs : ''}`, { method, body: body || undefined, headers: { ...headers, Authorization: auth }, signal: AbortSignal.timeout(timeout) });
    } catch (e) { throw httpError(502, netMessage('S3', u.host, e)); }
    return r;
  }
  const fail = async (r, what) => {
    const t = await r.text().catch(() => '');
    const code = (t.match(/<Code>([^<]+)/) || [])[1] || r.status;
    const why = { NoSuchBucket: 'el contenedor (bucket) no existe', AccessDenied: 'sin permiso (revisa la clave de acceso y su política)', InvalidAccessKeyId: 'la clave de acceso no existe',
      SignatureDoesNotMatch: 'la clave secreta no es correcta (o la región)', AuthorizationHeaderMalformed: 'la región no es la del contenedor' }[code];
    if (why) throw Object.assign(httpError(502, `S3: no se ha podido ${what}: ${why}`), r.status === 404 ? { code: 'ENOENT' } : {});
    throw Object.assign(httpError(502, `S3: no se ha podido ${what} (${code})`), r.status === 404 ? { code: 'ENOENT' } : {});
  };
  return {
    async put(hash, buf) { const r = await req('PUT', keyOf(hash), buf); if (!r.ok) await fail(r, 'guardar'); await r.arrayBuffer(); },
    async get(hash) { const r = await req('GET', keyOf(hash)); if (!r.ok) await fail(r, 'leer'); return Buffer.from(await r.arrayBuffer()); },
    async del(hash) { const r = await req('DELETE', keyOf(hash)); if (!r.ok && r.status !== 404) await fail(r, 'borrar'); await r.arrayBuffer().catch(() => {}); },
    async has(hash) { const r = await req('HEAD', keyOf(hash)); return r.ok; },
    async putNamed(name, localFile) {
      const buf = await fsp.readFile(localFile); // una sola petición (hasta 5 GB)
      const r = await req('PUT', `${c.prefix ? c.prefix + '/' : ''}${name}`, buf, { timeout: 3600e3 }); if (!r.ok) await fail(r, 'guardar la copia'); await r.arrayBuffer();
    },
    async listNamed(dir) {
      const prefix = `${c.prefix ? c.prefix + '/' : ''}${dir}/`;
      const out = []; let token = null;
      do {
        const r = await req('GET', '', null, { query: { 'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}) } });
        if (!r.ok) await fail(r, 'listar las copias');
        const x = await r.text();
        for (const m of x.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const key = ((m[1].match(/<Key>([^<]*)/) || [])[1] || '').replace(/&amp;/g, '&');
          const name = key.slice(prefix.length);
          if (!name || name.includes('/')) continue;
          out.push({ name, size: Number((m[1].match(/<Size>(\d+)/) || [])[1] || 0), mtime: (m[1].match(/<LastModified>([^<]*)/) || [])[1] || null });
        }
        token = /<IsTruncated>true/.test(x) ? ((x.match(/<NextContinuationToken>([^<]*)/) || [])[1] || null) : null;
      } while (token);
      return out;
    },
    async delNamed(name) { const r = await req('DELETE', `${c.prefix ? c.prefix + '/' : ''}${name}`); if (!r.ok && r.status !== 404) await fail(r, 'borrar la copia'); await r.arrayBuffer().catch(() => {}); },
    async getNamed(name, localFile) {
      const r = await req('GET', `${c.prefix ? c.prefix + '/' : ''}${name}`, null, { timeout: 3600e3 }); if (!r.ok) await fail(r, 'leer la copia');
      await fsp.writeFile(localFile, Buffer.from(await r.arrayBuffer()), { mode: 0o600 });
    },
    async test() {
      const h = sha256(Buffer.from(`prueba-${Date.now()}`));
      const key = `${c.prefix ? c.prefix + '/' : ''}.prueba-erp-${h.slice(0, 12)}`;
      let r = await req('PUT', key, Buffer.from('ok')); if (!r.ok) await fail(r, 'escribir');
      r = await req('GET', key); if (!r.ok) await fail(r, 'leer'); await r.arrayBuffer();
      r = await req('DELETE', key); if (!r.ok && r.status !== 204) await fail(r, 'borrar');
      return true;
    },
    close() {},
    _sign: req, // para pruebas
  };
}

function makeDriver(store) {
  const c = typeof store.config === 'string' ? parse(store.config) : store.config;
  switch (store.type) {
    case 'local': return folderDriver(c.path);
    case 'smb': case 'nfs': return folderDriver(mountPath(store.id), { mounted: true, storeId: store.id });
    case 'sftp': return sftpDriver(c);
    case 'ftp': return ftpDriver(c);
    case 's3': return s3Driver(c);
    default: throw httpError(500, 'Tipo de almacén desconocido');
  }
}

// ---------- almacenes en uso (con conexión reutilizable) ----------
const drivers = new Map(); // id → { sig, d }
async function storeById(id) {
  const s = await get('SELECT * FROM stores WHERE id = ?', id);
  if (!s) throw httpError(500, `El almacén ${id} no existe`);
  return s;
}
async function driverFor(id) {
  const s = await storeById(id);
  const sig = `${s.type}|${s.config}`;
  const cur = drivers.get(s.id);
  if (cur && cur.sig === sig) return cur.d;
  if (cur) try { await cur.d.close(); } catch { /* nada */ }
  const d = makeDriver(s);
  drivers.set(s.id, { sig, d });
  return d;
}
const forget = async (id) => { const cur = drivers.get(id); drivers.delete(id); if (cur) try { await cur.d.close(); } catch { /* nada */ } };
async function activeStore() {
  const s = await get('SELECT * FROM stores WHERE active = 1 AND deleted_at IS NULL ORDER BY id LIMIT 1');
  if (!s) throw httpError(500, 'No hay ningún almacén de archivos activo');
  return s;
}

/** Guarda un archivo y devuelve su huella. Si ya existía (mismo contenido) no se vuelve a guardar. */
const deleting = new Set(); // huellas que la limpieza está borrando ahora mismo
async function putFile(buf) {
  const hash = sha256(buf);
  while (deleting.has(hash)) await new Promise((r) => setTimeout(r, 50)); // espera a que acabe y lo guarda de nuevo
  // (si figura en un almacén que ya no existe, se vuelve a guardar en el activo)
  const b = await get('SELECT b.store_id FROM blobs b JOIN stores s ON s.id = b.store_id WHERE b.hash = ?', hash);
  if (b) {
    await run('UPDATE blobs SET orphan_since = NULL WHERE hash = ? AND orphan_since IS NOT NULL', hash);
    return hash;
  }
  const s = await activeStore();
  await (await driverFor(s.id)).put(hash, buf);
  await run('INSERT INTO blobs (hash, size, store_id) VALUES (?,?,?) ON DUPLICATE KEY UPDATE orphan_since = NULL, store_id = VALUES(store_id)', hash, buf.length, s.id);
  return hash;
}
/** Lee un archivo por su huella. */
async function getFile(hash) {
  if (!HASH_RE.test(String(hash))) throw httpError(404, 'Archivo no encontrado');
  const b = await get('SELECT store_id FROM blobs WHERE hash = ?', hash);
  if (!b) throw httpError(404, 'Archivo no encontrado');
  try { return await (await driverFor(b.store_id)).get(hash); } catch (e) {
    if (e.code === 'ENOENT') throw httpError(404, 'El archivo no está en el almacén (¿se ha borrado a mano o falta copiarlo?)');
    throw e;
  }
}

// ---------- tareas: sacar los archivos de la base de datos y pasarlos de un almacén a otro ----------
const tasks = { offload: null, move: null };
const taskView = (t) => (t ? { kind: t.kind, state: t.state, done: t.done, total: t.total, errors: t.errors, error: t.error, target: t.target, started_at: t.started_at } : null);

/**
 * Pasa a un almacén los archivos que aún están dentro de la base de datos (de versiones anteriores). Por lotes,
 * sin parar el servicio. Se ejecuta sola al arrancar; se puede relanzar.
 */
function offloadFromDb() {
  if (tasks.offload && tasks.offload.state === 'running') return tasks.offload;
  const t = tasks.offload = { kind: 'offload', state: 'running', done: 0, total: 0, errors: 0, error: null, started_at: new Date().toISOString() };
  (async () => {
    t.total = await inDbCount();
    let lastId = 0;
    for (;;) { // fotos y documentos de los registros
      const rows = await all('SELECT id, data FROM record_files WHERE blob_hash IS NULL AND data IS NOT NULL AND id > ? ORDER BY id LIMIT 20', lastId);
      if (!rows.length) break;
      for (const r of rows) {
        lastId = r.id;
        try {
          const hash = await putFile(Buffer.from(r.data, 'base64'));
          await run('UPDATE record_files SET blob_hash = ?, data = NULL WHERE id = ?', hash, r.id);
          t.done++;
        } catch (e) { t.errors++; t.error = e.message; if (e.status === 503 || e.status === 502) throw e; }
      }
    }
    lastId = 0;
    for (;;) { // PDF fijos de los correos
      const rows = await all('SELECT id, data FROM app_files WHERE blob_hash IS NULL AND data IS NOT NULL AND id > ? ORDER BY id LIMIT 20', lastId);
      if (!rows.length) break;
      for (const r of rows) {
        lastId = r.id;
        try { const hash = await putFile(Buffer.from(r.data)); await run('UPDATE app_files SET blob_hash = ?, data = NULL WHERE id = ?', hash, r.id); t.done++; } catch (e) { t.errors++; t.error = e.message; }
      }
    }
    t.state = 'done';
  })().catch((e) => { t.state = 'error'; t.error = e.message; console.error('Sacar archivos de la BD:', e.message); });
  return t;
}

/** Pasa todos los archivos al almacén `targetId` (copia, comprueba y borra del anterior). Se puede reanudar. */
function moveAll(targetId) {
  if (tasks.move && tasks.move.state === 'running') throw httpError(409, 'Ya se están pasando archivos de un almacén a otro');
  const t = tasks.move = { kind: 'move', state: 'running', done: 0, total: 0, errors: 0, error: null, target: targetId, started_at: new Date().toISOString() };
  (async () => {
    const target = await driverFor(targetId);
    await target.test();
    t.total = Number((await get('SELECT COUNT(*) n FROM blobs WHERE store_id <> ?', targetId)).n);
    let after = '';
    for (;;) {
      const rows = await all('SELECT hash, size, store_id FROM blobs WHERE store_id <> ? AND hash > ? ORDER BY hash LIMIT 50', targetId, after);
      if (!rows.length) break;
      for (const b of rows) {
        after = b.hash;
        try {
          const src = await driverFor(b.store_id);
          const buf = await src.get(b.hash);
          if (sha256(buf) !== b.hash) throw new Error(`el archivo ${b.hash.slice(0, 12)}… está dañado en el origen`);
          await target.put(b.hash, buf);
          await run('UPDATE blobs SET store_id = ? WHERE hash = ? AND store_id = ?', targetId, b.hash, b.store_id);
          await src.del(b.hash).catch(() => {}); // si no se puede borrar del anterior, se queda allí (no pasa nada)
          t.done++;
        } catch (e) { t.errors++; t.error = e.message; }
        if (t.cancel) { t.state = 'cancelled'; return; }
      }
    }
    t.state = 'done';
  })().catch((e) => { t.state = 'error'; t.error = e.message; });
  return t;
}
const cancelMove = () => { if (tasks.move && tasks.move.state === 'running') tasks.move.cancel = true; };

/**
 * Limpieza: los archivos que ya no usa ningún registro se borran del almacén al cabo de 35 días (por si se restaura
 * una copia de seguridad de esos días, que todavía los nombra).
 */
async function collectGarbage({ graceDays = 35 } = {}) {
  await run(`UPDATE blobs b SET orphan_since = UTC_TIMESTAMP() WHERE orphan_since IS NULL
    AND NOT EXISTS (SELECT 1 FROM record_files f WHERE f.blob_hash = b.hash) AND NOT EXISTS (SELECT 1 FROM app_files a WHERE a.blob_hash = b.hash) AND NOT EXISTS (SELECT 1 FROM chat_files c WHERE c.blob_hash = b.hash)
    AND NOT EXISTS (SELECT 1 FROM oficial_notices o WHERE o.file_hash = b.hash OR o.acuse_hash = b.hash)
    AND NOT EXISTS (SELECT 1 FROM mail_docs d WHERE d.file_hash = b.hash AND d.status = 'pending')`);
  await run(`UPDATE blobs b SET orphan_since = NULL WHERE orphan_since IS NOT NULL
    AND (EXISTS (SELECT 1 FROM record_files f WHERE f.blob_hash = b.hash) OR EXISTS (SELECT 1 FROM app_files a WHERE a.blob_hash = b.hash) OR EXISTS (SELECT 1 FROM chat_files c WHERE c.blob_hash = b.hash)
    OR EXISTS (SELECT 1 FROM oficial_notices o WHERE o.file_hash = b.hash OR o.acuse_hash = b.hash)
    OR EXISTS (SELECT 1 FROM mail_docs d WHERE d.file_hash = b.hash AND d.status = 'pending'))`);
  const old = await all('SELECT hash, store_id FROM blobs WHERE orphan_since < UTC_TIMESTAMP() - INTERVAL ? DAY LIMIT 5000', graceDays);
  let n = 0;
  for (const b of old) {
    deleting.add(b.hash);
    try {
      // primero la fila (solo si sigue huérfano: alguien puede haber subido el mismo archivo) y luego el archivo
      if ((await run('DELETE FROM blobs WHERE hash = ? AND orphan_since IS NOT NULL', b.hash)).changes) {
        await (await driverFor(b.store_id)).del(b.hash).catch(() => {}); // si no se puede, queda un archivo suelto sin más
        n++;
      }
    } catch { /* se reintenta otro día */ } finally { deleting.delete(b.hash); }
  }
  return n;
}

// ---------- montaje de carpetas de red (SMB/NFS) con el ayudante del sistema ----------
const QUEUE = process.env.ERP_MOUNT_QUEUE || path.join(require('./db').DATA_DIR, 'montaje');
/**
 * Pide al sistema que monte (o desmonte) la carpeta de red de un almacén. La aplicación no tiene permisos de root:
 * deja la petición en montaje/peticiones/ y la unidad erp-almacen.path (la instala instalar.sh / actualizar.sh)
 * lanza deploy/almacen-montar.js como root, que valida los datos, monta y deja la respuesta en montaje/resultados/.
 */
async function mountHelper(action, store, { timeoutMs = 90e3 } = {}) {
  const c = typeof store.config === 'string' ? parse(store.config) : store.config;
  const payload = { action, id: store.id, type: store.type, host: c.host, share: c.share, path: c.path, user: c.user, domain: c.domain, vers: c.vers,
    password: store.type === 'smb' ? plainSecret(c.password) : undefined };
  const inDir = path.join(QUEUE, 'peticiones'), outDir = path.join(QUEUE, 'resultados');
  if (!fs.existsSync(outDir) || !fs.existsSync(inDir)) {
    throw httpError(500, 'Este servidor aún no puede montar carpetas de red: ejecuta «sudo bash deploy/actualizar.sh» (instala cifs-utils/nfs-common y el permiso de montaje)');
  }
  const name = `${crypto.randomBytes(8).toString('hex')}.json`;
  const tmp = path.join(inDir, `.${name}.tmp`);
  await fsp.writeFile(tmp, JSON.stringify(payload), { mode: 0o600 });
  await fsp.rename(tmp, path.join(inDir, name)); // aparece entera: el ayudante no lee una petición a medias
  const out = path.join(outDir, name);
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 300));
    let text;
    try { text = await fsp.readFile(out, 'utf8'); } catch { continue; }
    let res; try { res = JSON.parse(text); } catch { continue; } // aún escribiéndose
    if (res.ok) return res.message;
    throw httpError(502, res.message || 'No se ha podido montar la carpeta de red');
  }
  await fsp.unlink(path.join(inDir, name)).catch(() => {});
  throw httpError(504, 'El sistema no ha respondido a la petición de montaje: comprueba que está activa la unidad erp-almacen.path (sudo bash deploy/actualizar.sh)');
}
/** Al arrancar: vuelve a montar las carpetas de red que hagan falta (p. ej. tras traer los datos de otro servidor). */
async function ensureMounts() {
  for (const s of await all("SELECT * FROM stores WHERE deleted_at IS NULL AND type IN ('smb', 'nfs')")) {
    if (await isMountPoint(mountPath(s.id))) continue;
    try { await mountHelper('mount', s); } catch (e) { console.error(`Almacén ${s.name}: ${e.message}`); }
  }
}

// ---------- resumen para Ajustes ----------
async function listStores() {
  const rows = await all('SELECT * FROM stores WHERE deleted_at IS NULL ORDER BY id');
  const stats = Object.fromEntries((await all('SELECT store_id, COUNT(*) n, COALESCE(SUM(size), 0) bytes FROM blobs GROUP BY store_id')).map((x) => [x.store_id, x]));
  return rows.map((s) => {
    const c = parse(s.config);
    return { id: s.id, name: s.name, type: s.type, type_label: TYPE_LABEL[s.type], active: !!s.active, where: describeWhere(s.type, c),
      config: publicConfig(c), files: Number((stats[s.id] || {}).n || 0), bytes: Number((stats[s.id] || {}).bytes || 0), mount: ['smb', 'nfs'].includes(s.type) ? mountPath(s.id) : null };
  });
}
async function overview() {
  const inDb = await get(`SELECT (SELECT COUNT(*) FROM record_files WHERE blob_hash IS NULL AND data IS NOT NULL) + (SELECT COUNT(*) FROM app_files WHERE blob_hash IS NULL AND data IS NOT NULL) n,
    (SELECT COALESCE(SUM(size), 0) FROM record_files WHERE blob_hash IS NULL AND data IS NOT NULL) bytes`);
  const dup = await get('SELECT (SELECT COUNT(*) FROM record_files WHERE blob_hash IS NOT NULL) refs, (SELECT COUNT(*) FROM blobs) files');
  return { stores: await listStores(), in_db: { files: Number(inDb.n), bytes: Number(inDb.bytes) }, saved_duplicates: Math.max(0, Number(dup.refs) - Number(dup.files)),
    tasks: { offload: taskView(tasks.offload), move: taskView(tasks.move) } };
}

/**
 * Tras restaurar una copia o aplicar un traslado: tiene que haber un almacén activo (las copias antiguas no traían
 * ninguno), se olvidan las conexiones abiertas y se montan las carpetas de red del servidor de origen.
 */
async function afterRestore() {
  for (const id of [...drivers.keys()]) await forget(id);
  if (!(await get('SELECT id FROM stores WHERE active = 1 AND deleted_at IS NULL LIMIT 1'))) {
    const first = await get('SELECT id FROM stores WHERE deleted_at IS NULL ORDER BY id LIMIT 1');
    if (first) await run('UPDATE stores SET active = 1 WHERE id = ?', first.id);
    else await run("INSERT INTO stores (name, type, config, active) VALUES ('Disco de este servidor', 'local', ?, 1)", JSON.stringify({ path: path.join(require('./db').DATA_DIR, 'archivos') }));
  }
  ensureMounts().catch(() => {}).then(offloadIfNeeded).catch(() => {});
}
const inDbCount = async () => Number((await get('SELECT (SELECT COUNT(*) FROM record_files WHERE blob_hash IS NULL AND data IS NOT NULL) + (SELECT COUNT(*) FROM app_files WHERE blob_hash IS NULL AND data IS NOT NULL) n')).n);
async function offloadIfNeeded() {
  const n = await inDbCount();
  if (n) { console.log(`Sacando ${n} archivo(s) de la base de datos al almacén…`); offloadFromDb(); }
}

/**
 * Al arrancar el servicio: monta las carpetas de red que falten, saca de la base de datos los archivos antiguos
 * y una vez al día borra los que ya no usa nadie (pasados 35 días).
 */
function start() {
  setTimeout(async () => {
    try { await ensureMounts(); } catch (e) { console.error('Almacenes:', e.message); }
    try { await offloadIfNeeded(); } catch (e) { console.error('Almacenes:', e.message); }
  }, 5000).unref();
  const gc = () => collectGarbage().then((n) => { if (n) console.log(`Almacén: ${n} archivo(s) sin uso borrado(s)`); }).catch((e) => console.error('Limpieza del almacén:', e.message));
  setTimeout(gc, 10 * 60e3).unref();
  setInterval(gc, 24 * 3600e3).unref();
}

module.exports = {
  start, afterRestore,
  TYPES, TYPE_LABEL, cleanConfig, publicConfig, describeWhere, makeDriver, driverFor, forget, activeStore, putFile, getFile, sha256,
  offloadFromDb, moveAll, cancelMove, collectGarbage, mountHelper, ensureMounts, isMountPoint, mountPath, listStores, overview, MARKER, HASH_RE,
};
