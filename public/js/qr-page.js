// Página pública (sin sesión). Va en un archivo aparte para que la política de seguridad (CSP) no permita scripts en línea.
(() => {
  const token = location.pathname.split('/').pop();
  const box = document.getElementById('box');
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (s) => { if (!s) return ''; const d = new Date(String(s).replace(' ', 'T') + (/[zZ]|T/.test(String(s)) ? '' : 'Z')); return isNaN(d) ? s : d.toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }); };
  const api = async (method, body) => {
    const r = await fetch('/api/public/qr/' + encodeURIComponent(token), { method, headers: { 'X-Requested-With': 'erp', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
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
      `<p class="foot" style="text-align:left">Recibido el ${esc(fmt(d.created_at))}</p>`;
  }
  function ask(d, msg) {
    box.innerHTML = head(d) + `<h1>${esc(d.app.icon || '')} ${esc(d.app.name)}</h1><div class="sub">Para ver su encargo, escriba el código de 6 cifras impreso junto al QR.</div>
      <form><label for="pin">Código</label><input id="pin" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required>
      ${msg ? `<p class="err" role="alert">${esc(msg)}</p>` : ''}<button type="submit">Ver mi encargo</button></form>`;
    const f = box.querySelector('form'); const inp = box.querySelector('#pin'); inp.focus();
    f.onsubmit = async (e) => { e.preventDefault(); try { show(await api('POST', { pin: inp.value })); } catch (ex) { ask(d, ex.message); } };
  }
  api('GET').then((d) => (d.protected ? ask(d) : show(d))).catch((e) => { box.innerHTML = `<h1>No disponible</h1><p class="err">${esc(e.message)}</p>`; });
})();
