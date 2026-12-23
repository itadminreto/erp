// Página pública (sin sesión). Va en un archivo aparte para que la política de seguridad (CSP) no permita scripts en línea.
(() => {
  const token = location.pathname.split('/').pop();
  const box = document.getElementById('box');
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (s) => { if (!s) return ''; const d = new Date(String(s).replace(' ', 'T') + (/[zZ]|T/.test(String(s)) ? '' : 'Z')); return isNaN(d) ? s : d.toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }); };
  let pinOk = '';
  const nb = (v) => Number(v).toLocaleString('es-ES', { useGrouping: 'always' });
  const dmy = (s) => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '');
  const days = (s) => Math.round((new Date(String(s).slice(0, 10) + 'T12:00:00') - new Date(new Date().toDateString() + ' 12:00')) / 864e5);
  const api = async (method, body, sub = '') => {
    const r = await fetch('/api/public/qr/' + encodeURIComponent(token) + sub, { method, headers: { 'X-Requested-With': 'erp', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'No se ha podido cargar');
    return j;
  };
  const head = (d) => d.company ? `<div class="co">${d.company.logo ? `<img src="${esc(d.company.logo)}" alt="">` : ''}<div><div class="nm">${esc(d.company.name)}</div>${[d.company.phone, d.company.email].filter(Boolean).length ? `<div class="ct">${esc([d.company.phone, d.company.email].filter(Boolean).join(' · '))}</div>` : ''}</div></div>` : '';
  function show(d) {
    if (d.app && d.app.color) document.documentElement.style.setProperty('--accent', d.app.color);
    document.title = `${d.app.name} Nº ${d.number}`;
    box.innerHTML = head(d) +
      `<h1>${esc(d.app.icon || '')} ${esc(d.app.name)} Nº ${esc(d.number)}</h1>` +
      `<div class="sub">${d.title ? esc(d.title) + ' · ' : ''}Actualizado ${esc(fmt(d.updated_at))}</div>` +
      (d.status ? `<div class="st${d.closed ? ' ok' : ''}">${d.closed ? '✔ ' : '⏳ '}${esc(d.status)}</div>` : '') +
      (d.fields.length ? `<dl>${d.fields.map((f) => `<dt>${esc(f.label)}</dt><dd>${esc(f.value)}</dd>`).join('')}</dl>` : '') +
      (d.plan ? planHtml(d.plan) : '') +
      (d.inputs && d.inputs.length ? formHtml(d) : `<p class="foot" style="text-align:left">Recibido el ${esc(fmt(d.created_at))}</p>`);
    if (d.inputs && d.inputs.length) bindForm(d);
  }
  // próxima revisión: fecha y km, cuánto falta y lo que toca (con los km que acaba de enviar, si los hay)
  function planHtml(p, sentKm) {
    if (!p.next_date && !p.next_km) return `<section class="plan"><h2>🔧 Mantenimiento</h2><p class="muted">No hay próxima revisión programada.${p.last_date ? ` Última revisión: ${esc(dmy(p.last_date))}.` : ''}</p></section>`;
    const km = sentKm || p.km;
    const dl = p.next_date ? days(p.next_date) : null;
    const kl = p.next_km && km ? p.next_km - km : null;
    const k = (dl !== null && dl < 0) || (kl !== null && kl < 0) ? 'over' : (dl !== null && dl <= 30) || (kl !== null && kl <= 1500) ? 'soon' : 'ok';
    const lbl = { over: '⛔ Revisión vencida', soon: '⚠ Revisión próxima', ok: '✔ Al día' }[k];
    const left = [dl !== null ? (dl < 0 ? `vencida hace ${-dl} día${dl === -1 ? '' : 's'}` : dl === 0 ? 'es hoy' : `faltan ${dl} día${dl === 1 ? '' : 's'}`) : '',
      kl !== null ? (kl < 0 ? `pasada en ${nb(-kl)} km` : `faltan ${nb(kl)} km`) : ''].filter(Boolean).join(' · ');
    return `<section class="plan ${k}"><h2>🔧 Próxima revisión</h2><div class="pst">${lbl}</div>
      <div class="pnx">${p.next_date ? `<span>📅 ${esc(dmy(p.next_date))}</span>` : ''}${p.next_km ? `<span class="odo">${esc(nb(p.next_km))} km</span>` : ''}</div>
      ${left ? `<div class="pleft">${esc(left)}${sentKm ? ' <small>(con los km que has enviado, pendientes de confirmar)</small>' : ''}</div>` : ''}
      ${p.todo && p.todo.length ? `<div class="ptodo">Toca: ${p.todo.map((x) => `<span>${esc(x)}</span>`).join('')}</div>` : ''}
      ${km && !sentKm ? `<div class="muted small">Últimos km confirmados: ${esc(nb(km))}</div>` : ''}</section>`;
  }
  function formHtml(d) {
    const inp = (f) => `<label for="in-${esc(f.key)}">${esc(f.label)}${f.km ? ' (los del cuentakilómetros)' : ''}</label>` +
      (f.type === 'textarea' ? `<textarea id="in-${esc(f.key)}" maxlength="1000" rows="3"></textarea>`
        : `<input id="in-${esc(f.key)}" class="${['number', 'miles'].includes(f.type) ? 'num' : 'txt'}" ${f.type === 'date' ? 'type="date"' : ['number', 'miles'].includes(f.type) ? 'inputmode="numeric" autocomplete="off" placeholder="0"' : ['decimal', 'importe'].includes(f.type) ? 'inputmode="decimal" autocomplete="off"' : 'maxlength="200"'}>`);
    return `<form class="rep"><h2>📲 Enviar datos</h2>${d.inputs.map(inp).join('')}
      <label for="in-_name">Tu nombre (opcional)</label><input id="in-_name" class="txt" maxlength="120" autocomplete="name">
      <label for="in-_note">Comentario (opcional)</label><input id="in-_note" class="txt" maxlength="500" placeholder="Ruidos, testigos encendidos…">
      <p class="err" role="alert" hidden></p><button type="submit">Enviar</button>
      <p class="muted small">Lo revisa el taller antes de guardarlo.</p></form>`;
  }
  function bindForm(d) {
    const f = box.querySelector('form.rep'); const err = f.querySelector('.err');
    f.querySelectorAll('input.num').forEach((i) => i.addEventListener('input', () => { const n = i.value.replace(/\D/g, ''); i.value = n ? nb(n) : ''; }));
    f.onsubmit = async (e) => {
      e.preventDefault(); err.hidden = true;
      const values = Object.fromEntries(d.inputs.map((x) => [x.key, f.querySelector('#in-' + x.key).value]));
      const btn = f.querySelector('button'); btn.disabled = true;
      try {
        await api('POST', { values, name: f.querySelector('#in-_name').value, note: f.querySelector('#in-_note').value, pin: pinOk }, '/report');
        const kmIn = d.inputs.find((x) => x.km);
        const sentKm = kmIn ? Number(String(values[kmIn.key] || '').replace(/\D/g, '')) || null : null;
        f.outerHTML = `<div class="sent" role="status"><strong>✔ Enviado, gracias.</strong><br>El taller lo revisará y, cuando lo confirme, quedará guardado.</div>`;
        const pl = box.querySelector('section.plan');
        if (pl && d.plan && sentKm) pl.outerHTML = planHtml(d.plan, sentKm);
      } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
    };
  }
  function ask(d, msg) {
    box.innerHTML = head(d) + `<h1>${esc(d.app.icon || '')} ${esc(d.app.name)}</h1><div class="sub">Para ver su encargo, escriba el código de 6 cifras impreso junto al QR.</div>
      <form><label for="pin">Código</label><input id="pin" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required>
      ${msg ? `<p class="err" role="alert">${esc(msg)}</p>` : ''}<button type="submit">Ver mi encargo</button></form>`;
    const f = box.querySelector('form'); const inp = box.querySelector('#pin'); inp.focus();
    f.onsubmit = async (e) => { e.preventDefault(); try { const v = await api('POST', { pin: inp.value }); pinOk = inp.value; show(v); } catch (ex) { ask(d, ex.message); } };
  }
  api('GET').then((d) => (d.protected ? ask(d) : show(d))).catch((e) => { box.innerHTML = `<h1>No disponible</h1><p class="err">${esc(e.message)}</p>`; });
})();
