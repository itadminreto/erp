// Ajustes → «Llevar a otro servidor»: traslado directo con código o por paquete, eligiendo estructura o todos los datos.
import { api, h, clear, toast, toastErr, modal, confirmDlg, fmtDateTime, copy, busyStart } from './core.js';

const fmtSize = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const CHUNK = 8 * 1024 * 1024; // el proxy del servidor (Nginx/Apache) admite 25 MB por petición

/** Sube un archivo grande por trozos. Devuelve el identificador de la subida. */
export async function uploadChunked(file, onProgress = () => {}) {
  const id = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const parts = Math.max(1, Math.ceil(file.size / CHUNK));
  const task = busyStart(`Subiendo ${file.name || 'el archivo'}…`, { pill: 300 });
  try {
    for (let i = 0; i < parts; i++) {
      const blob = file.slice(i * CHUNK, (i + 1) * CHUNK);
      let tries = 0;
      for (;;) {
        try {
          const res = await fetch(`/api/admin/uploads/${id}/chunk?index=${i}`, { method: 'POST', headers: { 'X-Requested-With': 'erp', 'Content-Type': 'application/octet-stream' }, body: blob, credentials: 'same-origin' });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Error ${res.status}`);
          break;
        } catch (e) { if (++tries >= 3) throw e; await new Promise((ok) => setTimeout(ok, 1500)); }
      }
      onProgress(Math.min(file.size, (i + 1) * CHUNK), file.size);
      task.progress((Math.min(file.size, (i + 1) * CHUNK) / file.size) * 100);
    }
  } finally { task.done(); }
  return id;
}

/** Barra de progreso. */
function bar() {
  const fill = h('div.mig-fill');
  const label = h('div.mig-label.small', '');
  const el = h('div.mig-progress', h('div.mig-track', fill), label);
  return { el, set: (pct, text) => { fill.style.width = `${Math.max(2, Math.min(100, pct))}%`; label.textContent = text || ''; } };
}
/** Sigue una tarea del servidor hasta que termina (sin sesión: al aplicar un traslado se cierran todas). */
async function follow(job, b) {
  for (;;) {
    const r = await fetch(`/api/migration/jobs/${job}`);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Tarea perdida');
    const pct = j.total ? (j.done / j.total) * 100 : 3;
    b.set(j.state === 'done' ? 100 : pct, `${j.step}${j.total ? ` · ${j.done.toLocaleString('es-ES')} de ${j.total.toLocaleString('es-ES')} filas` : j.bytes ? ` · ${fmtSize(j.bytes)} recibidos` : ''}`);
    if (j.state === 'done') return j.result;
    if (j.state === 'error') throw Object.assign(new Error(j.error), { code: j.code });
    await new Promise((ok) => setTimeout(ok, 700));
  }
}

const SUMMARY = [['empresas', 'Empresas'], ['centros', 'Centros'], ['usuarios', 'Usuarios'], ['aplicaciones', 'Aplicaciones'], ['registros', 'Registros'], ['archivos', 'Archivos y fotos'], ['auditoria', 'Auditoría']];
const summaryTable = (s) => h('div.mig-sum', SUMMARY.map(([k, l]) => h('div', h('b', (s[k] || 0).toLocaleString('es-ES')), h('span.muted.small', l))));

/** Pregunta qué pasar: estructura o todo. */
function modePicker(name, { structureOnly = false } = {}) {
  const opt = (value, title, desc, checked) => h('label.mig-opt', h('input', { type: 'radio', name, value, checked, disabled: structureOnly && value === 'full' }),
    h('div', h('div.mig-opt-t', title), h('div.muted.small', desc)));
  const el = h('div.mig-opts',
    opt('structure', '🧩 Solo la estructura', 'Empresas, centros, usuarios, roles y permisos, aplicaciones, campos, formularios, listas maestras, avisos, informes y ajustes. Sin registros: se empieza de cero.', structureOnly),
    opt('full', '📦 Todos los datos', 'La estructura y además todos los registros, fotos y documentos, papelera, historial y auditoría. El servidor nuevo queda igual que este.', !structureOnly));
  return { el, value: () => (el.querySelector('input:checked') || {}).value };
}

const replaceWarning = (mode) => (mode === 'full'
  ? 'Se sustituirán TODOS los datos de ESTE servidor por los del origen.'
  : 'Se sustituirá la estructura de ESTE servidor por la del origen y se vaciarán sus registros, archivos y auditoría.');

/** Al terminar de aplicar: hay que volver a entrar (con un usuario del origen). */
function finished(r) {
  const n = Object.values(r.counts || {}).reduce((a, b) => a + b, 0);
  modal({
    title: '✅ Traslado terminado', size: 'sm',
    content: h('div.stack', h('p', `Se han pasado ${n.toLocaleString('es-ES')} filas (${r.mode === 'full' ? 'todos los datos' : 'solo la estructura'}).`),
      h('p', 'Se han cerrado todas las sesiones: entra con un usuario y contraseña ', h('b', 'del servidor de origen'), '.'),
      h('p.muted.small', `Antes se guardó una copia de este servidor (${r.safety}) por si hay que volver atrás.`)),
    footer: [h('div.spacer'), h('button.btn.primary', { onclick: () => { location.hash = '#/login'; location.reload(); } }, 'Iniciar sesión')],
  });
}

export function migrationCard() {
  const codeBox = h('div');
  const pkgBox = h('div');

  async function load() {
    try {
      const r = await api('/admin/migration');
      clear(codeBox, r.code.active
        ? h('div.mig-active', h('span.chip.ok', '● Traslado directo preparado'), h('span.small', ` hasta ${fmtDateTime(r.code.expires_at)}${r.code.uses ? ` · usado ${r.code.uses} vez/veces` : ''}`), h('div.spacer'),
          h('button.btn.sm.danger', { onclick: async () => { try { await api('/admin/migration/code', { method: 'DELETE' }); toast('Traslado anulado', 'ok'); load(); } catch (e) { toastErr(e); } } }, 'Anular'))
        : null);
      clear(pkgBox, r.packages.length ? h('div.table-wrap', h('table.data', h('tbody', r.packages.map((p) => h('tr', { style: { cursor: 'default' } },
        h('td', fmtDateTime(p.created_at)), h('td', h('span.chip', p.mode === 'full' ? 'Todos los datos' : 'Estructura')), h('td.small', fmtSize(p.size)),
        h('td.actions', h('div.btn-group', { style: { flexWrap: 'nowrap' } },
          // descarga directa (sin pasar por la memoria del navegador: puede ocupar varios GB)
          h('a.btn.sm', { href: `/api/admin/migration/packages/${encodeURIComponent(p.name)}`, download: p.name }, '⬇ Descargar'),
          h('button.btn.sm.ghost', { title: 'Borrar', onclick: async () => { try { await api(`/admin/migration/packages/${encodeURIComponent(p.name)}`, { method: 'DELETE' }); load(); } catch (e) { toastErr(e); } } }, '🗑️')))))))) : null);
    } catch (e) { toastErr(e); }
  }

  // ---------- origen ----------
  async function prepareDirect() {
    const hours = h('select', { style: { width: 'auto' } }, [1, 2, 4, 8, 24].map((n) => h('option', { value: n, selected: n === 2 }, `${n} hora${n > 1 ? 's' : ''}`)));
    const m = modal({
      title: '🔑 Preparar traslado directo', size: 'sm',
      content: h('div.stack', h('p', 'Se genera un código para que el servidor nuevo se traiga los datos de este por la red. El código también protege las contraseñas guardadas durante el viaje.'),
        h('div.row', h('span', 'Válido durante'), hours)),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
        try {
          const r = await api('/admin/migration/code', { method: 'POST', body: { hours: Number(hours.value) } });
          m.close(); load();
          const here = `${location.protocol}//${location.host}`;
          modal({
            title: '🔑 Código de traslado', size: 'sm',
            content: h('div.stack', h('div.mig-code', r.code), h('button.btn', { onclick: () => copy(r.code) }, '📋 Copiar código'),
              h('ol.small', h('li', 'En el servidor nuevo (ya instalado), entra como super admin.'), h('li', 'Ajustes → Llevar a otro servidor → «Traer de otro servidor».'),
                h('li', 'Dirección de este servidor: ', h('b', here)), h('li', 'Pega el código y elige qué traer: estructura o todo.')),
              h('p.muted.small', `Caduca el ${fmtDateTime(r.expires_at)}. No se vuelve a mostrar: si lo pierdes, prepara otro.`)),
            footer: [h('div.spacer'), h('button.btn.primary', { onclick: (e) => e.target.closest('.modal-bg').remove() }, 'Hecho')],
          });
        } catch (e) { toastErr(e); }
      } }, 'Generar código')],
    });
  }

  function exportDlg() {
    const pick = modePicker('mig-exp');
    const p1 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Mínimo 8 caracteres' });
    const p2 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Repite la clave' });
    const b = bar(); b.el.hidden = true;
    const go = h('button.btn.primary', { onclick: async () => {
      if (p1.value.length < 8) return toast('La clave debe tener al menos 8 caracteres', 'error');
      if (p1.value !== p2.value) return toast('Las claves no coinciden', 'error');
      go.disabled = true; b.el.hidden = false;
      try {
        const { job } = await api('/admin/migration/export', { method: 'POST', body: { mode: pick.value(), pass: p1.value } });
        const r = await follow(job, b);
        m.close(); await load();
        toast(`Paquete listo (${fmtSize(r.size)}). Descárgalo de la lista.`, 'ok');
      } catch (e) { toastErr(e); go.disabled = false; }
    } }, 'Crear paquete');
    const m = modal({
      title: '📦 Paquete de traslado',
      content: h('div.stack', h('p.small', '¿Qué quieres pasar al otro servidor?'), pick.el,
        h('div.field', h('label', 'Clave del traslado'), p1, p2,
          h('div.muted.small', 'Protege las contraseñas guardadas (y las de correo, RADIUS y centralita). La pedirá el servidor nuevo: apúntala.')),
        b.el),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), go],
    });
  }

  // ---------- destino ----------
  /** Pregunta qué traer y lo aplica. `ask` decide si hace falta la clave. */
  function applyDlg({ title, info, structureOnly, needPass, start }) {
    const pick = modePicker('mig-imp', { structureOnly });
    const pass = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Clave con la que se creó el paquete' });
    const noPw = h('input', { type: 'checkbox' });
    const b = bar(); b.el.hidden = true;
    const go = h('button.btn.danger.solid', { onclick: async () => {
      const mode = pick.value();
      if (needPass && !pass.value && !noPw.checked) return toast('Escribe la clave del traslado', 'error');
      if (!(await confirmDlg(`${replaceWarning(mode)} Antes se guardará automáticamente una copia de seguridad de este servidor. Después habrá que entrar con un usuario del servidor de origen.`,
        { ok: 'Sí, traer', danger: true, title: '¿Sustituir los datos de este servidor?' }))) return;
      go.disabled = true; b.el.hidden = false;
      try {
        const r = await follow(await start({ mode, pass: pass.value, drop_secrets: noPw.checked }), b);
        m.close(); finished(r);
      } catch (e) {
        go.disabled = false; b.el.hidden = true;
        toastErr(e.code === 'bad_pass' ? new Error('La clave del traslado no es correcta') : e);
      }
    } }, 'Traer');
    const m = modal({
      title,
      content: h('div.stack',
        info.newer ? h('div.mig-warn', `⚠ El origen tiene una versión más nueva (${info.app_version}) que este servidor (${info.local_version}). Actualiza primero este servidor con actualizar.sh.`) : null,
        h('p.small', info.company ? h('span', 'Origen: ', h('b', info.company), info.url ? ` (${info.url})` : '') : `Paquete del ${fmtDateTime(info.created_at)}`),
        summaryTable(info.summary),
        h('p.small', h('b', '¿Qué quieres traer?')), pick.el,
        structureOnly ? h('p.muted.small', 'Este paquete solo lleva la estructura.') : null,
        needPass ? h('div.field', h('label', 'Clave del traslado'), pass, h('label.check.small', noPw, 'No la tengo: pasar sin las contraseñas guardadas (quedarán vacías)')) : null,
        b.el),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), go],
    });
    if (info.newer) go.disabled = true;
  }

  function pullDlg() {
    const url = h('input', { type: 'text', placeholder: 'http://192.168.0.201' });
    const code = h('input', { type: 'text', placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX', style: { fontFamily: 'monospace', textTransform: 'uppercase' } });
    const m = modal({
      title: '🌐 Traer de otro servidor', size: 'sm',
      content: h('div.stack', h('p.small', 'En el servidor de origen: Ajustes → Llevar a otro servidor → «Preparar traslado directo». Te dará el código.'),
        h('div.field', h('label', 'Dirección del servidor de origen'), url), h('div.field', h('label', 'Código de traslado'), code)),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async (e) => {
        e.target.disabled = true;
        try {
          const c = code.value.trim().toUpperCase();
          const info = await api('/admin/migration/remote-info', { method: 'POST', body: { url: url.value, code: c } });
          m.close();
          applyDlg({ title: '🌐 Traer de otro servidor', info, structureOnly: false, needPass: false,
            start: async ({ mode }) => (await api('/admin/migration/pull', { method: 'POST', body: { url: info.url, code: c, mode } })).job });
        } catch (err) { toastErr(err); e.target.disabled = false; }
      } }, 'Conectar')],
    });
  }

  function fromFileDlg() {
    const inp = h('input', { type: 'file', accept: '.gz,application/gzip' });
    const b = bar(); b.el.hidden = true;
    const m = modal({
      title: '📦 Traer desde un paquete', size: 'sm',
      content: h('div.stack', h('p.small', 'El paquete se crea en el servidor de origen (Ajustes → Llevar a otro servidor → «Crear paquete»).'), inp, b.el),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async (e) => {
        const f = inp.files[0]; if (!f) return toast('Elige el archivo del paquete', 'error');
        e.target.disabled = true; b.el.hidden = false;
        try {
          const upload = await uploadChunked(f, (d, t) => b.set((d / t) * 100, `Subiendo ${fmtSize(d)} de ${fmtSize(t)}`));
          const info = await api('/admin/migration/upload-info', { method: 'POST', body: { upload } });
          m.close();
          applyDlg({ title: '📦 Traer desde un paquete', info, structureOnly: info.mode === 'structure', needPass: info.has_pass,
            start: async ({ mode, pass, drop_secrets }) => (await api('/admin/migration/import', { method: 'POST', body: { upload, mode, pass, drop_secrets } })).job });
        } catch (err) { toastErr(err); e.target.disabled = false; b.el.hidden = true; }
      } }, 'Subir')],
    });
  }

  load();
  return h('div.card.card-pad.stack', { style: { maxWidth: '760px', marginTop: '16px' } },
    h('h2', '🚚 Llevar a otro servidor'),
    h('p.muted.small', 'Para pasar la aplicación a un servidor nuevo (instalado con instalar.sh). En los dos casos se elige si se pasa solo la estructura o todos los datos.'),
    h('div.mig-grid',
      h('div.mig-col', h('h3', '⬆ Desde este servidor'),
        h('p.small', h('b', 'Directo'), ': el servidor nuevo se trae los datos por la red con un código.'),
        h('button.btn.primary', { onclick: prepareDirect }, '🔑 Preparar traslado directo'), codeBox,
        h('p.small', h('b', 'Por archivo'), ': si los servidores no se ven entre sí.'),
        h('button.btn', { onclick: exportDlg }, '📦 Crear paquete'), pkgBox,
        h('p.muted.small', 'Los paquetes se borran solos a las 48 horas. No llevan los archivos del almacén (escaneos, PDF, fotos): con el traslado directo se copian solos; con un paquete, copia la carpeta del almacén al servidor nuevo (o usa un NAS o S3 que vean los dos).')),
      h('div.mig-col', h('h3', '⬇ En este servidor (el nuevo)'),
        h('button.btn.primary', { onclick: pullDlg }, '🌐 Traer de otro servidor'),
        h('button.btn', { onclick: fromFileDlg }, '📦 Traer desde un paquete'),
        h('p.muted.small', 'Sustituye los datos de este servidor. Antes se guarda una copia de seguridad automática.'))));
}
