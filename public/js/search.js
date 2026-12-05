// Búsqueda global (Ctrl+K o «/»): busca a la vez en todas las aplicaciones y empresas a las que tienes acceso.
import { api, h, clear, modal, debounce, fmtDateTime, state } from './core.js';

let open = false;
export function openSearch(initial = '') {
  if (open) return;
  open = true;
  const inp = h('input.gs-input', { type: 'search', placeholder: 'Nº, matrícula, teléfono, cliente, dirección…', 'aria-label': 'Buscar en todas las aplicaciones', autocomplete: 'off', value: initial,
    role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'gs-list', 'aria-autocomplete': 'list' });
  const list = h('div.gs-list', { id: 'gs-list', role: 'listbox', 'aria-label': 'Resultados' });
  const status = h('div.muted.small.gs-status', { role: 'status' });
  let items = [], sel = -1, seq = 0;
  const m = modal({ title: '🔍 Buscar en todo', size: 'lg', content: h('div.stack', { style: { gap: '8px' } }, inp, status, list), onClose: () => { open = false; } });
  m.el.classList.add('gs-modal');

  const go = (it) => { m.close(); location.hash = `#/app/${it.app}/${it.id}`; };
  const mark = (i) => {
    items.forEach((x, j) => { x.el.classList.toggle('on', j === i); x.el.setAttribute('aria-selected', String(j === i)); });
    sel = i;
    if (items[i]) { items[i].el.scrollIntoView({ block: 'nearest' }); inp.setAttribute('aria-activedescendant', items[i].el.id); }
  };
  const run = debounce(async () => {
    const q = inp.value.trim();
    const my = ++seq;
    if (q.length < 2) { clear(list); items = []; status.textContent = 'Escribe al menos 2 letras o números.'; return; }
    status.textContent = 'Buscando…';
    let d;
    try { d = await api(`/apps/_search?q=${encodeURIComponent(q)}`); } catch (e) { status.textContent = e.message; return; }
    if (my !== seq) return;
    items = [];
    const groups = d.results.map((g) => h('div.gs-group', { role: 'group', 'aria-label': `${g.app.name}${d.multi ? ` · ${g.company.name}` : ''}` },
      h('div.gs-head', h('span', { 'aria-hidden': 'true' }, g.app.icon || '📁'), h('strong', g.app.name), d.multi ? h('span.chip', { class: g.company.id === state.companyId ? '' : 'co-other' }, g.company.name) : null,
        g.more ? h('a.small', { href: `#/app/${g.app.key}`, onclick: () => { try { const k = `view:${g.app.key}`; const v = JSON.parse(sessionStorage.getItem(k) || '{}'); sessionStorage.setItem(k, JSON.stringify({ ...v, q, state: '', allCo: d.multi && g.company.id !== state.companyId ? true : v.allCo })); } catch { /* nada */ } m.close(); } }, 'Ver todos →') : null),
      g.rows.map((r) => {
        const it = { app: g.app.key, id: r.id };
        it.el = h('div.gs-item', { id: `gs-${g.app.key}-${r.id}`, role: 'option', tabindex: '-1', onclick: () => go(it), onmousemove: () => mark(items.indexOf(it)) },
          h('span.num-badge', `Nº ${r.number}`),
          h('span.gs-main', h('strong', r.title || '(sin título)'), r.detail ? h('span.muted.small', r.detail) : null),
          h('span.gs-side', r.status ? h('span.chip', r.status) : null, r.center ? h('span.muted.small', r.center) : null));
        items.push(it);
        return it.el;
      })));
    clear(list, groups.length ? groups : h('div.empty.small', `Nada encontrado para «${q}».`));
    const n = items.length;
    status.textContent = n ? `${n} resultado${n === 1 ? '' : 's'} · ↑↓ para moverte, Intro para abrir` : '';
    mark(n ? 0 : -1);
  }, 220);
  inp.addEventListener('input', run);
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (items.length) mark((sel + 1) % items.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (items.length) mark((sel - 1 + items.length) % items.length); }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[sel]) go(items[sel]); }
  });
  setTimeout(() => { inp.focus(); if (initial) run(); }, 30);
}

/** Atajos: Ctrl+K (o Cmd+K) y «/» fuera de un campo de texto. */
export function installSearchShortcut() {
  document.addEventListener('keydown', (e) => {
    if (!state.me) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '') || (e.target && e.target.isContentEditable);
    if ((e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey)) { e.preventDefault(); openSearch(); }
    else if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && !document.querySelector('.modal-bg')) { e.preventDefault(); openSearch(); }
  });
}
