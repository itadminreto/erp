// Acceso desde fuera de la red y dominio (Active Directory):
//  · accessScreen: lo que ve quien entra desde fuera con un dispositivo que no es de confianza (código o solicitud);
//  · outsideCard / ldapCard: sus apartados en Ajustes;
//  · devicesPanel: dispositivos de confianza, solicitudes y códigos (Seguridad).
import { api, h, clear, toast, toastErr, modal, confirmDlg, fmtDateTime, state } from './core.js';

const COUNTRIES = 'AF AX AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ BS BH BD BB BY BE BZ BJ BM BT BO BQ BA BW BV BR IO BN BG BF BI CV KH CM CA KY CF TD CL CN CX CC CO KM CK CR HR CU CW CY CZ CI CD DK DJ DM DO EC EG SV GQ ER EE SZ ET FK FO FM FJ FI FR GF PF TF GA GM GE DE GH GI GR GL GD GP GU GT GG GN GW GY HT HM VA HN HK HU IS IN ID IR IQ IE IM IL IT JM JP JE JO KZ KE KI KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MH MQ MR MU YT MX MD MC MN ME MS MA MZ MM NA NR NP NL NC NZ NI NE NG NU NF KP MK MP NO OM PK PW PA PG PY PE PH PN PL PT PR QA CG RO RU RW RE BL SH KN LC MF PM VC WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA GS KR SS ES LK PS SD SR SJ SE CH SY TW TJ TZ TH TL TG TK TO TT TN TM TC TV TR UG UA AE GB UM US UY UZ VU VE VN VG VI WF EH YE ZM ZW'.split(' ');
let dn = null;
export const countryName = (cc) => { try { dn = dn || new Intl.DisplayNames(['es'], { type: 'region' }); return dn.of(cc) || cc; } catch { return cc; } };
const flag = (cc) => h('img.flag', { src: `/vendor/flags/${String(cc).toLowerCase()}.svg`, alt: '', width: 18, height: 13, loading: 'lazy' });
const guessName = () => {
  const ua = navigator.userAgent;
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iPhone/iPad' : /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'Dispositivo';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return `${os}${br ? ` · ${br}` : ''}`;
};
const fld = (l, el, help) => h('div.field', h('label', l), el, help ? h('div.help', help) : null);
const opt = (el, title, help) => h('label.set-opt', el, h('span', h('strong', title), help ? h('span.muted.small', help) : null));

// ======================= pantalla para quien entra desde fuera =======================
export async function accessScreen(root, { force = false } = {}) {
  document.body.classList.add('center-page');
  let st;
  try { st = await api('/access/status'); } catch (e) { st = { ip: '', rules: {}, device: null }; }
  if (st.allowed && !force) { location.replace(location.pathname); return; }
  const codeIn = (new URLSearchParams(location.hash.split('?')[1] || '').get('c')) || (new URLSearchParams(location.search).get('codigo')) || '';
  const where = h('p.muted.small', `Tu conexión: ${st.ip || '—'}${st.country_name ? ` · ${st.country_name}` : ''}`);
  const err = h('div.error', { role: 'alert' });
  let poll = null;

  const card = (...kids) => h('div', h('div.card.login-card.acc-card', ...kids));
  const pending = () => card(
    h('h1.brand', { style: { padding: 0 } }, h('div.logo', '⏳'), 'Solicitud enviada'),
    h('p', `Has pedido acceso desde «${st.device.name}». Cuando el administrador lo apruebe podrás entrar (también te llegará un aviso).`),
    where, err,
    h('button.btn.primary.block', { onclick: () => check(true) }, 'Comprobar ahora'),
    h('button.btn.ghost.block', { onclick: () => draw('code') }, 'Tengo un código'));
  const denied = () => card(
    h('h1.brand', { style: { padding: 0 } }, h('div.logo', '⛔'), 'Acceso no aprobado'),
    h('p', st.device.status === 'expired' ? 'La confianza de este dispositivo ha caducado.' : 'El administrador no ha aprobado este dispositivo o le ha quitado la confianza.'),
    where, h('button.btn.primary.block', { onclick: () => draw('code') }, 'Tengo un código'), h('button.btn.ghost.block', { onclick: () => draw('ask') }, 'Pedir acceso otra vez'));

  function codeForm() {
    const code = h('input', { id: 'acc-code', value: codeIn, autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'XXXXX-XXXXX', style: { textTransform: 'uppercase', letterSpacing: '2px', fontSize: '1.15rem' } });
    const name = h('input', { id: 'acc-name', value: guessName(), maxlength: 80 });
    const btn = h('button.btn.primary.block', { type: 'submit' }, '🔐 Hacer de confianza este dispositivo');
    return card(
      h('h1.brand', { style: { padding: 0 } }, h('div.logo', '🔒'), 'Conexión desde fuera'),
      h('p', st.allowed ? 'Escribe el código del administrador para que este dispositivo quede de confianza (para cuando entres desde fuera).' : 'Estás entrando desde fuera de la red de la organización y este dispositivo todavía no es de confianza.'),
      where,
      h('form.stack', { onsubmit: async (e) => {
        e.preventDefault(); err.textContent = ''; btn.disabled = true;
        try { await api('/access/enroll', { method: 'POST', body: { code: code.value, name: name.value } }); toast('Dispositivo de confianza', 'ok'); setTimeout(() => location.replace(location.pathname), 400); }
        catch (x) { err.textContent = x.message; btn.disabled = false; }
      } },
      fld('Código del administrador', code, 'Te lo da el administrador del ERP (sirve una vez y caduca).'),
      fld('Nombre de este dispositivo', name, 'Para reconocerlo en la lista (p. ej. «Portátil de Ana»).'), err, btn),
      st.allowed ? h('button.btn.ghost.block', { onclick: () => location.replace(location.pathname) }, 'Volver al ERP')
        : st.geo_ok === false ? h('p.muted.small', `Desde ${st.country_name || 'este país'} solo se puede entrar con un dispositivo de confianza: pide un código al administrador.`)
          : h('button.btn.ghost.block', { onclick: () => draw('ask') }, 'No tengo código: pedir acceso'));
  }
  function askForm() {
    const email = h('input', { id: 'acc-email', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', placeholder: 'usuario@empresa.com o usuario del dominio' });
    const pass = h('input', { id: 'acc-pass', type: 'password', autocomplete: 'current-password' });
    const name = h('input', { id: 'acc-name2', value: guessName(), maxlength: 80 });
    const note = h('input', { id: 'acc-note', maxlength: 300, placeholder: 'Opcional: p. ej. «teletrabajo desde casa»' });
    const btn = h('button.btn.primary.block', { type: 'submit' }, '📨 Pedir acceso');
    return card(
      h('h1.brand', { style: { padding: 0 } }, h('div.logo', '📨'), 'Pedir acceso'),
      h('p', 'Escribe tu usuario y contraseña del ERP: el administrador recibirá la solicitud y, si la aprueba, este dispositivo quedará de confianza.'),
      where,
      h('form.stack', { onsubmit: async (e) => {
        e.preventDefault(); err.textContent = ''; btn.disabled = true;
        try { await api('/access/request', { method: 'POST', body: { email: email.value, password: pass.value, name: name.value, note: note.value } }); await check(false); }
        catch (x) { err.textContent = x.message; btn.disabled = false; }
      } },
      fld('Usuario', email), fld('Contraseña', pass), fld('Nombre de este dispositivo', name), fld('Motivo', note), err, btn),
      h('button.btn.ghost.block', { onclick: () => draw('code') }, 'Tengo un código'));
  }
  async function check(manual) {
    try { st = await api('/access/status'); } catch (e) { err.textContent = e.message; return; }
    if (st.allowed) { location.replace(location.pathname); return; }
    if (manual) toast('Todavía no está aprobado', 'info');
    draw();
  }
  function draw(mode) {
    clearInterval(poll);
    const s = st.device && st.device.status;
    const view = mode === 'code' ? codeForm() : mode === 'ask' ? askForm() : s === 'pending' ? pending() : ['denied', 'revoked', 'expired'].includes(s) ? denied() : codeForm();
    clear(root, view);
    if (!mode && s === 'pending') poll = setInterval(() => check(false), 20000);
    const f = root.querySelector('input'); if (f) f.focus();
  }
  draw();
}

// ======================= Ajustes › Acceso desde fuera =======================
export function outsideCard(s, keepSaved) {
  const f = {
    access_internal: h('textarea', { rows: 4, placeholder: '192.168.50.0/24  (oficina 2)\n10.8.0.0/24  (VPN)', spellcheck: 'false' }, s.access_internal || ''),
    access_geo: h('input', { type: 'checkbox', checked: s.access_geo === '1' }),
    access_device: h('input', { type: 'checkbox', checked: s.access_device === '1' }),
    access_device_any_country: h('input', { type: 'checkbox', checked: s.access_device_any_country === '1' }),
    access_device_days: h('input', { type: 'number', min: 0, max: 3650, value: s.access_device_days || '', placeholder: '0 = no caducan' }),
  };
  let countries = new Set(String(s.access_countries || 'ES').split(',').filter(Boolean));
  const chips = h('div.acc-countries');
  const drawChips = () => clear(chips, [...countries].sort().map((c) => h('span.chip.acc-cc', flag(c), ` ${countryName(c)} `,
    h('button.btn.ghost.sm', { type: 'button', 'aria-label': `Quitar ${countryName(c)}`, onclick: () => { countries.delete(c); drawChips(); } }, '×'))),
  countries.size ? null : h('span.muted.small', 'Ningún país elegido.'));
  const sel = h('select', { 'aria-label': 'Añadir país' }, h('option', { value: '' }, '+ Añadir país…'),
    COUNTRIES.map((c) => [c, countryName(c)]).sort((a, b) => a[1].localeCompare(b[1], 'es')).map(([c, n]) => h('option', { value: c }, n)));
  sel.onchange = () => { if (sel.value) countries.add(sel.value); sel.value = ''; drawChips(); };
  drawChips();
  const info = h('div.stack'); const geoBox = h('div.stack');
  const save = async () => {
    const body = { access_internal: f.access_internal.value, access_geo: f.access_geo.checked ? '1' : '0', access_countries: [...countries].join(','),
      access_device: f.access_device.checked ? '1' : '0', access_device_any_country: f.access_device_any_country.checked ? '1' : '0', access_device_days: f.access_device_days.value };
    try { await api('/admin/settings', { method: 'PUT', body }); keepSaved(s, body); toast('Acceso desde fuera guardado', 'ok'); loadInfo(); } catch (e) { toastErr(e); }
  };
  async function loadInfo() {
    let d; try { d = await api('/admin/access'); } catch (e) { clear(info, h('p.error', e.message)); return; }
    const me = d.me;
    clear(info,
      d.proxy_warning ? h('div.acc-warn', '⚠️ ', d.proxy_warning) : null,
      d.https_warning ? h('div.acc-warn', '🔓 ', d.https_warning) : null,
      h('div.acc-me', h('strong', 'Tu conexión ahora: '), `${me.ip} · `, me.internal ? h('span.chip.ok', '🏢 Red interna') : h('span.chip.warn', '🌍 Desde fuera'),
        me.country ? h('span', ' ', flag(me.country), ` ${me.country_name}`) : null,
        me.device ? h('span', ' · ', me.device.ok ? h('span.chip.ok', `🔐 ${me.device.name}`) : h('span.chip', `${me.device.name} (${me.device.status})`)) : null),
      h('div.muted.small', `Siempre internas: ${d.default_nets.join(', ')}.`));
    const g = d.geoip;
    clear(geoBox,
      h('div.small', g.loaded ? `🗺️ Base de países cargada: ${g.rows.toLocaleString('es-ES')} rangos, del ${fmtDateTime(g.file_date)}. Se actualiza sola cada mes.` : h('span.acc-warn', '⚠️ Falta la base de países: mientras no esté, no se bloquea a nadie por país. Descárgala o súbela.')),
      h('div.btn-group',
        h('button.btn.sm', { type: 'button', onclick: async () => { try { const r = await api('/admin/access/geoip/update', { method: 'POST', busy: 'Descargando la base de países…' }); toast(`Base de países descargada (${r.rows.toLocaleString('es-ES')} rangos)`, 'ok'); loadInfo(); } catch (e) { toastErr(e); } } }, '⬇ Descargar ahora'),
        h('button.btn.sm', { type: 'button', onclick: () => upFile.click() }, '⬆ Subir archivo…'),
        h('button.btn.sm.ghost', { type: 'button', onclick: lookup }, '🔎 Comprobar una IP')),
      h('div.muted.small', 'Datos de países: DB-IP «IP to Country Lite» (db-ip.com, licencia CC BY 4.0). Si el servidor no tiene salida a download.db-ip.com, descarga el CSV en otro ordenador y súbelo aquí.'));
  }
  const upFile = h('input', { type: 'file', accept: '.csv,.gz,.csv.gz', hidden: true, onchange: async () => {
    const file = upFile.files[0]; if (!file) return;
    try {
      const r = await fetch('/api/admin/access/geoip/upload', { method: 'POST', headers: { 'X-Requested-With': 'erp', 'Content-Type': 'application/octet-stream' }, body: file, credentials: 'same-origin' });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || r.statusText);
      toast(`Base de países cargada (${j.rows.toLocaleString('es-ES')} rangos)`, 'ok'); loadInfo();
    } catch (e) { toastErr(e); } finally { upFile.value = ''; }
  } });
  async function lookup() {
    const ip = h('input', { placeholder: '83.45.1.2' }); const out = h('div');
    const m = modal({ title: '🔎 Comprobar una IP', size: 'sm', content: h('div.stack', fld('IP', ip), out),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cerrar'), h('button.btn.primary', { onclick: async () => {
        try { const r = await api(`/admin/access/geoip/lookup?ip=${encodeURIComponent(ip.value.trim())}`); clear(out, h('p', r.internal ? '🏢 Red interna' : r.country ? h('span', flag(r.country), ` ${r.country_name} (${r.country})`) : 'País desconocido')); } catch (e) { toastErr(e); }
      } }, 'Comprobar')] });
    ip.focus();
  }
  loadInfo();
  return [
    h('div.card.card-pad.stack', h('h2', 'Redes internas'),
      h('p.muted', 'Desde estas redes (la oficina, la VPN) se entra como siempre, sin más comprobaciones. Lo demás es «desde fuera»: p. ej. quien entra por el reenvío de puertos del router.'),
      info,
      fld('Otras redes internas (además de las privadas)', f.access_internal, 'Una por línea, con su máscara: 192.168.50.0/24, 10.8.0.0/24… o una IP sola. Pon aquí la red de tu VPN si no es privada.')),
    h('div.card.card-pad.stack', h('h2', 'Desde fuera'),
      h('div.set-opts',
        opt(f.access_geo, '🌍 Solo desde estos países', 'Las conexiones de otros países no ven ni la pantalla de acceso.'),
        h('div.acc-geo', chips, sel, geoBox, upFile),
        opt(f.access_device, '🔐 Solo desde dispositivos de confianza', 'Desde fuera, el ERP pide un código del administrador o que se apruebe una solicitud. Las páginas públicas (QR, enlaces de contraseñas) siguen abiertas.'),
        opt(f.access_device_any_country, '✈️ Los dispositivos de confianza entran desde cualquier país', 'Para quien viaja: su dispositivo de confianza vale aunque esté en un país no permitido.')),
      fld('Caducidad de la confianza (días)', f.access_device_days, 'Al pasar estos días hay que volver a pedirla. 0 o vacío: no caduca (se puede quitar a mano).'),
      h('p.muted.small', 'Al guardar se comprueba que no te quedes fuera tú mismo. Los dispositivos, las solicitudes y los códigos están en Seguridad.'),
      h('div.set-foot', h('a.btn', { href: '#/seguridad' }, '🔐 Dispositivos de confianza'), h('div.spacer'), h('button.btn.primary', { onclick: save }, 'Guardar cambios'))),
  ];
}

// ======================= Ajustes › Dominio (Active Directory) =======================
/** Aviso mientras se use ldap:// sin StartTLS: las contraseñas irían sin cifrar. */
function ldapPlain(f) {
  const box = h('div.acc-warn', { hidden: true }, '⚠️ Con ldap:// y sin StartTLS, las contraseñas de Windows viajan sin cifrar entre el ERP y el dominio. Úsalo solo para probar: pon ldaps:// (con el certificado de los controladores) cuanto antes.');
  const upd = () => { box.hidden = !(f.ldap_enabled.checked && /(^|\s)ldap:\/\//i.test(f.ldap_url.value) && !f.ldap_starttls.checked); };
  for (const el of [f.ldap_url, f.ldap_starttls, f.ldap_enabled]) { el.addEventListener('input', upd); el.addEventListener('change', upd); }
  upd();
  return box;
}
export function ldapCard(s, keepSaved) {
  const inp = (k, attrs = {}) => h('input', { value: s[k] || '', ...attrs });
  const f = {
    ldap_enabled: h('input', { type: 'checkbox', checked: s.ldap_enabled === '1' }),
    ldap_url: inp('ldap_url', { placeholder: 'ldaps://dc1.asociacion.local ldaps://dc2.asociacion.local' }),
    ldap_starttls: h('input', { type: 'checkbox', checked: s.ldap_starttls === '1' }),
    ldap_tls_verify: h('input', { type: 'checkbox', checked: s.ldap_tls_verify !== '0' }),
    ldap_ca: h('textarea', { rows: 3, placeholder: '-----BEGIN CERTIFICATE-----\n… (opcional: el de la entidad emisora del dominio)', spellcheck: 'false' }, s.ldap_ca || ''),
    ldap_base_dn: inp('ldap_base_dn', { placeholder: 'DC=asociacion,DC=local' }),
    ldap_bind_dn: inp('ldap_bind_dn', { placeholder: 'CN=svc-erp,OU=Servicios,DC=asociacion,DC=local' }),
    ldap_bind_password: inp('ldap_bind_password', { type: 'password', autocomplete: 'new-password' }),
    ldap_group_dn: inp('ldap_group_dn', { placeholder: 'CN=ERP-Usuarios,OU=Grupos,DC=asociacion,DC=local' }),
    ldap_nested: h('input', { type: 'checkbox', checked: s.ldap_nested !== '0' }),
    ldap_timeout: inp('ldap_timeout', { type: 'number', min: 2, max: 30, placeholder: '8' }),
    ldap_auto_create: h('input', { type: 'checkbox', checked: s.ldap_auto_create === '1' }),
    ldap_default_company: h('select'), ldap_default_center: h('select'), ldap_default_role: h('select'),
  };
  (async () => {
    try {
      const [cos, cens, roles] = await Promise.all([api('/admin/companies'), api('/admin/centers'), api('/admin/roles').then((r) => r.roles)]);
      clear(f.ldap_default_company, h('option', { value: '' }, '—'), cos.map((c) => h('option', { value: c.id, selected: String(c.id) === s.ldap_default_company }, c.name)));
      const drawCen = () => clear(f.ldap_default_center, h('option', { value: '' }, '— Sin centro —'),
        cens.filter((c) => String(c.company_id) === f.ldap_default_company.value).map((c) => h('option', { value: c.id, selected: String(c.id) === s.ldap_default_center }, c.name)));
      f.ldap_default_company.onchange = drawCen; drawCen();
      clear(f.ldap_default_role, h('option', { value: '' }, '—'), roles.map((r) => h('option', { value: r.id, selected: String(r.id) === s.ldap_default_role }, r.name)));
    } catch (e) { toastErr(e); }
  })();
  const body = () => Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value]));
  const save = async () => { const b = body(); try { await api('/admin/settings', { method: 'PUT', body: b }); keepSaved(s, b); toast('Dominio guardado', 'ok'); } catch (e) { toastErr(e); } };
  const testUser = h('input', { placeholder: 'Usuario para probar (opcional): ana o ana@asociacion.local' });
  const out = h('div.small');
  const test = async () => {
    const b = body();
    try {
      await api('/admin/settings', { method: 'PUT', body: b }); keepSaved(s, b);
      const r = await api('/admin/access/ldap/test', { method: 'POST', body: { username: testUser.value }, busy: 'Probando el dominio…' });
      const useDn = (dn) => h('button.btn.sm', { type: 'button', onclick: () => { f.ldap_group_dn.value = dn; test(); } }, `Usar ${dn}`);
      clear(out, h('div.acc-ok', `✔ Conectado con ${r.server}`, r.group ? h('div', `Grupo: ${r.group}`) : null,
        r.group_suggest ? h('div.btn-group', { style: { marginTop: '6px' } }, r.group_suggest.map(useDn)) : null,
        r.user ? h('div', `Usuario: ${r.user}${r.in_group === undefined ? '' : r.in_group ? ' · ✔ está en el grupo' : ' · ✖ NO está en el grupo'}`) : null));
    } catch (e) { clear(out, h('div.acc-warn', `✖ ${e.message}`)); }
  };
  return [
    h('div.card.card-pad.stack', h('h2', 'Conexión con el dominio'),
      h('label.check', f.ldap_enabled, h('strong', 'Entrar con la cuenta del dominio')),
      ldapPlain(f),
      h('p.muted', 'Solo pueden entrar las personas del grupo elegido (también si están dentro de otro grupo que sea miembro). Se entra con «usuario», «DOMINIO\\usuario» o «usuario@dominio». Los usuarios con autenticación «Según Ajustes» usan el dominio si RADIUS no está activado; los super admin pueden entrar siempre con su contraseña local, por si el dominio falla.'),
      h('div.two-col',
        fld('Controladores de dominio', f.ldap_url, 'ldaps://… (puerto 636). Varios, separados por espacios: si uno no responde se prueba el siguiente.'),
        fld('DN base de búsqueda', f.ldap_base_dn),
        fld('Cuenta de servicio (solo lectura)', f.ldap_bind_dn, 'Cuenta normal del dominio, sin privilegios, para buscar a los usuarios.'),
        fld('Contraseña de la cuenta de servicio', f.ldap_bind_password, 'Se guarda cifrada.'),
        fld('Grupo que puede entrar', f.ldap_group_dn),
        fld('Espera por controlador (segundos)', f.ldap_timeout)),
      h('div.set-opts',
        opt(f.ldap_nested, 'Incluir grupos dentro de grupos', 'Recomendado en Active Directory.'),
        opt(f.ldap_starttls, 'StartTLS (con ldap://, puerto 389)', 'Solo si no puedes usar ldaps://. Con ldap:// sin StartTLS las contraseñas viajan sin cifrar: úsalo solo para probar.'),
        opt(f.ldap_tls_verify, 'Comprobar el certificado del controlador', 'Déjalo activado. Si tu dominio usa su propia entidad emisora, pega su certificado abajo.')),
      fld('Certificado de la entidad emisora (PEM)', f.ldap_ca)),
    h('div.card.card-pad.stack', h('h2', 'Primera vez que entra alguien del grupo'),
      h('p.muted', 'Lo normal es darlas de alta tú, eligiendo a quién y con qué permisos, en Usuarios › 🏛️ Importar del dominio. Si prefieres que se creen solas al entrar por primera vez:'),
      h('div.set-opts', opt(f.ldap_auto_create, '👤 Crear su usuario en el ERP al entrar', 'Con su nombre, correo y teléfono del dominio, y el rol, la empresa y el centro de abajo. Si no, tiene que estar dado de alta antes (con Importar del dominio, o con su correo o su «Usuario del dominio»).')),
      h('div.two-col', fld('Empresa', f.ldap_default_company), fld('Centro', f.ldap_default_center), fld('Rol', f.ldap_default_role)),
      h('div.two-col', fld('Probar', testUser)), out,
      h('div.set-foot', h('button.btn', { onclick: test }, '🔌 Guardar y probar'), h('div.spacer'), h('button.btn.primary', { onclick: save }, 'Guardar cambios'))),
  ];
}

// ======================= Seguridad › Dispositivos de confianza =======================
export async function devicesPanel(box) {
  let d;
  try { d = await api('/admin/access'); } catch (e) { clear(box, h('p.error', e.message)); return; }
  const reload = () => devicesPanel(box);
  const act = async (dev, action, label) => {
    const days = action === 'approve' ? null : undefined;
    if (action !== 'approve' && !(await confirmDlg(`¿${label} «${dev.name}»${dev.user_name ? ` de ${dev.user_name}` : ''}?`, { ok: label }))) return;
    try { await api(`/admin/access/devices/${dev.id}/${action}`, { method: 'POST', body: days === null ? {} : {} }); toast('Hecho', 'ok'); reload(); } catch (e) { toastErr(e); }
  };
  const rename = async (dev) => {
    const name = h('input', { value: dev.name, maxlength: 80 });
    const m = modal({ title: 'Renombrar dispositivo', size: 'sm', content: fld('Nombre', name), footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'),
      h('button.btn.primary', { onclick: async () => { try { await api(`/admin/access/devices/${dev.id}/rename`, { method: 'POST', body: { name: name.value } }); m.close(); reload(); } catch (e) { toastErr(e); } } }, 'Guardar')] });
  };
  const where = (x) => h('span.small', x.last_country ? flag(x.last_country) : null, ` ${x.last_ip || ''}${x.last_country ? ` · ${countryName(x.last_country)}` : ''}`);
  const pend = d.devices.filter((x) => x.status === 'pending');
  const act2 = d.devices.filter((x) => x.status === 'active');
  const old = d.devices.filter((x) => !['pending', 'active'].includes(x.status));
  const devRow = (x) => h('tr', { class: x.expired ? 'muted' : '' },
    h('td', h('strong', x.name), h('div.muted.small', x.user_agent ? x.user_agent.slice(0, 80) : '')),
    h('td', x.user_name ? h('span', x.user_name, h('div.muted.small', x.user_email || '')) : h('span.muted', 'Cualquier usuario')),
    h('td', where(x), h('div.muted.small', x.last_seen_at ? `Última vez: ${fmtDateTime(x.last_seen_at)}` : '')),
    h('td.small', x.via === 'request' ? '📨 Solicitud' : '🔑 Código', x.decided_by_name ? h('div.muted', `por ${x.decided_by_name}`) : null,
      x.expires_at ? h('div', { class: x.expired ? 'error' : 'muted' }, `${x.expired ? 'Caducó' : 'Caduca'} ${fmtDateTime(x.expires_at)}`) : null),
    h('td', h('div.btn-group', { style: { flexWrap: 'nowrap' } },
      x.status === 'pending' ? [h('button.btn.sm.primary', { onclick: () => act(x, 'approve', 'Aprobar') }, '✔ Aprobar'), h('button.btn.sm', { onclick: () => act(x, 'deny', 'Rechazar') }, '✖ Rechazar')]
        : x.status === 'active' ? [h('button.btn.sm.ghost', { onclick: () => rename(x) }, 'Renombrar'), h('button.btn.sm.danger', { onclick: () => act(x, 'revoke', 'Quitar la confianza a') }, 'Quitar confianza')]
          : h('span.chip', { denied: 'Rechazado', revoked: 'Sin confianza' }[x.status] || x.status))));
  const table = (list) => h('div.table-wrap', h('table.table', h('thead', h('tr', h('th', 'Dispositivo'), h('th', 'De'), h('th', 'Dónde'), h('th', 'Cómo'), h('th', ''))), h('tbody', list.map(devRow))));
  const codeRow = (c) => h('tr', { class: c.active ? '' : 'muted' },
    h('td', c.user_name || h('span.muted', 'Cualquier usuario'), c.note ? h('div.muted.small', c.note) : null),
    h('td.num', `${c.uses}/${c.max_uses}`),
    h('td.small', c.active ? `Caduca ${fmtDateTime(c.expires_at)}` : c.revoked_at ? 'Anulado' : c.uses >= c.max_uses ? 'Usado' : 'Caducado'),
    h('td.small', c.created_by_name || '', h('div.muted', fmtDateTime(c.created_at))),
    h('td', c.active ? h('button.btn.sm.ghost', { onclick: async () => { if (!(await confirmDlg('¿Anular este código? Ya no servirá.', { ok: 'Anular' }))) return; try { await api(`/admin/access/codes/${c.id}`, { method: 'DELETE' }); reload(); } catch (e) { toastErr(e); } } }, 'Anular') : null));
  const me = d.me;
  clear(box,
    h('div.card', { style: { marginTop: '14px' } }, h('h2', `🔐 Solicitudes de acceso desde fuera${pend.length ? ` (${pend.length})` : ''}`),
      pend.length ? table(pend) : h('p.muted', 'No hay solicitudes pendientes.')),
    h('div.card', { style: { marginTop: '14px' } },
      h('div.page-head', h('h2', `Dispositivos de confianza (${act2.length})`), h('div.btn-group',
        me.device && me.device.ok ? h('span.chip.ok', `Este: ${me.device.name}`) : h('button.btn.sm', { title: 'Hacer de confianza (para ti) el dispositivo desde el que estás', onclick: async () => {
          try { await api('/admin/access/devices/this', { method: 'POST', body: {} }); toast('Este dispositivo ya es de confianza', 'ok'); reload(); } catch (e) { toastErr(e); }
        } }, '🔐 Confiar en este dispositivo'),
        h('button.btn.sm.primary', { onclick: () => newCode(reload) }, '＋ Nuevo código'))),
      act2.length ? table(act2) : h('p.muted', 'Todavía no hay dispositivos de confianza.'),
      h('p.muted.small', `Tu conexión: ${me.ip} · ${me.internal ? 'red interna' : `desde fuera${me.country_name ? ` (${me.country_name})` : ''}`}. Las reglas (países, exigir dispositivo) están en Ajustes › Acceso desde fuera.`)),
    h('div.card', { style: { marginTop: '14px' } }, h('h2', 'Códigos'),
      d.codes.length ? h('div.table-wrap', h('table.table', h('thead', h('tr', h('th', 'Para'), h('th', 'Usos'), h('th', 'Estado'), h('th', 'Creado por'), h('th', ''))), h('tbody', d.codes.map(codeRow))))
        : h('p.muted', 'Crea un código y dáselo a la persona: lo escribe en su dispositivo (o abre el enlace) y queda de confianza.')),
    old.length ? h('details.card', { style: { marginTop: '14px' } }, h('summary', h('strong', `Rechazados y retirados (${old.length})`)), table(old)) : null);
}

async function newCode(done) {
  let users = [];
  try { users = await api('/admin/users'); } catch (e) { toastErr(e); return; }
  const user = h('select', h('option', { value: '' }, 'Cualquier usuario (el que entre en ese dispositivo)'), users.filter((u) => u.active && !u.deleted_at).map((u) => h('option', { value: u.id }, `${u.name} · ${u.email}`)));
  const days = h('select', [[1, '1 día'], [3, '3 días'], [7, '7 días'], [30, '30 días']].map(([v, l]) => h('option', { value: v, selected: v === 7 }, l)));
  const uses = h('input', { type: 'number', min: 1, max: 50, value: 1 });
  const note = h('input', { maxlength: 200, placeholder: 'Para qué es (p. ej. «portátil de Ana, teletrabajo»)' });
  const m = modal({ title: '🔑 Nuevo código de dispositivo de confianza', size: 'sm',
    content: h('div.stack', fld('Para', user, 'Si eliges a alguien, el dispositivo solo valdrá para esa persona.'), h('div.two-col', fld('Caduca en', days), fld('Dispositivos que puede dar de alta', uses)), fld('Nota', note)),
    footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
      try {
        const r = await api('/admin/access/codes', { method: 'POST', body: { user_id: user.value, days: days.value, uses: uses.value, note: note.value } });
        m.close(); showCode(r); done();
      } catch (e) { toastErr(e); }
    } }, 'Crear código')] });
}
function showCode(r) {
  const base = (state.publicUrl || location.origin).replace(/\/$/, '');
  const link = `${base}/#/acceso?c=${encodeURIComponent(r.code)}`;
  const copy = (t) => navigator.clipboard.writeText(t).then(() => toast('Copiado', 'ok'), () => toast('No se pudo copiar: selecciónalo a mano', 'error'));
  const m = modal({ title: '🔑 Código creado', size: 'sm',
    content: h('div.stack',
      h('div.acc-code', r.code),
      h('p.muted.small', `Sirve para ${r.uses} dispositivo${r.uses > 1 ? 's' : ''} y caduca en ${r.days} día${r.days > 1 ? 's' : ''}. Solo se ve ahora: cópialo y dáselo a la persona por un medio de confianza.`),
      fld('Enlace directo', h('input', { value: link, readonly: true, onfocus: (e) => e.target.select() }))),
    footer: [h('button.btn', { onclick: () => copy(r.code) }, '⧉ Copiar código'), h('button.btn', { onclick: () => copy(link) }, '⧉ Copiar enlace'), h('div.spacer'), h('button.btn.primary', { onclick: () => m.close() }, 'Hecho')] });
}

// ======================= Usuarios › Importar del dominio =======================
/** Lista las personas del grupo del dominio y da de alta en el ERP a las elegidas, con los accesos que se indiquen. */
export async function importFromDomain({ companies, centers, houses, roles }, done) {
  let list;
  try { list = await api('/admin/access/ldap/members', { busy: 'Leyendo el grupo del dominio…' }); }
  catch (e) { toastErr(e); return; }
  const picked = new Set();
  let q = '', showAll = false;
  const body = h('div.table-wrap.imp-list');
  const count = h('strong');
  const state = (m) => (m.erp_user ? h('span.chip.ok', { title: m.erp_user.email }, '✔ Ya en el ERP') : m.disabled ? h('span.chip', 'Desactivada en el dominio')
    : !m.mail ? h('span.chip.warn', { title: 'Ponle el correo en el dominio para poder darla de alta' }, 'Sin correo') : h('span.chip', 'Nueva'));
  const can = (m) => !m.erp_user && !m.disabled && !!m.mail;
  const draw = () => {
    const rows = list.filter((m) => (showAll || can(m)) && (!q || `${m.name} ${m.sam} ${m.mail}`.toLowerCase().includes(q)));
    const all = h('input', { type: 'checkbox', 'aria-label': 'Marcar todas', checked: rows.some(can) && rows.filter(can).every((m) => picked.has(m.sam)),
      onchange: (e) => { rows.filter(can).forEach((m) => (e.target.checked ? picked.add(m.sam) : picked.delete(m.sam))); draw(); } });
    clear(body, rows.length ? h('table.table', h('thead', h('tr', h('th', all), h('th', 'Nombre'), h('th', 'Usuario'), h('th', 'Correo'), h('th', ''))),
      h('tbody', rows.map((m) => h('tr', { class: can(m) ? '' : 'muted' },
        h('td', can(m) ? h('input', { type: 'checkbox', 'aria-label': `Marcar a ${m.name}`, checked: picked.has(m.sam), onchange: (e) => { e.target.checked ? picked.add(m.sam) : picked.delete(m.sam); count.textContent = String(picked.size); } }) : null),
        h('td', m.name), h('td.small', m.sam), h('td.small', m.mail || '—'), h('td', state(m))))))
      : h('p.muted', list.length ? 'Nadie pendiente de dar de alta: todas las personas del grupo ya tienen usuario en el ERP.' : 'El grupo está vacío.'));
    count.textContent = String(picked.size);
  };
  const nNew = list.filter(can).length;
  // accesos que tendrán las personas que se den de alta (como en la ficha del usuario)
  const asgList = h('div.stack');
  const addAsg = () => {
    const comp = h('select', { 'aria-label': 'Empresa' }, companies.map((c) => h('option', { value: c.id }, c.name)));
    const cen = h('select', { 'aria-label': 'Centro' });
    const hou = h('select', { 'aria-label': 'Casa', title: 'Solo en una casa del centro (opcional)' });
    const fillHouses = () => {
      const hs = (houses || []).filter((x) => cen.value && String(x.center_id) === cen.value && !x.deleted_at && x.active);
      clear(hou, h('option', { value: '' }, cen.value ? 'Todas las casas' : '—'), hs.map((x) => h('option', { value: x.id }, `🏠 ${x.name}`)));
      hou.disabled = !hs.length;
    };
    const fillCenters = () => { clear(cen, h('option', { value: '' }, 'Todos los centros'), centers.filter((c) => String(c.company_id) === comp.value).map((c) => h('option', { value: c.id }, `${c.code ? c.code + ' · ' : ''}${c.name}`))); fillHouses(); };
    comp.onchange = fillCenters; cen.onchange = fillHouses; fillCenters();
    const role = h('select', { 'aria-label': 'Rol' }, roles.map((r) => h('option', { value: r.id }, r.name)));
    const row = h('div.row.asg', { style: { flexWrap: 'nowrap' } }, comp, cen, hou, role, h('button.btn.icon.ghost', { 'aria-label': 'Quitar este acceso', onclick: () => row.remove() }, '✕'));
    row.get = () => ({ company_id: comp.value, center_id: cen.value || null, house_id: hou.value || null, role_id: role.value });
    asgList.append(row);
  };
  addAsg();
  const search = h('input', { type: 'search', placeholder: 'Buscar en el grupo…', oninput: (e) => { q = e.target.value.toLowerCase(); draw(); } });
  const allChk = h('label.check', h('input', { type: 'checkbox', onchange: (e) => { showAll = e.target.checked; draw(); } }), 'Ver también las que ya tienen usuario');
  const m = modal({ title: '🏛️ Importar del dominio', size: 'lg',
    content: h('div.stack',
      h('p.muted', `Personas del grupo del dominio (${list.length}; ${nNew} sin usuario en el ERP). Marca a quién dar de alta: entrarán con su usuario y contraseña de Windows.`),
      h('div.row', h('div.search', { style: { flex: '1' } }, search), allChk),
      body,
      h('h3.set-sub', 'Con estos accesos'),
      h('p.muted.small', 'Empresa › centro › casa › rol, como en la ficha del usuario. Después puedes cambiárselos a cada persona en Usuarios.'),
      asgList,
      h('div', h('button.btn.sm', { type: 'button', onclick: () => addAsg() }, '＋ Añadir acceso'))),
    footer: [h('span.muted', 'Marcadas: ', count), h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'),
      h('button.btn.primary', { onclick: async () => {
        if (!picked.size) { toast('Marca al menos una persona', 'error'); return; }
        const assignments = [...asgList.children].map((r) => r.get());
        if (!assignments.length) { toast('Añade al menos un acceso', 'error'); return; }
        try {
          const r = await api('/admin/access/ldap/import', { method: 'POST', body: { users: [...picked], assignments }, busy: 'Dando de alta…' });
          m.close();
          if (r.created.length) toast(`${r.created.length} usuario${r.created.length > 1 ? 's' : ''} dado${r.created.length > 1 ? 's' : ''} de alta`, 'ok');
          if (r.skipped.length) modal({ title: 'No se han dado de alta', size: 'sm', content: h('ul', r.skipped.map((x) => h('li', `${x.sam}: ${x.reason}`))) });
          done();
        } catch (e) { toastErr(e); }
      } }, 'Dar de alta')] });
  draw();
}
