// Campos de fecha en formato español en cualquier navegador.
// El calendario del navegador sigue su idioma (en un Chrome en inglés sale mm/dd/yyyy). Aquí cada
// <input type="date"> o "datetime-local" se convierte, al entrar en la página, en un campo de texto que
// muestra dd/mm/aaaa, entiende «hoy», «ayer», «15/3»… (ver fecha.js) y abre un calendario propio
// (semana de lunes a domingo). Para el resto del código no cambia nada: .value sigue dando y recibiendo
// «AAAA-MM-DD» (o «AAAA-MM-DDTHH:MM») y se disparan los mismos eventos input y change.
// Un campo concreto puede quedarse con el del navegador con data-native.
import { parseFecha, fmtFecha, isoDia, MESES_LARGOS } from './fecha.js';

const VALUE = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
const DIAS = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
const DIAS_LARGOS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
let abierto = null; // calendario abierto { pop, close }

const fire = (el) => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };

function mejorar(el) {
  if (el.dataset.fecha || el.hasAttribute('data-native')) return;
  const conHora = el.type === 'datetime-local';
  // una fecha sin hora en un datetime-local el navegador la deja vacía: se recupera de data-ini
  const inicial = VALUE.get.call(el) || el.dataset.ini || '';
  el.dataset.fecha = conHora ? 'hora' : 'dia';
  el.type = 'text';
  el.classList.add('date-txt');
  el.setAttribute('inputmode', 'text');
  el.setAttribute('autocomplete', 'off');
  if (!el.placeholder) el.placeholder = conHora ? 'dd/mm/aaaa hh:mm (hora opcional)' : 'dd/mm/aaaa';
  if (!el.title) el.title = conHora ? 'Escribe la fecha y, si quieres, la hora (15/3, 15/3 10:30, hoy, ahora…) o elígela en el calendario'
    : 'Escribe la fecha (15/3/2026, 15/3, hoy, ayer, +7…) o elígela en el calendario. ↑ ↓ cambian el día.';

  let iso = ''; // último valor válido
  let malo = false;
  const pinta = () => { VALUE.set.call(el, fmtFecha(iso)); marca(false); };
  const marca = (b) => { malo = b; el.classList.toggle('invalid', b); if (b) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid'); };
  const leer = () => parseFecha(VALUE.get.call(el), { conHora, horaPrevia: iso.slice(11, 16) });
  const fuera = (v) => (el.min && v && v < el.min) || (el.max && v && v > el.max);
  Object.defineProperty(el, 'value', {
    configurable: true,
    // lo que no se entiende se devuelve tal cual: el servidor avisa en vez de perderlo sin decir nada
    get() { const r = leer(); return r ? r.iso : VALUE.get.call(this).trim(); },
    set(x) { const r = parseFecha(x, { conHora }); iso = r ? r.iso : ''; pinta(); },
  });
  el.value = inicial;

  const confirmar = () => {
    const r = leer();
    if (!r || fuera(r.iso)) { if (VALUE.get.call(el).trim()) marca(true); return false; }
    const cambia = r.iso !== iso;
    iso = r.iso; pinta();
    return cambia;
  };
  el.addEventListener('input', () => { if (malo) marca(false); });
  el.addEventListener('blur', () => { if (!(abierto && abierto.el === el)) confirmar(); });
  el.addEventListener('change', (e) => { if (!e.isTrusted) return; const r = leer(); if (r && !fuera(r.iso)) { iso = r.iso; pinta(); } else marca(true); });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { if (confirmar()) fire(el); }
    else if ((e.key === 'ArrowDown' && e.altKey) || e.key === 'F4') { e.preventDefault(); abrir(); }
    else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey && !el.readOnly) { // ↑ ↓ un día más o menos
      e.preventDefault();
      const r = leer(); const base = r && r.iso ? r.iso : isoDia(new Date());
      const d = new Date(+base.slice(0, 4), +base.slice(5, 7) - 1, +base.slice(8, 10));
      if (r && r.iso) d.setDate(d.getDate() + (e.key === 'ArrowUp' ? 1 : -1));
      const nuevo = isoDia(d) + (conHora && base.slice(11, 16) ? 'T' + base.slice(11, 16) : '');
      if (fuera(nuevo)) return;
      iso = nuevo; pinta(); fire(el);
    }
  });

  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'date-btn'; btn.tabIndex = -1;
  btn.title = 'Abrir el calendario (Alt+↓)'; btn.setAttribute('aria-label', 'Abrir el calendario');
  btn.textContent = '📅';
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => (abierto && abierto.el === el ? cerrar() : abrir()));
  const sync = () => { btn.disabled = el.disabled || el.readOnly; btn.hidden = el.hidden; };
  new MutationObserver(sync).observe(el, { attributes: true, attributeFilter: ['disabled', 'readonly', 'hidden'] });
  sync();
  const wrap = document.createElement('span');
  wrap.className = 'date-in' + (conHora ? ' con-hora' : '');
  el.replaceWith(wrap); wrap.append(el, btn);

  function abrir() {
    if (el.disabled || el.readOnly) return;
    cerrar();
    const r = leer();
    const sel = r && r.iso ? r.iso.slice(0, 10) : '';
    const hoy = isoDia(new Date());
    let ver = new Date(+(sel || hoy).slice(0, 4), +(sel || hoy).slice(5, 7) - 1, 1);
    let foco = sel || (hoy.slice(0, 7) === (sel || hoy).slice(0, 7) ? hoy : isoDia(ver));
    const pop = document.createElement('div');
    pop.className = 'date-pop'; pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', 'Elegir fecha');
    const mesSel = document.createElement('select'); mesSel.setAttribute('aria-label', 'Mes');
    MESES_LARGOS.forEach((n, i) => mesSel.add(new Option(n, i)));
    const y0 = new Date().getFullYear();
    const ymin = el.min ? +el.min.slice(0, 4) : Math.min(1900, ver.getFullYear());
    const ymax = el.max ? +el.max.slice(0, 4) : Math.max(y0 + 15, ver.getFullYear());
    const anioSel = document.createElement('select'); anioSel.setAttribute('aria-label', 'Año');
    for (let y = ymax; y >= ymin; y--) anioSel.add(new Option(y, y));
    const nav = (txt, lbl, n) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ghost icon sm'; b.textContent = txt; b.setAttribute('aria-label', lbl); b.onclick = () => mover(n); return b; };
    const head = document.createElement('div'); head.className = 'date-head';
    head.append(nav('‹', 'Mes anterior', -1), mesSel, anioSel, nav('›', 'Mes siguiente', 1));
    const grid = document.createElement('div'); grid.className = 'date-grid'; grid.setAttribute('role', 'grid');
    const foot = document.createElement('div'); foot.className = 'date-foot';
    const accion = (txt, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn sm'; b.textContent = txt; b.onclick = fn; return b; };
    foot.append(accion('Hoy', () => elegir(hoy)), el.required ? '' : accion('Borrar', () => { iso = ''; pinta(); fire(el); cerrar(); el.focus(); }));
    pop.append(head, grid, foot);
    mesSel.onchange = () => { ver = new Date(ver.getFullYear(), +mesSel.value, 1); foco = isoDia(ver); pintaMes(); };
    anioSel.onchange = () => { ver = new Date(+anioSel.value, ver.getMonth(), 1); foco = isoDia(ver); pintaMes(); };
    function mover(n) { ver = new Date(ver.getFullYear(), ver.getMonth() + n, 1); foco = isoDia(ver); pintaMes(); }
    function elegir(dia) {
      if (fuera(dia + (conHora ? 'T23:59' : '')) && fuera(dia)) return;
      // con hora: se respeta la que tuviera; si no tenía, queda solo la fecha (la hora es opcional) y se puede escribir detrás
      iso = conHora && iso.slice(11, 16) ? `${dia}T${iso.slice(11, 16)}` : dia;
      pinta(); fire(el); cerrar(); el.focus();
      if (conHora) { const n = VALUE.get.call(el).length; if (iso.length > 10) el.setSelectionRange(n - 5, n); else el.setSelectionRange(n, n); } // la hora, marcada para cambiarla
    }
    function pintaMes(enfocar) {
      if (![...anioSel.options].some((o) => +o.value === ver.getFullYear())) anioSel.add(new Option(ver.getFullYear(), ver.getFullYear()));
      mesSel.value = ver.getMonth(); anioSel.value = ver.getFullYear();
      grid.replaceChildren(...DIAS.map((d, i) => { const s = document.createElement('span'); s.className = 'date-dow'; s.textContent = d; s.title = DIAS_LARGOS[i]; return s; }));
      const ini = new Date(ver); ini.setDate(1 - ((ver.getDay() + 6) % 7)); // lunes de la primera semana
      for (let i = 0; i < 42; i++) {
        const d = new Date(ini); d.setDate(ini.getDate() + i);
        const k = isoDia(d);
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = d.getDate(); b.dataset.dia = k; b.tabIndex = k === foco ? 0 : -1;
        b.setAttribute('aria-label', `${DIAS_LARGOS[(d.getDay() + 6) % 7]} ${d.getDate()} de ${MESES_LARGOS[d.getMonth()]} de ${d.getFullYear()}`);
        if (d.getMonth() !== ver.getMonth()) b.classList.add('otro');
        if (k === hoy) { b.classList.add('hoy'); b.setAttribute('aria-current', 'date'); }
        if (k === sel) { b.classList.add('sel'); b.setAttribute('aria-selected', 'true'); }
        if (fuera(k) && fuera(k + 'T23:59')) b.disabled = true;
        b.onclick = () => elegir(k);
        grid.append(b);
      }
      if (enfocar) { const f = grid.querySelector(`[data-dia="${foco}"]`); if (f) f.focus(); }
    }
    grid.addEventListener('keydown', (e) => {
      const salto = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (salto === undefined && !['PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const d = new Date(+foco.slice(0, 4), +foco.slice(5, 7) - 1, +foco.slice(8, 10));
      if (salto !== undefined) d.setDate(d.getDate() + salto);
      else if (e.key === 'Home') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      else if (e.key === 'End') d.setDate(d.getDate() + (6 - ((d.getDay() + 6) % 7)));
      else d.setMonth(d.getMonth() + (e.key === 'PageUp' ? -1 : 1) * (e.shiftKey ? 12 : 1));
      foco = isoDia(d);
      if (d.getMonth() !== ver.getMonth() || d.getFullYear() !== ver.getFullYear()) ver = new Date(d.getFullYear(), d.getMonth(), 1);
      pintaMes(true);
    });
    pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); cerrar(); el.focus(); } else if (e.key === 'Tab') { /* el foco puede salir: se cierra */ } });
    pop.addEventListener('focusout', (e) => { if (!pop.contains(e.relatedTarget) && e.relatedTarget !== el) setTimeout(() => { if (abierto && abierto.pop === pop && !pop.contains(document.activeElement)) cerrar(); }, 0); });
    pintaMes();
    // dentro de la ventana abierta (si la hay), para que el foco no se escape de ella
    (el.closest('.modal-bg') || document.body).append(pop);
    const rect = wrap.getBoundingClientRect(); const w = pop.offsetWidth; const hgt = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(rect.left, innerWidth - w - 8)) + 'px';
    pop.style.top = (rect.bottom + hgt + 8 > innerHeight && rect.top - hgt - 4 > 0 ? rect.top - hgt - 4 : rect.bottom + 4) + 'px';
    const fuera_ = (e) => { if (!pop.contains(e.target) && !wrap.contains(e.target)) cerrar(); };
    const mover_ = (e) => { if (!pop.contains(e.target)) cerrar(); };
    document.addEventListener('mousedown', fuera_, true);
    window.addEventListener('scroll', mover_, true);
    abierto = { el, pop, close: () => { document.removeEventListener('mousedown', fuera_, true); window.removeEventListener('scroll', mover_, true); pop.remove(); } };
    const f = grid.querySelector(`[data-dia="${foco}"]`); if (f) f.focus();
  }
}

function cerrar() { if (abierto) { const a = abierto; abierto = null; a.close(); } }

const SEL = 'input[type=date]:not([data-native]), input[type=datetime-local]:not([data-native])';
/** Convierte los campos de fecha que haya y los que vayan apareciendo. */
export function startDates() {
  const scan = (root) => {
    if (root.nodeType !== 1) return;
    if (root.matches(SEL)) mejorar(root);
    root.querySelectorAll(SEL).forEach(mejorar);
  };
  scan(document.body);
  new MutationObserver((muts) => { for (const m of muts) m.addedNodes.forEach(scan); }).observe(document.body, { childList: true, subtree: true });
}
