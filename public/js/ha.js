// Ajustes → Alta disponibilidad: almacén de copias (separado del de los datos) y réplica en otro servidor.
import { api, h, clear, toast, toastErr, confirmDlg, fmtDateTime, copy } from './core.js';

const size = (n) => { n = Number(n) || 0; return n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`; };
const ago = (s) => (s ? fmtDateTime(s) : 'nunca');

export function haCards(onBackupsChanged = () => {}) {
  const storeBox = h('div.stack');
  const syncBox = h('div.stack');
  let timer = null;

  async function load() {
    let d, st;
    try { [d, st] = await Promise.all([api('/admin/ha'), api('/admin/storage')]); } catch (e) { clear(storeBox, h('p.muted', e.message)); return; }
    drawStore(d, st.stores);
    drawSync(d);
    clearTimeout(timer);
    if ((d.backup_store.running || d.replica.running) && document.body.contains(storeBox)) timer = setTimeout(load, 2000);
  }

  // ---------- almacén de copias ----------
  function drawStore(d, stores) {
    const b = d.backup_store;
    const sel = h('select', { 'aria-label': 'Almacén de copias' }, h('option', { value: '' }, '— Solo en este servidor —'),
      stores.map((s) => h('option', { value: s.id, selected: s.id === b.store_id }, `${s.name} · ${s.type_label}${s.active ? ' (es el de los datos)' : ''}`)));
    const keep = h('input', { type: 'number', min: 1, max: 3650, value: b.keep_days, style: { width: '90px' }, 'aria-label': 'Días que se guardan' });
    const files = h('input', { type: 'checkbox', checked: b.files });
    const warn = h('p.small', { style: { color: 'var(--warn)' }, hidden: true }, '⚠ Es el mismo almacén donde están los datos: si se pierde, se pierden las dos cosas. Mejor uno distinto (otro NAS, un S3…).');
    const syncWarn = () => { const s = stores.find((x) => String(x.id) === sel.value); warn.hidden = !(s && s.active); };
    sel.onchange = syncWarn; syncWarn();
    const s = b.state;
    const stateLine = b.running ? h('p.small', '⏳ Subiendo al almacén de copias…')
      : s ? h('p.small', { style: { color: s.ok ? 'var(--ok)' : 'var(--danger)' } }, s.ok ? '✔ ' : '✖ ', `Última subida: ${ago(s.finished_at)}`,
        ` · ${s.uploaded || 0} copia(s) subida(s)`, s.deleted ? ` · ${s.deleted} antigua(s) borrada(s)` : '', s.files_copied ? ` · ${s.files_copied} archivo(s) copiado(s)` : '',
        s.error ? h('div', s.error) : null) : null;
    const copiesBox = h('div');
    clear(storeBox,
      h('p.muted.small', 'Además de en este servidor, cada copia de seguridad se guarda en otro almacén (un NAS, SFTP, FTP o S3 dado de alta en «Almacenamiento de archivos»). Si este servidor se estropea, las copias siguen allí. Los almacenes se añaden arriba, en «Almacenamiento de archivos», sin activarlos para los datos.'),
      h('div.two-col', h('div.field', h('label', 'Guardar las copias también en'), sel), h('div.field', h('label', 'Borrar allí las copias de más de'), h('div.row', keep, h('span.muted.small', 'días')))),
      warn,
      h('label.check', files, h('span', 'Copiar también los archivos (escaneos, PDF, fotos)', h('span.muted.small', ' — solo los nuevos cada vez; con esto la copia está completa aunque se pierda el almacén de los datos'))),
      h('div.row', h('button.btn.primary', { onclick: async () => {
        try { await api('/admin/ha/backup-store', { method: 'PUT', body: { store_id: sel.value ? Number(sel.value) : null, keep_days: Number(keep.value), files: files.checked } }); toast('Guardado', 'ok'); load(); } catch (e) { toastErr(e); }
      } }, 'Guardar'),
      b.store_id ? h('button.btn', { disabled: b.running, onclick: async () => { try { await api('/admin/ha/backup-store/run', { method: 'POST' }); load(); } catch (e) { toastErr(e); } } }, '⬆ Subir ahora') : null,
      b.store_id ? h('button.btn', { onclick: () => listCopies(copiesBox) }, '📂 Ver las copias de allí') : null),
      stateLine, copiesBox);
  }
  async function listCopies(box) {
    clear(box, h('p.muted.small', 'Cargando…'));
    let list;
    try { list = await api('/admin/ha/backup-store/copies'); } catch (e) { clear(box, h('p.small', { style: { color: 'var(--danger)' } }, e.message)); return; }
    clear(box, list.length ? h('div.table-wrap', h('table.data', h('thead', h('tr', ['Copia', 'Tamaño', ''].map((t) => h('th.nosort', t)))),
      h('tbody', list.map((c) => h('tr', { style: { cursor: 'default' } }, h('td.small', c.name), h('td.small', size(c.size)),
        h('td', c.here ? h('span.chip.ok', 'También aquí') : h('button.btn.sm', { onclick: async () => {
          try { await api(`/admin/ha/backup-store/copies/${encodeURIComponent(c.name)}/fetch`, { method: 'POST' }); toast('Copia traída: ya está en la lista de copias de este servidor, desde donde se restaura', 'ok'); onBackupsChanged(); listCopies(box); } catch (e) { toastErr(e); }
        } }, '⬇ Traer a este servidor'))))))) : h('p.muted.small', 'Todavía no hay copias en el almacén de copias.'));
  }

  // ---------- réplica ----------
  function drawSync(d) {
    const src = d.source, rep = d.replica;
    const parts = [];
    // este servidor como principal
    const ips = h('input', { value: src.allow_ips || '', placeholder: 'p. ej. 192.168.1.20 (vacío: cualquiera con la clave)' });
    parts.push(h('h3', '🖥️ Este servidor como principal'),
      h('p.muted.small', 'Crea una clave de sincronización y pégala en el otro servidor (la réplica). La réplica se trae de aquí todos los datos cada pocos minutos y los archivos nuevos.'),
      src.active ? h('div.stack',
        h('p.small', '✔ Sincronización activa', ` · clave creada el ${fmtDateTime(src.created_at)} por ${src.created_by}`,
          h('br'), src.last_pull_at ? `Última copia de una réplica: ${fmtDateTime(src.last_pull_at)} desde ${src.last_pull_ip} (${src.pulls} en total)` : 'Ninguna réplica se ha conectado todavía.'),
        h('div.field', h('label', 'Solo estas IP (separadas por comas)'), h('div.row', ips, h('button.btn', { onclick: async () => { try { await api('/admin/ha/source', { method: 'PUT', body: { allow_ips: ips.value } }); toast('Guardado', 'ok'); } catch (e) { toastErr(e); } } }, 'Guardar')))) : null,
      h('div.row',
        h('button.btn', { class: src.active ? '' : 'primary', onclick: async () => {
          if (src.active && !(await confirmDlg('Se crea una clave nueva y la anterior deja de valer: habrá que ponerla en la réplica.', { ok: 'Crear clave nueva' }))) return;
          try {
            const r = await api('/admin/ha/source', { method: 'POST', body: { allow_ips: ips.value } });
            const keyBox = h('div.stack', h('p.small', h('strong', 'Clave de sincronización (solo se muestra ahora):')),
              h('div.row', h('code', { style: { wordBreak: 'break-all', padding: '6px 8px', background: 'var(--surface-2)', borderRadius: '8px' } }, r.key), h('button.btn.sm', { onclick: () => copy(r.key) }, '📋 Copiar')),
              h('p.muted.small', 'En el otro servidor: Ajustes → Alta disponibilidad → «Este servidor como réplica», con la dirección de este servidor y esta clave.'));
            await load(); syncBox.prepend(keyBox);
          } catch (e) { toastErr(e); }
        } }, src.active ? '🔑 Cambiar la clave' : '🔑 Crear clave de sincronización'),
        src.active ? h('button.btn.danger', { onclick: async () => {
          if (!(await confirmDlg('¿Anular la clave? Ninguna réplica podrá traerse más datos hasta que crees otra.', { ok: 'Anular', danger: true }))) return;
          try { await api('/admin/ha/source', { method: 'DELETE' }); load(); } catch (e) { toastErr(e); }
        } }, 'Anular') : null));

    // este servidor como réplica
    const url = h('input', { value: rep.url || '', placeholder: 'https://erp.miempresa.es o http://192.168.1.10' });
    const key = h('input', { type: 'password', autocomplete: 'off', placeholder: rep.configured ? '(la guardada; pega otra para cambiarla)' : 'erpsync_…' });
    const iv = h('select', d.intervals.map((m) => h('option', { value: m, selected: (rep.interval || 15) === m }, m < 60 ? `cada ${m} minutos` : m === 60 ? 'cada hora' : m === 1440 ? 'una vez al día' : `cada ${m / 60} horas`)));
    const L = rep.last;
    const job = rep.job;
    parts.push(h('h3', { style: { marginTop: '10px' } }, '🛟 Este servidor como réplica'),
      h('p.muted.small', 'Copia aquí todo lo del servidor principal. Cada vez solo se trae lo que ha cambiado (altas, cambios y borrados); una vez por semana, todo. Lo que se cambie en la réplica se pierde en la siguiente sincronización: es un servidor de reserva. Si el principal cae, pulsa «Pasar a principal» y que todos entren aquí.'),
      rep.configured && rep.promoted_at ? h('p.small', { style: { color: 'var(--warn)' } }, `⚠ Pasó a principal el ${fmtDateTime(rep.promoted_at)}: ya no copia del otro servidor.`) : null,
      rep.running && job ? h('p.small', `⏳ ${job.step}${job.total ? ` (${job.done} de ${job.total})` : ''}${job.bytes ? ` · ${size(job.bytes)}` : ''}`) : null,
      L ? h('p.small', { style: { color: L.ok ? 'var(--ok)' : 'var(--danger)' } }, L.ok ? '✔ ' : '✖ ', `Última sincronización: ${ago(L.finished_at)}`,
        L.mode ? ` · ${L.mode === 'incremental' ? 'solo cambios' : 'completa'}` : '',
        L.rows !== undefined ? ` · ${Number(L.rows).toLocaleString('es-ES')} fila(s)` : '', L.bytes ? ` · ${size(L.bytes)}` : '', L.files ? ` · ${L.files.copied} archivo(s) nuevo(s)` : '', L.error ? h('div', L.error) : null) : null,
      rep.last_full_at ? h('p.small.muted', `Última copia completa: ${fmtDateTime(rep.last_full_at)}${L && L.reason && L.mode === 'full' ? ` (${L.reason})` : ''}`) : null,
      h('div.two-col', h('div.field', h('label', 'Dirección del servidor principal'), url), h('div.field', h('label', 'Clave de sincronización'), key)),
      h('div.row', h('div.field', h('label', 'Sincronizar'), iv), h('div.spacer'),
        h('button.btn.primary', { onclick: async (e) => {
          e.target.disabled = true;
          try { const r = await api('/admin/ha/replica', { method: 'PUT', body: { url: url.value, key: key.value || undefined, interval: Number(iv.value) } }); toast(`Conectado con ${r.info && r.info.name ? r.info.name : r.url}`, 'ok'); load(); } catch (err) { toastErr(err); } finally { e.target.disabled = false; }
        } }, rep.configured ? 'Guardar' : 'Conectar como réplica')),
      rep.configured ? h('div.row',
        rep.enabled ? h('button.btn', { disabled: rep.running, onclick: async () => {
          try { await api('/admin/ha/replica/run', { method: 'POST' }); toast('Trayendo los cambios del principal…'); load(); } catch (e) { toastErr(e); }
        } }, '🔄 Sincronizar ahora') : null,
        rep.enabled ? h('button.btn', { disabled: rep.running, title: 'Trae todos los datos del principal, no solo los cambios (si sospechas que algo no cuadra)', onclick: async () => {
          if (!(await confirmDlg('Se traen ahora todos los datos del principal y se sustituyen los de este servidor (tarda más que la sincronización normal).', { ok: 'Copia completa' }))) return;
          try { await api('/admin/ha/replica/run?full=1', { method: 'POST' }); load(); } catch (e) { toastErr(e); }
        } }, '⟳ Copia completa') : null,
        rep.enabled ? h('button.btn.danger', { onclick: async () => {
          if (!(await confirmDlg('Este servidor deja de copiar del principal y pasa a ser el que se usa. Hazlo solo si el principal ha caído (o vas a cambiar de servidor): a partir de ahora, los cambios se hacen aquí.', { ok: 'Pasar a principal', danger: true, title: 'Pasar a principal' }))) return;
          try { await api('/admin/ha/replica/promote', { method: 'POST' }); toast('Este servidor es ahora el principal', 'ok'); setTimeout(() => location.reload(), 800); } catch (e) { toastErr(e); }
        } }, '⭐ Pasar a principal') : h('button.btn', { onclick: async () => {
          if (!(await confirmDlg('Vuelve a copiar del principal: en la próxima sincronización se sustituyen los datos de este servidor por los de allí.', { ok: 'Volver a ser réplica', danger: true }))) return;
          try { await api('/admin/ha/replica/resume', { method: 'POST' }); load(); } catch (e) { toastErr(e); }
        } }, '↺ Volver a ser réplica'),
        h('div.spacer'),
        h('button.btn.sm', { onclick: async () => {
          if (!(await confirmDlg('¿Quitar la configuración de réplica? Los datos que hay ahora se quedan.', { ok: 'Quitar' }))) return;
          try { await api('/admin/ha/replica', { method: 'DELETE' }); load(); } catch (e) { toastErr(e); }
        } }, 'Quitar réplica')) : null);
    clear(syncBox, parts);
  }

  load();
  return [
    h('div.card.card-pad.stack', { style: { maxWidth: '760px', marginTop: '16px' } }, h('h2', '🗄️ Almacén de copias'), storeBox),
    h('div.card.card-pad.stack', { style: { maxWidth: '760px', marginTop: '16px' } }, h('h2', '🔁 Alta disponibilidad: réplica en otro servidor'), syncBox),
  ];
}
