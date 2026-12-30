// TPV: pantalla de venta pensada como una caja registradora (teclado numérico grande, teclas de sección y una descripción
// opcional), con los artículos dados de alta en otra pestaña y el lector de códigos de barras; cobro (efectivo con
// cambio, tarjeta, Bizum o mixto), ticket de 80 mm, devoluciones por línea, cierre de caja y exportación a Excel.
// El servidor (server/tpv.js) recalcula y guarda todo; aquí solo se enseña.
import { api as coreApi, h, clear, toast, toastErr, modal, confirmDlg, state } from './core.js';
import C from './tpv-calc.js';
import T from './tpv-ticket.js';

const { money, qtyText, r2 } = C;
// Empresa con la que se vende en el TPV: la activa o, al cambiar a la caja emparejada de otra empresa (el mismo puesto),
// esa otra (TCO). Mientras el TPV está en pantalla, todas sus peticiones van con ella.
let TCO = null; let TROOT = null; let GEN = 0;
const api = (path, o = {}) => coreApi(path, TCO && TROOT && TROOT.isConnected ? { company: TCO, ...o } : o);
async function download(path, fallbackName) {
  const res = await api(path, { raw: true });
  const blob = await res.blob();
  const name = ((res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/) || [])[1] || fallbackName;
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = { get: (k, d = null) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } } };
const PALETTE = ['#6366f1', '#0ea5e9', '#f59e0b', '#ec4899', '#10b981', '#8b5cf6', '#ef4444', '#14b8a6', '#f97316', '#64748b'];
const METHOD_ICON = { efectivo: '💶', tarjeta: '💳', bizum: '📱', otro: '🧾' };
const today = () => new Date().toLocaleDateString('sv-SE');
const hm = (utc) => new Date(String(utc).replace(' ', 'T') + 'Z').toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const dt = (utc) => new Date(String(utc).replace(' ', 'T') + 'Z').toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' });
const initials = (s) => String(s).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const amountInput = (attrs = {}) => h('input.tpv-amount', { type: 'text', inputmode: 'decimal', autocomplete: 'off', ...attrs });
const num = (el) => C.parseAmount(el.value);
/**
 * Importe tecleado en la registradora: en euros enteros (12 → 12,00 €). Para poner céntimos se empieza por 0
 * (050 → 0,50 €; 01250 → 12,50 €) o se usa la coma (12,5 → 12,50 €).
 */
export function typedAmount(raw) {
  if (!raw) return 0;
  if (raw.includes(',')) { const [e, d = ''] = raw.split(','); return Number(e || '0') + Number((d + '00').slice(0, 2)) / 100; }
  return raw[0] === '0' ? Number(raw) / 100 : Number(raw);
}
/** Añade una tecla a lo tecleado (cifra, «00», coma, borrar, C). `max`: cifras de la parte entera. */
export function typeKey(raw, k, max = 20) {
  if (k === 'back') return raw.slice(0, -1);
  if (k === 'C') return '';
  if (k === ',') return raw.includes(',') || (raw[0] === '0' && raw.length > 1) ? raw : (raw || '0') + ',';
  if (k === '00' || /^\d$/.test(k)) {
    if (raw.includes(',')) { const d = raw.split(',')[1]; return d.length >= 2 ? raw : raw + k.slice(0, 2 - d.length); }
    if (raw.length >= max) return raw;
    if (k === '00' && !raw) return '0';
    return raw + k;
  }
  return raw;
}

// ------------------------------------------------------------------------------------------------ ticket impreso (80 mm)
let TPL = null; let TWIDTH = 48; // diseño del ticket de la empresa (null = el de serie) y letras por renglón del terminal
/** Ticket con el diseño de la empresa (el mismo que sale por la impresora de tickets). */
export function ticketHtml(t, { template = TPL, width = TWIDTH, copy = false } = {}) {
  return T.html(T.layout(template || T.DEFAULT_TEMPLATE, t, { width, copy }), { width });
}
const TICKET_CSS = `
  .tk { width: 72mm; font: 12px/1.35 ui-monospace, 'DejaVu Sans Mono', Menlo, Consolas, monospace; color: #000; }
  .tk .c { text-align: center; } .tk .b { font-weight: 700; } .tk .big { font-size: 14px; } .tk .small { font-size: 10px; margin-top: 4px; }
  .tk .hr { border-top: 1px dashed #000; margin: 5px 0; }
  .tk .row { display: flex; justify-content: space-between; gap: 6px; }
  .tk table { width: 100%; border-collapse: collapse; } .tk td { padding: 0; vertical-align: top; }
  .tk .r { text-align: right; white-space: nowrap; } .tk tr.sub td { padding-bottom: 3px; color: #222; }
  .tk .tx { margin-top: 4px; font-size: 11px; } .tk .tx .h td { border-bottom: 1px solid #000; }
  ${T.CSS}`;
function printHtml(inner, title) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  document.body.append(frame);
  const d = frame.contentDocument;
  d.open();
  d.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    @page { size: 80mm auto; margin: 3mm 4mm; } html, body { margin: 0; background: #fff; } ${TICKET_CSS}</style></head><body>${inner}</body></html>`);
  d.close();
  setTimeout(() => { frame.contentWindow.focus(); frame.contentWindow.print(); setTimeout(() => frame.remove(), 60e3); }, 80);
}
export const printTicket = (t) => printHtml(ticketHtml(t), `Ticket ${t.code}`);
/** Ver un ticket fuera de la pantalla del TPV (desde el panel de inicio): con el diseño de la empresa y el ancho de su caja. */
export async function showTicket(id) {
  let t; try { t = await api('/tpv/tickets/' + id); } catch (e) { return toastErr(e); }
  let width = 48;
  try {
    const c = await api('/tpv/config'); TPL = c.ticket_template;
    const term = c.terminals.find((x) => x.id === t.terminal_id); width = (term && term.printer && term.printer.width) || 48;
  } catch { /* con el diseño de serie */ }
  const paper = h('div.tpv-paper'); paper.innerHTML = `<style>${TICKET_CSS}</style>${ticketHtml(t, { width })}`;
  const m = modal({ title: `Ticket ${t.code}`, size: 'sm', content: paper,
    footer: [h('button.btn', { onclick: () => printHtml(ticketHtml(t, { width }), `Ticket ${t.code}`) }, '🖨 Imprimir'), h('div.spacer'),
      h('button.btn', { onclick: () => { m.close(); location.hash = '#/app/tpv'; } }, 'Abrir el TPV')] });
}

// impresora ESC/POS por USB/serie desde el navegador (Web Serial: Chrome o Edge, con https)
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const serialOk = () => 'serial' in navigator && window.isSecureContext;
async function serialSend(r) {
  if (!('serial' in navigator)) throw new Error('Este navegador no puede usar la impresora USB/serie: hace falta Chrome o Edge.');
  if (!window.isSecureContext) throw new Error('Para usar la impresora USB/serie hay que entrar al ERP por https.');
  const ports = await navigator.serial.getPorts();
  if (!ports.length) throw new Error('Falta elegir el puerto de la impresora: ⚙ › Cambiar el terminal › «Elegir el puerto».');
  const port = ports[0];
  if (!port.writable) await port.open({ baudRate: r.baud || 9600 });
  const w = port.writable.getWriter();
  try { await w.write(fromB64(r.bytes)); } finally { w.releaseLock(); }
}
/** Orden a la impresora o al cajón: la de red la manda el servidor; la USB/serie, este navegador. */
async function hw(path, body = {}, company) {
  const r = await api(path, { method: 'POST', body, busy: false, ...(company ? { company } : {}) });
  if (r && r.sent === 'serial') await serialSend(r);
  return r;
}

function closingHtml(s, term, company) {
  const m = s.summary;
  const rows = (pairs) => pairs.map(([a, b]) => `<div class="row"><span>${a}</span><span>${b}</span></div>`).join('');
  return `<div class="tk"><div class="c b big">${esc(company.name || '')}</div><div class="c b">CIERRE DE CAJA</div><div class="hr"></div>
    ${rows([['Terminal', esc(term.name)], ['Apertura', `${esc(dt(s.opened_at))}`], ['Cierre', esc(dt(s.closed_at))], ['Cerrada por', esc(s.closed_by_name || '')]])}
    <div class="hr"></div>${rows([['Ventas', `${m.sales} · ${money(m.sales_total)}`], ['Devoluciones', `${m.returns} · ${money(m.returns_total)}`], ['<b>Total</b>', `<b>${money(m.total)}</b>`]])}
    <div class="hr"></div>${rows(Object.entries(m.methods).filter(([, v]) => v).map(([k, v]) => [esc(C.METHODS[k]), money(v)]))}
    <div class="hr"></div>${rows([['Fondo inicial', money(m.opening_cash)], ['Efectivo esperado', money(m.expected_cash)], ['Efectivo contado', money(m.counted_cash)], ['<b>Descuadre</b>', `<b>${money(m.difference)}</b>`]])}
    ${s.notes ? `<div class="hr"></div><div>${esc(s.notes)}</div>` : ''}</div>`;
}

// ------------------------------------------------------------------------------------------------ pantalla
/** Logo de la empresa (o sus iniciales sobre su color, si no tiene). */
const coBadge = (id, name, hasLogo, color, cls = '') => (hasLogo
  ? h('img.tpv-co-logo', { class: cls, src: `/api/companies/${id}/logo`, alt: '', 'aria-hidden': 'true' })
  : h('span.tpv-co-ini', { class: cls, style: { background: color }, 'aria-hidden': 'true' }, initials(name || '?')));

export async function renderTpv(root, { company = null, flash = false } = {}) {
  TROOT = root; TCO = company && Number(company) !== Number(state.companyId) ? Number(company) : null;
  const gen = ++GEN; // al volver a pintar el TPV, lo de la pantalla anterior (teclado) deja de valer
  let cfg;
  try { cfg = await api('/tpv/config'); } catch (e) { clear(root, h('div.empty', e.message)); return; }
  TPL = cfg.ticket_template;
  const coKey = TCO || state.companyId || 0;
  const dons = cfg.donations !== false; // la empresa vende donaciones (donado/comprado)
  const S = { term: null, session: null, articles: [], family: '', q: '', cart: [], sel: -1, last: null, mode: ls.get('tpvMode', 'caja') };
  const sections = () => (cfg.sections && cfg.sections.length ? cfg.sections : [{ name: 'Otros', color: '#64748b' }]);
  const vatCfg = () => (cfg.vat && cfg.vat.rates && cfg.vat.rates.length ? cfg.vat : { rates: [21, 10], default: 21 });
  const famColor = (name) => {
    const f = cfg.families.find((x) => x.name === name);
    if (f && f.color) return f.color;
    const i = cfg.families.findIndex((x) => x.name === name);
    return PALETTE[(i >= 0 ? i : [...String(name)].reduce((a, ch) => a + ch.charCodeAt(0), 0)) % PALETTE.length];
  };
  const cartKey = () => `tpvCart:${coKey}:${S.term && S.term.id}`;
  const saveCart = () => ls.set(cartKey(), S.cart);

  // las cajas en las que está asignado (quien configura recibe además las demás, solo para configurarlas)
  const mineList = cfg.terminals.filter((t) => t.active && t.mine && (t.can.sell || t.can.view));
  const usable = mineList.filter((t) => t.can.sell).length ? mineList.filter((t) => t.can.sell) : mineList;
  if (!usable.length) return paintNoTerminal();

  async function loadTerminal() {
    TWIDTH = (S.term && S.term.printer && S.term.printer.width) || 48;
    ls.set(`tpvTerminal:${coKey}`, S.term.id);
    S.cart = ls.get(cartKey(), []) || []; S.sel = -1;
    const [session, articles] = await Promise.all([
      api(`/tpv/terminals/${S.term.id}/session`).catch(() => null),
      S.term.can.sell ? api(`/tpv/articles?terminal=${S.term.id}`).catch(() => []) : [],
    ]);
    S.session = session; S.articles = articles;
    paint();
  }

  function paintNoTerminal() {
    clear(root, h('div.card.rl-card.app-headcard', h('div.page-head', h('div.title', h('div.app-ico', { 'aria-hidden': 'true', style: { background: 'var(--primary-2)', color: 'var(--primary)' } }, '🛒'), h('div', h('h1', 'TPV'), h('div.muted.small', 'Punto de venta: cobrar, devolver y cerrar la caja'))))),
      cfg.terminals_total ? h('div.card.empty.tpv-empty', h('p', h('strong', 'No tienes ninguna caja asignada.')),
        cfg.can.config ? [h('p.muted', 'Para vender en una caja, ponte en ella en «Quién vende en cada caja».'),
          h('div.row', { style: { justifyContent: 'center', gap: '8px' } }, h('button.btn.primary', { onclick: () => usersMatrix(() => renderTpv(root)) }, '👥 Quién vende en cada caja'), h('button.btn', { onclick: () => settingsDlg() }, '⚙ Configurar'))]
          : h('p.muted', 'Pide a quien lleva el TPV que te ponga en la caja en la que trabajas (⚙ › 👥 Quién vende en cada caja).')) :
      h('div.card.empty.tpv-empty', h('p', 'Todavía no hay ningún terminal (punto de venta) en esta empresa.'),
        cfg.can.config ? h('button.btn.primary', { onclick: () => terminalDlg(null, () => renderTpv(root)) }, '＋ Crear el primer terminal')
          : h('p.muted', 'Pide a quien administra el TPV que cree uno.')));
  }


  // ---------- estructura
  const searchInp = h('input.tpv-search', { type: 'search', placeholder: 'Buscar artículo o pasar el código de barras…', 'aria-label': 'Buscar artículo o código de barras', autocomplete: 'off',
    oninput: () => { S.q = searchInp.value; paintGrid(); },
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); scan(); } } });
  const famBar = h('div.tpv-fams', { role: 'toolbar', 'aria-label': 'Familias' });
  const grid = h('div.tpv-grid');
  const linesBox = h('div.tpv-lines', { role: 'list', 'aria-label': 'Líneas del ticket' });
  const totBox = h('div.tpv-totals');
  const cashBtn = h('button.btn.tpv-paybtn.tpv-pay-cash', { onclick: () => charge('efectivo') }, h('span.tpv-paybtn-ico', { 'aria-hidden': 'true' }, '💶'), h('span', 'Efectivo'));
  const cardBtn = h('button.btn.tpv-paybtn.tpv-pay-card', { onclick: () => payCard() }, h('span.tpv-paybtn-ico', { 'aria-hidden': 'true' }, '💳'), h('span', 'Tarjeta'));
  const otherBtn = h('button.btn.ghost.sm', { onclick: () => charge('otro') }, 'Bizum, otra forma o pago mixto…');
  const clearBtn = h('button.btn.ghost.sm.tpv-clear', { title: 'Vaciar el ticket', onclick: async () => { if (S.cart.length && await confirmDlg('¿Borrar todo el ticket?', { ok: 'Borrar todo', danger: true })) { S.cart = []; S.sel = -1; saveCart(); paintTicket(); } } }, '🗑 Borrar todo');
  const lastBtn = h('button.btn.ghost.sm', { hidden: true, onclick: () => S.last && reprint(S.last) }, '🖨 Reimprimir el último');
  const pr = () => (S.term && S.term.printer) || { mode: 'browser' };
  const direct = () => pr().mode !== 'browser';
  /** Después de cobrar o devolver: ticket (si se pide) y cajón (según el terminal). */
  function afterTicket(t, print) {
    const p = pr();
    if (p.mode === 'browser') { if (print) printTicket(t); return; }
    const cash = (t.payments || []).some((x) => x.method === 'efectivo');
    const drawer = p.drawer === 'always' || (p.drawer === 'cash' && cash);
    if (!print && !drawer) return;
    hw(`/tpv/tickets/${t.id}/print`, { terminal_id: S.term.id, print, drawer }).catch((e) => toast(e.message, 'error'));
  }
  function reprint(t, copy = false) {
    if (!direct()) return printTicket(t);
    hw(`/tpv/tickets/${t.id}/print`, { terminal_id: S.term.id, print: true, copy }).then(() => toast('Ticket enviado a la impresora', 'ok')).catch((e) => toast(e.message, 'error'));
  }
  function openDrawer() {
    hw(`/tpv/terminals/${S.term.id}/drawer`).then(() => toast('Cajón abierto', 'ok')).catch((e) => toast(e.message, 'error'));
  }

  // registradora: importe en euros (25 → 25,00 €; con 0 delante o coma, céntimos), × para la cantidad, tecla de sección para apuntarlo
  const R = { raw: '', qty: 1, vat: vatCfg().default };
  const regDesc = h('input.tpv-regdesc', { id: 'tpv-desc', maxlength: 200, autocomplete: 'off', placeholder: 'Qué es (opcional): pantalón, libro, lámpara…', 'aria-label': 'Descripción (opcional)',
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); enter(); } } });
  // valor de la donación (opcional): lo que vale en la contabilidad si se vende por otro precio (regateo)
  const regVal = amountInput({ id: 'tpv-regval', class: 'tpv-regval', placeholder: 'Valor donación', 'aria-label': 'Valor de la donación (opcional)', title: 'Lo que vale en la contabilidad si se vende por otro precio (regateo). Vacío: lo cobrado.',
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); enter(); } } });
  const regDisp = h('div.tpv-display', { 'aria-live': 'polite' });
  const sectBox = h('div.tpv-sections', { role: 'group', 'aria-label': 'Secciones' });
  const vatBox = h('div.tpv-vatrow', { role: 'group', 'aria-label': 'IVA' });
  function paintVat() {
    const vc = vatCfg();
    vatBox.hidden = vc.rates.length < 2;
    clear(vatBox, h('span.tpv-vat-lbl', 'IVA'), vc.rates.map((r) => h('button.tpv-vat', { type: 'button', class: R.vat === r ? 'on' : '', 'aria-pressed': R.vat === r ? 'true' : 'false',
      onclick: () => { R.vat = r; paintVat(); } }, `${qtyText(r)} %`)),
    R.vat !== vc.default ? h('span.tpv-vat-warn', `Esta línea va al ${qtyText(R.vat)} %`) : null);
  }
  const isCode = () => /^\d{8,}$/.test(R.raw); // código de barras (8 cifras o más)
  const regAmount = () => (isCode() ? NaN : typedAmount(R.raw));
  function paintDisp() {
    clear(regDisp, R.qty !== 1 ? h('span.tpv-disp-qty', `${R.qty} ×`) : null,
      isCode() ? h('span.tpv-disp-code', `Código ${R.raw}`) : h('span.tpv-disp-amt', money(regAmount())));
  }
  function key(k) {
    if (k === 'C') { R.raw = ''; R.qty = 1; }
    else if (k === 'x') {
      const q = /^[1-9]\d*$/.test(R.raw) ? Number(R.raw) : 0;
      if (!(q >= 1 && q <= 999)) { toast('Para varias unidades: escribe cuántas, pulsa × y luego el precio de una', ''); return; }
      R.qty = q; R.raw = '';
    } else R.raw = typeKey(R.raw, k);
    paintDisp();
  }
  const keypad = (onKey, withX = true) => h('div.tpv-keypad', { class: withX ? '' : 'nox' },
    (withX ? ['7', '8', '9', 'C', '4', '5', '6', 'x', '1', '2', '3', 'back', '0', ','] : ['7', '8', '9', 'C', '4', '5', '6', 'back', '1', '2', '3', ',', '0']).map((k) => h('button.tpv-key', {
      type: 'button', class: { C: 'k-c', x: 'k-x', back: 'k-back', 0: 'k-0', ',': 'k-00' }[k] || '',
      'aria-label': { C: 'Borrar el importe', x: 'Por (cantidad)', back: 'Borrar la última cifra', ',': 'Coma decimal' }[k] || k, onclick: () => onKey(k) },
    { C: 'C', x: '×', back: '⌫' }[k] || k)));
  function addReg(sec) {
    const price = regAmount();
    if (!(price > 0)) { toast('Primero escribe el precio con los números', 'error'); return; }
    const desc = regDesc.value.trim();
    // en la registradora lo vendido es donado salvo que la sección diga «comprado»
    const origin = !dons || sec.origin === 'comprado' ? 'comprado' : 'donado';
    const v = dons && regVal.value.trim() ? num(regVal) : null;
    if (v !== null && !(v >= 0)) { toast('El valor de la donación no es válido', 'error'); return; }
    S.cart.push({ article_id: null, description: desc || sec.name, family: sec.name, qty: R.qty, price: r2(price), discount: 0, vat: R.vat, origin, ref: origin === 'donado' && v !== null ? r2(v / R.qty) : null });
    S.sel = S.cart.length - 1; R.raw = ''; R.qty = 1; R.vat = vatCfg().default; regDesc.value = ''; regVal.value = '';
    saveCart(); paintTicket(); paintDisp(); paintVat();
  }
  /** Intro: si lo tecleado es el código de barras de un artículo, se añade; si no, el importe va a la primera sección. */
  function enter() {
    const art = R.raw && S.articles.find((a) => a.code && a.code === R.raw);
    if (art) { for (let i = 0; i < R.qty; i++) add(art); R.raw = ''; R.qty = 1; paintDisp(); return; }
    if (isCode()) { toast(`No hay ningún artículo con el código ${R.raw}`, 'error'); R.raw = ''; paintDisp(); return; }
    addReg(sections()[0]);
  }
  function paintSections() {
    const list = sections();
    clear(sectBox, list.map((sec) => h('button.tpv-sect', { type: 'button', style: { '--sc': sec.color || '#64748b' }, onclick: () => addReg(sec) },
      h('span.tpv-sect-name', sec.name), !dons ? null : sec.origin === 'comprado' ? h('span.tpv-sect-hint', '🛍 Comprado') : h('span.tpv-sect-hint', '🎁 Donado'),
      list.length === 1 ? h('span.tpv-sect-hint', 'Añadir al ticket') : null)));
    sectBox.classList.toggle('one', list.length === 1);
  }
  // teclado físico en la registradora (y lector de códigos de barras, que teclea los números y pulsa Intro)
  function onKeydown(e) {
    if (!root.isConnected || gen !== GEN) { document.removeEventListener('keydown', onKeydown); return; }
    if (S.mode !== 'caja' || !S.session || document.querySelector('.modal-bg') || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if ((tag === 'input' || tag === 'textarea' || tag === 'select') && e.target !== regDesc) return;
    if (e.target === regDesc && !/^[0-9]$/.test(e.key) && e.key !== 'Enter') return;
    if (e.target === regDesc && /^[0-9]$/.test(e.key)) return; // en la descripción, los números se escriben
    if (/^[0-9]$/.test(e.key)) { e.preventDefault(); key(e.key); }
    else if (e.key === ',' || e.key === '.' || e.key === 'Decimal') { e.preventDefault(); key(','); }
    else if (e.key === 'Backspace') { e.preventDefault(); key('back'); }
    else if (e.key === 'Escape' || e.key === 'Delete') { e.preventDefault(); key('C'); }
    else if (e.key === '*' || e.key === 'x' || e.key === 'X') { e.preventDefault(); key('x'); }
    else if (e.key === 'Enter') { e.preventDefault(); enter(); }
  }
  document.addEventListener('keydown', onKeydown);

  function paint() {
    const t = S.term;
    const termSel = usable.length > 1 ? h('select.tpv-term', { 'aria-label': 'Terminal', onchange: (e) => { S.term = usable.find((x) => x.id === Number(e.target.value)); loadTerminal(); } },
      usable.map((x) => h('option', { value: x.id, selected: x.id === t.id }, x.name + (x.center_name ? ' · ' + x.center_name : '')))) : h('strong.tpv-term-name', t.name + (t.center_name ? ' · ' + t.center_name : ''));
    const open = !!S.session;
    const stale = open && S.session.stale;
    const staleDay = stale ? S.session.opened_date.split('-').reverse().join('/') : '';
    const status = stale ? h('span.chip.tpv-stale', `● Abierta desde el ${staleDay}: hay que cerrarla`) : open ? h('span.chip.tpv-open', { title: `Abierta por ${S.session.opened_by_name || ''}` }, `● Caja abierta desde las ${hm(S.session.opened_at)}`) : h('span.chip.tpv-closed', '● Caja cerrada');
    // caja emparejada de otra empresa (el mismo puesto): «Vendiendo como» con un botón por empresa
    const pr0 = t.pair && t.pair.usable ? t.pair : null;
    const pending = pr0 ? (ls.get(`tpvCart:${pr0.company_id}:${pr0.id}`, []) || []).length : 0;
    const coSw = pr0 ? h('div.tpv-cosw', { role: 'group', 'aria-label': 'Vendiendo como' }, h('span.tpv-cosw-lbl', 'Vendiendo como'),
      h('button.tpv-cosw-btn.on', { type: 'button', 'aria-pressed': 'true', style: { '--cc': cfg.color } }, coBadge(cfg.company.id, cfg.company.name, cfg.company.has_logo, cfg.color), cfg.company.name),
      h('button.tpv-cosw-btn', { type: 'button', 'aria-pressed': 'false', style: { '--cc': pr0.color }, title: `Vender por ${pr0.company_name} (caja «${pr0.name}»)`,
        onclick: () => { ls.set(`tpvTerminal:${pr0.company_id}`, pr0.id); renderTpv(root, { company: pr0.company_id, flash: true }); } },
      coBadge(pr0.company_id, pr0.company_name, pr0.has_logo, pr0.color), pr0.company_name, pending ? h('span.tpv-cosw-n', { title: 'Ticket sin cobrar en esa empresa' }, String(pending)) : null)) : null;
    const bar = h('div.tpv-bar',
      h('span.tpv-logo', { 'aria-hidden': 'true' }, '🛒'), termSel, status, coSw, h('div.spacer'),
      t.can.ret ? h('button.btn', { onclick: () => returnDlg() }, '↩ Devolución') : null,
      t.can.view ? h('button.btn', { onclick: () => ticketsDlg() }, '🧾 Tickets') : null,
      open && t.can.sell && direct() ? h('button.btn', { title: 'Abrir el cajón sin venta (queda apuntado)', onclick: openDrawer }, '🗄 Cajón') : null,
      open && t.can.sell ? h('button.btn', { onclick: () => closeDlg() }, '🔒 Cerrar caja') : null,
      cfg.can.export ? h('button.btn', { onclick: () => exportDlg() }, '⬇ Excel') : null,
      cfg.can.config ? h('button.btn.icon', { title: 'Terminales y secciones', 'aria-label': 'Configurar el TPV', onclick: () => settingsDlg() }, '⚙') : null,
      h('button.btn.icon', { title: 'Pantalla completa (activar o quitar)', 'aria-label': 'Pantalla completa', onclick: () => toggleFull() }, '⛶'));
    if (!S.articles.length) S.mode = 'caja';
    const tab = (mode, label) => h('button.tpv-mode', { type: 'button', class: S.mode === mode ? 'on' : '', 'aria-pressed': S.mode === mode ? 'true' : 'false',
      onclick: () => { S.mode = mode; ls.set('tpvMode', mode); paint(); } }, label);
    const modes = S.articles.length ? h('div.tpv-modes', tab('caja', '🔢 Registradora'), tab('arts', '🏷 Artículos')) : null;
    const left = S.mode === 'arts'
      ? h('section.tpv-cat', { 'aria-label': 'Artículos' }, modes, h('div.tpv-searchrow', searchInp), famBar, grid)
      : h('section.tpv-reg', { 'aria-label': 'Registradora' }, modes, h('div.tpv-regtop', regDesc, dons ? regVal : null), regDisp, vatBox, h('div.tpv-regmain', keypad(key), sectBox));
    const ticket = h('section.tpv-ticket', { 'aria-label': 'Ticket' },
      h('div.tpv-ticket-head', h('h2', 'Ticket'), pr0 ? h('span.tpv-ticket-co', { style: { '--cc': cfg.color }, title: `Este ticket es de ${cfg.company.name}` },
        coBadge(cfg.company.id, cfg.company.name, cfg.company.has_logo, cfg.color), cfg.company.name) : null, h('div.spacer'), lastBtn), linesBox, totBox,
      h('div.tpv-paybtns', cashBtn, cardBtn), h('div.tpv-ticket-foot', clearBtn, h('div.spacer'), otherBtn));
    const body = h('div.tpv-body', left, ticket);
    const tpvCls = pr0 ? { class: 'tpv-paired', style: { '--tpv-co': cfg.color } } : {};
    if (!t.can.sell) clear(root, h('div.tpv', tpvCls, bar, h('div.card.empty.tpv-empty', h('p', 'Puedes consultar este terminal, pero no vender en él.'))));
    else if (!open) clear(root, h('div.tpv', tpvCls, bar, openCard()));
    else if (stale) clear(root, h('div.tpv', tpvCls, bar, staleCard(staleDay)));
    else clear(root, h('div.tpv', tpvCls, bar, body));
    // al cambiar de empresa: aviso grande con su logo, para no equivocarse
    if (flash && pr0) {
      flash = false;
      const fl = h('div.tpv-coflash', { role: 'status', style: { '--cc': cfg.color } },
        h('div.tpv-coflash-box', coBadge(cfg.company.id, cfg.company.name, cfg.company.has_logo, cfg.color, 'big'), h('div', h('small', 'Ahora vendes como'), h('strong', cfg.company.name))));
      root.append(fl); setTimeout(() => fl.classList.add('out'), 1100); setTimeout(() => fl.remove(), 1500);
    }
    if (t.can.sell && open && !stale) { if (S.mode === 'arts') { paintFams(); paintGrid(); } else { paintSections(); paintDisp(); paintVat(); } paintTicket(); focusSearch(); }
  }
  const focusSearch = () => { if (S.mode === 'arts' && matchMedia('(pointer: fine)').matches && !document.querySelector('.modal-bg')) searchInp.focus(); };


  /** Caja que se quedó abierta de otro día: no se vende hasta cerrarla (el cierre cuenta lo de ese día). */
  function staleCard(day) {
    const go = h('button.btn.primary.tpv-big', { onclick: () => closeDlg() }, `🔒 Cerrar la caja del ${day}`);
    setTimeout(() => go.focus(), 50);
    return h('div.card.tpv-opencard.tpv-stalecard', h('div.tpv-open-ico', { 'aria-hidden': 'true' }, '⚠️'), h('h2', `La caja se quedó abierta el ${day}`),
      h('p', 'Antes de vender hoy hay que hacer el cierre de ese día: cuenta el dinero del cajón y escríbelo. Después abres la caja de hoy con su fondo.'),
      h('p.muted.small', `La abrió ${S.session.opened_by_name || '—'} a las ${hm(S.session.opened_at)}. Ventas de esa caja: ${S.session.summary.sales} · ${money(S.session.summary.total)}.`), go);
  }

  function openCard() {
    const cash = amountInput({ id: 'tpv-open-cash', value: '0,00', 'aria-label': 'Fondo de caja' });
    const go = async () => {
      const v = num(cash);
      if (!(v >= 0)) return toast('Escribe el fondo de caja (el dinero con el que empiezas)', 'error');
      try { await api(`/tpv/terminals/${S.term.id}/open`, { method: 'POST', body: { opening_cash: v } }); toast('Caja abierta', 'ok'); await loadTerminal(); } catch (e) { toastErr(e); }
    };
    cash.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    setTimeout(() => { cash.focus(); cash.select(); }, 50);
    return h('div.card.tpv-opencard', h('div.tpv-open-ico', { 'aria-hidden': 'true' }, '🔓'), h('h2', 'Abrir la caja'),
      h('p.muted', 'Cuenta el dinero con el que empiezas (el cambio) y escríbelo.'),
      h('label', { for: 'tpv-open-cash' }, 'Fondo de caja'), h('div.tpv-cashrow', cash, h('span', '€')),
      h('button.btn.primary.tpv-big', { onclick: go }, 'Abrir la caja'));
  }

  // ---------- catálogo
  function paintFams() {
    const used = new Set(S.articles.map((a) => a.family || ''));
    const fams = cfg.families.filter((f) => used.has(f.name));
    if (used.has('') || [...used].some((u) => u && !cfg.families.some((f) => f.name === u))) fams.push(...[...used].filter((u) => !fams.some((f) => f.name === u)).map((u) => ({ name: u })));
    const chip = (name, label, color) => h('button.tpv-fam', { class: S.family === name ? 'on' : '', style: { '--fc': color }, 'aria-pressed': S.family === name ? 'true' : 'false',
      onclick: () => { S.family = name; paintFams(); paintGrid(); focusSearch(); } }, label);
    clear(famBar, chip('', 'Todos', '#334155'), fams.filter((f) => f.name).map((f) => chip(f.name, f.name, famColor(f.name))));
  }
  function filtered() {
    const q = S.q.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return S.articles.filter((a) => (!S.family || a.family === S.family) && (!q || a.code.toLowerCase() === q
      || a.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(q) || (q.length >= 3 && a.code.toLowerCase().includes(q))));
  }
  function paintGrid() {
    const list = filtered();
    clear(grid, list.map((a) => {
      const color = a.color || famColor(a.family);
      return h('button.tpv-tile', { style: { '--tc': color }, title: `${a.name}${a.code ? ' · ' + a.code : ''}`, onclick: () => { add(a); focusSearch(); } },
        a.photo ? h('img.tpv-tile-img', { src: a.photo, alt: '', loading: 'lazy' }) : h('span.tpv-tile-img', initials(a.name)),
        h('span.tpv-tile-name', a.name), h('span.tpv-tile-price', money(a.price)),
        a.stock !== null ? h('span.tpv-stock', { class: a.stock <= 0 ? 'out' : '' }, a.stock <= 0 ? 'Sin existencias' : `Quedan ${qtyText(a.stock)}`) : null);
    }), !list.length && S.articles.length ? h('p.muted.tpv-none', `Nada encontrado${S.q ? ` para «${S.q}»` : ''}.`) : null,
    !S.articles.length ? h('p.muted.tpv-none', 'No hay artículos a la venta. Añádelos en la aplicación «Artículos» o usa la registradora.') : null);
  }
  /** Intro en el buscador: código de barras exacto, o el único resultado. */
  function scan() {
    const q = searchInp.value.trim();
    if (!q) return;
    const exact = S.articles.find((a) => a.code && a.code.toLowerCase() === q.toLowerCase());
    const list = exact ? [exact] : filtered();
    if (list.length === 1) { add(list[0]); searchInp.value = ''; S.q = ''; paintGrid(); return; }
    toast(list.length ? `Hay ${list.length} artículos con «${q}»: toca el que sea` : `No hay ningún artículo con el código «${q}»`, list.length ? '' : 'error');
    searchInp.select();
  }

  // ---------- ticket en curso
  function add(a) {
    const i = S.cart.findIndex((l) => l.article_id === a.id && l.price === a.price && !l.discount);
    if (i >= 0) { S.cart[i].qty = C.r3(S.cart[i].qty + 1); S.sel = i; }
    else {
      // origen: el del artículo o el de su sección; valor de la donación por unidad: el del artículo o su precio
      const sec = sections().find((x) => x.name === a.family);
      const origin = a.origin || (sec && sec.origin) || null;
      S.cart.push({ article_id: a.id, description: a.name, family: a.family, qty: 1, price: a.price, discount: 0, vat: a.vat, origin, ref: origin === 'donado' ? (a.donation_value ?? a.price) : null });
      S.sel = S.cart.length - 1;
    }
    if (a.stock !== null && a.stock <= 0) toast(`«${a.name}» figura sin existencias`, '');
    saveCart(); paintTicket();
  }
  function paintTicket() {
    clear(linesBox, S.cart.length ? S.cart.map((l, i) => {
      const tot = C.lineTotal(l);
      const step = (d) => (e) => { e.stopPropagation(); l.qty = C.r3(l.qty + d); S.sel = i; if (l.qty <= 0) S.cart.splice(i, 1); saveCart(); paintTicket(); };
      return h('div.tpv-line', { role: 'listitem', class: i === S.sel ? 'sel' : '', tabindex: 0, onclick: () => lineDlg(i), onkeydown: (e) => { if (e.key === 'Enter') lineDlg(i); } },
        h('div.tpv-line-main', h('div.tpv-line-desc', l.description),
          h('div.tpv-line-sub', `${qtyText(l.qty)} × ${money(l.price)}`, l.discount ? h('span.tpv-disc', ` −${qtyText(l.discount)} %`) : null, !l.article_id && l.family && l.family !== l.description ? h('span.muted', ` · ${l.family}`) : null,
            h('span', { class: Number(l.vat) !== vatCfg().default ? 'tpv-linevat' : 'muted' }, ` · IVA ${qtyText(l.vat)} %`),
            originTag(l, tot))),
        h('div.tpv-line-qty', h('button.btn.icon.sm', { 'aria-label': `Una menos de ${l.description}`, onclick: step(-1) }, '−'), h('span', qtyText(l.qty)),
          h('button.btn.icon.sm', { 'aria-label': `Una más de ${l.description}`, onclick: step(1) }, '+')),
        h('div.tpv-line-tot', money(tot)));
    }) : h('div.tpv-empty-ticket', h('span', { 'aria-hidden': 'true' }, '🛒'), h('p', S.mode === 'arts' ? 'Toca un artículo o pasa su código de barras' : 'Escribe el precio y pulsa la sección')));
    const t = C.totals(S.cart);
    clear(totBox, h('div.tpv-total', h('span', 'Total'), h('strong', { 'aria-live': 'polite' }, money(t.total))));
    [cashBtn, cardBtn, otherBtn, clearBtn].forEach((b) => { b.disabled = !S.cart.length; });
    lastBtn.hidden = !S.last;
    const sel = linesBox.querySelector('.sel'); if (sel) sel.scrollIntoView({ block: 'nearest' });
  }

  /** Marca de donado / comprado en la línea (y, si se vende por debajo del valor de la donación, ese valor). */
  function originTag(l, tot) {
    if (!dons) return null;
    if (l.origin === 'donado') {
      const val = l.ref !== null && l.ref !== undefined ? r2(l.ref * l.qty) : null;
      return h('span.tpv-origin.don', { title: 'Donado' }, ' 🎁 Donado', val !== null && Math.abs(val - tot) > 0.004 ? ` · valor ${money(val)}` : '');
    }
    return l.origin === 'comprado' ? h('span.tpv-origin.buy', ' 🛍 Comprado') : null;
  }
  function lineDlg(i) {
    const l = S.cart[i]; S.sel = i;
    const qty = amountInput({ id: 'tl-qty', value: qtyText(l.qty) });
    const price = amountInput({ id: 'tl-price', value: money(l.price, false) });
    const disc = amountInput({ id: 'tl-disc', value: l.discount ? qtyText(l.discount) : '' , placeholder: '0' });
    const desc = h('input', { id: 'tl-desc', value: l.description, maxlength: 200 });
    const secs = sections().some((x) => x.name === l.family) || !l.family ? sections() : [...sections(), { name: l.family }];
    const sect = h('select', { id: 'tl-sect' }, secs.map((x) => h('option', { value: x.name, selected: x.name === l.family }, x.name)));
    const rates = [...new Set([...vatCfg().rates, Number(l.vat)])];
    const vat = h('select', { id: 'tl-vat' }, rates.map((r) => h('option', { value: r, selected: r === Number(l.vat) }, `${qtyText(r)} %`)));
    let origin = l.origin || '';
    const oBox = h('div.tpv-origin-pick', { role: 'radiogroup', 'aria-label': 'Origen' });
    const opts = l.article_id ? [['donado', '🎁 Donado'], ['comprado', '🛍 Comprado'], ['', 'Sin indicar']] : [['donado', '🎁 Donado'], ['comprado', '🛍 Comprado']];
    // valor de la donación por unidad (vacío: el del artículo o, sin artículo, lo cobrado)
    const art0 = l.article_id ? S.articles.find((x) => x.id === l.article_id) : null;
    const artRef = art0 ? art0.donation_value ?? art0.price : null;
    const val = amountInput({ id: 'tl-val', value: l.ref !== null && l.ref !== undefined && !(art0 && l.ref === artRef) ? money(l.ref, false) : '',
      placeholder: artRef !== null ? money(artRef, false) : 'Lo cobrado' });
    const valBox = h('div.field', h('label', { for: 'tl-val' }, 'Valor de la donación (la unidad)'), val,
      h('div.help', artRef !== null ? `Vacío: ${money(artRef)}, el del artículo. Si se vende por menos, el Excel saca la diferencia.` : 'Vacío: lo que se cobra. Si se vende por menos de lo que vale, escribe aquí su valor y el Excel saca la diferencia.'));
    const paintO = () => { clear(oBox, opts.map(([v, lbl]) =>
      h('button.btn', { type: 'button', role: 'radio', 'aria-checked': String(origin === v), class: origin === v ? 'primary' : '', onclick: () => { origin = v; paintO(); } }, lbl))); valBox.hidden = origin !== 'donado'; };
    paintO();
    const preview = h('div.tpv-preview');
    const upd = () => { const tmp = { qty: num(qty), price: num(price), discount: num(disc) || 0 }; preview.textContent = Number.isFinite(tmp.qty) && Number.isFinite(tmp.price) ? `Importe: ${money(C.lineTotal(tmp))}` : ''; };
    [qty, price, disc].forEach((x) => x.addEventListener('input', upd)); upd();
    const save = () => {
      const q = num(qty), p = num(price), d = disc.value.trim() ? num(disc) : 0;
      if (!(q > 0)) return toast('La cantidad tiene que ser mayor que 0', 'error');
      if (!(p >= 0)) return toast('Precio no válido', 'error');
      if (!(d >= 0 && d <= 100)) return toast('El descuento va de 0 a 100 %', 'error');
      const v = val.value.trim() ? num(val) : null;
      if (origin === 'donado' && v !== null && !(v >= 0)) return toast('El valor de la donación no es válido', 'error');
      Object.assign(l, { qty: C.r3(q), price: r2(p), discount: r2(d), origin: dons ? origin || null : 'comprado' });
      l.ref = l.origin !== 'donado' ? null : v !== null ? r2(v) : artRef;
      if (!l.article_id) { const x = secs.find((y) => y.name === sect.value) || secs[0]; if (l.description === l.family) l.description = x.name; l.family = x.name; l.vat = Number(vat.value); l.description = desc.value.trim() || l.description; }
      saveCart(); paintTicket(); m.close();
    };
    const m = modal({ title: l.description, size: 'sm',
      content: h('div.stack.tpv-form',
        !l.article_id ? h('div.field', h('label', { for: 'tl-desc' }, 'Qué es'), desc) : null,
        h('div.tpv-form-row', h('div.field', h('label', { for: 'tl-qty' }, 'Cantidad'), qty), h('div.field', h('label', { for: 'tl-price' }, 'Precio (IVA incl.)'), price)),
        h('div.tpv-form-row', h('div.field', h('label', { for: 'tl-disc' }, 'Descuento %'), disc), !l.article_id ? h('div.field', h('label', { for: 'tl-vat' }, 'IVA'), vat) : h('div')),
        !l.article_id && secs.length > 1 ? h('div.field', h('label', { for: 'tl-sect' }, 'Sección'), sect) : null,
        dons ? [h('div.field', h('label', 'Origen'), oBox), valBox] : null,
        preview),
      footer: [h('button.btn.danger', { onclick: () => { S.cart.splice(i, 1); S.sel = -1; saveCart(); paintTicket(); m.close(); } }, '🗑 Quitar línea'), h('div.spacer'),
        h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: save }, 'Aceptar')],
      onClose: focusSearch });
    m.body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); save(); } });
    setTimeout(() => { qty.focus(); qty.select(); }, 30);
  }

  // ---------- cobro
  /** Venta: guarda el ticket, lo imprime si toca y enseña el cambio. */
  async function sell(payments, print) {
    const t = await api('/tpv/sales', { method: 'POST', body: { terminal_id: S.term.id, lines: S.cart.map(({ article_id, description, family, qty, price, discount, vat, origin, ref }) => ({ article_id, description, family: article_id ? undefined : family, qty, price, discount, vat: article_id ? undefined : vat, origin: origin || '', donation_unit: origin === 'donado' && ref !== null && ref !== undefined ? ref : undefined })), payments } });
    S.cart = []; S.sel = -1; S.last = t; saveCart(); paintTicket();
    afterTicket(t, print);
    doneDlg(t);
    refreshArticles();
  }
  async function payCard() {
    if (!S.cart.length) return;
    const total = C.totals(S.cart).total;
    [cashBtn, cardBtn].forEach((b) => { b.disabled = true; });
    try { await sell([{ method: 'tarjeta', amount: total }], ls.get('tpvAutoPrint', true)); } catch (e) { toastErr(e); paintTicket(); }
  }
  function charge(start = 'efectivo') {
    if (!S.cart.length) return;
    const total = C.totals(S.cart).total;
    const cashOnly = start === 'efectivo';
    let method = cashOnly ? 'efectivo' : 'bizum'; let split = false;
    let G = '';
    const given = amountInput({ id: 'tc-given', placeholder: money(total, false), 'aria-label': 'Dinero entregado' });
    const changeEl = h('div.tpv-change', { 'aria-live': 'polite' });
    const methodBtns = h('div.tpv-methods', Object.keys(C.METHODS).map((k) => h('button.tpv-method', { type: 'button', dataset: { m: k }, onclick: () => { method = k; paintM(); } },
      h('span.tpv-method-ico', { 'aria-hidden': 'true' }, METHOD_ICON[k]), C.METHODS[k])));
    const quick = h('div.tpv-quick');
    const gKey = (k) => {
      G = typeKey(G, k, 6);
      given.value = G ? money(typedAmount(G), false) : ''; paintM();
    };
    given.addEventListener('input', () => { G = ''; });
    const cashBox = h('div.tpv-cashbox', h('label', { for: 'tc-given' }, '¿Cuánto te da?'), h('div.tpv-cashrow', given, h('span', '€')), quick, changeEl,
      matchMedia('(pointer: coarse)').matches || cashOnly ? keypad(gKey, false) : null);
    const splitRows = h('div.tpv-split');
    const splitLeft = h('div.tpv-split-left');
    const printCb = h('input', { type: 'checkbox', id: 'tc-print', checked: ls.get('tpvAutoPrint', true) });
    const okBtn = h('button.btn.primary.tpv-big', { onclick: () => go() }, `Cobrar ${money(total)}`);
    const splitBtn = h('button.btn.ghost.sm', { type: 'button', onclick: () => { split = !split; if (split && !splitRows.children.length) { addRow(method, total); } paintM(); } });
    function addRow(m, amount) {
      const sel = h('select', { 'aria-label': 'Forma de pago' }, Object.keys(C.METHODS).map((k) => h('option', { value: k, selected: k === m }, C.METHODS[k])));
      const inp = amountInput({ value: money(amount, false), 'aria-label': 'Importe' });
      const row = h('div.tpv-split-row', sel, inp, h('button.btn.icon.sm', { type: 'button', 'aria-label': 'Quitar', onclick: () => { row.remove(); paintM(); } }, '✕'));
      inp.addEventListener('input', paintM); splitRows.append(row);
    }
    const splitList = () => [...splitRows.children].map((r) => ({ method: r.querySelector('select').value, amount: r2(num(r.querySelector('input'))) }));
    function paintM() {
      methodBtns.hidden = split || cashOnly; splitBtn.hidden = cashOnly;
      [...methodBtns.children].forEach((b) => { b.classList.toggle('on', b.dataset.m === method); b.setAttribute('aria-pressed', b.dataset.m === method ? 'true' : 'false'); });
      cashBox.hidden = split || method !== 'efectivo';
      splitRows.hidden = !split; splitLeft.hidden = !split;
      splitBtn.textContent = split ? '↩ Pagar con una sola forma' : '➗ Pago mixto (varias formas)';
      if (split) {
        const left = r2(total - splitList().reduce((a, p) => a + (p.amount || 0), 0));
        clear(splitLeft, left ? h('span', { class: left > 0 ? 'warn' : 'bad' }, left > 0 ? `Falta por repartir: ${money(left)}` : `Sobra: ${money(-left)}`) : h('span.ok', '✔ Repartido'),
          left > 0 ? h('button.btn.sm', { type: 'button', onclick: () => { addRow('tarjeta', left); paintM(); } }, '＋ Añadir el resto') : null);
      } else if (method === 'efectivo') {
        const g = given.value.trim() ? num(given) : total;
        changeEl.className = 'tpv-change' + (g < total ? ' bad' : '');
        changeEl.textContent = !Number.isFinite(g) ? 'Importe no válido' : g < total ? `Faltan ${money(total - g)}` : `Cambio: ${money(g - total)}`;
      }
    }
    // billetes rápidos: el importe justo y los billetes que lo cubren
    const notes = [...new Set([total, ...[5, 10, 20, 50, 100].map((b) => Math.ceil(total / b) * b)])].filter((v) => v >= total).sort((a, b) => a - b).slice(0, 5);
    clear(quick, notes.map((v, i) => h('button.btn.sm', { type: 'button', onclick: () => { given.value = money(v, false); paintM(); go(); } }, i === 0 ? 'Justo' : money(v))));
    given.addEventListener('input', paintM);
    async function go() {
      let payments;
      if (split) {
        payments = splitList().filter((p) => p.amount);
        if (payments.some((p) => !Number.isFinite(p.amount) || p.amount < 0)) return toast('Revisa los importes', 'error');
        if (Math.abs(r2(payments.reduce((a, p) => a + p.amount, 0)) - total) > 0.004) return toast('La suma de los pagos no coincide con el total', 'error');
      } else if (method === 'efectivo') {
        const g = given.value.trim() ? num(given) : total;
        if (!(g >= total)) return toast('El dinero entregado no llega al total', 'error');
        payments = [{ method, amount: total, given: r2(g) }];
      } else payments = [{ method, amount: total }];
      okBtn.disabled = true;
      try { ls.set('tpvAutoPrint', printCb.checked); m.close(); await sell(payments, printCb.checked); } catch (e) { okBtn.disabled = false; toastErr(e); }
    }
    const m = modal({ title: cashOnly ? `💶 Cobrar en efectivo` : `Cobrar ${money(total)}`, size: 'sm',
      content: h('div.stack.tpv-pay', h('div.tpv-pay-total', h('span', 'Total a cobrar'), h('strong', money(total))), methodBtns, cashBox, splitRows, splitLeft, splitBtn,
        h('label.check', printCb, ' Imprimir el ticket')),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Volver'), okBtn], onClose: focusSearch });
    m.body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); go(); } });
    paintM();
    if (matchMedia('(pointer: fine)').matches) setTimeout(() => given.focus(), 40);
  }
  function doneDlg(t) {
    const cash = t.payments.find((p) => p.given !== null && p.given !== undefined);
    const m = modal({ title: '✔ Cobrado', size: 'sm',
      content: h('div.tpv-done', h('div.tpv-done-code', `Ticket ${t.code}`),
        cash ? [h('div.tpv-done-lbl', 'Cambio a devolver'), h('div.tpv-done-big', money(cash.change_given))] : [h('div.tpv-done-lbl', `Cobrado con ${t.payments.map((p) => (C.METHODS[p.method] || p.method).toLowerCase()).join(' y ')}`), h('div.tpv-done-big', money(t.total))]),
      footer: [h('button.btn', { onclick: () => reprint(t) }, '🖨 Imprimir'), mailBtn(t), h('div.spacer'), h('button.btn.primary', { onclick: () => m.close() }, 'Nuevo ticket')], onClose: focusSearch });
    setTimeout(() => { const b = m.foot.querySelector('.primary'); if (b) b.focus(); }, 40);
  }
  async function refreshArticles() {
    if (!S.articles.some((a) => a.stock !== null)) return;
    S.articles = await api(`/tpv/articles?terminal=${S.term.id}`, { busy: false }).catch(() => S.articles); paintGrid();
  }

  // ---------- devolución
  async function returnDlg(preset = null) {
    const codeInp = h('input', { id: 'tr-code', placeholder: 'Nº de ticket (T1-2026-000123)', autocomplete: 'off', style: { textTransform: 'uppercase' } });
    const recent = h('div.tpv-recent');
    const detail = h('div');
    const m = modal({ title: '↩ Devolución', size: 'md', content: h('div.stack',
      h('div.tpv-findrow', h('label.sr-only', { for: 'tr-code' }, 'Número de ticket'), codeInp, h('button.btn', { onclick: () => find() }, 'Buscar')), detail, recent),
    footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cerrar')], onClose: focusSearch });
    codeInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } });
    async function find() {
      const code = codeInp.value.trim().toUpperCase();
      if (!code) return;
      try { show(await api('/tpv/tickets/find?code=' + encodeURIComponent(code))); } catch (e) { toastErr(e); }
    }
    function show(t) {
      recent.hidden = true;
      if (t.kind !== 'sale') return clear(detail, h('p.warn', `${t.code} es una devolución: busca el ticket de venta.`));
      const want = {};
      const total = h('strong');
      const okBtn = h('button.btn.primary.tpv-big', { disabled: true, onclick: () => go() });
      const reason = h('input', { id: 'tr-reason', maxlength: 300, placeholder: 'Por ejemplo: talla equivocada, defectuoso…' });
      const firstM = (t.payments[0] || {}).method || 'efectivo';
      const meth = h('select', { id: 'tr-method' }, Object.keys(C.METHODS).map((k) => h('option', { value: k, selected: k === firstM }, C.METHODS[k])));
      const upd = () => {
        let s = 0;
        for (const l of t.lines) {
          const q = want[l.id] || 0; if (!q) continue;
          const left = C.r3(l.qty - l.returned);
          s += Math.abs(q - left) < 1e-9 ? r2(l.total - (l.returned_total || 0)) : C.lineTotal({ qty: q, price: l.price, discount: l.discount });
        }
        total.textContent = money(s); okBtn.disabled = !s && !Object.values(want).some(Boolean);
        okBtn.textContent = s ? `Devolver ${money(s)}` : 'Devolver';
      };
      const rows = t.lines.map((l) => {
        const left = C.r3(l.qty - l.returned);
        const val = h('span.tpv-retq', '0');
        const set = (q) => { want[l.id] = Math.max(0, Math.min(left, C.r3(q))); val.textContent = qtyText(want[l.id]); upd(); };
        return h('tr', { class: left <= 0 ? 'done' : '' },
          h('td', l.description, h('div.muted.small', `${qtyText(l.qty)} × ${money(l.price)}${Number(l.discount) ? ` −${qtyText(l.discount)} %` : ''}`)),
          h('td.num', money(l.total)),
          h('td.num', l.returned ? qtyText(l.returned) : '—'),
          h('td.tpv-retcell', left > 0 ? [h('button.btn.icon.sm', { 'aria-label': `Una menos de ${l.description}`, onclick: () => set((want[l.id] || 0) - 1) }, '−'), val,
            h('button.btn.icon.sm', { 'aria-label': `Una más de ${l.description}`, onclick: () => set((want[l.id] || 0) + 1) }, '+'),
            h('button.btn.sm.ghost', { onclick: () => set(left) }, 'Todo')] : h('span.muted', 'Ya devuelto')));
      });
      async function go() {
        const lines = Object.entries(want).filter(([, q]) => q > 0).map(([id, qty]) => ({ line_id: Number(id), qty }));
        if (!lines.length) return toast('Elige qué se devuelve', 'error');
        okBtn.disabled = true;
        try {
          const r = await api('/tpv/returns', { method: 'POST', body: { terminal_id: S.term.id, original_id: t.id, lines, reason: reason.value, method: meth.value } });
          m.close(); S.last = r; paintTicket(); refreshArticles();
          afterTicket(r, ls.get('tpvAutoPrint', true));
          modal({ title: '✔ Devolución hecha', size: 'sm', content: h('div.tpv-done', h('div.tpv-done-code', `Ticket ${r.code} · devolución de ${t.code}`),
            h('div.tpv-done-lbl', `Devolver al cliente (${C.METHODS[meth.value]})`), h('div.tpv-done-big', money(-r.total))),
          footer: [h('button.btn', { onclick: () => reprint(r) }, '🖨 Imprimir'), mailBtn(r), h('div.spacer')], onClose: focusSearch });
        } catch (e) { okBtn.disabled = false; toastErr(e); }
      }
      clear(detail, h('div.tpv-ret-head', h('strong', `Ticket ${t.code}`), h('span.muted', ` · ${dt(t.issued_at)} · ${money(t.total)} · ${t.user_name || ''}`)),
        t.returns && t.returns.length ? h('p.muted.small', `Devoluciones anteriores: ${t.returns.map((x) => `${x.code} (${money(x.total)})`).join(', ')}`) : null,
        h('table.tpv-table.tpv-rettable', h('thead', h('tr', h('th', 'Línea'), h('th.num', 'Importe'), h('th.num', 'Devuelto'), h('th', 'A devolver'))), h('tbody', rows)),
        h('div.tpv-form-row', h('div.field', h('label', { for: 'tr-reason' }, 'Motivo'), reason), h('div.field', h('label', { for: 'tr-method' }, 'Se devuelve en'), meth)),
        h('div.tpv-ret-foot', h('span', 'A devolver: ', total), okBtn));
      upd();
    }
    if (preset) return show(preset);
    try {
      const list = (await api(`/tpv/tickets?terminal=${S.term.id}&from=${today()}`)).filter((x) => x.kind === 'sale').slice(0, 12);
      clear(recent, list.length ? [h('p.muted.small', 'O elige uno de hoy:'), h('div.tpv-recent-list', list.map((x) => h('button.tpv-recent-item', { onclick: async () => { try { show(await api('/tpv/tickets/' + x.id)); } catch (e) { toastErr(e); } } },
        h('strong', x.code), h('span', hm(x.issued_at)), h('span', money(x.total)))))] : null);
    } catch { /* sin lista */ }
    setTimeout(() => codeInp.focus(), 40);
  }

  // ---------- tickets
  async function ticketsDlg() {
    const day = h('input', { type: 'date', value: today(), 'aria-label': 'Día' });
    const all = h('input', { type: 'checkbox', id: 'tt-all' });
    const box = h('div.tpv-tlist');
    const load = async () => {
      try {
        const rows = await api(`/tpv/tickets?from=${day.value || today()}${all.checked ? '' : '&terminal=' + S.term.id}`);
        const sum = r2(rows.reduce((a, r) => a + r.total, 0));
        clear(box, rows.length ? [h('table.tpv-table', h('thead', h('tr', h('th', 'Hora'), h('th', 'Ticket'), all.checked ? h('th', 'Terminal') : null, h('th', 'Cobro'), h('th', 'Atendió'), h('th.num', 'Total'))),
          h('tbody', rows.map((r) => h('tr', { class: r.kind === 'return' ? 'tpv-ret-row' : '', tabindex: 0, onclick: () => ticketView(r.id), onkeydown: (e) => { if (e.key === 'Enter') ticketView(r.id); } },
            h('td', hm(r.issued_at)), h('td', r.code, r.kind === 'return' ? h('span.chip.sm', 'Devolución') : null), all.checked ? h('td', r.terminal_name) : null,
            h('td', r.methods.map((x) => C.METHODS[x]).join(' + ')), h('td', r.user_name), h('td.num', money(r.total)))))),
          h('p.tpv-tsum', `${rows.length} ticket${rows.length === 1 ? '' : 's'} · Total ${money(sum)}`)] : h('p.muted', 'No hay tickets ese día.'));
      } catch (e) { toastErr(e); }
    };
    day.addEventListener('change', load); all.addEventListener('change', load);
    modal({ title: '🧾 Tickets', size: 'lg', content: h('div.stack', h('div.tpv-filter', day, usable.length > 1 ? h('label.check', all, ' Todos los terminales') : null), box), onClose: focusSearch });
    load();
  }
  // enviar el ticket por correo al cliente
  function mailBtn(t) { return h('button.btn', { title: 'Enviar el ticket por correo', onclick: () => mailDlg(t) }, '✉', h('span.lbl', ' Correo')); }
  function mailDlg(t) {
    const to = h('input', { type: 'email', id: 'tpv-mailto', autocomplete: 'email', inputmode: 'email', placeholder: 'nombre@correo.es', });
    const go = async () => {
      const v = to.value.trim();
      if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(v)) { to.classList.add('invalid'); to.focus(); return toast('Escribe un correo válido (nombre@dominio.es)', 'error'); }
      ok.disabled = true;
      try { await api(`/tpv/tickets/${t.id}/email`, { method: 'POST', body: { to: v }, busy: 'Enviando…' }); m.close(); toast(`✉ Ticket ${t.code} enviado a ${v}`, 'ok'); }
      catch (e) { ok.disabled = false; toastErr(e); }
    };
    const ok = h('button.btn.primary', { onclick: go }, 'Enviar');
    to.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    to.addEventListener('input', () => to.classList.remove('invalid'));
    const m = modal({ title: `✉ Enviar el ticket ${t.code}`, size: 'sm',
      content: h('div.stack', h('div.field', h('label', { for: 'tpv-mailto' }, 'Correo del cliente'), to),
        h('p.muted.small', 'Le llega el ticket tal cual se imprime. El correo no se guarda.')),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), ok] });
    setTimeout(() => to.focus(), 40);
  }
  async function ticketView(id) {
    let t; try { t = await api('/tpv/tickets/' + id); } catch (e) { return toastErr(e); }
    const paper = h('div.tpv-paper'); paper.innerHTML = `<style>${TICKET_CSS}</style>${ticketHtml(t)}`;
    // (un ticket de una caja eliminada que guardó sus tickets también se puede devolver desde otra)
    const termOfT = cfg.terminals.find((x) => x.id === t.terminal_id);
    const m = modal({ title: `Ticket ${t.code}`, size: 'sm', content: paper,
      footer: [h('button.btn', { onclick: () => reprint(t, true) }, '🖨 Imprimir'), mailBtn(t), h('div.spacer'),
        t.kind === 'sale' && S.term.can.ret && (termOfT || Number(t.terminal_deleted)) && t.lines.some((l) => l.returned < l.qty) && S.session ? h('button.btn.primary', { onclick: () => { m.close(); returnDlg(t); } }, '↩ Devolver líneas') : null] });
  }

  // ---------- cierre de caja
  async function closeDlg() {
    let s; try { s = await api(`/tpv/terminals/${S.term.id}/session`); } catch (e) { return toastErr(e); }
    if (!s) return loadTerminal();
    if (S.cart.length && !(await confirmDlg('Hay un ticket sin cobrar. ¿Cerrar la caja igualmente? El ticket se queda guardado para la próxima apertura.', { ok: 'Cerrar igualmente' }))) return;
    const m0 = s.summary;
    // puesto con la caja de otra empresa abierta: se puede cerrar todo de una vez (un solo cajón)
    const pr0 = S.term.pair && S.term.pair.usable ? S.term.pair : null;
    const ps = pr0 ? await api(`/tpv/terminals/${pr0.id}/session`, { company: pr0.company_id, busy: false }).catch(() => null) : null;
    const joint = h('input', { type: 'checkbox', id: 'tz-joint', checked: !!ps });
    const diffTo = h('select', { id: 'tz-diffto' }, h('option', { value: 'this' }, cfg.company.name), pr0 ? h('option', { value: 'pair' }, pr0.company_name) : null);
    const expected = () => (ps && joint.checked ? r2(m0.expected_cash + ps.summary.expected_cash) : m0.expected_cash);
    const counted = amountInput({ id: 'tz-count', placeholder: money(m0.expected_cash, false) });
    const diff = h('div.tpv-change', { 'aria-live': 'polite' });
    const notes = h('textarea', { id: 'tz-notes', rows: 2, placeholder: 'Si hay descuadre, explica por qué (opcional)' });
    const kv = (a, b, cls = '') => h('div.tpv-kv', { class: cls }, h('span', a), h('strong', b));
    const jointBox = h('div.stack.tpv-joint');
    const diffBox = h('div.field', h('label', { for: 'tz-diffto' }, 'El descuadre se apunta en'), diffTo);
    const upd = () => {
      const v = num(counted); const d = r2(v - expected());
      diff.className = 'tpv-change' + (counted.value.trim() && d ? ' bad' : '');
      diff.textContent = !counted.value.trim() ? '' : !Number.isFinite(v) ? 'Importe no válido' : d ? `Descuadre: ${money(d)}` : '✔ Cuadra';
      diffBox.hidden = !(ps && joint.checked && counted.value.trim() && Number.isFinite(v) && d);
    };
    const paintJ = () => {
      counted.placeholder = money(expected(), false);
      clear(jointBox, ps && joint.checked ? [
        kv(`Efectivo de ${pr0.company_name}`, money(ps.summary.expected_cash)), h('div.muted.small', `Caja «${pr0.name}»: ventas ${ps.summary.sales} · ${money(ps.summary.sales_total)} · fondo ${money(ps.summary.opening_cash)}`),
        kv('Efectivo que debería haber en el cajón', money(expected()), 'tot')] : null);
      upd();
    };
    joint.addEventListener('change', paintJ);
    counted.addEventListener('input', upd);
    const go = async () => {
      const v = num(counted);
      if (!(v >= 0)) { counted.focus(); return toast('Cuenta el efectivo del cajón y escríbelo', 'error'); }
      const both = !!(ps && joint.checked);
      try {
        const r = await api(`/tpv/sessions/${s.id}/close`, { method: 'POST', body: { counted_cash: v, notes: notes.value, ...(both ? { joint: true, difference_to: diffTo.value } : {}) } });
        m.close(); toast(both ? 'Cerradas las cajas de las dos empresas' : 'Caja cerrada', 'ok');
        if (direct()) {
          hw(`/tpv/sessions/${r.id}/print`).catch((e) => toast(e.message, 'error'));
          if (r.pair) hw(`/tpv/sessions/${r.pair.id}/print`, {}, r.pair.company_id).catch((e) => toast(e.message, 'error'));
        } else {
          printHtml(closingHtml(r, S.term, cfg.company) + (r.pair ? '<div style="break-before:page;height:24px"></div>' + closingHtml(r.pair, { name: r.pair.terminal_name }, { name: r.pair.company_name }) : ''), 'Cierre de caja');
        }
        await loadTerminal();
      } catch (e) { toastErr(e); }
    };
    const m = modal({ title: s.stale ? `🔒 Cerrar la caja del ${s.opened_date.split('-').reverse().join('/')}` : '🔒 Cerrar la caja', size: 'sm', content: h('div.stack.tpv-close',
      kv('Ventas', `${m0.sales} · ${money(m0.sales_total)}`), kv('Devoluciones', `${m0.returns} · ${money(m0.returns_total)}`), kv('Total', money(m0.total), 'tot'),
      h('div.tpv-sep'), Object.entries(m0.methods).filter(([, v]) => v).map(([k, v]) => kv(`${METHOD_ICON[k]} ${C.METHODS[k]}`, money(v))),
      h('div.tpv-sep'), kv('Fondo inicial', money(m0.opening_cash)), kv(ps ? `Efectivo de ${cfg.company.name}` : 'Efectivo que debería haber', money(m0.expected_cash), 'tot'),
      ps ? h('label.check.tpv-joint-chk', joint, ` Cerrar también la caja de ${pr0.company_name} (el dinero está en el mismo cajón)`) : null, jointBox,
      direct() ? h('button.btn', { type: 'button', onclick: openDrawer }, '🗄 Abrir el cajón para contar') : null,
      h('div.field', h('label', { for: 'tz-count' }, 'Efectivo contado en el cajón'), h('div.tpv-cashrow', counted, h('span', '€'))), diff, diffBox,
      h('div.field', h('label', { for: 'tz-notes' }, 'Notas'), notes)),
    footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: go }, 'Cerrar la caja e imprimir')], onClose: focusSearch });
    paintJ();
    setTimeout(() => counted.focus(), 40);
  }

  // ---------- exportar a Excel
  function exportDlg() {
    const from = h('input', { type: 'date', value: today(), 'aria-label': 'Desde' });
    const to = h('input', { type: 'date', value: today(), 'aria-label': 'Hasta' });
    const terms = cfg.terminals.filter((x) => x.can.export);
    const which = h('select', { 'aria-label': 'Terminal' }, h('option', { value: '' }, 'Todos los terminales'), terms.map((x) => h('option', { value: x.id }, x.name)));
    const get = () => {
      const f = from.value || today(), t = to.value || f;
      if (t < f) return toast('La fecha «hasta» es anterior a «desde»', 'error');
      download(`/tpv/export/tickets.xlsx?from=${f}&to=${t}${which.value ? '&terminal=' + which.value : ''}`, `tpv-${f === t ? f : f + '_' + t}.xlsx`).catch(toastErr);
    };
    modal({ title: '⬇ Exportar a Excel', size: 'md', content: h('div.stack',
      h('div.tpv-filter', h('label', 'Desde ', from), h('label', 'Hasta ', to), terms.length > 1 ? which : null),
      h('button.btn.primary.tpv-big', { onclick: get }, '⬇ Descargar Excel'),
      h('p.muted.small', 'El Excel lleva cuatro hojas: «Por terminal e IVA» (lo vendido y devuelto en cada terminal por tipo de IVA, con su base y su cuota, y los totales), «Por día y terminal» (número de tickets, ventas, devoluciones, total, lo cobrado en efectivo, tarjeta… y la base y el IVA de cada tipo), «Tickets» (uno por renglón) y «Líneas» (cada cosa vendida o devuelta, con su terminal, descripción, sección e IVA). Si la empresa vende donaciones, «Donado y comprado»; si los artículos tienen precio de compra, «Coste y margen». Con él se hace el asiento.')) });
  }

  // ---------- configuración
  function settingsDlg() {
    const box = h('div.stack');
    const paintS = () => clear(box,
      optionsForm(),
      h('h3.tpv-h3', 'Terminales (puntos de venta)'),
      h('table.tpv-table', h('thead', h('tr', h('th', 'Nombre'), h('th', 'Centro'), h('th', 'Serie'), h('th', 'Usuarios'), h('th', 'Estado'), h('th'))),
        h('tbody', cfg.terminals.map((x) => h('tr', h('td', x.name, x.pair ? h('div.muted.small', { title: 'Caja emparejada: el mismo puesto, otra empresa' }, `⇄ ${x.pair.company_name} · ${x.pair.name}`) : null), h('td', x.center_name || 'Todos'), h('td', h('code', x.serie), h('span.muted.small', ` · devoluciones ${x.serie}R`)),
          h('td', (x.users || []).length ? `${x.users.length} ${x.users.length === 1 ? 'usuario' : 'usuarios'}` : h('span.chip.warn.sm', { title: 'Sin nadie asignado: nadie puede vender en ella' }, 'Nadie')), h('td', x.active ? 'Activo' : 'Desactivado'), h('td', x.can.config ? h('button.btn.sm', { onclick: () => terminalDlg(x, reload) }, 'Cambiar') : null))))),
      h('div.row', h('button.btn', { onclick: () => terminalDlg(null, reload) }, '＋ Nuevo terminal'),
        cfg.terminals.some((x) => x.can.config) ? h('button.btn', { onclick: () => usersMatrix(reload) }, '👥 Quién vende en cada caja') : null),
      h('h3.tpv-h3', '🧾 Diseño del ticket'),
      h('p.muted.small', cfg.ticket_template ? 'El ticket lleva un diseño propio de la empresa.' : 'El ticket lleva el diseño de serie. Puedes cambiarlo: poner el logotipo, textos, quitar o mover partes…'),
      h('div', h('button.btn', { onclick: () => ticketDesigner() }, '✏️ Diseñar el ticket')),
      vatForm(),
      sectionsForm());
    const reload = async () => { cfg = await api('/tpv/config'); TPL = cfg.ticket_template; paintS(); };
    paintS();
    modal({ title: '⚙ TPV: terminales, ticket, IVA y secciones', size: 'lg', content: box, onClose: () => renderTpv(root) });
  }
  // ---------- quién vende en cada caja: cuadro usuarios × cajas (para muchos terminales)
  async function usersMatrix(after) {
    let sellers = [];
    try { sellers = await api('/tpv/users'); } catch (e) { return toastErr(e); }
    const terms = cfg.terminals.filter((x) => x.can.config);
    const sel = new Map(terms.map((x) => [x.id, new Set(x.users || [])]));
    const orig = new Map(terms.map((x) => [x.id, [...(x.users || [])].sort().join(',')]));
    const centers = [...new Map(terms.map((x) => [x.center_id || 0, x.center_name || 'Todos los centros'])).entries()];
    const q = h('input', { type: 'search', placeholder: 'Buscar usuario…', 'aria-label': 'Buscar usuario' });
    const cen = h('select', { 'aria-label': 'Centro' }, h('option', { value: '' }, 'Todos los centros'), centers.map(([id, n]) => h('option', { value: id }, n)));
    const onlyActive = h('input', { type: 'checkbox', checked: true });
    const box = h('div.tpv-matrix-wrap');
    const info = h('p.muted.small');
    // puede vender en la caja: su rol le deja vender en el centro de la caja (o en todos)
    const may = (u, x) => u.centers.includes(null) || (!!x.center_id && u.centers.includes(x.center_id));
    const changed = () => terms.filter((x) => [...sel.get(x.id)].sort().join(',') !== orig.get(x.id));
    function paint() {
      const cols = terms.filter((x) => (!onlyActive.checked || x.active) && (!cen.value || String(x.center_id || 0) === cen.value));
      const words = q.value.trim().toLowerCase();
      const rows = sellers.filter((u) => !words || `${u.name} ${u.email}`.toLowerCase().includes(words));
      const cell = (u, x) => {
        if (!may(u, x)) return h('td.tpv-mx-no', { title: `${u.name} no tiene permiso de vender en el centro de ${x.name}` }, '—');
        const on = sel.get(x.id).has(u.id);
        return h('td.tpv-mx-cell', h('button.tpv-mx-btn', { type: 'button', class: on ? 'on' : '', 'aria-pressed': on ? 'true' : 'false', 'aria-label': `${u.name} vende en ${x.name}`,
          onclick: () => { if (on) sel.get(x.id).delete(u.id); else sel.get(x.id).add(u.id); paint(); } }, on ? '✓' : ''));
      };
      const toggleCol = (x) => { const s0 = sel.get(x.id); const all = rows.filter((u) => may(u, x)); const every = all.length && all.every((u) => s0.has(u.id)); all.forEach((u) => (every ? s0.delete(u.id) : s0.add(u.id))); paint(); };
      const toggleRow = (u) => { const cs = cols.filter((x) => may(u, x)); const every = cs.length && cs.every((x) => sel.get(x.id).has(u.id)); cs.forEach((x) => (every ? sel.get(x.id).delete(u.id) : sel.get(x.id).add(u.id))); paint(); };
      clear(box, !cols.length ? h('p.muted', 'No hay cajas con este filtro.') : !rows.length ? h('p.muted', sellers.length ? 'Ningún usuario coincide con la búsqueda.' : 'No hay usuarios con un rol que pueda vender en el TPV (por ejemplo, «TPV · Cajero/a»).') :
        h('table.tpv-matrix',
          h('thead', h('tr', h('th.tpv-mx-corner', 'Usuario'), cols.map((x) => h('th.tpv-mx-head', h('button.tpv-mx-colbtn', { type: 'button', title: 'Marcar o quitar a todos en esta caja', onclick: () => toggleCol(x) },
            h('strong', x.name), h('span', x.center_name || 'Todos los centros'), x.active ? null : h('span.chip.sm', 'Desactivada'))))),
            h('tr.tpv-mx-open', h('th', 'Personas en la caja'), cols.map((x) => h('td', sel.get(x.id).size ? h('span.muted.small', `${sel.get(x.id).size} asignado${sel.get(x.id).size === 1 ? '' : 's'}`) : h('span.chip.warn.sm', { title: 'Sin nadie asignado: nadie puede vender en ella' }, 'Nadie'))))),
          h('tbody', rows.map((u) => h('tr', h('th.tpv-mx-user', h('button.tpv-mx-rowbtn', { type: 'button', title: 'Marcar o quitar en todas las cajas que se ven', onclick: () => toggleRow(u) }, h('strong', u.name), h('span', u.email))),
            cols.map((x) => cell(u, x)))))));
      const n = changed().length;
      info.textContent = n ? `${n} caja${n === 1 ? '' : 's'} con cambios sin guardar` : 'Sin cambios';
    }
    q.addEventListener('input', paint); cen.addEventListener('change', paint); onlyActive.addEventListener('change', paint);
    const save = async () => {
      const list = changed();
      if (!list.length) { m.close(); return; }
      try {
        await api('/tpv/terminal-users', { method: 'PUT', body: { terminals: list.map((x) => ({ id: x.id, users: [...sel.get(x.id)] })) } });
        m.close(); toast('Guardado: quién vende en cada caja', 'ok'); after && after();
      } catch (e) { toastErr(e); }
    };
    const m = modal({ title: '👥 Quién vende en cada caja', size: 'lg', content: h('div.stack',
      h('p.muted.small', 'Marca en qué cajas vende cada persona: pulsa la casilla, el nombre de la caja (todos en esa caja) o el de la persona (esa persona en todas). Cada caja solo la ven y la usan las personas marcadas, también los encargados: quien configura el TPV configura todas, pero solo vende en las suyas. «—»: su rol no le deja vender en ese centro.'),
      h('div.tpv-mx-tools', q, centers.length > 1 ? cen : null, h('label.check.small', onlyActive, ' Solo cajas activas')),
      box, info),
    footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: save }, 'Guardar')] });
    paint();
  }

  // ---------- diseño del ticket (plantilla por bloques, con vista previa igual que la impresora)
  /** Imagen → versiones de 1 bit para la impresora (576 y 384 puntos de ancho) y una vista previa en blanco y negro. */
  async function rasterize(src, size, threshold) {
    const img = new Image(); img.src = src; await img.decode();
    const f = T.LOGO_SIZES[size] || 0.6; const out = { raster: {} };
    for (const dots of [576, 384]) {
      const w = Math.max(8, Math.round((dots * f) / 8) * 8);
      const hh = Math.max(1, Math.min(600, Math.round((img.naturalHeight * w) / img.naturalWidth)));
      const cv = document.createElement('canvas'); cv.width = w; cv.height = hh;
      const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, hh); g.drawImage(img, 0, 0, w, hh);
      const px = g.getImageData(0, 0, w, hh);
      const bytes = new Uint8Array((w / 8) * hh);
      for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const lum = 0.299 * px.data[i] + 0.587 * px.data[i + 1] + 0.114 * px.data[i + 2];
        const black = lum < threshold;
        if (black) bytes[y * (w / 8) + (x >> 3)] |= 0x80 >> (x & 7);
        px.data[i] = px.data[i + 1] = px.data[i + 2] = black ? 0 : 255; px.data[i + 3] = 255;
      }
      let bin = ''; for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
      out.raster[dots] = { w, h: hh, data: btoa(bin) };
      if (dots === 576) { g.putImageData(px, 0, 0); out.preview = cv.toDataURL('image/png'); }
    }
    return out;
  }
  /** Imagen elegida → PNG/JPG de como mucho 800 puntos de ancho (para guardarla en la plantilla). */
  async function shrink(src) {
    const img = new Image(); img.src = src; await img.decode();
    const k = Math.min(1, 800 / img.naturalWidth);
    const cv = document.createElement('canvas'); cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/png');
  }
  const blobToData = (b) => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = ko; r.readAsDataURL(b); });
  const NEW_BLOCK = {
    logo: () => ({ type: 'logo', align: 'center', size: 'm', threshold: 150 }), text: () => ({ type: 'text', text: '', align: 'center', bold: false, big: false }),
    title: () => ({ type: 'title' }), info: () => ({ type: 'info', terminal: true, user: true }), lines: () => ({ type: 'lines', vat: true, section: false }),
    total: () => ({ type: 'total', big: false }), payments: () => ({ type: 'payments', change: true }), taxes: () => ({ type: 'taxes' }),
    footer: () => ({ type: 'footer' }), hr: () => ({ type: 'hr', char: '-' }), blank: () => ({ type: 'blank', n: 1 }),
  };
  const BLOCK_ICON = { logo: '🖼', text: '🔤', title: '🧾', info: '#', lines: '🛒', total: '€', payments: '💶', taxes: '%', footer: '⬇', hr: '—', blank: '␣' };
  function ticketDesigner() {
    let tpl = JSON.parse(JSON.stringify(cfg.ticket_template || T.DEFAULT_TEMPLATE));
    let sel = 0;
    const wSel = h('select', { 'aria-label': 'Papel de la vista previa', onchange: () => paintPrev() },
      [[48, '80 mm · 48 letras'], [42, '80 mm · 42 letras'], [32, '58 mm · 32 letras']].map(([v, l]) => h('option', { value: v, selected: v === TWIDTH }, l)));
    const list = h('div.tkd-list', { role: 'list' }); const props = h('div.tkd-props'); const prev = h('div.tkd-prev');
    // datos de otras partes (centro, empresa, otras apps): sus valores en el centro de esta caja, para la vista previa
    const varCache = {}; let fetching = false;
    const usedKeys = () => { const s = new Set(); for (const b of tpl.blocks) if (b.type === 'text') for (const m of String(b.text || '').matchAll(/\{((?:centro|empresa|app)\.[\w.]+|centro_direccion|centro_codigo)\}/gi)) s.add(m[1].toLowerCase()); return [...s]; };
    const loadVars = async () => {
      const miss = usedKeys().filter((k) => !(k in varCache));
      if (!miss.length || fetching) return;
      fetching = true;
      try { Object.assign(varCache, await api('/tpv/ticket-vars', { method: 'POST', body: { terminal_id: S.term && S.term.id, keys: miss } })); } catch { /* sin valor en la vista previa */ }
      miss.forEach((k) => { if (!(k in varCache)) varCache[k] = ''; });
      fetching = false; paintPrev();
    };
    const sampleT = () => ({ ...T.sample(cfg.company || {}), terminal_name: (S.term && S.term.name) || 'Mostrador', center_name: (S.term && S.term.center_name) || '',
      footer: (S.term && S.term.footer) || 'Gracias por su compra', vars: varCache });
    const paintPrev = () => { const width = Number(wSel.value); prev.innerHTML = `<style>${T.CSS}</style>${T.html(T.layout(tpl, sampleT(), { width }), { width })}`; loadVars(); };
    const summary = (b) => ({ text: (b.text || '').split('\n')[0] || '(vacío)', logo: b.img ? ({ s: 'pequeño', m: 'mediano', l: 'grande' }[b.size] || '') : 'sin imagen', hr: (b.char || '-').repeat(8), blank: `${b.n || 1}` }[b.type] || '');
    const move = (i, d) => (e) => { e.stopPropagation(); const j = i + d; if (j < 0 || j >= tpl.blocks.length) return; [tpl.blocks[i], tpl.blocks[j]] = [tpl.blocks[j], tpl.blocks[i]]; sel = j; paint(); };
    const del = (i) => (e) => { e.stopPropagation(); tpl.blocks.splice(i, 1); sel = Math.min(sel, tpl.blocks.length - 1); paint(); };
    const paintList = () => clear(list, tpl.blocks.map((b, i) => h('div.tkd-item', { role: 'listitem', class: i === sel ? 'on' : '', tabindex: 0, onclick: () => { sel = i; paint(); }, onkeydown: (e) => { if (e.key === 'Enter') { sel = i; paint(); } } },
      h('span.tkd-ico', BLOCK_ICON[b.type] || '•'), h('span.tkd-name', T.TYPES[b.type], h('span.muted.small', ` ${summary(b)}`)),
      h('span.tkd-btns', h('button.btn.icon.sm.ghost', { 'aria-label': 'Subir', title: 'Subir', disabled: i === 0, onclick: move(i, -1) }, '↑'),
        h('button.btn.icon.sm.ghost', { 'aria-label': 'Bajar', title: 'Bajar', disabled: i === tpl.blocks.length - 1, onclick: move(i, 1) }, '↓'),
        h('button.btn.icon.sm.ghost', { 'aria-label': `Quitar ${T.TYPES[b.type]}`, title: 'Quitar', onclick: del(i) }, '✕')))));
    const changed = () => { paintPrev(); paintList(); };
    const alignSel = (b) => h('select', { onchange: (e) => { b.align = e.target.value; changed(); } }, [['left', 'Izquierda'], ['center', 'Centrado'], ['right', 'Derecha']].map(([v, l]) => h('option', { value: v, selected: b.align === v }, l)));
    const check = (b, k, label, def = false) => h('label.check', h('input', { type: 'checkbox', checked: b[k] === undefined ? def : !!b[k], onchange: (e) => { b[k] = e.target.checked; changed(); } }), ` ${label}`);
    const field = (label, el) => h('div.field', h('label', label), el);
    function paintProps() {
      const b = tpl.blocks[sel];
      if (!b) return clear(props, h('p.muted', 'Añade un bloque con «＋ Añadir».'));
      const body = [];
      if (b.type === 'text') {
        const ta = h('textarea', { rows: 4, maxlength: 600, oninput: (e) => { b.text = e.target.value; changed(); } }); ta.value = b.text || '';
        const ins = (k) => { const p = ta.selectionStart ?? ta.value.length; ta.value = ta.value.slice(0, p) + `{${k}}` + ta.value.slice(ta.selectionEnd ?? p); b.text = ta.value; ta.focus(); changed(); };
        body.push(field('Texto (puede tener varios renglones)', ta),
          h('div.tkd-fields', h('span.muted.small', 'Poner un dato: '), Object.entries(T.FIELDS).map(([k, l]) => h('button.btn.sm.ghost', { type: 'button', title: l, onclick: () => ins(k) }, `{${k}}`))),
          (cfg.ticket_fields || []).length ? h('div.field', h('label', { for: 'tkd-more' }, 'Otro dato (del centro, de la empresa o de otra app)'),
            h('select', { id: 'tkd-more', onchange: (e) => { if (e.target.value) ins(e.target.value); e.target.value = ''; } },
              h('option', { value: '' }, 'Elige un dato para ponerlo en el texto…'),
              cfg.ticket_fields.map((g) => h('optgroup', { label: g.group }, g.items.map((it) => h('option', { value: it.key }, `${it.label}  {${it.key}}`)))))) : null,
          h('p.muted.small', 'Los datos del centro y de otras apps salen con los del centro de cada caja (de una app, su registro de ese centro). Un renglón con un dato que no está puesto (por ejemplo, «Tel. {centro.telefono}» en un centro sin teléfono) no sale. La vista previa usa el centro de la caja elegida.'),
          h('div.row', field('Alineación', alignSel(b)), check(b, 'bold', 'Negrita'), check(b, 'big', 'Letra grande')));
      } else if (b.type === 'logo') {
        const pv = h('div.tkd-logo', b.preview ? h('img', { src: b.preview, alt: 'Logotipo en blanco y negro' }) : h('span.muted.small', 'Sin imagen'));
        const redo = async () => { if (!b.img) return; Object.assign(b, await rasterize(b.img, b.size, b.threshold || 150)); paintProps(); changed(); };
        const setImg = async (src) => { try { b.img = await shrink(src); await redo(); } catch { toast('No se puede leer esa imagen', 'error'); } };
        const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true, onchange: async (e) => { const f = e.target.files[0]; if (f) setImg(await blobToData(f)); } });
        const fromCo = async () => {
          try { const r = await fetch(`/api/companies/${cfg.company_id}/logo`); if (!r.ok) throw new Error(); setImg(await blobToData(await r.blob())); }
          catch { toast('La empresa no tiene logotipo: súbelo en Administración › Empresas o elige una imagen', 'error'); }
        };
        const sizeSel = h('select', { onchange: (e) => { b.size = e.target.value; redo(); } }, [['s', 'Pequeño'], ['m', 'Mediano'], ['l', 'Todo el ancho']].map(([v, l]) => h('option', { value: v, selected: b.size === v }, l)));
        const thr = h('input', { type: 'range', min: 60, max: 220, step: 10, value: b.threshold || 150, 'aria-label': 'Intensidad', onchange: (e) => { b.threshold = Number(e.target.value); redo(); } });
        body.push(h('div.row', h('button.btn', { type: 'button', onclick: () => file.click() }, '📁 Elegir imagen'), h('button.btn', { type: 'button', onclick: fromCo }, '🏢 Usar el logo de la empresa'), file), pv,
          h('div.row', field('Tamaño', sizeSel), field('Alineación', alignSel(b)), field('Intensidad (más oscuro →)', thr)),
          h('p.muted.small', 'Las impresoras de tickets imprimen en blanco y negro: así se verá. Un logotipo sencillo, con fondo blanco, sale mejor.'));
      } else if (b.type === 'info') body.push(check(b, 'terminal', 'Terminal y centro', true), check(b, 'user', 'Quién atiende', true), h('p.muted.small', 'Siempre llevan el número del ticket y la fecha; las devoluciones, el ticket de la compra y el motivo.'));
      else if (b.type === 'lines') body.push(check(b, 'vat', 'IVA de cada línea', true), check(b, 'section', 'Sección de cada línea'));
      else if (b.type === 'total') body.push(check(b, 'big', 'Letra grande'));
      else if (b.type === 'payments') body.push(check(b, 'change', 'Entregado y cambio (en efectivo)', true));
      else if (b.type === 'hr') body.push(field('Raya', h('select', { onchange: (e) => { b.char = e.target.value; changed(); } }, [['-', '- - - -'], ['=', '= = = ='], ['*', '* * * *'], ['.', '. . . .']].map(([v, l]) => h('option', { value: v, selected: b.char === v }, l)))));
      else if (b.type === 'blank') body.push(field('Líneas en blanco', h('select', { onchange: (e) => { b.n = Number(e.target.value); changed(); } }, [1, 2, 3, 4, 5].map((n) => h('option', { value: n, selected: (b.n || 1) === n }, n)))));
      else if (b.type === 'footer') body.push(h('p.muted.small', 'El pie que tiene cada terminal (⚙ › Cambiar el terminal › «Pie del ticket»).'));
      else if (b.type === 'taxes') body.push(h('p.muted.small', 'Base, cuota y total de cada tipo de IVA del ticket.'));
      else body.push(h('p.muted.small', 'Este bloque no tiene opciones.'));
      clear(props, h('h4.tkd-h4', `${BLOCK_ICON[b.type] || ''} ${T.TYPES[b.type]}`), ...body);
    }
    const paint = () => { paintList(); paintProps(); paintPrev(); };
    const addSel = h('select', { 'aria-label': 'Añadir un bloque', onchange: (e) => {
      const k = e.target.value; e.target.value = ''; if (!k) return;
      const at = sel >= 0 ? sel + 1 : tpl.blocks.length; tpl.blocks.splice(at, 0, NEW_BLOCK[k]()); sel = at; paint();
    } }, h('option', { value: '' }, '＋ Añadir…'), Object.entries(T.TYPES).map(([k, l]) => h('option', { value: k }, l)));
    const payload = () => ({ blocks: tpl.blocks.filter((b) => b.type !== 'logo' || b.img) });
    const test = async () => {
      if (!S.term) return;
      if (!direct()) return printHtml(T.html(T.layout(payload(), sampleT(), { width: TWIDTH }), { width: TWIDTH }), 'Prueba del ticket');
      try { await hw('/tpv/ticket-template/test', { terminal_id: S.term.id, template: payload() }); toast('Ticket de prueba enviado a la impresora', 'ok'); } catch (e) { toastErr(e); }
    };
    const save = async () => {
      try {
        const r = await api('/tpv/ticket-template', { method: 'PUT', body: { template: payload() } });
        cfg.ticket_template = r.template; TPL = r.template; toast('Diseño del ticket guardado', 'ok'); m.close();
      } catch (e) { toastErr(e); }
    };
    const reset = async () => {
      if (!(await confirmDlg('¿Volver al diseño de serie? Se pierde el diseño propio (también el logotipo).', { ok: 'Volver al de serie' }))) return;
      tpl = JSON.parse(JSON.stringify(T.DEFAULT_TEMPLATE)); sel = 0; paint();
    };
    const m = modal({ title: '✏️ Diseño del ticket', size: 'lg', content: h('div.tkd',
      h('div.tkd-left', h('div.row', addSel, h('span.muted.small', 'Toca un bloque para cambiarlo; ↑ ↓ para moverlo.')), list, props),
      h('div.tkd-right', h('div.row', h('strong', 'Vista previa'), wSel), prev, h('p.muted.small', 'Es un ticket de ejemplo. Así sale por la impresora de tickets.'))),
    footer: [h('button.btn.ghost', { onclick: reset }, 'Volver al de serie'), h('button.btn', { onclick: test }, '🖨 Imprimir una prueba'), h('div.spacer'),
      h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: save }, 'Guardar')] });
    paint();
  }
  /** Opciones de la empresa: si vende donaciones (una empresa que compra y vende, no) y su color en el TPV. */
  function optionsForm() {
    const don = h('input', { type: 'checkbox', id: 'tpv-opt-don', checked: dons });
    const color = h('input', { type: 'color', id: 'tpv-opt-color', value: cfg.color || '#4f46e5', 'aria-label': 'Color de la empresa en el TPV' });
    const save = async () => {
      try { const r = await api('/tpv/options', { method: 'PUT', body: { donations: don.checked, color: color.value } }); cfg.donations = r.donations; cfg.color = r.color; toast('Opciones guardadas', 'ok'); } catch (e) { toastErr(e); }
    };
    return h('div.stack',
      h('h3.tpv-h3', `🏢 ${cfg.company.name || 'Esta empresa'} en el TPV`),
      h('label.check', don, ' Vende donaciones (lo vendido es donado o comprado, con el valor de la donación)'),
      h('p.muted.small', 'Quítalo en una empresa que compra y vende (por ejemplo, una cooperativa): todo lo que vende es comprado y no salen el origen ni el valor de la donación. Si los artículos tienen «Precio de compra», el Excel saca el coste y el margen.'),
      h('div.row', h('label', { for: 'tpv-opt-color' }, 'Color en el TPV '), color, h('span.muted.small', 'Para distinguirla cuando en un puesto se vende por dos empresas.'), h('div.spacer'),
        h('button.btn.primary', { onclick: save }, 'Guardar')));
  }
  function vatForm() {
    const rows = h('tbody');
    const addRow = (r = '', isDef = false) => {
      const rate = h('input.tpv-acc', { value: r === '' ? '' : qtyText(r), inputmode: 'decimal', maxlength: 5, 'aria-label': 'Tipo de IVA (%)', placeholder: '21' });
      const def = h('input', { type: 'radio', name: 'tpv-vat-def', checked: isDef, 'aria-label': 'Es el que sale marcado' });
      const tr = h('tr', h('td', h('div.tpv-cashrow', rate, h('span', '%'))), h('td', h('label.check', def, ' Marcado al vender')),
        h('td', h('button.btn.icon.sm', { type: 'button', 'aria-label': 'Quitar este tipo de IVA', onclick: () => tr.remove() }, '✕')));
      tr.read = () => ({ rate: C.parseAmount(rate.value), def: def.checked, empty: !rate.value.trim() });
      rows.append(tr);
    };
    const vc = vatCfg();
    vc.rates.forEach((r) => addRow(r, r === vc.default));
    const save = async () => {
      const list = [...rows.children].map((tr) => tr.read()).filter((x) => !x.empty);
      if (list.some((x) => !Number.isFinite(x.rate))) return toast('Revisa los tipos de IVA', 'error');
      const d = list.find((x) => x.def);
      try { cfg.vat = await api('/tpv/vat', { method: 'PUT', body: { rates: list.map((x) => x.rate), default: d ? d.rate : list[0] && list[0].rate } }); toast('Tipos de IVA guardados', 'ok'); } catch (e) { toastErr(e); }
    };
    return h('div.stack',
      h('h3.tpv-h3', 'Tipos de IVA'),
      h('p.muted.small', 'Los que se pueden elegir al vender. El marcado es el que sale puesto en cada línea; después de cada línea vuelve a él. Los precios llevan el IVA incluido.'),
      h('table.tpv-table.tpv-sectable', h('thead', h('tr', h('th', 'IVA'), h('th', 'Al vender'), h('th'))), rows),
      h('div.row', h('button.btn', { type: 'button', onclick: () => addRow() }, '＋ Añadir tipo de IVA'), h('div.spacer'), h('button.btn.primary', { onclick: save }, 'Guardar tipos de IVA')));
  }
  function sectionsForm() {
    const rows = h('tbody');
    const COLORS = ['#64748b', '#2563eb', '#16a34a', '#d97706', '#db2777', '#7c3aed', '#0891b2', '#dc2626'];
    const addRow = (x = {}) => {
      const name = h('input', { value: x.name || '', maxlength: 40, 'aria-label': 'Nombre de la sección', placeholder: 'Por ejemplo: Ropa' });
      const color = h('input', { type: 'color', value: x.color || COLORS[rows.children.length % COLORS.length], 'aria-label': 'Color' });
      const origin = h('select', { 'aria-label': 'Origen de lo que se vende en la sección' }, [['donado', '🎁 Donado'], ['comprado', '🛍 Comprado']].map(([v, l]) => h('option', { value: v, selected: (x.origin === 'comprado' ? 'comprado' : 'donado') === v }, l)));
      const tr = h('tr', h('td', name), h('td', color), dons ? h('td', origin) : null, h('td', h('button.btn.icon.sm', { type: 'button', 'aria-label': 'Quitar la sección', onclick: () => tr.remove() }, '✕')));
      tr.read = () => ({ name: name.value.trim(), color: color.value, origin: origin.value });
      rows.append(tr);
    };
    sections().forEach(addRow);
    const save = async () => {
      try { cfg.sections = await api('/tpv/sections', { method: 'PUT', body: { sections: [...rows.children].map((tr) => tr.read()).filter((x) => x.name) } }); toast('Secciones guardadas', 'ok'); } catch (e) { toastErr(e); }
    };
    return h('div.stack',
      h('h3.tpv-h3', 'Secciones de la registradora'),
      h('p.muted.small', 'Son las teclas grandes con las que se apunta lo que se vende (como los departamentos de una caja registradora). Con una sola («Otros»), se ve un único botón «Añadir al ticket».'),
      dons ? h('p.muted.small', '«Origen»: lo que se vende con la registradora es donado, salvo en las secciones marcadas como compradas. Sale en el Excel (hoja «Donado y comprado») y se puede cambiar en cada línea del ticket.') : null,
      h('table.tpv-table.tpv-sectable', h('thead', h('tr', h('th', 'Sección'), h('th', 'Color'), dons ? h('th', 'Origen') : null, h('th'))), rows),
      h('div.row', h('button.btn', { type: 'button', onclick: () => addRow() }, '＋ Añadir sección'), h('div.spacer'), h('button.btn.primary', { onclick: save }, 'Guardar secciones')));
  }
  function terminalDlg(t, after) {
    const name = h('input', { id: 'tt-name', value: t ? t.name : '', maxlength: 100, placeholder: 'Por ejemplo: Tienda, Cafetería…' });
    const serie = h('input', { id: 'tt-serie', value: t ? t.serie : '', maxlength: 8, disabled: !!t, placeholder: 'T1', style: { textTransform: 'uppercase' } });
    const center = h('select', { id: 'tt-center', disabled: !!t },
      cfg.can_config_without_center || (t && !t.center_id) ? h('option', { value: '' }, '— Todos los centros —') : null,
      cfg.config_centers.map((c) => h('option', { value: c.id, selected: t && t.center_id === c.id }, c.name)));
    const footer = h('textarea', { id: 'tt-footer', rows: 2, maxlength: 500, placeholder: 'Gracias por su compra · Horario…' }); footer.value = t ? t.footer || '' : '';
    const active = h('input', { type: 'checkbox', id: 'tt-active', checked: t ? !!t.active : true });
    // caja de otra empresa en el mismo puesto (se cambia de empresa con un toque y se cierra con un solo cajón)
    const pairSel = h('select', { id: 'tt-pair' }, h('option', { value: '' }, '— Ninguna —'),
      t && t.pair ? h('option', { value: t.pair.id, selected: true }, `${t.pair.company_name} · ${t.pair.name}`) : null);
    const pairBox = h('div.stack', h('h3.tpv-h3', '⇄ Otra empresa en el mismo puesto'),
      h('p.muted.small', 'Si en este puesto se vende a veces por otra empresa, empareja esta caja con la de esa empresa (créala antes allí). En el TPV se cambia de empresa con un toque, cada una con sus tickets, y la caja se puede cerrar de una vez contando el cajón una sola vez.'),
      h('div.field', h('label', { for: 'tt-pair' }, 'Caja de la otra empresa'), pairSel));
    if (t) {
      api(`/tpv/pair-candidates?terminal=${t.id}`, { busy: false }).then((list) => {
        clear(pairSel, h('option', { value: '' }, '— Ninguna —'), list.map((x) => h('option', { value: x.id, selected: t.pair && t.pair.id === x.id },
          `${x.company_name} · ${x.name}${x.center_name ? ' (' + x.center_name + ')' : ''}${x.pair_id && x.pair_id !== t.id ? ' · ya emparejada con otra' : ''}`)));
        if (!list.length) pairBox.hidden = !t.pair;
      }).catch(() => { pairBox.hidden = !t.pair; });
    }
    // usuarios que venden en este terminal (ninguno marcado = todos los que tienen permiso)
    const chosen = new Set(t ? t.users || [] : []);
    const usersBox = h('div.tpv-users', h('span.muted.small', 'Cargando usuarios…'));
    let sellers = [];
    const paintUsers = () => {
      const cid = t ? t.center_id : (Number(center.value) || null);
      const list = sellers.filter((u) => chosen.has(u.id) || u.centers.includes(null) || !cid || u.centers.includes(cid));
      clear(usersBox, list.length ? list.map((u) => h('label.check', h('input', { type: 'checkbox', checked: chosen.has(u.id), onchange: (e) => { if (e.target.checked) chosen.add(u.id); else chosen.delete(u.id); } }), ` ${u.name}`, h('span.muted.small', ` ${u.email}`)))
        : h('span.muted.small', 'No hay usuarios con un rol que pueda vender en el TPV. Dalos de alta en Administración › Usuarios (por ejemplo, con el rol «TPV · Cajero/a»).'));
    };
    api('/tpv/users', { busy: false }).then((r) => { sellers = r; paintUsers(); }).catch((e) => clear(usersBox, h('span.warn.small', e.message)));
    center.addEventListener('change', paintUsers);
    // impresora de tickets y cajón
    const p0 = (t && t.printer) || { mode: 'browser', host: '', port: 9100, width: 48, codepage: 'pc858', drawer: 'cash', drawer_code: '27,112,0,25,250', cut: true, baud: 9600 };
    const sel = (id, opts, v) => h('select', { id }, opts.map(([val, label]) => h('option', { value: val, selected: String(val) === String(v) }, label)));
    const mode = sel('tp-mode', [['network', 'Impresora de red (IP) · vale para tablet y PC (recomendada)'], ['serial', 'USB o serie · solo PC con Chrome o Edge'], ['browser', 'La instalada en el ordenador · con el diálogo de imprimir']], p0.mode);
    const host = h('input', { id: 'tp-host', value: p0.host || '', placeholder: '192.168.1.50', inputmode: 'decimal', maxlength: 15 });
    const port = h('input', { id: 'tp-port', value: p0.port || 9100, inputmode: 'numeric', maxlength: 5 });
    const width = sel('tp-width', [[48, '80 mm (48 letras)'], [42, '80 mm (42 letras)'], [32, '58 mm (32 letras)']], p0.width);
    const cp = sel('tp-cp', [['pc858', 'PC858 (acentos y €) · Epson y compatibles'], ['pc850', 'PC850 (acentos, € como EUR)'], ['ascii', 'Sin acentos']], p0.codepage);
    const drawer = sel('tp-drawer', [['cash', 'Al cobrar o devolver en efectivo'], ['always', 'En cada venta'], ['never', 'Nunca (solo con el botón «Cajón»)']], p0.drawer);
    const code = h('input', { id: 'tp-code', value: p0.drawer_code || '27,112,0,25,250', maxlength: 80, spellcheck: false });
    const cut = h('input', { type: 'checkbox', id: 'tp-cut', checked: p0.cut !== false });
    const baud = sel('tp-baud', [9600, 19200, 38400, 57600, 115200].map((b) => [b, `${b} baudios`]), p0.baud);
    const portInfo = h('span.muted.small');
    const paintPort = async () => { if (!('serial' in navigator)) return; const ps = await navigator.serial.getPorts(); portInfo.textContent = ps.length ? '✔ Puerto elegido en este ordenador' : 'Sin puerto elegido en este ordenador'; };
    const choosePort = async () => {
      if (!serialOk()) return toast(!('serial' in navigator) ? 'Este navegador no puede: usa Chrome o Edge' : 'Hay que entrar al ERP por https', 'error');
      try { await navigator.serial.requestPort(); paintPort(); } catch { /* cancelado */ }
    };
    const printerBody = () => ({ mode: mode.value, host: host.value.trim(), port: Number(port.value) || 9100, width: Number(width.value), codepage: cp.value, drawer: drawer.value, drawer_code: code.value.trim(), cut: cut.checked, baud: Number(baud.value) });
    const test = async (isDrawer) => {
      try { await hw(`/tpv/terminals/${t.id}/test`, { printer: printerBody(), drawer: isDrawer }); toast(isDrawer ? 'Orden de abrir el cajón enviada' : 'Página de prueba enviada', 'ok'); } catch (e) { toastErr(e); }
    };
    const netBox = h('div.tpv-form-row', h('div.field', h('label', { for: 'tp-host' }, 'IP de la impresora'), host), h('div.field', h('label', { for: 'tp-port' }, 'Puerto'), port));
    const serBox = h('div.stack', h('div.row', h('button.btn', { type: 'button', onclick: choosePort }, '🔌 Elegir el puerto'), portInfo), h('div.field', h('label', { for: 'tp-baud' }, 'Velocidad (solo serie RS-232)'), baud),
      !serialOk() ? h('p.warn.small', 'Este navegador no puede usar la impresora USB/serie: hace falta Chrome o Edge y entrar al ERP por https.') : null);
    const escBox = h('div.stack',
      h('div.tpv-form-row', h('div.field', h('label', { for: 'tp-width' }, 'Papel'), width), h('div.field', h('label', { for: 'tp-cp' }, 'Caracteres'), cp)),
      h('div.tpv-form-row', h('div.field', h('label', { for: 'tp-drawer' }, 'Abrir el cajón'), drawer), h('div.field', h('label', { for: 'tp-code' }, 'Código del cajón'), code)),
      h('p.muted.small', 'El cajón va enchufado a la impresora. El código de casi todas (Epson y compatibles) es 27,112,0,25,250 (ESC p). Si tu cajón va al segundo conector: 27,112,1,25,250. Otras marcas: 16,20,1,0,5 (DLE DC4). También vale en hexadecimal: 1B 70 00 19 FA.'),
      h('label.check', cut, ' Cortar el papel al acabar'),
      t ? h('div.row', h('button.btn', { type: 'button', onclick: () => test(false) }, '🖨 Imprimir una prueba'), h('button.btn', { type: 'button', onclick: () => test(true) }, '🗄 Probar el cajón'))
        : h('p.muted.small', 'Guarda el terminal y vuelve a abrirlo para probar la impresora y el cajón.'));
    const brBox = h('p.muted.small', 'En una tablet sale el diálogo de imprimir y no se puede abrir el cajón: usa una impresora de red. En un PC, se imprime con el diálogo del navegador. El cajón lo abre el controlador de la impresora: en Windows, Propiedades de la impresora › Preferencias › «Cajón portamonedas: abrir al imprimir». Para que no salga el diálogo de imprimir, abre Chrome con la opción --kiosk-printing.');
    const paintMode = () => { netBox.hidden = mode.value !== 'network'; serBox.hidden = mode.value !== 'serial'; escBox.hidden = mode.value === 'browser'; brBox.hidden = mode.value !== 'browser'; if (mode.value === 'serial') paintPort(); };
    mode.addEventListener('change', paintMode); paintMode();
    const save = async () => {
      try {
        if (t) await api(`/tpv/terminals/${t.id}`, { method: 'PUT', body: { name: name.value, footer: footer.value, active: active.checked, printer: printerBody(), users: [...chosen], pair_id: pairSel.value ? Number(pairSel.value) : null } });
        else await api('/tpv/terminals', { method: 'POST', body: { name: name.value, serie: serie.value, center_id: center.value || null, footer: footer.value, printer: printerBody(), users: [...chosen] } });
        m.close(); toast('Terminal guardado', 'ok'); after && after();
      } catch (e) { toastErr(e); }
    };
    const m = modal({ title: t ? `Terminal ${t.name}` : '＋ Nuevo terminal', size: 'md', content: h('div.stack.tpv-form',
      h('div.field', h('label', { for: 'tt-name' }, 'Nombre'), name),
      h('div.tpv-form-row', h('div.field', h('label', { for: 'tt-serie' }, 'Serie de los tickets'), serie), h('div.field', h('label', { for: 'tt-center' }, 'Centro'), center)),
      h('p.muted.small', t ? 'La serie y el centro no se cambian: ya hay tickets con ellos.' : 'Cada terminal numera sus tickets con su serie y el año: T1-2026-000001. Las devoluciones usan la serie seguida de R (T1R-…). No se puede cambiar después.'),
      h('div.field', h('label', { for: 'tt-footer' }, 'Pie del ticket'), footer),
      t ? h('label.check', active, ' Activo (se puede vender en él)') : null,
      h('h3.tpv-h3', '👥 Usuarios que venden en este terminal'),
      h('p.muted.small', 'Solo las personas marcadas ven este terminal y venden en él (también quien configura el TPV: si quieres usarlo, márcate). Un usuario puede estar en varios terminales.'),
      usersBox,
      h('h3.tpv-h3', '🖨 Impresora de tickets y cajón'),
      h('div.field', h('label', { for: 'tp-mode' }, 'Impresora'), mode), brBox, netBox, serBox, escBox,
      t ? pairBox : null),
    footer: [t ? h('button.btn.danger', { onclick: () => deleteTerminalDlg(t, () => { m.close(); after && after(); }) }, '🗑 Eliminar la caja') : null,
      h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: save }, 'Guardar')] });
    setTimeout(() => name.focus(), 30);
  }

  /** Eliminar una caja: pregunta si se guardan sus tickets (siguen en las consultas y el Excel) o se borra todo. */
  async function deleteTerminalDlg(t, done) {
    let u; try { u = await api(`/tpv/terminals/${t.id}/usage`); } catch (e) { return toastErr(e); }
    if (u.open) return toast(`La caja «${t.name}» está abierta: ciérrala antes de eliminarla`, 'error');
    const go = async (mode) => {
      if (mode === 'delete' && u.tickets && !(await confirmDlg(`Se borrarán para siempre los ${u.tickets} tickets de «${t.name}», sus cierres y sus cobros. Saldrán de las consultas y del Excel. Esto no se puede deshacer. ¿Seguro?`, { ok: 'Borrar todo', danger: true }))) return;
      try {
        const r = await api(`/tpv/terminals/${t.id}?tickets=${mode}`, { method: 'DELETE' });
        m.close(); toast(mode === 'keep' && r.tickets ? `Caja eliminada; se guardan sus ${r.tickets} tickets` : 'Caja eliminada', 'ok'); done && done();
      } catch (e) { toastErr(e); }
    };
    const fmt = (d) => String(d || '').slice(0, 10).split('-').reverse().join('/');
    const m = modal({ title: `🗑 Eliminar la caja «${t.name}»`, size: 'sm', content: h('div.stack.tpv-del',
      u.tickets ? [
        h('p', `Tiene ${u.tickets} ${u.tickets === 1 ? 'ticket' : 'tickets'}${u.returns ? ` (${u.returns} de ${u.returns === 1 ? 'ellos devolución' : 'ellos devoluciones'})` : ''}, ${u.first === u.last ? `del ${fmt(u.first)}` : `del ${fmt(u.first)} al ${fmt(u.last)}`}, y ${u.sessions} ${u.sessions === 1 ? 'cierre' : 'cierres'} de caja. ¿Qué hacemos con ellos?`),
        h('button.btn.primary.tpv-del-opt', { id: 'tpv-del-keep', onclick: () => go('keep') }, h('strong', '📦 Eliminar la caja y guardar sus tickets'),
          h('span.small', 'Recomendado. La caja ya no sale en el TPV, pero sus tickets, cierres y cobros siguen en las consultas y en el Excel. Su serie no se puede volver a usar.')),
        u.can_delete_all ? h('button.btn.danger.tpv-del-opt', { id: 'tpv-del-all', onclick: () => go('delete') }, h('strong', '🗑 Eliminar la caja y todos sus tickets'),
          h('span.small', 'Solo para cajas de prueba o creadas por error: borrar ventas ya cobradas no está permitido en una caja real. Se borran también sus tickets, cierres y cobros. No se puede deshacer. Las existencias de los artículos no se tocan.'))
          : h('p.muted.small', 'Borrar la caja con sus tickets solo lo puede hacer el super administrador (para cajas de prueba).')]
        : [h('p', 'No tiene ningún ticket. Se eliminará la caja.'),
          h('button.btn.danger', { id: 'tpv-del-all', onclick: () => go('delete') }, '🗑 Eliminar la caja')]),
    footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar')] });
  }

  // pantalla completa: el TPV se abre así (sin menú); en este dispositivo se recuerda si se quita con ⛶.
  // El navegador solo deja ponerla a pantalla completa tras tocar algo: se hace con el primer toque o tecla.
  const goFull = () => { if (!document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {}); };
  function toggleFull() {
    const on = !(document.body.classList.contains('tpv-focus') && document.fullscreenElement);
    ls.set('tpvFull', on);
    document.body.classList.toggle('tpv-focus', on);
    if (on) goFull();
    if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  const firstTouch = (e) => {
    document.removeEventListener('pointerdown', firstTouch, true); document.removeEventListener('keydown', firstTouch, true);
    if (!root.isConnected || !document.body.classList.contains('tpv-focus')) return;
    if (e.target && e.target.closest && e.target.closest('[aria-label="Pantalla completa"]')) return; // ese botón ya decide
    goFull();
  };
  if (ls.get('tpvFull', true)) {
    document.body.classList.add('tpv-focus');
    document.addEventListener('pointerdown', firstTouch, true); document.addEventListener('keydown', firstTouch, true);
  }
  // al salir del TPV (otra página) se quita el modo foco
  const off = () => { if (!location.hash.startsWith('#/app/tpv')) { document.body.classList.remove('tpv-focus'); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); document.removeEventListener('pointerdown', firstTouch, true); document.removeEventListener('keydown', firstTouch, true); window.removeEventListener('hashchange', off); document.removeEventListener('keydown', onKeydown); } };
  window.addEventListener('hashchange', off);

  // ---------- arranque (al final: todo lo anterior ya está definido)
  const wanted = ls.get(`tpvTerminal:${coKey}`);
  S.term = usable.find((t) => t.id === wanted) || usable.find((t) => t.can.sell) || usable[0];
  await loadTerminal();
}
