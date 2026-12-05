// Página pública (sin sesión). Va en un archivo aparte para que la política de seguridad (CSP) no permita scripts en línea.
    const code = location.pathname.split('/').pop();
    document.getElementById('show').onclick = async () => {
      const r = await fetch('/api/share/' + encodeURIComponent(code), { method: 'POST', headers: { 'X-Requested-With': 'erp' } });
      const j = await r.json();
      document.getElementById('show').hidden = true;
      document.getElementById('intro').hidden = true;
      if (!r.ok) { const e = document.getElementById('err'); e.textContent = j.error; e.hidden = false; return; }
      document.getElementById('meta').textContent = `${j.app} · ${j.title} · ${j.label}`;
      document.getElementById('secret').textContent = j.value;
      document.getElementById('rem').textContent = j.remaining > 0 ? `Quedan ${j.remaining} visualizaciones.` : 'El enlace ya no podrá volver a abrirse.';
      document.getElementById('out').hidden = false;
      document.getElementById('copy').onclick = () => navigator.clipboard.writeText(j.value);
    };
  