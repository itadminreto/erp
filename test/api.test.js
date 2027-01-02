'use strict';
// Pruebas de integración de la API: permisos por centro, contraseñas, papelera, auditoría, campos dinámicos, import/export.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Requiere un MariaDB accesible (DB_HOST, DB_USER, DB_PASSWORD). Usa la base de datos DB_NAME_TEST (erp_test), que se BORRA.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-test-'));
process.env.ADMIN_PASSWORD = 'superadmin123';
process.env.TRUST_PROXY = '1'; // las pruebas de «acceso desde fuera» simulan la IP con X-Forwarded-For
process.env.DB_NAME = process.env.DB_NAME_TEST || 'erp_test';
const mariadb = require('mariadb');

let app, db, server, base;
before(async () => {
  const c = await mariadb.createConnection({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT) || 3306, user: process.env.DB_USER || 'erp', password: process.env.DB_PASSWORD ?? 'erp' });
  await c.query(`DROP DATABASE IF EXISTS \`${process.env.DB_NAME}\``);
  await c.end();
  app = require('../server/index');
  db = require('../server/db');
  await app.ready;
  await new Promise((r) => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); });
});
after(async () => { require('../server/live').closeAll(); server.close(); await db.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  let ip = null, devCookie = '';
  const dev = () => devCookie;
  const call = async (method, url, body, { form, company, raw } = {}) => {
    const headers = { 'X-Requested-With': 'erp', cookie };
    if (company) headers['X-Company-Id'] = company;
    let payload;
    if (raw) { payload = raw; headers['Content-Type'] = 'application/octet-stream'; } else if (form) payload = form; else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    if (ip) headers['X-Forwarded-For'] = ip;
    if (dev) headers.cookie = [cookie, dev()].filter(Boolean).join('; ');
    const res = await fetch(base + '/api' + url, { method, headers, body: payload });
    // la cookie del dispositivo de confianza (erp_dev) se guarda aparte de la de sesión
    for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean)) {
      if (c.startsWith('erp_dev=')) devCookie = c.split(';')[0]; else cookie = c.split(';')[0];
    }
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, body: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
  return { call, login: (email, password) => call('POST', '/login', { email, password }), cookie: () => cookie,
    from: (x) => { ip = x; }, dropDevice: () => { devCookie = ''; } };
}

const admin = client();
const ids = {};

test('login super admin', async () => {
  assert.equal((await admin.login('admin@erp.local', 'superadmin123')).status, 200);
  const me = await admin.call('GET', '/me');
  assert.equal(me.body.is_superadmin, true);
  ids.company = me.body.company_id;
  const centers = await admin.call('GET', '/admin/centers');
  ids.c1 = centers.body[0].id; ids.c2 = centers.body[1].id;
});

test('copia restaurada con otra APP_SECRET: los secretos ilegibles no impiden entrar', async () => {
  // así queda radius_secret al restaurar en otro servidor una copia hecha desde la aplicación (no lleva APP_SECRET)
  const c = require('crypto'); const k = c.createHash('sha256').update('clave-del-servidor-antiguo').digest();
  const iv = c.randomBytes(12); const x = c.createCipheriv('aes-256-gcm', k, iv); const e = Buffer.concat([x.update('secreto'), x.final()]);
  await db.run('REPLACE INTO settings (`key`, value) VALUES (?, ?)', 'radius_secret', 'enc:v1:' + Buffer.concat([iv, x.getAuthTag(), e]).toString('base64'));
  try {
    assert.equal((await client().login('admin@erp.local', 'superadmin123')).status, 200);
  } finally { await db.run("DELETE FROM settings WHERE `key` = 'radius_secret'"); }
});

test('CSRF: sin cabecera X-Requested-With se rechaza', async () => {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
});

test('alta, validación y unicidad', async () => {
  let r = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { marca: 'Ford' } });
  assert.equal(r.status, 400); assert.match(r.body.error, /Matrícula: obligatorio/);
  r = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '1234ABC', km: '12.500', itv_proxima: '05/03/2027', pin_tarjeta: '9876' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.km, 12500);
  assert.equal(r.body.data.itv_proxima, '2027-03-05');
  assert.equal(r.body.data.pin_tarjeta, '••••••••');
  ids.v1 = r.body.id;
  r = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c2, data: { matricula: '1234abc' } });
  assert.equal(r.status, 409);
  r = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c2, data: { matricula: '9999ZZZ' } });
  ids.v2 = r.body.id;
});

test('contraseñas cifradas en BD y visibles para super admin', async () => {
  const raw = JSON.parse((await db.get('SELECT data FROM records WHERE id = ?', ids.v1)).data);
  assert.match(raw.pin_tarjeta, /^enc:v1:/);
  const r = await admin.call('GET', `/apps/vehiculos/records/${ids.v1}/password/pin_tarjeta`);
  assert.equal(r.body.value, '9876');
});

test('usuario con rol limitado a un centro', async () => {
  const roles = (await admin.call('GET', '/admin/roles')).body.roles;
  const editor = roles.find((r) => r.name === 'Editor');
  const r = await admin.call('POST', '/admin/users', { name: 'Ana', email: 'ana@test.com', password: 'anapass123', assignments: [{ company_id: ids.company, center_id: ids.c1, role_id: editor.id }] });
  assert.equal(r.status, 201);
  const ana = client();
  assert.equal((await ana.login('ana@test.com', 'anapass123')).status, 200);
  const list = await ana.call('GET', '/apps/vehiculos/records');
  assert.deepEqual(list.body.rows.map((x) => x.id), [ids.v1]);
  assert.equal(list.body.rows[0].can.view_passwords, false);
  assert.equal((await ana.call('GET', `/apps/vehiculos/records/${ids.v2}`)).status, 403);
  assert.equal((await ana.call('GET', `/apps/vehiculos/records/${ids.v1}/password/pin_tarjeta`)).status, 403);
  assert.equal((await ana.call('DELETE', `/apps/vehiculos/records/${ids.v1}`)).status, 403);
  assert.equal((await ana.call('POST', '/apps/vehiculos/records', { center_id: ids.c2, data: { matricula: 'X1' } })).status, 403);
  assert.equal((await ana.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: 'X1' } })).status, 201);
  assert.equal((await ana.call('GET', '/admin/users')).status, 403);
  const upd = await ana.call('PUT', `/apps/vehiculos/records/${ids.v1}`, { data: { km: 13000 } });
  assert.equal(upd.status, 200);
  assert.equal(upd.body.data.pin_tarjeta, '••••••••');
  const raw = await admin.call('GET', `/apps/vehiculos/records/${ids.v1}/password/pin_tarjeta`);
  assert.equal(raw.body.value, '9876', 'la contraseña no se pierde al editar otros campos');
});

test('papelera: borrar, ver en papelera, restaurar y purgar', async () => {
  assert.equal((await admin.call('DELETE', `/apps/vehiculos/records/${ids.v2}`)).status, 200);
  let l = await admin.call('GET', '/apps/vehiculos/records');
  assert.ok(!l.body.rows.some((r) => r.id === ids.v2));
  l = await admin.call('GET', '/apps/vehiculos/records?trash=1');
  const del = l.body.rows.find((r) => r.id === ids.v2);
  assert.ok(del && del.deleted_at && del.can.restore);
  assert.equal((await admin.call('POST', `/apps/vehiculos/records/${ids.v2}/restore`)).status, 200);
  assert.equal((await admin.call('DELETE', `/apps/vehiculos/records/${ids.v2}/purge`)).status, 400);
  await admin.call('DELETE', `/apps/vehiculos/records/${ids.v2}`);
  assert.equal((await admin.call('DELETE', `/apps/vehiculos/records/${ids.v2}/purge`)).status, 200);
});

test('historial con diferencias por campo', async () => {
  const h = await admin.call('GET', `/apps/vehiculos/records/${ids.v1}/history`);
  const upd = h.body.find((x) => x.action === 'update');
  assert.deepEqual(upd.changes, [{ field: 'km', from: 12500, to: 13000 }]);
  assert.ok(h.body.some((x) => x.action === 'reveal'));
});

test('campo dinámico nuevo desde super admin', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const veh = apps.find((a) => a.key === 'vehiculos');
  const r = await admin.call('POST', `/admin/apps/${veh.id}/fields`, { label: 'Motor', type: 'select', choices: 'Diésel\nGasolina\nEléctrico' });
  assert.equal(r.body.key, 'motor');
  const u = await admin.call('PUT', `/apps/vehiculos/records/${ids.v1}`, { data: { motor: 'eléctrico' } });
  assert.equal(u.body.data.motor, 'Eléctrico');
  assert.equal((await admin.call('PUT', `/apps/vehiculos/records/${ids.v1}`, { data: { motor: 'Carbón' } })).status, 400);
});

test('importación CSV con mapeo, actualización por clave y errores por fila', async () => {
  const csv = 'Matrícula;Marca;Centro;Kilómetros;Motor\n1234ABC;Ford;CC01;20000;Diésel\nNUEVA1;Seat;CC02;100;Gasolina\nNUEVA2;Kia;NOEXISTE;5;\n';
  const fd = new FormData(); fd.append('file', new Blob([csv], { type: 'text/csv' }), 'v.csv');
  const p = await admin.call('POST', '/apps/vehiculos/import/preview', undefined, { form: fd });
  assert.equal(p.status, 200);
  assert.deepEqual(p.body.mapping, ['matricula', 'marca', '_center', 'km', 'motor']);
  const dry = await admin.call('POST', '/apps/vehiculos/import/commit', { token: p.body.token, mapping: p.body.mapping, match_field: 'matricula', dry_run: true });
  assert.deepEqual([dry.body.created, dry.body.updated, dry.body.errors.length], [1, 1, 1]);
  const c = await admin.call('POST', '/apps/vehiculos/import/commit', { token: p.body.token, mapping: p.body.mapping, match_field: 'matricula' });
  assert.deepEqual([c.body.created, c.body.updated, c.body.errors.length], [1, 1, 1]);
  const l = await admin.call('GET', '/apps/vehiculos/records?q=NUEVA1');
  assert.equal(l.body.rows[0].center_code, 'CC02');
});

test('exportación Excel y CSV', async () => {
  const x = await admin.call('GET', '/apps/vehiculos/export?format=xlsx');
  assert.equal(x.status, 200); assert.equal(x.body.subarray(0, 2).toString(), 'PK');
  const c = await admin.call('GET', '/apps/vehiculos/export?format=csv');
  const text = c.body.toString('utf8');
  assert.match(text, /^﻿Nº;Centro;Matrícula/);
  assert.ok(!text.includes('9876'), 'sin contraseñas por defecto');
  const cp = await admin.call('GET', '/apps/vehiculos/export?format=csv&passwords=1');
  assert.ok(cp.body.toString('utf8').includes('9876'));
});

test('compartir contraseña con enlace de un solo uso', async () => {
  const s = await admin.call('POST', `/apps/vehiculos/records/${ids.v1}/share`, { field: 'pin_tarjeta', channel: 'whatsapp', to: '600111222' });
  assert.match(s.body.url, /^https:\/\/wa\.me\/600111222\?text=/);
  const anon = client();
  const o = await anon.call('POST', `/share/${s.body.code}`);
  assert.equal(o.body.value, '9876');
  assert.equal((await anon.call('POST', `/share/${s.body.code}`)).status, 410);
});

test('diseño de columnas por usuario', async () => {
  await admin.call('PUT', '/apps/vehiculos/layout/list', { columns: ['matricula', '_center'] });
  const m = await admin.call('GET', '/apps/vehiculos');
  assert.deepEqual(m.body.layouts.list.columns, ['matricula', '_center']);
});

test('orden numérico y filtro por columna', async () => {
  const asc = await admin.call('GET', '/apps/vehiculos/records?sort=km&dir=asc');
  const kms = asc.body.rows.map((r) => r.data.km).filter((k) => k !== '');
  assert.deepEqual(kms, [...kms].sort((a, b) => a - b));
  const f = await admin.call('GET', '/apps/vehiculos/records?f_motor=Gasolina');
  assert.deepEqual(f.body.rows.map((r) => r.data.matricula), ['NUEVA1']);
});

test('la simulación detecta duplicados dentro del mismo fichero y no guarda nada', async () => {
  const csv = 'Matrícula;Marca\nDUP1;Renault\nDUP1;ford\n';
  const fd = new FormData(); fd.append('file', new Blob([csv], { type: 'text/csv' }), 'd.csv');
  const p = await admin.call('POST', '/apps/vehiculos/import/preview', undefined, { form: fd });
  const dry = await admin.call('POST', '/apps/vehiculos/import/commit', { token: p.body.token, mapping: p.body.mapping, dry_run: true });
  assert.deepEqual([dry.body.created, dry.body.errors.length], [1, 1]);
  const l = await admin.call('GET', '/apps/vehiculos/records?q=DUP1');
  assert.equal(l.body.total, 0);
});

test('logo de empresa: subir, ver y borrar', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const fd = new FormData(); fd.append('file', new Blob([png], { type: 'image/png' }), 'logo.png');
  assert.equal((await admin.call('POST', `/admin/companies/${ids.company}/logo`, undefined, { form: fd })).status, 200);
  const me = await admin.call('GET', '/me');
  assert.equal(me.body.companies.find((c) => c.id === ids.company).has_logo, 1);
  const img = await admin.call('GET', `/companies/${ids.company}/logo`);
  assert.equal(img.status, 200); assert.deepEqual(img.body, png);
  const list = await admin.call('GET', '/admin/companies');
  assert.ok(!('logo' in list.body[0]), 'el listado no incluye el binario');
  const svg = new FormData(); svg.append('file', new Blob(['<svg/>'], { type: 'image/svg+xml' }), 'x.svg');
  assert.equal((await admin.call('POST', `/admin/companies/${ids.company}/logo`, undefined, { form: svg })).status, 400);
  const anaC = client(); await anaC.login('ana@test.com', 'anapass123');
  assert.equal((await anaC.call('GET', `/companies/${ids.company}/logo`)).status, 200, 'los usuarios de la empresa ven el logo');
  assert.equal((await admin.call('DELETE', `/admin/companies/${ids.company}/logo`)).status, 200);
  assert.equal((await admin.call('GET', `/companies/${ids.company}/logo`)).status, 404);
});

test('pantalla de acceso: logo, nombre, texto y color de la organización', async () => {
  const anon = client();
  let o = await anon.call('GET', '/login-options');
  assert.equal(o.status, 200); assert.equal(o.body.logo, '');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const fd = new FormData(); fd.append('file', new Blob([png], { type: 'image/png' }), 'logo.png');
  assert.equal((await admin.call('POST', '/admin/settings/login-logo', undefined, { form: fd })).status, 200);
  const anaC = client(); await anaC.login('ana@test.com', 'anapass123');
  const fd2 = new FormData(); fd2.append('file', new Blob([png], { type: 'image/png' }), 'logo.png');
  assert.equal((await anaC.call('POST', '/admin/settings/login-logo', undefined, { form: fd2 })).status, 403, 'solo el super admin');
  const bad = new FormData(); bad.append('file', new Blob(['<svg onload="alert(1)"></svg>'], { type: 'image/svg+xml' }), 'x.svg');
  assert.equal((await admin.call('POST', '/admin/settings/login-logo', undefined, { form: bad })).status, 400, 'SVG con código: rechazado');
  assert.equal((await admin.call('PUT', '/admin/settings', { login_color: 'rojo' })).status, 400);
  assert.equal((await admin.call('PUT', '/admin/settings', { login_title: 'Mi Asociación', login_subtitle: 'Bienvenido', login_color: '#e85d1a' })).status, 200);
  o = await anon.call('GET', '/login-options');
  assert.deepEqual([o.body.title, o.body.subtitle, o.body.color], ['Mi Asociación', 'Bienvenido', '#e85d1a']);
  assert.match(o.body.logo, /^[0-9a-f]{10}$/);
  const img = await anon.call('GET', '/login-logo');
  assert.equal(img.status, 200, 'el logo se ve sin iniciar sesión'); assert.deepEqual(img.body, png);
  assert.equal((await admin.call('GET', '/me')).body.brand_logo, o.body.logo);
  assert.equal((await admin.call('DELETE', '/admin/settings/login-logo')).status, 200);
  assert.equal((await anon.call('GET', '/login-logo')).status, 404);
  await admin.call('PUT', '/admin/settings', { login_title: '', login_subtitle: '', login_color: '' });
});

test('aviso al iniciar sesión: texto legal, aceptación por versión y auditoría', async () => {
  const anaC = client(); await anaC.login('ana@test.com', 'anapass123');
  assert.equal((await anaC.call('GET', '/me')).body.login_notice, null);
  assert.equal((await admin.call('PUT', '/admin/settings', { login_notice_mode: 'siempre' })).status, 400);
  assert.equal((await admin.call('PUT', '/admin/settings', { login_notice_on: '1', login_notice_title: 'Aviso legal', login_notice_text: 'Texto **legal**', login_notice_mode: 'once', login_notice_accept: '1', ext_notice_text: 'Usa la VPN' })).status, 200);
  let me = (await anaC.call('GET', '/me')).body;
  assert.deepEqual([me.login_notice.title, me.login_notice.mode, me.login_notice.accept, me.login_notice.acked, me.ext_notice], ['Aviso legal', 'once', true, false, 'Usa la VPN']);
  assert.equal((await anaC.call('POST', '/me/notice', { ver: 'otra', accepted: true })).status, 409);
  assert.equal((await anaC.call('POST', '/me/notice', { ver: me.login_notice.ver, accepted: true })).status, 200);
  me = (await anaC.call('GET', '/me')).body;
  assert.equal(me.login_notice.acked, true);
  const au = await admin.call('GET', '/admin/audit?cat=accesos');
  assert.ok((au.body.rows || au.body.items || au.body).some((r) => r.action === 'notice_ok' && /Aviso legal/.test(r.summary)), 'la aceptación queda en la auditoría');
  // al cambiar el texto, hay que volver a aceptarlo
  await admin.call('PUT', '/admin/settings', { login_notice_text: 'Texto legal nuevo' });
  assert.equal((await anaC.call('GET', '/me')).body.login_notice.acked, false);
  await admin.call('PUT', '/admin/settings', { login_notice_on: '0', login_notice_title: '', login_notice_text: '', login_notice_accept: '0', ext_notice_text: '' });
  assert.equal((await anaC.call('GET', '/me')).body.login_notice, null);
});

test('sesión cerrada por inactividad: las consultas de fondo no cuentan y el 401 dice el motivo', async () => {
  const anaC = client(); await anaC.login('ana@test.com', 'anapass123');
  assert.equal((await admin.call('PUT', '/admin/settings', { session_idle_minutes: '5' })).status, 200);
  const sid = async () => (await db.get("SELECT s.id FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = 'ana@test.com' ORDER BY s.id DESC LIMIT 1")).id;
  const id = await sid();
  // hace 3 minutos: una consulta de fondo no la renueva; una normal sí
  await db.run('UPDATE sessions SET last_seen = UTC_TIMESTAMP() - INTERVAL 3 MINUTE WHERE id = ?', id);
  const bg = await fetch(`${base}/api/notifications/count`, { headers: { Cookie: anaC.cookie(), 'X-Background': '1' } });
  assert.equal(bg.status, 200);
  assert.ok((await db.get('SELECT TIMESTAMPDIFF(SECOND, last_seen, UTC_TIMESTAMP()) s FROM sessions WHERE id = ?', id)).s >= 170, 'la consulta de fondo no cuenta como actividad');
  // hace 6 minutos: cerrada por inactividad, con el motivo
  await db.run('UPDATE sessions SET last_seen = UTC_TIMESTAMP() - INTERVAL 6 MINUTE WHERE id = ?', id);
  const r = await anaC.call('GET', '/me');
  assert.deepEqual([r.status, r.body.reason], [401, 'idle']);
  assert.match(r.body.error, /inactividad/);
  await admin.call('PUT', '/admin/settings', { session_idle_minutes: '0' });
});

test('filtro por rango de fechas (calendario)', async () => {
  await admin.call('PUT', `/apps/vehiculos/records/${ids.v1}`, { data: { itv_proxima: '2027-03-05' } });
  const inR = await admin.call('GET', '/apps/vehiculos/records?date_field=itv_proxima&from=2027-03-01&to=2027-03-31');
  assert.deepEqual(inR.body.rows.map((r) => r.id), [ids.v1]);
  const outR = await admin.call('GET', '/apps/vehiculos/records?date_field=itv_proxima&from=2027-04-01&to=2027-04-30');
  assert.equal(outR.body.total, 0);
  assert.equal((await admin.call('GET', '/apps/vehiculos/records?date_field=marca')).status, 400);
});

test('copia de seguridad y restauración', async () => {
  const b = await admin.call('POST', '/admin/backups');
  assert.equal(b.status, 201); assert.match(b.body.name, /_manual\.json\.gz$/);
  const before = (await admin.call('GET', '/apps/vehiculos/records')).body.total;
  // cambio posterior a la copia: se perderá al restaurar
  await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: 'TRAS-COPIA' } });
  const file = await admin.call('GET', `/admin/backups/${b.body.name}`);
  assert.equal(file.status, 200); assert.equal(file.body[0], 0x1f, 'gzip');
  const r = await admin.call('POST', `/admin/backups/${b.body.name}/restore`);
  assert.equal(r.status, 200); assert.match(r.body.safety, /antes-restaurar/);
  assert.equal((await admin.call('GET', '/me')).status, 401, 'la restauración cierra las sesiones');
  await admin.login('admin@erp.local', 'superadmin123');
  const after = await admin.call('GET', '/apps/vehiculos/records');
  assert.equal(after.body.total, before);
  assert.ok(!after.body.rows.some((x) => x.data.matricula === 'TRAS-COPIA'));
  const pw = await admin.call('GET', `/apps/vehiculos/records/${ids.v1}/password/pin_tarjeta`);
  assert.equal(pw.body.value, '9876', 'las contraseñas siguen descifrándose');
  const list = await admin.call('GET', '/admin/backups');
  assert.ok(list.body.list.some((x) => x.kind === 'antes-restaurar'));
  // subir un archivo de otra instalación (otra APP_SECRET): avisa y solo restaura con force
  const zlib = require('zlib');
  const lines = zlib.gunzipSync(file.body).toString('utf8').trim().split('\n');
  const head = JSON.parse(lines[0]);
  assert.equal(head.format, 'erp-dump'); assert.ok(head.tables.includes('record_counters'), 'la numeración va en la copia');
  const other = { ...head, canary: 'enc:v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
  const fd = new FormData(); fd.append('file', new Blob([zlib.gzipSync([JSON.stringify(other), ...lines.slice(1)].join('\n') + '\n')]), 'otra.json.gz');
  const up = await admin.call('POST', '/admin/backups-upload?restore=1', undefined, { form: fd });
  assert.equal(up.status, 409); assert.equal(up.body.code, 'secret_mismatch');
  const bad = new FormData(); bad.append('file', new Blob(['hola']), 'x.json.gz');
  assert.equal((await admin.call('POST', '/admin/backups-upload', undefined, { form: bad })).status, 400);
  assert.equal((await admin.call('GET', '/admin/backups/..%2F..%2Fetc%2Fpasswd')).status, 400);
});

test('copias: las antiguas (un único JSON) se siguen restaurando; los PDF fijos y la numeración sobreviven', async () => {
  const zlib = require('zlib');
  const b = (await admin.call('POST', '/admin/backups')).body;
  const lines = zlib.gunzipSync((await admin.call('GET', `/admin/backups/${b.name}`)).body).toString('utf8').trim().split('\n');
  const head = JSON.parse(lines[0]);
  // copia antigua: { format: 'erp-backup', tables: { t: [filas] } }, sin contadores y con los binarios como { type: 'Buffer' }
  const tables = {};
  for (const l of lines.slice(1)) { const { t, r } = JSON.parse(l); if (t === 'record_counters') continue; (tables[t] = tables[t] || []).push(r); }
  const pdf = Buffer.from('%PDF-1.4 fijo');
  tables.app_files = [{ id: 900, app_id: 1, name: 'condiciones.pdf', mime: 'application/pdf', size: pdf.length, data: JSON.parse(JSON.stringify(pdf)), created_at: '2026-01-01 00:00:00', deleted_at: null }];
  const legacy = { format: 'erp-backup', version: 1, created_at: head.created_at, canary: head.canary, tables };
  const fd = new FormData(); fd.append('file', new Blob([zlib.gzipSync(JSON.stringify(legacy))]), 'antigua.json.gz');
  const up = await admin.call('POST', '/admin/backups-upload?restore=1', undefined, { form: fd });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  await admin.login('admin@erp.local', 'superadmin123');
  const { get } = db;
  // (tras restaurar, los archivos que venían dentro de la copia se pasan solos al almacén de archivos)
  const f = await get('SELECT data, blob_hash FROM app_files WHERE id = 900');
  const content = f.blob_hash ? await require('../server/storage').getFile(f.blob_hash) : Buffer.from(f.data);
  assert.equal(content.toString(), '%PDF-1.4 fijo', 'el PDF vuelve intacto');
  // la numeración sigue después del último Nº (antes, en un servidor nuevo, repetía números y fallaba)
  await db.run('DELETE FROM record_counters');
  await db.syncCounters();
  const last = (await get("SELECT MAX(number) n FROM records r JOIN apps a ON a.id = r.app_id AND a.`key` = 'vehiculos' WHERE r.company_id = (SELECT company_id FROM records WHERE id = ?)", ids.v1)).n;
  const nv = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: 'NUM-SIGUE' } });
  assert.equal(nv.status, 201); assert.equal(nv.body.number, last + 1);
  await db.run('DELETE FROM app_files WHERE id = 900');
});

test('cada usuario solo ve los centros que tiene asignados', async () => {
  const ana = client(); await ana.login('ana@test.com', 'anapass123');
  const m = await ana.call('GET', '/apps/vehiculos');
  assert.deepEqual(m.body.centers.map((c) => c.id), [ids.c1]);
  assert.equal(m.body.can_view_without_center, false);
  const me = await ana.call('GET', '/me');
  const cs = await ana.call('GET', `/companies/${me.body.company_id}/centers`);
  assert.deepEqual(cs.body.map((c) => c.id), [ids.c1]);
  // el super admin ve todos
  const all = await admin.call('GET', '/apps/vehiculos');
  assert.ok(all.body.centers.length >= 2 && all.body.can_view_without_center);
  // importar en un centro no asignado: "no encontrado"
  const fd = new FormData(); fd.append('file', new Blob(['Matrícula;Centro\nIMP-C2;CC02\n'], { type: 'text/csv' }), 'c.csv');
  const p = await ana.call('POST', '/apps/vehiculos/import/preview', undefined, { form: fd });
  if (p.status === 200) {
    const r = await ana.call('POST', '/apps/vehiculos/import/commit', { token: p.body.token, mapping: p.body.mapping, dry_run: true });
    assert.match(r.body.errors[0], /no encontrado/);
  } else assert.equal(p.status, 403); // el rol Editor no importa
});

test('vista calendario configurable por aplicación (por defecto en Recados y Vehículos)', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  assert.deepEqual(apps.filter((a) => a.calendar).map((a) => a.key), ['vehiculos', 'recados']);
  const veh = apps.find((a) => a.key === 'vehiculos');
  await admin.call('PUT', `/admin/apps/${veh.id}`, { calendar: true });
  assert.equal((await admin.call('GET', '/apps/vehiculos')).body.app.calendar, 1);
  await admin.call('PUT', `/admin/apps/${veh.id}`, { calendar: false });
  assert.equal((await admin.call('GET', '/apps/vehiculos')).body.app.calendar, 0);
  await admin.call('PUT', `/admin/apps/${veh.id}`, { calendar: true });
});

test('centros: cuenta corriente (IBAN) como campo dinámico validado', async () => {
  const fields = (await admin.call('GET', '/admin/entity-fields/centers')).body;
  assert.ok(fields.some((f) => f.key === 'iban' && f.type === 'iban'), 'la migración crea el campo IBAN');
  const ok = await admin.call('PUT', `/admin/centers/${ids.c1}`, { extra: { iban: 'es91 2100 0418 4502 0005 1332' } });
  assert.equal(ok.status, 200); assert.equal(ok.body.extra.iban, 'ES9121000418450200051332');
  const bad = await admin.call('PUT', `/admin/centers/${ids.c1}`, { extra: { iban: 'ES91 2100 0418 4502 0005 1333' } });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /dígitos de control/);
  // editar otro dato no borra el IBAN
  await admin.call('PUT', `/admin/centers/${ids.c1}`, { notes: 'nota' });
  const list = (await admin.call('GET', '/admin/centers')).body;
  assert.equal(list.find((c) => c.id === ids.c1).extra.iban, 'ES9121000418450200051332');
  const h = await admin.call('GET', `/admin/audit?entity=centers`);
  assert.ok(h.body.rows.some((r) => r.changes.some((c) => c.field === 'iban')), 'el cambio queda en la auditoría');
});

test('campos dinámicos de centros y empresas desde super admin', async () => {
  const f = await admin.call('POST', '/admin/entity-fields/centers', { label: 'Responsable del centro', type: 'text', required: true });
  assert.equal(f.status, 201); assert.equal(f.body.key, 'responsable_del_centro');
  const tel = await admin.call('POST', '/admin/entity-fields/companies', { label: 'Banco', type: 'select', choices: 'Santander\nBBVA\nCaixaBank' });
  assert.equal(tel.status, 201);
  // obligatorio
  const miss = await admin.call('PUT', `/admin/centers/${ids.c2}`, { extra: {} });
  assert.equal(miss.status, 400); assert.match(miss.body.error, /Responsable del centro: obligatorio/);
  const ok = await admin.call('PUT', `/admin/centers/${ids.c2}`, { extra: { responsable_del_centro: 'Marta' } });
  assert.equal(ok.body.extra.responsable_del_centro, 'Marta');
  const c = await admin.call('PUT', `/admin/companies/${ids.company}`, { extra: { banco: 'bbva' } });
  assert.equal(c.body.extra.banco, 'BBVA');
  assert.equal((await admin.call('PUT', `/admin/companies/${ids.company}`, { extra: { banco: 'Otro' } })).status, 400);
  // claves reservadas y contraseñas no permitidas
  assert.equal((await admin.call('POST', '/admin/entity-fields/centers', { label: 'Clave', type: 'password' })).status, 400);
  const r = await admin.call('POST', '/admin/entity-fields/centers', { label: 'Name', type: 'text' });
  assert.notEqual(r.body.key, 'name');
  assert.equal((await admin.call('GET', '/admin/entity-fields/usuarios')).status, 404);
  // desactivar el obligatorio para no afectar a otras pruebas
  await admin.call('PUT', `/admin/entity-fields/centers/${f.body.id}`, { active: false });
  assert.equal((await admin.call('PUT', `/admin/centers/${ids.c2}`, { name: 'Centro Norte' })).status, 200);
});

test('ancho de campo (6 tamaños) y máximo de caracteres', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const veh = apps.find((a) => a.key === 'vehiculos');
  assert.ok(veh.fields.every((f) => ['xs', 'sm', 'md', 'lg', 'xl', 'full'].includes(f.width)), 'los anchos antiguos se convierten');
  const mat = veh.fields.find((f) => f.key === 'matricula');
  assert.equal((await admin.call('PUT', `/admin/fields/${mat.id}`, { width: 'xs', max_length: 8 })).status, 200);
  const upd = (await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'vehiculos').fields.find((f) => f.key === 'matricula');
  assert.deepEqual([upd.width, upd.max_length], ['xs', 8]);
  const long = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '123456789' } });
  assert.equal(long.status, 400); assert.match(long.body.error, /máximo 8 caracteres/);
  assert.equal((await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: 'MAX8-OK' } })).status, 201);
  // valores antiguos se aceptan y se traducen; valores raros caen en «md»; límite inválido da error
  await admin.call('PUT', `/admin/fields/${mat.id}`, { width: 'half', max_length: '' });
  let f2 = (await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'vehiculos').fields.find((f) => f.key === 'matricula');
  assert.deepEqual([f2.width, f2.max_length], ['md', null]);
  assert.equal((await admin.call('PUT', `/admin/fields/${mat.id}`, { max_length: -3 })).status, 400);
  const pin = veh.fields.find((f) => f.key === 'pin_tarjeta');
  await admin.call('PUT', `/admin/fields/${pin.id}`, { max_length: 4 });
  assert.equal((await admin.call('PUT', `/apps/vehiculos/records/${ids.v1}`, { data: { pin_tarjeta: '123456' } })).status, 400, 'también en contraseñas');
  await admin.call('PUT', `/admin/fields/${pin.id}`, { max_length: '' });
});

test('tipo de campo Dirección IP: validación, normalización y orden', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const fib = apps.find((a) => a.key === 'fibras');
  assert.equal(fib.fields.find((f) => f.key === 'ip_fija').type, 'ip', 'IP fija de Fibras usa el tipo IP');
  const mk = (ip) => admin.call('POST', '/apps/fibras/records', { center_id: ids.c1, data: { ubicacion: 'Sede ' + ip, ip_fija: ip } });
  const a = await mk('192.168.001.010'); assert.equal(a.status, 201); assert.equal(a.body.data.ip_fija, '192.168.1.10');
  assert.equal((await mk('10.0.0.0/24')).body.data.ip_fija, '10.0.0.0/24');
  assert.equal((await mk('192.168.1.2')).status, 201);
  assert.equal((await mk('FE80::1')).body.data.ip_fija, 'fe80::1');
  for (const bad of ['192.168.1.256', '192.168.1', '1.2.3.4/33', 'abc', '1.2.3.4.5']) {
    const r = await mk(bad); assert.equal(r.status, 400, bad); assert.match(r.body.error, /IP no válida/);
  }
  const asc = await admin.call('GET', '/apps/fibras/records?sort=ip_fija&dir=asc');
  const ips = asc.body.rows.map((r) => r.data.ip_fija);
  assert.deepEqual(ips.slice(0, 3), ['10.0.0.0/24', '192.168.1.2', '192.168.1.10'], 'orden numérico, no alfabético');
});

test('diseñador de formularios: secciones, orden, anchos y pestañas', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const veh = apps.find((a) => a.key === 'vehiculos');
  const r = await admin.call('PUT', `/admin/apps/${veh.id}/design`, {
    items: ['matricula', 'marca', { section: '  Seguro  ' }, 'seguro_compania', 'seguro_poliza', 'no_existe', 'marca', { section: '' }, 'itv_proxima'],
    widths: { matricula: 'sm', seguro_poliza: 'lg', marca: 'enorme' }, tabs: true,
  });
  assert.equal(r.status, 200);
  const after = (await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'vehiculos');
  const layout = JSON.parse(after.form_layout);
  assert.deepEqual(layout, { tabs: true, items: ['matricula', 'marca', { section: 'Seguro' }, 'seguro_compania', 'seguro_poliza', { section: 'Sección' }, 'itv_proxima'], label_size: null, input_size: null },
    'limpia claves desconocidas, duplicados y títulos vacíos');
  const f = Object.fromEntries(after.fields.map((x) => [x.key, x]));
  assert.equal(f.matricula.width, 'sm'); assert.equal(f.seguro_poliza.width, 'lg'); assert.notEqual(f.marca.width, 'enorme');
  assert.ok(f.matricula.sort < f.seguro_compania.sort && f.seguro_compania.sort < f.itv_proxima.sort, 'el orden del diseño se guarda');
  assert.equal((await admin.call('GET', '/apps/vehiculos')).body.app.form_layout, after.form_layout, 'el formulario recibe el diseño');
  const ana = client(); await ana.login('ana@test.com', 'anapass123');
  assert.equal((await ana.call('PUT', `/admin/apps/${veh.id}/design`, { items: [] })).status, 403, 'solo super admin');
});

test('diseñador: altura en filas solo para texto largo y selección múltiple', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const cred = apps.find((a) => a.key === 'credenciales');
  const items = cred.fields.map((f) => f.key);
  const r = await admin.call('PUT', `/admin/apps/${cred.id}/design`, { items, widths: { notas: 'md' }, heights: { notas: 3, servicio: 4, usuario: 99 } });
  assert.equal(r.status, 200);
  const f = Object.fromEntries((await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'credenciales').fields.map((x) => [x.key, x]));
  assert.deepEqual([f.notas.height, f.notas.width], [3, 'md'], 'texto largo admite altura');
  assert.equal(f.servicio.height, 1, 'un campo de una línea no cambia de altura');
  await admin.call('PUT', `/admin/apps/${cred.id}/design`, { items, heights: { notas: 99 } });
  const n = (await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'credenciales').fields.find((x) => x.key === 'notas');
  assert.equal(n.height, 8, 'máximo 8 filas');
});

test('número de trabajo por app: empieza en 1000, se busca y no se reutiliza', async () => {
  const mk = (t) => admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: t } });
  const a = await mk('Parte A'), b = await mk('Parte B');
  assert.equal(a.body.number, 1000); assert.equal(b.body.number, 1001);
  const v = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: 'NUM-1' } });
  assert.ok(v.body.number >= 1000, 'cada app tiene su propia numeración');
  const s = await admin.call('GET', '/apps/recados/records?q=1001');
  assert.deepEqual(s.body.rows.map((r) => r.number), [1001], 'búsqueda por número');
  // borrar definitivamente el último no hace que se reutilice su número
  await admin.call('DELETE', `/apps/recados/records/${b.body.id}`);
  await admin.call('DELETE', `/apps/recados/records/${b.body.id}/purge`);
  assert.equal((await mk('Parte C')).body.number, 1002);
  // cambiar el inicio de numeración
  const rec = (await admin.call('GET', '/admin/apps')).body.find((x) => x.key === 'recados');
  await admin.call('PUT', `/admin/apps/${rec.id}`, { number_start: 5000 });
  assert.equal((await mk('Parte D')).body.number, 5000);
  const csv = (await admin.call('GET', '/apps/recados/export?format=csv')).body.toString('utf8');
  assert.match(csv, /\n5000;/, 'la exportación lleva el Nº');
});

test('campo Firma: se guarda la imagen y la fecha, no se reenvía en listados ni en la auditoría', async () => {
  const rec = (await admin.call('GET', '/admin/apps')).body.find((x) => x.key === 'recados');
  await admin.call('POST', `/admin/apps/${rec.id}/fields`, { label: 'Firma del cliente', type: 'signature' });
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const r = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Firmado', firma_del_cliente: png } });
  assert.equal(r.status, 201); assert.equal(r.body.data.firma_del_cliente.img, png); assert.ok(r.body.data.firma_del_cliente.at);
  const at = r.body.data.firma_del_cliente.at;
  // editar otro campo enviando la misma firma conserva la fecha original
  const u = await admin.call('PUT', `/apps/recados/records/${r.body.id}`, { data: { titulo: 'Firmado 2', firma_del_cliente: png } });
  assert.equal(u.body.data.firma_del_cliente.at, at);
  const list = await admin.call('GET', `/apps/recados/records?q=${r.body.number}`);
  assert.deepEqual(list.body.rows[0].data.firma_del_cliente, { signed: true, at }, 'el listado no lleva la imagen');
  const hist = await admin.call('GET', `/apps/recados/records/${r.body.id}/history`);
  assert.ok(!JSON.stringify(hist.body).includes('base64'), 'la auditoría no guarda la imagen');
  assert.equal((await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'X', firma_del_cliente: 'data:text/html,<b>' } })).status, 400);
});

test('campo Imagen: varias fotos, se sirven con permisos, se quitan y se borran con el registro', async () => {
  const veh = (await admin.call('GET', '/admin/apps')).body.find((x) => x.key === 'vehiculos');
  const f = await admin.call('POST', `/admin/apps/${veh.id}/fields`, { label: 'Fotos', type: 'image', multiple: true });
  assert.equal(f.status, 201);
  const fld = (await admin.call('GET', '/admin/apps')).body.find((x) => x.key === 'vehiculos').fields.find((x) => x.key === 'fotos');
  assert.equal(fld.options.multiple, true);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const r = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: 'FOTO-1', fotos: [{ data: png, name: 'a.png' }, { data: png, name: 'b.png' }] } });
  assert.equal(r.status, 201);
  const imgs = r.body.data.fotos; assert.equal(imgs.length, 2); assert.ok(imgs[0].id && !imgs[0].b64);
  const file = await admin.call('GET', `/apps/vehiculos/records/${r.body.id}/files/${imgs[0].id}`);
  assert.equal(file.status, 200); assert.equal(file.body.subarray(1, 4).toString(), 'PNG');
  assert.match(file.headers.get('content-security-policy'), /default-src 'none'.*sandbox/, 'los archivos subidos no pueden ejecutar nada');
  const list = await admin.call('GET', `/apps/vehiculos/records?q=FOTO-1`);
  assert.equal(list.body.rows[0].data.fotos.count, 2, 'el listado no lleva las imágenes'); assert.deepEqual(Object.keys(list.body.rows[0].data.fotos).sort(), ['count', 'first'], 'solo cuántas y la primera (su id)');
  // el usuario del otro centro no puede verlas
  const ana = client(); await ana.login('ana@test.com', 'anapass123');
  await admin.call('PUT', `/apps/vehiculos/records/${r.body.id}`, { center_id: ids.c2 });
  assert.equal((await ana.call('GET', `/apps/vehiculos/records/${r.body.id}/files/${imgs[0].id}`)).status, 403);
  // quitar una imagen la borra
  const u = await admin.call('PUT', `/apps/vehiculos/records/${r.body.id}`, { data: { fotos: [{ id: imgs[1].id }] } });
  assert.deepEqual(u.body.data.fotos.map((x) => x.id), [imgs[1].id]);
  assert.equal((await admin.call('GET', `/apps/vehiculos/records/${r.body.id}/files/${imgs[0].id}`)).status, 404);
  assert.equal((await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: 'FOTO-2', fotos: [{ data: 'data:text/html;base64,PGI+' }] } })).status, 400);
  const h = await admin.call('GET', `/apps/vehiculos/records/${r.body.id}/history`);
  assert.ok(!JSON.stringify(h.body).includes('iVBOR'), 'la auditoría no guarda la imagen');
  await admin.call('DELETE', `/apps/vehiculos/records/${r.body.id}`);
  await admin.call('DELETE', `/apps/vehiculos/records/${r.body.id}/purge`);
  const { get } = db; assert.equal((await get('SELECT COUNT(*) n FROM record_files WHERE record_id = ?', r.body.id)).n, 0);
  await admin.call('PUT', `/admin/fields/${fld.id}`, { active: false });
});

test('botones de acción en el diseño: validación y acción de correo', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const rec = apps.find((a) => a.key === 'recados');
  const items = rec.fields.map((f) => f.key);
  const ok = await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items: [
    { button: { id: 'hecho01', label: '✔ Marcar hecho', action: 'set_fields', color: 'ok', sets: [{ field: 'estado', value: 'Hecho' }, { field: 'fecha_realizado', value: '{hoy}' }, { field: 'no_existe', value: 'x' }], save: true,
      condition: { field: 'estado', op: 'ne', value: 'Hecho' } } },
    { button: { id: 'mapa01', label: 'Mapa', action: 'open_url', url: 'https://maps.google.com/?q={titulo}' } },
    { button: { id: 'mail01', label: 'Enviar', action: 'email', to_fixed: 'jefe@empresa.com', subject: 'Parte {numero}', body: 'Trabajo {titulo} en {centro}' } },
    ...items] });
  assert.equal(ok.status, 200);
  const layout = JSON.parse((await admin.call('GET', '/apps/recados')).body.app.form_layout);
  const btns = layout.items.filter((x) => x.button).map((x) => x.button);
  assert.deepEqual(btns.map((b) => b.id), ['hecho01', 'mapa01', 'mail01']);
  assert.deepEqual(btns[0].sets.map((s) => s.field), ['estado', 'fecha_realizado'], 'descarta campos inexistentes');
  // enlaces peligrosos y botones mal configurados se rechazan
  const bad = (button) => admin.call('PUT', `/admin/apps/${rec.id}/design`, { items: [{ button }, ...items] });
  assert.equal((await bad({ label: 'X', action: 'open_url', url: 'javascript:alert(1)' })).status, 400);
  assert.equal((await bad({ label: 'X', action: 'email', to_fixed: 'no-es-email' })).status, 400);
  assert.equal((await bad({ label: 'X', action: 'set_fields', sets: [] })).status, 400);
  // acción de correo: sin SMTP configurado avisa; un botón que no es de correo no envía nada
  const r = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Con botón' } });
  const mail = await admin.call('POST', `/apps/recados/records/${r.body.id}/action/mail01`);
  assert.equal(mail.status, 400); assert.match(mail.body.error, /SMTP/);
  assert.equal((await admin.call('POST', `/apps/recados/records/${r.body.id}/action/mapa01`)).status, 404);
  // vuelve a dejar el diseño sin botones para el resto de pruebas
  await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items });
});

test('botón de correo: envía el parte en PDF como adjunto (SMTP de pruebas)', async () => {
  const { SMTPServer } = require('smtp-server');
  const { simpleParser } = require('mailparser');
  const received = [];
  const smtp = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onData(stream, s, cb) { simpleParser(stream).then((m) => { received.push(m); cb(); }, cb); } });
  await new Promise((ok) => smtp.listen(0, '127.0.0.1', ok));
  try {
    await admin.call('PUT', '/admin/settings', { smtp_host: '127.0.0.1', smtp_port: String(smtp.server.address().port), smtp_user: '', smtp_from: 'partes@test.com', smtp_secure: '0' });
    const apps = (await admin.call('GET', '/admin/apps')).body;
    const rec = apps.find((a) => a.key === 'recados');
    const items = rec.fields.map((f) => f.key);
    await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items: [...items,
      { button: { id: 'mailpdf1', label: 'Enviar parte', action: 'email', to_fixed: 'cliente@test.com', subject: 'Parte Nº {numero}', body: 'Adjunto el parte {titulo}', attach_pdf: true } }] });
    const r = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Parte con PDF' } });
    const pdf = Buffer.from('%PDF-1.4\n% prueba\n%%EOF').toString('base64');
    const s = await admin.call('POST', `/apps/recados/records/${r.body.id}/action/mailpdf1`, { pdf });
    assert.equal(s.status, 200);
    await new Promise((ok) => setTimeout(ok, 300));
    const m = received.pop();
    assert.equal(m.subject, `Parte Nº ${r.body.number}`);
    assert.match(m.text, /Adjunto el parte Parte con PDF/);
    assert.equal(m.attachments.length, 1);
    assert.equal(m.attachments[0].filename, `Recados_${r.body.number}.pdf`);
    assert.equal(m.attachments[0].contentType, 'application/pdf');
    // un adjunto que no es PDF se rechaza
    const bad = await admin.call('POST', `/apps/recados/records/${r.body.id}/action/mailpdf1`, { pdf: Buffer.from('<html>').toString('base64') });
    assert.equal(bad.status, 400);
    const h = await admin.call('GET', `/apps/recados/records/${r.body.id}/history`);
    assert.ok(h.body.some((x) => x.action === 'email' && /PDF/.test(x.summary)), 'queda en el historial');
    await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items });
  } finally {
    await admin.call('PUT', '/admin/settings', { smtp_host: '' });
    await new Promise((ok) => smtp.close(ok));
  }
});

test('revisión: búsqueda sin falsos positivos, abiertos/cerrados, míos, usuarios por empresa y permisos de correo', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const me = (await admin.call('GET', '/me')).body;
  const a = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Revisión A', estado: 'Pendiente', asignado_a: me.id, firma_del_cliente: png } });
  const b = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Revisión B', estado: 'Hecho' } });
  assert.equal(a.status, 201); assert.equal(b.status, 201);
  // la búsqueda no entra en la firma (base64) ni en contraseñas cifradas
  assert.equal((await admin.call('GET', '/apps/recados/records?q=iVBORw0KGgo')).body.total, 0);
  assert.equal((await admin.call('GET', '/apps/vehiculos/records?q=enc:v1')).body.total, 0);
  // se puede buscar por el nombre del usuario asignado
  assert.ok((await admin.call('GET', '/apps/recados/records?q=Administrador')).body.rows.some((r) => r.id === a.body.id));
  // abiertos / cerrados / míos
  const open = (await admin.call('GET', '/apps/recados/records?state=open&size=500')).body.rows.map((r) => r.id);
  const closed = (await admin.call('GET', '/apps/recados/records?state=closed&size=500')).body.rows.map((r) => r.id);
  assert.ok(open.includes(a.body.id) && !open.includes(b.body.id));
  assert.ok(closed.includes(b.body.id) && !closed.includes(a.body.id));
  const mine = (await admin.call('GET', '/apps/recados/records?mine=1&size=500')).body.rows.map((r) => r.id);
  assert.ok(mine.includes(a.body.id) && !mine.includes(b.body.id));
  // resumen del inicio
  const rec = (await admin.call('GET', '/apps')).body.find((x) => x.key === 'recados');
  assert.ok(rec.stats.open >= 1 && rec.stats.mine >= 1 && 'overdue' in rec.stats);
  // usuarios de otra empresa no aparecen en los desplegables
  const other = await admin.call('POST', '/admin/companies', { name: 'Otra Empresa' });
  const roles = (await admin.call('GET', '/admin/roles')).body.roles;
  await admin.call('POST', '/admin/users', { name: 'Ajeno', email: 'ajeno@otra.com', password: 'ajenopass1', assignments: [{ company_id: other.body.id, role_id: roles[0].id }] });
  const meta = await admin.call('GET', '/apps/recados', undefined, { company: ids.company });
  assert.ok(!meta.body.users.some((u) => u.email === 'ajeno@otra.com'));
  // configuración de estado validada
  assert.equal((await admin.call('PUT', `/admin/apps/${rec.id}`, { status_field: 'titulo' })).status, 400);
  // enviar por correo requiere exportar: Ana (Editor) sí; un rol de consulta no
  const items = (await admin.call('GET', '/admin/apps')).body.find((x) => x.key === 'recados').fields.map((f) => f.key);
  await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items: [...items, { button: { id: 'mailrev1', label: 'Enviar', action: 'email', to_fixed: 'x@test.com' } }] });
  const consulta = roles.find((r) => r.name === 'Consulta');
  await admin.call('POST', '/admin/users', { name: 'Solo Ver', email: 'ver@test.com', password: 'verpass123', assignments: [{ company_id: ids.company, role_id: consulta.id }] });
  const ver = client(); await ver.login('ver@test.com', 'verpass123');
  assert.equal((await ver.call('POST', `/apps/recados/records/${a.body.id}/action/mailrev1`)).status, 403);
  // con el permiso «Enviar por correo» en su rol, sí puede (aunque no tenga «Exportar»)
  const recApp = (await admin.call('GET', '/admin/apps')).body.find((x) => x.key === 'recados');
  const perms = consulta.permissions.map((p) => (p.app_id === recApp.id ? { ...p, can_email: 1 } : p));
  await admin.call('PUT', `/admin/roles/${consulta.id}`, { permissions: perms });
  const r2 = await ver.call('POST', `/apps/recados/records/${a.body.id}/action/mailrev1`);
  assert.notEqual(r2.status, 403, 'ya no es un problema de permisos');
  await admin.call('PUT', `/admin/roles/${consulta.id}`, { permissions: consulta.permissions });
  await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items });
});

test('revisión: los registros de un usuario desactivado siguen mostrando su nombre', async () => {
  const roles = (await admin.call('GET', '/admin/roles')).body.roles;
  const u = await admin.call('POST', '/admin/users', { name: 'Temporal', email: 'temp@test.com', password: 'temppass12', assignments: [{ company_id: ids.company, role_id: roles[0].id }] });
  await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'De Temporal', asignado_a: u.body.id } });
  await admin.call('PUT', `/admin/users/${u.body.id}`, { active: false });
  const meta = (await admin.call('GET', '/apps/recados')).body;
  assert.ok(!meta.users.some((x) => x.id === u.body.id), 'no se ofrece para elegir');
  assert.equal(meta.user_names[u.body.id], 'Temporal', 'pero se conoce su nombre');
});

test('modo accesible solo para los usuarios marcados como invidentes', async () => {
  const roles = (await admin.call('GET', '/admin/roles')).body.roles;
  const consulta = roles.find((r) => r.name === 'Consulta');
  const r = await admin.call('POST', '/admin/users', { name: 'Pepe', email: 'pepe@test.com', password: 'pepepass123', must_change_password: false, accessible: true,
    assignments: [{ company_id: ids.company, center_id: null, role_id: consulta.id }] });
  assert.equal(r.status, 201);
  const pepe = client();
  await pepe.login('pepe@test.com', 'pepepass123');
  assert.equal((await pepe.call('GET', '/me')).body.accessible, true);
  const ul = await admin.call('GET', '/admin/users');
  assert.equal(ul.status, 200, JSON.stringify(ul.body));
  const u = ul.body.find((x) => x.email === 'pepe@test.com');
  assert.equal(u.accessible, 1);
  await admin.call('PUT', `/admin/users/${u.id}`, { accessible: false });
  assert.equal((await pepe.call('GET', '/me')).body.accessible, false);
  assert.equal((await admin.call('GET', '/me')).body.accessible, false, 'por defecto, desactivado');
});

test('asistente por voz: configuración por app y Recados con dirección, teléfono, email y solicitante libre', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const rec = apps.find((a) => a.key === 'recados');
  assert.deepEqual(JSON.parse(rec.voice_fields), ['*'], 'por defecto pregunta todos los campos');
  const types = Object.fromEntries(rec.fields.map((f) => [f.key, f.type]));
  assert.equal(types.solicitante, 'text');
  assert.equal(types.direccion, 'text'); assert.equal(types.telefono, 'phone'); assert.equal(types.email, 'email');
  // no se pueden preguntar por voz firmas, imágenes o contraseñas
  const sigKey = rec.fields.find((f) => f.type === 'signature');
  const bad = await admin.call('PUT', `/admin/apps/${rec.id}`, { voice_fields: ['titulo', 'nope'] });
  assert.equal(bad.status, 400);
  if (sigKey) assert.equal((await admin.call('PUT', `/admin/apps/${rec.id}`, { voice_fields: [sigKey.key] })).status, 400);
  assert.equal((await admin.call('PUT', `/admin/apps/${rec.id}`, { voice_fields: ['*', 'titulo'] })).status, 200);
  assert.deepEqual(JSON.parse((await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'recados').voice_fields), ['*']);
  assert.equal(bad.status, 400);
  const ok = await admin.call('PUT', `/admin/apps/${rec.id}`, { voice_fields: ['solicitante', 'telefono'] });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse((await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'recados').voice_fields), ['solicitante', 'telefono']);
  await admin.call('PUT', `/admin/apps/${rec.id}`, { voice_fields: JSON.parse(rec.voice_fields) });
  // un recado recogido por el asistente se guarda como cualquier otro
  const r = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Recoger paquete', solicitante: 'Juana Pérez', direccion: 'C/ Mayor 5', telefono: '612345678', email: 'juana@ejemplo.com', descripcion: 'Recoger paquete', fecha_limite: '2026-12-15', estado: 'Pendiente' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.solicitante, 'Juana Pérez');
});

test('grupos de trabajo por sede con campos dinámicos, papelera y copia de seguridad', async () => {
  assert.equal((await admin.call('POST', '/admin/work_groups', { name: 'Sin sede' })).status, 400);
  // campo dinámico propio de los grupos
  const f = await admin.call('POST', '/admin/entity-fields/work_groups', { label: 'Responsable del grupo', type: 'text', required: true });
  assert.equal(f.status, 201);
  assert.equal((await admin.call('POST', '/admin/work_groups', { center_id: ids.c1, name: 'Mantenimiento' })).status, 400, 'campo dinámico obligatorio');
  const g = await admin.call('POST', '/admin/work_groups', { center_id: ids.c1, code: 'G01', name: 'Mantenimiento', extra: { [f.body.key]: 'Luis' } });
  assert.equal(g.status, 201);
  assert.equal(g.body.extra[f.body.key], 'Luis');
  await admin.call('POST', '/admin/work_groups', { center_id: ids.c2, code: 'G01', name: 'Limpieza', extra: { [f.body.key]: 'Ana' } });
  const list = (await admin.call('GET', '/admin/work_groups')).body;
  assert.deepEqual(list.map((x) => [x.center_id, x.name]).sort(), [[ids.c1, 'Mantenimiento'], [ids.c2, 'Limpieza']].sort());
  assert.ok(list[0].center_name && list[0].company_name);
  const up = await admin.call('PUT', `/admin/work_groups/${g.body.id}`, { name: 'Mantenimiento general', extra: { [f.body.key]: 'Pedro' } });
  assert.equal(up.body.extra[f.body.key], 'Pedro');
  assert.equal((await admin.call('DELETE', `/admin/work_groups/${g.body.id}`)).status, 200);
  assert.equal((await admin.call('GET', '/admin/work_groups')).body.length, 1);
  assert.equal((await admin.call('GET', '/admin/work_groups?trash=1')).body.length, 2);
  await admin.call('POST', `/admin/work_groups/${g.body.id}/restore`);
  // solo el super admin
  const ana = client(); await ana.login('ana@test.com', 'anapass123');
  assert.equal((await ana.call('GET', '/admin/work_groups')).status, 403);
  await admin.call('PUT', `/admin/entity-fields/work_groups/${f.body.id}`, { required: false, active: false });
});

test('asignar trabajos a grupos de trabajo: sede, miembros, «míos», filtro y exportación', async () => {
  const fields = (await admin.call('GET', '/apps/recados')).body.fields;
  assert.equal(fields.find((f) => f.key === 'grupo').type, 'group');
  const ana = (await admin.call('GET', '/admin/users')).body.find((u) => u.email === 'ana@test.com');
  const g1 = (await admin.call('POST', '/admin/work_groups', { center_id: ids.c1, code: 'ELEC', name: 'Electricistas', members: [ana.id] })).body;
  const g2 = (await admin.call('POST', '/admin/work_groups', { center_id: ids.c2, code: 'FONT', name: 'Fontaneros' })).body;
  assert.deepEqual(g1.members, [ana.id]);
  assert.deepEqual(g1.member_names, ['Ana']);
  // el grupo tiene que ser de la sede del trabajo
  const bad = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Mal', grupo: g2.id } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /no pertenece a la sede/);
  const ok = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Cambiar enchufe', grupo: g1.id, estado: 'Pendiente' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.grupo, g1.id);
  // por código al importar/normalizar
  const byCode = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Revisar cuadro', grupo: 'ELEC' } });
  assert.equal(byCode.body.data.grupo, g1.id);
  // Ana (miembro) lo ve en «míos» y en la tarjeta de inicio
  const anaC = client(); await anaC.login('ana@test.com', 'anapass123');
  const meta = (await anaC.call('GET', '/apps/recados')).body;
  assert.ok(meta.groups.find((g) => g.id === g1.id).mine);
  assert.ok(!meta.groups.some((g) => g.id === g2.id), 'solo grupos de sus sedes');
  const mine = (await anaC.call('GET', '/apps/recados/records?mine=1')).body.rows.map((r) => r.data.titulo).sort();
  assert.deepEqual(mine, ['Cambiar enchufe', 'Revisar cuadro']);
  assert.equal((await anaC.call('GET', '/apps')).body.find((a) => a.key === 'recados').stats.mine, 2);
  // filtro por grupo
  const filt = (await admin.call('GET', `/apps/recados/records?f_grupo=${g1.id}`)).body;
  assert.equal(filt.total, 2);
  // exportación con el nombre del grupo
  const csv = await admin.call('GET', '/apps/recados/export?format=csv');
  assert.match(csv.body.toString('utf8'), /Electricistas/);
  // quitar miembros: deja de verlos
  await admin.call('PUT', `/admin/work_groups/${g1.id}`, { members: [] });
  assert.equal((await anaC.call('GET', '/apps/recados/records?mine=1')).body.total, 0);
});

test('auditoría: buscar por número de línea, matrícula, correo o Nº del registro afectado', async () => {
  const lin = await admin.call('POST', '/apps/lineas/records', { center_id: ids.c1, data: { numero: '612 34 56 78', pin: '1234' } });
  assert.equal(lin.status, 201);
  // un evento que no lleva el número en el resumen: consultar el PIN
  await admin.call('GET', `/apps/lineas/records/${lin.body.id}/password/pin`);
  const veh = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '9999-XYZ', km: 10 } });
  await admin.call('PUT', `/apps/vehiculos/records/${veh.body.id}`, { data: { km: 20 } });
  const mail = await admin.call('POST', '/apps/correo/records', { center_id: ids.c1, data: { direccion: 'buzon.auditoria@ejemplo.com' } });
  const find = async (q) => (await admin.call('GET', `/admin/audit?q=${encodeURIComponent(q)}`)).body;
  const l = await find('612345678'); // sin espacios
  assert.ok(l.rows.some((r) => r.action === 'reveal' && r.entity_id === lin.body.id), 'encuentra la consulta del PIN por el número de línea');
  const ev = l.rows.find((r) => r.entity_id === lin.body.id && r.action === 'reveal');
  assert.equal(ev.rec_number, lin.body.number);
  assert.equal(ev.rec_title, '612345678'); // el teléfono se guarda normalizado
  const v = await find('9999xyz'); // sin guion y en minúsculas
  assert.ok(v.rows.some((r) => r.action === 'update' && r.entity_id === veh.body.id));
  const c = await find('buzon.auditoria');
  assert.ok(c.rows.some((r) => r.action === 'create' && r.entity_id === mail.body.id));
  const n = await find(String(veh.body.number));
  assert.ok(n.rows.some((r) => r.entity_id === veh.body.id));
  // exportación con la columna Registro
  const x = await admin.call('GET', '/admin/audit/export?format=csv&q=9999XYZ');
  assert.match(x.body.toString('utf8'), /9999-XYZ/);
});

test('recados: cita con el cliente (fecha y hora) y filtros por rango de fechas', async () => {
  const f = (await admin.call('GET', '/apps/recados')).body.fields.find((x) => x.key === 'fecha_realizado');
  assert.equal(f.type, 'datetime');
  assert.equal(f.label, 'Cita con el cliente');
  const mk = (t, cita) => admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: t, fecha_realizado: cita } });
  const a = await mk('Cita A', '2031-03-10T09:30'); assert.equal(a.body.data.fecha_realizado, '2031-03-10T09:30');
  await mk('Cita B', '2031-03-12 17:00');
  await mk('Cita C', '2031-04-01');
  await mk('Sin cita', '');
  const titles = async (qs) => (await admin.call('GET', `/apps/recados/records?q=Cita&size=100&${qs}`)).body.rows.map((r) => r.data.titulo).sort();
  assert.deepEqual(await titles('f_fecha_realizado__from=2031-03-10&f_fecha_realizado__to=2031-03-10'), ['Cita A']);
  assert.deepEqual(await titles('f_fecha_realizado__from=2031-03-11'), ['Cita B', 'Cita C']);
  assert.deepEqual(await titles('f_fecha_realizado__to=2031-03-31&f_fecha_realizado__from=2031-01-01'), ['Cita A', 'Cita B']);
  assert.ok((await titles('f_fecha_realizado__empty=1')).includes('Sin cita'));
  assert.ok(!(await titles('f_fecha_realizado__empty=0')).includes('Sin cita'));
  assert.equal((await admin.call('GET', '/apps/recados/records?f_fecha_realizado__from=mañana')).status, 400);
  // la hora es opcional: sin hora se guarda solo la fecha (y entra en los filtros por fecha)
  const c = (await admin.call('GET', '/apps/recados/records?q=Cita&size=100')).body.rows.find((r) => r.data.titulo === 'Cita C');
  assert.equal(c.data.fecha_realizado, '2031-04-01');
  assert.deepEqual(await titles('f_fecha_realizado__from=2031-04-01&f_fecha_realizado__to=2031-04-01'), ['Cita C']);
  const ed = await admin.call('PUT', `/apps/recados/records/${a.body.id}`, { data: { fecha_realizado: '15/03/2031' } });
  assert.equal(ed.status, 200); assert.equal(ed.body.data.fecha_realizado, '2031-03-15');
  // datos erróneos: no se guarda nada y se dice qué campo está mal
  for (const [v, re] of [['15/13/2031', /Cita con el cliente: fecha no válida/], ['31/02/2031', /fecha no válida/], ['15/03/2031 10', /hora no válida/],
    ['2031-03-15T25:00', /hora no válida/], ['mañana a las 10', /fecha no válida/]]) {
    const bad = await admin.call('PUT', `/apps/recados/records/${a.body.id}`, { data: { fecha_realizado: v, titulo: 'No debe cambiar' } });
    assert.equal(bad.status, 400, v); assert.match(bad.body.error, re, v);
  }
  const still = (await admin.call('GET', `/apps/recados/records/${a.body.id}`)).body.data;
  assert.equal(still.fecha_realizado, '2031-03-15'); assert.equal(still.titulo, 'Cita A');
  // fechas que no existen en un campo de fecha (antes se guardaban como «2027-13-15»)
  const v = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '7777KKK', itv_proxima: '15/13/2027' } });
  assert.equal(v.status, 400); assert.match(v.body.error, /Próxima ITV: fecha no válida/);
  assert.equal((await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '7777KKK', itv_proxima: '29/02/2027' } })).status, 400);
});

test('informes configurables: el de Recados por defecto, validación, CRUD de super admin y lectura para usuarios', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const rec = apps.find((a) => a.key === 'recados');
  const list = (await admin.call('GET', `/admin/apps/${rec.id}/reports`)).body;
  const daily = list.find((r) => r.name === 'Parte diario por grupo');
  assert.ok(daily, 'informe por defecto');
  assert.equal(daily.config.group_by, 'grupo');
  assert.equal(daily.config.date_field, 'fecha_realizado');
  assert.equal(daily.config.period, 'today');
  assert.ok(daily.config.page_per_group && daily.config.blank_cols.length);
  // validación
  assert.equal((await admin.call('POST', `/admin/apps/${rec.id}/reports`, { name: 'X', config: { columns: [] } })).status, 400);
  assert.equal((await admin.call('POST', `/admin/apps/${rec.id}/reports`, { name: 'X', config: { columns: ['titulo'], group_by: 'titulo' } })).status, 400);
  const sig = rec.fields.find((f) => f.type === 'signature');
  if (sig) assert.equal((await admin.call('POST', `/admin/apps/${rec.id}/reports`, { name: 'X', config: { columns: [sig.key] } })).status, 400, 'las firmas no son columnas');
  assert.equal((await admin.call('POST', `/admin/apps/${rec.id}/reports`, { name: '', config: { columns: ['titulo'] } })).status, 400);
  const c = await admin.call('POST', `/admin/apps/${rec.id}/reports`, { name: 'Pendientes por técnico', config: { columns: ['_num', 'titulo', 'nope'], group_by: 'asignado_a', blank_cols: 'Hora, Firma', only_open: true } });
  assert.equal(c.status, 201);
  assert.deepEqual(c.body.config.columns, ['_num', 'titulo'], 'descarta campos que no existen');
  assert.deepEqual(c.body.config.blank_cols, ['Hora', 'Firma']);
  const u = await admin.call('PUT', `/admin/reports/${c.body.id}`, { name: 'Pendientes por técnico (v2)', config: { columns: ['titulo'], layout: 'cards' } });
  assert.equal(u.body.config.layout, 'cards');
  // los usuarios con acceso a la app los ven; sin acceso, no
  const ana = client(); await ana.login('ana@test.com', 'anapass123');
  const seen = (await ana.call('GET', '/apps/recados/reports')).body.map((r) => r.name);
  assert.ok(seen.includes('Parte diario por grupo') && seen.includes('Pendientes por técnico (v2)'));
  assert.equal((await ana.call('POST', `/admin/apps/${rec.id}/reports`, { name: 'Y', config: { columns: ['titulo'] } })).status, 403);
  await admin.call('DELETE', `/admin/reports/${c.body.id}`);
  assert.ok(!(await ana.call('GET', '/apps/recados/reports')).body.some((r) => r.id === c.body.id));
});

test('inicio de sesión con RADIUS: ajustes, prueba, usuarios RADIUS y locales, super admin y caída del servidor', async () => {
  const dgram = require('dgram');
  const radiusLib = require('radius');
  const SECRET = 'otro-secreto';
  let silent = false;
  const srv = dgram.createSocket('udp4');
  srv.on('message', (msg, rinfo) => {
    if (silent) return;
    const req = radiusLib.decode({ packet: msg, secret: SECRET });
    const good = ['rosa', 'rosa@test.com'].includes(req.attributes['User-Name']) && req.attributes['User-Password'] === 'clave-del-dominio';
    srv.send(radiusLib.encode_response({ packet: req, code: good ? 'Access-Accept' : 'Access-Reject', secret: SECRET }), rinfo.port, rinfo.address);
  });
  await new Promise((r) => srv.bind(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    // no se puede activar sin servidor y secreto
    assert.equal((await admin.call('PUT', '/admin/settings', { radius_enabled: '1', radius_host: '', radius_secret: '' })).status, 400);
    assert.equal((await admin.call('GET', '/admin/settings')).body.radius_enabled, '0');
    assert.equal((await admin.call('PUT', '/admin/settings', { radius_host: 'mal host;', radius_secret: 'x' })).status, 400);
    const put = await admin.call('PUT', '/admin/settings', { radius_enabled: '1', radius_host: '127.0.0.1', radius_port: String(port), radius_secret: SECRET, radius_timeout: '1', radius_retries: '0', radius_user_format: 'local', radius_fallback: '0' });
    assert.equal(put.status, 200);
    const st = (await admin.call('GET', '/admin/settings')).body;
    assert.equal(st.radius_secret, '••••••••', 'el secreto no se devuelve');
    // probar desde Ajustes
    assert.equal((await admin.call('POST', '/admin/settings/test-radius', { username: 'rosa', password: 'clave-del-dominio' })).body.result, 'accept');
    assert.equal((await admin.call('POST', '/admin/settings/test-radius', { username: 'rosa', password: 'mala' })).body.result, 'reject');
    const diag = (await admin.call('POST', '/admin/settings/test-radius', { username: 'rosa', password: 'mala' })).body;
    assert.equal(diag.sent.source_ip, '127.0.0.1');
    assert.equal(diag.sent.calling_station, '(no se envía)');
    assert.equal(diag.sent.method, 'PAP + Message-Authenticator');
    // usuario nuevo sin contraseña local: entra con la del dominio (usuario = parte antes de la @)
    const roles = (await admin.call('GET', '/admin/roles')).body.roles;
    const cu = await admin.call('POST', '/admin/users', { name: 'Rosa', email: 'rosa@test.com', must_change_password: true, assignments: [{ company_id: ids.company, role_id: roles[0].id }] });
    assert.equal(cu.status, 201, JSON.stringify(cu.body));
    const rosa = client();
    assert.equal((await rosa.login('rosa@test.com', 'mala')).status, 401);
    assert.equal((await rosa.login('rosa@test.com', 'clave-del-dominio')).status, 200);
    const me = (await rosa.call('GET', '/me')).body;
    assert.equal(me.password_managed, 'radius');
    assert.equal(me.must_change_password, false, 'no se le obliga a cambiar una contraseña que no es del ERP');
    assert.equal((await rosa.call('PUT', '/me', { current_password: 'x', new_password: 'nuevaclave123' })).status, 400);
    // también puede entrar con su usuario RADIUS
    const rosa2 = client();
    const users = (await admin.call('GET', '/admin/users')).body;
    await admin.call('PUT', `/admin/users/${users.find((u) => u.email === 'rosa@test.com').id}`, { radius_username: 'rosa' });
    assert.equal((await rosa2.login('rosa', 'clave-del-dominio')).status, 200);
    // usuario marcado «siempre local»: no pasa por RADIUS
    const ana = users.find((u) => u.email === 'ana@test.com');
    await admin.call('PUT', `/admin/users/${ana.id}`, { auth_method: 'local' });
    assert.equal((await client().login('ana@test.com', 'anapass123')).status, 200);
    // el super admin entra siempre con su contraseña local
    assert.equal((await client().login(process.env.ADMIN_EMAIL || 'admin@erp.local', process.env.ADMIN_PASSWORD || 'admin1234')).status, 200);
    // servidor caído: error claro (503) y, con «permitir local», se usa la contraseña del ERP
    silent = true;
    assert.equal((await client().login('rosa@test.com', 'clave-del-dominio')).status, 503);
    await admin.call('PUT', '/admin/settings', { radius_fallback: '1' });
    const cl = await admin.call('PUT', `/admin/users/${users.find((u) => u.email === 'rosa@test.com').id}`, { password: 'local-rosa-123' });
    assert.equal(cl.status, 200);
    assert.equal((await client().login('rosa@test.com', 'local-rosa-123')).status, 200);
    // auditoría del acceso por RADIUS
    const aud = (await admin.call('GET', '/admin/audit?action=login&q=Rosa')).body.rows;
    assert.ok(aud.some((r) => /RADIUS/.test(r.summary)));
  } finally {
    srv.close();
    await admin.call('PUT', '/admin/settings', { radius_enabled: '0' });
  }
});

test('panel del sistema: estado, sesiones con IP y navegador, desconectar e inactividad', async () => {
  const s = (await admin.call('GET', '/admin/system')).body;
  assert.ok(s.server.memory.total > 0 && s.server.cpus > 0);
  assert.ok(s.disk.data.total > 0);
  assert.ok(s.database.size > 0 && s.database.tables.some((t) => t.name === 'records'));
  assert.ok(s.sessions.some((x) => x.current && x.email === 'admin@erp.local'));
  assert.ok(!('token' in s.sessions[0]), 'nunca se envía el token de sesión');
  assert.equal(s.session_config.hours, 168);
  // otro usuario conectado
  const ana = client(); await ana.login('ana@test.com', 'anapass123');
  let list = (await admin.call('GET', '/admin/system')).body.sessions.filter((x) => x.email === 'ana@test.com');
  assert.ok(list.length >= 1 && list[0].ip && list[0].online);
  // desconectar una sesión
  for (const x of list) assert.equal((await admin.call('DELETE', `/admin/sessions/${x.id}`)).status, 200);
  assert.equal((await ana.call('GET', '/me')).status, 401, 'Ana queda desconectada');
  // desconectar de todos los dispositivos
  const a1 = client(); const a2 = client();
  await a1.login('ana@test.com', 'anapass123'); await a2.login('ana@test.com', 'anapass123');
  const anaId = (await admin.call('GET', '/admin/users')).body.find((u) => u.email === 'ana@test.com').id;
  const r = await admin.call('DELETE', `/admin/users/${anaId}/sessions`);
  assert.ok(r.body.closed >= 2);
  assert.equal((await a1.call('GET', '/me')).status, 401);
  assert.equal((await a2.call('GET', '/me')).status, 401);
  // solo el super admin
  const a3 = client(); await a3.login('ana@test.com', 'anapass123');
  assert.equal((await a3.call('GET', '/admin/system')).status, 403);
  // cierre por inactividad
  assert.equal((await admin.call('PUT', '/admin/settings', { session_idle_minutes: '5000' })).status, 400);
  await admin.call('PUT', '/admin/settings', { session_idle_minutes: '1', session_hours: '12' });
  await db.run("UPDATE sessions s JOIN users u ON u.id = s.user_id SET s.last_seen = UTC_TIMESTAMP() - INTERVAL 10 MINUTE WHERE u.email = 'ana@test.com'");
  assert.equal((await a3.call('GET', '/me')).status, 401, 'sesión cerrada por inactividad');
  const a4 = client(); await a4.login('ana@test.com', 'anapass123');
  const exp = (await db.get("SELECT TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(), s.expires_at) h FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = 'ana@test.com' ORDER BY s.id DESC LIMIT 1")).h;
  assert.ok(exp >= 11 && exp <= 12, 'la duración configurada se aplica al nuevo acceso');
  await admin.call('PUT', '/admin/settings', { session_idle_minutes: '0', session_hours: '168' });
  // cerrar sesiones inactivas (+24 h); la propia se mantiene
  await db.run("UPDATE sessions s JOIN users u ON u.id = s.user_id SET s.last_seen = UTC_TIMESTAMP() - INTERVAL 2 DAY WHERE u.email = 'ana@test.com'");
  const cl = await admin.call('DELETE', '/admin/sessions?idle_hours=24');
  assert.ok(cl.body.closed >= 1);
  assert.equal((await a4.call('GET', '/me')).status, 401);
  assert.equal((await admin.call('GET', '/me')).status, 200);
  // auditoría
  assert.ok((await admin.call('GET', '/admin/audit?action=logout_forced')).body.total >= 2);
  // categorías: el recuento cuadra con el listado filtrado y no depende de la categoría elegida
  const st = (await admin.call('GET', '/admin/audit/stats?cat=seguridad')).body;
  assert.ok(st.seguridad >= 2 && st.datos > 0 && st.accesos > 0);
  assert.equal(st.total, ['datos', 'accesos', 'sensibles', 'envios', 'seguridad', 'otros'].reduce((x, k) => x + st[k], 0));
  const seg = (await admin.call('GET', '/admin/audit?cat=seguridad&size=200')).body;
  assert.equal(seg.total, st.seguridad);
  assert.ok(seg.rows.every((r) => ['login_failed', 'logout_forced', 'password', 'blocked', 'unblock'].includes(r.action)));
  assert.equal((await admin.call('GET', `/admin/audit?company_id=${ids.company}&size=5`)).body.rows.every((r) => r.company_id === ids.company), true);
});

test('vehículos: subapartados, traspasos con aceptación del centro de destino y estructura exportable', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const veh = apps.find((a) => a.key === 'vehiculos');
  assert.equal(veh.transfers, 1); assert.equal(veh.center_kind, 'coste'); assert.equal(veh.status_field, 'estado');
  const rev = apps.find((a) => a.key === 'vehiculos_revisiones'); const sin = apps.find((a) => a.key === 'vehiculos_siniestros');
  assert.equal(rev.parent_app_id, veh.id); assert.equal(sin.parent_app_id, veh.id);
  assert.equal(veh.fields.find((f) => f.key === 'seguro_compania').type, 'select', 'texto convertido a lista');
  // los subapartados no salen en el menú; Vehículos los anuncia
  assert.ok(!(await admin.call('GET', '/apps')).body.some((a) => a.key === 'vehiculos_revisiones'));
  const meta = (await admin.call('GET', '/apps/vehiculos')).body;
  assert.deepEqual(meta.children.map((c) => c.key).sort(), ['vehiculos_documentos', 'vehiculos_revisiones', 'vehiculos_siniestros']);
  // un vehículo en el centro 1 con una revisión
  const v = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '7777 TRS', marca: 'Ford', estado: 'Activo' } })).body;
  assert.equal((await admin.call('POST', '/apps/vehiculos_revisiones/records', { data: { fecha: '2026-11-01', descripcion: 'Sin padre' } })).status, 400);
  const r1 = await admin.call('POST', '/apps/vehiculos_revisiones/records', { parent_id: v.id, center_id: ids.c2, data: { fecha: '2026-11-01', km: 1000, descripcion: 'Cambio de aceite', piezas_revisadas: ['Filtro de aceite'] } });
  assert.equal(r1.status, 201);
  assert.equal(r1.body.center_id, ids.c1, 'el subapartado va en el centro de su vehículo');
  assert.equal(r1.body.parent_title, '7777 TRS');
  assert.equal((await admin.call('GET', `/apps/vehiculos_revisiones/records?parent=${v.id}`)).body.total, 1);
  // importar revisiones por matrícula (sin espacios)
  const prev = await admin.call('POST', '/apps/vehiculos_revisiones/import/preview', undefined, { form: (() => { const fd = new FormData(); fd.append('file', new Blob(['Matrícula;Fecha;Qué se hizo\n7777-trs;02/11/2026;Neumáticos\nNOEXISTE;03/11/2026;X\n']), 'r.csv'); return fd; })() });
  assert.equal(prev.status, 200, JSON.stringify(prev.body));
  assert.equal(prev.body.mapping[0], '_parent');
  const com = await admin.call('POST', '/apps/vehiculos_revisiones/import/commit', { token: prev.body.token, mapping: prev.body.mapping });
  assert.equal(com.body.created, 1); assert.equal(com.body.errors.length, 1);
  // traspaso: usuario del centro 1 lo pide; usuario del centro 2 lo acepta
  const roles = (await admin.call('GET', '/admin/roles')).body.roles;
  const editor = roles.find((r) => r.name === 'Editor');
  await admin.call('POST', '/admin/users', { name: 'Orig', email: 'orig@test.com', password: 'origpass123', must_change_password: false, assignments: [{ company_id: ids.company, center_id: ids.c1, role_id: editor.id }] });
  await admin.call('POST', '/admin/users', { name: 'Dest', email: 'dest@test.com', password: 'destpass123', must_change_password: false, assignments: [{ company_id: ids.company, center_id: ids.c2, role_id: editor.id }] });
  const orig = client(); await orig.login('orig@test.com', 'origpass123');
  const dest = client(); await dest.login('dest@test.com', 'destpass123');
  // cambiar el centro editando no vale: hay que traspasar
  assert.equal((await orig.call('PUT', `/apps/vehiculos/records/${v.id}`, { center_id: ids.c2, data: {} })).status, 400);
  assert.ok((await orig.call('GET', '/apps/vehiculos/transfer-centers')).body.some((c) => c.id === ids.c2), 've los centros de destino aunque no tenga acceso');
  const t = await orig.call('POST', `/apps/vehiculos/records/${v.id}/transfer`, { to_center: ids.c2, note: 'Lo lleva Juan el lunes' });
  assert.equal(t.status, 201);
  assert.equal((await orig.call('POST', `/apps/vehiculos/records/${v.id}/transfer`, { to_center: ids.c2 })).status, 409, 'solo uno pendiente');
  assert.equal((await orig.call('GET', `/apps/vehiculos/records/${v.id}`)).body.transfer_to, ids.c2);
  // bandejas
  assert.equal((await dest.call('GET', '/apps/_transfers/pending')).body.incoming.length, 1);
  assert.equal((await orig.call('GET', '/apps/_transfers/pending')).body.outgoing.length, 1);
  // el origen no puede aceptar; el destino sí
  assert.equal((await orig.call('POST', `/apps/vehiculos/transfers/${t.body.id}/accept`, {})).status, 403);
  assert.equal((await dest.call('POST', `/apps/vehiculos/transfers/${t.body.id}/accept`, { note: 'Recibido' })).status, 200);
  const after = (await admin.call('GET', `/apps/vehiculos/records/${v.id}`)).body;
  assert.equal(after.center_id, ids.c2); assert.ok(!after.transfer_to);
  assert.equal((await admin.call('GET', `/apps/vehiculos_revisiones/records/${r1.body.id}`)).body.center_id, ids.c2, 'las revisiones le siguen');
  assert.equal((await orig.call('GET', `/apps/vehiculos/records/${v.id}`)).status, 403, 'el origen ya no lo ve');
  assert.equal((await dest.call('GET', `/apps/vehiculos/records/${v.id}`)).status, 200);
  // rechazar y anular
  const t2 = (await dest.call('POST', `/apps/vehiculos/records/${v.id}/transfer`, { to_center: ids.c1 })).body;
  assert.equal((await orig.call('POST', `/apps/vehiculos/transfers/${t2.id}/reject`, { note: 'No tenemos sitio' })).status, 200);
  const t3 = (await dest.call('POST', `/apps/vehiculos/records/${v.id}/transfer`, { to_center: ids.c1 })).body;
  assert.equal((await dest.call('POST', `/apps/vehiculos/transfers/${t3.id}/cancel`, {})).status, 200);
  const hist = (await dest.call('GET', `/apps/vehiculos/records/${v.id}/transfers`)).body;
  assert.deepEqual(hist.map((x) => x.status), ['cancelled', 'rejected', 'accepted']);
  assert.equal(hist[2].note, 'Lo lleva Juan el lunes');
  // estructura: exportar e importar en otra clave (como en otra instalación)
  const ex = (await admin.call('GET', `/admin/apps/${veh.id}/structure`)).body;
  assert.equal(ex.format, 'erp-app-structure');
  assert.equal(ex.app.children.length, 3);
  assert.ok(ex.app.reports.length >= 2);
  const copy = JSON.parse(JSON.stringify(ex));
  copy.app.key = 'flota2'; copy.app.name = 'Flota 2';
  copy.app.children.forEach((c) => { c.key = c.key.replace('vehiculos', 'flota2'); });
  assert.equal((await admin.call('POST', '/admin/structure', { structure: copy, dry_run: true })).body.exists, false);
  const imp = await admin.call('POST', '/admin/structure', { structure: copy });
  assert.equal(imp.status, 200);
  assert.deepEqual(imp.body.apps_created, ['Flota 2', 'Documentos', 'Revisiones', 'Siniestros']);
  const apps2 = (await admin.call('GET', '/admin/apps')).body;
  const f2 = apps2.find((a) => a.key === 'flota2');
  assert.equal(f2.fields.length, veh.fields.filter((f) => f.active).length);
  assert.equal(apps2.find((a) => a.key === 'flota2_revisiones').parent_app_id, f2.id);
  // reimportar no duplica ni borra
  const again = (await admin.call('POST', '/admin/structure', { structure: copy })).body;
  assert.equal(again.apps_created.length, 0); assert.equal(again.fields_added, 0); assert.equal(again.reports_added, 0);
  assert.equal((await admin.call('POST', '/admin/structure', { structure: { format: 'otra' } })).status, 400);
});

test('carga del maestro de vehículos de Delphi: simulación, ejecución, repetida sin duplicar', async () => {
  const XLSX = require('xlsx');
  const { spawnSync } = require('child_process');
  const os = require('os');
  const wb = XLSX.utils.book_new();
  const add = (name, rows) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), name);
  const base = { MAR: 'RENAULT', MOD: 'KANGOO', BAS: '', TIT: 'A', TIP: 2, FECMAT: 20170301, FECCOM: 0, CEN: 'S001', FECCEN: 0, TIPCEN: 0, NUMTAR: '', FECITV: 20270115, FECBAJ: 0, MOTBAJ: '', OBS: '', ESTREG: 0, ESTENV: 0,
    CIA: 'M', POL: 'P-1', IMP: 263.06, FECALT: 0, VALCOM: 0, PRO: '', CON: '', ESTDES: '', LOC: 'GRANAD', FECVTO: 0, FVTARJ: 0, FATARJ: 0, FBTARJ: 0, MBTARJ: '', AMBTAR: 'PC', FBSEGU: 0, MBSEGU: '', FASEGU: 0, FVSEGU: 20271231, TIPOVE: 'FURG', TARA: 1637, PMA: 2300 };
  add('RET001', [
    { ...base, MAT: ' 9001 AAA' },
    { ...base, MAT: '9001 AAA', FECBAJ: 20200101, MOTBAJ: 'V' },          // repetida: se queda la que está en activo
    { ...base, MAT: '9002 BBB', TIT: 'S', CEN: 'CADI', FECMAT: 2250616 }, // fecha imposible
    { ...base, MAT: 'V-4482-FV', FECBAJ: 20190505, MOTBAJ: 'D', CIA: 'MAFRE' },
  ]);
  add('RET005', [{ COD: 'M', NOM: 'MAFRE' }]);
  add('RET006', [{ COD: 'S001', NOM: 'SANTANDER' }, { COD: 'CADI', NOM: 'CADIZ' }]);
  add('RET008', [{ COD: 'PC', NOM: 'SERVICIO PARTICULAR' }]);
  add('RET010', [{ COD: 'GRA', NOM: 'GRANADA' }]);
  add('RET011', [{ COD: 'V', NOM: 'VENDIDO' }, { COD: 'D', NOM: 'DEFINITIVA' }]);
  add('RET017', [{ COD: 'FURG', DES: 'FURGONETA' }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delphi-'));
  const xls = path.join(dir, 'vehiculos.xls');
  XLSX.writeFile(wb, xls, { bookType: 'biff8' });
  const runIt = (...a) => spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'importar-vehiculos-delphi.js'), xls, '--empresa', String(ids.company), ...a], { env: process.env, encoding: 'utf8' });
  const count = async () => (await admin.call('GET', '/apps/vehiculos/records?size=1&q=9001')).body.total
    + (await admin.call('GET', '/apps/vehiculos/records?size=1&q=9002')).body.total + (await admin.call('GET', '/apps/vehiculos/records?size=1&q=4482&state=')).body.total;
  // simulación: no guarda nada
  const sim = runIt();
  assert.equal(sim.status, 0, sim.stderr);
  assert.match(sim.stdout, /se cargan: 3/);
  assert.match(sim.stdout, /a crear 2/);
  assert.equal(await count(), 0);
  // sin --crear-centros no ejecuta
  assert.notEqual(runIt('--ejecutar').status, 0);
  // ejecución
  const ex = runIt('--ejecutar', '--crear-centros');
  assert.equal(ex.status, 0, ex.stderr + ex.stdout);
  assert.equal(await count(), 3);
  const v1 = (await admin.call('GET', '/apps/vehiculos/records?q=9001%20AAA&state=')).body.rows[0];
  assert.equal(v1.data.matricula, '9001 AAA');
  assert.equal(v1.data.estado, 'Activo', 'de la repetida se carga la que está en activo');
  assert.equal(v1.data.tipo, 'Furgoneta'); assert.equal(v1.data.titular, 'Asociación'); assert.equal(v1.data.ubicacion, 'Granada');
  assert.equal(v1.data.seguro_compania, 'Mapfre'); assert.equal(v1.data.seguro_importe, 263.06); assert.equal(v1.data.itv_proxima, '2027-01-15');
  assert.equal(v1.data.tarjeta_ambito, 'Servicio particular');
  assert.equal(v1.center_name, 'Santander');
  const v2 = (await admin.call('GET', '/apps/vehiculos/records?q=9002&state=')).body.rows[0];
  assert.equal(v2.data.fecha_matriculacion, '', 'fecha imposible: vacía');
  assert.equal(v2.center_name, 'Cádiz'); assert.equal(v2.data.titular, 'Cooperativa');
  const v3 = (await admin.call('GET', '/apps/vehiculos/records?q=4482&state=')).body.rows[0];
  assert.equal(v3.data.estado, 'Baja'); assert.equal(v3.data.motivo_baja, 'Definitiva');
  const centers = (await admin.call('GET', '/admin/centers')).body;
  assert.equal(centers.find((c) => c.code === 'CADI').kind, 'coste');
  // el informe recoge repetida y fecha imposible
  const informe = fs.readdirSync(dir).find((f) => f.startsWith('informe-vehiculos'));
  const csv = fs.readFileSync(path.join(dir, informe), 'utf8');
  assert.match(csv, /matrícula repetida/); assert.match(csv, /fecha imposible/);
  // repetir no duplica
  const again = runIt('--ejecutar', '--crear-centros');
  assert.equal(again.status, 0);
  assert.match(again.stdout, /se cargan: 0/);
  assert.equal(await count(), 3);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('estados con nombre propio por app: Vehículos «Activos / De baja», editable y vacío = «Abiertos / Cerrados»', async () => {
  const veh = (await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'vehiculos');
  assert.equal(veh.open_label, 'Activos'); assert.equal(veh.closed_label, 'De baja');
  assert.equal((await admin.call('GET', '/apps/vehiculos')).body.app.closed_label, 'De baja');
  assert.equal((await admin.call('PUT', `/admin/apps/${veh.id}`, { open_label: '  En servicio ', closed_label: '' })).status, 200);
  const v2 = (await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'vehiculos');
  assert.equal(v2.open_label, 'En servicio'); assert.equal(v2.closed_label, null);
  await admin.call('PUT', `/admin/apps/${veh.id}`, { open_label: 'Activos', closed_label: 'De baja' });
});

test('vehículos: marca y modelo de la lista maestra, centro de trabajo, documentos PDF y sin filtro de estado', async () => {
  const meta = (await admin.call('GET', '/apps/vehiculos')).body;
  assert.equal(meta.app.state_filter, 0, 'sin Abiertos/Cerrados/Todos');
  const f = Object.fromEntries(meta.fields.map((x) => [x.key, x]));
  assert.equal(f.marca.type, 'lookup'); assert.equal(f.modelo.options.depends_on, 'marca');
  assert.equal(f.centro_trabajo.type, 'center');
  assert.ok(meta.lookups.vehiculo_marca.some((x) => x.value === 'Renault'));
  assert.ok(meta.lookups.vehiculo_modelo.some((x) => x.value === 'Kangoo' && x.parent === 'Renault'));
  // valores fuera de la lista: no; modelo de otra marca: no; con otras mayúsculas: se corrige
  assert.equal((await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: 'LK 1', marca: 'Marcainventada' } })).status, 400);
  assert.equal((await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: 'LK 2', marca: 'Renault', modelo: 'Transit' } })).status, 400);
  const ok = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: 'LK 3', marca: 'renault', modelo: 'kangoo', centro_trabajo: ids.c2 } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.data.marca, 'Renault'); assert.equal(ok.body.data.modelo, 'Kangoo'); assert.equal(ok.body.data.centro_trabajo, ids.c2);
  // centro de trabajo inexistente
  assert.equal((await admin.call('PUT', `/apps/vehiculos/records/${ok.body.id}`, { data: { centro_trabajo: 999999 } })).status, 400);
  // valores antiguos (de datos importados) se respetan mientras no se cambien
  await db.run("UPDATE records SET data = JSON_SET(data, '$.marca', 'VOLKSWAGUEN', '$.modelo', 'LT 46') WHERE id = ?", ok.body.id);
  assert.equal((await admin.call('PUT', `/apps/vehiculos/records/${ok.body.id}`, { data: { marca: 'VOLKSWAGUEN', modelo: 'LT 46', km: 100 } })).status, 200);
  // listas maestras: valores sin reconocer y unificar
  const unk = (await admin.call('GET', '/admin/catalog/vehiculo_marca/unknown')).body;
  assert.ok(unk.some((u) => u.value === 'VOLKSWAGUEN'));
  const mg = await admin.call('POST', '/admin/catalog/vehiculo_marca/merge', { from: 'VOLKSWAGUEN', to: 'Volkswagen' });
  assert.equal(mg.status, 200); assert.ok(mg.body.records >= 1);
  assert.equal((await admin.call('GET', `/apps/vehiculos/records/${ok.body.id}`)).body.data.marca, 'Volkswagen');
  assert.ok(!(await admin.call('GET', '/admin/catalog/vehiculo_marca/unknown')).body.some((u) => u.value === 'VOLKSWAGUEN'));
  // añadir, renombrar (cambia los registros y sus modelos) e importar CSV
  assert.equal((await admin.call('POST', '/admin/catalog/vehiculo_marca', { value: 'Tata' })).status, 201);
  assert.equal((await admin.call('POST', '/admin/catalog/vehiculo_modelo', { value: 'Xenon', parent: 'Tata' })).status, 201);
  const tata = (await admin.call('GET', '/admin/catalog/vehiculo_marca')).body.find((x) => x.value === 'Tata');
  await admin.call('PUT', `/admin/catalog/item/${tata.id}`, { value: 'TATA Motors' });
  assert.ok((await admin.call('GET', '/admin/catalog/vehiculo_modelo')).body.some((x) => x.value === 'Xenon' && x.parent === 'TATA Motors'));
  const im = await admin.call('POST', '/admin/catalog/vehiculo_marca/import', { text: 'Marca;Modelo\nPiaggio;Porter Maxxi\nNueva Marca;Modelo X\n' });
  assert.equal(im.body.added_children >= 2, true);
  // documentos PDF en el subapartado
  const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n%prueba\n').toString('base64');
  const d = await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: ok.body.id, data: { tipo: 'Seguro / póliza', descripcion: 'Póliza 2027', archivos: [{ data: pdf, name: 'poliza.pdf' }] } });
  assert.equal(d.status, 201, JSON.stringify(d.body));
  const fileId = d.body.data.archivos[0].id;
  const get = await fetch(`${base}/api/apps/vehiculos_documentos/records/${d.body.id}/files/${fileId}`, { headers: { cookie: '', 'X-Requested-With': 'erp' } });
  assert.equal(get.status, 401, 'sin sesión no se descarga');
  const dl = await admin.call('GET', `/apps/vehiculos_documentos/records/${d.body.id}/files/${fileId}`);
  assert.equal(dl.status, 200); assert.equal(dl.body.subarray(0, 4).toString(), '%PDF');
  assert.equal((await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: ok.body.id, data: { descripcion: 'X', archivos: [{ data: 'data:text/html;base64,PGI+', name: 'x.html' }] } })).status, 400, 'tipos no admitidos');
  assert.equal((await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: ok.body.id, data: { descripcion: 'Sin archivo' } })).status, 400, 'archivo obligatorio');
  const listDocs = (await admin.call('GET', `/apps/vehiculos_documentos/records?parent=${ok.body.id}`)).body;
  assert.equal(listDocs.rows[0].data.archivos.count, 1, 'en la lista solo el número de archivos');
});

test('avisos: multa en un vehículo avisa a los usuarios de su centro; traspasos; reglas por app; leído', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const docs = apps.find((a) => a.key === 'vehiculos_documentos');
  assert.ok(docs.fields.find((f) => f.key === 'tipo').options.choices.includes('Multa'));
  const rules = (await admin.call('GET', `/admin/apps/${docs.id}/rules`)).body;
  assert.ok(rules.some((r) => r.name === 'Multa' && r.cond_field === 'tipo' && r.cond_value === 'Multa' && r.to_center === 1));
  // usuarios: uno del centro 1 (recibe), otro del centro 2 (no)
  const editor = (await admin.call('GET', '/admin/roles')).body.roles.find((r) => r.name === 'Editor');
  await admin.call('POST', '/admin/users', { name: 'Av1', email: 'av1@test.com', password: 'av1pass123', must_change_password: false, assignments: [{ company_id: ids.company, center_id: ids.c1, role_id: editor.id }] });
  await admin.call('POST', '/admin/users', { name: 'Av2', email: 'av2@test.com', password: 'av2pass123', must_change_password: false, assignments: [{ company_id: ids.company, center_id: ids.c2, role_id: editor.id }] });
  const av1 = client(); await av1.login('av1@test.com', 'av1pass123');
  const av2 = client(); await av2.login('av2@test.com', 'av2pass123');
  const v = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '5555 MUL', estado: 'Activo' } })).body;
  const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 multa').toString('base64');
  // un seguro no avisa; una multa sí
  await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: v.id, data: { tipo: 'Seguro / póliza', descripcion: 'Póliza', archivos: [{ data: pdf, name: 'p.pdf' }] } });
  assert.equal((await av1.call('GET', '/notifications/count')).body.unread, 0);
  await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: v.id, data: { tipo: 'Multa', descripcion: 'Exceso de velocidad A-8', archivos: [{ data: pdf, name: 'multa.pdf' }] } });
  const n1 = (await av1.call('GET', '/notifications')).body;
  assert.equal(n1.unread, 1);
  assert.match(n1.items[0].title, /^Multa: vehículo 5555 MUL/);
  assert.match(n1.items[0].body, /Exceso de velocidad/);
  assert.equal(n1.items[0].link_app, 'vehiculos'); assert.equal(n1.items[0].link_record, v.id);
  assert.equal((await av2.call('GET', '/notifications/count')).body.unread, 0, 'otro centro no');
  assert.equal((await admin.call('GET', '/notifications')).body.items.filter((n) => /5555 MUL/.test(n.title)).length, 0, 'quien la añade no');
  // cambiar el tipo a Multa en una modificación también avisa (pasa a cumplirse)
  const d2 = (await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: v.id, data: { tipo: 'Otro', descripcion: 'Papel', archivos: [{ data: pdf, name: 'x.pdf' }] } })).body;
  await admin.call('PUT', `/apps/vehiculos_documentos/records/${d2.id}`, { data: { tipo: 'Multa' } });
  assert.equal((await av1.call('GET', '/notifications/count')).body.unread, 2);
  // leído
  await av1.call('POST', `/notifications/${n1.items[0].id}/read`);
  assert.equal((await av1.call('GET', '/notifications/count')).body.unread, 1);
  await av1.call('POST', '/notifications/read-all');
  assert.equal((await av1.call('GET', '/notifications/count')).body.unread, 0);
  // traspaso: aviso al destino; aceptado: aviso a quien lo pidió
  const t = (await av1.call('POST', `/apps/vehiculos/records/${v.id}/transfer`, { to_center: ids.c2 })).body;
  const n2 = (await av2.call('GET', '/notifications')).body;
  assert.ok(n2.items.some((n) => n.kind === 'transfer' && /Traspaso por aceptar: 5555 MUL/.test(n.title)));
  await av2.call('POST', `/apps/vehiculos/transfers/${t.id}/accept`, {});
  assert.ok((await av1.call('GET', '/notifications')).body.items.some((n) => /Traspaso aceptado: 5555 MUL/.test(n.title)));
  // reglas: validación, a usuarios concretos, desactivar
  assert.equal((await admin.call('POST', `/admin/apps/${docs.id}/rules`, { name: 'X', event: 'create', to_center: false })).status, 400, 'sin destinatarios');
  const av2id = (await admin.call('GET', '/admin/users')).body.find((u) => u.email === 'av2@test.com').id;
  const rr = await admin.call('POST', `/admin/apps/${docs.id}/rules`, { name: 'Ficha técnica nueva', event: 'create', cond_field: 'tipo', cond_value: 'ficha técnica', to_center: false, users: [av2id] });
  assert.equal(rr.status, 201);
  await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: v.id, data: { tipo: 'Ficha técnica', descripcion: 'FT', archivos: [{ data: pdf, name: 'ft.pdf' }] } });
  assert.ok((await av2.call('GET', '/notifications')).body.items.some((n) => /^Ficha técnica nueva/.test(n.title)), 'sin distinguir mayúsculas ni tildes');
  await admin.call('PUT', `/admin/rules/${rr.body.id}`, { name: 'Ficha técnica nueva', event: 'create', cond_field: 'tipo', cond_value: 'Ficha técnica', to_center: false, users: [av2id], active: false });
  const before = (await av2.call('GET', '/notifications/count')).body.unread;
  await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: v.id, data: { tipo: 'Ficha técnica', descripcion: 'FT2', archivos: [{ data: pdf, name: 'ft2.pdf' }] } });
  assert.equal((await av2.call('GET', '/notifications/count')).body.unread, before, 'desactivada no avisa');
  // estructura exportada con su aviso
  const veh = apps.find((a) => a.key === 'vehiculos');
  const ex = (await admin.call('GET', `/admin/apps/${veh.id}/structure`)).body;
  assert.ok(ex.app.children.find((c) => c.key === 'vehiculos_documentos').rules.some((r) => r.name === 'Multa'));
});

test('campos de otra aplicación: enlace sin duplicar datos, permisos, importación y exportación', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const rec = apps.find((a) => a.key === 'recados');
  const veh = apps.find((a) => a.key === 'vehiculos');
  // validación del campo
  assert.equal((await admin.call('POST', `/admin/apps/${rec.id}/fields`, { label: 'Vehículo', type: 'link' })).status, 400, 'sin app');
  assert.equal((await admin.call('POST', `/admin/apps/${rec.id}/fields`, { label: 'Vehículo', type: 'link', link_app: 'noexiste' })).status, 400);
  const fr = await admin.call('POST', `/admin/apps/${rec.id}/fields`, { label: 'Vehículo', type: 'link', link_app: 'vehiculos', show: ['marca', 'centro_trabajo', 'nope'] });
  assert.equal(fr.status, 201);
  const fld = (await admin.call('GET', '/admin/apps')).body.find((a) => a.id === rec.id).fields.find((f) => f.key === fr.body.key);
  assert.deepEqual(fld.options, { app: 'vehiculos', show: ['marca', 'centro_trabajo', 'nope'] });
  const v = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '7777 LNK', marca: 'Ford', estado: 'Activo' } })).body;
  const meta = (await admin.call('GET', '/apps/recados')).body;
  assert.equal(meta.link_apps.vehiculo.key, 'vehiculos');
  assert.equal(meta.link_apps.vehiculo.can_view, true);
  // vista previa y guardado: se guarda solo el id, los datos se muestran del vehículo
  const pv = await admin.call('GET', `/apps/recados/link/vehiculo/${v.id}`);
  assert.equal(pv.body.title, '7777 LNK');
  assert.deepEqual(pv.body.show.map((x) => x.label), ['Marca', 'Centro de trabajo']);
  const base = { titulo: 'Revisar furgoneta', solicitante: 'Ana' };
  const r1 = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { ...base, vehiculo: v.id } });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.equal(r1.body.data.vehiculo, v.id);
  assert.equal(r1.body.links.vehiculo.title, '7777 LNK');
  assert.equal(r1.body.links.vehiculo.show[0].value, 'Ford');
  // si cambia el vehículo, el recado lo ve actualizado (no hay copia)
  await admin.call('PUT', `/apps/vehiculos/records/${v.id}`, { data: { marca: 'Seat' } });
  assert.equal((await admin.call('GET', `/apps/recados/records/${r1.body.id}`)).body.links.vehiculo.show[0].value.toUpperCase(), 'SEAT');
  const list = (await admin.call('GET', `/apps/recados/records?size=200`)).body.rows.find((x) => x.id === r1.body.id);
  assert.equal(list.links.vehiculo.title, '7777 LNK');
  // registros inexistentes o de otra app
  assert.equal((await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { ...base, vehiculo: 99999999 } })).status, 400);
  assert.equal((await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { ...base, vehiculo: r1.body.id } })).status, 400, 'id de un recado, no de un vehículo');
  // usuario con acceso a Recados pero no a Vehículos: ve solo el Nº y no puede enlazar
  const role = (await admin.call('POST', '/admin/roles', { name: 'Solo recados', permissions: [{ app_id: rec.id, can_view: 1, can_create: 1, can_edit: 1 }] })).body;
  await admin.call('POST', '/admin/users', { name: 'Lk', email: 'lk@test.com', password: 'lkpass1234', must_change_password: false, assignments: [{ company_id: ids.company, center_id: ids.c1, role_id: role.id }] });
  const lk = client(); await lk.login('lk@test.com', 'lkpass1234');
  const seen = (await lk.call('GET', `/apps/recados/records/${r1.body.id}`)).body;
  assert.equal(seen.links.vehiculo.can_view, false);
  assert.match(seen.links.vehiculo.title, /^Nº \d+$/);
  assert.deepEqual(seen.links.vehiculo.show, []);
  assert.equal((await lk.call('GET', '/apps/recados')).body.link_apps.vehiculo.can_view, false);
  assert.equal((await lk.call('GET', `/apps/recados/link/vehiculo/${v.id}`)).status, 404);
  assert.equal((await lk.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { ...base, vehiculo: v.id } })).status, 400);
  // pero puede modificar otros campos del recado sin tocar el enlace
  assert.equal((await lk.call('PUT', `/apps/recados/records/${r1.body.id}`, { data: { descripcion: 'Cambio' } })).status, 200);
  assert.equal((await admin.call('GET', `/apps/recados/records/${r1.body.id}`)).body.data.vehiculo, v.id);
  // importación: por matrícula (sin espacios ni mayúsculas)
  const csv = 'Título;Solicitante;Teléfono;Descripción;Vehículo\nImp;Bea;611111111;Imp;7777lnk\nImp2;Carl;622222222;Imp2;0000 ZZZ\n';
  const fd = new FormData(); fd.append('file', new Blob([csv], { type: 'text/csv' }), 'r.csv');
  const p = await admin.call('POST', '/apps/recados/import/preview', undefined, { form: fd });
  const mapping = p.body.mapping.map((m, i) => (i === 4 ? 'vehiculo' : m));
  const c = await admin.call('POST', '/apps/recados/import/commit', { token: p.body.token, mapping, default_center: ids.c1 });
  assert.equal(c.body.created, 1, JSON.stringify(c.body));
  assert.equal(c.body.errors.length, 1);
  assert.match(JSON.stringify(c.body.errors), /no encontrado en Vehículos/);
  // exportación con el título del vehículo, no el id
  const ex = (await admin.call('GET', '/apps/recados/export?format=csv')).body.toString('utf8');
  assert.match(ex, /7777 LNK/);
  // los campos de entidades no admiten enlaces
  assert.equal((await admin.call('POST', '/admin/entity-fields/centers', { label: 'X', type: 'link' })).status, 400);
});

test('avisos por fecha (ITV, seguro…), vencimientos con permisos e inicio configurable con totales', async () => {
  const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const veh = apps.find((a) => a.key === 'vehiculos');
  assert.equal(veh.calendar, 1, 'vehículos con vista calendario');
  const rules = (await admin.call('GET', `/admin/apps/${veh.id}/rules`)).body;
  assert.ok(rules.some((r) => r.event === 'date' && r.date_field === 'itv_proxima' && r.days_before === 30));
  // validación de reglas por fecha
  assert.equal((await admin.call('POST', `/admin/apps/${veh.id}/rules`, { name: 'X', event: 'date', date_field: 'matricula', days_before: 5, to_center: true })).status, 400);
  assert.equal((await admin.call('POST', `/admin/apps/${veh.id}/rules`, { name: 'X', event: 'date', date_field: 'itv_proxima', days_before: 999, to_center: true })).status, 400);
  const av1 = client(); await av1.login('av1@test.com', 'av1pass123'); // centro 1
  const av2 = client(); await av2.login('av2@test.com', 'av2pass123'); // centro 2
  await av1.call('POST', '/notifications/read-all');
  const v = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '8888 ITV', estado: 'Activo', itv_proxima: d(10), valor_compra: 1000.5 } })).body;
  await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '8889 BAJ', estado: 'Baja', itv_proxima: d(5) } });
  await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '8890 LEJ', estado: 'Activo', itv_proxima: d(200), valor_compra: 99 } });
  await admin.call('POST', '/admin/date-rules/run');
  let n = (await av1.call('GET', '/notifications')).body.items.filter((x) => x.kind === 'date');
  assert.equal(n.filter((x) => /8888 ITV/.test(x.title)).length, 1);
  assert.match(n.find((x) => /8888 ITV/.test(x.title)).title, /^Próxima ITV: 8888 ITV/);
  assert.match(n.find((x) => /8888 ITV/.test(x.title)).body, /en 10 días/);
  assert.ok(!n.some((x) => /8889 BAJ|8890 LEJ/.test(x.title)), 'ni de baja ni lejanos');
  assert.equal(n.find((x) => /8888 ITV/.test(x.title)).link_record, v.id);
  assert.ok(!(await av2.call('GET', '/notifications')).body.items.some((x) => /8888 ITV/.test(x.title)), 'otro centro no');
  // no se repite; el mismo día vuelve a avisar; si cambia la fecha, también
  await admin.call('POST', '/admin/date-rules/run');
  assert.equal((await av1.call('GET', '/notifications')).body.items.filter((x) => /8888 ITV/.test(x.title)).length, 1);
  await admin.call('PUT', `/apps/vehiculos/records/${v.id}`, { data: { itv_proxima: d(0) } });
  await admin.call('POST', '/admin/date-rules/run');
  const today = (await av1.call('GET', '/notifications')).body.items.filter((x) => /8888 ITV/.test(x.title));
  assert.equal(today.length, 2); assert.match(today[0].body, /Próxima ITV: vence hoy/);
  // documento que vence (subapartado): título con el vehículo
  await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: v.id, data: { tipo: 'Seguro / póliza', descripcion: 'Póliza 2027', vencimiento: d(3), archivos: [{ data: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4').toString('base64'), name: 'p.pdf' }] } });
  await admin.call('POST', '/admin/date-rules/run');
  const dn = (await av1.call('GET', '/notifications')).body.items.find((x) => /^Documento que vence/.test(x.title));
  assert.match(dn.title, /vehículo 8888 ITV/); assert.equal(dn.link_app, 'vehiculos');
  // vencimientos (calendario): según permisos
  const due1 = (await av1.call('GET', `/apps/_due?from=${d(-1)}&to=${d(60)}`)).body.items;
  assert.ok(due1.some((x) => x.title === '8888 ITV' && x.rule === 'Próxima ITV' && x.days === 0));
  assert.ok(due1.some((x) => /8888 ITV · Póliza 2027/.test(x.title)));
  assert.ok(!due1.some((x) => /8889 BAJ/.test(x.title)));
  assert.ok(!(await av2.call('GET', `/apps/_due?from=${d(-1)}&to=${d(60)}`)).body.items.some((x) => /8888 ITV/.test(x.title)));
  // con «solo los suyos» en Vehículos: ni el aviso ni el vencimiento de un vehículo que no es suyo (aunque sea de su centro);
  // los del suyo, sí
  const vehRole = (await admin.call('POST', '/admin/roles', { name: 'Solo mis vehículos', permissions: [{ app_id: veh.id, can_view: 1, can_create: 1, can_edit: 1, only_own: 1 }] })).body;
  await admin.call('POST', '/admin/users', { name: 'Mis Coches', email: 'misco@test.com', password: 'miscopass1', assignments: [{ company_id: ids.company, center_id: ids.c1, role_id: vehRole.id }] });
  const mc = client(); await mc.login('misco@test.com', 'miscopass1');
  const mine = (await mc.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '7777 MIO', estado: 'Activo', itv_proxima: d(8) } })).body;
  assert.ok(mine.id);
  await admin.call('POST', '/admin/date-rules/run');
  const mcDue = (await mc.call('GET', `/apps/_due?from=${d(-1)}&to=${d(60)}`)).body.items;
  assert.ok(mcDue.some((x) => x.title === '7777 MIO'), 've el vencimiento de su vehículo');
  assert.ok(!mcDue.some((x) => /8888 ITV/.test(x.title)), 'no el de otro vehículo del centro');
  const mcN = (await mc.call('GET', '/notifications')).body.items.filter((x) => x.kind === 'date');
  assert.ok(mcN.some((x) => /7777 MIO/.test(x.title)), 'aviso de su vehículo');
  assert.ok(!mcN.some((x) => /8888 ITV/.test(x.title)), 'ni aviso del de otro');
  assert.ok((await av1.call('GET', '/notifications')).body.items.some((x) => /7777 MIO/.test(x.title)), 'quien ve todo el centro, sí');
  // un aviso puesto a un rol (o a una persona) que no tiene la app Vehículos: no le llega (aunque sea de la misma sede)
  const lkRole = (await admin.call('GET', '/admin/roles')).body.roles.find((r) => r.name === 'Solo recados');
  const lkId = (await db.get('SELECT id FROM users WHERE email = ?', 'lk@test.com')).id;
  const rq = await admin.call('POST', `/admin/apps/${veh.id}/rules`, { name: 'ITV para todos', event: 'date', date_field: 'itv_proxima', days_before: 30, to_center: true, roles: [lkRole.id], users: [lkId] });
  assert.equal(rq.status, 201, JSON.stringify(rq.body));
  const lk0 = client(); await lk0.login('lk@test.com', 'lkpass1234');
  await admin.call('POST', '/admin/date-rules/run');
  assert.ok(!(await lk0.call('GET', '/notifications')).body.items.some((x) => x.kind === 'date'), 'sin Vehículos, ningún aviso de vehículos');
  assert.ok((await av1.call('GET', '/notifications')).body.items.some((x) => /^ITV para todos/.test(x.title)), 'a quien tiene Vehículos, sí');
  assert.equal((await lk0.call('GET', `/apps/_due?from=${d(-1)}&to=${d(60)}`)).body.items.length, 0, 'ni vencimientos');
  // los que ya le habían llegado antes se quitan al actualizar
  await db.run("INSERT INTO notifications (user_id, company_id, app_id, record_id, kind, title) VALUES (?,?,?,?, 'date', 'Próxima ITV: 8888 ITV')", lkId, ids.company, veh.id, v.id);
  await db.run("INSERT INTO notifications (user_id, company_id, app_id, record_id, kind, title) VALUES (?,?,?,?, 'date', 'Próxima ITV: 8888 ITV')", (await db.get('SELECT id FROM users WHERE email = ?', 'av1@test.com')).id, ids.company, veh.id, v.id);
  // un traspaso pendiente va a quien aún no ve el vehículo: ese no se quita
  await db.run("INSERT INTO notifications (user_id, company_id, app_id, record_id, kind, title) VALUES (?,?,?,?, 'transfer', 'Traspaso de prueba')", lkId, ids.company, veh.id, v.id);
  assert.ok(await db.purgeNotificationsWithoutAccess() >= 1);
  assert.ok((await lk0.call('GET', '/notifications')).body.items.some((x) => x.title === 'Traspaso de prueba'), 'los traspasos no se tocan');
  assert.ok(!(await lk0.call('GET', '/notifications')).body.items.some((x) => x.kind === 'date'));
  assert.ok((await av1.call('GET', '/notifications')).body.items.filter((x) => /^Próxima ITV: 8888 ITV/.test(x.title)).length >= 3, 'a quien puede verlo no se le quita');
  await admin.call('DELETE', `/admin/rules/${rq.body.id}`);
  // inicio configurable
  assert.equal((await av1.call('GET', '/apps/_home')).body.widgets, null, 'por defecto');
  const put = await av1.call('PUT', '/apps/_home', { widgets: [{ type: 'kpi', app: 'vehiculos', metric: 'sum', field: 'valor_compra', title: 'Coste flota', unit: '€', group_by: '_center', evil: 'x' }, { type: 'due', days: 9999 }, { type: 'nope' }] });
  assert.equal(put.body.widgets.length, 2);
  assert.equal(put.body.widgets[0].evil, undefined); assert.equal(put.body.widgets[1].days, 365);
  assert.equal((await av1.call('GET', '/apps/_home')).body.widgets[0].title, 'Coste flota');
  assert.equal(put.body.sections, true, 'títulos por programa por defecto'); assert.equal(put.body.widgets[0].chart, 'bars');
  const put2 = await av1.call('PUT', '/apps/_home', { sections: false, widgets: [{ ...put.body.widgets[0], chart: 'donut' }, { type: 'kpi', app: 'vehiculos', chart: '<x>' }] });
  assert.equal(put2.body.sections, false); assert.deepEqual(put2.body.widgets.map((w) => w.chart), ['donut', 'bars']);
  assert.equal((await av1.call('GET', '/apps/_home')).body.sections, false);
  // paneles ya añadidos una vez a un inicio guardado (p. ej. «Ventas de hoy» del TPV): se guardan limpios
  const put3 = await av1.call('PUT', '/apps/_home', { sections: false, widgets: put2.body.widgets, added: ['tpv_today', 'tpv_today', '<x>'] });
  assert.deepEqual(put3.body.added, ['tpv_today']); assert.deepEqual((await av1.call('GET', '/apps/_home')).body.added, ['tpv_today']);
  const src = (await av1.call('GET', '/apps/_home/sources')).body;
  assert.ok(src.find((a) => a.key === 'vehiculos').fields.some((f) => f.key === 'valor_compra' && f.type === 'importe'));
  assert.ok(src.some((a) => a.key === 'vehiculos_documentos' && /›/.test(a.name)), 'subapartados también');
  // totales: el admin ve todo; av2 solo su centro
  const kAll = (await admin.call('POST', '/apps/_home/kpi', { app: 'vehiculos', metric: 'sum', field: 'valor_compra', group_by: '_center' })).body;
  assert.ok(kAll.value >= 1099.5);
  assert.ok(kAll.groups.length >= 1 && kAll.groups[0].label);
  const k2 = (await av2.call('POST', '/apps/_home/kpi', { app: 'vehiculos', metric: 'sum', field: 'valor_compra' })).body;
  assert.ok(k2.value < kAll.value, 'av2 no suma los del centro 1');
  const kc = (await admin.call('POST', '/apps/_home/kpi', { app: 'vehiculos', metric: 'count', filter_field: 'estado', filter_value: 'baja' })).body;
  assert.ok(kc.value >= 1);
  const ko = (await admin.call('POST', '/apps/_home/kpi', { app: 'vehiculos', metric: 'count', only_open: true, filter_field: 'estado', filter_value: 'baja' })).body;
  assert.equal(ko.value, 0, 'solo abiertos excluye las bajas');
  const kp = (await admin.call('POST', '/apps/_home/kpi', { app: 'vehiculos', metric: 'count', period: 'next30', date_field: 'itv_proxima' })).body;
  assert.ok(kp.value >= 1 && kp.range.length === 2);
  assert.equal((await admin.call('POST', '/apps/_home/kpi', { app: 'vehiculos', metric: 'sum', field: 'matricula' })).status, 400, 'suma de un texto');
  const lk = client(); await lk.login('lk@test.com', 'lkpass1234'); // solo recados
  assert.equal((await lk.call('POST', '/apps/_home/kpi', { app: 'vehiculos', metric: 'count' })).status, 403);
  assert.ok(!(await lk.call('GET', '/apps/_home/sources')).body.some((a) => a.key === 'vehiculos'));
  assert.deepEqual((await av1.call('PUT', '/apps/_home', { reset: true })).body, { widgets: null });
});

test('revisiones: aviso «Próxima revisión» de serie, qué fecha vence, agrupables por vehículo y «solo la más reciente»', async () => {
  const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const rev = apps.find((a) => a.key === 'vehiculos_revisiones');
  assert.equal(rev.timeline, 1, 'vista historial');
  assert.ok(['tipo', 'importe', 'fecha_proxima'].every((k) => rev.fields.some((f) => f.key === k)));
  const rule = (await admin.call('GET', `/admin/apps/${rev.id}/rules`)).body.find((r) => r.name === 'Próxima revisión');
  assert.ok(rule && rule.date_field === 'fecha_proxima' && rule.latest_only === 1);
  const v = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '0140 DRY', estado: 'Activo' } })).body;
  const mk = (desc, f, imp) => admin.call('POST', '/apps/vehiculos_revisiones/records', { parent_id: v.id, data: { fecha: d(-10), tipo: 'Mantenimiento', descripcion: desc, importe: imp, fecha_proxima: f } });
  assert.equal((await mk('se cambian las bujías', d(5), 120.5)).status, 201);
  await mk('cambio de aceite', d(20), 89.9);
  const get = async () => (await admin.call('GET', `/apps/_due?from=${d(-1)}&to=${d(60)}`)).body.items.filter((x) => x.main_title === '0140 DRY');
  // solo la más reciente: la revisión nueva sustituye a la anterior
  let items = await get();
  assert.deepEqual(items.map((x) => x.item_title), ['cambio de aceite']);
  assert.equal(items[0].field_label, 'Fecha próxima revisión');
  assert.equal(items[0].sub_app, 'Revisiones');
  assert.ok(items.every((x) => x.link_app === 'vehiculos' && x.link_record === v.id), 'se agrupan por vehículo');
  // sin «solo la más reciente»: una por revisión
  await admin.call('PUT', `/admin/rules/${rule.id}`, { ...rule, latest_only: false });
  items = await get();
  assert.equal(items.length, 2, 'una por revisión');
  await admin.call('PUT', `/admin/rules/${rule.id}`, { ...rule, latest_only: true });
  // coste: suma en los paneles del inicio
  const k = (await admin.call('POST', '/apps/_home/kpi', { app: 'vehiculos_revisiones', metric: 'sum', field: 'importe' })).body;
  assert.ok(k.value >= 210.4);
  // el aviso de la campana dice qué fecha vence
  await admin.call('POST', '/admin/date-rules/run');
  const av1 = client(); await av1.login('av1@test.com', 'av1pass123');
  const n = (await av1.call('GET', '/notifications')).body.items.find((x) => /^Próxima revisión: vehículo 0140 DRY/.test(x.title));
  assert.match(n.body, /^Fecha próxima revisión: vence el .* \(en 20 días\) · cambio de aceite/);
});

test('papelera: el vehículo se lleva sus apartados (no avisan ni cuentan) y vuelven al restaurar; de baja no avisa', async () => {
  const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const v = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '7777 PPL', estado: 'Activo' } })).body;
  const r1 = (await admin.call('POST', '/apps/vehiculos_revisiones/records', { parent_id: v.id, data: { fecha: d(-3), tipo: 'Mantenimiento', descripcion: 'filtros', importe: 50, fecha_proxima: d(9) } })).body;
  const old = (await admin.call('POST', '/apps/vehiculos_revisiones/records', { parent_id: v.id, data: { fecha: d(-30), tipo: 'Mantenimiento', descripcion: 'antigua', importe: 10 } })).body;
  await admin.call('DELETE', `/apps/vehiculos_revisiones/records/${old.id}`); // ya estaba en la papelera antes
  const due = async () => (await admin.call('GET', `/apps/_due?from=${d(-1)}&to=${d(60)}`)).body.items.filter((x) => x.main_title === '7777 PPL');
  const alive = async (id) => !(await admin.call('GET', `/apps/vehiculos_revisiones/records/${id}`)).body.deleted_at;
  assert.equal((await due()).length, 1);
  assert.equal((await admin.call('DELETE', `/apps/vehiculos/records/${v.id}`)).status, 200);
  assert.equal(await alive(r1.id), false, 'la revisión va a la papelera con el vehículo');
  assert.equal((await due()).length, 0, 'no avisa');
  assert.equal((await admin.call('POST', `/apps/vehiculos/records/${v.id}/restore`)).status, 200);
  assert.equal(await alive(r1.id), true, 'vuelve con el vehículo');
  assert.equal(await alive(old.id), false, 'la que ya estaba borrada sigue en la papelera');
  assert.equal((await due()).length, 1);
  // de baja: sus revisiones dejan de avisar
  const baja = (await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'vehiculos');
  const closed = JSON.parse(baja.closed_values || '[]');
  if (baja.status_field && closed.length) {
    await admin.call('PUT', `/apps/vehiculos/records/${v.id}`, { data: { ...v.data, [baja.status_field]: closed[0] } });
    assert.equal((await due()).length, 0, 'de baja no avisa');
  }
  // eliminar definitivamente: también sus apartados
  await admin.call('DELETE', `/apps/vehiculos/records/${v.id}`);
  assert.equal((await admin.call('DELETE', `/apps/vehiculos/records/${v.id}/purge`)).status, 200);
  assert.equal((await admin.call('GET', `/apps/vehiculos_revisiones/records/${r1.id}`)).status, 404);
});

test('vencimientos: marcar como hecho (deja de salir y de avisar), deshacer y permisos', async () => {
  const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const v = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '4444 HCH', estado: 'Activo', itv_proxima: d(8) } })).body;
  const av1 = client(); await av1.login('av1@test.com', 'av1pass123'); // editor del centro 1
  const find = async (c = av1) => (await c.call('GET', `/apps/_due?from=${d(-1)}&to=${d(60)}`)).body.items.find((x) => x.main_title === '4444 HCH' && x.rule === 'Próxima ITV');
  const it = await find();
  assert.ok(it && it.can_done && it.rec_id === v.id && it.date_field === 'itv_proxima');
  await admin.call('POST', '/admin/date-rules/run');
  assert.ok((await av1.call('GET', '/notifications')).body.items.some((x) => /4444 HCH/.test(x.title) && !x.read_at));
  // quien no puede modificar, no puede marcarlo
  const lk = client(); await lk.login('lk@test.com', 'lkpass1234');
  assert.equal((await lk.call('POST', '/apps/_due/done', { rule_id: it.rule_id, record_id: v.id, due: it.date })).status, 403);
  // hecho: desaparece, su aviso queda leído y no vuelve a avisar
  assert.equal((await av1.call('POST', '/apps/_due/done', { rule_id: it.rule_id, record_id: v.id, due: it.date, note: 'Pasada en Itevelesa' })).status, 200);
  assert.equal(await find(), undefined);
  assert.ok((await av1.call('GET', '/notifications')).body.items.filter((x) => /4444 HCH/.test(x.title)).every((x) => x.read_at));
  const before = (await av1.call('GET', '/notifications/count')).body.unread;
  await admin.call('PUT', `/apps/vehiculos/records/${v.id}`, { data: { km: 100 } });
  await admin.call('POST', '/admin/date-rules/run');
  assert.equal((await av1.call('GET', '/notifications/count')).body.unread, before);
  const done = (await av1.call('GET', '/apps/_due/done')).body.items.find((x) => x.record_id === v.id);
  assert.equal(done.note, 'Pasada en Itevelesa'); assert.equal(done.done_by, 'Av1'); assert.ok(done.can_undo);
  // deshacer: vuelve a salir
  await av1.call('POST', '/apps/_due/undo', { rule_id: it.rule_id, record_id: v.id, due: it.date });
  assert.ok(await find());
  // con la fecha nueva: la antigua ya no cuenta y la nueva sale con su fecha
  await av1.call('PUT', `/apps/vehiculos/records/${v.id}`, { data: { itv_proxima: d(20) } });
  assert.equal((await find()).date, d(20));
});

test('gestión de avisos: filtros, finalizar un vencimiento desde la campana, no leído, borrar y borrar los leídos', async () => {
  const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const av1 = client(); await av1.login('av1@test.com', 'av1pass123');
  const v = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '5151 GST', estado: 'Activo', seguro_vencimiento: d(6) } })).body;
  await admin.call('POST', '/admin/date-rules/run');
  let r = (await av1.call('GET', '/notifications?unread=1&kind=date')).body;
  assert.ok(r.items.every((n) => n.kind === 'date' && !n.read_at));
  assert.ok(r.kinds.date.total >= 1);
  const n = r.items.find((x) => /5151 GST/.test(x.title));
  assert.equal(n.due, d(6));
  assert.ok(n.due_item && n.due_item.rec_id === v.id && n.due_item.field_label === 'Vencimiento seguro' && n.due_item.days === 6);
  // finalizar desde el aviso
  await av1.call('POST', '/apps/_due/done', { rule_id: n.due_item.rule_id, record_id: v.id, due: n.due });
  const after = (await av1.call('GET', '/notifications?kind=date')).body.items.find((x) => x.id === n.id);
  assert.equal(after.done, true); assert.ok(after.read_at); assert.equal(after.due_item, undefined);
  assert.ok(!(await av1.call('GET', '/notifications?unread=1')).body.items.some((x) => x.id === n.id));
  // no leído, borrar uno y borrar los leídos
  await av1.call('POST', `/notifications/${n.id}/unread`);
  assert.ok((await av1.call('GET', '/notifications?unread=1')).body.items.some((x) => x.id === n.id));
  await av1.call('DELETE', `/notifications/${n.id}`);
  assert.ok(!(await av1.call('GET', '/notifications?limit=300')).body.items.some((x) => x.id === n.id));
  await av1.call('POST', '/notifications/read-all');
  const cl = (await av1.call('POST', '/notifications/clear-read')).body;
  assert.ok(cl.deleted >= 1);
  assert.equal((await av1.call('GET', '/notifications')).body.items.length, 0);
  // solo los suyos
  const adminCount = (await admin.call('GET', '/notifications?limit=300')).body.items.length;
  await av1.call('DELETE', '/notifications/1');
  assert.equal((await admin.call('GET', '/notifications?limit=300')).body.items.length, adminCount);
});

test('aviso de multa: quien la añade lo recibe si está puesto a mano y se le dice a cuántos se ha avisado', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const docs = apps.find((a) => a.key === 'vehiculos_documentos');
  const rule = (await admin.call('GET', `/admin/apps/${docs.id}/rules`)).body.find((r) => r.name === 'Multa');
  const v = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '6161 MLT', estado: 'Activo' } })).body;
  const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4').toString('base64');
  const add = () => admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: v.id, data: { tipo: 'Multa', descripcion: 'Aparcamiento', archivos: [{ data: pdf, name: 'm.pdf' }] } });
  // por defecto (usuarios del centro): avisa a los demás y se lo dice a quien la añade
  const r1 = (await add()).body;
  assert.ok(r1.notified.some((n) => n.rule === 'Multa' && n.count >= 1));
  assert.ok(!(await admin.call('GET', '/notifications?limit=300')).body.items.some((n) => /Multa: vehículo 6161 MLT/.test(n.title)));
  // puesto a mano en el aviso: también lo recibe quien la añade
  const me = (await admin.call('GET', '/me')).body.id;
  await admin.call('PUT', `/admin/rules/${rule.id}`, { name: 'Multa', event: rule.event, cond_field: 'tipo', cond_value: 'Multa', to_center: true, users: [me] });
  await add();
  assert.ok((await admin.call('GET', '/notifications?limit=300')).body.items.some((n) => /Multa: vehículo 6161 MLT/.test(n.title)));
  // sin nadie a quien avisar: se dice
  await admin.call('PUT', `/admin/rules/${rule.id}`, { name: 'Multa', event: rule.event, cond_field: 'tipo', cond_value: 'Multa', to_center: false, users: [me] });
  const lonely = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c2, data: { matricula: '6162 MLT', estado: 'Activo' } })).body;
  const r3 = (await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: lonely.id, data: { tipo: 'Seguro / póliza', descripcion: 'x', archivos: [{ data: pdf, name: 'x.pdf' }] } })).body;
  assert.deepEqual(r3.notified, [], 'no es multa: no lanza el aviso');
  await admin.call('PUT', `/admin/rules/${rule.id}`, { name: 'Multa', event: rule.event, cond_field: 'tipo', cond_value: 'Multa', to_center: true, users: [] });
  // sede sin usuarios asignados: el aviso no se pierde (super admin o, si es quien la añade, a él mismo) y se dice por qué
  const co = (await admin.call('POST', '/admin/companies', { name: 'Empresa sin usuarios' })).body.id;
  const empty = (await admin.call('POST', '/admin/centers', { company_id: co, code: 'VAC', name: 'Sede vacía', kind: 'ambos' })).body.id;
  const ve = (await admin.call('POST', '/apps/vehiculos/records', { center_id: empty, data: { matricula: '6163 MLT', estado: 'Activo' } }, { company: co })).body;
  const r4 = (await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: ve.id, data: { tipo: 'Multa', descripcion: 'Velocidad', archivos: [{ data: pdf, name: 'm.pdf' }] } }, { company: co })).body;
  const n4 = r4.notified.find((n) => n.rule === 'Multa');
  assert.ok(n4 && n4.count >= 1 && ['admins', 'self'].includes(n4.fallback), JSON.stringify(r4.notified));
  assert.equal(n4.center, 'Sede vacía');
  // y el aviso por fecha («Documento que vence», el plazo de la multa) también va a los super admin
  const soon = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
  await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: ve.id, data: { tipo: 'Multa', descripcion: 'Plazo', vencimiento: soon, archivos: [{ data: pdf, name: 'p.pdf' }] } }, { company: co });
  // y los de la ficha del vehículo (ITV y seguro)
  await admin.call('PUT', `/apps/vehiculos/records/${ve.id}`, { data: { itv_proxima: soon, seguro_vencimiento: soon } }, { company: co });
  await admin.call('POST', '/admin/date-rules/run');
  const mine = (await admin.call('GET', '/notifications?limit=300', undefined, { company: co })).body.items;
  for (const re of [/Documento que vence: vehículo 6163 MLT/, /Próxima ITV: 6163 MLT/, /Vencimiento del seguro: 6163 MLT/]) {
    assert.ok(mine.some((n) => re.test(n.title) && /Nadie del centro Sede vacía/.test(n.body)), `${re} → ${JSON.stringify(mine.map((n) => n.title))}`);
  }
  if (n4.fallback === 'self') assert.ok((await admin.call('GET', '/notifications?limit=300', undefined, { company: co })).body.items.some((n) => /Multa: vehículo 6163 MLT/.test(n.title) && /Sede vacía/.test(n.body)));
});

test('avisos: registro borrado, sin acceso tras un traspaso y pestaña del subapartado al abrir', async () => {
  const av1 = client(); await av1.login('av1@test.com', 'av1pass123'); // centro 1
  const av2 = client(); await av2.login('av2@test.com', 'av2pass123'); // centro 2
  const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4').toString('base64');
  const mk = async (mat) => {
    const v = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: mat, estado: 'Activo' } })).body;
    await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: v.id, data: { tipo: 'Multa', descripcion: 'x', archivos: [{ data: pdf, name: 'm.pdf' }] } });
    return v;
  };
  const find = async (mat) => (await av1.call('GET', '/notifications?limit=300')).body.items.find((n) => n.title.includes(mat));
  const a = await mk('3131 TAB');
  let n = await find('3131 TAB');
  assert.equal(n.link_app, 'vehiculos'); assert.equal(n.link_tab, 'vehiculos_documentos');
  assert.equal(n.gone, false); assert.equal(n.no_access, false);
  // borrado
  const b = await mk('3232 BOR');
  await admin.call('DELETE', `/apps/vehiculos/records/${b.id}`);
  assert.equal((await find('3232 BOR')).gone, true);
  // traspasado a otro centro: av1 ya no lo ve
  const t = (await av1.call('POST', `/apps/vehiculos/records/${a.id}/transfer`, { to_center: ids.c2 })).body;
  await av2.call('POST', `/apps/vehiculos/transfers/${t.id}/accept`, {});
  n = await find('3131 TAB');
  assert.equal(n.no_access, true);
});

test('informes numéricos: totales en listados y resúmenes (suma por mes, por categoría, tabla cruzada) validados', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const rev = apps.find((a) => a.key === 'vehiculos_revisiones');
  const post = (config) => admin.call('POST', `/admin/apps/${rev.id}/reports`, { name: 'R' + Math.random(), config });
  // listado con totales: solo campos numéricos
  const l = await post({ columns: ['fecha', 'descripcion', 'importe'], totals: ['importe', 'descripcion'] });
  assert.equal(l.status, 201);
  const got = (await admin.call('GET', `/admin/apps/${rev.id}/reports`)).body.find((x) => x.id === l.body.id);
  assert.deepEqual(got.config.totals, ['importe']); assert.equal(got.config.kind, 'list');
  // resumen: gastos por mes, sin columnas obligatorias
  const s1 = await post({ kind: 'summary', rows_by: 'date:fecha:month', metrics: [{ fn: 'sum', field: 'importe' }, { fn: 'count' }, { fn: 'sum', field: 'descripcion' }], date_field: 'fecha', period: 'prev_month' });
  assert.equal(s1.status, 201, JSON.stringify(s1.body));
  const g1 = (await admin.call('GET', `/admin/apps/${rev.id}/reports`)).body.find((x) => x.id === s1.body.id).config;
  assert.deepEqual(g1.metrics, [{ fn: 'sum', field: 'importe' }, { fn: 'count' }], 'sin sumar textos');
  assert.equal(g1.period, 'prev_month'); assert.deepEqual(g1.columns, []);
  // tabla cruzada: meses × tipo
  assert.equal((await post({ kind: 'summary', rows_by: 'date:fecha:month', cols_by: 'tipo', metrics: [{ fn: 'sum', field: 'importe' }] })).status, 201);
  // errores
  assert.equal((await post({ kind: 'summary', rows_by: 'date:fecha:month', metrics: [] })).status, 400, 'sin cálculos');
  assert.equal((await post({ kind: 'summary', rows_by: 'date:descripcion:month', metrics: [{ fn: 'count' }] })).status, 400, 'no es fecha');
  assert.equal((await post({ kind: 'summary', rows_by: 'date:fecha:siglo', metrics: [{ fn: 'count' }] })).status, 400);
  assert.equal((await post({ kind: 'summary', rows_by: 'tipo', cols_by: 'tipo', metrics: [{ fn: 'count' }] })).status, 400, 'filas = columnas');
  assert.equal((await post({ columns: [] })).status, 400, 'listado sin campos');
  // se exporta con la estructura
  const veh = apps.find((a) => a.key === 'vehiculos');
  const ex = (await admin.call('GET', `/admin/apps/${veh.id}/structure`)).body;
  assert.ok(ex.app.children.find((c) => c.key === 'vehiculos_revisiones').reports.some((r) => r.config.kind === 'summary'));
});

test('paneles del inicio: comparación con el periodo anterior y evolución de 6 periodos', async () => {
  const d = (m, day = 10) => { const x = new Date(); x.setDate(1); x.setMonth(x.getMonth() + m); x.setDate(day); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const v = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '5656 KPI', estado: 'Activo' } })).body;
  const add = (fecha, importe) => admin.call('POST', '/apps/vehiculos_revisiones/records', { parent_id: v.id, data: { fecha, descripcion: 'kpi', tipo: 'Avería', importe } });
  await add(d(0), 100); await add(d(-1), 50); await add(d(-2), 25);
  const k = (await admin.call('POST', '/apps/_home/kpi', { app: 'vehiculos_revisiones', metric: 'sum', field: 'importe', period: 'month', date_field: 'fecha', filter_field: 'descripcion', filter_value: 'kpi' })).body;
  assert.equal(k.value, 100); assert.equal(k.prev, 50); assert.equal(k.prev_label, 'mes anterior');
  assert.equal(k.series.length, 6); assert.deepEqual(k.series.slice(-3).map((x) => x.value), [25, 50, 100]);
  assert.equal(k.series[5].from, d(0, 1));
  // sin periodo: sin comparación
  const all = (await admin.call('POST', '/apps/_home/kpi', { app: 'vehiculos_revisiones', metric: 'sum', field: 'importe', filter_field: 'descripcion', filter_value: 'kpi' })).body;
  assert.equal(all.value, 175); assert.equal(all.prev, undefined);
});

test('campos DNI/NIE/pasaporte y matrícula: comprobación, país, datos antiguos y revisión al convertir', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const rec = apps.find((a) => a.key === 'recados');
  const fd = await admin.call('POST', `/admin/apps/${rec.id}/fields`, { label: 'DNI cliente', key: 'dni_cliente', type: 'docid' });
  assert.equal(fd.status, 201);
  const fp = await admin.call('POST', `/admin/apps/${rec.id}/fields`, { label: 'Matrícula cliente', key: 'mat_cliente', type: 'plate' });
  const mk = (data) => admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Doc', ...data } });
  // DNI: letra comprobada y normalizada
  let r = await mk({ dni_cliente: '12345678-z', mat_cliente: '1234bcd' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.dni_cliente, '12345678Z'); assert.equal(r.body.data.mat_cliente, '1234 BCD');
  r = await mk({ dni_cliente: '12345678A' });
  assert.equal(r.status, 400); assert.match(r.body.error, /DNI cliente: La letra del DNI no es correcta: con 12345678 corresponde la Z/);
  assert.match((await mk({ dni_cliente: 'X1234567A' })).body.error, /NIE/);
  assert.equal((await mk({ dni_cliente: 'X1234567L' })).body.data.dni_cliente, 'X1234567L');
  // pasaporte con país; CIF no admitido por defecto
  assert.equal((await mk({ dni_cliente: 'FR:12AB34567' })).body.data.dni_cliente, 'FR:12AB34567');
  assert.match((await mk({ dni_cliente: 'FR:ABC' })).body.error, /Pasaporte de Francia no válido/);
  assert.equal((await mk({ dni_cliente: 'B12345674' })).status, 400);
  // matrículas: vocales, provincias antiguas, extranjeras
  assert.match((await mk({ mat_cliente: '1234 NEW' })).body.error, /no llevan vocales/);
  assert.equal((await mk({ mat_cliente: 'za-8244-f' })).body.data.mat_cliente, 'ZA-8244-F');
  assert.equal((await mk({ mat_cliente: 'FR:ab123cd' })).body.data.mat_cliente, 'FR:AB-123-CD');
  assert.equal((await mk({ mat_cliente: 'XX-1234-ABCD' })).status, 400);
  assert.equal((await mk({ mat_cliente: 'ab-123-cd' })).body.data.mat_cliente, 'FR:AB-123-CD', 'extranjera sin elegir país: se detecta');
  // CIF solo si se admite
  const f = (await admin.call('GET', '/admin/apps')).body.find((a) => a.id === rec.id).fields.find((x) => x.key === 'dni_cliente');
  assert.equal((await admin.call('PUT', `/admin/fields/${f.id}`, { allowed: [] })).status, 400);
  await admin.call('PUT', `/admin/fields/${f.id}`, { allowed: ['cif'] });
  assert.equal((await mk({ dni_cliente: 'b12345674' })).body.data.dni_cliente, 'B12345674');
  assert.match((await mk({ dni_cliente: 'B12345675' })).body.error, /control del CIF/);
  // exportación con el texto legible
  const csv = (await admin.call('GET', '/apps/recados/export?format=csv')).body.toString('utf8');
  assert.match(csv, /Pasaporte FR 12AB34567/); assert.match(csv, /AB-123-CD \(FR\)/);
  // convertir un campo de texto con datos: los correctos se formatean, los erróneos se avisan y se respetan
  const ft = await admin.call('POST', `/admin/apps/${rec.id}/fields`, { label: 'Mat vieja', key: 'mat_vieja', type: 'text' });
  const a = (await mk({ mat_vieja: '1234bcd' })).body; const b = (await mk({ mat_vieja: '9999 AEI' })).body;
  const fv = (await admin.call('GET', '/admin/apps')).body.find((x) => x.id === rec.id).fields.find((x) => x.key === 'mat_vieja');
  const conv = (await admin.call('PUT', `/admin/fields/${fv.id}`, { type: 'plate' })).body;
  assert.equal(conv.review.converted, 1); assert.equal(conv.review.invalid_count, 1); assert.equal(conv.review.invalid[0].number, b.number);
  assert.equal((await admin.call('GET', `/apps/recados/records/${a.id}`)).body.data.mat_vieja, '1234 BCD');
  // el registro con el valor antiguo erróneo se puede seguir modificando sin tocarlo…
  const up = await admin.call('PUT', `/apps/recados/records/${b.id}`, { data: { titulo: 'Otro', mat_vieja: '9999 AEI' } });
  assert.equal(up.status, 200); assert.equal(up.body.data.mat_vieja, '9999 AEI');
  // …pero si se cambia, se comprueba
  assert.equal((await admin.call('PUT', `/apps/recados/records/${b.id}`, { data: { mat_vieja: '9999 AEO' } })).status, 400);
  void fp; void ft;
});

test('teléfono y cuenta bancaria comprobados: país, móvil/fijo con provincia, banco y revisión', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const rec = apps.find((a) => a.key === 'recados');
  const ph = rec.fields.find((f) => f.type === 'phone');
  assert.ok(ph, 'Recados tiene teléfono');
  await admin.call('POST', `/admin/apps/${rec.id}/fields`, { label: 'Cuenta cliente', key: 'iban_cliente', type: 'iban' });
  const mk = (data) => admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Tel', ...data } });
  let r = await mk({ [ph.key]: '942 12 34 56', iban_cliente: 'es91 2100 0418 4502 0005 1332' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data[ph.key], '942123456'); assert.equal(r.body.data.iban_cliente, 'ES9121000418450200051332');
  assert.equal((await mk({ [ph.key]: '+34 699-11-22-33' })).body.data[ph.key], '699112233');
  assert.equal((await mk({ [ph.key]: '0033 6 12 34 56 78' })).body.data[ph.key], '+33612345678');
  assert.match((await mk({ [ph.key]: '61234567' })).body.error, /9 cifras/);
  assert.match((await mk({ [ph.key]: '123456789' })).body.error, /no es un teléfono español válido/i);
  assert.match((await mk({ [ph.key]: '+999 1234567' })).body.error, /Prefijo internacional/);
  // IBAN: control, control interno de la cuenta española, cuenta sin IBAN (propone el IBAN)
  assert.match((await mk({ iban_cliente: 'ES9121000418450200051333' })).body.error, /dígitos de control del IBAN/);
  assert.match((await mk({ iban_cliente: '21000418450200051332' })).body.error, /sería ES91 2100 0418 4502 0005 1332/);
  // exportación legible
  const csv = (await admin.call('GET', '/apps/recados/export?format=csv')).body.toString('utf8');
  assert.match(csv, /942 123 456/); assert.match(csv, /\+33 612 345 678/); assert.match(csv, /ES91 2100 0418 4502 0005 1332/);
  // revisión a petición: formatea los válidos y lista los erróneos (datos antiguos metidos sin comprobar)
  const a = (await mk({ titulo: 'Viejo' })).body; const b = (await mk({ titulo: 'Viejo2' })).body;
  await db.run(`UPDATE records SET data = JSON_SET(data, '$.${ph.key}', '915 55 12 34') WHERE id = ?`, a.id);
  await db.run(`UPDATE records SET data = JSON_SET(data, '$.${ph.key}', 'llamar tarde') WHERE id = ?`, b.id);
  const rv = (await admin.call('POST', `/admin/fields/${ph.id}/review`)).body.review;
  assert.ok(rv.converted >= 1); assert.ok(rv.invalid.some((x) => x.number === b.number && x.value === 'llamar tarde'));
  assert.equal((await admin.call('GET', `/apps/recados/records/${a.id}`)).body.data[ph.key], '915551234');
  // el antiguo erróneo se respeta mientras no se cambie
  assert.equal((await admin.call('PUT', `/apps/recados/records/${b.id}`, { data: { titulo: 'Sigue', [ph.key]: 'llamar tarde' } })).status, 200);
});

test('centralita por AMI: ajustes, extensión al entrar, llamar (Originate) y errores', async () => {
  const net = require('net');
  const seen = [];
  const pbx = net.createServer((sock) => {
    sock.write('Asterisk Call Manager/9.0.0\r\n');
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\r\n\r\n')) >= 0) {
        const lines = buf.slice(0, i).split('\r\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]);
        const msg = Object.fromEntries(lines); msg.Variables = lines.filter(([k]) => k === 'Variable').map(([, v]) => v);
        buf = buf.slice(i + 4); seen.push(msg);
        const id = msg.ActionID;
        if (msg.Action === 'Login') sock.write(msg.Secret === 'buena' ? `Response: Success\r\nActionID: ${id}\r\nMessage: Authentication accepted\r\n\r\n` : `Response: Error\r\nActionID: ${id}\r\nMessage: Authentication failed\r\n\r\n`);
        else if (msg.Action === 'Originate') sock.write(`Event: Newchannel\r\nChannel: x\r\n\r\nResponse: Success\r\nActionID: ${id}\r\nMessage: Originate successfully queued\r\n\r\n`);
        else if (msg.Action === 'Ping') sock.write(`Response: Success\r\nActionID: ${id}\r\nPing: Pong\r\n\r\n`);
        else if (msg.Action === 'PJSIPShowEndpoint') sock.write(['201', '305'].includes(msg.Endpoint) ? `Response: Success\r\nActionID: ${id}\r\nEventList: start\r\n\r\nEvent: EndpointDetail\r\nObjectName: ${msg.Endpoint}\r\n\r\n` : `Response: Error\r\nActionID: ${id}\r\nMessage: Unable to retrieve endpoint ${msg.Endpoint}\r\n\r\n`);
        else if (msg.Action === 'ExtensionState') sock.write(`Response: Success\r\nActionID: ${id}\r\nStatus: ${['201', '305'].includes(msg.Exten) ? 0 : -1}\r\n\r\n`);
        else if (msg.Action === 'Logoff') { sock.write(`Response: Goodbye\r\nActionID: ${id}\r\n\r\n`); sock.end(); }
      }
    });
  });
  await new Promise((r) => pbx.listen(0, '127.0.0.1', r));
  const port = pbx.address().port;
  try {
    // sin configurar: no se ofrece la extensión
    assert.equal((await admin.call('GET', '/login-options')).body.ami, false);
    // validación de ajustes
    assert.equal((await admin.call('PUT', '/admin/settings', { ami_context: 'from internal' })).status, 400);
    assert.equal((await admin.call('PUT', '/admin/settings', { ami_prefix: '0a' })).status, 400);
    await admin.call('PUT', '/admin/settings', { ami_enabled: '1', ami_host: '127.0.0.1', ami_port: String(port), ami_user: 'erp', ami_secret: 'mala', ami_context: 'from-internal', ami_tech: 'PJSIP', ami_prefix: '', ami_intl: '0' });
    assert.equal((await admin.call('GET', '/admin/settings')).body.ami_secret, '••••••••', 'la contraseña no se devuelve');
    const bad = await admin.call('POST', '/admin/settings/test-ami', {});
    assert.equal(bad.status, 502); assert.match(bad.body.error, /rechaza el usuario o la contraseña AMI/);
    await admin.call('PUT', '/admin/settings', { ami_secret: 'buena' });
    const ok = await admin.call('POST', '/admin/settings/test-ami', {});
    assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.ping, 'Pong');
    assert.ok(seen.some((m) => m.Action === 'Login' && m.Username === 'erp' && m.Secret === 'buena'));
    assert.equal((await admin.call('GET', '/login-options')).body.ami, true);
    // la extensión tiene que existir en la centralita
    const nope = client();
    const bad1 = await nope.call('POST', '/login', { email: 'av1@test.com', password: 'av1pass123', extension: '999' });
    assert.equal(bad1.status, 400); assert.match(bad1.body.error, /La extensión 999 no existe en la centralita/);
    // usuario que entra con su extensión
    const u = client();
    await u.call('POST', '/login', { email: 'av1@test.com', password: 'av1pass123', extension: '201' });
    const me = (await u.call('GET', '/me')).body;
    assert.equal(me.extension, '201'); assert.equal(me.ami, true);
    seen.length = 0;
    const c = await u.call('POST', '/call', { number: '942 12 34 56' });
    assert.equal(c.status, 200, JSON.stringify(c.body)); assert.equal(c.body.number, '942 123 456');
    const o = seen.find((m) => m.Action === 'Originate');
    assert.equal(o.Channel, 'PJSIP/201'); assert.equal(o.Context, 'from-internal'); assert.equal(o.Exten, '942123456'); assert.equal(o.Priority, '1');
    assert.equal(o.Async, 'true'); assert.match(o.CallerID, /^"942 123 456" <201>$/);
    // la centralita reconoce la extensión y aplica su DDI (FreePBX / Issabel)
    assert.deepEqual(o.Variables, ['AMPUSER=201', 'REALCALLERIDNUM=201', '__AMPUSER=201']);
    // seguidas: se frena; número no válido; internacional desactivado
    assert.equal((await u.call('POST', '/call', { number: '942123456' })).status, 429);
    await new Promise((r) => setTimeout(r, 4100));
    assert.equal((await u.call('POST', '/call', { number: '1234' })).status, 400);
    await new Promise((r) => setTimeout(r, 4100));
    assert.equal((await u.call('POST', '/call', { number: '+33612345678' })).status, 403);
    // prefijo de línea exterior, Local y extensión cambiada
    await admin.call('PUT', '/admin/settings', { ami_prefix: '0', ami_tech: 'Local', ami_intl: '1' });
    assert.equal((await u.call('PUT', '/me/extension', { extension: '20 1' })).status, 400);
    assert.match((await u.call('PUT', '/me/extension', { extension: '777' })).body.error, /no existe/);
    await u.call('PUT', '/me/extension', { extension: '305' });
    await new Promise((r) => setTimeout(r, 4100));
    seen.length = 0;
    assert.equal((await u.call('POST', '/call', { number: '+33 6 12 34 56 78' })).status, 200);
    const o2 = seen.find((m) => m.Action === 'Originate');
    assert.equal(o2.Channel, 'Local/305@from-internal'); assert.equal(o2.Exten, '00033612345678', 'prefijo de línea exterior 0 + 0033…');
    // DDI forzado por extensión
    assert.equal((await admin.call('PUT', '/admin/settings', { ami_cid_mode: 'ddi', ami_ddis: '305=942999888\nmal' })).status, 400);
    await admin.call('PUT', '/admin/settings', { ami_cid_mode: 'ddi', ami_ddis: '305=942999888\n201 = 942000111' });
    await new Promise((r) => setTimeout(r, 4100));
    seen.length = 0;
    assert.equal((await u.call('POST', '/call', { number: '612345678' })).status, 200);
    const o3 = seen.find((m) => m.Action === 'Originate');
    assert.match(o3.CallerID, /<942999888>$/); assert.deepEqual(o3.Variables, []);
    await admin.call('PUT', '/admin/settings', { ami_cid_mode: 'ext', ami_ddis: '' });
    // sin extensión no se llama
    await u.call('PUT', '/me/extension', { extension: '' });
    assert.match((await u.call('POST', '/call', { number: '612345678' })).body.error, /extensión/);
    // queda en la auditoría
    const aud = (await admin.call('GET', '/admin/audit?q=Llamada')).body;
    assert.ok(JSON.stringify(aud).includes('Llamada desde la extensión 201 a 942 123 456'));
    // centralita caída
    await admin.call('PUT', '/admin/settings', { ami_port: '1' });
    assert.equal((await admin.call('POST', '/admin/settings/test-ami', {})).status, 502);
  } finally {
    await admin.call('PUT', '/admin/settings', { ami_enabled: '0' });
    pbx.close();
  }
});

test('constructor de envío: campos elegidos, correo profesional, CC, PDF fijos y añadidos, revisión', async () => {
  const { SMTPServer } = require('smtp-server');
  const { simpleParser } = require('mailparser');
  const received = [];
  const smtp = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onData(stream, s, cb) { simpleParser(stream).then((m) => { received.push(m); cb(); }, cb); } });
  await new Promise((ok) => smtp.listen(0, '127.0.0.1', ok));
  const pdf = (t) => 'data:application/pdf;base64,' + Buffer.from(`%PDF-1.4\n% ${t}\n%%EOF`).toString('base64');
  try {
    await admin.call('PUT', '/admin/settings', { smtp_host: '127.0.0.1', smtp_port: String(smtp.server.address().port), smtp_user: '', smtp_from: 'partes@test.com', smtp_secure: '0' });
    const apps = (await admin.call('GET', '/admin/apps')).body;
    const rec = apps.find((a) => a.key === 'recados');
    // PDF fijo de la aplicación
    assert.equal((await admin.call('POST', `/admin/apps/${rec.id}/files`, { name: 'x.pdf', data: 'data:text/html;base64,PGI+' })).status, 400);
    const fx = (await admin.call('POST', `/admin/apps/${rec.id}/files`, { name: 'Condiciones del servicio.pdf', data: pdf('condiciones') })).body;
    assert.ok(fx.id);
    const items = rec.fields.map((f) => f.key);
    const bad = await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items: [...items, { button: { id: 'mx', label: 'X', action: 'email', to_fixed: 'a@b.com', cc_fixed: 'no-es-email' } }] });
    assert.equal(bad.status, 400);
    const d = await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items: [...items,
      { button: { id: 'mailpro', label: 'Enviar al cliente', action: 'email', to_fixed: 'cliente@test.com', cc_fixed: 'oficina@test.com', subject: 'Trabajo Nº {numero}: {titulo}',
        body: 'Buenos días:\n\nLe enviamos el trabajo {titulo}.', outro: 'Un saludo.', style: 'pro', fields: ['titulo', 'descripcion', 'password_no', 'estado'], skip_empty: true,
        attach_pdf: true, files: [{ id: fx.id, name: 'Condiciones del servicio.pdf' }], review: true } }] });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    const r = (await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Cambio de caldera', estado: 'Pendiente' } })).body;
    // vista previa: lo que se enviará
    const pv = (await admin.call('POST', `/apps/recados/records/${r.id}/action/mailpro/preview`, {})).body;
    assert.equal(pv.to, 'cliente@test.com'); assert.equal(pv.cc, 'oficina@test.com'); assert.equal(pv.subject, `Trabajo Nº ${r.number}: Cambio de caldera`);
    assert.match(pv.html, /<table/); assert.match(pv.html, /Cambio de caldera/); assert.match(pv.html, /Pendiente/);
    assert.ok(!/Descripci/.test(pv.html), 'los vacíos no salen'); assert.ok(!/Solicitante/.test(pv.html), 'solo los campos elegidos');
    assert.deepEqual(pv.files.map((f) => f.name), ['Condiciones del servicio.pdf']); assert.equal(pv.parte, `Recados_${r.number}.pdf`);
    // envío revisado: otro destinatario, mensaje cambiado, sin el parte, con el PDF fijo y uno añadido
    assert.equal((await admin.call('POST', `/apps/recados/records/${r.id}/action/mailpro`, { to: 'mal@', include_parte: false })).status, 400);
    const s = await admin.call('POST', `/apps/recados/records/${r.id}/action/mailpro`, {
      to: 'otro@test.com', message: 'Hola Ana:\n\nAdjunto el presupuesto.', include_parte: false, files: [fx.id], extra: [{ name: 'Presupuesto.pdf', data: pdf('presupuesto') }] });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.deepEqual(s.body.attachments, ['Condiciones del servicio.pdf', 'Presupuesto.pdf']);
    await new Promise((ok) => setTimeout(ok, 300));
    const m = received.pop();
    assert.equal(m.to.text, 'otro@test.com'); assert.equal(m.cc.text, 'oficina@test.com');
    assert.equal(m.replyTo.value[0].address, 'admin@erp.local', 'las respuestas van a quien lo envía');
    assert.match(m.html, /Hola Ana:<br><br>Adjunto el presupuesto\./); assert.match(m.html, /Un saludo\./);
    assert.match(m.text, /Título: Cambio de caldera/);
    assert.deepEqual(m.attachments.map((a) => a.filename), ['Condiciones del servicio.pdf', 'Presupuesto.pdf']);
    // con el parte
    await admin.call('POST', `/apps/recados/records/${r.id}/action/mailpro`, { pdf: Buffer.from('%PDF-1.4\n%%EOF').toString('base64'), files: [] });
    await new Promise((ok) => setTimeout(ok, 300));
    assert.deepEqual(received.pop().attachments.map((a) => a.filename), [`Recados_${r.number}.pdf`]);
    // texto sencillo
    const items2 = [...items, { button: { id: 'mailtxt', label: 'Texto', action: 'email', to_fixed: 'a@test.com', style: 'plain', fields: ['titulo'], attach_pdf: false } }];
    await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items: items2 });
    await admin.call('POST', `/apps/recados/records/${r.id}/action/mailtxt`, {});
    await new Promise((ok) => setTimeout(ok, 300));
    const t = received.pop(); assert.equal(t.html, false); assert.match(t.text, /Título: Cambio de caldera/);
    await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items });
    assert.equal((await admin.call('DELETE', `/admin/app-files/${fx.id}`)).status, 200);
  } finally {
    await admin.call('PUT', '/admin/settings', { smtp_host: '' });
    await new Promise((ok) => smtp.close(ok));
  }
});

test('certificado de donación: campos, plantilla editable y botón que la adjunta (también al guardar)', async () => {
  const { SMTPServer } = require('smtp-server');
  const { simpleParser } = require('mailparser');
  const received = [];
  const smtp = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onData(stream, s, cb) { simpleParser(stream).then((m) => { received.push(m); cb(); }, cb); } });
  await new Promise((ok) => smtp.listen(0, '127.0.0.1', ok));
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const rec = apps.find((a) => a.key === 'recados');
  const items = rec.fields.map((f) => f.key);
  try {
    // la instalación deja los campos de la donación y la plantilla (que se puede cambiar en el diseñador)
    for (const k of ['fecha_donacion', 'bienes_donados', 'valoracion']) assert.ok(items.includes(k), k);
    const tpls = (await admin.call('GET', `/admin/apps/${rec.id}/templates`)).body;
    const tp = tpls.find((t) => t.name === 'Certificado de donación');
    assert.ok(tp, 'plantilla del certificado');
    const cfg = typeof tp.config === 'string' ? JSON.parse(tp.config) : tp.config;
    assert.ok(JSON.stringify(cfg).includes('{{valoracion}}'));
    assert.ok(cfg.elements.some((e) => e.type === 'stamp' && e.src === ''), 'hueco para el sello y la firma');
    // imagen fija (sello o firma escaneados): solo PNG/JPG/WebP y de tamaño razonable
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const withStamp = (src) => admin.call('PUT', `/admin/templates/${tp.id}`, { name: tp.name, config: { ...cfg, elements: cfg.elements.map((e) => (e.type === 'stamp' ? { ...e, src } : e)) } });
    const okS = await withStamp(png);
    assert.equal(okS.status, 200, JSON.stringify(okS.body));
    assert.equal(okS.body.config.elements.find((e) => e.type === 'stamp').src, png);
    assert.equal((await withStamp('data:image/svg+xml;base64,PHN2Zz4=')).status, 400, 'SVG no (podría llevar código)');
    assert.equal((await withStamp('javascript:alert(1)')).status, 400);
    assert.equal((await withStamp('data:image/png;base64,' + 'A'.repeat(1000 * 1024))).status, 400, 'demasiado grande');
    assert.equal((await withStamp('')).status, 200);
    await admin.call('PUT', '/admin/settings', { smtp_host: '127.0.0.1', smtp_port: String(smtp.server.address().port), smtp_user: '', smtp_from: 'partes@test.com', smtp_secure: '0' });
    const d = await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items: [...items, { button: { id: 'certdon', label: 'Enviar certificado de donación', action: 'email',
      condition: { field: 'valoracion', op: 'filled' }, to_field: 'email', subject: 'Certificado de donación Nº {numero}', body: 'Gracias.', style: 'pro', fields: [],
      attach_pdf: false, template_id: tp.id, on_save: true, review: true } }] });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    const b = JSON.parse((await admin.call('GET', '/apps/recados')).body.app.form_layout).items.find((x) => x.button && x.button.id === 'certdon').button;
    assert.equal(b.template_id, tp.id); assert.equal(b.on_save, true);
    const r = (await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Recogida', email: 'donante@test.com', valoracion: 120, bienes_donados: '1 sofá' } })).body;
    const pv = (await admin.call('POST', `/apps/recados/records/${r.id}/action/certdon/preview`, {})).body;
    assert.equal(pv.to, 'donante@test.com'); assert.equal(pv.parte, null);
    assert.deepEqual(pv.tpl, { id: tp.id, name: 'Certificado de donación', filename: `Certificado_de_donacion_${r.number}.pdf` });
    const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n% certificado\n%%EOF').toString('base64');
    assert.equal((await admin.call('POST', `/apps/recados/records/${r.id}/action/certdon`, { tpl_pdf: Buffer.from('<html>').toString('base64') })).status, 400);
    const s = await admin.call('POST', `/apps/recados/records/${r.id}/action/certdon`, { tpl_pdf: pdf });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.deepEqual(s.body.attachments, [`Certificado_de_donacion_${r.number}.pdf`]);
    await new Promise((ok) => setTimeout(ok, 300));
    assert.deepEqual(received.pop().attachments.map((a) => a.filename), [`Certificado_de_donacion_${r.number}.pdf`]);
    // quitado en la revisión: no se adjunta
    const s2 = await admin.call('POST', `/apps/recados/records/${r.id}/action/certdon`, { tpl_pdf: pdf, include_tpl: false });
    assert.deepEqual(s2.body.attachments, []);
    // empresa que no acepta donaciones: ni el botón ni el envío
    assert.equal((await admin.call('PUT', `/admin/companies/${ids.company}`, { accepts_donations: false })).status, 200);
    assert.equal((await admin.call('GET', '/admin/companies')).body.find((c) => c.id === ids.company).accepts_donations, 0);
    assert.ok(!JSON.parse((await admin.call('GET', '/apps/recados')).body.app.form_layout).items.some((x) => x.button && x.button.id === 'certdon'), 'sin botón');
    assert.equal((await admin.call('POST', `/apps/recados/records/${r.id}/action/certdon`, { tpl_pdf: pdf })).status, 404);
    await admin.call('PUT', `/admin/companies/${ids.company}`, { accepts_donations: true });
    assert.ok(JSON.parse((await admin.call('GET', '/apps/recados')).body.app.form_layout).items.some((x) => x.button && x.button.id === 'certdon'), 'vuelve');
  } finally {
    await admin.call('PUT', `/admin/companies/${ids.company}`, { accepts_donations: true });
    await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items });
    await admin.call('PUT', '/admin/settings', { smtp_host: '' });
    await new Promise((ok) => smtp.close(ok));
  }
});

test('correo de envío por empresa: el suyo si lo tiene; si no, el de Ajustes', async () => {
  const { SMTPServer } = require('smtp-server');
  const { simpleParser } = require('mailparser');
  const mk = async (box) => { const s = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onAuth(a, ses, cb) { box.auth = a.username + ':' + a.password; cb(null, { user: a.username }); },
    onData(stream, ses, cb) { simpleParser(stream).then((m) => { box.push(m); cb(); }, cb); } }); await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); return s; };
  const general = []; const own = [];
  const sg = await mk(general); const so = await mk(own);
  const wait = () => new Promise((ok) => setTimeout(ok, 300));
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const rec = apps.find((a) => a.key === 'recados');
  const items = rec.fields.map((f) => f.key);
  try {
    await admin.call('PUT', '/admin/settings', { smtp_host: '127.0.0.1', smtp_port: String(sg.server.address().port), smtp_user: '', smtp_from: 'general@test.com', smtp_secure: '0' });
    await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items: [...items, { button: { id: 'mailco', label: 'Enviar', action: 'email', to_fixed: 'cliente@test.com', style: 'plain', fields: ['titulo'], attach_pdf: false, review: false } }] });
    const r = (await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Con correo de empresa' } })).body;
    // sin correo propio: sale por el de Ajustes
    const v0 = (await admin.call('GET', `/admin/companies/${ids.company}/mail`)).body;
    assert.equal(v0.host, ''); assert.equal(v0.default_host, '127.0.0.1');
    assert.equal((await admin.call('POST', `/apps/recados/records/${r.id}/action/mailco`, {})).status, 200);
    await wait(); assert.equal(general.pop().from.value[0].address, 'general@test.com');
    // datos no válidos
    assert.equal((await admin.call('PUT', `/admin/companies/${ids.company}/mail`, { host: 'mal host;', port: '25' })).status, 400);
    assert.equal((await admin.call('PUT', `/admin/companies/${ids.company}/mail`, { host: '127.0.0.1', port: '99999' })).status, 400);
    assert.equal((await admin.call('PUT', `/admin/companies/${ids.company}/mail`, { host: '127.0.0.1', from: 'sin arroba' })).status, 400);
    // con correo propio: sale por el suyo, con su usuario y contraseña (guardada cifrada y nunca devuelta)
    const put = await admin.call('PUT', `/admin/companies/${ids.company}/mail`, { host: '127.0.0.1', port: String(so.server.address().port), user: 'envios@empresa.test', pass: 'Secreta1', from: '' });
    assert.equal(put.status, 200, JSON.stringify(put.body)); assert.equal(put.body.pass, '••••••••');
    const raw = (await db.get('SELECT smtp FROM companies WHERE id = ?', ids.company)).smtp;
    assert.ok(!raw.includes('Secreta1'), 'la contraseña se guarda cifrada');
    const list = (await admin.call('GET', '/admin/companies')).body;
    const co = list.find((c) => c.id === ids.company);
    assert.equal(co.smtp_host, '127.0.0.1'); assert.ok(!JSON.stringify(list).includes('pass'), 'la lista no lleva la contraseña');
    assert.equal((await admin.call('POST', `/apps/recados/records/${r.id}/action/mailco`, {})).status, 200);
    await wait();
    const m = own.pop();
    assert.ok(m, 'sale por el servidor de la empresa'); assert.equal(general.length, 0);
    assert.equal(m.from.value[0].address, 'envios@empresa.test'); assert.equal(m.from.value[0].name, co.name, 'remitente: el nombre de la empresa');
    assert.equal(own.auth, 'envios@empresa.test:Secreta1');
    // cambiar otros datos sin reescribir la contraseña la mantiene
    await admin.call('PUT', `/admin/companies/${ids.company}/mail`, { host: '127.0.0.1', port: String(so.server.address().port), user: 'envios@empresa.test', pass: '••••••••', from: 'Mi empresa <envios@empresa.test>' });
    const t = await admin.call('POST', `/admin/companies/${ids.company}/mail/test`, { to: 'yo@test.com' });
    assert.equal(t.status, 200, JSON.stringify(t.body)); assert.equal(t.body.own, true);
    await wait();
    const tm = own.pop(); assert.equal(tm.from.value[0].name, 'Mi empresa'); assert.equal(own.auth, 'envios@empresa.test:Secreta1');
    // otra empresa sin correo propio sigue con el de Ajustes
    const co2 = (await admin.call('POST', '/admin/companies', { name: 'Otra con correo general' })).body;
    const t2 = await admin.call('POST', `/admin/companies/${co2.id}/mail/test`, { to: 'yo@test.com' });
    assert.equal(t2.body.own, false); await wait(); assert.equal(general.pop().to.text, 'yo@test.com');
    // sin correo en Ajustes, la empresa sin correo propio no puede enviar; la que lo tiene, sí
    await admin.call('PUT', '/admin/settings', { smtp_host: '' });
    assert.equal((await admin.call('POST', `/admin/companies/${co2.id}/mail/test`, {})).status, 400);
    assert.equal((await admin.call('POST', `/apps/recados/records/${r.id}/action/mailco`, {})).status, 200);
    // quitarlo: vuelve al de Ajustes
    assert.equal((await admin.call('PUT', `/admin/companies/${ids.company}/mail`, { host: '' })).status, 200);
    assert.equal((await db.get('SELECT smtp FROM companies WHERE id = ?', ids.company)).smtp, null);
    await admin.call('DELETE', `/admin/companies/${co2.id}`);
  } finally {
    await admin.call('PUT', `/admin/companies/${ids.company}/mail`, { host: '' });
    await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items });
    await admin.call('PUT', '/admin/settings', { smtp_host: '' });
    await new Promise((ok) => sg.close(ok)); await new Promise((ok) => so.close(ok));
  }
});

test('correo: en el encabezado y la firma, el centro de coste de quien lo envía', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const rec = apps.find((a) => a.key === 'recados');
  const items = rec.fields.map((f) => f.key);
  const centers = (await admin.call('GET', '/admin/centers')).body;
  const c1 = centers.find((c) => c.id === ids.c1); const c2 = centers.find((c) => c.id === ids.c2);
  // datos del centro 2: dirección y teléfono (campo propio de los centros)
  await admin.call('POST', '/admin/entity-fields/centers', { label: 'Teléfono del centro', key: 'tel_centro', type: 'phone' });
  await admin.call('PUT', `/admin/centers/${ids.c2}`, { address: 'C/ Alta 5, Santander', extra: { tel_centro: '942 11 22 33' } });
  await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items: [...items, { button: { id: 'mailctr', label: 'Enviar', action: 'email', to_fixed: 'c@test.com', fields: ['titulo'] } }] });
  // av2: editor del centro 2 → su centro
  const editor = (await admin.call('GET', '/admin/roles')).body.roles.find((r) => r.name === 'Editor');
  const r2 = (await admin.call('POST', '/apps/recados/records', { center_id: ids.c2, data: { titulo: 'Desde el centro 2' } })).body;
  const av2 = client(); await av2.login('av2@test.com', 'av2pass123');
  const p2 = (await av2.call('POST', `/apps/recados/records/${r2.id}/action/mailctr/preview`, {})).body;
  assert.ok(p2.html, JSON.stringify(p2).slice(0, 200));
  assert.ok(p2.html.includes(c2.name)); assert.match(p2.html, /C\/ Alta 5, Santander/); assert.match(p2.html, /942 112 233/);
  assert.match(p2.text, new RegExp(c2.name)); // firma
  // super admin sin centro asignado → el centro del trabajo
  const r1 = (await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Desde el centro 1' } })).body;
  const p1 = (await admin.call('POST', `/apps/recados/records/${r1.id}/action/mailctr/preview`, {})).body;
  assert.ok(p1.html.includes(c1.name)); assert.ok(!p1.html.includes('C/ Alta 5'));
  void editor;
  await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items });
});

test('correo: el Nº una sola vez, firma sin nombre (salvo que se pida) e importes con formato', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const rec = apps.find((a) => a.key === 'recados');
  const items = rec.fields.map((f) => f.key);
  await admin.call('POST', `/admin/apps/${rec.id}/fields`, { label: 'Valoración €', key: 'valoracion', type: 'decimal' });
  const btn = (extra = {}) => admin.call('PUT', `/admin/apps/${rec.id}/design`, { items: [...items, { button: { id: 'mailn', label: 'Enviar', action: 'email', to_fixed: 'c@test.com', fields: ['titulo', 'valoracion'], ...extra } }] });
  await btn();
  const r = (await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Recogida de enseres', valoracion: '100' } })).body;
  const pv = (await admin.call('POST', `/apps/recados/records/${r.id}/action/mailn/preview`, {})).body;
  const visible = pv.html.replace(/<[^>]+>/g, ' ');
  assert.equal(visible.split(`Nº ${r.number}`).length - 1, 1, 'el Nº sale una vez (en el título)');
  assert.match(pv.html, /100,00 €/);
  assert.ok(!pv.html.includes('Super Administrador'), 'sin el nombre de quien lo envía');
  await btn({ sign_name: true });
  assert.ok((await admin.call('POST', `/apps/recados/records/${r.id}/action/mailn/preview`, {})).body.html.includes('Super Administrador'));
  await admin.call('PUT', `/admin/apps/${rec.id}/design`, { items });
});

test('cambios en bloque: un dato común en varios registros, sin únicos ni el título, con permisos e historial', async () => {
  const mk = (t, c = ids.c1) => admin.call('POST', '/apps/recados/records', { center_id: c, data: { titulo: t, estado: 'Pendiente' } });
  const a = (await mk('Bloque A')).body, b = (await mk('Bloque B')).body, c = (await mk('Bloque C', ids.c2)).body;
  const set = (cl, field, value, list = [a.id, b.id, c.id]) => cl.call('POST', '/apps/recados/bulk', { action: 'set', ids: list, field, value });
  // el título y los únicos no se cambian en bloque
  assert.equal((await set(admin, 'titulo', 'X')).status, 400);
  const v1 = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '1111 BBB', estado: 'Activo' } })).body;
  assert.equal((await admin.call('POST', '/apps/vehiculos/bulk', { action: 'set', ids: [v1.id], field: 'matricula', value: '2222 CCC' })).status, 400);
  // valor no válido para una lista
  const bad = (await set(admin, 'estado', 'Inventado')).body;
  assert.equal(bad.ok, 0); assert.equal(bad.errors.length, 3);
  const r = (await set(admin, 'estado', 'En curso')).body;
  assert.equal(r.ok, 3);
  for (const x of [a, b, c]) assert.equal((await admin.call('GET', `/apps/recados/records/${x.id}`)).body.data.estado, 'En curso');
  assert.equal((await set(admin, 'estado', 'En curso')).body.same, 3, 'ya lo tenían');
  const hist = (await admin.call('GET', `/apps/recados/records/${a.id}/history`)).body;
  assert.ok(hist.some((x) => x.summary === 'Cambio en bloque: Estado'));
  // un usuario solo cambia los de sus centros
  const lk = client(); await lk.login('lk@test.com', 'lkpass1234'); // centro 1
  const r2 = (await set(lk, 'estado', 'Hecho')).body;
  assert.equal(r2.ok, 2); assert.equal(r2.errors.length, 1);
  // vaciar
  assert.equal((await set(admin, 'estado', '', [a.id])).body.ok, 1);
  assert.equal((await admin.call('GET', `/apps/recados/records/${a.id}`)).body.data.estado, '');
});

test('pasar un registro a otra empresa: con sus apartados, Nº nuevo, centro, únicos y permisos', async () => {
  const comps = (await admin.call('GET', '/admin/companies')).body;
  let other = comps.find((c) => c.name === 'Otra Empresa');
  if (!other) other = { id: (await admin.call('POST', '/admin/companies', { name: 'Otra Empresa' })).body.id };
  const ctr = (await admin.call('POST', '/admin/centers', { company_id: other.id, code: 'OT1', name: 'Centro Otra', kind: 'ambos' })).body;
  const v = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '3434 MVC', estado: 'Activo' } })).body;
  const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4').toString('base64');
  await admin.call('POST', '/apps/vehiculos_documentos/records', { parent_id: v.id, data: { tipo: 'Otro', descripcion: 'Ficha', archivos: [{ data: pdf, name: 'f.pdf' }] } });
  const tg = (await admin.call('GET', '/apps/vehiculos/move-targets', undefined, { company: ids.company })).body;
  assert.ok(tg.some((c) => c.id === other.id && c.centers.some((x) => x.id === ctr.id)));
  // sin centro válido no
  assert.equal((await admin.call('POST', `/apps/vehiculos/records/${v.id}/move-company`, { company_id: other.id, center_id: ids.c1 }, { company: ids.company })).status, 400);
  // un usuario sin acceso a la otra empresa no puede
  const lk = client(); await lk.login('av1@test.com', 'av1pass123');
  assert.deepEqual((await lk.call('GET', '/apps/vehiculos/move-targets')).body, []);
  assert.equal((await lk.call('POST', `/apps/vehiculos/records/${v.id}/move-company`, { company_id: other.id, center_id: ctr.id })).status, 403);
  const r = await admin.call('POST', `/apps/vehiculos/records/${v.id}/move-company`, { company_id: other.id, center_id: ctr.id }, { company: ids.company });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.children, 1);
  // ya no está en la empresa de origen; sí en la de destino, con su Nº y su centro, y sus documentos
  assert.ok(!(await admin.call('GET', '/apps/vehiculos/records?size=500', undefined, { company: ids.company })).body.rows.some((x) => x.id === v.id));
  assert.equal((await admin.call('GET', `/apps/vehiculos/records/${v.id}`, undefined, { company: ids.company })).body.company_id, other.id, 'abierto desde la de origen, ya es de la otra');
  const moved = (await admin.call('GET', `/apps/vehiculos/records/${v.id}`, undefined, { company: other.id })).body;
  assert.equal(moved.number, r.body.number); assert.equal(moved.center_id, ctr.id);
  const docs = (await admin.call('GET', `/apps/vehiculos_documentos/records?parent=${v.id}`, undefined, { company: other.id })).body;
  assert.equal(docs.total, 1);
  const hist = (await admin.call('GET', `/apps/vehiculos/records/${v.id}/history`, undefined, { company: other.id })).body;
  assert.ok(hist.some((x) => /Recibido de la empresa/.test(x.summary))); assert.ok(hist.some((x) => /Pasado a la empresa Otra Empresa/.test(x.summary)));
  // únicos: la matrícula es única en todas las empresas: ya no se puede dar de alta otra vez en la de origen
  const d1 = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '3434 MVC', estado: 'Activo' } }, { company: ids.company });
  assert.equal(d1.status, 409); assert.match(d1.body.error, /Matrícula: «3434 MVC» ya existe \(Nº \d+, empresa Otra Empresa\)/);
  // y si es un campo único solo en su empresa, al pasar se comprueba en la de destino
  const vf = (await admin.call('GET', '/admin/apps')).body.find((x) => x.key === 'vehiculos').fields.find((x) => x.key === 'matricula');
  await db.run("UPDATE fields SET options = JSON_REMOVE(options, '$.unique_all') WHERE id = ?", vf.id);
  try {
    const dup = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '3434 MVC', estado: 'Activo' } }, { company: ids.company })).body;
    const d2 = await admin.call('POST', `/apps/vehiculos/records/${dup.id}/move-company`, { company_id: other.id, center_id: ctr.id }, { company: ids.company });
    assert.equal(d2.status, 409); assert.match(d2.body.error, /Matrícula: «3434 MVC» ya existe \(Nº/);
    await admin.call('DELETE', `/apps/vehiculos/records/${dup.id}`, undefined, { company: ids.company });
  } finally { await db.run("UPDATE fields SET options = JSON_SET(options, '$.unique_all', true) WHERE id = ?", vf.id); }
});

test('clientes: el solicitante es el cliente; solo se guarda si no existe (DNI, teléfono o nombre) y el DNI no se repite', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const cli = apps.find((a) => a.key === 'clientes'); const rec = apps.find((a) => a.key === 'recados');
  assert.ok(cli, 'existe Clientes');
  const cfg = JSON.parse(rec.client_sync);
  assert.equal(cfg.app, 'clientes'); assert.equal(cfg.link, null, 'sin enlaces (relaciones quitadas)'); assert.equal(cfg.map.nombre, 'solicitante'); assert.equal(cfg.map.telefono, 'telefono');
  assert.ok(!rec.fields.some((f) => f.key === 'cliente_ficha'));
  assert.equal(rec.fields.find((f) => f.key === 'solicitante').label, 'Cliente', 'el solicitante es el cliente');
  assert.ok(cli.fields.find((f) => f.key === 'dni').unique_value, 'DNI único');
  const mk = (data, extra = {}) => admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Parte', ...data }, ...extra });
  const match = (data) => admin.call('POST', '/apps/recados/client-match', { data, center_id: ids.c1 });
  const count = async () => (await admin.call('GET', '/apps/clientes/records?size=200')).body.total;
  // antes de guardar: no existe → se pregunta
  assert.deepEqual((await match({ solicitante: 'Pedro Martínez', telefono: '942342525' })).body, { applies: true, exists: false, name: 'Pedro Martínez' });
  assert.equal((await match({ titulo: 'Sin cliente' })).body.applies, false);
  // si dice que no, no se guarda
  const n0 = await count();
  const p0 = (await mk({ solicitante: 'Pedro Martínez', telefono: '942 34 25 25' })).body;
  assert.equal(p0.client, null); assert.equal(await count(), n0);
  // si dice que sí, se guarda como cliente con sus datos
  const p1 = (await mk({ solicitante: 'Pedro Martínez', telefono: '942 34 25 25', direccion: 'Barrio Adarzo 26' }, { save_client: true })).body;
  assert.equal(p1.client.status, 'created'); assert.equal(await count(), n0 + 1);
  const c1 = (await admin.call('GET', `/apps/clientes/records/${p1.client.id}`)).body;
  assert.equal(c1.data.nombre, 'Pedro Martínez'); assert.equal(c1.data.telefono, '942342525'); assert.equal(c1.data.direccion, 'Barrio Adarzo 26');
  // ya existe (mismo teléfono): no se pregunta y, aunque se pida, no se duplica ni se cambia
  const m2 = (await match({ solicitante: 'P. Martinez', telefono: '942342525' })).body;
  assert.equal(m2.exists, true); assert.equal(m2.by, 'teléfono'); assert.equal(m2.name, 'Pedro Martínez');
  const p2 = (await mk({ solicitante: 'P. Martinez', telefono: '942342525', direccion: 'Otra calle' }, { save_client: true })).body;
  assert.equal(p2.client.status, 'exists'); assert.equal(p2.client.id, p1.client.id); assert.equal(await count(), n0 + 1);
  assert.equal((await admin.call('GET', `/apps/clientes/records/${p1.client.id}`)).body.data.direccion, 'Barrio Adarzo 26');
  // por nombre (sin tildes ni mayúsculas)
  const p3 = (await mk({ solicitante: 'Lucía Gómez' }, { save_client: true })).body;
  const p4 = (await mk({ solicitante: 'lucia gomez' }, { save_client: true })).body;
  assert.equal(p4.client.status, 'exists'); assert.equal(p4.client.id, p3.client.id);
  // por DNI
  if (cfg.map.dni) {
    const d1 = (await mk({ solicitante: 'Ana Ruiz', [cfg.map.dni]: '12345678Z' }, { save_client: true })).body;
    assert.equal(d1.client.status, 'created');
    const m3 = (await match({ solicitante: 'Ana R.', [cfg.map.dni]: '12345678z' })).body;
    assert.equal(m3.by, 'DNI'); assert.equal(m3.id, d1.client.id);
    const d2 = (await mk({ solicitante: 'Otra persona', telefono: '600111222', [cfg.map.dni]: '12345678Z' }, { save_client: true })).body;
    assert.equal(d2.client.status, 'exists'); assert.equal(d2.client.by, 'DNI');
  }
  // alta directa en Clientes con un DNI que ya existe: no se deja
  const ok = await admin.call('POST', '/apps/clientes/records', { center_id: ids.c1, data: { nombre: 'Juan Pérez', dni: '87654321X' } });
  assert.equal(ok.status, 201);
  const dup = await admin.call('POST', '/apps/clientes/records', { center_id: ids.c1, data: { nombre: 'Otro Juan', dni: '87654321x' } });
  assert.equal(dup.status, 409); assert.match(dup.body.error, /87654321X» ya existe en «Juan Pérez».*No se puede repetir/);
  const other = (await admin.call('POST', '/apps/clientes/records', { center_id: ids.c1, data: { nombre: 'Marta' } })).body;
  assert.equal((await admin.call('PUT', `/apps/clientes/records/${other.id}`, { data: { nombre: 'Marta', dni: '87654321X' } })).status, 409);
  // autocompletar: buscar por teléfono o nombre
  assert.ok((await admin.call('GET', '/apps/clientes/records?q=942342&size=8')).body.rows.some((x) => x.id === p1.client.id));
  // sin pestaña de relacionados
  assert.equal((await admin.call('GET', `/apps/clientes/records/${p1.client.id}/related`)).status, 404);
  const h = (await admin.call('GET', `/apps/clientes/records/${p1.client.id}/history`)).body;
  assert.ok(h.some((x) => /Alta desde Recados/.test(x.summary)));
  assert.equal((await admin.call('PUT', `/admin/apps/${rec.id}`, { client_sync: { app: 'noexiste', map: {} } })).status, 400);
  // usuario con permisos solo en Recados (sin la app Clientes): también se le pregunta y se guarda el cliente
  const role = (await admin.call('POST', '/admin/roles', { name: 'Creador de recados', permissions: [{ app_id: rec.id, can_view: 1, can_create: 1, can_edit: 1, can_delete: 1 }] })).body;
  await admin.call('POST', '/admin/users', { name: 'Creador', email: 'creador@test.com', password: 'creador1234', must_change_password: false, assignments: [{ company_id: ids.company, center_id: ids.c1, role_id: role.id }] });
  const cr = client(); await cr.login('creador@test.com', 'creador1234');
  const meta = (await cr.call('GET', '/apps/recados')).body;
  assert.ok(meta.app && meta.app.client_sync, 'el formulario sabe que Recados guarda clientes: ' + JSON.stringify(Object.keys(meta.app || {})));
  const cm = await cr.call('POST', '/apps/recados/client-match', { data: { solicitante: 'Rosa Nueva', telefono: '600999888' }, center_id: ids.c1 });
  assert.equal(cm.status, 200, JSON.stringify(cm.body)); assert.deepEqual(cm.body, { applies: true, exists: false, name: 'Rosa Nueva' });
  const pr = await cr.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Parte', solicitante: 'Rosa Nueva', telefono: '600999888' }, save_client: true });
  assert.equal(pr.status, 201, JSON.stringify(pr.body)); assert.equal(pr.body.client.status, 'created');
  // sugerencias al escribir, sin acceso a la app Clientes (solo los datos de contacto)
  assert.equal((await cr.call('GET', '/apps/clientes/records?q=Rosa')).status, 403, 'no ve la app Clientes');
  const sg = await cr.call('GET', '/apps/recados/client-search?q=rosa nu');
  assert.equal(sg.status, 200); assert.equal(sg.body.rows[0].data.nombre, 'Rosa Nueva'); assert.equal(sg.body.rows[0].data.telefono, '600999888');
  assert.equal((await cr.call('GET', '/apps/recados/client-search?q=600 999')).body.rows[0].id, pr.body.client.id, 'por teléfono');
  assert.deepEqual((await cr.call('GET', '/apps/recados/client-search?q=ro')).body.rows, [], 'mínimo 3 letras');
  // ya existe: se le dice (no se pregunta)
  const ex = (await cr.call('POST', '/apps/recados/client-match', { data: { solicitante: 'Rosa N.', telefono: '600 999 888' }, center_id: ids.c1 })).body;
  assert.equal(ex.exists, true); assert.equal(ex.by, 'teléfono');
  assert.deepEqual(ex.changes.map((c) => [c.field, c.from, c.to]), [['nombre', 'Rosa Nueva', 'Rosa N.']], 'el nombre es distinto: se pregunta si se cambia');
  // modificar el trabajo: el cliente es el de los datos de antes; cambian teléfono y nombre → se pregunta
  const upd = { titulo: 'Parte', solicitante: 'Rosa Nueva García', telefono: '611 222 333' };
  const em = (await cr.call('POST', '/apps/recados/client-match', { data: upd, record_id: pr.body.id, center_id: ids.c1 })).body;
  assert.equal(em.id, pr.body.client.id); assert.deepEqual(em.changes.map((c) => c.field).sort(), ['nombre', 'telefono']);
  // si dice que no, la ficha no cambia
  const pn = await cr.call('PUT', `/apps/recados/records/${pr.body.id}`, { data: upd });
  assert.equal(pn.status, 200); assert.equal(pn.body.client, null);
  assert.equal((await admin.call('GET', `/apps/clientes/records/${pr.body.client.id}`)).body.data.telefono, '600999888');
  // si dice que sí, se cambian en la ficha (aunque no tenga acceso a Clientes)
  const py = await cr.call('PUT', `/apps/recados/records/${pr.body.id}`, { data: upd, update_client: em.id });
  assert.equal(py.body.client.status, 'updated'); assert.deepEqual(py.body.client.fields.sort(), ['Nombre', 'Teléfono']);
  const cc = (await admin.call('GET', `/apps/clientes/records/${pr.body.client.id}`)).body.data;
  assert.equal(cc.nombre, 'Rosa Nueva García'); assert.equal(cc.telefono, '611222333');
  assert.ok((await admin.call('GET', `/apps/clientes/records/${pr.body.client.id}/history`)).body.some((x) => /Datos cambiados desde Recados/.test(x.summary)));
  // cliente elegido en las sugerencias + teléfono de otro cliente: no se propone (iría a dos fichas) y no se cambia
  const cf = (await cr.call('POST', '/apps/recados/client-match', { data: { solicitante: 'Rosa Nueva García', telefono: '942342525' }, client_id: em.id, center_id: ids.c1 })).body;
  assert.equal(cf.id, em.id); assert.deepEqual(cf.changes, []); assert.equal(cf.conflicts[0].field, 'telefono'); assert.equal(cf.conflicts[0].name, 'Pedro Martínez');
  const pc = await cr.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Parte', solicitante: 'Rosa Nueva García', telefono: '942342525' }, update_client: em.id });
  assert.equal(pc.body.client.status, 'same'); assert.equal((await admin.call('GET', `/apps/clientes/records/${em.id}`)).body.data.telefono, '611222333');
  // un dato vacío no borra el de la ficha; el otro teléfono de la ficha cuenta como el mismo
  await admin.call('PUT', `/apps/clientes/records/${em.id}`, { data: { ...cc, telefono2: '699000111' } });
  assert.deepEqual((await cr.call('POST', '/apps/recados/client-match', { data: { solicitante: 'Rosa Nueva García', telefono: '699000111' }, client_id: em.id })).body.changes, []);
  assert.deepEqual((await cr.call('POST', '/apps/recados/client-match', { data: { solicitante: 'Rosa Nueva García', telefono: '' }, client_id: em.id })).body.changes, []);
});

test('calendario: datos que se ven en cada trabajo, por aplicación', async () => {
  const rec = (await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'recados');
  const f = rec.fields.find((x) => x.key === 'telefono') || rec.fields[1];
  assert.equal((await admin.call('PUT', `/admin/apps/${rec.id}`, { calendar_fields: ['_center', f.key] })).status, 200);
  assert.deepEqual(JSON.parse((await admin.call('GET', '/apps/recados')).body.app.calendar_fields), ['_center', f.key]);
  assert.equal((await admin.call('PUT', `/admin/apps/${rec.id}`, { calendar_fields: ['noexiste'] })).status, 400);
  const st = (await admin.call('GET', `/admin/apps/${rec.id}/structure`)).body;
  assert.deepEqual(st.app.calendar_fields, ['_center', f.key], 'se exporta con la estructura');
  assert.equal((await admin.call('PUT', `/admin/apps/${rec.id}`, { calendar_fields: [] })).status, 200);
  assert.equal((await admin.call('GET', '/apps/recados')).body.app.calendar_fields, null, 'vacío = columnas de la lista');
});

test('seguridad: bloqueo por intentos fallidos; el admin de centro desbloquea a los suyos y el super admin a todos', async () => {
  await db.run('DELETE FROM security_blocks');
  const role = (await admin.call('POST', '/admin/roles', { name: 'Admin de centro', is_center_admin: true, permissions: [] })).body;
  const plain = (await admin.call('POST', '/admin/roles', { name: 'Sin admin', permissions: [] })).body;
  const mkU = (email, center, roleId) => admin.call('POST', '/admin/users', { name: email.split('@')[0], email, password: 'clave-buena-1', must_change_password: false, assignments: [{ company_id: ids.company, center_id: center, role_id: roleId }] });
  await mkU('jefe1@test.com', ids.c1, role.id); await mkU('emp1@test.com', ids.c1, plain.id); await mkU('emp2@test.com', ids.c2, plain.id);
  const bad = (email) => client().login(email, 'mal');
  for (let i = 0; i < 8; i++) assert.equal((await bad('emp1@test.com')).status, 401);
  const blk = await client().login('emp1@test.com', 'clave-buena-1');
  assert.equal(blk.status, 429, 'bloqueado aunque la contraseña sea buena'); assert.match(blk.body.error, /Usuario bloqueado/);
  for (let i = 0; i < 8; i++) await bad('emp2@test.com');
  // el admin de centro ve solo a los de su centro
  const jefe = client(); assert.equal((await jefe.login('jefe1@test.com', 'clave-buena-1')).status, 200);
  assert.equal((await jefe.call('GET', '/me')).body.center_admin, true);
  const lj = (await jefe.call('GET', '/security/blocks')).body.rows;
  assert.deepEqual(lj.filter((r) => r.blocked).map((r) => r.user_email), ['emp1@test.com']);
  assert.ok(!lj.some((r) => r.kind === 'ip'), 'no ve las IP');
  const la = (await admin.call('GET', '/security/blocks')).body.rows;
  const b2 = la.find((r) => r.user_email === 'emp2@test.com' && r.blocked);
  assert.ok(b2);
  assert.equal((await jefe.call('POST', `/security/blocks/${b2.id}/unblock`)).status, 403, 'no es de su centro');
  assert.equal((await jefe.call('POST', `/security/blocks/${lj[0].id}/unblock`)).status, 200);
  assert.equal((await client().login('emp1@test.com', 'clave-buena-1')).status, 200, 'desbloqueado');
  assert.equal((await admin.call('POST', `/security/blocks/${b2.id}/unblock`)).status, 200);
  assert.equal((await client().login('emp2@test.com', 'clave-buena-1')).status, 200);
  const emp = client(); await emp.login('emp1@test.com', 'clave-buena-1');
  assert.equal((await emp.call('GET', '/security/blocks')).status, 403, 'un usuario normal no entra');
  // la IP: 20 fallos (cualquier usuario) la bloquean; el super admin la desbloquea
  await db.run('DELETE FROM security_blocks');
  for (let i = 0; i < 20; i++) await bad(`nadie${i}@test.com`);
  const ipb = await client().login('emp1@test.com', 'clave-buena-1');
  assert.equal(ipb.status, 429); assert.match(ipb.body.error, /esta conexión/);
  const ipRow = (await admin.call('GET', '/security/blocks')).body.rows.find((r) => r.kind === 'ip' && r.blocked);
  assert.ok(ipRow, 'el super admin ve las IP bloqueadas');
  assert.equal((await admin.call('POST', `/security/blocks/${ipRow.id}/unblock`)).status, 200);
  assert.equal((await client().login('emp1@test.com', 'clave-buena-1')).status, 200);
  assert.ok((await admin.call('GET', '/admin/audit?q=desbloquead')).status === 200);
  await db.run('DELETE FROM security_blocks');
});

test('código QR: se genera solo, con código si está protegido, y el cliente ve su encargo al escanearlo', async () => {
  const rec = (await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'recados');
  const fr = await admin.call('POST', `/admin/apps/${rec.id}/fields`, { label: 'QR cliente', type: 'qr', protect: true, public_fields: ['titulo', 'estado'] });
  assert.equal(fr.status, 201, JSON.stringify(fr.body));
  const fk = (await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'recados').fields.find((f) => f.type === 'qr').key;
  const r = (await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Reparar portátil', estado: 'Pendiente', [fk]: { token: 'inventado-por-el-cliente-123' } } })).body;
  const v = r.data[fk];
  assert.match(v.token, /^[A-Za-z0-9_-]{22}$/); assert.notEqual(v.token, 'inventado-por-el-cliente-123', 'lo genera el servidor'); assert.match(v.pin, /^\d{6}$/);
  const q = (await admin.call('GET', `/apps/recados/records/${r.id}/qr/${fk}`)).body;
  assert.ok(q.url.endsWith(`/qr/${v.token}`)); assert.equal(q.pin, v.pin);
  const img = await admin.call('GET', `/apps/recados/records/${r.id}/qr/${fk}?img=1`);
  assert.equal(img.body.slice(1, 4).toString(), 'PNG');
  // al guardar otra vez, se conserva
  const u = (await admin.call('PUT', `/apps/recados/records/${r.id}`, { data: { titulo: 'Reparar portátil HP', [fk]: '' } })).body;
  assert.deepEqual(u.data[fk], v);
  // público: pide el código; con el malo no; con el bueno, solo los datos elegidos
  const pub = (path, body) => fetch(`${base}/api/public/qr/${path}`, body ? { method: 'POST', headers: { 'X-Requested-With': 'erp', 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}).then(async (x) => ({ status: x.status, body: await x.json() }));
  const g = await pub(v.token);
  assert.equal(g.status, 200); assert.equal(g.body.protected, true); assert.equal(g.body.fields, undefined, 'sin código no se ve nada');
  assert.equal((await pub(v.token, { pin: '000000' === v.pin ? '111111' : '000000' })).status, 401);
  const ok = await pub(v.token, { pin: v.pin });
  assert.equal(ok.status, 200); assert.equal(ok.body.number, r.number); assert.equal(ok.body.title, 'Reparar portátil HP'); assert.equal(ok.body.status, 'Pendiente');
  assert.deepEqual(ok.body.fields, [], 'el estado va aparte (no repetido)');
  assert.equal((await pub('no-existe-este-codigo-xx')).status, 404);
  const page = await fetch(`${base}/qr/${v.token}`); assert.equal(page.status, 200); assert.match(await page.text(), /Estado de su encargo/);
  // nuevo código: el anterior deja de valer
  const n = (await admin.call('PUT', `/apps/recados/records/${r.id}`, { data: { [fk]: { regenerate: true } } })).body;
  assert.notEqual(n.data[fk].token, v.token);
  assert.equal((await pub(v.token)).status, 404);
  assert.equal((await pub(n.data[fk].token, { pin: n.data[fk].pin })).status, 200);
  // a la papelera: deja de verse
  await admin.call('DELETE', `/apps/recados/records/${r.id}`);
  assert.equal((await pub(n.data[fk].token)).status, 404);
  await db.run('DELETE FROM security_blocks');
  await admin.call('PUT', `/admin/fields/${fr.body.id}`, { active: false });
});

test('código QR del vehículo: ver la próxima revisión, enviar los km y que los confirme quien edita (aviso de campana)', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const veh = apps.find((a) => a.key === 'vehiculos');
  const qf = veh.fields.find((f) => f.type === 'qr');
  assert.ok(qf, 'Vehículos trae el campo «Código QR (pegatina)»'); assert.deepEqual(qf.options.inputs, ['km']);
  const v = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '4321QRZ', km: '12.500' } })).body;
  await admin.call('POST', '/apps/vehiculos_revisiones/records', { parent_id: v.id, data: { fecha: '2026-01-10', km: '12.000', descripcion: 'Aceite', fecha_proxima: '2099-01-10', km_proxima: '30.000', piezas_proxima: ['Filtro de aire'] } });
  const q = (await admin.call('GET', `/apps/vehiculos/records/${v.id}/qr/${qf.key}?plan=1`)).body;
  assert.deepEqual(q.inputs, ['Kilómetros']); assert.equal(q.plan.next_km, 30000);
  const token = q.url.split('/').pop();
  const pub = (sub, body) => fetch(`${base}/api/public/qr/${token}${sub}`, body ? { method: 'POST', headers: { 'X-Requested-With': 'erp', 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}).then(async (x) => ({ status: x.status, body: await x.json() }));
  const g = (await pub('')).body;
  assert.equal(g.title, '4321QRZ'); assert.deepEqual(g.inputs.map((x) => [x.key, x.km]), [['km', true]]);
  assert.equal(g.plan.next_km, 30000); assert.equal(g.plan.next_date, '2099-01-10'); assert.equal(g.plan.km, 12500); assert.deepEqual(g.plan.todo, ['Filtro de aire']);
  // envíos: mal escritos no; bien, quedan pendientes (el vehículo no cambia) y llega el aviso a quien edita en su centro
  assert.equal((await pub('/report', { values: { km: 'mucho' } })).status, 400);
  assert.equal((await pub('/report', { values: {} })).status, 400);
  assert.equal((await pub('/report', { values: { km: '15.300' }, name: 'Juan', note: 'Hace ruido' })).status, 201);
  assert.equal((await pub('/report', { values: { km: '15.300' } })).body.duplicate, true, 'el mismo dato pendiente no se repite');
  assert.equal((await admin.call('GET', `/apps/vehiculos/records/${v.id}`)).body.data.km, 12500);
  const ana = client(); await ana.login('ana@test.com', 'anapass123');
  const n = (await ana.call('GET', '/notifications?kind=qr')).body.items.find((x) => x.record_id === v.id);
  assert.ok(n, 'aviso de campana'); assert.match(n.title, /Dato por confirmar: 4321QRZ/); assert.match(n.body, /Kilómetros: 15\.300 .*Juan.*Hace ruido/); assert.equal(n.qr_pending, 1);
  // quien edita lo revisa: lo acepta corrigiéndolo → se guarda en el vehículo (con auditoría)
  const list = (await ana.call('GET', `/apps/vehiculos/records/${v.id}/qr-inputs`)).body;
  assert.equal(list.can_edit, true); assert.equal(list.items[0].items[0].current, 12500); assert.equal(list.items[0].items[0].value, 15300);
  const acc = await ana.call('POST', `/apps/vehiculos/records/${v.id}/qr-inputs/${list.items[0].id}/accept`, { values: { km: '15.350' } });
  assert.equal(acc.status, 200); assert.equal(acc.body.pending, 0);
  assert.equal((await admin.call('GET', `/apps/vehiculos/records/${v.id}`)).body.data.km, 15350);
  assert.equal((await ana.call('POST', `/apps/vehiculos/records/${v.id}/qr-inputs/${list.items[0].id}/reject`, {})).status, 404, 'ya no está pendiente');
  const n2 = (await ana.call('GET', '/notifications?kind=qr')).body.items.find((x) => x.record_id === v.id);
  assert.ok(n2.read_at, 'sin pendientes, el aviso queda leído'); assert.equal(n2.qr_pending, 0);
  const au = (await admin.call('GET', `/apps/vehiculos/records/${v.id}/history`)).body;
  assert.ok(JSON.stringify(au).includes('Dato enviado desde el QR, confirmado por Ana'));
  // menos km de los que tenía: no se admite el envío
  const low = await pub('/report', { values: { km: '9.000' } });
  assert.equal(low.status, 400); assert.match(low.body.error, /menos kilómetros de los que ya tenía \(15\.350 km\)/);
  // si mientras está pendiente la ficha pasa a tener más km, no se puede aceptar (ni corrigiéndolo a menos): se rechaza
  assert.equal((await pub('/report', { values: { km: '16.000' } })).status, 201);
  assert.equal((await admin.call('PUT', `/apps/vehiculos/records/${v.id}`, { data: { km: '17.000' } })).status, 200);
  const l2 = (await ana.call('GET', `/apps/vehiculos/records/${v.id}/qr-inputs`)).body.items.find((x) => x.status === 'pending');
  assert.match(l2.items[0].warn, /menos que lo que hay ahora.*no se puede aceptar/);
  const acc2 = await ana.call('POST', `/apps/vehiculos/records/${v.id}/qr-inputs/${l2.id}/accept`, {});
  assert.equal(acc2.status, 400); assert.match(acc2.body.error, /menos kilómetros de los que ya tenía \(17\.000 km\)/);
  // solo quien puede editar ese vehículo
  const veh2 = (await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c2, data: { matricula: '4322QRZ' } })).body;
  assert.ok([403, 404].includes((await ana.call('GET', `/apps/vehiculos/records/${veh2.id}/qr-inputs`)).status));
  assert.equal((await ana.call('POST', `/apps/vehiculos/records/${v.id}/qr-inputs/${l2.id}/reject`, { note: 'Error al escribir' })).status, 200);
  assert.equal((await admin.call('GET', `/apps/vehiculos/records/${v.id}`)).body.data.km, 17000);
  // la página pública con el formulario y la plantilla de un campo QR sin datos que enviar no admite envíos
  assert.equal((await fetch(`${base}/qr/${token}`)).status, 200);
  await db.run('DELETE FROM qr_inputs'); await db.run('DELETE FROM security_blocks');
});

// (al final: sustituye los datos de la base de pruebas)
test('llevar a otro servidor: directo con código y por archivo con clave; estructura o todos los datos', async () => {
  const zlib = require('zlib');
  const wait = async (job) => {
    for (let i = 0; i < 200; i++) {
      const r = await fetch(`${base}/api/migration/jobs/${job}`); const j = await r.json();
      if (j.state !== 'running') return j;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    throw new Error('tarea sin terminar');
  };
  const pinOf = async () => (await admin.call('GET', `/apps/vehiculos/records/${ids.v1}/password/pin_tarjeta`)).body.value;
  const nRecords = async () => Number((await db.get('SELECT COUNT(*) n FROM records')).n);
  const before = await nRecords();
  assert.equal(await pinOf(), '9876');
  // --- directo: el origen prepara un código; sin él (o con otro) no se entrega nada
  assert.equal((await fetch(`${base}/api/migration/info`, { headers: { 'X-Migration-Code': 'AAAA' } })).status, 403);
  const { code } = (await admin.call('POST', '/admin/migration/code', { hours: 1 })).body;
  assert.match(code, /^[A-Z0-9]{4}(-[A-Z0-9]{4}){4}$/);
  assert.equal((await admin.call('GET', '/admin/migration')).body.code.active, true);
  assert.equal((await admin.call('POST', '/admin/migration/remote-info', { url: base, code: 'MAL0-MAL0-MAL0-MAL0-MAL0' })).status, 403);
  const info = (await admin.call('POST', '/admin/migration/remote-info', { url: base, code })).body;
  assert.equal(info.summary.registros, before); assert.equal(info.newer, false);
  // lo que viaja por la red: contraseñas recifradas con el código (no con la clave del origen)
  const raw = await fetch(`${base}/api/migration/pull?mode=full`, { headers: { 'X-Migration-Code': code } });
  const txt = zlib.gunzipSync(Buffer.from(await raw.arrayBuffer())).toString('utf8');
  assert.ok(txt.includes('mig:v1:') && !txt.includes('enc:v1:" '), 'secretos con la clave del traslado');
  assert.ok(!/"pin_tarjeta":"enc:v1:/.test(txt));
  // traer todo
  const p = await admin.call('POST', '/admin/migration/pull', { url: base, code, mode: 'full' });
  assert.equal(p.status, 202);
  const pj = await wait(p.body.job);
  assert.equal(pj.state, 'done', pj.error); assert.match(pj.result.safety, /antes-restaurar/);
  await admin.login('admin@erp.local', 'superadmin123');
  assert.equal(await nRecords(), before); assert.equal(await pinOf(), '9876', 'las contraseñas se recuperan');
  assert.equal((await admin.call('GET', '/admin/migration')).body.code.active, false, 'el código no se copia');
  // --- por archivo: paquete con clave; la clave es obligatoria (o sin contraseñas)
  assert.equal((await admin.call('POST', '/admin/migration/export', { mode: 'full', pass: 'corta' })).status, 400);
  const ex = await admin.call('POST', '/admin/migration/export', { mode: 'full', pass: 'clave-larga-1' });
  const ej = await wait(ex.body.job);
  assert.equal(ej.state, 'done', ej.error); assert.match(ej.result.name, /_todo\.json\.gz$/);
  const pkg = Buffer.from((await admin.call('GET', `/admin/migration/packages/${ej.result.name}`)).body);
  // subida por trozos
  const up = 'abcdef0123456789'; const half = Math.ceil(pkg.length / 2);
  for (const [i, part] of [pkg.subarray(0, half), pkg.subarray(half)].entries()) {
    assert.equal((await admin.call('POST', `/admin/uploads/${up}/chunk?index=${i}`, undefined, { raw: part })).status, 200);
  }
  const pi = (await admin.call('POST', '/admin/migration/upload-info', { upload: up })).body;
  assert.equal(pi.mode, 'full'); assert.equal(pi.has_pass, true); assert.equal(pi.summary.registros, before);
  const badJob = await wait((await admin.call('POST', '/admin/migration/import', { upload: up, mode: 'full', pass: 'otra-clave-1' })).body.job);
  assert.equal(badJob.state, 'error'); assert.equal(badJob.code, 'bad_pass');
  // solo la estructura: apps, campos, usuarios… pero sin registros
  for (const [i, part] of [pkg.subarray(0, half), pkg.subarray(half)].entries()) {
    await admin.call('POST', `/admin/uploads/${up}/chunk?index=${i}`, undefined, { raw: part });
  }
  const sj = await wait((await admin.call('POST', '/admin/migration/import', { upload: up, mode: 'structure', pass: 'clave-larga-1' })).body.job);
  assert.equal(sj.state, 'done', sj.error);
  await admin.login('admin@erp.local', 'superadmin123');
  assert.equal(await nRecords(), 0, 'sin registros');
  assert.ok((await admin.call('GET', '/admin/apps')).body.some((a) => a.key === 'vehiculos'), 'con las aplicaciones');
  const nv = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: 'NUEVO 1' } });
  assert.equal(nv.status, 201, JSON.stringify(nv.body));
});

test('almacén de archivos: fuera de la BD, sin duplicados, archivos antiguos, otro almacén, limpieza y montaje', async () => {
  const storage = require('../server/storage');
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const pngBuf = Buffer.from(png.split(',')[1], 'base64');
  const hash = storage.sha256(pngBuf);
  const onDisk = (root, h) => path.join(root, h.slice(0, 2), h.slice(2, 4), h);
  const defRoot = path.join(process.env.DATA_DIR, 'archivos');
  const veh = (await admin.call('GET', '/admin/apps')).body.find((x) => x.key === 'vehiculos');
  if (!veh.fields.some((x) => x.key === 'fotos')) await admin.call('POST', `/admin/apps/${veh.id}/fields`, { label: 'Fotos', type: 'image', multiple: true });
  await db.run("UPDATE fields SET active = 1 WHERE app_id = ? AND `key` = 'fotos'", veh.id); // (otra prueba lo deja desactivado)
  // --- la foto va al disco (no a la BD) y la misma foto dos veces se guarda una sola vez
  const r = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: 'ALM-1', fotos: [{ data: png, name: 'a.png' }, { data: png, name: 'b.png' }] } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const rows = await db.all('SELECT data, blob_hash FROM record_files WHERE record_id = ?', r.body.id);
  assert.equal(rows.length, 2, JSON.stringify(r.body.data));
  assert.ok(rows.every((x) => x.data === null && x.blob_hash === hash), 'solo la huella en la BD');
  assert.equal(Number((await db.get('SELECT COUNT(*) n FROM blobs WHERE hash = ?', hash)).n), 1);
  assert.ok(fs.existsSync(onDisk(defRoot, hash)), 'el archivo está en el disco');
  const f = await admin.call('GET', `/apps/vehiculos/records/${r.body.id}/files/${r.body.data.fotos[0].id}`);
  assert.equal(f.status, 200); assert.ok(Buffer.from(f.body).equals(pngBuf));
  // --- archivos de versiones anteriores (dentro de la BD) siguen viéndose y se sacan al almacén
  const old = Buffer.from('%PDF-1.4 documento antiguo ' + Date.now());
  const oldId = Number((await db.run("INSERT INTO record_files (record_id, field_key, name, mime, size, data, created_by) VALUES (?, 'fotos', 'viejo.pdf', 'application/pdf', ?, ?, 1)",
    r.body.id, old.length, old.toString('base64'))).lastInsertRowid);
  assert.ok(Buffer.from((await admin.call('GET', `/apps/vehiculos/records/${r.body.id}/files/${oldId}`)).body).equals(old), 'el antiguo se lee de la BD');
  let ov = (await admin.call('GET', '/admin/storage')).body;
  assert.equal(ov.in_db.files, 1);
  assert.equal(ov.saved_duplicates, 1, 'una foto repetida no ocupa dos veces');
  assert.equal((await admin.call('POST', '/admin/storage/offload')).status, 202);
  for (let i = 0; i < 50 && (await db.get('SELECT data FROM record_files WHERE id = ?', oldId)).data !== null; i++) await new Promise((ok) => setTimeout(ok, 100));
  const moved = await db.get('SELECT data, blob_hash FROM record_files WHERE id = ?', oldId);
  assert.equal(moved.data, null); assert.equal(moved.blob_hash, storage.sha256(old));
  assert.ok(Buffer.from((await admin.call('GET', `/apps/vehiculos/records/${r.body.id}/files/${oldId}`)).body).equals(old), 'y ahora del almacén');
  // --- PDF fijos de los correos, también fuera
  const appId = (await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'vehiculos').id;
  const pdf = Buffer.from('%PDF-1.4 condiciones');
  const af = await admin.call('POST', `/admin/apps/${appId}/files`, { name: 'condiciones.pdf', data: 'data:application/pdf;base64,' + pdf.toString('base64') });
  assert.equal(af.status, 201, JSON.stringify(af.body));
  assert.equal((await db.get('SELECT data, blob_hash FROM app_files WHERE id = ?', af.body.id)).blob_hash, storage.sha256(pdf));
  // --- otro almacén: validaciones, prueba, activar, pasar todo y quitar el que queda vacío
  assert.equal((await admin.call('POST', '/admin/storage', { name: 'Mal', type: 'local', config: { path: 'relativa' } })).status, 400);
  assert.equal((await admin.call('POST', '/admin/storage', { name: 'Mal', type: 'ftp', config: { host: 'a b;c' } })).status, 400);
  assert.equal((await admin.call('POST', '/admin/storage', { name: 'Mal', type: 'xx', config: {} })).status, 400);
  assert.equal((await admin.call('POST', '/admin/storage/test', { type: 'smb', config: { host: 'nas', share: 'x' } })).status, 400, 'SMB se prueba al guardarlo');
  const root2 = path.join(process.env.DATA_DIR, 'nas-simulado');
  assert.equal((await admin.call('POST', '/admin/storage/test', { type: 'local', config: { path: root2 } })).body.ok, true);
  const s2 = await admin.call('POST', '/admin/storage', { name: 'Segundo', type: 'local', config: { path: root2 } });
  assert.equal(s2.status, 201, JSON.stringify(s2.body));
  const sftp = await admin.call('POST', '/admin/storage', { name: 'SFTP', type: 'sftp', config: { host: '127.0.0.1', port: 1, user: 'u', password: 'secreto' } });
  ov = (await admin.call('GET', '/admin/storage')).body;
  const sf = ov.stores.find((s) => s.id === sftp.body.id);
  assert.equal(sf.config.password, '••••••••', 'la contraseña no sale');
  assert.match((await db.get('SELECT config FROM stores WHERE id = ?', sftp.body.id)).config, /enc:v1:/, 'cifrada en la BD');
  assert.ok(!JSON.stringify(ov).includes('secreto'));
  assert.equal((await admin.call('PUT', `/admin/storage/${sftp.body.id}`, { name: 'SFTP 2', config: { host: '127.0.0.1', port: 1, user: 'u', password: '••••••••' } })).status, 200);
  assert.equal(storage.cleanConfig('sftp', { host: 'h', password: '••••••••' }, JSON.parse((await db.get('SELECT config FROM stores WHERE id = ?', sftp.body.id)).config)).password.startsWith('enc:v1:'), true, 'se conserva');
  const bad = await admin.call('POST', `/admin/storage/${sftp.body.id}/activate`);
  assert.equal(bad.status, 502, 'no se activa un almacén que no responde'); assert.match(bad.body.error, /SFTP 127\.0\.0\.1/);
  assert.equal((await admin.call('DELETE', `/admin/storage/${sftp.body.id}`)).status, 200);
  const first = ov.stores.find((s) => s.active);
  assert.equal((await admin.call('DELETE', `/admin/storage/${first.id}`)).status, 400, 'no se quita el activo');
  assert.equal((await admin.call('POST', `/admin/storage/${s2.body.id}/activate`)).status, 200);
  const nuevo = Buffer.from('%PDF-1.4 escaneo nuevo');
  const h2 = await storage.putFile(nuevo);
  assert.ok(fs.existsSync(onDisk(root2, h2)), 'lo nuevo va al almacén activo');
  assert.equal((await admin.call('DELETE', `/admin/storage/${first.id}`)).status, 400, 'no se quita si tiene archivos');
  assert.equal((await admin.call('POST', `/admin/storage/${s2.body.id}/move`)).status, 202);
  for (let i = 0; i < 100 && (await admin.call('GET', '/admin/storage')).body.tasks.move.state === 'running'; i++) await new Promise((ok) => setTimeout(ok, 100));
  ov = (await admin.call('GET', '/admin/storage')).body;
  assert.equal(ov.tasks.move.state, 'done'); assert.equal(ov.tasks.move.errors, 0);
  assert.equal(ov.stores.find((s) => s.id === first.id).files, 0);
  assert.ok(!fs.existsSync(onDisk(defRoot, hash)) && fs.existsSync(onDisk(root2, hash)), 'movido de verdad');
  assert.ok(Buffer.from((await admin.call('GET', `/apps/vehiculos/records/${r.body.id}/files/${r.body.data.fotos[0].id}`)).body).equals(pngBuf), 'se sigue viendo');
  assert.equal((await admin.call('DELETE', `/admin/storage/${first.id}`)).status, 200, 'vacío ya se puede quitar');
  // --- limpieza: lo que no usa nadie se borra pasados los días de gracia, no antes
  assert.equal(await storage.collectGarbage(), 0, 'h2 queda huérfano pero aún dentro del plazo');
  assert.ok((await db.get('SELECT orphan_since FROM blobs WHERE hash = ?', h2)).orphan_since);
  assert.equal(await storage.collectGarbage({ graceDays: -1 }), 1);
  assert.ok(!fs.existsSync(onDisk(root2, h2)));
  assert.ok(fs.existsSync(onDisk(root2, hash)), 'lo que se usa no se toca');
  // si vuelve a subirse antes de borrarlo, deja de ser huérfano
  const h3 = await storage.putFile(Buffer.from('suelto'));
  await storage.collectGarbage();
  await storage.putFile(Buffer.from('suelto'));
  assert.equal((await db.get('SELECT orphan_since FROM blobs WHERE hash = ?', h3)).orphan_since, null);
  // --- copia de seguridad antigua (sin almacenes): al restaurarla queda uno activo
  await db.run('DELETE FROM stores');
  await storage.afterRestore();
  assert.ok(await db.get('SELECT id FROM stores WHERE active = 1'));
  // --- montar SMB/NFS: sin el permiso del sistema se dice qué hacer
  const smb = await admin.call('POST', '/admin/storage', { name: 'NAS', type: 'smb', config: { host: '192.168.0.50', share: 'escaneos', user: 'erp', password: 'x' } });
  assert.equal(smb.status, 201); assert.equal(smb.body.mount.ok, false); assert.match(smb.body.mount.message, /actualizar\.sh/);
  assert.equal((await admin.call('POST', `/admin/storage/${smb.body.id}/activate`)).status, 503, 'sin montar no se activa (ni escribe en el disco local)');
});

test('ayudante de montaje: valida los datos y no sigue enlaces', { skip: process.getuid && process.getuid() !== 0 ? 'necesita root' : false }, async () => {
  const { execFileSync } = require('child_process');
  const helper = path.join(__dirname, '..', 'deploy', 'almacen-montar.js');
  const runIt = (p) => { try { return { ok: true, out: execFileSync(process.execPath, [helper], { input: JSON.stringify(p), encoding: 'utf8', stdio: 'pipe' }) }; } catch (e) { return { ok: false, out: String(e.stderr) }; } };
  assert.match(runIt({ action: 'mount', id: '../../etc', type: 'smb' }).out, /Almacén no válido/);
  assert.match(runIt({ action: 'mount', id: 3, type: 'smb', host: 'nas;rm -rf /', share: 'x' }).out, /Servidor no válido/);
  assert.match(runIt({ action: 'mount', id: 3, type: 'smb', host: 'nas', share: "x,uid=0" }).out, /Carpeta compartida no válida/);
  assert.match(runIt({ action: 'mount', id: 3, type: 'smb', host: 'nas', share: 'x', user: 'a,b' }).out, /Usuario no válido/);
  assert.match(runIt({ action: 'mount', id: 3, type: 'smb', host: 'nas', share: 'x', password: 'a\nb' }).out, /Contraseña no válida/);
  assert.match(runIt({ action: 'mount', id: 3, type: 'nfs', host: 'nas', path: '/a/../etc' }).out, /Ruta NFS no válida/);
  assert.match(runIt({ action: 'formatear', id: 3 }).out, /Acción no válida/);
  // cola: peticiones de la aplicación; un enlace simbólico no se sigue y la respuesta no pisa nada
  const q = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-cola-'));
  fs.chmodSync(q, 0o755);
  fs.mkdirSync(path.join(q, 'peticiones')); fs.mkdirSync(path.join(q, 'resultados'), { mode: 0o755 });
  fs.writeFileSync(path.join(q, 'peticiones', 'aaaaaaaaaaaaaaaa.json'), JSON.stringify({ action: 'mount', id: 4, type: 'smb', host: 'x y' }));
  const secret = path.join(q, 'secreto'); fs.writeFileSync(secret, 'no tocar');
  fs.symlinkSync(secret, path.join(q, 'peticiones', 'bbbbbbbbbbbbbbbb.json'));
  fs.symlinkSync(secret, path.join(q, 'resultados', 'bbbbbbbbbbbbbbbb.json'));
  fs.writeFileSync(path.join(q, 'peticiones', 'raro.txt'), 'x');
  execFileSync(process.execPath, [helper, '--cola', q]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(q, 'resultados', 'aaaaaaaaaaaaaaaa.json'), 'utf8')), { ok: false, message: 'Servidor no válido' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(q, 'resultados', 'bbbbbbbbbbbbbbbb.json'), 'utf8')).ok, false);
  assert.equal(fs.readFileSync(secret, 'utf8'), 'no tocar', 'no ha seguido el enlace');
  assert.deepEqual(fs.readdirSync(path.join(q, 'peticiones')), [], 'peticiones borradas (llevan la contraseña)');
  fs.chmodSync(path.join(q, 'resultados'), 0o777);
  assert.throws(() => execFileSync(process.execPath, [helper, '--cola', q], { stdio: 'pipe' }), /root no escribible/);
  fs.rmSync(q, { recursive: true, force: true });
});

test('todas mis empresas: listado, columna Empresa, abrir y exportar sin cambiar de empresa, con los permisos de cada una', async () => {
  const roles = (await admin.call('GET', '/admin/roles')).body.roles;
  const editor = roles.find((r) => r.name === 'Editor');
  const consulta = roles.find((r) => r.name === 'Consulta');
  const coop = (await admin.call('POST', '/admin/companies', { name: 'Cooperativa Multi' })).body.id;
  const cc = (await admin.call('POST', '/admin/centers', { company_id: coop, code: 'CM1', name: 'Centro Coop' })).body.id;
  const cc2 = (await admin.call('POST', '/admin/centers', { company_id: coop, code: 'CM2', name: 'Centro Coop 2' })).body.id;
  const enCoop = await admin.call('POST', '/apps/recados/records', { center_id: cc, data: { titulo: 'Multi fibra coop', estado: 'Pendiente' } }, { company: coop });
  const ajeno = await admin.call('POST', '/apps/recados/records', { center_id: cc2, data: { titulo: 'Multi fibra otro centro', estado: 'Pendiente' } }, { company: coop });
  const enA = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Multi fibra principal', estado: 'Pendiente' } }, { company: ids.company });
  assert.equal(enCoop.status, 201); assert.equal(enA.status, 201);
  // trabajador compartido: editor en la principal (todos los centros) y de consulta solo en CM1 de la cooperativa
  await admin.call('POST', '/admin/users', { name: 'Compartido', email: 'multi@test.com', password: 'multipass1',
    assignments: [{ company_id: ids.company, role_id: editor.id }, { company_id: coop, center_id: cc, role_id: consulta.id }] });
  const u = client(); await u.login('multi@test.com', 'multipass1');
  const me = (await u.call('GET', '/me')).body;
  assert.equal(me.companies.length, 2);
  const solo = (await u.call('GET', '/apps/recados/records?q=Multi%20fibra', undefined, { company: ids.company })).body;
  assert.deepEqual(solo.rows.map((r) => r.id), [enA.body.id], 'sin «todas» solo la empresa activa');
  const todo = (await u.call('GET', '/apps/recados/records?q=Multi%20fibra&companies=all&sort=company&dir=asc', undefined, { company: ids.company })).body;
  const got = Object.fromEntries(todo.rows.map((r) => [r.id, r]));
  assert.ok(got[enA.body.id] && got[enCoop.body.id], 've las dos empresas');
  assert.ok(!got[ajeno.body.id], 'en la cooperativa solo su centro');
  assert.equal(got[enCoop.body.id].company_name, 'Cooperativa Multi');
  assert.equal(got[enCoop.body.id].company_id, coop);
  assert.equal(got[enCoop.body.id].can.edit, false, 'en la cooperativa es de consulta');
  assert.equal(got[enA.body.id].can.edit, true);
  // filtro por centro con todas las empresas: le salen los centros que ve en cada una y filtra por uno de la otra
  const sc = (await u.call('GET', '/apps/recados/scope-centers', undefined, { company: ids.company })).body;
  const coopSc = sc.find((x) => x.id === coop);
  assert.deepEqual(coopSc.centers.map((c) => c.id), [cc], 'en la cooperativa solo su centro');
  assert.ok(sc.find((x) => x.id === ids.company).centers.some((c) => c.id === ids.c1));
  const porCentro = (await u.call('GET', `/apps/recados/records?q=Multi%20fibra&companies=all&center=${cc}`, undefined, { company: ids.company })).body;
  assert.deepEqual(porCentro.rows.map((r) => r.id), [enCoop.body.id]);
  assert.equal((await u.call('GET', `/apps/recados/records?q=Multi%20fibra&companies=all&center=${cc2}`, undefined, { company: ids.company })).body.rows.length, 0, 'un centro que no ve: nada');
  // la misma sede en las dos empresas: se filtra por los dos centros a la vez
  const ambos = (await u.call('GET', `/apps/recados/records?q=Multi%20fibra&companies=all&center=${ids.c1},${cc}`, undefined, { company: ids.company })).body;
  assert.deepEqual(ambos.rows.map((r) => r.id).sort((a, b) => a - b), [enCoop.body.id, enA.body.id].sort((a, b) => a - b));
  assert.equal((await u.call('GET', '/apps/recados/records?companies=all&center=abc', undefined, { company: ids.company })).body.rows.length, 0);
  // abrir un registro de la otra empresa sin cambiar de empresa (con sus permisos de allí)
  const one = await u.call('GET', `/apps/recados/records/${enCoop.body.id}`, undefined, { company: ids.company });
  assert.equal(one.status, 200); assert.equal(one.body.company_id, coop);
  assert.equal((await u.call('PUT', `/apps/recados/records/${enCoop.body.id}`, { data: { titulo: 'x' } }, { company: ids.company })).status, 403);
  assert.ok([403, 404].includes((await u.call('GET', `/apps/recados/records/${ajeno.body.id}`, undefined, { company: ids.company })).status));
  // exportación con la columna Empresa: solo las empresas donde puede exportar (consulta no exporta)
  const csv = await u.call('GET', '/apps/recados/export?format=csv&q=Multi%20fibra&companies=all', undefined, { company: ids.company });
  assert.equal(csv.status, 200);
  const txt = csv.body.toString('utf8');
  assert.match(txt, /Empresa/); assert.match(txt, /Multi fibra principal/); assert.doesNotMatch(txt, /Multi fibra coop/);
});

test('comunicaciones: chat interno con permisos por rol (alcance, a qué roles), directas, grupos, leídos y borrado', async () => {
  const roles = (await admin.call('GET', '/admin/roles')).body.roles;
  const editor = roles.find((r) => r.name === 'Editor');
  const consulta = roles.find((r) => r.name === 'Consulta');
  // Editor: con su empresa, solo a otros Editores. Consulta: solo con su centro, a todos (incluido el super admin)
  assert.equal((await admin.call('PUT', `/admin/roles/${editor.id}`, { chat_enabled: true, chat_scope: 'company', chat_roles: [editor.id] })).status, 200);
  assert.equal((await admin.call('PUT', `/admin/roles/${consulta.id}`, { chat_enabled: true, chat_scope: 'center', chat_roles: [] })).status, 200);
  assert.equal((await admin.call('PUT', `/admin/roles/${consulta.id}`, { chat_scope: 'galaxia' })).status, 400);
  const sin = (await admin.call('POST', '/admin/roles', { name: 'Sin chat', chat_enabled: false, permissions: [] })).body.id;
  const mk = async (name, role, center) => {
    const email = `${name}@chat.test`;
    const r = await admin.call('POST', '/admin/users', { name: `Chat ${name}`, email, password: 'chatpass123', assignments: [{ company_id: ids.company, center_id: center, role_id: role }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const c = client(); await c.login(email, 'chatpass123'); return { id: r.body.id, c };
  };
  const e1 = await mk('e1', editor.id, ids.c1), e2 = await mk('e2', editor.id, ids.c2);
  const k1 = await mk('k1', consulta.id, ids.c1), k2 = await mk('k2', consulta.id, ids.c2);
  const n1 = await mk('n1', sin, ids.c1);
  const me = (await admin.call('GET', '/me')).body;
  const cont = async (u) => new Set((await u.c.call('GET', '/chat/contacts')).body.map((x) => x.id));
  const ce1 = await cont(e1), ck1 = await cont(k1);
  assert.ok(ce1.has(e2.id), 'editor → editor de otro centro (alcance empresa)');
  assert.ok(!ce1.has(k1.id) && !ce1.has(me.id), 'editor no escribe a Consulta ni al super admin');
  assert.ok(ck1.has(e1.id) && ck1.has(me.id), 'consulta → su centro y super admin');
  assert.ok(!ck1.has(k2.id) && !ck1.has(e2.id), 'consulta no sale de su centro');
  assert.ok(!ck1.has(n1.id), 'quien no tiene chat no aparece');
  assert.equal((await n1.c.call('GET', '/chat/unread')).body.enabled, false);
  assert.equal((await n1.c.call('POST', '/chat/conversations', { user_ids: [k1.id] })).status, 403);
  assert.ok((await cont({ c: admin })).has(n1.id), 'el super admin escribe a todos');
  // conversación directa: k1 escribe a e1; e1 contesta aunque no pueda iniciarla
  const d1 = await k1.c.call('POST', '/chat/conversations', { user_ids: [e1.id] });
  assert.equal(d1.status, 201);
  assert.equal((await k1.c.call('POST', '/chat/conversations', { user_ids: [e1.id] })).body.id, d1.body.id, 'la directa no se duplica');
  assert.equal((await e1.c.call('POST', '/chat/conversations', { user_ids: [k1.id] })).status, 403);
  const m1 = await k1.c.call('POST', `/chat/conversations/${d1.body.id}/messages`, { body: 'Hola, ¿pasas por el centro?' });
  assert.equal(m1.status, 201);
  assert.equal((await k1.c.call('POST', `/chat/conversations/${d1.body.id}/messages`, { body: '   ' })).status, 400);
  assert.equal((await e1.c.call('GET', '/chat/unread')).body.unread, 1);
  const lst = (await e1.c.call('GET', '/chat/conversations')).body.conversations.find((c) => c.id === d1.body.id);
  assert.equal(lst.title, 'Chat k1'); assert.equal(lst.unread, 1); assert.match(lst.last.body, /pasas por el centro/);
  const msgs = await e1.c.call('GET', `/chat/conversations/${d1.body.id}/messages`);
  assert.equal(msgs.body.messages.at(-1).body, 'Hola, ¿pasas por el centro?');
  assert.equal((await e1.c.call('GET', '/chat/unread')).body.unread, 0, 'al leer se marca como leído');
  const rep = await e1.c.call('POST', `/chat/conversations/${d1.body.id}/messages`, { body: 'Sí, a las 10' });
  assert.equal(rep.status, 201);
  const nw = await k1.c.call('GET', `/chat/conversations/${d1.body.id}/messages?after=${m1.body.id}`);
  assert.deepEqual(nw.body.messages.map((m) => m.body), ['Sí, a las 10']);
  assert.ok(nw.body.reads.find((r) => r.user_id === e1.id).last_read_id >= m1.body.id, 'visto');
  // ajenos no entran; solo se borran los propios
  assert.equal((await e2.c.call('GET', `/chat/conversations/${d1.body.id}/messages`)).status, 404);
  assert.equal((await e1.c.call('DELETE', `/chat/messages/${m1.body.id}`)).status, 403);
  assert.equal((await k1.c.call('DELETE', `/chat/messages/${m1.body.id}`)).status, 200);
  const after = (await e1.c.call('GET', `/chat/conversations/${d1.body.id}/messages`)).body.messages.find((m) => m.id === m1.body.id);
  assert.equal(after.deleted, true); assert.equal(after.body, '');
  // grupos: hace falta nombre; se añaden solo personas a las que puedes escribir
  assert.equal((await admin.call('POST', '/chat/conversations', { user_ids: [e1.id, k1.id] })).status, 400);
  const g = await admin.call('POST', '/chat/conversations', { user_ids: [e1.id, k1.id], title: 'Técnicos' });
  assert.equal(g.status, 201);
  assert.equal((await e1.c.call('POST', `/chat/conversations/${g.body.id}/members`, { user_ids: [k2.id] })).status, 403);
  assert.equal((await e1.c.call('POST', `/chat/conversations/${g.body.id}/members`, { user_ids: [e2.id] })).status, 200);
  const gm = (await e2.c.call('GET', `/chat/conversations/${g.body.id}/messages`)).body.messages;
  assert.ok(gm.some((m) => m.system && /ha añadido a Chat e2/.test(m.body)));
  assert.equal((await e2.c.call('POST', `/chat/conversations/${g.body.id}/leave`)).status, 200);
  assert.equal((await e2.c.call('GET', `/chat/conversations/${g.body.id}/messages`)).status, 404);
  // si a un rol se le quita el chat, ya no escribe (pero no pierde lo que hay)
  await admin.call('PUT', `/admin/roles/${consulta.id}`, { chat_enabled: false });
  assert.equal((await k1.c.call('POST', `/chat/conversations/${d1.body.id}/messages`, { body: 'x' })).status, 403);
  assert.equal((await k1.c.call('GET', `/chat/conversations/${d1.body.id}/messages`)).status, 200);
  for (const r of [editor, consulta]) await admin.call('PUT', `/admin/roles/${r.id}`, { chat_enabled: true, chat_scope: 'company', chat_roles: [] });
});

test('tiempo real: mensajes y avisos al momento, adjuntos en el chat, enlaces #app/número y aviso al asignar', async () => {
  const roles = (await admin.call('GET', '/admin/roles')).body.roles;
  const editor = roles.find((r) => r.name === 'Editor');
  const mk = async (name) => {
    const email = `${name}@live.test`;
    const r = await admin.call('POST', '/admin/users', { name: `Live ${name}`, email, password: 'livepass123', assignments: [{ company_id: ids.company, center_id: ids.c1, role_id: editor.id }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const c = client(); await c.login(email, 'livepass123'); return { id: r.body.id, c };
  };
  const u = await mk('u'), x = await mk('x');
  // canal en tiempo real: sin sesión no; con sesión, «hello» y luego los eventos
  assert.equal((await fetch(`${base}/api/live`)).status, 401);
  const ac = new AbortController();
  const res = await fetch(`${base}/api/live`, { headers: { cookie: u.c.cookie() }, signal: ac.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const reader = res.body.getReader(); const dec = new TextDecoder(); let got = '';
  const waitFor = async (re, ms = 3000) => {
    const end = Date.now() + ms;
    while (!re.test(got) && Date.now() < end) {
      const r = await Promise.race([reader.read(), new Promise((ok) => setTimeout(() => ok({ timeout: true }), end - Date.now()))]);
      if (r.timeout || r.done) break;
      got += dec.decode(r.value);
    }
    return re.test(got);
  };
  assert.ok(await waitFor(/event: hello/));
  // un registro para enlazar desde el mensaje
  const co = { company: ids.company };
  const rec = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Avería del ascensor' } }, co);
  assert.equal(rec.status, 201, JSON.stringify(rec.body));
  const d = await admin.call('POST', '/chat/conversations', { user_ids: [u.id] });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const m = await admin.call('POST', `/chat/conversations/${d.body.id}/messages`, {
    body: `Mira #recados/${rec.body.number} y #recados/999999`, files: [{ name: 'foto.png', mime: 'image/png', b64: png.toString('base64') }, { name: 'x.html', mime: 'text/html', b64: Buffer.from('<b>hola</b>').toString('base64') }] }, co);
  assert.equal(m.status, 201, JSON.stringify(m.body));
  assert.equal(m.body.files.length, 2);
  assert.equal(m.body.refs[`recados/${rec.body.number}`].id, rec.body.id, 'el enlace al registro se resuelve (el de la empresa activa, si hay varios)');
  assert.equal(m.body.refs['recados/999999'], undefined, 'un número que no existe queda como texto');
  assert.ok(await waitFor(/event: chat\ndata: \{"conversation_id":\d+/), 'el mensaje llega al momento');
  // solo con archivos (sin texto) también vale; vacío del todo, no
  assert.equal((await admin.call('POST', `/chat/conversations/${d.body.id}/messages`, { body: '', files: [{ name: 'a.txt', mime: 'text/plain', b64: Buffer.from('a').toString('base64') }] })).status, 201);
  assert.equal((await admin.call('POST', `/chat/conversations/${d.body.id}/messages`, { body: '', files: [] })).status, 400);
  assert.equal((await admin.call('POST', `/chat/conversations/${d.body.id}/messages`, { body: 'x', files: Array(6).fill({ name: 'a', b64: 'YQ==' }) })).status, 400);
  // el adjunto: lo ven los miembros; la imagen se muestra, lo demás se descarga (nunca se interpreta como página)
  const img = await fetch(`${base}/api/chat/files/${m.body.files[0].id}`, { headers: { cookie: u.c.cookie() } });
  assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), png);
  const html = await fetch(`${base}/api/chat/files/${m.body.files[1].id}`, { headers: { cookie: u.c.cookie() } });
  assert.equal(html.headers.get('content-type'), 'application/octet-stream');
  assert.match(html.headers.get('content-disposition'), /^attachment/);
  assert.equal((await x.c.call('GET', `/chat/files/${m.body.files[0].id}`)).status, 404, 'quien no está en la conversación no lo ve');
  const seen = (await u.c.call('GET', `/chat/conversations/${d.body.id}/messages`)).body.messages.find((y) => y.id === m.body.id);
  assert.equal(seen.files[0].name, 'foto.png'); assert.equal(seen.files[0].inline, true);
  // al borrar el mensaje, el adjunto deja de estar disponible
  assert.equal((await admin.call('DELETE', `/chat/messages/${m.body.id}`)).status, 200);
  assert.equal((await u.c.call('GET', `/chat/files/${m.body.files[0].id}`)).status, 404);
  assert.ok(await waitFor(new RegExp(`"deleted":${m.body.id}`)), 'el borrado también llega al momento');
  // asignar un recado a alguien: le llega un aviso (al momento) y no se repite si no cambia
  const assigned = async () => (await u.c.call('GET', '/notifications?limit=200')).body.items.filter((n) => n.kind === 'assign');
  assert.equal((await assigned()).length, 0);
  const r2 = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Revisar caldera', asignado_a: String(u.id) } }, co);
  assert.equal(r2.status, 201, JSON.stringify(r2.body));
  assert.ok(await waitFor(/event: notif/), 'el aviso llega al momento');
  const items = await assigned();
  assert.equal(items.length, 1);
  assert.match(items[0].title, /Te han asignado: Revisar caldera/);
  assert.equal((await admin.call('PUT', `/apps/recados/records/${r2.body.id}`, { center_id: ids.c1, data: { titulo: 'Revisar caldera ya', asignado_a: String(u.id) } }, co)).status, 200);
  assert.equal((await assigned()).length, 1, 'sin cambio de responsable no se vuelve a avisar');
  // asignárselo uno mismo no avisa
  assert.equal((await u.c.call('GET', '/notifications?limit=200')).status, 200);
  // sin correo saliente configurado, el aviso por correo de lo no leído no hace nada
  assert.equal(await require('../server/chat').mailUnread(), 0);
  ac.abort();
  assert.equal((await admin.call('PUT', '/admin/settings', { notify_email_offline: '0' })).status, 200);
  assert.equal((await admin.call('GET', '/admin/settings')).body.notify_email_offline, '0');
  await admin.call('PUT', '/admin/settings', { notify_email_offline: '1' });
});

test('estadísticas de una app (con los filtros del listado) y cambio de centro en bloque', async () => {
  const co = { company: ids.company };
  const mk = async (titulo, estado, center) => (await admin.call('POST', '/apps/recados/records', { center_id: center, data: { titulo, estado } }, co)).body;
  const a = await mk('Estad A', 'Pendiente', ids.c1), b = await mk('Estad B', 'Hecho', ids.c1), c = await mk('Estad C', 'Pendiente', ids.c1);
  const st = (q = '') => admin.call('GET', `/apps/recados/stats?q=Estad${q}`, undefined, co);
  const s1 = (await st()).body;
  assert.equal(s1.total, 3); assert.equal(s1.open, 2); assert.equal(s1.closed, 1);
  assert.deepEqual(Object.fromEntries(s1.by_status.items.map((x) => [x.key, x.n])), { Pendiente: 2, Hecho: 1 });
  assert.equal(s1.by_month.length, 12); assert.equal(s1.by_month.at(-1).n, 3, 'las altas de este mes');
  assert.equal(s1.last30, 3);
  assert.ok(s1.dims.some((d) => d.key === 'prioridad'));
  assert.equal((await st('&state=open')).body.total, 2, 'respeta abiertos/cerrados');
  // sin permiso de ver la app, nada
  const k = client();
  await admin.call('POST', '/admin/users', { name: 'Sin recados', email: 'sinrec@stats.test', password: 'sinrecados1', assignments: [] });
  await k.login('sinrec@stats.test', 'sinrecados1');
  assert.ok([403, 404].includes((await k.call('GET', '/apps/recados/stats')).status));
  // cambio de centro en bloque (con sus subapartados); el que ya estaba allí cuenta como «sin cambio»
  const r = await admin.call('POST', '/apps/recados/bulk', { action: 'center', ids: [a.id, b.id], center_id: ids.c2 }, co);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.ok, 2);
  assert.equal((await admin.call('GET', `/apps/recados/records/${a.id}`, undefined, co)).body.center_id, ids.c2);
  assert.equal((await admin.call('POST', '/apps/recados/bulk', { action: 'center', ids: [a.id, c.id], center_id: ids.c2 }, co)).body.same, 1);
  assert.equal((await admin.call('POST', '/apps/recados/bulk', { action: 'center', ids: [a.id], center_id: 999999 }, co)).status, 400);
  const hist = (await admin.call('GET', `/apps/recados/records/${a.id}/history`, undefined, co)).body;
  assert.ok(JSON.stringify(hist).includes('Cambio de centro en bloque'), 'queda en el historial');
  const s2 = (await st()).body;
  assert.deepEqual(s2.by_center.map((x) => x.n), [3], "los tres, ahora en el mismo centro");
});

test('operación: claves de API, registro de errores, archivado de la auditoría y resumen de salud', async () => {
  const roles = (await admin.call('GET', '/admin/roles')).body.roles;
  const editor = roles.find((r) => r.name === 'Editor');
  const u = await admin.call('POST', '/admin/users', { name: 'Integración', email: 'integra@api.test', password: 'integra1234', assignments: [{ company_id: ids.company, center_id: ids.c1, role_id: editor.id }] });
  assert.equal(u.status, 201);
  // crear: hace falta nombre y usuario; la clave solo se ve ahora
  assert.equal((await admin.call('POST', '/admin/api-keys', { user_id: u.body.id })).status, 400);
  const k = await admin.call('POST', '/admin/api-keys', { user_id: u.body.id, name: 'Contabilidad', expires_days: 30 });
  assert.equal(k.status, 201); assert.match(k.body.key, /^erpk_[A-Za-z0-9]{8}_/);
  const listed = (await admin.call('GET', '/admin/api-keys')).body.find((x) => x.key_id === k.body.key_id);
  assert.ok(listed && listed.active); assert.equal(JSON.stringify(listed).includes(k.body.key), false, 'la clave no se vuelve a mostrar');
  const call = (method, url, body, key = k.body.key, extra = {}) => fetch(`${base}/api${url}`, { method, headers: { Authorization: `Bearer ${key}`, 'X-Company-Id': String(ids.company), ...(body ? { 'Content-Type': 'application/json' } : {}), ...extra }, body: body ? JSON.stringify(body) : undefined });
  // actúa como el usuario, sin cookie ni X-Requested-With
  const me = await (await call('GET', '/me')).json();
  assert.equal(me.email, 'integra@api.test');
  const cr = await call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Desde la API' } });
  assert.equal(cr.status, 201, await cr.clone().text());
  const rid = (await cr.json()).id;
  const hist = (await admin.call('GET', `/apps/recados/records/${rid}/history`, undefined, { company: ids.company })).body;
  assert.match(hist.at(-1).user_name, /Integración \(API: Contabilidad\)/, 'el historial dice que fue por la API');
  // con sus permisos: no es super admin
  assert.equal((await call('GET', '/admin/users')).status, 403);
  // lo que una clave no puede hacer
  assert.equal((await call('GET', '/admin/api-keys')).status, 403);
  assert.equal((await call('POST', '/me/totp/setup')).status, 403);
  assert.equal((await call('POST', '/logout')).status, 403);
  // claves malas, limitadas por IP, revocadas
  assert.equal((await call('GET', '/me', null, 'erpk_AAAAAAAA_' + 'x'.repeat(40))).status, 401);
  assert.equal((await call('GET', '/me', null, k.body.key.slice(0, -2) + 'zz')).status, 401);
  const kip = await admin.call('POST', '/admin/api-keys', { user_id: u.body.id, name: 'Solo oficina', allow_ips: '203.0.113.9' });
  assert.equal((await call('GET', '/me', null, kip.body.key)).status, 403);
  assert.equal((await admin.call('POST', '/admin/api-keys', { user_id: u.body.id, name: 'Mala IP', allow_ips: 'no es ip' })).status, 400);
  assert.equal((await admin.call('DELETE', `/admin/api-keys/${listed.id}`)).status, 200);
  assert.equal((await call('GET', '/me')).status, 401);
  assert.equal((await admin.call('DELETE', `/admin/api-keys/${listed.id}`)).status, 404);
  await require('../server/db').run('DELETE FROM security_blocks'); // los fallos de la prueba no deben bloquear a las siguientes
  // registro de errores: lo que va a console.error queda en el archivo (sin secretos)
  console.error('Prueba de error con password=supersecreta y mysql://u:clave@host/db');
  const errs = (await admin.call('GET', '/admin/system/errors?level=error')).body;
  const mine = errs.items.find((e) => /Prueba de error/.test(e.msg));
  assert.ok(mine, 'el error está en el registro');
  assert.ok(!/supersecreta|:clave@/.test(mine.msg), 'sin contraseñas');
  assert.ok(errs.errors_24h >= 1);
  const dl = await fetch(`${base}/api/admin/system/errors/download`, { headers: { cookie: admin.cookie() } });
  assert.match(await dl.text(), /Prueba de error/);
  // resumen de salud
  const sys = (await admin.call('GET', '/admin/system')).body;
  assert.ok(Array.isArray(sys.health) && sys.health.length >= 4);
  assert.ok(sys.health.every((x) => ['ok', 'warn', 'bad', 'info'].includes(x.level) && x.title));
  assert.ok(sys.health.some((x) => /error\(es\) del servidor/.test(x.title)));
  assert.equal((await admin.call('DELETE', '/admin/system/errors')).status, 200);
  assert.equal((await admin.call('GET', '/admin/system/errors')).body.items.length, 0);
  // auditoría: retención (mínimo 3 meses) y archivado de lo antiguo en un .gz
  assert.equal((await admin.call('PUT', '/admin/settings', { audit_keep_months: '1' })).status, 400);
  assert.equal((await admin.call('PUT', '/admin/settings', { audit_keep_months: '6' })).status, 200);
  const db2 = require('../server/db');
  await db2.run("INSERT INTO audit_log (user_name, entity, action, summary, ts) VALUES ('viejo', 'record', 'update', 'Cambio muy antiguo', UTC_TIMESTAMP() - INTERVAL 2 YEAR)");
  const before = Number((await db2.get('SELECT COUNT(*) n FROM audit_log')).n);
  const ar = await admin.call('POST', '/admin/audit-archives/run', {});
  assert.equal(ar.status, 200); assert.ok(ar.body.archived >= 1); assert.match(ar.body.file, /^auditoria-hasta-.*\.jsonl\.gz$/);
  assert.equal(Number((await db2.get("SELECT COUNT(*) n FROM audit_log WHERE summary = 'Cambio muy antiguo'")).n), 0);
  assert.ok(Number((await db2.get('SELECT COUNT(*) n FROM audit_log')).n) < before + 1);
  const arch = (await admin.call('GET', '/admin/audit-archives')).body;
  assert.equal(arch.keep_months, 6); assert.ok(arch.archives.some((a) => a.name === ar.body.file));
  const gz = await fetch(`${base}/api/admin/audit-archives/${ar.body.file}`, { headers: { cookie: admin.cookie() } });
  const txt = require('zlib').gunzipSync(Buffer.from(await gz.arrayBuffer())).toString();
  assert.match(txt, /Cambio muy antiguo/);
  assert.equal((await admin.call('GET', '/admin/audit-archives/..%2F..%2Fetc%2Fpasswd')).status, 404);
  await admin.call('PUT', '/admin/settings', { audit_keep_months: '0' });
});

test('alta disponibilidad: réplica con clave de sincronización y almacén de copias separado', async () => {
  // --- principal: clave de sincronización
  assert.equal((await admin.call('GET', '/admin/ha')).body.source.active, false);
  const k = await admin.call('POST', '/admin/ha/source', {});
  assert.match(k.body.key, /^erpsync_/);
  const raw = (key) => fetch(`${base}/api/sync/info`, { headers: key ? { 'X-Sync-Key': key } : {} });
  assert.equal((await raw('erpsync_mala_mala_mala_mala_mala')).status, 403);
  const info = await raw(k.body.key);
  assert.equal(info.status, 200); assert.ok((await info.json()).app_version);
  // --- réplica (en la prueba, el mismo servidor se copia a sí mismo)
  assert.equal((await admin.call('PUT', '/admin/ha/replica', { url: base, key: 'erpsync_otra_clave_que_no_vale_nada', interval: 15 })).status, 403);
  assert.equal((await admin.call('PUT', '/admin/ha/replica', { url: base, key: k.body.key, interval: 7 })).status, 400);
  const rp = await admin.call('PUT', '/admin/ha/replica', { url: base, key: k.body.key, interval: 15 });
  assert.equal(rp.status, 200, JSON.stringify(rp.body)); assert.equal(rp.body.enabled, true);
  assert.ok((await admin.call('GET', '/me')).body.replica, 'se avisa de que es una réplica');
  await admin.call('PUT', '/admin/settings', { public_url: 'https://replica.local' });
  const mark = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Antes de sincronizar', estado: 'Pendiente' } }, { company: ids.company });
  assert.equal(mark.status, 201, JSON.stringify(mark.body));
  const run1 = await admin.call('POST', '/admin/ha/replica/run?wait=1');
  assert.equal(run1.status, 200); assert.equal(run1.body.ok, true, JSON.stringify(run1.body)); assert.ok(run1.body.rows > 0);
  // la sesión sigue abierta, los ajustes propios de la réplica se conservan y la clave del principal no se copia
  const st = (await admin.call('GET', '/admin/ha')).body;
  assert.equal(st.replica.configured, true); assert.equal(st.replica.last.ok, true); assert.ok(st.replica.last_ok_at);
  assert.equal(st.source.active, false, 'la réplica no se queda con la clave del principal');
  assert.equal((await admin.call('GET', '/admin/settings')).body.public_url, 'https://replica.local');
  const after = await admin.call('GET', `/apps/recados/records/${mark.body.id}`, undefined, { company: mark.body.company_id }); assert.equal(after.status, 200, JSON.stringify([after.body, mark.body.company_id, await db.get('SELECT id, company_id, deleted_at FROM records WHERE id = ?', mark.body.id)]));
  // la primera es completa; las siguientes, solo lo cambiado
  assert.equal(run1.body.mode, 'full'); assert.equal(run1.body.reason, 'primera sincronización');
  assert.ok(st.replica.last_full_at);
  const sd = require('../server/syncdelta');
  // (en la prueba principal y réplica son el mismo servidor: tras copiar, la clave del principal desaparece y hay que volver a darla)
  const again = async (q = '') => {
    const nk = await admin.call('POST', '/admin/ha/source', {});
    assert.equal((await admin.call('PUT', '/admin/ha/replica', { url: base, key: nk.body.key, interval: 15 })).status, 200);
    return admin.call('POST', `/admin/ha/replica/run?wait=1${q}`);
  };
  const run2 = await again();
  assert.equal(run2.body.ok, true, JSON.stringify(run2.body)); assert.equal(run2.body.mode, 'incremental');
  assert.ok(run2.body.rows < run1.body.rows / 2, `incremental: ${run2.body.rows} filas de ${run1.body.rows}`);
  assert.ok(!('records' in run2.body.tables), 'sin cambios en registros no se mandan');
  // un registro cambiado: llega solo su bloque; un bloque que la réplica cree tener y ya no existe se borra
  await admin.call('PUT', `/apps/recados/records/${mark.body.id}`, { data: { titulo: 'Cambiado en el principal', estado: 'Pendiente' } }, { company: mark.body.company_id });
  const state = sd.readState();
  state.manifest.records['999999'] = '1.1.1';
  fs.writeFileSync(path.join(db.DATA_DIR, 'replica-estado.json'), JSON.stringify(state));
  const run3 = await again();
  assert.equal(run3.body.mode, 'incremental', JSON.stringify(run3.body));
  const total = Number((await db.get('SELECT COUNT(*) n FROM records')).n);
  assert.ok(run3.body.tables.records >= 1 && run3.body.tables.records <= Math.min(total, 500), JSON.stringify(run3.body.tables));
  assert.ok(!('999999' in sd.readState().manifest.records));
  assert.equal((await admin.call('GET', `/apps/recados/records/${mark.body.id}`, undefined, { company: mark.body.company_id })).body.data.titulo, 'Cambiado en el principal');
  assert.equal((await admin.call('GET', '/admin/settings')).body.public_url, 'https://replica.local');
  const run4 = await again('&full=1');
  assert.equal(run4.body.mode, 'full'); assert.equal(run4.body.reason, 'pedida a mano'); assert.equal(run4.body.ok, true);
  assert.equal(Number((await db.get('SELECT COUNT(*) n FROM records')).n), total);
  // pasar a principal: deja de copiar
  const pr = await admin.call('POST', '/admin/ha/replica/promote');
  assert.equal(pr.body.enabled, false); assert.ok(pr.body.promoted_at);
  assert.equal((await admin.call('GET', '/me')).body.replica, null);
  assert.equal((await admin.call('DELETE', '/admin/ha/replica')).status, 200);
  // --- almacén de copias (aquí, una carpeta local distinta de la de los datos)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-copias-'));
  const store = await admin.call('POST', '/admin/storage', { name: 'Copias NAS', type: 'local', config: { path: dir } });
  assert.equal(store.status, 201, JSON.stringify(store.body));
  assert.equal((await admin.call('PUT', '/admin/ha/backup-store', { store_id: 999999 })).status, 400);
  assert.equal((await admin.call('PUT', '/admin/ha/backup-store', { keep_days: 0 })).status, 400);
  const cfg = await admin.call('PUT', '/admin/ha/backup-store', { store_id: store.body.id, keep_days: 10, files: true });
  assert.equal(cfg.body.store_id, store.body.id); assert.equal(cfg.body.keep_days, 10);
  const bk = (await admin.call('POST', '/admin/backups')).body;
  const r = await admin.call('POST', '/admin/ha/backup-store/run?wait=1');
  assert.equal(r.body.ok, true, JSON.stringify(r.body));
  assert.ok(fs.existsSync(path.join(dir, 'copias', bk.name)), 'la copia está en el almacén de copias');
  const nBlobs = Number((await db.get('SELECT COUNT(*) n FROM blobs b JOIN stores s ON s.id = b.store_id WHERE b.store_id <> ?', store.body.id)).n);
  assert.equal(Number((await db.get('SELECT COUNT(*) n FROM blob_copies WHERE store_id = ?', store.body.id)).n), nBlobs, JSON.stringify(r.body));
  const copies = (await admin.call('GET', '/admin/ha/backup-store/copies')).body;
  assert.ok(copies.some((c) => c.name === bk.name && c.here));
  // si se pierde en este servidor, se trae del almacén de copias
  assert.equal((await admin.call('DELETE', `/admin/backups/${bk.name}`)).status, 200);
  const f = await admin.call('POST', `/admin/ha/backup-store/copies/${bk.name}/fetch`);
  assert.equal(f.status, 200);
  assert.ok((await admin.call('GET', '/admin/backups')).body.list.some((b) => b.name === f.body.name));
  await admin.call('PUT', '/admin/ha/backup-store', { store_id: null });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('verificación en dos pasos (opcional): activar, entrar con código o de recuperación, sin reutilizar, quitar', async () => {
  const totp = require('../server/totp');
  // vector del RFC 6238 (SHA-1, 59 s → 94287082 → 287082)
  assert.equal(totp.hotp(Buffer.from('12345678901234567890'), 1), '287082');
  const roles = (await admin.call('GET', '/admin/roles')).body.roles;
  const r = await admin.call('POST', '/admin/users', { name: 'Doble Factor', email: 'tf@test.com', password: 'tfpass1234', assignments: [{ company_id: ids.company, role_id: roles[0].id }] });
  const u = client(); assert.equal((await u.login('tf@test.com', 'tfpass1234')).body.ok, true, 'sin activarlo se entra como siempre');
  const st = await u.call('POST', '/me/totp/setup');
  assert.match(st.body.qr, /^data:image\/png;base64,/); assert.match(st.body.uri, /^otpauth:\/\/totp\//);
  const secret = st.body.secret.replace(/\s+/g, '');
  assert.equal((await u.call('POST', '/me/totp/enable', { code: '000000' })).status, 400);
  const en = await u.call('POST', '/me/totp/enable', { code: totp.codeAt(secret) });
  assert.equal(en.status, 200); assert.equal(en.body.recovery_codes.length, 10);
  assert.equal((await u.call('GET', '/me')).body.totp, true);
  // al entrar: contraseña y luego código
  const u2 = client();
  const p1 = await u2.login('tf@test.com', 'tfpass1234');
  assert.equal(p1.body.need_totp, true); assert.ok(p1.body.ticket);
  assert.equal((await u2.call('GET', '/me')).status, 401, 'sin el código no hay sesión');
  assert.equal((await u2.call('POST', '/login/totp', { ticket: p1.body.ticket, code: '123456' })).status, 401);
  assert.match((await u2.call('POST', '/login/totp', { ticket: p1.body.ticket, code: totp.codeAt(secret) })).body.error, /ya se ha usado/, 'el mismo código no vale dos veces');
  const ok = await u2.call('POST', '/login/totp', { ticket: p1.body.ticket, code: totp.codeAt(secret, Date.now() + 30e3) });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await u2.call('GET', '/me')).status, 200);
  // código de recuperación: sirve una vez
  const u3 = client(); const p3 = await u3.login('tf@test.com', 'tfpass1234');
  assert.equal((await u3.call('POST', '/login/totp', { ticket: p3.body.ticket, code: en.body.recovery_codes[0].toLowerCase() })).status, 200);
  const u4 = client(); const p4 = await u4.login('tf@test.com', 'tfpass1234');
  assert.equal((await u4.call('POST', '/login/totp', { ticket: p4.body.ticket, code: en.body.recovery_codes[0] })).status, 401);
  assert.equal((await u3.call('GET', '/me/totp')).body.recovery_left, 9);
  assert.equal((await u4.call('POST', '/login/totp', { ticket: 'inventado', code: '111111' })).status, 401);
  // el super admin se lo puede quitar
  assert.ok((await admin.call('GET', '/admin/users')).body.find((x) => x.id === r.body.id).totp_enabled);
  assert.equal((await admin.call('POST', `/admin/users/${r.body.id}/totp-reset`)).status, 200);
  assert.equal((await client().login('tf@test.com', 'tfpass1234')).body.ok, true);
  // opción: exigirlo a los super admin (desactivada por defecto)
  assert.equal((await admin.call('GET', '/me')).body.must_setup_totp, false);
  await admin.call('PUT', '/admin/settings', { totp_required_admins: '1' });
  assert.equal((await admin.call('GET', '/me')).body.must_setup_totp, true);
  await admin.call('PUT', '/admin/settings', { totp_required_admins: '0' });
  // check en la ficha del usuario: se le exige y no puede quitárselo
  assert.equal((await admin.call('PUT', `/admin/users/${r.body.id}`, { totp_required: true })).status, 200);
  assert.equal((await admin.call('GET', '/admin/users')).body.find((x) => x.id === r.body.id).totp_required, 1);
  const u5 = client(); await u5.login('tf@test.com', 'tfpass1234');
  const me5 = (await u5.call('GET', '/me')).body;
  assert.equal(me5.must_setup_totp, true); assert.equal(me5.totp_required, true);
  const s5 = (await u5.call('POST', '/me/totp/setup')).body.secret.replace(/\s+/g, '');
  assert.equal((await u5.call('POST', '/me/totp/enable', { code: totp.codeAt(s5) })).status, 200);
  assert.equal((await u5.call('GET', '/me')).body.must_setup_totp, false);
  assert.match((await u5.call('POST', '/me/totp/disable', { code: totp.codeAt(s5, Date.now() + 30e3) })).body.error, /administrador/);
  await admin.call('PUT', `/admin/users/${r.body.id}`, { totp_required: false });
  assert.equal((await u5.call('POST', '/me/totp/disable', { code: totp.codeAt(s5, Date.now() + 30e3) })).status, 200);
});

test('búsqueda: texto buscable al guardar, sin contraseñas, búsqueda global con permisos y por empresas', async () => {
  const r = await admin.call('POST', '/apps/recados/records', { center_id: ids.c1, data: { titulo: 'Avería zxqwv', estado: 'Pendiente', telefono: '699 111 222' } }, { company: ids.company });
  assert.equal(r.status, 201);
  const row = await db.get('SELECT search_text FROM records WHERE id = ?', r.body.id);
  assert.match(row.search_text, /zxqwv/); assert.match(row.search_text, /699/);
  const cred = (await admin.call('GET', '/apps/credenciales')).body;
  const pw = cred.fields.find((f) => f.type === 'password');
  if (pw) {
    const c = await admin.call('POST', '/apps/credenciales/records', { center_id: ids.c1, data: { [cred.app.title_field]: 'Router zxqwv', [pw.key]: 'secretoZXQ' } }, { company: ids.company });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    assert.doesNotMatch((await db.get('SELECT search_text FROM records WHERE id = ?', c.body.id)).search_text, /secretoZXQ|enc:v1/);
  }
  // registros antiguos sin texto preparado: se siguen encontrando y se rellenan
  await db.run('UPDATE records SET search_text = NULL WHERE id = ?', r.body.id);
  assert.ok((await admin.call('GET', '/apps/recados/records?q=zxqwv', undefined, { company: ids.company })).body.rows.some((x) => x.id === r.body.id));
  await require('../server/search').backfill();
  assert.match((await db.get('SELECT search_text FROM records WHERE id = ?', r.body.id)).search_text, /zxqwv/);
  // global
  const g = (await admin.call('GET', '/apps/_search?q=zxqwv', undefined, { company: ids.company })).body;
  const rec = g.results.find((x) => x.app.key === 'recados');
  assert.ok(rec && rec.rows.some((x) => x.id === r.body.id && x.title === 'Avería zxqwv'));
  assert.equal((await admin.call('GET', '/apps/_search?q=z')).body.results.length, 0, 'mínimo 2 caracteres');
  // un usuario sin acceso a recados no lo ve
  const roles = (await admin.call('GET', '/admin/roles')).body.roles;
  const none = (await admin.call('POST', '/admin/roles', { name: 'Sin apps', permissions: [] })).body.id;
  await admin.call('POST', '/admin/users', { name: 'Nadie', email: 'nadie@test.com', password: 'nadiepass1', assignments: [{ company_id: ids.company, role_id: none }] });
  const n = client(); await n.login('nadie@test.com', 'nadiepass1');
  assert.deepEqual((await n.call('GET', '/apps/_search?q=zxqwv')).body.results, []);
  assert.ok(roles.length);
});

test('sin conexión: altas reenviadas sin duplicar y control de conflictos al modificar', async () => {
  const co = { company: ids.company };
  // alta con clave del navegador: si se reenvía, devuelve el mismo registro
  const body = { center_id: ids.c1, op_key: 'off_' + Date.now().toString(36) + 'abc', data: { titulo: 'Hecho sin red', estado: 'Pendiente', descripcion: 'uno' } };
  const a1 = await admin.call('POST', '/apps/recados/records', body, co);
  assert.equal(a1.status, 201, JSON.stringify(a1.body));
  const a2 = await admin.call('POST', '/apps/recados/records', body, co);
  assert.equal(a2.status, 200); assert.equal(a2.body.id, a1.body.id); assert.equal(a2.body.replayed, true);
  assert.equal(Number((await db.get("SELECT COUNT(*) n FROM records WHERE JSON_VALUE(data, '$.titulo') = 'Hecho sin red'")).n), 1);
  // otro usuario (aquí, el mismo en otra pestaña) cambia la descripción
  const base = { updated_at: a1.body.updated_at, values: { descripcion: 'uno', solicitante: null } };
  await new Promise((r) => setTimeout(r, 1100)); // updated_at va por segundos
  const other = await admin.call('PUT', `/apps/recados/records/${a1.body.id}`, { data: { descripcion: 'dos (otro)' } }, co);
  assert.equal(other.status, 200);
  // cambio en otro campo: se guarda sin problema (se combinan)
  const ok = await admin.call('PUT', `/apps/recados/records/${a1.body.id}`, { data: { solicitante: 'Ana' }, base: { updated_at: a1.body.updated_at, values: { solicitante: null } } }, co);
  assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.data.descripcion, 'dos (otro)'); assert.equal(ok.body.data.solicitante, 'Ana');
  // el mismo campo con otro valor: conflicto
  const cf = await admin.call('PUT', `/apps/recados/records/${a1.body.id}`, { data: { descripcion: 'tres (mío)' }, base }, co);
  assert.equal(cf.status, 409, JSON.stringify(cf.body));
  assert.equal(cf.body.conflict.fields.length, 1);
  assert.deepEqual(cf.body.conflict.fields[0], { key: 'descripcion', label: cf.body.conflict.fields[0].label, type: 'textarea', base: 'uno', theirs: 'dos (otro)', mine: 'tres (mío)' });
  assert.equal((await admin.call('GET', `/apps/recados/records/${a1.body.id}`, undefined, co)).body.data.descripcion, 'dos (otro)');
  // los dos han puesto lo mismo: no es conflicto
  assert.equal((await admin.call('PUT', `/apps/recados/records/${a1.body.id}`, { data: { descripcion: 'dos (otro)' }, base }, co)).status, 200);
  // quedarse con lo suyo
  const f = await admin.call('PUT', `/apps/recados/records/${a1.body.id}`, { data: { descripcion: 'tres (mío)' }, base, force: true }, co);
  assert.equal(f.status, 200); assert.equal(f.body.data.descripcion, 'tres (mío)');
  // con la fecha al día no se mira nada
  assert.equal((await admin.call('PUT', `/apps/recados/records/${a1.body.id}`, { data: { descripcion: 'cuatro' }, base: { updated_at: f.body.updated_at, values: { descripcion: 'otra cosa' } } }, co)).status, 200);
});

test('plantillas de impresión: validación, una sola por defecto, visibles en la app y borrado', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const rec = apps.find((a) => a.key === 'recados');
  const base = { page: { size: 'A4', orientation: 'portrait' }, elements: [
    { id: 'a1', type: 'text', x: 10, y: 10, w: 100, h: 10, text: 'Nº {{_number}} · {{titulo}}', size: 12, bold: true, color: '#ff0000' },
    { id: 'a2', type: 'field', field: 'titulo', x: 10, y: 25, w: 90, h: 12 },
    { id: 'a3', type: 'line', x: 10, y: 40, w: 190, h: 0.3 },
    { id: 'a4', type: 'signature', field: 'firma_del_cliente', x: 10, y: 50, w: 60, h: 25 },
    { id: 'zz', type: 'script', x: 0, y: 0 },
  ] };
  assert.equal((await admin.call('POST', `/admin/apps/${rec.id}/templates`, { name: '', config: base })).status, 400);
  const badField = { ...base, elements: [{ type: 'field', field: 'no_existe', x: 1, y: 1, w: 10, h: 10 }] };
  assert.equal((await admin.call('POST', `/admin/apps/${rec.id}/templates`, { name: 'Mala', config: badField })).status, 400);
  const badImg = { ...base, elements: [{ type: 'image', field: 'titulo', x: 1, y: 1, w: 10, h: 10 }] };
  assert.equal((await admin.call('POST', `/admin/apps/${rec.id}/templates`, { name: 'Mala', config: badImg })).status, 400);
  const t1 = await admin.call('POST', `/admin/apps/${rec.id}/templates`, { name: 'Parte cliente', config: base, is_default: true });
  assert.equal(t1.status, 201, JSON.stringify(t1.body));
  assert.equal(t1.body.config.elements.length, 4, 'el tipo desconocido se descarta');
  assert.equal(t1.body.config.elements[0].color, '#ff0000');
  // etiqueta a medida, horizontal; posiciones fuera de rango se ajustan
  const lab = await admin.call('POST', `/admin/apps/${rec.id}/templates`, { name: 'Etiqueta', is_default: true,
    config: { page: { size: 'custom', w: 100, h: 50, orientation: 'portrait' }, font: 'serif', elements: [{ type: 'text', text: '{{titulo}}', x: 5000, y: -50, w: 90, h: 10, size: 400 }] } });
  assert.equal(lab.status, 201);
  assert.deepEqual(lab.body.config.page, { size: 'custom', orientation: 'portrait', w: 100, h: 50 });
  assert.equal(lab.body.config.elements[0].x, 100); assert.equal(lab.body.config.elements[0].y, -10); assert.equal(lab.body.config.elements[0].size, 72);
  // solo una por defecto
  const own = (l) => l.filter((t) => t.name !== 'Certificado de donación'); // la del certificado viene con la instalación
  const list = own((await admin.call('GET', '/apps/recados/templates', undefined, { company: ids.company })).body);
  assert.equal(list.length, 2); assert.equal(list.filter((t) => t.is_default).length, 1); assert.equal(list[0].name, 'Etiqueta');
  const up = await admin.call('PUT', `/admin/templates/${t1.body.id}`, { name: 'Parte cliente v2', config: base, is_default: true });
  assert.equal(up.status, 200); assert.equal(up.body.name, 'Parte cliente v2');
  assert.equal((await admin.call('GET', `/admin/templates/${lab.body.id}`)).body.is_default, false);
  // subapartados: solo en la app principal
  const child = apps.find((a) => a.parent_app_id);
  if (child) assert.equal((await admin.call('POST', `/admin/apps/${child.id}/templates`, { name: 'X', config: base })).status, 400);
  assert.equal((await admin.call('DELETE', `/admin/templates/${lab.body.id}`)).status, 200);
  assert.equal(own((await admin.call('GET', '/apps/recados/templates', undefined, { company: ids.company })).body).length, 1);
  assert.equal((await admin.call('DELETE', `/admin/templates/${t1.body.id}`)).status, 200);
});

test('programa de fichas: pre-ingreso → dar ingreso (crea o actualiza la ficha), datos sensibles con permisos propios y consultas registradas', async () => {
  const A = (m, u, b) => admin.call(m, u, b, { company: ids.company });
  const apps = (await A('GET', '/admin/apps')).body;
  const byKey = Object.fromEntries(apps.map((a) => [a.key, a]));
  for (const k of ['preingresos', 'fichas', 'fichas_incidencias', 'fichas_autorizados', 'fichas_clinico', 'fichas_juridico', 'fichas_tratamientos', 'fichas_administraciones']) assert.ok(byKey[k], `falta ${k}`);
  assert.equal(byKey.fichas_clinico.own_perms, 1); assert.equal(byKey.fichas_clinico.audit_reads, 1);
  const roles = (await A('GET', '/admin/roles')).body.roles;
  for (const n of ['Fichas · Acogida', 'Fichas · Sanitario', 'Fichas · Jurídico', 'Fichas · Consulta', 'Fichas · Medicación']) assert.ok(roles.some((r) => r.name === n), `falta el rol ${n}`);
  // los roles genéricos no ven fichas
  const ed = roles.find((r) => r.name === 'Editor');
  assert.ok(!(await db.get('SELECT 1 x FROM role_permissions WHERE role_id = ? AND app_id = ? AND can_view = 1', ed.id, byKey.fichas.id)));
  // plantillas PDF instaladas
  for (const t of ['Baja voluntaria', 'Inventario de pertenencias']) assert.ok((await A('GET', '/apps/fichas_estancias/templates')).body.some((x) => x.name === t), t);
  assert.ok((await A('GET', '/apps/fichas/templates')).body.some((t) => t.name === 'Autorización a familiares'));

  // casas: datos maestros asignados a centros; el formulario solo admite las del centro
  // casas: su propio apartado (como los grupos de trabajo); la lista de los formularios se mantiene sola
  const casa1 = await A('POST', '/admin/houses', { center_id: ids.c2, name: 'Casa 1', region: 'Cantabria' });
  assert.equal(casa1.status, 201, JSON.stringify(casa1.body));
  assert.equal((await A('POST', '/admin/houses', { center_id: ids.c1, name: 'Casa Norte' })).status, 201);
  assert.equal((await A('POST', '/admin/houses', { center_id: 999999, name: 'Casa 2' })).status, 400, 'centro inexistente');
  assert.equal((await A('POST', '/admin/houses', { center_id: ids.c2, name: 'Casa 1' })).status, 409, 'repetida en el centro');
  assert.equal((await A('POST', '/admin/catalog/casa', { value: 'Casa X', parent: ids.c2 })).status, 400, 'ya no se dan de alta en las listas maestras');
  const tmpCasa = (await A('POST', '/admin/houses', { center_id: ids.c2, name: 'Casa Temporal' })).body;
  assert.equal((await A('DELETE', `/admin/houses/${tmpCasa.id}`)).status, 200);
  const casasC2 = (await A('GET', `/admin/catalog/casa?parent=${ids.c2}`)).body;
  assert.ok(casasC2.some((c) => c.value === 'Casa 1') && !casasC2.some((c) => c.value === 'Casa Norte'));
  // vademécum y municipios: listas grandes que se buscan al escribir
  const med = (await A('GET', '/apps/fichas_tratamientos/lookup/medicamento?q=diazepam')).body;
  assert.ok(med.length > 0 && med.every((m) => /diazepam/i.test(m)), JSON.stringify(med).slice(0, 200));
  const mun = (await A('GET', `/apps/fichas/lookup/ciudad_nacimiento?q=santander&parent=Cantabria`)).body;
  assert.ok(mun.includes('Santander'), JSON.stringify(mun));

  // pre-ingreso con datos incompletos (sin DNI) y campo condicional obligatorio solo si se muestra
  const p = await A('POST', '/apps/preingresos/records', { center_id: ids.c1, data: { fecha: '2026-12-01', nombre: 'Pedro', apellido1: 'Pérez', estado_civil: 'Soltero/a', derivacion: 'No' } });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  assert.equal((await A('PUT', `/apps/preingresos/records/${p.body.id}`, { data: { centro: ids.c2, casa: 'Casa Norte' } })).status, 400, 'casa de otro centro');
  const up = await A('PUT', `/apps/preingresos/records/${p.body.id}`, { data: { estado: 'Aprobado', centro: ids.c2, casa: 'Casa 1', fecha_ingreso: '2026-12-03', dni: '12345678Z' } });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  // dar ingreso: crea la ficha (solo datos de la persona) y abre su estancia en el centro y la casa asignados; el pre-ingreso queda Ingresado y enlazado
  let cv = await A('POST', `/apps/preingresos/records/${p.body.id}/convert/daringreso`, {});
  assert.equal(cv.status, 200, JSON.stringify(cv.body));
  assert.equal(cv.body.created, true);
  const ficha = (await A('GET', `/apps/fichas/records/${cv.body.id}`)).body;
  assert.equal(ficha.center_id, ids.c2); assert.equal(ficha.data.nombre, 'Pedro'); assert.equal(ficha.data.estado_civil, 'Soltero/a');
  const pre = (await A('GET', `/apps/preingresos/records/${p.body.id}`)).body;
  assert.equal(pre.data.estado, 'Ingresado'); assert.equal(Number(pre.data.ficha), cv.body.id);
  // cada ingreso es una estancia; la ficha muestra (sin dejar tocarlos) la situación, la casa y las fechas de la estancia actual
  const stays = async () => (await A('GET', `/apps/fichas_estancias/records?parent=${ficha.id}&sort=id&dir=asc`)).body.rows;
  const F = async () => (await A('GET', `/apps/fichas/records/${ficha.id}`)).body.data;
  let st = await stays();
  assert.equal(st.length, 1, JSON.stringify(st));
  assert.equal(st[0].data.fecha_ingreso, '2026-12-03'); assert.equal(st[0].data.casa, 'Casa 1'); assert.equal(st[0].data.situacion, 'En curso');
  assert.equal(st[0].data.etapa, 'En programa'); assert.equal(Number(st[0].data.centro), ids.c2);
  let fv = await F();
  assert.equal(fv.estado, 'En programa'); assert.equal(fv.casa, 'Casa 1'); assert.equal(fv.fecha_ingreso, '2026-12-03');
  const fm = (await A('GET', '/apps/fichas')).body;
  const ech = (fm.children || []).find((c) => c.key === 'fichas_estancias');
  assert.ok(ech && ech.episodes && ech.episodes.start === 'fecha_ingreso' && ech.episodes.end === 'fecha_baja', JSON.stringify(ech));
  // es el historial del expediente: no se puede desactivar (sin él no hay alta, baja ni expediente)
  assert.equal(ech.name, 'Ingresos y bajas');
  const offEst = await A('PUT', `/admin/apps/${byKey.fichas_estancias.id}`, { active: false });
  assert.equal(offEst.status, 400, JSON.stringify(offEst.body)); assert.match(offEst.body.error, /no se puede desactivar/i);
  assert.equal((await A('PUT', `/admin/apps/${byKey.fichas_estancias.id}`, { active: true, description: byKey.fichas_estancias.description })).status, 200);
  for (const k of ['casa', 'estado', 'fecha_ingreso', 'fecha_baja', 'tipo_baja']) {
    const f = fm.fields.find((x) => x.key === k);
    assert.ok(f && f.options.readonly && f.options.hidden, `${k}: se rellena desde la estancia`);
  }
  for (const k of ['via_acceso', 'pertenencias', 'baja_firma', 'voluntario_desde']) assert.ok(!fm.fields.some((x) => x.key === k), `${k} va en la estancia`);
  // lo que se mande a la ficha en esos campos se ignora
  assert.equal((await A('PUT', `/apps/fichas/records/${ficha.id}`, { data: { casa: 'Casa Norte', estado: 'Baja', fecha_baja: '2026-12-04' } })).status, 200);
  fv = await F(); assert.equal(fv.casa, 'Casa 1'); assert.equal(fv.estado, 'En programa'); assert.ok(!fv.fecha_baja);
  // la casa de la estancia tiene que ser del centro
  assert.equal((await A('PUT', `/apps/fichas_estancias/records/${st[0].id}`, { data: { casa: 'Casa Norte' } })).status, 400, 'casa de otro centro');
  // la lista dice cuántos ingresos tiene cada persona
  const lrow = (await A('GET', '/apps/fichas/records?size=200')).body.rows.find((r) => r.id === ficha.id);
  assert.equal(lrow.episodes, 1);
  // municipio ligado a la provincia
  assert.equal((await A('PUT', `/apps/fichas/records/${ficha.id}`, { data: { provincia_nacimiento: 'Cantabria', ciudad_nacimiento: 'Gijón' } })).status, 400);
  assert.equal((await A('PUT', `/apps/fichas/records/${ficha.id}`, { data: { provincia_nacimiento: 'Cantabria', ciudad_nacimiento: 'Santander' } })).status, 200);
  // solo pasar a otra empresa no: todo es de la misma asociación
  assert.equal(fm.app.no_company_move, 1);
  // con una estancia abierta no se le da otro ingreso: ni desde el pre-ingreso ni a mano
  const p1b = await A('POST', '/apps/preingresos/records', { center_id: ids.c1, data: { fecha: '2026-12-20', nombre: 'Pedro', apellido1: 'Pérez', dni: '12345678Z', estado: 'Aprobado', centro: ids.c2, fecha_ingreso: '2026-12-21' } });
  assert.equal((await A('POST', `/apps/preingresos/records/${p1b.body.id}/convert/daringreso`, {})).status, 409, 'ya está en programa');
  assert.equal((await A('POST', '/apps/fichas_estancias/records', { parent_id: ficha.id, data: { fecha_ingreso: '2026-12-22', situacion: 'En curso' } })).status, 409, 'una sola abierta');
  // pasa a voluntario y luego causa baja: todo en la estancia, y la ficha lo refleja
  assert.equal((await A('PUT', `/apps/fichas_estancias/records/${st[0].id}`, { data: { etapa: 'Voluntario', voluntario_desde: '2026-12-15' } })).status, 200);
  assert.equal((await F()).estado, 'Voluntario');
  const bj = await A('PUT', `/apps/fichas_estancias/records/${st[0].id}`, { data: { fecha_baja: '2027-01-10', hora_baja: '10:30', tipo_baja: 'Voluntaria' } });
  assert.equal(bj.status, 200, JSON.stringify(bj.body));
  assert.equal(bj.body.data.etapa, 'Baja'); assert.equal(bj.body.data.situacion, 'Finalizada', 'la fecha de baja la cierra');
  fv = await F();
  assert.equal(fv.estado, 'Baja'); assert.equal(fv.fecha_baja, '2027-01-10'); assert.equal(fv.tipo_baja, 'Voluntaria');
  // reingreso meses después: nuevo pre-ingreso con el mismo DNI → la misma ficha y otra estancia; la anterior queda como estaba
  const p2 = await A('POST', '/apps/preingresos/records', { center_id: ids.c1, data: { fecha: '2027-05-01', nombre: 'Pedro', apellido1: 'Pérez', dni: '12345678-z', estado_civil: 'Casado/a', estado: 'Aprobado', centro: ids.c1, casa: 'Casa Norte', fecha_ingreso: '2027-05-02' } });
  cv = await A('POST', `/apps/preingresos/records/${p2.body.id}/convert/daringreso`, {});
  assert.equal(cv.status, 200, JSON.stringify(cv.body));
  assert.equal(cv.body.created, false); assert.equal(cv.body.id, ficha.id);
  const f2 = (await A('GET', `/apps/fichas/records/${ficha.id}`)).body;
  assert.equal(f2.center_id, ids.c1); assert.equal(f2.data.casa, 'Casa Norte'); assert.equal(f2.data.fecha_ingreso, '2027-05-02');
  assert.equal(f2.data.estado_civil, 'Casado/a'); assert.equal(f2.data.estado, 'En programa');
  assert.ok(!f2.data.fecha_baja && !f2.data.tipo_baja, JSON.stringify(f2.data));
  st = await stays();
  assert.equal(st.length, 2, JSON.stringify(st.map((x) => x.data.fecha_ingreso)));
  assert.equal(st[0].data.fecha_ingreso, '2026-12-03'); assert.equal(st[0].data.fecha_baja, '2027-01-10'); assert.equal(st[0].data.casa, 'Casa 1');
  assert.equal(Number(st[0].data.centro), ids.c2, 'la anterior conserva su centro'); assert.equal(st[0].data.voluntario_desde, '2026-12-15');
  assert.equal(st[1].data.fecha_ingreso, '2027-05-02'); assert.ok(!st[1].data.fecha_baja); assert.equal(st[1].data.situacion, 'En curso');
  assert.equal(st[1].data.casa, 'Casa Norte'); assert.equal(Number(st[1].data.centro), ids.c1);
  assert.equal((await A('GET', '/apps/fichas/records?size=200')).body.rows.find((r) => r.id === ficha.id).episodes, 2);
  // traslado a otra sede: el destino lo acepta; cierra la estancia del origen (Traslado) y abre otra en el destino, sin casa
  const tr = await A('POST', `/apps/fichas/records/${ficha.id}/transfer`, { to_center: ids.c2 });
  assert.equal(tr.status, 201, JSON.stringify(tr.body));
  const ac = await A('POST', `/apps/fichas/transfers/${tr.body.id}/accept`, {});
  assert.equal(ac.status, 200, JSON.stringify(ac.body));
  const f3 = (await A('GET', `/apps/fichas/records/${ficha.id}`)).body;
  assert.equal(f3.center_id, ids.c2); assert.equal(f3.data.estado, 'En programa'); assert.ok(!f3.data.casa);
  st = await stays();
  assert.equal(st.length, 3);
  assert.equal(st[1].data.tipo_baja, 'Traslado'); assert.equal(st[1].data.situacion, 'Finalizada'); assert.equal(Number(st[1].data.traslado_centro), ids.c2);
  assert.equal(st[2].data.situacion, 'En curso'); assert.equal(Number(st[2].data.centro), ids.c2); assert.ok(!st[2].data.casa);
  assert.equal(st.filter((x) => x.data.situacion === 'En curso').length, 1, 'una sola en curso');
  const stayNow = st[2].id;

  // tratamientos: «Finalizado» solo cuando llega la fecha «Hasta», no al apuntarla
  const { todayLocal, tick: dateTick } = require('../server/datestatus');
  const dayOff = (n) => { const d = new Date(todayLocal() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const medTr = (await A('GET', '/apps/fichas_tratamientos/lookup/medicamento?q=diazepam')).body[0];
  const t1 = await A('POST', '/apps/fichas_tratamientos/records', { parent_id: ficha.id, data: { medicamento: medTr, dosis: '5 mg', fecha_inicio: todayLocal(), fecha_fin: dayOff(10) } });
  assert.equal(t1.status, 201, JSON.stringify(t1.body)); assert.equal(t1.body.data.situacion, 'En curso', 'con fecha futura sigue en curso');
  const t2 = await A('POST', '/apps/fichas_tratamientos/records', { parent_id: ficha.id, data: { medicamento: medTr, dosis: '5 mg', fecha_inicio: dayOff(-10), fecha_fin: dayOff(-1) } });
  assert.equal(t2.body.data.situacion, 'Finalizado', 'con fecha pasada, finalizado');
  assert.equal((await A('PUT', `/apps/fichas_tratamientos/records/${t2.body.id}`, { data: { fecha_fin: dayOff(5) } })).body.data.situacion, 'En curso', 'si se alarga, vuelve a en curso');
  // cuando llega el día, pasa solo (sin abrirlo)
  await db.run("UPDATE records SET data = JSON_SET(data, '$.fecha_fin', ?) WHERE id = ?", dayOff(0), t1.body.id);
  await dateTick();
  assert.equal((await A('GET', `/apps/fichas_tratamientos/records/${t1.body.id}`)).body.data.situacion, 'Finalizado');

  // datos sensibles: Acogida no ve el curso clínico; Sanitario sí, y cada consulta queda registrada
  const rid = (n) => roles.find((r) => r.name === n).id;
  await A('POST', '/admin/users', { name: 'Acogida', email: 'acogida@test.com', password: 'acogida1234', assignments: [{ company_id: ids.company, role_id: rid('Fichas · Acogida') }] });
  await A('POST', '/admin/users', { name: 'Sanitaria', email: 'sanitaria@test.com', password: 'sanitaria1234', assignments: [{ company_id: ids.company, role_id: rid('Fichas · Sanitario') }] });
  const acog = client(); await acog.login('acogida@test.com', 'acogida1234');
  const san = client(); await san.login('sanitaria@test.com', 'sanitaria1234');
  const cl = await san.call('POST', '/apps/fichas_clinico/records', { parent_id: ficha.id, data: { fecha: '2027-05-03', adicciones: ['Cocaína', 'Alcohol'], alergia_medicamentos: 'Sí', alergia_medicamentos_cual: 'Penicilina' } });
  assert.equal(cl.status, 201, JSON.stringify(cl.body));
  assert.equal((await acog.call('GET', `/apps/fichas_clinico/records/${cl.body.id}`)).status, 403);
  assert.equal((await acog.call('POST', '/apps/fichas_clinico/records', { parent_id: ficha.id, data: { fecha: '2027-05-03' } })).status, 403);
  const accMeta = (await acog.call('GET', '/apps/fichas')).body;
  assert.ok(!(accMeta.children || []).some((c) => c.key === 'fichas_clinico'), 'Acogida no ve el apartado clínico');
  assert.ok((accMeta.children || []).some((c) => c.key === 'fichas_incidencias'));
  assert.equal((await acog.call('GET', `/apps/fichas/records/${ficha.id}`)).status, 200, 'Acogida ve la ficha');
  assert.equal((await san.call('PUT', `/apps/fichas/records/${ficha.id}`, { data: { casa: 'X' } })).status, 403, 'Sanitario solo consulta la ficha');
  assert.equal((await san.call('GET', `/apps/fichas_clinico/records/${cl.body.id}`)).status, 200);
  const raw = await fetch(`${base}/api/apps/fichas_clinico/records/${cl.body.id}`, { headers: { 'X-Requested-With': 'erp', cookie: san.cookie() } });
  assert.equal(raw.headers.get('x-erp-sensitive'), '1', 'sin copia sin conexión'); assert.equal(raw.headers.get('cache-control'), 'no-store');
  const au = (await A('GET', `/admin/audit?q=${encodeURIComponent('Consulta de Curso clínico')}`)).body;
  assert.ok(au.rows.some((r) => r.action === 'view' && r.user_name === 'Sanitaria'), 'la consulta queda en la auditoría');
  // el jurídico tampoco lo ve Sanitario
  assert.equal((await san.call('POST', '/apps/fichas_juridico/records', { parent_id: ficha.id, data: { fecha: '2027-05-03' } })).status, 403);

  // informes exhaustivos: condiciones por edad, nacionalidad, sexo, comunidad del centro y datos del curso clínico
  assert.equal((await A('PUT', `/apps/fichas/records/${ficha.id}`, { data: { sexo: 'Hombre', fecha_nacimiento: '1950-03-01', nacionalidad: 'Marruecos' } })).status, 200);
  const n = async (qs, who = A) => { const r = await who('GET', `/apps/fichas/records?${qs}`); return r.status === 200 ? r.body.rows.filter((x) => x.id === ficha.id).length : r.status; };
  assert.equal(await n('f_fecha_nacimiento__agemin=65'), 1);
  assert.equal(await n('f_fecha_nacimiento__agemax=30'), 0);
  assert.equal(await n(`f_nacionalidad__not=${encodeURIComponent('España')}`), 1);
  assert.equal(await n('f_nacionalidad__in=Francia|Marruecos'), 1);
  assert.equal(await n('f_sexo=Mujer'), 0);
  assert.equal(await n('f_sexo__empty=0'), 1);
  assert.equal(await n(`c.fichas_clinico.adicciones=${encodeURIComponent('Cocaína')}`), 1);
  assert.equal(await n('c.fichas_clinico.adicciones=Heroína'), 0);
  assert.equal(await n(`c.fichas_clinico.adicciones__hasnot=${encodeURIComponent('Cocaína')}`), 0);
  assert.equal(await n(`c.fichas_clinico.adicciones=${encodeURIComponent('Cocaína')}`, (m, u) => acog.call(m, u)), 403, 'sin acceso al curso clínico no se filtra por él');
  // la comunidad autónoma es la de su casa
  assert.equal((await A('PUT', `/apps/fichas_estancias/records/${stayNow}`, { data: { casa: 'Casa 1' } })).status, 200);
  assert.equal(await n('region=Cantabria'), 1);
  assert.equal(await n('region=Galicia'), 0);
  const cv2 = (await A('GET', `/apps/fichas/records?child_vals=fichas_clinico.adicciones&f_dni=12345678Z`)).body.rows[0];
  assert.deepEqual(cv2.child_vals['fichas_clinico.adicciones'].sort(), ['Alcohol', 'Cocaína']);
  assert.equal(cv2.region, 'Cantabria');
  assert.equal((await acog.call('GET', '/apps/fichas/records?child_vals=fichas_clinico.adicciones')).status, 403);
  // buscar la ficha desde el pre-ingreso por DNI escrito de cualquier forma (el buscador quita puntos y guiones)
  assert.deepEqual((await A('GET', '/apps/preingresos')).body.link_apps.ficha.doc_fields, ['dni']);
  assert.ok((await A('GET', '/apps/fichas/records?q=12345678z')).body.rows.some((r) => r.id === ficha.id));
  // al vincular la ficha en un pre-ingreso nuevo se ve su último ingreso y se recuperan sus datos personales
  const lk = (await A('GET', `/apps/preingresos/link/ficha/${ficha.id}`)).body;
  assert.equal(lk.history && lk.history.rows.length, 3, JSON.stringify(lk.history));
  assert.ok(lk.show.some((x) => x.label === 'DNI / NIE / Pasaporte' && x.value), JSON.stringify(lk.show));
  assert.equal(lk.fill.fecha_nacimiento, '1950-03-01'); assert.equal(lk.fill.nacionalidad, 'Marruecos'); assert.ok(!('fecha_ingreso' in lk.fill));
  // renombrar una casa la cambia en los registros; cerrarla deja de ofrecerla
  assert.equal((await A('PUT', `/admin/houses/${casa1.body.id}`, { name: 'Casa Uno' })).status, 200);
  assert.equal((await A('GET', `/apps/fichas/records/${ficha.id}`)).body.data.casa, 'Casa Uno');
  assert.equal(await n('region=Cantabria'), 1);
  // los informes guardan sus condiciones y se agrupan por edad, comunidad o datos del curso clínico
  const rep = await A('POST', `/admin/apps/${byKey.fichas.id}/reports`, { name: 'Prueba consumos', config: { kind: 'summary', metrics: [{ fn: 'count' }], rows_by: 'child:fichas_clinico.adicciones', cols_by: 'age:fecha_nacimiento',
    filters: [{ t: 'sexo', op: 'eq', v: 'Hombre' }, { t: 'fichas_clinico.adicciones', op: 'has', v: 'Alcohol' }, { t: '_region', op: 'eq', v: 'Cantabria' }, { t: 'x; DROP', op: 'eq', v: '1' }] } });
  assert.equal(rep.status, 201, JSON.stringify(rep.body));
  assert.equal(rep.body.config.filters.length, 3); assert.equal(rep.body.config.rows_by, 'child:fichas_clinico.adicciones');
  const fr = (await A('GET', '/apps/fichas/reports')).body.map((r) => r.name);
  for (const nm of ['Resumen por nacionalidad', 'Resumen por consumos', 'Personas de 65 años o más', 'Mujeres en programa']) assert.ok(fr.includes(nm), `falta el informe ${nm}`);

  // inicio por programa: quien ve las fichas recibe sus paneles; los totales admiten condiciones y desglose por comunidad
  const srcs = (await A('GET', '/apps/_home/sources')).body;
  const fsrc = srcs.find((x) => x.key === 'fichas');
  assert.ok(fsrc.home.some((w) => w.type === 'kpi' && w.group_by === 'casa'), 'paneles por defecto de Fichas');
  assert.ok((await acog.call('GET', '/apps/_home/sources')).body.find((x) => x.key === 'fichas').home.length, 'también para Acogida');
  const kpi = async (w, who = A) => (await who('POST', '/apps/_home/kpi', { app: 'fichas', metric: 'count', ...w })).body;
  assert.equal((await kpi({ conds: [{ t: 'fecha_nacimiento', op: 'agemin', v: '65' }, { t: 'nacionalidad', op: 'eq', v: 'Marruecos' }] })).value, 1);
  assert.equal((await kpi({ conds: [{ t: 'nacionalidad', op: 'eq', v: 'Francia' }] })).value, 0);
  assert.equal((await kpi({ conds: [{ t: '_region', op: 'eq', v: 'Cantabria' }] })).value, 1);
  assert.equal((await kpi({ conds: [{ t: 'fichas_clinico.adicciones', op: 'has', v: 'Cocaína' }] })).value, 1);
  const byRegion = await kpi({ group_by: '_region' });
  assert.ok(byRegion.groups.some((g) => g.label === 'Cantabria' && g.value === 1), JSON.stringify(byRegion.groups));
  assert.equal((await A('POST', '/apps/_home/kpi', { app: 'fichas', conds: [{ t: 'fichas_clinico.adicciones', op: 'has', v: 'Cocaína' }] })).status, 200);
  assert.equal((await acog.call('POST', '/apps/_home/kpi', { app: 'fichas', conds: [{ t: 'fichas_clinico.adicciones', op: 'has', v: 'Cocaína' }] })).status, 403);
  // panel de lista y paneles guardados como inicio de un programa (solo el super admin)
  const hw = (await A('PUT', '/apps/_home', { widgets: [{ type: 'list', app: 'fichas', conds: [{ t: 'casa', op: 'eq', v: 'Casa 1' }, { t: 'bad key', op: 'eq', v: 'x' }], columns: ['nombre', 'casa', 'x y'], limit: 500 }] })).body.widgets[0];
  assert.equal(hw.type, 'list'); assert.equal(hw.conds.length, 1); assert.deepEqual(hw.columns, ['nombre', 'casa']); assert.equal(hw.limit, 50);
  assert.equal((await acog.call('PUT', '/apps/_home/app-default', { app: 'fichas', widgets: [] })).status, 403);
  const pd = await A('PUT', '/apps/_home/app-default', { app: 'fichas', widgets: [{ type: 'kpi', app: 'fichas', metric: 'count', group_by: 'casa', title: 'Mi panel' }] });
  assert.equal(pd.status, 200);
  assert.equal((await acog.call('GET', '/apps/_home/sources')).body.find((x) => x.key === 'fichas').home[0].title, 'Mi panel');
  // importar desde un libro con varias hojas: se usa la que se llama como la app, y cada línea va a su ficha por el DNI
  // (escrito con puntos y guion)
  const ExcelJS = require('exceljs');
  const wbk = new ExcelJS.Workbook();
  wbk.addWorksheet('Léeme').addRow(['Instrucciones']);
  const wsI = wbk.addWorksheet('Incidencias');
  wsI.addRow(['Fichas', 'Fecha', 'Tipo', 'Resumen']);
  wsI.addRow(['12.345.678-z', new Date(Date.UTC(2027, 0, 5)), 'Convivencia', 'Discusión en el comedor']);
  const fd = new FormData(); fd.append('file', new Blob([await wbk.xlsx.writeBuffer()]), 'libro.xlsx');
  const ip = await admin.call('POST', '/apps/fichas_incidencias/import/preview', undefined, { form: fd, company: ids.company });
  assert.equal(ip.status, 200); assert.equal(ip.body.total, 1); assert.equal(ip.body.mapping[0], '_parent');
  const ic = await A('POST', '/apps/fichas_incidencias/import/commit', { token: ip.body.token, mapping: ip.body.mapping });
  assert.equal(ic.body.created, 1, JSON.stringify(ic.body));
  const inc = (await A('GET', `/apps/fichas_incidencias/records?parent=${ficha.id}`)).body.rows;
  assert.ok(inc.some((r) => r.data.resumen === 'Discusión en el comedor'));

  // importar fichas con fotos: un fichero exportado antes (dos columnas «Estado»: la del campo y la del registro),
  // un valor fuera de la lista que se empareja, la foto por su nombre en la columna o, si no viene, por el DNI
  {
    const csv = 'Nombre;Primer apellido;DNI / NIE / Pasaporte;Estado;Sexo;Foto;Creado;Estado\n'
      + 'Pepe;Ruiz;11111111H;En programa;Varón;pepe.jpg;2026-01-01;Activo\n'
      + 'Luisa;Mora;22222222J;En programa;Mujer;;2026-01-01;Activo\n'
      + 'Ana;Sanz;33333333P;En programa;Mujer;no-esta.jpg;2026-01-01;Activo\n';
    const fd1 = new FormData(); fd1.append('file', new Blob([csv]), 'fichas.csv');
    const pv = await admin.call('POST', '/apps/fichas/import/preview', undefined, { form: fd1, company: ids.company });
    assert.equal(pv.status, 200, JSON.stringify(pv.body));
    assert.deepEqual(pv.body.mapping, ['nombre', 'apellido1', 'dni', 'estado', 'sexo', 'foto', '', ''], 'la 2ª «Estado» y «Creado» no se importan');
    assert.ok(pv.body.distinct[4].includes('Varón'));
    assert.deepEqual(pv.body.targets.find((t) => t.key === 'sexo').choices, ['Hombre', 'Mujer']);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    const fd2 = new FormData(); fd2.append('token', pv.body.token);
    fd2.append('files', new Blob([png], { type: 'image/png' }), 'Pepe.JPG');
    fd2.append('files', new Blob([png], { type: 'image/png' }), '22222222J.png');
    fd2.append('files', new Blob(['MZ']), 'virus.exe');
    const up = await admin.call('POST', '/apps/fichas/import/files', undefined, { form: fd2, company: ids.company });
    assert.equal(up.status, 200, JSON.stringify(up.body)); assert.equal(up.body.total, 2); assert.deepEqual(up.body.rejected, ['virus.exe']);
    const base = { token: pv.body.token, mapping: pv.body.mapping, default_center: ids.c2, photo_match: 'dni' };
    const sim = (await A('POST', '/apps/fichas/import/commit', { ...base, dry_run: true })).body;
    assert.ok(sim.errors.some((e) => /Fila 2: Sexo: "Varón" no está entre las opciones/.test(e)), JSON.stringify(sim));
    const ok = (await A('POST', '/apps/fichas/import/commit', { ...base, value_map: { sexo: { 'Varón': 'Hombre' } } })).body;
    assert.equal(ok.created, 2, JSON.stringify(ok)); assert.equal(ok.photos, 2);
    assert.deepEqual(ok.errors, ['Fila 4: Foto: no está «no-esta.jpg» entre las fotos y archivos subidos']);
    const rows = (await A('GET', '/apps/fichas/records?size=200')).body.rows;
    const pepe = rows.find((r) => r.data.nombre === 'Pepe' && r.data.apellido1 === 'Ruiz');
    const luisa = rows.find((r) => r.data.nombre === 'Luisa' && r.data.apellido1 === 'Mora');
    assert.equal(pepe.data.sexo, 'Hombre');
    const full = (await A('GET', `/apps/fichas/records/${pepe.id}`)).body;
    assert.equal(full.data.foto.length, 1); assert.equal(full.data.foto[0].name, 'Pepe.JPG');
    assert.equal((await A('GET', `/apps/fichas/records/${luisa.id}`)).body.data.foto[0].name, '22222222J.png', 'por el DNI');
    const img = await admin.call('GET', `/apps/fichas/records/${pepe.id}/files/${full.data.foto[0].id}`, undefined, { company: ids.company });
    assert.equal(img.status, 200);
    // la importación ya no existe: los archivos temporales se han borrado
    assert.equal((await admin.call('POST', '/apps/fichas/import/files', undefined, { form: fd2, company: ids.company })).status, 400);
    for (const r of [pepe, luisa]) await A('DELETE', `/apps/fichas/records/${r.id}`);
  }

  // permisos por casa: Lucía tiene el rol de Acogida solo en «Casa Uno» (centro c2): ve y da de alta solo personas de esa casa
  const otraCasa = (await A('POST', '/admin/houses', { center_id: ids.c2, name: 'Casa Sur' })).body;
  const otra = (await A('POST', '/apps/fichas/records', { center_id: ids.c2, data: { nombre: 'Rosa', apellido1: 'Gil' } })).body;
  assert.equal((await A('POST', '/apps/fichas_estancias/records', { parent_id: otra.id, data: { fecha_ingreso: '2027-01-05', situacion: 'En curso', centro: ids.c2, casa: 'Casa Sur' } })).status, 201);
  await A('POST', '/apps/fichas_incidencias/records', { parent_id: otra.id, data: { fecha: '2027-01-06', resumen: 'Otra casa' } });
  const uLucia = await A('POST', '/admin/users', { name: 'Lucía', email: 'lucia@test.com', password: 'lucia12345',
    assignments: [{ company_id: ids.company, role_id: rid('Fichas · Acogida'), house_id: casa1.body.id }] });
  assert.equal(uLucia.status, 201, JSON.stringify(uLucia.body));
  const asg = (await A('GET', '/admin/users')).body.find((u) => u.email === 'lucia@test.com').assignments[0];
  assert.equal(asg.center_id, ids.c2, 'la asignación va al centro de la casa'); assert.equal(asg.house_name, 'Casa Uno');
  const lu = client(); await lu.login('lucia@test.com', 'lucia12345');
  const L = (m, u, b) => lu.call(m, u, b, { company: ids.company });
  const lrows = (await L('GET', '/apps/fichas/records?size=100')).body.rows;
  assert.ok(lrows.some((r) => r.id === ficha.id), 've su casa'); assert.ok(!lrows.some((r) => r.id === otra.id), 'no ve otra casa');
  assert.equal((await L('GET', `/apps/fichas/records/${otra.id}`)).status, 403);
  // sus subapartados siguen la casa de la ficha
  assert.ok((await L('GET', `/apps/fichas_incidencias/records?parent=${ficha.id}`)).body.rows.length >= 1);
  assert.equal((await L('POST', '/apps/fichas_incidencias/records', { parent_id: otra.id, data: { fecha: '2027-01-07', resumen: 'x' } })).status, 403);
  // el formulario le ofrece solo su casa; no puede dar de alta ni pasar a otra casa
  const lmeta = (await L('GET', '/apps/fichas')).body;
  assert.deepEqual(lmeta.centers.find((c) => c.id === ids.c2).houses.create, ['Casa Uno']);
  assert.equal((await L('POST', '/apps/fichas/records', { center_id: ids.c2, data: { nombre: 'Juan', apellido1: 'Sol', casa: 'Casa Sur' } })).status, 403);
  const sinCasa = await L('POST', '/apps/fichas/records', { center_id: ids.c2, data: { nombre: 'Ana', apellido1: 'Mar' } });
  assert.equal(sinCasa.status, 201, 'sin decir casa, nace en la suya'); assert.equal(sinCasa.body.data.casa, 'Casa Uno');
  assert.equal((await L('POST', '/apps/fichas/records', { center_id: ids.c2, data: { nombre: 'Juan', apellido1: 'Sol', casa: 'Casa Uno' } })).status, 201);
  // la ficha nace en su casa; su estancia no puede llevarla a otra
  const juan = (await L('GET', '/apps/fichas/records?q=Sol')).body.rows[0];
  assert.equal(juan.data.casa, 'Casa Uno');
  assert.equal((await L('POST', '/apps/fichas_estancias/records', { parent_id: juan.id, data: { fecha_ingreso: '2027-01-08', situacion: 'En curso', centro: ids.c2, casa: 'Casa Sur' } })).status, 403);
  assert.equal((await L('POST', '/apps/fichas_estancias/records', { parent_id: juan.id, data: { fecha_ingreso: '2027-01-08', situacion: 'En curso', centro: ids.c2, casa: 'Casa Uno' } })).status, 201);
  assert.equal((await L('PUT', `/apps/fichas_estancias/records/${stayNow}`, { data: { casa: 'Casa Sur' } })).status, 403);
  assert.equal((await L('PUT', `/apps/fichas/records/${ficha.id}`, { data: { telefono2: '612345678' } })).status, 200);
  // al renombrar la casa, el permiso la sigue
  assert.equal((await A('PUT', `/admin/houses/${casa1.body.id}`, { name: 'Casa Primera' })).status, 200);
  assert.ok((await L('GET', '/apps/fichas/records?size=100')).body.rows.some((r) => r.id === ficha.id));
  assert.equal(otraCasa.name, 'Casa Sur');
  // en los pre-ingresos (la casa aún no está decidida) su permiso vale para el centro de su casa
  assert.equal((await L('POST', '/apps/preingresos/records', { center_id: ids.c2, data: { fecha: '2027-02-01', nombre: 'Ana', apellido1: 'Paz' } })).status, 201);
});

test('lectura de documentos con la cámara: servicio opcional, permiso por rol, sin guardar datos en la auditoría', async () => {
  const http = require('http');
  const { checkDigit } = require('../server/mrz');
  const ocr = require('../server/ocr');
  const A = (m, u, b, o = {}) => admin.call(m, u, b, o);
  const form = () => { const f = new FormData(); f.append('imagen', new Blob([Buffer.from('fake-jpeg')], { type: 'image/jpeg' }), 'doc.jpg'); return f; };
  // sin servicio: el botón no se ofrece y la lectura responde 503
  process.env.OCR_URL = 'http://127.0.0.1:1'; ocr.reset();
  await ocr.availableNow();
  assert.equal((await A('GET', '/apps/fichas')).body.ocr, false);
  assert.equal((await A('POST', '/apps/fichas/ocr/documento', undefined, { form: form() })).status, 503);
  // las fichas tienen dónde guardar la copia en PDF del documento leído (y la migración no lo duplica)
  const fileFields = (await A('GET', '/apps/fichas')).body.fields.filter((f) => f.type === 'file');
  assert.ok(fileFields.some((f) => f.key === 'documentos_archivos'));
  assert.equal(await require('../server/dnifrente').ensureFichasCopias(), null);
  // servicio falso que «lee» un DNI
  const l1 = 'IDESPBAA000589' + checkDigit('BAA000589') + '99999999R<<<<<<';
  const l2b = '800101' + checkDigit('800101') + 'F' + '310602' + checkDigit('310602') + 'ESP<<<<<<<<<<<';
  const l2 = l2b + checkDigit(l1.slice(5, 30) + l2b.slice(0, 7) + l2b.slice(8, 15) + l2b.slice(18, 29));
  let got = 0;
  const fake = http.createServer((req, res) => {
    let n = 0; req.on('data', (c) => { n += c.length; }); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/salud') return res.end(JSON.stringify({ ok: true }));
      got = n;
      res.end(JSON.stringify({ lineas: [{ t: 'DOMICILIO C MAYOR 1' }, { t: l1 }, { t: l2 }, { t: 'ESPANOLA<ESPANOLA<<CARMEN<<<<<' }], ms: 5 }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  process.env.OCR_URL = `http://127.0.0.1:${fake.address().port}`; ocr.reset();
  try {
    await ocr.availableNow();
    assert.equal((await A('GET', '/apps/fichas')).body.ocr, true);
    const r = await A('POST', '/apps/fichas/ocr/documento', undefined, { form: form() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(got > 0, 'la foto llega al servicio');
    assert.equal(r.body.found, true); assert.equal(r.body.doc.doc_value, '99999999R'); assert.equal(r.body.doc.nombre, 'Carmen');
    assert.equal(r.body.doc.fecha_nacimiento, '1980-01-01'); assert.equal(r.body.doc.ok, true);
    assert.ok(!('numero_soporte' in r.body.doc), 'no se devuelve lo que no hace falta');
    // auditoría: que se leyó y de qué tipo, nunca los datos
    const au = (await A('GET', '/admin/audit?q=' + encodeURIComponent('Lectura de documento'))).body;
    const rows = au.rows || au;
    assert.ok(rows.some((x) => x.action === 'ocr' && /DNI/.test(x.summary)));
    assert.ok(!JSON.stringify(rows).includes('99999999R') && !JSON.stringify(rows).includes('Carmen'));
    // permiso por rol: Acogida (crea y edita fichas) puede; Sanitario (solo ve fichas) no
    const acog = client(); await acog.login('acogida@test.com', 'acogida1234');
    assert.equal((await acog.call('GET', '/apps/fichas')).body.ocr, true);
    assert.equal((await acog.call('POST', '/apps/fichas/ocr/documento', undefined, { form: form() })).status, 200);
    const san = client(); await san.login('sanitaria@test.com', 'sanitaria1234');
    assert.equal((await san.call('GET', '/apps/fichas')).body.ocr, false);
    assert.equal((await san.call('POST', '/apps/fichas/ocr/documento', undefined, { form: form() })).status, 403);
    // sin foto
    assert.equal((await A('POST', '/apps/fichas/ocr/documento', undefined, { form: new FormData() })).status, 400);
  } finally { fake.close(); delete process.env.OCR_URL; ocr.reset(); }
});

test('facturas: preparar Gastos (campos, Proveedores), leer factura y dar de alta el proveedor como un cliente', async () => {
  const http = require('http');
  const ocr = require('../server/ocr');
  const A = (m, u, b, o = {}) => admin.call(m, u, b, { company: ids.company, ...o });
  // una app de gastos sencilla, como la de partida
  const g = (await A('POST', '/admin/apps', { key: 'gastos', name: 'Gastos', icon: '💶' })).body;
  for (const f of [{ label: 'Fecha', key: 'fecha', type: 'date' }, { label: 'Concepto', key: 'concepto', type: 'text' }, { label: 'Importe (€)', key: 'importe', type: 'decimal' }]) {
    assert.equal((await A('POST', `/admin/apps/${g.id}/fields`, f)).status, 201);
  }
  const st = await A('POST', `/admin/apps/${g.id}/invoice-setup`);
  assert.equal(st.status, 200, JSON.stringify(st.body));
  assert.equal(st.body.providers_created, false, 'Proveedores ya viene instalada');
  assert.deepEqual(st.body.map, { proveedor: 'proveedor', nif: 'nif_proveedor', numero: 'num_factura', fecha: 'fecha', base: 'base_imponible', iva: 'cuota_iva', total: 'importe', concepto: 'concepto', archivo: 'factura' });
  assert.equal((await A('POST', `/admin/apps/${g.id}/invoice-setup`)).body.added.length, 0, 'se puede repetir sin duplicar');
  const apps = (await A('GET', '/admin/apps')).body;
  const ga = apps.find((x) => x.key === 'gastos');
  assert.equal(JSON.parse(ga.client_sync).app, 'proveedores');
  assert.ok(apps.some((x) => x.key === 'proveedores'));
  // servicio falso que «lee» una factura
  const fake = http.createServer((req, res) => {
    req.resume(); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/salud') return res.end(JSON.stringify({ ok: true }));
      const rows = ['TALLERES HERMANOS GARCÍA, S.L.', 'CIF: B12345674', 'Nº factura: F2026-0147', 'Fecha: 03/12/2026', 'Base imponible 200,90 €', 'IVA 21% 42,19 €', 'TOTAL FACTURA 243,09 €'];
      res.end(JSON.stringify({ lineas: rows.map((t, i) => ({ t, c: 1, b: [0, i, 0, 0] })), qr: [], fuente: 'pdf', ms: 3 }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  process.env.OCR_URL = `http://127.0.0.1:${fake.address().port}`; ocr.reset();
  const form = () => { const f = new FormData(); f.append('imagen', new Blob([Buffer.from('%PDF-1.4 falso')], { type: 'application/pdf' }), 'f.pdf'); return f; };
  try {
    const r1 = await A('POST', '/apps/gastos/ocr/factura', undefined, { form: form() });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.equal(r1.body.invoice.nif, 'B12345674'); assert.equal(r1.body.invoice.total, 243.09); assert.equal(r1.body.provider, null);
    assert.equal(r1.body.map.total, 'importe');
    // en una app sin lectura de facturas no se puede
    assert.equal((await A('POST', '/apps/fichas/ocr/factura', undefined, { form: form() })).status, 400);
    // gasto nuevo con ese proveedor: no existe → se guarda como proveedor (igual que los clientes)
    const data = { nombre: 'Neumáticos', fecha: '2026-12-03', proveedor: 'Talleres Hermanos García, S.L.', nif_proveedor: 'B12345674', num_factura: 'F2026-0147', importe: 243.09 };
    const mt = (await A('POST', '/apps/gastos/client-match', { data, center_id: ids.c1 })).body;
    assert.equal(mt.applies, true); assert.equal(mt.exists, false);
    const sv = await A('POST', '/apps/gastos/records', { center_id: ids.c1, data, save_client: true });
    assert.equal(sv.status, 201, JSON.stringify(sv.body));
    // pantalla de Gastos: cifras del mes y del año, IVA y proveedor principal (con el año en curso)
    const y0 = new Date().toISOString().slice(0, 10);
    assert.equal((await A('POST', '/apps/gastos/records', { center_id: ids.c1, data: { ...data, nombre: 'Hoy', fecha: y0, num_factura: 'HOY-1', importe: 100, cuota_iva: 17.36 } })).status, 201);
    const gb = (await A('GET', '/apps/gastos/board')).body;
    assert.equal(gb.kind, 'gastos'); assert.ok(gb.month.total >= 100); assert.ok(gb.year.n >= 1); assert.ok(gb.year.iva >= 17.36);
    assert.match(gb.top.name, /García/); assert.ok(gb.no_file >= 1, 'sin la factura adjunta');
    assert.equal(sv.body.client.status, 'created');
    const provs = (await A('GET', '/apps/proveedores/records?size=50')).body.rows;
    assert.ok(provs.some((p) => p.data.dni === 'B12345674' && /García/.test(p.data.nombre)));
    // segunda factura del mismo proveedor: se reconoce por su NIF
    const r2 = (await A('POST', '/apps/gastos/ocr/factura', undefined, { form: form() })).body;
    assert.ok(r2.provider && /García/.test(r2.provider.nombre));
    const au = (await A('GET', '/admin/audit?q=' + encodeURIComponent('Lectura de factura'))).body;
    const rows = au.rows || au;
    assert.ok(rows.some((x) => x.action === 'ocr' && /proveedor ya existente/.test(x.summary)));
    assert.ok(!JSON.stringify(rows).includes('243'), 'la auditoría no guarda importes');
    assert.equal(r1.body.invoice.contacto.telefono, '', 'sin teléfono en esta factura');
    // en Proveedores también se lee la factura (para dar de alta el proveedor desde ella)
    const pa = (await A('GET', '/admin/apps')).body.find((x) => x.key === 'proveedores');
    assert.equal(JSON.parse(pa.doc_reader).kind, 'supplier');
    const rp = await A('POST', '/apps/proveedores/ocr/factura', undefined, { form: form() });
    assert.equal(rp.status, 200, JSON.stringify(rp.body));
    assert.ok(rp.body.provider && /García/.test(rp.body.provider.nombre), 'avisa de que ya existe');
    // alta automática desde Gastos al leer la factura de un proveedor nuevo (y sin duplicar)
    const nw = await A('POST', '/apps/gastos/ocr/proveedor', { nombre: 'Suministros Álamo, S.A.', nif: 'A58818501', telefono: '916 123 456', direccion: 'Polígono Las Nieves, 28935 Móstoles', center_id: ids.c1 });
    assert.equal(nw.status, 200, JSON.stringify(nw.body)); assert.equal(nw.body.status, 'created');
    const again = await A('POST', '/apps/gastos/ocr/proveedor', { nombre: 'Otro nombre', nif: 'a58818501' });
    assert.equal(again.body.status, 'exists'); assert.equal(again.body.id, nw.body.id);
    const pr = (await A('GET', `/apps/proveedores/records/${nw.body.id}`)).body;
    assert.equal(pr.data.dni, 'A58818501'); assert.match(pr.data.direccion, /Móstoles/);
    assert.equal((await A('POST', '/apps/gastos/ocr/proveedor', { nombre: 'X', nif: 'B12345670' })).status, 400, 'NIF no válido');
    assert.equal((await A('POST', '/apps/proveedores/ocr/proveedor', { nombre: 'X', nif: 'A58818501' })).status, 400, 'solo desde una app de gastos');
  } finally { fake.close(); delete process.env.OCR_URL; ocr.reset(); }
});

test('vehículos: leer el permiso de circulación (campos técnicos, lista maestra, vehículo ya existente)', async () => {
  const http = require('http');
  const ocr = require('../server/ocr');
  const A = (m, u, b, o = {}) => admin.call(m, u, b, { company: ids.company, ...o });
  const apps = (await A('GET', '/admin/apps')).body;
  const va = apps.find((x) => x.key === 'vehiculos');
  const dr = JSON.parse(va.doc_reader);
  assert.equal(dr.kind, 'vehicle', 'Vehículos queda preparada al instalar');
  assert.equal(dr.map.matricula, 'matricula'); assert.equal(dr.map.bastidor, 'bastidor'); assert.equal(dr.map.marca, 'marca'); assert.equal(dr.map.pma, 'pma');
  assert.equal(dr.map.combustible, 'combustible'); assert.equal(dr.map.potencia, 'potencia_kw');
  assert.ok(['combustible', 'potencia_kw', 'cilindrada', 'plazas'].every((k) => va.fields.some((f) => f.key === k)), 'con los campos técnicos');
  assert.equal((await A('POST', `/admin/apps/${va.id}/vehicle-setup`)).body.added.length, 0, 'se puede repetir sin duplicar');
  const veh = await A('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '9999 ZZZ' } });
  assert.equal(veh.status, 201, JSON.stringify(veh.body));
  let served = null; // lo que «lee» el servicio falso (por defecto, el permiso)
  const fake = http.createServer((req, res) => {
    req.resume(); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/salud') return res.end(JSON.stringify({ ok: true }));
      const rows = served || ['PERMISO DE CIRCULACIÓN', 'A 9999 ZZZ', 'C.1.1 PERSONA EJEMPLO', 'D.1 FORD', 'D.3 TRANSIT CUSTOM 2.0', 'E WF0XXXTTGXKA12345', 'F.2 3.000', 'J N1', 'P.3 DIESEL'];
      res.end(JSON.stringify({ lineas: rows.map((t, i) => ({ t, c: 1, b: [0, i, 0, 0] })), fuente: 'pdf', ms: 2 }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  process.env.OCR_URL = `http://127.0.0.1:${fake.address().port}`; ocr.reset();
  const form = () => { const f = new FormData(); f.append('imagen', new Blob([Buffer.from('%PDF-1.4 falso')], { type: 'application/pdf' }), 'p.pdf'); return f; };
  try {
    const r = await A('POST', '/apps/vehiculos/ocr/vehiculo', undefined, { form: form() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const v = r.body.vehicle;
    assert.equal(v.matricula, '9999 ZZZ');
    assert.equal(v.marca_lista, 'Ford'); assert.equal(v.modelo_lista, 'Transit Custom');
    assert.equal(v.mma, 3000); assert.equal(v.combustible, 'Gasóleo');
    assert.ok(r.body.existing && r.body.existing.id === veh.body.id && r.body.existing.by === 'matricula', 'el vehículo ya está dado de alta');
    assert.equal((await A('POST', '/apps/gastos/ocr/vehiculo', undefined, { form: form() })).status, 400, 'otra app no lee permisos');
    const au = (await A('GET', '/admin/audit?q=' + encodeURIComponent('permiso de circulación'))).body;
    const rows = au.rows || au;
    assert.ok(rows.some((x) => x.action === 'ocr'));
    assert.ok(!/9999|WF0X|PERSONA/.test(JSON.stringify(rows)), 'la auditoría no guarda datos del documento');
    // póliza del seguro: sus campos, la aseguradora y de qué vehículo es
    served = ['Mapfre España, Compañía de Seguros', 'Nº de póliza: 0961780123456', 'Tomador: PERSONA EJEMPLO', 'Matrícula 9999 ZZZ',
      'Fecha de efecto 01/03/2026', 'Vencimiento 01/03/2027', 'Terceros ampliado', 'Prima total 512,30 €'];
    const pr = await A('POST', '/apps/vehiculos/ocr/poliza', undefined, { form: form() });
    assert.equal(pr.status, 200, JSON.stringify(pr.body));
    assert.deepEqual(pr.body.map, { matricula: 'matricula', aseguradora: 'seguro_compania', poliza: 'seguro_poliza', prima: 'seguro_importe', efecto: 'seguro_alta', vencimiento: 'seguro_vencimiento' });
    const po = pr.body.policy;
    assert.equal(po.aseguradora, 'Mapfre'); assert.equal(po.poliza, '0961780123456'); assert.equal(po.prima, 512.3); assert.equal(po.vencimiento, '2027-03-01'); assert.ok(po.ok);
    assert.equal(pr.body.vehicle.id, veh.body.id, 'la póliza es de un vehículo ya dado de alta');
    assert.ok(!/PERSONA/.test(JSON.stringify(pr.body)), 'el tomador no se lee');
    assert.equal((await A('POST', '/apps/gastos/ocr/poliza', undefined, { form: form() })).status, 400, 'otra app no lee pólizas');
    // informe de la ITV: la próxima inspección va al campo del aviso
    served = ['ITV ESTACIÓN Nº 3901', 'INFORME DE INSPECCIÓN TÉCNICA', 'Matrícula: 9999 ZZZ', 'Inspección: Periódica',
      'Fecha de inspección: 12/05/2026', 'Kilometraje: 145.230', 'RESULTADO: FAVORABLE', 'Próxima inspección antes de: 12/05/2027'];
    const ir = await A('POST', '/apps/vehiculos/ocr/itv', undefined, { form: form() });
    assert.equal(ir.status, 200, JSON.stringify(ir.body));
    const iv = ir.body.itv;
    assert.equal(iv.resultado, 'Favorable'); assert.ok(iv.favorable); assert.equal(iv.proxima, '2027-05-12'); assert.equal(iv.fecha, '2026-05-12'); assert.equal(iv.km, 145230);
    assert.equal(ir.body.map.proxima, 'itv_proxima'); assert.equal(ir.body.map.km, 'km');
    assert.equal(ir.body.vehicle.id, veh.body.id);
    assert.equal((await A('POST', '/apps/gastos/ocr/itv', undefined, { form: form() })).status, 400, 'otra app no lee informes de ITV');
    // multa en los documentos del vehículo: sus datos y, por la matrícula, el vehículo y su centro
    const da = (await A('GET', '/admin/apps')).body.find((x) => x.key === 'vehiculos_documentos');
    assert.equal(JSON.parse(da.doc_reader).kind, 'fine');
    served = ['DIRECCIÓN GENERAL DE TRÁFICO', 'NOTIFICACIÓN DE DENUNCIA', 'Nº de expediente: 390123456789', 'Titular: PERSONA EJEMPLO',
      'Fecha de la denuncia: 14/03/2026 Hora: 10:45', 'Matrícula: 9999 ZZZ', 'Hecho denunciado: Circular a 112 km/h teniendo limitada la velocidad a 90 km/h',
      'Precepto infringido: Art. 48.1 RGC', 'Puntos: 2', 'Importe: 300,00 €', 'Con reducción del 50 %: 150,00 €', 'Fecha de notificación: 20/03/2026'];
    const fr = await A('POST', '/apps/vehiculos_documentos/ocr/multa', undefined, { form: form() });
    assert.equal(fr.status, 200, JSON.stringify(fr.body));
    assert.equal(fr.body.fine.importe, 300); assert.equal(fr.body.fine.plazo, '2026-04-09'); assert.equal(fr.body.map.importe, 'multa_importe');
    assert.equal(fr.body.vehicles.length, 1); assert.equal(fr.body.vehicles[0].id, veh.body.id);
    assert.equal(fr.body.vehicles[0].center_id, ids.c1); assert.ok(fr.body.vehicles[0].can_create);
    assert.ok(!JSON.stringify(fr.body).includes('PERSONA'), 'el titular no se lee');
    assert.equal((await A('POST', '/apps/vehiculos/ocr/multa', undefined, { form: form() })).status, 400, 'los vehículos no leen multas (sus documentos sí)');
    // el documento de la multa queda en el centro del vehículo (y lanza el aviso «Multa»)
    const doc = await A('POST', '/apps/vehiculos_documentos/records', { parent_id: veh.body.id, data: { tipo: 'Multa', descripcion: 'Multa DGT', multa_importe: 300,
      multa_expediente: '390123456789', archivos: [{ name: 'multa.pdf', data: 'data:application/pdf;base64,JVBERi0xLjQK' }] } });
    assert.equal(doc.status, 201, JSON.stringify(doc.body));
    const dr = (await A('GET', `/apps/vehiculos_documentos/records/${doc.body.id}`)).body;
    assert.equal(dr.center_id, ids.c1); assert.equal(Number(dr.data.multa_importe), 300);
    assert.ok(doc.body.notified.some((n) => n.rule === 'Multa'));
  } finally { fake.close(); delete process.env.OCR_URL; ocr.reset(); }
});

test('lectura del correo: Microsoft 365 y Google Workspace, reglas y acciones (multa, ITV, póliza, aviso) como el usuario del buzón', async () => {
  const http = require('http');
  const crypto = require('crypto');
  const ocr = require('../server/ocr');
  const A = (m, u, b, o = {}) => admin.call(m, u, b, { company: ids.company, ...o });
  const veh = await A('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '4455 MLB', km: '100.000' } });
  assert.equal(veh.status, 201, JSON.stringify(veh.body));
  // lector de documentos falso: lo que «lee» depende del PDF
  const LINES = {
    multa: ['DIRECCIÓN GENERAL DE TRÁFICO', 'NOTIFICACIÓN DE DENUNCIA', 'Nº de expediente: 390555000111', 'Fecha de la denuncia: 14/03/2026 Hora: 10:45', 'Matrícula: 4455 MLB',
      'Hecho denunciado: Circular a 112 km/h teniendo limitada la velocidad a 90 km/h', 'Precepto infringido: Art. 48.1 RGC', 'Puntos: 2', 'Importe: 300,00 €', 'Con reducción del 50 %: 150,00 €', 'Fecha de notificación: 20/03/2026'],
    multa2: ['DIRECCIÓN GENERAL DE TRÁFICO', 'NOTIFICACIÓN DE DENUNCIA', 'Nº de expediente: 390555000222', 'Fecha de la denuncia: 02/04/2026 Hora: 08:10', 'Matrícula: 4455 MLB',
      'Hecho denunciado: Estacionar en lugar prohibido', 'Importe: 200,00 €', 'Fecha de notificación: 10/04/2026'],
    otra: ['DIRECCIÓN GENERAL DE TRÁFICO', 'NOTIFICACIÓN DE DENUNCIA', 'Nº de expediente: 390555000999', 'Fecha de la denuncia: 02/04/2026', 'Matrícula: 0001 XXX', 'Importe: 100,00 €'],
    itv: ['ITV ESTACIÓN Nº 3901', 'INFORME DE INSPECCIÓN TÉCNICA', 'Matrícula: 4455 MLB', 'Inspección: Periódica', 'Fecha de inspección: 12/05/2026', 'Kilometraje: 145.230',
      'RESULTADO: FAVORABLE', 'Próxima inspección antes de: 12/05/2027'],
    fragarcia: ['TALLERES HERMANOS GARCÍA S.L.', 'CIF B-12345674', 'FACTURA Nº F-900', 'Fecha factura: 11/12/2026', 'Base imponible 100,00', 'IVA 21% 21,00', 'TOTAL FACTURA 121,00 €'],
    albgarcia: ['TALLERES HERMANOS GARCÍA S.L.', 'CIF: B12345674', 'ALBARÁN Nº A-555', 'Fecha: 10/12/2026', 'Cliente: Fundación Destino', 'CIF: G12345674', 'Total 121,00 €'],
    franuevo: ['Suministros Nuevos S.L.', 'CIF: B87654323 · admin@suministros.es', 'FACTURA', 'Nº factura: SN-1', 'Fecha: 09/12/2026', 'Facturar a: Fundación Destino CIF G12345674',
      'Base imponible 50,00', 'IVA 10,50', 'Total 60,50 €'],
    franuevo2: ['Reformas Pepe S.L.', 'CIF B11223344', 'Factura nº RP-7', 'Fecha 08/12/2026', 'Total 30,00 €'],
    presux: ['PRESUPUESTO 77', 'Reformas Pepe S.L.', 'CIF B11223344', 'Total 900,00 €'],
    poliza: ['Mapfre España, Compañía de Seguros', 'Nº de póliza: 0961780999999', 'Matrícula 4455 MLB', 'Fecha de efecto 01/03/2026', 'Vencimiento 01/03/2027', 'Prima total 512,30 €'],
  };
  const fakeOcr = http.createServer((req, res) => {
    const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/salud') return res.end(JSON.stringify({ ok: true }));
      const kind = (Buffer.concat(ch).toString('latin1').match(/%PDF-1\.4 (\w+)/) || [])[1];
      res.end(JSON.stringify({ lineas: (LINES[kind] || ['nada']).map((t, i) => ({ t, c: 1, b: [0, i, 0, 0] })), fuente: 'pdf', ms: 1 }));
    });
  });
  // Microsoft 365 y Google falsos
  const pdf = (k) => Buffer.from(`%PDF-1.4 ${k}\n`);
  const now = Date.now();
  const at = (min) => new Date(now - min * 60e3).toISOString();
  let msMsgs = [
    { id: 'm1', subject: 'Notificación de multa', from: 'notificaciones@dgt.es', name: 'DGT', at: at(50), pdf: 'multa' },
    { id: 'm2', subject: 'Resultado de la ITV', from: 'itv@estacion.es', at: at(40), pdf: 'itv' },
    { id: 'm3', subject: 'Renovación de su póliza', from: 'clientes@mapfre.es', at: at(30), pdf: 'poliza' },
    { id: 'm4', subject: 'Reunión del lunes', from: 'jefe@asociacion.org', at: at(20) },
    { id: 'm5', subject: 'Hola', from: 'alguien@x.es', at: at(10) },
    { id: 'm0', subject: 'Multa antigua', from: 'notificaciones@dgt.es', at: at(3 * 1440), pdf: 'multa2' }, // antes de «desde»: no se mira
  ];
  let gMsgs = [];
  const seen = { msToken: 0, gSub: [], gScope: '' };
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sa = { type: 'service_account', client_email: 'erp@proyecto.iam.gserviceaccount.com', client_id: '1234567890', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const fakeMail = http.createServer((req, res) => {
    const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => {
      const body = Buffer.concat(ch).toString();
      const u = new URL(req.url, 'http://x');
      const send = (st, j) => { res.statusCode = st; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(j)); };
      // Microsoft: inicio de sesión de la aplicación y Graph
      if (u.pathname === '/tenant-ok/oauth2/v2.0/token') {
        const p = new URLSearchParams(body);
        if (p.get('client_secret') !== 'secreto-bueno') return send(401, { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.' });
        seen.msToken++; return send(200, { access_token: 'ms-tok', expires_in: 3600 });
      }
      let m = u.pathname.match(/^\/v1\.0\/users\/([^/]+)\/(.*)$/);
      if (m) {
        if (req.headers.authorization !== 'Bearer ms-tok') return send(401, { error: { code: 'InvalidAuthenticationToken' } });
        if (decodeURIComponent(m[1]) !== 'flota@empresa.org') return send(404, { error: { code: 'ErrorInvalidUser', message: 'not found' } });
        if (m[2] === 'mailFolders/inbox/messages') {
          const since = (u.searchParams.get('$filter').match(/ge (\S+)/) || [])[1];
          const list = msMsgs.filter((x) => x.at >= since).sort((a, b) => a.at.localeCompare(b.at));
          return send(200, { value: list.map((x) => ({ id: x.id, subject: x.subject, receivedDateTime: x.at, hasAttachments: !!x.pdf, from: { emailAddress: { address: x.from, name: x.name || '' } }, body: { content: 'Texto del correo' } })) });
        }
        const a = m[2].match(/^messages\/([^/]+)\/attachments(?:\/([^/]+))?$/);
        if (a) {
          const x = msMsgs.find((y) => y.id === decodeURIComponent(a[1]));
          if (!a[2]) return send(200, { value: [{ id: 'att1', name: `${x.pdf}.pdf`, contentType: 'application/pdf', size: 20 }, { id: 'img', name: 'logo.png', contentType: 'image/png', size: 5, isInline: true }] });
          return send(200, { contentBytes: pdf(x.pdf).toString('base64') });
        }
      }
      // Google: cuenta de servicio (JWT firmado) y API de Gmail
      if (u.pathname === '/g-token') {
        const p = new URLSearchParams(body);
        const [hh, cc, sg] = String(p.get('assertion')).split('.');
        if (!crypto.createVerify('RSA-SHA256').update(`${hh}.${cc}`).verify(publicKey, Buffer.from(sg, 'base64url'))) return send(400, { error: 'invalid_grant' });
        const claims = JSON.parse(Buffer.from(cc, 'base64url').toString());
        seen.gSub.push(claims.sub); seen.gScope = claims.scope;
        if (claims.sub !== 'flota@empresa.org') return send(400, { error: 'invalid_grant', error_description: 'Invalid email or User ID' });
        return send(200, { access_token: 'g-tok', expires_in: 3600 });
      }
      m = u.pathname.match(/^\/gmail\/v1\/users\/me\/messages(?:\/([^/]+))?(?:\/attachments\/([^/]+))?$/);
      if (m) {
        if (req.headers.authorization !== 'Bearer g-tok') return send(401, { error: { code: 401 } });
        if (!m[1]) {
          const after = Number((u.searchParams.get('q').match(/after:(\d+)/) || [])[1]) * 1000;
          return send(200, { messages: gMsgs.filter((x) => Date.parse(x.at) >= after).reverse().map((x) => ({ id: x.id })) });
        }
        const x = gMsgs.find((y) => y.id === m[1]);
        if (m[2]) return send(200, { data: pdf(x.pdf).toString('base64url') });
        return send(200, { id: x.id, internalDate: String(Date.parse(x.at)), payload: { mimeType: 'multipart/mixed', headers: [{ name: 'From', value: `"${x.name || 'X'}" <${x.from}>` }, { name: 'Subject', value: x.subject }],
          parts: [{ mimeType: 'text/plain', body: { data: Buffer.from('Le adjuntamos la notificación').toString('base64url') } },
            ...(x.pdf ? [{ mimeType: 'application/pdf', filename: `${x.pdf}.pdf`, body: { attachmentId: 'a1', size: 20 } }] : [])] } });
      }
      send(404, { error: 'no' });
    });
  });
  await new Promise((r) => fakeOcr.listen(0, '127.0.0.1', r));
  await new Promise((r) => fakeMail.listen(0, '127.0.0.1', r));
  const mb = `http://127.0.0.1:${fakeMail.address().port}`;
  Object.assign(process.env, { OCR_URL: `http://127.0.0.1:${fakeOcr.address().port}`, MAIL_MS_LOGIN_URL: mb, MAIL_MS_GRAPH_URL: mb, MAIL_GOOGLE_TOKEN_URL: `${mb}/g-token`, MAIL_GOOGLE_API_URL: mb });
  ocr.reset();
  try {
    // la conexión de la empresa (el secreto no se devuelve nunca)
    const C = `/admin/mail/connect/${ids.company}`;
    assert.equal((await A('PUT', C, { provider: 'm365', tenant_id: 'tenant-ok', client_id: 'nada', secret: 'x' })).status, 400, 'id. de aplicación no válido');
    const cn = await A('PUT', C, { provider: 'm365', tenant_id: 'tenant-ok', client_id: '1b2c3d4e-0000-0000-0000-000000000001', secret: 'secreto-malo', interval_min: 5 });
    assert.equal(cn.status, 200, JSON.stringify(cn.body)); assert.equal(cn.body.secret, '••••••••');
    assert.ok(!JSON.stringify((await A('GET', C)).body).includes('secreto-malo'));
    assert.ok(!(await db.get('SELECT secret FROM mail_connect WHERE company_id = ?', ids.company)).secret.includes('secreto-malo'), 'guardado cifrado');
    const bad = await A('POST', `${C}/test`, { address: 'flota@empresa.org' });
    assert.equal(bad.status, 400); assert.match(bad.body.error, /secreto de la aplicación no es correcto/);
    assert.equal((await A('PUT', C, { provider: 'm365', tenant_id: 'tenant-ok', client_id: '1b2c3d4e-0000-0000-0000-000000000001', secret: 'secreto-bueno' })).status, 200);
    assert.match((await A('POST', `${C}/test`, { address: 'nadie@empresa.org' })).body.error, /no existe en Microsoft 365/);
    const ok = await A('POST', `${C}/test`, { address: 'flota@empresa.org' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.count, 6, "los de los últimos 7 días");
    // el buzón (del super admin) y sus reglas
    const me = (await A('GET', '/me')).body;
    const nb = await A('POST', `/admin/mail/users/${me.user ? me.user.id : me.id}/boxes`, { company_id: ids.company, address: 'Flota@Empresa.org', days_back: 1 });
    assert.equal(nb.status, 201, JSON.stringify(nb.body));
    const anaU = (await A('GET', '/admin/users')).body.find((x) => x.email === 'ana@test.com');
    assert.equal((await A('POST', `/admin/mail/users/${anaU.id}/boxes`, { company_id: ids.company, address: 'flota@empresa.org' })).status, 409, 'un buzón, un solo usuario');
    const R = `/admin/mail/boxes/${nb.body.id}/rules`;
    assert.equal((await A('POST', R, { name: 'Todo', action: 'aviso' })).status, 400, 'sin condiciones no');
    for (const r of [{ name: 'Multas', match_subject: 'multa, denuncia', action: 'multa' }, { name: 'ITV', match_subject: 'ITV', action: 'itv' },
      { name: 'Seguros', match_subject: 'póliza', action: 'poliza' }, { name: 'Del jefe', match_from: 'jefe@', action: 'aviso', notify_users: [anaU.id] }]) {
      assert.equal((await A('POST', R, r)).status, 201);
    }
    // revisar: cada correo con su regla (el que no encaja y el de antes de «desde» no se tocan)
    const ck = await A('POST', `/admin/mail/boxes/${nb.body.id}/check`);
    assert.equal(ck.status, 200, JSON.stringify(ck.body));
    assert.equal(ck.body.checked, 5);
    assert.deepEqual(ck.body.done.map((x) => [x.rule, x.status]), [['Multas', 'ok'], ['ITV', 'ok'], ['Seguros', 'ok'], ['Del jefe', 'ok']], JSON.stringify(ck.body.done));
    // la multa: en Documentos del vehículo, con su PDF, y el aviso «Multa» a los usuarios de su centro (Ana)
    const docs = (await A('GET', `/apps/vehiculos_documentos/records?parent_id=${veh.body.id}`)).body;
    const rows = docs.rows || docs.items || docs;
    const multa = rows.find((x) => x.data.multa_expediente === '390555000111');
    assert.ok(multa, JSON.stringify(rows.map((x) => x.data)));
    assert.equal(multa.data.tipo, 'Multa'); assert.equal(Number(multa.data.multa_importe), 300);
    const md = (await A('GET', `/apps/vehiculos_documentos/records/${multa.id}`)).body.data;
    assert.equal(md.archivos.length, 1); assert.equal(md.archivos[0].mime, 'application/pdf'); assert.ok(Object.values(md).includes('2026-04-09'), 'el plazo para pagar con reducción');
    assert.match(ck.body.done[0].msg, /Multa 390555000111 de 4455 MLB/);
    const ana = client(); await ana.login('ana@test.com', 'anapass123');
    const an = (await ana.call('GET', '/notifications')).body.items;
    assert.ok(an.some((n) => n.kind === 'rule' && /^Multa/.test(n.title) && n.record_id === multa.id), 'aviso «Multa» al centro');
    assert.ok(an.some((n) => n.kind === 'mail' && /Del jefe: Reunión del lunes/.test(n.title)), 'aviso de la regla «Del jefe» a Ana');
    // la ITV y la póliza: a la ficha del vehículo y el PDF a sus Documentos
    const v = (await A('GET', `/apps/vehiculos/records/${veh.body.id}`)).body.data;
    assert.equal(v.itv_proxima, '2027-05-12'); assert.equal(v.km, 145230); assert.equal(v.seguro_vencimiento, '2027-03-01'); assert.equal(v.seguro_poliza, '0961780999999');
    const itvDoc = rows.find((x) => x.data.tipo === 'ITV');
    assert.ok(itvDoc, 'el informe de la ITV en Documentos');
    assert.equal((await A('GET', `/apps/vehiculos_documentos/records/${itvDoc.id}`)).body.data.archivos.length, 1);
    // quien tiene el buzón recibe en la campana lo que se ha hecho, con enlace a la ficha
    const mine = (await A('GET', '/notifications?kind=mail')).body.items;
    assert.ok(mine.some((n) => /Multas: hecho/.test(n.title) && n.link_record === veh.body.id));
    // lo hecho queda en el historial y no se repite
    assert.equal((await A('POST', `/admin/mail/boxes/${nb.body.id}/check`)).body.done.length, 0);
    const ub = (await A('GET', `/admin/mail/users/${me.user ? me.user.id : me.id}`)).body.boxes[0];
    assert.equal(ub.log.length, 4); assert.equal(ub.rules.find((r) => r.name === 'Multas').hits, 1);
    // la misma multa en otro correo: no se duplica; una multa de un vehículo que no está: error y aviso de por qué
    msMsgs.push({ id: 'm6', subject: 'Recordatorio: multa', from: 'notificaciones@dgt.es', at: at(5), pdf: 'multa' },
      { id: 'm7', subject: 'Multa de otro', from: 'notificaciones@dgt.es', at: at(4), pdf: 'otra' });
    const ck2 = (await A('POST', `/admin/mail/boxes/${nb.body.id}/check`)).body;
    assert.match(ck2.done[0].msg, /ya estaba guardada/);
    assert.equal(ck2.done[1].status, 'error'); assert.match(ck2.done[1].msg, /0001 ?XXX no está en Vehículos/);
    assert.ok((await A('GET', '/notifications?kind=mail')).body.items.some((n) => /Multas: no se ha podido hacer · Multa de otro/.test(n.title)));
    const docs2 = (await A('GET', `/apps/vehiculos_documentos/records?parent_id=${veh.body.id}`)).body;
    assert.equal((docs2.rows || docs2.items || docs2).filter((x) => x.data.multa_expediente === '390555000111').length, 1);
    // «Guardar el adjunto en una ficha»: la factura en su proveedor (por el correo del remitente o su dominio, o por el CIF),
    // o siempre en la misma ficha, en un apartado de documentos con su tipo
    const provApp = (await A('GET', '/admin/apps')).body.find((x) => x.key === 'proveedores');
    const provRows = (await A('GET', '/apps/proveedores/records?size=50')).body.rows;
    const garcia = provRows.find((x) => x.data.dni === 'B12345674'); const alamo = provRows.find((x) => x.data.dni === 'A58818501');
    assert.equal((await A('PUT', `/apps/proveedores/records/${garcia.id}`, { data: { email: 'facturas@talleresgarcia.es' } })).status, 200);
    const tg = (await A('GET', '/admin/mail/targets')).body;
    const tProv = tg.apps.find((x) => x.key === 'proveedores'); const tVeh = tg.apps.find((x) => x.key === 'vehiculos');
    // Proveedores no tiene dónde guardar documentos: se ofrece crear el campo «Documentos» al guardar la regla
    assert.deepEqual(tProv.dests.map((d) => d.id), ['newfield'], JSON.stringify(tProv)); assert.ok(tProv.has_email && tProv.has_nif);
    assert.equal(provApp.fields.filter((f) => f.type === 'file').length, 0);
    const vDocs = tVeh.dests.find((d) => d.id.startsWith('child:'));
    assert.ok(vDocs && vDocs.tipos.length, JSON.stringify(tVeh));
    assert.equal((await A('POST', R, { name: 'Sin app', match_subject: 'factura', action: 'adjunto', target: {} })).status, 400, 'hay que elegir la aplicación');
    for (const r of [
      { name: 'Facturas', match_subject: 'factura', action: 'adjunto', target: { app_id: tProv.id, find: 'from', dest: 'newfield' } },
      { name: 'Presupuestos', match_subject: 'presupuesto', action: 'adjunto', target: { app_id: tProv.id, find: 'nif', dest: 'newfield' } },
      { name: 'Contratos', match_subject: 'contrato', action: 'adjunto', target: { app_id: tVeh.id, find: 'fixed', record_id: veh.body.id, dest: vDocs.id, tipo: vDocs.tipos[0] } }]) {
      const cr = await A('POST', R, r); assert.equal(cr.status, 201, JSON.stringify(cr.body));
    }
    const docKey = 'documentos';
    assert.equal((await A('GET', '/admin/apps')).body.find((x) => x.key === 'proveedores').fields.filter((f) => f.type === 'file' && f.key === docKey).length, 1, 'un solo campo, aunque dos reglas lo pidan');
    const saved = (await A('GET', `/admin/mail/users/${me.user ? me.user.id : me.id}`)).body.boxes[0].rules.find((r) => r.name === 'Facturas');
    assert.equal(saved.target.dest, `field:${docKey}`);
    msMsgs.push({ id: 'f1', subject: 'Factura F-88', from: 'administracion@talleresgarcia.es', at: at(3), pdf: 'fra-88' }, // mismo dominio
      { id: 'f2', subject: 'Su factura', from: 'alguien@gmail.com', at: at(2.8), pdf: 'fra-x' }, // gmail: no vale el dominio
      { id: 'f3', subject: 'Presupuesto de A-58818501', from: 'ventas@alamo.es', at: at(2.6), pdf: 'presu' }, // por el CIF (no el de la empresa)
      { id: 'f4', subject: 'Contrato de renting', from: 'renting@banco.es', at: at(2.4), pdf: 'contrato' });
    const ck4 = (await A('POST', `/admin/mail/boxes/${nb.body.id}/check`)).body;
    const by = Object.fromEntries(ck4.done.map((x) => [x.subject, x]));
    assert.equal(by['Factura F-88'].status, 'ok', by['Factura F-88'].msg); assert.match(by['Factura F-88'].msg, /Proveedores › Talleres Hermanos García/);
    assert.equal(by['Su factura'].status, 'error'); assert.match(by['Su factura'].msg, /alguien@gmail\.com/);
    assert.equal(by['Presupuesto de A-58818501'].status, 'ok', by['Presupuesto de A-58818501'].msg);
    assert.equal(by['Contrato de renting'].status, 'ok', by['Contrato de renting'].msg);
    const g2 = (await A('GET', `/apps/proveedores/records/${garcia.id}`)).body.data;
    assert.deepEqual(g2[docKey].map((x) => x.name), ['fra-88.pdf'], 'la factura en la ficha del proveedor, sin el logo');
    assert.deepEqual((await A('GET', `/apps/proveedores/records/${alamo.id}`)).body.data[docKey].map((x) => x.name), ['presu.pdf']);
    const vd = (await A('GET', `/apps/vehiculos_documentos/records?parent_id=${veh.body.id}`)).body;
    const ct = (vd.rows || vd.items || vd).find((x) => x.data.tipo === vDocs.tipos[0] && /Contrato de renting/.test(JSON.stringify(x.data)));
    assert.ok(ct, 'el contrato en Documentos del vehículo, con su tipo');
    // el mismo adjunto otra vez (reenvío): no se repite
    msMsgs.push({ id: 'f5', subject: 'RE: Factura F-88', from: 'facturas@talleresgarcia.es', at: at(2.2), pdf: 'fra-88' });
    const ck5 = (await A('POST', `/admin/mail/boxes/${nb.body.id}/check`)).body;
    assert.match(ck5.done[0].msg, /ya estaba/);
    assert.equal((await A('GET', `/apps/proveedores/records/${garcia.id}`)).body.data[docKey].length, 1);
    // «📄 Documentos de proveedores»: reconoce el tipo, la empresa a la que va (su CIF en el documento) y el proveedor (su CIF);
    // si el proveedor no está, queda por revisar con un aviso: se da de alta, se guarda en otro o se descarta
    const fund = (await A('POST', '/admin/companies', { name: 'Fundación Destino', cif: 'G12345674' })).body;
    assert.ok(fund.id, JSON.stringify(fund));
    const M = require('../server/maildocs');
    assert.equal(M.classify({ lines: ['Talleres S.L.', 'ALBARÁN Nº 5', 'ver factura 7'] }), 'Albarán');
    assert.equal(M.classify({ lines: ['Texto'], name: 'Factura_2026-11.pdf' }), 'Factura');
    assert.equal(M.classify({ lines: ['FACTURA RECTIFICATIVA R-1'] }), 'Factura rectificativa');
    assert.equal(M.classify({ lines: ['Hola'], subject: 'Te mando el contrato' }), 'Contrato');
    assert.equal(M.classify({ lines: ['Hola'] }), 'Otro');
    const rp = await A('POST', R, { name: 'Proveedores', match_subject: 'documentación', action: 'proveedor', need_pdf: true, target: { missing: 'ask' } });
    assert.equal(rp.status, 201, JSON.stringify(rp.body));
    msMsgs.push({ id: 'p1', subject: 'Documentación 1', from: 'otra@talleresgarcia.es', at: at(2.15), pdf: 'fragarcia' },
      { id: 'p2', subject: 'Documentación 2', from: 'otra@talleresgarcia.es', at: at(2.14), pdf: 'albgarcia' },
      { id: 'p3', subject: 'Documentación 3', from: 'admin@suministros.es', name: 'Suministros', at: at(2.13), pdf: 'franuevo' },
      { id: 'p4', subject: 'Documentación 4', from: 'pepe@gmail.com', at: at(2.12), pdf: 'franuevo2' },
      { id: 'p5', subject: 'Documentación 5', from: 'pepe@gmail.com', at: at(2.11), pdf: 'presux' });
    const ckp = (await A('POST', `/admin/mail/boxes/${nb.body.id}/check`)).body;
    const bp = Object.fromEntries(ckp.done.map((x) => [x.subject, x]));
    assert.equal(bp['Documentación 1'].status, 'ok', bp['Documentación 1'].msg);
    assert.match(bp['Documentación 1'].msg, /Factura F-900 guardado en Proveedores › Talleres Hermanos García, S\.L\. \(su CIF B12345674\)/);
    // va a la otra empresa: Proveedores es común, así que el proveedor ya está (su documento, en la Fundación)
    assert.match(bp['Documentación 2'].msg, /Albarán A-555 guardado en Proveedores › Talleres Hermanos García, S\.L\. \(su CIF B12345674\) de Fundación Destino/);
    assert.match(bp['Documentación 3'].msg, /por revisar/);
    const pd = await db.get("SELECT id FROM apps WHERE `key` = 'proveedores_documentos'");
    assert.ok(pd, 'se crea Proveedores › Documentos');
    const gd = (await A('GET', `/apps/proveedores_documentos/records?parent=${garcia.id}`)).body.rows;
    assert.equal(gd.length, 1); assert.equal(gd[0].data.tipo, 'Factura'); assert.equal(gd[0].data.numero, 'F-900'); assert.equal(Number(gd[0].data.importe), 121);
    assert.equal((await A('GET', `/apps/proveedores_documentos/records/${gd[0].id}`)).body.data.archivo[0].name, 'fragarcia.pdf');
    // pantalla de Proveedores: cifras y datos de cada tarjeta
    const brd = (await A('GET', `/apps/proveedores/board?ids=${garcia.id},999999`)).body;
    assert.ok(brd.suppliers >= 1); assert.equal(brd.docs.key, 'proveedores_documentos'); assert.equal(brd.docs.amounts, true);
    assert.equal(brd.per[garcia.id].docs, 1, 'solo los documentos de esta empresa (el albarán es de la Fundación)'); assert.equal(brd.per[garcia.id].last.tipo, 'Factura'); assert.ok(!brd.per[999999]);
    assert.equal(brd.shared, true);
    const fbrd = (await admin.call('GET', `/apps/proveedores/board?ids=${garcia.id}`, undefined, { company: fund.id })).body;
    assert.equal(fbrd.per[garcia.id].docs, 1); assert.equal(fbrd.per[garcia.id].last.tipo, 'Albarán'); assert.equal(fbrd.suppliers, brd.suppliers, 'los mismos proveedores en las dos empresas');
    assert.equal(typeof brd.pending_mail, 'number');
    assert.equal((await A('GET', '/apps/vehiculos/board')).status, 404, 'solo en Proveedores y Gastos');
    const pend = (await A('GET', '/mail-docs')).body.items;
    assert.equal(pend.length, 3, JSON.stringify(pend.map((x) => x.file_name)));
    const sn = pend.find((x) => x.file_name === 'franuevo.pdf');
    assert.equal(sn.company_id, fund.id, 'dirigida a la Fundación por su CIF'); assert.equal(sn.tipo, 'Factura');
    assert.equal(sn.info.nif, 'B87654323'); assert.equal(sn.info.nombre, 'Suministros Nuevos S.L.'); assert.equal(sn.info.numero, 'SN-1');
    assert.equal(pend.find((x) => x.file_name === 'presux.pdf').tipo, 'Presupuesto');
    assert.ok((await admin.call('GET', '/notifications?kind=maildoc', undefined, { company: fund.id })).body.items.some((n) => /Factura SN-1 de «Suministros Nuevos S\.L\.» \(B87654323\) para Fundación Destino/.test(n.title)));
    assert.ok((await A('GET', '/me')).body.mail_docs >= 3);
    const file = await A('GET', `/mail-docs/${sn.id}/file`);
    assert.equal(file.status, 200);
    assert.equal((await ana.call('GET', '/mail-docs')).body.items.length, 0, 'cada uno ve solo los suyos');
    assert.equal((await ana.call('POST', `/mail-docs/${sn.id}/discard`, {})).status, 404);
    // dar de alta el proveedor (en la Fundación) con el documento
    const crp = await A('POST', `/mail-docs/${sn.id}/create`, { nombre: 'Suministros Nuevos S.L.', dni: 'B87654323', email: 'admin@suministros.es', tipo: 'Factura' });
    assert.equal(crp.status, 200, JSON.stringify(crp.body));
    const nr = await db.get('SELECT company_id, data FROM records WHERE id = ?', crp.body.record_id);
    assert.equal(nr.company_id, fund.id); assert.equal(JSON.parse(nr.data).dni, 'B87654323');
    const nd = (await admin.call('GET', `/apps/proveedores_documentos/records?parent=${crp.body.record_id}`, undefined, { company: fund.id })).body.rows;
    assert.equal(nd.length, 1, JSON.stringify(nd.map((x) => [x.parent_id, x.data.numero, x.data.tipo, x.data.titulo]))); assert.equal(nd[0].data.numero, 'SN-1');
    assert.equal((await A('POST', `/mail-docs/${sn.id}/create`, { nombre: 'Otra vez' })).status, 409, 'ya resuelto');
    // guardarlo en un proveedor que ya existe; descartar otro
    const rp7 = pend.find((x) => x.file_name === 'franuevo2.pdf');
    assert.equal(rp7.company_id, ids.company);
    const sup = (await A('GET', `/mail-docs/${rp7.id}/suppliers?q=Garc`)).body.rows;
    assert.ok(sup.some((x) => x.id === garcia.id), JSON.stringify(sup));
    assert.ok((await A('GET', `/mail-docs/${rp7.id}/suppliers?q=Suministros`)).body.rows.some((x) => x.id === crp.body.record_id), 'el dado de alta en la Fundación también sale: es común');
    assert.equal((await A('POST', `/mail-docs/${rp7.id}/assign`, { record_id: garcia.id, tipo: 'Factura' })).status, 200);
    assert.equal((await A('GET', `/apps/proveedores_documentos/records?parent=${garcia.id}`)).body.rows.length, 2);
    const px = pend.find((x) => x.file_name === 'presux.pdf');
    assert.equal((await A('POST', `/mail-docs/${px.id}/discard`, {})).status, 200);
    const pxn = await db.all("SELECT read_at FROM notifications WHERE kind = 'maildoc' AND record_id = ?", px.id);
    assert.ok(pxn.length && pxn.every((x) => x.read_at), 'al descartarlo, su aviso queda leído');
    assert.equal((await A('GET', '/mail-docs')).body.items.length, 0, 'no queda ninguno');
    // «darlo de alta solo»: el proveedor se crea con los datos del documento
    await A('PUT', `/admin/mail/rules/${rp.body.id}`, { name: 'Proveedores', match_subject: 'documentación', action: 'proveedor', need_pdf: true, target: { missing: 'create' } });
    msMsgs.push({ id: 'p6', subject: 'Documentación 6', from: 'pepe@gmail.com', at: at(2.1), pdf: 'presux' });
    const ckc = (await A('POST', `/admin/mail/boxes/${nb.body.id}/check`)).body;
    assert.match(ckc.done[0].msg, /Proveedor nuevo «Reformas Pepe S\.L\.» \(B11223344\) en /, ckc.done[0].msg);
    // Google Workspace: cuenta de servicio con delegación (permiso de solo lectura, en nombre del buzón)
    assert.equal((await A('PUT', C, { provider: 'google', secret: '{"type":"otra"}' })).status, 400);
    assert.equal((await A('PUT', C, { provider: 'google', secret: JSON.stringify(sa) })).status, 200);
    assert.equal((await A('GET', C)).body.client_email, 'erp@proyecto.iam.gserviceaccount.com');
    gMsgs = [{ id: 'g1', subject: 'Nueva denuncia', from: 'notificaciones@dgt.es', name: 'DGT', at: at(2), pdf: 'multa2' }];
    const ck3 = (await A('POST', `/admin/mail/boxes/${nb.body.id}/check`)).body;
    assert.equal(ck3.done.length, 1, JSON.stringify(ck3)); assert.equal(ck3.done[0].status, 'ok', ck3.done[0].msg);
    assert.equal(seen.gSub.at(-1), 'flota@empresa.org'); assert.equal(seen.gScope, 'https://www.googleapis.com/auth/gmail.readonly');
    const docs3 = (await A('GET', `/apps/vehiculos_documentos/records?parent_id=${veh.body.id}`)).body;
    assert.ok((docs3.rows || docs3.items || docs3).some((x) => x.data.multa_expediente === '390555000222'));
    // la cabecera interna no sirve desde fuera (solo por el puerto interno del propio servidor)
    const out = await fetch(`${base}/api/me`, { headers: { 'x-erp-internal': 'cualquiera', 'X-Requested-With': 'erp' } });
    assert.equal(out.status, 401);
    // solo el super admin
    assert.equal((await ana.call('GET', `/admin/mail/users/${anaU.id}`)).status, 403);
    assert.equal((await A('DELETE', `/admin/mail/boxes/${nb.body.id}`)).status, 200);
    assert.equal((await A('PUT', C, { provider: '' })).status, 200);
  } finally {
    fakeOcr.close(); fakeMail.close(); require('../server/internal').close();
    for (const k of ['OCR_URL', 'MAIL_MS_LOGIN_URL', 'MAIL_MS_GRAPH_URL', 'MAIL_GOOGLE_TOKEN_URL', 'MAIL_GOOGLE_API_URL']) delete process.env[k];
    ocr.reset();
  }
});

test('tarjeta sanitaria: nº de tarjeta, código SNS y Seguridad Social; permiso por rol y auditoría sin datos', async () => {
  const http = require('http');
  const ocr = require('../server/ocr');
  const A = (m, u, b, o = {}) => admin.call(m, u, b, o);
  const form = () => { const f = new FormData(); f.append('imagen', new Blob([Buffer.from('fake-jpeg')], { type: 'image/jpeg' }), 't.jpg'); return f; };
  let mode = '';
  const fake = http.createServer((req, res) => {
    req.resume(); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/salud') return res.end(JSON.stringify({ ok: true }));
      mode = new URL(req.url, 'http://x').searchParams.get('modo');
      const rows = ['Servicio Cántabro de Salud', 'TARJETA SANITARIA INDIVIDUAL', 'GARCÍA LÓPEZ, MARÍA', 'CIP CNTB0123456789', 'Cód. SNS BBBBBBBBQR648597', 'NSS 39/12345678/58'];
      res.end(JSON.stringify({ lineas: rows.map((t, i) => ({ t, c: 1, b: [0, i * 40, 300, 30] })), codigos: ['CNTB0123456789'], ms: 4 }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  process.env.OCR_URL = `http://127.0.0.1:${fake.address().port}`; ocr.reset();
  try {
    const r = await A('POST', '/apps/fichas/ocr/tarjeta', undefined, { form: form() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(mode, 'tarjeta', 'pide también los códigos de barras');
    const c = r.body.card;
    assert.equal(c.cip, 'CNTB0123456789'); assert.equal(c.sns, 'BBBBBBBBQR648597'); assert.equal(c.nss, '39/12345678/58');
    assert.equal(c.comunidad, 'Cantabria'); assert.equal(c.ok, true);
    const san = client(); await san.login('sanitaria@test.com', 'sanitaria1234');
    assert.equal((await san.call('POST', '/apps/fichas/ocr/tarjeta', undefined, { form: form() })).status, 403);
    assert.equal((await A('POST', '/apps/fichas/ocr/tarjeta', undefined, { form: new FormData() })).status, 400);
    const au = (await A('GET', '/admin/audit?q=' + encodeURIComponent('tarjeta sanitaria'))).body;
    const rows = au.rows || au;
    assert.ok(rows.some((x) => x.action === 'ocr'));
    assert.ok(!/CNTB|12345678|GARC/.test(JSON.stringify(rows)), 'la auditoría no guarda datos de la tarjeta');
  } finally { fake.close(); delete process.env.OCR_URL; ocr.reset(); }
});

test('listas maestras: logo de cada marca y aceites de motor', async () => {
  // aceites: lista inicial de marcas → aceites
  const marcas = (await admin.call('GET', '/admin/catalog/aceite_marca')).body;
  assert.ok(marcas.some((x) => x.value === 'Castrol'));
  assert.ok((await admin.call('GET', '/admin/catalog/aceite')).body.some((x) => x.parent === 'Castrol' && /5W-30/.test(x.value)));
  const upd = await admin.call('POST', '/admin/catalog/aceite_marca/update', {});
  assert.equal(upd.status, 202);
  let j; for (let i = 0; i < 50; i++) { j = (await admin.call('GET', '/admin/catalog/aceite_marca/update')).body; if (!j.running) break; await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(j.oils, 0, 'ya estaban todos: no repite');
  assert.equal((await admin.call('POST', '/admin/catalog/municipio/update', {})).status, 404);
  // logo de una marca de vehículo: subir, verlo en la lista y en el formulario, ver la imagen, quitarlo
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const ford = (await admin.call('GET', '/admin/catalog/vehiculo_marca')).body.find((x) => x.value === 'Ford');
  const fd = new FormData(); fd.append('file', new Blob([png], { type: 'image/png' }), 'ford.png');
  assert.equal((await admin.call('POST', `/admin/catalog/item/${ford.id}/logo`, undefined, { form: fd })).status, 200);
  const bad = new FormData(); bad.append('file', new Blob(['<svg/>'], { type: 'image/svg+xml' }), 'x.svg');
  assert.equal((await admin.call('POST', `/admin/catalog/item/${ford.id}/logo`, undefined, { form: bad })).status, 400);
  const withLogo = (await admin.call('GET', '/admin/catalog/vehiculo_marca')).body.find((x) => x.value === 'Ford');
  assert.ok(withLogo.logo, 'la lista dice que tiene logo (con su versión)');
  const meta = (await admin.call('GET', '/apps/vehiculos')).body;
  const ref = meta.lookup_logos.vehiculo_marca.ford;
  assert.match(ref, new RegExp(`^${ford.id}\\?v=`));
  const img = await admin.call('GET', `/catalog-logo/${ref}`);
  assert.equal(img.status, 200); assert.deepEqual(img.body, png);
  // una lista sin logos (modelos) no los admite
  const kangoo = (await admin.call('GET', '/admin/catalog/vehiculo_modelo')).body.find((x) => x.value === 'Kangoo');
  assert.equal((await admin.call('POST', `/admin/catalog/item/${kangoo.id}/logo`, undefined, { form: fd })).status, 404);
  assert.equal((await admin.call('DELETE', `/admin/catalog/item/${ford.id}/logo`)).status, 200);
  assert.equal((await admin.call('GET', `/catalog-logo/${ford.id}`)).status, 404);
});

test('bastidor comprobado y sin repetir; centros sin nombre repetido en la empresa', async () => {
  const V = require('../server/validators');
  assert.equal(V.checkVin('vf1 rfb00x 56123456').value, 'VF1RFB00X56123456');
  assert.equal(V.checkVin('VF1RFB00X56123456').maker, 'Renault');
  assert.ok(!V.checkVin('1HGCM82633A004353').ok, 'Norteamérica: el dígito de control tiene que cuadrar');
  assert.ok(V.checkVin('1HGCM82633A004352').checked);
  assert.equal(V.checkVin('VF1RFB0OX56123456').hint, 'VF1RFB00X56123456', 'O → 0');
  assert.ok(V.checkVin('SEAT600-12345').old, 'los antiguos (antes de 1981) se aceptan con aviso');
  assert.ok(!V.checkVin('VF1RFB00X5612345678').ok);
  const sede = (await admin.call('POST', '/admin/centers', { company_id: ids.company, code: 'BTD', name: 'Sede bastidores', kind: 'ambos' })).body.id;
  const veh = (await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'vehiculos').fields.find((f) => f.key === 'bastidor');
  assert.equal(veh.type, 'vin'); assert.ok(veh.unique_value);
  const a = await admin.call('POST', '/apps/vehiculos/records', { center_id: sede, data: { matricula: '5501 BTD', bastidor: 'vf1rfb00x56123456' } }, { company: ids.company });
  assert.equal(a.status, 201, JSON.stringify(a.body)); assert.equal(a.body.data.bastidor, 'VF1RFB00X56123456');
  assert.match((await admin.call('POST', '/apps/vehiculos/records', { center_id: sede, data: { matricula: '5502 BTD', bastidor: 'VF1RFB0OX56123456' } }, { company: ids.company })).body.error, /no llevan I, O ni Q/);
  const dup = await admin.call('POST', '/apps/vehiculos/records', { center_id: sede, data: { matricula: '5503 BTD', bastidor: 'VF1-RFB00-X56123456' } }, { company: ids.company });
  assert.equal(dup.status, 409); assert.match(dup.body.error, /Nº bastidor: «VF1RFB00X56123456» ya existe/);
  // un duplicado antiguo no impide cambiar otros datos del registro
  const b = (await admin.call('POST', '/apps/vehiculos/records', { center_id: sede, data: { matricula: '5504 BTD' } }, { company: ids.company })).body;
  await db.run("UPDATE records SET data = JSON_SET(data, '$.bastidor', 'VF1RFB00X56123456') WHERE id = ?", b.id);
  assert.equal((await admin.call('PUT', `/apps/vehiculos/records/${b.id}`, { data: { bastidor: 'VF1RFB00X56123456', km: 10 } }, { company: ids.company })).status, 200);
  // centros: el mismo nombre (sin distinguir mayúsculas) o el mismo código en la misma empresa, no; en otra empresa, sí
  const c1 = await admin.call('POST', '/admin/centers', { company_id: ids.company, code: 'DUP1', name: 'Centro Repetido', kind: 'trabajo' });
  assert.equal(c1.status, 201);
  const c2 = await admin.call('POST', '/admin/centers', { company_id: ids.company, code: 'DUP2', name: '  centro  repetido ', kind: 'trabajo' });
  assert.equal(c2.status, 409); assert.match(c2.body.error, /Ya hay un centro «Centro Repetido»/);
  assert.equal((await admin.call('POST', '/admin/centers', { company_id: ids.company, code: 'DUP1', name: 'Otro', kind: 'trabajo' })).status, 409);
  const c3 = (await admin.call('POST', '/admin/centers', { company_id: ids.company, code: 'DUP3', name: 'Distinto', kind: 'trabajo' })).body;
  assert.equal((await admin.call('PUT', `/admin/centers/${c3.id}`, { name: 'CENTRO REPETIDO' })).status, 409);
  assert.equal((await admin.call('PUT', `/admin/centers/${c3.id}`, { name: 'Distinto', notes: 'ok' })).status, 200);
  const other = (await admin.call('POST', '/admin/companies', { name: 'Otra empresa centros' })).body.id;
  const otherSede = (await admin.call('POST', '/admin/centers', { company_id: other, code: 'DUP1', name: 'Centro Repetido', kind: 'ambos' })).body.id;
  assert.ok(otherSede);
  // vehículos: la matrícula y el bastidor no se repiten en ninguna empresa; se puede seguir editando
  const vf = (await admin.call('GET', '/admin/apps')).body.find((x) => x.key === 'vehiculos').fields;
  assert.ok(vf.find((x) => x.key === 'matricula').options.unique_all && vf.find((x) => x.key === 'bastidor').options.unique_all);
  const inOther = await admin.call('POST', '/apps/vehiculos/records', { center_id: otherSede, data: { matricula: '5501 BTD' } }, { company: other });
  assert.equal(inOther.status, 409); assert.match(inOther.body.error, /ya existe.*empresa .*trasládalo/);
  const vinOther = await admin.call('POST', '/apps/vehiculos/records', { center_id: otherSede, data: { matricula: '5509 BTD', bastidor: 'VF1RFB00X56123456' } }, { company: other });
  assert.equal(vinOther.status, 409);
  const fine = await admin.call('POST', '/apps/vehiculos/records', { center_id: otherSede, data: { matricula: '5510 BTD' } }, { company: other });
  assert.equal(fine.status, 201);
  assert.equal((await admin.call('PUT', `/apps/vehiculos/records/${fine.body.id}`, { data: { matricula: '5510 BTD', km: 50 } }, { company: other })).status, 200);
  assert.equal((await admin.call('PUT', `/apps/vehiculos/records/${fine.body.id}`, { data: { matricula: '5501 BTD' } }, { company: other })).status, 409, 'cambiarla a una de otra empresa, no');
});

test('separador de miles: km e importes se escriben «12.500» / «1.234,56» y se guardan como número', async () => {
  const V = require('../server/validators');
  for (const [t, n] of [['12.500', 12500], ['1.234,56', 1234.56], ['1,234.56', 1234.56], ['12 500 km', 12500], ['1.234,56 €', 1234.56], ['1,5', 1.5], ['1.234.567', 1234567], ['-3.000', -3000]]) assert.equal(V.parseNum(t), n, t);
  assert.ok(Number.isNaN(V.parseNum('doce')));
  assert.equal(V.fmtNum(1234.5, 'importe'), '1.234,50 €'); assert.equal(V.fmtNum(2500), '2.500');
  const vf = (await admin.call('GET', '/admin/apps')).body.find((a) => a.key === 'vehiculos').fields;
  assert.equal(vf.find((f) => f.key === 'km').type, 'miles'); assert.equal(vf.find((f) => f.key === 'valor_compra').type, 'importe');
  const sede = (await admin.call('POST', '/admin/centers', { company_id: ids.company, code: 'MIL', name: 'Sede miles', kind: 'ambos' })).body.id;
  const r = await admin.call('POST', '/apps/vehiculos/records', { center_id: sede, data: { matricula: '7701 MIL', km: '125.300', valor_compra: '18.450,5' } }, { company: ids.company });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.km, 125300); assert.equal(r.body.data.valor_compra, 18450.5);
  assert.match((await admin.call('POST', '/apps/vehiculos/records', { center_id: sede, data: { matricula: '7702 MIL', km: 'mucho' } }, { company: ids.company })).body.error, /Kilómetros: número no válido/);
  const l = await admin.call('GET', `/apps/vehiculos/records?f_km__min=${encodeURIComponent('125.000')}&f_matricula=MIL`, undefined, { company: ids.company });
  assert.deepEqual(l.body.rows.map((x) => x.data.matricula), ['7701 MIL']);
  const c = (await admin.call('GET', '/apps/vehiculos/export?format=csv', undefined, { company: ids.company })).body.toString('utf8');
  assert.match(c, /125\.300/); assert.match(c, /18\.450,50 €/);
});

test('lo configurado a mano no lo pisan las actualizaciones y viaja en la copia de seguridad', async () => {
  const apps = (await admin.call('GET', '/admin/apps')).body;
  const fichas = apps.find((a) => a.key === 'fichas');
  const nombre = fichas.fields.find((f) => f.key === 'nombre'); const ap2 = fichas.fields.find((f) => f.key === 'apellido2');
  assert.equal((await admin.call('PUT', `/admin/fields/${nombre.id}`, { label: 'Nombre de pila', width: 'sm', required: false })).status, 200);
  // otro campo cambiado «por detrás» (sin la marca): la actualización sí lo pone como en la plantilla
  await db.run("UPDATE fields SET label = 'Ap2 viejo' WHERE id = ?", ap2.id);
  // diseño del formulario hecho a mano
  const items = ['apellido1', 'nombre', ...fichas.fields.filter((f) => f.active && !['apellido1', 'nombre'].includes(f.key)).map((f) => f.key)];
  assert.equal((await admin.call('PUT', `/admin/apps/${fichas.id}/design`, { items, widths: {}, tabs: false })).status, 200);
  const layout = (await db.get('SELECT form_layout FROM apps WHERE id = ?', fichas.id)).form_layout;
  await require('../server/templates/fichas_install').installFichas({ update: true });
  const after = await db.get('SELECT label, width, required, user_edited FROM fields WHERE id = ?', nombre.id);
  assert.deepEqual({ ...after }, { label: 'Nombre de pila', width: 'sm', required: 0, user_edited: 1 });
  assert.equal((await db.get('SELECT label FROM fields WHERE id = ?', ap2.id)).label, 'Segundo apellido');
  const a2 = await db.get('SELECT form_layout, layout_edited FROM apps WHERE id = ?', fichas.id);
  assert.equal(a2.layout_edited, 1); assert.equal(a2.form_layout, layout, 'el diseño hecho a mano se queda');
  // «Mantenerlo así» desmarcado: vuelve a quedar en manos de las actualizaciones
  await admin.call('PUT', `/admin/fields/${nombre.id}`, { label: 'Nombre de pila', keep_mine: false });
  await require('../server/templates/fichas_install').installFichas({ update: true });
  assert.equal((await db.get('SELECT label FROM fields WHERE id = ?', nombre.id)).label, 'Nombre');
  // la marca va en la copia de seguridad (y por tanto en la réplica de alta disponibilidad, que usa el mismo volcado)
  await admin.call('PUT', `/admin/fields/${nombre.id}`, { label: 'Nombre (a mano)' });
  const b = await admin.call('POST', '/admin/backups');
  const zlib = require('zlib');
  const rows = zlib.gunzipSync((await admin.call('GET', `/admin/backups/${b.body.name}`)).body).toString('utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l));
  const fr = rows.find((x) => x.t === 'fields' && x.r.id === nombre.id);
  assert.equal(fr.r.user_edited, 1); assert.equal(fr.r.label, 'Nombre (a mano)');
  assert.equal(rows.find((x) => x.t === 'apps' && x.r.id === fichas.id).r.layout_edited, 1);
});

test('TPV: venta con IVA desglosado, registradora por secciones, devolución por líneas, huella encadenada, stock, caja y Excel', async () => {
  const co = { company: ids.company };
  const tpv = require('../server/tpv');
  // artículos (uno con control de stock)
  const art = async (nombre, precio, iva, extra = {}) => {
    const r = await admin.call('POST', '/apps/tpv_articulos/records', { center_id: null, data: { nombre, precio, iva, familia: 'General', activo: true, ...extra } }, co);
    assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.id;
  };
  const cafe = await art('Café TPV', 1.2, '10', { codigo: '8400001' });
  const cami = await art('Camiseta TPV', 12, '21', { control_stock: true, stock: 5 });
  // sin cajas todavía: el panel de inicio sale a cero (con none) en vez de un 403 que lo escondería
  const none = (await admin.call('POST', '/tpv/home', { view: 'total', period: 'today' }, co)).body;
  assert.equal(none.none, true); assert.equal(none.value, 0);
  const term = await admin.call('POST', '/tpv/terminals', { name: 'Caja test', serie: 'TT', center_id: null }, co);
  assert.equal(term.status, 200, JSON.stringify(term.body)); const tid = term.body.id;
  assert.equal((await admin.call('POST', '/tpv/terminals', { name: 'Otra', serie: 'TT' }, co)).status, 409, 'serie repetida');
  // sin caja abierta no se vende
  const line = [{ article_id: cafe, qty: 1, price: 1.2 }];
  assert.equal((await admin.call('POST', '/tpv/sales', { terminal_id: tid, lines: line, payments: [{ method: 'tarjeta', amount: 1.2 }] }, co)).status, 409, 'caja cerrada');
  assert.equal((await admin.call('POST', `/tpv/terminals/${tid}/open`, { opening_cash: 50 }, co)).status, 200);
  const arts = (await admin.call('GET', `/tpv/articles?terminal=${tid}`, undefined, co)).body;
  assert.ok(arts.some((a) => a.id === cafe && a.code === '8400001' && a.vat === 10));
  // venta: 2 cafés (10 %), camiseta con 10 % de descuento (21 %), arreglo a mano (21 %)
  const sale = await admin.call('POST', '/tpv/sales', { terminal_id: tid, lines: [{ article_id: cafe, qty: 2, price: 1.2 }, { article_id: cami, qty: 1, price: 12, discount: 10 }, { description: 'Arreglo', qty: 1, price: 5, vat: 21 }],
    payments: [{ method: 'efectivo', amount: 18.2, given: 20 }] }, co);
  assert.equal(sale.status, 200, JSON.stringify(sale.body));
  assert.equal(sale.body.code, `TT-${new Date().getFullYear()}-000001`);
  assert.equal(sale.body.total, 18.2);
  const t21 = sale.body.taxes.find((x) => x.rate === 21), t10 = sale.body.taxes.find((x) => x.rate === 10);
  assert.deepEqual([t21.base, t21.tax, t10.base, t10.tax], [13.06, 2.74, 2.18, 0.22]);
  assert.equal(sale.body.payments[0].change_given, 1.8);
  // el cobro tiene que cuadrar con el total
  assert.match((await admin.call('POST', '/tpv/sales', { terminal_id: tid, lines: line, payments: [{ method: 'efectivo', amount: 1 }] }, co)).body.error, /cobr|total/i);
  const stockOf = async () => (await admin.call('GET', `/tpv/articles?terminal=${tid}`, undefined, co)).body.find((a) => a.id === cami).stock;
  assert.equal(await stockOf(), 4);
  // devolución de la camiseta: rectificativa en serie TTR, en negativo; el stock vuelve
  const camLine = sale.body.lines.find((l) => l.article_id === cami);
  const ret = await admin.call('POST', '/tpv/returns', { terminal_id: tid, original_id: sale.body.id, lines: [{ line_id: camLine.id, qty: 1 }], reason: 'Talla', method: 'efectivo' }, co);
  assert.equal(ret.status, 200, JSON.stringify(ret.body));
  assert.match(ret.body.code, /^TTR-\d{4}-000001$/); assert.equal(ret.body.total, -10.8); assert.equal(ret.body.kind, 'return');
  assert.equal(await stockOf(), 5);
  // no se puede devolver más de lo vendido
  assert.match((await admin.call('POST', '/tpv/returns', { terminal_id: tid, original_id: sale.body.id, lines: [{ line_id: camLine.id, qty: 1 }] }, co)).body.error, /quedan 0/);
  const found = await admin.call('GET', `/tpv/tickets/find?code=${sale.body.code}`, undefined, co);
  assert.equal(found.body.lines.find((l) => l.id === camLine.id).returned, 1); assert.equal(found.body.returns.length, 1);
  // huella tipo VeriFactu: cada registro enlaza con el anterior y se puede recalcular
  const rows = await db.all("SELECT t.*, DATE_FORMAT(issued_date, '%Y-%m-%d') d FROM tpv_tickets t WHERE company_id = ? ORDER BY id", ids.company);
  const cif = (await db.get('SELECT cif FROM companies WHERE id = ?', ids.company)).cif;
  rows.forEach((r, i) => {
    assert.equal(r.prev_hash || null, i ? rows[i - 1].hash : null);
    assert.equal(r.hash, tpv.fingerprint({ nif: cif, code: r.code, date: r.d, type: r.kind === 'return' ? 'R5' : 'F2', tax: r.tax, total: r.total, prev: r.prev_hash, ts: r.hash_ts }));
  });
  // registradora: secciones con su IVA y venta «a mano» con descripción y sección
  assert.equal((await admin.call('PUT', '/tpv/sections', { sections: [{ name: 'Otros' }, { name: 'otros' }] }, co)).status, 400, 'repetida');
  const secs = await admin.call('PUT', '/tpv/sections', { sections: [{ name: 'Otros' }, { name: 'Libros', color: '#16a34a' }] }, co);
  assert.equal(secs.status, 200); assert.equal(secs.body.length, 2);
  assert.deepEqual((await admin.call('GET', '/tpv/config', undefined, co)).body.sections.map((x) => x.name), ['Otros', 'Libros']);
  const reg = await admin.call('POST', '/tpv/sales', { terminal_id: tid, lines: [{ description: 'Novela', family: 'Libros', qty: 1, price: 6, vat: 4 }], payments: [{ method: 'tarjeta', amount: 6 }] }, co);
  assert.equal(reg.status, 200, JSON.stringify(reg.body)); assert.equal(reg.body.lines[0].family, 'Libros');
  // exportación a Excel: resumen por día, tickets y líneas
  const x = await admin.call('GET', '/tpv/export/tickets.xlsx', undefined, co);
  assert.equal(x.status, 200);
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(x.body);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Por terminal e IVA', 'Por día y terminal', 'Tickets', 'Líneas', 'Donado y comprado']);
  // por terminal y tipo de IVA: 21 % (ventas 15,80, devolución −10,80), 10 % (2,40), 4 % (6,00) y el subtotal del terminal
  const pti = wb.getWorksheet('Por terminal e IVA');
  const ptiRows = []; pti.eachRow((r, i) => { if (i > 1) ptiRows.push(r.values.slice(1)); });
  assert.deepEqual(ptiRows.map((r) => [r[0], r[2], r[3], r[4], r[5]]), [['Caja test', 21, 15.8, -10.8, 5], ['Caja test', 10, 2.4, 0, 2.4], ['Caja test', 4, 6, 0, 6], ['Total Caja test', undefined, 24.2, -10.8, 13.4]]);
  assert.equal(Math.round((ptiRows[3][6] + ptiRows[3][7]) * 100) / 100, 13.4, 'base + cuota = total');
  const res = wb.getWorksheet('Por día y terminal'); const hdr = res.getRow(1).values;
  const col = (name) => hdr.indexOf(name);
  const day = res.getRow(2).values;
  assert.equal(day[col('Terminal')], 'Caja test'); assert.equal(day[col('Total')], 13.4); assert.equal(day[col('Devoluciones')], -10.8); assert.equal(day[col('Nº ventas')], 2); assert.equal(day[col('Nº devoluciones')], 1);
  assert.equal(day[col('Efectivo')], 7.4); assert.equal(day[col('Tarjeta')], 6);
  assert.equal(wb.getWorksheet('Tickets').rowCount, 4); assert.equal(wb.getWorksheet('Líneas').rowCount, 6);
  assert.equal(wb.getWorksheet('Líneas').getRow(6).values[6], 'Libros');
  // panel de inicio «Ventas del TPV»: totales con desglose, estado de las cajas y últimos tickets
  const home = (w) => admin.call('POST', '/tpv/home', w, co).then((r) => r.body);
  const byTerm = await home({ view: 'total', metric: 'net', period: 'today', group_by: 'terminal' });
  assert.equal(byTerm.value, 13.4); assert.equal(byTerm.count, 2); assert.deepEqual(byTerm.groups.map((g) => [g.label, g.value]), [['Caja test', 13.4]]);
  assert.equal(byTerm.series.length, 6); assert.equal(byTerm.prev_label, 'ayer');
  assert.deepEqual((await home({ metric: 'net', period: 'today', group_by: 'method' })).groups.map((g) => [g.label, g.value]), [['Efectivo', 7.4], ['Tarjeta', 6]]);
  assert.deepEqual((await home({ metric: 'net', period: '', group_by: 'vat' })).groups.map((g) => [g.label, g.value]), [['IVA 4 %', 6], ['IVA 21 %', 5], ['IVA 10 %', 2.4]]);
  assert.equal((await home({ metric: 'returns', period: 'today' })).value, 10.8);
  assert.equal((await home({ metric: 'count', period: 'today', group_by: 'user' })).groups[0].value, 2);
  assert.equal((await home({ metric: 'tax', period: 'today' })).value, Math.round((13.4 - ptiRows[3][6]) * 100) / 100, 'cuota = total − base');
  assert.equal((await home({ metric: 'units', period: 'today', group_by: 'family' })).groups.find((g) => g.label === 'Libros').value, 1);
  assert.equal((await home({ metric: 'net', period: 'today', terminals: [999999] })).value, 0, 'caja que no es suya: nada');
  const cajas = await home({ view: 'cajas' });
  assert.equal(cajas.cajas.length, 1); assert.equal(cajas.cajas[0].open, true); assert.equal(cajas.cajas[0].today_total, 13.4); assert.equal(cajas.cajas[0].expected_cash, 57.4);
  const last = await home({ view: 'tickets', period: 'today', limit: 3 });
  assert.equal(last.total, 3); assert.equal(last.rows[0].kind, 'sale'); assert.equal(last.rows[0].methods[0], 'Tarjeta');
  // el panel se guarda en el inicio con sus opciones; el TPV trae paneles por defecto
  const saved = (await admin.call('PUT', '/apps/_home', { widgets: [{ type: 'tpv', view: 'total', metric: 'avg', period: 'month', group_by: 'hour', terminals: [tid, 'x'], size: 'sm' }] }, co)).body.widgets[0];
  assert.deepEqual([saved.app, saved.metric, saved.group_by, saved.terminals], ['tpv', 'avg', 'hour', [tid]]);
  assert.equal((await admin.call('PUT', '/apps/_home', { widgets: [{ type: 'tpv', metric: 'tax', group_by: 'method' }] }, co)).body.widgets[0].group_by, '', 'la cuota no se reparte por forma de pago');
  await admin.call('PUT', '/apps/_home', { reset: true }, co);
  assert.ok((await admin.call('GET', '/apps/_home/sources', undefined, co)).body.find((a) => a.key === 'tpv').home.some((w) => w.view === 'cajas'));
  // IVA elegido al vender: de partida 21 (marcado) y 10; se dan de alta otros en ⚙
  assert.deepEqual((await admin.call('GET', '/tpv/config', undefined, co)).body.vat, { rates: [21, 10], default: 21 });
  const sellCard = (l) => admin.call('POST', '/tpv/sales', { terminal_id: tid, lines: [{ description: 'Varios', qty: 1, price: 2, ...l }], payments: [{ method: 'tarjeta', amount: 2 }] }, co);
  assert.equal((await sellCard({ vat: 10 })).body.lines[0].vat, 10);
  assert.equal((await sellCard({})).body.lines[0].vat, 21, 'sin IVA: el marcado');
  assert.equal((await sellCard({ vat: 5 })).status, 400, 'tipo no dado de alta');
  assert.equal((await admin.call('PUT', '/tpv/vat', { rates: [21, 10, 'abc'] }, co)).status, 400);
  const vc = await admin.call('PUT', '/tpv/vat', { rates: ['10', 21, '5'], default: 10 }, co);
  assert.deepEqual(vc.body, { rates: [21, 10, 5], default: 10 });
  assert.equal((await sellCard({ vat: 5 })).body.lines[0].vat, 5);
  assert.equal((await sellCard({})).body.lines[0].vat, 10, 'ahora el marcado es el 10');
  // caja que se quedó abierta de otro día: no se vende ni se devuelve hasta cerrarla
  const sesId = (await admin.call('GET', `/tpv/terminals/${tid}/session`, undefined, co)).body.id;
  const realOpen = (await db.get('SELECT opened_at FROM tpv_sessions WHERE id = ?', sesId)).opened_at;
  await db.run('UPDATE tpv_sessions SET opened_at = opened_at - INTERVAL 2 DAY WHERE id = ?', sesId);
  const stale = (await admin.call('GET', `/tpv/terminals/${tid}/session`, undefined, co)).body;
  assert.equal(stale.stale, true);
  const blocked = await sellCard({});
  assert.equal(blocked.status, 409); assert.match(blocked.body.error, /sigue abierta desde el .*ciérrala/);
  assert.equal((await admin.call('POST', '/tpv/home', { view: 'cajas' }, co)).body.cajas[0].stale, true);
  await db.run('UPDATE tpv_sessions SET opened_at = ? WHERE id = ?', realOpen, sesId);
  assert.equal((await admin.call('GET', `/tpv/terminals/${tid}/session`, undefined, co)).body.stale, false);
  // cierre: efectivo esperado = fondo + venta en efectivo − devolución en efectivo
  const ses = (await admin.call('GET', `/tpv/terminals/${tid}/session`, undefined, co)).body;
  assert.equal(ses.summary.expected_cash, 57.4);
  const cl = await admin.call('POST', `/tpv/sessions/${ses.id}/close`, { counted_cash: 57 }, co);
  assert.equal(cl.status, 200); assert.equal(cl.body.summary.difference, -0.4);

  // permisos: cajero/a vende pero no devuelve ni configura ni exporta
  const roles = (await admin.call('GET', '/admin/roles')).body.roles;
  const cajero = roles.find((r) => r.name === 'TPV · Cajero/a');
  assert.ok(cajero, 'rol de cajero');
  assert.equal((await admin.call('POST', '/admin/users', { name: 'Caja', email: 'caja@test.com', password: 'cajapass123', assignments: [{ company_id: ids.company, role_id: cajero.id }] })).status, 201);
  const caja = client(); assert.equal((await caja.login('caja@test.com', 'cajapass123')).status, 200);
  let cfg = (await caja.call('GET', '/tpv/config', undefined, co)).body;
  assert.equal(cfg.can.config, false); assert.equal(cfg.can.export, false);
  // sin estar asignado a la caja: no la ve ni puede vender (aunque la caja no tenga a nadie)
  assert.ok(!cfg.terminals.some((x) => x.id === tid) && cfg.terminals_total > 0, 'una caja sin asignar no la ve el cajero');
  const noAsig = await caja.call('POST', `/tpv/terminals/${tid}/open`, { opening_cash: 0 }, co);
  assert.equal(noAsig.status, 403); assert.match(noAsig.body.error, /usuarios de la caja/);
  assert.equal((await caja.call('POST', '/tpv/sales', { terminal_id: tid, lines: line, payments: [{ method: 'bizum', amount: 1.2 }] }, co)).status, 403);
  assert.equal((await caja.call('GET', `/tpv/terminals/${tid}/session`, undefined, co)).status, 403);
  const cajaId = (await admin.call('GET', '/tpv/users', undefined, co)).body.find((u) => u.email === 'caja@test.com');
  assert.deepEqual(cajaId.manages, [], 'el cajero no configura');
  assert.equal((await admin.call('PUT', '/tpv/terminal-users', { terminals: [{ id: tid, users: [cajaId.id] }] }, co)).status, 200);
  cfg = (await caja.call('GET', '/tpv/config', undefined, co)).body;
  assert.equal(cfg.terminals.find((x) => x.id === tid).can.sell, true);
  assert.equal((await caja.call('POST', `/tpv/terminals/${tid}/open`, { opening_cash: 0 }, co)).status, 200);
  const cs = await caja.call('POST', '/tpv/sales', { terminal_id: tid, lines: line, payments: [{ method: 'bizum', amount: 1.2 }] }, co);
  assert.equal(cs.status, 200);
  // quien vende también devuelve (configurar el TPV es aparte)
  const cr = await caja.call('POST', '/tpv/returns', { terminal_id: tid, original_id: cs.body.id, lines: [{ line_id: cs.body.lines[0].id, qty: 1 }], method: 'bizum' }, co);
  assert.equal(cr.status, 200, JSON.stringify(cr.body)); assert.equal(Number(cr.body.total), -1.2);
  assert.equal((await caja.call('GET', `/tpv/tickets/find?code=${encodeURIComponent(cs.body.code)}`, undefined, co)).status, 200, 'busca el ticket para devolverlo');
  // enviar el ticket por correo (SMTP de pruebas)
  {
    const { SMTPServer } = require('smtp-server'); const { simpleParser } = require('mailparser');
    const received = [];
    const smtp = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onData(stream, s2, cb) { simpleParser(stream).then((m) => { received.push(m); cb(); }, cb); } });
    await new Promise((ok) => smtp.listen(0, '127.0.0.1', ok));
    try {
      await admin.call('PUT', '/admin/settings', { smtp_host: '127.0.0.1', smtp_port: String(smtp.server.address().port), smtp_user: '', smtp_from: 'tpv@test.com', smtp_secure: '0' });
      assert.equal((await caja.call('POST', `/tpv/tickets/${cs.body.id}/email`, { to: 'no es correo' }, co)).status, 400);
      const em = await caja.call('POST', `/tpv/tickets/${cs.body.id}/email`, { to: 'Cliente@Ejemplo.org' }, co);
      assert.equal(em.status, 200, JSON.stringify(em.body));
      for (let i = 0; i < 50 && !received.length; i++) await new Promise((ok) => setTimeout(ok, 50));
      assert.equal(received.length, 1);
      assert.equal(received[0].to.text, 'cliente@ejemplo.org');
      assert.match(received[0].subject, new RegExp(cs.body.code));
      assert.match(received[0].html, /class="tk"/); assert.match(received[0].text, /TOTAL/i);
    } finally {
      await admin.call('PUT', '/admin/settings', { smtp_host: '' });
      await new Promise((ok) => smtp.close(ok));
    }
  }
  assert.equal((await caja.call('GET', '/tpv/export/tickets.xlsx', undefined, co)).status, 403);
  assert.equal((await caja.call('PUT', '/tpv/sections', { sections: [{ name: 'X' }] }, co)).status, 403);
  assert.equal((await caja.call('PUT', '/tpv/vat', { rates: [21], default: 21 }, co)).status, 403);
  assert.equal((await caja.call('POST', '/tpv/terminals', { name: 'X', serie: 'XX' }, co)).status, 403);

  // impresora de tickets (ESC/POS) y cajón portamonedas
  const ESC = require('../server/escpos');
  assert.deepEqual([...ESC.parseCode('27,112,0,25,250')], [27, 112, 0, 25, 250]);
  assert.deepEqual([...ESC.parseCode('1B 70 01 19 FA')], [27, 112, 1, 25, 250]);
  assert.throws(() => ESC.parseCode('27,300'));
  assert.equal(ESC.encode('€', 'pc858')[0], 0xd5);
  assert.throws(() => ESC.normalize({ mode: 'network', host: '8.8.8.8' }), /red local|privada|IP/i, 'solo impresoras de la red local');
  assert.equal((await caja.call('POST', `/tpv/terminals/${tid}/drawer`, {}, co)).status, 400, 'impresora del navegador: el cajón lo abre el controlador');
  const net = require('node:net');
  const got = [];
  const fake = net.createServer((sock) => { const parts = []; sock.on('data', (d) => parts.push(d)); sock.on('end', () => got.push(Buffer.concat(parts))); });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const waitGot = async (n) => { for (let i = 0; i < 50 && got.length < n; i++) await new Promise((r) => setTimeout(r, 40)); assert.equal(got.length, n); return got[n - 1]; };
  const printer = { mode: 'network', host: '127.0.0.1', port: fake.address().port, width: 42, drawer: 'cash', drawer_code: '27,112,0,25,250' };
  assert.equal((await admin.call('PUT', `/tpv/terminals/${tid}`, { name: 'Caja 1', printer: { ...printer, port: 80 } }, co)).status, 400, 'puerto no válido');
  assert.equal((await caja.call('PUT', `/tpv/terminals/${tid}`, { name: 'Caja 1', printer }, co)).status, 403);
  assert.equal((await admin.call('PUT', `/tpv/terminals/${tid}`, { name: 'Caja 1', printer }, co)).status, 200);
  const tcfg = (await caja.call('GET', '/tpv/config', undefined, co)).body.terminals.find((x) => x.id === tid);
  assert.equal(tcfg.printer.mode, 'network'); assert.equal(tcfg.printer.width, 42);
  const kick = Buffer.from([27, 112, 0, 25, 250]);
  const pr = await caja.call('POST', `/tpv/tickets/${sale.body.id}/print`, { terminal_id: tid, print: true, drawer: true }, co);
  assert.equal(pr.status, 200); assert.equal(pr.body.sent, 'network');
  let bytes = await waitGot(1);
  assert.ok(bytes.includes(Buffer.from('TOTAL')), 'ticket con el total'); assert.ok(bytes.includes(Buffer.from(sale.body.code)));
  assert.ok(bytes.includes(kick), 'abre el cajón'); assert.ok(bytes.includes(Buffer.from([0x1d, 0x56])), 'corta el papel');
  assert.equal((await caja.call('POST', `/tpv/terminals/${tid}/drawer`, { reason: 'cambio' }, co)).status, 200);
  bytes = await waitGot(2); assert.ok(bytes.equals(Buffer.concat([Buffer.from([27, 64]), kick])) || bytes.includes(kick));
  assert.ok((await admin.call('GET', `/admin/audit?q=${encodeURIComponent('Apertura del cajón')}`)).body.rows.some((r) => /cambio/.test(r.summary)), 'apertura sin venta en la auditoría');
  assert.equal((await caja.call('POST', `/tpv/terminals/${tid}/test`, {}, co)).status, 403, 'probar: solo quien configura');
  // diseño del ticket: plantilla por bloques con logotipo (1 bit para la impresora) y textos con datos
  const px = Buffer.from([0xff, 0x81]).toString('base64'); // 8×2 puntos
  const logo = { type: 'logo', size: 's', align: 'center', img: 'data:image/png;base64,iVBORw0KGgo=', raster: { 576: { w: 8, h: 2, data: px }, 384: { w: 8, h: 2, data: px } } };
  const tpl = { blocks: [logo, { type: 'text', text: '{empresa}\nTel. {telefono}\nGracias, {usuario}', align: 'center', bold: true }, { type: 'title' }, { type: 'lines', vat: true }, { type: 'total', big: true }] };
  assert.equal((await caja.call('PUT', '/tpv/ticket-template', { template: tpl }, co)).status, 403);
  assert.equal((await admin.call('PUT', '/tpv/ticket-template', { template: { blocks: [{ type: 'nada' }] } }, co)).status, 400);
  assert.equal((await admin.call('PUT', '/tpv/ticket-template', { template: { blocks: [{ ...logo, raster: {} }] } }, co)).status, 400, 'logo sin versión para la impresora');
  const tp = await admin.call('PUT', '/tpv/ticket-template', { template: tpl }, co);
  assert.equal(tp.status, 200, JSON.stringify(tp.body)); assert.equal(tp.body.template.blocks.length, 5);
  assert.equal((await caja.call('GET', '/tpv/config', undefined, co)).body.ticket_template.blocks[0].type, 'logo');
  assert.equal((await caja.call('POST', `/tpv/tickets/${sale.body.id}/print`, { terminal_id: tid, print: true }, co)).status, 200);
  bytes = await waitGot(3);
  assert.ok(bytes.includes(Buffer.from([0x1d, 0x76, 0x30, 0x00, 1, 0, 2, 0, 0xff, 0x81])), 'logotipo en la impresora (GS v 0)');
  assert.ok(bytes.includes(Buffer.from('Gracias, ')), 'texto con datos'); assert.ok(!bytes.includes(Buffer.from('Tel.')), 'renglón sin dato: no sale');
  assert.ok(!bytes.includes(Buffer.from('Entregado')), 'sin el bloque de cobros');
  const TK = require('../server/tpvticket');
  const tkRows = TK.layout(tp.body.template, { ...TK.sample({ name: 'Coop' }), user_name: 'Ana' }, { width: 32 });
  assert.ok(tkRows.every((r) => !r.s || r.s.length <= (r.big ? 16 : 32)), 'nada se sale del papel');
  assert.ok(TK.html(tkRows, { width: 32 }).includes('Gracias, Ana'));
  assert.equal((await admin.call('POST', '/tpv/ticket-template/test', { terminal_id: tid, template: tpl }, co)).status, 200);
  await waitGot(4);
  assert.equal((await admin.call('PUT', '/tpv/ticket-template', { template: null }, co)).body.template, null, 'vuelve al de serie');
  assert.equal((await admin.call('GET', '/tpv/config', undefined, co)).body.ticket_template, null);
  // USB/serie: el servidor devuelve los bytes y los manda el navegador
  const ser = await admin.call('POST', `/tpv/terminals/${tid}/test`, { printer: { mode: 'serial', baud: 19200 }, drawer: true }, co);
  assert.equal(ser.status, 200); assert.equal(ser.body.sent, 'serial'); assert.equal(ser.body.baud, 19200);
  assert.ok(Buffer.from(ser.body.bytes, 'base64').includes(kick));
  // impresora apagada o desconectada: error claro
  await new Promise((r) => fake.close(r));
  const off = await caja.call('POST', `/tpv/terminals/${tid}/drawer`, {}, co);
  assert.equal(off.status, 502); assert.match(off.body.error, /impresora/i);

  // usuarios de cada terminal: si tiene, solo ellos venden (quien configura, siempre)
  assert.equal((await admin.call('POST', '/admin/users', { name: 'Caja dos', email: 'caja2@test.com', password: 'cajapass123', assignments: [{ company_id: ids.company, role_id: cajero.id }] })).status, 201);
  const caja2 = client(); assert.equal((await caja2.login('caja2@test.com', 'cajapass123')).status, 200);
  assert.equal((await caja.call('GET', '/tpv/users', undefined, co)).status, 403);
  const sellersList = (await admin.call('GET', '/tpv/users', undefined, co)).body;
  const idOf = (email) => sellersList.find((u) => u.email === email).id;
  assert.ok(sellersList.length >= 2 && !sellersList.some((u) => u.email === 'admin@erp.local'));
  assert.equal((await admin.call('PUT', `/tpv/terminals/${tid}`, { users: [999999] }, co)).status, 400, 'usuario que no vende');
  assert.equal((await admin.call('PUT', `/tpv/terminals/${tid}`, { users: [idOf('caja2@test.com')] }, co)).status, 200);
  const sellOn = (who) => who.call('POST', '/tpv/sales', { terminal_id: tid, lines: [{ description: 'Varios', qty: 1, price: 1 }], payments: [{ method: 'tarjeta', amount: 1 }] }, co);
  const no = await sellOn(caja); assert.equal(no.status, 403); assert.match(no.body.error, /usuarios de la caja/);
  assert.ok(!(await caja.call('GET', '/tpv/config', undefined, co)).body.terminals.some((x) => x.id === tid), 'una caja con personas asignadas no la ve quien no está');
  assert.equal((await sellOn(caja2)).status, 200);
  assert.equal((await sellOn(admin)).status, 200, 'quien configura puede usar todos');
  assert.equal((await admin.call('PUT', `/tpv/terminals/${tid}`, { users: [idOf('caja2@test.com'), idOf('caja@test.com')] }, co)).status, 200);
  assert.equal((await sellOn(caja)).status, 200, 'un usuario en varios terminales / varios usuarios por terminal');
  // cuadro personas × cajas: guarda varias cajas a la vez; un cajero no puede
  assert.equal((await caja.call('PUT', '/tpv/terminal-users', { terminals: [{ id: tid, users: [] }] }, co)).status, 403);
  assert.equal((await admin.call('PUT', '/tpv/terminal-users', { terminals: [{ id: tid, users: [idOf('caja@test.com')] }] }, co)).status, 200);
  assert.equal((await sellOn(caja2)).status, 403, 'caja2 ya no está en la caja');
  assert.equal((await admin.call('PUT', '/tpv/terminal-users', { terminals: [{ id: tid, users: [idOf('caja2@test.com'), idOf('caja@test.com')] }] }, co)).status, 200);
  assert.deepEqual((await admin.call('GET', '/tpv/config', undefined, co)).body.terminals.find((x) => x.id === tid).users.sort(), [idOf('caja2@test.com'), idOf('caja@test.com')].sort());
  assert.equal((await admin.call('PUT', `/tpv/terminals/${tid}`, { users: [] }, co)).status, 200);
  assert.equal((await sellOn(caja)).status, 403, 'sin nadie asignado: solo quien configura');
  assert.equal((await sellOn(admin)).status, 200, 'el super administrador usa todas');
  // encargado/a (configura el TPV): configura todas las cajas, pero solo ve y vende en las suyas
  const encRole = roles.find((r) => r.name === 'TPV · Encargado/a');
  assert.equal((await admin.call('POST', '/admin/users', { name: 'Encargada', email: 'enc@test.com', password: 'cajapass123', assignments: [{ company_id: ids.company, role_id: encRole.id }] })).status, 201);
  const enc = client(); assert.equal((await enc.login('enc@test.com', 'cajapass123')).status, 200);
  let ec = (await enc.call('GET', '/tpv/config', undefined, co)).body.terminals.find((x) => x.id === tid);
  assert.ok(ec && ec.can.config && !ec.mine && !ec.can.sell && !ec.can.view, 'la ve para configurarla, no para usarla');
  assert.equal((await sellOn(enc)).status, 403, 'encargada sin asignar no vende');
  assert.equal((await enc.call('GET', `/tpv/terminals/${tid}/session`, undefined, co)).status, 403);
  assert.ok(!(await enc.call('GET', '/tpv/tickets', undefined, co)).body.some((x) => x.terminal_id === tid), 'ni ve sus tickets');
  const encId = (await enc.call('GET', '/tpv/users', undefined, co)).body.find((u) => u.email === 'enc@test.com').id;
  assert.equal((await enc.call('PUT', '/tpv/terminal-users', { terminals: [{ id: tid, users: [encId] }] }, co)).status, 200, 'se asigna ella misma');
  ec = (await enc.call('GET', '/tpv/config', undefined, co)).body.terminals.find((x) => x.id === tid);
  assert.ok(ec.mine && ec.can.sell && ec.can.ret);
  assert.equal((await sellOn(enc)).status, 200);
  assert.equal((await admin.call('PUT', `/tpv/terminals/${tid}`, { users: [] }, co)).status, 200);
  // copiar un usuario al dar de alta: accesos (los manda el formulario), grupos de trabajo y terminales del TPV
  assert.equal((await admin.call('PUT', `/tpv/terminals/${tid}`, { users: [idOf('caja2@test.com')] }, co)).status, 200);
  const src = (await admin.call('GET', '/admin/users')).body.find((u) => u.email === 'caja2@test.com');
  assert.equal((await admin.call('POST', '/admin/users', { name: 'Caja tres', email: 'caja3@test.com', password: 'cajapass123', copy_from: 999999, assignments: src.assignments })).status, 400);
  const cp = await admin.call('POST', '/admin/users', { name: 'Caja tres', email: 'caja3@test.com', password: 'cajapass123', copy_from: src.id,
    assignments: src.assignments.map((x) => ({ company_id: x.company_id, center_id: x.center_id, house_id: x.house_id, role_id: x.role_id })) });
  assert.equal(cp.status, 201, JSON.stringify(cp.body));
  const caja3 = client(); assert.equal((await caja3.login('caja3@test.com', 'cajapass123')).status, 200);
  assert.ok((await admin.call('GET', '/tpv/config', undefined, co)).body.terminals.find((x) => x.id === tid).users.includes(cp.body.id), 'copia los terminales');
  assert.equal((await sellOn(caja3)).status, 200, 'vende como el usuario copiado');
  assert.equal((await sellOn(caja)).status, 403);
});

test('TPV: donado y comprado; valor de la donación frente a lo cobrado (regateo) en el Excel', async () => {
  const co = { company: ids.company };
  const mesa = await admin.call('POST', '/apps/tpv_articulos/records', { center_id: null, data: { nombre: 'Mesa', precio: 100, iva: '21', familia: 'Hogar', activo: true, origen: 'Donado', valor_donacion: 100 } }, co);
  assert.equal(mesa.status, 201, JSON.stringify(mesa.body));
  const silla = await admin.call('POST', '/apps/tpv_articulos/records', { center_id: null, data: { nombre: 'Silla', precio: 20, iva: '21', familia: 'Hogar', activo: true, origen: 'Donado' } }, co);
  const term = await admin.call('POST', '/tpv/terminals', { name: 'Rastro', serie: 'TD', center_id: null }, co); const tid = term.body.id;
  assert.equal((await admin.call('POST', `/tpv/terminals/${tid}/open`, { opening_cash: 0 }, co)).status, 200);
  const arts = (await admin.call('GET', `/tpv/articles?terminal=${tid}`, undefined, co)).body;
  assert.deepEqual(['origin', 'donation_value'].map((k) => arts.find((a) => a.id === mesa.body.id)[k]), ['donado', 100]);
  // sección «Ropa» donada; «Comercio» comprada
  assert.equal((await admin.call('PUT', '/tpv/sections', { sections: [{ name: 'Ropa', origin: 'donado' }, { name: 'Comercio', origin: 'comprado' }, { name: 'Otros', origin: 'raro' }] }, co)).status, 200);
  const secs = (await admin.call('GET', '/tpv/config', undefined, co)).body.sections;
  assert.deepEqual(secs.map((x) => x.origin || null), ['donado', 'comprado', null]);
  // mesa valorada en 100 € vendida en 90 € (regateo), 2 sillas sin valor apuntado (valen su precio), ropa donada, comercio y una línea cambiada a mano
  const sale = await admin.call('POST', '/tpv/sales', { terminal_id: tid, lines: [
    { article_id: mesa.body.id, qty: 1, price: 90 }, { article_id: silla.body.id, qty: 2, price: 15 },
    { description: 'Abrigo', family: 'Ropa', qty: 1, price: 8, vat: 21 }, { description: 'Café', family: 'Comercio', qty: 1, price: 4, vat: 10 },
    { description: 'Lámpara', family: 'Comercio', qty: 1, price: 6, vat: 21, origin: 'donado' }], payments: [{ method: 'efectivo', amount: 138 }] }, co);
  assert.equal(sale.status, 200, JSON.stringify(sale.body));
  const L = sale.body.lines.map((l) => [l.description, l.origin, l.donation_value === null ? null : Number(l.donation_value)]);
  assert.deepEqual(L, [['Mesa', 'donado', 100], ['Silla', 'donado', 40], ['Abrigo', 'donado', 8], ['Café', 'comprado', null], ['Lámpara', 'donado', 6]]);
  // devolución de una silla: el valor de la donación vuelve en proporción
  const sl = sale.body.lines.find((l) => l.description === 'Silla');
  const ret = await admin.call('POST', '/tpv/returns', { terminal_id: tid, original_id: sale.body.id, lines: [{ line_id: sl.id, qty: 1 }], method: 'efectivo' }, co);
  assert.equal(ret.status, 200, JSON.stringify(ret.body));
  assert.deepEqual([ret.body.lines[0].origin, Number(ret.body.lines[0].donation_value)], ['donado', -20]);
  // Excel: columnas en «Líneas» y hoja «Donado y comprado» con la diferencia (cobrado − valor de la donación)
  const x = await admin.call('GET', `/tpv/export/tickets.xlsx?terminal=${tid}`, undefined, co);
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(x.body);
  const wl = wb.getWorksheet('Líneas'); const hl = wl.getRow(1).values;
  const mesaRow = wl.getRow(2).values;
  assert.deepEqual([mesaRow[hl.indexOf('Descripción')], mesaRow[hl.indexOf('Origen')], mesaRow[hl.indexOf('Importe')], mesaRow[hl.indexOf('Valor de la donación')], mesaRow[hl.indexOf('Diferencia')]], ['Mesa', 'Donado', 90, 100, -10]);
  const wo = wb.getWorksheet('Donado y comprado'); const ho = wo.getRow(1).values; const rows = [];
  wo.eachRow((r, i) => { if (i > 1) rows.push(r.values); });
  const pick = (r) => [r[ho.indexOf('Terminal')], r[ho.indexOf('Origen')], r[ho.indexOf('IVA %')], r[ho.indexOf('Cobrado')], r[ho.indexOf('Valor de la donación')], r[ho.indexOf('Diferencia')]];
  // donado 21 %: mesa 90 + 2 sillas 30 − 1 silla 15 + abrigo 8 + lámpara 6 = 119; valor 100 + 40 − 20 + 8 + 6 = 134; diferencia −15
  assert.deepEqual(rows.filter((r) => r[ho.indexOf('Terminal')] === 'Rastro').map(pick), [['Rastro', 'Donado', 21, 119, 134, -15], ['Rastro', 'Comprado', 10, 4, undefined, undefined]]);
  const totDon = rows.find((r) => r[ho.indexOf('Terminal')] === 'TOTAL DONADO');
  assert.deepEqual([totDon[ho.indexOf('Cobrado')], totDon[ho.indexOf('Valor de la donación')], totDon[ho.indexOf('Diferencia')]], [119, 134, -15]);
  // panel de inicio: por donado / comprado
  const g = (await admin.call('POST', '/tpv/home', { view: 'total', metric: 'net', period: 'today', group_by: 'origin', terminals: [tid] }, co)).body.groups;
  assert.deepEqual(g.map((r) => [r.label, r.value]), [['Donado', 119], ['Comprado', 4]]);
  // registradora: sin origen en la sección, donado; valor de la donación escrito en la línea (por unidad)
  const s2 = await admin.call('POST', '/tpv/sales', { terminal_id: tid, lines: [
    { description: 'Varios', family: 'Otros', qty: 1, price: 3, vat: 21 },
    { description: 'Sofá', family: 'Otros', qty: 2, price: 40, vat: 21, donation_unit: 50 },
    { article_id: mesa.body.id, qty: 1, price: 80, donation_unit: '120' }], payments: [{ method: 'tarjeta', amount: 163 }] }, co);
  assert.equal(s2.status, 200, JSON.stringify(s2.body));
  assert.deepEqual(s2.body.lines.map((l) => [l.origin, Number(l.donation_value)]), [['donado', 3], ['donado', 100], ['donado', 120]]);
  assert.equal((await admin.call('POST', '/tpv/sales', { terminal_id: tid, lines: [{ description: 'X', family: 'Otros', qty: 1, price: 1, vat: 21, donation_unit: 'abc' }], payments: [{ method: 'tarjeta', amount: 1 }] }, co)).status, 400);
});

test('TPV: el ticket con datos del centro (dirección, teléfono) y de otras apps', async () => {
  const co = { company: ids.company };
  const tf = await admin.call('POST', '/admin/entity-fields/centers', { label: 'Teléfono de la tienda', type: 'text' });
  assert.equal(tf.status, 201); const tk = tf.body.key;
  assert.equal((await admin.call('PUT', `/admin/centers/${ids.c1}`, { address: 'C/ Mayor 1, Santander', extra: { [tk]: '942 000 111' } })).status, 200);
  const veh = await admin.call('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '5555LLL', marca: 'Ford' } }, co);
  assert.equal(veh.status, 201, JSON.stringify(veh.body));
  const term = await admin.call('POST', '/tpv/terminals', { name: 'Tienda centro', serie: 'TC', center_id: ids.c1 }, co); const tid = term.body.id;
  // el diseñador ofrece los datos del centro, de la empresa y de las otras apps
  const cfg = (await admin.call('GET', '/tpv/config', undefined, co)).body;
  const keys = cfg.ticket_fields.flatMap((g) => g.items.map((i) => i.key));
  for (const k of ['centro_direccion', `centro.${tk}`, 'app.vehiculos.matricula']) assert.ok(keys.includes(k), k);
  assert.ok(!keys.some((k) => /^app\.tpv(_articulos)?\./.test(k)), 'sin las apps del propio TPV');
  assert.equal((await admin.call('PUT', '/tpv/ticket-template', { template: { blocks: [{ type: 'text', text: '{app.noexiste.x}' }] } }, co)).status, 400);
  // quien configura el TPV sin acceso a Vehículos: ni se le ofrece ni puede guardarlo
  const enc = (await admin.call('GET', '/admin/roles')).body.roles.find((r) => r.name === 'TPV · Encargado/a');
  assert.equal((await admin.call('POST', '/admin/users', { name: 'Encargada', email: 'enc.tk@test.com', password: 'cajapass123', assignments: [{ company_id: ids.company, role_id: enc.id }] })).status, 201);
  const ec = client(); assert.equal((await ec.login('enc.tk@test.com', 'cajapass123')).status, 200);
  const ek = (await ec.call('GET', '/tpv/config', undefined, co)).body.ticket_fields.flatMap((g) => g.items.map((i) => i.key));
  assert.ok(ek.includes('centro_direccion') && !ek.some((k) => k.startsWith('app.vehiculos.')), 'no ofrece apps que no ve');
  const den = await ec.call('PUT', '/tpv/ticket-template', { template: { blocks: [{ type: 'text', text: '{app.vehiculos.matricula}' }] } }, co);
  assert.equal(den.status, 403); assert.match(den.body.error, /Vehículos/);
  const tpl = { blocks: [{ type: 'text', text: '{centro}\n{centro_direccion}\nTel. {centro.' + tk + '}\nFurgoneta {app.vehiculos.matricula}\nFax {centro.fax}', align: 'center' }, { type: 'total' }] };
  assert.equal((await admin.call('PUT', '/tpv/ticket-template', { template: tpl }, co)).status, 200);
  try {
    const pv = await admin.call('POST', '/tpv/ticket-vars', { terminal_id: tid, keys: ['centro_direccion', `centro.${tk}`, 'app.vehiculos.matricula', 'mal; drop'] }, co);
    assert.deepEqual(pv.body, { centro_direccion: 'C/ Mayor 1, Santander', [`centro.${tk}`]: '942 000 111', 'app.vehiculos.matricula': '5555LLL' });
    assert.equal((await admin.call('POST', `/tpv/terminals/${tid}/open`, { opening_cash: 0 }, co)).status, 200);
    const s = await admin.call('POST', '/tpv/sales', { terminal_id: tid, lines: [{ description: 'Libro', family: 'Otros', qty: 1, price: 3, vat: 4 }], payments: [{ method: 'tarjeta', amount: 3 }] }, co);
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const TK = require('../server/tpvticket');
    const txt = TK.layout(tpl, s.body, { width: 42 }).map((r) => (r.s || '').trim()).join('\n');
    assert.match(txt, /C\/ Mayor 1, Santander/); assert.match(txt, /Tel\. 942 000 111/); assert.match(txt, /Furgoneta 5555LLL/);
    assert.doesNotMatch(txt, /Dato|Fax|\{/, 'los datos que no hay no salen (ni el renglón)');
    // un centro sin teléfono: el renglón no sale
    const t2 = await admin.call('POST', '/tpv/terminals', { name: 'Sin centro', serie: 'TZ', center_id: null }, co);
    const pv2 = await admin.call('POST', '/tpv/ticket-vars', { terminal_id: t2.body.id, keys: [`centro.${tk}`] }, co);
    assert.deepEqual(pv2.body, { [`centro.${tk}`]: '' });
  } finally {
    await admin.call('PUT', '/tpv/ticket-template', { template: null }, co);
  }
});

test('TPV: empresa que no vende donaciones, precio de compra y margen, cajas de dos empresas en un puesto', async () => {
  const co = { company: ids.company };
  const coopId = (await admin.call('POST', '/admin/companies', { name: 'Cooperativa del rastro' })).body.id;
  const cc = { company: coopId };
  // la cooperativa compra y vende: sin donaciones
  const op = await admin.call('PUT', '/tpv/options', { donations: false, color: '#0d9488' }, cc);
  assert.equal(op.status, 200); assert.equal(op.body.donations, false);
  let ccfg = (await admin.call('GET', '/tpv/config', undefined, cc)).body;
  assert.equal(ccfg.donations, false); assert.equal(ccfg.color, '#0d9488');
  assert.equal((await admin.call('GET', '/tpv/config', undefined, co)).body.donations, true, 'la otra empresa sigue con donaciones');
  // en sus artículos no salen «Origen» ni «Valor de la donación» (en la otra empresa, sí)
  const fk = async (o) => (await admin.call('GET', '/apps/tpv_articulos', undefined, o)).body.fields.map((f) => f.key);
  const kc = await fk(cc); const ka = await fk(co);
  assert.ok(!kc.includes('origen') && !kc.includes('valor_donacion') && kc.includes('precio_compra'), kc.join(','));
  assert.ok(ka.includes('origen') && ka.includes('valor_donacion'));
  const tB = (await admin.call('POST', '/tpv/terminals', { name: 'Rastro coop', serie: 'RC' }, cc)).body.id;
  const tA = (await admin.call('POST', '/tpv/terminals', { name: 'Rastro asoc', serie: 'RA' }, co)).body.id;
  // artículo con precio de compra (opcional) y otro sin él
  const a1 = await admin.call('POST', '/apps/tpv_articulos/records', { data: { nombre: 'Aceite 1 l', precio: 6.05, iva: '21', precio_compra: 3 } }, cc);
  assert.equal(a1.status, 201, JSON.stringify(a1.body));
  const a2 = (await admin.call('POST', '/apps/tpv_articulos/records', { data: { nombre: 'Jabón', precio: 2.42, iva: '21' } }, cc)).body.id;
  assert.equal((await admin.call('POST', `/tpv/terminals/${tB}/open`, { opening_cash: 20 }, cc)).status, 200);
  const sale = await admin.call('POST', '/tpv/sales', { terminal_id: tB, lines: [{ article_id: a1.body.id, qty: 2, price: 6.05 }, { article_id: a2, qty: 1, price: 2.42 }, { description: 'Varios', qty: 1, price: 5, origin: 'donado', donation_unit: 9 }],
    payments: [{ method: 'efectivo', amount: 19.52 }] }, cc);
  assert.equal(sale.status, 200, JSON.stringify(sale.body));
  const ls = (await db.all('SELECT origin, donation_value, cost FROM tpv_lines WHERE ticket_id = ? ORDER BY line_no', sale.body.id));
  assert.deepEqual(ls.map((l) => l.origin), ['comprado', 'comprado', 'comprado'], 'sin donaciones: todo es comprado');
  assert.ok(ls.every((l) => l.donation_value === null));
  assert.deepEqual(ls.map((l) => (l.cost === null ? null : Number(l.cost))), [3, null, null]);
  // Excel: coste y margen (aceite: 2 × 5,00 sin IVA − 2 × 3 = 4,00), sin la hoja de donaciones
  const x = await admin.call('GET', '/tpv/export/tickets.xlsx', undefined, cc);
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(x.body);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Por terminal e IVA', 'Por día y terminal', 'Tickets', 'Líneas', 'Coste y margen']);
  const lh = wb.getWorksheet('Líneas').getRow(1).values.slice(1);
  assert.ok(!lh.includes('Origen') && lh.includes('Margen'), lh.join('|'));
  const cmRows = []; wb.getWorksheet('Coste y margen').eachRow((r, i) => { if (i > 1) cmRows.push(r.values.slice(1)); });
  const tot = cmRows.find((r) => r[0] === 'TOTAL');
  assert.deepEqual([tot[4], tot[5], tot[6], tot[7]], [10, 6, 4, 40]); // vendido sin IVA, coste, margen, %
  assert.equal(tot[8], 6.13); // jabón (2,00) y «Varios» (4,13) sin precio de compra
  // devolver el aceite resta su coste
  const r1 = await admin.call('POST', '/tpv/returns', { terminal_id: tB, original_id: sale.body.id, lines: [{ line_id: sale.body.lines[0].id, qty: 1 }] }, cc);
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(Number((await db.get('SELECT cost FROM tpv_lines WHERE ticket_id = ?', r1.body.id)).cost), 3);

  // emparejar la caja de la asociación con la de la cooperativa (el mismo puesto)
  const cand = (await admin.call('GET', `/tpv/pair-candidates?terminal=${tA}`, undefined, co)).body;
  assert.ok(cand.some((t) => t.id === tB && t.company_id === coopId), 'ofrece la caja de la otra empresa');
  assert.ok(!cand.some((t) => t.id === tA), 'no la propia');
  assert.equal((await admin.call('PUT', `/tpv/terminals/${tA}`, { pair_id: tA }, co)).status, 403, 'no consigo misma');
  assert.equal((await admin.call('PUT', `/tpv/terminals/${tA}`, { pair_id: tB }, co)).status, 200);
  const pa = (await admin.call('GET', '/tpv/config', undefined, co)).body.terminals.find((t) => t.id === tA).pair;
  assert.deepEqual([pa.id, pa.company_id, pa.company_name, pa.color, pa.usable], [tB, coopId, 'Cooperativa del rastro', '#0d9488', true]);
  ccfg = (await admin.call('GET', '/tpv/config', undefined, cc)).body;
  assert.equal(ccfg.terminals.find((t) => t.id === tB).pair.id, tA, 'emparejadas en los dos sentidos');

  // cajero/a solo de la asociación: no ve la caja de la cooperativa ni puede cerrarla
  const cajero = (await admin.call('GET', '/admin/roles')).body.roles.find((r) => r.name === 'TPV · Cajero/a');
  assert.equal((await admin.call('POST', '/admin/users', { name: 'Caja rastro', email: 'caja.rastro@test.com', password: 'cajapass123', assignments: [{ company_id: ids.company, role_id: cajero.id }] })).status, 201);
  const uid = (await db.get('SELECT id FROM users WHERE email = ?', 'caja.rastro@test.com')).id;
  assert.equal((await admin.call('PUT', '/tpv/terminal-users', { terminals: [{ id: tA, users: [uid] }] }, co)).status, 200);
  const cj = client(); assert.equal((await cj.login('caja.rastro@test.com', 'cajapass123')).status, 200);
  assert.equal((await cj.call('GET', '/tpv/config', undefined, co)).body.terminals.find((t) => t.id === tA).pair.usable, false);

  // cierre del puesto: un cajón con el dinero de las dos empresas
  assert.equal((await admin.call('POST', `/tpv/terminals/${tA}/open`, { opening_cash: 30 }, co)).status, 200);
  assert.equal((await admin.call('POST', '/tpv/sales', { terminal_id: tA, lines: [{ description: 'Mesa', qty: 1, price: 40 }], payments: [{ method: 'efectivo', amount: 40 }] }, co)).status, 200);
  const sA = (await admin.call('GET', `/tpv/terminals/${tA}/session`, undefined, co)).body;
  const sB = (await admin.call('GET', `/tpv/terminals/${tB}/session`, undefined, cc)).body;
  assert.equal(sA.summary.expected_cash, 70); // 30 + 40
  const expB = sB.summary.expected_cash; // 20 + 19,52 − 6,05
  assert.equal(expB, 33.47);
  const den = await cj.call('POST', `/tpv/sessions/${sA.id}/close`, { counted_cash: 100, joint: true }, co);
  assert.equal(den.status, 403);
  assert.equal((await admin.call('POST', `/tpv/sessions/${sA.id}/close`, { counted_cash: 0, joint: true, difference_to: 'pair' }, co)).status, 400, 'no puede quedar en negativo');
  const cl = await admin.call('POST', `/tpv/sessions/${sA.id}/close`, { counted_cash: C2(70 + expB - 1), joint: true, difference_to: 'pair', notes: 'Falta un euro' }, co);
  assert.equal(cl.status, 200, JSON.stringify(cl.body));
  assert.equal(cl.body.summary.difference, 0); assert.equal(cl.body.summary.counted_cash, 70);
  assert.equal(cl.body.pair.summary.difference, -1); assert.equal(cl.body.pair.summary.counted_cash, C2(expB - 1));
  assert.equal(cl.body.pair.company_name, 'Cooperativa del rastro');
  assert.match(cl.body.pair.notes, /Falta un euro · Cierre conjunto del puesto/);
  assert.equal((await admin.call('GET', `/tpv/terminals/${tB}/session`, undefined, cc)).body, null, 'la de la cooperativa también cerrada');
  // con la otra ya cerrada no hay cierre conjunto
  assert.equal((await admin.call('POST', `/tpv/terminals/${tA}/open`, { opening_cash: 0 }, co)).status, 200);
  const sA2 = (await admin.call('GET', `/tpv/terminals/${tA}/session`, undefined, co)).body;
  assert.equal((await admin.call('POST', `/tpv/sessions/${sA2.id}/close`, { counted_cash: 0, joint: true }, co)).status, 409);
  assert.equal((await admin.call('POST', `/tpv/sessions/${sA2.id}/close`, { counted_cash: 0 }, co)).status, 200);
  // desemparejar quita el enlace en las dos
  assert.equal((await admin.call('PUT', `/tpv/terminals/${tA}`, { pair_id: null }, co)).status, 200);
  assert.equal((await admin.call('GET', '/tpv/config', undefined, cc)).body.terminals.find((t) => t.id === tB).pair, null);

  // eliminar una caja: preguntando si se guardan sus tickets o se borran
  assert.equal((await admin.call('PUT', `/tpv/terminals/${tA}`, { pair_id: tB }, co)).status, 200);
  const us = (await admin.call('GET', `/tpv/terminals/${tA}/usage`, undefined, co)).body;
  assert.equal(us.tickets, 1); assert.equal(us.open, false); assert.ok(us.sessions >= 2);
  assert.equal((await cj.call('DELETE', `/tpv/terminals/${tA}?tickets=keep`, undefined, co)).status, 403, 'cajero/a no');
  assert.equal(us.can_delete_all, true, 'el super admin puede borrarla con todo');
  // un encargado/a (configura el TPV) puede eliminarla guardando los tickets, pero no borrarlos
  const encR = (await admin.call('GET', '/admin/roles')).body.roles.find((r) => r.name === 'TPV · Encargado/a');
  await admin.call('POST', '/admin/users', { name: 'Enc rastro', email: 'enc.rastro@test.com', password: 'encpass1234', assignments: [{ company_id: ids.company, role_id: encR.id }] });
  const en = client(); await en.login('enc.rastro@test.com', 'encpass1234');
  assert.equal((await en.call('GET', `/tpv/terminals/${tA}/usage`, undefined, co)).body.can_delete_all, false);
  assert.equal((await en.call('DELETE', `/tpv/terminals/${tA}?tickets=delete`, undefined, co)).status, 403, 'solo el super admin borra tickets');
  assert.equal((await admin.call('DELETE', `/tpv/terminals/${tA}`, undefined, co)).status, 400, 'hay que decir qué se hace con los tickets');
  const tOpen = (await admin.call('POST', '/tpv/terminals', { name: 'Abierta', serie: 'AB' }, co)).body.id;
  await admin.call('POST', `/tpv/terminals/${tOpen}/open`, { opening_cash: 0 }, co);
  assert.equal((await admin.call('DELETE', `/tpv/terminals/${tOpen}?tickets=delete`, undefined, co)).status, 409, 'abierta no');
  // guardando los tickets: la caja desaparece, pero sus tickets siguen en las consultas; su serie no se reutiliza
  const dk = await admin.call('DELETE', `/tpv/terminals/${tA}?tickets=keep`, undefined, co);
  assert.equal(dk.status, 200, JSON.stringify(dk.body)); assert.equal(dk.body.tickets, 1);
  assert.ok(!(await admin.call('GET', '/tpv/config', undefined, co)).body.terminals.some((t) => t.id === tA));
  assert.equal((await admin.call('GET', '/tpv/config', undefined, cc)).body.terminals.find((t) => t.id === tB).pair, null, 'se deshace el emparejamiento');
  assert.equal((await admin.call('GET', '/tpv/tickets', undefined, co)).body.filter((x) => x.terminal_id === tA).length, 1, 'sus tickets siguen');
  assert.equal((await admin.call('POST', `/tpv/terminals/${tA}/open`, { opening_cash: 0 }, co)).status, 404);
  // un ticket de la caja eliminada se puede devolver desde otra caja de la empresa
  const mesa = (await admin.call('GET', '/tpv/tickets', undefined, co)).body.find((x) => x.terminal_id === tA && x.kind === 'sale');
  const mesaT = (await admin.call('GET', `/tpv/tickets/${mesa.id}`, undefined, co)).body;
  assert.equal(Number(mesaT.terminal_deleted), 1);
  const rm = await admin.call('POST', '/tpv/returns', { terminal_id: tOpen, original_id: mesa.id, lines: [{ line_id: mesaT.lines[0].id, qty: 1 }], payments: [{ method: 'efectivo', amount: 40 }] }, co);
  assert.equal(rm.status, 200, JSON.stringify(rm.body));
  await admin.call('POST', `/tpv/sessions/${(await admin.call('GET', `/tpv/terminals/${tOpen}/session`, undefined, co)).body.id}/close`, { counted_cash: 0 }, co);
  assert.equal((await admin.call('DELETE', `/tpv/terminals/${tOpen}?tickets=delete`, undefined, co)).status, 409, 'devolvió un ticket de otra caja: no se puede borrar todo');
  assert.equal((await admin.call('DELETE', `/tpv/terminals/${tOpen}?tickets=keep`, undefined, co)).status, 200);
  assert.equal((await admin.call('POST', '/tpv/terminals', { name: 'Otra RA', serie: 'RA' }, co)).status, 409, 'serie reservada');
  // borrando todo: la caja de la cooperativa con su venta, su devolución y sus cierres
  const nB = Number((await db.get('SELECT COUNT(*) n FROM tpv_tickets WHERE terminal_id = ?', tB)).n);
  assert.ok(nB >= 2);
  const dd = await admin.call('DELETE', `/tpv/terminals/${tB}?tickets=delete`, undefined, cc);
  assert.equal(dd.status, 200, JSON.stringify(dd.body)); assert.equal(dd.body.tickets, nB);
  for (const t of ['tpv_tickets', 'tpv_sessions', 'tpv_terminals']) assert.equal(Number((await db.get(`SELECT COUNT(*) n FROM ${t} WHERE ${t === 'tpv_terminals' ? 'id' : 'terminal_id'} = ?`, tB)).n), 0, t);
  assert.equal(Number((await db.get('SELECT COUNT(*) n FROM tpv_lines WHERE ticket_id = ?', sale.body.id)).n), 0);
  assert.equal((await db.get('SELECT last_hash FROM tpv_chain WHERE company_id = ?', coopId)).last_hash, null, 'la cadena sigue desde lo que queda');
  // y la cooperativa puede volver a usar la serie
  assert.equal((await admin.call('POST', '/tpv/terminals', { name: 'Rastro coop 2', serie: 'RC' }, cc)).status, 200);
});
function C2(v) { return Math.round(v * 100) / 100; }

// ---------- dominio (Active Directory simulado con ldapjs) ----------
test('dominio: solo el grupo, grupos anidados, alta automática y usuario del dominio', async () => {
  const ldapjs = require('ldapjs');
  const BASE = 'dc=reto,dc=local';
  const SVC = 'cn=svc-erp,ou=servicios,' + BASE;
  const GROUP = 'cn=erp-usuarios,ou=grupos,' + BASE;
  const SUB = 'cn=oficina,ou=grupos,' + BASE; // grupo dentro del grupo
  const people = {
    'cn=ana lopez,ou=gente,dc=reto,dc=local': { pass: 'ClaveAna1', groups: [GROUP], attrs: { sAMAccountName: 'ana.lopez', mail: 'ana.lopez@reto.local', displayName: 'Ana López', userAccountControl: '512' } },
    'cn=luis,ou=gente,dc=reto,dc=local': { pass: 'ClaveLuis1', groups: [SUB], attrs: { sAMAccountName: 'luis', userPrincipalName: 'luis@reto.local', mail: 'luis@reto.local', displayName: 'Luis Gil', userAccountControl: '512' } },
    'cn=pepe,ou=gente,dc=reto,dc=local': { pass: 'ClavePepe1', groups: [], attrs: { sAMAccountName: 'pepe', mail: 'pepe@reto.local', displayName: 'Pepe', userAccountControl: '512' } },
    'cn=baja,ou=gente,dc=reto,dc=local': { pass: 'ClaveBaja1', groups: [GROUP], attrs: { sAMAccountName: 'baja', mail: 'baja@reto.local', displayName: 'De baja', userAccountControl: '514' } },
  };
  const nestedOf = (groups) => groups.flatMap((g) => (g === SUB ? [SUB, GROUP] : [g]));
  const server = ldapjs.createServer();
  server.bind(BASE, (req, res, next) => {
    const dn = req.dn.toString().replace(/\s*,\s*/g, ',').toLowerCase(); const pw = req.credentials;
    if (dn === SVC && pw === 'svc-clave') { res.end(); return next(); }
    const p = people[dn];
    if (p && p.pass === pw) { res.end(); return next(); }
    return next(new ldapjs.InvalidCredentialsError('80090308: LdapErr: DSID-0C09044E, comment: AcceptSecurityContext error, data 52e, v4563'));
  });
  server.search(BASE, (req, res, next) => {
    const f = req.filter.toString();
    const m = /distinguishedName=([^)]*)\)\(memberOf(:1\.2\.840\.113556\.1\.4\.1941:)?=([^)]*)\)/i.exec(f);
    const unesc = (v) => v.replace(/\\([0-9a-f]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16))).toLowerCase();
    if (m) { // comprobación de grupo (con la regla de grupos anidados, o directa)
      const dn = unesc(m[1]); const g = unesc(m[3]); const p = people[dn];
      if (p && (m[2] ? nestedOf(p.groups) : p.groups).includes(g)) res.send({ dn, attributes: { distinguishedName: dn } });
      res.end(); return next();
    }
    res.attributes = res.attributes.map((x) => x.toLowerCase());
    const low = (a, dn) => Object.fromEntries(Object.entries({ ...a, distinguishedName: dn }).map(([k, v]) => [k.toLowerCase(), v]));
    if (/objectClass=group/i.test(f)) { // grupos por nombre (para proponer el DN)
      const cn = unesc((/\(cn=([^)]*)\)/i.exec(f) || [])[1] || '');
      for (const gdn of [GROUP, SUB]) if (gdn.startsWith(`cn=${cn},`)) res.send({ dn: gdn, attributes: { distinguishedname: gdn } });
      res.end(); return next();
    }
    const mo = /\(memberOf(:1\.2\.840\.113556\.1\.4\.1941:)?=([^)]*)\)\)$/i.exec(f);
    if (mo && !/distinguishedName=/i.test(f)) { // personas del grupo
      const grp = unesc(mo[2]);
      for (const [dn, p] of Object.entries(people)) if ((mo[1] ? nestedOf(p.groups) : p.groups).includes(grp)) res.send({ dn, attributes: low(p.attrs, dn) });
      res.end(); return next();
    }
    const g = /^\(distinguishedName=([^)]*)\)$/i.exec(f);
    if (g) { if ([GROUP, SUB].includes(unesc(g[1]))) res.send({ dn: unesc(g[1]), attributes: { cn: 'grupo' } }); res.end(); return next(); }
    res.attributes = res.attributes.map((x) => x.toLowerCase()); // (ldapjs compara los nombres pedidos sin pasarlos a minúsculas)
    const who = /sAMAccountName=([^)]*)\)/i.exec(f); // búsqueda de la cuenta por usuario, UPN o correo
    const x = who && unesc(who[1]);
    for (const [dn, p] of Object.entries(people)) {
      const a = p.attrs;
      if (x && [a.sAMAccountName, a.userPrincipalName, a.mail].some((v) => v && v.toLowerCase() === x)) res.send({ dn, attributes: Object.fromEntries(Object.entries({ ...a, distinguishedName: dn }).map(([k, v]) => [k.toLowerCase(), v])) });
    }
    res.end(); return next();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `ldap://127.0.0.1:${server.address().port}`;
  try {
    const roles = (await admin.call('GET', '/admin/roles')).body.roles;
    const role = roles.find((r) => !/admin/i.test(r.name)) || roles[0];
    // ajustes: se guardan y la contraseña de la cuenta de servicio no vuelve en claro
    const cfg = { ldap_enabled: '1', ldap_url: url, ldap_base_dn: BASE, ldap_bind_dn: SVC, ldap_bind_password: 'svc-clave', ldap_group_dn: GROUP, ldap_nested: '1',
      ldap_auto_create: '1', ldap_default_company: String(ids.company), ldap_default_center: String(ids.c1), ldap_default_role: String(role.id), ldap_timeout: '3' };
    assert.equal((await admin.call('PUT', '/admin/settings', { ...cfg, ldap_url: 'http://dc1' })).status, 400, 'dirección no válida');
    const sv = await admin.call('PUT', '/admin/settings', cfg);
    assert.equal(sv.status, 200, JSON.stringify(sv.body));
    assert.notEqual((await admin.call('GET', '/admin/settings')).body.ldap_bind_password, 'svc-clave');
    assert.match((await db.get("SELECT value FROM settings WHERE `key` = 'ldap_bind_password'")).value, /^enc:/);
    // prueba desde Ajustes
    const t = await admin.call('POST', '/admin/access/ldap/test', { username: 'luis' });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.equal(t.body.in_group, true, JSON.stringify(t.body) + 'luis está en un grupo que es miembro del grupo permitido');
    assert.equal((await admin.call('POST', '/admin/access/ldap/test', { username: 'pepe' })).body.in_group, false);

    // primera vez: se crea el usuario con la empresa, el centro y el rol por defecto
    const ana = client();
    const r1 = await ana.login('RETO\\ana.lopez', 'ClaveAna1');
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    const u = await db.get("SELECT * FROM users WHERE email = 'ana.lopez@reto.local'");
    assert.equal(u.ad_username, 'ana.lopez'); assert.equal(u.auth_method, 'ldap'); assert.equal(u.password_hash, null); assert.equal(u.name, 'Ana López');
    const asg = await db.all('SELECT * FROM user_assignments WHERE user_id = ?', u.id);
    assert.equal(asg.length, 1); assert.equal(asg[0].company_id, ids.company); assert.equal(asg[0].center_id, ids.c1); assert.equal(asg[0].role_id, role.id);
    // después: con el usuario, el correo o el UPN; la contraseña es la del dominio
    assert.equal((await client().login('ana.lopez', 'ClaveAna1')).status, 200);
    assert.equal((await client().login('ana.lopez@reto.local', 'ClaveAna1')).status, 200);
    assert.equal((await client().login('ana.lopez', 'mala')).status, 401);
    // grupo anidado sí; fuera del grupo, cuenta desactivada: no (ni se crean)
    assert.equal((await client().login('luis@reto.local', 'ClaveLuis1')).status, 200);
    const pe = await client().login('pepe', 'ClavePepe1');
    assert.equal(pe.status, 401); assert.match(pe.body.error, /grupo/);
    assert.equal((await client().login('baja', 'ClaveBaja1')).status, 401);
    assert.ok(!(await db.get("SELECT id FROM users WHERE email IN ('pepe@reto.local', 'baja@reto.local')")));
    // un usuario del ERP ya existente con ese correo se enlaza (no se duplica)
    const n0 = Number((await db.get('SELECT COUNT(*) n FROM users')).n);
    assert.equal((await client().login('luis', 'ClaveLuis1')).status, 200);
    assert.equal(Number((await db.get('SELECT COUNT(*) n FROM users')).n), n0);
    // el usuario del dominio se puede poner a mano y es único
    const ui = (await admin.call('GET', '/admin/users')).body.find((x) => x.email === 'luis@reto.local');
    assert.equal(ui.ad_username, 'luis');
    assert.equal((await admin.call('PUT', `/admin/users/${ui.id}`, { ad_username: 'ana.lopez' })).status, 409);
    // sin alta automática: una cuenta válida del grupo sin usuario en el ERP no entra
    people['cn=nuevo,ou=gente,dc=reto,dc=local'] = { pass: 'ClaveNuevo1', groups: [GROUP], attrs: { sAMAccountName: 'nuevo', mail: 'nuevo@reto.local', displayName: 'Nuevo', userAccountControl: '512' } };
    await admin.call('PUT', '/admin/settings', { ldap_auto_create: '0' });
    const nv = await client().login('nuevo', 'ClaveNuevo1');
    assert.equal(nv.status, 403); assert.match(nv.body.error, /alta/);
    // importar del dominio: lista del grupo (con grupos anidados) y alta de las elegidas con sus accesos
    people['cn=sincorreo,ou=gente,dc=reto,dc=local'] = { pass: 'x', groups: [SUB], attrs: { sAMAccountName: 'sincorreo', displayName: 'Sin Correo', userAccountControl: '512' } };
    const mem = await admin.call('GET', '/admin/access/ldap/members');
    assert.equal(mem.status, 200, JSON.stringify(mem.body));
    const bySam = Object.fromEntries(mem.body.map((x) => [x.sam, x]));
    assert.deepEqual(Object.keys(bySam).sort(), ['ana.lopez', 'baja', 'luis', 'nuevo', 'sincorreo']);
    assert.ok(bySam['ana.lopez'].erp_user); assert.equal(bySam.nuevo.erp_user, null); assert.equal(bySam.baja.disabled, true);
    assert.equal((await admin.call('POST', '/admin/access/ldap/import', { users: ['nuevo'], assignments: [] })).status, 400, 'hace falta un acceso');
    assert.equal((await admin.call('POST', '/admin/access/ldap/import', { users: ['nuevo'], assignments: [{ company_id: ids.company, center_id: 999999, role_id: role.id }] })).status, 400, 'centro de otra empresa');
    const imp = await admin.call('POST', '/admin/access/ldap/import', { users: ['nuevo', 'ana.lopez', 'baja', 'sincorreo', 'pepe'],
      assignments: [{ company_id: ids.company, center_id: ids.c2, role_id: role.id }] });
    assert.equal(imp.status, 200, JSON.stringify(imp.body));
    assert.deepEqual(imp.body.created.map((x) => x.email), ['nuevo@reto.local']);
    assert.equal(imp.body.skipped.length, 4, JSON.stringify(imp.body.skipped));
    const nu = await db.get("SELECT * FROM users WHERE email = 'nuevo@reto.local'");
    assert.equal(nu.ad_username, 'nuevo'); assert.equal(nu.auth_method, 'ldap'); assert.equal(nu.password_hash, null);
    const na = await db.all('SELECT * FROM user_assignments WHERE user_id = ?', nu.id);
    assert.equal(na.length, 1); assert.equal(na[0].center_id, ids.c2);
    assert.equal((await client().login('nuevo', 'ClaveNuevo1')).status, 200, 'ya puede entrar');
    // DN del grupo mal puesto: la prueba propone el bueno
    await admin.call('PUT', '/admin/settings', { ldap_group_dn: 'cn=erp-usuarios,cn=users,dc=reto,dc=local' });
    const sug = await admin.call('POST', '/admin/access/ldap/test', {});
    assert.deepEqual(sug.body.group_suggest, [GROUP], JSON.stringify(sug.body));
    await admin.call('PUT', '/admin/settings', { ldap_group_dn: GROUP });
    // el super admin entra siempre con su contraseña local aunque el dominio no responda
    await admin.call('PUT', '/admin/settings', { ldap_url: 'ldap://127.0.0.1:1' });
    assert.equal((await client().login('admin@erp.local', 'superadmin123')).status, 200);
    assert.equal((await client().login('ana.lopez', 'ClaveAna1')).status, 503, 'dominio sin respuesta');
    // los usuarios locales siguen entrando con su contraseña si eligen «Siempre contraseña local»
  } finally {
    await admin.call('PUT', '/admin/settings', { ldap_enabled: '0', ldap_auto_create: '0' });
    await db.run("DELETE FROM security_blocks").catch(() => {});
    server.close();
  }
});

// ---------- acceso desde fuera: redes internas, países y dispositivos de confianza ----------
test('tamaño de la letra: lo elige cada usuario y se guarda en su cuenta', async () => {
  assert.equal((await admin.call('GET', '/me')).body.font_size, 'normal');
  assert.equal((await admin.call('PUT', '/me/font', { font_size: 'gigante' })).status, 400);
  assert.equal((await admin.call('PUT', '/me/font', { font_size: 'sm' })).status, 200);
  assert.equal((await admin.call('GET', '/me')).body.font_size, 'sm');
  assert.equal((await admin.call('PUT', '/me/font', { font_size: 'normal' })).status, 200);
  assert.equal((await db.get("SELECT font_size FROM users WHERE email = 'admin@erp.local'")).font_size, null);
});

test('acceso desde fuera: países, dispositivos de confianza, códigos y solicitudes', async () => {
  const geoip = require('../server/geoip');
  // base de países mínima (formato de DB-IP): 83.0.0.0/8 España, 5.0.0.0/8 Francia
  const st = await geoip.install(Buffer.from('83.0.0.0,83.255.255.255,ES\n5.0.0.0,5.255.255.255,FR\n2a02::,2a02:ffff:ffff:ffff:ffff:ffff:ffff:ffff,ES\n'));
  assert.equal(st.rows, 3);
  assert.equal(geoip.country('83.45.1.2'), 'ES'); assert.equal(geoip.country('5.1.1.1'), 'FR'); assert.equal(geoip.country('2a02:1::1'), 'ES'); assert.equal(geoip.country('9.9.9.9'), null);
  const lk = await admin.call('GET', '/admin/access/geoip/lookup?ip=5.1.1.1');
  assert.equal(lk.body.country, 'FR'); assert.equal(lk.body.internal, false);
  assert.equal((await admin.call('GET', '/admin/access/geoip/lookup?ip=192.168.1.5')).body.internal, true);
  assert.equal((await admin.call('POST', '/admin/access/geoip/upload', undefined, { raw: Buffer.from('esto no es un csv') })).status, 400);

  // sin reglas: todo como siempre
  const fuera = client(); fuera.from('83.45.1.2');
  assert.equal((await fuera.call('GET', '/access/status')).body.allowed, true);

  // el administrador no puede dejarse fuera a sí mismo (aquí entra desde fuera, desde Francia)
  admin.from('5.1.1.1');
  const lock = await admin.call('PUT', '/admin/settings', { access_geo: '1', access_countries: 'ES' });
  assert.equal(lock.status, 409, JSON.stringify(lock.body)); assert.match(lock.body.error, /Francia/);
  assert.equal((await admin.call('PUT', '/admin/settings', { access_device: '1' })).status, 409);
  assert.equal((await admin.call('PUT', '/admin/settings', { access_geo: '1', access_countries: '' })).status, 400, 'hace falta algún país');
  assert.equal((await admin.call('PUT', '/admin/settings', { access_internal: '10.0.0.0/33' })).status, 400, 'red no válida');
  // con su red como interna, sí
  const ok = await admin.call('PUT', '/admin/settings', { access_internal: '5.1.1.0/24  # VPN', access_geo: '1', access_countries: 'ES,PT', access_device: '1' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await admin.call('GET', '/me')).status, 200, 'su red es interna');

  // desde otro país: ni siquiera la pantalla de acceso
  const fr = client(); fr.from('5.9.9.9');
  const g = await fr.call('GET', '/me');
  assert.equal(g.status, 403); assert.equal(g.body.code, 'access_geo');
  const html = await fetch(base + '/', { headers: { 'X-Forwarded-For': '5.9.9.9' } });
  assert.equal(html.status, 403); assert.match(await html.text(), /Acceso no permitido/);
  // desde España sin dispositivo de confianza: se ve la aplicación, pero la API pide el dispositivo (también el login)
  const es = client(); es.from('83.45.1.2');
  assert.equal((await fetch(base + '/', { headers: { 'X-Forwarded-For': '83.45.1.2' } })).status, 200);
  assert.equal((await es.call('GET', '/me')).body.code, 'access_device');
  assert.equal((await es.login('admin@erp.local', 'superadmin123')).body.code, 'access_device');
  assert.equal((await es.call('GET', '/health')).status, 200, 'rutas públicas abiertas');
  const s0 = (await es.call('GET', '/access/status')).body;
  assert.deepEqual([s0.internal, s0.country, s0.allowed, s0.device], [false, 'ES', false, null]);
  // desde la red interna, como siempre
  const dentro = client(); dentro.from('192.168.1.20');
  assert.equal((await dentro.login('admin@erp.local', 'superadmin123')).status, 200);

  // código del administrador: una vez, y el dispositivo queda de confianza
  const code = await admin.call('POST', '/admin/access/codes', { days: 7, uses: 1, note: 'portátil' });
  assert.equal(code.status, 201); assert.match(code.body.code, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  assert.equal((await es.call('POST', '/access/enroll', { code: 'AAAAA-BBBBB' })).status, 400);
  const en = await es.call('POST', '/access/enroll', { code: code.body.code.toLowerCase().replace('-', ' '), name: 'Portátil Ana' });
  assert.equal(en.status, 200, JSON.stringify(en.body));
  assert.equal((await es.call('GET', '/access/status')).body.allowed, true);
  assert.equal((await es.login('admin@erp.local', 'superadmin123')).status, 200);
  assert.equal((await es.call('GET', '/me')).status, 200);
  const otro = client(); otro.from('83.1.1.1');
  assert.equal((await otro.call('POST', '/access/enroll', { code: code.body.code })).status, 400, 'ya usado');
  // la cookie del dispositivo no se guarda en claro
  const dv = await db.get("SELECT * FROM trusted_devices WHERE name = 'Portátil Ana'");
  assert.equal(dv.status, 'active'); assert.equal(dv.via, 'code'); assert.equal(dv.last_country, 'ES'); assert.equal(dv.token_hash.length, 64);

  // con un dispositivo de confianza, desde un país no permitido: solo si se activa «desde cualquier país»
  es.from('5.200.0.1');
  assert.equal((await es.call('GET', '/me')).body.code, 'access_geo');
  const viaje = client(); viaje.from('5.200.0.2');
  assert.equal((await fetch(base + '/', { headers: { 'X-Forwarded-For': '5.200.0.2' } })).status, 403);
  await admin.call('PUT', '/admin/settings', { access_device_any_country: '1' });
  assert.equal((await es.call('GET', '/me')).status, 200);
  // de viaje sin dispositivo de confianza: ve la pantalla de acceso y puede meter un código, pero nada más
  assert.equal((await fetch(base + '/', { headers: { 'X-Forwarded-For': '5.200.0.2' } })).status, 200);
  const sv = (await viaje.call('GET', '/access/status')).body;
  assert.equal(sv.geo_ok, false); assert.equal(sv.allowed, false);
  assert.equal((await viaje.call('GET', '/me')).body.code, 'access_geo');
  assert.equal((await viaje.call('POST', '/access/request', { email: 'admin@erp.local', password: 'superadmin123' })).body.code, 'access_geo');
  const cv = await admin.call('POST', '/admin/access/codes', {});
  assert.equal((await viaje.call('POST', '/access/enroll', { code: cv.body.code, name: 'De viaje' })).status, 200);
  assert.equal((await viaje.login('admin@erp.local', 'superadmin123')).status, 200);
  es.from('83.45.1.2');

  // solicitud: usuario y contraseña, queda pendiente; el super admin recibe el aviso y la aprueba
  const pwd = 'ClaveFuera1';
  const nu = await admin.call('POST', '/admin/users', { email: 'fuera@erp.local', name: 'Persona Fuera', password: pwd, must_change_password: false,
    assignments: [{ company_id: ids.company, center_id: ids.c1, role_id: (await admin.call('GET', '/admin/roles')).body.roles[0].id }] });
  assert.ok([200, 201].includes(nu.status), JSON.stringify(nu.body));
  const casa = client(); casa.from('83.77.0.9');
  assert.equal((await casa.call('POST', '/access/request', { email: 'fuera@erp.local', password: 'mala' })).status, 401);
  const rq = await casa.call('POST', '/access/request', { email: 'fuera@erp.local', password: pwd, name: 'Móvil', note: 'teletrabajo' });
  assert.equal(rq.status, 200, JSON.stringify(rq.body)); assert.equal(rq.body.status, 'pending');
  const s1 = (await casa.call('GET', '/access/status')).body;
  assert.equal(s1.allowed, false); assert.equal(s1.device.status, 'pending');
  assert.equal((await casa.login('fuera@erp.local', pwd)).body.code, 'access_device');
  const nots = (await admin.call('GET', '/notifications')).body;
  const list = Array.isArray(nots) ? nots : nots.rows || nots.items || [];
  assert.ok(list.some((n) => n.kind === 'access' && /Persona Fuera pide acceso/.test(n.title)), 'aviso al super admin');
  const lst = (await admin.call('GET', '/admin/access')).body;
  const pend = lst.devices.find((d) => d.status === 'pending' && d.user_email === 'fuera@erp.local');
  assert.ok(pend); assert.equal(pend.note, 'teletrabajo');
  assert.equal((await admin.call('POST', `/admin/access/devices/${pend.id}/approve`, {})).status, 200);
  assert.equal((await admin.call('POST', `/admin/access/devices/${pend.id}/approve`, {})).status, 409);
  assert.equal((await casa.login('fuera@erp.local', pwd)).status, 200);
  assert.ok((await db.get("SELECT n.id FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.email = 'fuera@erp.local' AND n.kind = 'access'")), 'aviso a la persona');
  // ese dispositivo es solo suyo: otra persona no puede entrar con él
  await casa.call('POST', '/logout');
  const other = await casa.login('admin@erp.local', 'superadmin123');
  assert.equal(other.status, 403); assert.match(other.body.error, /solo para Persona Fuera/);
  // quitarle la confianza: deja de valer
  assert.equal((await admin.call('POST', `/admin/access/devices/${pend.id}/revoke`, {})).status, 200);
  assert.equal((await casa.login('fuera@erp.local', pwd)).body.code, 'access_device');
  assert.equal((await casa.call('GET', '/access/status')).body.device.status, 'revoked');
  // rechazar una solicitud
  casa.dropDevice();
  await casa.call('POST', '/access/request', { email: 'fuera@erp.local', password: pwd, name: 'Tablet' });
  const tb = (await admin.call('GET', '/admin/access')).body.devices.find((d) => d.name === 'Tablet');
  assert.equal((await admin.call('POST', `/admin/access/devices/${tb.id}/deny`, {})).status, 200);
  assert.equal((await casa.call('GET', '/access/status')).body.device.status, 'denied');
  // por correo: cada super admin recibe un enlace firmado; abrirlo solo enseña la solicitud, hay que pulsar Aprobar
  {
    const { SMTPServer } = require('smtp-server'); const { simpleParser } = require('mailparser');
    const got = [];
    const smtp = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onData(stream, s3, cb) { simpleParser(stream).then((m) => { got.push(m); cb(); }, cb); } });
    await new Promise((ok) => smtp.listen(0, '127.0.0.1', ok));
    try {
      await admin.call('PUT', '/admin/settings', { smtp_host: '127.0.0.1', smtp_port: String(smtp.server.address().port), smtp_user: '', smtp_from: 'erp@test.com', smtp_secure: '0', public_url: 'https://erp.ejemplo.org' });
      casa.dropDevice();
      await casa.call('POST', '/access/request', { email: 'fuera@erp.local', password: pwd, name: 'Portátil casa', note: 'desde casa' });
      for (let i = 0; i < 30 && !got.length; i++) await new Promise((ok) => setTimeout(ok, 100));
      const m = got.find((x) => /Persona Fuera pide acceso/.test(x.subject));
      assert.ok(m, 'correo al super admin'); assert.equal(m.to.text, 'admin@erp.local');
      const link = m.text.match(/https:\/\/erp\.ejemplo\.org(\/acceso\/decidir\?\S+)/);
      assert.ok(link, m.text);
      const pc = (await admin.call('GET', '/admin/access')).body.devices.find((d) => d.name === 'Portátil casa');
      const pg = await fetch(base + link[1], { headers: { 'X-Forwarded-For': '83.77.0.50' } });
      assert.equal(pg.status, 200); const html = await pg.text();
      assert.match(html, /Persona Fuera/); assert.match(html, /desde casa/); assert.match(html, /name="a" value="approve"/);
      assert.equal((await admin.call('GET', '/admin/access')).body.devices.find((d) => d.id === pc.id).status, 'pending', 'abrir el enlace no decide nada');
      const q = new URL('http://x' + link[1]).searchParams;
      assert.equal((await fetch(`${base}/acceso/decidir?d=${q.get('d')}&u=${q.get('u')}&s=${q.get('s').slice(0, -2)}xx`)).status, 404, 'firma cambiada');
      const post = (a, sig = q.get('s')) => fetch(base + '/acceso/decidir', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '83.77.0.50' },
        body: new URLSearchParams({ d: q.get('d'), u: q.get('u'), s: sig, a }).toString() });
      assert.equal((await post('approve', 'x')).status, 410);
      const ap = await post('approve');
      assert.equal(ap.status, 200); assert.match(await ap.text(), /Acceso aprobado/);
      assert.equal((await admin.call('GET', '/admin/access')).body.devices.find((d) => d.id === pc.id).status, 'active');
      assert.equal((await post('deny')).status, 410, 'una sola vez');
      assert.equal((await casa.login('fuera@erp.local', pwd)).status, 200);
      assert.ok(await db.get("SELECT id FROM audit_log WHERE entity = 'device' AND summary LIKE '%desde el correo%'"), 'queda en la auditoría');
      // desactivado: no se envía
      await admin.call('PUT', '/admin/settings', { access_mail_approve: '0' });
      casa.dropDevice(); got.length = 0;
      await casa.call('POST', '/access/request', { email: 'fuera@erp.local', password: pwd, name: 'Sin correo' });
      await new Promise((ok) => setTimeout(ok, 500));
      assert.equal(got.length, 0);
      await casa.call('POST', '/logout');
    } finally {
      await admin.call('PUT', '/admin/settings', { smtp_host: '', public_url: '', access_mail_approve: '1' });
      smtp.close();
    }
  }

  // códigos anulados no valen; las claves de API no piden dispositivo
  const c2 = await admin.call('POST', '/admin/access/codes', { uses: 2 });
  assert.equal((await admin.call('DELETE', `/admin/access/codes/${c2.body.id}`)).status, 200);
  const nuevo = client(); nuevo.from('83.3.3.3');
  assert.equal((await nuevo.call('POST', '/access/enroll', { code: c2.body.code })).status, 400);
  const key = await admin.call('POST', '/admin/api-keys', { name: 'fuera', scopes: [] });
  if (key.status === 200 || key.status === 201) {
    const k = key.body.key || key.body.token;
    if (k) {
      const r = await fetch(base + '/api/me', { headers: { Authorization: `Bearer ${k}`, 'X-Forwarded-For': '83.3.3.3' } });
      assert.notEqual((await r.json().catch(() => ({}))).code, 'access_device', 'API con clave');
    }
  }
  // el super admin hace de confianza el dispositivo desde el que está
  const yo = client(); yo.from('192.168.1.30');
  await yo.login('admin@erp.local', 'superadmin123');
  yo.from('83.9.9.9');
  assert.equal((await yo.call('GET', '/me')).body.code, 'access_device');
  yo.from('192.168.1.30');
  assert.equal((await yo.call('POST', '/admin/access/devices/this', { name: 'Mi PC' })).status, 200);
  yo.from('83.9.9.9');
  assert.equal((await yo.call('GET', '/me')).status, 200);
  // todo queda en la auditoría
  assert.ok(Number((await db.get("SELECT COUNT(*) n FROM audit_log WHERE entity = 'device'")).n) >= 6);

  // y se puede volver a dejar abierto
  admin.from('5.1.1.1');
  assert.equal((await admin.call('PUT', '/admin/settings', { access_geo: '0', access_device: '0', access_device_any_country: '0', access_internal: '' })).status, 200);
  admin.from(null);
  assert.equal((await fr.call('GET', '/access/status')).body.allowed, true);
});

test('seguridad: envíos enormes sin sesión, cambio de contraseña, diseño y paneles', async () => {
  await db.run('DELETE FROM security_blocks');
  // sin sesión no se aceptan cuerpos grandes (nadie de fuera puede saturar el servidor) ni usuarios gigantes
  const big = await fetch(base + '/api/login', { method: 'POST', headers: { 'X-Requested-With': 'erp', 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'x'.repeat(400000), password: 'y' }) });
  assert.equal(big.status, 413);
  const long = await client().login('x'.repeat(100000), 'y');
  assert.ok([400, 401].includes(long.status), 'usuario larguísimo: error normal, no 500');
  assert.equal((await fetch(base + '/api/health')).status, 200);
  // cambio de contraseña: el fallo cuenta como intento y cierra las demás sesiones
  await admin.call('POST', '/admin/users', { name: 'Clave', email: 'clave@test.com', password: 'clavepass1', must_change_password: false, assignments: [] });
  const a1 = client(), a2 = client();
  assert.equal((await a1.login('clave@test.com', 'clavepass1')).status, 200);
  assert.equal((await a2.login('clave@test.com', 'clavepass1')).status, 200);
  assert.equal((await a1.call('PUT', '/me', { current_password: 'mala', new_password: 'otraclave1' })).status, 400);
  const blk = await db.get("SELECT failures FROM security_blocks WHERE kind = 'user' AND target = (SELECT id FROM users WHERE email = 'clave@test.com')");
  assert.equal(Number(blk.failures), 1, 'el fallo cuenta');
  assert.equal((await a1.call('PUT', '/me', { current_password: 'clavepass1', new_password: 'otraclave1' })).status, 200);
  assert.equal((await a1.call('GET', '/me')).status, 200, 'la sesión que cambia sigue');
  assert.equal((await a2.call('GET', '/me')).status, 401, 'las demás se cierran');
  // diseño guardado: con límite de tamaño
  assert.equal((await admin.call('PUT', '/apps/recados/layout/list', { cols: 'x'.repeat(300000) })).status, 400);
  // paneles del inicio: el id solo letras, números, - y _
  const w = (await admin.call('PUT', '/apps/_home', { widgets: [{ id: '"><img src=x>', type: 'note', text: 'a' }, { id: 'ok_1', type: 'note', text: 'b' }] })).body.widgets;
  assert.match(w[0].id, /^[A-Za-z0-9_-]+$/); assert.equal(w[1].id, 'ok_1');
  await admin.call('PUT', '/apps/_home', { reset: true });
  await db.run('DELETE FROM security_blocks');
});

test('notificaciones oficiales: certificado de la empresa, DEHú (firma, aviso, abrir, multa, acuse) y BOE (NIF comprobado en el anuncio)', async () => {
  const http = require('http');
  const crypto = require('crypto');
  const { execFileSync } = require('child_process');
  const ocr = require('../server/ocr');
  const A = (m, u, b, o = {}) => admin.call(m, u, b, { company: ids.company, ...o });
  const me = (await A('GET', '/me')).body;
  // certificado de prueba de representante de persona jurídica (NIF de la entidad en organizationIdentifier)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '400',
    '-subj', '/C=ES/O=ASOCIACION PRUEBA/organizationIdentifier=VATES-G12345678/serialNumber=IDCES-12345678Z/CN=12345678Z JUAN PRUEBA (R: G12345678)'], { stdio: 'ignore' });
  execFileSync('openssl', ['pkcs12', '-export', '-inkey', path.join(dir, 'k.pem'), '-in', path.join(dir, 'c.pem'), '-out', path.join(dir, 'c.p12'), '-passout', 'pass:clave-cert'], { stdio: 'ignore' });
  const p12 = fs.readFileSync(path.join(dir, 'c.p12')).toString('base64');
  const certPub = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'c.pem'))).publicKey;
  fs.rmSync(dir, { recursive: true, force: true });
  const veh = await A('POST', '/apps/vehiculos/records', { center_id: ids.c1, data: { matricula: '7788 KDT' } });
  assert.equal(veh.status, 201);

  // lector de documentos falso (el texto depende del PDF)
  const LINES = {
    multa: ['DIRECCIÓN GENERAL DE TRÁFICO', 'NOTIFICACIÓN DE DENUNCIA', 'Nº de expediente: 390777000333', 'Fecha de la denuncia: 14/11/2026 Hora: 10:45', 'Matrícula: 7788 KDT',
      'Hecho denunciado: Circular a 70 km/h teniendo limitada la velocidad a 50 km/h', 'Importe: 100,00 €', 'Con reducción del 50 %: 50,00 €'],
    boe1: ['ADMINISTRACIÓN LOCAL', 'AYUNTAMIENTO DE PRUEBA', 'Anuncio de notificación en procedimiento sancionador de tráfico', 'Interesado: G12345678', 'Plazo: 15 días hábiles'],
    boe2: ['REGISTRO DE LA PROPIEDAD', 'Anuncio de notificación', 'Interesado: B99999999'],
  };
  const fakeOcr = http.createServer((req, res) => {
    const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/salud') return res.end(JSON.stringify({ ok: true }));
      const kind = (Buffer.concat(ch).toString('latin1').match(/%PDF-1\.4 (\w+)/) || [])[1];
      res.end(JSON.stringify({ lineas: (LINES[kind] || ['nada']).map((t, i) => ({ t, c: 1, b: [0, i, 0, 0] })), fuente: 'pdf', ms: 1 }));
    });
  });
  // DEHú falsa: comprueba cabeceras, firma (cuerpo y sello de tiempo) y contesta como el servicio LEMA
  let pend = [
    { id: 'dgt0001', origen: 2, concepto: 'Notificación de denuncia expediente 390777000333', org: 'Jefatura Provincial de Tráfico de Madrid', raiz: 'Dirección General de Tráfico', tipo: 2 },
    { id: 'aeat001', origen: 1, concepto: 'Comunicación informativa', org: 'Agencia Estatal de Administración Tributaria', raiz: 'Ministerio de Hacienda', tipo: 1 },
  ];
  const seen = { calls: [], badSig: 0, opened: [] };
  const mpBoundary = 'MIMEBoundary_xyz';
  const fakeDehu = http.createServer((req, res) => {
    const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => {
      const xml = Buffer.concat(ch).toString('utf8');
      const action = String(req.headers.soapaction || '').replace(/"/g, '').split('/').pop();
      seen.calls.push({ action, expect: req.headers.expect, length: Number(req.headers['content-length']), chunked: !!req.headers['transfer-encoding'] });
      // firma: el SignedInfo firmado con la clave del certificado y los resúmenes del cuerpo y del sello
      const si = (xml.match(/<ds:SignedInfo[\s\S]*?<\/ds:SignedInfo>/) || [''])[0];
      const sig = (xml.match(/<ds:SignatureValue>([^<]+)</) || [])[1] || '';
      const body = (xml.match(/<soapenv:Body[\s\S]*<\/soapenv:Body>/) || [''])[0];
      const bodyDigest = crypto.createHash('sha512').update(body).digest('base64');
      const tok = (xml.match(/<wsse:BinarySecurityToken[^>]*>([^<]+)</) || [])[1] || '';
      const ok = sig && crypto.verify('sha512', Buffer.from(si), certPub, Buffer.from(sig, 'base64')) && si.includes(bodyDigest)
        && new crypto.X509Certificate(Buffer.from(tok, 'base64')).publicKey.export({ type: 'spki', format: 'der' }).equals(certPub.export({ type: 'spki', format: 'der' }));
      const fault = (msg) => { res.statusCode = 500; res.setHeader('Content-Type', 'text/xml'); res.end(`<S:Envelope xmlns:S="http://schemas.xmlsoap.org/soap/envelope/"><S:Body><S:Fault><faultcode>Receiver</faultcode><faultstring>${msg}</faultstring></S:Fault></S:Body></S:Envelope>`); };
      if (!ok) { seen.badSig++; return fault('1101 La firma o sello no son correctos'); }
      const env = (inner) => `<?xml version="1.0"?><SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/"><SOAP-ENV:Body>${inner}</SOAP-ENV:Body></SOAP-ENV:Envelope>`;
      const pdfPart = (cid, content) => `--${mpBoundary}\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: binary\r\nContent-ID: <${cid}>\r\n\r\n${content}\r\n`;
      if (action === 'Localiza') {
        if (!/<loc:nifTitular>G12345678<\/loc:nifTitular>/.test(xml)) return fault('4101 El NIF asociado al certificado usado no coincide');
        // como la DEHú de verdad: sin nada pendiente no hay ninguna página y contesta 1216
        if (!pend.length) return fault('1216 El número de página solicitado para el paginador de resultados excede al número máximo de páginas existentes');
        res.setHeader('Content-Type', 'text/xml; charset=utf-8');
        return res.end(env(`<ns1:RespuestaLocaliza xmlns:ns1="http://administracion.gob.es/punto-unico-notificaciones/respuestaLocaliza"><ns1:codigoRespuesta>200</ns1:codigoRespuesta>
          <ns1:descripcionRespuesta>ok</ns1:descripcionRespuesta><ns1:nifPeticion>G12345678</ns1:nifPeticion><ns1:envios>${pend.map((p) => `<ns1:item>
          <ns1:identificador>${p.id}</ns1:identificador><ns1:codigoOrigen>${p.origen}</ns1:codigoOrigen><ns1:concepto>${p.concepto}</ns1:concepto>
          <ns1:organismoEmisor><ns1:codigoOrganismo>E00130901</ns1:codigoOrganismo><ns1:nombreOrganismo>${p.org}</ns1:nombreOrganismo></ns1:organismoEmisor>
          <ns1:organismoEmisorRaiz><ns1:codigoOrganismo>E00003301</ns1:codigoOrganismo><ns1:nombreOrganismo>${p.raiz}</ns1:nombreOrganismo></ns1:organismoEmisorRaiz>
          <ns1:fechaPuestaDisposicion>${new Date(Date.now() - 2 * 86400e3).toISOString().slice(0, 19)}+01:00</ns1:fechaPuestaDisposicion><ns1:tipoEnvio>${p.tipo}</ns1:tipoEnvio><ns1:vinculo>1</ns1:vinculo>
          <ns1:titular><ns1:nombreTitular>ASOCIACION PRUEBA</ns1:nombreTitular><ns1:nifTitular>G12345678</ns1:nifTitular></ns1:titular></ns1:item>`).join('')}</ns1:envios>
          <ns1:hayMasResultados>false</ns1:hayMasResultados></ns1:RespuestaLocaliza>`));
      }
      if (action === 'PeticionAcceso') {
        const id = (xml.match(/<pac:identificador>([^<]+)</) || [])[1];
        seen.opened.push({ id, nif: (xml.match(/<pac:nifReceptor>([^<]+)</) || [])[1], evento: (xml.match(/<pac:evento>([^<]+)</) || [])[1] });
        pend = pend.filter((p) => p.id !== id);
        res.setHeader('Content-Type', `multipart/related; type="text/xml"; boundary="${mpBoundary}"`);
        return res.end(`--${mpBoundary}\r\nContent-Type: text/xml; charset=UTF-8\r\nContent-ID: <root>\r\n\r\n${env(`<ns1:RespuestaPeticionAcceso xmlns:ns1="http://administracion.gob.es/punto-unico-notificaciones/respuestaPeticionAcceso">
          <codigoRespuesta>200</codigoRespuesta><descripcionRespuesta>ok</descripcionRespuesta><identificador>${id}</identificador><codigoOrigen>2</codigoOrigen>
          <fechaEvento>${new Date().toISOString().slice(0, 19)}+01:00</fechaEvento><documento><nombre>notificacion-${id}.pdf</nombre><contenido href="cid:doc-${id}"/>
          <mimeType>application/pdf</mimeType><csvResguardo>CSV-${id}</csvResguardo></documento></ns1:RespuestaPeticionAcceso>`)}\r\n${pdfPart(`doc-${id}`, '%PDF-1.4 multa\n')}--${mpBoundary}--\r\n`);
      }
      if (action === 'ConsultaRealizadas') {
        // otro servicio (/ws/v1/realizadas): el documento de las ya realizadas, sin comparecer
        const id = (xml.match(/<cre:identificador>([^<]+)</) || [])[1];
        seen.realizadas = [...(seen.realizadas || []), { id, url: req.url, nif: (xml.match(/<cre:nifPeticion>([^<]+)</) || [])[1] }];
        res.setHeader('Content-Type', `multipart/related; type="text/xml"; boundary="${mpBoundary}"`);
        return res.end(`--${mpBoundary}\r\nContent-Type: text/xml\r\nContent-ID: <root>\r\n\r\n${env(`<cre:RespuestaConsultaRealizadas xmlns:cre="http://administracion.gob.es/punto-unico-notificaciones/consultaRealizadas">
          <cre:codigoRespuesta>200</cre:codigoRespuesta><cre:descripcionRespuesta>OK</cre:descripcionRespuesta><cre:identificador>${id}</cre:identificador><cre:codigoOrigen>1</cre:codigoOrigen>
          <cre:fechaEvento>${new Date().toISOString().slice(0, 19)}+01:00</cre:fechaEvento><cre:documento><cre:nombre>realizada-${id}.pdf</cre:nombre>
          <cre:contenido><cre:contenido contentType="application/pdf"><xop:Include xmlns:xop="http://www.w3.org/2004/08/xop/include" href="cid:real-${id}"/></cre:contenido><cre:tipoMIME>application/pdf</cre:tipoMIME></cre:contenido>
          <cre:mimeType>application/pdf</cre:mimeType></cre:documento></cre:RespuestaConsultaRealizadas>`)}\r\n${pdfPart(`real-${id}`, '%PDF-1.4 hacienda\n')}--${mpBoundary}--\r\n`);
      }
      if (action === 'ConsultaAcusePdf') {
        res.setHeader('Content-Type', `multipart/related; type="text/xml"; boundary="${mpBoundary}"`);
        return res.end(`--${mpBoundary}\r\nContent-Type: text/xml\r\nContent-ID: <root>\r\n\r\n${env(`<rcap:RespuestaConsultaAcusePdf xmlns:rcap="http://administracion.gob.es/punto-unico-notificaciones/respuestaConsultaAcusePdf">
          <rcap:codigoRespuesta>200</rcap:codigoRespuesta><rcap:descripcionRespuesta>ok</rcap:descripcionRespuesta><rcap:acusePdf><rcap:nombreAcuse>acuse.pdf</rcap:nombreAcuse>
          <rcap:contenido href="cid:acuse1"/><rcap:mimeType>application/pdf</rcap:mimeType></rcap:acusePdf></rcap:RespuestaConsultaAcusePdf>`)}\r\n${pdfPart('acuse1', '%PDF-1.4 acuse\n')}--${mpBoundary}--\r\n`);
      }
      fault('1001 Operación desconocida');
    });
  });
  // BOE falso: el buscador (aproximado: devuelve también un anuncio que no es de la empresa) y los PDF
  const boeQueries = [];
  const fakeBoe = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/notificaciones/notificaciones.php') {
      const term = u.searchParams.get('dato[0]'); boeQueries.push({ term, from: u.searchParams.get('dato[4][0]') });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      const item = (id, emisor, titulo) => `<li class="resultado-busqueda">
      <p class="linea-dem">Suplemento de Notificaciones del Boletín Oficial del Estado <abbr title="número">núm.</abbr> 322, de 29/12/2026</p>
      <p class="linea-pub">${emisor}</p><p>${titulo}</p>
      <ul><li class="puntoPDF"><a href="/boe_n/dias/2026/12/29/not.php?id=${id}" title="PDF">PDF (Referencia ${id})</a></li></ul>
    </li>`;
      if (term === 'G12345678') return res.end(`<div class="listadoResult"><ul>${item('BOE-N-2026-900001', 'MADRID - Ayuntamiento de Prueba', 'Anuncio de notificación en procedimiento Sancionador de Tr&aacute;fico (Exp. 1/2026).')}
        ${item('BOE-N-2026-900002', 'REGISTRO DE LA PROPIEDAD DE PRUEBA', 'Anuncio de notificación de 9 de diciembre de 2026.')}</ul></div>`);
      return res.end('<p>No se han encontrado documentos que satisfagan sus criterios de búsqueda</p>');
    }
    const m = u.pathname.match(/not\.php$/) && u.searchParams.get('id');
    if (m) { res.setHeader('Content-Type', 'application/pdf'); return res.end(`%PDF-1.4 ${m === 'BOE-N-2026-900001' ? 'boe1' : 'boe2'}\n`); }
    res.statusCode = 404; res.end('no');
  });
  for (const s of [fakeOcr, fakeDehu, fakeBoe]) await new Promise((r) => s.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { OCR_URL: `http://127.0.0.1:${fakeOcr.address().port}`, DEHU_URL: `http://127.0.0.1:${fakeDehu.address().port}/ws/v2/lema`, BOE_URL: `http://127.0.0.1:${fakeBoe.address().port}` });
  ocr.reset();
  try {
    const C = `/oficial/config/${ids.company}`;
    // solo el super admin configura; sin certificado no hay DEHú
    assert.equal((await A('PUT', C, { dehu: true, user_id: me.id })).status, 400);
    assert.equal((await A('POST', `${C}/cert`, { data: p12, password: 'mala' })).status, 400, 'contraseña mala');
    const up = await A('POST', `${C}/cert`, { data: p12, password: 'clave-cert' });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.equal(up.body.cert.nif, 'G12345678'); assert.match(up.body.cert.subject, /JUAN PRUEBA/); assert.ok(up.body.cert.days_left > 300);
    const row = await db.get('SELECT key_enc, cert_pem FROM oficial_cfg WHERE company_id = ?', ids.company);
    assert.match(row.key_enc, /^enc:v1:/, 'la clave privada se guarda cifrada'); assert.ok(!/PRIVATE KEY/.test(row.key_enc));
    assert.equal((await A('PUT', C, { dehu: true, boe: true })).status, 400, 'hace falta el responsable');
    // quien lleva los vehículos solo ve Tráfico
    const roles = (await admin.call('GET', '/admin/roles')).body.roles;
    const vu = await admin.call('POST', '/admin/users', { name: 'Flota', email: 'flota-of@test.com', password: 'flotaof123', must_change_password: false, assignments: [{ company_id: ids.company, center_id: ids.c1, role_id: roles[0].id }] });
    assert.equal(vu.status, 201, JSON.stringify(vu.body));
    const fleet = client(); assert.equal((await fleet.login('flota-of@test.com', 'flotaof123')).status, 200);
    const cfg = await A('PUT', C, { dehu: true, boe: true, auto_open: true, user_id: me.id, terms: '7788KDT', access: { [vu.body.id]: ['trafico', 'nada'], 999999: ['hacienda'] } });
    assert.equal(cfg.status, 200, JSON.stringify(cfg.body));
    assert.equal(cfg.body.read_only, true, 'por defecto, solo consultar'); assert.equal(cfg.body.auto_open, false, 'en solo consultar no se abre nada solo');
    assert.deepEqual(cfg.body.access, { [vu.body.id]: ['trafico'] }, 'tipos válidos y usuarios que existen');
    // un usuario cualquiera no ve ni configura nada
    await admin.call('POST', '/admin/users', { name: 'Sin notif', email: 'sinnotif@test.com', password: 'sinnotif123', must_change_password: false, assignments: [] });
    const other = client(); assert.equal((await other.login('sinnotif@test.com', 'sinnotif123')).status, 200);
    assert.equal((await other.call('GET', C)).status, 403);
    assert.equal((await other.call('POST', `/oficial/check/${ids.company}`)).status, 403);
    assert.equal((await other.call('GET', '/me')).body.oficial, null);

    // consultar ahora: DEHú (2 pendientes) y BOE (1 anuncio de verdad; el otro no lleva el NIF)
    const chk = await A('POST', `/oficial/check/${ids.company}`);
    assert.equal(chk.status, 200, JSON.stringify(chk.body));
    assert.deepEqual(chk.body.dehu, { found: 2, new: 2 }); assert.equal(chk.body.boe.new, 1, JSON.stringify(chk.body.boe));
    assert.equal(seen.badSig, 0, 'la firma WS-Security es válida');
    assert.ok(seen.calls.every((c) => c.expect === '100-continue' && c.length > 0 && !c.chunked), 'Content-Length y Expect: 100-continue, sin chunked');
    assert.deepEqual(boeQueries.map((q) => q.term).sort(), ['7788KDT', 'G12345678']);
    let list = (await A('GET', '/oficial/notices?state=todas')).body;
    assert.equal(list.rows.length, 3);
    const dgt = list.rows.find((r) => r.ext_id === '2:dgt0001');
    assert.ok(dgt.traffic); assert.equal(dgt.category, 'trafico'); assert.equal(list.rows.find((r) => r.ext_id === '1:aeat001').category, 'hacienda'); assert.equal(dgt.state, 'pendiente'); assert.equal(dgt.kind, 'notificacion'); assert.ok(dgt.expires_at);
    assert.equal(list.rows.find((r) => r.ext_id === '1:aeat001').traffic, false);
    const boe = list.rows.find((r) => r.source === 'boe');
    assert.equal(boe.ext_id, 'BOE-N-2026-900001'); assert.ok(boe.traffic); assert.ok(boe.has_file); assert.match(boe.result, /G12345678/);
    assert.equal((await A('GET', '/oficial/notices?state=descartados')).body.rows[0].ext_id, 'BOE-N-2026-900002', 'el anuncio sin el NIF queda descartado');
    assert.equal(seen.opened.length, 0, 'no se abre nada solo');
    // Flota ve solo lo de Tráfico (la DGT y el anuncio del ayuntamiento), no lo de Hacienda
    const fl = (await fleet.call('GET', '/oficial/notices?state=todas', undefined, { company: ids.company })).body;
    assert.deepEqual(fl.rows.map((r) => r.ext_id).sort(), ['2:dgt0001', 'BOE-N-2026-900001'], JSON.stringify(fl.rows.map((r) => [r.ext_id, r.category])));
    assert.deepEqual(Object.keys(fl.cats), ['trafico']); assert.equal(fl.companies[0].full, false);
    assert.equal((await fleet.call('GET', '/me')).body.oficial.pending, 2);
    const aeatId = list.rows.find((r) => r.ext_id === '1:aeat001').id;
    assert.equal((await fleet.call('POST', `/oficial/notices/${aeatId}/done`, { done: true })).status, 403, 'no toca lo de Hacienda');
    assert.equal((await fleet.call('POST', `/oficial/notices/${aeatId}/category`, { category: 'trafico' })).status, 403);
    assert.equal((await fleet.call('POST', `/oficial/notices/${dgt.id}/category`, { category: 'otras' })).status, 403, 'el tipo lo cambia el responsable');
    const fNotes = (await fleet.call('GET', '/notifications', undefined, { company: ids.company })).body.items.filter((n) => n.kind === 'oficial');
    assert.equal(fNotes.length, 2, 'solo le avisan de lo suyo'); assert.ok(!fNotes.some((n) => /Tributaria/.test(n.title)));
    // el responsable cambia el tipo y deja de verse/verlo
    assert.equal((await A('POST', `/oficial/notices/${boe.id}/category`, { category: 'otras' })).body.row.category, 'otras');
    assert.equal((await fleet.call('GET', '/oficial/notices?state=todas')).body.rows.length, 1);
    assert.equal((await fleet.call('GET', `/oficial/notices/${boe.id}/file`)).status, 403);
    await A('POST', `/oficial/notices/${boe.id}/category`, { category: 'trafico' });
    // solo consultar: no se abre nada (ni a mano)
    const ro = await A('POST', `/oficial/notices/${dgt.id}/open`);
    assert.equal(ro.status, 409); assert.match(ro.body.error, /solo consultar/);
    assert.equal(seen.opened.length, 0);
    assert.equal((await A('PUT', C, { dehu: true, boe: true, read_only: false, user_id: me.id, terms: '7788KDT' })).body.read_only, false);
    assert.deepEqual((await A('GET', C)).body.access, { [vu.body.id]: ['trafico'] }, 'sin «access» se queda como estaba');
    const notes = (await A('GET', '/notifications')).body.items.filter((n) => n.kind === 'oficial');
    assert.equal(notes.length, 3, JSON.stringify(notes.map((n) => n.title)));
    assert.ok(notes.some((n) => /DEHú .*Jefatura Provincial de Tráfico/.test(n.title)));
    assert.equal((await A('GET', '/me')).body.oficial.pending, 3);
    // repetir no duplica
    await A('POST', `/oficial/check/${ids.company}`);
    assert.equal((await A('GET', '/oficial/notices?state=todas')).body.rows.length, 3);

    // abrir la de Tráfico: queda notificada, se guarda el documento, el acuse y la multa en el vehículo
    assert.equal((await other.call('POST', `/oficial/notices/${dgt.id}/open`)).status, 403);
    const op = await A('POST', `/oficial/notices/${dgt.id}/open`);
    assert.equal(op.status, 200, JSON.stringify(op.body));
    assert.deepEqual(seen.opened[0], { id: 'dgt0001', nif: 'G12345678', evento: '1' });
    assert.equal(op.body.row.state, 'abierta'); assert.ok(op.body.row.has_file); assert.ok(op.body.row.has_acuse); assert.equal(op.body.row.acuse_csv, 'CSV-dgt0001');
    assert.match(op.body.result, /Multa 390777000333 de 7788 KDT/);
    assert.equal(op.body.row.link_record, veh.body.id);
    const doc = await A('GET', `/oficial/notices/${dgt.id}/file`);
    assert.equal(doc.status, 200); assert.equal(doc.body.toString(), '%PDF-1.4 multa\n');
    assert.equal((await A('GET', `/oficial/notices/${dgt.id}/acuse`)).body.toString(), '%PDF-1.4 acuse\n');
    assert.equal((await A('POST', `/oficial/notices/${dgt.id}/open`)).status, 409, 'no se abre dos veces');
    assert.equal((await A('POST', `/oficial/notices/${boe.id}/open`)).status, 400, 'los anuncios del BOE no se abren');
    const fines = (await A('GET', `/apps/vehiculos_documentos/records?parent_id=${veh.body.id}`)).body.rows;
    assert.ok(fines.some((f) => f.data.multa_expediente === '390777000333'));
    // la comunicación de Hacienda se abrió por otra vía: deja de estar pendiente
    pend = [];
    const empty = await A('POST', `/oficial/check/${ids.company}`);
    assert.equal(empty.status, 200, JSON.stringify(empty.body));
    assert.deepEqual(empty.body.dehu, { found: 0, new: 0 }, 'sin nada pendiente (código 1216) no es un error');
    list = (await A('GET', '/oficial/notices?state=todas')).body;
    const aeat = list.rows.find((r) => r.ext_id === '1:aeat001');
    assert.equal(aeat.state, 'fuera');
    // su documento se trae solo de las ya realizadas (otro servicio, sin comparecer)
    assert.deepEqual(seen.realizadas.map((x) => [x.id, x.url, x.nif]), [['aeat001', '/ws/v1/realizadas', 'G12345678']]);
    assert.ok(aeat.has_file, JSON.stringify(aeat)); assert.match(aeat.result, /Documento traído de la DEHú/);
    assert.equal((await A('GET', `/oficial/notices/${aeat.id}/file`)).body.toString(), '%PDF-1.4 hacienda\n');
    assert.equal((await A('POST', `/oficial/notices/${aeat.id}/realizada`)).status, 409, 'ya tiene su documento');
    assert.equal((await A('POST', `/oficial/notices/${boe.id}/realizada`)).status, 400, 'el BOE no');
    // marcar como revisada: su aviso de la campana queda leído (van enlazados)
    const boeNotif = async () => (await A('GET', '/notifications?kind=oficial&limit=300')).body.items.find((x) => x.record_id === boe.id);
    assert.ok(await boeNotif(), 'el aviso del BOE va enlazado con su notificación'); assert.equal((await boeNotif()).read_at, null);
    assert.equal((await boeNotif()).gone, false, 'no sale como borrado');
    assert.equal((await A('POST', `/oficial/notices/${boe.id}/done`, { done: true })).body.row.done_by_name, me.name);
    assert.ok((await boeNotif()).read_at, 'al revisarla, su aviso se da por leído');
    // avisos de antes (sin enlazar): se enlazan por el texto y, si ya está revisada, se dan por leídos
    await db.run('UPDATE notifications SET record_id = NULL, read_at = NULL WHERE kind = ? AND record_id = ?', 'oficial', boe.id);
    await require('../server/oficial').syncNotifs();
    assert.ok((await boeNotif()).read_at);
    assert.equal((await A('GET', '/me')).body.oficial.pending, 2);
    // un certificado caducado no se acepta; quitarlo apaga la DEHú
    const off = await A('DELETE', `${C}/cert`);
    assert.equal(off.body.cert, null); assert.equal(off.body.dehu, false);
  } finally {
    for (const s of [fakeOcr, fakeDehu, fakeBoe]) s.close();
    require('../server/internal').close();
    for (const k of ['OCR_URL', 'DEHU_URL', 'BOE_URL']) delete process.env[k];
    ocr.reset();
  }
});

test('proveedores comunes a todas las empresas: una ficha, documentos de cada empresa, repetidos y juntar', async () => {
  const A = (m, u, b, co) => admin.call(m, u, b, co ? { company: co } : undefined);
  const prov = await db.get("SELECT * FROM apps WHERE `key` = 'proveedores'");
  assert.equal(Number(prov.shared_all), 1, 'Proveedores nace común');
  const meta = (await A('GET', '/apps/proveedores')).body;
  assert.equal(meta.shared, true); assert.deepEqual(meta.centers, [], 'sin centros');
  const co2 = (await A('POST', '/admin/companies', { name: 'Empresa Común 2', cif: 'B76543214' })).body.id;
  // alta en una empresa: se ve (y se abre) desde la otra; el CIF no se repite en ninguna
  const p = await A('POST', '/apps/proveedores/records', { data: { nombre: 'Ferretería Común S.L.', dni: 'B99887762' }, center_id: 999999 });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  assert.equal((await db.get('SELECT center_id FROM records WHERE id = ?', p.body.id)).center_id, null, 'sin centro aunque se mande');
  const l2 = (await A('GET', '/apps/proveedores/records?q=Ferretería Común', undefined, co2)).body.rows;
  assert.deepEqual(l2.map((r) => r.id), [p.body.id]);
  assert.equal((await A('GET', `/apps/proveedores/records/${p.body.id}`, undefined, co2)).status, 200);
  const dup = await A('POST', '/apps/proveedores/records', { data: { nombre: 'Otra', dni: 'B-99887762' } }, co2);
  assert.equal(dup.status, 409, 'el CIF ya está (en la otra empresa)');
  assert.equal((await A('POST', `/apps/proveedores/records/${p.body.id}/move-company`, { company_id: co2 })).status, 400);
  // sus documentos son de cada empresa
  const d1 = await A('POST', '/apps/proveedores_documentos/records', { parent_id: p.body.id, data: { tipo: 'Factura', titulo: 'F-1 empresa 1' } });
  assert.equal(d1.status, 201, JSON.stringify(d1.body));
  const d2 = await A('POST', '/apps/proveedores_documentos/records', { parent_id: p.body.id, data: { tipo: 'Albarán', titulo: 'A-1 empresa 2' } }, co2);
  assert.equal(d2.status, 201, JSON.stringify(d2.body));
  const docs = async (co) => (await A('GET', `/apps/proveedores_documentos/records?parent=${p.body.id}`, undefined, co)).body.rows.map((r) => r.data.titulo);
  assert.deepEqual(await docs(), ['F-1 empresa 1']); assert.deepEqual(await docs(co2), ['A-1 empresa 2']);
  // la misma ficha por nombre (sin CIF) en cada empresa: posible repetido; al juntarlos pasan sus documentos y datos
  const a = (await A('POST', '/apps/proveedores/records', { data: { nombre: 'Gestoría Pérez, S.L.' } })).body.id;
  const b = (await A('POST', '/apps/proveedores/records', { data: { nombre: 'GESTORIA PEREZ SL', telefono: '942 000 111' } }, co2)).body.id;
  await A('POST', '/apps/proveedores_documentos/records', { parent_id: b, data: { tipo: 'Contrato', titulo: 'Contrato gestoría' } }, co2);
  const brd = (await A('GET', '/apps/proveedores/board')).body;
  assert.ok(brd.dups >= 1, 'el super admin ve el aviso de repetidos');
  const gr = (await A('GET', `/admin/apps/${prov.id}/duplicates`)).body.groups.find((g) => g.items.some((x) => x.id === a));
  assert.ok(gr && gr.why === 'nombre' && gr.items.some((x) => x.id === b), JSON.stringify(gr));
  assert.equal((await A('POST', `/admin/apps/${prov.id}/merge`, { keep: a, ids: [b] })).body.merged, 1);
  assert.ok((await db.get('SELECT deleted_at FROM records WHERE id = ?', b)).deleted_at, 'la repetida, a la papelera');
  const ka = (await A('GET', `/apps/proveedores/records/${a}`)).body.data;
  assert.equal(ka.telefono.replace(/\D/g, ''), '942000111', 'copia los datos que faltaban');
  assert.equal((await db.get('SELECT parent_id, company_id FROM records WHERE JSON_VALUE(data, "$.titulo") = ?', 'Contrato gestoría')).parent_id, a, 'su documento pasa a la que se queda (y sigue siendo de su empresa)');
  assert.ok(!(await A('GET', `/admin/apps/${prov.id}/duplicates`)).body.groups.some((g) => g.items.some((x) => x.id === a)));
  // hacer común otra app: quita centros, junta por CIF (con un nombre parecido) y da número nuevo a los repetidos
  const S = require('../server/shared');
  const app = (await A('POST', '/admin/apps', { key: 'acreedores', name: 'Acreedores', icon: '🏦' })).body;
  await A('POST', `/admin/apps/${app.id}/fields`, { key: 'nombre', label: 'Nombre', type: 'text' });
  await A('POST', `/admin/apps/${app.id}/fields`, { key: 'dni', label: 'CIF', type: 'text' });
  await A('PUT', `/admin/apps/${app.id}`, { title_field: 'nombre' });
  const x1 = (await A('POST', '/apps/acreedores/records', { data: { nombre: 'Banco Norte S.A.', dni: 'A39000013' } })).body;
  const x2 = (await A('POST', '/apps/acreedores/records', { data: { nombre: 'BANCO NORTE', dni: 'A-39000013' } }, co2)).body;
  const x3 = (await A('POST', '/apps/acreedores/records', { data: { nombre: 'Seguros Sur', dni: 'A39000013' } }, co2)).body;
  assert.ok(x1.id && x2.id && x3.id, JSON.stringify([app, x1, x2, x3]));
  const r = await A('PUT', `/admin/apps/${app.id}`, { shared_all: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.shared.merged, 1, 'mismo CIF y nombre parecido'); assert.ok(r.body.shared.review >= 1, 'mismo CIF con otro nombre: a revisar');
  assert.ok((await db.get('SELECT deleted_at FROM records WHERE id = ?', x2.id)).deleted_at);
  assert.ok(!(await db.get('SELECT deleted_at FROM records WHERE id = ?', x3.id)).deleted_at, 'Seguros Sur no se junta solo');
  const nums = (await db.all('SELECT number FROM records WHERE app_id = ? AND deleted_at IS NULL', app.id)).map((n) => n.number);
  assert.equal(new Set(nums).size, nums.length, 'sin números repetidos');
  assert.equal(S.normName('Talleres García, S.L.'), S.normName('TALLERES GARCIA SL'));
});

test('listados: la primera imagen de cada registro (foto de la tarjeta), sin enviar las imágenes', async () => {
  const A = (m, u, b) => admin.call(m, u, b);
  const app = (await A('POST', '/admin/apps', { key: 'fotos_tarjeta', name: 'Fotos tarjeta', icon: '🖼' })).body;
  await A('POST', `/admin/apps/${app.id}/fields`, { key: 'nombre', label: 'Nombre', type: 'text' });
  await A('POST', `/admin/apps/${app.id}/fields`, { key: 'foto', label: 'Foto', type: 'image' });
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const r = await A('POST', '/apps/fotos_tarjeta/records', { data: { nombre: 'Con foto', foto: [{ data: png, name: 'f.png' }] } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await A('POST', '/apps/fotos_tarjeta/records', { data: { nombre: 'Sin foto' } });
  const rows = (await A('GET', '/apps/fotos_tarjeta/records')).body.rows;
  const con = rows.find((x) => x.data.nombre === 'Con foto'), sin = rows.find((x) => x.data.nombre === 'Sin foto');
  assert.equal(con.data.foto.count, 1); assert.ok(con.data.foto.first, JSON.stringify(con.data.foto)); assert.ok(!con.data.foto.data);
  assert.ok(!sin.data.foto.first);
  const img = await A('GET', `/apps/fotos_tarjeta/records/${con.id}/files/${con.data.foto.first}`);
  assert.equal(img.status, 200); assert.match(img.headers.get('content-type'), /^image\//);
});

test('enlaces activos: el super admin ve y quita enlaces de contraseña, anula códigos QR y revoca claves', async () => {
  const anon = client();
  const app = (await admin.call('POST', '/admin/apps', { key: 'enlaces_pw', name: 'Enlaces PW', icon: '🔑' })).body;
  await admin.call('POST', `/admin/apps/${app.id}/fields`, { key: 'nombre', label: 'Nombre', type: 'text' });
  await admin.call('POST', `/admin/apps/${app.id}/fields`, { key: 'clave', label: 'Clave', type: 'password' });
  assert.equal((await admin.call('POST', `/admin/apps/${app.id}/fields`, { key: 'qr', label: 'QR', type: 'qr', protect: true })).status, 201);
  const rec = (await admin.call('POST', '/apps/enlaces_pw/records', { data: { nombre: 'Wifi', clave: 'secreta-123' } })).body;
  const s1 = (await admin.call('POST', `/apps/enlaces_pw/records/${rec.id}/share`, { field: 'clave', hours: 5 })).body;
  const s2 = (await admin.call('POST', `/apps/enlaces_pw/records/${rec.id}/share`, { field: 'clave', hours: 5, max_views: 3 })).body;
  let l = (await admin.call('GET', '/admin/access/links')).body;
  const mine = l.shares.filter((x) => [s1.code, s2.code].includes(x.code));
  assert.equal(mine.length, 2, JSON.stringify([s1, l.shares.length])); assert.equal(mine[0].app_key, 'enlaces_pw'); assert.equal(mine[0].title, 'Wifi'); assert.ok(!JSON.stringify(l).includes('secreta-123') && !JSON.stringify(l).includes('"data"'), 'sin la contraseña ni los datos');
  assert.equal((await admin.call('DELETE', `/admin/access/links/share/${s1.code}`)).status, 200);
  assert.equal((await anon.call('POST', `/share/${s1.code}`)).status, 410, 'el enlace quitado ya no abre');
  assert.equal((await admin.call('DELETE', `/admin/access/links/share/${s1.code}`)).status, 404);
  assert.ok((await admin.call('DELETE', '/admin/access/links/share/todos')).body.removed >= 1);
  assert.equal((await anon.call('POST', `/share/${s2.code}`)).status, 410);
  // QR: al anularlo, el impreso deja de valer y el registro tiene otro
  l = (await admin.call('GET', '/admin/access/links')).body;
  const q = l.qrs.find((x) => x.app_key === 'enlaces_pw');
  assert.ok(q && q.protected && !('token' in q), JSON.stringify(q));
  const before = (await db.get('SELECT token FROM qr_tokens WHERE record_id = ? AND field_key = ?', q.record_id, q.field_key)).token;
  assert.equal((await anon.call('GET', `/public/qr/${before}`)).status, 200);
  assert.equal((await admin.call('POST', `/admin/access/links/qr/${q.record_id}/${q.field_key}/revoke`, {})).status, 200);
  assert.equal((await anon.call('GET', `/public/qr/${before}`)).status, 404);
  // anulado: sin página pública, fuera de la lista y la ficha lo dice; guardar la ficha no lo reactiva
  assert.ok(!(await admin.call('GET', '/admin/access/links')).body.qrs.some((x) => x.record_id === q.record_id), 'sale de la lista');
  assert.equal((await admin.call('GET', `/apps/enlaces_pw/records/${q.record_id}/qr/${q.field_key}`)).body.disabled, true);
  assert.equal((await admin.call('GET', `/apps/enlaces_pw/records/${q.record_id}/qr/${q.field_key}?img=1`)).status, 409);
  await admin.call('PUT', `/apps/enlaces_pw/records/${q.record_id}`, { data: { nombre: 'Wifi 2' } });
  assert.equal((await anon.call('GET', `/public/qr/${before}`)).status, 404);
  // se activa desde la ficha con un código nuevo
  const re = (await admin.call('PUT', `/apps/enlaces_pw/records/${q.record_id}`, { data: { [q.field_key]: { regenerate: true } } })).body;
  const after = re.data[q.field_key].token;
  assert.notEqual(after, before); assert.ok(!re.data[q.field_key].disabled); assert.equal((await anon.call('GET', `/public/qr/${after}`)).status, 200);
  // anular todos (los indicados) y los códigos de acceso
  assert.equal((await admin.call('POST', '/admin/access/links/qr/revoke-all', { items: [{ record_id: q.record_id, field_key: q.field_key }] })).body.revoked, 1);
  assert.equal((await anon.call('GET', `/public/qr/${after}`)).status, 404);
  await admin.call('POST', '/admin/access/codes', { days: 1, uses: 1 }); await admin.call('POST', '/admin/access/codes', { days: 1, uses: 1 });
  assert.ok((await admin.call('DELETE', '/admin/access/links/codes')).body.revoked >= 2);
  assert.ok(!(await admin.call('GET', '/admin/access')).body.codes.some((c) => c.active));
  await db.run('DELETE FROM security_blocks');
  // claves de API
  const kr = await admin.call('POST', '/admin/api-keys', { name: 'Prueba enlaces', user_id: (await db.get("SELECT id FROM users WHERE email = 'emp1@test.com'")).id });
  assert.equal(kr.status, 201, JSON.stringify(kr.body));
  const k = (await admin.call('GET', '/admin/access/links')).body.keys.find((x) => x.key_id === kr.body.key_id);
  assert.ok(k);
  assert.equal((await admin.call('DELETE', `/admin/access/links/key/${k.id}`)).status, 200);
  assert.ok(!(await admin.call('GET', '/admin/access/links')).body.keys.some((x) => x.id === k.id));
  // solo el super admin
  const emp = client(); await emp.login('emp1@test.com', 'clave-buena-1');
  assert.equal((await emp.call('GET', '/admin/access/links')).status, 403);
});
