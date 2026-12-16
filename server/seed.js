'use strict';
const { get, run, all, tx, recadosLayout } = require('./db');
const { hash, PERMS } = require('./auth');

const APPS = [
  {
    key: 'credenciales', name: 'Credenciales', icon: '🔑', color: '#6366f1', title: 'servicio',
    description: 'Usuarios y contraseñas de servicios, webs y plataformas',
    fields: [
      ['servicio', 'Servicio / plataforma', 'text', { required: 1 }],
      ['url', 'URL de acceso', 'url'],
      ['usuario', 'Usuario', 'text'],
      ['password', 'Contraseña', 'password'],
      ['email_asociado', 'Email asociado', 'email'],
      ['categoria', 'Categoría', 'select', { choices: ['Web', 'Software', 'Banca', 'Administración', 'Proveedor', 'Otro'] }],
      ['responsable', 'Responsable', 'user'],
      ['caducidad', 'Caducidad', 'date', { due_alert: true }],
      ['notas', 'Notas', 'textarea', { width: 'full', show_in_list: 0 }],
    ],
  },
  {
    key: 'correo', name: 'Correo', icon: '✉️', color: '#0ea5e9', title: 'direccion',
    description: 'Buzones, alias y listas de correo',
    fields: [
      ['direccion', 'Dirección de correo', 'email', { required: 1, unique_value: 1 }],
      ['titular', 'Titular', 'text'],
      ['tipo', 'Tipo', 'select', { choices: ['Personal', 'Compartido', 'Alias', 'Lista de distribución'] }],
      ['proveedor', 'Proveedor', 'select', { choices: ['Microsoft 365', 'Google Workspace', 'Hosting propio', 'Otro'] }],
      ['password', 'Contraseña', 'password'],
      ['cuota_gb', 'Cuota (GB)', 'number'],
      ['alias', 'Alias / redirecciones', 'textarea', { width: 'full', show_in_list: 0 }],
      ['activo', 'Activo', 'checkbox'],
    ],
  },
  {
    key: 'fibras', name: 'Fibras', icon: '🌐', color: '#10b981', title: 'ubicacion',
    description: 'Conexiones de fibra / internet por ubicación',
    fields: [
      ['ubicacion', 'Ubicación', 'text', { required: 1 }],
      ['operador', 'Operador', 'select', { choices: ['Movistar', 'Vodafone', 'Orange', 'Digi', 'MásMóvil', 'Otro'] }],
      ['num_contrato', 'Nº contrato', 'text'],
      ['velocidad_mb', 'Velocidad (Mb)', 'number'],
      ['ip_fija', 'IP fija', 'ip', { width: 'sm' }],
      ['router_usuario', 'Usuario router', 'text', { show_in_list: 0 }],
      ['router_password', 'Contraseña router', 'password', { show_in_list: 0 }],
      ['wifi_ssid', 'WiFi SSID', 'text'],
      ['wifi_password', 'Contraseña WiFi', 'password'],
      ['cuota_mensual', 'Cuota mensual (€)', 'decimal'],
      ['fecha_alta', 'Fecha de alta', 'date'],
      ['permanencia_hasta', 'Permanencia hasta', 'date', { due_alert: true }],
    ],
  },
  {
    key: 'lineas', name: 'Líneas', icon: '📱', color: '#f59e0b', title: 'numero',
    description: 'Líneas móviles, fijas y de datos',
    fields: [
      ['numero', 'Número', 'phone', { required: 1, unique_value: 1 }],
      ['titular', 'Titular / usuario', 'user'],
      ['tipo', 'Tipo', 'select', { choices: ['Móvil', 'Fijo', 'Datos', 'Centralita'] }],
      ['operador', 'Operador', 'select', { choices: ['Movistar', 'Vodafone', 'Orange', 'Digi', 'MásMóvil', 'Otro'] }],
      ['tarifa', 'Tarifa', 'text'],
      ['extension', 'Extensión', 'text'],
      ['icc', 'ICC (SIM)', 'text', { show_in_list: 0 }],
      ['pin', 'PIN', 'password', { show_in_list: 0 }],
      ['puk', 'PUK', 'password', { show_in_list: 0 }],
      ['terminal', 'Terminal', 'text'],
      ['imei', 'IMEI', 'text', { show_in_list: 0 }],
      ['fecha_alta', 'Fecha de alta', 'date'],
    ],
  },
  {
    key: 'vehiculos', name: 'Vehículos', icon: '🚐', color: '#ef4444', title: 'matricula',
    description: 'Flota de vehículos, ITV, seguros y tarjetas',
    fields: [
      ['matricula', 'Matrícula', 'text', { required: 1, unique_value: 1, unique_all: true }],
      ['marca', 'Marca', 'text'],
      ['modelo', 'Modelo', 'text'],
      ['tipo', 'Tipo', 'select', { choices: ['Turismo', 'Furgoneta', 'Camión', 'Moto', 'Otro'] }],
      ['bastidor', 'Nº bastidor', 'vin', { show_in_list: 0, unique_value: 1, unique_all: true }],
      ['fecha_matriculacion', 'Fecha matriculación', 'date', { show_in_list: 0 }],
      ['itv_proxima', 'Próxima ITV', 'date', { due_alert: true }],
      ['seguro_compania', 'Aseguradora', 'text', { show_in_list: 0 }],
      ['seguro_poliza', 'Nº póliza', 'text', { show_in_list: 0 }],
      ['seguro_vencimiento', 'Vencimiento seguro', 'date', { due_alert: true }],
      ['km', 'Kilómetros', 'number'],
      ['conductor', 'Conductor habitual', 'user'],
      ['tarjeta_combustible', 'Tarjeta combustible', 'text', { show_in_list: 0 }],
      ['pin_tarjeta', 'PIN tarjeta', 'password', { show_in_list: 0 }],
    ],
  },
  {
    key: 'recados', name: 'Recados', icon: '📋', color: '#8b5cf6', title: 'titulo', calendar: 1, status: 'estado', closed: ['Hecho', 'Cancelado'], owner: 'asignado_a',
    voice: ['*'],
    description: 'Tareas, encargos y recados internos',
    fields: [
      ['titulo', 'Título', 'text', { required: 1, width: 'full' }],
      ['descripcion', 'Descripción', 'textarea', { width: 'full', show_in_list: 0 }],
      ['solicitante', 'Solicitante', 'text'],
      ['direccion', 'Dirección', 'text', { width: 'lg' }],
      ['telefono', 'Teléfono', 'phone', { width: 'sm' }],
      ['email', 'Email', 'email', { show_in_list: 0 }],
      ['asignado_a', 'Asignado a', 'user'],
      ['grupo', 'Grupo de trabajo', 'group'],
      ['prioridad', 'Prioridad', 'select', { choices: ['Baja', 'Media', 'Alta', 'Urgente'] }],
      ['estado', 'Estado', 'select', { choices: ['Pendiente', 'En curso', 'Hecho', 'Cancelado'] }],
      ['fecha_limite', 'Fecha límite', 'date', { due_alert: true }],
      ['fecha_realizado', 'Cita con el cliente', 'datetime'],
    ],
  },
];

const ROLES = [
  ['Admin centro', 'Control total de sus centros: ve y envía contraseñas, papelera, importación/exportación', PERMS.filter((p) => p !== 'purge')],
  ['Editor', 'Consulta, alta y modificación de registros; exportación y envío por correo', ['view', 'create', 'edit', 'export', 'email', 'view_history', 'scan']],
  ['Consulta', 'Solo lectura', ['view']],
];

async function seed() {
  if ((await get('SELECT COUNT(*) n FROM users')).n > 0) return;
  await tx(async () => {
    const email = process.env.ADMIN_EMAIL || 'admin@erp.local';
    const pass = process.env.ADMIN_PASSWORD || 'admin1234';
    await run(`INSERT INTO users (email, name, password_hash, is_superadmin, must_change_password) VALUES (?,?,?,1,?)`,
      email, 'Super Administrador', hash(pass), process.env.ADMIN_PASSWORD && process.env.ADMIN_MUST_CHANGE !== '1' ? 0 : 1);
    if (!process.env.ADMIN_PASSWORD) console.log(`\n  ➜ Super admin creado: ${email} / ${pass}  (cámbiala tras el primer acceso)\n`);

    for (const [i, a] of APPS.entries()) {
      const appId = Number((await run('INSERT INTO apps (`key`, name, icon, color, description, sort, title_field, calendar, status_field, closed_values, owner_field, voice_fields) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        a.key, a.name, a.icon, a.color, a.description, i, a.title, a.calendar || 0, a.status || null, a.closed ? JSON.stringify(a.closed) : null, a.owner || null, a.voice ? JSON.stringify(a.voice) : null)).lastInsertRowid);
      for (const [j, [key, label, type, o = {}]] of a.fields.entries()) {
        const { choices, due_alert, unique_all, ...rest } = o;
        await run(`INSERT INTO fields (app_id, \`key\`, label, type, options, required, unique_value, show_in_list, width, sort)
             VALUES (?,?,?,?,?,?,?,?,?,?)`,
          appId, key, label, type, choices || due_alert || unique_all ? JSON.stringify({ ...(choices ? { choices } : {}), ...(due_alert ? { due_alert: true } : {}), ...(unique_all ? { unique_all: true } : {}) }) : null,
          rest.required || 0, rest.unique_value || 0, rest.show_in_list ?? 1,
          rest.width || (type === 'textarea' ? 'full' : 'md'), j);
      }
      if (a.key === 'recados') { // informe «Parte diario por grupo»
        const { recadosDailyReport } = require('./reports');
        const rep = recadosDailyReport(await all('SELECT `key`, type FROM fields WHERE app_id = ?', appId));
        await run('INSERT INTO app_reports (app_id, name, config) VALUES (?,?,?)', appId, rep.name, JSON.stringify(rep.config));
      }
      if (a.key === 'recados') { // formulario organizado en secciones
        const plan = recadosLayout(await all('SELECT id, `key`, label, type FROM fields WHERE app_id = ? ORDER BY sort, id', appId), null);
        await run('UPDATE apps SET form_layout = ? WHERE id = ?', JSON.stringify(plan.layout), appId);
        for (const [k, w, hh] of plan.widths) await run('UPDATE fields SET width = ?, height = ? WHERE app_id = ? AND `key` = ?', w, hh, appId, k);
      }
    }

    // Vehículos completa (subapartados, traspasos, informes) desde su plantilla
    await require('./structure').importStructure(require('./templates/vehiculos').VEHICULOS);
    await require('./vehiculo').ensureVehiculos(); // con la lectura del permiso de circulación y la ficha técnica
    await require('./multa').ensureMultas(); // y, en sus documentos, la de las multas
    await require('./donaciones').ensureDonaciones(); // Recados: certificado de donación

    // Clientes (se guardan solos desde Recados)
    await require('./clientes').ensureClientes();
    // Proveedores (se dan de alta solos al leer facturas en Gastos)
    await require('./proveedores').ensureGastos();

    // los roles genéricos no entran en el Programa de fichas (datos de personas): tiene sus propios roles
    const apps = await all("SELECT id FROM apps WHERE parent_app_id IS NULL AND `key` NOT IN ('fichas', 'preingresos')");
    const cols = PERMS.map((p) => 'can_' + p);
    for (const [name, desc, perms] of ROLES) {
      const roleId = Number((await run('INSERT INTO roles (name, description) VALUES (?,?)', name, desc)).lastInsertRowid);
      for (const app of apps) {
        await run(`INSERT INTO role_permissions (role_id, app_id, ${cols.join(',')}) VALUES (?,?,${cols.map(() => '?').join(',')})`,
          roleId, app.id, ...PERMS.map((p) => (perms.includes(p) ? 1 : 0)));
      }
    }

    if (process.env.SEED_DEMO !== '0') {
      const cid = Number((await run(`INSERT INTO companies (name, cif) VALUES ('Empresa Demo', 'B00000000')`)).lastInsertRowid);
      await run(`INSERT INTO centers (company_id, code, name, kind) VALUES (?, 'CC01', 'Sede central', 'ambos')`, cid);
      await run(`INSERT INTO centers (company_id, code, name, kind) VALUES (?, 'CC02', 'Centro Norte', 'ambos')`, cid);
    }
  });
}

module.exports = { seed };
