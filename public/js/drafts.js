// Borradores de altas: lo escrito en un «Nuevo» que se cierra sin guardar (sin querer, o porque se apaga el
// móvil) se guarda en este navegador y se ofrece al volver a pulsar «Nuevo» en la misma aplicación.
// Se guardan por usuario, empresa y aplicación; caducan a los 7 días y se borran al guardar, al descartarlos
// o al cerrar sesión. No se guardan contraseñas, firmas, imágenes ni archivos.
const PRE = 'erp-borrador:';
const CADUCA = 7 * 864e5;

export const draftKey = (parts) => PRE + parts.join(':');

export function readDraft(k) {
  try {
    const d = JSON.parse(localStorage.getItem(k) || 'null');
    if (d && Date.now() - d.t < CADUCA) return d;
    localStorage.removeItem(k);
  } catch { /* sin almacenamiento: no hay borradores */ }
  return null;
}
export function writeDraft(k, d) { try { localStorage.setItem(k, JSON.stringify({ ...d, t: Date.now() })); } catch { /* lleno o bloqueado */ } }
export function dropDraft(k) { try { localStorage.removeItem(k); } catch { /* nada */ } }
/** Al cerrar sesión: que no queden datos escritos en el navegador. */
export function dropAllDrafts() {
  try { Object.keys(localStorage).filter((k) => k.startsWith(PRE)).forEach((k) => localStorage.removeItem(k)); } catch { /* nada */ }
}

/** «hace un momento», «hace 5 min», «hoy a las 10:30», «ayer a las 18:02», «el 15/12 a las 9:15». */
export function hace(t, now = Date.now()) {
  const min = Math.round((now - t) / 60000);
  if (min < 1) return 'hace un momento';
  if (min < 60) return `hace ${min} min`;
  const d = new Date(t); const hoy = new Date(now);
  const hm = d.toTimeString().slice(0, 5);
  const dias = Math.round((new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  if (dias === 0) return `hoy a las ${hm}`;
  if (dias === 1) return `ayer a las ${hm}`;
  return `el ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} a las ${hm}`;
}
