// Datos enviados desde el código QR (p. ej. los km que escribe el conductor al escanear la pegatina del vehículo).
// No se aplican solos: quien puede editar el registro los revisa aquí y los acepta (pudiendo corregirlos) o los rechaza.
import { api, h, clear, toast, toastErr, modal, fmtDateTime, announce } from './core.js';

const NUM = ['number', 'miles', 'decimal', 'importe'];
const fmtVal = (it, v) => (v === null || v === undefined || v === '' ? '—'
  : NUM.includes(it.type) ? `${Number(v).toLocaleString('es-ES', { useGrouping: 'always', maximumFractionDigits: 2 })}${/kil[oó]metro|^km$/i.test(it.key + ' ' + it.label) ? ' km' : ''}`
    : it.type === 'date' ? String(v).split('-').reverse().join('/') : String(v));

/**
 * Ventana para revisar los datos pendientes de un registro. `done(changed)` al cerrar (changed = se aceptó alguno).
 * Devuelve false si no había nada pendiente.
 */
export async function reviewQrInputs(appKey, recId, title, done) {
  let res;
  try { res = await api(`/apps/${appKey}/records/${recId}/qr-inputs`); } catch (e) { toastErr(e); return false; }
  const pending = res.items.filter((x) => x.status === 'pending');
  if (!pending.length) { toast('No hay datos pendientes de confirmar', 'ok'); if (done) done(false); return false; }
  let changed = false;
  const list = h('div.stack.qri-list');
  const m = modal({ title: `📲 Datos enviados desde el QR${title ? ` · ${title}` : ''}`, size: 'md', content: h('div.stack',
    h('p.muted.small', 'Los ha escrito quien escaneó el código QR. No cambian nada hasta que los aceptes. Puedes corregir el valor antes de aceptarlo.'),
    list), footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cerrar')],
    onClose: () => { if (done) done(changed); } });
  const draw = (items) => {
    if (!items.length) { m.close(); return; }
    clear(list, items.map((q) => {
      const eds = {};
      const note = h('input', { type: 'text', placeholder: 'Comentario (opcional, p. ej. por qué lo rechazas)', maxLength: 500 });
      const act = async (action, btn) => {
        btn.disabled = true;
        try {
          const values = Object.fromEntries(Object.entries(eds).map(([k, e]) => [k, e.value]));
          const r = await api(`/apps/${appKey}/records/${recId}/qr-inputs/${q.id}/${action}`, { method: 'POST', body: { values, note: note.value } });
          if (action === 'accept') changed = true;
          const msg = action === 'accept' ? 'Dato aceptado y guardado en la ficha' : 'Dato rechazado';
          toast(msg, 'ok'); announce(msg);
          draw(items.filter((x) => x.id !== q.id));
          if (!r.pending) m.close();
        } catch (e) { toastErr(e); btn.disabled = false; }
      };
      const acc = h('button.btn.primary', { type: 'button', onclick: (e) => act('accept', e.currentTarget) }, '✔ Aceptar');
      const rej = h('button.btn.danger', { type: 'button', onclick: (e) => act('reject', e.currentTarget) }, '✕ Rechazar');
      return h('section.qri-item', { 'aria-label': `Enviado el ${fmtDateTime(q.created_at)}` },
        h('div.qri-head', h('strong', `Enviado el ${fmtDateTime(q.created_at)}`), q.sender ? h('span.muted', ` · por ${q.sender}`) : null),
        q.note ? h('blockquote.qri-note', q.note) : null,
        h('table.qri-table', h('thead', h('tr', h('th', 'Dato'), h('th', 'Ahora en la ficha'), h('th', 'Enviado'))),
          h('tbody', q.items.map((it) => {
            const ed = h('input', { type: it.type === 'date' ? 'date' : 'text', value: it.value ?? '', inputMode: NUM.includes(it.type) ? 'numeric' : undefined, 'aria-label': `${it.label}: valor a guardar` });
            eds[it.key] = ed;
            return h('tr', { class: it.warn ? 'warn' : '' }, h('td', it.label), h('td.muted', fmtVal(it, it.current)),
              h('td', h('div.qri-sent', h('strong', fmtVal(it, it.value)), ed), it.warn ? h('div.qri-warn', `⚠ ${it.warn}`) : null));
          }))),
        note, h('div.row.qri-btns', rej, acc));
    }));
  };
  draw(pending);
  return true;
}

/** Últimos datos resueltos (aceptados o rechazados), para la ficha. */
export function qrHistoryLine(q) {
  const what = q.items.map((it) => `${it.label}: ${fmtVal(it, q.applied && it.key in q.applied ? q.applied[it.key] : it.value)}`).join(' · ');
  return h('div.small', q.status === 'accepted' ? '✔ ' : '✕ ', what, h('span.muted', ` · ${q.status === 'accepted' ? 'aceptado' : 'rechazado'}${q.resolved_by_name ? ' por ' + q.resolved_by_name : ''} el ${fmtDateTime(q.resolved_at)}`));
}
