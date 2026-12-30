// Iconos de línea (Lucide, licencia ISC) en lugar de los emojis de la interfaz.
// Los emojis se ven distintos en cada sistema (Windows, Android, iPhone…); los iconos son iguales en todos y
// toman el color del texto. El código sigue escribiendo emojis en botones, menús y títulos: al pintarse la página,
// los que están en esta tabla se cambian por su icono. Lo que escribe el usuario (campos, textos, chat) no se toca.
// Los dibujos están en /icons/iconos.svg; para añadir uno: ponlo en la tabla y ejecuta `node scripts/iconos.js`.

// emoji → [icono, color opcional: ok | warn | danger]
// iconos:inicio
export const ICON_MAP = {
  '✔': ['check'], '✓': ['check'], '✔️': ['check'], '→': ['arrow-right'], '←': ['arrow-left'], '⇦': ['arrow-left'], '↑': ['arrow-up'], '↓': ['arrow-down'],
  '⚠': ['triangle-alert', 'warn'], '⚠️': ['triangle-alert', 'warn'], '✅': ['circle-check', 'ok'], '⛔': ['octagon-x', 'danger'], '🟢': ['circle-dot', 'ok'],
  '📄': ['file-text'], '📞': ['phone'], '✕': ['x'], '✖': ['x'], '🔔': ['bell'], '⬇': ['download'], '⬆': ['upload'], '🗑️': ['trash-2'], '🗑': ['trash-2'],
  '📷': ['camera'], '📸': ['camera'], '🖼': ['image'], '🖼️': ['image'], '⇄': ['arrow-left-right'], '⇆': ['arrow-left-right'], '↔': ['move-horizontal'],
  '📅': ['calendar'], '✉️': ['mail'], '✉': ['mail'], '🔒': ['lock'], '🔐': ['lock-keyhole'], '🔓': ['lock-open'], '🖨': ['printer'], '📋': ['clipboard-list'],
  '🏢': ['building-2'], '🔑': ['key-round'], '📎': ['paperclip'], '👁': ['eye'], '💾': ['save'], '📊': ['chart-column'], '📈': ['trending-up'],
  '⚙': ['settings'], '⚙️': ['settings'], '💬': ['message-circle'], '📁': ['folder'], '🗂': ['folders'], '🗂️': ['folders'], '👤': ['user'], '🧑': ['user'],
  '👥': ['users'], '👪': ['users'], '🧑‍🤝‍🧑': ['users'], '🧾': ['receipt-text'], '✍': ['pen-line'], '🖋': ['pen-line'], '↩': ['undo-2'], '↶': ['undo'], '↷': ['redo'],
  '☰': ['menu'], '↗': ['arrow-up-right'], '📡': ['wifi-off'], '🏠': ['house'], '📦': ['package'], '🚗': ['car'], '🚐': ['bus'], '🚚': ['truck'],
  '📤': ['send'], '✎': ['pencil'], '✏️': ['pencil'], '⏳': ['hourglass'], '🔍': ['search'], '🗄️': ['database'], '🗄': ['database'], '🔗': ['link'],
  '📕': ['book'], '📚': ['library'], '♿': ['accessibility'], '↺': ['rotate-ccw'], '↻': ['rotate-cw'], '🔄': ['refresh-cw'], '🔁': ['repeat'],
  '📍': ['map-pin'], '🌐': ['globe'], '🔌': ['plug'], '🔧': ['wrench'], '🛠': ['wrench'], '🏭': ['factory'], '🎲': ['dices'], '🚪': ['log-out'],
  '🛡️': ['shield'], '🛡': ['shield'], '💽': ['hard-drive'], '💳': ['credit-card'], '📱': ['smartphone'], '📲': ['smartphone'], '⚲': ['filter'],
  '🚨': ['siren'], '⏱': ['timer'], '🛟': ['life-buoy'], '🤝': ['handshake'], '🧩': ['puzzle'], '🕘': ['clock'], '🕑': ['history'], '🕒': ['clock'],
  '🖥': ['monitor'], '🖥️': ['monitor'], '🧯': ['fire-extinguisher'], '➕': ['plus'], '＋': ['plus'], '🪪': ['id-card'], '🎨': ['palette'],
  '🛢': ['fuel'], '☑': ['square-check'], '🏷': ['tag'], '☷': ['layout-grid'], '✥': ['move'], '⌨': ['keyboard'], '🩺': ['stethoscope'],
  '🧠': ['memory-stick'], '🧹': ['eraser'], '☁️': ['cloud'], '💡': ['lightbulb'], '📭': ['inbox'], '✋': ['hand'], '↳': ['corner-down-right'],
  '▦': ['square-kanban'], '📝': ['notebook-pen'], '💊': ['pill'], '⚖️': ['scale'], '⚖': ['scale'], '💥': ['zap'], '💶': ['euro'], '⋯': ['ellipsis'],
  '▾': ['chevron-down'], '▴': ['chevron-up'], '⤢': ['maximize-2'], '⤡': ['minimize-2'],
  '📮': ['mailbox'], '📰': ['newspaper'], '📂': ['folder-open'],
  '⠿': ['grip-vertical'], '🛒': ['shopping-cart'], '🗒': ['sticky-note'], '⏰': ['calendar-clock'], '≣': ['list'], '▣': ['layout-dashboard'], '◔': ['chart-pie'], '▥': ['chart-column'], '▤': ['chart-bar'], '🏪': ['store'], '👛': ['wallet'],
};
// iconos:fin

// nombre para los lectores de pantalla de los botones que solo tienen el icono (y no llevan title ni aria-label)
const NAMES = {
  '✕': 'Cerrar', '✖': 'Cerrar', '⋯': 'Más acciones', '👁': 'Mostrar u ocultar', '📋': 'Copiar', '🎲': 'Generar contraseña', '📤': 'Enviar',
  '🗑️': 'Borrar', '🗑': 'Borrar', '↗': 'Abrir enlace', '＋': 'Nuevo', '➕': 'Añadir', '✎': 'Editar', '✏️': 'Editar', '☰': 'Menú', '🖨': 'Imprimir',
  '⬇': 'Descargar', '⬆': 'Subir', '📷': 'Hacer foto', '📎': 'Adjuntar', '🔍': 'Buscar', '↻': 'Actualizar', '✔': 'Hecho', '✓': 'Hecho', '⚙': 'Ajustes',
  '⚙️': 'Ajustes', '↩': 'Deshacer', '⇄': 'Cambiar', '💾': 'Guardar', '🔗': 'Copiar enlace', '✍': 'Firmar',
};

const SPRITE = '/icons/iconos.svg';
const NS = 'http://www.w3.org/2000/svg';

/** Un icono suelto: <svg class="i"><use href="/icons/iconos.svg#nombre"></svg>. */
export function ico(name, tone = '') {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', `i${tone ? ' i-' + tone : ''}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `${SPRITE}#${name}`);
  svg.append(use);
  return svg;
}

// emojis de la tabla, de más largo a más corto (así «⚠️» gana a «⚠»)
const KEYS = Object.keys(ICON_MAP).sort((a, b) => b.length - a.length);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// (los emojis compuestos, como 🧑‍🤝‍🧑, se dejan tal cual: no se parten)
const LEAD = new RegExp(`^(\\s*)(${KEYS.map(esc).join('|')})\\uFE0F?(?![\\u200D\\u{1F3FB}-\\u{1F3FF}])\\s?`, 'u');
// dónde se cambian: controles y títulos de la interfaz (no los datos)
const WHERE = 'button, .btn, summary, label, a, [role=tab], [role=menuitem], h1, h2, h3, .app-ico, .ico, .dash-sec-ico, .kpi2-ico, .sys-tile-ico, .sys-sum-badge, .tab-ico, .chip, .tabs, .app-subtabs, .page-head, .dash-sec, .draft-banner';
// nunca: campos, textos escritos por el usuario (chat, avisos de texto libre)
const HARD = 'input, textarea, select, option, [contenteditable], .no-icons, .chat-body, .chat-sys, .dash-note, .notice-text, pre, code';
// datos de la tabla y de las tarjetas: sí los botones que haya dentro, no el texto
const SOFT = 'td, .kv, .rec-value';

function swapText(node) {
  const el = node.parentElement;
  if (!el) return;
  if (el.closest(HARD)) return;
  const w = el.closest(WHERE), s = el.closest(SOFT);
  if (!w || (s && !s.contains(w))) return; // un botón dentro de una celda sí; el texto de la celda no
  const m = LEAD.exec(node.nodeValue);
  if (!m) return;
  const [svgName, tone] = ICON_MAP[m[2]] || ICON_MAP[m[2].replace(/\uFE0F/g, '')] || [];
  if (!svgName) return;
  const rest = node.nodeValue.slice(m[0].length);
  const i = ico(svgName, tone);
  if (rest) i.classList.add('i-lead');
  el.insertBefore(i, node);
  if (m[1]) el.insertBefore(document.createTextNode(m[1]), i);
  if (rest) node.nodeValue = rest; else node.remove();
  // botón de solo icono: el emoji ya no se lee, así que se le da nombre
  const btn = i.closest('button, a, summary, [role=button]');
  const name = NAMES[m[2]] || NAMES[m[2].replace(/\uFE0F/g, '')];
  if (btn && name && !btn.hasAttribute('aria-label') && !btn.title && !btn.textContent.trim()) btn.setAttribute('aria-label', name);
}

/** Cambia por iconos los emojis del principio de los textos de la interfaz dentro de root. */
export function swapIcons(root) {
  if (!root) return;
  if (root.nodeType === 3) return swapText(root);
  if (root.nodeType !== 1 && root.nodeType !== 11) return;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const list = [];
  for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue && LEAD.test(n.nodeValue)) list.push(n);
  list.forEach(swapText);
}

let observer = null;
/** Activa el cambio automático en toda la página (también en lo que se pinte después). */
export function startIcons() {
  if (observer || typeof MutationObserver === 'undefined') return;
  try { if (localStorage.getItem('emojis') === '1') return; } catch { /* sin almacenamiento */ }
  document.documentElement.classList.add('with-icons');
  swapIcons(document.body);
  observer = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'characterData') swapText(m.target);
      else m.addedNodes.forEach((n) => swapIcons(n));
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
}
