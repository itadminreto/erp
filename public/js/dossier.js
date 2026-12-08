// Expediente de una persona (p. ej. la ficha del programa): cabecera con su situación, línea de tiempo y tabla de sus
// periodos (estancias), con «Nuevo ingreso» y «Dar de baja». Lo configura el subapartado con `episodes`:
// { start, end, how, place: [centro, casa], status, new_label, close_label, close_section, copy: [campos que se arrastran] }.
import { h, clear, fmtDate } from './core.js';

const filled = (v) => !(v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length));
const today = () => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
const dayNum = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 864e5 : null; };

/** «12 días», «5 meses», «2 años y 3 meses». */
export function span(from, to) {
  const a = dayNum(from); const b = dayNum(to || today());
  if (a === null || b === null || b < a) return '';
  const d = b - a;
  if (d < 31) return `${d} día${d === 1 ? '' : 's'}`;
  const months = Math.floor(d / 30.44);
  if (months < 12) return `${months} mes${months === 1 ? '' : 'es'}`;
  const y = Math.floor(months / 12); const m = months % 12;
  return `${y} año${y === 1 ? '' : 's'}${m ? ` y ${m} mes${m === 1 ? '' : 'es'}` : ''}`;
}

/**
 * Pinta el expediente en `box`.
 * ctx: { ficha, stays, ep, cfields (campos del subapartado), centerName(id), canNew, canEdit, onNew(prefill), onOpen(stay, opts), idLine }
 */
export function paintDossier(box, ctx) {
  const { ep, stays } = ctx;
  const cf = Object.fromEntries(ctx.cfields.map((f) => [f.key, f]));
  const rows = stays.slice().sort((a, b) => String(a.data[ep.start] || '').localeCompare(String(b.data[ep.start] || '')) || a.id - b.id);
  const open = rows.filter((r) => !filled(r.data[ep.end])).pop() || null;
  const last = rows[rows.length - 1] || null;
  const cur = open || last;
  const [centerKey, placeKey] = ep.place || [];
  const where = (r) => [centerKey && r.data[centerKey] ? ctx.centerName(r.data[centerKey]) : (r.center_name || ''), placeKey ? r.data[placeKey] : ''].filter(Boolean).join(' · ');
  const stF = ep.status && cf[ep.status];
  const colorOf = (f, v) => (f && f.options && f.options.colors && f.options.colors[v]) || '';
  const chip = (txt, color, cls = '') => h('span.chip.opt.dos-chip' + cls, { style: color ? { '--c': color } : {} }, txt);

  // situación
  let situ;
  if (open) { const v = (stF && open.data[stF.key]) || 'En curso'; situ = chip(v, colorOf(stF, v) || '#10b981'); }
  else if (last) situ = chip('De baja', '#94a3b8');
  else situ = chip('Sin ingresos', '#94a3b8');

  const fact = (label, value, sub) => h('div.dos-fact', h('span.dos-fact-l', label), h('b', value || '—'), sub ? h('small', sub) : null);
  const facts = h('div.dos-facts',
    fact('Situación', situ),
    fact(open ? 'Dónde está' : 'Último centro', cur ? where(cur) : ''),
    open ? fact('En el programa desde', fmtDate(open.data[ep.start]), open.data.hora_ingreso || '')
      : fact('Última baja', last ? fmtDate(last.data[ep.end]) : '', last && ep.how && last.data[ep.how] ? String(last.data[ep.how]) : ''),
    fact(open ? 'Lleva' : 'Fuera desde hace', open ? span(open.data[ep.start]) : last ? span(last.data[ep.end]) : ''),
    fact('Ingresos', String(rows.length), rows.length > 1 ? `el primero, ${fmtDate(rows[0].data[ep.start])}` : ''));

  // acciones
  const acts = [];
  if (open && ctx.canEdit) {
    acts.push(h('button.btn.warn-btn', { type: 'button', onclick: () => ctx.onOpen(open, { section: ep.close_section, closing: true }) }, `⏏ ${ep.close_label || 'Cerrar'}`));
    acts.push(h('button.btn', { type: 'button', onclick: () => ctx.onOpen(open, {}) }, 'Ver la estancia actual'));
  }
  if (!open && ctx.canNew) {
    const prefill = {};
    for (const k of ep.copy || []) if (last && filled(last.data[k])) prefill[k] = last.data[k];
    acts.push(h('button.btn.primary', { type: 'button', onclick: () => ctx.onNew(prefill) }, `＋ ${ep.new_label || 'Nuevo'}`));
  }

  // línea de tiempo (a escala real: años en el eje)
  let timeline = null;
  if (rows.length) {
    const t0 = new Date(rows[0].data[ep.start] || today()).getFullYear();
    const t1 = new Date().getFullYear() + 1;
    const a = Date.UTC(t0, 0, 1) / 864e5; const b = Date.UTC(t1, 0, 1) / 864e5;
    const pct = (d) => Math.max(0, Math.min(100, ((d - a) / (b - a)) * 100));
    const years = []; const step = t1 - t0 > 10 ? 2 : 1;
    for (let y = t0; y <= t1; y += step) years.push(y);
    timeline = h('div.dos-tl', { role: 'img', 'aria-label': `Línea de tiempo con ${rows.length} ingreso${rows.length === 1 ? '' : 's'}` },
      h('div.dos-track', rows.map((r) => {
        const s = dayNum(r.data[ep.start]); if (s === null) return null;
        const e = dayNum(r.data[ep.end]) ?? dayNum(today());
        const isOpen = r === open; const v = stF ? r.data[stF.key] : '';
        const left = pct(s); const width = Math.max(pct(e) - left, 0.8);
        return h('button.dos-seg', { type: 'button', class: isOpen ? (v === 'Voluntario' ? 'vol' : 'on') : '', style: { left: left + '%', width: width + '%' },
          title: `${fmtDate(r.data[ep.start])} → ${r.data[ep.end] ? fmtDate(r.data[ep.end]) : 'hoy'} · ${where(r)}`, onclick: () => ctx.onOpen(r, {}) },
        width > 9 ? h('span', where(r).split(' · ')[0]) : null);
      })),
      h('div.dos-axis', years.map((y) => h('span', { style: { left: pct(Date.UTC(y, 0, 1) / 864e5) + '%' } }, String(y)))));
  }

  // tabla de estancias (la más reciente arriba)
  const howF = ep.how && cf[ep.how];
  const table = rows.length ? h('div.table-wrap.dos-table', h('table.tbl',
    h('thead', h('tr', h('th', 'Ingreso'), h('th', 'Baja'), h('th', 'Centro · casa'), h('th', 'Cómo terminó'), h('th.dos-hide', 'Duración'), h('th', { 'aria-label': 'Abrir' }))),
    h('tbody', rows.slice().reverse().map((r) => {
      const isOpen = r === open; const v = stF ? r.data[stF.key] : '';
      return h('tr', { class: isOpen ? 'dos-open' : '', tabindex: 0, onclick: () => ctx.onOpen(r, {}), onkeydown: (e) => { if (e.key === 'Enter') ctx.onOpen(r, {}); } },
        h('td.nowrap', fmtDate(r.data[ep.start])),
        h('td.nowrap', r.data[ep.end] ? fmtDate(r.data[ep.end]) : '—'),
        h('td', where(r) || '—'),
        h('td', isOpen ? chip(v || 'En curso', colorOf(stF, v) || '#10b981') : (howF && r.data[howF.key]) || 'Sin indicar'),
        h('td.dos-hide.nowrap', span(r.data[ep.start], r.data[ep.end]) || '—'),
        h('td.dos-go', '›'));
    })))) : h('div.dos-empty', h('strong', 'Todavía no tiene ningún ingreso.'), h('span.muted', ` Pulsa «${ep.new_label || 'Nuevo'}» para abrir el primero.`));

  clear(box,
    h('div.dos-head', h('div', ctx.fullName ? h('h3.dos-name', ctx.fullName) : null, ctx.idLine ? h('div.dos-id', ctx.idLine) : null), acts.length ? h('div.dos-acts', acts) : null),
    facts, timeline, table);
}
