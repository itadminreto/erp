// Seguridad: usuarios e IP bloqueados por intentos fallidos de acceso. El super admin ve y desbloquea todo;
// el administrador de centro, los usuarios de sus centros.
import { api, h, clear, toast, toastErr, confirmDlg, fmtDateTime, state } from './core.js';
import { devicesPanel } from './access.js';

export async function renderSecurity(root) {
  const box = h('div');
  const devBox = h('div', { style: { marginBottom: '14px' } }); // dispositivos de confianza (solo el super admin)
  const refresh = h('button.btn', { onclick: () => { load(); if (state.me.is_superadmin) devicesPanel(devBox); } }, '↻ Actualizar');
  clear(root, h('div.page-head', h('div.title', h('div', h('h1', '🔒 Seguridad'), h('div.muted.small', `Usuarios y conexiones (IP) bloqueados por intentos fallidos de acceso, y los fallos de las últimas 24 horas${state.me.is_superadmin ? '; dispositivos de confianza para entrar desde fuera' : ''}.`))), h('div.btn-group', refresh)), devBox, box);
  if (state.me.is_superadmin) devicesPanel(devBox);
  async function load() {
    let d;
    try { d = await api('/security/blocks'); } catch (e) { clear(box, h('div.empty', h('p', e.message))); return; }
    const R = d.rules;
    const rows = d.rows;
    const blocked = rows.filter((r) => r.blocked);
    const who = (r) => (r.kind === 'ip' ? h('span', h('strong', `🌐 ${r.target}`), h('div.muted.small', 'Conexión (IP)'))
      : h('span', h('strong', `👤 ${r.user_name || r.last_ident}`), h('div.muted.small', r.user_email || '')));
    const until = (r) => { const d0 = new Date(String(r.blocked_until).replace(' ', 'T') + 'Z'); return isNaN(d0) ? '' : d0.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }); };
    const unblock = async (r) => {
      const name = r.kind === 'ip' ? `la conexión ${r.target}` : `a ${r.user_name || r.last_ident}`;
      if (!(await confirmDlg(`¿Desbloquear ${name}? Se ponen a cero sus intentos fallidos.`, { title: '🔓 Desbloquear', ok: 'Desbloquear' }))) return;
      try { await api(`/security/blocks/${r.id}/unblock`, { method: 'POST' }); toast('Desbloqueado', 'ok'); load(); } catch (e) { toastErr(e); }
    };
    const table = (list) => h('div.table-wrap', h('table.table', h('thead', h('tr', h('th', 'Quién'), h('th', 'Estado'), h('th', 'Fallos'), h('th', 'Último intento'), h('th', ''))),
      h('tbody', list.map((r) => h('tr', h('td', who(r)),
        h('td', r.blocked ? h('span.chip.danger', `⛔ Bloqueado hasta las ${until(r)}`) : h('span.chip.warn', 'Con fallos')),
        h('td.num', String(r.failures)),
        h('td.small', fmtDateTime(r.last_at), r.last_ip ? h('div.muted', `IP ${r.last_ip}`) : null, r.kind === 'ip' && r.last_ident ? h('div.muted', `como «${r.last_ident}»`) : null),
        h('td', h('button.btn.sm', { class: r.blocked ? 'primary' : '', onclick: () => unblock(r) }, r.blocked ? '🔓 Desbloquear' : 'Poner a cero')))))));
    clear(box,
      h('div.card', h('h2', `Bloqueados (${blocked.length})`),
        blocked.length ? table(blocked) : h('p.muted', 'Nadie bloqueado ahora mismo.')),
      h('div.card', { style: { marginTop: '14px' } }, h('h2', 'Intentos fallidos recientes'),
        rows.length > blocked.length ? table(rows.filter((r) => !r.blocked)) : h('p.muted', 'Sin intentos fallidos en las últimas 24 horas.')),
      h('p.muted.small', { style: { marginTop: '10px' } },
        `Un usuario se bloquea ${R.user.blockMin} minutos tras ${R.user.max} intentos fallidos en ${R.user.windowMin} minutos (desde cualquier sitio); una conexión (IP), ${R.ip.blockMin} minutos tras ${R.ip.max} fallos en ${R.ip.windowMin} minutos. `,
        d.super ? 'Como super administrador ves y desbloqueas todo.' : 'Ves y desbloqueas a los usuarios de tus centros (las conexiones las desbloquea el super administrador).'));
  }
  await load();
}
