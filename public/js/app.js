// Arranque, inicio de sesión, menú lateral y enrutado.
import { api, h, clear, toast, toastErr, state, modal, announce, dropdown, confirmOnce, noticeOnce, unhideAll, fmtDateTime, confirmDlg, offlineOn, isNetworkError, clearDataCache, noticeText } from './core.js';
import { startA11y, getPrefs, setPrefs } from './a11y.js';
import { startIcons } from './icons.js';
import { startDates } from './dates.js';
import { dropAllDrafts } from './drafts.js';
import { installShortcuts, showShortcuts } from './shortcuts.js';
import { renderApp } from './records.js';
import { renderTpv } from './tpv.js';
import { renderVoice } from './voice.js';
import { renderSecurity } from './security.js';
import { renderOficial } from './oficial.js';
import { renderMailDocs } from './maildocs.js';
import { accessScreen } from './access.js';
import { renderAvisos, startNotifPolling, stopNotifPolling, avisosChanged } from './notifications.js';
import { renderChat } from './chat.js';
import { totpLoginStep, totpSettings } from './totp.js';
import { openSearch, installSearchShortcut } from './search.js';
import { startLive, stopLive, systemNotice, noticeLabel, noticeSettings } from './live.js';
import { renderTemplateDesigner } from './tpl.js';
import { startOutbox, openPanel as openOutbox, list as outboxList, clearMine as clearOutbox } from './outbox.js';
import { renderHomeDashboard } from './home.js';
import { renderCompanies, renderCenters, renderWorkGroups, renderHouses, renderCatalog, renderUsers, renderRoles, renderAppsAdmin, renderSettings, renderAudit, renderFormDesigner } from './admin.js';

const root = document.getElementById('root');
let shell = null, nav = null, content = null;

try { const t = localStorage.getItem('theme'); if (t) document.documentElement.dataset.theme = t; } catch { /* sin almacenamiento */ }
// estilo de la interfaz (Ajustes › Plataforma): el último conocido, para que no parpadee al cargar
try { document.documentElement.dataset.look = localStorage.getItem('look') || 'verde'; } catch { document.documentElement.dataset.look = 'verde'; }
// tamaño de la letra elegido por el usuario (menú de la cuenta): el último conocido, para que no salte al cargar
try { const f = localStorage.getItem('fontSize'); if (f && f !== 'normal') document.documentElement.dataset.fs = f; } catch { /* sin almacenamiento */ }
export const FONT_SIZES = [['xs', 'Más pequeña'], ['sm', 'Pequeña'], ['normal', 'Normal'], ['lg', 'Grande'], ['xl', 'Más grande']];
export function setFontSize(fs) {
  const v = FONT_SIZES.some(([k]) => k === fs) ? fs : 'normal';
  if (v === 'normal') delete document.documentElement.dataset.fs; else document.documentElement.dataset.fs = v;
  try { localStorage.setItem('fontSize', v); } catch { /* sin almacenamiento */ }
}
export function setLook(look) {
  const v = look === 'clasico' ? 'clasico' : 'verde';
  document.documentElement.dataset.look = v;
  try { localStorage.setItem('look', v); } catch { /* sin almacenamiento */ }
}

startIcons(); // iconos de línea en lugar de emojis en botones, menús y títulos
startDates(); // fechas en dd/mm/aaaa y calendario en español, sea cual sea el idioma del navegador

let accessShown = false;
window.addEventListener('erp:access-blocked', () => {
  if (accessShown) return; accessShown = true;
  state.me = null;
  document.querySelectorAll('.modal-bg').forEach((m) => m.remove());
  accessScreen(root);
});
async function boot() {
  // enlace con un código para hacer de confianza este dispositivo (#/acceso?c=…)
  if (/^#\/acceso/.test(location.hash)) { accessShown = true; return accessScreen(root, { force: true }); }
  try {
    state.me = await api('/me');
  } catch (e) {
    // sin red (no hay respuesta del servidor): no es que la sesión haya caducado; se espera a que vuelva la conexión
    if (isNetworkError(e)) return renderNoNetwork();
    if (e.data && ['access_device', 'access_geo'].includes(e.data.code)) return; // ya se está mostrando la pantalla de acceso desde fuera
    return renderLogin();
  }
  if (!state.companyId || !state.me.companies.some((c) => c.id === state.companyId)) state.companyId = state.me.company_id;
  // trabajo sin conexión: se recuerda en el dispositivo; si entra otra persona, se borra la copia de los datos del anterior
  try {
    if (localStorage.getItem('erpUser') && localStorage.getItem('erpUser') !== String(state.me.id)) clearDataCache();
    localStorage.setItem('erpUser', String(state.me.id));
    localStorage.setItem('erpOffline', state.me.offline_mode ? '1' : '0');
  } catch { /* sin almacenamiento */ }
  if (!state.me.offline_mode) clearDataCache();
  document.title = state.me.app_name;
  setLook(state.me.ui_look);
  setFontSize(state.me.font_size);
  startA11y(state.me.accessible);
  buildShell();
  await refreshApps();
  window.addEventListener('hashchange', route);
  route();
  startLive();
  if (state.me.offline_mode) startOutbox();
  startChatPolling();
  if (!window.__gsInstalled) { window.__gsInstalled = true; installSearchShortcut(); installShortcuts(); }
  startNotifPolling(async () => { await refreshApps(); if (/^#?\/?$/.test(location.hash)) renderHome(); else avisosChanged(); });
  const fromLogin = justLoggedIn; justLoggedIn = false;
  if (!(await loginNotice(fromLogin))) return;
  if (state.me.must_change_password) changePassword(true);
  else if (state.me.must_setup_totp) totpSettings({ forced: true });
}

let justLoggedIn = false;
/**
 * Aviso al iniciar sesión (Ajustes → Pantalla de acceso). «once»: hasta que la persona lo acepta (o cambia el texto);
 * «every»: en cada inicio de sesión. Si hay que aceptarlo y no lo acepta, se cierra la sesión. Devuelve false si sale.
 */
function loginNotice(fromLogin) {
  const n = state.me.login_notice;
  if (!n) return Promise.resolve(true);
  if (n.mode === 'once' ? n.acked : !(fromLogin || (n.accept && !n.acked))) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const answer = async (accepted) => {
      if (done) return; done = true;
      try { await api('/me/notice', { method: 'POST', body: { ver: n.ver, accepted } }); } catch { /* se sigue igual */ }
      if (accepted) { n.acked = true; m.close(); resolve(true); return; }
      m.close();
      await api('/logout', { method: 'POST' }).catch(() => {});
      toast('Para usar la aplicación tienes que aceptar el aviso', 'error');
      resolve(false); setTimeout(() => location.reload(), 1200);
    };
    const m = modal({ title: n.title, size: 'notice', content: noticeText(n.text),
      footer: n.accept
        ? [h('button.btn', { onclick: () => answer(false) }, 'No acepto (salir)'), h('div.spacer'), h('button.btn.primary', { onclick: () => answer(true) }, 'He leído y acepto')]
        : [h('div.spacer'), h('button.btn.primary', { onclick: () => answer(true) }, 'Entendido')],
      onClose: () => { if (!done) answer(!n.accept); } });
  });
}

function renderNoNetwork() {
  document.body.classList.add('center-page');
  clear(root, h('div', h('div.card.login-card', { role: 'alert' },
    h('h1.brand', { style: { padding: 0 } }, h('div.logo', '📡'), 'Sin conexión'),
    h('p.muted', 'No se puede contactar con el servidor. En cuanto vuelva la red se abrirá solo.'),
    h('button.btn.primary.block', { onclick: () => location.reload() }, 'Reintentar'))));
  window.addEventListener('online', () => location.reload(), { once: true });
}

/** Mensaje que se muestra en la pantalla de acceso tras cerrarse la sesión sola. */
const ENDED_MSG = {
  idle: ['⏱', 'Se ha cerrado la sesión por inactividad', 'Por seguridad, la sesión se cierra cuando no se usa durante un tiempo. Vuelve a entrar para seguir.'],
  admin: ['🔒', 'Un administrador ha cerrado tu sesión', 'Vuelve a entrar para seguir.'],
  disabled: ['🔒', 'Tu usuario ya no tiene acceso', 'Si crees que es un error, habla con un administrador.'],
  expired: ['⏱', 'Tu sesión ha caducado', 'Vuelve a entrar para seguir.'],
};
window.addEventListener('erp:session-ended', (e) => {
  if (!state.me) return; // ya se ha hecho (varias peticiones fallan a la vez)
  const reason = (e.detail && e.detail.reason) || 'expired';
  state.me = null;
  stopLive(); stopNotifPolling(); clearInterval(chatTimer);
  window.removeEventListener('hashchange', route);
  document.querySelectorAll('.modal-bg').forEach((m) => m.remove());
  history.replaceState(null, '', location.pathname + location.search); // al volver a entrar, al inicio
  renderLogin(ENDED_MSG[reason] || ENDED_MSG.expired);
});

function renderLogin(notice = null) {
  startA11y(false);
  // la pantalla de acceso es accesible para todos (aún no se sabe quién entra)
  const email = h('input', { id: 'login-email', type: 'text', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', placeholder: 'usuario@empresa.com', required: true });
  const pass = h('input', { id: 'login-pass', type: 'password', autocomplete: 'current-password', required: true });
  const err = h('p.error', { hidden: true, role: 'alert' });
  const btn = h('button.btn.primary.block', { type: 'submit' }, 'Entrar');
  // extensión telefónica (si hay centralita): se recuerda en este ordenador
  const mem = (k, d = '') => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
  const extOn = h('input', { type: 'checkbox', checked: mem('loginExtOn') === '1' });
  const ext = h('input', { id: 'login-ext', inputmode: 'numeric', autocomplete: 'off', placeholder: 'p. ej. 201', value: mem('loginExt'), maxLength: 20 });
  const extField = h('div.field', { hidden: true }, h('label', { for: 'login-ext' }, 'Extensión'), ext, h('div.help', 'Al pulsar un teléfono en el ERP, sonará esta extensión y, al descolgar, se marcará el número.'));
  const extBox = h('div.stack.login-ext', { hidden: true, style: { gap: '6px' } }, h('label.check', extOn, '📞 Usar mi extensión de la centralita'), extField);
  const syncExt = () => { extField.hidden = !extOn.checked; if (extOn.checked && !ext.value) ext.focus(); };
  extOn.addEventListener('change', syncExt); syncExt();
  // marca de la organización (Ajustes → Pantalla de acceso): logo, nombre, texto y color
  const mark = h('div.login-mark', 'G');
  const bTitle = h('h1.login-title', 'Gestión de Aplicaciones');
  const bSub = h('p.login-sub', 'Accede con tu usuario corporativo.');
  const mMark = h('div.login-mark.sm', 'G');
  const mTitle = h('strong', 'Gestión de Aplicaciones');
  const side = h('aside.login-side', h('div.login-side-in', mark, bTitle, bSub), h('div.login-foot', `© ${new Date().getFullYear()}`));
  const wrap = h('div.login-wrap');
  api('/login-options').then((o) => {
    extBox.hidden = !o.ami;
    if (o.look) setLook(o.look);
    const t = o.title || 'Gestión de Aplicaciones';
    bTitle.textContent = t; mTitle.textContent = t; document.title = `Iniciar sesión · ${t}`;
    side.lastChild.textContent = `© ${new Date().getFullYear()} ${t}`;
    if (o.subtitle) bSub.textContent = o.subtitle;
    if (o.color) wrap.style.setProperty('--brand', o.color);
    const ini = t.trim().charAt(0).toUpperCase() || 'G';
    for (const el of [mark, mMark]) {
      if (o.logo) clear(el, h('img', { src: `/api/login-logo?v=${o.logo}`, alt: t })), el.classList.add('has-img');
      else el.textContent = ini;
    }
  }).catch(() => {});
  document.body.classList.add('center-page', 'login-page');
  const form = h('form.login-card', {
    onsubmit: async (e) => {
      e.preventDefault(); btn.disabled = true; err.hidden = true;
      const useExt = !extBox.hidden && extOn.checked && ext.value.trim();
      if (!extBox.hidden && extOn.checked && !/^[A-Za-z0-9_-]{1,20}$/.test(ext.value.trim())) { err.textContent = 'Escribe tu extensión (números, sin espacios) o desmarca la casilla'; err.hidden = false; btn.disabled = false; ext.focus(); return; }
      try { localStorage.setItem('loginExtOn', extOn.checked ? '1' : '0'); if (useExt) localStorage.setItem('loginExt', ext.value.trim()); } catch { /* nada */ }
      const enter = async () => { document.body.classList.remove('center-page', 'login-page'); location.hash = '#/'; justLoggedIn = true; await boot(); if (useExt) extNotice(); };
      try {
        const r = await api('/login', { method: 'POST', body: { email: email.value, password: pass.value, extension: useExt || '' } });
        if (r.need_totp) return totpLoginStep(e.target, r.ticket, enter, () => renderLogin());
        await enter();
      } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
    },
  }, h('div.login-mobile', mMark, mTitle),
  h('div', h('h2.login-h', 'Iniciar sesión'), h('p.muted', 'Entra con tu correo o usuario y tu contraseña.')),
  notice ? h('div.login-ended', { role: 'status' }, h('span.login-ended-ico', { 'aria-hidden': 'true' }, notice[0]), h('div', h('strong', notice[1]), h('div.small', notice[2]))) : null,
  h('div.field', h('label', { for: 'login-email' }, 'Email o usuario'), email), h('div.field', h('label', { for: 'login-pass' }, 'Contraseña'), pass), extBox, err, btn);
  clear(root, wrap);
  wrap.append(side, h('main.login-main', form));
  document.title = 'Iniciar sesión · Gestión de Aplicaciones';
  setTimeout(() => email.focus(), 0);
}

/** Cambiar o quitar la extensión de esta sesión. */
function changeExtension() {
  const ext = h('input', { id: 'ext-new', inputmode: 'numeric', autocomplete: 'off', value: state.me.extension || '', placeholder: 'p. ej. 201', maxLength: 20 });
  const save = async (val) => {
    try {
      const r = await api('/me/extension', { method: 'PUT', body: { extension: val } });
      state.me.extension = r.extension; try { if (r.extension) localStorage.setItem('loginExt', r.extension); } catch { /* nada */ }
      toast(r.extension ? `Llamarás desde la extensión ${r.extension}` : 'Sin extensión: los teléfonos se abren en el ordenador', 'ok'); m.close(); buildShell(); route();
      if (r.extension) extNotice();
    } catch (e) { toastErr(e); }
  };
  const m = modal({ title: '📞 Mi extensión', size: 'sm',
    content: h('div.stack', h('div.field', h('label', { for: 'ext-new' }, 'Extensión de la centralita'), ext,
      h('div.help', 'Al pulsar un teléfono, sonará esta extensión y, al descolgar, se marcará el número. Vale para esta sesión.'))),
    footer: [state.me.extension ? h('button.btn.ghost', { onclick: () => save('') }, 'Quitar') : null, h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'),
      h('button.btn.primary', { onclick: () => save(ext.value.trim()) }, 'Guardar')] });
}

/** Al poner la extensión: solo funciona dentro de la red de la empresa (o con su VPN). */
function extNotice() {
  if (state.me && state.me.ext_notice) return noticeOnce('aviso-extension', noticeText(state.me.ext_notice), { title: '📞 Extensión de la centralita' });
  return noticeOnce('aviso-extension', h('div.stack', { style: { gap: '8px' } },
    h('p', 'La extensión solo funciona si estás conectado a una red de la empresa (en la oficina o con la VPN de la empresa).'),
    h('p.muted.small', 'Desde casa o desde el móvil sin VPN, la centralita no puede hacer sonar tu teléfono: los números se abrirán en este dispositivo.')),
  { title: '📞 Extensión de la centralita' });
}

/**
 * Click-to-call: con centralita y extensión, cualquier enlace de teléfono (tel:) del ERP llama por la centralita:
 * suena tu extensión y, al descolgar, marca el número.
 */
let calling = false;
document.addEventListener('click', async (e) => {
  const a = e.target.closest && e.target.closest('a[href^="tel:"]');
  if (!a || !state.me || !state.me.ami) return;
  e.preventDefault(); e.stopPropagation();
  const number = decodeURIComponent(a.getAttribute('href').slice(4));
  if (!state.me.extension) { toast('Indica tu extensión (abajo, «📞 Extensión») para llamar con la centralita', 'error'); changeExtension(); return; }
  if (calling) return;
  // confirmación antes de llamar (con «No volver a mostrar»)
  if (!(await confirmOnce('confirmar-llamada', `¿Llamar a ${number}? Sonará tu extensión ${state.me.extension} y, al descolgar, se marcará el número.`, { title: '📞 Llamar', ok: 'Llamar' }))) return;
  calling = true;
  try {
    const r = await api('/call', { method: 'POST', body: { number } });
    toast(`📞 Llamando a ${r.number}: descuelga tu extensión ${r.extension}`, 'ok');
    announce(`Llamando a ${r.number}. Descuelga tu extensión ${r.extension}.`);
  } catch (ex) { toastErr(ex); } finally { setTimeout(() => { calling = false; }, 1500); }
}, true);

function buildShell() {
  document.body.classList.remove('center-page', 'login-page');
  nav = h('nav.nav', { 'aria-label': 'Menú principal' });
  content = h('main.content', { id: 'main', tabindex: '-1' });
  const companySel = state.me.companies.length > 1
    ? h('select.company-select', { onchange: (e) => { state.companyId = Number(e.target.value); localStorage.setItem('companyId', state.companyId); buildShell(); refreshApps().then(route); } },
      state.me.companies.map((c) => h('option', { value: c.id, selected: c.id === state.companyId }, '🏢 ' + c.name)))
    : state.me.companies.length ? h('div.company-select.muted.small', '🏢 ' + state.me.companies[0].name) : h('div.company-select.error.small', 'Sin empresa asignada');
  const initials = state.me.name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  // pie del menú: nombre (y extensión si hay centralita); al pulsar «⋯», la ficha completa y las opciones
  const roleLabel = (state.me.roles || []).join(', ');
  const card = () => h('div.user-card', { role: 'presentation' },
    h('div.avatar', initials),
    h('div', { style: { minWidth: 0 } },
      h('strong', state.me.name),
      h('div.muted.small', state.me.email),
      roleLabel ? h('div.muted.small', roleLabel) : null,
      state.me.ami ? h('div.small', state.me.extension ? `📞 Extensión ${state.me.extension}` : '📞 Sin extensión') : null));
  // cerrar sesión (avisa si quedan cambios hechos sin conexión sin enviar)
  const logout = async () => {
    const pend = await outboxList();
    if (pend.length && !(await confirmDlg(`Tienes ${pend.length} cambio${pend.length === 1 ? '' : 's'} hecho${pend.length === 1 ? '' : 's'} sin conexión que aún no se ha${pend.length === 1 ? '' : 'n'} enviado. Si cierras sesión se perderá${pend.length === 1 ? '' : 'n'}.`, { ok: 'Cerrar sesión y perderlos', danger: true, title: 'Cambios sin enviar' }))) return openOutbox();
    stopLive();
    await clearOutbox();
    clearDataCache();
    try { localStorage.removeItem('erpOffline'); localStorage.removeItem('erpUser'); } catch { /* nada */ }
    dropAllDrafts(); // borradores de altas: que no queden datos escritos en el navegador
    await api('/logout', { method: 'POST' }).catch(() => {});
    location.reload();
  };
  // menú de la cuenta: en el pie del menú lateral y, en el móvil, arriba a la derecha
  const accountItems = () => [
    { node: card }, '-',
    { label: '⚙ Mi perfil y contraseña', onclick: () => changePassword(false) },
    { label: `🔐 Verificación en dos pasos${state.me.totp ? ' ✔' : ''}`, onclick: () => totpSettings() },
    { label: '◐ Tema claro / oscuro', onclick: toggleTheme },
    { label: '🔠 Tamaño de la letra', onclick: fontSizeDlg },
    { label: '⌨ Atajos de teclado (?)', onclick: showShortcuts },
    noticeLabel() ? { label: noticeLabel(), onclick: () => noticeSettings(() => { buildShell(); route(); }) } : null,
    installPrompt ? { label: '📲 Instalar como aplicación', onclick: async () => { const p = installPrompt; installPrompt = null; p.prompt(); await p.userChoice.catch(() => {}); buildShell(); route(); } } : null,
    { label: '↺ Volver a mostrar los avisos ocultos', onclick: () => { unhideAll(); toast('Se volverán a mostrar los avisos y confirmaciones que ocultaste', 'ok'); } },
    state.me.accessible ? { label: '♿ Accesibilidad', onclick: openA11y } : null,
    '-',
    { label: '🚪 Cerrar sesión', onclick: logout },
  ];
  const moreBtn = h('button.btn.ghost.icon.foot-more', { title: 'Mi cuenta', 'aria-label': 'Mi cuenta: perfil, tema, cerrar sesión…' }, '⋯');
  const userDrop = dropdown(moreBtn, accountItems());
  userDrop.classList.add('up');
  const userMenu = h('div.foot',
    h('div.who', h('div.avatar', initials), h('div', { style: { flex: 1, minWidth: 0 } },
      h('div.foot-name', state.me.name),
      state.me.ami ? h('div.foot-sub', h('button.ext-chip', { class: state.me.extension ? '' : 'off', title: 'Extensión con la que llamas desde el ERP', onclick: changeExtension },
        state.me.extension ? `📞 ${state.me.extension}` : '📞 Sin ext.')) : null),
    userDrop, h('button.btn.ghost.icon.foot-out', { type: 'button', title: 'Cerrar sesión', 'aria-label': 'Cerrar sesión', onclick: logout }, '🚪')));
  const company = state.me.companies.find((c) => c.id === state.companyId);
  // logo del menú: el de la empresa seleccionada (Empresas → logo); si no tiene, el de la organización
  // (Ajustes → Pantalla de acceso); si tampoco, la «G»
  const coLogo = !!(company && company.has_logo);
  const brandIcon = coLogo ? h('img.logo-img.wide', { src: `/api/companies/${company.id}/logo?v=${Date.now()}`, alt: company.name })
    : state.me.brand_logo ? h('img.logo-img.wide', { src: `/api/login-logo?v=${state.me.brand_logo}`, alt: state.me.app_name }) : h('div.logo', 'G');
  // plegar el menú (en pantallas anchas): solo iconos; se recuerda en este ordenador
  const collapsed = (() => { try { return localStorage.getItem('navCollapsed') === '1'; } catch { return false; } })();
  const foldBtn = h('button.btn.ghost.icon.fold-btn', { type: 'button', onclick: () => setCollapsed(!shell.classList.contains('nav-collapsed')) });
  function setCollapsed(on) {
    shell.classList.toggle('nav-collapsed', on);
    foldBtn.textContent = on ? '»' : '«';
    foldBtn.title = on ? 'Mostrar el menú' : 'Ocultar el menú';
    foldBtn.setAttribute('aria-label', foldBtn.title); foldBtn.setAttribute('aria-expanded', String(!on));
    try { localStorage.setItem('navCollapsed', on ? '1' : '0'); } catch { /* nada */ }
  }
  const searchBtn = h('button.nav-search', { type: 'button', onclick: () => { shell.classList.remove('nav-open'); openSearch(); }, title: 'Buscar en todas las aplicaciones (Ctrl+K)', 'aria-keyshortcuts': 'Control+K' },
    h('span.ico', { 'aria-hidden': 'true' }, '🔍'), h('span.lbl', 'Buscar…'), h('kbd.lbl', 'Ctrl K'));
  const sidebar = h('aside.sidebar', h('div.brand', { class: coLogo || state.me.brand_logo ? 'has-logo' : '' }, brandIcon, h('span.brand-name', state.me.app_name), foldBtn), companySel, searchBtn, nav, userMenu);
  const menuBtn = h('button.btn.ghost.icon', { 'aria-label': 'Abrir menú', 'aria-expanded': 'false', 'aria-controls': 'sidebar', onclick: () => {
    const open = shell.classList.toggle('nav-open'); menuBtn.setAttribute('aria-expanded', open);
    if (open) { const a = nav.querySelector('a'); a && a.focus(); }
  } }, '☰');
  sidebar.id = 'sidebar';
  sidebar.addEventListener('keydown', (e) => { if (e.key === 'Escape' && shell.classList.contains('nav-open')) { shell.classList.remove('nav-open'); menuBtn.setAttribute('aria-expanded', 'false'); menuBtn.focus(); } });
  const topUser = dropdown(h('button.btn.ghost.top-user', { type: 'button', title: state.me.name, 'aria-label': `Mi cuenta (${state.me.name}): perfil, cerrar sesión…` }, h('span.avatar.sm', initials)), accountItems());
  const topbar = h('header.topbar', menuBtn, h('strong', state.me.app_name), h('div.spacer'), h('button.btn.ghost.icon', { 'aria-label': 'Buscar en todas las aplicaciones', onclick: () => openSearch() }, '🔍'), topUser);
  const skip = h('a.skip-link', { href: '#main', onclick: (e) => { e.preventDefault(); content.focus(); } }, 'Saltar al contenido');
  // servidor réplica: aviso fijo de que lo que se cambie aquí se pierde en la próxima sincronización
  const rp = state.me.replica;
  const replicaBar = rp ? h('div.replica-bar', { role: 'note' }, '🛟 ', h('strong', 'Servidor de réplica (reserva).'),
    ` Lo que cambies aquí se perderá en la próxima sincronización${rp.last_ok_at ? ` · copia del principal de ${fmtDateTime(rp.last_ok_at)}` : ''}.`,
    state.me.is_superadmin ? [' ', h('a', { href: '#/admin/settings/replica' }, 'Alta disponibilidad')] : null) : null;
  shell = h('div.shell', sidebar, h('div.backdrop', { onclick: () => shell.classList.remove('nav-open') }), h('div.main', topbar, replicaBar, content));
  setCollapsed(collapsed);
  clear(root, state.me.accessible ? skip : null, shell);
}

/** Tamaño de la letra: se ve al momento y se guarda en la cuenta del usuario. */
function fontSizeDlg() {
  const cur = state.me.font_size || 'normal';
  const px = { xs: 12.5, sm: 13.5, normal: 14, lg: 15.5, xl: 17 };
  const opts = FONT_SIZES.map(([k, l]) => h('button.fs-opt', { type: 'button', class: k === cur ? 'on' : '', 'aria-pressed': String(k === cur),
    onclick: async () => {
      setFontSize(k);
      opts.forEach((b) => { const on = b.dataset.k === k; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      try { await api('/me/font', { method: 'PUT', body: { font_size: k } }); state.me.font_size = k; } catch (e) { toastErr(e); }
    }, dataset: { k } }, h('span.fs-a', { style: { fontSize: `${px[k] + 4}px` } }, 'Aa'), h('span', l)));
  modal({ title: '🔠 Tamaño de la letra', size: 'sm',
    content: h('div.stack', h('p.muted.small', { style: { margin: 0 } }, 'Se aplica al momento y se guarda en tu cuenta: lo verás igual en cualquier ordenador. Solo te afecta a ti.'),
      h('div.fs-opts', opts)) });
}

function toggleTheme() {
  const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch { /* ignorar */ }
}

async function refreshApps() {
  try { state.apps = await api('/apps'); } catch (e) { toastErr(e); state.apps = []; }
  // avisos sin leer y traspasos pendientes (si alguna app los usa)
  [state.notif, state.transfers] = await Promise.all([api('/notifications?limit=20').catch(() => null),
    state.apps.some((a) => a.transfers) ? api('/apps/_transfers/pending').catch(() => null) : null]);
  drawNav();
}

// ----- aplicación instalable (PWA) y aviso de «sin conexión» -----
let installPrompt = null;
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
const offlineBar = h('div.offline-bar', { role: 'status', hidden: navigator.onLine });
const offlineText = () => (offlineOn()
  ? `📡 Sin conexión: ves lo último guardado en este dispositivo${state.cachedAt ? ` (${fmtDateTime(state.cachedAt)})` : ''}; lo que guardes se enviará al volver la red.`
  : '📡 Sin conexión: lo que ves puede no estar al día y no se puede guardar hasta que vuelva la red.');
offlineBar.textContent = offlineText();
document.body.append(offlineBar);
window.addEventListener('offline', () => { offlineBar.textContent = offlineText(); offlineBar.hidden = false; });
window.addEventListener('online', () => { offlineBar.hidden = true; toast('Conexión recuperada', 'ok'); });
// el servidor no responde aunque haya red (p. ej. está caído): se muestran los datos guardados
window.addEventListener('erp:cached', (e) => { offlineBar.textContent = offlineText(); offlineBar.hidden = !e.detail && navigator.onLine; });
// cambios hechos sin conexión pendientes de enviar
const outboxChip = h('button.outbox-chip', { type: 'button', hidden: true, onclick: () => openOutbox() });
document.body.append(outboxChip);
window.addEventListener('erp:outbox', (e) => {
  const { count, conflicts } = e.detail;
  outboxChip.hidden = !count;
  outboxChip.classList.toggle('warn', conflicts > 0);
  outboxChip.textContent = conflicts ? `⚠ ${conflicts} cambio${conflicts === 1 ? '' : 's'} por revisar` : `⏳ ${count} cambio${count === 1 ? '' : 's'} sin enviar`;
});

// ----- Comunicaciones: mensajes sin leer (en el menú) y aviso de los nuevos -----
let chatTimer = null, chatTick = null;
function setChatUnread(n) {
  if (!state.chat) return;
  if (state.chat.unread !== n) { state.chat.unread = n; drawNav(); }
}
function startChatPolling() {
  clearInterval(chatTimer);
  let n = 0, busy = false;
  const tick = async (force) => {
    if ((!force && document.hidden) || !state.me || busy) return;
    busy = true;
    try {
      const r = await api('/chat/unread', { bg: true });
      const prev = state.chat;
      state.chat = { ...r };
      const onChat = (location.hash || '').startsWith('#/chat');
      if (prev && r.last > prev.last && r.unread > (prev.unread || 0)) {
        if (!onChat && !document.hidden) toast(`💬 Mensaje nuevo${r.from ? ` de ${r.from}` : ''} en Comunicaciones`, 'ok');
        systemNotice('💬 Mensaje nuevo', r.from ? `De ${r.from}` : 'En Comunicaciones', '/#/chat', 'chat');
      }
      if (!prev || prev.unread !== r.unread || prev.enabled !== r.enabled) drawNav();
    } catch { /* sin sesión o sin red: se reintenta */ } finally { busy = false; }
  };
  chatTick = tick;
  tick();
  // con la conexión en tiempo real, el sondeo es solo de respaldo (cada minuto); sin ella, cada 20 s
  chatTimer = setInterval(() => { n++; if (!state.live || n % 3 === 0) tick(); }, 20e3);
  if (!window.__chatLive) {
    window.__chatLive = true;
    window.addEventListener('erp:chat', (e) => { if (e.detail && e.detail.from_id !== (state.me && state.me.id)) chatTick(true); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) chatTick(); });
  }
}

function drawNav() {
  const cur = (location.hash || '#/').split('?')[0];
  const link = (href, ico, label, extra, color) => {
    const on = cur === href || (href !== '#/' && cur.startsWith(href + '/'));
    return h('a', { href, class: on ? 'active' : '', title: extra != null ? `${label} (${extra})` : label, 'aria-current': on ? 'page' : null, 'aria-label': extra != null ? `${label}, ${extra} ${href === '#/avisos' ? 'pendiente' : 'registro'}${extra === 1 ? '' : 's'}` : label,
      onclick: () => shell.classList.remove('nav-open') },
    h('span.ico', { style: color ? { background: color + '22', color } : {} }, ico), h('span.lbl', label), extra != null ? h('span.count', extra) : null);
  };
  clear(nav,
    link('#/', '🏠', 'Inicio'),
    voiceApps().length ? [h('div.section', { role: 'heading', 'aria-level': '2' }, 'Asistente por voz'), voiceApps().map((a) => link('#/voz/' + a.key, '📞', `Recoger · ${a.name}`))] : null,
    link('#/avisos', '🔔', 'Avisos', ((state.notif ? state.notif.unread : 0) + (state.transfers ? state.transfers.incoming.length : 0)) || null),
    state.chat && state.chat.enabled ? link('#/chat', '💬', 'Comunicaciones', state.chat.unread || null) : null,
    state.me.mail_docs ? link('#/documentos-correo', '📄', 'Documentos del correo', state.me.mail_docs) : null, // de proveedores que aún no están
    state.apps.length ? h('div.section', { role: 'heading', 'aria-level': '2' }, 'Aplicaciones') : null,
    state.apps.map((a) => link('#/app/' + a.key, a.icon || '📁', a.name, a.count || null, a.color)), // el 0 no se muestra: solo ruido
    state.me.oficial ? [h('div.section', { role: 'heading', 'aria-level': '2' }, 'Administraciones'), link('#/notificaciones', '📮', 'Notificaciones oficiales', state.me.oficial.pending || null)] : null,
    !state.me.is_superadmin && state.me.center_admin ? [h('div.section', { role: 'heading', 'aria-level': '2' }, 'Administración'), link('#/seguridad', '🔒', 'Seguridad')] : null,
    state.me.is_superadmin ? [h('div.section', { role: 'heading', 'aria-level': '2' }, 'Super admin'), link('#/seguridad', '🔒', 'Seguridad'),
      link('#/admin/companies', '🏢', 'Empresas'), link('#/admin/centers', '📍', 'Centros'), link('#/admin/groups', '🧑‍🤝‍🧑', 'Grupos de trabajo'), link('#/admin/casas', '🏠', 'Casas'), link('#/admin/users', '👥', 'Usuarios'),
      link('#/admin/roles', '🛡️', 'Roles y permisos'), link('#/admin/apps', '🧩', 'Apps y campos'), link('#/admin/catalog', '📚', 'Listas maestras'), link('#/admin/audit', '🕘', 'Auditoría'), link('#/admin/settings', '⚙️', 'Ajustes')] : null);
}

let firstRoute = true;
async function route() {
  await routeInner();
  const h1 = content.querySelector('h1');
  const name = h1 ? h1.textContent.trim() : '';
  document.title = name ? `${name} · ${state.me.app_name}` : state.me.app_name;
  if (firstRoute) { firstRoute = false; return; }
  const act = document.activeElement;
  if (act && act !== content && content.contains(act)) return; // la pantalla ya colocó el foco (p. ej. el asistente)
  if (h1) { h1.tabIndex = -1; h1.focus({ preventScroll: true }); } else content.focus({ preventScroll: true });
}
async function routeInner() {
  const [hash, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const [a, b, c] = hash.split('/');
  drawNav();
  clear(content, h('p.muted', { role: 'status' }, 'Cargando…'));
  try {
    if (a === 'app' && b && /^\d+$/.test(c || '')) { // enlace directo a una ficha: #/app/vehiculos/123
      try { sessionStorage.setItem('openRec', JSON.stringify({ app: b, id: Number(c) })); } catch { /* nada */ }
      history.replaceState(null, '', '#/app/' + b);
    }
    if (a === 'app' && b === 'tpv') return await renderTpv(content); // el TPV tiene su propia pantalla (sus permisos son los de la app «TPV»)
    if (a === 'app' && b) return await renderApp(content, b, refreshApps);
    if (a === 'voz' && b) return await renderVoice(content, b);
    if (a === 'seguridad' && (state.me.is_superadmin || state.me.center_admin)) return await renderSecurity(content);
    if (a === 'notificaciones' && state.me.oficial) return await renderOficial(content);
    if (a === 'documentos-correo') return await renderMailDocs(content, async () => { try { state.me.mail_docs = (await api('/me')).mail_docs; drawNav(); } catch { /* nada */ } });
    if (a === 'chat') return await renderChat(content, new URLSearchParams(query), setChatUnread);
    if (a === 'buscar') { history.replaceState(null, '', '#/'); setTimeout(() => openSearch(), 50); return renderHome(); }
    if (a === 'avisos' || a === 'traspasos') return await renderAvisos(content, refreshApps, new URLSearchParams(a === 'traspasos' ? 'tab=traspasos' : query));
    if (a === 'admin' && state.me.is_superadmin) {
      const refreshAll = async () => { state.me = await api('/me'); buildShell(); await refreshApps(); route(); };
      const views = { companies: () => renderCompanies(content, refreshAll), centers: () => renderCenters(content), groups: () => renderWorkGroups(content), casas: () => renderHouses(content), users: () => renderUsers(content), roles: () => renderRoles(content),
        apps: () => renderAppsAdmin(content, refreshApps), catalog: () => renderCatalog(content), design: () => renderFormDesigner(content, c),
        plantilla: () => renderTemplateDesigner(content, c, hash.split('/')[3]), settings: () => renderSettings(content, c), audit: () => renderAudit(content) };
      if (views[b]) return await views[b]();
    }
    renderHome();
  } catch (e) { clear(content, h('div.empty', h('div.big', '⚠️'), h('p', e.message))); }
}

/** Apps con asistente por voz que puede usar este usuario (solo usuarios marcados como invidentes). */
function voiceApps() {
  if (!state.me.accessible) return [];
  return state.apps.filter((a) => a.voice_fields && a.voice_fields !== '[]' && a.perms && a.perms.create);
}

function renderHome() {
  // inicio configurable por cada usuario (paneles); por defecto: avisos, sistema, voz y accesos a las apps
  return renderHomeDashboard(content, {
    refresh: async (msg) => { // tras una acción en la tarjeta de avisos: sin saltar arriba
      const y = window.scrollY; await refreshApps(); await renderHome(); window.scrollTo(0, y); if (typeof msg === 'string') announce(msg);
    },
    voiceButtons: () => (voiceApps().length ? h('div.row', voiceApps().map((a) => h('a.btn.primary.voice-start', { href: '#/voz/' + a.key }, `📞 Recoger ${a.name.toLowerCase()} por voz`))) : null),
    // accesos: fichas compactas (icono, nombre, total y lo pendiente); la descripción, al pasar el ratón
    appCards: () => (state.apps.length ? h('div.app-tiles', state.apps.map((a) => h('a.card.app-tile', { href: '#/app/' + a.key, title: a.description || a.name, style: { '--ac': a.color || '#4f46e5' } },
      h('span.app-tile-ico', { 'aria-hidden': 'true' }, a.icon),
      h('span.app-tile-main', h('strong', a.name), homeStats(a)),
      h('span.app-tile-n', { 'aria-label': `${a.count} registros` }, String(a.count))))) :
      h('div.card.empty', h('div.big', '🔒'), h('p', 'No tienes acceso a ninguna aplicación en esta empresa.'), h('p.muted.small', 'Pide a un administrador que te asigne un rol.'))),
  });
}

/** Resumen en la tarjeta de inicio: abiertos, vencidos y míos (al pulsar, abre la lista ya filtrada). */
function homeStats(a) {
  const s = a.stats || {};
  const go = (view) => (e) => {
    e.preventDefault(); e.stopPropagation();
    try {
      const k = `view:${a.key}`; const cur = JSON.parse(sessionStorage.getItem(k) || '{}');
      sessionStorage.setItem(k, JSON.stringify({ ...cur, q: '', filters: {}, view: 'list', state: '', mine: false, overdue: false, ...view }));
    } catch { /* sin almacenamiento */ }
    location.hash = '#/app/' + a.key;
  };
  const items = [
    s.open !== undefined ? h('span.chip', { onclick: go({ state: 'open' }) }, a.open_label ? `${s.open} ${a.open_label.toLowerCase()}` : `${s.open} abierto${s.open === 1 ? '' : 's'}`) : null,
    s.overdue ? h('span.chip.danger', { onclick: go({ state: s.open !== undefined ? 'open' : '', overdue: true }) }, `⚠ ${s.overdue} vencido${s.overdue === 1 ? '' : 's'}`) : null,
    s.mine ? h('span.chip', { onclick: go({ state: s.open !== undefined ? 'open' : '', mine: true }) }, `👤 ${s.mine} mío${s.mine === 1 ? '' : 's'}`) : null,
  ].filter(Boolean);
  return items.length ? h('div.home-stats', items) : null; // forman parte del texto del enlace de la tarjeta
}

/** Preferencias de accesibilidad (se guardan en este navegador). */
function openA11y() {
  const p = getPrefs();
  const text = h('select', [['normal', 'Normal'], ['lg', 'Grande (115 %)'], ['xl', 'Muy grande (130 %)'], ['xxl', 'Enorme (150 %)']]
    .map(([v, l]) => h('option', { value: v, selected: p.text === v }, l)));
  const cb = (k, label, help) => {
    const i = h('input', { type: 'checkbox', checked: !!p[k], 'aria-describedby': null });
    return [h('label.check', i, label), help ? h('div.help', { style: { marginLeft: '26px', marginTop: '-6px' } }, help) : null, i];
  };
  const [cLbl, cHelp, contrast] = cb('contrast', 'Alto contraste', 'Texto negro sobre blanco, bordes marcados y foco muy visible.');
  const [lLbl, , links] = cb('links', 'Subrayar enlaces');
  const [mLbl, , motion] = cb('motion', 'Quitar animaciones');
  const apply = () => setPrefs({ text: text.value, contrast: contrast.checked, links: links.checked, motion: motion.checked });
  [text, contrast, links, motion].forEach((x) => x.addEventListener('change', apply));
  modal({
    title: '♿ Accesibilidad', size: 'sm',
    content: h('div.stack',
      h('div.field', h('label', 'Tamaño del texto'), text), cLbl, cHelp, lLbl, mLbl,
      h('h3', 'Lector de pantalla y teclado'),
      h('ul.small', { style: { margin: 0, paddingLeft: '18px' } },
        h('li', 'Funciona con NVDA, JAWS, Narrador (Windows), VoiceOver (Mac, iPhone) y TalkBack (Android).'),
        h('li', 'Tab / Mayús+Tab recorren los controles; Intro abre; Esc cierra ventanas y menús.'),
        h('li', 'En las listas, cada fila tiene un botón «Abrir»; los encabezados de columna ordenan con Intro.'),
        h('li', 'Para firmar sin dibujar, usa «Firmar escribiendo el nombre».'),
        h('li', 'Los cambios se guardan en este navegador.'))),
    footer: [h('button.btn', { onclick: () => { setPrefs({}); announce('Preferencias restablecidas'); text.value = 'normal'; [contrast, links, motion].forEach((x) => { x.checked = false; }); } }, 'Restablecer'), h('div.spacer')],
  });
}

function changePassword(forced) {
  const name = h('input', { value: state.me.name });
  const phone = h('input', { type: 'tel', value: state.me.phone || '' });
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const n1 = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Mínimo 8 caracteres' });
  const n2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const m = modal({
    title: forced ? 'Cambia tu contraseña' : 'Mi perfil', size: 'sm',
    content: h('div.stack', forced ? h('p.muted', 'Por seguridad debes establecer una contraseña nueva antes de continuar.') : [h('div.field', h('label', 'Nombre'), name), h('div.field', h('label', 'Teléfono'), phone), h('h3', 'Cambiar contraseña')],
      state.me.password_managed === 'radius' && !forced ? h('p.muted.small', '🔐 Tu contraseña es la de la red de la organización (RADIUS): se cambia allí, no en esta aplicación.')
        : [h('div.field', h('label', 'Contraseña actual'), cur), h('div.field', h('label', 'Nueva contraseña'), n1), h('div.field', h('label', 'Repite la nueva'), n2)]),
    footer: [h('div.spacer'), forced ? null : h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
      if (n1.value !== n2.value) return toast('Las contraseñas no coinciden', 'error');
      if (forced && !n1.value) return toast('Introduce una contraseña nueva', 'error');
      try {
        await api('/me', { method: 'PUT', body: forced ? { current_password: cur.value, new_password: n1.value } : { name: name.value, phone: phone.value, current_password: cur.value, new_password: n1.value || undefined } });
        toast('Perfil actualizado', 'ok'); state.me.must_change_password = false; forced = false; m.close();
      } catch (e) { toastErr(e); }
    } }, 'Guardar')],
    onClose: () => { if (forced && state.me.must_change_password) setTimeout(() => changePassword(true), 0); },
  });
}

boot();
