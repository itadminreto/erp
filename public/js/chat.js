// Comunicaciones: chat interno. Conversaciones directas y grupos; con quién se puede hablar lo decide
// cada rol (Roles y permisos → Comunicaciones). Los mensajes llegan al momento (o, sin conexión en tiempo real,
// cada pocos segundos). Admite adjuntos (fotos, PDF…) y enlaces a registros escribiendo «#app/número».
import { api, h, clear, toast, toastErr, modal, confirmDlg, promptDlg, state, announce, debounce, imageViewer, prepareImage, searchHint } from './core.js';

const MAX_FILES = 5, MAX_FILE = 15 * 1024 * 1024;
const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const fileUrl = (f, dl) => `/api/chat/files/${f.id}${dl ? '?download' : ''}`;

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

/** Pinta el texto con enlaces (http/https) y a registros («#vehiculos/1234») pulsables; nunca HTML */
function richText(text, refs = {}) {
  const out = []; const re = /\bhttps?:\/\/[^\s<>"]+|#([a-z][a-z0-9_]{0,49})\/(\d{1,10})\b/g; let last = 0; let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) {
      const r = refs[`${m[1]}/${m[2]}`];
      out.push(r ? h('a.chat-ref', { href: `#/app/${r.app}/${r.id}`, title: `${r.app_name} Nº ${r.number}${r.title ? ` · ${r.title}` : ''}` },
        h('span', { 'aria-hidden': 'true' }, r.icon), ` Nº ${r.number}`, r.title ? h('span.chat-ref-t', r.title) : null, r.status ? h('span.chat-ref-s', r.status) : null) : m[0]);
    } else out.push(h('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer' }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Adjuntos de un mensaje: las fotos en miniatura (se amplían al pulsar) y el resto como enlace de descarga. */
function attachments(files) {
  if (!files || !files.length) return null;
  const imgs = files.filter((f) => f.inline && /^image\//.test(f.mime));
  const urls = Object.assign(imgs.map((f) => fileUrl(f)), { names: imgs.map((f) => f.name) });
  return h('div.chat-files', files.map((f) => {
    const i = imgs.indexOf(f);
    if (i >= 0) return h('button.chat-thumb', { type: 'button', title: f.name, 'aria-label': `Ver la imagen ${f.name}`, onclick: () => imageViewer(urls, i) },
      h('img', { src: fileUrl(f), alt: f.name, loading: 'lazy' }));
    return h('a.chat-file', { href: fileUrl(f, !f.inline), target: f.inline ? '_blank' : null, rel: 'noopener', download: f.inline ? null : f.name },
      h('span', { 'aria-hidden': 'true' }, f.mime === 'application/pdf' ? '📄' : '📎'), h('span.chat-file-n', f.name), h('span.muted.small', fmtSize(f.size)));
  }));
}

/** Elegir un registro para enlazarlo en el mensaje (busca en todas las aplicaciones). Devuelve «#app/número» o null. */
function pickRecord() {
  return new Promise((resolve) => {
    let done = null;
    const q = h('input', { type: 'search', placeholder: searchHint(), 'aria-label': 'Buscar registro' });
    const box = h('div.chat-pick', { role: 'list' });
    const run = debounce(async () => {
      const t = q.value.trim();
      if (t.length < 2) { clear(box, h('div.muted.small', 'Escribe al menos 2 letras o números.')); return; }
      try {
        const d = await api(`/apps/_search?q=${encodeURIComponent(t)}&per=5`);
        const items = d.results.flatMap((g) => g.rows.map((r) => h('button.chat-person', { type: 'button', role: 'listitem', onclick: () => { done = `#${g.app.key}/${r.number}`; m.close(); } },
          h('span.chat-av', { 'aria-hidden': 'true', style: { background: 'var(--surface-2)' } }, g.app.icon || '📁'),
          h('span', h('strong', `${g.app.name} Nº ${r.number}`), h('div.muted.small', [r.title, r.status, d.multi ? g.company.name : ''].filter(Boolean).join(' · '))))));
        clear(box, items.length ? items : h('div.muted.small', 'Nada encontrado.'));
      } catch (e) { clear(box, h('div.error', e.message)); }
    }, 250);
    q.oninput = run;
    const m = modal({ title: '🔗 Enlazar un registro', size: 'sm', content: h('div.stack', h('p.muted.small', 'Quien lo lea podrá abrirlo si tiene permiso para verlo. También puedes escribirlo a mano: #aplicación/número.'), q, box),
      footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar')], onClose: () => resolve(done) });
    run(); setTimeout(() => q.focus(), 50);
  });
}

export async function renderChat(root, query = new URLSearchParams(), onUnread = () => {}) {
  const list = h('div.chat-list.rl-items', { role: 'list' });
  const search = h('input.rl-search', { type: 'search', placeholder: 'Buscar conversación…', 'aria-label': 'Buscar conversación' });
  const pane = h('section.chat-pane.rl-editor', { 'aria-label': 'Conversación' });
  const page = h('div.chat-page');
  let convs = [], enabled = true, current = null, lastId = 0, firstId = 0, timer = null, listTimer = null, contacts = null;

  const newBtn = h('button.btn.primary', { onclick: () => startNew() }, '＋ Nueva');
  clear(root, h('div.page-head', h('div.title', h('div', h('h1', 'Comunicaciones'), h('div.muted.small', 'Chat interno entre compañeros. Con quién puedes hablar depende de tu rol.'))), newBtn),
    clear(page, h('aside.chat-side.rl-list', search, list), pane));

  const alive = () => document.body.contains(page);
  const stop = () => { clearInterval(timer); clearInterval(listTimer); };

  async function loadList(bg = false) {
    try {
      const d = await api('/chat/conversations', { bg });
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
    clear(list, shown.map((c) => h('button.chat-item.rl-item', { role: 'listitem', class: current && current.id === c.id ? 'on' : '', 'aria-current': current && current.id === c.id ? 'true' : null,
      onclick: () => open(c.id) },
    avatar({ id: c.kind === 'group' ? c.id + 1000 : (c.members.find((m) => m.id !== state.me.id) || {}).id || c.id, name: c.title, group: c.kind === 'group' }),
    h('span.chat-item-main',
      h('span.chat-item-top', h('strong.chat-item-title', c.title), h('span.muted.small', c.last ? when(c.last.created_at) : '')),
      h('span.chat-item-last.muted.small', c.last ? `${c.last.user_id === state.me.id ? 'Tú: ' : ''}${c.last.body}` : (c.kind === 'group' ? `${c.members.length} miembros` : 'Sin mensajes'))),
    c.unread ? h('span.sec-n.alert', { 'aria-label': `${c.unread} sin leer` }, String(c.unread)) : null)));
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
    let pending = []; // adjuntos por enviar: { name, mime, size, b64 }
    const chips = h('div.chat-pending', { hidden: true });
    const drawPending = () => {
      chips.hidden = !pending.length;
      clear(chips, pending.map((f, i) => h('span.chip', f.mime.startsWith('image/') ? '🖼 ' : '📎 ', `${f.name} (${fmtSize(f.size)}) `,
        h('button.chip-x', { type: 'button', 'aria-label': `Quitar ${f.name}`, onclick: () => { pending.splice(i, 1); drawPending(); } }, '✕'))));
    };
    const addFiles = async (list) => {
      for (const file of [...list]) {
        if (pending.length >= MAX_FILES) { toast(`Como mucho ${MAX_FILES} archivos por mensaje`, 'error'); break; }
        try {
          let data, name = file.name || 'archivo', mime = file.type || 'application/octet-stream';
          // las fotos se reducen (como en los registros) para que el mensaje no pese demasiado
          if (/^image\/(jpeg|png|webp)$/.test(mime) && file.size > 300 * 1024) { const p = await prepareImage(file, 2000); data = p.data; mime = data.slice(5, data.indexOf(';')); if (mime === 'image/jpeg') name = name.replace(/\.(png|webp)$/i, '.jpg'); }
          else data = await new Promise((ok, ko) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = () => ko(fr.error); fr.readAsDataURL(file); });
          const b64 = String(data).slice(String(data).indexOf(',') + 1);
          const size = Math.floor(b64.length * 3 / 4);
          if (size > MAX_FILE) { toast(`«${name}» es demasiado grande (máximo 15 MB)`, 'error'); continue; }
          pending.push({ name, mime, size, b64 });
        } catch (e) { toastErr(e); }
      }
      drawPending();
    };
    const fileIn = h('input', { type: 'file', multiple: true, hidden: true, onchange: async () => { await addFiles(fileIn.files); fileIn.value = ''; ta.focus(); } });
    const attachBtn = h('button.btn.ghost.chat-tool', { type: 'button', title: 'Adjuntar fotos o archivos', 'aria-label': 'Adjuntar fotos o archivos', onclick: () => fileIn.click() }, '📎');
    const linkBtn = h('button.btn.ghost.chat-tool', { type: 'button', title: 'Enlazar un registro', 'aria-label': 'Enlazar un registro', onclick: async () => {
      const t = await pickRecord(); if (!t) return;
      const p = ta.selectionStart ?? ta.value.length;
      const pre = ta.value.slice(0, p), post = ta.value.slice(p);
      ta.value = `${pre}${pre && !/\s$/.test(pre) ? ' ' : ''}${t} ${post}`; ta.focus(); grow();
    } }, '🔗');
    ta.addEventListener('paste', (e) => { const fs = [...(e.clipboardData ? e.clipboardData.files : [])]; if (fs.length) { e.preventDefault(); addFiles(fs); } });
    const form = h('form.chat-compose', h('div.chat-compose-main', chips, h('div.chat-compose-row', attachBtn, linkBtn, ta, send)), fileIn);
    form.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); form.classList.add('drop'); } });
    form.addEventListener('dragleave', () => form.classList.remove('drop'));
    form.addEventListener('drop', (e) => { e.preventDefault(); form.classList.remove('drop'); if (e.dataTransfer) addFiles(e.dataTransfer.files); });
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
    const headAv = avatar({ id: c.kind === 'group' ? c.id + 1000 : (others[0] || {}).id || c.id, name: c.title, group: c.kind === 'group' }); headAv.classList.add('big');
    clear(pane, h('header.card.rl-card.rl-headcard.chat-head', h('div.rl-head', back, headAv, h('div.rl-head-t.chat-head-t', h('h2.ad-title', c.title), h('span.muted', sub || (c.kind === 'group' ? 'Grupo' : ''))), h('div.rl-head-a', actions))),
      h('div.card.chat-box', h('div.chat-scroll', more, msgs, seen), form));

    const bubble = (m) => {
      if (m.system) return h('div.chat-sys', { 'data-id': m.id }, m.body, ' · ', when(m.created_at));
      const mine = m.user_id === state.me.id;
      const del = mine && !m.deleted ? h('button.chat-del', { title: 'Borrar mensaje', 'aria-label': 'Borrar mensaje', onclick: async () => {
        if (!(await confirmDlg('¿Borrar este mensaje? Los demás verán «mensaje borrado».', { ok: 'Borrar', danger: true }))) return;
        try { await api(`/chat/messages/${m.id}`, { method: 'DELETE' }); el.replaceWith(bubble({ ...m, deleted: true, body: '', files: [] })); } catch (e) { toastErr(e); }
      } }, '🗑') : null;
      const el = h('div.chat-msg', { class: mine ? 'mine' : '', 'data-id': m.id },
        !mine && c.kind === 'group' ? h('div.chat-who', { style: { color: `hsl(${hue(m.user_id)} 55% 42%)` } }, m.user_name || 'Usuario') : null,
        m.deleted ? h('div.chat-body', h('em.muted', 'Mensaje borrado')) : [m.body ? h('div.chat-body', richText(m.body, m.refs)) : null, attachments(m.files)],
        h('div.chat-meta', when(m.created_at), del));
      el._m = m;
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
        const d = await api(`/chat/conversations/${c.id}/messages${lastId ? `?after=${lastId}` : ''}`, { bg: !initial });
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
      const body = ta.value.trim(); if (!body && !pending.length) return;
      send.disabled = true;
      try {
        const m = await api(`/chat/conversations/${c.id}/messages`, { method: 'POST', body: { body, files: pending.map(({ name, mime, b64 }) => ({ name, mime, b64 })) } });
        ta.value = ''; grow(); pending = []; drawPending();
        if (!msgs.querySelector(`[data-id="${m.id}"]`)) msgs.append(bubble(m));
        lastId = Math.max(lastId, m.id); toBottom(); drawSeen([]);
        announce && announce('Mensaje enviado');
        loadList();
      } catch (err) { toastErr(err); } finally { send.disabled = false; ta.focus(); }
    };
    await poll(true);
    const i = convs.find((x) => x.id === c.id); if (i && i.unread) { i.unread = 0; drawList(); onUnread(convs.reduce((n, x) => n + x.unread, 0)); }
    ta.focus();
    // con la conexión en tiempo real los mensajes llegan solos; el sondeo queda de respaldo (cada 30 s)
    let n = 0;
    timer = setInterval(() => { n++; if (!document.hidden && (!state.live || n % 10 === 0)) poll(false); }, 3000);
    current.poll = poll;
    current.drop = (id) => { const el = msgs.querySelector(`[data-id="${id}"]`); if (el && el._m && !el._m.deleted) el.replaceWith(bubble({ ...el._m, deleted: true, body: '', files: [] })); };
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
  const placeholder = () => h('div.card.chat-box.chat-empty.muted', h('div', { style: { fontSize: '2.4rem' } }, '💬'), h('p', 'Elige una conversación o empieza una nueva.'));

  clear(pane, placeholder());
  await loadList();
  const want = Number(query.get('c')) || null;
  if (want) open(want);
  else if (query.get('con')) { // abrir directamente con una persona: #/chat?con=<userId>
    try { const d = await api('/chat/conversations', { method: 'POST', body: { user_ids: [Number(query.get('con'))] } }); await loadList(); open(d.id); } catch (e) { toastErr(e); }
  }
  let ln = 0;
  listTimer = setInterval(() => { ln++; if (!alive()) return stop(); if (!document.hidden && (!state.live || ln % 6 === 0)) loadList(true); }, 10000);
  // al momento: mensaje nuevo, borrado o cambios en una conversación
  const onLive = (e) => {
    if (!alive()) { window.removeEventListener('erp:chat', onLive); return; }
    const d = e.detail || {};
    if (current && current.id === d.conversation_id) {
      if (d.deleted) current.drop && current.drop(d.deleted);
      else if (d.from_id !== state.me.id && current.poll) current.poll(false);
    }
    refreshList();
  };
  const refreshList = debounce(() => loadList(), 400);
  window.addEventListener('erp:chat', onLive);
}
