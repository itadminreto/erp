// TPV: pantalla de venta táctil (artículos con foto o color por familias, lector de códigos de barras, artículo libre),
// cobro (efectivo con cambio, tarjeta, Bizum o mixto), ticket de 80 mm, devoluciones por línea, cierre de caja y
// exportación para la contabilidad. El servidor (server/tpv.js) recalcula y guarda todo; aquí solo se enseña.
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
    <tr class="sub"><td>${qtyText(Math.abs(l.qty))} × ${money(l.price, false)}${Number(l.discount) ? ` −${qtyText(l.discount)}%` : ''}</td><td class="r">${qtyText(l.vat)}%</td><td class="r">${money(l.total, false)}</td></tr>`).join('');
  const taxes = t.taxes.map((x) => `<tr><td>${qtyText(x.rate)} %</td><td class="r">${money(x.base, false)}</td><td class="r">${money(x.tax, false)}</td></tr>`).join('');
  const pays = t.payments.map((p) => `<tr><td>${esc(C.METHODS[p.method] || p.method)}</td><td class="r">${money(p.amount, false)}</td></tr>`
    + (p.given !== null && p.given !== undefined ? `<tr><td>Entregado</td><td class="r">${money(p.given, false)}</td></tr><tr><td>Cambio</td><td class="r">${money(p.change_given, false)}</td></tr>` : '')).join('');
  return `<div class="tk">
    <div class="c b big">${esc(co.name || '')}</div>
    ${co.cif ? `<div class="c">NIF ${esc(co.cif)}</div>` : ''}${co.address ? `<div class="c">${esc(co.address)}</div>` : ''}${co.phone ? `<div class="c">Tel. ${esc(co.phone)}</div>` : ''}
    <div class="hr"></div>
    <div class="c b">${ret ? 'FACTURA RECTIFICATIVA (SIMPLIFICADA)' : 'FACTURA SIMPLIFICADA'}</div>
    <div class="row"><span>Nº ${esc(t.code)}</span><span>${esc(dt(t.issued_at))}</span></div>
    ${ret ? `<div>Rectifica a: ${esc(t.original_code || '')}${t.original_issued_at ? ` (${esc(dt(t.original_issued_at).split(',')[0])})` : ''}</div>${t.reason ? `<div>Motivo: ${esc(t.reason)}</div>` : ''}` : ''}
    <div class="row"><span>${esc(t.terminal_name || '')}${t.center_name ? ' · ' + esc(t.center_name) : ''}</span><span>${esc(t.user_name || '')}</span></div>
    <div class="hr"></div>
    <table>${rows}</table>
    <div class="hr"></div>
    <div class="row b big"><span>${ret ? 'TOTAL DEVUELTO' : 'TOTAL'}</span><span>${money(t.total)}</span></div>
    <table class="tx"><tr class="h"><td>IVA</td><td class="r">Base</td><td class="r">Cuota</td></tr>${taxes}</table>
    <div class="hr"></div>
    <table>${pays}</table>
    <div class="hr"></div>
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

function closingHtml(s, term, company) {
  const m = s.summary;
  const rows = (pairs) => pairs.map(([a, b]) => `<div class="row"><span>${a}</span><span>${b}</span></div>`).join('');
  return `<div class="tk"><div class="c b big">${esc(company.name || '')}</div><div class="c b">CIERRE DE CAJA</div><div class="hr"></div>
    ${rows([['Terminal', esc(term.name)], ['Apertura', `${esc(dt(s.opened_at))}`], ['Cierre', esc(dt(s.closed_at))], ['Cerrada por', esc(s.closed_by_name || '')]])}
    <div class="hr"></div>${rows([['Ventas', `${m.sales} · ${money(m.sales_total)}`], ['Devoluciones', `${m.returns} · ${money(m.returns_total)}`], ['<b>Total</b>', `<b>${money(m.total)}</b>`]])}
    <div class="hr"></div>${rows(Object.entries(m.methods).filter(([, v]) => v).map(([k, v]) => [esc(C.METHODS[k]), money(v)]))}
    <div class="hr"></div><table class="tx"><tr class="h"><td>IVA</td><td class="r">Base</td><td class="r">Cuota</td></tr>${m.taxes.map((x) => `<tr><td>${qtyText(x.rate)} %</td><td class="r">${money(x.base, false)}</td><td class="r">${money(x.tax, false)}</td></tr>`).join('')}</table>
    <div class="hr"></div>${rows([['Fondo inicial', money(m.opening_cash)], ['Efectivo esperado', money(m.expected_cash)], ['Efectivo contado', money(m.counted_cash)], ['<b>Descuadre</b>', `<b>${money(m.difference)}</b>`]])}
    ${s.notes ? `<div class="hr"></div><div>${esc(s.notes)}</div>` : ''}</div>`;
}

// ------------------------------------------------------------------------------------------------ pantalla
export async function renderTpv(root) {
  let cfg;
  try { cfg = await api('/tpv/config'); } catch (e) { clear(root, h('div.empty', e.message)); return; }
  const coKey = state.companyId || 0;
  const S = { term: null, session: null, articles: [], family: '', q: '', cart: [], sel: -1, last: null };
  const famColor = (name) => {
    const f = cfg.families.find((x) => x.name === name);
    if (f && f.color) return f.color;
    const i = cfg.families.findIndex((x) => x.name === name);
    return PALETTE[(i >= 0 ? i : [...String(name)].reduce((a, ch) => a + ch.charCodeAt(0), 0)) % PALETTE.length];
  };
  const cartKey = () => `tpvCart:${coKey}:${S.term && S.term.id}`;
  const saveCart = () => ls.set(cartKey(), S.cart);

  const usable = cfg.terminals.filter((t) => t.active);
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
  const chargeBtn = h('button.btn.primary.tpv-charge', { onclick: () => charge() });
  const clearBtn = h('button.btn.tpv-clear', { title: 'Vaciar el ticket', onclick: async () => { if (S.cart.length && await confirmDlg('¿Vaciar el ticket? Se quitan todas las líneas.', { ok: 'Vaciar', danger: true })) { S.cart = []; S.sel = -1; saveCart(); paintTicket(); } } }, '🗑 Vaciar');
  const lastBtn = h('button.btn.ghost.sm', { hidden: true, onclick: () => S.last && printTicket(S.last) }, '🖨 Reimprimir el último');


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
      open && t.can.sell ? h('button.btn', { onclick: () => closeDlg() }, '🔒 Cerrar caja') : null,
      cfg.can.export ? h('button.btn', { onclick: () => exportDlg() }, '⬇ Exportar') : null,
      cfg.can.config ? h('button.btn.icon', { title: 'Terminales y cuentas contables', 'aria-label': 'Configurar el TPV', onclick: () => settingsDlg() }, '⚙') : null,
      h('button.btn.icon.desktop-only', { title: 'Pantalla completa', 'aria-label': 'Pantalla completa', onclick: () => toggleFull() }, '⛶'));
    const catalog = h('section.tpv-cat', { 'aria-label': 'Artículos' }, h('div.tpv-searchrow', searchInp), famBar, grid);
    const ticket = h('section.tpv-ticket', { 'aria-label': 'Ticket' },
      h('div.tpv-ticket-head', h('h2', 'Ticket'), h('div.spacer'), lastBtn), linesBox, totBox,
      h('div.tpv-actions', clearBtn, chargeBtn));
    const body = h('div.tpv-body', catalog, ticket);
    if (!t.can.sell) clear(root, h('div.tpv', bar, h('div.card.empty.tpv-empty', h('p', 'Puedes consultar este terminal, pero no vender en él.'))));
    else if (!open) clear(root, h('div.tpv', bar, openCard()));
    else clear(root, h('div.tpv', bar, body));
    if (t.can.sell && open) { paintFams(); paintGrid(); paintTicket(); focusSearch(); }
  }
  const focusSearch = () => { if (matchMedia('(pointer: fine)').matches && !document.querySelector('.modal-bg')) searchInp.focus(); };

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
    const free = h('button.tpv-tile.tpv-free', { onclick: () => freeDlg() }, h('span.tpv-tile-img', '＋'), h('span.tpv-tile-name', 'Artículo libre'), h('span.tpv-tile-price', 'a mano'));
    clear(grid, free, list.map((a) => {
      const color = a.color || famColor(a.family);
      return h('button.tpv-tile', { style: { '--tc': color }, title: `${a.name}${a.code ? ' · ' + a.code : ''}`, onclick: () => { add(a); focusSearch(); } },
        a.photo ? h('img.tpv-tile-img', { src: a.photo, alt: '', loading: 'lazy' }) : h('span.tpv-tile-img', initials(a.name)),
        h('span.tpv-tile-name', a.name), h('span.tpv-tile-price', money(a.price)),
        a.stock !== null ? h('span.tpv-stock', { class: a.stock <= 0 ? 'out' : '' }, a.stock <= 0 ? 'Sin existencias' : `Quedan ${qtyText(a.stock)}`) : null);
    }), !list.length && S.articles.length ? h('p.muted.tpv-none', `Nada encontrado${S.q ? ` para «${S.q}»` : ''}.`) : null,
    !S.articles.length ? h('p.muted.tpv-none', 'No hay artículos a la venta. Añádelos en la aplicación «Artículos»; mientras, usa «Artículo libre».') : null);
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
          h('div.tpv-line-sub', `${qtyText(l.qty)} × ${money(l.price)}`, l.discount ? h('span.tpv-disc', ` −${qtyText(l.discount)} %`) : null, !l.article_id ? h('span.muted', ` · IVA ${qtyText(l.vat)} %`) : null)),
        h('div.tpv-line-qty', h('button.btn.icon.sm', { 'aria-label': `Una menos de ${l.description}`, onclick: step(-1) }, '−'), h('span', qtyText(l.qty)),
          h('button.btn.icon.sm', { 'aria-label': `Una más de ${l.description}`, onclick: step(1) }, '+')),
        h('div.tpv-line-tot', money(tot)));
    }) : h('div.tpv-empty-ticket', h('span', { 'aria-hidden': 'true' }, '🛒'), h('p', 'Toca un artículo o pasa su código de barras')));
    const t = C.totals(S.cart);
    clear(totBox, t.taxes.length > 1 || (t.taxes[0] && t.taxes[0].rate) ? h('div.tpv-taxes', t.taxes.map((x) => h('span', `IVA ${qtyText(x.rate)} %: ${money(x.tax)}`))) : null,
      h('div.tpv-total', h('span', 'Total'), h('strong', { 'aria-live': 'polite' }, money(t.total))));
    chargeBtn.disabled = !S.cart.length; clearBtn.disabled = !S.cart.length;
    chargeBtn.textContent = S.cart.length ? `Cobrar ${money(t.total)}` : 'Cobrar';
    lastBtn.hidden = !S.last;
    const sel = linesBox.querySelector('.sel'); if (sel) sel.scrollIntoView({ block: 'nearest' });
  }

  function lineDlg(i) {
    const l = S.cart[i]; S.sel = i;
    const qty = amountInput({ id: 'tl-qty', value: qtyText(l.qty) });
    const price = amountInput({ id: 'tl-price', value: money(l.price, false) });
    const disc = amountInput({ id: 'tl-disc', value: l.discount ? qtyText(l.discount) : '' , placeholder: '0' });
    const desc = h('input', { id: 'tl-desc', value: l.description, maxlength: 200 });
    const vat = h('select', { id: 'tl-vat' }, C.VAT_RATES.map((r) => h('option', { value: r, selected: r === Number(l.vat) }, `${r} %`)));
    const preview = h('div.tpv-preview');
    const upd = () => { const tmp = { qty: num(qty), price: num(price), discount: num(disc) || 0 }; preview.textContent = Number.isFinite(tmp.qty) && Number.isFinite(tmp.price) ? `Importe: ${money(C.lineTotal(tmp))}` : ''; };
    [qty, price, disc].forEach((x) => x.addEventListener('input', upd)); upd();
    const save = () => {
      const q = num(qty), p = num(price), d = disc.value.trim() ? num(disc) : 0;
      if (!(q > 0)) return toast('La cantidad tiene que ser mayor que 0', 'error');
      if (!(p >= 0)) return toast('Precio no válido', 'error');
      if (!(d >= 0 && d <= 100)) return toast('El descuento va de 0 a 100 %', 'error');
      Object.assign(l, { qty: C.r3(q), price: r2(p), discount: r2(d) });
      if (!l.article_id) { l.description = desc.value.trim() || l.description; l.vat = Number(vat.value); }
      saveCart(); paintTicket(); m.close();
    };
    const m = modal({ title: l.description, size: 'sm',
      content: h('div.stack.tpv-form',
        !l.article_id ? h('div.field', h('label', { for: 'tl-desc' }, 'Descripción'), desc) : null,
        h('div.tpv-form-row', h('div.field', h('label', { for: 'tl-qty' }, 'Cantidad'), qty), h('div.field', h('label', { for: 'tl-price' }, 'Precio (IVA incl.)'), price)),
        h('div.tpv-form-row', h('div.field', h('label', { for: 'tl-disc' }, 'Descuento %'), disc), !l.article_id ? h('div.field', h('label', { for: 'tl-vat' }, 'IVA'), vat) : h('div')),
        preview),
      footer: [h('button.btn.danger', { onclick: () => { S.cart.splice(i, 1); S.sel = -1; saveCart(); paintTicket(); m.close(); } }, '🗑 Quitar línea'), h('div.spacer'),
        h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: save }, 'Aceptar')],
      onClose: focusSearch });
    m.body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); save(); } });
    setTimeout(() => { qty.focus(); qty.select(); }, 30);
  }

  function freeDlg() {
    const desc = h('input', { id: 'tf-desc', maxlength: 200, placeholder: 'Por ejemplo: Arreglo de pantalón' });
    const price = amountInput({ id: 'tf-price', placeholder: '0,00' });
    const qty = amountInput({ id: 'tf-qty', value: '1' });
    const vat = h('select', { id: 'tf-vat' }, C.VAT_RATES.map((r) => h('option', { value: r, selected: r === (ls.get('tpvFreeVat', 21)) }, `${r} %`)));
    const save = () => {
      const p = num(price), q = num(qty);
      if (!desc.value.trim()) { desc.focus(); return toast('Escribe qué es', 'error'); }
      if (!(p >= 0)) { price.focus(); return toast('Escribe el precio', 'error'); }
      if (!(q > 0)) return toast('La cantidad tiene que ser mayor que 0', 'error');
      ls.set('tpvFreeVat', Number(vat.value));
      S.cart.push({ article_id: null, description: desc.value.trim(), qty: C.r3(q), price: r2(p), discount: 0, vat: Number(vat.value) });
      S.sel = S.cart.length - 1; saveCart(); paintTicket(); m.close();
    };
    const m = modal({ title: '＋ Artículo libre', size: 'sm',
      content: h('div.stack.tpv-form', h('p.muted.small', 'Para lo que no está en el catálogo.'),
        h('div.field', h('label', { for: 'tf-desc' }, 'Descripción'), desc),
        h('div.tpv-form-row', h('div.field', h('label', { for: 'tf-price' }, 'Precio (IVA incl.)'), price), h('div.field', h('label', { for: 'tf-qty' }, 'Cantidad'), qty)),
        h('div.field', h('label', { for: 'tf-vat' }, 'IVA'), vat)),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: save }, 'Añadir al ticket')],
      onClose: focusSearch });
    m.body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); save(); } });
  }

  // ---------- cobro
  function charge() {
    if (!S.cart.length) return;
    const total = C.totals(S.cart).total;
    let method = 'efectivo'; let split = false;
    const given = amountInput({ id: 'tc-given', placeholder: money(total, false), 'aria-label': 'Dinero entregado' });
    const changeEl = h('div.tpv-change', { 'aria-live': 'polite' });
    const methodBtns = h('div.tpv-methods', Object.keys(C.METHODS).map((k) => h('button.tpv-method', { type: 'button', dataset: { m: k }, onclick: () => { method = k; paintM(); } },
      h('span.tpv-method-ico', { 'aria-hidden': 'true' }, METHOD_ICON[k]), C.METHODS[k])));
    const quick = h('div.tpv-quick');
    const cashBox = h('div.tpv-cashbox', h('label', { for: 'tc-given' }, 'Entregado'), h('div.tpv-cashrow', given, h('span', '€')), quick, changeEl);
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
      methodBtns.hidden = split;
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
      try {
        const t = await api('/tpv/sales', { method: 'POST', body: { terminal_id: S.term.id, lines: S.cart.map(({ article_id, description, qty, price, discount, vat }) => ({ article_id, description, qty, price, discount, vat: article_id ? undefined : vat })), payments } });
        ls.set('tpvAutoPrint', printCb.checked);
        S.cart = []; S.sel = -1; S.last = t; saveCart(); m.close(); paintTicket();
        if (printCb.checked) printTicket(t);
        doneDlg(t);
        refreshArticles();
      } catch (e) { okBtn.disabled = false; toastErr(e); }
    }
    const m = modal({ title: `Cobrar ${money(total)}`, size: 'sm',
      content: h('div.stack.tpv-pay', h('div.tpv-pay-total', h('span', 'Total a cobrar'), h('strong', money(total))), methodBtns, cashBox, splitRows, splitLeft, splitBtn,
        h('label.check', printCb, ' Imprimir el ticket')),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Volver'), okBtn], onClose: focusSearch });
    m.body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); go(); } });
    paintM();
    setTimeout(() => given.focus(), 40);
  }
  function doneDlg(t) {
    const cash = t.payments.find((p) => p.given !== null && p.given !== undefined);
    const m = modal({ title: '✔ Cobrado', size: 'sm',
      content: h('div.tpv-done', h('div.tpv-done-code', `Ticket ${t.code}`),
        cash ? [h('div.tpv-done-lbl', 'Cambio a devolver'), h('div.tpv-done-big', money(cash.change_given))] : [h('div.tpv-done-lbl', 'Cobrado'), h('div.tpv-done-big', money(t.total))]),
      footer: [h('button.btn', { onclick: () => printTicket(t) }, '🖨 Imprimir'), h('div.spacer'), h('button.btn.primary', { onclick: () => m.close() }, 'Nuevo ticket')], onClose: focusSearch });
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
          if (ls.get('tpvAutoPrint', true)) printTicket(r);
          modal({ title: '✔ Devolución hecha', size: 'sm', content: h('div.tpv-done', h('div.tpv-done-code', `Ticket ${r.code} · rectifica ${t.code}`),
            h('div.tpv-done-lbl', `Devolver al cliente (${C.METHODS[meth.value]})`), h('div.tpv-done-big', money(-r.total))),
          footer: [h('button.btn', { onclick: () => printTicket(r) }, '🖨 Imprimir'), h('div.spacer')], onClose: focusSearch });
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
      footer: [h('button.btn', { onclick: () => printTicket(t) }, '🖨 Imprimir'), h('div.spacer'),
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
        printHtml(closingHtml(r, S.term, cfg.company), 'Cierre de caja');
        await loadTerminal();
      } catch (e) { toastErr(e); }
    };
    const m = modal({ title: '🔒 Cerrar la caja', size: 'sm', content: h('div.stack.tpv-close',
      kv('Ventas', `${m0.sales} · ${money(m0.sales_total)}`), kv('Devoluciones', `${m0.returns} · ${money(m0.returns_total)}`), kv('Total', money(m0.total), 'tot'),
      h('div.tpv-sep'), Object.entries(m0.methods).filter(([, v]) => v).map(([k, v]) => kv(`${METHOD_ICON[k]} ${C.METHODS[k]}`, money(v))),
      h('div.tpv-sep'), kv('Fondo inicial', money(m0.opening_cash)), kv('Efectivo que debería haber', money(m0.expected_cash), 'tot'),
      h('div.field', h('label', { for: 'tz-count' }, 'Efectivo contado en el cajón'), h('div.tpv-cashrow', counted, h('span', '€'))), diff,
      h('div.field', h('label', { for: 'tz-notes' }, 'Notas'), notes)),
    footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: go }, 'Cerrar la caja e imprimir')], onClose: focusSearch });
    setTimeout(() => counted.focus(), 40);
  }

  // ---------- exportar
  function exportDlg() {
    const from = h('input', { type: 'date', value: today(), 'aria-label': 'Desde' });
    const to = h('input', { type: 'date', value: today(), 'aria-label': 'Hasta' });
    const terms = cfg.terminals.filter((x) => x.can.export);
    const which = h('select', { 'aria-label': 'Terminal' }, h('option', { value: '' }, 'Todos los terminales'), terms.map((x) => h('option', { value: x.id }, x.name)));
    const get = (kind) => {
      const f = from.value || today(), t = to.value || f;
      if (t < f) return toast('La fecha «hasta» es anterior a «desde»', 'error');
      download(`/tpv/export/${kind}.csv?from=${f}&to=${t}${which.value ? '&terminal=' + which.value : ''}`, `tpv-${kind}.csv`).catch(toastErr);
    };
    const opt = (kind, icon, title, desc) => h('button.tpv-export', { onclick: () => get(kind) }, h('span.tpv-export-ico', { 'aria-hidden': 'true' }, icon), h('span', h('strong', title), h('span.muted.small', desc)));
    modal({ title: '⬇ Exportar para la contabilidad', size: 'md', content: h('div.stack',
      h('div.tpv-filter', h('label', 'Desde ', from), h('label', 'Hasta ', to), terms.length > 1 ? which : null),
      opt('asiento', '📒', 'Asiento contable', 'Un asiento por día: cobros por forma de pago al debe; ventas e IVA repercutido por tipo al haber. Con las cuentas de ⚙.'),
      opt('resumen', '📊', 'Resumen por serie (SII)', 'Por día y serie: primer y último ticket, número de tickets, base y cuota por tipo de IVA. Para el asiento resumen de facturas simplificadas.'),
      opt('tickets', '🧾', 'Detalle de tickets', 'Un renglón por ticket y tipo de IVA, con la forma de pago y a qué ticket rectifica cada devolución.'),
      h('p.muted.small', 'Ficheros CSV (separados por punto y coma, con coma decimal) que se abren con Excel o se importan en el programa de contabilidad.')) });
  }

  // ---------- configuración
  function settingsDlg() {
    const box = h('div.stack');
    const paintS = () => clear(box,
      h('h3.tpv-h3', 'Terminales (puntos de venta)'),
      h('table.tpv-table', h('thead', h('tr', h('th', 'Nombre'), h('th', 'Centro'), h('th', 'Serie'), h('th', 'Estado'), h('th'))),
        h('tbody', cfg.terminals.map((x) => h('tr', h('td', x.name), h('td', x.center_name || 'Todos'), h('td', h('code', x.serie), h('span.muted.small', ` · devoluciones ${x.serie}R`)),
          h('td', x.active ? 'Activo' : 'Desactivado'), h('td', x.can.config ? h('button.btn.sm', { onclick: () => terminalDlg(x, reload) }, 'Cambiar') : null))))),
      h('button.btn', { onclick: () => terminalDlg(null, reload) }, '＋ Nuevo terminal'),
      cfg.accounts ? accountsForm() : null);
    const reload = async () => { cfg = await api('/tpv/config'); paintS(); };
    paintS();
    modal({ title: '⚙ TPV: terminales y cuentas', size: 'lg', content: box, onClose: () => renderTpv(root) });
  }
  function accountsForm() {
    const a = cfg.accounts;
    const inp = (v, label) => h('input.tpv-acc', { value: v || '', 'aria-label': label, maxlength: 20, inputmode: 'numeric' });
    const meth = Object.fromEntries(Object.keys(C.METHODS).map((k) => [k, inp(a[k], `Cuenta de ${C.METHODS[k]}`)]));
    const ventas = Object.fromEntries(C.VAT_RATES.map((r) => [r, inp(a.ventas[r], `Cuenta de ventas al ${r} %`)]));
    const iva = Object.fromEntries(C.VAT_RATES.map((r) => [r, inp(a.iva[r], `Cuenta de IVA repercutido al ${r} %`)]));
    const save = async () => {
      const body = { ...Object.fromEntries(Object.entries(meth).map(([k, el]) => [k, el.value.trim()])),
        ventas: Object.fromEntries(Object.entries(ventas).map(([k, el]) => [k, el.value.trim()])), iva: Object.fromEntries(Object.entries(iva).map(([k, el]) => [k, el.value.trim()])) };
      try { cfg.accounts = await api('/tpv/accounts', { method: 'PUT', body }); toast('Cuentas guardadas', 'ok'); } catch (e) { toastErr(e); }
    };
    return h('div.stack',
      h('h3.tpv-h3', 'Cuentas para el asiento'),
      h('p.muted.small', 'Las del Plan General Contable de partida: 570 caja, 572 bancos, 700 ventas, 477 IVA repercutido. Pon las de vuestra contabilidad.'),
      h('div.tpv-accgrid', Object.keys(C.METHODS).map((k) => h('label', `${METHOD_ICON[k]} ${C.METHODS[k]}`, meth[k]))),
      h('table.tpv-table.tpv-acctable', h('thead', h('tr', h('th', 'IVA'), h('th', 'Ventas'), h('th', 'IVA repercutido'))),
        h('tbody', C.VAT_RATES.map((r) => h('tr', h('td', `${r} %`), h('td', ventas[r]), h('td', iva[r]))))),
      h('div', h('button.btn.primary', { onclick: save }, 'Guardar cuentas')));
  }
  function terminalDlg(t, after) {
    const name = h('input', { id: 'tt-name', value: t ? t.name : '', maxlength: 100, placeholder: 'Por ejemplo: Tienda, Cafetería…' });
    const serie = h('input', { id: 'tt-serie', value: t ? t.serie : '', maxlength: 8, disabled: !!t, placeholder: 'T1', style: { textTransform: 'uppercase' } });
    const center = h('select', { id: 'tt-center', disabled: !!t },
      cfg.can_config_without_center || (t && !t.center_id) ? h('option', { value: '' }, '— Todos los centros —') : null,
      cfg.config_centers.map((c) => h('option', { value: c.id, selected: t && t.center_id === c.id }, c.name)));
    const footer = h('textarea', { id: 'tt-footer', rows: 2, maxlength: 500, placeholder: 'Gracias por su compra · Horario…' }); footer.value = t ? t.footer || '' : '';
    const active = h('input', { type: 'checkbox', id: 'tt-active', checked: t ? !!t.active : true });
    const save = async () => {
      try {
        if (t) await api(`/tpv/terminals/${t.id}`, { method: 'PUT', body: { name: name.value, footer: footer.value, active: active.checked } });
        else await api('/tpv/terminals', { method: 'POST', body: { name: name.value, serie: serie.value, center_id: center.value || null, footer: footer.value } });
        m.close(); toast('Terminal guardado', 'ok'); after && after();
      } catch (e) { toastErr(e); }
    };
    const m = modal({ title: t ? `Terminal ${t.name}` : '＋ Nuevo terminal', size: 'sm', content: h('div.stack.tpv-form',
      h('div.field', h('label', { for: 'tt-name' }, 'Nombre'), name),
      h('div.tpv-form-row', h('div.field', h('label', { for: 'tt-serie' }, 'Serie de los tickets'), serie), h('div.field', h('label', { for: 'tt-center' }, 'Centro'), center)),
      h('p.muted.small', t ? 'La serie y el centro no se cambian: ya hay tickets con ellos.' : 'Cada terminal numera sus tickets con su serie y el año: T1-2026-000001. Las devoluciones usan la serie seguida de R (T1R-…). No se puede cambiar después.'),
      h('div.field', h('label', { for: 'tt-footer' }, 'Pie del ticket'), footer),
      t ? h('label.check', active, ' Activo (se puede vender en él)') : null),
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
  const off = () => { if (!location.hash.startsWith('#/app/tpv')) { document.body.classList.remove('tpv-focus'); window.removeEventListener('hashchange', off); } };
  window.addEventListener('hashchange', off);

  // ---------- arranque (al final: todo lo anterior ya está definido)
  const wanted = ls.get(`tpvTerminal:${coKey}`);
  S.term = usable.find((t) => t.id === wanted) || usable.find((t) => t.can.sell) || usable[0];
  await loadTerminal();
}
