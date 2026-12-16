// Condiciones de filtro avanzadas («Nacionalidad no es España», «Edad 65 o más», «Consumos contiene Cocaína»…).
// Las usan los informes (al lanzarlos y guardadas en el informe), el listado y los paneles del inicio.
// Cada condición es { t: destino, op, v }: destino «campo» (de la app), «hija.campo» (de un subapartado) o «_region».
import { h, api } from './core.js';

const NO_FILTER = ['password', 'signature', 'image', 'file', 'qr', 'link'];
const EXACT = ['select', 'user', 'group', 'center', 'lookup'];
const OPS = {
  eq: 'es', not: 'no es', in: 'es uno de', like: 'contiene', notlike: 'no contiene', has: 'incluye', hasnot: 'no incluye',
  from: 'desde', to: 'hasta', agemin: 'edad mínima (años)', agemax: 'edad máxima (años)', min: 'mayor o igual que', max: 'menor o igual que',
  empty: 'está vacío', filled: 'tiene valor',
};
export function opsFor(f) {
  if (!f) return [];
  if (f.type === '_region') return ['eq'];
  if (['date', 'datetime'].includes(f.type)) return ['from', 'to', ...(f.type === 'date' ? ['agemin', 'agemax'] : []), 'empty', 'filled'];
  if (['number', 'decimal', 'miles', 'importe'].includes(f.type)) return ['min', 'max', 'eq', 'empty', 'filled'];
  if (f.type === 'multiselect') return ['has', 'hasnot', 'empty', 'filled'];
  if (f.type === 'checkbox') return ['eq'];
  if (EXACT.includes(f.type)) return ['eq', 'not', 'in', 'empty', 'filled'];
  return ['like', 'notlike', 'empty', 'filled'];
}
/** Parámetro y valor de la consulta para una condición. */
function param(c, f) {
  const base = c.t.includes('.') ? `c.${c.t}` : `f_${c.t}`;
  if (c.t === '_region') return ['region', c.v];
  switch (c.op) {
    case 'empty': return [`${base}__empty`, '1'];
    case 'filled': return [`${base}__empty`, '0'];
    case 'like': case 'eq': return [base, c.v];
    case 'notlike': return [`${base}__not`, c.v];
    case 'has': return [base, c.v];
    default: return [`${base}__${c.op}`, c.v];
  }
}
export function toQS(conds, qs, fieldOf) {
  for (const c of conds || []) {
    const needsV = !['empty', 'filled'].includes(c.op);
    if (needsV && (c.v === '' || c.v == null)) continue;
    const [k, v] = param(c, fieldOf ? fieldOf(c.t) : null);
    qs.append(k, v);
  }
  return qs;
}

/**
 * Lo que se puede filtrar en una app: sus campos, la comunidad autónoma del centro y los campos de los subapartados
 * que el usuario ve (cargados al abrir). Devuelve { list: [{ t, label, group, f, meta }], get(t) }.
 */
export async function filterTargets(meta) {
  const list = [];
  const add = (m, prefix, group) => {
    for (const f of m.fields || []) {
      if (NO_FILTER.includes(f.type)) continue;
      list.push({ t: prefix + f.key, label: f.label, group, f, meta: m });
    }
  };
  add(meta, '', meta.app.name);
  if ((meta.regions || []).length) { // comunidad autónoma de la casa (Administración → Casas)
    const regions = meta.regions;
    list.push({ t: '_region', label: 'Comunidad autónoma (de la casa)', group: meta.app.name, f: { key: '_region', type: '_region', label: 'Comunidad autónoma', options: { choices: regions } }, meta });
  }
  for (const ch of meta.children || []) {
    try { add(await api(`/apps/${ch.key}`), `${ch.key}.`, `${ch.icon || ''} ${ch.name}`.trim()); } catch { /* sin acceso */ }
  }
  const by = Object.fromEntries(list.map((x) => [x.t, x]));
  return { list, get: (t) => by[t] };
}

/** Opciones (valor, texto) de un campo de lista, o null si se escribe a mano. */
function choicesOf(f, m) {
  if (f.type === 'select' || f.type === 'multiselect' || f.type === '_region') return (f.options.choices || []).map((c) => [c, c]);
  if (f.type === 'checkbox') return [['1', 'Sí'], ['0', 'No']];
  if (f.type === 'user') return (m.users || []).map((u) => [String(u.id), u.name]);
  if (f.type === 'group') return (m.groups || []).map((g) => [String(g.id), g.name]);
  if (f.type === 'center') return (m.company_centers || []).map((c) => [String(c.id), `${c.code ? c.code + ' · ' : ''}${c.name}`]);
  if (f.type === 'lookup') {
    const l = (m.lookups || {})[f.options.list];
    if (!l) return null; // lista grande (municipios, vademécum): se escribe
    const cName = Object.fromEntries((m.company_centers || []).map((c) => [String(c.id), c.code || c.name]));
    const seen = new Set();
    return l.filter((x) => !seen.has(x.value) && seen.add(x.value)).map((x) => [x.value, f.options.depends_on === '_center' || cName[x.parent] ? `${x.value}${cName[x.parent] ? ` (${cName[x.parent]})` : ''}` : x.value]);
  }
  return null;
}

/** Texto legible de una condición: «Nacionalidad no es España». */
export function describe(c, targets) {
  const x = targets.get(c.t);
  if (!x) return '';
  const ch = choicesOf(x.f, x.meta);
  const val = (v) => (ch ? (ch.find(([k]) => k === v) || [, v])[1] : v);
  const v = ['empty', 'filled'].includes(c.op) ? '' : c.op === 'in' ? String(c.v).split('|').map(val).join(', ')
    : ['from', 'to'].includes(c.op) && /^\d{4}-\d{2}-\d{2}$/.test(c.v) ? c.v.split('-').reverse().join('/') : val(c.v);
  const grp = c.t.includes('.') ? `${x.group} › ` : '';
  if (c.op === 'agemin' || c.op === 'agemax') return `${grp}${x.label}: ${c.v} años o ${c.op === 'agemin' ? 'más' : 'menos'}`;
  return `${grp}${x.label} ${OPS[c.op] || c.op}${v !== '' ? ` ${v}` : ''}`;
}

/**
 * Editor de condiciones: filas «campo · operador · valor», añadir y quitar.
 * Devuelve { el, value() } — value() son las condiciones completas.
 */
export function conditionsEditor(targets, initial = [], { title = 'Condiciones', hint = 'Se cumplen todas a la vez.' } = {}) {
  const rows = [];
  const box = h('div.stack', { style: { gap: '6px' } });
  const groups = [...new Set(targets.list.map((x) => x.group))];
  function addRow(c = { t: '', op: '', v: '' }) {
    const tSel = h('select', { 'aria-label': 'Campo' }, h('option', { value: '' }, '— Campo —'),
      groups.map((g) => h('optgroup', { label: g }, targets.list.filter((x) => x.group === g).map((x) => h('option', { value: x.t, selected: x.t === c.t }, x.label)))));
    const opSel = h('select', { 'aria-label': 'Condición' });
    const vBox = h('div', { style: { flex: '1 1 160px', minWidth: '140px' } });
    let getV = () => '';
    const drawOps = () => {
      const x = targets.get(tSel.value);
      const ops = x ? opsFor(x.f) : [];
      opSel.replaceChildren(...ops.map((o) => h('option', { value: o, selected: o === c.op }, OPS[o])));
      opSel.disabled = !ops.length;
      drawV();
    };
    const drawV = () => {
      const x = targets.get(tSel.value);
      const op = opSel.value;
      vBox.replaceChildren();
      getV = () => '';
      if (!x || ['empty', 'filled'].includes(op)) return;
      const f = x.f;
      const ch = choicesOf(f, x.meta);
      let el;
      if (['agemin', 'agemax'].includes(op)) {
        el = h('input', { type: 'number', min: 0, max: 120, step: 1, value: c.v || '', 'aria-label': 'Años', placeholder: 'años' });
      } else if (['from', 'to'].includes(op)) {
        el = h('input', { type: 'date', value: c.v || '', 'aria-label': 'Fecha' });
      } else if (['number', 'decimal', 'miles', 'importe'].includes(f.type)) {
        el = ['miles', 'importe'].includes(f.type) ? h('input', { type: 'text', inputmode: 'decimal', value: c.v || '', 'aria-label': 'Valor', placeholder: f.type === 'importe' ? '1.234,56' : '12.500' })
          : h('input', { type: 'number', step: 'any', value: c.v || '', 'aria-label': 'Valor' });
      } else if (ch && op === 'in') {
        const cur = new Set(String(c.v || '').split('|'));
        el = h('select', { multiple: true, size: Math.min(6, ch.length), 'aria-label': 'Valores (varios con Ctrl)' }, ch.map(([v, l]) => h('option', { value: v, selected: cur.has(v) }, l)));
        getV = () => [...el.selectedOptions].map((o) => o.value).join('|');
      } else if (ch) {
        el = h('select', { 'aria-label': 'Valor' }, h('option', { value: '' }, '—'), ch.map(([v, l]) => h('option', { value: v, selected: String(c.v) === v }, l)));
      } else {
        el = h('input', { type: 'text', value: c.v || '', 'aria-label': 'Valor', placeholder: f.type === 'lookup' ? 'Escribe para buscar…' : '' });
        if (f.type === 'lookup') { // lista grande: sugerencias mientras se escribe
          const dl = h('datalist', { id: 'cdl-' + Math.random().toString(36).slice(2) });
          el.setAttribute('list', dl.id);
          let tm;
          el.addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(async () => {
            if (el.value.trim().length < 2) return;
            try { dl.replaceChildren(...(await api(`/apps/${x.meta.app.key}/lookup/${f.key}?q=${encodeURIComponent(el.value.trim())}`)).map((v) => h('option', { value: v }))); } catch { /* nada */ }
          }, 250); });
          vBox.append(dl);
        }
      }
      if (!(el.tagName === 'SELECT' && el.multiple)) getV = () => String(el.value || '').trim();
      vBox.prepend(el);
    };
    tSel.addEventListener('change', () => { c = { t: tSel.value, op: '', v: '' }; drawOps(); });
    opSel.addEventListener('change', () => { c = { ...c, op: opSel.value }; drawV(); });
    const row = { get: () => ({ t: tSel.value, op: opSel.value, v: getV() }) };
    const el = h('div.row.cond-row', { style: { gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
      h('div', { style: { flex: '1 1 180px', minWidth: '150px' } }, tSel), h('div', { style: { flex: '0 1 170px' } }, opSel), vBox,
      h('button.btn.sm.ghost', { type: 'button', title: 'Quitar condición', 'aria-label': 'Quitar condición', onclick: () => { rows.splice(rows.indexOf(row), 1); el.remove(); } }, '✕'));
    for (const s of [tSel, opSel]) s.style.width = '100%';
    rows.push(row);
    box.append(el);
    drawOps();
  }
  for (const c of initial) if (targets.get(c.t)) addRow(c);
  const el = h('fieldset.cond-box', { style: { border: '1px solid var(--line, #ddd)', borderRadius: '8px', padding: '8px 10px' } },
    h('legend', { style: { padding: '0 4px' } }, title),
    box,
    h('div.row', { style: { gap: '8px', alignItems: 'center', marginTop: '6px' } },
      h('button.btn.sm', { type: 'button', onclick: () => addRow() }, '＋ Añadir condición'), h('span.muted.small', hint)));
  return {
    el,
    value: () => rows.map((r) => r.get()).filter((c) => c.t && c.op && (['empty', 'filled'].includes(c.op) || c.v !== '')),
  };
}
