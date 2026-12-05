// Trabajar sin conexión: los cambios que no se han podido enviar (sin red) se guardan en este dispositivo
// (IndexedDB) y se envían solos en cuanto vuelve la conexión, en el mismo orden en que se hicieron.
// Si al enviarlos resulta que otra persona ha cambiado esos mismos campos entretanto, no se pisa nada:
// el cambio queda «en conflicto» y el usuario elige, campo a campo, con qué valor se queda.
import { api, h, clear, modal, toast, toastErr, confirmDlg, fmtDateTime, state, isNetworkError } from './core.js';

const DB = 'erp-offline', STORE = 'outbox';
let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((ok, ko) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ko(r.error);
    });
    dbp.catch(() => { dbp = null; });
  }
  return dbp;
}
async function store(mode, fn) {
  const d = await db();
  return new Promise((ok, ko) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => ok(req && req.result);
    t.onerror = () => ko(t.error);
  });
}
const mine = (it) => state.me && it.user_id === state.me.id;

/** Cambios pendientes del usuario actual (los más antiguos primero). */
export async function list() {
  try { return ((await store('readonly', (s) => s.getAll())) || []).filter(mine).sort((a, b) => a.id - b.id); } catch { return []; }
}
const put = (it) => store('readwrite', (s) => s.put(it));
export const remove = (id) => store('readwrite', (s) => s.delete(id)).then(changed);
/** Borra todo lo de este usuario (al cerrar sesión). */
export async function clearMine() { for (const it of await list()) await store('readwrite', (s) => s.delete(it.id)); changed(); }

/** Clave para que un alta reenviada no se duplique en el servidor. */
export const opKey = () => 'off_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

/**
 * Guarda un cambio para enviarlo cuando haya red.
 * item: { method, path, body, company_id, app_key, app_name, rec_id, number, title, fields }
 */
export async function enqueue(item) {
  await put({ ...item, user_id: state.me.id, at: new Date().toISOString(), status: 'pending' });
  changed();
}

function changed() {
  list().then((l) => window.dispatchEvent(new CustomEvent('erp:outbox', { detail: { count: l.length, conflicts: l.filter((x) => x.status !== 'pending').length } }))).catch(() => {});
}

let flushing = null;
/** Envía lo pendiente. Se para al primer fallo de red (se reintentará). Devuelve { sent, failed }. */
export function flush({ quiet = false } = {}) {
  if (flushing) return flushing;
  flushing = (async () => {
    const r = { sent: 0, failed: 0 };
    if (!state.me || !navigator.onLine) return r;
    for (const it of await list()) {
      if (it.status !== 'pending') continue;
      try {
        await api(it.path, { method: it.method, body: it.body, company: it.company_id });
        await store('readwrite', (s) => s.delete(it.id));
        r.sent++;
      } catch (e) {
        if (isNetworkError(e)) break; // sigue sin red: se deja como está
        if (e.status === 401) break; // sesión caducada: se envía al volver a entrar
        it.status = e.status === 409 && e.data && e.data.conflict ? 'conflict' : 'error';
        it.error = e.message; it.conflict = (e.data && e.data.conflict) || null;
        await put(it);
        r.failed++;
      }
    }
    if (!quiet || r.sent || r.failed) {
      if (r.sent) toast(`📤 ${r.sent} cambio${r.sent === 1 ? '' : 's'} hecho${r.sent === 1 ? '' : 's'} sin conexión enviado${r.sent === 1 ? '' : 's'}`, 'ok');
      if (r.failed) toast(`⚠ ${r.failed} cambio${r.failed === 1 ? '' : 's'} sin conexión no se ha${r.failed === 1 ? '' : 'n'} podido guardar: revísalo${r.failed === 1 ? '' : 's'}`, 'error');
    }
    if (r.sent) window.dispatchEvent(new CustomEvent('erp:outbox-sent', { detail: r }));
    changed();
    return r;
  })().finally(() => { flushing = null; });
  return flushing;
}

// ---------- conflictos ----------
const show = (f, v) => {
  if (v === null || v === undefined || v === '') return h('span.muted', '(vacío)');
  if (Array.isArray(v)) return v.length ? `${v.length} elemento${v.length === 1 ? '' : 's'}` : h('span.muted', '(vacío)');
  if (typeof v === 'object') return JSON.stringify(v).slice(0, 120);
  if (typeof v === 'boolean') return v ? 'Sí' : 'No';
  if (f && f.type === 'center') { const c = (state.me.centers || []).find((x) => x.id === Number(v)); return c ? c.name : `Centro ${v}`; }
  return String(v).length > 160 ? String(v).slice(0, 160) + '…' : String(v);
};

/**
 * Pregunta, campo a campo, con qué valor se queda el usuario cuando otro ha cambiado lo mismo.
 * Devuelve la lista de claves en las que se queda con lo suyo ([] = con lo del otro en todo) o null si cancela.
 */
export function conflictDialog(conflict, { title = '' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const choice = {};
    const rows = conflict.fields.map((f) => {
      const name = `cf_${f.key}`;
      const radio = (val, label, checked) => h('label.check.cf-opt', h('input', { type: 'radio', name, value: val, checked, onchange: () => { choice[f.key] = val; } }), label);
      choice[f.key] = 'mine';
      return h('tr',
        h('th', { scope: 'row' }, f.label),
        h('td.muted', show(f, f.base)),
        h('td', radio('theirs', show(f, f.theirs), false)),
        h('td', radio('mine', show(f, f.mine), true)));
    });
    const m = modal({
      title: '⚠ Otra persona ha cambiado lo mismo', size: 'lg',
      content: h('div.stack',
        h('p', `${title ? `«${title}»: ` : ''}${conflict.updated_by_name || 'Otro usuario'} lo modificó el ${fmtDateTime(conflict.updated_at)}, después de que tú lo abrieras. Elige con qué valor se queda cada campo:`),
        h('div.table-wrap', h('table.data.cf-table',
          h('thead', h('tr', h('th', 'Campo'), h('th', 'Antes'), h('th', `Lo de ${conflict.updated_by_name || 'el otro'}`), h('th', 'Lo tuyo'))),
          h('tbody', rows))),
        h('p.muted.small', 'Los demás campos que cambiaste (sin conflicto) se guardan igualmente.')),
      footer: [h('button.btn', { onclick: () => { for (const k of Object.keys(choice)) choice[k] = 'theirs'; finish(); } }, 'Quedarme con lo suyo en todo'),
        h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Ahora no'),
        h('button.btn.primary', { onclick: () => finish() }, 'Guardar con lo elegido')],
      onClose: () => { if (!done) resolve(null); },
    });
    function finish() { done = true; m.close(); resolve(Object.keys(choice).filter((k) => choice[k] === 'mine')); }
  });
}

/** Cuerpo para reenviar tras resolver: sin los campos en los que se queda lo del otro, y forzando el resto. */
export function resolvedBody(body, conflict, keepMine) {
  const b = { ...body, data: { ...(body.data || {}) }, force: true };
  for (const f of conflict.fields) {
    if (keepMine.includes(f.key)) continue;
    if (f.key === '_centro') delete b.center_id; else delete b.data[f.key];
  }
  return b;
}

// ---------- panel ----------
export async function openPanel() {
  const m = modal({ title: '📤 Cambios hechos sin conexión', size: 'lg', content: h('div.stack', h('p.muted', 'Cargando…')) });
  const draw = async () => {
    const items = await list();
    if (!items.length) { clear(m.body, h('p.muted', 'No hay nada pendiente: todo está enviado.')); m.foot.hidden = true; return; }
    const stLabel = { pending: ['⏳ Pendiente de enviar', ''], conflict: ['⚠ En conflicto', 'warn'], error: ['✖ No se ha podido guardar', 'danger'] };
    clear(m.body, h('div.stack',
      h('p.muted.small', navigator.onLine ? 'Se envían solos en cuanto hay conexión. Los que están en conflicto o con error necesitan que decidas qué hacer.' : '📡 Ahora no hay conexión: se enviarán al volver.'),
      h('ul.outbox-list', items.map((it) => {
        const [lbl, cls] = stLabel[it.status] || stLabel.pending;
        return h('li.outbox-item',
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('strong', `${it.app_name || it.app_key}: ${it.rec_id ? `Nº ${it.number || it.rec_id}` : 'alta nueva'}${it.title ? ` · ${it.title}` : ''}`),
            h('div.muted.small', `${it.method === 'POST' ? 'Alta' : 'Cambio'} hecho el ${fmtDateTime(it.at)}`),
            h('span.chip', { class: cls }, lbl), it.status === 'error' && it.error ? h('div.small', { style: { color: 'var(--danger)' } }, it.error) : null),
          it.status === 'conflict' ? h('button.btn.sm.primary', { onclick: async () => {
            const keep = await conflictDialog(it.conflict, { title: it.title });
            if (!keep) return;
            it.body = resolvedBody(it.body, it.conflict, keep); it.status = 'pending'; it.error = null; it.conflict = null;
            await put(it); await flush(); draw();
          } }, 'Resolver') : null,
          it.status === 'error' ? h('button.btn.sm', { title: 'Volver a intentarlo (p. ej. si ya has corregido el problema)', onclick: async () => { it.status = 'pending'; it.error = null; await put(it); await flush(); draw(); } }, 'Reintentar') : null,
          h('button.btn.sm.danger', { onclick: async () => {
            if (!(await confirmDlg('¿Descartar este cambio? No se enviará y se perderá.', { ok: 'Descartar', danger: true }))) return;
            await remove(it.id); draw();
          } }, 'Descartar'));
      }))));
    m.foot.hidden = false;
    clear(m.foot, h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cerrar'),
      h('button.btn.primary', { disabled: !navigator.onLine, onclick: async () => { try { await flush(); } catch (e) { toastErr(e); } draw(); } }, '📤 Enviar ahora'));
  };
  draw();
}

/** Arranca el envío automático: al volver la red, al conectar el tiempo real y cada medio minuto si hay algo. */
let started = false;
export function startOutbox() {
  changed();
  flush({ quiet: true });
  if (started) return;
  started = true;
  window.addEventListener('online', () => setTimeout(() => flush(), 1500));
  window.addEventListener('erp:live', () => flush({ quiet: true }));
  setInterval(async () => { if (navigator.onLine && state.me && (await list()).some((x) => x.status === 'pending')) flush({ quiet: true }); }, 30e3);
}
