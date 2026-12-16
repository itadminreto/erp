'use strict';
// Tiempo real: cada pestaña abierta mantiene una conexión de «eventos del servidor» (Server-Sent Events) por la
// que se le avisa al momento de un mensaje de chat o un aviso nuevo, sin esperar al sondeo. Si la conexión no
// funciona (proxy que la corta, red móvil…), la página sigue sondeando como antes, solo que algo más despacio.
// También sirve para saber quién está conectado (para mandar por correo lo que no ha podido ver).
const clients = new Map(); // userId → Set(res)
const MAX_PER_USER = 12;

function handler(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // Nginx: no retener los eventos
  });
  res.write('retry: 5000\n\n');
  res.write('event: hello\ndata: {}\n\n');
  const uid = req.user.id;
  let set = clients.get(uid);
  if (!set) clients.set(uid, (set = new Set()));
  if (set.size >= MAX_PER_USER) { const old = set.values().next().value; set.delete(old); try { old.end(); } catch { /* nada */ } }
  set.add(res);
  res.sessionId = req.user.session_id || req.sessionId || null;
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* nada */ } }, 25e3);
  const done = () => {
    clearInterval(ping);
    const s = clients.get(uid);
    if (s) { s.delete(res); if (!s.size) clients.delete(uid); }
  };
  req.on('close', done);
  res.on('error', done);
}

/** Envía un evento a todas las pestañas de esos usuarios. */
function publish(userIds, event, data = {}) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const uid of new Set((Array.isArray(userIds) ? userIds : [userIds]).map(Number))) {
    for (const res of clients.get(uid) || []) { try { res.write(msg); } catch { /* se limpia al cerrarse */ } }
  }
}

/** ¿Tiene ahora mismo alguna pestaña abierta? */
const isOnline = (userId) => clients.has(Number(userId));

/** Cierra las conexiones de un usuario (al salir, desactivarlo o cambiarle la contraseña). */
function disconnect(userId) {
  for (const res of clients.get(Number(userId)) || []) { try { res.end(); } catch { /* nada */ } }
  clients.delete(Number(userId));
}
/**
 * Sesión cerrada (por inactividad, por un administrador, usuario desactivado…): se avisa a sus pestañas para que
 * vuelvan a la pantalla de acceso al momento, y se cierran sus conexiones.
 */
function kick(match, reason) {
  const msg = `event: logout\ndata: ${JSON.stringify({ reason })}\n\n`;
  for (const [uid, set] of [...clients.entries()]) {
    for (const res of [...set]) {
      if (!match(uid, res)) continue;
      try { res.write(msg); res.end(); } catch { /* nada */ }
      set.delete(res);
    }
    if (!set.size) clients.delete(uid);
  }
}
const kickSessions = (ids, reason) => { const set = new Set((Array.isArray(ids) ? ids : [ids]).map(Number)); if (set.size) kick((uid, res) => set.has(Number(res.sessionId)), reason); };
const kickUser = (userId, reason, exceptSessionId = 0) => kick((uid, res) => uid === Number(userId) && Number(res.sessionId) !== Number(exceptSessionId || 0), reason);
/** Al parar el servidor: cerrar todas (si no, el cierre ordenado espera a que se vayan solas). */
function closeAll() { for (const uid of [...clients.keys()]) disconnect(uid); }

const stats = () => ({ users: clients.size, connections: [...clients.values()].reduce((n, s) => n + s.size, 0) });

module.exports = { handler, publish, isOnline, disconnect, closeAll, stats, kickSessions, kickUser };
