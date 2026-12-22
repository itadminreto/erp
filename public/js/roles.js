// Roles y permisos: lista de roles a la izquierda y, a la derecha, el rol con un nivel de acceso por aplicación
// (Sin acceso · Consultar · Trabajar · Completo) y, si hace falta, el detalle permiso a permiso agrupado.
// La pestaña «Cuadro de permisos» enseña todos los roles frente a todas las aplicaciones de un vistazo.
import { api, h, clear, toast, toastErr, confirmDlg, PERM_LABELS } from './core.js';

const head = (title, sub, ...actions) => h('div.page-head', h('div.title', h('div', h('h1', title), sub ? h('div.muted.small', sub) : null)), h('div.btn-group', actions));

/** Grupos del detalle (los permisos que no estén en ninguno van a «Otros»). */
const GROUPS = [
  ['📄', 'Registros', ['view', 'create', 'edit', 'delete']],
  ['🗑', 'Papelera', ['view_trash', 'restore', 'purge']],
  ['⇅', 'Datos', ['import', 'export', 'email']],
  ['🔑', 'Contraseñas', ['view_passwords', 'share_passwords']],
  ['🕓', 'Otros', ['view_history', 'scan']],
];
/** Aplicaciones con permisos propios: solo estos cuentan y con estos nombres. */
const APP_PERMS = {
  tpv: { view: 'Consultar tickets y cajas', create: 'Vender, devolver, abrir y cerrar la caja', edit: 'Configurar el TPV (cajas, usuarios, secciones, IVA, ticket)', export: 'Exportar a Excel' },
};
const LEVELS = [
  ['none', 'Sin acceso', 'No ve la aplicación'],
  ['read', 'Consultar', 'Solo ver'],
  ['work', 'Trabajar', 'Ver, crear y editar (sin borrar)'],
  ['full', 'Completo', 'Todo, también borrar, papelera, importar…'],
];
const LEVEL_NAME = { none: 'Sin acceso', read: 'Consultar', work: 'Trabajar', full: 'Completo', custom: 'A medida' };
const WORK = { tpv: ['view', 'create'], _: ['view', 'create', 'edit'] };
/** Etiqueta de un nivel: «A medida» se enseña como el nivel que cumple y un «+» (Trabajar +, Consultar +). */

const initials = (s) => String(s || '?').split(/[\s·]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

export async function renderRoles(root) {
  let [data, allApps] = await Promise.all([api('/admin/roles'), api('/admin/apps')]);
  const PERMS = data.perms;
  // los subapartados usan los permisos de su app, salvo los que tienen permisos propios (p. ej. Curso clínico)
  const apps = allApps.filter((a) => !a.parent_app_id).flatMap((a) => [a, ...allApps.filter((c) => c.parent_app_id === a.id && c.own_perms)]);
  const parentOf = (a) => a.parent_app_id && allApps.find((x) => x.id === a.parent_app_id);
  const permsOf = (a) => (APP_PERMS[a.key] ? Object.keys(APP_PERMS[a.key]).filter((k) => PERMS.includes(k)) : PERMS);
  const labelOf = (a, k) => (APP_PERMS[a.key] && APP_PERMS[a.key][k]) || PERM_LABELS[k] || k;

  // ---------- estado
  let tab = 'roles';
  let current = data.roles[0] ? data.roles[0].id : null;
  let draft = null; let dirty = false;
  const openApps = new Set(); // apps con el detalle desplegado

  const toDraft = (r) => {
    const perms = {};
    for (const a of apps) {
      const p = (r && r.permissions.find((x) => x.app_id === a.id)) || {};
      perms[a.id] = Object.fromEntries([...PERMS.map((k) => [k, !!p['can_' + k]]), ['only_own', !!p.only_own]]);
    }
    let chatRoles = []; try { chatRoles = JSON.parse((r && r.chat_roles) || '[]').map(Number); } catch { chatRoles = []; }
    return { id: r ? r.id : null, name: r ? r.name : '', description: r ? r.description || '' : '', is_center_admin: !!(r && r.is_center_admin),
      chat_enabled: r ? !!r.chat_enabled : true, chat_scope: (r && r.chat_scope) || 'company', chat_roles: chatRoles, perms, users: r ? r.users : 0 };
  };
  const levelOf = (a, p) => {
    const ks = permsOf(a); const on = ks.filter((k) => p[k]);
    if (!on.length) return 'none';
    if (on.length === ks.length) return 'full';
    const same = (list) => { const want = list.filter((k) => ks.includes(k)); return want.length === on.length && want.every((k) => p[k]); };
    if (same(['view'])) return 'read';
    if (same(WORK[a.key] || WORK._)) return 'work';
    return 'custom';
  };
  const setLevel = (a, p, lv) => {
    const ks = permsOf(a);
    const want = lv === 'full' ? ks : lv === 'work' ? (WORK[a.key] || WORK._) : lv === 'read' ? ['view'] : [];
    for (const k of ks) p[k] = want.includes(k);
    if (lv === 'none') p.only_own = false;
  };
  /** Nivel base de un permiso a medida: el más alto que cumple entero. */
  const baseOf = (a, p) => ((WORK[a.key] || WORK._).every((k) => p[k]) ? 'work' : p.view ? 'read' : 'none');
  const badge = (a, p, lv) => (lv === 'custom' ? h('span.rl-badge.plus', { class: 'lv-' + baseOf(a, p) }, `${LEVEL_NAME[baseOf(a, p)]} +`) : h('span.rl-badge', { class: 'lv-' + lv }, LEVEL_NAME[lv]));
  const roleLevels = (r) => { const d = toDraft(r); return apps.map((a) => levelOf(a, d.perms[a.id])); };

  // ---------- estructura de la página
  const newRole = () => guard(() => { current = 'new'; draft = toDraft(null); dirty = true; tab = 'roles'; paint(); setTimeout(() => { const n = root.querySelector('#rl-name'); if (n) n.focus(); }, 30); });
  const newBtn = h('button.btn.primary', { onclick: newRole }, '＋ Nuevo rol');
  const tabsBar = h('div.tabs.rl-tabs', { role: 'tablist' });
  const body = h('div');
  clear(root, head('Roles y permisos', 'Qué puede hacer cada rol en cada aplicación. A cada usuario se le da un rol en una empresa, un centro o una casa (Usuarios).', newBtn), tabsBar, body);

  async function guard(go) {
    if (dirty && !(await confirmDlg(`Hay cambios sin guardar en «${draft.name || 'el rol nuevo'}». ¿Descartarlos?`, { ok: 'Descartar', danger: true }))) return;
    dirty = false; go();
  }
  async function reload(keep) { data = await api('/admin/roles'); if (keep !== undefined) current = keep; paint(); }

  function paint() {
    clear(tabsBar, [['roles', '🧩 Roles'], ['grid', '▦ Cuadro de permisos']].map(([id, label]) => h('button.tab', { role: 'tab', class: tab === id ? 'active' : '', 'aria-selected': String(tab === id),
      onclick: () => { if (tab !== id) guard(() => { tab = id; draft = null; paint(); }); } }, label)));
    if (tab === 'grid') return paintGrid();
    if (current !== 'new' && !data.roles.some((r) => r.id === current)) current = data.roles[0] ? data.roles[0].id : null;
    if (!draft || (current !== 'new' && draft.id !== current)) { draft = current === 'new' ? toDraft(null) : current ? toDraft(data.roles.find((r) => r.id === current)) : null; dirty = current === 'new'; }
    clear(body, h('div.rl-layout', paintList(), h('section.rl-editor', { 'aria-live': 'polite' }, draft ? paintEditor() : h('div.card.empty', h('p', 'Todavía no hay roles.'), h('button.btn.primary', { onclick: newRole }, '＋ Nuevo rol')))));
  }

  // ---------- lista de roles
  const q = h('input.rl-search', { type: 'search', placeholder: 'Buscar rol…', 'aria-label': 'Buscar rol', oninput: () => paintItems() });
  const items = h('div.rl-items', { role: 'list' });
  function paintList() { paintItems(); return h('aside.rl-list', q, items); }
  function paintItems() {
    const words = q.value.trim().toLowerCase();
    const list = data.roles.filter((r) => !words || `${r.name} ${r.description || ''}`.toLowerCase().includes(words));
    clear(items, current === 'new' ? h('div.rl-item.on', h('span.rl-av', '＋'), h('span.rl-it', h('strong', draft.name || 'Rol nuevo'), h('span', 'Sin guardar'))) : null,
      list.map((r) => {
        const n = roleLevels(r).filter((l) => l !== 'none').length;
        return h('button.rl-item', { type: 'button', role: 'listitem', class: r.id === current ? 'on' : '', 'aria-current': r.id === current ? 'true' : null,
          onclick: () => { if (r.id !== current) guard(() => { current = r.id; draft = null; paint(); }); } },
        h('span.rl-av', { 'aria-hidden': 'true' }, initials(r.name)),
        h('span.rl-it', h('strong', r.name), h('span', `${n} app${n === 1 ? '' : 's'} · ${r.users} usuario${r.users === 1 ? '' : 's'}`)),
        h('span.rl-flags', r.is_center_admin ? h('span', { title: 'Administrador de centro' }, '🔒') : null, r.chat_enabled ? h('span', { title: 'Usa Comunicaciones' }, '💬') : null));
      }),
      !list.length && current !== 'new' ? h('p.muted.small', 'Ningún rol coincide.') : null);
  }

  // ---------- editor del rol
  const saveBar = h('div.rl-savebar');
  function touch() { dirty = true; paintSave(); }
  function paintSave() {
    clear(saveBar, h('span.rl-state', { class: dirty ? 'dirty' : '' }, dirty ? '● Cambios sin guardar' : '✓ Guardado'), h('div.spacer'),
      dirty && draft.id ? h('button.btn', { onclick: () => { draft = null; dirty = false; paint(); } }, 'Descartar') : null,
      h('button.btn.primary', { disabled: !dirty, onclick: save }, 'Guardar'));
  }
  async function save() {
    if (!draft.name.trim()) { toast('Ponle un nombre al rol', 'error'); const n = root.querySelector('#rl-name'); if (n) n.focus(); return; }
    const permissions = apps.map((a) => ({ app_id: a.id, ...Object.fromEntries(PERMS.map((k) => ['can_' + k, !!draft.perms[a.id][k]])), only_own: !!draft.perms[a.id].only_own }));
    const b = { name: draft.name.trim(), description: draft.description, permissions, is_center_admin: draft.is_center_admin, chat_enabled: draft.chat_enabled, chat_scope: draft.chat_scope, chat_roles: draft.chat_roles };
    try {
      const r = draft.id ? await api(`/admin/roles/${draft.id}`, { method: 'PUT', body: b }) : await api('/admin/roles', { method: 'POST', body: b });
      toast('Rol guardado', 'ok'); dirty = false; draft = null; await reload(r.id);
    } catch (e) { toastErr(e); }
  }
  const sw = (checked, onchange, label) => h('label.rl-switch', h('input', { type: 'checkbox', role: 'switch', checked, onchange: (e) => onchange(e.target.checked) }), h('span.rl-sw', { 'aria-hidden': 'true' }), label ? h('span.sr-only', label) : null);

  function paintEditor() {
    const d = draft;
    const name = h('input.rl-name', { id: 'rl-name', value: d.name, placeholder: 'Nombre del rol (p. ej. Educador/a)', maxlength: 100, 'aria-label': 'Nombre del rol', oninput: (e) => { d.name = e.target.value; touch(); } });
    const desc = h('input.rl-desc', { value: d.description, placeholder: 'Para qué sirve este rol (opcional)', maxlength: 300, 'aria-label': 'Descripción', oninput: (e) => { d.description = e.target.value; touch(); } });
    const dup = () => guard(() => { const src = draft || toDraft(data.roles.find((r) => r.id === current)); draft = { ...JSON.parse(JSON.stringify(src)), id: null, name: `${src.name} (copia)`, users: 0 }; current = 'new'; dirty = true; paintKeep(); });
    const del = async () => {
      if (!(await confirmDlg(`¿Enviar el rol «${d.name}» a la papelera?${d.users ? ` ${d.users} usuario${d.users === 1 ? '' : 's'} lo tiene${d.users === 1 ? '' : 'n'} y perderá${d.users === 1 ? '' : 'n'} esos permisos.` : ''}`, { danger: true, ok: 'A la papelera' }))) return;
      try { await api(`/admin/roles/${d.id}`, { method: 'DELETE' }); dirty = false; draft = null; current = null; toast('Rol en la papelera', 'ok'); await reload(); } catch (e) { toastErr(e); }
    };
    // opciones del rol
    const chatDetail = h('div.rl-opt-detail', { hidden: !d.chat_enabled },
      h('div.field', h('label', { for: 'rl-scope' }, 'Con quién puede hablar'), h('select', { id: 'rl-scope', onchange: (e) => { d.chat_scope = e.target.value; touch(); } },
        [['center', 'Con las personas de sus centros'], ['company', 'Con las personas de sus empresas'], ['all', 'Con las personas de cualquier empresa']].map(([v, l]) => h('option', { value: v, selected: d.chat_scope === v }, l)))),
      h('div.field', h('label', 'A qué roles puede escribir'), h('div.rl-pills', [{ id: 0, name: '🛡️ Super administradores' }, ...data.roles.map((x) => ({ id: x.id, name: x.name }))].map((x) => h('button.rl-pill', { type: 'button', class: d.chat_roles.includes(x.id) ? 'on' : '', 'aria-pressed': String(d.chat_roles.includes(x.id)),
        onclick: (e) => { d.chat_roles = d.chat_roles.includes(x.id) ? d.chat_roles.filter((y) => y !== x.id) : [...d.chat_roles, x.id]; e.currentTarget.classList.toggle('on'); e.currentTarget.setAttribute('aria-pressed', String(d.chat_roles.includes(x.id))); touch(); } }, x.name))),
        h('div.help', 'Sin marcar ninguno, puede escribir a todos los roles.')));
    const opts = h('div.rl-opts',
      h('div.rl-opt', h('span.rl-opt-ico', '🔒'), h('div.rl-opt-t', h('strong', 'Administrador de centro'), h('span', 'Ve en «Seguridad» a los usuarios de sus centros bloqueados y puede desbloquearlos.')),
        sw(d.is_center_admin, (v) => { d.is_center_admin = v; touch(); }, 'Administrador de centro')),
      h('div.rl-opt', h('span.rl-opt-ico', '💬'), h('div.rl-opt-t', h('strong', 'Comunicaciones (chat interno)'), h('span', 'Puede chatear con sus compañeros.')),
        sw(d.chat_enabled, (v) => { d.chat_enabled = v; chatDetail.hidden = !v; touch(); }, 'Comunicaciones'), chatDetail));
    // permisos por aplicación
    const appQ = h('input.rl-appq', { type: 'search', placeholder: 'Buscar aplicación…', 'aria-label': 'Buscar aplicación', oninput: () => paintApps() });
    const appsBox = h('div.rl-apps');
    const counts = h('div.rl-counts');
    const bulk = (lv) => { apps.forEach((a) => setLevel(a, d.perms[a.id], lv)); touch(); paintApps(); };
    function paintCounts() {
      const ls = apps.map((a) => levelOf(a, d.perms[a.id]));
      clear(counts, ['full', 'work', 'read', 'custom', 'none'].map((lv) => { const n = ls.filter((x) => x === lv).length; return n ? h('span.rl-badge', { class: 'lv-' + lv }, `${n} ${lv === 'custom' ? 'a medida' : LEVEL_NAME[lv].toLowerCase()}`) : null; }));
    }
    function appRow(a) {
      const p = d.perms[a.id]; const lv = levelOf(a, p); const parent = parentOf(a); const open = openApps.has(a.id);
      const ks = permsOf(a); const on = ks.filter((k) => p[k]);
      const row = h('div.rl-app', { class: `lv-${lv}${open ? ' open' : ''}` });
      const summary = lv === 'none' ? 'Sin acceso' : on.map((k) => labelOf(a, k)).join(' · ') + (p.only_own ? ' · solo los suyos' : '');
      const seg = h('div.rl-seg', { role: 'radiogroup', 'aria-label': `Acceso a ${a.name}` }, LEVELS.map(([k, label, tip]) => h('button.rl-seg-b', { type: 'button', role: 'radio', 'aria-checked': String(lv === k), class: lv === k ? 'on lv-' + k : '', title: tip,
        onclick: () => { setLevel(a, p, k); touch(); repaint(); } }, label)));
      const detail = open ? h('div.rl-detail',
        (APP_PERMS[a.key] ? [['🛒', a.name, ks]] : GROUPS.map(([i, t, list]) => [i, t, list.filter((k) => PERMS.includes(k))])).concat(APP_PERMS[a.key] ? [] : [['•', 'Más', PERMS.filter((k) => !GROUPS.some((g) => g[2].includes(k)))]])
          .filter(([, , list]) => list.length).map(([ico, title, list]) => h('div.rl-group', h('div.rl-group-t', h('span', { 'aria-hidden': 'true' }, ico), title),
            h('div.rl-pills', list.map((k) => h('button.rl-pill', { type: 'button', class: p[k] ? 'on' : '', 'aria-pressed': String(!!p[k]),
              onclick: () => { p[k] = !p[k]; if (k === 'view' && !p[k]) ks.forEach((x) => { p[x] = false; }); else if (p[k]) p.view = true; touch(); repaint(); } }, labelOf(a, k)))))),
        APP_PERMS[a.key] ? null : h('div.rl-group', h('div.rl-group-t', h('span', { 'aria-hidden': 'true' }, '👤'), 'Alcance'),
          h('label.rl-own', sw(!!p.only_own, (v) => { p.only_own = v; touch(); repaint(); }, 'Solo sus registros'), h('span', h('strong', 'Solo sus registros'), h('span.muted.small', ' — ve, edita y borra solo lo que ha creado él/ella'))))) : null;
      function repaint() { const n = appRow(a); row.replaceWith(n); paintCounts(); }
      clear(row,
        h('div.rl-app-main',
          h('span.rl-app-ico', { style: { '--ac': a.color || '#4f46e5' }, 'aria-hidden': 'true' }, a.icon || '📁'),
          h('div.rl-app-t', h('strong', parent ? h('span.muted', `${parent.name} › `) : null, a.name, a.audit_reads ? h('span', { title: 'Se registra quién consulta' }, ' 🔒') : null),
            h('span.rl-app-sum', { class: lv === 'custom' ? 'custom' : '' }, lv === 'custom' ? badge(a, p, lv) : null, ' ', summary)),
          seg,
          h('button.rl-more', { type: 'button', 'aria-expanded': String(open), title: 'Elegir permiso a permiso', onclick: () => { if (open) openApps.delete(a.id); else openApps.add(a.id); repaint(); } }, open ? 'Cerrar ▴' : 'Detalle ▾')),
        detail);
      return row;
    }
    function paintApps() {
      const words = appQ.value.trim().toLowerCase();
      const list = apps.filter((a) => !words || `${a.name} ${(parentOf(a) || {}).name || ''}`.toLowerCase().includes(words));
      clear(appsBox, list.length ? list.map(appRow) : h('p.muted', 'Ninguna aplicación coincide.'));
      paintCounts();
    }
    paintApps(); paintSave();
    return [
      h('div.card.rl-card.rl-headcard',
        h('div.rl-head', h('span.rl-av.big', { 'aria-hidden': 'true' }, initials(d.name || '+')), h('div.rl-head-t', name, desc),
          h('div.rl-head-a', d.id ? h('span.chip', `${d.users} usuario${d.users === 1 ? '' : 's'}`) : h('span.chip.warn', 'Nuevo'),
            d.id ? h('button.btn.sm', { onclick: dup, title: 'Crear otro rol igual para cambiarle algo' }, '⧉ Duplicar') : null,
            d.id ? h('button.btn.sm.ghost', { onclick: del, title: 'Enviar a la papelera' }, '🗑') : null)),
        opts),
      h('div.card.rl-card',
        h('div.rl-perm-head', h('div', h('h2', 'Permisos por aplicación'), h('p.muted.small', 'Elige un nivel para cada aplicación. «Detalle» deja marcar permiso a permiso (sale «A medida»). Lo que ve cada uno depende además del centro o la casa de su asignación.')), counts),
        h('div.rl-perm-tools', appQ, h('span.muted.small', 'A todas:'), LEVELS.map(([k, label]) => h('button.btn.sm', { type: 'button', onclick: () => bulk(k) }, label))),
        appsBox),
      saveBar];
  }
  function paintKeep() { const y = window.scrollY; paint(); window.scrollTo(0, y); }

  // ---------- cuadro: roles × aplicaciones
  function paintGrid() {
    const roles = data.roles; const levels = Object.fromEntries(roles.map((r) => [r.id, roleLevels(r)]));
    const tip = (r, a, i) => { const p = toDraft(r).perms[a.id]; const on = permsOf(a).filter((k) => p[k]); return `${r.name} · ${a.name}: ${on.length ? on.map((k) => labelOf(a, k)).join(', ') : 'sin acceso'}${p.only_own ? ' (solo sus registros)' : ''}`; };
    const go = (r, a) => { tab = 'roles'; current = r.id; draft = null; if (a) openApps.add(a.id); paint(); };
    clear(body, h('div.card.rl-card',
      h('div.rl-legend', h('span.muted.small', 'Leyenda:'), ['full', 'work', 'read'].map((lv) => h('span.rl-badge', { class: 'lv-' + lv }, LEVEL_NAME[lv])), h('span.rl-badge.plus.lv-work', 'Trabajar +'), h('span.muted.small', '= y algo más (pasa el ratón para verlo)'), h('span.rl-dot-none', '· sin acceso'),
        h('span.muted.small', ' Pulsa una casilla para abrir ese rol en esa aplicación.')),
      roles.length ? h('div.rl-grid-wrap', h('table.rl-grid',
        h('thead', h('tr', h('th.rl-g-corner', 'Aplicación'), roles.map((r) => h('th.rl-g-role', h('button', { type: 'button', onclick: () => go(r), title: r.description || r.name }, h('strong', r.name), h('span', `${r.users} usuario${r.users === 1 ? '' : 's'}`)))))),
        h('tbody', apps.map((a, i) => h('tr', h('th.rl-g-app', h('span.rl-app-ico.sm', { style: { '--ac': a.color || '#4f46e5' }, 'aria-hidden': 'true' }, a.icon || '📁'), parentOf(a) ? h('span.muted', `${parentOf(a).name} › `) : null, a.name),
          roles.map((r) => { const lv = levels[r.id][i]; return h('td', h('button.rl-g-cell', { type: 'button', title: tip(r, a, i), 'aria-label': tip(r, a, i), onclick: () => go(r, a) },
            lv === 'none' ? h('span.rl-dot-none', '·') : badge(a, toDraft(r).perms[a.id], lv))); })))))) : h('p.muted', 'Todavía no hay roles.')));
  }

  paint();
}
