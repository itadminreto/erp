#!/usr/bin/env node
'use strict';
// Ayudante de sistema (root): monta o desmonta la carpeta de red (SMB/CIFS o NFS) de un almacén de archivos del ERP
// en /mnt/erp/almacen-<id> y la deja montada al reiniciar con una unidad de systemd.
//
// La aplicación no tiene permisos de root (y su servicio está blindado): deja la petición en
//   /var/lib/erp/montaje/peticiones/<id>.json
// y la unidad erp-almacen.path (instalada por instalar.sh / actualizar.sh) lanza este ayudante, que la procesa,
// la borra y deja la respuesta en /var/lib/erp/montaje/resultados/<id>.json.
// Cada dato se valida: solo monta en /mnt/erp/almacen-<número>, con el usuario del servicio como dueño.
//   node almacen-montar.js --cola /var/lib/erp/montaje     procesa las peticiones pendientes
//   echo '{json}' | node almacen-montar.js                 una petición por la entrada estándar
const fs = require('fs');
const { execFileSync } = require('child_process');

const ROOT = '/mnt/erp';
const SVC_USER = process.env.ERP_SVC_USER || 'erp';
const die = (msg) => { throw new Error(msg); };
const fail = (msg) => { process.stderr.write(msg + '\n'); process.exit(1); };
if (process.getuid && process.getuid() !== 0) fail('El ayudante de montaje debe ejecutarse como root');


/**
 * Procesa las peticiones que ha dejado la aplicación. peticiones/ es del usuario del servicio; montaje/ y resultados/
 * son de root, así que la aplicación no puede colar enlaces para que root escriba donde no debe.
 */
function queue(dir) {
  if (!dir || !/^\/[A-Za-z0-9._\-/]+$/.test(dir) || dir.includes('..')) fail('Carpeta de la cola no válida');
  const inDir = `${dir}/peticiones`, outDir = `${dir}/resultados`;
  for (const d of [dir, outDir]) {
    const st = fs.lstatSync(d);
    if (!st.isDirectory() || st.uid !== 0 || (st.mode & 0o022)) fail(`${d} debe ser una carpeta de root no escribible por otros`);
  }
  const ids = uidGid();
  // resultados de hace más de 10 minutos: ya los ha leído (o no los leerá) la aplicación
  for (const name of fs.readdirSync(outDir)) {
    try { if (Date.now() - fs.lstatSync(`${outDir}/${name}`).mtimeMs > 600e3) fs.unlinkSync(`${outDir}/${name}`); } catch { /* nada */ }
  }
  for (const name of fs.readdirSync(inDir)) {
    const f = `${inDir}/${name}`;
    if (!/^[a-f0-9]{16}\.json$/.test(name)) {
      // .xxx.json.tmp: la aplicación la está escribiendo (se borra solo si se ha quedado a medias)
      try { if (!name.startsWith('.') || Date.now() - fs.lstatSync(f).mtimeMs > 600e3) fs.unlinkSync(f); } catch { /* nada */ }
      continue;
    }
    let res;
    try {
      // O_NOFOLLOW: si es un enlace simbólico, falla
      const fd = fs.openSync(f, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      let text;
      try {
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.size > 20000) throw new Error('Petición no válida');
        text = fs.readFileSync(fd, 'utf8');
      } finally { fs.closeSync(fd); }
      fs.unlinkSync(f); // lleva la contraseña: se borra en cuanto se lee
      res = { ok: true, message: main(JSON.parse(text)) };
    } catch (e) { try { fs.unlinkSync(f); } catch { /* nada */ } res = { ok: false, message: e.message || String(e) }; }
    const out = `${outDir}/${name}`;
    try { fs.unlinkSync(out); } catch { /* nada */ }
    const fd = fs.openSync(out, 'wx', 0o640); // wx: nunca sigue un enlace ni pisa nada
    try { fs.writeSync(fd, JSON.stringify(res)); fs.fchownSync(fd, 0, ids.gid); } finally { fs.closeSync(fd); }
  }
}

const HOST_RE = /^[A-Za-z0-9.\-:\[\]]{1,253}$/;
function main(p) {
  const id = Number(p.id);
  if (!Number.isInteger(id) || id < 1 || id > 1e6) die('Almacén no válido');
  const where = `${ROOT}/almacen-${id}`;
  const unit = `${where.slice(1).replace(/-/g, '\\x2d').replace(/\//g, '-')}.mount`; // /mnt/erp/almacen-3 → mnt-erp-almacen\x2d3.mount
  const unitFile = `/etc/systemd/system/${unit}`;
  const cred = `/etc/erp/almacen-${id}.cred`;
  const systemd = fs.existsSync('/run/systemd/system');

  if (p.action === 'umount') {
    if (systemd && fs.existsSync(unitFile)) {
      try { execFileSync('systemctl', ['disable', '--now', unit], { stdio: 'pipe' }); } catch { /* nada */ }
      fs.unlinkSync(unitFile);
      execFileSync('systemctl', ['daemon-reload']);
    } else if (mounted(where)) execFileSync('umount', [where]);
    try { fs.unlinkSync(cred); } catch { /* nada */ }
    try { fs.rmdirSync(where); } catch { /* nada */ }
    return 'Desmontado';
  }
  if (p.action !== 'mount') die('Acción no válida');

  if (!HOST_RE.test(String(p.host || ''))) die('Servidor no válido');
  let what, type, options;
  const ids = uidGid();
  if (p.type === 'smb') {
    const share = String(p.share || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!/^[^/\s,'"]+(\/[^/,'"]+)*$/.test(share) || share.length > 200) die('Carpeta compartida no válida');
    const user = String(p.user || '');
    if (user && !/^[^\s,=]{1,100}$/.test(user)) die('Usuario no válido');
    const domain = String(p.domain || '');
    if (domain && !/^[A-Za-z0-9._-]{1,60}$/.test(domain)) die('Dominio no válido');
    const vers = ['3.1.1', '3.0', '2.1', '2.0', '1.0'].includes(p.vers) ? p.vers : '3.0';
    const pass = String(p.password || '');
    if (/[\r\n]/.test(pass) || pass.length > 256) die('Contraseña no válida');
    if (!fs.existsSync('/sbin/mount.cifs') && !fs.existsSync('/usr/sbin/mount.cifs')) die('Falta cifs-utils: ejecuta sudo bash deploy/actualizar.sh');
    fs.mkdirSync('/etc/erp', { recursive: true });
    // credenciales en un archivo solo legible por root (no en la línea de órdenes ni en la unidad)
    fs.writeFileSync(cred, `username=${user || 'guest'}\npassword=${pass}\n${domain ? `domain=${domain}\n` : ''}`, { mode: 0o600 });
    what = `//${p.host}/${share}`;
    type = 'cifs';
    options = [`credentials=${cred}`, `vers=${vers}`, `uid=${ids.uid}`, `gid=${ids.gid}`, 'file_mode=0640', 'dir_mode=0750', 'iocharset=utf8', 'noperm', '_netdev', 'nofail', 'x-systemd.mount-timeout=30'].join(',');
  } else if (p.type === 'nfs') {
    const ex = String(p.path || '');
    if (!/^\/[A-Za-z0-9._\-/]{0,250}$/.test(ex) || ex.includes('..')) die('Ruta NFS no válida');
    const vers = ['4.2', '4.1', '4', '3'].includes(p.vers) ? p.vers : '4.1';
    if (!fs.existsSync('/sbin/mount.nfs') && !fs.existsSync('/usr/sbin/mount.nfs')) die('Falta nfs-common: ejecuta sudo bash deploy/actualizar.sh');
    what = `${p.host}:${ex}`;
    type = 'nfs';
    options = [`vers=${vers}`, 'hard', 'timeo=600', '_netdev', 'nofail', 'x-systemd.mount-timeout=30'].join(',');
  } else die('Tipo no válido');

  fs.mkdirSync(where, { recursive: true, mode: 0o750 });
  if (mounted(where)) { try { execFileSync('umount', [where], { stdio: 'pipe' }); } catch { /* nada */ } }
  if (systemd) {
    fs.writeFileSync(unitFile, `[Unit]\nDescription=Almacén de archivos ${id} del ERP\nAfter=network-online.target\nWants=network-online.target\n\n[Mount]\nWhat=${what}\nWhere=${where}\nType=${type}\nOptions=${options}\nTimeoutSec=30\n\n[Install]\nWantedBy=multi-user.target\n`);
    execFileSync('systemctl', ['daemon-reload']);
    try { execFileSync('systemctl', ['enable', '--now', unit], { stdio: 'pipe' }); } catch (e) {
      const log = (() => { try { return execFileSync('journalctl', ['-u', unit, '-n', '5', '--no-pager'], { encoding: 'utf8' }); } catch { return ''; } })();
      die(explain(log || String(e.stderr || e.message)));
    }
  } else {
    try { execFileSync('mount', ['-t', type, '-o', options.replace(/,?x-systemd[^,]*/g, '').replace(/,?_netdev|,?nofail/g, ''), what, where], { stdio: 'pipe' }); } catch (e) { die(explain(String(e.stderr || e.message))); }
  }
  if (!mounted(where)) die('No se ha podido montar la carpeta de red');
  if (type === 'nfs') { try { execFileSync('chown', [`${ids.uid}:${ids.gid}`, where]); } catch { /* lo decide el NAS */ } }
  return `Montado en ${where}`;
}

function mounted(p) {
  try { return fs.readFileSync('/proc/mounts', 'utf8').split('\n').some((l) => l.split(' ')[1] === p); } catch { return false; }
}
function uidGid() {
  try { return { uid: Number(execFileSync('id', ['-u', SVC_USER], { encoding: 'utf8' }).trim()), gid: Number(execFileSync('id', ['-g', SVC_USER], { encoding: 'utf8' }).trim()) }; } catch { return { uid: 0, gid: 0 }; }
}
/** Mensajes de mount en español. */
function explain(msg) {
  if (/Permission denied|error\(13\)|access denied/i.test(msg)) return 'El NAS rechaza el usuario o la contraseña (o no tiene permiso en esa carpeta)';
  if (/No such file|error\(2\)|not found|does not exist/i.test(msg)) return 'La carpeta compartida no existe en ese servidor';
  if (/Host is down|error\(112\)|No route|unreachable|timed out|error\(110\)/i.test(msg)) return 'No se llega al servidor (¿apagado, IP equivocada o cortafuegos?)';
  if (/Operation not supported|error\(95\)/i.test(msg)) return 'El servidor no admite esa versión de SMB: prueba otra (2.1, 3.0…)';
  return `No se ha podido montar: ${msg.trim().split('\n').pop()}`;
}

if (process.argv[2] === '--cola') queue(process.argv[3]);
else {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { input += d; if (input.length > 20000) fail('Datos demasiado largos'); });
  process.stdin.on('end', () => { try { console.log(main(JSON.parse(input))); } catch (e) { fail(e.message || String(e)); } });
}
