// Panel de super administración: empresas, centros, usuarios, roles/políticas, aplicaciones y campos, ajustes y auditoría.
import { api, h, clear, toast, toastErr, modal, confirmDlg, promptDlg, fieldInput, fmtDate, fmtDateTime, download, debounce, sortable, PERM_LABELS, ACTION_LABELS, copy, noticeText } from './core.js';
import { editReport } from './reports.js';
import { templatesBox } from './tpl.js';
import { migrationCard, uploadChunked } from './migration.js';
import { storageCard } from './storage.js';
import { haCards } from './ha.js';
import { mailConnectDialog, userMailDialog } from './buzon.js';
import { oficialDialog } from './oficial.js';
import { outsideCard, ldapCard, importFromDomain } from './access.js';

const head = (title, sub, ...actions) => h('div.page-head', h('div.title', h('div', h('h1', title), sub ? h('div.muted.small', sub) : null)), h('div.btn-group', actions));

const initials = (s) => String(s || '?').split(/[\s·›-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const swEl = (checked, label) => {
  const input = h('input', { type: 'checkbox', role: 'switch', checked: !!checked, 'aria-label': label });
  return { input, el: h('label.rl-switch', input, h('span.rl-sw', { 'aria-hidden': 'true' })) };
};

/**
 * Ficha de administración con papelera (empresas, centros, casas, grupos de trabajo), con el mismo diseño que Roles:
 * a la izquierda la lista con buscador; a la derecha la ficha por tarjetas (cabecera con el nombre e interruptores,
 * datos, datos adicionales y las tarjetas propias de cada pantalla) y la barra de guardar fija abajo.
 * - `form`: campos (o función que los da). `name` va en la cabecera; los `checkbox` son interruptores (con `desc` e `ico`);
 *   el tipo `people` elige personas con pastillas; el resto va a la tarjeta «Datos».
 * - `itemSub(r)`: segunda línea en la lista; `groupOf(r)`: agrupa la lista (p. ej. por empresa); `avatar(r, big)`: imagen propia.
 * - `cards(r, reload)`: tarjetas propias de un registro ya guardado (p. ej. logo y conexiones de la empresa).
 * - `entity`: activa sus campos dinámicos («Datos adicionales»).
 */
async function simpleEntity(root, { title, sub, path, form, newLabel, onChange, entity, noun = 'registro', itemSub, groupOf, avatar, cards, namePlaceholder = 'Nombre', dataTitle = 'Datos' }) {
  let extraFields = [], users = [];
  if (entity) [extraFields, users] = await Promise.all([api(`/admin/entity-fields/${entity}`), api('/admin/users')]);
  const extraForm = () => extraFields.map((f) => ({
    key: f.key, label: f.label, type: f.type === 'user' ? 'select' : f.type, help: f.help || '', required: f.required, full: ['full', 'xl'].includes(f.width), max_length: f.max_length,
    options: f.type === 'user' ? [{ value: '', label: '—' }, ...users.map((u) => ({ value: u.id, label: u.name }))]
      : f.type === 'select' ? [{ value: '', label: '—' }, ...(f.options.choices || []).map((c) => ({ value: c, label: c }))]
      : f.type === 'multiselect' ? (f.options.choices || []).map((c) => ({ value: c, label: c })) : undefined,
  }));

  let rows = []; let trash = false; let current = null; let dirty = false;
  const q = h('input.rl-search', { type: 'search', placeholder: 'Buscar…', 'aria-label': `Buscar ${noun}`, oninput: () => paintItems() });
  const trashBtn = h('button.btn.sm.ghost.ad-trash', { type: 'button', 'aria-pressed': 'false', onclick: () => guard(async () => {
    trash = !trash; trashBtn.classList.toggle('on', trash); trashBtn.setAttribute('aria-pressed', String(trash)); current = null; await load();
  }) }, '🗑 Papelera');
  const items = h('div.rl-items', { role: 'list' });
  const editor = h('section.rl-editor', { 'aria-live': 'polite' });
  const newBtn = h('button.btn.primary', { onclick: () => guard(() => { if (trash) { trash = false; trashBtn.classList.remove('on'); trashBtn.setAttribute('aria-pressed', 'false'); } current = 'new'; dirty = true; paintItems(); paintEditor(); setTimeout(() => { const n = editor.querySelector('.rl-name'); if (n) n.focus(); }, 30); }) }, '＋ ' + newLabel);
  clear(root, head(title, sub, newBtn), h('div.rl-layout', h('aside.rl-list', h('div.ad-listbar', q, trashBtn), items), editor));

  async function guard(go) {
    if (dirty && !(await confirmDlg(`Hay cambios sin guardar${current === 'new' ? ` en ${newLabel.toLowerCase()}` : ''}. ¿Descartarlos?`, { ok: 'Descartar', danger: true }))) return;
    dirty = false; await go();
  }
  async function load(keep) {
    try { rows = await api(`/admin/${path}${trash ? '?trash=1' : ''}`); } catch (e) { toastErr(e); return; }
    if (trash) rows = rows.filter((r) => r.deleted_at);
    if (keep !== undefined) current = keep;
    if (current !== 'new' && !rows.some((r) => r.id === current)) current = rows[0] ? rows[0].id : null;
    paintItems(); paintEditor();
  }
  const av = (r, big) => (avatar && avatar(r, big)) || h('span.rl-av', { class: big ? 'big' : '', 'aria-hidden': 'true' }, initials(r ? r.name : '+'));

  function paintItems() {
    const words = q.value.trim().toLowerCase();
    const list = rows.filter((r) => !words || JSON.stringify(r).toLowerCase().includes(words));
    const out = [];
    if (current === 'new') out.push(h('div.rl-item.on', h('span.rl-av', '＋'), h('span.rl-it', h('strong', newLabel), h('span', 'Sin guardar'))));
    let last = null;
    for (const r of list) {
      const g = groupOf ? groupOf(r) : null;
      if (g && g !== last) { out.push(h('div.ad-group', g)); last = g; }
      out.push(h('button.rl-item', { type: 'button', role: 'listitem', class: `${r.id === current ? 'on' : ''} ${r.active === 0 || r.active === false ? 'off' : ''}`, 'aria-current': r.id === current ? 'true' : null,
        onclick: () => { if (r.id !== current) guard(() => { current = r.id; paintItems(); paintEditor(); }); } },
      av(r), h('span.rl-it', h('strong', r.name), h('span', itemSub ? itemSub(r) : '')),
      r.deleted_at ? h('span.ad-flag', { title: 'En la papelera' }, '🗑') : r.active === 0 || r.active === false ? h('span.ad-flag', { title: 'Inactivo' }, '⏸') : null));
    }
    if (!list.length && current !== 'new') out.push(h('p.muted.small.ad-empty', trash ? 'La papelera está vacía.' : words ? 'Nada coincide.' : 'Todavía no hay registros.'));
    clear(items, out);
  }

  const saveBar = h('div.rl-savebar');
  const touch = () => { if (!dirty) { dirty = true; paintSave(); } };
  let doSave = null;
  function paintSave() {
    clear(saveBar, h('span.rl-state', { class: dirty ? 'dirty' : '' }, dirty ? '● Cambios sin guardar' : '✓ Guardado'), h('div.spacer'),
      dirty && current !== 'new' ? h('button.btn', { onclick: () => { dirty = false; paintEditor(); } }, 'Descartar') : null,
      current === 'new' ? h('button.btn', { onclick: () => { dirty = false; current = rows[0] ? rows[0].id : null; paintItems(); paintEditor(); } }, 'Cancelar') : null,
      h('button.btn.primary', { disabled: !dirty, onclick: () => doSave && doSave() }, current === 'new' ? 'Crear' : 'Guardar'));
  }

  async function paintEditor() {
    const r = current === 'new' ? null : rows.find((x) => x.id === current);
    if (!r && current !== 'new') { clear(editor, h('div.card.empty', h('div.big', trash ? '🗑' : '📭'), h('p', trash ? 'La papelera está vacía.' : 'Todavía no hay registros.'), trash ? null : h('button.btn.primary', { onclick: () => newBtn.click() }, '＋ ' + newLabel))); return; }
    // en la papelera: solo se ve y se restaura
    if (r && r.deleted_at) {
      clear(editor, h('div.card.rl-card', h('div.rl-head', av(r, true), h('div.rl-head-t', h('h2.ad-title', r.name), h('span.muted', itemSub ? itemSub(r) : '')),
        h('div.rl-head-a', h('span.chip.warn', `En la papelera desde ${fmtDate(r.deleted_at)}`),
          h('button.btn.ok', { onclick: async () => { try { await api(`/admin/${path}/${r.id}/restore`, { method: 'POST' }); toast('Restaurado', 'ok'); trash = false; trashBtn.classList.remove('on'); trashBtn.setAttribute('aria-pressed', 'false'); await load(r.id); onChange && onChange(); } catch (e) { toastErr(e); } } }, '↩ Restaurar')))));
      return;
    }
    const fields = typeof form === 'function' ? await form(r) : form;
    const val = (f) => (r ? r[f.key] : f.value);
    const reads = {};
    const nameF = fields.find((f) => f.key === 'name');
    const name = h('input.rl-name', { value: r ? r.name : '', placeholder: namePlaceholder, maxlength: 200, 'aria-label': nameF ? nameF.label.replace(/\s*\*$/, '') : 'Nombre' });
    reads.name = () => name.value;
    // interruptores (los checkbox)
    const sws = fields.filter((f) => f.type === 'checkbox').map((f) => {
      const s2 = swEl(r ? r[f.key] : f.value, f.label);
      reads[f.key] = () => s2.input.checked;
      return h('label.rl-opt', h('span.rl-opt-ico', { 'aria-hidden': 'true' }, f.ico || '⚙'), h('div.rl-opt-t', h('strong', f.label), f.desc ? h('span', f.desc) : null), s2.el);
    });
    const fieldNode = (f, value, store, key) => {
      if (f.type === 'people') { const pk = peoplePicker(f.options, value || []); store[key] = pk.read; return h('div.field.ad-full', h('label', f.label), pk.el, f.help ? h('div.help', f.help) : null); }
      const { input, read } = fieldInput({ ...f, value });
      store[key] = read;
      if (f.type === 'checkbox') return h('label.check', input, f.label);
      return h('div.field', { class: f.type === 'textarea' || f.full ? 'ad-full' : '' }, h('label', { for: input.id }, f.label.replace(/\s*\*$/, ''), /\*\s*$/.test(f.label) || f.required ? h('span.req', '*') : null), input, f.help ? h('div.help', f.help) : null);
    };
    const dataFields = fields.filter((f) => f.key !== 'name' && f.type !== 'checkbox');
    const dataNodes = dataFields.map((f) => fieldNode(f, val(f), reads, f.key));
    const extraReads = {};
    const extraNodes = extraForm().map((f) => fieldNode(f, r && r.extra ? r.extra[f.key] : undefined, extraReads, f.key));
    const del = async () => {
      if (!(await confirmDlg(`¿Enviar «${r.name}» a la papelera? Podrás restaurarlo después.`, { danger: true, ok: 'A la papelera' }))) return;
      try { await api(`/admin/${path}/${r.id}`, { method: 'DELETE' }); toast('Enviado a la papelera', 'ok'); dirty = false; current = null; await load(); onChange && onChange(); } catch (e) { toastErr(e); }
    };
    doSave = async () => {
      if (!name.value.trim()) { toast('Ponle un nombre', 'error'); name.focus(); return; }
      const body = Object.fromEntries(Object.entries(reads).map(([k, rd]) => [k, rd()]));
      if (entity) body.extra = Object.fromEntries(Object.entries(extraReads).map(([k, rd]) => [k, rd()]));
      try {
        const out = r ? await api(`/admin/${path}/${r.id}`, { method: 'PUT', body }) : await api(`/admin/${path}`, { method: 'POST', body });
        toast(r ? 'Guardado' : 'Creado', 'ok'); dirty = false; await load(out && out.id ? out.id : current); onChange && onChange();
      } catch (e) { toastErr(e); }
    };
    dirty = current === 'new';
    const own = r && cards ? cards(r, async () => { await load(r.id); onChange && onChange(); }) : [];
    const formCards = [
      h('div.card.rl-card.rl-headcard',
        h('div.rl-head', av(r, true), h('div.rl-head-t', name, h('span.muted.small.ad-sub', r ? (itemSub ? itemSub(r) : '') : `${newLabel}: rellena los datos y pulsa «Crear»`)),
          h('div.rl-head-a', r ? null : h('span.chip.warn', 'Nuevo'), r ? h('button.btn.sm.ghost', { onclick: del, title: 'Enviar a la papelera', 'aria-label': `Enviar ${r.name} a la papelera` }, '🗑') : null)),
        sws.length ? h('div.rl-opts', sws) : null),
      dataNodes.length ? h('div.card.rl-card', h('h2.ad-h', dataTitle), h('div.ad-grid', dataNodes)) : null,
      extraNodes.length ? h('div.card.rl-card', h('h2.ad-h', 'Datos adicionales'), h('p.muted.small', 'Campos propios (Apps y campos › Datos maestros).'), h('div.ad-grid', extraNodes)) : null].filter(Boolean);
    // cualquier cambio en la ficha la marca como pendiente de guardar (las tarjetas propias guardan solas)
    for (const c of formCards) { c.addEventListener('input', touch); c.addEventListener('change', touch); }
    clear(editor, formCards, saveBar, own);
    paintSave();
  }
  load();
}

/** Elegir personas con pastillas y buscador (miembros de un grupo). */
function peoplePicker(options, value) {
  const picked = new Set((value || []).map(String));
  const q2 = h('input', { type: 'search', placeholder: 'Buscar persona para añadir…', 'aria-label': 'Buscar persona' });
  const box = h('div.rl-pills.ad-people');
  const el = h('div.ad-picker', q2, box);
  const paint = () => {
    const w = q2.value.trim().toLowerCase();
    const list = options.filter((o) => picked.has(String(o.value)) || (w && o.label.toLowerCase().includes(w))).slice(0, 60);
    clear(box, list.map((o) => h('button.rl-pill', { type: 'button', class: picked.has(String(o.value)) ? 'on' : '', 'aria-pressed': String(picked.has(String(o.value))),
      onclick: () => { if (picked.has(String(o.value))) picked.delete(String(o.value)); else picked.add(String(o.value)); el.dispatchEvent(new Event('change', { bubbles: true })); paint(); } }, o.label)),
    !list.length ? h('span.muted.small', w ? 'Nadie coincide.' : 'Sin nadie. Busca arriba para añadir.') : null);
  };
  q2.oninput = paint; paint();
  return { el, read: () => [...picked].map(Number) };
}

/** Logo de la empresa: vista previa y botones para subirlo, cambiarlo o quitarlo. */
function logoTile(r, after) {
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true, onchange: async () => {
    if (!file.files[0]) return;
    const fd = new FormData(); fd.append('file', file.files[0]);
    try { await api(`/admin/companies/${r.id}/logo`, { method: 'POST', form: fd }); toast('Logo actualizado', 'ok'); after(); } catch (e) { toastErr(e); }
  } });
  return h('div.rl-opt.ad-tile', file,
    r.has_logo && r.active ? h('img.ad-logo', { src: `/api/companies/${r.id}/logo?v=${Date.now()}`, alt: '' }) : h('span.rl-opt-ico', { 'aria-hidden': 'true' }, '🖼'),
    h('div.rl-opt-t', h('strong', 'Logo'), h('span', r.has_logo ? 'Sale en los documentos y en el selector de empresa.' : 'Sin logo. PNG, JPG, WebP o GIF, máx. 2 MB.')),
    h('div.ad-tile-a', h('button.btn.sm', { type: 'button', onclick: () => file.click() }, r.has_logo ? 'Cambiar' : 'Subir'),
      r.has_logo ? h('button.btn.sm.ghost', { type: 'button', title: 'Quitar logo', onclick: async () => {
        if (!(await confirmDlg('¿Quitar el logo de la empresa?'))) return;
        try { await api(`/admin/companies/${r.id}/logo`, { method: 'DELETE' }); after(); } catch (e) { toastErr(e); }
      } }, 'Quitar') : null));
}
const tile = (ico, title, status, btn, onclick, on) => h('div.rl-opt.ad-tile', { class: on ? 'on' : '' }, h('span.rl-opt-ico', { 'aria-hidden': 'true' }, ico),
  h('div.rl-opt-t', h('strong', title), h('span', status)), h('div.ad-tile-a', h('button.btn.sm', { type: 'button', class: on ? '' : 'primary', onclick }, btn)));

/** Correo de envío propio de la empresa: servidor SMTP, usuario, contraseña y remitente; con prueba. */
async function companyMail(r, after) {
  let s;
  try { s = await api(`/admin/companies/${r.id}/mail`); } catch (e) { toastErr(e); return; }
  const inp = (k, attrs = {}) => h('input', { value: s[k] || '', ...attrs });
  const f = { host: inp('host', { placeholder: 'smtp.office365.com' }), port: inp('port', { placeholder: '587', inputmode: 'numeric' }), user: inp('user', { placeholder: 'envios@empresa.org', autocomplete: 'off' }),
    pass: inp('pass', { type: 'password', autocomplete: 'new-password' }), from: inp('from', { placeholder: `${r.name} <envios@empresa.org>` }),
    secure: h('input', { type: 'checkbox', checked: !!s.secure }) };
  const fld = (l, el, help) => h('div.field', h('label', l), el, help ? h('div.help', help) : null);
  const body = () => ({ host: f.host.value, port: f.port.value, user: f.user.value, pass: f.pass.value, from: f.from.value, secure: f.secure.checked });
  const save = async () => { const v = await api(`/admin/companies/${r.id}/mail`, { method: 'PUT', body: body() }); f.pass.value = v.pass; s = v; return v; };
  const testTo = h('input', { type: 'email', placeholder: 'Tu correo (vacío: el tuyo)' });
  const m = modal({ title: `✉️ Correo de envío · ${r.name}`, content: h('div.stack',
    h('p.muted', 'Los correos de esta empresa (documentos, certificados, avisos…) salen desde esta cuenta. ',
      s.default_host ? `Si se deja el servidor vacío se usa el correo por defecto de Ajustes (${s.default_host}).` : 'Si se deja vacío no se podrá enviar: en Ajustes tampoco hay correo por defecto.'),
    h('div.two-col', fld('Servidor SMTP', f.host), fld('Puerto', f.port, '587 (STARTTLS) o 465 (SSL)'),
      fld('Usuario', f.user), fld('Contraseña', f.pass, s.pass ? 'Guardada. Déjala así para no cambiarla.' : null),
      fld('Remitente', f.from, 'Nombre y dirección que verá quien lo recibe. Vacío: el nombre de la empresa con el usuario.'),
      h('div.field', h('label', 'Seguridad'), h('label.check', f.secure, 'SSL/TLS directo (puerto 465)'))),
    h('div.row', { style: { gap: '8px', alignItems: 'flex-end' } }, h('div.field.grow', { style: { margin: 0 } }, h('label', 'Probar enviando a'), testTo),
      h('button.btn', { onclick: async (ev) => {
        const b = ev.currentTarget; b.disabled = true;
        try { await save(); const t = await api(`/admin/companies/${r.id}/mail/test`, { method: 'POST', body: testTo.value ? { to: testTo.value } : {} });
          toast(t.own ? 'Correo de prueba enviado con el correo de la empresa' : 'Correo de prueba enviado con el correo por defecto de Ajustes', 'ok'); after(); } catch (e) { toastErr(e); } finally { b.disabled = false; }
      } }, '✉️ Guardar y probar'))),
  footer: [!s.host ? null : h('button.btn.ghost', { onclick: async () => {
      if (!(await confirmDlg(`¿Quitar el correo propio de ${r.name}? Usará el correo por defecto de Ajustes.`))) return;
      try { await api(`/admin/companies/${r.id}/mail`, { method: 'PUT', body: { host: '' } }); toast('Correo de la empresa quitado', 'ok'); m.close(); after(); } catch (e) { toastErr(e); }
    } }, 'Quitar'), h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'),
    h('button.btn.primary', { onclick: async () => { try { await save(); toast('Correo de envío guardado', 'ok'); m.close(); after(); } catch (e) { toastErr(e); } } }, 'Guardar')] });
}

export function renderCompanies(root, onChange) {
  return simpleEntity(root, {
    title: 'Empresas', sub: 'Entorno multi-empresa: cada empresa tiene sus centros, usuarios y datos separados', path: 'companies', newLabel: 'Nueva empresa', noun: 'empresa', onChange, entity: 'companies',
    namePlaceholder: 'Nombre de la empresa',
    itemSub: (r) => [r.cif, r.active ? null : 'Inactiva'].filter(Boolean).join(' · ') || 'Sin CIF',
    avatar: (r, big) => (r && r.has_logo && r.active && !r.deleted_at ? h('img.rl-av.ad-av-img', { class: big ? 'big' : '', src: `/api/companies/${r.id}/logo`, alt: '' }) : null),
    form: [{ key: 'name', label: 'Nombre *' },
      { key: 'cif', label: 'CIF / NIF', placeholder: 'G12345678' }, { key: 'email', label: 'Email', type: 'email' }, { key: 'phone', label: 'Teléfono', type: 'phone' },
      { key: 'address', label: 'Dirección', full: true }, { key: 'notes', label: 'Notas', type: 'textarea' },
      { key: 'active', label: 'Activa', type: 'checkbox', value: true, ico: '✅', desc: 'Inactiva: no se puede elegir ni trabajar con ella (los datos se conservan).' },
      { key: 'accepts_donations', label: 'Acepta donaciones', type: 'checkbox', value: true, ico: '🎁', desc: 'En Recados sale «Enviar certificado de donación».' }],
    cards: (r, reload) => {
      const o = r.oficial || {};
      const on = [o.dehu ? 'DEHú' : null, o.boe ? 'BOE' : null].filter(Boolean);
      const exp = o.cert_until && new Date(String(o.cert_until).replace(' ', 'T') + (String(o.cert_until).includes('Z') ? '' : 'Z')) < new Date(Date.now() + 30 * 86400e3);
      return [h('div.card.rl-card', h('h2.ad-h', 'Imagen, correo y conexiones'), h('p.muted.small', 'Se guardan al momento, cada una en su ventana.'),
        h('div.rl-opts',
          logoTile(r, reload),
          tile('✉️', 'Correo de envío', r.smtp_host ? `${r.smtp_from || r.smtp_user || r.smtp_host}` : 'Usa el correo por defecto de Ajustes.', r.smtp_host ? 'Cambiar' : 'Configurar', () => companyMail(r, reload), !!r.smtp_host),
          tile('📬', 'Lectura del correo', r.mail_provider ? { m365: 'Conectada con Microsoft 365', google: 'Conectada con Google Workspace' }[r.mail_provider] : 'Sin conectar: el ERP no lee los buzones.', r.mail_provider ? 'Cambiar' : 'Conectar', () => mailConnectDialog(r, reload), !!r.mail_provider),
          tile('📮', 'Notificaciones oficiales', on.length ? `${on.join(' + ')}${exp ? ' · ⚠ el certificado caduca pronto' : ''}` : o.cert ? 'Certificado subido; sin consultar.' : 'DEHú y Tablón Edictal del BOE.', on.length || o.cert ? 'Cambiar' : 'Configurar', () => oficialDialog(r, reload), !!on.length)))];
    },
  });
}

const KIND_LABEL = { trabajo: 'Centro de trabajo', coste: 'Centro de coste', ambos: 'Trabajo y coste' };
export async function renderCenters(root) {
  const companies = await api('/admin/companies');
  return simpleEntity(root, {
    title: 'Centros de trabajo / coste', sub: 'Los registros de cada aplicación se asignan a un centro y los permisos pueden limitarse por centro', path: 'centers', newLabel: 'Nuevo centro', noun: 'centro', entity: 'centers',
    namePlaceholder: 'Nombre del centro', groupOf: (r) => r.company_name,
    itemSub: (r) => [r.code, KIND_LABEL[r.kind] || r.kind, r.active ? null : 'Inactivo'].filter(Boolean).join(' · '),
    form: [
      { key: 'name', label: 'Nombre *' },
      { key: 'company_id', label: 'Empresa *', type: 'select', options: companies.map((c) => ({ value: c.id, label: c.name })), value: companies[0] && companies[0].id },
      { key: 'code', label: 'Código', placeholder: 'CC01' },
      { key: 'kind', label: 'Tipo', type: 'select', value: 'trabajo', options: Object.entries(KIND_LABEL).map(([value, label]) => ({ value, label })) },
      { key: 'address', label: 'Dirección' },
      { key: 'notes', label: 'Notas', type: 'textarea' },
      { key: 'active', label: 'Activo', type: 'checkbox', value: true, ico: '✅', desc: 'Inactivo: no se elige en los registros nuevos (los que ya lo tienen lo conservan).' }],
  });
}

/** Casas de acogida: cada una de un centro; son las que se eligen en las fichas y pre-ingresos de ese centro. */
export async function renderHouses(root) {
  const [centers, provs] = await Promise.all([api('/admin/centers'), api('/admin/catalog-provincias').catch(() => [])]);
  const regions = [...new Set(provs.map((p) => p.ccaa).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  const live = centers.filter((c) => !c.deleted_at);
  return simpleEntity(root, {
    title: 'Casas', sub: 'Cada casa es de un centro: en las fichas y pre-ingresos solo se ofrecen las casas del centro. Al renombrar una casa se cambia en todos los registros; una casa que se cierra se desactiva (los registros la conservan).',
    path: 'houses', newLabel: 'Nueva casa', noun: 'casa', entity: 'houses', namePlaceholder: 'Nombre de la casa (p. ej. Casa Norte)',
    groupOf: (r) => r.company_name,
    itemSub: (r) => [`${r.center_code ? r.center_code + ' · ' : ''}${r.center_name}`, r.region, r.active ? null : 'Cerrada'].filter(Boolean).join(' · '),
    form: [
      { key: 'name', label: 'Nombre *' },
      { key: 'center_id', label: 'Centro *', type: 'select', value: live[0] && live[0].id,
        options: live.map((c) => ({ value: c.id, label: `${c.company_name ? c.company_name + ' · ' : ''}${c.code ? c.code + ' · ' : ''}${c.name}` })) },
      { key: 'region', label: 'Comunidad autónoma', type: 'select', value: '', options: [{ value: '', label: '—' }, ...regions.map((x) => ({ value: x, label: x }))] },
      { key: 'address', label: 'Dirección', full: true },
      { key: 'notes', label: 'Notas', type: 'textarea' },
      { key: 'active', label: 'Abierta', type: 'checkbox', value: true, ico: '🏠', desc: 'Cerrada: no se ofrece en las fichas nuevas (las que ya la tienen la conservan).' }],
  });
}

export async function renderWorkGroups(root) {
  const [centers, users] = await Promise.all([api('/admin/centers'), api('/admin/users')]);
  return simpleEntity(root, {
    title: 'Grupos de trabajo', sub: 'Cada sede (centro) tiene sus grupos para asignarles trabajos (campo «Grupo de trabajo» de las apps)',
    path: 'work_groups', newLabel: 'Nuevo grupo', noun: 'grupo', entity: 'work_groups', namePlaceholder: 'Nombre del grupo',
    groupOf: (r) => r.company_name,
    itemSub: (r) => [`${r.center_code ? r.center_code + ' · ' : ''}${r.center_name}`, `${(r.member_names || []).length} miembro${(r.member_names || []).length === 1 ? '' : 's'}`, r.active ? null : 'Inactivo'].filter(Boolean).join(' · '),
    form: [
      { key: 'name', label: 'Nombre *' },
      { key: 'center_id', label: 'Sede (centro) *', type: 'select', value: centers[0] && centers[0].id,
        options: centers.map((c) => ({ value: c.id, label: `${c.company_name} › ${c.code ? c.code + ' · ' : ''}${c.name}` })) },
      { key: 'code', label: 'Código', placeholder: 'G01' },
      { key: 'members', label: 'Miembros', type: 'people', value: [], options: users.filter((u) => u.active).map((u) => ({ value: u.id, label: u.name })),
        help: 'Los miembros ven los trabajos asignados al grupo en «Míos».' },
      { key: 'notes', label: 'Notas', type: 'textarea' },
      { key: 'active', label: 'Activo', type: 'checkbox', value: true, ico: '✅', desc: 'Inactivo: no se elige en los trabajos nuevos.' }],
  });
}

// ---------- usuarios ----------
export async function renderUsers(root) {
  const [companies, centers, rolesData, houses] = await Promise.all([api('/admin/companies'), api('/admin/centers'), api('/admin/roles'), api('/admin/houses').catch(() => [])]);
  const roles = rolesData.roles;
  let users = [], mail = {}, trash = false, current = null, copyFrom = null, dirty = false, doSave = null;

  // ---------- estructura: lista a la izquierda y ficha a la derecha (como Roles)
  const q = h('input.rl-search', { type: 'search', placeholder: 'Buscar usuario…', 'aria-label': 'Buscar usuario', oninput: () => paintItems() });
  const compF = h('select.ad-filter', { 'aria-label': 'Filtrar por empresa', onchange: () => paintItems() }, h('option', { value: '' }, 'Todas las empresas'),
    companies.filter((c) => !c.deleted_at).map((c) => h('option', { value: c.id }, c.name)), h('option', { value: 'none' }, 'Sin accesos'));
  const trashBtn = h('button.btn.sm.ghost.ad-trash', { type: 'button', 'aria-pressed': 'false', onclick: () => guard(async () => { trash = !trash; trashBtn.classList.toggle('on', trash); trashBtn.setAttribute('aria-pressed', String(trash)); current = null; await load(); }) }, '🗑 Papelera');
  const count = h('div.ad-count.muted.small');
  const items = h('div.rl-items', { role: 'list' });
  const editor = h('section.rl-editor', { 'aria-live': 'polite' });
  const startNew = (src = null) => guard(() => {
    if (trash) { trash = false; trashBtn.classList.remove('on'); trashBtn.setAttribute('aria-pressed', 'false'); load(); }
    current = 'new'; copyFrom = src; paintItems(); paintEditor(); setTimeout(() => { const n = editor.querySelector('.rl-name'); if (n) n.focus(); }, 30);
  });
  clear(root, head('Usuarios', 'Los usuarios son comunes a todas las aplicaciones y empresas; su acceso se define con asignaciones empresa + centro (y, si se quiere, una casa del centro) + rol',
    h('button.btn', { title: 'Dar de alta a personas del grupo del dominio (Active Directory)', onclick: () => importFromDomain({ companies, centers, houses, roles }, load) }, '🏛️ Importar del dominio'),
    h('button.btn.primary', { onclick: () => startNew() }, '＋ Nuevo usuario')),
  h('div.rl-layout', h('aside.rl-list', h('div.ad-listbar', q, trashBtn), compF, count, items), editor));

  async function guard(go) {
    if (dirty && !(await confirmDlg(`Hay cambios sin guardar${current === 'new' ? ' en el usuario nuevo' : ''}. ¿Descartarlos?`, { ok: 'Descartar', danger: true }))) return;
    dirty = false; await go();
  }
  async function load(keep) {
    try { [users, mail] = await Promise.all([api('/admin/users' + (trash ? '?trash=1' : '')), api('/admin/mail/users').catch(() => ({}))]); } catch (e) { toastErr(e); return; }
    if (trash) users = users.filter((u) => u.deleted_at);
    if (keep !== undefined) current = keep;
    if (current !== 'new' && !users.some((u) => u.id === current)) current = users[0] ? users[0].id : null;
    paintItems(); paintEditor();
  }
  const flags = (u) => [u.is_superadmin ? ['🛡️', 'Super administrador'] : null, u.totp_enabled ? ['🔐', 'Verificación en dos pasos activada'] : u.totp_required ? ['⏳', 'Tiene que configurar la verificación en dos pasos'] : null,
    u.auth_method === 'ldap' || u.ad_username ? ['🏛️', 'Cuenta del dominio'] : null, u.auth_method === 'local' ? ['🔑', 'Siempre contraseña local'] : null, u.accessible ? ['♿', 'Modo accesible'] : null,
    mail[u.id] ? ['📬', `${mail[u.id].boxes} buzón${mail[u.id].boxes === 1 ? '' : 'es'} de correo con reglas${mail[u.id].errors ? ' (con errores)' : ''}`] : null].filter(Boolean);
  function paintItems() {
    const words = q.value.trim().toLowerCase(); const cf = compF.value;
    const list = users.filter((u) => (!words || `${u.name} ${u.email} ${u.phone || ''} ${u.ad_username || ''} ${u.assignments.map((x) => `${x.company_name} ${x.center_name || ''} ${x.house_name || ''} ${x.role_name}`).join(' ')}`.toLowerCase().includes(words))
      && (!cf || (cf === 'none' ? !u.assignments.length : u.assignments.some((x) => String(x.company_id) === cf))));
    count.textContent = `${list.length} usuario${list.length === 1 ? '' : 's'}${trash ? ' en la papelera' : ''}`;
    clear(items, current === 'new' ? h('div.rl-item.on', h('span.rl-av', '＋'), h('span.rl-it', h('strong', copyFrom ? `Copia de ${copyFrom.name}` : 'Usuario nuevo'), h('span', 'Sin guardar'))) : null,
      list.map((u) => h('button.rl-item', { type: 'button', role: 'listitem', class: `${u.id === current ? 'on' : ''} ${u.active ? '' : 'off'}`, 'aria-current': u.id === current ? 'true' : null,
        onclick: () => { if (u.id !== current) guard(() => { current = u.id; copyFrom = null; paintItems(); paintEditor(); }); } },
      h('span.rl-av', { 'aria-hidden': 'true', class: u.is_superadmin ? 'ad-av-super' : '' }, initials(u.name)),
      h('span.rl-it', h('strong', u.name), h('span', u.assignments.length ? `${u.assignments.length} acceso${u.assignments.length === 1 ? '' : 's'} · ${[...new Set(u.assignments.map((x) => x.role_name))].join(', ')}` : u.is_superadmin ? 'Super administrador' : 'Sin accesos')),
      h('span.rl-flags', u.deleted_at ? h('span', { title: 'En la papelera' }, '🗑') : !u.active ? h('span', { title: 'Inactivo' }, '⏸') : flags(u).slice(0, 2).map(([i, t]) => h('span', { title: t }, i))))),
      !list.length && current !== 'new' ? h('p.muted.small.ad-empty', trash ? 'La papelera está vacía.' : 'Ningún usuario coincide.') : null);
  }

  const saveBar = h('div.rl-savebar');
  const touch = () => { if (!dirty) { dirty = true; paintSave(); } };
  function paintSave() {
    clear(saveBar, h('span.rl-state', { class: dirty ? 'dirty' : '' }, dirty ? '● Cambios sin guardar' : '✓ Guardado'), h('div.spacer'),
      dirty && current !== 'new' ? h('button.btn', { onclick: () => { dirty = false; paintEditor(); } }, 'Descartar') : null,
      current === 'new' ? h('button.btn', { onclick: () => { dirty = false; current = users[0] ? users[0].id : null; copyFrom = null; paintItems(); paintEditor(); } }, 'Cancelar') : null,
      h('button.btn.primary', { disabled: !dirty, onclick: () => doSave && doSave() }, current === 'new' ? 'Crear usuario' : 'Guardar'));
  }

  function paintEditor() {
    const u = current === 'new' ? null : users.find((x) => x.id === current);
    if (!u && current !== 'new') { clear(editor, h('div.card.empty', h('div.big', trash ? '🗑' : '👤'), h('p', trash ? 'La papelera está vacía.' : 'Todavía no hay usuarios.'), trash ? null : h('button.btn.primary', { onclick: () => startNew() }, '＋ Nuevo usuario'))); return; }
    if (u && u.deleted_at) {
      clear(editor, h('div.card.rl-card', h('div.rl-head', h('span.rl-av.big', { 'aria-hidden': 'true' }, initials(u.name)), h('div.rl-head-t', h('h2.ad-title', u.name), h('span.muted', u.email)),
        h('div.rl-head-a', h('span.chip.warn', `En la papelera desde ${fmtDate(u.deleted_at)}`),
          h('button.btn.ok', { onclick: async () => { try { await api(`/admin/users/${u.id}/restore`, { method: 'POST' }); toast('Usuario restaurado', 'ok'); trash = false; trashBtn.classList.remove('on'); trashBtn.setAttribute('aria-pressed', 'false'); await load(u.id); } catch (e) { toastErr(e); } } }, '↩ Restaurar')))));
      return;
    }
    const src = u ? null : copyFrom; const base = u || src;
    const name = h('input.rl-name', { value: u ? u.name : '', placeholder: 'Nombre y apellidos', maxlength: 150, 'aria-label': 'Nombre' });
    const f = {
      email: h('input', { id: 'us-email', type: 'email', value: u ? u.email : '', autocomplete: 'off' }), phone: h('input', { id: 'us-phone', type: 'tel', value: u ? u.phone || '' : '' }),
      password: h('input', { id: 'us-pass', type: 'password', autocomplete: 'new-password', placeholder: u ? 'Dejar vacío para no cambiar' : 'Mínimo 8 caracteres' }),
      auth_method: h('select', { id: 'us-auth' }, h('option', { value: '', selected: !base || !['local', 'ldap'].includes(base.auth_method) }, 'Según Ajustes (RADIUS o dominio, si están activados)'),
        h('option', { value: 'ldap', selected: base && base.auth_method === 'ldap' }, 'Cuenta del dominio (Active Directory)'),
        h('option', { value: 'local', selected: base && base.auth_method === 'local' }, 'Siempre contraseña local del ERP')),
      ad_username: h('input', { id: 'us-ad', value: u ? u.ad_username || '' : '', placeholder: 'Usuario de Windows (p. ej. ana.lopez)', autocomplete: 'off' }),
      radius_username: h('input', { id: 'us-radius', value: u ? u.radius_username || '' : '', placeholder: 'Si es distinto del email (p. ej. ana.lopez)', autocomplete: 'off' }),
    };
    const sw = {
      active: swEl(u ? u.active : true, 'Activo'), is_superadmin: swEl(base ? base.is_superadmin : false, 'Super administrador'),
      must_change_password: swEl(u ? u.must_change_password : true, 'Debe cambiar la contraseña'), accessible: swEl(base ? base.accessible : false, 'Modo accesible'),
      totp_required: swEl(base ? base.totp_required : false, 'Verificación en dos pasos obligatoria'),
    };
    const opt = (key, ico, title, desc, extra) => h('label.rl-opt', h('span.rl-opt-ico', { 'aria-hidden': 'true' }, ico), h('div.rl-opt-t', h('strong', title), h('span', desc)), sw[key].el, extra || null);
    const totpReset = u && u.totp_enabled ? h('div.rl-opt-detail', h('span.chip.ok', '🔐 Ya la tiene configurada'), h('button.btn.sm', { type: 'button', onclick: async (e) => {
      e.preventDefault();
      if (!(await confirmDlg(`¿Quitar la verificación en dos pasos a ${u.name}? (p. ej., ha perdido el móvil y los códigos de recuperación). Podrá volver a activarla en «Mi cuenta».`, { ok: 'Quitar', danger: true }))) return;
      try { await api(`/admin/users/${u.id}/totp-reset`, { method: 'POST' }); toast('Doble factor quitado', 'ok'); await load(u.id); } catch (err) { toastErr(err); }
    } }, 'Quitar')) : null;

    // accesos: empresa › centro › casa › rol
    const asgList = h('div.ad-asgs');
    const asgEmpty = h('p.muted.small.ad-asg-empty', 'Sin accesos: no ve ninguna aplicación (salvo que sea super administrador).');
    const syncEmpty = () => { asgEmpty.hidden = !!asgList.querySelector('.ad-asg'); };
    const addAsg = (a = {}) => {
      const comp = h('select', { 'aria-label': 'Empresa' }, companies.filter((c) => !c.deleted_at || c.id === a.company_id).map((c) => h('option', { value: c.id, selected: a.company_id === c.id }, c.name)));
      const cen = h('select', { 'aria-label': 'Centro' });
      const fillCenters = () => clear(cen, h('option', { value: '' }, 'Todos los centros'), centers.filter((c) => String(c.company_id) === comp.value).map((c) => h('option', { value: c.id, selected: a.center_id === c.id }, `${c.code ? c.code + ' · ' : ''}${c.name}`)));
      // casa (opcional): el rol vale solo para las personas de esa casa del centro
      const hou = h('select', { 'aria-label': 'Casa', title: 'Solo en una casa del centro (opcional)' });
      const fillHouses = () => {
        const hs = (houses || []).filter((x) => cen.value && String(x.center_id) === cen.value && !x.deleted_at && (x.active || x.id === a.house_id));
        clear(hou, h('option', { value: '' }, cen.value ? 'Todas las casas' : '—'), hs.map((x) => h('option', { value: x.id, selected: a.house_id === x.id }, `🏠 ${x.name}`)));
        hou.disabled = !hs.length;
      };
      comp.onchange = () => { fillCenters(); fillHouses(); }; fillCenters();
      cen.onchange = fillHouses; fillHouses();
      const role = h('select', { 'aria-label': 'Rol' }, roles.map((r) => h('option', { value: r.id, selected: a.role_id === r.id }, r.name)));
      const row = h('div.ad-asg', h('span.ad-asg-ico', { 'aria-hidden': 'true' }, '🏢'),
        h('div.ad-asg-f', h('label', 'Empresa'), comp), h('div.ad-asg-f', h('label', 'Centro'), cen), h('div.ad-asg-f', h('label', 'Casa'), hou), h('div.ad-asg-f', h('label', 'Rol'), role),
        h('button.btn.icon.ghost', { type: 'button', title: 'Quitar este acceso', 'aria-label': 'Quitar este acceso', onclick: () => { row.remove(); syncEmpty(); touch(); } }, '✕'));
      row.get = () => ({ company_id: comp.value, center_id: cen.value || null, house_id: hou.value || null, role_id: role.value });
      asgList.append(row); syncEmpty();
    };
    (base ? base.assignments : []).forEach(addAsg); syncEmpty();

    const del = async () => {
      if (!(await confirmDlg(`¿Enviar a ${u.name} a la papelera? Perderá el acceso.`, { danger: true, ok: 'A la papelera' }))) return;
      try { await api(`/admin/users/${u.id}`, { method: 'DELETE' }); toast('Usuario en la papelera', 'ok'); dirty = false; current = null; await load(); } catch (e) { toastErr(e); }
    };
    doSave = async () => {
      if (!name.value.trim()) { toast('Escribe el nombre', 'error'); name.focus(); return; }
      const body = { name: name.value, email: f.email.value, phone: f.phone.value, auth_method: f.auth_method.value, radius_username: f.radius_username.value, ad_username: f.ad_username.value,
        ...Object.fromEntries(Object.entries(sw).map(([k, x]) => [k, x.input.checked])), assignments: [...asgList.querySelectorAll('.ad-asg')].map((r) => r.get()) };
      if (f.password.value) body.password = f.password.value;
      if (src) body.copy_from = src.id;
      try {
        const out = u ? await api(`/admin/users/${u.id}`, { method: 'PUT', body }) : await api('/admin/users', { method: 'POST', body });
        toast('Usuario guardado', 'ok'); dirty = false; copyFrom = null; await load(out && out.id ? out.id : current);
      } catch (e) { toastErr(e); }
    };
    dirty = current === 'new';
    const field = (label, input, help, req) => h('div.field', h('label', { for: input.id }, label, req ? h('span.req', '*') : null), input, help ? h('div.help', help) : null);
    const m = u && mail[u.id];
    const cards = [
      h('div.card.rl-card.rl-headcard',
        h('div.rl-head', h('span.rl-av.big', { 'aria-hidden': 'true', class: base && base.is_superadmin ? 'ad-av-super' : '' }, u ? initials(u.name) : '＋'),
          h('div.rl-head-t', name, h('span.muted.small.ad-sub', u ? `Último acceso: ${u.last_login ? fmtDateTime(u.last_login) : 'nunca'}` : src ? `Copia de ${src.name}` : 'Usuario nuevo: rellena los datos y pulsa «Crear usuario»')),
          h('div.rl-head-a', u ? null : h('span.chip.warn', 'Nuevo'),
            u ? h('button.btn.sm', { type: 'button', class: m && m.errors ? 'mbx-err' : '', title: 'Leer su correo y hacer cosas según reglas (multas, ITV, seguros, avisos)', onclick: () => userMailDialog(u, () => load(u.id)) }, m ? `📬 Correo (${m.boxes}${m.errors ? ' ⚠' : ''})` : '📬 Correo') : null,
            u ? h('button.btn.sm', { type: 'button', title: 'Nuevo usuario con los mismos accesos (roles, empresas, centros), grupos y terminales del TPV', onclick: () => startNew(u) }, '⧉ Copiar') : null,
            u ? h('button.btn.sm.ghost', { type: 'button', onclick: del, title: 'Enviar a la papelera', 'aria-label': `Enviar a ${u.name} a la papelera` }, '🗑') : null)),
        src ? h('div.copy-note.ad-note', `Se copian los accesos (empresa, centro, casa y rol), las opciones, los grupos de trabajo y los terminales del TPV de ${src.name}. Escribe el nombre, el email y la contraseña del usuario nuevo.`) : null,
        h('div.rl-opts',
          opt('active', '✅', 'Activo', 'Inactivo: no puede entrar (se conservan sus datos).'),
          opt('is_superadmin', '🛡️', 'Super administrador', 'Ve y administra todo, en todas las empresas.'),
          opt('must_change_password', '🔁', 'Debe cambiar la contraseña', 'Al entrar se le pide una nueva (solo contraseña local).'),
          opt('accessible', '♿', 'Usuario invidente (modo accesible)', 'Lector de pantalla y teclado, firma escribiendo el nombre y opciones de ♿ Accesibilidad.'),
          opt('totp_required', '🔐', 'Verificación en dos pasos obligatoria', u && u.totp_enabled ? 'Mientras esté marcada no podrá desactivarla.' : 'Al entrar tendrá que configurarla con una app del móvil (Google o Microsoft Authenticator…).', totpReset))),
      h('div.card.rl-card', h('h2.ad-h', 'Datos de contacto'), h('div.ad-grid',
        field('Email (usuario de acceso)', f.email, null, true), field('Teléfono (para WhatsApp/SMS)', f.phone))),
      h('div.card.rl-card', h('h2.ad-h', 'Inicio de sesión'), h('div.ad-grid',
        field('Autenticación', f.auth_method), field(u ? 'Nueva contraseña (local)' : 'Contraseña inicial (local)', f.password, 'No hace falta si entra con RADIUS o con el dominio.'),
        field('Usuario del dominio', f.ad_username, 'Si entra con su cuenta de Windows y no coincide con su correo. Se rellena solo la primera vez que entra.'), field('Usuario RADIUS', f.radius_username))),
      h('div.card.rl-card',
        h('div.rl-perm-head', h('div', h('h2.ad-h', 'Accesos'), h('p.muted.small', 'Empresa › centro › casa › rol. Puede tener varios roles en distintas empresas y centros. «Todos los centros» da acceso a toda la empresa. Si eliges una casa, el rol vale solo para las personas de esa casa (fichas y sus apartados); en los pre-ingresos vale para su centro.')),
          h('button.btn.sm', { type: 'button', onclick: () => { addAsg(); touch(); } }, '＋ Añadir acceso')),
        asgEmpty, asgList)];
    for (const c of cards) { c.addEventListener('input', touch); c.addEventListener('change', touch); }
    clear(editor, cards, saveBar);
    paintSave();
  }
  load();
}

// ---------- roles y permisos: ver roles.js ----------
export { renderRoles } from './roles.js';

/** Resultado de revisar los datos existentes al pasar un campo a DNI / matrícula. */
function showReview(label, rv) {
  const m = modal({ title: `Revisión de «${label}»`, size: 'sm',
    content: h('div.stack',
      h('p', `Se han revisado ${rv.checked} registros con valor: ${rv.converted} se han puesto en su formato correcto${rv.invalid_count ? ` y ${rv.invalid_count} no son válidos` : ' y todos son válidos'}.`),
      rv.invalid_count ? [h('p.muted.small', 'Los no válidos no se han tocado: siguen como estaban y se pedirá corregirlos cuando alguien los modifique. Puedes buscarlos por su Nº.'),
        h('div.review-list', rv.invalid.map((x) => h('div', h('strong', `Nº ${x.number}`), ` «${x.value}» — `, h('span.muted', x.msg)))),
        rv.invalid_count > rv.invalid.length ? h('p.muted.small', `… y ${rv.invalid_count - rv.invalid.length} más.`) : null] : null),
    footer: [h('div.spacer'), h('button.btn.primary', { onclick: () => m.close() }, 'Entendido')] });
}

// ---------- aplicaciones y campos dinámicos ----------
export async function renderAppsAdmin(root, onChange) {
  const types = await api('/admin/field-types');
  let apps = await api('/admin/apps');
  const ENT = { companies: { name: 'Empresas', icon: '🏢', desc: 'Datos adicionales de cada empresa' }, centers: { name: 'Centros', icon: '📍', desc: 'Datos adicionales de cada centro de trabajo / coste' },
    work_groups: { name: 'Grupos de trabajo', icon: '🧑‍🤝‍🧑', desc: 'Datos adicionales de cada grupo de trabajo de una sede' },
    houses: { name: 'Casas', icon: '🏠', desc: 'Datos adicionales de cada casa (plazas, teléfono…)' } };
  const entFields = {};
  const loadEnt = async () => { for (const e of Object.keys(ENT)) entFields[e] = await api(`/admin/entity-fields/${e}?all=1`); };
  await loadEnt();
  let current = apps[0] ? apps[0].id : null;   // id de app o 'e:centers' / 'e:companies'
  try { const want = Number(sessionStorage.getItem('adminApp')); sessionStorage.removeItem('adminApp'); if (apps.some((x) => x.id === want)) current = want; } catch { /* nada */ }
  const side = h('div.ap-list');
  const sideEnt = h('div.ap-list');
  const detail = h('section.ap-detail', { 'aria-live': 'polite' });
  let tab = 'campos';   // pestaña abierta: se mantiene al pasar de una app a otra
  const filter = h('input.rl-search', { type: 'search', placeholder: 'Buscar aplicación…', 'aria-label': 'Buscar aplicación', oninput: () => drawSide() });
  clear(root, head('Aplicaciones y campos', 'Crea aplicaciones y sus campos sin programar',
    h('button.btn', { title: 'Importar la estructura de una app desde un fichero .json exportado de otra instalación', onclick: importStructureDlg }, '⬆ Importar estructura'),
    h('button.btn.primary', { onclick: () => newApp() }, '＋ Nueva aplicación')),
  h('div.rl-layout.apps-admin2', h('nav.rl-list.ap-nav2', { 'aria-label': 'Aplicaciones' }, filter,
    h('div.ad-group', 'Aplicaciones', h('span.ap-hint', { title: 'Arrastra ⋮⋮ para cambiar el orden del menú' }, '· arrastra ⋮⋮ para ordenar')), side,
    h('div.ad-group', 'Datos maestros'), sideEnt), detail));

  async function reload() { apps = await api('/admin/apps'); await loadEnt(); draw(); onChange && onChange(); }
  // fila de un campo: nombre y marcas a la izquierda, tipo y clave en columnas, editar a la derecha
  const fieldRow = (f, onEdit, extra = null) => h('div.sort-item.fld-row', { class: f.active ? '' : 'inactive', dataset: { id: f.id } },
    h('span.grip', { title: 'Arrastra para ordenar' }, '⋮⋮'),
    h('div.fld-name', h('strong', f.label), f.required ? h('span.fld-req', { title: 'Obligatorio' }, '*') : null,
      h('span.fld-tags', extra, f.show_in_list ? h('span.tag', 'En la lista') : null, f.unique_value ? h('span.tag', f.options && f.options.unique_all ? 'Único en todas las empresas' : 'Único') : null,
        f.options && f.options.readonly ? h('span.tag', 'Automático') : null, f.active ? null : h('span.tag.off', 'Desactivado'),
        f.user_edited ? h('span.tag', { title: 'Lo has configurado tú: las actualizaciones del programa no lo cambian' }, '✋ A tu manera') : null)),
    h('span.fld-type', types[f.type] || f.type),
    h('code.fld-key', f.key),
    h('button.btn.sm', { onclick: onEdit }, 'Editar'));
  const fieldHead = () => h('div.fld-head', { 'aria-hidden': 'true' }, h('span'), h('span', 'Campo'), h('span', 'Tipo'), h('span', 'Clave interna'), h('span'));
  const navItem = (on, kids, { go, ...attrs } = {}) => h('a.rl-item.ap-item', { href: '#', 'aria-current': on ? 'true' : null, ...attrs, class: (on ? 'on ' : '') + (attrs.class || ''),
    onclick: (e) => { e.preventDefault(); if (e.target.closest('.grip')) return; go(); if (innerWidth < 900) detail.scrollIntoView({ block: 'start' }); } }, kids);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const entItem = (e) => navItem(current === 'e:' + e, [h('span.rl-av.ap-av', { 'aria-hidden': 'true' }, ENT[e].icon), h('span.rl-it', h('strong', ENT[e].name), h('span', plural(entFields[e].filter((f) => f.active).length, 'campo adicional', 'campos adicionales')))],
    { go: () => { current = 'e:' + e; draw(); } });
  const pane = (icon, iconBg, title, sub, chips, actions) => h('header.card.rl-card.rl-headcard.ap-headcard', h('div.rl-head',
    h('span.rl-av.big.ap-av', { style: iconBg ? { background: iconBg } : null, 'aria-hidden': 'true' }, icon),
    h('div.rl-head-t', h('h2.ad-title', title), sub ? h('span.muted', sub) : null, h('div.ap-chips', chips)), h('div.rl-head-a', actions)));
  const tabsBar = (list, panels) => {
    if (!list.some((t) => t.id === tab)) tab = list[0].id;
    const bar = h('div.tabs.ap-tabs.rl-tabs', { role: 'tablist' });
    const body = h('div.ap-panel');
    const show = () => {
      clear(bar, list.map((t) => h('button.tab', { role: 'tab', class: t.id === tab ? 'active' : '', 'aria-selected': String(t.id === tab), onclick: () => { tab = t.id; show(); } },
        t.label, t.count != null ? h('span.ap-count', String(t.count)) : null)));
      clear(body, panels[tab]);
    };
    show();
    return [bar, body];
  };
  function drawEntity(e) {
    const target = { name: ENT[e].name, noPassword: true,
      create: (body) => api(`/admin/entity-fields/${e}`, { method: 'POST', body }),
      update: (f, body) => api(`/admin/entity-fields/${e}/${f.id}`, { method: 'PUT', body }) };
    const list = h('div.sort-list', entFields[e].map((f) => fieldRow(f, () => editField(target, f))));
    sortable(list, { handle: '.grip', onEnd: () => api(`/admin/entity-fields/${e}/order`, { method: 'PUT', body: { ids: [...list.children].map((x) => x.dataset.id) } }).then(reload).catch(toastErr) });
    clear(detail, pane(ENT[e].icon, null, ENT[e].name, ENT[e].desc, h('span.chip', 'Datos maestros'), []),
      h('div.card.card-pad.stack.ap-card.rl-card',
        h('p.ap-note', 'Los datos básicos (nombre, código, dirección…) son fijos. Aquí añades los que necesites: aparecerán en el formulario bajo «Datos adicionales» y, si lo marcas, como columna del listado.'),
        h('div.ap-bar', h('strong', `${entFields[e].length} campo(s) adicionales`), h('div.spacer'), h('button.btn.primary.sm', { onclick: () => editField(target, null) }, '＋ Añadir campo')),
        entFields[e].length ? [fieldHead(), list] : h('div.ap-empty', 'Todavía no hay campos adicionales.'),
        h('p.muted.small', 'Los campos no se borran: se desactivan para conservar los datos históricos.')));
  }
  function draw() {
    if (String(current).startsWith('e:')) {
      drawSide();
      return drawEntity(String(current).slice(2));
    }
    drawSide();
    drawApp();
  }
  function drawSide() {
    // cada app seguida de sus subapartados (sangrados)
    const ordered = apps.filter((a) => !a.parent_app_id).flatMap((a) => [a, ...apps.filter((c) => c.parent_app_id === a.id)]);
    const q = filter.value.trim().toLowerCase();
    const hit = (a) => !q || a.name.toLowerCase().includes(q) || a.key.includes(q);
    // al buscar: la app que coincide o cuyo subapartado coincide (con ese subapartado)
    const shown = ordered.filter((a) => hit(a) || (!a.parent_app_id && apps.some((c) => c.parent_app_id === a.id && hit(c))) || (a.parent_app_id && hit(apps.find((p) => p.id === a.parent_app_id) || a)));
    clear(side, shown.map((a) => { const nSubs = apps.filter((c) => c.parent_app_id === a.id).length; const nF = a.fields.filter((f) => f.active).length; return navItem(a.id === current,
      [a.parent_app_id ? h('span.ap-sub', { 'aria-hidden': 'true' }, '↳') : h('span.grip', { title: 'Arrastra para ordenar' }, '⋮⋮'),
        h('span.rl-av.ap-av', { style: { '--ac': a.color || '#4f46e5' }, 'aria-hidden': 'true' }, a.icon),
        h('span.rl-it', h('strong', a.name), h('span', [plural(nF, 'campo', 'campos'), nSubs ? plural(nSubs, 'subapartado', 'subapartados') : null].filter(Boolean).join(' · '))),
        a.active ? null : h('span.tag.off', 'Off')],
      { class: (a.id === current ? 'on' : '') + (a.parent_app_id ? ' sub-app' : '') + (a.active ? '' : ' inactive'), dataset: { id: a.id }, go: () => { current = a.id; draw(); } }); }),
      shown.length ? null : h('p.muted.small', { style: { padding: '4px 10px' } }, 'Ninguna coincide.'));
    if (!q) sortable(side, { handle: '.grip', onEnd: () => api('/admin/apps-order', { method: 'PUT', body: { ids: [...side.children].map((e) => e.dataset.id) } }).then(reload) });
    clear(sideEnt, Object.keys(ENT).filter((e) => !q || ENT[e].name.toLowerCase().includes(q)).map(entItem));
  }
  function drawApp() {
    const a = apps.find((x) => x.id === current);
    if (!a) return clear(detail, h('div.empty', 'Selecciona una aplicación'));
    const target = { name: a.name,
      create: (body) => api(`/admin/apps/${a.id}/fields`, { method: 'POST', body }),
      update: (f, body) => api(`/admin/fields/${f.id}`, { method: 'PUT', body }) };
    const reportsBox = h('div');
    const rulesBox = h('div');
    const clientBox = a.parent_app_id ? h('div') : clientSyncBox(a);
    const fieldsList = h('div.sort-list', a.fields.map((f) => fieldRow(f, () => editField(target, f),
      a.title_field === f.key ? h('span.chip', { style: { marginLeft: '6px' } }, 'Título') : null)));
    sortable(fieldsList, { handle: '.grip', onEnd: () => api(`/admin/apps/${a.id}/fields-order`, { method: 'PUT', body: { ids: [...fieldsList.children].map((e) => e.dataset.id) } }).then(reload).catch(toastErr) });
    const parent = a.parent_app_id ? apps.find((x) => x.id === a.parent_app_id) : null;
    const subs = apps.filter((x) => x.parent_app_id === a.id);
    const docKind = (x) => { try { return x.doc_reader ? JSON.parse(x.doc_reader).kind : ''; } catch { return ''; } };
    const more = h('details.ap-more', h('summary.btn', { title: 'Más acciones' }, '⋯'), h('div.ap-menu',
      !a.parent_app_id ? h('button', { onclick: () => newApp(a) }, '＋ Añadir subapartado') : null,
      !a.parent_app_id ? h('button', { title: 'Descarga la app con sus subapartados, campos, diseño, listas e informes para llevarla a otra instalación', onclick: () => download(`/admin/apps/${a.id}/structure`, `estructura-${a.key}.json`) }, '⬇ Exportar estructura') : null,
      a.voice_fields && a.voice_fields !== '[]' ? h('a', { href: '#/voz/' + a.key }, '📞 Probar el asistente por voz') : null,
      !a.parent_app_id && (docKind(a) === 'vehicle' || (!docKind(a) && a.fields.some((f) => f.active && f.type === 'plate'))) ? h('button', { title: 'Añade los campos técnicos que falten (combustible, potencia, cilindrada, plazas) y muestra «📷 Leer permiso / ficha» en el formulario',
        onclick: async () => {
          if (!(await confirmDlg(`«${a.name}» tendrá el botón «📷 Leer permiso / ficha» para rellenar la ficha del vehículo desde el permiso de circulación o la ficha técnica. Se añaden solo los campos técnicos que falten; no se quita ni cambia nada.`, { title: '🚗 Leer la documentación del vehículo', ok: 'Preparar' }))) return;
          try { const r = await api(`/admin/apps/${a.id}/vehicle-setup`, { method: 'POST' }); toast(`Lista para leer el permiso y la ficha técnica${r.added.length ? ` · campos nuevos: ${r.added.join(', ')}` : ''}`, 'ok'); reload(); } catch (e) { toastErr(e); }
        } }, docKind(a) === 'vehicle' ? '🚗 Revisar la lectura del permiso / ficha' : '🚗 Leer permiso / ficha técnica en esta app') : null,
      !a.parent_app_id && a.key !== 'proveedores' && docKind(a) !== 'vehicle' ? h('button', { title: 'Añade los campos de factura que falten (proveedor, NIF, número, base, IVA, total, archivo), la enlaza con Proveedores y muestra «📷 Leer factura»',
        onclick: async () => {
          if (!(await confirmDlg(`«${a.name}» tendrá el botón «📷 Leer factura» y quedará enlazada con Proveedores (se crean si no existen). Se añaden solo los campos que falten; no se quita ni cambia nada.`, { title: '🧾 Leer facturas en esta app', ok: 'Preparar' }))) return;
          try { const r = await api(`/admin/apps/${a.id}/invoice-setup`, { method: 'POST' }); toast(`Lista para leer facturas${r.added.length ? ` · campos nuevos: ${r.added.join(', ')}` : ''}${r.providers_created ? ' · creada la app Proveedores' : ''}`, 'ok'); reload(); } catch (e) { toastErr(e); }
        } }, a.doc_reader ? '🧾 Revisar la lectura de facturas' : '🧾 Leer facturas en esta app') : null));
    more.addEventListener('toggle', () => { if (more.open) setTimeout(() => document.addEventListener('click', (e) => { if (!more.contains(e.target)) more.open = false; }, { once: true }), 0); });
    const activeN = a.fields.filter((f) => f.active).length;
    const fieldsPanel = h('div.card.card-pad.stack.ap-card.rl-card',
      h('div.ap-bar', h('strong', `${activeN} campo(s) activos`), a.fields.length > activeN ? h('span.muted.small', ` · ${a.fields.length - activeN} desactivado(s)`) : null,
        h('div.spacer'), h('a.btn.sm', { href: `#/admin/design/${a.id}` }, '🎨 Diseñar formulario'), h('button.btn.primary.sm', { onclick: () => editField(target, null) }, '＋ Añadir campo')),
      a.fields.length ? [fieldHead(), fieldsList] : h('div.ap-empty', 'Todavía no hay campos. Empieza con «＋ Añadir campo».'),
      h('p.muted.small', 'Los campos no se borran: se desactivan para conservar los datos históricos. La clave interna no cambia aunque modifiques la etiqueta.'));
    const card = (...k) => h('div.card.card-pad.stack.ap-card.rl-card', ...k);
    const box = (el) => { el.classList.add('ap-box'); return el; };
    const tabs = [{ id: 'campos', label: 'Campos', count: activeN }, { id: 'avisos', label: '🔔 Avisos' }, { id: 'informes', label: '📄 Informes' }, { id: 'plantillas', label: '🖨 Plantillas PDF' }];
    if (!a.parent_app_id) tabs.push({ id: 'clientes', label: '👤 Clientes' });
    clear(detail,
      pane(a.icon, (a.color || '#4f46e5') + '22', a.name, a.description || null,
        [h('code.ap-key', a.key), a.episodes && parent ? h('span.chip', { title: `Se maneja desde el expediente de cada registro de ${parent.name} («Nuevo ingreso», «Dar de baja»). No se puede desactivar.` }, `🔒 Historial del expediente de ${parent.name}`) : parent ? h('span.chip', `Subapartado de ${parent.name}`) : null, subs.length ? h('span.chip', `${subs.length} subapartado(s)`) : null, a.active ? null : h('span.chip.warn', 'Desactivada')],
        [h('button.btn', { onclick: () => editApp(a) }, '⚙ Propiedades'), more]),
      ...tabsBar(tabs, { campos: fieldsPanel, avisos: card(box(rulesBox)), informes: card(box(reportsBox)), plantillas: card(box(templatesBox(a))), clientes: (() => { if (clientBox) clientBox.open = true; return clientBox; })() }));
    const activeFields = a.fields.filter((f) => f.active);
    // avisos automáticos de la app
    const EV = { create: 'Al dar de alta', update: 'Al modificar', any: 'Al dar de alta o modificar', date: 'Por fecha (ITV, vencimientos…)' };
    const dateFieldsA = activeFields.filter((x) => ['date', 'datetime'].includes(x.type));
    const editRule = async (rule) => {
      const [roles, users] = await Promise.all([api('/admin/roles').then((r) => r.roles).catch(() => []), api('/admin/users').catch(() => [])]);
      const condFields = activeFields.filter((x) => ['select', 'text', 'checkbox', 'user', 'lookup', 'center', 'group'].includes(x.type));
      const name = h('input', { id: 'ru-name', value: rule ? rule.name : '', placeholder: 'Ej.: Multa' });
      const event = h('select', { id: 'ru-ev' }, Object.entries(EV).map(([k, l]) => h('option', { value: k, selected: (rule ? rule.event : 'create') === k }, l)));
      const cf = h('select', { id: 'ru-cf' }, h('option', { value: '' }, '— Siempre (sin condición) —'), condFields.map((x) => h('option', { value: x.key, selected: rule && rule.cond_field === x.key }, x.label)));
      const valBox = h('div');
      let cv = null;
      const drawVal = () => {
        const fd = condFields.find((x) => x.key === cf.value);
        const cur = rule && rule.cond_field === cf.value ? rule.cond_value : '';
        cv = fd && fd.type === 'select' ? h('select', { id: 'ru-cv' }, (fd.options.choices || []).map((c) => h('option', { value: c, selected: c === cur }, c)))
          : fd && fd.type === 'checkbox' ? h('select', { id: 'ru-cv' }, h('option', { value: 'true', selected: cur === 'true' }, 'Sí'), h('option', { value: 'false', selected: cur === 'false' }, 'No'))
            : h('input', { id: 'ru-cv', value: cur || '' });
        clear(valBox, fd ? h('div.field', h('label', { for: 'ru-cv' }, `${fd.label} es igual a`), cv) : null);
      };
      cf.addEventListener('change', drawVal); drawVal();
      // por fecha: qué fecha y con cuántos días de antelación
      const df = h('select', { id: 'ru-df' }, dateFieldsA.map((x) => h('option', { value: x.key, selected: rule && rule.date_field === x.key }, x.label)));
      const days = h('input', { id: 'ru-days', type: 'number', min: 0, max: 365, value: rule && rule.event === 'date' ? rule.days_before : 30 });
      const dateBox = h('div.stack', { style: { gap: '8px' } },
        h('div.field', h('label', { for: 'ru-df' }, 'Fecha que se vigila'), dateFieldsA.length ? df : h('p.muted.small', 'Esta aplicación no tiene campos de fecha.')),
        h('div.field', h('label', { for: 'ru-days' }, 'Avisar con estos días de antelación'), days,
          h('div.help', 'Avisa al entrar en ese plazo y otra vez el mismo día. Los registros cerrados (p. ej. vehículos de baja) no avisan.')));
      const latest = h('input', { type: 'checkbox', checked: rule ? !!rule.latest_only : true });
      if (a.parent_app_id) dateBox.append(h('label.check', latest, 'Solo el más reciente de cada registro principal (p. ej. de cada vehículo): al añadir uno nuevo, el anterior deja de avisar'));
      const syncEv = () => { dateBox.hidden = event.value !== 'date'; };
      event.addEventListener('change', syncEv); syncEv();
      const toCenter = h('input', { type: 'checkbox', checked: rule ? !!rule.to_center : true });
      const roleSel = h('select', { id: 'ru-roles', multiple: true, size: Math.min(5, roles.length || 2) }, roles.map((r) => h('option', { value: r.id, selected: rule && rule.roles.includes(r.id) }, r.name)));
      const userSel = h('select', { id: 'ru-users', multiple: true, size: 5 }, users.filter((u) => u.active).map((u) => h('option', { value: u.id, selected: rule && rule.users.includes(u.id) }, u.name)));
      const email = h('input', { type: 'checkbox', checked: rule ? !!rule.email : false });
      const active = h('input', { type: 'checkbox', checked: rule ? !!rule.active : true });
      const fld = (l, el, help) => h('div.field', h('label', { for: el.id }, l), el, help ? h('div.help', help) : null);
      const m = modal({ title: rule ? `🔔 Aviso · ${rule.name}` : `🔔 Nuevo aviso en ${a.name}`, size: 'sm',
        content: h('div.stack',
          fld('Título del aviso *', name, 'Es lo que verán, p. ej. «Multa: vehículo 1234 ABC».'),
          fld('Cuándo', event), dateBox, fld('Condición', cf), valBox,
          h('h3', 'A quién avisar'),
          h('label.check', toCenter, `Usuarios del centro del registro con acceso a ${a.parent_app_id ? 'la app' : a.name}`),
          roles.length ? fld('Y a estos roles (Ctrl+clic para varios)', roleSel) : null,
          fld('Y a estos usuarios', userSel),
          h('p.muted.small', `Solo llega a quien puede ver ese registro según sus roles (acceso a ${a.parent_app_id ? 'la app' : a.name}, su centro o casa y «solo los suyos»): un rol o un usuario sin ese acceso no lo recibe.`),
          h('label.check', email, 'Enviar también por correo (necesita el correo saliente configurado en Ajustes)'),
          h('label.check', active, 'Activo'),
          h('p.muted.small', 'Quien hace el cambio no recibe el aviso (salvo que esté en «Y a estos usuarios»). Al guardar, se le dice a cuántos se ha avisado. En una modificación solo avisa cuando la condición pasa a cumplirse.')),
        footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
          const body = { name: name.value, event: event.value, date_field: df.value, days_before: Number(days.value), latest_only: !!a.parent_app_id && latest.checked, cond_field: cf.value, cond_value: cv ? cv.value : '', to_center: toCenter.checked,
            roles: [...roleSel.selectedOptions].map((o) => Number(o.value)), users: [...userSel.selectedOptions].map((o) => Number(o.value)), email: email.checked, active: active.checked };
          try {
            if (rule) await api(`/admin/rules/${rule.id}`, { method: 'PUT', body }); else await api(`/admin/apps/${a.id}/rules`, { method: 'POST', body });
            toast('Aviso guardado', 'ok'); m.close(); loadRules();
          } catch (e) { toastErr(e); }
        } }, 'Guardar')] });
    };
    async function loadRules() {
      let list = [];
      try { list = await api(`/admin/apps/${a.id}/rules`); } catch (e) { toastErr(e); }
      const fLabel = (k) => (activeFields.find((x) => x.key === k) || {}).label || k;
      clear(rulesBox,
        h('div.row', { style: { marginTop: '10px' } }, h('h3', { style: { flex: 1 } }, '🔔 Avisos automáticos'), h('button.btn.primary.sm', { onclick: () => editRule(null) }, '＋ Nuevo aviso')),
        h('p.muted.small', 'Cuando se da de alta o cambia un registro que cumple la condición, o cuando se acerca una fecha (ITV, seguro…), avisa en la campana 🔔 (y por correo si se marca).'),
        list.length ? h('div.sort-list', list.map((r) => h('div.sort-item', { class: r.active ? '' : 'inactive' },
          h('span', { 'aria-hidden': 'true' }, r.event === 'date' ? '📅' : '🔔'),
          h('div.grow', h('strong', r.name), h('div.muted.small', [r.event === 'date' ? `${r.days_before} días antes de ${fLabel(r.date_field)}${r.latest_only ? ' (solo el más reciente)' : ''}` : EV[r.event], r.cond_field ? ` · si ${fLabel(r.cond_field)} = ${r.cond_value}` : '', ' · a ',
            [r.to_center ? 'usuarios del centro' : '', r.roles.length ? `${r.roles.length} rol(es)` : '', r.users.length ? `${r.users.length} usuario(s)` : ''].filter(Boolean).join(', '),
            r.email ? ' · también por correo' : '', r.active ? '' : ' · DESACTIVADO'].join(''))),
          h('button.btn.sm', { onclick: () => editRule(r) }, 'Editar'),
          h('button.btn.sm.ghost', { title: 'Eliminar aviso', 'aria-label': `Eliminar aviso ${r.name}`, onclick: async () => {
            if (!(await confirmDlg(`¿Eliminar el aviso «${r.name}»?`, { danger: true }))) return;
            try { await api(`/admin/rules/${r.id}`, { method: 'DELETE' }); loadRules(); } catch (e) { toastErr(e); }
          } }, '🗑️')))) : h('p.muted', 'Sin avisos automáticos.'));
    }
    loadRules();
    // informes / listados imprimibles de la app
    const editRep = async (rp) => {
      const res = await editReport({ fields: activeFields, app: a, report: rp, mode: 'admin', children: apps.filter((x) => x.parent_app_id === a.id && x.active) });
      if (!res) return;
      try {
        if (rp) await api(`/admin/reports/${rp.id}`, { method: 'PUT', body: { name: res.name, config: res.config } });
        else await api(`/admin/apps/${a.id}/reports`, { method: 'POST', body: { name: res.name, config: res.config } });
        toast('Informe guardado', 'ok'); loadReports();
      } catch (e) { toastErr(e); }
    };
    async function loadReports() {
      let list = [];
      try { list = await api(`/admin/apps/${a.id}/reports`); } catch (e) { toastErr(e); }
      const lbl = (k) => ({ _num: 'Nº', _center: 'Centro', _created_at: 'Creado', _updated_at: 'Modificado', _updated_by: 'Modificado por' }[k] || (activeFields.find((f) => f.key === k) || {}).label || k);
      clear(reportsBox,
        h('div.row', { style: { marginTop: '10px' } }, h('h3', { style: { flex: 1 } }, 'Informes (listados para imprimir)'), h('button.btn.primary.sm', { onclick: () => editRep(null) }, '＋ Nuevo informe')),
        h('p.muted.small', 'Aparecen en el menú «Imprimir» de la aplicación para todos los que pueden verla. Eliges campos, orden, agrupación (p. ej. por grupo de trabajo), periodo, columnas en blanco y firma.'),
        list.length ? h('div.sort-list', list.map((rp) => h('div.sort-item',
          h('span', '📄'),
          h('div.grow', h('strong', rp.name), h('div.muted.small', rp.config.kind === 'summary'
            ? `∑ Resumen: ${(rp.config.metrics || []).map((m) => (m.fn === 'count' ? 'nº de registros' : `${({ sum: 'suma', avg: 'media', min: 'mínimo', max: 'máximo' })[m.fn]} de ${lbl(m.field)}`)).join(', ')}`
            : [rp.config.columns.map(lbl).join(', '), rp.config.group_by ? ` · agrupado por ${lbl(rp.config.group_by)}` : '', (rp.config.totals || []).length ? ` · totales: ${rp.config.totals.map(lbl).join(', ')}` : ''].join(''))),
          h('button.btn.sm', { onclick: () => editRep(rp) }, 'Editar'),
          h('button.btn.sm.ghost', { title: 'Eliminar informe', 'aria-label': `Eliminar informe ${rp.name}`, onclick: async () => {
            if (!(await confirmDlg(`¿Eliminar el informe «${rp.name}»?`, { danger: true }))) return;
            try { await api(`/admin/reports/${rp.id}`, { method: 'DELETE' }); loadReports(); } catch (e) { toastErr(e); }
          } }, '🗑️'))))
          : h('p.muted', 'Todavía no hay informes.'));
    }
    loadReports();
  }
  /**
   * «Guardar clientes automáticamente»: al guardar un registro de esta app (p. ej. un parte), sus datos (nombre, teléfono…)
   * se guardan en la ficha del cliente de otra app (Clientes), que luego se autocompleta.
   */
  function clientSyncBox(a) {
    let cfg = null; try { cfg = a.client_sync ? JSON.parse(a.client_sync) : null; } catch { cfg = null; }
    const others = apps.filter((x) => x.id !== a.id && !x.parent_app_id);
    const target = h('select', h('option', { value: '' }, '— No guardar clientes —'), others.map((x) => h('option', { value: x.key, selected: cfg && cfg.app === x.key }, `${x.icon || ''} ${x.name}`)));
    const mapBox = h('div.stack', { style: { gap: '6px' } });
    const linkSel = h('select');
    const mine = a.fields.filter((f) => f.active);
    const draw = () => {
      const t = others.find((x) => x.key === target.value);
      clear(linkSel, h('option', { value: '' }, '— Sin enlace —'), mine.filter((f) => f.type === 'link' && f.options && f.options.app === target.value).map((f) => h('option', { value: f.key, selected: cfg && cfg.link === f.key }, f.label)));
      clear(mapBox, !t ? null : t.fields.filter((f) => f.active && ['text', 'textarea', 'phone', 'email', 'docid', 'iban'].includes(f.type)).map((tf) => h('div.row', { style: { gap: '8px', flexWrap: 'nowrap' } },
        h('span', { style: { width: '42%' } }, `${tf.label} ←`),
        h('select.grow', { dataset: { cf: tf.key } }, h('option', { value: '' }, '— No —'), mine.filter((f) => ['text', 'textarea', 'phone', 'email', 'docid', 'iban'].includes(f.type))
          .map((f) => h('option', { value: f.key, selected: cfg && cfg.app === target.value && cfg.map && cfg.map[tf.key] === f.key }, f.label))))));
    };
    target.onchange = () => { cfg = cfg && cfg.app === target.value ? cfg : null; draw(); }; draw();
    return h('details.card.card-pad.client-sync', { open: !!cfg, style: { marginTop: '14px' } },
      h('summary', h('strong', '👤 Guardar clientes automáticamente'), cfg ? h('span.chip.ok', { style: { marginLeft: '8px' } }, `en ${(others.find((x) => x.key === cfg.app) || {}).name || cfg.app}`) : null),
      h('p.muted.small', `Al guardar un registro de ${a.name}, el cliente se busca por teléfono (o nombre) en la app elegida y, si no existe, se crea; si existe, se completan los datos que le falten. En el formulario, al escribir el nombre o el teléfono salen los clientes para rellenarlo de golpe.`),
      h('div.field', h('label', 'Guardar en'), target),
      h('div.field', h('label', 'Enlace a la ficha del cliente (campo «Registro de otra aplicación»)'), linkSel),
      h('div.field', h('label', 'Qué dato va a cada campo del cliente'), mapBox),
      h('div.row', h('div.spacer'), h('button.btn.primary.sm', { onclick: async () => {
        const map = Object.fromEntries([...mapBox.querySelectorAll('select[data-cf]')].filter((x) => x.value).map((x) => [x.dataset.cf, x.value]));
        const body = { client_sync: target.value ? { app: target.value, link: linkSel.value || null, map } : null };
        try { await api(`/admin/apps/${a.id}`, { method: 'PUT', body }); toast('Guardado', 'ok'); reload(); } catch (e) { toastErr(e); }
      } }, 'Guardar')));
  }
  /** Importa la estructura de una app desde un fichero exportado (no borra nada: crea o completa). */
  async function importStructureDlg() {
    const file = h('input', { type: 'file', accept: '.json,application/json', id: 'st-file' });
    const force = h('input', { type: 'checkbox' });
    const info = h('div.small', { role: 'status' });
    let tpl = null;
    file.addEventListener('change', async () => {
      tpl = null; clear(info);
      try {
        tpl = JSON.parse(await file.files[0].text());
        const r = await api('/admin/structure', { method: 'POST', body: { structure: tpl, dry_run: true } });
        clear(info, h('p', `${r.exists ? '⚠ Ya existe la app «' + r.name + '»: se completará (se añaden campos, opciones, subapartados e informes; no se borra nada).' : '✔ Se creará la app «' + r.name + '».'}`),
          h('p.muted', `${r.fields} campos · subapartados: ${r.children.join(', ') || 'ninguno'} · ${r.reports} informes`));
      } catch (e) { tpl = null; clear(info, h('p.error', e.message)); }
    });
    const m = modal({ title: '⬆ Importar estructura de aplicación', size: 'sm',
      content: h('div.stack', h('p.muted.small', 'Fichero .json obtenido con «⬇ Exportar estructura» en otra instalación. Lleva la app, sus subapartados, campos, diseño, listas e informes (no los datos).'),
        h('div.field', h('label', { for: 'st-file' }, 'Fichero'), file), h('label.check', force, 'Aplicar también el diseño del formulario aunque ya tenga uno'), info,
        h('p.muted.small', 'Después, en Roles y permisos, da permisos a la app si es nueva.')),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
        if (!tpl) return toast('Elige un fichero válido', 'error');
        try {
          const r = await api('/admin/structure', { method: 'POST', body: { structure: tpl, force_layout: force.checked } });
          toast(`Estructura importada: ${r.apps_created.length} app(s) creadas, ${r.fields_added} campos añadidos, ${r.reports_added} informes`, 'ok');
          m.close(); reload();
        } catch (e) { toastErr(e); }
      } }, 'Importar')] });
  }
  async function newApp(parent = null) {
    const v = await promptDlg(parent ? `Nuevo subapartado de ${parent.name}` : 'Nueva aplicación', [{ key: 'name', label: 'Nombre *' }, { key: 'key', label: 'Clave (URL)', placeholder: 'ej. inventario', help: 'Minúsculas sin espacios. Si se deja vacía se genera a partir del nombre.' }, { key: 'icon', label: 'Icono (emoji)', value: '📁' }, { key: 'color', label: 'Color', type: 'color', value: '#64748b' }, { key: 'description', label: 'Descripción' }]);
    if (!v) return;
    if (!v.key) v.key = (parent ? parent.key + '_' : '') + v.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (parent) v.parent_app_id = parent.id;
    try { const r = await api('/admin/apps', { method: 'POST', body: v }); current = r.id; toast('Aplicación creada. Recuerda darle permisos en Roles.', 'ok'); reload(); } catch (e) { toastErr(e); }
  }
  const VOICE_TYPES = ['text', 'textarea', 'email', 'phone', 'url', 'number', 'decimal', 'miles', 'importe', 'date', 'datetime', 'select', 'multiselect', 'user', 'checkbox', 'ip', 'iban', 'group'];
  const voiceList = (a) => { try { return JSON.parse(a.voice_fields || '[]'); } catch { return []; } };
  async function editApp(a) {
    const v = await promptDlg(`Propiedades · ${a.name}`, [
      { key: 'name', label: 'Nombre', value: a.name }, { key: 'icon', label: 'Icono (emoji)', value: a.icon }, { key: 'color', label: 'Color', type: 'color', value: a.color },
      { key: 'description', label: 'Descripción', value: a.description },
      { key: 'title_field', label: 'Campo título (identifica cada registro)', type: 'select', value: a.title_field, options: a.fields.filter((f) => f.type !== 'password').map((f) => ({ value: f.key, label: f.label })) },
      { key: 'status_field', label: 'Campo de estado (para «Abiertos / Cerrados» o como se llamen abajo)', type: 'select', value: a.status_field || '', options: [{ value: '', label: '— Ninguno —' }, ...a.fields.filter((f) => f.type === 'select').map((f) => ({ value: f.key, label: f.label }))] },
      { key: 'closed_values', label: 'Valores del estado que cierran el registro', value: (() => { try { return JSON.parse(a.closed_values || '[]').join(', '); } catch { return ''; } })(), placeholder: 'Hecho, Cancelado', help: 'Separados por comas. Los registros cerrados no avisan de vencimiento y salen atenuados.' },
      { key: 'open_label', label: 'Nombre de los registros abiertos', value: a.open_label || '', placeholder: 'Abiertos', help: 'En plural, como se verá en filtros y estadísticas (p. ej. «Activos», «Pendientes», «En curso»). Vacío = «Abiertos».' },
      { key: 'closed_label', label: 'Nombre de los registros cerrados', value: a.closed_label || '', placeholder: 'Cerrados', help: 'En plural (p. ej. «De baja», «Terminados»). Vacío = «Cerrados».' },
      { key: 'owner_field', label: 'Campo responsable (para «Míos»)', type: 'select', value: a.owner_field || '', options: [{ value: '', label: '— Ninguno —' }, ...a.fields.filter((f) => f.type === 'user').map((f) => ({ value: f.key, label: f.label }))] },
      { key: 'number_start', label: 'Numeración: empieza en', type: 'number', value: a.number_start ?? 1000, help: 'Primer número de registro (Nº de trabajo). Si ya hay números mayores, se sigue desde el último.' },
      { key: 'voice_mode', label: 'Asistente por voz (usuarios invidentes)', type: 'select',
        value: voiceList(a).includes('*') ? 'all' : voiceList(a).length ? 'some' : '',
        options: [{ value: '', label: 'Desactivado' }, { value: 'all', label: 'Pregunta todos los campos (menos firmas, imágenes y contraseñas)' }, { value: 'some', label: 'Pregunta solo los campos elegidos (y los obligatorios)' }],
        help: 'Lo ven los usuarios marcados como invidentes (menú «Recoger»). Pregunta en el orden del formulario.' },
      { key: 'voice_fields', label: 'Campos elegidos (solo si «Pregunta solo los campos elegidos»)', type: 'multiselect',
        value: voiceList(a).filter((k) => k !== '*'),
        options: a.fields.filter((f) => VOICE_TYPES.includes(f.type)).map((f) => ({ value: f.key, label: f.label })),
        help: 'Ctrl+clic para marcar varios. Los campos obligatorios se preguntan siempre.' },
      ...(a.parent_app_id ? [] : [
        { key: 'center_kind', label: 'Centros que usa', type: 'select', value: a.center_kind || '', options: [{ value: '', label: 'Cualquier centro' }, { value: 'coste', label: 'Solo centros de coste (y «trabajo y coste»)' }, { value: 'trabajo', label: 'Solo centros de trabajo (y «trabajo y coste»)' }] },
        { key: 'transfers', label: 'Traspasos entre centros (los acepta el centro de destino)', type: 'checkbox', value: !!a.transfers },
        { key: 'no_company_move', label: 'Sin «Pasar a otra empresa»', type: 'checkbox', value: !!a.no_company_move, help: 'Para apps de una sola entidad (p. ej. Fichas).' },
        { key: 'shared_all', label: '🤝 Común a todas las empresas (una sola ficha para todas, p. ej. Proveedores)', type: 'checkbox', value: !!a.shared_all,
          help: 'Sus fichas se ven desde todas las empresas, sin centro. Lo que se añade en sus apartados (p. ej. documentos) sigue siendo de cada empresa. Al activarlo se juntan las fichas repetidas por su CIF.' }]),
      ...(a.parent_app_id ? [{ key: 'own_perms', label: 'Permisos propios por rol (no los de la app principal)', type: 'checkbox', value: !!a.own_perms,
        help: 'Para datos que no debe ver todo el que ve la app principal (p. ej. el curso clínico o la situación jurídica). Se asignan en Roles y permisos; quien no tenga acceso no ve la pestaña. Quien tenga este subapartado pero no la app principal solo ve el Nº del registro, nunca el nombre.' }] : []),
      ...(a.parent_app_id ? [{ key: 'single_open', label: 'Solo uno abierto a la vez por registro (p. ej. un tratamiento en curso)', type: 'checkbox', value: !!a.single_open,
        help: 'No deja abrir otro mientras haya uno abierto (según el campo de estado y sus valores cerrados).' }] : []),
      { key: 'audit_reads', label: '🔒 Datos sensibles: registrar cada consulta en la auditoría', type: 'checkbox', value: !!a.audit_reads, help: 'Queda anotado quién abre cada registro y cuándo (además de los cambios, que se registran siempre).' },
      { key: 'state_filter', label: `Mostrar el filtro «${a.open_label || 'Abiertos'} / ${a.closed_label || 'Cerrados'} / Todos» en la lista`, type: 'checkbox', value: a.state_filter !== 0 },
      { key: 'calendar', label: 'Vista calendario (necesita algún campo de fecha)', type: 'checkbox', value: !!a.calendar },
      { key: 'calendar_fields', label: 'Datos que se ven en cada trabajo del calendario', type: 'multiselect',
        value: (() => { try { return JSON.parse(a.calendar_fields || '[]'); } catch { return []; } })(),
        options: [{ value: '_center', label: 'Centro' }, ...a.fields.filter((f) => f.active !== 0 && !['password', 'signature', 'image', 'file'].includes(f.type)).map((f) => ({ value: f.key, label: f.label }))],
        help: 'Ctrl+clic para marcar varios. Sin ninguno, se ven las columnas del listado. Cada usuario puede cambiarlos para él en el calendario (botón «Datos»).' },
      { key: 'timeline', label: 'Vista historial: tarjetas por fecha con lo que se hizo, costes y lo próximo (p. ej. revisiones)', type: 'checkbox', value: !!a.timeline },
      ...(a.episodes ? [] : [{ key: 'active', label: 'Aplicación activa', type: 'checkbox', value: !!a.active }])]);
    if (!v) return;
    if ('voice_mode' in v) {
      if (v.voice_mode === 'some' && !v.voice_fields.length) return toast('Elige al menos un campo para el asistente por voz', 'error');
      v.voice_fields = v.voice_mode === 'all' ? ['*'] : v.voice_mode === 'some' ? v.voice_fields : [];
      delete v.voice_mode;
    }
    if (v.shared_all && !a.shared_all && !(await confirmDlg(`¿Hacer «${a.name}» común a todas las empresas? Se quitará el centro de sus fichas y se juntarán las repetidas por su CIF (esto no se deshace solo).`, { ok: 'Hacer común' }))) return;
    try {
      const r = await api(`/admin/apps/${a.id}`, { method: 'PUT', body: v });
      toast(r.shared ? `Guardado. Común a todas las empresas: ${r.shared.merged} repetidas juntadas${r.shared.review ? `, ${r.shared.review} posibles repetidos por revisar (en la propia app)` : ''}` : 'Guardado', 'ok');
      reload();
    } catch (e) { toastErr(e); }
  }
  function editField(target, f) {
    const label = h('input', { value: f ? f.label : '' });
    const key = h('input', { value: f ? f.key : '', disabled: !!f, placeholder: 'automática' });
    const type = h('select', Object.entries(types).filter(([k]) => !(target.noPassword && ['password', 'link', 'qr'].includes(k))).map(([k, l]) => h('option', { value: k, selected: f ? f.type === k : k === 'text' }, l)));
    const choices = h('textarea', { value: f && f.options.choices ? f.options.choices.join('\n') : '', placeholder: 'Una opción por línea' });
    const choicesField = h('div.field', h('label', 'Opciones'), choices);
    // Ancho visual: proporción de la fila (se adapta a cada pantalla)
    const WID = [['xs', 'Muy estrecho', 1 / 6], ['sm', 'Estrecho', 1 / 4], ['md', 'Medio', 1 / 3], ['lg', 'Ancho', 1 / 2], ['xl', 'Muy ancho', 2 / 3], ['full', 'Fila completa', 1]];
    let widthVal = f ? ({ half: 'md', third: 'sm' }[f.width] || f.width || 'md') : 'md';
    const width = h('div.width-pick', WID.map(([k, l, frac]) => h('button', { type: 'button', class: k === widthVal ? 'on' : '', dataset: { w: k },
      onclick: (e) => { widthVal = k; [...width.children].forEach((b) => b.classList.toggle('on', b.dataset.w === k)); e.preventDefault(); } },
    h('span.bar', h('i', { style: { width: `${frac * 100}%` } })), l)));
    const maxLen = h('input', { type: 'number', min: 1, max: 65000, value: f && f.max_length ? f.max_length : '', placeholder: 'Sin límite' });
    const maxLenField = h('div.field', h('label', 'Máximo de caracteres (opcional)'), maxLen, h('div.help', 'Por ejemplo 4 para un PIN o 9 para un CIF. No deja escribir más.'));
    const help = h('input', { value: f ? f.help || '' : '' });
    const cb = (v) => h('input', { type: 'checkbox', checked: !!v });
    const uniqueAll = cb(f && f.options && f.options.unique_all);
    const required = cb(f && f.required), unique = cb(f && f.unique_value), inList = cb(f ? f.show_in_list : true), active = cb(f ? f.active : true);
    const multiple = cb(f && f.options && f.options.multiple);
    const dueAlert = cb(f && f.options && f.options.due_alert);
    const dueLbl = h('label.check', dueAlert, 'Avisar de vencimiento (en rojo si ya pasó, en naranja si faltan 3 días o menos)');
    const showAge = cb(f && f.options && f.options.show_age);
    const ageLbl = h('label.check', showAge, 'Mostrar la edad (fecha de nacimiento)');
    const defInput = h('input', { value: (f && f.options && f.options.default) || '', placeholder: 'p. ej. {hoy}, {ahora}, {usuario} o un texto' });
    const multipleLbl = h('label.check', multiple, 'Permitir varias imágenes (hasta 20)');
    // lista maestra (marcas, modelos…) y, si depende de otro campo, cuál; tipo de centro
    const appFieldsNow = ((apps.find((x) => x.id === current) || {}).fields || []).filter((x) => ['lookup', 'select', 'center'].includes(x.type) && (!f || x.key !== f.key));
    const listSel = h('select', h('option', { value: '' }, '— Elige la lista —'));
    api('/admin/catalog').then((ls) => ls.forEach((l) => listSel.append(h('option', { value: l.key, selected: f && f.options && f.options.list === l.key }, l.label)))).catch(() => {});
    const depSel = h('select', h('option', { value: '' }, '— No depende de otro campo —'), h('option', { value: '_center', selected: f && f.options && f.options.depends_on === '_center' }, 'El centro del registro (p. ej. las casas)'), appFieldsNow.map((x) => h('option', { value: x.key, selected: f && f.options && f.options.depends_on === x.key }, x.label)));
    const lookupBox = h('div.stack', { style: { gap: '8px' } }, h('div.field', h('label', 'Lista maestra'), listSel, h('div.help', 'Se mantiene en Super admin → Listas maestras.')),
      h('div.field', h('label', 'Depende de'), depSel, h('div.help', 'P. ej. el modelo depende de la marca: solo se ofrecen los modelos de la marca elegida.')));
    const kindSel = h('select', [['', 'Cualquier centro'], ['trabajo', 'Centros de trabajo'], ['coste', 'Centros de coste']].map(([v, l]) => h('option', { value: v, selected: ((f && f.options && f.options.kind) || '') === v }, l)));
    const kindBox = h('div.field', h('label', 'Centros que se pueden elegir'), kindSel);
    // registro de otra aplicación: cuál y qué campos suyos se muestran en el formulario (sin copiarlos)
    const linkApps = apps;
    const nameOf = (x) => { const p = x.parent_app_id && apps.find((y) => y.id === x.parent_app_id); return `${x.icon || ''} ${p ? p.name + ' › ' : ''}${x.name}`; };
    const linkSel = h('select', h('option', { value: '' }, '— Elige la aplicación —'), linkApps.map((x) => h('option', { value: x.key, selected: f && f.options && f.options.app === x.key }, nameOf(x))));
    const showBox = h('div.stack', { style: { gap: '4px', maxHeight: '220px', overflow: 'auto' } });
    const drawShow = () => {
      const t = linkApps.find((x) => x.key === linkSel.value);
      const sel = new Set((f && f.options && f.options.app === linkSel.value && f.options.show) || []);
      clear(showBox, t ? (t.fields || []).filter((x) => x.active !== 0 && !['password', 'signature', 'image', 'file'].includes(x.type))
        .map((x) => h('label.check', h('input', { type: 'checkbox', value: x.key, checked: sel.has(x.key) }), x.label)) : h('div.muted.small', 'Elige primero la aplicación'));
    };
    linkSel.onchange = drawShow; drawShow();
    const curSug = new Set((f && f.options && f.options.suggest_from) || []);
    const sugBox = h('div.stack', { style: { gap: '4px', maxHeight: '160px', overflow: 'auto' } },
      ((apps.find((x) => x.id === current) || {}).fields || []).filter((x) => ['text', 'docid', 'phone', 'email'].includes(x.type))
        .map((x) => h('label.check', h('input', { type: 'checkbox', value: x.key, checked: curSug.has(x.key) }), x.label)));
    const linkBox = h('div.stack', { style: { gap: '8px' } },
      h('div.field', h('label', 'Aplicación de la que se elige el registro'), linkSel, h('div.help', 'P. ej. en Recados, un campo «Vehículo» que apunta a Vehículos. Se guarda solo la referencia: los datos no se duplican.')),
      h('div.field', h('label', 'Datos suyos que se muestran en el formulario'), showBox, h('div.help', 'Se ven en solo lectura y siempre actualizados. Quien no tenga acceso a esa aplicación solo verá el Nº.')),
      h('div.field', h('label', 'Avisar si ya existe al escribir…'), sugBox, h('div.help', 'P. ej. DNI y nombre: al escribirlos se busca en esa aplicación y, si ya está, se ofrece vincularlo y ver su historial.')));
    // documento de identidad: tipos admitidos
    const DOCS = [['dni', 'DNI (8 números y letra)'], ['nie', 'NIE (extranjeros: X/Y/Z, 7 números y letra)'], ['cif', 'CIF / NIF de empresa'], ['pas', 'Pasaporte (de cualquier país)']];
    const curAllowed = (f && f.options && f.options.allowed && f.options.allowed.length) ? f.options.allowed : ['dni', 'nie', 'pas'];
    const docBox = h('div.field', h('label', 'Documentos que se admiten'), h('div.stack', { style: { gap: '4px' } },
      DOCS.map(([k, l]) => h('label.check', h('input', { type: 'checkbox', value: k, checked: curAllowed.includes(k) }), l))),
      h('div.help', 'Se comprueba la letra del DNI y del NIE, el control del CIF y el formato del pasaporte según su país. Se ve con su bandera.'));
    // revisar los datos que ya hay (campos comprobados)
    const reviewBtn = f && f.id && !target.noPassword ? h('button.btn.sm', { type: 'button', onclick: async () => {
      try { reviewBtn.disabled = true; const r = await api(`/admin/fields/${f.id}/review`, { method: 'POST' }); showReview(f.label, r.review); } catch (e) { toastErr(e); } finally { reviewBtn.disabled = false; }
    } }, '🔍 Revisar los datos que ya hay') : null;
    const reviewBox = reviewBtn ? h('div.field', reviewBtn, h('div.help', 'Pone en su formato los correctos y lista los que no son válidos (no borra nada).')) : h('span');
    // Código QR: proteger con código de 6 cifras y qué datos ve el cliente al escanearlo
    const qrProtect = h('input', { type: 'checkbox', checked: !!(f && f.options && f.options.protect) });
    const qrSel = new Set((f && f.options && f.options.public_fields) || []);
    const qrFields = ((apps.find((x) => x.id === current) || {}).fields || []).filter((x) => x.active !== 0 && !['password', 'signature', 'image', 'file', 'qr', 'iban', 'docid'].includes(x.type));
    const qrPub = h('div.stack', { style: { gap: '4px', maxHeight: '200px', overflow: 'auto' } }, qrFields.map((x) => h('label.check', h('input', { type: 'checkbox', value: x.key, checked: qrSel.has(x.key) }), x.label)));
    // datos que puede enviar quien escanea (p. ej. los km del vehículo); los confirma quien puede editar el registro
    const qrInSel = new Set((f && f.options && f.options.inputs) || []);
    const qrInFields = ((apps.find((x) => x.id === current) || {}).fields || []).filter((x) => x.active !== 0 && ['number', 'miles', 'decimal', 'importe', 'text', 'textarea', 'date'].includes(x.type) && !(x.options && x.options.readonly));
    const qrIn = h('div.stack', { style: { gap: '4px', maxHeight: '160px', overflow: 'auto' } }, qrInFields.map((x) => h('label.check', h('input', { type: 'checkbox', value: x.key, checked: qrInSel.has(x.key) }), x.label)));
    const qrBox = h('div.stack', { style: { gap: '8px' } },
      h('div.field', h('label', '📲 Datos que puede enviar quien lo escanea'), qrIn,
        h('div.help', 'Por ejemplo, los kilómetros del vehículo. No se cambian solos: le llega un aviso 🔔 a quien puede editar el registro, que los acepta (o corrige) o los rechaza. Si el registro tiene revisiones con «próxima», además ve cuánto le falta.')),
      h('label.check', qrProtect, h('span', h('strong', '🔒 Proteger con código'), h('span.muted.small', ' — además del QR, el cliente tiene que escribir un código de 6 cifras que va impreso a su lado'))),
      h('div.field', h('label', 'Datos que ve el cliente al escanearlo'), qrPub, h('div.help', 'Sin marcar ninguno: el título, el estado y las fechas. Nunca se enseñan contraseñas, firmas, fotos, documentos, DNI ni cuentas.')),
      h('div.help', 'Cada registro tiene su propio QR (se genera solo al guardarlo) y sale en el parte impreso y en el PDF. Dirección que lleva el QR: «URL pública» de Ajustes (o la de este servidor).'));
    // campo condicional: solo se ve si otro campo (lista, selección múltiple o Sí/No) tiene ciertos valores
    const condSrc = ((apps.find((x) => x.id === current) || {}).fields || []).filter((x) => ['select', 'multiselect', 'checkbox'].includes(x.type) && (!f || x.key !== f.key));
    const curIf = (f && f.options && f.options.show_if) || {};
    const ifSel = h('select', h('option', { value: '' }, '— Siempre visible —'), condSrc.map((x) => h('option', { value: x.key, selected: curIf.field === x.key }, x.label)));
    const ifVals = h('div.stack', { style: { gap: '4px', maxHeight: '180px', overflow: 'auto' } });
    const drawIf = () => {
      const s = condSrc.find((x) => x.key === ifSel.value);
      const sel = new Set(ifSel.value === curIf.field ? curIf.values || [] : []);
      const opts = !s ? [] : s.type === 'checkbox' ? ['Sí'] : (s.options && s.options.choices) || [];
      clear(ifVals, s ? opts.map((v) => h('label.check', h('input', { type: 'checkbox', value: v, checked: sel.has(v) }), v)) : null);
      ifVals.hidden = !s;
    };
    ifSel.onchange = drawIf; drawIf();
    const ifBox = h('div.field', h('label', 'Mostrar solo si…'), ifSel, ifVals,
      h('div.help', 'P. ej. «¿Cuáles?» solo si Alergias es «Sí». Sin marcar ningún valor: si el otro campo no está vacío. Si está oculto, no es obligatorio.'));
    const plateHelp = h('div.help', 'Se comprueba el formato: 1234 BCD, antiguas (M-1234-AB), ciclomotores (C 1234 BCD) o extranjeras: el país se detecta por el formato (Portugal, Francia, Marruecos, Rumanía, Reino Unido, Italia, Alemania…) y se puede cambiar. Se ve con su bandera.');
    const sync = () => {
      docBox.hidden = type.value !== 'docid'; plateHelp.hidden = type.value !== 'plate'; qrBox.hidden = type.value !== 'qr';
      reviewBox.hidden = !(f && f.type === type.value && ['docid', 'plate', 'vin', 'phone', 'iban'].includes(type.value));
      linkBox.hidden = type.value !== 'link';
      lookupBox.hidden = type.value !== 'lookup';
      kindBox.hidden = type.value !== 'center';
      choicesField.hidden = !['select', 'multiselect'].includes(type.value);
      multipleLbl.hidden = type.value !== 'image';
      dueLbl.hidden = type.value !== 'date'; ageLbl.hidden = type.value !== 'date';
      maxLenField.hidden = !['text', 'textarea', 'email', 'phone', 'url', 'password'].includes(type.value);
    };
    type.onchange = sync; sync();
    // lo que se guarda aquí queda «a tu manera»: las actualizaciones del programa no lo vuelven a poner como venía
    const keepMine = h('input', { type: 'checkbox', checked: true });
    const keepMineBox = f ? h('label.check', { title: 'Si lo desmarcas, las próximas actualizaciones del programa pueden ponerlo como en la plantilla' },
      keepMine, 'Mantenerlo así en las actualizaciones (no lo cambian las plantillas)') : null;
    const m = modal({
      title: f ? `Campo · ${f.label}` : `Nuevo campo en ${target.name}`, size: 'sm',
      content: h('div.stack', h('div.field', h('label', 'Etiqueta *'), label), h('div.field', h('label', 'Clave interna'), key),
        h('div.field', h('label', 'Tipo'), type), choicesField, lookupBox, kindBox, linkBox, docBox, plateHelp, qrBox, reviewBox, ifBox, h('div.field', h('label', 'Ancho en el formulario'), width, h('div.help', 'Proporción de la fila en pantallas anchas; en el móvil se ajusta solo.')), maxLenField, h('div.field', h('label', 'Texto de ayuda'), help), h('div.field', h('label', 'Valor por defecto (registros nuevos)'), defInput, h('div.help', '{hoy}: la fecha de hoy · {ahora}: fecha y hora · {usuario}: quien lo crea · o un valor fijo')),
        h('div.stack', { style: { gap: '8px' } }, keepMineBox, h('label.check', required, 'Obligatorio'), h('label.check', unique, 'Valor único (no se permiten duplicados)'), (() => { const l = h('label.check', { style: { marginLeft: '24px' } }, uniqueAll, 'Único en todas las empresas (no solo en la suya)'); const sync = () => { l.hidden = !unique.checked; }; unique.addEventListener('change', sync); sync(); return l; })(), h('label.check', inList, 'Mostrar en el listado por defecto'), multipleLbl, dueLbl, ageLbl, f ? h('label.check', active, 'Activo') : null)),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
        const body = { label: label.value, type: type.value, width: widthVal, max_length: maxLenField.hidden ? '' : maxLen.value, help: help.value, required: required.checked, unique_value: unique.checked, unique_all: unique.checked && uniqueAll.checked, show_in_list: inList.checked, choices: choices.value, ...(type.value === 'image' ? { multiple: multiple.checked } : {}), ...(type.value === 'date' ? { due_alert: dueAlert.checked, show_age: showAge.checked } : {}), default: defInput.value,
          ...(type.value === 'lookup' ? { list: listSel.value, depends_on: depSel.value } : {}), ...(type.value === 'center' ? { kind: kindSel.value } : {}),
          ...(type.value === 'link' ? { link_app: linkSel.value, show: [...showBox.querySelectorAll('input:checked')].map((x) => x.value), suggest_from: [...sugBox.querySelectorAll('input:checked')].map((x) => x.value) } : {}),
          ...(type.value === 'docid' ? { allowed: [...docBox.querySelectorAll('input:checked')].map((x) => x.value) } : {}),
          ...(type.value === 'qr' ? { protect: qrProtect.checked, public_fields: [...qrPub.querySelectorAll('input:checked')].map((x) => x.value), inputs: [...qrIn.querySelectorAll('input:checked')].map((x) => x.value) } : {}),
          show_if: ifSel.value ? { field: ifSel.value, values: [...ifVals.querySelectorAll('input:checked')].map((x) => x.value) } : null, keep_mine: keepMine.checked };
        if (type.value === 'lookup' && !listSel.value) return toast('Elige la lista maestra', 'error');
        if (type.value === 'link' && !linkSel.value) return toast('Elige la aplicación enlazada', 'error');
        if (f) body.active = active.checked; else if (key.value) body.key = key.value;
        try {
          const res = f ? await target.update(f, body) : await target.create(body);
          toast('Campo guardado', 'ok'); m.close(); reload();
          if (res && res.review) showReview(body.label || (f && f.label), res.review);
        } catch (e) { toastErr(e); }
      } }, 'Guardar')],
    });
  }
  draw();
}

// ---------- ajustes ----------
const SECRET_KEYS = ['smtp_pass', 'radius_secret', 'ami_secret', 'ldap_bind_password'];
/**
 * Tras guardar: apunta lo guardado en el objeto de ajustes que comparten todos los apartados, para que al cambiar de
 * apartado y volver se vea lo guardado (antes se volvía a dibujar con lo que había al abrir Ajustes), y avisa al menú.
 */
function keepSaved(s, body) {
  for (const [k, v] of Object.entries(body)) s[k] = SECRET_KEYS.includes(k) ? (v ? '••••••••' : '') : v;
  window.dispatchEvent(new Event('erp-settings-dots'));
}
export async function renderSettings(root, initial = '') {
  const s = await api('/admin/settings');
  const inp = (k, attrs = {}) => h('input', { value: s[k] || '', ...attrs });
  const f = { app_name: inp('app_name'), public_url: inp('public_url', { placeholder: 'https://erp.midominio.com' }), smtp_host: inp('smtp_host', { placeholder: 'smtp.office365.com' }), smtp_port: inp('smtp_port', { placeholder: '587' }),
    smtp_user: inp('smtp_user'), smtp_pass: inp('smtp_pass', { type: 'password', autocomplete: 'new-password' }), smtp_from: inp('smtp_from', { placeholder: 'Gestión <no-reply@dominio.com>' }),
    smtp_secure: h('input', { type: 'checkbox', checked: s.smtp_secure === '1' }),
    totp_required_admins: h('input', { type: 'checkbox', checked: s.totp_required_admins === '1' }),
    notify_email_offline: h('input', { type: 'checkbox', checked: s.notify_email_offline !== '0' }),
    offline_mode: h('input', { type: 'checkbox', checked: s.offline_mode !== '0' }),
    ui_look: h('select', h('option', { value: 'verde', selected: s.ui_look !== 'clasico' }, 'Verde (menú oscuro, fondo crema)'), h('option', { value: 'clasico', selected: s.ui_look === 'clasico' }, 'Clásico (el de antes: blanco y morado)')) };
  const fld = (l, el, help) => h('div.field', h('label', l), el, help ? h('div.help', help) : null);
  // opción con su explicación debajo (en vez de una frase larguísima junto a la casilla)
  const opt = (el, title, help) => h('label.set-opt', el, h('span', h('strong', title), help ? h('span.muted.small', help) : null));
  const save = async (msg = 'Ajustes guardados') => {
    const body = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value]));
    try {
      await api('/admin/settings', { method: 'PUT', body }); keepSaved(s, body); toast(msg, 'ok');
      // el estilo se ve al momento (y los demás, al abrir o recargar el ERP)
      document.documentElement.dataset.look = body.ui_look === 'clasico' ? 'clasico' : 'verde';
      try { localStorage.setItem('look', document.documentElement.dataset.look); } catch { /* sin almacenamiento */ }
    } catch (e) { toastErr(e); }
  };
  const foot = (...btns) => h('div.set-foot', ...btns);
  const card = (title, ...kids) => h('div.card.card-pad.stack', title ? h('h3.set-sub', title) : null, ...kids);

  const platform = () => card(null,
    h('div.two-col', fld('Estilo de la interfaz', f.ui_look, 'Para todos los usuarios. Si el nuevo no te convence, elige «Clásico» y se vuelve al de antes.')),
    h('div.two-col', fld('Nombre de la plataforma', f.app_name, 'Sale en el menú, en los correos y en los PDF.'), fld('URL pública', f.public_url, 'Dirección con la que se abre el ERP desde fuera: se usa en los enlaces que se envían y en los QR.')),
    h('div.set-opts', opt(f.offline_mode, '📡 Permitir trabajar sin conexión', 'Cada dispositivo guarda una copia de lo que se ha abierto (se borra al cerrar sesión) y los cambios hechos sin red se envían al volver; si otro ha cambiado lo mismo entretanto, se pregunta qué hacer. Por http funciona con la pestaña abierta; para abrir o recargar el ERP sin red hace falta HTTPS.')),
    foot(h('button.btn.primary', { onclick: () => save() }, 'Guardar cambios')));
  const mail = () => card(null,
    h('p.muted', 'Cada empresa puede tener su propio correo de envío (Empresas → columna «Correo de envío»). Este se usa para las empresas que no lo tienen y para los avisos que no son de ninguna empresa. Puede quedar vacío si todas tienen el suyo.'),
    h('div.two-col', fld('Servidor', f.smtp_host), fld('Puerto', f.smtp_port), fld('Usuario', f.smtp_user), fld('Contraseña', f.smtp_pass), fld('Remitente', f.smtp_from), h('div.field', h('label', 'Seguridad'), h('label.check', f.smtp_secure, 'SSL/TLS directo (puerto 465)'))),
    h('div.set-opts', opt(f.notify_email_offline, '✉️ Avisar por correo a quien no tiene el ERP abierto', 'De los mensajes de Comunicaciones sin leer (a los 5 minutos, sin el texto) y de los registros que le asignan.')),
    foot(h('button.btn', { onclick: async () => { try { await api('/admin/settings/test-mail', { method: 'POST', body: {} }); toast('Correo de prueba enviado', 'ok'); } catch (e) { toastErr(e); } } }, '✉️ Enviar correo de prueba'),
      h('div.spacer'), h('button.btn.primary', { onclick: () => save() }, 'Guardar cambios')));
  const login = () => [
    card(null, h('h2', 'Verificación en dos pasos'),
      h('div.set-opts', opt(f.totp_required_admins, '🔐 Exigirla a los super administradores', 'Para el resto de usuarios es opcional: la activa cada uno en «Mi cuenta».')),
      foot(h('button.btn.primary', { onclick: () => save() }, 'Guardar cambios'))),
    (() => { const c = radiusCard(s); const t = c.querySelector('h2'); if (t) t.textContent = 'Autenticación RADIUS'; return c; })()];
  const loginLook = () => [loginLookCard(s), loginNoticeCard(s)];
  const haOf = (i) => haCards(() => window.dispatchEvent(new Event('erp-backups')))[i];

  const on = (v) => v ? 'on' : 'off';
  const SECTIONS = [
    { group: 'Plataforma', id: 'general', icon: '🏢', title: 'General', sub: 'Nombre, dirección pública y trabajo sin conexión', build: platform, dot: on(s.offline_mode !== '0') },
    { group: 'Plataforma', id: 'acceso-aspecto', icon: '🖼️', title: 'Pantalla de acceso', sub: 'Logo, nombre y color de la organización, y aviso o texto legal al entrar', build: loginLook },
    { group: 'Plataforma', id: 'correo', icon: '✉️', title: 'Correo por defecto', sub: 'Para las empresas sin correo propio (cada empresa configura el suyo en Empresas)', build: mail, dot: on(!!s.smtp_host) },
    { group: 'Seguridad', id: 'acceso', icon: '🔐', title: 'Inicio de sesión', sub: 'Verificación en dos pasos y autenticación con RADIUS (NPS, FreeRADIUS…)', build: login, dot: on(s.radius_enabled === '1' || s.totp_required_admins === '1') },
    { group: 'Seguridad', id: 'dominio', icon: '🏛️', title: 'Dominio (Active Directory)', sub: 'Entrar con la cuenta de Windows, solo las personas de un grupo', build: () => ldapCard(s, keepSaved), dot: on(s.ldap_enabled === '1') },
    { group: 'Seguridad', id: 'fuera', icon: '🌍', title: 'Acceso desde fuera', sub: 'Redes internas y VPN, países permitidos y dispositivos de confianza', build: () => outsideCard(s, keepSaved), dot: on(s.access_geo === '1' || s.access_device === '1') },
    { group: 'Seguridad', id: 'api', icon: '🔑', title: 'Claves de API', sub: 'Acceso de otros programas sin iniciar sesión', build: apiKeysCard },
    { group: 'Seguridad', id: 'auditoria', icon: '🗂', title: 'Auditoría', sub: 'Cuánto tiempo se guarda el historial de cambios y accesos', build: auditKeepCard },
    { group: 'Integraciones', id: 'centralita', icon: '📞', title: 'Centralita', sub: 'Llamar desde el ERP con Asterisk, FreePBX o Issabel', build: () => amiCard(s), dot: on(s.ami_enabled === '1') },
    { group: 'Datos y servidor', id: 'archivos', icon: '🗄️', title: 'Almacén de archivos', sub: 'Dónde se guardan escaneos, PDF y fotos', build: storageCard },
    { group: 'Datos y servidor', id: 'copias', icon: '💾', title: 'Copias de seguridad', sub: 'Copias automáticas, manuales y restauración', build: () => backupCard(s), dot: on(s.backup_auto !== '0') },
    { group: 'Datos y servidor', id: 'almacen-copias', icon: '📦', title: 'Copias fuera del servidor', sub: 'Guardar cada copia también en un NAS, SFTP, FTP o S3', build: () => haOf(0) },
    { group: 'Datos y servidor', id: 'replica', icon: '🔁', title: 'Alta disponibilidad', sub: 'Réplica de este servidor en otro, lista para tomar el relevo', build: () => haOf(1) },
    { group: 'Datos y servidor', id: 'traslado', icon: '🚚', title: 'Llevar a otro servidor', sub: 'Pasar la aplicación, con o sin datos, a un servidor nuevo', build: migrationCard },
  ];
  let cur = SECTIONS.find((x) => x.id === initial) || SECTIONS[0];
  const pane = h('section.rl-editor.set-pane', { 'aria-live': 'polite' });
  const links = new Map();
  // estado (activado / desactivado) de las secciones que lo tienen; sigue a lo guardado sin recargar Ajustes
  const DOTS = { general: () => s.offline_mode !== '0', correo: () => !!s.smtp_host, acceso: () => s.radius_enabled === '1' || s.totp_required_admins === '1',
    centralita: () => s.ami_enabled === '1', copias: () => s.backup_auto !== '0', dominio: () => s.ldap_enabled === '1', fuera: () => s.access_geo === '1' || s.access_device === '1' };
  const stateChip = (x) => (DOTS[x.id] ? (DOTS[x.id]() ? h('span.set-state.on', 'Activado') : h('span.set-state', 'Desactivado')) : null);
  // ---------- lista de secciones (como la de Roles): buscador, grupos, icono, título, explicación y estado
  const q = h('input.rl-search', { type: 'search', placeholder: 'Buscar ajuste…', 'aria-label': 'Buscar ajuste', oninput: () => paintNav() });
  const navItems = h('div.rl-items');
  const nav = h('nav.rl-list.set-list', { 'aria-label': 'Secciones de ajustes' }, q, navItems);
  function paintNav() {
    const w = q.value.trim().toLowerCase();
    const list = SECTIONS.filter((x) => !w || `${x.group} ${x.title} ${x.sub}`.toLowerCase().includes(w));
    links.clear();
    const out = []; let last = null;
    for (const x of list) {
      if (x.group !== last) { out.push(h('div.ad-group', x.group)); last = x.group; }
      const a = h('a.rl-item.set-item', { href: `#/admin/settings/${x.id}`, class: x.id === cur.id ? 'on' : '', 'aria-current': x.id === cur.id ? 'page' : null, onclick: (e) => { e.preventDefault(); show(x, true); } },
        h('span.rl-av.set-av', { 'aria-hidden': 'true' }, x.icon), h('span.rl-it', h('strong', x.title), h('span', x.sub)),
        DOTS[x.id] ? h('span.set-dot', { class: DOTS[x.id]() ? 'on' : 'off', title: DOTS[x.id]() ? 'Activado' : 'Desactivado' }) : null);
      links.set(x.id, a); out.push(a);
    }
    clear(navItems, out, list.length ? null : h('p.muted.small.ad-empty', 'Ningún ajuste coincide.'));
  }
  // ---------- barra de guardar de cada tarjeta: fija abajo y con «cambios sin guardar»
  function wireSaveBars() {
    for (const c of pane.querySelectorAll('.set-body > .card')) {
      const bars = [...c.querySelectorAll(':scope > .set-foot, :scope > .row:has(> .btn.primary):last-child')];
      if (!bars.length) continue;
      const bar = bars[bars.length - 1];
      bar.classList.add('set-savebar');
      const st = h('span.rl-state', '✓ Guardado'); bar.prepend(st);
      const mark = (e) => { if (bar.contains(e.target) || e.target.type === 'file' || e.target.type === 'search') return; st.className = 'rl-state dirty'; st.textContent = '● Cambios sin guardar'; c.dataset.dirty = '1'; };
      c.addEventListener('input', mark); c.addEventListener('change', mark);
    }
  }
  const clean = () => {
    if (!document.body.contains(pane)) { window.removeEventListener('erp-saved', clean); return; }
    for (const st of pane.querySelectorAll('.set-savebar .rl-state.dirty')) { st.className = 'rl-state'; st.textContent = '✓ Guardado'; delete st.closest('.card').dataset.dirty; }
  };
  window.addEventListener('erp-saved', clean);
  async function show(x, focus = false) {
    if (x.id !== cur.id && pane.querySelector('.card[data-dirty]') && !(await confirmDlg(`Hay cambios sin guardar en «${cur.title}». ¿Descartarlos?`, { ok: 'Descartar', danger: true }))) return;
    cur = x;
    for (const [id, a] of links) { a.classList.toggle('on', id === x.id); if (id === x.id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
    history.replaceState(null, '', `#/admin/settings/${x.id}`);
    const built = x.build();
    clear(pane, h('div.card.rl-card.rl-headcard.set-headcard', h('div.rl-head', h('span.rl-av.big.set-av', { 'aria-hidden': 'true' }, x.icon),
      h('div.rl-head-t', h('h2.ad-title', x.title), h('span.muted', x.sub)), h('div.rl-head-a', h('span.chip', x.group), stateChip(x)))),
    h('div.set-body', { class: Array.isArray(built) && built.length > 1 ? 'multi' : '' }, Array.isArray(built) ? built : [built]));
    wireSaveBars();
    if (focus) { const t = pane.querySelector('h2'); t.setAttribute('tabindex', '-1'); t.focus({ preventScroll: true }); if (innerWidth < 860) pane.scrollIntoView({ block: 'start' }); }
  }
  const dots = () => {
    if (!document.body.contains(nav)) { window.removeEventListener('erp-settings-dots', dots); return; }
    for (const [id, fn] of Object.entries(DOTS)) {
      const d = links.get(id) && links.get(id).querySelector('.set-dot');
      if (d) { const v = fn() ? 'on' : 'off'; d.className = `set-dot ${v}`; d.title = v === 'on' ? 'Activado' : 'Desactivado'; }
    }
    const chip = pane.querySelector('.set-headcard .set-state'); const n = stateChip(cur);
    if (chip && n) chip.replaceWith(n);
  };
  window.addEventListener('erp-settings-dots', dots);
  paintNav();
  clear(root, head('Ajustes', 'Configuración de la plataforma, la seguridad, las integraciones y los datos'), h('div.rl-layout.settings.settings2', nav, pane));
  show(cur);
}

// ---------- pantalla de acceso: logo y aspecto de la organización ----------
function loginLookCard(s) {
  const card = h('div.card.card-pad.stack');
  let ver = '';
  const title = h('input', { value: s.login_title || '', maxLength: 80, placeholder: s.app_name || 'Gestión de Aplicaciones' });
  const sub = h('textarea', { rows: 2, maxLength: 300, placeholder: 'Accede con tu usuario corporativo.' }, s.login_subtitle || '');
  const color = h('input', { type: 'color', value: s.login_color || '#4f46e5', style: { width: '56px', height: '38px', padding: '2px' } });
  const colorTxt = h('input', { value: s.login_color || '', placeholder: '#4f46e5', maxLength: 7, style: { width: '110px' } });
  color.addEventListener('input', () => { colorTxt.value = color.value; paint(); });
  colorTxt.addEventListener('input', () => { if (/^#[0-9a-f]{6}$/i.test(colorTxt.value)) color.value = colorTxt.value; paint(); });
  // vista previa en pequeño del panel de la izquierda
  const pvMark = h('div.login-mark'); const pvTitle = h('div.login-title'); const pvSub = h('p.login-sub');
  const preview = h('div.login-side.login-pv', h('div.login-side-in', pvMark, pvTitle, pvSub));
  function paint() {
    const t = title.value.trim() || s.app_name || 'Gestión de Aplicaciones';
    preview.style.setProperty('--brand', /^#[0-9a-f]{6}$/i.test(colorTxt.value) ? colorTxt.value : '#4f46e5');
    pvTitle.textContent = t; pvSub.textContent = sub.value.trim() || 'Accede con tu usuario corporativo.';
    pvMark.classList.toggle('has-img', !!ver);
    clear(pvMark, ver ? h('img', { src: `/api/login-logo?v=${ver}`, alt: '' }) : t.charAt(0).toUpperCase());
    rmBtn.hidden = !ver;
  }
  [title, sub].forEach((el) => el.addEventListener('input', paint));
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg', hidden: true, onchange: async () => {
    const f = file.files[0]; file.value = '';
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) return toast('La imagen pasa de 2 MB', 'error');
    const fd = new FormData(); fd.append('file', f);
    try { await api('/admin/settings/login-logo', { method: 'POST', form: fd }); await refresh(); toast('Logo guardado: ya sale en la pantalla de acceso', 'ok'); } catch (e) { toastErr(e); }
  } });
  const rmBtn = h('button.btn.ghost', { hidden: true, onclick: async () => {
    if (!(await confirmDlg('¿Quitar el logo de la pantalla de acceso?', { ok: 'Quitar', danger: true }))) return;
    try { await api('/admin/settings/login-logo', { method: 'DELETE' }); await refresh(); toast('Logo quitado', 'ok'); } catch (e) { toastErr(e); }
  } }, 'Quitar logo');
  async function refresh() { try { ver = (await api('/login-options')).logo || ''; } catch { ver = ''; } paint(); }
  const save = async () => {
    const body = { login_title: title.value.trim(), login_subtitle: sub.value.trim(), login_color: colorTxt.value.trim() };
    try { await api('/admin/settings', { method: 'PUT', body }); keepSaved(s, body); toast('Pantalla de acceso guardada', 'ok'); } catch (e) { toastErr(e); }
  };
  card.append(
    h('div.login-look', preview,
      h('div.stack',
        h('div.field', h('label', 'Logo'), h('div.row', { style: { gap: '8px', flexWrap: 'wrap' } }, h('button.btn', { onclick: () => file.click() }, '🖼️ Subir logo…'), rmBtn, file),
          h('div.help', 'PNG con fondo transparente o SVG, mejor horizontal. Máx. 2 MB. También sale arriba en el menú cuando la empresa no tiene logo propio.')),
        h('div.field', h('label', 'Nombre que se muestra'), title, h('div.help', 'Vacío: el nombre de la plataforma (Ajustes → General).')),
        h('div.field', h('label', 'Texto de bienvenida'), sub),
        h('div.field', h('label', 'Color'), h('div.row', { style: { gap: '8px' } }, color, colorTxt), h('div.help', 'Color del panel y del botón «Entrar». Vacío: el morado de siempre.')))),
    h('div.set-foot', h('a.btn.ghost', { href: '/', target: '_blank', rel: 'noopener' }, '↗ Ver la pantalla de acceso'), h('div.spacer'), h('button.btn.primary', { onclick: save }, 'Guardar cambios')));
  refresh();
  return card;
}

// ---------- aviso al iniciar sesión (texto legal, normas de uso…) y texto del aviso de la extensión ----------
function loginNoticeCard(s) {
  const on = h('input', { type: 'checkbox', checked: s.login_notice_on === '1' });
  const title = h('input', { value: s.login_notice_title || '', maxLength: 120, placeholder: 'Aviso legal' });
  const text = h('textarea', { rows: 9, maxLength: 20000, placeholder: 'Escribe aquí el aviso: protección de datos, confidencialidad, normas de uso…' }, s.login_notice_text || '');
  const mode = h('select', h('option', { value: 'once', selected: s.login_notice_mode !== 'every' }, 'Una vez a cada persona (otra si cambia el texto)'),
    h('option', { value: 'every', selected: s.login_notice_mode === 'every' }, 'En cada inicio de sesión'));
  const accept = h('input', { type: 'checkbox', checked: s.login_notice_accept === '1' });
  const ext = h('textarea', { rows: 4, maxLength: 20000, placeholder: 'La extensión solo funciona si estás conectado a una red de la empresa (en la oficina o con la VPN de la empresa).' }, s.ext_notice_text || '');
  const fields = h('div.stack', { style: { gap: '12px' } },
    h('div.field', h('label', 'Título'), title),
    h('div.field', h('label', 'Texto'), text, h('div.help', 'Una línea en blanco separa párrafos. **Así** sale en negrita y las direcciones https://… salen como enlace.')),
    h('div.two-col', h('div.field', h('label', 'Cuándo se muestra'), mode),
      h('div.field', h('label', 'Aceptación'), h('label.check', accept, 'Pedir que lo acepten («He leído y acepto»)'),
        h('div.help', 'Si no lo aceptan, se cierra la sesión. Quién lo acepta y cuándo queda en Auditoría → Accesos.'))));
  const sync = () => { fields.style.opacity = on.checked ? '' : '.55'; };
  on.addEventListener('change', sync); sync();
  const preview = () => { if (!text.value.trim()) return toast('Escribe primero el texto', 'error');
    const m = modal({ title: title.value.trim() || 'Aviso', size: 'notice', content: noticeText(text.value),
      footer: accept.checked ? [h('button.btn', { onclick: () => m.close() }, 'No acepto (salir)'), h('div.spacer'), h('button.btn.primary', { onclick: () => m.close() }, 'He leído y acepto')]
        : [h('div.spacer'), h('button.btn.primary', { onclick: () => m.close() }, 'Entendido')] }); };
  const save = async () => {
    if (on.checked && !text.value.trim()) return toast('Escribe el texto del aviso o desactívalo', 'error');
    const body = { login_notice_on: on.checked ? '1' : '0', login_notice_title: title.value.trim(), login_notice_text: text.value.trim(),
      login_notice_mode: mode.value, login_notice_accept: accept.checked ? '1' : '0', ext_notice_text: ext.value.trim() };
    try { await api('/admin/settings', { method: 'PUT', body }); keepSaved(s, body); toast('Avisos guardados: se verán en el próximo inicio de sesión', 'ok'); } catch (e) { toastErr(e); }
  };
  return h('div.card.card-pad.stack',
    h('h3.set-sub', '📜 Aviso al iniciar sesión'),
    h('div.set-opts', h('label.set-opt', on, h('span', h('strong', 'Mostrar un aviso al entrar'), h('span.muted.small', 'Para el texto legal, la confidencialidad de los datos o las normas de uso. Sale nada más iniciar sesión, antes de usar la aplicación.')))),
    fields,
    h('h3.set-sub', { style: { marginTop: '8px' } }, '📞 Aviso al usar la extensión de la centralita'),
    h('div.field', ext, h('div.help', 'Sale al marcar «Usar mi extensión de la centralita» (lo de la VPN). Vacío: el texto de siempre.')),
    h('div.set-foot', h('button.btn', { onclick: preview }, '👁 Vista previa del aviso'), h('div.spacer'), h('button.btn.primary', { onclick: save }, 'Guardar cambios')));
}

// ---------- auditoría: cuántos meses se guardan en la base de datos (lo anterior se archiva en un .gz) ----------
function auditKeepCard() {
  const card = h('div.card.card-pad.stack', { style: { maxWidth: '760px' } }, h('h2', '🗂 Auditoría: retención'), h('p.muted', 'Cargando…'));
  (async () => {
    let d;
    try { d = await api('/admin/audit-archives'); } catch (e) { clear(card, h('h2', '🗂 Auditoría: retención'), h('p.error', e.message)); return; }
    const months = h('input', { type: 'number', min: 0, max: 240, value: d.keep_months || 0, style: { width: '110px' }, 'aria-label': 'Meses que se guardan' });
    const draw = () => clear(card,
      h('h2', '🗂 Auditoría: retención'),
      h('p.muted.small', 'El historial de cambios y accesos crece sin parar. Si indicas un número de meses, cada noche lo anterior se guarda en un archivo comprimido (aquí abajo, para descargar) y se borra de la base de datos. Con 0 no se borra nunca nada.'),
      h('p.small', `Ahora hay ${Number(d.rows).toLocaleString('es-ES')} registros${d.oldest ? `, el más antiguo del ${fmtDateTime(d.oldest)}` : ''}.`),
      h('div.row', { style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap' } }, h('label', 'Guardar los últimos'), months, h('span', 'meses (0 = siempre; mínimo 3)'), h('div.spacer'),
        h('button.btn', { onclick: async () => {
          try { await api('/admin/settings', { method: 'PUT', body: { audit_keep_months: months.value || '0' } }); d.keep_months = Number(months.value) || 0; toast('Retención guardada', 'ok'); } catch (e) { toastErr(e); }
        } }, 'Guardar'),
        h('button.btn', { onclick: async () => {
          const m = Number(months.value) || 0;
          if (!m) return toast('Indica primero cuántos meses guardar', 'error');
          if (!(await confirmDlg(`¿Archivar ya lo anterior a ${m} meses? Se guarda en un archivo y se borra de la base de datos.`, { ok: 'Archivar' }))) return;
          try { const r = await api('/admin/audit-archives/run', { method: 'POST', body: { months: m } }); toast(r.archived ? `${r.archived} registro(s) archivados` : 'No había nada tan antiguo', 'ok'); d = await api('/admin/audit-archives'); draw(); } catch (e) { toastErr(e); }
        } }, 'Archivar ahora')),
      d.archives.length ? h('details', h('summary', `Archivos (${d.archives.length})`), h('ul.small', d.archives.map((a) => h('li', h('a', { href: `/api/admin/audit-archives/${encodeURIComponent(a.name)}` }, a.name), ` · ${(a.size / 1024).toFixed(0)} KB`)))) : null);
    draw();
  })();
  return card;
}

// ---------- claves de API para integraciones ----------
function apiKeysCard() {
  const card = h('div.card.card-pad.stack', { style: { maxWidth: '760px' } });
  const load = async () => {
    let keys;
    try { keys = await api('/admin/api-keys'); } catch (e) { clear(card, h('p.error', e.message)); return; }
    clear(card,
      h('div.row', h('h2', '🔑 Acceso por API (integraciones)'), h('div.spacer'), h('button.btn.primary', { onclick: () => newKey(load) }, '＋ Nueva clave')),
      h('p.muted.small', 'Para que otro programa lea o escriba registros sin iniciar sesión. La clave actúa como el usuario elegido, con sus mismos permisos: crea para ello un usuario con solo lo necesario. Se envía en la cabecera «Authorization: Bearer …». No sirve para gestionar claves ni la cuenta del usuario.'),
      keys.length ? h('div.table-wrap', h('table.data', h('thead', h('tr', ['Nombre', 'Usuario', 'Último uso', 'Caduca', ''].map((t) => h('th.nosort', t)))),
        h('tbody', keys.map((k) => h('tr', { class: k.active ? '' : 'deleted', style: { cursor: 'default' } },
          h('td', h('strong', k.name), h('div.muted.small', h('code', `erpk_${k.key_id}_…`), k.allow_ips ? ` · solo desde ${k.allow_ips}` : '')),
          h('td', k.user_name || `#${k.user_id}`),
          h('td.small', k.last_used_at ? `${fmtDateTime(k.last_used_at)}${k.last_ip ? ` · ${k.last_ip}` : ''} · ${k.uses} uso(s)` : 'Nunca'),
          h('td.small', k.revoked_at ? `Revocada ${fmtDateTime(k.revoked_at)}` : k.expires_at ? fmtDateTime(k.expires_at) : 'No caduca'),
          h('td', k.active ? h('button.btn.sm.danger', { onclick: async () => {
            if (!(await confirmDlg(`¿Revocar la clave «${k.name}»? La integración que la use dejará de funcionar al momento.`, { ok: 'Revocar', danger: true }))) return;
            try { await api(`/admin/api-keys/${k.id}`, { method: 'DELETE' }); toast('Clave revocada', 'ok'); load(); } catch (e) { toastErr(e); }
          } }, 'Revocar') : null)))))) : h('p.muted.small', 'No hay claves creadas.'));
  };
  load();
  return card;
}
async function newKey(done) {
  let users;
  try { const r = await api('/admin/users'); users = Array.isArray(r) ? r : r.users || []; } catch (e) { return toastErr(e); }
  const name = h('input', { placeholder: 'p. ej. Integración contabilidad', maxLength: 100 });
  const user = h('select', h('option', { value: '' }, '— Elige el usuario —'), users.filter((u) => u.active && !u.deleted_at).map((u) => h('option', { value: u.id }, `${u.name} (${u.email})${u.is_superadmin ? ' · super admin' : ''}`)));
  const days = h('select', [['0', 'No caduca'], ['30', '30 días'], ['90', '90 días'], ['365', '1 año']].map(([v, l]) => h('option', { value: v, selected: v === '365' }, l)));
  const ips = h('input', { placeholder: 'Vacío = desde cualquier IP. Varias, separadas por comas' });
  const m = modal({ title: '🔑 Nueva clave de API', size: 'sm',
    content: h('div.stack', h('div.field', h('label', 'Nombre *'), name), h('div.field', h('label', 'Actúa como el usuario *'), user, h('div.help', 'Tendrá exactamente sus permisos. Evita usar un super administrador.')),
      h('div.two-col', h('div.field', h('label', 'Caduca'), days), h('div.field', h('label', 'Solo desde estas IP'), ips))),
    footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
      try {
        const r = await api('/admin/api-keys', { method: 'POST', body: { name: name.value, user_id: Number(user.value) || 0, expires_days: Number(days.value), allow_ips: ips.value } });
        m.close(); done();
        const base = location.origin;
        const ex = `curl -H "Authorization: Bearer ${r.key}" ${base}/api/apps`;
        const sm = modal({ title: '🔑 Clave creada', size: 'sm',
          content: h('div.stack', h('p', 'Cópiala ahora: ', h('strong', 'no se volverá a mostrar'), '. Guárdala como una contraseña.'), h('pre.secret', r.key),
            h('p.muted.small', 'Ejemplo (lista de aplicaciones):'), h('pre.totp-codes', ex),
            h('p.muted.small', 'Para trabajar en otra empresa del usuario, añade la cabecera «X-Company-Id: <id>».')),
          footer: [h('button.btn', { onclick: () => copy(r.key) }, '📋 Copiar la clave'), h('div.spacer'), h('button.btn.primary', { onclick: () => sm.close() }, 'Hecho')] });
      } catch (e) { toastErr(e); }
    } }, 'Crear')] });
  setTimeout(() => name.focus(), 50);
}

// ---------- autenticación RADIUS (dentro de Ajustes) ----------
/** Centralita telefónica (Asterisk / FreePBX / Issabel) por AMI: llamar desde el ERP con la extensión del usuario. */
function amiCard(s) {
  const inp = (k, attrs = {}) => h('input', { id: 'ami-' + k, value: s[k] || '', ...attrs });
  const f = {
    ami_enabled: h('input', { type: 'checkbox', checked: s.ami_enabled === '1' }),
    ami_host: inp('ami_host', { placeholder: '192.168.0.5' }), ami_port: inp('ami_port', { placeholder: '5038', inputmode: 'numeric' }),
    ami_user: inp('ami_user', { placeholder: 'erp', autocomplete: 'off' }),
    ami_secret: inp('ami_secret', { type: 'password', autocomplete: 'new-password', placeholder: 'Contraseña del usuario AMI' }),
    ami_context: inp('ami_context', { placeholder: 'from-internal' }),
    ami_tech: h('select', { id: 'ami-ami_tech' }, [['PJSIP', 'PJSIP (FreePBX 14+, Asterisk 13+)'], ['SIP', 'SIP (chan_sip, centralitas antiguas)'], ['IAX2', 'IAX2'], ['Local', 'Local (extensión@contexto)']]
      .map(([v, l]) => h('option', { value: v, selected: (s.ami_tech || 'PJSIP') === v }, l))),
    ami_prefix: inp('ami_prefix', { placeholder: 'Ninguno', inputmode: 'numeric' }),
    ami_timeout: inp('ami_timeout', { type: 'number', min: 5, max: 120, placeholder: '30' }),
    ami_intl: h('input', { type: 'checkbox', checked: s.ami_intl === '1' }),
    ami_cid_mode: h('select', { id: 'ami-ami_cid_mode' },
      h('option', { value: 'ext', selected: s.ami_cid_mode !== 'ddi' }, 'El DDI de cada extensión configurado en la centralita (recomendado)'),
      h('option', { value: 'ddi', selected: s.ami_cid_mode === 'ddi' }, 'Forzar un DDI por extensión desde aquí')),
    ami_ddis: h('textarea', { id: 'ami-ami_ddis', rows: 4, value: s.ami_ddis || '', placeholder: '201=942123456\n202=942123457' }),
  };
  const fld = (l, el, help) => h('div.field', h('label', { for: el.id }, l), el, help ? h('div.help', help) : null);
  const tExt = h('input', { id: 'ami-text', inputmode: 'numeric', placeholder: '201', style: { maxWidth: '110px' } });
  const tNum = h('input', { id: 'ami-tnum', type: 'tel', placeholder: '612 345 678' });
  const result = h('div.small', { role: 'status' });
  const test = async (withCall) => {
    clear(result, 'Probando…');
    try {
      const r = await api('/admin/settings/test-ami', { method: 'POST', body: withCall ? { extension: tExt.value.trim(), number: tNum.value.trim() } : {} });
      clear(result, h('span.chip.ok', '✔ Conectado'), ` ${r.ms} ms`, r.call ? h('div', `📞 Sonará la extensión ${tExt.value.trim()} (${r.call.channel}); al descolgar marcará ${r.call.dial}. Identificador de salida: ${r.call.callerid}.`) : null);
    } catch (e) {
      clear(result, h('span.chip.danger', '✕ No funciona'), ' ', e.message,
        h('ul.small', { style: { margin: '6px 0 0', paddingLeft: '18px' } },
          h('li', 'En la centralita, el usuario AMI se da de alta en /etc/asterisk/manager.conf (en FreePBX: Ajustes → Asterisk Manager Users) con permisos «originate» (y «system, call» para probar).'),
          h('li', `En «permit» de ese usuario tiene que estar la IP de este servidor (no la de tu ordenador).`),
          h('li', 'El puerto AMI (5038 por defecto) tiene que estar abierto entre el ERP y la centralita.')));
    }
  };
  return h('div.card.card-pad.stack', { style: { maxWidth: '760px', marginTop: '16px' } },
    h('h2', '📞 Centralita (llamar desde el ERP)'),
    h('p.muted.small', 'Con Asterisk, FreePBX, Issabel o similares, por AMI. Cada usuario indica su extensión al entrar (o abajo en el menú, «📞 Extensión»). Al pulsar un teléfono en el ERP, la centralita hace sonar su extensión y, al descolgar, marca el número.'),
    h('label.check', f.ami_enabled, h('strong', 'Activar llamadas con la centralita')),
    h('div.two-col', fld('IP de la centralita', f.ami_host), fld('Puerto AMI', f.ami_port, 'Normalmente 5038.'),
      fld('Usuario AMI', f.ami_user), fld('Contraseña AMI', f.ami_secret, 'Se guarda cifrada.'),
      fld('Contexto', f.ami_context, 'Contexto de marcación de las extensiones (FreePBX: from-internal).'),
      fld('Tipo de extensión', f.ami_tech),
      fld('Prefijo de línea exterior (opcional)', f.ami_prefix, 'Si para llamar fuera se marca antes un número (p. ej. 0). Normalmente vacío.'),
      fld('Segundos que suena la extensión', f.ami_timeout, 'Si no se descuelga en ese tiempo, no se llama.')),
    h('label.check', f.ami_intl, 'Permitir llamadas internacionales (números con + o 00)'),
    h('h3', 'Número que ve el cliente (identificador de llamada)'),
    fld('Con qué número sale la llamada', f.ami_cid_mode, 'Recomendado: la llamada sale como la extensión y la centralita pone su DDI (el que tiene en «Outbound CID» de la extensión). Si aun así sale el número general, usa «Forzar» y pon aquí el DDI de cada extensión.'),
    (() => { const box = fld('DDI de cada extensión (solo con «Forzar»)', f.ami_ddis, 'Una por línea: extensión=DDI. Las extensiones que no estén salen como en la opción recomendada. La troncal tiene que permitir ese número como identificador.');
      const sync = () => { box.hidden = f.ami_cid_mode.value !== 'ddi'; }; f.ami_cid_mode.addEventListener('change', sync); sync(); return box; })(),
    h('div.row', h('div.spacer'), h('button.btn.primary', { onclick: async () => {
      const body = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value.trim()]));
      try { await api('/admin/settings', { method: 'PUT', body }); keepSaved(s, body); toast('Ajustes de la centralita guardados', 'ok'); } catch (e) { toastErr(e); }
    } }, 'Guardar centralita')),
    h('h3', 'Probar'),
    h('p.muted.small', 'Con los ajustes guardados. «Probar conexión» solo entra en la centralita; con extensión y número, hace una llamada de prueba de verdad.'),
    h('div.row', { style: { alignItems: 'flex-end', flexWrap: 'wrap' } },
      h('button.btn', { onclick: () => test(false) }, '🔌 Probar conexión'),
      fld('Extensión', tExt), fld('Número', tNum),
      h('button.btn', { onclick: () => { if (!tExt.value.trim() || !tNum.value.trim()) return toast('Pon una extensión y un número', 'error'); test(true); } }, '📞 Llamada de prueba')),
    result);
}

function radiusCard(s) {
  const inp = (k, attrs = {}) => h('input', { id: 'rad-' + k, value: s[k] || '', ...attrs });
  const f = {
    radius_enabled: h('input', { type: 'checkbox', checked: s.radius_enabled === '1' }),
    radius_host: inp('radius_host', { placeholder: '192.168.0.10' }), radius_port: inp('radius_port', { placeholder: '1812', inputmode: 'numeric' }),
    radius_host2: inp('radius_host2', { placeholder: 'Opcional' }), radius_port2: inp('radius_port2', { placeholder: '1812', inputmode: 'numeric' }),
    radius_secret: inp('radius_secret', { type: 'password', autocomplete: 'new-password', placeholder: 'Secreto compartido (el mismo que en el servidor)' }),
    radius_nas_id: inp('radius_nas_id', { placeholder: 'erp' }),
    radius_timeout: inp('radius_timeout', { type: 'number', min: 1, max: 30, placeholder: '5' }), radius_retries: inp('radius_retries', { type: 'number', min: 0, max: 5, placeholder: '2' }),
    radius_user_format: h('select', { id: 'rad-radius_user_format' },
      h('option', { value: 'email', selected: !['local', 'domain'].includes(s.radius_user_format) }, 'El email completo (ana@asociacion.org)'),
      h('option', { value: 'local', selected: s.radius_user_format === 'local' }, 'Solo la parte antes de la @ (ana)'),
      h('option', { value: 'domain', selected: s.radius_user_format === 'domain' }, 'DOMINIO\\usuario (Windows / NPS)')),
    radius_domain: inp('radius_domain', { placeholder: 'ASOCIACION' }),
    radius_nas_ip: inp('radius_nas_ip', { placeholder: '192.168.0.201' }),
    radius_calling_station: h('input', { type: 'checkbox', checked: s.radius_calling_station === '1' }),
    radius_fallback: h('input', { type: 'checkbox', checked: s.radius_fallback === '1' }),
  };
  const fld = (l, el, help) => h('div.field', h('label', { for: el.id }, l), el, help ? h('div.help', help) : null);
  const tUser = h('input', { id: 'rad-tu', autocomplete: 'off', placeholder: 'usuario' });
  const tPass = h('input', { id: 'rad-tp', type: 'password', autocomplete: 'new-password' });
  const result = h('div.small', { role: 'status' });
  return h('div.card.card-pad.stack', { style: { maxWidth: '760px', marginTop: '16px' } },
    h('h2', '🔐 Autenticación RADIUS'),
    h('p.muted.small', 'Las contraseñas las valida vuestro servidor RADIUS (FreeRADIUS, NPS de Windows, etc.). Los usuarios, roles y centros se siguen gestionando aquí. El super administrador siempre puede entrar con su contraseña local. En el servidor RADIUS hay que dar de alta este ERP como cliente (NAS) con su IP y el mismo secreto. Se usa PAP con Message-Authenticator.'),
    h('label.check', f.radius_enabled, h('strong', 'Activar autenticación RADIUS')),
    h('div.two-col', fld('Servidor RADIUS', f.radius_host), fld('Puerto', f.radius_port), fld('Servidor secundario', f.radius_host2, 'Se usa si el principal no responde.'), fld('Puerto secundario', f.radius_port2),
      fld('Secreto compartido', f.radius_secret), fld('NAS-Identifier', f.radius_nas_id, 'Nombre con el que se identifica el ERP ante el servidor.'),
      fld('Espera por intento (segundos)', f.radius_timeout), fld('Reintentos', f.radius_retries),
      fld('Usuario que se envía', f.radius_user_format, 'En cada usuario puedes poner un «Usuario RADIUS» distinto.'),
      fld('Dominio (para DOMINIO\\usuario)', f.radius_domain, 'Nombre NetBIOS del dominio, p. ej. ASOCIACION.'),
      fld('NAS-IP-Address (opcional)', f.radius_nas_ip, 'IP del servidor del ERP. Solo si tu servidor RADIUS lo exige.')),
    h('label.check', f.radius_calling_station, 'Enviar la IP del ordenador del usuario (Calling-Station-Id)'),
    h('div.help', { style: { marginTop: '-6px' } }, 'Solo informativo; algunas directivas de NPS rechazan si viene. Por defecto, desactivado.'),
    h('label.check', f.radius_fallback, 'Si el servidor RADIUS no responde, permitir la contraseña local del ERP'),
    h('div.row', h('div.spacer'), h('button.btn.primary', { onclick: async () => {
      const body = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value]));
      try { await api('/admin/settings', { method: 'PUT', body }); keepSaved(s, body); toast('Ajustes de RADIUS guardados', 'ok'); } catch (e) { toastErr(e); }
    } }, 'Guardar RADIUS')),
    h('h3', 'Probar'),
    h('p.muted.small', 'Prueba con un usuario y contraseña reales (usa los ajustes guardados).'),
    h('div.row', { style: { alignItems: 'flex-end' } }, fld('Usuario', tUser), fld('Contraseña', tPass),
      h('button.btn', { onclick: async () => {
        clear(result, 'Probando…');
        try {
          const r = await api('/admin/settings/test-radius', { method: 'POST', body: { username: tUser.value, password: tPass.value } });
          const txt = { accept: '✔ Aceptado (Access-Accept)', reject: '✕ Rechazado por el servidor (Access-Reject)', challenge: '⚠ El servidor pide un segundo paso (Access-Challenge): no está admitido', error: '⚠ Error' }[r.result];
          const hint = r.result === 'reject' ? ['El servidor ha recibido la petición y la ha rechazado. Revisa en este orden:',
            '1. Usuario y contraseña (y que el «Usuario enviado» de arriba sea como lo espera tu servidor: email, usuario o DOMINIO\\usuario).',
            '2. Que la directiva permita PAP. En NPS de Windows: Directivas de red → (tu directiva) → Restricciones → Métodos de autenticación → marcar «Autenticación no cifrada (PAP, SPAP)».',
            '3. Las condiciones de la directiva (grupos de Windows, NAS-Identifier, tipo de puerto…). En NPS, el motivo exacto está en el Visor de eventos → Servicios de acceso a redes (evento 6273, «Código de motivo»).',
            '4. En FreeRADIUS, arranca «freeradius -X» y verás por qué rechaza.']
            : r.result === 'error' ? ['No hay respuesta. Normalmente es por:',
              `1. El servidor RADIUS no tiene dado de alta como cliente la IP de origen ${r.sent && r.sent.source_ip ? r.sent.source_ip : 'del ERP'} (no la de tu ordenador).`,
              '2. El secreto compartido no coincide (el servidor descarta el paquete sin contestar).',
              '3. Un cortafuegos bloquea UDP 1812 entre el ERP y el servidor RADIUS.'] : [];
          const sent = r.sent || {};
          clear(result, h('span.chip', { class: r.result === 'accept' ? 'ok' : r.result === 'reject' ? 'danger' : 'warn' }, txt), ' ', r.server ? `${r.server} · ` : '', `${r.ms} ms`,
            r.message ? h('div', h('strong', 'Mensaje del servidor: '), r.message) : null,
            h('table.data.rad-sent', h('tbody',
              [['Sale desde la IP (servidor del ERP)', sent.source_ip], ['Usuario enviado', sent.username], ['Método', sent.method], ['NAS-Identifier', sent.nas_identifier],
                ['NAS-IP-Address', sent.nas_ip], ['Calling-Station-Id', sent.calling_station], ['Usuario del ERP', sent.erp_user || '(no encontrado: se envía tal cual)']]
                .map(([k, v]) => h('tr', { style: { cursor: 'default' } }, h('th', { scope: 'row' }, k), h('td', v || '—'))))),
            hint.length ? h('div.rad-hint', hint.map((x) => h('div', x))) : null);
        } catch (e) { clear(result, h('span.chip.danger', e.message)); }
        tPass.value = '';
      } }, '🔌 Probar')),
    result);
}

// ---------- copias de seguridad (dentro de Ajustes) ----------
const fmtSize = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function backupCard(s) {
  const auto = h('input', { type: 'checkbox', checked: s.backup_auto !== '0' });
  const keep = h('input', { type: 'number', min: 1, max: 365, value: s.backup_keep || 14, style: { width: '90px' }, 'aria-label': 'Días que se conservan' });
  // almacén donde se guarda también cada copia (los dados de alta en «Almacén de archivos»)
  const storeSel = h('select', { 'aria-label': 'Guardar las copias también en', disabled: true }, h('option', { value: '' }, 'Cargando…'));
  const storeWarn = h('p.small', { style: { color: 'var(--warn)' }, hidden: true }, '⚠ Es el mismo almacén donde están los datos: si se pierde, se pierden las dos cosas. Mejor uno distinto (otro NAS, un S3…).');
  let stores = [];
  const syncStoreWarn = () => { const x = stores.find((st) => String(st.id) === storeSel.value); storeWarn.hidden = !(x && x.active); };
  storeSel.onchange = syncStoreWarn;
  // los valores se leen al abrir la sección (no los de cuando se entró en Ajustes, que pueden haber cambiado)
  (async () => {
    try {
      const [cur, ha, st] = await Promise.all([api('/admin/settings'), api('/admin/ha'), api('/admin/storage')]);
      auto.checked = cur.backup_auto !== '0'; keep.value = cur.backup_keep || 14;
      Object.assign(s, { backup_auto: cur.backup_auto, backup_keep: cur.backup_keep });
      stores = st.stores || [];
      clear(storeSel, h('option', { value: '' }, '— Solo en este servidor —'),
        stores.map((x) => h('option', { value: x.id, selected: x.id === ha.backup_store.store_id }, `${x.name} · ${x.type_label}${x.active ? ' (es el de los datos)' : ''}`)));
      storeSel.disabled = false; syncStoreWarn();
    } catch (e) { clear(storeSel, h('option', { value: '' }, 'No se pudieron cargar los almacenes')); }
  })();
  async function saveAuto() {
    try {
      await api('/admin/settings', { method: 'PUT', body: { backup_auto: auto.checked ? '1' : '0', backup_keep: String(keep.value || 14) } });
      if (!storeSel.disabled) await api('/admin/ha/backup-store', { method: 'PUT', body: { store_id: storeSel.value ? Number(storeSel.value) : null } });
      Object.assign(s, { backup_auto: auto.checked ? '1' : '0', backup_keep: String(keep.value || 14) });
      window.dispatchEvent(new Event('erp-settings-dots'));
      toast(auto.checked ? `Guardado: copia automática cada día${storeSel.value ? `, también en «${storeSel.selectedOptions[0].textContent.split(' · ')[0]}»` : ''}` : 'Guardado: sin copia automática', 'ok');
    } catch (e) { toastErr(e); }
  }
  const listBox = h('div');
  const fileInp = h('input', { type: 'file', accept: '.gz,application/gzip' });

  async function load() {
    try {
      const r = await api('/admin/backups');
      clear(listBox, r.list.length ? h('div.table-wrap', h('table.data',
        h('thead', h('tr', ['Fecha', 'Tipo', 'Tamaño', ''].map((t) => h('th.nosort', t)))),
        h('tbody', r.list.map((b) => h('tr', { style: { cursor: 'default' } },
          h('td', fmtDateTime(b.created_at)),
          h('td', h('span.chip', { class: b.kind === 'manual' ? 'ok' : b.kind === 'antes-restaurar' ? 'warn' : '' }, b.kind_label)),
          h('td.small', fmtSize(b.size)),
          h('td.actions', h('div.btn-group', { style: { flexWrap: 'nowrap' } },
            h('button.btn.sm', { title: 'Descargar', onclick: () => download(`/admin/backups/${encodeURIComponent(b.name)}`, b.name) }, '⬇'),
            h('button.btn.sm.danger', { onclick: () => restore(`/admin/backups/${encodeURIComponent(b.name)}/restore`, null, fmtDateTime(b.created_at)) }, '↩ Restaurar'),
            h('button.btn.sm.ghost', { title: 'Borrar', onclick: async () => {
              if (!(await confirmDlg(`¿Borrar la copia del ${fmtDateTime(b.created_at)}?`, { danger: true }))) return;
              try { await api(`/admin/backups/${encodeURIComponent(b.name)}`, { method: 'DELETE' }); load(); } catch (e) { toastErr(e); }
            } }, '🗑️')))))))) : h('p.muted', 'Todavía no hay copias.'),
      h('p.muted.small', `Se guardan en el servidor, en ${r.dir}.`));
    } catch (e) { toastErr(e); }
  }

  async function restore(url, form, label, force = false) {
    if (form === 'file') return restoreFile(label, force);
    if (!force && !(await confirmDlg(
      `Se sustituirán TODOS los datos actuales por los de la copia (${label}). Antes se guardará automáticamente una copia del estado actual. Todos los usuarios tendrán que volver a iniciar sesión.`,
      { ok: 'Restaurar', danger: true, title: 'Restaurar copia de seguridad' }))) return;
    try {
      const r = await api(url + (force ? (url.includes('?') ? '&' : '?') + 'force=1' : ''), { method: 'POST', form: form || undefined });
      const n = Object.values(r.counts).reduce((a, b) => a + b, 0);
      toast(`Copia restaurada (${n} filas). Vuelve a iniciar sesión.`, 'ok');
      setTimeout(() => location.reload(), 1500);
    } catch (e) {
      if (/otra clave APP_SECRET/.test(e.message)) {
        const again = await confirmDlg(`${e.message} Solo continúa si sabes lo que haces (por ejemplo, si vas a poner después la misma APP_SECRET del servidor de origen).`,
          { ok: 'Restaurar igualmente', danger: true, title: 'Clave de cifrado distinta' });
        if (again) restore(url, form, label, true);
      } else toastErr(e);
    }
  }

  // restaurar un archivo del ordenador: se sube por trozos (puede ocupar más de lo que admite el proxy en una petición)
  let uploaded = null;
  async function restoreFile(label, force) {
    const f = fileInp.files[0];
    if (!force && !(await confirmDlg(
      `Se sustituirán TODOS los datos actuales por los de la copia (${label}). Antes se guardará automáticamente una copia del estado actual. Todos los usuarios tendrán que volver a iniciar sesión.`,
      { ok: 'Restaurar', danger: true, title: 'Restaurar copia de seguridad' }))) return;
    try {
      if (!uploaded || uploaded.file !== f) {
        upState.textContent = 'Subiendo…';
        uploaded = { file: f, id: await uploadChunked(f, (d, t) => { upState.textContent = `Subiendo ${Math.round((d / t) * 100)} %`; }) };
      }
      upState.textContent = 'Restaurando…';
      const r = await api('/admin/backups-upload-file', { method: 'POST', body: { upload: uploaded.id, restore: true, name: label, force } });
      uploaded = null; upState.textContent = '';
      const n = Object.values(r.counts).reduce((a, b) => a + b, 0);
      toast(`Copia restaurada (${n} filas). Vuelve a iniciar sesión.`, 'ok');
      setTimeout(() => location.reload(), 1500);
    } catch (e) {
      upState.textContent = '';
      if (/otra clave APP_SECRET/.test(e.message)) {
        uploaded = null; // el servidor ya la guardó como copia «subida»: se vuelve a subir para restaurar con force
        const again = await confirmDlg(`${e.message} Solo continúa si sabes lo que haces (por ejemplo, si vas a poner después la misma APP_SECRET del servidor de origen).`,
          { ok: 'Restaurar igualmente', danger: true, title: 'Clave de cifrado distinta' });
        if (again) restoreFile(label, true);
      } else toastErr(e);
    }
  }
  const upState = h('span.muted.small');
  const onChanged = () => { if (!document.body.contains(listBox)) { window.removeEventListener('erp-backups', onChanged); return; } load(); };
  window.addEventListener('erp-backups', onChanged);

  load();
  return h('div.card.card-pad.stack', { style: { maxWidth: '760px', marginTop: '16px' } },
    h('h2', '💾 Copias de seguridad'),
    h('p.muted.small', 'Incluyen todas las empresas, usuarios, roles, aplicaciones, registros, papelera, auditoría y ajustes. Las contraseñas van cifradas: para restaurarlas en otro servidor hace falta la misma APP_SECRET.'),
    h('div.row', h('label.check', auto, 'Copia automática diaria'), h('span.muted.small', 'Conservar'), keep, h('span.muted.small', 'días')),
    h('div.field', h('label', 'Guardar las copias también en'), storeSel,
      h('div.help', 'Uno de los almacenes dados de alta en «Almacén de archivos» (NAS, SFTP, FTP, S3). Más opciones en «Copias fuera del servidor».')),
    storeWarn,
    h('div.row', h('button.btn.primary', { onclick: saveAuto }, 'Guardar')),
    h('div.row', h('button.btn.primary', { onclick: async (e) => {
      e.target.disabled = true;
      try { const b = await api('/admin/backups', { method: 'POST' }); toast('Copia creada', 'ok'); await load(); download(`/admin/backups/${encodeURIComponent(b.name)}`, b.name); }
      catch (err) { toastErr(err); } finally { e.target.disabled = false; }
    } }, '💾 Crear copia ahora y descargar')),
    listBox,
    h('h3', 'Restaurar desde un archivo'),
    h('div.row', fileInp, h('button.btn.danger', { onclick: () => {
      if (!fileInp.files[0]) return toast('Selecciona un archivo .json.gz', 'error');
      restore(null, 'file', fileInp.files[0].name);
    } }, '↩ Restaurar archivo'), upState));
}

// ---------- auditoría ----------
// Categorías de la auditoría (las mismas que en el servidor, /admin/audit?cat=…)
const AUDIT_CATS = [['', 'Todo', '🗂'], ['datos', 'Cambios en los datos', '✏️'], ['accesos', 'Accesos', '🔑'], ['sensibles', 'Datos sensibles', '👁'],
  ['envios', 'Envíos y exportaciones', '📤'], ['seguridad', 'Seguridad', '🛡'], ['otros', 'Otros', '•']];
const AUDIT_ENTITY = { auth: 'Acceso', companies: 'Empresas', centers: 'Centros', houses: 'Casas', work_groups: 'Grupos de trabajo', users: 'Usuarios', roles: 'Roles',
  apps: 'Apps y campos', app: 'Apps y campos', fields: 'Campos', settings: 'Ajustes', backup: 'Copias', catalog: 'Listas maestras', reports: 'Informes', security: 'Seguridad', chat: 'Comunicaciones' };

export async function renderAudit(root) {
  const [apps, users, companies, centers] = await Promise.all([api('/admin/apps'), api('/admin/users?trash=1'), api('/admin/companies').catch(() => []), api('/admin/centers').catch(() => [])]);
  const appById = Object.fromEntries(apps.map((a) => [a.id, a]));
  const fieldOf = (appId, k) => ((appById[appId] || {}).fields || []).find((f) => f.key === k);
  const centerName = Object.fromEntries(centers.map((c) => [c.id, [c.code, c.name].filter(Boolean).join(' · ')]));
  const SPECIAL = { _centro: 'Centro', _center: 'Centro', _casa: 'Casa', _company: 'Empresa', _estado: 'Estado', center_id: 'Centro', company_id: 'Empresa' };
  const fieldLabel = (a, k) => (fieldOf(a.app_id, k) || {}).label || SPECIAL[k] || (/^[a-z0-9_]+$/.test(k) ? (k.charAt(0).toUpperCase() + k.slice(1)).replace(/_/g, ' ') : k);
  // valor legible: fechas, sí/no, archivos, firmas, imágenes, centros…; los vacíos como «—»
  const fmtVal = (a, k, v) => {
    if (v === null || v === undefined || v === '') return null;
    const f = fieldOf(a.app_id, k);
    if (typeof v === 'boolean' || (f && f.type === 'checkbox')) return v === true || v === 1 || v === '1' ? 'Sí' : 'No';
    if (Array.isArray(v)) {
      if (v.some((x) => x && typeof x === 'object')) { const names = v.map((x) => x && x.name).filter(Boolean); return `📎 ${v.length} archivo${v.length === 1 ? '' : 's'}${names.length ? `: ${names.join(', ')}` : ''}`; }
      return v.join(', ');
    }
    if (typeof v === 'object') return v.img ? '✍ Firma' : v.token ? '▦ Código QR' : v.count != null ? `📎 ${v.count} documento(s)` : JSON.stringify(v);
    const t = String(v);
    if (/^data:image\//.test(t)) return '🖼 Imagen';
    if (/^data:/.test(t)) return '📎 Archivo';
    if (k === '_centro' || k === 'center_id' || (f && f.type === 'center')) return centerName[Number(t)] || t;
    if (f && ['decimal', 'number', 'miles', 'importe'].includes(f.type) && t !== '' && !isNaN(Number(t))) return Number(t).toLocaleString('es-ES', { maximumFractionDigits: 4 });
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return fmtDate(t);
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(t)) return fmtDateTime(t);
    return t;
  };
  const toLocal = (ts) => new Date(String(ts).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(ts)) || String(ts).includes('T') ? '' : 'Z'));
  const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const dayLabel = (d) => {
    const today = new Date(); const y = new Date(); y.setDate(y.getDate() - 1);
    const long = d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    return dayKey(d) === dayKey(today) ? `Hoy · ${long}` : dayKey(d) === dayKey(y) ? `Ayer · ${long}` : long.charAt(0).toUpperCase() + long.slice(1);
  };
  const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join('');

  const q = { page: 1, size: 50 };
  const qs = () => new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '' && v !== undefined && v !== null));
  const reload = () => { q.page = 1; load(); };
  const sel = (k, opts, ph, label) => h('div.field', h('label', label), h('select', { 'data-k': k, onchange: (e) => { q[k] = e.target.value; reload(); } }, h('option', { value: '' }, ph), opts));
  const search = h('input', { type: 'search', placeholder: 'Nº, matrícula, DNI, correo, usuario, texto del cambio…', 'aria-label': 'Buscar en la auditoría',
    oninput: debounce((e) => { q.q = e.target.value.trim(); reload(); }, 300) });
  const from = h('input', { type: 'date', 'aria-label': 'Desde', onchange: (e) => { q.from = e.target.value; preset(null); reload(); } });
  const to = h('input', { type: 'date', 'aria-label': 'Hasta', onchange: (e) => { q.to = e.target.value; preset(null); reload(); } });
  const iso = (d) => dayKey(d);
  const PRESETS = [['Hoy', 0], ['7 días', 6], ['30 días', 29], ['Todo', null]];
  const presetBtns = PRESETS.map(([l, n]) => h('button.btn.sm.ghost', { type: 'button', onclick: () => {
    if (n === null) { q.from = ''; q.to = ''; } else { const d = new Date(); d.setDate(d.getDate() - n); q.from = iso(d); q.to = iso(new Date()); }
    from.value = q.from; to.value = q.to; preset(l); reload();
  } }, l));
  const preset = (l) => presetBtns.forEach((b) => b.classList.toggle('on', b.textContent === l));
  preset('Todo');
  const catBar = h('div.rl-items.aud-cats2', { role: 'tablist', 'aria-label': 'Tipo de evento' });
  const list = h('div.aud-list2');
  const pager = h('div.rl-savebar.aud-pager2');
  const headCard = h('div.card.rl-card.rl-headcard.aud-headcard');
  const clearBtn = h('button.btn.sm.ghost', { type: 'button', onclick: () => renderAudit(root) }, '✕ Limpiar filtros');
  search.className = 'rl-search';
  const exportBtn = h('button.btn', { onclick: () => download('/admin/audit/export?' + qs() + '&format=xlsx', 'auditoria.xlsx'), title: 'Descarga lo que se ve con los filtros actuales' }, '⬇ Exportar a Excel');

  // como en Roles: a la izquierda, buscar y filtrar (tipo de evento, periodo, quién y dónde); a la derecha, los eventos
  clear(root, head('Auditoría', 'Quién hizo qué y cuándo: cambios en los datos, accesos, consultas de datos sensibles y envíos', exportBtn),
    h('div.rl-layout.aud-layout',
      h('aside.rl-list.aud-side', search,
        h('div.ad-group', 'Tipo de evento'), catBar,
        h('div.ad-group', 'Periodo'), h('div.aud-presets2', presetBtns), h('div.aud-range2', from, h('span.muted', '–'), to),
        h('div.ad-group', 'Quién y dónde'),
        h('div.aud-grid2',
          sel('user_id', users.map((u) => h('option', { value: u.id }, u.name + (u.deleted_at ? ' (eliminado)' : ''))), 'Todos', 'Usuario'),
          companies.length > 1 ? sel('company_id', companies.map((c) => h('option', { value: c.id }, c.name)), 'Todas', 'Empresa') : null,
          sel('app_id', apps.filter((a) => !a.parent_app_id).map((a) => h('option', { value: a.id }, a.name)), 'Todas', 'Aplicación'),
          sel('action', Object.entries(ACTION_LABELS).sort((x, y) => x[1][0].localeCompare(y[1][0])).map(([k, [l]]) => h('option', { value: k }, l)), 'Todas', 'Acción')),
        clearBtn),
      h('section.rl-editor.aud-main', { 'aria-live': 'polite' }, headCard, list, pager)));

  function drawCats(st) {
    clear(catBar, AUDIT_CATS.filter(([k]) => k !== 'otros' || st.otros).map(([k, l, ico]) => {
      const on = (q.cat || '') === k; const n = Number(k ? st[k] : st.total) || 0;
      return h('button.rl-item', { type: 'button', role: 'tab', 'aria-selected': String(on), class: on ? 'on' : '', onclick: () => { q.cat = k; reload(); } },
        h('span.rl-av.aud-cat-av', { 'aria-hidden': 'true' }, ico), h('span.rl-it', h('strong', l), h('span', `${n.toLocaleString('es-ES')} evento${n === 1 ? '' : 's'}`)));
    }));
    const [, l, ico] = AUDIT_CATS.find(([k]) => k === (q.cat || '')) || AUDIT_CATS[0];
    const n = Number(q.cat ? st[q.cat] : st.total) || 0;
    const who = q.user_id ? (users.find((u) => String(u.id) === String(q.user_id)) || {}).name : null;
    const per = q.from || q.to ? `${q.from ? fmtDate(q.from) : 'el principio'} – ${q.to ? fmtDate(q.to) : 'hoy'}` : 'Todo el historial';
    clear(headCard, h('div.rl-head', h('span.rl-av.big.aud-cat-av', { 'aria-hidden': 'true' }, ico),
      h('div.rl-head-t', h('h2.ad-title', l), h('span.muted', `${n.toLocaleString('es-ES')} evento${n === 1 ? '' : 's'} · ${per}`)),
      h('div.rl-head-a', who ? h('span.chip', `👤 ${who}`) : null, q.q ? h('span.chip', `🔍 «${q.q}»`) : null)));
  }
  function changesTable(a) {
    const vals = a.changes.map((ch) => { const k = String(ch.field ?? ''); return [k, fmtVal(a, k, ch.from), fmtVal(a, k, ch.to)]; });
    // en un alta solo hay valores nuevos, y en un borrado solo antiguos: una sola columna
    const onlyTo = vals.every(([, f0]) => f0 === null), onlyFrom = !onlyTo && vals.every(([, , t0]) => t0 === null);
    const cell = (v, cls) => h('td', { class: cls }, v === null ? h('span.muted', '—') : h('div.aud-val', { title: v.length > 120 ? v : null }, v));
    const rows = vals.map(([k, f0, t0]) => h('tr', h('th', { scope: 'row' }, fieldLabel(a, k)),
      onlyTo ? cell(t0, 'aud-new') : onlyFrom ? cell(f0, 'aud-old') : [cell(f0, 'aud-from'), cell(t0, 'aud-to')]));
    return h('div.aud-diff', { class: onlyTo || onlyFrom ? 'one' : '' }, h('table', h('thead', h('tr', h('th', 'Campo'),
      onlyTo ? h('th', 'Valor') : onlyFrom ? h('th', 'Valor que tenía') : [h('th', 'Antes'), h('th', 'Después')])), h('tbody', rows)));
  }
  function eventRow(a) {
    const [l, c] = ACTION_LABELS[a.action] || [a.action, ''];
    const d = toLocal(a.ts);
    const app = appById[a.app_id];
    const summary = String(a.summary || '').replace(/\s*\(#\d+\)\s*$/, '');
    const ctx = a.entity === 'auth' ? [a.company_name].filter(Boolean) : [a.company_name, app ? app.name : AUDIT_ENTITY[a.entity] || a.entity].filter(Boolean);
    const recLink = a.entity === 'record' && a.rec_number && app ? h('a.aud-rec', { href: `#/app/${app.key}/${a.entity_id}`, title: 'Abrir el registro' }, `Nº ${a.rec_number}${a.rec_title ? ` · ${String(a.rec_title).slice(0, 60)}` : ''}`) : null;
    const n = a.changes.length;
    const detail = h('div.aud-detail', { hidden: true });
    const toggle = n ? h('button.btn.sm.ghost.aud-toggle', { type: 'button', 'aria-expanded': 'false', onclick: () => {
      const open = detail.hidden; detail.hidden = !open; toggle.setAttribute('aria-expanded', String(open));
      toggle.lastChild.textContent = open ? ' ▴' : ' ▾';
      if (open && !detail.firstChild) detail.append(changesTable(a));
    } }, `${n} cambio${n === 1 ? '' : 's'}`, h('span', ' ▾')) : null;
    return h('div.aud-ev', { class: c ? `t-${c}` : '' },
      h('div.aud-time', { title: d.toLocaleString('es-ES') }, d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })),
      h('div.aud-who', h('span.aud-av', { 'aria-hidden': 'true' }, initials(a.user_name)), h('div', h('div.aud-name', a.user_name || 'Sistema'), a.ip ? h('div.muted.small', a.ip) : null)),
      h('div.aud-what',
        h('div.aud-line', h('span.chip', { class: c }, l), h('span.aud-sum', summary || '—')),
        h('div.aud-ctx.muted.small', ctx.join(' · '), recLink ? [ctx.length ? ' · ' : '', recLink] : null, a.entity !== 'record' && a.entity !== 'auth' && a.entity_id ? ` · #${a.entity_id}` : '')),
      h('div.aud-act', toggle), detail);
  }
  let seq = 0;
  async function load() {
    const my = ++seq;
    list.classList.add('loading');
    try {
      const [r, st] = await Promise.all([api('/admin/audit?' + qs()), api('/admin/audit/stats?' + qs())]);
      if (my !== seq) return;
      drawCats(st);
      const groups = [];
      for (const a of r.rows) { const d = toLocal(a.ts); const k = dayKey(d); if (!groups.length || groups[groups.length - 1].k !== k) groups.push({ k, d, rows: [] }); groups[groups.length - 1].rows.push(a); }
      clear(list, r.rows.length ? groups.map((g) => h('section.card.aud-day.aud-daycard', h('h3.aud-day-h', dayLabel(g.d), h('span.muted.small', ` · ${g.rows.length} evento${g.rows.length === 1 ? '' : 's'}${r.total > q.size ? ' en esta página' : ''}`)), g.rows.map(eventRow)))
        : h('div.card.empty', h('div.big', '🗂'), h('p', 'No hay eventos con estos filtros.')));
      const pages = Math.max(1, Math.ceil(r.total / q.size));
      const first = r.total ? (q.page - 1) * q.size + 1 : 0, last = Math.min(q.page * q.size, r.total);
      clear(pager, h('span.muted.small', r.total ? `Mostrando ${first.toLocaleString('es-ES')}–${last.toLocaleString('es-ES')} de ${Number(r.total).toLocaleString('es-ES')} eventos` : ''), h('div.spacer'),
        h('label.small.muted', 'Por página ', h('select', { onchange: (e) => { q.size = Number(e.target.value); reload(); } }, [25, 50, 100, 200].map((n) => h('option', { value: n, selected: n === q.size }, n)))),
        h('button.btn.sm', { disabled: q.page <= 1, 'aria-label': 'Página anterior', onclick: () => { q.page--; load(); headCard.scrollIntoView({ block: 'start' }); } }, '‹'),
        h('span.small', `${q.page} / ${pages}`),
        h('button.btn.sm', { disabled: q.page >= pages, 'aria-label': 'Página siguiente', onclick: () => { q.page++; load(); headCard.scrollIntoView({ block: 'start' }); } }, '›'));
    } catch (e) { toastErr(e); } finally { if (my === seq) list.classList.remove('loading'); }
  }
  load();
}

// ---------- diseñador visual de formularios ----------
const DZ_WIDTHS = [['xs', 'Muy estrecho', 2], ['sm', 'Estrecho', 3], ['md', 'Medio', 4], ['lg', 'Ancho', 6], ['xl', 'Muy ancho', 8], ['full', 'Fila completa', 12]];
const DZ_TALL = ['textarea', 'multiselect', 'image'];
const DZ_TYPE_HINT = { text: 'Texto', textarea: 'Texto largo…', number: '123', decimal: '1,50', date: 'dd/mm/aaaa', datetime: 'dd/mm/aaaa hh:mm', email: 'nombre@dominio.com',
  phone: '600 000 000', url: 'https://', select: 'Elegir… ▾', multiselect: 'Elegir varios… ▾', checkbox: '☐ Sí', password: '••••••••  👁 🎲', user: 'Usuario… ▾',
  color: '■', iban: 'ES00 0000 0000 0000 0000 0000', ip: '192.168.1.10', signature: '✍ Firma en pantalla', image: '🖼 📷 Imágenes / fotos' };

export async function renderFormDesigner(root, appId) {
  const [apps, types] = await Promise.all([api('/admin/apps'), api('/admin/field-types')]);
  const app = apps.find((a) => a.id === Number(appId));
  if (!app) return clear(root, h('div.empty', 'Aplicación no encontrada'));
  const fields = app.fields.filter((f) => f.active);
  const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
  const widths = Object.fromEntries(fields.map((f) => [f.key, ({ half: 'md', third: 'sm' }[f.width] || f.width || 'md')]));
  const heights = Object.fromEntries(fields.map((f) => [f.key, DZ_TALL.includes(f.type) ? (f.height || 1) : 1]));
  let layout = {};
  try { layout = app.form_layout ? JSON.parse(app.form_layout) : {}; } catch { layout = {}; }
  // grupos iniciales: el primero sin título; los campos no colocados van al final
  const groups = [{ title: null, keys: [] }]; const seen = new Set();
  const btns = {}; // 'btn:id' → configuración del botón de acción
  for (const it of Array.isArray(layout.items) ? layout.items : []) {
    if (it && typeof it === 'object' && it.button) { btns['btn:' + it.button.id] = { ...it.button }; groups[groups.length - 1].keys.push('btn:' + it.button.id); }
    else if (it && typeof it === 'object' && 'section' in it) groups.push({ title: it.section, keys: [] });
    else if (byKey[it] && !seen.has(it)) { groups[groups.length - 1].keys.push(it); seen.add(it); }
  }
  groups[groups.length - 1].keys.push(...fields.map((f) => f.key).filter((k) => !seen.has(k)));

  let dirty = false;
  const setDirty = () => { dirty = true; saveBtn.disabled = false; status.textContent = 'Cambios sin guardar'; };
  const onLeave = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', onLeave);
  const offHash = () => { window.removeEventListener('beforeunload', onLeave); window.removeEventListener('hashchange', offHash); };
  window.addEventListener('hashchange', offHash);

  // ----- tarjeta de campo -----
  // Tiradores: borde derecho = ancho; borde inferior = alto (filas); esquina = ancho y alto a la vez.
  // El alto solo se ofrece en texto largo y selección múltiple (en un campo de una línea solo dejaría un hueco).
  function fieldCard(k) {
    if (k.startsWith('btn:')) return buttonCard(k);
    const f = byKey[k];
    const tall = DZ_TALL.includes(f.type);
    const card = h('div.field.dz-field', { dataset: { key: k } });
    const sizeLbl = h('span.dz-size');
    const hLbl = h('span.dz-size');
    const apply = () => {
      card.className = `field dz-field w-${widths[k]}${tall && heights[k] > 1 ? ' tall' : ''}`;
      card.style.gridRow = tall && heights[k] > 1 ? `span ${heights[k]}` : '';
      sizeLbl.textContent = DZ_WIDTHS.find((w) => w[0] === widths[k])[1];
      hLbl.textContent = `${heights[k]} fila${heights[k] > 1 ? 's' : ''}`;
    };
    const stepW = (d) => { const i = DZ_WIDTHS.findIndex((w) => w[0] === widths[k]); const n = Math.min(Math.max(i + d, 0), DZ_WIDTHS.length - 1); if (n !== i) { widths[k] = DZ_WIDTHS[n][0]; apply(); setDirty(); } };
    const stepH = (d) => { const n = Math.min(Math.max(heights[k] + d, 1), 8); if (n !== heights[k]) { heights[k] = n; apply(); setDirty(); } };

    const startResize = (mode) => (e) => {
      if (canvas.classList.contains('mobile') && mode !== 'y') return toast('Cambia los anchos en la vista de ordenador: en el móvil se ajustan solos.');
      e.preventDefault(); e.stopPropagation();
      const handle = e.currentTarget;
      handle.setPointerCapture(e.pointerId);
      const gridEl = card.parentElement;
      const grid = gridEl.getBoundingClientRect();
      const cs = getComputedStyle(gridEl);
      const gapX = parseFloat(cs.columnGap) || 0, gapY = parseFloat(cs.rowGap) || 0;
      const col = (grid.width - gapX * 11) / 12;
      const rect = card.getBoundingClientRect();
      const rowUnit = (rect.height + gapY) / heights[k] - gapY; // alto de una fila según el tamaño actual
      card.classList.add('resizing');
      const move = (ev) => {
        let changed = false;
        if (mode !== 'y') {
          const span = Math.min(Math.max(Math.round((ev.clientX - rect.left + gapX) / (col + gapX)), 1), 12);
          const best = DZ_WIDTHS.reduce((x, y) => (Math.abs(y[2] - span) < Math.abs(x[2] - span) ? y : x));
          if (best[0] !== widths[k]) { widths[k] = best[0]; changed = true; }
        }
        if (mode !== 'x') {
          const rows = Math.min(Math.max(Math.round((ev.clientY - rect.top + gapY) / (rowUnit + gapY)), 1), 8);
          if (rows !== heights[k]) { heights[k] = rows; changed = true; }
        }
        if (changed) { apply(); setDirty(); }
      };
      const up = () => { card.classList.remove('resizing'); handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); };
      handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up);
    };
    const hx = h('div.dz-rs', { title: 'Arrastra para cambiar el ancho' }); hx.addEventListener('pointerdown', startResize('x'));
    const hy = tall ? h('div.dz-rs-y', { title: 'Arrastra para cambiar el alto' }) : null; if (hy) hy.addEventListener('pointerdown', startResize('y'));
    const hxy = tall ? h('div.dz-rs-xy', { title: 'Arrastra para cambiar ancho y alto' }) : null; if (hxy) hxy.addEventListener('pointerdown', startResize('xy'));
    card.append(
      h('label', h('span.dz-grip', '⋮⋮'), f.label, f.required ? h('span.req', '*') : null),
      h('div.dz-fake', { class: tall ? 'tall' : '' }, DZ_TYPE_HINT[f.type] || types[f.type] || f.type),
      h('div.dz-tools',
        h('button', { type: 'button', title: 'Más estrecho', onclick: () => stepW(-1) }, '−'), sizeLbl, h('button', { type: 'button', title: 'Más ancho', onclick: () => stepW(1) }, '+'),
        tall ? [h('span.dz-sep', '↕'), h('button', { type: 'button', title: 'Más bajo', onclick: () => stepH(-1) }, '−'), hLbl, h('button', { type: 'button', title: 'Más alto', onclick: () => stepH(1) }, '+')] : null),
      ...[hx, hy, hxy].filter(Boolean)); // (append del DOM: sin nulos, que se pintarían como «null»)
    apply();
    return card;
  }

  // ----- botones de acción -----
  const ACTIONS = {
    set_fields: 'Rellenar campos (y guardar)', open_url: 'Abrir enlace (mapa, llamar, WhatsApp, web…)', email: 'Enviar por correo', print: 'Imprimir parte', duplicate: 'Duplicar registro',
    convert: 'Pasar a otra aplicación (p. ej. dar ingreso: crea o actualiza la ficha)',
  };
  const COLORS = { primary: 'Principal', ok: 'Verde', warn: 'Naranja', danger: 'Rojo', neutral: 'Gris' };
  const describe = (b) => {
    if (b.action === 'set_fields') return `Rellena ${(b.sets || []).map((x) => (byKey[x.field] || {}).label + ' = ' + (x.value || 'vacío')).join(', ')}${b.save ? ' y guarda' : ''}`;
    if (b.action === 'open_url') return `Abre ${b.url}`;
    if (b.action === 'email') return `Envía correo a ${[b.to_field ? `{${b.to_field}}` : '', b.to_fixed].filter(Boolean).join(', ')}`;
    if (b.action === 'convert') { const t = apps.find((a) => a.key === b.target); const c = apps.find((a) => a.key === b.child); return `Crea o actualiza en ${t ? t.name : b.target}${c ? ` y añade en ${c.name}` : ''}`; }
    return ACTIONS[b.action];
  };
  function buttonCard(k) {
    const b = btns[k];
    const card = h('div.field.dz-field.dz-btn', { dataset: { key: k } });
    const sizeLbl = h('span.dz-size');
    const draw = () => {
      card.className = `field dz-field dz-btn w-${b.width || 'sm'}`;
      sizeLbl.textContent = DZ_WIDTHS.find((w) => w[0] === (b.width || 'sm'))[1];
      clear(card,
        h('label', h('span.dz-grip', '⋮⋮'), 'Botón', b.condition ? h('span.chip', { style: { marginLeft: '6px', fontSize: '.68rem' } }, 'con condición') : null),
        h('div.btn.act', { class: 'act-' + b.color }, b.icon ? h('span', b.icon) : null, b.label),
        h('div.dz-btn-desc', describe(b)),
        h('div.dz-tools',
          h('button', { type: 'button', title: 'Más estrecho', onclick: () => step(-1) }, '−'), sizeLbl, h('button', { type: 'button', title: 'Más ancho', onclick: () => step(1) }, '+'),
          h('button', { type: 'button', title: 'Configurar', style: { width: 'auto', padding: '0 6px' }, onclick: async () => { if (await editButton(b)) { draw(); setDirty(); } } }, '⚙'),
          h('button', { type: 'button', title: 'Quitar botón', onclick: () => { card.remove(); delete btns[k]; setDirty(); } }, '✕')));
    };
    const step = (d) => { const i = DZ_WIDTHS.findIndex((w) => w[0] === (b.width || 'sm')); const n = Math.min(Math.max(i + d, 0), DZ_WIDTHS.length - 1); if (n !== i) { b.width = DZ_WIDTHS[n][0]; draw(); setDirty(); } };
    card.addEventListener('dblclick', async () => { if (await editButton(b)) { draw(); setDirty(); } });
    draw();
    return card;
  }

  /** Ventana de configuración de un botón. Modifica `b` y devuelve true si se acepta. */
  function editButton(b) {
    return new Promise((resolve) => {
      let accepted = false;
      const fieldOpts = (filter = () => true, empty = '— Elegir campo —') => [h('option', { value: '' }, empty), ...fields.filter(filter).map((f) => h('option', { value: f.key }, f.label))];
      const label = h('input', { value: b.label, maxlength: 40 });
      const icon = h('input', { value: b.icon || '', maxlength: 8, placeholder: '✔ 📍 📞 ✉️ 🖨' });
      const color = h('select', Object.entries(COLORS).map(([k, l]) => h('option', { value: k, selected: b.color === k }, l)));
      const action = h('select', Object.entries(ACTIONS).map(([k, l]) => h('option', { value: k, selected: b.action === k }, l)));
      const confirmTxt = h('input', { value: b.confirm || '', placeholder: 'Opcional: p. ej. ¿Marcar el trabajo {numero} como hecho?' });
      // rellenar campos
      const setsBox = h('div.stack', { style: { gap: '6px' } });
      const addSet = (st = {}) => {
        const fsel = h('select', fieldOpts((f) => !['password', 'signature', 'image'].includes(f.type)));
        fsel.value = st.field || '';
        const val = h('input', { value: st.value || '', placeholder: 'Valor, {hoy}, {ahora}, {usuario} o {vacio}' });
        const row = h('div.row', { style: { flexWrap: 'nowrap' } }, fsel, val, h('button.btn.icon.ghost', { type: 'button', onclick: () => row.remove() }, '✕'));
        row.get = () => ({ field: fsel.value, value: val.value });
        setsBox.append(row);
      };
      (b.sets && b.sets.length ? b.sets : [{}]).forEach(addSet);
      const save = h('input', { type: 'checkbox', checked: b.save !== false });
      // enlace
      const url = h('input', { value: b.url || '', placeholder: 'https://www.google.com/maps/search/?api=1&query={direccion}' });
      const presets = h('div.row', { style: { gap: '4px' } }, h('span.small.muted', 'Plantillas:'),
        [['📍 Mapa', 'https://www.google.com/maps/search/?api=1&query={campo}'], ['📞 Llamar', 'tel:{campo}'], ['💬 WhatsApp', 'https://wa.me/34{campo}'], ['✉️ Email', 'mailto:{campo}']]
          .map(([l, u]) => h('button.btn.sm', { type: 'button', onclick: () => { url.value = u; url.focus(); } }, l)));
      // correo
      const toField = h('select', fieldOpts((f) => f.type === 'email', '— Ninguno —')); toField.value = b.to_field || '';
      const toFixed = h('input', { value: b.to_fixed || '', placeholder: 'jefe@empresa.com, oficina@empresa.com' });
      const subject = h('input', { value: b.subject || '{app} Nº {numero}' });
      const attachPdf = h('input', { type: 'checkbox', checked: b.attach_pdf !== false });
      // PDF de una plantilla de la app (p. ej. el certificado de donación) y casilla al guardar
      const tplSel = h('select', h('option', { value: '' }, '— Ninguna —'));
      api(`/admin/apps/${app.id}/templates`).then((list) => { (list || []).forEach((t) => tplSel.append(h('option', { value: t.id, selected: Number(b.template_id) === t.id }, `📄 ${t.name}`))); }).catch(() => {});
      const onSave = h('input', { type: 'checkbox', checked: !!b.on_save });
      const body = h('textarea', { rows: 4, value: b.body !== undefined ? b.body : 'Buenos días:\n\nLe enviamos los datos de su solicitud.', placeholder: 'Buenos días:\n\nLe enviamos los datos de su solicitud.' });
      // constructor del correo: estilo, campos que se envían (en orden), despedida, copia, PDF fijos y revisión antes de enviar
      const style = h('select', h('option', { value: 'pro', selected: b.style !== 'plain' }, 'Profesional (con el logo y los datos en una tabla)'), h('option', { value: 'plain', selected: b.style === 'plain' }, 'Texto sencillo'));
      const outro = h('textarea', { rows: 3, value: b.outro !== undefined ? b.outro : 'Quedamos a su disposición para cualquier consulta.\n\nUn cordial saludo.' });
      const ccFixed = h('input', { value: b.cc_fixed || '', placeholder: 'Opcional: oficina@empresa.com' });
      const usable = fields.filter((f) => !['password', 'signature', 'image', 'file'].includes(f.type));
      const chosen = Array.isArray(b.fields) ? b.fields : (b.body ? [] : usable.map((f) => f.key));
      const order = [...chosen.filter((k) => usable.some((f) => f.key === k)), ...usable.map((f) => f.key).filter((k) => !chosen.includes(k))];
      const fieldList = h('div.sort-list.mail-fields', order.map((k) => h('div.sort-item', { dataset: { k } }, h('span.grip', '⋮⋮'),
        h('label.check.grow', h('input', { type: 'checkbox', checked: chosen.includes(k) }), usable.find((f) => f.key === k).label))));
      sortable(fieldList, { handle: '.grip' });
      const skipEmpty = h('input', { type: 'checkbox', checked: b.skip_empty !== false });
      const review = h('input', { type: 'checkbox', checked: b.review !== false });
      const signName = h('input', { type: 'checkbox', checked: !!b.sign_name });
      // PDF fijos de la aplicación (se suben aquí una vez y se marcan en cada botón)
      let appFiles = []; const fileSel = new Set((b.files || []).map((x) => Number(x.id || x)));
      const filesBox = h('div.stack', { style: { gap: '4px' } });
      const drawFiles = () => clear(filesBox, appFiles.length ? appFiles.map((x) => h('div.row', { style: { gap: '6px', flexWrap: 'nowrap' } },
        h('label.check.grow', h('input', { type: 'checkbox', checked: fileSel.has(x.id), onchange: (e) => { e.target.checked ? fileSel.add(x.id) : fileSel.delete(x.id); } }), `📕 ${x.name}`, h('span.muted.small', ` · ${Math.max(1, Math.round(x.size / 1024))} KB`)),
        h('button.btn.sm.ghost', { type: 'button', title: 'Quitar este PDF de la aplicación', onclick: async () => {
          if (!(await confirmDlg(`¿Quitar «${x.name}» de los PDF de ${app.name}?`, { danger: true }))) return;
          await api(`/admin/app-files/${x.id}`, { method: 'DELETE' }).catch(toastErr); fileSel.delete(x.id); loadFiles();
        } }, '🗑'))) : h('p.muted.small', 'Todavía no hay PDF. Sube, por ejemplo, las condiciones del servicio o el folleto.'));
      const loadFiles = async () => { appFiles = await api(`/admin/apps/${app.id}/files`).catch(() => []); drawFiles(); };
      const up = h('input', { type: 'file', accept: 'application/pdf,.pdf', hidden: true, onchange: async () => {
        for (const file of [...up.files]) {
          if (file.size > 10 * 1024 * 1024) { toast(`«${file.name}» supera 10 MB`, 'error'); continue; }
          const data = await new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(file); });
          try { const r = await api(`/admin/apps/${app.id}/files`, { method: 'POST', body: { name: file.name, data } }); fileSel.add(r.id); } catch (e) { toastErr(e); }
        }
        up.value = ''; loadFiles();
      } });
      loadFiles();
      // pasar a otra aplicación
      const tops = apps.filter((a) => !a.parent_app_id && a.id !== app.id);
      const cvTarget = h('select', h('option', { value: '' }, '— Elige la aplicación —'), tops.map((a) => h('option', { value: a.key, selected: b.target === a.key }, `${a.icon || ''} ${a.name}`)));
      const cvChild = h('select');
      const fillChild = () => { const t = tops.find((a) => a.key === cvTarget.value); clear(cvChild, h('option', { value: '' }, '— Ninguno —'), t ? apps.filter((a) => a.parent_app_id === t.id).map((a) => h('option', { value: a.key, selected: b.child === a.key }, a.name)) : null); };
      cvTarget.onchange = fillChild; fillChild();
      const cvMatch = h('select', fieldOpts((f) => ['docid', 'text', 'phone', 'email'].includes(f.type), '— No buscar —')); cvMatch.value = (b.match || [])[0] || '';
      const cvLink = h('select', fieldOpts((f) => f.type === 'link', '— Ninguno —')); cvLink.value = b.link_field || '';
      const cvCenter = h('select', fieldOpts((f) => f.type === 'center', '— El centro del propio registro —')); cvCenter.value = b.center_field || '';
      const cvSetF = h('select', fieldOpts((f) => ['select', 'text', 'checkbox', 'date'].includes(f.type), '— Nada —')); cvSetF.value = (b.sets && b.sets[0] && b.sets[0].field) || '';
      const cvSetV = h('input', { value: (b.sets && b.sets[0] && b.sets[0].value) || '', placeholder: 'p. ej. Ingresado' });
      // condición
      const cField = h('select', fieldOpts(() => true, '— Mostrar siempre —')); cField.value = b.condition ? b.condition.field : '';
      const cOp = h('select', [['eq', 'es igual a'], ['ne', 'es distinto de'], ['empty', 'está vacío'], ['filled', 'tiene valor']].map(([k, l]) => h('option', { value: k, selected: b.condition && b.condition.op === k }, l)));
      const cVal = h('input', { value: b.condition ? b.condition.value : '', placeholder: 'valor' });
      const vars = h('p.help', 'En textos y enlaces puedes usar {clave_del_campo} y también {numero}, {app}, {usuario}. Claves: ',
        fields.filter((f) => !['password', 'signature', 'image'].includes(f.type)).map((f) => f.key).join(', '));
      const blocks = {
        set_fields: h('div.stack', h('label.small.muted', 'Campos que rellena'), setsBox, h('div', h('button.btn.sm', { type: 'button', onclick: () => addSet() }, '＋ Otro campo')), h('label.check', save, 'Guardar el registro después')),
        open_url: h('div.stack', h('div.field', h('label', 'Enlace'), url), presets),
        email: h('div.stack.mail-builder',
          h('div.two-col', h('div.field', h('label', 'Enviar al email del campo'), toField), h('div.field', h('label', 'y/o a estas direcciones'), toFixed)),
          h('div.field', h('label', 'Con copia (CC)'), ccFixed),
          h('div.field', h('label', 'Asunto'), subject),
          h('div.field', h('label', 'Aspecto del correo'), style),
          h('div.field', h('label', 'Saludo y presentación'), body),
          h('div.field', h('label', 'Datos que se envían (marca y ordena arrastrando ⋮⋮)'),
            h('div.row', { style: { gap: '6px', marginBottom: '4px' } },
              h('button.btn.sm', { type: 'button', onclick: () => fieldList.querySelectorAll('input').forEach((i) => { i.checked = true; }) }, 'Todos'),
              h('button.btn.sm', { type: 'button', onclick: () => fieldList.querySelectorAll('input').forEach((i) => { i.checked = false; }) }, 'Ninguno')),
            fieldList, h('label.check', skipEmpty, 'No incluir los datos que estén vacíos')),
          h('div.field', h('label', 'Despedida'), outro),
          h('label.check', signName, 'Firmar también con el nombre de quien lo envía (si no, firma el centro)'),
          h('div.field', h('label', 'PDF adjuntos'),
            h('label.check', attachPdf, 'El parte del registro en PDF (igual que el impreso)'),
            h('div.field', { style: { margin: '6px 0 0' } }, h('label', 'El PDF de esta plantilla (se diseña en «Plantillas PDF»)'), tplSel),
            h('div.muted.small', { style: { margin: '6px 0 2px' } }, `PDF fijos de ${app.name}:`), filesBox,
            h('div', h('button.btn.sm', { type: 'button', onclick: () => up.click() }, '📎 Subir PDF'), up)),
          h('label.check', review, 'Revisar antes de enviar (permite cambiar destinatarios, asunto y texto, ver el correo y añadir otro PDF)'),
          h('label.check', onSave, 'Mostrar también una casilla junto a «Guardar» para enviarlo al guardar (p. ej. «Enviar certificado de donación»)'),
          h('p.help', 'Necesita el correo saliente (SMTP) configurado en Ajustes. Las respuestas llegan al correo de quien lo envía.')),
        print: h('p.muted', 'Imprime el parte del registro (debe estar guardado).'),
        duplicate: h('p.muted', 'Abre un registro nuevo con los mismos datos (sin fotos, firmas ni contraseñas).'),
        convert: h('div.stack',
          h('div.two-col', h('div.field', h('label', 'Aplicación de destino'), cvTarget), h('div.field', h('label', 'Añadir además en su subapartado'), cvChild)),
          h('div.two-col', h('div.field', h('label', 'Si ya existe, encontrarlo por'), cvMatch), h('div.field', h('label', 'Guardar el enlace en el campo'), cvLink)),
          h('div.two-col', h('div.field', h('label', 'Centro del destino'), cvCenter), h('div.field', h('label', 'Después, poner en este registro'), h('div.row', { style: { flexWrap: 'nowrap' } }, cvSetF, cvSetV))),
          h('p.help', 'Se copian los datos que tienen la misma clave en las dos aplicaciones (los rellenos actualizan los del destino si ya existía). Se usan los permisos de quien lo pulsa. El registro debe estar guardado.')),
      };
      const actionBox = h('div');
      const sync = () => { clear(actionBox, blocks[action.value]); cOpSync(); };
      const cOpSync = () => { cVal.hidden = ['empty', 'filled'].includes(cOp.value) || !cField.value; cOp.hidden = !cField.value; };
      action.onchange = sync; cOp.onchange = cOpSync; cField.onchange = cOpSync; sync();
      const m = modal({
        title: '⚙ Botón de acción', size: '',
        content: h('div.stack',
          h('div', { style: { display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: '12px' } },
            h('div.field', h('label', 'Texto del botón'), label), h('div.field', h('label', 'Icono'), icon), h('div.field', h('label', 'Color'), color)),
          h('div.field', h('label', 'Qué hace'), action), actionBox,
          h('div.field', h('label', 'Mostrar solo si…'), h('div.row', { style: { flexWrap: 'nowrap' } }, cField, cOp, cVal)),
          h('div.field', h('label', 'Pedir confirmación'), confirmTxt), vars),
        footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: () => {
          if (!label.value.trim()) return toast('Escribe el texto del botón', 'error');
          const sets = [...setsBox.children].map((r) => r.get()).filter((x) => x.field);
          if (action.value === 'set_fields' && !sets.length) return toast('Elige al menos un campo a rellenar', 'error');
          if (action.value === 'open_url' && !/^(https?:\/\/|tel:|mailto:|sms:)/i.test(url.value.trim())) return toast('El enlace debe empezar por https://, tel:, mailto: o sms:', 'error');
          if (action.value === 'email' && !toField.value && !toFixed.value.trim()) return toast('Indica a quién se envía', 'error');
          if (action.value === 'convert' && !cvTarget.value) return toast('Elige la aplicación de destino', 'error');
          if (action.value === 'convert') Object.assign(b, { target: cvTarget.value, child: cvChild.value, match: cvMatch.value ? [cvMatch.value] : [], link_field: cvLink.value, center_field: cvCenter.value });
          Object.assign(b, { label: label.value.trim(), icon: icon.value.trim(), color: color.value, action: action.value, confirm: confirmTxt.value.trim(),
            sets: action.value === 'convert' ? (cvSetF.value ? [{ field: cvSetF.value, value: cvSetV.value }] : []) : sets, save: save.checked, url: url.value.trim(), to_field: toField.value, to_fixed: toFixed.value.trim(), subject: subject.value, body: body.value, attach_pdf: attachPdf.checked, template_id: Number(tplSel.value) || 0, on_save: onSave.checked,
            cc_fixed: ccFixed.value.trim(), style: style.value, outro: outro.value, skip_empty: skipEmpty.checked, review: review.checked, sign_name: signName.checked,
            fields: action.value === 'email' ? [...fieldList.children].filter((el) => el.querySelector('input').checked).map((el) => el.dataset.k) : b.fields,
            files: action.value === 'email' ? [...fileSel].filter((id) => appFiles.some((x) => x.id === id)).map((id) => ({ id, name: appFiles.find((x) => x.id === id).name })) : b.files,
            condition: cField.value ? { field: cField.value, op: cOp.value, value: cVal.value } : undefined });
          accepted = true; m.close();
        } }, 'Aceptar')],
        onClose: () => resolve(accepted),
      });
    });
  }

  // ----- secciones -----
  const mkGrid = (keys) => {
    const g = h('div.form-grid.dz-grid', keys.map(fieldCard));
    sortable(g, { group: 'dz-fields', draggable: '.dz-field', filter: '.dz-rs, .dz-rs-y, .dz-rs-xy, .dz-tools button', preventOnFilter: false, emptyInsertThreshold: 40, onEnd: setDirty, onAdd: setDirty });
    return g;
  };
  function sectionEl(title, keys) {
    const input = h('input.dz-title', { value: title, placeholder: 'Título de la sección', oninput: setDirty });
    const sec = h('div.dz-section',
      h('div.dz-sec-head', h('span.dz-sec-grip', { title: 'Arrastra para mover la sección' }, '⋮⋮'), input,
        h('button.btn.sm.ghost', { title: 'Quitar sección (sus campos pasan a la anterior)', onclick: () => {
          const prevGrid = sec.previousElementSibling ? sec.previousElementSibling.querySelector('.dz-grid') : topGrid;
          [...sec.querySelector('.dz-grid').children].forEach((c) => prevGrid.append(c));
          sec.remove(); setDirty();
        } }, '✕ Quitar')),
      mkGrid(keys));
    return sec;
  }
  const topGrid = mkGrid(groups[0].keys);
  const sectionsBox = h('div.dz-sections', groups.slice(1).map((g) => sectionEl(g.title, g.keys)));
  sortable(sectionsBox, { handle: '.dz-sec-grip', draggable: '.dz-section', onEnd: setDirty });

  const canvas = h('div.dz-canvas',
    h('div.dz-top-hint', 'Campos al principio (sin sección)'), topGrid, sectionsBox);

  // ----- barra de herramientas -----
  const tabsCb = h('input', { type: 'checkbox', checked: !!layout.tabs, onchange: setDirty });
  // tamaño de letra de etiquetas y campos (px); null = el de por defecto
  const sizes = { label: layout.label_size || null, input: layout.input_size || null };
  const DEF = { label: 11, input: 14 }, LIM = { label: [10, 22], input: [11, 24] };
  const applySizes = () => {
    canvas.style.setProperty('--lbl-fs', (sizes.label || DEF.label) + 'px');
    canvas.style.setProperty('--inp-fs', (sizes.input || DEF.input) + 'px');
    lblVal.textContent = sizes.label || DEF.label; inpVal.textContent = sizes.input || DEF.input;
  };
  const lblVal = h('strong.fs-val'), inpVal = h('strong.fs-val');
  const fsCtl = (which, val, label) => h('div.fs-ctl', { title: `Tamaño de letra de ${label.toLowerCase()}` }, h('span.small.muted', label),
    h('button.btn.sm', { onclick: () => { sizes[which] = Math.max(LIM[which][0], (sizes[which] || DEF[which]) - 1); applySizes(); setDirty(); } }, 'A−'), val,
    h('button.btn.sm', { onclick: () => { sizes[which] = Math.min(LIM[which][1], (sizes[which] || DEF[which]) + 1); applySizes(); setDirty(); } }, 'A+'));
  const viewSeg = h('div.seg',
    h('button.on', { onclick: (e) => setView(e, false) }, '🖥 Ordenador'),
    h('button', { onclick: (e) => setView(e, true) }, '📱 Móvil'));
  function setView(e, mobile) {
    [...viewSeg.children].forEach((b) => b.classList.toggle('on', b === e.currentTarget));
    canvas.classList.toggle('mobile', mobile);
  }
  const status = h('span.muted.small', 'Sin cambios');
  const saveBtn = h('button.btn.primary', { disabled: true, onclick: save }, '💾 Guardar diseño');

  async function save() {
    const item = (c) => (c.dataset.key.startsWith('btn:') ? { button: btns[c.dataset.key] } : c.dataset.key);
    const items = [...topGrid.children].map(item);
    for (const sec of sectionsBox.children) {
      items.push({ section: sec.querySelector('.dz-title').value.trim() || 'Sección' });
      items.push(...[...sec.querySelector('.dz-grid').children].map(item));
    }
    try {
      await api(`/admin/apps/${app.id}/design`, { method: 'PUT', body: { items, widths, heights, tabs: tabsCb.checked, label_size: sizes.label, input_size: sizes.input } });
      dirty = false; saveBtn.disabled = true; status.textContent = 'Guardado ✔';
      toast('Diseño guardado: ya se aplica al formulario de ' + app.name, 'ok');
    } catch (e) { toastErr(e); }
  }

  clear(root,
    head(`🎨 Diseño del formulario · ${app.name}`, 'Arrastra los campos para colocarlos; tira del borde derecho (ancho), del inferior (alto) o de la esquina (ambos) para cambiar su tamaño, y agrupa con secciones.',
      h('a.btn', { href: '#/admin/apps' }, '← Volver'), saveBtn),
    h('div.toolbar',
      h('button.btn', { onclick: async () => {
        const b = { id: Math.random().toString(36).slice(2, 10), label: 'Nuevo botón', icon: '', color: 'primary', width: 'sm', action: 'print' };
        if (!(await editButton(b))) return;
        btns['btn:' + b.id] = b;
        const card = buttonCard('btn:' + b.id); topGrid.append(card); setDirty();
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } }, '＋ Añadir botón'),
      h('button.btn', { onclick: () => { const s = sectionEl('Nueva sección', []); sectionsBox.append(s); s.querySelector('.dz-title').select(); setDirty(); s.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }, '＋ Añadir sección'),
      h('label.check', tabsCb, 'Mostrar las secciones como pestañas'),
      fsCtl('label', lblVal, 'Etiquetas'), fsCtl('input', inpVal, 'Campos'),
      h('button.btn.sm.ghost', { title: 'Volver al tamaño de letra por defecto', onclick: () => { sizes.label = null; sizes.input = null; applySizes(); setDirty(); } }, '↺'),
      h('div.spacer'), status, viewSeg),
    h('div.dz-stage', h('div.card.dz-paper', h('div.dz-paper-head', h('span', app.icon), h('strong', `Nuevo · ${app.name}`)), canvas)));
  applySizes();
}

// ---------- listas maestras (marcas y modelos de vehículo…) ----------
export async function renderCatalog(root) {
  // como en Roles: pestañas por lista; dentro, a la izquierda los elementos (marcas, provincias…) y a la derecha el elegido
  const lists = await api('/admin/catalog');
  const TABS = [['vehiculos', '🚐 Marcas y modelos'], ['aceites', '🛢 Aceites'], ['municipio', '🏙 Municipios'], ['medicamento', '💊 Medicamentos']]
    .filter(([k]) => k === 'vehiculos' || (k === 'aceites' ? lists.some((l) => l.key === 'aceite_marca') : lists.some((l) => l.key === k)));
  let tab = 'vehiculos';
  try { tab = sessionStorage.getItem('catalogTab') || 'vehiculos'; } catch { /* sin almacenamiento */ }
  if (!TABS.some(([k]) => k === tab)) tab = 'vehiculos';
  const body = h('div');
  const bar = h('div.tabs.rl-tabs', { role: 'tablist' });
  const draw = () => {
    clear(bar, TABS.map(([k, l]) => h('button.tab', { type: 'button', role: 'tab', class: k === tab ? 'active' : '', 'aria-selected': String(k === tab),
      onclick: () => { tab = k; try { sessionStorage.setItem('catalogTab', k); } catch { /* nada */ } draw(); } }, l)));
    clear(body);
    if (tab === 'vehiculos') renderPairCatalog(body, lists.filter((l) => ['vehiculo_marca', 'vehiculo_modelo'].includes(l.key)), {
      update: 'Descarga de internet las marcas y modelos que falten y el logo de cada marca que no lo tenga (tarda un minuto)', title: 'Marcas y modelos de vehículo', ico: '🚐' });
    else if (tab === 'aceites') renderPairCatalog(body, lists.filter((l) => ['aceite_marca', 'aceite'].includes(l.key)), {
      update: 'Añade los aceites de la lista incluida en la aplicación que falten (se amplía con cada actualización)', title: 'Aceites de motor', ico: '🛢',
      info: 'Marcas de aceite y sus aceites con la viscosidad (Edge 5W-30): se eligen en los campos «Lista maestra» (p. ej. en Revisiones). El logo de cada marca se sube con 🖼.' });
    else renderSimpleCatalog(body, lists.find((l) => l.key === tab));
  };
  clear(root, head('Listas maestras', 'Lo que se puede elegir en los formularios. Renombrar o unificar un valor lo cambia también en los registros.'), bar, body);
  draw();
}

// ---------- piezas comunes de las listas maestras (filas como en Roles)
const catRow = (av, title, meta, chips, actions, cls = '') => h('div.sec-row', { class: cls }, av, h('div.sec-t', h('strong', title), meta ? h('span', meta) : null, chips && chips.length ? h('div.sec-chips', chips) : null), h('div.sec-a', actions));
const catInitials = (s) => String(s || '').split(/[\s·›()/,-]+/).filter((w) => /^\p{L}/u.test(w)).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '·';
const catAv = (txt, logo, ico) => h('span.rl-av.cat-av', { 'aria-hidden': 'true' }, logo || ico || catInitials(txt));
const headCard = (ico, title, sub, chips, actions) => h('div.card.rl-card.rl-headcard.cat-head', h('div.rl-head', h('span.rl-av.big.cat-av', { 'aria-hidden': 'true' }, ico),
  h('div.rl-head-t', h('h2.ad-title', title), sub ? h('span.muted', sub) : null), h('div.rl-head-a', chips, actions)));

/** Listas sencillas o largas: casas (por centro), municipios (por provincia) y medicamentos (vademécum). */
async function renderSimpleCatalog(root, list) {
  const L = list.key;
  const ICO = { casa: '🏠', municipio: '🏙', medicamento: '💊' }[L] || '📚';
  const info = {
    casa: 'Casas de acogida de cada centro: son las que se pueden elegir en las fichas y pre-ingresos de ese centro. Una casa que se cierra se desactiva (los registros la conservan).',
    municipio: 'Municipios de España por provincia (INE). Se eligen al escribir en los campos de ciudad o municipio.',
    medicamento: 'Vademécum: medicamentos comercializados en España (AEMPS · CIMA). Se eligen al escribir en los tratamientos, para que no se escriban mal.',
  }[L] || '';
  let parents = [], parent = '', pfilter = '';
  const q = h('input', { type: 'search', placeholder: `Buscar ${list.singular}…`, 'aria-label': `Buscar ${list.singular}` });
  const box = h('div'); const status = h('div.muted.small', { role: 'status', 'aria-live': 'polite' });
  const head0 = h('div');
  const tools = [];
  if (L === 'medicamento') {
    const cimaBtn = h('button.btn.sm', { title: 'Descarga del CIMA de la AEMPS los medicamentos comercializados que falten (tarda un par de minutos)' }, '⬇ Actualizar desde la AEMPS');
    const poll = async () => {
      try {
        const j = await api('/admin/catalog/medicamento/cima');
        cimaBtn.disabled = j.running;
        status.textContent = j.running ? `Descargando del CIMA… página ${j.page} de ${j.pages || '?'} · ${j.added} nuevos` : j.error ? j.error : j.done_at ? `Última actualización: ${fmtDateTime(j.done_at)} · ${j.added} nuevos` : '';
        if (j.running) setTimeout(poll, 2500); else if (j.done_at) load();
      } catch { /* nada */ }
    };
    cimaBtn.onclick = async () => { try { await api('/admin/catalog/medicamento/cima', { method: 'POST' }); poll(); } catch (e) { toastErr(e); } };
    tools.push(cimaBtn); poll();
  }
  const pItems = h('div.rl-items');
  const pSearch = h('input.rl-search', { type: 'search', placeholder: list.parent_kind === 'center' ? 'Buscar centro…' : 'Buscar provincia…', 'aria-label': 'Buscar', oninput: () => { pfilter = pSearch.value.toLowerCase(); drawParents(); } });
  const editor = h('section.rl-editor', head0, h('div.card.rl-card', h('div.cat-tools', h('div.search', q), h('button.btn.primary.sm', { onclick: add }, `＋ Añadir ${list.singular}`)), status, box));
  clear(root, list.parent_kind ? h('div.rl-layout', h('aside.rl-list.cat-side', pSearch, pItems), editor) : editor);
  if (list.parent_kind === 'center') {
    const cs = await api('/admin/centers');
    const cos = await api('/admin/companies').catch(() => []);
    const coName = Object.fromEntries((Array.isArray(cos) ? cos : cos.rows || []).map((c) => [c.id, c.name]));
    parents = cs.filter((x) => !x.deleted_at).map((c) => ({ value: String(c.id), label: `${c.code ? c.code + ' · ' : ''}${c.name}`, sub: coName[c.company_id] || '' }));
  } else if (list.parent_kind === 'provincia') {
    const ps = await api('/admin/catalog-provincias');
    parents = ps.map((p) => ({ value: p.name, label: p.name, sub: p.ccaa }));
  }
  try { const last = sessionStorage.getItem('catalogParent:' + L); if (last && parents.some((o) => o.value === last)) parent = last; } catch { /* nada */ }
  const pLabel = (v) => (parents.find((o) => o.value === String(v)) || {}).label || v;
  function drawParents() {
    const pick = (v) => () => { parent = v; try { sessionStorage.setItem('catalogParent:' + L, v); } catch { /* nada */ } drawParents(); load(); if (window.innerWidth < 900) editor.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    clear(pItems, h('button.rl-item', { type: 'button', class: !parent ? 'on' : '', onclick: pick('') }, h('span.rl-av.cat-av', { 'aria-hidden': 'true' }, '🔍'),
      h('span.rl-it', h('strong', 'Buscar en todas'), h('span', 'Escribe para buscar'))),
    parents.filter((o) => !pfilter || `${o.label} ${o.sub}`.toLowerCase().includes(pfilter)).map((o) => h('button.rl-item', { type: 'button', class: o.value === parent ? 'on' : '', 'aria-current': o.value === parent ? 'true' : null, onclick: pick(o.value) },
      catAv(o.label), h('span.rl-it', h('strong', o.label), o.sub ? h('span', o.sub) : null))));
  }
  if (list.parent_kind) drawParents();
  q.oninput = debounce(load, 250);
  async function load() {
    clear(head0, headCard(parent ? catInitials(pLabel(parent)) : ICO, parent ? pLabel(parent) : list.label, info, null, tools));
    if (list.parent_kind && !parent && !q.value.trim()) { clear(box, h('div.ap-empty', list.parent_kind === 'center' ? 'Elige un centro a la izquierda para ver sus casas.' : 'Elige una provincia a la izquierda (o escribe arriba para buscar en todas).')); return; }
    const params = new URLSearchParams({ q: q.value.trim(), limit: '300' });
    if (list.parent_kind && parent) params.set('parent', parent);
    let rows;
    try { rows = await api(`/admin/catalog/${L}?${params}`); } catch (e) { return toastErr(e); }
    clear(box, rows.length ? h('div.sec-rows', rows.map((it) => catRow(catAv(it.value, null, L === 'medicamento' ? '💊' : null), it.value, !parent && it.parent ? pLabel(it.parent) : null,
      it.active ? null : [h('span.chip', 'Desactivada')],
      [h('button.btn.sm.ghost', { title: 'Renombrar (también en los registros)', 'aria-label': `Renombrar ${it.value}`, onclick: () => rename(it) }, '✎'),
        h('button.btn.sm.ghost', { title: it.active ? 'Desactivar: deja de salir en los formularios' : 'Activar: vuelve a salir en los formularios', 'aria-label': `${it.active ? 'Desactivar' : 'Activar'} ${it.value}`, onclick: () => toggle(it) }, it.active ? 'Desactivar' : 'Activar'),
        h('button.btn.sm.ghost', { title: 'Eliminar (solo si nadie la usa)', 'aria-label': `Eliminar ${it.value}`, onclick: () => del(it) }, '🗑')], it.active ? '' : 'off')))
      : h('div.ap-empty', q.value.trim() ? 'Nada coincide' : `Todavía no hay ${list.label.toLowerCase()} aquí`),
    rows.length >= 300 ? h('div.muted.small', { style: { marginTop: '8px' } }, 'Se muestran los 300 primeros: escribe para afinar') : null);
  }
  async function add() {
    if (list.parent_kind && !parent) return toast(list.parent_kind === 'center' ? 'Elige primero el centro' : 'Elige primero la provincia', 'error');
    const r = await promptDlg(`Nueva ${list.singular}`, [{ key: 'v', label: list.singular[0].toUpperCase() + list.singular.slice(1), value: q.value.trim() }]);
    if (!r || !r.v.trim()) return;
    try { await api(`/admin/catalog/${L}`, { method: 'POST', body: { value: r.v.trim(), parent } }); toast(`Añadida «${r.v.trim()}»`, 'ok'); load(); } catch (e) { toastErr(e); }
  }
  async function rename(it) {
    const r = await promptDlg('Renombrar', [{ key: 'v', label: 'Nombre', value: it.value }]);
    if (!r || !r.v.trim() || r.v.trim() === it.value) return;
    try { const x = await api(`/admin/catalog/item/${it.id}`, { method: 'PUT', body: { value: r.v.trim() } }); toast(`Renombrada (${x.records} registros actualizados)`, 'ok'); load(); } catch (e) { toastErr(e); }
  }
  async function toggle(it) { try { await api(`/admin/catalog/item/${it.id}`, { method: 'PUT', body: { active: !it.active } }); load(); } catch (e) { toastErr(e); } }
  async function del(it) {
    if (!(await confirmDlg(`¿Eliminar «${it.value}»?`))) return;
    try { await api(`/admin/catalog/item/${it.id}`, { method: 'DELETE' }); toast('Eliminado', 'ok'); load(); } catch (e) { toastErr(e); }
  }
  load();
}

/** Logo pequeño de una marca de una lista maestra (o nada si no tiene). */
export function catalogLogo(ref, size = 22) {
  return ref ? h('img.cat-logo', { src: `/api/catalog-logo/${ref}`, alt: '', width: size, height: size, loading: 'lazy', onerror: (e) => { e.target.hidden = true; } }) : null;
}

async function renderPairCatalog(root, lists, opts = {}) {
  const parentList = lists.find((l) => !l.parent) || lists[0];
  const childList = lists.find((l) => l.parent === parentList.key);
  let parents = [], children = [], unknownP = [], unknownC = [], current = null, filter = '';
  const items = h('div.rl-items'), editor = h('section.rl-editor', { 'aria-live': 'polite' });
  const search = h('input.rl-search', { type: 'search', placeholder: `Buscar ${parentList.singular}…`, 'aria-label': `Buscar ${parentList.singular}`, oninput: debounce(() => { filter = search.value.toLowerCase(); drawLeft(); }, 150) });
  const updStatus = h('div.muted.small', { role: 'status', 'aria-live': 'polite' });
  const updBtn = opts.update ? h('button.btn.sm', { title: opts.update }, '⬇ Actualizar') : null;
  if (updBtn) {
    const pollUpd = async (after) => {
      try {
        const j = await api(`/admin/catalog/${parentList.key}/update`);
        updBtn.disabled = !!j.running;
        if (j.running) { updStatus.textContent = `Actualizando… ${j.step || ''} ${j.total ? `${j.done} de ${j.total}` : ''}`; setTimeout(() => pollUpd(true), 2000); return; }
        if (j.error) updStatus.textContent = j.error;
        else if (j.done_at) {
          updStatus.textContent = parentList.key === 'aceite_marca' ? `Actualizado ${fmtDateTime(j.done_at)}: ${j.brands} marcas y ${j.oils} aceites nuevos`
            : `Actualizado ${fmtDateTime(j.done_at)}: ${j.brands} marcas, ${j.models} modelos y ${j.logos} logos nuevos${j.missing.length ? ` · sin logo en internet: ${j.missing.join(', ')} (súbelo con 🖼)` : ''}`;
          if (after) load();
        }
      } catch { /* nada */ }
    };
    updBtn.onclick = async () => { try { await api(`/admin/catalog/${parentList.key}/update`, { method: 'POST', body: {} }); pollUpd(true); } catch (e) { toastErr(e); } };
    pollUpd(false);
  }
  const listTools = [updBtn, h('button.btn.sm', { onclick: importCsv }, '⬆ Importar CSV'),
    h('button.btn.sm', { title: 'Pone en los registros la escritura de la lista (RENAULT → Renault)', onclick: fixCase }, 'Aa Corregir mayúsculas')];
  clear(root, h('div.rl-layout', h('aside.rl-list.cat-side', h('div.ad-listbar', search, h('button.btn.primary.sm', { title: `Nueva ${parentList.singular}`, onclick: () => addValue(parentList.key, '') }, '＋')), items), editor));

  async function load() {
    [parents, unknownP] = await Promise.all([api(`/admin/catalog/${parentList.key}`), api(`/admin/catalog/${parentList.key}/unknown`)]);
    if (childList) [children, unknownC] = await Promise.all([api(`/admin/catalog/${childList.key}`), api(`/admin/catalog/${childList.key}/unknown`)]);
    if (current && !parents.some((p) => p.value === current)) current = null;
    drawLeft(); drawRight();
  }
  const mergeSel = (opts2, onPick, label) => {
    const sel = h('select.cat-merge', { 'aria-label': label }, h('option', { value: '' }, 'Unificar con…'), opts2.map((o) => h('option', { value: o }, o)));
    sel.addEventListener('change', () => { if (sel.value) onPick(sel.value); });
    return sel;
  };
  const logoOf = (p) => (parentList.logos && p.logo ? catalogLogo(`${p.id}?v=${p.logo}`, 26) : null);
  const nChildren = (v) => children.filter((c) => c.parent === v).length;
  function drawLeft() {
    const list = parents.filter((p) => !filter || p.value.toLowerCase().includes(filter));
    const pick = (v) => () => { current = v; drawLeft(); drawRight(); if (window.innerWidth < 900) editor.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    clear(items, h('button.rl-item', { type: 'button', class: current === null ? 'on' : '', onclick: pick(null) }, h('span.rl-av.cat-av', { 'aria-hidden': 'true' }, opts.ico || '📚'),
      h('span.rl-it', h('strong', 'Toda la lista'), h('span', `${parents.length} ${parentList.label.toLowerCase()}`)), unknownP.length ? h('span.sec-n.alert', { title: 'Escritas en los registros y no en la lista' }, String(unknownP.length)) : null),
    list.length ? list.map((p) => h('button.rl-item', { type: 'button', class: p.value === current ? 'on' : '', 'aria-current': p.value === current ? 'true' : null, onclick: pick(p.value) },
      catAv(p.value, logoOf(p)), h('span.rl-it', h('strong', p.value), h('span', `${childList ? `${nChildren(p.value)} ${childList.singular}s · ` : ''}${p.uses} en uso`)))) : h('div.ad-empty', 'Sin resultados'));
  }
  function drawRight() {
    if (current === null) {
      clear(editor, headCard(opts.ico || '📚', opts.title || parentList.label, opts.info || `${parentList.label}${childList ? ' y ' + childList.label.toLowerCase() : ''}: elige una ${parentList.singular} a la izquierda para ver y editar sus ${childList ? childList.singular + 's' : 'datos'}.`,
        [h('span.chip', `${parents.length} ${parentList.label.toLowerCase()}`), childList ? h('span.chip', `${children.length} ${childList.label.toLowerCase()}`) : null], listTools),
      updStatus.textContent ? h('div.card.rl-card', updStatus) : updStatus,
      unknownP.length ? h('div.card.rl-card', h('h2.ad-h', `⚠ ${parentList.label} escritas en los registros que no están en la lista (${unknownP.length})`),
        h('p.muted.small', 'Vienen de datos antiguos o importados. Unifícalas con la correcta (se cambian en los registros) o añádelas a la lista.'),
        unknownP.some((u) => u.suggest) ? h('div.cat-tools', h('button.btn.primary.sm', { onclick: () => applySuggestions(parentList.key, unknownP.filter((u) => u.suggest)) }, `✔ Aplicar las ${unknownP.filter((u) => u.suggest).length} sugerencias`),
          h('span.muted.small', 'Revisa cada sugerencia: lo que no quieras unificar, cámbialo a mano.')) : null,
        h('div.sec-rows.cat-scroll', unknownP.slice(0, 300).map((u) => catRow(catAv(u.value), u.value, `${u.n} registro${u.n === 1 ? '' : 's'}`,
          [u.suggest ? h('span.chip.ok', `→ ${u.suggest}`) : h('span.chip', 'sin sugerencia')],
          [mergeSel(parents.map((p) => p.value), (to) => merge(parentList.key, u.value, to, ''), `Unificar ${u.value} con`),
            h('button.btn.sm', { onclick: () => addValue(parentList.key, '', u.value) }, '＋ Añadir a la lista')], 'warn'))))
        : h('div.card.rl-card', h('div.ap-empty', `✅ Todo lo escrito en los registros está en la lista. Elige una ${parentList.singular} a la izquierda.`)));
      return;
    }
    const p = parents.find((x) => x.value === current);
    const list = children.filter((c) => c.parent === current);
    const unk = unknownC.filter((u) => u.parent.toLowerCase() === current.toLowerCase());
    clear(editor, headCard(logoOf(p) ? catalogLogo(`${p.id}?v=${p.logo}`, 40) : catInitials(p.value), p.value, `${parentList.singular[0].toUpperCase()}${parentList.singular.slice(1)} · ${p.uses ? `usada en ${p.uses} registro${p.uses === 1 ? '' : 's'}` : 'sin usar en ningún registro'}`,
      childList ? h('span.chip', `${list.length} ${childList.singular}s`) : null, itemActions(parentList.key, p, parents.filter((x) => x.id !== p.id).map((x) => x.value), '')),
    childList ? h('div.card.rl-card', h('div.cat-tools', h('h2.ad-h', childList.label), h('div.spacer'), h('button.btn.primary.sm', { onclick: () => addValue(childList.key, current) }, `＋ Nuevo ${childList.singular}`)),
      list.length ? h('div.sec-rows.cat-scroll', list.map((c) => catRow(catAv(c.value), c.value, `${c.uses} en uso`, null, itemActions(childList.key, c, list.filter((x) => x.id !== c.id).map((x) => x.value), current))))
        : h('div.ap-empty', `Todavía no hay ${childList.singular}s.`)) : null,
    unk.length ? h('div.card.rl-card', h('h2.ad-h', `⚠ Escritos en los registros y no en la lista (${unk.length})`),
      unk.some((u) => u.suggest) ? h('div.cat-tools', h('button.btn.sm', { onclick: () => applySuggestions(childList.key, unk.filter((u) => u.suggest), current) }, `✔ Aplicar ${unk.filter((u) => u.suggest).length} sugerencias`)) : null,
      h('div.sec-rows', unk.map((u) => catRow(catAv(u.value), u.value, `${u.n} en uso`, u.suggest ? [h('span.chip.ok', `→ ${u.suggest}`)] : null,
        [mergeSel(list.map((x) => x.value), (to) => merge(childList.key, u.value, to, current), `Unificar ${u.value} con`),
          h('button.btn.sm', { onclick: () => addValue(childList.key, current, u.value) }, '＋ Añadir')], 'warn')))) : null);
  }
  function itemActions(listKey, it, others, parent) {
    const logoBtn = (lists.find((l) => l.key === listKey) || {}).logos ? h('button.btn.sm.ghost', { title: it.logo ? 'Cambiar o quitar el logo' : 'Subir el logo (PNG, JPG, WebP o GIF)', 'aria-label': `Logo de ${it.value}`,
      onclick: () => logoDlg(it) }, '🖼') : null;
    return [logoBtn,
      h('button.btn.sm.ghost', { title: 'Renombrar', 'aria-label': `Renombrar ${it.value}`, onclick: () => rename(it) }, '✎'),
      others.length ? mergeSel(others, (to) => merge(listKey, it.value, to, parent), `Unificar ${it.value} con`) : null,
      h('button.btn.sm.ghost', { title: 'Eliminar', 'aria-label': `Eliminar ${it.value}`, onclick: async () => {
        if (!(await confirmDlg(`¿Eliminar «${it.value}» de la lista?`, { danger: true }))) return;
        try { await api(`/admin/catalog/item/${it.id}`, { method: 'DELETE' }); toast('Eliminado', 'ok'); load(); } catch (e) { toastErr(e); }
      } }, '🗑️')];
  }
  function logoDlg(it) {
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true, onchange: async () => {
      const f = file.files[0]; if (!f) return;
      const fd = new FormData(); fd.append('file', f);
      try { await api(`/admin/catalog/item/${it.id}/logo`, { method: 'POST', form: fd }); toast(`Logo de «${it.value}» guardado`, 'ok'); m.close(); load(); } catch (e) { toastErr(e); }
    } });
    const m = modal({ title: `Logo de ${it.value}`, size: 'sm',
      content: h('div.stack', { style: { alignItems: 'center' } }, it.logo ? h('img.cat-logo', { src: `/api/catalog-logo/${it.id}?v=${it.logo}`, alt: `Logo de ${it.value}`, width: 96, height: 96 }) : h('p.muted', 'Todavía no tiene logo.'),
        h('p.muted.small', 'PNG con fondo transparente, mejor cuadrado. Máx. 512 KB. Sale junto a la marca en las listas y los formularios.'), file),
      footer: [it.logo ? h('button.btn.ghost', { onclick: async () => {
        try { await api(`/admin/catalog/item/${it.id}/logo`, { method: 'DELETE' }); toast('Logo quitado', 'ok'); m.close(); load(); } catch (e) { toastErr(e); }
      } }, 'Quitar logo') : null, h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cerrar'), h('button.btn.primary', { onclick: () => file.click() }, it.logo ? '🖼 Cambiar…' : '🖼 Subir…')] });
  }
  async function addValue(listKey, parent, value = '') {
    let v = value;
    if (!v) { const r = await promptDlg(parent ? `Nuevo en ${parent}` : 'Nuevo valor', [{ key: 'v', label: 'Nombre', required: true }], { ok: 'Añadir' }); v = r && r.v.trim(); }
    if (!v) return;
    try { await api(`/admin/catalog/${listKey}`, { method: 'POST', body: { value: v, parent } }); toast(`Añadido «${v}»`, 'ok'); load(); } catch (e) { toastErr(e); }
  }
  async function rename(it) {
    const r = await promptDlg(`Renombrar «${it.value}»`, [{ key: 'v', label: 'Nuevo nombre', value: it.value, required: true }], { ok: 'Renombrar' });
    if (!r || !r.v.trim() || r.v.trim() === it.value) return;
    try { const x = await api(`/admin/catalog/item/${it.id}`, { method: 'PUT', body: { value: r.v.trim() } }); toast(`Renombrado (${x.records} registros actualizados)`, 'ok'); if (current === it.value) current = r.v.trim(); load(); } catch (e) { toastErr(e); }
  }
  async function merge(listKey, from, to, parent) {
    if (!(await confirmDlg(`Todos los registros con «${from}» pasarán a «${to}»${parent ? ` (en ${parent})` : ''} y «${from}» desaparecerá de la lista. ¿Continuar?`, { ok: 'Unificar' }))) { load(); return; }
    try { const r = await api(`/admin/catalog/${listKey}/merge`, { method: 'POST', body: { from, to, parent } }); toast(`Unificado: ${r.records} registros actualizados`, 'ok'); load(); } catch (e) { toastErr(e); }
  }
  async function applySuggestions(listKey, items, parent = '') {
    if (!(await confirmDlg(`Se unificarán ${items.length} valores con su sugerencia (se cambian en los registros). ¿Continuar?`, { ok: 'Aplicar' }))) return;
    try {
      const r = await api(`/admin/catalog/${listKey}/merge-many`, { method: 'POST', body: { items: items.map((u) => ({ from: u.value, to: u.suggest, parent: parent || u.parent })) } });
      toast(`Unificados ${r.merged} valores (${r.records} registros)`, 'ok'); load();
    } catch (e) { toastErr(e); }
  }
  async function fixCase() {
    try {
      const a = await api(`/admin/catalog/${parentList.key}/fix-case`, { method: 'POST' });
      const b = childList ? await api(`/admin/catalog/${childList.key}/fix-case`, { method: 'POST' }) : { records: 0 };
      toast(`Corregidos ${a.records + b.records} valores en los registros`, 'ok'); load();
    } catch (e) { toastErr(e); }
  }
  function importCsv() {
    const ta = h('textarea', { id: 'cat-csv', rows: 10, placeholder: `${parentList.singular};${childList ? childList.singular : ''}\nRenault;Kangoo\nRenault;Master\nFord;Transit` });
    const file = h('input', { type: 'file', accept: '.csv,.txt', onchange: async () => { ta.value = await file.files[0].text(); } });
    const m = modal({ title: '⬆ Importar CSV', size: 'sm',
      content: h('div.stack', h('p.muted.small', `Una fila por línea: ${parentList.singular}${childList ? `;${childList.singular}` : ''} (separado por ; , o tabulador). Solo se añaden los que no estén.`),
        file, h('div.field', h('label', { for: 'cat-csv' }, 'O pega el contenido'), ta)),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
        try { const r = await api(`/admin/catalog/${parentList.key}/import`, { method: 'POST', body: { text: ta.value } }); toast(`Añadidos ${r.added} ${parentList.singular}s y ${r.added_children} ${childList ? childList.singular + 's' : ''}`, 'ok'); m.close(); load(); } catch (e) { toastErr(e); }
      } }, 'Importar')] });
  }
  await load();
}
