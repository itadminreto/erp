// Doble factor (opcional): segundo paso al entrar y activación desde «Mi cuenta».
import { api, h, clear, toast, toastErr, modal, confirmDlg, copy, state } from './core.js';

/** Segundo paso del acceso: pide el código de 6 cifras (o uno de recuperación). */
export function totpLoginStep(card, ticket, onOk, onRestart) {
  const code = h('input', { id: 'login-totp', inputmode: 'numeric', autocomplete: 'one-time-code', maxLength: 11, placeholder: '123456', style: { fontSize: '1.4rem', letterSpacing: '.3em', textAlign: 'center' } });
  const err = h('p.error', { hidden: true, role: 'alert' });
  const btn = h('button.btn.primary.block', { type: 'submit' }, 'Verificar');
  let recovery = false;
  const help = h('div.help', 'Abre tu app de autenticación (Google Authenticator, Microsoft Authenticator…) y escribe el código de 6 cifras.');
  const toggle = h('button.btn.ghost.sm', { type: 'button', onclick: () => {
    recovery = !recovery;
    code.value = ''; code.inputMode = recovery ? 'text' : 'numeric'; code.placeholder = recovery ? 'XXXXX-XXXXX' : '123456'; code.style.letterSpacing = recovery ? '.1em' : '.3em';
    help.textContent = recovery ? 'Escribe uno de los códigos de recuperación que guardaste al activar el doble factor (cada uno sirve una vez).' : 'Abre tu app de autenticación y escribe el código de 6 cifras.';
    toggle.textContent = recovery ? 'Usar la app del móvil' : '¿No tienes el móvil? Usar un código de recuperación';
    code.focus();
  } }, '¿No tienes el móvil? Usar un código de recuperación');
  clear(card,
    h('h1.brand', { style: { padding: 0 } }, h('div.logo', '🔐'), 'Verificación en dos pasos'),
    h('div.field', h('label', { for: 'login-totp' }, 'Código'), code, help), err, btn, toggle,
    h('button.btn.ghost.sm', { type: 'button', onclick: onRestart }, '← Volver'));
  card.onsubmit = async (e) => {
    e.preventDefault(); btn.disabled = true; err.hidden = true;
    try { await api('/login/totp', { method: 'POST', body: { ticket, code: code.value } }); await onOk(); }
    catch (ex) {
      err.textContent = ex.message; err.hidden = false; btn.disabled = false; code.select();
      if (/vuelve a escribir tu contraseña/.test(ex.message)) setTimeout(onRestart, 1800);
    }
  };
  setTimeout(() => code.focus(), 0);
}

function showRecovery(codes, title = 'Códigos de recuperación') {
  const txt = codes.join('\n');
  return new Promise((resolve) => {
    const m = modal({ title, size: 'sm',
      content: h('div.stack',
        h('p', 'Guárdalos en un sitio seguro (impresos o en tu gestor de contraseñas). Cada uno sirve ', h('strong', 'una sola vez'), ' para entrar si pierdes el móvil.'),
        h('pre.totp-codes', txt),
        h('p.muted.small', 'No se volverán a mostrar. Puedes generar otros nuevos cuando quieras (los anteriores dejan de valer).')),
      footer: [h('button.btn', { onclick: () => copy(txt) }, '📋 Copiar'), h('button.btn', { onclick: () => {
        const a = h('a', { href: URL.createObjectURL(new Blob([`Códigos de recuperación (${state.me.email})\n\n${txt}\n`], { type: 'text/plain' })), download: 'codigos-recuperacion.txt' }); a.click();
      } }, '⬇ Descargar'), h('div.spacer'), h('button.btn.primary', { onclick: () => m.close() }, 'Ya los he guardado')],
      onClose: resolve });
  });
}

/** «Mi cuenta» → Verificación en dos pasos. forced = obligatorio para super admin (Ajustes). */
export async function totpSettings({ forced = false } = {}) {
  let st;
  try { st = await api('/me/totp'); } catch (e) { return toastErr(e); }
  if (!st.enabled) return enable(forced);
  const code = h('input', { inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: 'Código actual de la app', maxLength: 11 });
  const m = modal({ title: '🔐 Verificación en dos pasos', size: 'sm',
    content: h('div.stack',
      h('p', '✔ Activada. Al entrar se te pide, además de la contraseña, el código de tu app de autenticación.'),
      h('p.muted.small', `Te quedan ${st.recovery_left} código(s) de recuperación.`),
      state.me.totp_required ? h('p.muted.small', 'El administrador ha marcado que tu usuario debe tenerla, así que no se puede desactivar.') : null,
      h('div.field', h('label', 'Para cambiar algo, escribe el código actual'), code)),
    footer: [
      state.me.totp_required ? null : h('button.btn.danger', { onclick: async () => {
        if (!(await confirmDlg('¿Desactivar la verificación en dos pasos? Tu cuenta quedará protegida solo con la contraseña.', { ok: 'Desactivar', danger: true }))) return;
        try { await api('/me/totp/disable', { method: 'POST', body: { code: code.value } }); state.me.totp = false; toast('Verificación en dos pasos desactivada', 'ok'); m.close(); } catch (e) { toastErr(e); }
      } }, 'Desactivar'),
      h('div.spacer'),
      h('button.btn', { onclick: async () => {
        try { const r = await api('/me/totp/recovery', { method: 'POST', body: { code: code.value } }); m.close(); showRecovery(r.recovery_codes, 'Códigos de recuperación nuevos'); } catch (e) { toastErr(e); }
      } }, 'Nuevos códigos de recuperación'),
      h('button.btn.primary', { onclick: () => m.close() }, 'Cerrar')] });
}

async function enable(forced) {
  let s;
  try { s = await api('/me/totp/setup', { method: 'POST' }); } catch (e) { return toastErr(e); }
  const code = h('input', { inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456', maxLength: 6, style: { fontSize: '1.3rem', letterSpacing: '.3em', textAlign: 'center' } });
  let done = false;
  const m = modal({ title: '🔐 Activar la verificación en dos pasos', size: 'sm',
    content: h('div.stack',
      forced ? h('p', { style: { color: 'var(--warn)' } }, 'El administrador ha establecido que tu usuario debe tener la verificación en dos pasos. Actívala para continuar.') : null,
      h('p', '1. Instala en el móvil una app de autenticación (Google Authenticator, Microsoft Authenticator, FreeOTP…).'),
      h('p', '2. En la app, «Añadir cuenta» y escanea este código:'),
      h('div', { style: { textAlign: 'center' } }, h('img', { src: s.qr, alt: 'Código QR para la app de autenticación', width: 200, height: 200 })),
      h('p.muted.small', '¿No puedes escanear? Escribe esta clave en la app: ', h('code', s.secret)),
      h('div.field', h('label', '3. Escribe el código de 6 cifras que muestra la app'), code)),
    footer: [h('div.spacer'), forced ? null : h('button.btn', { onclick: () => m.close() }, 'Cancelar'), h('button.btn.primary', { onclick: async () => {
      try {
        const r = await api('/me/totp/enable', { method: 'POST', body: { code: code.value } });
        done = true; state.me.totp = true; state.me.must_setup_totp = false; m.close();
        toast('Verificación en dos pasos activada', 'ok');
        await showRecovery(r.recovery_codes);
      } catch (e) { toastErr(e); }
    } }, 'Activar')],
    onClose: () => { if (forced && !done) setTimeout(() => enable(true), 0); } });
  setTimeout(() => code.focus(), 50);
}
