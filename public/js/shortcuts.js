// Atajos de teclado y su ayuda («?»). Ctrl+K y «/» (buscar) están en search.js; Esc cierra ventanas (core.js).
import { h, modal, state } from './core.js';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const CTRL = MAC ? '⌘' : 'Ctrl';

const typing = (t) => !!t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
const visible = (el) => !!el && el.offsetParent !== null && !el.disabled;
const topModal = () => [...document.querySelectorAll('.modal-bg')].pop() || null;

const AYUDA = [
  ['En cualquier sitio', [
    [[CTRL, 'K'], 'Buscar en todo el ERP'],
    [['/'], 'Buscar en todo el ERP (fuera de un campo de texto)'],
    [['?'], 'Ver esta ayuda'],
  ]],
  ['En un listado', [
    [['N'], 'Nuevo registro'],
    [['F'], 'Escribir en el buscador del listado'],
  ]],
  ['En una ficha abierta', [
    [[CTRL, 'S'], 'Guardar (o Crear, si es nueva)'],
    [['Esc'], 'Cerrar sin guardar (lo escrito en un alta queda como borrador)'],
  ]],
  ['En un campo de fecha', [
    [['↑'], 'Un día más'], [['↓'], 'Un día menos'],
    [['Alt', '↓'], 'Abrir el calendario (las flechas mueven el día; Intro lo elige)'],
    [null, 'Se puede escribir «hoy», «ayer», «mañana», «15/3», «15/3/26» o «+7» (dentro de 7 días)'],
  ]],
];

export function showShortcuts() {
  if (document.querySelector('.kbd-help')) return;
  modal({
    title: '⌨ Atajos de teclado', size: 'sm',
    content: h('div.kbd-help', AYUDA.map(([titulo, filas]) => h('section',
      h('h3', titulo),
      h('dl', filas.flatMap(([teclas, que]) => [
        h('dt', teclas ? teclas.map((t, i) => [i ? h('span.kbd-plus', '+') : null, h('kbd', t)]) : h('span.muted.small', 'Escribir')),
        h('dd', que)]))))),
  });
}

/** Instala los atajos (una sola vez). */
export function installShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (!state.me || e.defaultPrevented) return;
    const mod = e.ctrlKey || e.metaKey;
    // Ctrl+S: guardar la ficha abierta (si es la ventana de encima)
    if (mod && !e.altKey && !e.shiftKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault(); // nunca «Guardar página como…» del navegador
      const bg = topModal();
      const box = bg && bg.querySelector(':scope > .modal.rec-modal');
      const btn = box && box.querySelector(':scope > .modal-foot .btn.primary');
      if (visible(btn)) {
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); // que se confirme lo que se está escribiendo
        btn.click();
      }
      return;
    }
    if (mod || e.altKey || typing(e.target)) return;
    if (e.key === '?') { e.preventDefault(); showShortcuts(); return; }
    if (topModal() || document.querySelector('.date-pop')) return; // con una ventana abierta, el resto no
    const key = e.key.length === 1 ? e.key.toLowerCase() : '';
    if (!key) return;
    const target = [...document.querySelectorAll(`main [data-kbd="${CSS.escape(key)}"]`)].find(visible);
    if (!target) return;
    e.preventDefault();
    if (target.tagName === 'INPUT') { target.focus(); target.select(); } else target.click();
  });
}
