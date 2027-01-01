// Documentos del correo por revisar: facturas, albaranes… de proveedores que aún no están en Proveedores.
// Cada uno se da de alta (con los datos leídos, que se pueden corregir), se guarda en otro proveedor o se descarta.
import { api, h, clear, toast, toastErr, modal, confirmDlg, promptDlg, fmtDateTime, state } from './core.js';

const eur = (n) => `${Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const dmy = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const TIPO_ICON = { Factura: '🧾', 'Factura rectificativa': '↩️', Albarán: '📦', Presupuesto: '📝', Pedido: '🛒', Contrato: '📑', Recibo: '💶', Otro: '📄' };

export async function renderMailDocs(content, onChange) {
  let d;
  try { d = await api('/mail-docs'); } catch (e) { clear(content, h('div.empty', h('div.big', '⚠️'), h('p', e.message))); return; }
  const after = async (msg) => { if (msg) toast(msg, 'ok'); if (onChange) await onChange(); return renderMailDocs(content, onChange); };
  const tipoSel = (cur) => ({ key: 'tipo', label: 'Tipo de documento', type: 'select', value: cur, options: d.tipos.map((t) => ({ value: t, label: `${TIPO_ICON[t] || ''} ${t}` })) });

  const create = async (x) => {
    const i = x.info || {};
    const v = await promptDlg(`Dar de alta el proveedor · ${x.company}`, [
      { key: 'nombre', label: 'Nombre o razón social', value: i.nombre || '', required: true },
      { key: 'dni', label: 'NIF / CIF', value: i.nif || '' },
      { key: 'email', label: 'Email', value: i.email || '' }, { key: 'telefono', label: 'Teléfono', value: i.telefono || '' },
      { key: 'direccion', label: 'Dirección', value: i.direccion || '' }, tipoSel(x.tipo),
    ], { ok: 'Dar de alta y guardar el documento' });
    if (!v) return;
    try { const r = await api(`/mail-docs/${x.id}/create`, { method: 'POST', body: v }); await after(`Proveedor «${r.nombre}» dado de alta en ${x.company}, con su documento`); } catch (e) { toastErr(e); }
  };
  const assign = (x) => {
    const q = h('input', { type: 'search', placeholder: 'Buscar por nombre, CIF o correo…' });
    const tipo = h('select', d.tipos.map((t) => h('option', { value: t, selected: t === x.tipo }, `${TIPO_ICON[t] || ''} ${t}`)));
    const list = h('div.mdoc-pick', h('p.muted', 'Cargando…'));
    const load = async () => {
      let r = { rows: [] };
      try { r = await api(`/mail-docs/${x.id}/suppliers?q=${encodeURIComponent(q.value.trim())}`); } catch (e) { clear(list, h('p.muted', e.message)); return; }
      clear(list, r.rows.length ? r.rows.map((s) => h('button.rl-item', { type: 'button', onclick: async () => {
        try { const res = await api(`/mail-docs/${x.id}/assign`, { method: 'POST', body: { record_id: s.id, tipo: tipo.value } }); m.close(); await after(`Guardado en Proveedores › ${res.nombre}`); } catch (e) { toastErr(e); }
      } }, h('span.rl-av', { 'aria-hidden': 'true' }, '🏭'), h('span.rl-it', h('strong', s.nombre), h('span', [s.nif, s.email].filter(Boolean).join(' · ') || ' ')))) : h('p.muted', 'No hay proveedores que coincidan.'));
    };
    q.oninput = () => { clearTimeout(q._t); q._t = setTimeout(load, 300); };
    const m = modal({ title: `Guardar en un proveedor de ${x.company}`, size: 'sm', content: h('div.stack', h('div.field', h('label', 'Tipo de documento'), tipo), q, list),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar')] });
    load(); setTimeout(() => q.focus(), 50);
  };
  const discard = async (x) => {
    if (!(await confirmDlg(`¿Descartar «${x.file_name}»? No se guarda en ningún proveedor.`, { ok: 'Descartar', danger: true }))) return;
    try { await api(`/mail-docs/${x.id}/discard`, { method: 'POST', body: {} }); await after('Documento descartado'); } catch (e) { toastErr(e); }
  };

  const card = (x) => {
    const i = x.info || {};
    const facts = [i.numero ? `Nº ${i.numero}` : '', i.fecha ? dmy(i.fecha) : '', i.total !== null && i.total !== undefined && i.total !== '' ? eur(i.total) : ''].filter(Boolean);
    return h('div.card.mdoc', { dataset: { id: x.id } },
      h('div.mdoc-top', h('span.mdoc-ico', { 'aria-hidden': 'true' }, TIPO_ICON[x.tipo] || '📄'),
        h('div.mdoc-main', h('div.mdoc-kind', x.tipo, facts.length ? h('span.muted', ` · ${facts.join(' · ')}`) : null),
          h('strong.mdoc-name', i.nombre || x.from || 'Proveedor sin identificar'),
          h('div.muted.small', [i.nif ? `CIF ${i.nif}` : 'Sin CIF en el documento', i.email, i.telefono].filter(Boolean).join(' · '))),
        h('span.chip', { title: 'Empresa a la que va dirigido' }, `🏢 ${x.company}`)),
      h('div.mdoc-mail.small.muted', `📬 ${x.from || ''}${x.subject ? ` · «${x.subject}»` : ''} · ${x.received_at ? fmtDateTime(x.received_at) : ''}`),
      h('div.mdoc-acts',
        h('a.btn', { href: `/api/mail-docs/${x.id}/file`, target: '_blank', rel: 'noopener' }, `👁 ${x.file_name}`),
        h('div.spacer'),
        h('button.btn.ghost', { onclick: () => discard(x) }, 'Descartar'),
        h('button.btn', { onclick: () => assign(x) }, '📎 En otro proveedor'),
        h('button.btn.primary', { onclick: () => create(x) }, '➕ Dar de alta y guardar')));
  };
  clear(content,
    h('div.card.rl-card.rl-headcard', h('div.rl-head', h('span.rl-av.big', { 'aria-hidden': 'true' }, '📄'),
      h('div.rl-head-t', h('h1.ad-title', 'Documentos del correo por revisar'),
        h('span.muted', 'Facturas, albaranes, presupuestos… que han llegado por correo de proveedores que aún no están en Proveedores.')))),
    d.items.length ? h('div.mdoc-list', d.items.map(card))
      : h('div.card.card-pad.empty', h('div.big', '✅'), h('p', 'No hay documentos por revisar.'),
        h('p.muted.small', state.me && state.me.is_superadmin ? 'Se añaden con las reglas «📄 Documentos de proveedores» de los buzones (Usuarios › 📬 Correo).' : '')));
}
