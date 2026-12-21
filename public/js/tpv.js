// TPV: pantalla de venta pensada como una caja registradora (teclado numérico grande, teclas de sección y una descripción
// opcional), con los artículos dados de alta en otra pestaña y el lector de códigos de barras; cobro (efectivo con
// cambio, tarjeta, Bizum o mixto), ticket de 80 mm, devoluciones por línea, cierre de caja y exportación a Excel.
// El servidor (server/tpv.js) recalcula y guarda todo; aquí solo se enseña.
import { api, h, clear, toast, toastErr, modal, confirmDlg, state, download } from './core.js';
import C from './tpv-calc.js';

const { money, qtyText, r2 } = C;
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

// ------------------------------------------------------------------------------------------------ ticket impreso (80 mm)
export function ticketHtml(t) {
  const co = t.company || {};
  const ret = t.kind === 'return';
  const rows = t.lines.map((l) => `<tr><td colspan="3">${esc(l.description)}</td></tr>
    <tr class="sub"><td>${qtyText(Math.abs(l.qty))} × ${money(l.price, false)}${Number(l.discount) ? ` −${qtyText(l.discount)}%` : ''}</td><td class="r">IVA ${qtyText(l.vat)}%</td><td class="r">${money(l.total, false)}</td></tr>`).join('');
  const taxes = (t.taxes || []).map((x) => `<tr><td>${qtyText(x.rate)}%</td><td class="r">${money(x.base, false)}</td><td class="r">${money(x.tax, false)}</td><td class="r">${money(x.total, false)}</td></tr>`).join('');
  const pays = t.payments.map((p) => `<tr><td>${esc(C.METHODS[p.method] || p.method)}</td><td class="r">${money(p.amount, false)}</td></tr>`
    + (p.given !== null && p.given !== undefined ? `<tr><td>Entregado</td><td class="r">${money(p.given, false)}</td></tr><tr><td>Cambio</td><td class="r">${money(p.change_given, false)}</td></tr>` : '')).join('');
  return `<div class="tk">
    <div class="c b big">${esc(co.name || '')}</div>
    ${co.cif ? `<div class="c">NIF ${esc(co.cif)}</div>` : ''}${co.address ? `<div class="c">${esc(co.address)}</div>` : ''}${co.phone ? `<div class="c">Tel. ${esc(co.phone)}</div>` : ''}
    <div class="hr"></div>
    <div class="c b">${ret ? 'DEVOLUCIÓN' : 'TICKET'}</div>
    <div class="row"><span>Nº ${esc(t.code)}</span><span>${esc(dt(t.issued_at))}</span></div>
    ${ret ? `<div>Ticket de la compra: ${esc(t.original_code || '')}${t.original_issued_at ? ` (${esc(dt(t.original_issued_at).split(',')[0])})` : ''}</div>${t.reason ? `<div>Motivo: ${esc(t.reason)}</div>` : ''}` : ''}
    <div class="row"><span>${esc(t.terminal_name || '')}${t.center_name ? ' · ' + esc(t.center_name) : ''}</span><span>${esc(t.user_name || '')}</span></div>
    <div class="hr"></div>
    <table>${rows}</table>
    <div class="hr"></div>
    <div class="row b big"><span>${ret ? 'TOTAL DEVUELTO' : 'TOTAL'}</span><span>${money(t.total)}</span></div>
    <div class="hr"></div>
    <table>${pays}</table>
    <div class="hr"></div>
    ${taxes ? `<table class="tx"><tr class="h"><td>IVA</td><td class="r">Base</td><td class="r">Cuota</td><td class="r">Total</td></tr>${taxes}</table>` : ''}
    <div class="c small">IVA incluido${t.footer ? '<br>' + esc(t.footer).replace(/\n/g, '<br>') : ''}</div>
    <div class="c small">Ticket ${esc(t.code)}</div>
  </div>`;
}
const TICKET_CSS = `
  .tk { width: 72mm; font: 12px/1.35 ui-monospace, 'DejaVu Sans Mono', Menlo, Consolas, monospace; color: #000; }
  .tk .c { text-align: center; } .tk .b { font-weight: 700; } .tk .big { font-size: 14px; } .tk .small { font-size: 10px; margin-top: 4px; }
  .tk .hr { border-top: 1px dashed #000; margin: 5px 0; }
  .tk .row { display: flex; justify-content: space-between; gap: 6px; }
  .tk table { width: 100%; border-collapse: collapse; } .tk td { padding: 0; vertical-align: top; }
  .tk .r { text-align: right; white-space: nowrap; } .tk tr.sub td { padding-bottom: 3px; color: #222; }
  .tk .tx { margin-top: 4px; font-size: 11px; } .tk .tx .h td { border-bottom: 1px solid #000; }`;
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
async function hw(path, body = {}) {
  const r = await api(path, { method: 'POST', body, busy: false });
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
export async function renderTpv(root) {
  let cfg;
  try { cfg = await api('/tpv/config'); } catch (e) { clear(root, h('div.empty', e.message)); return; }
  const coKey = state.companyId || 0;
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

  // los terminales donde puede vender; si no vende en ninguno (consulta), todos los que ve
  const usable = cfg.terminals.filter((t) => t.active && t.can.sell).length ? cfg.terminals.filter((t) => t.active && t.can.sell) : cfg.terminals.filter((t) => t.active);
  if (!usable.length) return paintNoTerminal();

  async function loadTerminal() {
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
    clear(root, h('div.page-head', h('h1', '🛒 TPV')),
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

  // registradora: importe tecleado como en una caja (250 → 2,50 €), × para la cantidad, tecla de sección para apuntarlo
  const R = { raw: '', qty: 1, vat: vatCfg().default };
  const regDesc = h('input.tpv-regdesc', { id: 'tpv-desc', maxlength: 200, autocomplete: 'off', placeholder: 'Qué es (opcional): pantalón, libro, lámpara…', 'aria-label': 'Descripción (opcional)',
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
  const regAmount = () => (R.raw.length <= 7 ? Number(R.raw || '0') / 100 : NaN);
  function paintDisp() {
    clear(regDisp, R.qty !== 1 ? h('span.tpv-disp-qty', `${R.qty} ×`) : null,
      R.raw.length > 7 ? h('span.tpv-disp-code', `Código ${R.raw}`) : h('span.tpv-disp-amt', money(regAmount())));
  }
  function key(k) {
    if (k === '00' || /^\d$/.test(k)) { if (R.raw.length < 20) R.raw = (R.raw + k).replace(/^0+(?=\d)/, ''); if (R.raw === '0' || R.raw === '00') R.raw = ''; }
    else if (k === 'back') R.raw = R.raw.slice(0, -1);
    else if (k === 'C') { R.raw = ''; R.qty = 1; }
    else if (k === 'x') {
      const q = Number(R.raw || '0');
      if (!(q >= 1 && q <= 999)) { toast('Para varias unidades: escribe cuántas, pulsa × y luego el precio de una', ''); return; }
      R.qty = q; R.raw = '';
    }
    paintDisp();
  }
  const keypad = (onKey, withX = true) => h('div.tpv-keypad', { class: withX ? '' : 'nox' },
    (withX ? ['7', '8', '9', 'C', '4', '5', '6', 'x', '1', '2', '3', 'back', '0', '00'] : ['7', '8', '9', 'C', '4', '5', '6', 'back', '1', '2', '3', '00', '0']).map((k) => h('button.tpv-key', {
      type: 'button', class: { C: 'k-c', x: 'k-x', back: 'k-back', 0: 'k-0', '00': 'k-00' }[k] || '',
      'aria-label': { C: 'Borrar el importe', x: 'Por (cantidad)', back: 'Borrar la última cifra' }[k] || k, onclick: () => onKey(k) },
    { C: 'C', x: '×', back: '⌫' }[k] || k)));
  function addReg(sec) {
    const price = regAmount();
    if (!(price > 0)) { toast('Primero escribe el precio con los números', 'error'); return; }
    const desc = regDesc.value.trim();
    S.cart.push({ article_id: null, description: desc || sec.name, family: sec.name, qty: R.qty, price: r2(price), discount: 0, vat: R.vat });
    S.sel = S.cart.length - 1; R.raw = ''; R.qty = 1; R.vat = vatCfg().default; regDesc.value = '';
    saveCart(); paintTicket(); paintDisp(); paintVat();
  }
  /** Intro: si lo tecleado es el código de barras de un artículo, se añade; si no, el importe va a la primera sección. */
  function enter() {
    const art = R.raw && S.articles.find((a) => a.code && a.code === R.raw);
    if (art) { for (let i = 0; i < R.qty; i++) add(art); R.raw = ''; R.qty = 1; paintDisp(); return; }
    if (R.raw.length > 7) { toast(`No hay ningún artículo con el código ${R.raw}`, 'error'); R.raw = ''; paintDisp(); return; }
    addReg(sections()[0]);
  }
  function paintSections() {
    const list = sections();
    clear(sectBox, list.map((sec) => h('button.tpv-sect', { type: 'button', style: { '--sc': sec.color || '#64748b' }, onclick: () => addReg(sec) },
      h('span.tpv-sect-name', sec.name), list.length === 1 ? h('span.tpv-sect-hint', 'Añadir al ticket') : null)));
    sectBox.classList.toggle('one', list.length === 1);
  }
  // teclado físico en la registradora (y lector de códigos de barras, que teclea los números y pulsa Intro)
  function onKeydown(e) {
    if (!root.isConnected) { document.removeEventListener('keydown', onKeydown); return; }
    if (S.mode !== 'caja' || !S.session || document.querySelector('.modal-bg') || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if ((tag === 'input' || tag === 'textarea' || tag === 'select') && e.target !== regDesc) return;
    if (e.target === regDesc && !/^[0-9]$/.test(e.key) && e.key !== 'Enter') return;
    if (e.target === regDesc && /^[0-9]$/.test(e.key)) return; // en la descripción, los números se escriben
    if (/^[0-9]$/.test(e.key)) { e.preventDefault(); key(e.key); }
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
    const status = open ? h('span.chip.tpv-open', { title: `Abierta por ${S.session.opened_by_name || ''}` }, `● Caja abierta desde las ${hm(S.session.opened_at)}`) : h('span.chip.tpv-closed', '● Caja cerrada');
    const bar = h('div.tpv-bar',
      h('span.tpv-logo', { 'aria-hidden': 'true' }, '🛒'), termSel, status, h('div.spacer'),
      t.can.ret ? h('button.btn', { onclick: () => returnDlg() }, '↩ Devolución') : null,
      t.can.view ? h('button.btn', { onclick: () => ticketsDlg() }, '🧾 Tickets') : null,
      open && t.can.sell && direct() ? h('button.btn', { title: 'Abrir el cajón sin venta (queda apuntado)', onclick: openDrawer }, '🗄 Cajón') : null,
      open && t.can.sell ? h('button.btn', { onclick: () => closeDlg() }, '🔒 Cerrar caja') : null,
      cfg.can.export ? h('button.btn', { onclick: () => exportDlg() }, '⬇ Excel') : null,
      cfg.can.config ? h('button.btn.icon', { title: 'Terminales y secciones', 'aria-label': 'Configurar el TPV', onclick: () => settingsDlg() }, '⚙') : null,
      h('button.btn.icon.desktop-only', { title: 'Pantalla completa', 'aria-label': 'Pantalla completa', onclick: () => toggleFull() }, '⛶'));
    if (!S.articles.length) S.mode = 'caja';
    const tab = (mode, label) => h('button.tpv-mode', { type: 'button', class: S.mode === mode ? 'on' : '', 'aria-pressed': S.mode === mode ? 'true' : 'false',
      onclick: () => { S.mode = mode; ls.set('tpvMode', mode); paint(); } }, label);
    const modes = S.articles.length ? h('div.tpv-modes', tab('caja', '🔢 Registradora'), tab('arts', '🏷 Artículos')) : null;
    const left = S.mode === 'arts'
      ? h('section.tpv-cat', { 'aria-label': 'Artículos' }, modes, h('div.tpv-searchrow', searchInp), famBar, grid)
      : h('section.tpv-reg', { 'aria-label': 'Registradora' }, modes, regDesc, regDisp, vatBox, h('div.tpv-regmain', keypad(key), sectBox));
    const ticket = h('section.tpv-ticket', { 'aria-label': 'Ticket' },
      h('div.tpv-ticket-head', h('h2', 'Ticket'), h('div.spacer'), lastBtn), linesBox, totBox,
      h('div.tpv-paybtns', cashBtn, cardBtn), h('div.tpv-ticket-foot', clearBtn, h('div.spacer'), otherBtn));
    const body = h('div.tpv-body', left, ticket);
    if (!t.can.sell) clear(root, h('div.tpv', bar, h('div.card.empty.tpv-empty', h('p', 'Puedes consultar este terminal, pero no vender en él.'))));
    else if (!open) clear(root, h('div.tpv', bar, openCard()));
    else clear(root, h('div.tpv', bar, body));
    if (t.can.sell && open) { if (S.mode === 'arts') { paintFams(); paintGrid(); } else { paintSections(); paintDisp(); paintVat(); } paintTicket(); focusSearch(); }
  }
  const focusSearch = () => { if (S.mode === 'arts' && matchMedia('(pointer: fine)').matches && !document.querySelector('.modal-bg')) searchInp.focus(); };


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
    else { S.cart.push({ article_id: a.id, description: a.name, family: a.family, qty: 1, price: a.price, discount: 0, vat: a.vat }); S.sel = S.cart.length - 1; }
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
            h('span', { class: Number(l.vat) !== vatCfg().default ? 'tpv-linevat' : 'muted' }, ` · IVA ${qtyText(l.vat)} %`))),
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
    const preview = h('div.tpv-preview');
    const upd = () => { const tmp = { qty: num(qty), price: num(price), discount: num(disc) || 0 }; preview.textContent = Number.isFinite(tmp.qty) && Number.isFinite(tmp.price) ? `Importe: ${money(C.lineTotal(tmp))}` : ''; };
    [qty, price, disc].forEach((x) => x.addEventListener('input', upd)); upd();
    const save = () => {
      const q = num(qty), p = num(price), d = disc.value.trim() ? num(disc) : 0;
      if (!(q > 0)) return toast('La cantidad tiene que ser mayor que 0', 'error');
      if (!(p >= 0)) return toast('Precio no válido', 'error');
      if (!(d >= 0 && d <= 100)) return toast('El descuento va de 0 a 100 %', 'error');
      Object.assign(l, { qty: C.r3(q), price: r2(p), discount: r2(d) });
      if (!l.article_id) { const x = secs.find((y) => y.name === sect.value) || secs[0]; if (l.description === l.family) l.description = x.name; l.family = x.name; l.vat = Number(vat.value); l.description = desc.value.trim() || l.description; }
      saveCart(); paintTicket(); m.close();
    };
    const m = modal({ title: l.description, size: 'sm',
      content: h('div.stack.tpv-form',
        !l.article_id ? h('div.field', h('label', { for: 'tl-desc' }, 'Qué es'), desc) : null,
        h('div.tpv-form-row', h('div.field', h('label', { for: 'tl-qty' }, 'Cantidad'), qty), h('div.field', h('label', { for: 'tl-price' }, 'Precio (IVA incl.)'), price)),
        h('div.tpv-form-row', h('div.field', h('label', { for: 'tl-disc' }, 'Descuento %'), disc), !l.article_id ? h('div.field', h('label', { for: 'tl-vat' }, 'IVA'), vat) : h('div')),
        !l.article_id && secs.length > 1 ? h('div.field', h('label', { for: 'tl-sect' }, 'Sección'), sect) : null,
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
    const t = await api('/tpv/sales', { method: 'POST', body: { terminal_id: S.term.id, lines: S.cart.map(({ article_id, description, family, qty, price, discount, vat }) => ({ article_id, description, family: article_id ? undefined : family, qty, price, discount, vat: article_id ? undefined : vat })), payments } });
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
      if (k === '00' || /^\d$/.test(k)) { if (G.length < 7) G = (G + k).replace(/^0+(?=\d)/, ''); } else if (k === 'back') G = G.slice(0, -1); else if (k === 'C') G = '';
      given.value = G ? money(Number(G) / 100, false) : ''; paintM();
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
      footer: [h('button.btn', { onclick: () => reprint(t) }, '🖨 Imprimir'), h('div.spacer'), h('button.btn.primary', { onclick: () => m.close() }, 'Nuevo ticket')], onClose: focusSearch });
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
          footer: [h('button.btn', { onclick: () => reprint(r) }, '🖨 Imprimir'), h('div.spacer')], onClose: focusSearch });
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
  async function ticketView(id) {
    let t; try { t = await api('/tpv/tickets/' + id); } catch (e) { return toastErr(e); }
    const paper = h('div.tpv-paper'); paper.innerHTML = `<style>${TICKET_CSS}</style>${ticketHtml(t)}`;
    const termOfT = cfg.terminals.find((x) => x.id === t.terminal_id);
    const m = modal({ title: `Ticket ${t.code}`, size: 'sm', content: paper,
      footer: [h('button.btn', { onclick: () => reprint(t, true) }, '🖨 Imprimir'), h('div.spacer'),
        t.kind === 'sale' && S.term.can.ret && termOfT && t.lines.some((l) => l.returned < l.qty) && S.session ? h('button.btn.primary', { onclick: () => { m.close(); returnDlg(t); } }, '↩ Devolver líneas') : null] });
  }

  // ---------- cierre de caja
  async function closeDlg() {
    let s; try { s = await api(`/tpv/terminals/${S.term.id}/session`); } catch (e) { return toastErr(e); }
    if (!s) return loadTerminal();
    if (S.cart.length && !(await confirmDlg('Hay un ticket sin cobrar. ¿Cerrar la caja igualmente? El ticket se queda guardado para la próxima apertura.', { ok: 'Cerrar igualmente' }))) return;
    const m0 = s.summary;
    const counted = amountInput({ id: 'tz-count', placeholder: money(m0.expected_cash, false) });
    const diff = h('div.tpv-change', { 'aria-live': 'polite' });
    const notes = h('textarea', { id: 'tz-notes', rows: 2, placeholder: 'Si hay descuadre, explica por qué (opcional)' });
    const upd = () => { const v = num(counted); const d = r2(v - m0.expected_cash); diff.className = 'tpv-change' + (counted.value.trim() && d ? ' bad' : ''); diff.textContent = !counted.value.trim() ? '' : !Number.isFinite(v) ? 'Importe no válido' : d ? `Descuadre: ${money(d)}` : '✔ Cuadra'; };
    counted.addEventListener('input', upd);
    const kv = (a, b, cls = '') => h('div.tpv-kv', { class: cls }, h('span', a), h('strong', b));
    const go = async () => {
      const v = num(counted);
      if (!(v >= 0)) { counted.focus(); return toast('Cuenta el efectivo del cajón y escríbelo', 'error'); }
      try {
        const r = await api(`/tpv/sessions/${s.id}/close`, { method: 'POST', body: { counted_cash: v, notes: notes.value } });
        m.close(); toast('Caja cerrada', 'ok');
        if (direct()) hw(`/tpv/sessions/${r.id}/print`).catch((e) => toast(e.message, 'error'));
        else printHtml(closingHtml(r, S.term, cfg.company), 'Cierre de caja');
        await loadTerminal();
      } catch (e) { toastErr(e); }
    };
    const m = modal({ title: '🔒 Cerrar la caja', size: 'sm', content: h('div.stack.tpv-close',
      kv('Ventas', `${m0.sales} · ${money(m0.sales_total)}`), kv('Devoluciones', `${m0.returns} · ${money(m0.returns_total)}`), kv('Total', money(m0.total), 'tot'),
      h('div.tpv-sep'), Object.entries(m0.methods).filter(([, v]) => v).map(([k, v]) => kv(`${METHOD_ICON[k]} ${C.METHODS[k]}`, money(v))),
      h('div.tpv-sep'), kv('Fondo inicial', money(m0.opening_cash)), kv('Efectivo que debería haber', money(m0.expected_cash), 'tot'),
      direct() ? h('button.btn', { type: 'button', onclick: openDrawer }, '🗄 Abrir el cajón para contar') : null,
      h('div.field', h('label', { for: 'tz-count' }, 'Efectivo contado en el cajón'), h('div.tpv-cashrow', counted, h('span', '€'))), diff,
      h('div.field', h('label', { for: 'tz-notes' }, 'Notas'), notes)),
    footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: go }, 'Cerrar la caja e imprimir')], onClose: focusSearch });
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
      h('p.muted.small', 'El Excel lleva cuatro hojas: «Por terminal e IVA» (lo vendido y devuelto en cada terminal por tipo de IVA, con su base y su cuota, y los totales), «Por día y terminal» (número de tickets, ventas, devoluciones, total, lo cobrado en efectivo, tarjeta… y la base y el IVA de cada tipo), «Tickets» (uno por renglón) y «Líneas» (cada cosa vendida o devuelta, con su terminal, descripción, sección e IVA). Con él se hace el asiento.')) });
  }

  // ---------- configuración
  function settingsDlg() {
    const box = h('div.stack');
    const paintS = () => clear(box,
      h('h3.tpv-h3', 'Terminales (puntos de venta)'),
      h('table.tpv-table', h('thead', h('tr', h('th', 'Nombre'), h('th', 'Centro'), h('th', 'Serie'), h('th', 'Usuarios'), h('th', 'Estado'), h('th'))),
        h('tbody', cfg.terminals.map((x) => h('tr', h('td', x.name), h('td', x.center_name || 'Todos'), h('td', h('code', x.serie), h('span.muted.small', ` · devoluciones ${x.serie}R`)),
          h('td', (x.users || []).length ? `${x.users.length} ${x.users.length === 1 ? 'usuario' : 'usuarios'}` : h('span.muted', 'Todos')), h('td', x.active ? 'Activo' : 'Desactivado'), h('td', x.can.config ? h('button.btn.sm', { onclick: () => terminalDlg(x, reload) }, 'Cambiar') : null))))),
      h('button.btn', { onclick: () => terminalDlg(null, reload) }, '＋ Nuevo terminal'),
      vatForm(),
      sectionsForm());
    const reload = async () => { cfg = await api('/tpv/config'); paintS(); };
    paintS();
    modal({ title: '⚙ TPV: terminales, IVA y secciones', size: 'lg', content: box, onClose: () => renderTpv(root) });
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
      const tr = h('tr', h('td', name), h('td', color), h('td', h('button.btn.icon.sm', { type: 'button', 'aria-label': 'Quitar la sección', onclick: () => tr.remove() }, '✕')));
      tr.read = () => ({ name: name.value.trim(), color: color.value });
      rows.append(tr);
    };
    sections().forEach(addRow);
    const save = async () => {
      try { cfg.sections = await api('/tpv/sections', { method: 'PUT', body: { sections: [...rows.children].map((tr) => tr.read()).filter((x) => x.name) } }); toast('Secciones guardadas', 'ok'); } catch (e) { toastErr(e); }
    };
    return h('div.stack',
      h('h3.tpv-h3', 'Secciones de la registradora'),
      h('p.muted.small', 'Son las teclas grandes con las que se apunta lo que se vende (como los departamentos de una caja registradora). Con una sola («Otros»), se ve un único botón «Añadir al ticket».'),
      h('table.tpv-table.tpv-sectable', h('thead', h('tr', h('th', 'Sección'), h('th', 'Color'), h('th'))), rows),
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
        if (t) await api(`/tpv/terminals/${t.id}`, { method: 'PUT', body: { name: name.value, footer: footer.value, active: active.checked, printer: printerBody(), users: [...chosen] } });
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
      h('p.muted.small', 'Si no marcas a nadie, puede vender cualquiera con permiso en el TPV. Si marcas a alguien, solo esos (quien configura el TPV puede usar todos). Un usuario puede estar en varios terminales.'),
      usersBox,
      h('h3.tpv-h3', '🖨 Impresora de tickets y cajón'),
      h('div.field', h('label', { for: 'tp-mode' }, 'Impresora'), mode), brBox, netBox, serBox, escBox),
    footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: save }, 'Guardar')] });
    setTimeout(() => name.focus(), 30);
  }

  function toggleFull() {
    const on = !document.body.classList.contains('tpv-focus');
    document.body.classList.toggle('tpv-focus', on);
    if (on && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
    if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  // al salir del TPV (otra página) se quita el modo foco
  const off = () => { if (!location.hash.startsWith('#/app/tpv')) { document.body.classList.remove('tpv-focus'); window.removeEventListener('hashchange', off); document.removeEventListener('keydown', onKeydown); } };
  window.addEventListener('hashchange', off);

  // ---------- arranque (al final: todo lo anterior ya está definido)
  const wanted = ls.get(`tpvTerminal:${coKey}`);
  S.term = usable.find((t) => t.id === wanted) || usable.find((t) => t.can.sell) || usable[0];
  await loadTerminal();
}
