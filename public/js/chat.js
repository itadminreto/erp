// Comunicaciones: chat interno. Conversaciones directas y grupos; con quién se puede hablar lo decide
// cada rol (Roles y políticas → Comunicaciones). Se actualiza solo cada pocos segundos.
import { api, h, clear, toast, toastErr, modal, confirmDlg, promptDlg, state, announce } from './core.js';

const esc2 = (s) => String(s || '');
const when = (s) => {
  const d = new Date(String(s).replace(' ', 'T') + (/[zZ]|T/.test(String(s)) ? '' : 'Z'));
  if (isNaN(d)) return s;
  const today = new Date();
  const same = d.toDateString() === today.toDateString();
  return same ? d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};
const initials = (n) => esc2(n).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
const hue = (id) => (Number(id) * 47) % 360;
const avatar = (u) => h('span.chat-av', { 'aria-hidden': 'true', style: { background: `hsl(${hue(u.id)} 60% 45%)` } }, u.group ? '👥' : initials(u.name));

/** Pinta el texto con enlaces (http/https) pulsables; nunca HTML */
function richText(text) {
  const out = []; const re = /\bhttps?:\/\/[^\s<>"]+/g; let last = 0; let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(h('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer' }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export async function renderChat(root, query = new URLSearchParams(), onUnread = () => {}) {
  const list = h('div.chat-list', { role: 'list' });
  const search = h('input', { type: 'search', placeholder: 'Buscar conversación…', 'aria-label': 'Buscar conversación' });
  const pane = h('section.chat-pane', { 'aria-label': 'Conversación' });
  const page = h('div.chat-page');
  let convs = [], enabled = true, current = null, lastId = 0, firstId = 0, timer = null, listTimer = null, contacts = null;

  const newBtn = h('button.btn.primary', { onclick: () => startNew() }, '＋ Nueva');
  clear(root, h('div.page-head', h('div.title', h('div', h('h1', '💬 Comunicaciones'), h('div.muted.small', 'Chat interno entre compañeros. Con quién puedes hablar depende de tu rol.'))), newBtn),
    clear(page, h('aside.chat-side', h('div.chat-search', search), list), pane));

  const alive = () => document.body.contains(page);
  const stop = () => { clearInterval(timer); clearInterval(listTimer); };

  async function loadList() {
    try {
      const d = await api('/chat/conversations');
      convs = d.conversations; enabled = d.enabled;
      newBtn.hidden = !enabled;
      drawList();
      onUnread(convs.reduce((n, c) => n + c.unread, 0));
    } catch (e) { if (!alive()) stop(); }
  }
  function drawList() {
    const q = search.value.trim().toLowerCase();
    const shown = convs.filter((c) => !q || c.title.toLowerCase().includes(q) || c.members.some((m) => m.name.toLowerCase().includes(q)));
    if (!shown.length) {
      clear(list, h('div.empty.small', convs.length ? 'Nada coincide con la búsqueda.' : enabled ? h('span', 'Aún no tienes conversaciones. Pulsa ', h('strong', '＋ Nueva'), ' para empezar.') : 'Tu rol no tiene acceso a Comunicaciones.'));
      return;
    }
    clear(list, shown.map((c) => h('button.chat-item', { role: 'listitem', class: current && current.id === c.id ? 'on' : '', 'aria-current': current && current.id === c.id ? 'true' : null,
      onclick: () => open(c.id) },
    avatar({ id: c.kind === 'group' ? c.id + 1000 : (c.members.find((m) => m.id !== state.me.id) || {}).id || c.id, name: c.title, group: c.kind === 'group' }),
    h('span.chat-item-main',
      h('span.chat-item-top', h('strong.chat-item-title', c.title), h('span.muted.small', c.last ? when(c.last.created_at) : '')),
      h('span.chat-item-last.muted.small', c.last ? `${c.last.user_id === state.me.id ? 'Tú: ' : ''}${c.last.body}` : (c.kind === 'group' ? `${c.members.length} miembros` : 'Sin mensajes'))),
    c.unread ? h('span.count', { 'aria-label': `${c.unread} sin leer` }, String(c.unread)) : null)));
  }
  search.oninput = drawList;

  async function open(id) {
    clearInterval(timer);
    const c = convs.find((x) => x.id === id) || { id, title: 'Conversación', members: [], kind: 'direct' };
    current = c; lastId = 0; firstId = 0;
    try { history.replaceState(null, '', `#/chat?c=${id}`); } catch { /* nada */ }
    page.classList.add('has-conv');
    drawList();
    const msgs = h('div.chat-msgs', { role: 'log', 'aria-live': 'polite', 'aria-label': 'Mensajes' });
    const seen = h('div.chat-seen.muted.small');
    const ta = h('textarea', { rows: 1, placeholder: 'Escribe un mensaje…', title: 'Intro envía · Mayús+Intro, salto de línea', 'aria-label': 'Mensaje (Intro envía, Mayús+Intro salto de línea)', maxLength: 4000 });
    const send = h('button.btn.primary', { type: 'submit', 'aria-label': 'Enviar' }, '➤');
    const form = h('form.chat-compose', ta, send);
    const others = c.members.filter((m) => m.id !== state.me.id);
    const sub = c.kind === 'group' ? c.members.map((m) => (m.id === state.me.id ? 'tú' : m.name)).join(', ') : (others[0] ? 'Conversación directa' : '');
    const back = h('button.btn.sm.chat-back', { onclick: () => { page.classList.remove('has-conv'); current = null; clearInterval(timer); drawList(); }, 'aria-label': 'Volver a la lista' }, '←');
    const actions = [];
    if (c.kind === 'group') {
      actions.push(h('button.btn.sm', { onclick: () => addPeople(c) }, '＋ Personas'));
      actions.push(h('button.btn.sm', { onclick: async () => {
        const v = await promptDlg('Nombre del grupo', [{ key: 'title', label: 'Nombre', value: c.title }]);
        if (!v) return; try { await api(`/chat/conversations/${c.id}`, { method: 'PUT', body: v }); await loadList(); open(c.id); } catch (e) { toastErr(e); }
      } }, '✏️'));
    }
    actions.push(h('button.btn.sm', { title: c.kind === 'group' ? 'Salir del grupo' : 'Quitar de la lista (vuelve si te escriben)', onclick: async () => {
      if (!(await confirmDlg(c.kind === 'group' ? `¿Salir del grupo «${c.title}»? Dejarás de recibir sus mensajes.` : `¿Quitar la conversación con ${c.title} de tu lista? Volverá si te escribe.`, { ok: c.kind === 'group' ? 'Salir' : 'Quitar', danger: c.kind === 'group' }))) return;
      try { await api(`/chat/conversations/${c.id}/leave`, { method: 'POST' }); current = null; page.classList.remove('has-conv'); clear(pane, placeholder()); loadList(); } catch (e) { toastErr(e); }
    } }, c.kind === 'group' ? '🚪 Salir' : '✕'));
    const more = h('button.btn.sm.chat-more', { hidden: true, onclick: () => loadOlder() }, 'Ver mensajes anteriores');
    clear(pane, h('header.chat-head', back, h('div.chat-head-t', h('h2', c.title), h('div.muted.small', sub)), h('div.btn-group', actions)), h('div.chat-scroll', more, msgs, seen), form);

    const bubble = (m) => {
      if (m.system) return h('div.chat-sys', { 'data-id': m.id }, m.body, ' · ', when(m.created_at));
      const mine = m.user_id === state.me.id;
      const del = mine && !m.deleted ? h('button.chat-del', { title: 'Borrar mensaje', 'aria-label': 'Borrar mensaje', onclick: async () => {
        if (!(await confirmDlg('¿Borrar este mensaje? Los demás verán «mensaje borrado».', { ok: 'Borrar', danger: true }))) return;
        try { await api(`/chat/messages/${m.id}`, { method: 'DELETE' }); el.replaceWith(bubble({ ...m, deleted: true, body: '' })); } catch (e) { toastErr(e); }
      } }, '🗑') : null;
      const el = h('div.chat-msg', { class: mine ? 'mine' : '', 'data-id': m.id },
        !mine && c.kind === 'group' ? h('div.chat-who', { style: { color: `hsl(${hue(m.user_id)} 55% 42%)` } }, m.user_name || 'Usuario') : null,
        h('div.chat-body', m.deleted ? h('em.muted', 'Mensaje borrado') : richText(m.body)),
        h('div.chat-meta', when(m.created_at), del));
      return el;
    };
    const atBottom = () => { const s = pane.querySelector('.chat-scroll'); return s.scrollHeight - s.scrollTop - s.clientHeight < 80; };
    const toBottom = () => { const s = pane.querySelector('.chat-scroll'); s.scrollTop = s.scrollHeight; };
    const drawSeen = (reads) => {
      if (c.kind !== 'direct' || !reads || !reads.length) { seen.textContent = ''; return; }
      const myLast = [...msgs.querySelectorAll('.chat-msg.mine')].pop();
      seen.textContent = myLast && reads[0].last_read_id >= Number(myLast.dataset.id) ? '✓✓ Visto' : '';
    };
    async function poll(initial) {
      if (!alive() || !current || current.id !== c.id) return clearInterval(timer);
      try {
        const d = await api(`/chat/conversations/${c.id}/messages${lastId ? `?after=${lastId}` : ''}`);
        const stick = initial || atBottom();
        for (const m of d.messages) {
          if (msgs.querySelector(`[data-id="${m.id}"]`)) continue;
          msgs.append(bubble(m)); lastId = Math.max(lastId, m.id);
          if (!firstId || m.id < firstId) firstId = m.id;
        }
        if (initial) more.hidden = !d.more;
        form.hidden = !d.can_write;
        drawSeen(d.reads);
        if (stick) toBottom();
        if (d.messages.length && !initial) { const i = convs.find((x) => x.id === c.id); if (i) i.unread = 0; loadList(); }
      } catch (e) { if (e.status === 404) { clearInterval(timer); toastErr(e); } }
    }
    async function loadOlder() {
      try {
        const d = await api(`/chat/conversations/${c.id}/messages?before=${firstId}`);
        const s = pane.querySelector('.chat-scroll'); const hgt = s.scrollHeight;
        msgs.prepend(...d.messages.map(bubble));
        if (d.messages.length) firstId = d.messages[0].id;
        more.hidden = !d.more;
        s.scrollTop = s.scrollHeight - hgt;
      } catch (e) { toastErr(e); }
    }
    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 160) + 'px'; };
    ta.oninput = grow;
    ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } };
    form.onsubmit = async (e) => {
      e.preventDefault();
      const body = ta.value.trim(); if (!body) return;
      send.disabled = true;
      try {
        const m = await api(`/chat/conversations/${c.id}/messages`, { method: 'POST', body: { body } });
        ta.value = ''; grow();
        if (!msgs.querySelector(`[data-id="${m.id}"]`)) msgs.append(bubble(m));
        lastId = Math.max(lastId, m.id); toBottom(); drawSeen([]);
        announce && announce('Mensaje enviado');
        loadList();
      } catch (err) { toastErr(err); } finally { send.disabled = false; ta.focus(); }
    };
    await poll(true);
    const i = convs.find((x) => x.id === c.id); if (i && i.unread) { i.unread = 0; drawList(); onUnread(convs.reduce((n, x) => n + x.unread, 0)); }
    ta.focus();
    timer = setInterval(() => { if (!document.hidden) poll(false); }, 3000);
  }

  async function pickPeople(title, { group = false, exclude = [] } = {}) {
    if (!contacts) { try { contacts = await api('/chat/contacts'); } catch (e) { toastErr(e); return null; } }
    const avail = contacts.filter((u) => !exclude.includes(u.id));
    if (!avail.length) { toast('No hay nadie más con quien puedas hablar según los permisos de tu rol.', 'error'); return null; }
    return new Promise((resolve) => {
      let done = null;
      const chosen = new Set();
      const q = h('input', { type: 'search', placeholder: 'Buscar por nombre, correo o empresa…', 'aria-label': 'Buscar persona' });
      const titleIn = h('input', { placeholder: 'p. ej. Técnicos Alicante', maxLength: 200 });
      const groupCb = h('input', { type: 'checkbox', checked: group });
      const titleField = h('div.field', { hidden: !group }, h('label', 'Nombre del grupo *'), titleIn);
      const box = h('div.chat-pick', { role: 'list' });
      const okBtn = h('button.btn.primary', { disabled: true }, group ? 'Crear grupo' : 'Abrir conversación');
      const draw = () => {
        const s = q.value.trim().toLowerCase();
        const isGroup = groupCb.checked || exclude.length;
        titleField.hidden = !groupCb.checked || !!exclude.length;
        okBtn.textContent = exclude.length ? 'Añadir' : isGroup ? 'Crear grupo' : 'Abrir conversación';
        okBtn.disabled = !chosen.size;
        clear(box, avail.filter((u) => !s || `${u.name} ${u.email} ${u.companies.join(' ')}`.toLowerCase().includes(s)).map((u) => {
          const pick = () => {
            if (!isGroup) { done = [u.id]; m.close(); return; }
            if (chosen.has(u.id)) chosen.delete(u.id); else chosen.add(u.id);
            draw();
          };
          return h('button.chat-person', { type: 'button', role: 'listitem', class: chosen.has(u.id) ? 'on' : '', 'aria-pressed': isGroup ? String(chosen.has(u.id)) : null, onclick: pick },
            avatar(u), h('span', h('strong', u.name, u.is_superadmin ? ' 🛡️' : ''), h('div.muted.small', [u.email, ...u.companies].filter(Boolean).join(' · '))),
            isGroup ? h('span.chat-check', chosen.has(u.id) ? '✔' : '') : null);
        }));
      };
      q.oninput = draw; groupCb.onchange = () => { chosen.clear(); draw(); };
      okBtn.onclick = () => {
        if (groupCb.checked && !exclude.length && !titleIn.value.trim()) { toast('Pon un nombre al grupo', 'error'); titleIn.focus(); return; }
        done = { ids: [...chosen], title: titleIn.value.trim() }; m.close();
      };
      const m = modal({ title, content: h('div.stack', exclude.length ? null : h('label.check', groupCb, 'Crear un grupo (varias personas)'), titleField, q, box),
        footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), okBtn],
        onClose: () => resolve(done) });
      draw(); setTimeout(() => q.focus(), 50);
    });
  }

  async function startNew() {
    const r = await pickPeople('Nueva conversación');
    if (!r) return;
    const body = Array.isArray(r) ? { user_ids: r } : { user_ids: r.ids, title: r.title };
    try { const d = await api('/chat/conversations', { method: 'POST', body }); await loadList(); open(d.id); } catch (e) { toastErr(e); }
  }
  async function addPeople(c) {
    const r = await pickPeople(`Añadir personas a «${c.title}»`, { group: true, exclude: c.members.map((m) => m.id) });
    if (!r) return;
    const ids = Array.isArray(r) ? r : r.ids;
    try { await api(`/chat/conversations/${c.id}/members`, { method: 'POST', body: { user_ids: ids } }); await loadList(); open(c.id); } catch (e) { toastErr(e); }
  }
  const placeholder = () => h('div.chat-empty.muted', h('div', { style: { fontSize: '2.4rem' } }, '💬'), h('p', 'Elige una conversación o empieza una nueva.'));

  clear(pane, placeholder());
  await loadList();
  const want = Number(query.get('c')) || null;
  if (want) open(want);
  else if (query.get('con')) { // abrir directamente con una persona: #/chat?con=<userId>
    try { const d = await api('/chat/conversations', { method: 'POST', body: { user_ids: [Number(query.get('con'))] } }); await loadList(); open(d.id); } catch (e) { toastErr(e); }
  }
  listTimer = setInterval(() => { if (!alive()) return stop(); if (!document.hidden) loadList(); }, 10000);
}
