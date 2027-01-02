// Seguridad, con el diseño de Roles: a la izquierda los apartados (bloqueados, intentos fallidos y, para el super admin,
// solicitudes de acceso desde fuera, dispositivos de confianza y códigos) con su número; a la derecha el apartado en tarjetas.
// El super admin ve y desbloquea todo; el administrador de centro, los usuarios de sus centros.
import { api, h, clear, toast, toastErr, confirmDlg, fmtDateTime, state, modal } from './core.js';
import { newCode, flag, countryName } from './access.js';

const initials = (s) => String(s || '?').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

export async function renderSecurity(root) {
  const sup = !!state.me.is_superadmin;
  let blocks = null, acc = null, lk = null, cur = null, qrq = '';
  const items = h('div.rl-items');
  const main = h('section.rl-editor.sec-main', { 'aria-live': 'polite' });
  const refresh = h('button.btn', { onclick: () => load() }, '↻ Actualizar');
  clear(root, h('div.page-head', h('div.title', h('div', h('h1', 'Seguridad'),
    h('div.muted.small', `Usuarios y conexiones (IP) bloqueados por intentos fallidos de acceso y los fallos de las últimas 24 horas${sup ? '; solicitudes, dispositivos de confianza y códigos para entrar desde fuera, y los enlaces activos (contraseñas enviadas, códigos QR, claves de API) para quitarlos' : ''}.`))), h('div.btn-group', refresh)),
  h('div.rl-layout', h('aside.rl-list.sec-list', h('div.ad-group', 'Bloqueos'), items), main));

  const S = () => {
    const rows = blocks ? blocks.rows : [];
    const devs = acc ? acc.devices : [];
    const list = [
      { id: 'bloqueados', group: 'Bloqueos', ico: '⛔', title: 'Bloqueados', sub: 'Usuarios y conexiones que no pueden entrar ahora', n: rows.filter((r) => r.blocked).length, alert: true },
      { id: 'fallos', group: 'Bloqueos', ico: '⚠️', title: 'Intentos fallidos', sub: 'Fallos de las últimas 24 horas, sin bloqueo todavía', n: rows.filter((r) => !r.blocked).length },
    ];
    if (sup) list.push(
      { id: 'solicitudes', group: 'Acceso desde fuera', ico: '📨', title: 'Solicitudes', sub: 'Dispositivos que piden permiso para entrar desde fuera', n: devs.filter((x) => x.status === 'pending').length, alert: true },
      { id: 'dispositivos', group: 'Acceso desde fuera', ico: '🔐', title: 'Dispositivos de confianza', sub: 'Pueden entrar desde fuera', n: devs.filter((x) => x.status === 'active').length },
      { id: 'codigos', group: 'Acceso desde fuera', ico: '🔑', title: 'Códigos', sub: 'Para dar de alta un dispositivo sin solicitud', n: acc ? acc.codes.filter((c) => c.active).length : 0, total: acc ? acc.codes.length : 0 },
      { id: 'retirados', group: 'Acceso desde fuera', ico: '🗃', title: 'Rechazados y retirados', sub: 'Solicitudes rechazadas y dispositivos sin confianza', n: devs.filter((x) => !['pending', 'active'].includes(x.status)).length },
      { id: 'l-pass', group: 'Enlaces activos', ico: '🔗', title: 'Contraseñas enviadas', sub: 'Enlaces para ver una contraseña que aún se pueden abrir', n: lk ? lk.shares.length : 0, alert: true },
      { id: 'l-qr', group: 'Enlaces activos', ico: '📱', title: 'Códigos QR', sub: 'Páginas públicas que se abren al escanear un QR', n: lk ? lk.qrs.length : 0 },
      { id: 'l-codes', group: 'Enlaces activos', ico: '🔑', title: 'Códigos de acceso', sub: 'Enlaces y códigos para dar de alta un dispositivo', n: acc ? acc.codes.filter((c) => c.active).length : 0, alert: true },
      { id: 'l-keys', group: 'Enlaces activos', ico: '🧩', title: 'Claves de API', sub: 'Programas que entran con clave', n: lk ? lk.keys.length : 0 });
    return list;
  };

  function paintNav() {
    const out = []; let last = 'Bloqueos';
    for (const x of S()) {
      if (x.group !== last) { out.push(h('div.ad-group', x.group)); last = x.group; }
      out.push(h('button.rl-item', { type: 'button', class: x.id === cur ? 'on' : '', 'aria-current': x.id === cur ? 'true' : null, onclick: () => { cur = x.id; paintNav(); paintMain(); } },
        h('span.rl-av.sec-av', { 'aria-hidden': 'true' }, x.ico), h('span.rl-it', h('strong', x.title), h('span', x.sub)),
        h('span.sec-n', { class: x.n && x.alert ? 'alert' : x.n ? '' : 'zero' }, String(x.n))));
    }
    clear(items, out);
  }

  // ---------- filas (como las aplicaciones de Roles: icono, texto y acciones)
  const row = (av, title, meta, chips, actions, cls = '') => h('div.sec-row', { class: cls }, av, h('div.sec-t', h('strong', title), meta ? h('span', meta) : null, chips && chips.length ? h('div.sec-chips', chips) : null), h('div.sec-a', actions));
  const until = (r) => { const d0 = new Date(String(r.blocked_until).replace(' ', 'T') + 'Z'); return isNaN(d0) ? '' : d0.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }); };
  const unblock = async (r) => {
    const name = r.kind === 'ip' ? `la conexión ${r.target}` : `a ${r.user_name || r.last_ident}`;
    if (!(await confirmDlg(`¿Desbloquear ${name}? Se ponen a cero sus intentos fallidos.`, { title: '🔓 Desbloquear', ok: 'Desbloquear' }))) return;
    try { await api(`/security/blocks/${r.id}/unblock`, { method: 'POST' }); toast('Desbloqueado', 'ok'); load(); } catch (e) { toastErr(e); }
  };
  const blockRow = (r) => row(h('span.rl-av', { class: r.kind === 'ip' ? 'sec-av' : '', 'aria-hidden': 'true' }, r.kind === 'ip' ? '🌐' : initials(r.user_name || r.last_ident)),
    r.kind === 'ip' ? r.target : (r.user_name || r.last_ident),
    [r.kind === 'ip' ? 'Conexión (IP)' : r.user_email || 'Usuario', `último intento ${fmtDateTime(r.last_at)}`, r.last_ip && r.kind !== 'ip' ? `desde ${r.last_ip}` : null, r.kind === 'ip' && r.last_ident ? `como «${r.last_ident}»` : null].filter(Boolean).join(' · '),
    [r.blocked ? h('span.chip.danger', `⛔ Bloqueado hasta las ${until(r)}`) : h('span.chip.warn', 'Con fallos'), h('span.chip', `${r.failures} fallo${r.failures === 1 ? '' : 's'}`)],
    h('button.btn.sm', { class: r.blocked ? 'primary' : '', onclick: () => unblock(r) }, r.blocked ? '🔓 Desbloquear' : 'Poner a cero'), r.blocked ? 'danger' : '');

  const reloadAcc = async () => { try { acc = await api('/admin/access'); } catch (e) { toastErr(e); } paintNav(); paintMain(); };
  const act = async (dev, action, label) => {
    if (action !== 'approve' && !(await confirmDlg(`¿${label} «${dev.name}»${dev.user_name ? ` de ${dev.user_name}` : ''}?`, { ok: label }))) return;
    try { await api(`/admin/access/devices/${dev.id}/${action}`, { method: 'POST', body: {} }); toast('Hecho', 'ok'); reloadAcc(); } catch (e) { toastErr(e); }
  };
  const rename = (dev) => {
    const name = h('input', { value: dev.name, maxlength: 80, id: 'sec-dev-name' });
    const m = modal({ title: 'Renombrar dispositivo', size: 'sm', content: h('div.field', h('label', { for: 'sec-dev-name' }, 'Nombre'), name), footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'),
      h('button.btn.primary', { onclick: async () => { try { await api(`/admin/access/devices/${dev.id}/rename`, { method: 'POST', body: { name: name.value } }); m.close(); reloadAcc(); } catch (e) { toastErr(e); } } }, 'Guardar')] });
  };
  const devRow = (x) => row(h('span.rl-av.sec-av', { 'aria-hidden': 'true' }, /iphone|android|móvil|ipad/i.test(`${x.name} ${x.user_agent || ''}`) ? '📱' : '💻'), x.name,
    [x.user_name ? `${x.user_name}${x.user_email ? ` (${x.user_email})` : ''}` : 'Cualquier usuario', x.last_seen_at ? `última vez ${fmtDateTime(x.last_seen_at)}` : null].filter(Boolean).join(' · '),
    [x.last_ip ? h('span.chip', x.last_country ? flag(x.last_country) : null, ` ${x.last_ip}${x.last_country ? ` · ${countryName(x.last_country)}` : ''}`) : null,
      h('span.chip', x.via === 'request' ? '📨 Por solicitud' : '🔑 Por código', x.decided_by_name ? ` · ${x.decided_by_name}` : ''),
      x.expires_at ? h('span.chip', { class: x.expired ? 'danger' : '' }, `${x.expired ? 'Caducó' : 'Caduca'} ${fmtDateTime(x.expires_at)}`) : null,
      x.status === 'denied' ? h('span.chip', 'Rechazado') : x.status === 'revoked' ? h('span.chip', 'Sin confianza') : null],
    x.status === 'pending' ? [h('button.btn.sm.primary', { onclick: () => act(x, 'approve', 'Aprobar') }, '✔ Aprobar'), h('button.btn.sm', { onclick: () => act(x, 'deny', 'Rechazar') }, '✖ Rechazar')]
      : x.status === 'active' ? [h('button.btn.sm', { onclick: () => rename(x) }, 'Renombrar'), h('button.btn.sm.danger', { onclick: () => act(x, 'revoke', 'Quitar la confianza a') }, 'Quitar confianza')] : null,
    `${x.expired ? 'off' : ''} ${x.status === 'pending' ? 'warn' : ''}`, x.user_agent);
  const codeRow = (c) => row(h('span.rl-av.sec-av', { 'aria-hidden': 'true' }, '🔑'), c.user_name || 'Cualquier usuario',
    [c.note, `creado por ${c.created_by_name || '—'} el ${fmtDateTime(c.created_at)}`].filter(Boolean).join(' · '),
    [h('span.chip', `${c.uses}/${c.max_uses} usos`), h('span.chip', { class: c.active ? 'ok' : '' }, c.active ? `Caduca ${fmtDateTime(c.expires_at)}` : c.revoked_at ? 'Anulado' : c.uses >= c.max_uses ? 'Usado' : 'Caducado')],
    c.active ? h('button.btn.sm.ghost', { onclick: async () => { if (!(await confirmDlg('¿Anular este código? Ya no servirá.', { ok: 'Anular' }))) return; try { await api(`/admin/access/codes/${c.id}`, { method: 'DELETE' }); reloadAcc(); } catch (e) { toastErr(e); } } }, 'Anular') : null, c.active ? '' : 'off');

  // ---------- enlaces activos
  const reloadLinks = async () => { try { lk = await api('/admin/access/links'); } catch (e) { toastErr(e); } paintNav(); paintMain(); };
  const recOf = (x) => [x.app_name, `Nº ${x.number}`, x.company_name].filter(Boolean).join(' · ');
  const openRec = (x) => h('a.btn.sm.ghost', { href: `#/app/${x.app_key}/${x.record_id}`, title: 'Abrir el registro' }, 'Abrir');
  const shareRow = (x) => row(h('span.rl-av.sec-av', { 'aria-hidden': 'true' }, x.app_icon || '🔗'), `${x.title || `Nº ${x.number}`} · ${x.field_label || x.field_key}`,
    [recOf(x), `enviado por ${x.created_by_name || '—'} el ${fmtDateTime(x.created_at)}`].join(' · '),
    [h('span.chip', `${x.views}/${x.max_views} vista${x.max_views === 1 ? '' : 's'}`), h('span.chip.warn', `Caduca ${fmtDateTime(x.expires_at)}`), h('span.chip.mono', x.code)],
    [openRec(x), h('button.btn.sm.danger', { onclick: async () => {
      if (!(await confirmDlg(`¿Quitar el enlace de «${x.title || x.field_label}»? Quien lo tenga ya no podrá ver la contraseña.`, { title: '🔗 Quitar enlace', ok: 'Quitar' }))) return;
      try { await api(`/admin/access/links/share/${encodeURIComponent(x.code)}`, { method: 'DELETE' }); toast('Enlace quitado', 'ok'); reloadLinks(); } catch (e) { toastErr(e); }
    } }, 'Quitar')]);
  const qrRow = (x) => row(h('span.rl-av.sec-av', { 'aria-hidden': 'true' }, x.app_icon || '📱'), x.title || `Nº ${x.number}`,
    [recOf(x), x.field_label].filter(Boolean).join(' · '),
    [x.protected ? h('span.chip.ok', '🔒 Con código de 6 cifras') : h('span.chip.warn', '🌐 Sin código: lo ve quien lo escanee'),
      x.accepts_input ? h('span.chip', '✍ Recoge datos') : null, x.pending ? h('span.chip.warn', `${x.pending} pendiente${x.pending === 1 ? '' : 's'} de revisar`) : null, h('span.chip.mono', `…${x.token_end}`)],
    [openRec(x), h('button.btn.sm.danger', { onclick: async () => {
      if (!(await confirmDlg(`¿Anular el código QR de «${x.title || `Nº ${x.number}`}»? El QR impreso deja de abrir nada. Si hace falta, se vuelve a activar desde la ficha con un código nuevo.`, { title: '📱 Anular código QR', ok: 'Anular' }))) return;
      try { await api(`/admin/access/links/qr/${x.record_id}/${encodeURIComponent(x.field_key)}/revoke`, { method: 'POST', body: {} }); toast('Código anulado: el QR impreso ya no sirve', 'ok'); reloadLinks(); } catch (e) { toastErr(e); }
    } }, 'Anular')]);
  const keyRow = (k) => row(h('span.rl-av.sec-av', { 'aria-hidden': 'true' }, '🧩'), k.name || k.key_id,
    [`como ${k.user_name || '—'}`, k.last_used_at ? `último uso ${fmtDateTime(k.last_used_at)}${k.last_ip ? ` desde ${k.last_ip}` : ''}` : 'sin usar todavía'].join(' · '),
    [h('span.chip', `${k.uses} uso${k.uses === 1 ? '' : 's'}`), k.expires_at ? h('span.chip', `Caduca ${fmtDateTime(k.expires_at)}`) : h('span.chip.warn', 'No caduca'), k.allow_ips ? h('span.chip', `Solo ${k.allow_ips}`) : null],
    h('button.btn.sm.danger', { onclick: async () => {
      if (!(await confirmDlg(`¿Revocar la clave «${k.name || k.key_id}»? El programa que la use dejará de poder entrar.`, { title: '🧩 Revocar clave', ok: 'Revocar' }))) return;
      try { await api(`/admin/access/links/key/${k.id}`, { method: 'DELETE' }); toast('Clave revocada', 'ok'); reloadLinks(); } catch (e) { toastErr(e); }
    } }, 'Revocar'));

  function paintMain() {
    const x = S().find((y) => y.id === cur) || S()[0];
    const card = (title, help, list, empty) => h('div.card.rl-card', title ? h('h2.ad-h', title) : null, help ? h('p.muted.small', help) : null,
      list.length ? h('div.sec-rows', list) : h('div.ap-empty', empty));
    const actions = [];
    let body = [];
    if (x.id === 'bloqueados' || x.id === 'fallos') {
      const rows = blocks ? blocks.rows.filter((r) => (x.id === 'bloqueados' ? r.blocked : !r.blocked)) : [];
      const R = blocks && blocks.rules;
      body = [card(null, null, rows.map(blockRow), x.id === 'bloqueados' ? 'Nadie bloqueado ahora mismo. 👍' : 'Sin intentos fallidos en las últimas 24 horas.'),
        R ? h('div.card.rl-card.sec-rules', h('h2.ad-h', 'Reglas de bloqueo'), h('div.rl-opts',
          h('div.rl-opt', h('span.rl-opt-ico', '👤'), h('div.rl-opt-t', h('strong', 'Usuario'), h('span', `Se bloquea ${R.user.blockMin} minutos tras ${R.user.max} intentos fallidos en ${R.user.windowMin} minutos, desde cualquier sitio.`))),
          h('div.rl-opt', h('span.rl-opt-ico', '🌐'), h('div.rl-opt-t', h('strong', 'Conexión (IP)'), h('span', `Se bloquea ${R.ip.blockMin} minutos tras ${R.ip.max} fallos en ${R.ip.windowMin} minutos.`)))),
        h('p.muted.small', blocks.super ? 'Como super administrador ves y desbloqueas todo.' : 'Ves y desbloqueas a los usuarios de tus centros (las conexiones las desbloquea el super administrador).')) : null];
    } else if (acc) {
      const me = acc.me;
      const devs = acc.devices;
      if (x.id === 'solicitudes') body = [card(null, 'Al aprobar, ese dispositivo podrá entrar desde fuera (con su usuario y contraseña de siempre).', devs.filter((d) => d.status === 'pending').map(devRow), 'No hay solicitudes pendientes.')];
      if (x.id === 'dispositivos') {
        actions.push(me.device && me.device.ok ? h('span.chip.ok', `Este: ${me.device.name}`) : h('button.btn.sm', { title: 'Hacer de confianza (para ti) el dispositivo desde el que estás', onclick: async () => {
          try { await api('/admin/access/devices/this', { method: 'POST', body: {} }); toast('Este dispositivo ya es de confianza', 'ok'); reloadAcc(); } catch (e) { toastErr(e); }
        } }, '🔐 Confiar en este dispositivo'));
        body = [card(null, `Tu conexión: ${me.ip} · ${me.internal ? 'red interna' : `desde fuera${me.country_name ? ` (${me.country_name})` : ''}`}. Las reglas (países, exigir dispositivo) están en Ajustes › Acceso desde fuera.`,
          devs.filter((d) => d.status === 'active').map(devRow), 'Todavía no hay dispositivos de confianza.')];
      }
      if (x.id === 'codigos') body = [card(null, 'Crea un código y dáselo a la persona: lo escribe en su dispositivo (o abre el enlace) y queda de confianza.', acc.codes.map(codeRow), 'Todavía no hay códigos.')];
      if (x.id === 'retirados') body = [card(null, null, devs.filter((d) => !['pending', 'active'].includes(d.status)).map(devRow), 'No hay ninguno.')];
      if (x.id === 'l-codes' && acc.codes.filter((c) => c.active).length > 1) actions.push(h('button.btn.sm.danger', { onclick: async () => {
        if (!(await confirmDlg('¿Anular todos los códigos de acceso que aún valen? Los dispositivos ya de confianza no se tocan.', { title: '🔑 Anular todos', ok: 'Anular todos' }))) return;
        try { const r = await api('/admin/access/links/codes', { method: 'DELETE' }); toast(`${r.revoked} códigos anulados`, 'ok'); reloadAcc(); } catch (e) { toastErr(e); }
      } }, 'Anular todos'));
      if (x.id === 'l-codes') body = [card(null, 'Cada código (o su enlace) sirve para dar de alta un dispositivo de confianza hasta que caduca o se gasta. Anula los que ya no hagan falta.', acc.codes.filter((c) => c.active).map(codeRow), 'No hay códigos activos. 👍')];
      if (lk && x.id === 'l-pass') {
        if (lk.shares.length > 1) actions.push(h('button.btn.sm.danger', { onclick: async () => {
          if (!(await confirmDlg(`¿Quitar los ${lk.shares.length} enlaces de contraseña activos?`, { title: '🔗 Quitar todos', ok: 'Quitar todos' }))) return;
          try { const r = await api('/admin/access/links/share/todos', { method: 'DELETE' }); toast(`${r.removed} enlaces quitados`, 'ok'); reloadLinks(); } catch (e) { toastErr(e); }
        } }, 'Quitar todos'));
        body = [card(null, 'Enlaces de «Enviar contraseña» que todavía no han caducado ni se han gastado. Al quitarlo, quien lo tenga ya no podrá ver la contraseña.', lk.shares.map(shareRow), 'No hay enlaces de contraseña activos. 👍')];
      }
      if (lk && x.id === 'l-qr') {
        const q = h('input', { type: 'search', value: qrq, placeholder: 'Buscar por app, nombre o Nº…', 'aria-label': 'Buscar códigos QR', oninput: () => { qrq = q.value; paintList(); } });
        const list = h('div');
        const shown = () => { const t = qrq.trim().toLowerCase(); return lk.qrs.filter((r) => !t || `${r.app_name} ${r.title} ${r.number} ${r.company_name || ''}`.toLowerCase().includes(t)); };
        const allBtn = h('button.btn.sm.danger', { onclick: async () => {
          const rows = shown(); const filtered = rows.length !== lk.qrs.length;
          if (!rows.length) return;
          if (!(await confirmDlg(`¿Anular ${filtered ? `los ${rows.length} códigos QR que salen en la búsqueda` : `los ${rows.length} códigos QR`}? Los QR impresos dejarán de abrir nada.`, { title: '📱 Anular todos', ok: `Anular ${rows.length}` }))) return;
          try {
            const r = await api('/admin/access/links/qr/revoke-all', { method: 'POST', body: filtered ? { items: rows.map((x) => ({ record_id: x.record_id, field_key: x.field_key })) } : { all: true } });
            toast(`${r.revoked} código${r.revoked === 1 ? '' : 's'} QR anulado${r.revoked === 1 ? '' : 's'}`, 'ok'); qrq = ''; reloadLinks();
          } catch (e) { toastErr(e); }
        } }, 'Anular todos');
        if (lk.qrs.length > 1) actions.push(allBtn);
        const paintList = () => {
          const t = qrq.trim().toLowerCase();
          const rows = shown();
          allBtn.textContent = t ? `Anular los ${rows.length} buscados` : 'Anular todos';
          clear(list, rows.length ? h('div.sec-rows', rows.slice(0, 200).map(qrRow), rows.length > 200 ? h('p.muted.small', `… y ${rows.length - 200} más: busca para encontrarlos.`) : null) : h('div.ap-empty', t ? 'Ninguno coincide.' : 'No hay códigos QR.'));
        };
        paintList();
        const open = lk.qrs.filter((r) => !r.protected).length;
        body = [h('div.card.rl-card', h('p.muted.small', `Cada registro con campo «Código QR» tiene una página pública que se abre al escanearlo${open ? `; ${open} no piden código de 6 cifras` : ''}. «Anular» la deja sin página pública: el QR impreso deja de abrir nada y la ficha sale de esta lista (se vuelve a activar desde la ficha, con un código nuevo).`), q, list)];
      }
      if (lk && x.id === 'l-keys') body = [card(null, 'Claves con las que otros programas entran en el ERP. Se crean en Ajustes › Sistema › Claves de API.', lk.keys.map(keyRow), 'No hay claves de API activas.')];
      if (['dispositivos', 'codigos'].includes(x.id)) actions.push(h('button.btn.sm.primary', { onclick: () => newCode(reloadAcc) }, '＋ Nuevo código'));
    }
    clear(main, h('div.card.rl-card.rl-headcard', h('div.rl-head', h('span.rl-av.big.sec-av', { 'aria-hidden': 'true' }, x.ico),
      h('div.rl-head-t', h('h2.ad-title', x.title), h('span.muted', x.sub)),
      h('div.rl-head-a', h('span.chip', { class: x.n && x.alert && !x.id.startsWith('l-') ? 'danger' : '' }, x.id === 'codigos' ? `${x.n} activo${x.n === 1 ? '' : 's'} de ${x.total}` : String(x.n)), actions))), body);
  }

  async function load() {
    [blocks, acc, lk] = await Promise.all([api('/security/blocks').catch((e) => { toastErr(e); return null; }), sup ? api('/admin/access').catch((e) => { toastErr(e); return null; }) : null,
      sup ? api('/admin/access/links').catch((e) => { toastErr(e); return null; }) : null]);
    // de entrada, lo que pide atención: bloqueados, solicitudes pendientes o, si no, los dispositivos
    if (!cur && sup && /enlaces/.test(location.hash)) cur = 'l-pass'; // #/seguridad?ver=enlaces
    if (!cur) { const l = S(); cur = (l.find((y) => y.alert && y.n && !y.id.startsWith('l-')) || l[0]).id; }
    paintNav(); paintMain();
  }
  await load();
}
