// Ajustes → «Almacén de archivos»: dónde se guardan los escaneos, PDF y fotos (disco, NAS por SMB/NFS, SFTP, FTP o S3).
import { api, h, clear, toast, toastErr, modal, confirmDlg } from './core.js';

const fmtSize = (n) => (n >= 1099511627776 ? `${(n / 1099511627776).toFixed(2)} TB` : n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB`
  : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n ? `${Math.max(1, Math.round(n / 1024))} KB` : '0');
const num = (n) => Number(n || 0).toLocaleString('es-ES');
const MASK = '••••••••';

const TYPES = [
  { v: 'nfs', icon: '🗄️', label: 'Carpeta NFS de un NAS', tip: 'Recomendado con muchos archivos: NAS en la red local (Synology, QNAP, TrueNAS, Linux). Rápido y estable; las copias e instantáneas las hace el NAS.' },
  { v: 'smb', icon: '🗂️', label: 'Carpeta compartida SMB (Windows / NAS)', tip: 'Igual de bueno que NFS si el NAS o el servidor de archivos es Windows. Usa un usuario solo para el ERP.' },
  { v: 'local', icon: '💽', label: 'Disco de este servidor', tip: 'Lo más rápido. Vigila el espacio y haz copia de la carpeta (también vale un segundo disco montado aquí).' },
  { v: 's3', icon: '☁️', label: 'S3 / MinIO (objetos)', tip: 'Para crecer sin límite: Amazon S3, Wasabi, Backblaze B2, Cloudflare R2 o un MinIO propio. Activa el versionado del contenedor.' },
  { v: 'sftp', icon: '🔐', label: 'Servidor SFTP (SSH)', tip: 'Cifrado y válido para un servidor fuera de la oficina, pero más lento que un NAS con cientos de miles de archivos.' },
  { v: 'ftp', icon: '📡', label: 'Servidor FTP / FTPS', tip: 'Solo si no hay otra opción: es lento con muchos archivos y, sin TLS, la contraseña viaja sin cifrar.' },
];
const typeOf = (v) => TYPES.find((t) => t.v === v) || { icon: '📁', label: v, tip: '' };

/** Campos del formulario según el tipo. */
function configForm(type, cfg = {}, editing = false) {
  const els = {};
  const inp = (k, attrs = {}) => (els[k] = h('input', { value: cfg[k] ?? '', ...attrs }));
  const sel = (k, opts, def) => (els[k] = h('select', opts.map(([v, l]) => h('option', { value: v, selected: (cfg[k] ?? def) === v }, l))));
  const chk = (k, def = false) => (els[k] = h('input', { type: 'checkbox', checked: cfg[k] ?? def }));
  const pw = (k, ph = '') => inp(k, { type: 'password', autocomplete: 'new-password', placeholder: editing && cfg[k] ? 'Sin cambios' : ph, value: editing && cfg[k] ? MASK : '' });
  const fld = (l, el, help) => h('div.field', h('label', l), el, help ? h('div.muted.small', help) : null);
  let body;
  switch (type) {
    case 'local':
      body = [fld('Carpeta', inp('path', { placeholder: '/srv/erp-archivos' }), 'Ruta completa en este servidor. Si es otro disco, móntalo antes en el sistema (p. ej. en /srv) y da permiso al usuario erp.')];
      break;
    case 'smb':
      body = [h('div.two-col', fld('Servidor (IP o nombre)', inp('host', { placeholder: '192.168.0.50' })), fld('Carpeta compartida', inp('share', { placeholder: 'escaneos  o  datos/erp' })),
        fld('Usuario', inp('user', { autocomplete: 'off' })), fld('Contraseña', pw('password')),
        fld('Dominio (opcional)', inp('domain', { placeholder: 'OFICINA' })), fld('Versión SMB', sel('vers', [['3.1.1', '3.1.1 (Windows 10/11, Server 2016+)'], ['3.0', '3.0 (la más compatible)'], ['2.1', '2.1'], ['2.0', '2.0'], ['1.0', '1.0 (muy antiguo, inseguro)']], '3.0')))];
      break;
    case 'nfs':
      body = [h('div.two-col', fld('Servidor (IP o nombre)', inp('host', { placeholder: '192.168.0.50' })), fld('Ruta exportada', inp('path', { placeholder: '/volume1/erp' })),
        fld('Versión NFS', sel('vers', [['4.1', '4.1 (recomendada)'], ['4.2', '4.2'], ['4', '4.0'], ['3', '3']], '4.1'))),
      h('div.muted.small', 'En el NAS, da permiso de lectura y escritura a la IP de este servidor (en Synology: Carpeta compartida → Permisos NFS; «Asignar todos los usuarios a admin» o el UID del usuario erp).')];
      break;
    case 'sftp':
      body = [h('div.two-col', fld('Servidor (IP o nombre)', inp('host')), fld('Puerto', inp('port', { type: 'number', placeholder: '22', value: cfg.port ?? 22 })),
        fld('Usuario', inp('user', { autocomplete: 'off' })), fld('Contraseña', pw('password', 'o usa una clave privada'))),
      fld('Carpeta', inp('path', { placeholder: '/datos/erp', value: cfg.path ?? '/' })),
      fld('Clave privada (opcional, en lugar de la contraseña)', (els.private_key = h('textarea', { rows: 3, placeholder: editing && cfg.private_key ? 'Sin cambios' : '-----BEGIN OPENSSH PRIVATE KEY-----', spellcheck: false })))];
      break;
    case 'ftp':
      body = [h('div.two-col', fld('Servidor (IP o nombre)', inp('host')), fld('Puerto', inp('port', { type: 'number', placeholder: '21', value: cfg.port ?? 21 })),
        fld('Usuario', inp('user', { autocomplete: 'off' })), fld('Contraseña', pw('password')),
        fld('Carpeta', inp('path', { value: cfg.path ?? '/' })),
        fld('Cifrado', sel('secure', [['explicit', 'FTPS explícito (TLS, recomendado)'], ['implicit', 'FTPS implícito (puerto 990)'], ['no', 'Sin cifrar (no recomendado)']], 'explicit'))),
      h('label.check', chk('insecure_cert'), 'Aceptar certificados propios del servidor (autofirmados)')];
      break;
    case 's3':
      body = [h('div.two-col', fld('Dirección del servicio', inp('endpoint', { placeholder: 'https://s3.eu-west-1.amazonaws.com  o  http://192.168.0.60:9000' })), fld('Región', inp('region', { placeholder: 'eu-west-1', value: cfg.region ?? 'us-east-1' })),
        fld('Contenedor (bucket)', inp('bucket', { placeholder: 'erp-archivos' })), fld('Carpeta dentro (opcional)', inp('prefix', { placeholder: 'escaneos' })),
        fld('Clave de acceso (Access key)', inp('access_key', { autocomplete: 'off' })), fld('Clave secreta (Secret key)', pw('secret_key'))),
      h('label.check', chk('path_style', true), 'Dirección con el contenedor en la ruta (necesario en MinIO y la mayoría de compatibles)')];
      break;
    default: body = [];
  }
  const value = () => {
    const o = {};
    for (const [k, el] of Object.entries(els)) {
      if (el.type === 'checkbox') o[k] = el.checked;
      else if (['password', 'secret_key', 'private_key'].includes(k)) { if (el.value === MASK || (editing && el.value === '' && cfg[k])) o[k] = MASK; else o[k] = el.value; }
      else o[k] = el.value.trim();
    }
    if (o.port) o.port = Number(o.port);
    return o;
  };
  return { el: h('div.stack', body), value };
}

export function storageCard() {
  const box = h('div.stack');
  let timer = null;

  async function load() {
    clearTimeout(timer);
    let o;
    try { o = await api('/admin/storage'); } catch (e) { clear(box, h('p.muted', e.message)); return; }
    const running = [o.tasks.offload, o.tasks.move].some((t) => t && t.state === 'running');
    const active = o.stores.find((s) => s.active);
    const total = o.stores.reduce((a, s) => a + s.files, 0), bytes = o.stores.reduce((a, s) => a + s.bytes, 0);
    clear(box,
      h('div.mig-sum',
        h('div', h('b', num(total)), h('span.muted.small', 'Archivos guardados')),
        h('div', h('b', fmtSize(bytes)), h('span.muted.small', 'Ocupan')),
        h('div', h('b', num(o.saved_duplicates)), h('span.muted.small', 'Repetidos (no ocupan dos veces)')),
        h('div', h('b', active ? typeOf(active.type).icon + ' ' + active.name : '—'), h('span.muted.small', 'Archivos nuevos en'))),
      o.in_db.files ? h('div.mig-warn.row', { style: { alignItems: 'center', gap: '8px' } },
        h('span', `⏳ Quedan ${num(o.in_db.files)} archivo(s) de versiones anteriores dentro de la base de datos (${fmtSize(o.in_db.bytes)}). Se pasan solos al almacén.`), h('div.spacer'),
        !(o.tasks.offload && o.tasks.offload.state === 'running') ? h('button.btn.sm', { onclick: () => act('/admin/storage/offload', 'Pasándolos al almacén…') }, 'Pasarlos ahora') : null) : null,
      taskView(o.tasks.offload, 'Sacando archivos de la base de datos'),
      taskView(o.tasks.move, `Pasando archivos a «${(o.stores.find((s) => o.tasks.move && s.id === o.tasks.move.target) || {}).name || ''}»`, true),
      h('div.store-list', o.stores.map((s) => h('div.store-item', { class: s.active ? 'is-active' : '' },
        h('div.store-head', h('b', `${typeOf(s.type).icon} ${s.name}`), s.active ? h('span.chip.ok', '● Archivos nuevos aquí') : null, h('div.spacer'),
          h('span.small', h('b', num(s.files)), ' archivos · ', fmtSize(s.bytes))),
        h('div.small.muted.store-where', `${s.type_label} · ${s.where}`, s.mount ? ` (montado en ${s.mount})` : ''),
        h('div.store-actions',
          h('button.btn.sm', { onclick: () => act(`/admin/storage/${s.id}/test`, 'Probando…') }, '🔌 Probar'),
          s.mount ? h('button.btn.sm', { title: 'Volver a montar la carpeta de red en este servidor', onclick: () => act(`/admin/storage/${s.id}/mount`, 'Montando…') }, '🔗 Montar') : null,
          !s.active ? h('button.btn.sm', { onclick: () => activate(s) }, '✔ Usar para los nuevos') : null,
          o.stores.some((x) => x.id !== s.id && x.files) ? h('button.btn.sm', { disabled: running, onclick: () => moveHere(s, o) }, '⇦ Pasar aquí todos') : null,
          h('div.spacer'),
          h('button.btn.sm.ghost', { title: 'Cambiar', 'aria-label': `Cambiar ${s.name}`, onclick: () => editDlg(s) }, '✏️'),
          !s.active ? h('button.btn.sm.ghost', { title: 'Quitar', 'aria-label': `Quitar ${s.name}`, onclick: () => remove(s) }, '🗑️') : null)))),
      h('div.row', h('button.btn.primary', { onclick: () => editDlg(null) }, '➕ Añadir almacén')));
    if (running) timer = setTimeout(() => { if (box.isConnected) load(); }, 1500);
  }

  function taskView(t, title, cancel) {
    if (!t || (t.state === 'done' && !t.errors && Date.now() - new Date(t.started_at).getTime() > 60e3)) return null;
    const pct = t.total ? Math.round((t.done / t.total) * 100) : 0;
    const status = t.state === 'running' ? `${num(t.done)} de ${num(t.total)} (${pct} %)` : t.state === 'done' ? `✔ Terminado: ${num(t.done)} archivo(s)`
      : t.state === 'cancelled' ? `Detenido en ${num(t.done)} de ${num(t.total)} (se puede reanudar)` : `✖ ${t.error}`;
    return h('div.mig-progress',
      h('div.row', { style: { alignItems: 'center' } }, h('b.small', title), h('div.spacer'),
        cancel && t.state === 'running' ? h('button.btn.sm', { onclick: () => act('/admin/storage/move/cancel', 'Deteniendo…') }, 'Detener') : null),
      h('div.mig-track', h('div.mig-fill', { style: { width: `${t.state === 'done' ? 100 : Math.max(2, pct)}%` } })),
      h('div.mig-label.small', status, t.errors ? ` · ${num(t.errors)} con error (último: ${t.error})` : ''));
  }

  async function act(url, msg) {
    try {
      if (msg) toast(msg);
      const r = await api(url, { method: 'POST', body: {} });
      if (r && r.message) toast(r.message, 'ok');
      load();
    } catch (e) { toastErr(e); load(); }
  }

  async function activate(s) {
    if (!(await confirmDlg(`Los archivos nuevos se guardarán en «${s.name}». Los que ya hay se quedan donde están (puedes pasarlos con «Pasar aquí todos»).`, { ok: 'Usar este almacén' }))) return;
    act(`/admin/storage/${s.id}/activate`);
  }

  async function moveHere(s, o) {
    const n = o.stores.filter((x) => x.id !== s.id).reduce((a, x) => a + x.files, 0);
    const b = o.stores.filter((x) => x.id !== s.id).reduce((a, x) => a + x.bytes, 0);
    if (!(await confirmDlg(h('div.stack',
      h('p', `Se copiarán ${num(n)} archivo(s) (${fmtSize(b)}) a «${s.name}», se comprobará cada uno y se borrarán del almacén anterior.`),
      h('p.muted.small', 'Se hace por detrás, sin parar el ERP: los archivos se siguen viendo durante el traspaso. Con muchos archivos puede tardar horas; si se detiene, al volver a pulsar sigue por donde iba.'),
      s.active ? null : h('p.small', '💡 Normalmente se marca antes este almacén con «Usar para los nuevos».')), { ok: 'Pasar los archivos' }))) return;
    act(`/admin/storage/${s.id}/move`, 'Empezando…');
  }

  async function remove(s) {
    if (!(await confirmDlg(`¿Quitar el almacén «${s.name}»? Solo se puede si está vacío.${s.mount ? ' La carpeta de red se desmontará.' : ''}`, { ok: 'Quitar', danger: true }))) return;
    try { await api(`/admin/storage/${s.id}`, { method: 'DELETE' }); toast('Almacén quitado', 'ok'); load(); } catch (e) { toastErr(e); }
  }

  function editDlg(s) {
    const editing = !!s;
    const name = h('input', { value: s ? s.name : '', placeholder: 'NAS de la oficina' });
    const type = h('select', { disabled: editing }, TYPES.map((t) => h('option', { value: t.v, selected: (s ? s.type : 'nfs') === t.v }, `${t.icon} ${t.label}`)));
    const tip = h('div.muted.small');
    const formBox = h('div');
    const result = h('div.small');
    let form;
    const render = () => {
      const t = typeOf(type.value);
      tip.textContent = t.tip;
      form = configForm(type.value, s ? s.config : {}, editing);
      clear(formBox, form.el);
      testBtn.hidden = ['smb', 'nfs'].includes(type.value);
      clear(result);
    };
    type.onchange = render;
    const body = () => ({ name: name.value.trim(), type: type.value, config: form.value(), id: s ? s.id : undefined });
    const testBtn = h('button.btn', { onclick: async () => {
      clear(result, h('span.muted', 'Probando…'));
      try { const r = await api('/admin/storage/test', { method: 'POST', body: body() }); clear(result, h('span', { style: { color: 'var(--ok)' } }, '✔ ' + r.message)); } catch (e) { clear(result, h('span', { style: { color: 'var(--danger)' } }, '✖ ' + e.message)); }
    } }, '🔌 Probar conexión');
    const m = modal({
      title: editing ? `Cambiar «${s.name}»` : '➕ Añadir almacén de archivos', size: 'lg',
      content: h('div.stack',
        h('div.two-col', h('div.field', h('label', 'Nombre'), name), h('div.field', h('label', 'Tipo'), type)),
        tip, formBox,
        h('div.muted.small', 'Las contraseñas y claves se guardan cifradas. Las carpetas de red (SMB/NFS) las monta el sistema al guardar; luego pulsa «Probar».'),
        result),
      footer: [testBtn, h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'),
        h('button.btn.primary', { onclick: async () => {
          try {
            const b = body();
            const r = editing ? await api(`/admin/storage/${s.id}`, { method: 'PUT', body: { name: b.name, config: b.config } }) : await api('/admin/storage', { method: 'POST', body: b });
            if (r.mount && !r.mount.ok) toast(`Guardado, pero no se ha podido montar: ${r.mount.message}`, 'error');
            else toast(r.mount ? `Guardado y ${r.mount.message.toLowerCase()}` : 'Guardado', 'ok');
            m.close(); load();
          } catch (e) { clear(result, h('span', { style: { color: 'var(--danger)' } }, '✖ ' + e.message)); }
        } }, 'Guardar')],
    });
    render();
  }

  load();
  return h('div.card.card-pad.stack', { style: { maxWidth: '760px', marginTop: '16px' } },
    h('h2', '🗄️ Almacén de archivos'),
    h('p.muted.small', 'Dónde se guardan los escaneos, PDF, documentos y fotos de los registros. La base de datos solo guarda su nombre y su huella, así sigue siendo pequeña y rápida aunque haya millones de archivos. Un mismo archivo subido varias veces se guarda una sola vez.'),
    box,
    h('details.small',
      h('summary', '¿Qué almacén elijo?'),
      h('ul', TYPES.map((t) => h('li', h('b', `${t.icon} ${t.label}: `), t.tip))),
      h('p', h('b', 'Copias de seguridad: '), 'las copias del ERP guardan la lista de archivos, no los archivos. Haz también copia del almacén (instantáneas del NAS, versionado de S3 o copia de la carpeta). Un archivo que ya no usa ningún registro se borra a los 35 días.')));
}
