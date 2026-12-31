// Notificaciones oficiales de las empresas: DEHú (con el certificado digital de cada empresa) y Tablón Edictal del BOE.
// - oficialDialog: configuración de una empresa (super admin, desde Empresas).
// - renderOficial: la bandeja con lo recibido (super admin y responsables o avisados de cada empresa).
import { api, h, clear, toast, toastErr, modal, confirmDlg, fmtDate, fmtDateTime, announce, state } from './core.js';

// tipos de notificación (cada persona ve solo los suyos)
const CAT_ICO = { trafico: '🚗', hacienda: '🏛', social: '👷', otras: '📁' };
const CAT_SHORT = { trafico: 'Tráfico', hacienda: 'Hacienda', social: 'Seg. Social y trabajo', otras: 'Otras' };
const fld = (l, el, help) => h('div.field', h('label', l), el, help ? h('div.help', help) : null);
const readB64 = (file) => new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onload = () => resolve(String(fr.result).replace(/^data:[^,]*,/, ''));
  fr.onerror = () => reject(new Error('No se ha podido leer el archivo'));
  fr.readAsDataURL(file);
});

/** Configuración de las notificaciones oficiales de una empresa. */
export async function oficialDialog(company, after) {
  let s; let users = [];
  try { [s, users] = await Promise.all([api(`/oficial/config/${company.id}`), api('/admin/users')]); } catch (e) { toastErr(e); return; }
  users = users.filter((u) => u.active && !u.deleted_at).sort((a, b) => a.name.localeCompare(b.name, 'es'));

  // --- certificado ---
  const certBox = h('div');
  const file = h('input', { type: 'file', accept: '.p12,.pfx,.pem', 'aria-label': 'Archivo del certificado' });
  const pass = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'La contraseña con la que se exportó', 'aria-label': 'Contraseña del certificado' });
  const drawCert = () => {
    const c = s.cert;
    clear(certBox, c ? h('div.of-cert', { class: c.expired ? 'bad' : c.days_left < 30 ? 'warn' : 'ok' },
      h('div.of-cert-ico', { 'aria-hidden': 'true' }, '🔑'),
      h('div.of-cert-main',
        h('strong', c.subject),
        h('div.small', `NIF ${c.nif || '¿?'} · Emitido por ${c.issuer}`),
        h('div.small', c.expired ? `⛔ Caducó el ${fmtDate(c.valid_to)}` : `Válido hasta el ${fmtDate(c.valid_to)} (${c.days_left} días)`),
        c.nif_mismatch ? h('div.small.of-warn', `⚠ El NIF del certificado (${c.nif}) no es el de la ficha de la empresa (${s.company_cif}). Para la DEHú cuenta el del certificado.`) : null),
      h('button.btn.sm.ghost', { type: 'button', onclick: async () => {
        if (!(await confirmDlg(`¿Quitar el certificado de ${company.name}? Se deja de consultar la DEHú (el BOE sigue si está activado).`, { danger: true, ok: 'Quitar' }))) return;
        try { s = await api(`/oficial/config/${company.id}/cert`, { method: 'DELETE' }); dehu.checked = false; drawCert(); sync(); toast('Certificado quitado', 'ok'); } catch (e) { toastErr(e); }
      } }, 'Quitar'))
      : h('p.muted.small', 'Sin certificado. Hace falta para la DEHú (para el BOE basta con el NIF de la ficha de la empresa).'));
  };
  const upload = h('button.btn', { type: 'button', onclick: async (ev) => {
    const f = file.files && file.files[0];
    if (!f) { toast('Elige el archivo del certificado (.p12 o .pfx)', 'error'); return; }
    const b = ev.currentTarget; b.disabled = true;
    try {
      s = await api(`/oficial/config/${company.id}/cert`, { method: 'POST', body: { data: await readB64(f), password: pass.value }, busy: 'Leyendo el certificado…' });
      pass.value = ''; file.value = ''; drawCert(); sync();
      toast(`✔ Certificado guardado: ${s.cert.subject}`, 'ok');
    } catch (e) { toastErr(e); } finally { b.disabled = false; }
  } }, '⬆ Subir certificado');

  // --- opciones ---
  const dehu = h('input', { type: 'checkbox', checked: s.dehu });
  const env = h('select', h('option', { value: 'pro', selected: s.dehu_env !== 'se' }, 'Producción (dehu.redsara.es)'),
    h('option', { value: 'se', selected: s.dehu_env === 'se' }, 'Pruebas (se-dehu.redsara.es)'));
  const every = h('select', [1, 2, 4, 8, 12, 24].map((n) => h('option', { value: n, selected: Number(s.interval_h) === n }, n === 1 ? 'Cada hora' : `Cada ${n} horas`)));
  const ro = h('input', { type: 'checkbox', checked: s.read_only });
  const auto = h('input', { type: 'checkbox', checked: s.auto_open });
  const boe = h('input', { type: 'checkbox', checked: s.boe });
  const terms = h('textarea', { rows: 3, value: s.terms, placeholder: 'Uno por línea: otros NIF o matrículas (p. ej. 1234ABC). Opcional.' });
  const resp = h('select', { 'aria-label': 'Usuario responsable' }, h('option', { value: '' }, '— Elige —'),
    users.map((u) => h('option', { value: u.id, selected: s.user_id === u.id }, `${u.name} · ${u.email}`)));
  const filter = h('input', { type: 'search', placeholder: 'Buscar persona…', 'aria-label': 'Buscar persona' });
  const cats = Object.keys(s.cats);
  // quién ve cada tipo: { id: Set(tipos) }
  const acc = new Map(Object.entries(s.access || {}).map(([k, v]) => [Number(k), new Set(v)]));
  const list = h('div.of-people');
  const drawPeople = () => {
    const q = filter.value.trim().toLowerCase();
    const respId = Number(resp.value) || null;
    const shown = users.filter((u) => u.id !== respId && (acc.has(u.id) || (q && `${u.name} ${u.email}`.toLowerCase().includes(q)))).slice(0, 80);
    clear(list, h('table.of-acc',
      h('thead', h('tr', h('th', 'Persona'), cats.map((c) => h('th', { title: s.cats[c] }, h('span', { 'aria-hidden': 'true' }, CAT_ICO[c]), ` ${CAT_SHORT[c]}`)))),
      h('tbody',
        respId ? h('tr.muted', h('td', `${(users.find((u) => u.id === respId) || {}).name || ''} (responsable)`), cats.map(() => h('td', { title: 'El responsable lo ve todo' }, '✔'))) : null,
        shown.map((u) => h('tr', h('td', u.name, h('div.muted.small', u.email)), cats.map((c) => h('td', h('input', { type: 'checkbox', 'aria-label': `${u.name}: ${s.cats[c]}`, checked: !!(acc.get(u.id) && acc.get(u.id).has(c)),
          onchange: (e) => { const set = acc.get(u.id) || new Set(); if (e.target.checked) set.add(c); else set.delete(c); acc.set(u.id, set); } }))))),
        !shown.length ? h('tr', h('td', { colspan: cats.length + 1 }, h('span.muted.small', 'Busca arriba a la persona para darle acceso a algún tipo.'))) : null)));
  };
  filter.oninput = drawPeople;
  resp.onchange = drawPeople;
  const dehuOpts = h('div.stack.of-sub');
  const boeOpts = h('div.stack.of-sub');
  const sync = () => {
    dehu.disabled = !s.cert && !dehu.checked;
    auto.disabled = ro.checked; if (ro.checked) auto.checked = false;
    dehuOpts.hidden = !dehu.checked; boeOpts.hidden = !boe.checked;
  };
  dehu.onchange = sync; boe.onchange = sync; ro.onchange = sync;
  dehuOpts.append(
    h('div.two-col', fld('Entorno', env), fld('Consultar', every)),
    h('label.check', ro, h('strong', '🔒 Solo consultar (modo pruebas)'), ' — el ERP mira y avisa, pero no abre nunca ninguna notificación: en la DEHú siguen pendientes como estaban'),
    h('label.check', auto, 'Abrir solas las notificaciones de Tráfico y guardarlas como multa en el vehículo'),
    h('div.mbx-note', '⚖️ Abrir una notificación en la DEHú la da por NOTIFICADA: desde ese momento corren los plazos (pagar con reducción, identificar al conductor, recurrir). Si nadie la abre en 10 días naturales, se entiende rechazada y el procedimiento sigue igualmente. Por eso, salvo lo de Tráfico si lo marcas, el ERP solo avisa y es una persona quien decide abrirla.'));
  boeOpts.append(fld('Buscar también', terms, `Siempre se busca el NIF ${s.cert && s.cert.nif ? s.cert.nif : s.company_cif || '(pon el CIF en la ficha de la empresa)'}. El BOE solo deja buscar en los 3 últimos meses; se mira dos veces al día.`));

  const body = () => ({ dehu: dehu.checked, dehu_env: env.value, interval_h: Number(every.value), auto_open: auto.checked, boe: boe.checked, terms: terms.value,
    read_only: ro.checked, user_id: resp.value ? Number(resp.value) : null,
    access: Object.fromEntries([...acc].filter(([, v]) => v.size).map(([k, v]) => [k, [...v]])) });
  const save = async () => { s = await api(`/oficial/config/${company.id}`, { method: 'PUT', body: body() }); return s; };
  const status = (label, at, err) => (at ? h('div.small', { class: err ? 'of-warn' : 'muted' }, `${label}: ${err ? `⚠ ${err}` : `✔ última consulta ${fmtDateTime(at)}`}`) : null);

  const m = modal({ title: `📮 Notificaciones oficiales · ${company.name}`, size: 'lg', content: h('div.stack.of-cfg',
    h('p.muted', 'El ERP consulta las notificaciones de la empresa en la DEHú (con su certificado digital) y busca su NIF en el Tablón Edictal del BOE, donde se publican las que no se han podido entregar (multas, sanciones, embargos…). Avisa en la campana y, si es una multa, la puede guardar en el vehículo.'),
    h('section.of-sec', h('h3', '1. Certificado digital de la empresa'), certBox,
      h('div.row.of-up', fld('Archivo .p12 / .pfx', file), fld('Contraseña', pass), upload),
      h('div.mbx-note', '🔒 La clave privada se guarda cifrada en el servidor y la contraseña no se guarda. Vale un certificado de representante de persona jurídica o el sello de la entidad. Nunca mandes el certificado ni su contraseña por chat o correo.')),
    h('section.of-sec', h('h3', '2. Qué consultar'),
      h('label.check', dehu, h('strong', 'DEHú'), ' — notificaciones y comunicaciones de todas las Administraciones (DGT, Agencia Tributaria, Seguridad Social, ayuntamientos adheridos…)'),
      dehuOpts,
      h('label.check', boe, h('strong', 'BOE · Tablón Edictal Único'), ' — anuncios de notificaciones que no se pudieron entregar'),
      boeOpts),
    h('section.of-sec', h('h3', '3. Quién ve cada tipo'),
      fld('Responsable', resp, 'Lo ve todo, recibe todos los avisos y, con sus permisos, se guardan las multas en Documentos del vehículo.'),
      fld('Personas y tipos', h('div', filter, list), 'Cada persona solo ve (y solo recibe aviso de) los tipos marcados. Por ejemplo, quien lleva los vehículos: solo 🚗 Tráfico. El tipo lo pone el ERP por el organismo y el texto; el responsable lo puede cambiar si se equivoca.')),
    h('section.of-sec', h('h3', 'Requisitos'),
      h('ul.small.of-req',
        h('li', 'Para la DEHú por servicio web, la empresa tiene que darse de alta como «Gran Destinatario» en dehu.redsara.es (apartado Gran Destinatario, con firma de la declaración responsable) con el mismo NIF del certificado.'),
        h('li', 'El servidor necesita salida a Internet a ', h('code', 'gd-dehuws.redsara.es'), ' (o ', h('code', 'se-gd-dehuws.redsara.es'), ' para pruebas) y a ', h('code', 'www.boe.es'), '.'),
        h('li', 'Para comprobar que el NIF sale de verdad en el anuncio del BOE, el servidor usa pdftotext (paquete poppler-utils) o el lector de documentos.')),
      status('DEHú', s.last_dehu_at, s.last_dehu_error), status('BOE', s.last_boe_at, s.last_boe_error))),
  footer: [h('button.btn', { onclick: async (ev) => {
    const b = ev.currentTarget; b.disabled = true;
    try {
      await save();
      const r = await api(`/oficial/check/${company.id}`, { method: 'POST', busy: 'Consultando…' });
      const msg = [r.dehu ? (r.dehu.error ? `DEHú: ⚠ ${r.dehu.error}` : `DEHú: ${r.dehu.found} pendiente${r.dehu.found === 1 ? '' : 's'} (${r.dehu.new} nueva${r.dehu.new === 1 ? '' : 's'})`) : null,
        r.boe ? (r.boe.error ? `BOE: ⚠ ${r.boe.error}` : `BOE: ${r.boe.new} anuncio${r.boe.new === 1 ? '' : 's'} nuevo${r.boe.new === 1 ? '' : 's'}`) : null].filter(Boolean).join(' · ');
      toast(msg, (r.dehu && r.dehu.error) || (r.boe && r.boe.error) ? 'error' : 'ok');
    } catch (e) { toastErr(e); } finally { b.disabled = false; }
  } }, '🔄 Guardar y consultar ahora'), h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'),
  h('button.btn.primary', { onclick: async () => { try { await save(); toast('Guardado', 'ok'); m.close(); if (after) after(); } catch (e) { toastErr(e); } } }, 'Guardar')] });
  drawCert(); drawPeople(); sync();
}

// ---------- bandeja ----------
const flt = { company: '', source: '', state: 'pendientes', cat: '', q: '' };
const SRC = { dehu: { label: 'DEHú', ico: '📮' }, boe: { label: 'BOE', ico: '📰' } };
const STATE = {
  pendiente: ['Pendiente', 'warn'], abierta: ['Abierta', 'ok'], caducada: ['Caducada', 'danger'], fuera: ['Abierta por otra vía', ''], descartado: ['Descartado', ''],
};
const day = 86400e3;

function deadline(n) {
  if (n.source !== 'dehu' || n.state !== 'pendiente' || !n.expires_at) return null;
  const left = Math.ceil((new Date(n.expires_at) - Date.now()) / day);
  return h('span.chip', { class: left <= 2 ? 'danger' : left <= 5 ? 'warn' : '' , title: `Hasta el ${fmtDate(String(new Date(n.expires_at).toISOString()))} para abrirla` },
    left <= 0 ? 'Último día' : `${left} día${left === 1 ? '' : 's'} para abrirla`);
}

export async function renderOficial(root) {
  // como en Roles: a la izquierda buscar y filtrar (estado, origen, tipo, empresa); a la derecha la cabecera, las empresas y las notificaciones
  const list = h('div.of-list', { 'aria-live': 'polite' });
  const head = h('div.page-head', h('div.title', h('div', h('h1', 'Notificaciones oficiales'),
    h('div.muted.small', 'DEHú y Tablón Edictal del BOE de tus empresas: lo que llega, los plazos y lo que se ha hecho con cada una'))));
  const q = h('input.rl-search', { type: 'search', placeholder: 'Buscar organismo, concepto, expediente…', value: flt.q, 'aria-label': 'Buscar' });
  let t = null; q.oninput = () => { clearTimeout(t); t = setTimeout(() => { flt.q = q.value; load(); }, 300); };
  if (flt.state === 'trafico') { flt.state = 'pendientes'; flt.cat = 'trafico'; }
  const side = h('div.of-side');
  const headCard = h('div.card.rl-card.rl-headcard.of-headcard');
  const cosCard = h('div.card.rl-card.of-coscard');
  clear(root, head, h('div.rl-layout.of-layout', h('aside.rl-list.of-filters', q, side), h('section.rl-editor', headCard, cosCard, h('div.of-listwrap', list))));

  const STATES = [['pendientes', 'Por revisar', '📥', 'Lo que falta mirar'], ['todas', 'Todas', '🗂', 'También las revisadas'], ['descartados', 'Descartados', '🗑', 'Anuncios que no eran de la empresa']];
  const SOURCES = [['', 'DEHú y BOE', '📮', 'Las dos fuentes'], ['dehu', 'DEHú', '📮', 'Dirección Electrónica Habilitada única'], ['boe', 'BOE', '📰', 'Tablón Edictal Único']];
  const item = (on, ico, title, sub, n, go) => h('button.rl-item', { type: 'button', class: on ? 'on' : '', 'aria-pressed': String(on), onclick: go },
    h('span.rl-av.of-av', { 'aria-hidden': 'true' }, ico), h('span.rl-it', h('strong', title), sub ? h('span', sub) : null), n != null ? h('span.sec-n', { class: n ? 'alert' : 'zero' }, String(n)) : null);
  const set = (k, v) => () => { flt[k] = v; load(); };

  async function load(msg) {
    let d;
    list.classList.add('loading');
    try { d = await api(`/oficial/notices?${new URLSearchParams(flt)}`); } catch (e) { clear(list, h('p.muted', e.message)); return; } finally { list.classList.remove('loading'); }
    if (state.me.oficial) state.me.oficial.pending = d.pending;
    const cats = Object.entries(d.cats || {});
    clear(side,
      h('div.ad-group', 'Estado'), STATES.map(([v, l, i, sub]) => item(flt.state === v, i, l, sub, v === 'pendientes' ? d.pending : null, set('state', v))),
      h('div.ad-group', 'Origen'), SOURCES.map(([v, l, i, sub]) => item(flt.source === v, i, l, sub, null, set('source', v))),
      cats.length > 1 ? [h('div.ad-group', 'Tipo'), item(!flt.cat, '🏷', 'Todos los tipos', null, null, set('cat', '')),
        cats.map(([k, l]) => item(flt.cat === k, CAT_ICO[k], l, null, null, set('cat', k)))] : null,
      d.companies.length > 1 ? [h('div.ad-group', 'Empresa'), item(!flt.company, '🏢', 'Todas las empresas', null, null, set('company', '')),
        d.companies.map((c) => item(String(c.id) === String(flt.company), '🏢', c.name, [c.dehu ? 'DEHú' : null, c.boe ? 'BOE' : null].filter(Boolean).join(' · ') || 'Sin consultas', null, set('company', String(c.id))))] : null);
    // cabecera: qué se está viendo
    const st = STATES.find(([v]) => v === flt.state) || STATES[0];
    const co = d.companies.find((c) => String(c.id) === String(flt.company));
    clear(headCard, h('div.rl-head', h('span.rl-av.big.of-av', { 'aria-hidden': 'true' }, st[2]),
      h('div.rl-head-t', h('h2.ad-title', st[1]), h('span.muted', `${d.rows.length} notificaci${d.rows.length === 1 ? 'ón' : 'ones'}${co ? ` de ${co.name}` : ''}`)),
      h('div.rl-head-a', flt.source ? h('span.chip', `${SRC[flt.source].ico} ${SRC[flt.source].label}`) : null, flt.cat ? h('span.chip', `${CAT_ICO[flt.cat]} ${CAT_SHORT[flt.cat]}`) : null,
        flt.q ? h('span.chip', `🔍 «${flt.q}»`) : null)));
    // empresas: estado de la consulta y «Consultar»
    const shown = co ? [co] : d.companies;
    clear(cosCard, h('h2.ad-h', shown.length === 1 ? 'Consulta de la empresa' : 'Consulta de las empresas'), h('div.rl-opts.of-cos2', shown.map((c) => h('div.rl-opt.of-co2',
      h('span.rl-opt-ico', { 'aria-hidden': 'true' }, '🏢'),
      h('div.rl-opt-t', h('strong', c.name),
        h('span', c.dehu ? h('span', { class: c.last_dehu_error ? 'of-warn' : '', title: c.last_dehu_error || '' }, `📮 DEHú ${c.last_dehu_error ? '⚠ error' : c.last_dehu_at ? fmtDateTime(c.last_dehu_at) : 'sin consultar'}`) : null,
          c.dehu && c.boe ? ' · ' : null,
          c.boe ? h('span', { class: c.last_boe_error ? 'of-warn' : '', title: c.last_boe_error || '' }, `📰 BOE ${c.last_boe_error ? '⚠ error' : c.last_boe_at ? fmtDateTime(c.last_boe_at) : 'sin consultar'}`) : null),
        h('div.sec-chips', c.dehu && c.read_only ? h('span.chip', { title: 'Modo solo consultar: el ERP no abre ninguna notificación' }, '🔒 Solo consultar') : null,
          !c.full ? h('span.chip', { title: 'Los tipos que puedes ver en esta empresa' }, `Ves: ${c.cats.map((k) => `${CAT_ICO[k]} ${CAT_SHORT[k]}`).join(', ')}`) : null)),
      h('button.btn.sm', { title: 'Consultar ahora la DEHú y el BOE de esta empresa', onclick: async (ev) => {
        const b = ev.currentTarget; b.disabled = true;
        try {
          const r = await api(`/oficial/check/${c.id}`, { method: 'POST', busy: 'Consultando…' });
          const err = (r.dehu && r.dehu.error) || (r.boe && r.boe.error);
          if (err) toast(err, 'error'); else toast(`Consultado: ${(r.dehu ? r.dehu.new : 0) + (r.boe ? r.boe.new : 0)} nueva(s)`, 'ok');
          load();
        } catch (e) { toastErr(e); } finally { b.disabled = false; }
      } }, '🔄 Consultar')))));
    if (!d.rows.length) {
      clear(list, h('div.card.empty', h('div.big', flt.state === 'pendientes' ? '✅' : '📭'), h('p', flt.state === 'pendientes' ? 'No hay notificaciones por revisar.' : 'No hay nada con estos filtros.')));
    } else clear(list, d.rows.map((n) => row(n)));
    if (msg) announce(msg);
  }

  function row(n) {
    const [stLabel, stCls] = STATE[n.state] || [n.state, ''];
    // ev puede ser el evento o directamente el botón (tras una confirmación, ev.currentTarget ya es null)
    const act = async (ev, url, body, okMsg) => {
      const b = ev && ev.nodeType === 1 ? ev : ev && (ev.currentTarget || ev.target && ev.target.closest('button')); if (b) b.disabled = true;
      try { const r = await api(url, { method: 'POST', body: body || {}, busy: 'Un momento…' }); toast(r.result || okMsg, 'ok'); load(okMsg); } catch (e) { toastErr(e); if (b) b.disabled = false; }
    };
    const done = !!n.done_at;
    const el = h('article.of-item', { class: `${n.source} ${done ? 'done' : ''} ${n.state === 'pendiente' && !done ? 'todo' : ''}` },
      h('div.of-src', { title: SRC[n.source].label }, h('span', { 'aria-hidden': 'true' }, SRC[n.source].ico), h('small', SRC[n.source].label)),
      h('div.of-main',
        h('div.of-top',
          h('strong.of-org', n.organismo || 'Administración'),
          n.category ? h(n.can_edit ? 'button.chip.sm.of-cat' : 'span.chip.sm', { title: n.can_edit ? 'Tipo de notificación (quién la ve): pulsa para cambiarlo' : 'Tipo de notificación',
            onclick: n.can_edit ? () => changeCat(n) : undefined }, `${CAT_ICO[n.category] || ''} ${CAT_SHORT[n.category] || n.category}`) : null,
          h('span.chip.sm', { class: stCls }, stLabel), deadline(n),
          done ? h('span.chip.sm.ok', { title: `Revisada por ${n.done_by_name || ''} el ${fmtDateTime(n.done_at)}` }, '✓ Revisada') : null),
        h('div.of-concept', n.concepto || ''),
        n.descripcion ? h('div.small.muted', n.descripcion) : null,
        h('div.small.muted', [
          n.company_name,
          n.source === 'boe' ? `Publicado el ${fmtDate(String(n.published_at).slice(0, 10))} · ${n.ext_id}` : `Puesta a disposición ${fmtDateTime(n.published_at)}`,
          n.kind === 'comunicacion' ? 'Comunicación (sin efectos de notificación)' : null,
          n.opened_at ? `Abierta ${fmtDateTime(n.opened_at)}${n.opened_by_name ? ` por ${n.opened_by_name}` : ''}` : null,
          n.acuse_csv ? `CSV del acuse: ${n.acuse_csv}` : null,
        ].filter(Boolean).join(' · ')),
        n.result ? h('div.small.of-result', n.result) : null),
      h('div.of-acts',
        n.source === 'dehu' && n.state === 'pendiente' && n.read_only ? h('span.small.muted.of-ro', { title: 'La empresa está en modo «solo consultar»: el ERP no abre notificaciones. Se puede abrir en dehu.redsara.es.' }, '🔒 Solo consultar') : null,
        n.source === 'dehu' && n.state === 'pendiente' && !n.read_only ? h('button.btn.sm.primary', { onclick: async (ev) => {
          const btn = ev.currentTarget;
          const ok = await confirmDlg(h('div.stack', h('p', h('strong', 'Al abrirla, la notificación queda practicada (notificada) a todos los efectos.')),
            h('p', 'Desde hoy empiezan a contar los plazos para pagar, identificar al conductor o recurrir. Queda registrado quién la ha abierto.'),
            h('p.muted.small', `${n.organismo}: ${n.concepto}`)), { ok: 'Abrir y darme por notificado', title: 'Abrir notificación de la DEHú' });
          if (ok) act(btn, `/oficial/notices/${n.id}/open`, null, 'Notificación abierta');
        } }, '📂 Abrir') : null,
        n.source === 'dehu' && ['fuera', 'caducada'].includes(n.state) && !n.has_file ? h('button.btn.sm', { title: 'Descarga el documento de la DEHú. No cambia nada allí: ya estaba realizada.',
          onclick: (ev) => act(ev, `/oficial/notices/${n.id}/realizada`, null, 'Documento traído de la DEHú') }, '📥 Traer documento') : null,
        n.has_file ? h('a.btn.sm', { href: `/api/oficial/notices/${n.id}/file`, target: '_blank', rel: 'noopener' }, n.source === 'boe' ? '📄 Ver anuncio' : '📄 Documento') : null,
        n.has_acuse ? h('a.btn.sm.ghost', { href: `/api/oficial/notices/${n.id}/acuse`, target: '_blank', rel: 'noopener' }, '🧾 Acuse') : null,
        n.links.filter((l) => /^https:\/\//.test(l.link || '')).map((l) => h('a.btn.sm.ghost', { href: l.link, target: '_blank', rel: 'noopener noreferrer' }, `🔗 ${l.name || 'Enlace'}`)),
        n.link_app && n.link_record ? h('button.btn.sm', { onclick: () => {
          try { sessionStorage.setItem('openRec', JSON.stringify({ app: n.link_app, id: n.link_record })); } catch { /* nada */ }
          location.hash = '#/app/' + n.link_app;
        } }, '🚗 Ver multa') : n.has_file && n.source === 'dehu' && ['abierta', 'fuera', 'caducada'].includes(n.state) ? h('button.btn.sm', { title: 'Leer la multa y guardarla en Documentos del vehículo', onclick: (ev) => act(ev, `/oficial/notices/${n.id}/multa`, null, 'Guardada como multa') }, '🚗 Guardar como multa') : null,
        n.state !== 'descartado' ? h('button.btn.sm.ghost', { onclick: (ev) => act(ev, `/oficial/notices/${n.id}/done`, { done: !done }, done ? 'Vuelve a estar por revisar' : 'Marcada como revisada') }, done ? '↩ Por revisar' : '✓ Revisada') : null));
    return el;
  }
  function changeCat(n) {
    const m = modal({ title: 'Tipo de notificación', content: h('div.stack',
      h('p.muted.small', 'Según el tipo, la ven unas personas u otras (y solo a ellas les llega el aviso).'),
      h('div.of-cats', Object.entries(CAT_SHORT).map(([k, l]) => h('button.btn', { class: n.category === k ? 'primary' : '', onclick: async () => {
        try { await api(`/oficial/notices/${n.id}/category`, { method: 'POST', body: { category: k } }); m.close(); toast(`Tipo: ${l}`, 'ok'); load(); } catch (e) { toastErr(e); }
      } }, `${CAT_ICO[k]} ${l}`)))) });
  }
  await load();
}
