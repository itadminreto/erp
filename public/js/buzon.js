// Lectura del correo (solo super admin): la conexión de cada empresa con Microsoft 365 / Google Workspace y, en cada
// usuario, sus buzones con las reglas («si llega de… con asunto… y un PDF → guarda la multa en su vehículo…»).
import { api, h, clear, toast, toastErr, modal, confirmDlg, promptDlg, fmtDateTime } from './core.js';

const MASK = '••••••••';
const PLANTILLAS = {
  multa: { name: 'Multas de tráfico', match_subject: 'multa, denuncia, sanción, sancionador, infracción', action: 'multa', need_pdf: true },
  itv: { name: 'Informes de la ITV', match_subject: 'ITV, inspección técnica', action: 'itv', need_pdf: true },
  poliza: { name: 'Pólizas de seguro', match_subject: 'póliza, seguro, renovación', action: 'poliza', need_pdf: true },
  proveedor: { name: 'Documentos de proveedores', action: 'proveedor', need_pdf: true, target: { missing: 'ask', only_invoices: false } },
  adjunto: { name: 'Adjunto a una ficha', match_text: 'factura', action: 'adjunto', need_pdf: true, target: { find: 'from', only_pdf: true, tipo: 'Factura' } },
  aviso: { name: 'Aviso', action: 'aviso' },
};
const ICON = { multa: '🚨', itv: '🔧', poliza: '🛡', proveedor: '📄', adjunto: '📎', aviso: '🔔' };
const ago = (s) => {
  if (!s) return 'nunca';
  const d = new Date(String(s).replace(' ', 'T') + 'Z'); const m = Math.round((Date.now() - d) / 60000);
  return m < 1 ? 'ahora mismo' : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : fmtDateTime(s);
};

/** Conexión de una empresa con su correo (Microsoft 365 o Google Workspace). */
export async function mailConnectDialog(r, after) {
  let s;
  try { s = await api(`/admin/mail/connect/${r.id}`); } catch (e) { toastErr(e); return; }
  const prov = h('select', { 'aria-label': 'Correo de la empresa' }, h('option', { value: '' }, '— Sin conexión —'),
    h('option', { value: 'm365', selected: s.provider === 'm365' }, 'Microsoft 365 (Outlook / Exchange Online)'),
    h('option', { value: 'google', selected: s.provider === 'google' }, 'Google Workspace (Gmail)'));
  const tenant = h('input', { value: s.tenant_id, placeholder: '72f988bf-86f1-41af-91ab-2d7cd011db47 o empresa.onmicrosoft.com', autocomplete: 'off' });
  const client = h('input', { value: s.provider === 'm365' ? s.client_id : '', placeholder: '1b2c3d4e-0000-0000-0000-000000000000', autocomplete: 'off' });
  const secret = h('input', { type: 'password', value: s.provider === 'm365' ? s.secret : '', autocomplete: 'new-password' });
  const json = h('textarea', { rows: 5, placeholder: s.provider === 'google' && s.secret ? 'Guardada. Déjalo vacío para no cambiarla.' : '{ "type": "service_account", "client_email": "…", "private_key": "-----BEGIN PRIVATE KEY-----…" }', spellcheck: false, style: { fontFamily: 'monospace', fontSize: '12px' } });
  const every = h('select', [2, 5, 10, 15, 30, 60].map((n) => h('option', { value: n, selected: Number(s.interval_min) === n }, `Cada ${n} minutos`)));
  const active = h('input', { type: 'checkbox', checked: s.active !== false });
  const fld = (l, el, help) => h('div.field', h('label', l), el, help ? h('div.help', help) : null);
  const steps = (title, list) => h('details.mbx-how', h('summary', title), h('ol', list.map((x) => h('li', x))));
  const ms = h('div.stack',
    h('div.two-col', fld('Id. de directorio (inquilino / tenant)', tenant), fld('Id. de la aplicación (cliente)', client)),
    fld('Secreto de la aplicación (el «Valor»)', secret, s.provider === 'm365' && s.secret ? 'Guardado. Déjalo así para no cambiarlo.' : 'Se guarda cifrado. Caduca (6, 12 o 24 meses): ponte un recordatorio para renovarlo.'),
    steps('¿Cómo se prepara en Microsoft 365? (lo hace quien administra vuestro Microsoft 365)', [
      'En entra.microsoft.com › Aplicaciones › Registros de aplicaciones › «Nuevo registro». Nombre: «ERP». Solo cuentas de esta organización.',
      'En «Permisos de API» › Agregar un permiso › Microsoft Graph › Permisos de la aplicación › «Mail.Read». Después, «Conceder consentimiento de administrador».',
      'En «Certificados y secretos» › «Nuevo secreto de cliente». Copia el «Valor» (solo se ve una vez) y pégalo arriba.',
      'En «Información general» copia el «Id. de aplicación (cliente)» y el «Id. de directorio (inquilino)».',
      'Recomendado: limita a qué buzones puede entrar el ERP con una directiva de acceso de Exchange (New-ApplicationAccessPolicy con un grupo que tenga solo esos buzones). Si no, podría leer cualquier buzón de la organización.',
    ]));
  const gg = h('div.stack',
    s.client_email ? h('div.mbx-ok', `✔ Cuenta de servicio guardada: ${s.client_email}`) : null,
    fld('Clave de la cuenta de servicio (archivo JSON)', json, 'Abre el archivo .json descargado, copia todo su contenido y pégalo aquí. Se guarda cifrado.'),
    steps('¿Cómo se prepara en Google Workspace? (lo hace quien administra vuestro Google Workspace)', [
      'En console.cloud.google.com crea un proyecto (p. ej. «ERP») y activa la «Gmail API».',
      'En IAM y administración › Cuentas de servicio › «Crear cuenta de servicio». Después, en su pestaña «Claves» › Agregar clave › JSON: se descarga un archivo.',
      'En admin.google.com › Seguridad › Acceso y control de datos › Controles de API › «Delegación de todo el dominio» › Añadir: el «ID de cliente» de la cuenta de servicio con el permiso https://www.googleapis.com/auth/gmail.readonly',
      'Pega arriba el contenido del archivo JSON.',
    ]));
  const show = () => { ms.hidden = prov.value !== 'm365'; gg.hidden = prov.value !== 'google'; common.hidden = !prov.value; };
  const testTo = h('input', { type: 'email', placeholder: 'Un buzón para probar (p. ej. multas@tuempresa.org)' });
  const common = h('div.stack',
    h('div.two-col', fld('Revisar los buzones', every), h('div.field', h('label', 'Estado'), h('label.check', active, 'Activa (si la quitas, se dejan de revisar los buzones de esta empresa)'))),
    h('div.mbx-note', '🔒 El ERP solo LEE el correo: no borra, no mueve y no marca nada como leído. Las claves no se pegan nunca en un chat ni en un correo.',
      h('br'), '🌐 El servidor del ERP necesita salida a Internet a ', h('code', 'login.microsoftonline.com'), ' y ', h('code', 'graph.microsoft.com'), ' (Microsoft) o a ',
      h('code', 'oauth2.googleapis.com'), ' y ', h('code', 'gmail.googleapis.com'), ' (Google).'),
    h('div.row', { style: { gap: '8px', alignItems: 'flex-end' } }, h('div.field.grow', { style: { margin: 0 } }, h('label', 'Probar la conexión'), testTo),
      h('button.btn', { type: 'button', onclick: async (ev) => {
        const b = ev.currentTarget; b.disabled = true;
        try {
          await save();
          const t = await api(`/admin/mail/connect/${r.id}/test`, { method: 'POST', body: { address: testTo.value }, busy: 'Conectando…' });
          toast(`✔ Conexión correcta con ${t.provider}: ${t.count}${t.more ? ' o más' : ''} correo${t.count === 1 ? '' : 's'} en la bandeja de entrada de los últimos 7 días`, 'ok');
        } catch (e) { toastErr(e); } finally { b.disabled = false; }
      } }, '🔌 Guardar y probar')));
  const body = () => ({ provider: prov.value, tenant_id: tenant.value, client_id: client.value, secret: prov.value === 'm365' ? secret.value : (json.value.trim() || MASK),
    interval_min: Number(every.value), active: active.checked });
  const save = async () => { const v = await api(`/admin/mail/connect/${r.id}`, { method: 'PUT', body: body() }); s = v; if (v.provider === 'm365') secret.value = v.secret; json.value = ''; return v; };
  prov.onchange = show;
  const m = modal({ title: `📬 Lectura del correo · ${r.name}`, size: 'lg', content: h('div.stack.mbx',
    h('p.muted', 'Conecta el ERP con el correo de la empresa para que lea los buzones que se elijan en cada usuario (Administración › Usuarios › 📬 Correo) y haga lo que digan sus reglas: guardar una multa en su vehículo, poner los datos de la ITV o del seguro en la ficha, o avisar.'),
    fld('Correo de la empresa', prov), ms, gg, common),
  footer: [s.provider ? h('button.btn.ghost', { onclick: async () => {
    if (!(await confirmDlg(`¿Quitar la conexión con el correo de ${r.name}? Se dejan de revisar sus buzones (las reglas se conservan).`, { danger: true, ok: 'Quitar' }))) return;
    try { await api(`/admin/mail/connect/${r.id}`, { method: 'PUT', body: { provider: '' } }); toast('Conexión quitada', 'ok'); m.close(); if (after) after(); } catch (e) { toastErr(e); }
  } }, 'Quitar conexión') : null, h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'),
  h('button.btn.primary', { onclick: async () => { try { await save(); toast('Conexión guardada', 'ok'); m.close(); if (after) after(); } catch (e) { toastErr(e); } } }, 'Guardar')] });
  show();
}

/** Editor de una regla (nueva: rule = plantilla). */
async function ruleDialog(box, rule, actions, done) {
  let people = { items: [], owner: '' };
  try { people = await api(`/admin/mail/boxes/${box.id}/people`); } catch { /* sin lista */ }
  const r = rule || {};
  const inp = (k, ph) => h('input', { value: r[k] || '', placeholder: ph });
  const f = {
    name: inp('name', 'p. ej. Multas de la DGT'),
    from: inp('match_from', 'p. ej. dgt.es, multas@ayuntamiento.es'), subject: inp('match_subject', 'p. ej. multa, denuncia'), text: inp('match_text', 'p. ej. expediente sancionador'),
    pdf: h('input', { type: 'checkbox', checked: !!r.need_pdf }),
    action: h('select', Object.entries(actions).map(([k, l]) => h('option', { value: k, selected: r.action === k }, `${ICON[k] || ''} ${l}`))),
    active: h('input', { type: 'checkbox', checked: r.active !== false }),
  };
  const sel = new Set((r.notify_users || []).map(Number));
  const who = h('div.mbx-people', people.items.filter((p) => p.id !== box.user_id).map((p) => h('label.check', h('input', { type: 'checkbox', checked: sel.has(p.id), onchange: (e) => (e.target.checked ? sel.add(p.id) : sel.delete(p.id)) }), p.name)));
  const pdfHint = h('div.help');
  // «Guardar el adjunto en una ficha»: aplicación, cómo se busca la ficha y dónde va dentro
  const t0 = { ...(r.target || {}) };
  let targets = { apps: [], find: {} };
  try { targets = await api('/admin/mail/targets'); } catch { /* sin lista */ }
  if (!t0.app_id) { const pr = targets.apps.find((a) => /proveed/i.test(`${a.key} ${a.name}`)); if (pr) t0.app_id = pr.id; }
  const tg = {
    app: h('select', h('option', { value: '' }, '— Elige la aplicación —'), targets.apps.map((a) => h('option', { value: a.id, selected: Number(t0.app_id) === a.id }, a.name))),
    find: h('select', Object.entries(targets.find).map(([k, l]) => h('option', { value: k, selected: (t0.find || 'from') === k }, l))),
    dest: h('select'), tipo: h('select'), tipoFree: h('input', { placeholder: 'p. ej. Factura' }),
    rec: h('select'), recQ: h('input', { type: 'search', placeholder: 'Buscar la ficha…' }),
    onlyPdf: h('input', { type: 'checkbox', checked: t0.only_pdf !== false }),
  };
  const findHelp = h('div.help'); const tipoWrap = h('div.field', h('label', 'Tipo de documento'), tg.tipo, tg.tipoFree, h('div.help', 'Lo que se pone en el tipo del documento (p. ej. «Factura», «Albarán», «Presupuesto»).'));
  const recWrap = h('div.field', h('label', 'Ficha'), h('div.row', { style: { gap: '6px' } }, tg.recQ, tg.rec));
  const appOf = () => targets.apps.find((a) => a.id === Number(tg.app.value));
  const fillRecs = async () => {
    const a = appOf(); if (!a || tg.find.value !== 'fixed') return;
    let d = { items: [] }; try { d = await api(`/admin/mail/targets/${a.id}/records?q=${encodeURIComponent(tg.recQ.value)}`); } catch { /* nada */ }
    const keep = tg.rec.value || String(t0.record_id || '');
    clear(tg.rec, h('option', { value: '' }, d.items.length ? '— Elige —' : 'No hay fichas'), d.items.map((x) => h('option', { value: x.id, selected: String(x.id) === keep }, `${x.title || `#${x.number || x.id}`} · ${x.company}`)));
  };
  tg.recQ.oninput = () => { clearTimeout(tg.recQ._t); tg.recQ._t = setTimeout(fillRecs, 300); };
  const syncTarget = (first) => {
    const a = appOf();
    const curDest = first ? t0.dest : tg.dest.value;
    clear(tg.dest, (a ? a.dests : []).map((d) => h('option', { value: d.id, selected: d.id === curDest }, d.label)));
    const d = a && a.dests.find((x) => x.id === tg.dest.value);
    const curTipo = first ? t0.tipo || '' : tg.tipo.value || tg.tipoFree.value;
    const isChild = !!(d && d.id.startsWith('child:'));
    tipoWrap.hidden = !isChild;
    if (d && d.tipos.length) {
      tg.tipo.hidden = false; tg.tipoFree.hidden = true;
      clear(tg.tipo, h('option', { value: '' }, '— Sin tipo —'), d.tipos.map((x) => h('option', { value: x, selected: x.toLowerCase() === String(curTipo).toLowerCase() }, x)));
    } else { tg.tipo.hidden = true; clear(tg.tipo); tg.tipoFree.hidden = false; tg.tipoFree.value = curTipo; }
    recWrap.hidden = tg.find.value !== 'fixed';
    findHelp.textContent = { from: `Busca en ${a ? a.name : 'la aplicación'} la ficha que tenga en su campo de correo la dirección del remitente (o, si no, una de su mismo dominio; no vale con gmail, hotmail…).${a && !a.has_email ? ' ⚠ Esta aplicación no tiene campo de correo.' : ''}`,
      nif: `Lee el PDF y el correo, y busca la ficha con ese CIF / NIF (sin contar el de tus empresas, que sale en todas las facturas).${a && !a.has_nif ? ' ⚠ Esta aplicación no tiene campo de CIF / NIF.' : ''}`,
      fixed: 'Todos los adjuntos van a la misma ficha.' }[tg.find.value] || '';
    if (tg.find.value === 'fixed') fillRecs();
  };
  tg.app.onchange = () => syncTarget(false); tg.dest.onchange = () => syncTarget(false); tg.find.onchange = () => syncTarget(false);
  const targetBox = h('div.stack.mbx-target',
    h('div.field', h('label', 'Aplicación'), tg.app, targets.apps.length ? null : h('div.help', 'Ninguna aplicación tiene un apartado de documentos ni un campo de archivos.')),
    h('div.field', h('label', 'En qué ficha'), tg.find, findHelp), recWrap,
    h('div.field', h('label', 'Dónde se guarda'), tg.dest), tipoWrap,
    h('label.check', tg.onlyPdf, 'Solo los PDF (si no, también imágenes y documentos de Word / Excel; las imágenes pequeñas, como logos y firmas, nunca)'));
  syncTarget(true);
  // «Facturas y documentos → su proveedor»: qué hacer si el proveedor no está y si solo facturas
  const p0 = r.action === 'proveedor' ? { ...(r.target || {}) } : { missing: 'ask' };
  const pv = {
    missing: h('select', h('option', { value: 'ask', selected: p0.missing !== 'create' }, 'Preguntarme: me deja un aviso para darlo de alta (o guardarlo en otro) o descartarlo'),
      h('option', { value: 'create', selected: p0.missing === 'create' }, 'Darlo de alta solo con los datos del documento (nombre, CIF, correo…)')),
    onlyInv: h('input', { type: 'checkbox', checked: !!p0.only_invoices }),
  };
  const provBox = h('div.stack.mbx-target',
    h('p.small', 'Lee cada PDF (y las fotos, si está instalado el lector de documentos), reconoce qué es (factura, factura rectificativa, albarán, presupuesto, pedido, contrato, recibo u otro), a qué empresa va dirigido (su CIF o su nombre en el documento; si no, la del buzón) y de qué proveedor es (su CIF o, si no, el correo del remitente o su dominio). Lo guarda en Proveedores › Documentos de esa empresa, con el tipo, el número, la fecha y el importe.'),
    h('div.field', h('label', 'Si el proveedor no está en Proveedores'), pv.missing),
    h('label.check', pv.onlyInv, 'Solo las facturas (el resto de documentos no se guardan)'));
  const sync = () => {
    const reads = ['multa', 'itv', 'poliza'].includes(f.action.value);
    f.pdf.disabled = reads; if (reads) f.pdf.checked = true;
    pdfHint.textContent = { multa: 'Lee el PDF de la multa, busca el vehículo por la matrícula y la guarda en sus Documentos, con su PDF: llega el aviso «Multa» a los usuarios de su centro.',
      itv: 'Lee el PDF del informe y pone en la ficha del vehículo la próxima ITV, la fecha, el resultado y los km (solo si son más nuevos: nunca hacia atrás). El PDF va a sus Documentos.',
      poliza: 'Lee el PDF de la póliza y, si vence más tarde que la que tiene la ficha, pone la aseguradora, el nº de póliza, el importe y las fechas. El PDF va a sus Documentos.',
      proveedor: 'Cada documento adjunto va a su proveedor y a la empresa a la que va dirigido.',
      adjunto: 'Guarda los adjuntos del correo en la ficha que elijas abajo, por ejemplo la factura en la ficha del proveedor que la envía. Si no encuentra la ficha, te avisa y no guarda nada.',
      aviso: 'Solo avisa en la campana de que ha llegado ese correo (de quién y el asunto).' }[f.action.value] || '';
    targetBox.hidden = f.action.value !== 'adjunto'; provBox.hidden = f.action.value !== 'proveedor';
    if (['adjunto', 'proveedor'].includes(f.action.value)) { f.pdf.disabled = false; }
  };
  f.action.onchange = sync;
  const fld = (l, el, help) => h('div.field', h('label', l), el, help ? h('div.help', help) : null);
  const m = modal({ title: rule && rule.id ? `Regla · ${rule.name}` : 'Nueva regla', size: 'md', content: h('div.stack.mbx',
    fld('Nombre *', f.name),
    h('h4', 'Si el correo…'),
    h('p.muted.small', 'Se cumplen todas las condiciones que rellenes. Dentro de cada una, separa con comas: basta con que aparezca una de las palabras (da igual mayúsculas o tildes).'),
    fld('Viene de (remitente contiene)', f.from), fld('Asunto contiene', f.subject), fld('El asunto o el texto contienen', f.text),
    h('label.check', f.pdf, 'Trae un PDF adjunto'),
    h('h4', '…entonces'), fld('Qué hacer', f.action, null), pdfHint, targetBox, provBox,
    h('div.field', h('label', 'Avisar también a'), h('div.help', `${people.owner || 'El usuario del buzón'} recibe siempre el aviso de lo que se ha hecho (o de por qué no se ha podido).`), who),
    h('label.check', f.active, 'Regla activa')),
  footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
    const body = { name: f.name.value, match_from: f.from.value, match_subject: f.subject.value, match_text: f.text.value, need_pdf: f.pdf.checked,
      action: f.action.value, active: f.active.checked, notify_users: [...sel],
      target: f.action.value === 'adjunto' ? { app_id: Number(tg.app.value) || 0, find: tg.find.value, record_id: Number(tg.rec.value) || 0, dest: tg.dest.value,
        tipo: tg.tipo.hidden ? tg.tipoFree.value : tg.tipo.value, only_pdf: tg.onlyPdf.checked }
        : f.action.value === 'proveedor' ? { missing: pv.missing.value, only_invoices: pv.onlyInv.checked } : null };
    try {
      if (rule && rule.id) await api(`/admin/mail/rules/${rule.id}`, { method: 'PUT', body });
      else { const cr = await api(`/admin/mail/boxes/${box.id}/rules`, { method: 'POST', body }); if (cr && cr.created_field) toast(`Campo nuevo creado: ${cr.created_field}`, 'ok'); }
      toast(rule && rule.id ? 'Regla guardada' : 'Regla guardada: vale para los correos que lleguen desde ahora. Para aplicarla también a los que ya han llegado, usa «↺ Volver a mirar…»', 'ok');
      m.close(); done();
    } catch (e) { toastErr(e); }
  } }, 'Guardar')] });
  sync();
}

/** Buzones de un usuario, con sus reglas y lo último que se ha hecho. */
export async function userMailDialog(u, onChange) {
  const body = h('div.stack.mbx');
  const m = modal({ title: `📬 Correo automático · ${u.name}`, size: 'lg', content: body, footer: [h('div.spacer'), h('button.btn', { onclick: () => m.close() }, 'Cerrar')],
    onClose: () => { if (onChange) onChange(); } });
  async function load() {
    let d;
    try { d = await api(`/admin/mail/users/${u.id}`); } catch (e) { toastErr(e); return; }
    const connected = d.companies.filter((c) => c.provider);
    const addBox = h('button.btn.primary', { type: 'button', onclick: async () => {
      if (!connected.length) { toast('Primero conecta el correo de la empresa: Administración › Empresas › 📬', 'error'); return; }
      const v = await promptDlg('Añadir buzón', [
        { key: 'company_id', label: 'Empresa', type: 'select', options: connected.map((c) => ({ value: c.id, label: `${c.name} (${d.providers[c.provider]})` })), value: connected[0].id },
        { key: 'address', label: 'Buzón (dirección de correo)', value: d.boxes.length ? '' : u.email, placeholder: 'p. ej. multas@tuempresa.org' },
        { key: 'days_back', label: 'Mirar también los correos de los últimos días', type: 'select', value: '0',
          options: [{ value: '0', label: 'No: solo los que lleguen desde ahora' }, { value: '1', label: 'Desde ayer' }, { value: '7', label: 'Los últimos 7 días' }, { value: '30', label: 'Los últimos 30 días' }] },
      ], { ok: 'Añadir' });
      if (!v) return;
      try { await api(`/admin/mail/users/${u.id}/boxes`, { method: 'POST', body: v }); toast('Buzón añadido: ahora ponle reglas', 'ok'); load(); } catch (e) { toastErr(e); }
    } }, '＋ Añadir buzón');
    clear(body,
      h('p.muted', `El ERP mira estos buzones cada pocos minutos y, a cada correo nuevo, le aplica la primera regla que encaje. Lo hace como ${u.name}: con sus permisos y sus avisos. Solo lee: no borra ni mueve nada.`),
      !connected.length ? h('div.mbx-warn', '⚠ Ninguna empresa tiene conectado su correo. Hazlo en Administración › Empresas › botón «📬 Lectura del correo».') : null,
      d.boxes.map((b) => boxCard(b, d)),
      !d.boxes.length ? h('p.muted', 'Este usuario no tiene ningún buzón.') : null,
      h('div', addBox));
  }
  function boxCard(b, d) {
    const status = b.last_error ? h('span.chip.danger', { title: b.last_error }, '⚠ Error') : !b.active ? h('span.chip', '⏸ En pausa') : !b.provider ? h('span.chip.danger', 'Sin conexión') : h('span.chip.ok', '● Activo');
    const act = (label, fn, cls = '') => h(`button.btn.sm${cls}`, { type: 'button', onclick: async (e) => { const el = e.currentTarget; el.disabled = true; try { await fn(); } catch (err) { toastErr(err); } finally { el.disabled = false; } } }, label);
    const rules = h('div.mbx-rules', b.rules.length ? b.rules.map((r) => h('div.mbx-rule', { class: r.active ? '' : 'off' },
      h('span.mbx-ico', { 'aria-hidden': 'true' }, ICON[r.action] || '•'),
      h('div.grow', h('b', r.name), r.active ? null : h('span.chip', ' desactivada'),
        h('div.small.muted', 'Si ', [r.match_from ? `viene de «${r.match_from}»` : '', r.match_subject ? `el asunto tiene «${r.match_subject}»` : '', r.match_text ? `el texto tiene «${r.match_text}»` : '', r.need_pdf ? 'trae un PDF' : ''].filter(Boolean).join(' y '),
          ' → ', d.actions[r.action] || r.action, r.hits ? ` · ${r.hits} vez${r.hits === 1 ? '' : 'es'}, la última ${ago(r.last_hit_at)}` : '')),
      act('Editar', () => ruleDialog(b, r, d.actions, load)),
      act('✕', async () => { if (await confirmDlg(`¿Borrar la regla «${r.name}»?`, { danger: true, ok: 'Borrar' })) { await api(`/admin/mail/rules/${r.id}`, { method: 'DELETE' }); load(); } }, '.ghost')))
      : h('p.muted.small', 'Sin reglas: el buzón no hace nada hasta que añadas una.'));
    const quick = h('div.row.mbx-quick', h('span.small.muted', 'Nueva regla:'),
      Object.entries(PLANTILLAS).map(([k, t]) => act(`${ICON[k]} ${{ multa: 'Multas', itv: 'ITV', poliza: 'Pólizas', proveedor: 'Proveedores', adjunto: 'Adjunto', aviso: 'Aviso' }[k]}`, () => ruleDialog(b, t, d.actions, load))));
    const log = b.log.length ? h('table.data.mbx-log', h('thead', h('tr', h('th', 'Recibido'), h('th', 'Correo'), h('th', 'Regla'), h('th', 'Resultado'))),
      h('tbody', b.log.map((l) => h('tr', h('td.nowrap', fmtDateTime(l.received_at)), h('td', h('div', l.subject || '(sin asunto)'), h('div.small.muted', l.from_addr || '')),
        h('td', l.rule_name || '—'),
        h('td', h('span', { class: l.status === 'ok' ? 'mbx-res ok' : 'mbx-res bad' }, l.status === 'ok' ? '✔ ' : '⚠ ', l.result || ''),
          l.record_id && l.app_key ? h('div', h('a.small', { href: `#/app/${l.app_key}/${l.record_id}`, onclick: () => m.close() }, 'Abrir la ficha ↗')) : null)))))
      : h('p.muted.small', 'Todavía no se ha hecho nada con ningún correo.');
    return h('section.card.mbx-box', { 'aria-label': `Buzón ${b.address}` },
      h('div.mbx-head', h('div.grow', h('h3', '📮 ', b.address, ' ', status), h('div.small.muted', `${b.company_name}${b.provider ? ` · ${d.providers[b.provider]}` : ''} · revisado ${ago(b.last_check_at)}`)),
        act('▶ Revisar ahora', async () => {
          const r = await api(`/admin/mail/boxes/${b.id}/check`, { method: 'POST', busy: 'Revisando el buzón…' });
          toast(r.done.length ? `${r.done.length} correo${r.done.length === 1 ? '' : 's'} con regla: ${r.done.map((x) => `${x.status === 'ok' ? '✔' : '⚠'} ${x.subject || '(sin asunto)'}`).join(' · ')}` : `Revisado: ${r.checked} correo${r.checked === 1 ? '' : 's'} nuevo${r.checked === 1 ? '' : 's'}, ninguno con regla`, 'ok');
          load();
        }),
        act(b.active ? '⏸ Pausar' : '▶ Activar', async () => { await api(`/admin/mail/boxes/${b.id}`, { method: 'PUT', body: { active: !b.active } }); load(); }),
        act('↺ Volver a mirar…', async () => {
          const v = await promptDlg('Volver a mirar correos anteriores', [{ key: 'days_back', label: 'Desde hace', type: 'select', value: '7',
            options: [{ value: '1', label: '1 día' }, { value: '7', label: '7 días' }, { value: '30', label: '30 días' }, { value: '60', label: '60 días' }] }], { ok: 'Aceptar' });
          if (!v) return;
          await api(`/admin/mail/boxes/${b.id}`, { method: 'PUT', body: { days_back: v.days_back } });
          toast('En la próxima revisión se miran también esos correos (los ya hechos no se repiten)', 'ok'); load();
        }),
        act('🗑', async () => { if (await confirmDlg(`¿Quitar el buzón ${b.address} con sus reglas y su historial?`, { danger: true, ok: 'Quitar' })) { await api(`/admin/mail/boxes/${b.id}`, { method: 'DELETE' }); load(); } }, '.ghost')),
      b.last_error ? h('div.mbx-warn', '⚠ ', b.last_error) : null,
      h('h4', 'Reglas'), h('p.muted.small', 'Se prueban en orden; a cada correo se le aplica solo la primera que encaje.'), rules, quick,
      h('details.mbx-act', { open: b.log.length > 0 && b.log.length < 6 }, h('summary', `Lo último que se ha hecho (${b.log.length})`), log));
  }
  load();
}
