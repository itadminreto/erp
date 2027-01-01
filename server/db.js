'use strict';
// Capa de acceso a MariaDB: pool de conexiones, transacciones y creación del esquema.
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const mariadb = require('mariadb');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_NAME = process.env.DB_NAME || 'erp';
if (!/^[A-Za-z0-9_]+$/.test(DB_NAME)) throw new Error('DB_NAME no válido');

const pool = mariadb.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'erp',
  password: process.env.DB_PASSWORD ?? 'erp',
  database: DB_NAME,
  connectionLimit: Number(process.env.DB_POOL) || 10,
  connectTimeout: 15000,
  charset: 'utf8mb4',
  dateStrings: true,
  bigIntAsNumber: true,
  insertIdAsNumber: true,
  decimalAsNumber: true,
  autoJsonMap: false, // las columnas JSON llegan como texto (se parsean en el código)
  initSql: "SET time_zone = '+00:00'", // todas las fechas se guardan en UTC
});

// Las consultas hechas dentro de tx() usan la misma conexión (y por tanto la misma transacción).
const txStore = new AsyncLocalStorage();

async function query(sql, params = []) {
  // un identificador no numérico (Number('abc') = NaN) llega como NULL: no encuentra nada en vez de romper la consulta
  if (params.some((v) => typeof v === 'number' && Number.isNaN(v))) params = params.map((v) => (typeof v === 'number' && Number.isNaN(v) ? null : v));
  const conn = txStore.getStore();
  return conn ? conn.query(sql, params) : pool.query(sql, params);
}
const all = async (sql, ...p) => Array.from(await query(sql, p));
const get = async (sql, ...p) => (await query(sql, p))[0];
const run = async (sql, ...p) => { const r = await query(sql, p); return { lastInsertRowid: r.insertId, changes: r.affectedRows }; };

async function tx(fn) {
  if (txStore.getStore()) return fn(); // transacción anidada: reutiliza la actual
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const r = await txStore.run(conn, fn);
    await conn.commit();
    return r;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

/** Fecha JS → 'YYYY-MM-DD HH:MM:SS' (UTC) para columnas DATETIME. */
const sqlDate = (d) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS companies (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    cif VARCHAR(30), address VARCHAR(300), email VARCHAR(200), phone VARCHAR(50), notes TEXT,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at DATETIME NULL
  )`,
  `CREATE TABLE IF NOT EXISTS centers (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL,
    code VARCHAR(50), name VARCHAR(200) NOT NULL,
    kind VARCHAR(20) NOT NULL DEFAULT 'trabajo',
    address VARCHAR(300), notes TEXT,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at DATETIME NULL,
    CONSTRAINT fk_centers_company FOREIGN KEY (company_id) REFERENCES companies(id)
  )`,
  `CREATE TABLE IF NOT EXISTS houses (
    id INT AUTO_INCREMENT PRIMARY KEY,
    center_id INT NOT NULL,
    code VARCHAR(50), name VARCHAR(150) NOT NULL,
    region VARCHAR(80) NULL,
    address VARCHAR(300), notes TEXT,
    active TINYINT(1) NOT NULL DEFAULT 1,
    extra LONGTEXT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at DATETIME NULL,
    KEY ix_houses_center (center_id),
    CONSTRAINT fk_houses_center FOREIGN KEY (center_id) REFERENCES centers(id)
  )`,
  `CREATE TABLE IF NOT EXISTS work_groups (
    id INT AUTO_INCREMENT PRIMARY KEY,
    center_id INT NOT NULL,
    code VARCHAR(50), name VARCHAR(200) NOT NULL,
    notes TEXT,
    active TINYINT(1) NOT NULL DEFAULT 1,
    extra LONGTEXT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at DATETIME NULL,
    KEY ix_work_groups_center (center_id),
    CONSTRAINT fk_work_groups_center FOREIGN KEY (center_id) REFERENCES centers(id)
  )`,
  `CREATE TABLE IF NOT EXISTS work_group_members (
    group_id INT NOT NULL,
    user_id INT NOT NULL,
    PRIMARY KEY (group_id, user_id),
    KEY ix_wgm_user (user_id),
    CONSTRAINT fk_wgm_group FOREIGN KEY (group_id) REFERENCES work_groups(id)
  )`,
  `CREATE TABLE IF NOT EXISTS record_transfers (
    id INT AUTO_INCREMENT PRIMARY KEY,
    app_id INT NOT NULL,
    company_id INT NOT NULL,
    record_id INT NOT NULL,
    from_center INT NULL,
    to_center INT NOT NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'pending',
    note VARCHAR(1000),
    response VARCHAR(1000),
    requested_by INT NULL,
    requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_by INT NULL,
    resolved_at DATETIME NULL,
    KEY ix_rt_record (record_id),
    KEY ix_rt_pending (company_id, status, to_center)
  )`,
  `CREATE TABLE IF NOT EXISTS notifications (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    company_id INT NULL,
    app_id INT NULL,
    record_id INT NULL,
    kind VARCHAR(20) NOT NULL DEFAULT 'rule',
    title VARCHAR(300) NOT NULL,
    body VARCHAR(1000),
    link_app VARCHAR(60),
    link_record INT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    read_at DATETIME NULL,
    KEY ix_notif_user (user_id, read_at)
  )`,
  `CREATE TABLE IF NOT EXISTS notify_rules (
    id INT AUTO_INCREMENT PRIMARY KEY,
    app_id INT NOT NULL,
    name VARCHAR(150) NOT NULL,
    event VARCHAR(10) NOT NULL DEFAULT 'create',
    cond_field VARCHAR(50) NULL,
    cond_value VARCHAR(200) NULL,
    to_center TINYINT(1) NOT NULL DEFAULT 1,
    roles TEXT NULL,
    users TEXT NULL,
    email TINYINT(1) NOT NULL DEFAULT 0,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY ix_rules_app (app_id)
  )`,
  `CREATE TABLE IF NOT EXISTS app_reports (
    id INT AUTO_INCREMENT PRIMARY KEY,
    app_id INT NOT NULL,
    name VARCHAR(150) NOT NULL,
    config LONGTEXT NOT NULL,
    sort INT NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at DATETIME NULL,
    KEY ix_app_reports_app (app_id)
  )`,
  `CREATE TABLE IF NOT EXISTS app_templates (
    id INT AUTO_INCREMENT PRIMARY KEY,
    app_id INT NOT NULL,
    name VARCHAR(150) NOT NULL,
    config LONGTEXT NOT NULL,
    is_default TINYINT(1) NOT NULL DEFAULT 0,
    created_by INT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NULL,
    deleted_at DATETIME NULL,
    KEY ix_app_templates_app (app_id)
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(200) NOT NULL,
    name VARCHAR(200) NOT NULL,
    phone VARCHAR(50),
    password_hash VARCHAR(100),
    is_superadmin TINYINT(1) NOT NULL DEFAULT 0,
    is_accessible TINYINT(1) NOT NULL DEFAULT 0,
    active TINYINT(1) NOT NULL DEFAULT 1,
    must_change_password TINYINT(1) NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_login DATETIME NULL,
    deleted_at DATETIME NULL,
    UNIQUE KEY uq_users_email (email)
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token VARCHAR(64) PRIMARY KEY,
    user_id INT NOT NULL,
    expires_at DATETIME NOT NULL,
    KEY idx_sessions_user (user_id),
    CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS apps (
    id INT AUTO_INCREMENT PRIMARY KEY,
    \`key\` VARCHAR(50) NOT NULL,
    name VARCHAR(100) NOT NULL,
    icon VARCHAR(20), color VARCHAR(20), description VARCHAR(500),
    sort INT NOT NULL DEFAULT 0,
    active TINYINT(1) NOT NULL DEFAULT 1,
    title_field VARCHAR(50),
    UNIQUE KEY uq_apps_key (\`key\`)
  )`,
  `CREATE TABLE IF NOT EXISTS fields (
    id INT AUTO_INCREMENT PRIMARY KEY,
    app_id INT NOT NULL,
    \`key\` VARCHAR(50) NOT NULL,
    label VARCHAR(150) NOT NULL,
    type VARCHAR(20) NOT NULL DEFAULT 'text',
    options TEXT,
    required TINYINT(1) NOT NULL DEFAULT 0,
    unique_value TINYINT(1) NOT NULL DEFAULT 0,
    show_in_list TINYINT(1) NOT NULL DEFAULT 1,
    width VARCHAR(10) NOT NULL DEFAULT 'md',
    max_length INT NULL,
    height TINYINT NOT NULL DEFAULT 1,
    help VARCHAR(500),
    sort INT NOT NULL DEFAULT 0,
    active TINYINT(1) NOT NULL DEFAULT 1,
    UNIQUE KEY uq_fields_app_key (app_id, \`key\`),
    CONSTRAINT fk_fields_app FOREIGN KEY (app_id) REFERENCES apps(id)
  )`,
  `CREATE TABLE IF NOT EXISTS roles (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    description VARCHAR(500),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at DATETIME NULL
  )`,
  `CREATE TABLE IF NOT EXISTS role_permissions (
    role_id INT NOT NULL,
    app_id INT NOT NULL,
    can_view TINYINT(1) NOT NULL DEFAULT 0,
    can_create TINYINT(1) NOT NULL DEFAULT 0,
    can_edit TINYINT(1) NOT NULL DEFAULT 0,
    can_delete TINYINT(1) NOT NULL DEFAULT 0,
    can_view_trash TINYINT(1) NOT NULL DEFAULT 0,
    can_restore TINYINT(1) NOT NULL DEFAULT 0,
    can_purge TINYINT(1) NOT NULL DEFAULT 0,
    can_import TINYINT(1) NOT NULL DEFAULT 0,
    can_export TINYINT(1) NOT NULL DEFAULT 0,
    can_email TINYINT(1) NOT NULL DEFAULT 0,
    can_view_passwords TINYINT(1) NOT NULL DEFAULT 0,
    can_share_passwords TINYINT(1) NOT NULL DEFAULT 0,
    can_view_history TINYINT(1) NOT NULL DEFAULT 0,
    only_own TINYINT(1) NOT NULL DEFAULT 0,
    PRIMARY KEY (role_id, app_id),
    CONSTRAINT fk_rp_role FOREIGN KEY (role_id) REFERENCES roles(id),
    CONSTRAINT fk_rp_app FOREIGN KEY (app_id) REFERENCES apps(id)
  )`,
  `CREATE TABLE IF NOT EXISTS user_assignments (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    role_id INT NOT NULL,
    company_id INT NOT NULL,
    center_id INT NULL,
    KEY idx_asg_user (user_id, company_id),
    CONSTRAINT fk_asg_user FOREIGN KEY (user_id) REFERENCES users(id),
    CONSTRAINT fk_asg_role FOREIGN KEY (role_id) REFERENCES roles(id),
    CONSTRAINT fk_asg_company FOREIGN KEY (company_id) REFERENCES companies(id),
    CONSTRAINT fk_asg_center FOREIGN KEY (center_id) REFERENCES centers(id)
  )`,
  `CREATE TABLE IF NOT EXISTS records (
    id INT AUTO_INCREMENT PRIMARY KEY,
    app_id INT NOT NULL,
    company_id INT NOT NULL,
    center_id INT NULL,
    data LONGTEXT NOT NULL CHECK (JSON_VALID(data)),
    created_by INT NULL, updated_by INT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at DATETIME NULL, deleted_by INT NULL,
    KEY idx_records_app (app_id, company_id, deleted_at),
    KEY idx_records_center (center_id),
    CONSTRAINT fk_records_app FOREIGN KEY (app_id) REFERENCES apps(id),
    CONSTRAINT fk_records_company FOREIGN KEY (company_id) REFERENCES companies(id),
    CONSTRAINT fk_records_center FOREIGN KEY (center_id) REFERENCES centers(id)
  )`,
  `CREATE TABLE IF NOT EXISTS audit_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    ts DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    user_id INT NULL, user_name VARCHAR(200),
    company_id INT NULL, app_id INT NULL,
    entity VARCHAR(30) NOT NULL, entity_id INT NULL,
    action VARCHAR(30) NOT NULL,
    summary VARCHAR(1000),
    changes LONGTEXT,
    ip VARCHAR(64),
    KEY idx_audit_entity (entity, entity_id),
    KEY idx_audit_ts (ts),
    KEY idx_audit_app (app_id),
    KEY idx_audit_user (user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS user_layouts (
    user_id INT NOT NULL,
    app_id INT NOT NULL,
    kind VARCHAR(10) NOT NULL,
    config TEXT NOT NULL,
    PRIMARY KEY (user_id, app_id, kind)
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    \`key\` VARCHAR(50) PRIMARY KEY,
    value MEDIUMTEXT
  )`,
  `CREATE TABLE IF NOT EXISTS entity_fields (
    id INT AUTO_INCREMENT PRIMARY KEY,
    entity VARCHAR(20) NOT NULL,            -- centers | companies
    \`key\` VARCHAR(50) NOT NULL,
    label VARCHAR(150) NOT NULL,
    type VARCHAR(20) NOT NULL DEFAULT 'text',
    options TEXT,
    required TINYINT(1) NOT NULL DEFAULT 0,
    unique_value TINYINT(1) NOT NULL DEFAULT 0,
    show_in_list TINYINT(1) NOT NULL DEFAULT 1,
    width VARCHAR(10) NOT NULL DEFAULT 'md',
    max_length INT NULL,
    height TINYINT NOT NULL DEFAULT 1,
    help VARCHAR(500),
    sort INT NOT NULL DEFAULT 0,
    active TINYINT(1) NOT NULL DEFAULT 1,
    UNIQUE KEY uq_entity_fields (entity, \`key\`)
  )`,
  `CREATE TABLE IF NOT EXISTS share_links (
    code VARCHAR(20) PRIMARY KEY,
    record_id INT NOT NULL,
    field_key VARCHAR(50) NOT NULL,
    created_by INT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NOT NULL,
    max_views INT NOT NULL DEFAULT 1,
    views INT NOT NULL DEFAULT 0,
    KEY idx_share_record (record_id)
  )`,
];

/** Crea la base de datos (si el usuario tiene permiso) y las tablas. */
async function init() {
  if (process.env.DB_CREATE !== '0') {
    const c = await mariadb.createConnection({
      host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT) || 3306,
      user: process.env.DB_USER || 'erp', password: process.env.DB_PASSWORD ?? 'erp', connectTimeout: 15000,
    });
    try { await c.query(`CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`); }
    catch { /* sin permiso para crear BD: se asume que ya existe */ }
    finally { await c.end(); }
  }
  for (const sql of SCHEMA) {
    await pool.query(sql.replace(/\)\s*$/, ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'));
  }
  for (const sql of MIGRATIONS) await pool.query(sql);
  // Vista calendario por aplicación: al crear la columna se activa solo en Recados.
  const hasCal = await pool.query(`SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'apps' AND COLUMN_NAME = 'calendar'`, [DB_NAME]);
  if (!hasCal.length) {
    await pool.query('ALTER TABLE apps ADD COLUMN calendar TINYINT(1) NOT NULL DEFAULT 0');
    await pool.query("UPDATE apps SET calendar = 1 WHERE `key` = 'recados'");
  }
  // Anchos de campo: de 3 tamaños (half/third/full) a 6 (xs, sm, md, lg, xl, full) conservando el aspecto.
  for (const t of ['fields', 'entity_fields']) {
    await pool.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS max_length INT NULL`);
    await pool.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS height TINYINT NOT NULL DEFAULT 1`);
    await pool.query(`ALTER TABLE ${t} ALTER COLUMN width SET DEFAULT 'md'`);
    await pool.query(`UPDATE ${t} SET width = CASE width WHEN 'half' THEN 'md' WHEN 'third' THEN 'sm' ELSE width END WHERE width IN ('half', 'third')`);
  }
  // Numeración propia por aplicación y empresa (Nº de trabajo), empezando en apps.number_start
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS number_start INT NOT NULL DEFAULT 1000');
  await pool.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS number INT NULL AFTER company_id');
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS uq_records_number ON records (app_id, company_id, number)');
  await pool.query(`CREATE TABLE IF NOT EXISTS record_counters (
    app_id INT NOT NULL, company_id INT NOT NULL, next_number INT NOT NULL,
    PRIMARY KEY (app_id, company_id)) ENGINE=InnoDB`);
  await assignMissingNumbers();
  // Imágenes y fotos de los campos «Imagen» (fuera del JSON del registro para que los listados sigan siendo ligeros)
  await pool.query(`CREATE TABLE IF NOT EXISTS record_files (
    id INT AUTO_INCREMENT PRIMARY KEY,
    record_id INT NOT NULL,
    field_key VARCHAR(50) NOT NULL,
    name VARCHAR(200), mime VARCHAR(40) NOT NULL, size INT NOT NULL, width INT, height INT,
    data LONGTEXT NOT NULL,                 -- base64
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, created_by INT NULL,
    KEY idx_files_record (record_id),
    CONSTRAINT fk_files_record FOREIGN KEY (record_id) REFERENCES records(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // Documentos (PDF, Office…) en record_files: tipos MIME largos
  await pool.query('ALTER TABLE record_files MODIFY mime VARCHAR(120) NOT NULL');
  // Listas maestras (marcas y modelos de vehículo…): valor y, si depende de otra lista, su valor padre
  await pool.query(`CREATE TABLE IF NOT EXISTS catalog (
    id INT AUTO_INCREMENT PRIMARY KEY,
    list_key VARCHAR(40) NOT NULL,
    value VARCHAR(150) NOT NULL,
    parent VARCHAR(150) NOT NULL DEFAULT '',
    active TINYINT(1) NOT NULL DEFAULT 1,
    UNIQUE KEY uq_catalog (list_key, parent, value)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query('ALTER TABLE catalog ADD COLUMN IF NOT EXISTS logo MEDIUMTEXT NULL'); // logo de una marca (data URI)
  // Marcar lo que el administrador ya había cambiado a mano (según el registro de actividad) para que ninguna
  // actualización lo vuelva a poner como en la plantilla. Antes de las migraciones que tocan campos. Una vez
  // (y otra vez si se recupera una copia de antes de este cambio, porque no trae la marca).
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_user_edited_v1'")).length) {
    await markUserEdits(pool);
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_user_edited_v1', '1')");
  }
  // Filtro «Abiertos / Cerrados / Todos» en la lista (se puede ocultar por app, p. ej. Vehículos)
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS state_filter TINYINT(1) NOT NULL DEFAULT 1');
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS timeline TINYINT(1) NOT NULL DEFAULT 0'); // vista historial (tarjetas por fecha)
  // Subapartados (apps hijas: p. ej. Revisiones dentro de Vehículos), traspasos entre centros y tipo de centro por app
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS parent_app_id INT NULL');
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS transfers TINYINT(1) NOT NULL DEFAULT 0');
  await pool.query("ALTER TABLE apps ADD COLUMN IF NOT EXISTS center_kind VARCHAR(10) NOT NULL DEFAULT ''");
  await pool.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS parent_id INT NULL');
  await pool.query('ALTER TABLE records ADD INDEX IF NOT EXISTS ix_records_parent (parent_id)');
  // Sesiones: id visible (para desconectar sin exponer el token), inicio, última actividad, IP y navegador
  await pool.query('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS id BIGINT NOT NULL AUTO_INCREMENT UNIQUE FIRST');
  await pool.query('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS created_at DATETIME NULL');
  await pool.query('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen DATETIME NULL');
  await pool.query('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS ip VARCHAR(64) NULL');
  await pool.query('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS user_agent VARCHAR(300) NULL');
  await pool.query('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS extension VARCHAR(20) NULL'); // extensión telefónica (centralita)
  // Autenticación por usuario: '' = según Ajustes (RADIUS si está activado), 'local' = siempre contraseña del ERP
  await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_method VARCHAR(10) NOT NULL DEFAULT ''");
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS radius_username VARCHAR(200) NULL');
  // cuenta del dominio (Active Directory) con la que entra: sAMAccountName
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS ad_username VARCHAR(200) NULL');
  // Seguridad: bloqueos por intentos fallidos (usuario o IP), visibles y desbloqueables
  await pool.query(`CREATE TABLE IF NOT EXISTS security_blocks (
    id INT AUTO_INCREMENT PRIMARY KEY,
    kind VARCHAR(10) NOT NULL,
    target VARCHAR(190) NOT NULL,
    user_id INT NULL,
    failures INT NOT NULL DEFAULT 0,
    window_start DATETIME NOT NULL,
    blocked_until DATETIME NULL,
    blocked_at DATETIME NULL,
    last_at DATETIME NOT NULL,
    last_ip VARCHAR(64) NULL,
    last_ident VARCHAR(200) NULL,
    UNIQUE KEY uq_sec_block (kind, target),
    KEY idx_sec_user (user_id)
  )`);
  // Campo «Código QR»: índice de códigos para encontrar el registro al escanear
  await pool.query(`CREATE TABLE IF NOT EXISTS qr_tokens (
    token VARCHAR(64) NOT NULL PRIMARY KEY,
    record_id INT NOT NULL,
    field_key VARCHAR(64) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_qr_rec (record_id)
  )`);
  // Campo «Código QR» con datos que puede enviar quien lo escanea (p. ej. los km del vehículo): quedan pendientes
  // hasta que alguien con permiso de edición los acepta (se aplican al registro) o los rechaza
  await pool.query(`CREATE TABLE IF NOT EXISTS qr_inputs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    record_id INT NOT NULL,
    app_id INT NOT NULL,
    company_id INT NULL,
    field_key VARCHAR(64) NOT NULL,
    data TEXT NOT NULL,
    note VARCHAR(500) NULL,
    sender VARCHAR(120) NULL,
    ip VARCHAR(64) NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'pending',
    applied TEXT NULL,
    response VARCHAR(500) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_by INT NULL,
    resolved_at DATETIME NULL,
    KEY idx_qri_rec (record_id, status),
    KEY idx_qri_ip (ip, created_at)
  )`);
  // Lectura del correo (Microsoft 365 / Google Workspace): conexión de la empresa, buzones de los usuarios, sus reglas
  // y lo que se ha hecho con cada correo (para no procesarlo dos veces)
  await pool.query(`CREATE TABLE IF NOT EXISTS mail_connect (
    company_id INT PRIMARY KEY,
    provider VARCHAR(10) NOT NULL,
    tenant_id VARCHAR(100) NULL,
    client_id VARCHAR(300) NULL,
    secret TEXT NULL,
    interval_min INT NOT NULL DEFAULT 5,
    active TINYINT(1) NOT NULL DEFAULT 1,
    updated_by INT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS mail_boxes (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL,
    user_id INT NOT NULL,
    address VARCHAR(200) NOT NULL,
    active TINYINT(1) NOT NULL DEFAULT 1,
    since_at DATETIME NULL,
    last_check_at DATETIME NULL,
    last_ok_at DATETIME NULL,
    last_error VARCHAR(500) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_mbox (company_id, address),
    KEY idx_mbox_user (user_id)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS mail_rules (
    id INT AUTO_INCREMENT PRIMARY KEY,
    box_id INT NOT NULL,
    name VARCHAR(120) NOT NULL,
    sort INT NOT NULL DEFAULT 0,
    active TINYINT(1) NOT NULL DEFAULT 1,
    match_from VARCHAR(500) NULL,
    match_subject VARCHAR(500) NULL,
    match_text VARCHAR(500) NULL,
    need_pdf TINYINT(1) NOT NULL DEFAULT 0,
    action VARCHAR(20) NOT NULL,
    notify_users TEXT NULL,
    hits INT NOT NULL DEFAULT 0,
    last_hit_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_mrule_box (box_id, sort)
  )`);
  // «guardar el adjunto en una ficha»: app, cómo buscar la ficha y dónde va (JSON)
  await pool.query('ALTER TABLE mail_rules ADD COLUMN IF NOT EXISTS target TEXT NULL');
  await pool.query(`CREATE TABLE IF NOT EXISTS mail_log (
    id INT AUTO_INCREMENT PRIMARY KEY,
    box_id INT NOT NULL,
    message_id VARCHAR(250) NOT NULL,
    rule_id INT NULL,
    received_at DATETIME NULL,
    from_addr VARCHAR(300) NULL,
    subject VARCHAR(300) NULL,
    status VARCHAR(10) NOT NULL,
    result VARCHAR(1000) NULL,
    app_key VARCHAR(64) NULL,
    record_id INT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_mlog (box_id, message_id),
    KEY idx_mlog_box (box_id, id)
  )`);
  // documentos de proveedores llegados por correo que esperan a alguien (el proveedor no está en Proveedores)
  await pool.query(`CREATE TABLE IF NOT EXISTS mail_docs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    box_id INT NOT NULL,
    user_id INT NOT NULL,
    company_id INT NOT NULL,
    rule_id INT NULL,
    message_id VARCHAR(250) NULL,
    from_addr VARCHAR(300) NULL,
    subject VARCHAR(300) NULL,
    received_at DATETIME NULL,
    file_hash CHAR(64) NOT NULL,
    file_name VARCHAR(200) NOT NULL,
    mime VARCHAR(100) NOT NULL,
    doc_type VARCHAR(40) NOT NULL,
    info TEXT NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'pending',
    record_id INT NULL,
    done_by INT NULL,
    done_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_mdoc_user (user_id, status),
    KEY idx_mdoc_company (company_id, status)
  )`);
  // Notificaciones oficiales de cada empresa: certificado digital (su clave, cifrada), DEHú y Tablón Edictal del BOE
  await pool.query(`CREATE TABLE IF NOT EXISTS oficial_cfg (
    company_id INT PRIMARY KEY,
    cert_pem TEXT NULL,
    key_enc TEXT NULL,
    cert_nif VARCHAR(20) NULL,
    cert_subject VARCHAR(500) NULL,
    cert_issuer VARCHAR(500) NULL,
    cert_until DATETIME NULL,
    cert_warned INT NULL,
    dehu TINYINT(1) NOT NULL DEFAULT 0,
    dehu_env VARCHAR(4) NOT NULL DEFAULT 'pro',
    interval_h INT NOT NULL DEFAULT 4,
    auto_open TINYINT(1) NOT NULL DEFAULT 0,
    boe TINYINT(1) NOT NULL DEFAULT 0,
    terms TEXT NULL,
    user_id INT NULL,
    notify_ids TEXT NULL,
    last_dehu_at DATETIME NULL,
    last_dehu_error VARCHAR(500) NULL,
    last_boe_at DATETIME NULL,
    last_boe_ok DATETIME NULL,
    last_boe_error VARCHAR(500) NULL,
    updated_by INT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS oficial_notices (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL,
    source VARCHAR(5) NOT NULL,
    ext_id VARCHAR(120) NOT NULL,
    origin VARCHAR(20) NULL,
    kind VARCHAR(15) NOT NULL,
    concepto VARCHAR(500) NULL,
    descripcion VARCHAR(1000) NULL,
    organismo VARCHAR(300) NULL,
    organismo_raiz VARCHAR(300) NULL,
    titular VARCHAR(300) NULL,
    published_at DATETIME NULL,
    expires_at DATETIME NULL,
    traffic TINYINT(1) NOT NULL DEFAULT 0,
    state VARCHAR(12) NOT NULL DEFAULT 'pendiente',
    opened_at DATETIME NULL,
    opened_by INT NULL,
    file_hash CHAR(64) NULL,
    file_name VARCHAR(200) NULL,
    file_mime VARCHAR(100) NULL,
    acuse_hash CHAR(64) NULL,
    acuse_csv VARCHAR(200) NULL,
    links TEXT NULL,
    result VARCHAR(1000) NULL,
    link_app VARCHAR(64) NULL,
    link_record INT NULL,
    done_by INT NULL,
    done_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_ofn (company_id, source, ext_id),
    KEY idx_ofn_state (state, company_id)
  )`);
  // modo solo consultar (no abrir nunca nada en la DEHú: por defecto sí), quién ve cada tipo y tipo de cada notificación
  await pool.query('ALTER TABLE oficial_cfg ADD COLUMN IF NOT EXISTS read_only TINYINT(1) NOT NULL DEFAULT 1');
  await pool.query('ALTER TABLE oficial_cfg ADD COLUMN IF NOT EXISTS access TEXT NULL');
  await pool.query("ALTER TABLE oficial_notices ADD COLUMN IF NOT EXISTS category VARCHAR(12) NOT NULL DEFAULT ''");
  // Acceso desde fuera de la red: dispositivos de confianza (también las solicitudes pendientes) y códigos para darlos de alta
  await pool.query(`CREATE TABLE IF NOT EXISTS trusted_devices (
    id INT AUTO_INCREMENT PRIMARY KEY,
    token_hash CHAR(64) NOT NULL,
    user_id INT NULL,
    name VARCHAR(80) NOT NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'pending',
    via VARCHAR(10) NOT NULL DEFAULT 'code',
    note VARCHAR(300) NULL,
    user_agent VARCHAR(300) NULL,
    last_ip VARCHAR(64) NULL,
    last_country CHAR(2) NULL,
    last_seen_at DATETIME NULL,
    expires_at DATETIME NULL,
    created_by INT NULL,
    decided_by INT NULL,
    decided_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_tdev_token (token_hash),
    KEY idx_tdev_user (user_id, status)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS access_codes (
    id INT AUTO_INCREMENT PRIMARY KEY,
    code_hash CHAR(64) NOT NULL,
    user_id INT NULL,
    note VARCHAR(200) NULL,
    max_uses INT NOT NULL DEFAULT 1,
    uses INT NOT NULL DEFAULT 0,
    expires_at DATETIME NOT NULL,
    last_used_at DATETIME NULL,
    revoked_at DATETIME NULL,
    created_by INT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_acode (code_hash)
  )`);
  // Chat interno: por rol, si puede usarlo, con quién (alcance) y a qué roles puede escribir
  await pool.query('ALTER TABLE roles ADD COLUMN IF NOT EXISTS chat_enabled TINYINT(1) NOT NULL DEFAULT 1');
  await pool.query("ALTER TABLE roles ADD COLUMN IF NOT EXISTS chat_scope VARCHAR(10) NOT NULL DEFAULT 'company'");
  await pool.query('ALTER TABLE roles ADD COLUMN IF NOT EXISTS chat_roles TEXT NULL');
  await pool.query(`CREATE TABLE IF NOT EXISTS chat_conversations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    kind VARCHAR(10) NOT NULL DEFAULT 'direct',
    title VARCHAR(200) NULL,
    direct_key VARCHAR(40) NULL,
    created_by INT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_message_at DATETIME NULL,
    UNIQUE KEY uq_chat_direct (direct_key)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS chat_members (
    conversation_id INT NOT NULL,
    user_id INT NOT NULL,
    last_read_id BIGINT NOT NULL DEFAULT 0,
    joined_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    left_at DATETIME NULL,
    PRIMARY KEY (conversation_id, user_id),
    KEY idx_chat_mem_user (user_id)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS chat_messages (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    conversation_id INT NOT NULL,
    user_id INT NULL,
    body TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at DATETIME NULL,
    KEY idx_chat_msg (conversation_id, id)
  )`);
  // Archivos adjuntos a mensajes del chat (fotos, PDF…): el contenido va al almacén de archivos, como los de los registros
  await pool.query(`CREATE TABLE IF NOT EXISTS chat_files (
    id INT AUTO_INCREMENT PRIMARY KEY,
    message_id BIGINT NOT NULL,
    conversation_id INT NOT NULL,
    name VARCHAR(255) NOT NULL,
    mime VARCHAR(120) NOT NULL,
    size INT NOT NULL,
    blob_hash CHAR(64) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY ix_chat_files_msg (message_id), KEY ix_chat_files_blob (blob_hash)
  )`);
  // altas hechas sin conexión: la clave que pone el navegador, para no duplicar el registro si se reenvía
  await pool.query(`CREATE TABLE IF NOT EXISTS client_ops (
    op_key VARCHAR(64) NOT NULL PRIMARY KEY,
    user_id INT NOT NULL,
    record_id INT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY ix_client_ops_at (created_at)
  )`);
  // claves de API para integraciones (se guarda la huella, nunca la clave)
  await pool.query(`CREATE TABLE IF NOT EXISTS api_keys (
    id INT AUTO_INCREMENT PRIMARY KEY,
    key_id CHAR(8) NOT NULL,
    name VARCHAR(100) NOT NULL,
    user_id INT NOT NULL,
    hash CHAR(64) NOT NULL,
    allow_ips VARCHAR(1000) NULL,
    expires_at DATETIME NULL,
    created_by INT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at DATETIME NULL,
    last_ip VARCHAR(64) NULL,
    uses BIGINT NOT NULL DEFAULT 0,
    revoked_at DATETIME NULL,
    UNIQUE KEY uq_api_key (key_id)
  )`);
  // hasta qué mensaje se ha avisado ya por correo a cada miembro (para no repetir)
  await pool.query('ALTER TABLE chat_members ADD COLUMN IF NOT EXISTS emailed_id BIGINT NOT NULL DEFAULT 0');
  // Almacén de copias: qué archivos (escaneos, PDF, fotos) ya están copiados en él
  await pool.query(`CREATE TABLE IF NOT EXISTS blob_copies (
    hash CHAR(64) NOT NULL, store_id INT NOT NULL, copied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (hash, store_id)
  )`);
  // Búsqueda rápida: texto buscable de cada registro (se rellena al guardar y en segundo plano)
  await pool.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS search_text MEDIUMTEXT NULL');
  // Doble factor (opcional, cada usuario lo activa en su perfil)
  for (const sql of [
    'ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT NULL',
    'ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending TEXT NULL',
    'ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step BIGINT NULL',
    'ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_recovery TEXT NULL',
    // el administrador puede exigírselo a un usuario concreto desde su ficha
    'ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_required TINYINT(1) NOT NULL DEFAULT 0',
  ]) await pool.query(sql);
  // Rol «administrador de centro»: ve y desbloquea a los usuarios de sus centros
  await pool.query('ALTER TABLE roles ADD COLUMN IF NOT EXISTS is_center_admin TINYINT(1) NOT NULL DEFAULT 0');
  // Modo accesible (lector de pantalla) solo para los usuarios marcados
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS is_accessible TINYINT(1) NOT NULL DEFAULT 0 AFTER is_superadmin');
  // Permiso propio «Enviar por correo»: al crearlo se concede a todos los roles que pueden ver la app
  await pool.query('ALTER TABLE role_permissions ADD COLUMN IF NOT EXISTS can_email TINYINT(1) NOT NULL DEFAULT 0 AFTER can_export');
  const emDone = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_email_perm_v1'");
  if (!emDone.length) {
    await pool.query('UPDATE role_permissions SET can_email = can_view');
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_email_perm_v1', '1')");
  }
  // Permiso «Leer documentos con la cámara»: al crearlo se concede a los roles que pueden crear o editar en la app
  await pool.query('ALTER TABLE role_permissions ADD COLUMN IF NOT EXISTS can_scan TINYINT(1) NOT NULL DEFAULT 0 AFTER can_view_history');
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_scan_perm_v1'")).length) {
    await pool.query('UPDATE role_permissions SET can_scan = 1 WHERE can_create = 1 OR can_edit = 1');
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_scan_perm_v1', '1')");
  }
  // Estado (abierto/cerrado), responsable y avisos de vencimiento por app (una sola vez con valores por defecto)
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS status_field VARCHAR(50) NULL');
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS closed_values TEXT NULL');
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS owner_field VARCHAR(50) NULL');
  // cómo se llaman los dos estados en cada app (p. ej. Vehículos: «Activos» / «De baja»; vacío = «Abiertos» / «Cerrados»)
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS open_label VARCHAR(40) NULL');
  // subapartado con permisos propios por rol (p. ej. Curso clínico dentro de Fichas) y registro de cada consulta (datos sensibles)
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS own_perms TINYINT(1) NOT NULL DEFAULT 0');
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS audit_reads TINYINT(1) NOT NULL DEFAULT 0');
  // subapartado con un solo registro abierto a la vez por registro padre (p. ej. una estancia en curso por persona)
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS single_open TINYINT(1) NOT NULL DEFAULT 0');
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS episodes TEXT NULL'); // historial automático del registro padre: {start, end}
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS home_widgets LONGTEXT NULL'); // paneles de inicio por defecto de quien usa la app
  await pool.query('ALTER TABLE user_assignments ADD COLUMN IF NOT EXISTS house_id INT NULL'); // permiso solo en una casa (dentro de su centro)
  // sin «Pasar a otra empresa» (p. ej. Fichas: todo es de una misma entidad)
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS no_company_move TINYINT(1) NOT NULL DEFAULT 0');
  // común a todas las empresas (p. ej. Proveedores): una sola ficha por proveedor para todas (server/shared.js)
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS shared_all TINYINT(1) NOT NULL DEFAULT 0');
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS closed_label VARCHAR(40) NULL');
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_vehiculos_estado_v1'")).length) {
    const [va] = await pool.query("SELECT id, status_field FROM apps WHERE `key` = 'vehiculos'");
    if (va) {
      await pool.query("UPDATE apps SET open_label = COALESCE(NULLIF(open_label, ''), 'Activos'), closed_label = COALESCE(NULLIF(closed_label, ''), 'De baja') WHERE id = ?", [va.id]);
      // si el campo Estado aún tiene «Abierto / Cerrado», pasa a «Activo / Baja» (también en las fichas ya guardadas)
      const sk = va.status_field || 'estado';
      const [sf] = await pool.query("SELECT id, options FROM fields WHERE app_id = ? AND `key` = ? AND type = 'select'", [va.id, sk]);
      let o = {}; try { o = JSON.parse((sf && sf.options) || '{}') || {}; } catch { o = {}; }
      const ch = Array.isArray(o.choices) ? o.choices : [];
      const map = { Abierto: 'Activo', Cerrado: 'Baja' };
      if (sf && ch.some((c) => map[c])) {
        const choices = [...new Set(ch.map((c) => map[c] || c))];
        if (!choices.includes('Activo')) choices.unshift('Activo');
        if (!choices.includes('Baja')) choices.push('Baja');
        const colors = { ...(o.colors || {}) }; for (const [a, b] of Object.entries(map)) { if (colors[a] && !colors[b]) colors[b] = colors[a]; delete colors[a]; }
        colors.Activo = '#10b981'; colors.Baja = '#94a3b8';
        await pool.query('UPDATE fields SET options = ? WHERE id = ?', [JSON.stringify({ ...o, choices, colors }), sf.id]);
        for (const [a, b] of Object.entries(map)) {
          await pool.query(`UPDATE records SET data = JSON_SET(data, '$.${sk}', ?) WHERE app_id = ? AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.${sk}')) = ?`, [b, va.id, a]);
        }
        await pool.query("UPDATE apps SET status_field = ?, closed_values = '[\"Baja\"]' WHERE id = ?", [sk, va.id]);
      }
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_vehiculos_estado_v1', '1')");
  }
  const stDone = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_status_v1'");
  if (!stDone.length) {
    await pool.query(`UPDATE apps SET status_field = 'estado', closed_values = '["Hecho","Cancelado"]', owner_field = 'asignado_a' WHERE \`key\` = 'recados'`);
    const due = [['recados', 'fecha_limite'], ['vehiculos', 'itv_proxima'], ['vehiculos', 'seguro_vencimiento'], ['credenciales', 'caducidad'], ['fibras', 'permanencia_hasta']];
    for (const [app, fk] of due) {
      await pool.query(`UPDATE fields f JOIN apps a ON a.id = f.app_id SET f.options = JSON_SET(COALESCE(NULLIF(f.options, ''), '{}'), '$.due_alert', true)
        WHERE a.\`key\` = ? AND f.\`key\` = ? AND f.type = 'date'`, [app, fk]);
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_status_v1', '1')");
  }
  // Asistente por voz (usuarios invidentes): campos que pregunta, en orden
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS voice_fields TEXT NULL');
  // datos que se ven en cada trabajo del calendario (vacío = las columnas del listado)
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS calendar_fields TEXT NULL');
  // Recogida de recados: dirección, teléfono y email; el solicitante pasa a texto libre (persona de fuera),
  // conservando como nombre los usuarios que ya estuvieran puestos. Una sola vez.
  const rcDone = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_recados_contact_v1'");
  if (!rcDone.length) {
    const [rec] = await pool.query("SELECT id FROM apps WHERE `key` = 'recados'");
    if (rec) {
      const add = [['direccion', 'Dirección', 'text', 'lg'], ['telefono', 'Teléfono', 'phone', 'sm'], ['email', 'Email', 'email', 'md']];
      for (const [k, l, t, w] of add) {
        await pool.query('INSERT IGNORE INTO fields (app_id, `key`, label, type, width, sort, show_in_list) VALUES (?,?,?,?,?,2,?)', [rec.id, k, l, t, w, k === 'email' ? 0 : 1]);
      }
      const [sol] = await pool.query("SELECT id, type FROM fields WHERE app_id = ? AND `key` = 'solicitante'", [rec.id]);
      if (sol && sol.type === 'user') {
        await pool.query(`UPDATE records r JOIN users u ON u.id = CAST(JSON_VALUE(r.data, '$.solicitante') AS UNSIGNED)
          SET r.data = JSON_SET(r.data, '$.solicitante', u.name)
          WHERE r.app_id = ? AND JSON_VALUE(r.data, '$.solicitante') REGEXP '^[0-9]+$'`, [rec.id]);
        await pool.query("UPDATE fields SET type = 'text', width = 'md' WHERE id = ?", [sol.id]);
      }
      await pool.query(`UPDATE apps SET voice_fields = ? WHERE id = ? AND voice_fields IS NULL`,
        [JSON.stringify(['direccion', 'solicitante', 'telefono', 'email', 'descripcion', 'fecha_limite']), rec.id]);
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_recados_contact_v1', '1')");
  }
  // Recados: campo «Grupo de trabajo» para asignar el trabajo a un grupo de la sede. Una sola vez.
  const rgDone = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_recados_group_v1'");
  if (!rgDone.length) {
    const [rec] = await pool.query("SELECT id FROM apps WHERE `key` = 'recados'");
    if (rec) await pool.query("INSERT IGNORE INTO fields (app_id, `key`, label, type, width, sort, show_in_list) VALUES (?, 'grupo', 'Grupo de trabajo', 'group', 'md', 3, 1)", [rec.id]);
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_recados_group_v1', '1')");
  }
  // Recados: «Fecha realizado» es la cita con el cliente → fecha y hora. Una sola vez.
  const ctDone = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_recados_cita_v1'");
  if (!ctDone.length) {
    const [f] = await pool.query(`SELECT f.id, f.app_id, f.label FROM fields f JOIN apps a ON a.id = f.app_id
      WHERE a.\`key\` = 'recados' AND f.\`key\` = 'fecha_realizado' AND f.type = 'date'`);
    if (f) {
      await pool.query(`UPDATE fields SET type = 'datetime'${f.label === 'Fecha realizado' ? ", label = 'Cita con el cliente'" : ''} WHERE id = ? AND user_edited = 0`, [f.id]);
      await pool.query(`UPDATE records SET data = JSON_SET(data, '$.fecha_realizado', CONCAT(JSON_VALUE(data, '$.fecha_realizado'), 'T00:00'))
        WHERE app_id = ? AND JSON_VALUE(data, '$.fecha_realizado') REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`, [f.app_id]);
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_recados_cita_v1', '1')");
  }
  // Formulario de Recados organizado en secciones (si aún no tenía). Una sola vez.
  const rlDone = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_recados_layout_v1'");
  if (!rlDone.length) {
    const [rec] = await pool.query("SELECT id, form_layout FROM apps WHERE `key` = 'recados'");
    if (rec) {
      const fields = await pool.query('SELECT id, `key`, label, type FROM fields WHERE app_id = ? AND active = 1 ORDER BY sort, id', [rec.id]);
      const plan = recadosLayout(fields, rec.form_layout);
      if (plan) {
        await pool.query('UPDATE apps SET form_layout = ? WHERE id = ? AND layout_edited = 0', [JSON.stringify(plan.layout), rec.id]);
        for (const [k, w, h] of plan.widths) await pool.query('UPDATE fields SET width = ?, height = ? WHERE app_id = ? AND `key` = ? AND user_edited = 0', [w, h, rec.id, k]);
      }
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_recados_layout_v1', '1')");
  }
  // Vehículos: flota por centro de coste con traspasos, subapartados Revisiones y Siniestros y los datos del
  // antiguo programa (Delphi). Se completa la app existente sin borrar nada. Una sola vez.
  // catálogo inicial de marcas y modelos (lista maestra). Una sola vez.
  const mkDone = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_catalog_marcas_v2'");
  if (!mkDone.length) {
    const { MARCAS } = require('./templates/marcas');
    for (const [marca, modelos] of Object.entries(MARCAS)) {
      await pool.query('INSERT IGNORE INTO catalog (list_key, value, parent) VALUES (?,?,?)', ['vehiculo_marca', marca, '']);
      for (const m of modelos) await pool.query('INSERT IGNORE INTO catalog (list_key, value, parent) VALUES (?,?,?)', ['vehiculo_modelo', m, marca]);
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_catalog_marcas_v2', '1')");
  }
  // aceites de motor (lista maestra): marcas y aceites habituales. Una sola vez (luego, «Actualizar» añade los nuevos).
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_catalog_aceites_v1'")).length) {
    await require('./catalog-update').seedOils((sql, ...p) => pool.query(sql, p));
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_catalog_aceites_v1', '1')");
  }
  const vhDone = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_vehiculos_v4'");
  if (!vhDone.length) {
    if ((await pool.query("SELECT 1 FROM apps WHERE `key` = 'vehiculos'")).length) {
      const { importStructure } = require('./structure');
      const { VEHICULOS } = require('./templates/vehiculos');
      await importStructure(VEHICULOS);
      // solo se exige centro de coste si ya hay alguno marcado como tal (si no, se activa luego en Propiedades)
      const [k] = await pool.query("SELECT COUNT(*) n FROM centers WHERE kind IN ('coste', 'ambos') AND deleted_at IS NULL");
      if (!Number(k.n)) await pool.query("UPDATE apps SET center_kind = '' WHERE `key` = 'vehiculos'");
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_vehiculos_v4', '1')");
  }
  // Vehículos: el bastidor se comprueba (tipo «vin») y no se puede repetir, como la matrícula. Una sola vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_vehiculos_vin_v1'")).length) {
    await pool.query("UPDATE fields f JOIN apps a ON a.id = f.app_id AND a.`key` = 'vehiculos' SET f.type = 'vin', f.unique_value = 1 WHERE f.`key` = 'bastidor' AND f.type IN ('text', 'vin') AND f.user_edited = 0");
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_vehiculos_vin_v1', '1')");
  }
  // Vehículos: la matrícula y el bastidor no se repiten en ninguna empresa (un vehículo no puede estar en dos). Una sola vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_vehiculos_unique_all_v1'")).length) {
    await pool.query(`UPDATE fields f JOIN apps a ON a.id = f.app_id AND a.\`key\` = 'vehiculos'
      SET f.unique_value = 1, f.options = JSON_SET(IF(JSON_VALID(f.options), f.options, '{}'), '$.unique_all', true) WHERE f.\`key\` IN ('matricula', 'bastidor')`);
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_vehiculos_unique_all_v1', '1')");
  }
  // Separador de miles: los kilómetros pasan a «Número con separador de miles» y los importes en € a «Importe en euros».
  // Se guardan igual (número), solo cambia cómo se ven y escriben (12.500 km, 1.234,56 €). Una sola vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_miles_importe_v1'")).length) {
    await pool.query("UPDATE fields SET type = 'miles' WHERE type = 'number' AND user_edited = 0 AND (`key` REGEXP '^km(_|$)' OR label REGEXP '(^|[^a-z])(km|kil[oó]metros?)([^a-z]|$)')");
    await pool.query("UPDATE fields SET type = 'importe' WHERE type = 'decimal' AND user_edited = 0 AND label LIKE '%€%'");
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_miles_importe_v1', '1')");
  }
  // Avisos por fecha (ITV, seguro…): campo fecha y días de antelación; registro de los ya enviados
  await pool.query('ALTER TABLE notify_rules ADD COLUMN IF NOT EXISTS date_field VARCHAR(50) NULL');
  await pool.query('ALTER TABLE notify_rules ADD COLUMN IF NOT EXISTS days_before INT NOT NULL DEFAULT 30');
  // en subapartados: solo cuenta el registro con la fecha más reciente de cada registro padre (las anteriores quedan sustituidas)
  await pool.query('ALTER TABLE notify_rules ADD COLUMN IF NOT EXISTS latest_only TINYINT(1) NOT NULL DEFAULT 0');
  await pool.query(`CREATE TABLE IF NOT EXISTS notify_sent (
    rule_id INT NOT NULL, record_id INT NOT NULL, due VARCHAR(10) NOT NULL, stage VARCHAR(5) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (rule_id, record_id, due, stage)
  )`);
  // avisos de vencimiento: de qué regla y fecha son (para poder finalizarlos desde la campana)
  await pool.query('ALTER TABLE notifications ADD COLUMN IF NOT EXISTS rule_id INT NULL');
  await pool.query('ALTER TABLE notifications ADD COLUMN IF NOT EXISTS due VARCHAR(10) NULL');
  // PDF fijos de cada aplicación (p. ej. condiciones del servicio) para adjuntarlos a los correos
  await pool.query(`CREATE TABLE IF NOT EXISTS app_files (
    id INT AUTO_INCREMENT PRIMARY KEY, app_id INT NOT NULL, name VARCHAR(200) NOT NULL, mime VARCHAR(100) NOT NULL, size INT NOT NULL,
    data LONGBLOB NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, deleted_at DATETIME NULL, KEY ix_app_files_app (app_id)
  )`);
  // Almacenes de archivos (fuera de la base de datos): disco local, carpeta de red (SMB/NFS), SFTP, FTP o S3.
  // Los archivos se guardan una sola vez por contenido (huella SHA-256): blobs dice en qué almacén está cada uno.
  await pool.query(`CREATE TABLE IF NOT EXISTS stores (
    id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL, type VARCHAR(10) NOT NULL, config TEXT NOT NULL,
    active TINYINT NOT NULL DEFAULT 0, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, deleted_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS blobs (
    hash CHAR(64) NOT NULL PRIMARY KEY, size BIGINT NOT NULL, store_id INT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, orphan_since DATETIME NULL,
    KEY ix_blobs_store (store_id), KEY ix_blobs_orphan (orphan_since)
  ) ENGINE=InnoDB`);
  for (const sql of [
    'ALTER TABLE record_files MODIFY data LONGTEXT NULL',
    'ALTER TABLE record_files ADD COLUMN IF NOT EXISTS blob_hash CHAR(64) NULL',
    'ALTER TABLE record_files ADD INDEX IF NOT EXISTS ix_files_blob (blob_hash)',
    'ALTER TABLE app_files MODIFY data LONGBLOB NULL',
    'ALTER TABLE app_files ADD COLUMN IF NOT EXISTS blob_hash CHAR(64) NULL',
    'ALTER TABLE app_files ADD INDEX IF NOT EXISTS ix_app_files_blob (blob_hash)',
  ]) await pool.query(sql);
  if (!(await pool.query('SELECT id FROM stores WHERE deleted_at IS NULL LIMIT 1')).length) {
    // de serie: una carpeta del propio servidor (en producción /var/lib/erp/archivos)
    await pool.query("INSERT INTO stores (name, type, config, active) VALUES ('Disco de este servidor', 'local', ?, 1)", [JSON.stringify({ path: path.join(DATA_DIR, 'archivos') })]);
  }
  // vencimientos marcados como hechos (y avisos anteriores a guardar la regla y la fecha: se completan con lo enviado) (dejan de salir y de avisar; si la fecha cambia, vuelve a contar la nueva)
  await pool.query(`CREATE TABLE IF NOT EXISTS due_done (
    rule_id INT NOT NULL, record_id INT NOT NULL, due VARCHAR(10) NOT NULL,
    done_by INT NULL, done_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, note VARCHAR(300) NULL,
    PRIMARY KEY (rule_id, record_id, due)
  )`);
  await pool.query(`UPDATE notifications n JOIN notify_sent s ON s.record_id = n.record_id
      JOIN notify_rules r ON r.id = s.rule_id AND n.title LIKE CONCAT(r.name, ': %')
    SET n.rule_id = s.rule_id, n.due = s.due WHERE n.kind = 'date' AND n.rule_id IS NULL`);
  // Revisiones: tipo, taller, importe y próxima revisión (fecha), vista historial y su aviso. Una sola vez.
  const rv6 = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_revisiones_v6'");
  if (!rv6.length) {
    if ((await pool.query("SELECT 1 FROM apps WHERE `key` = 'vehiculos_revisiones'")).length) {
      const { importStructure } = require('./structure');
      const { VEHICULOS } = require('./templates/vehiculos');
      const pick = (k) => VEHICULOS.app.children.find((c) => c.key === k);
      // el diseño nuevo de Revisiones se aplica (los campos propios añadidos se conservan al final)
      await importStructure({ format: VEHICULOS.format, version: 1, app: { key: 'vehiculos', name: 'Vehículos', children: [pick('vehiculos_revisiones')] } }, { forceLayout: false });
      const [rv] = await pool.query("SELECT id, form_layout FROM apps WHERE `key` = 'vehiculos_revisiones'");
      await pool.query('UPDATE apps SET form_layout = ?, timeline = 1 WHERE id = ? AND layout_edited = 0', [JSON.stringify(pick('vehiculos_revisiones').form_layout), rv.id]);
      await pool.query("UPDATE apps SET timeline = 1 WHERE `key` = 'vehiculos_siniestros'");
      // etiquetas más claras en los campos que ya existían
      await pool.query("UPDATE fields SET label = 'Taller / realizado por' WHERE app_id = ? AND `key` = 'realizado_por' AND label = 'Realizado por' AND user_edited = 0", [rv.id]);
      await pool.query("UPDATE fields SET label = 'Qué se hizo' WHERE app_id = ? AND `key` = 'descripcion' AND label = 'Trabajo realizado' AND user_edited = 0", [rv.id]);
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_revisiones_v6', '1')");
  }
  // Botones de correo con el saludo que traía el constructor («… del trabajo Nº {numero}.»): el Nº ya va en el asunto. Una vez.
  const ml1 = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_mail_intro_v1'");
  if (!ml1.length) {
    const OLD = 'Buenos días:\n\nLe enviamos los datos del trabajo Nº {numero}.';
    for (const a of await pool.query("SELECT id, form_layout FROM apps WHERE form_layout LIKE '%Le enviamos los datos del trabajo%'")) {
      let lay; try { lay = JSON.parse(a.form_layout); } catch { continue; }
      let changed = false;
      for (const it of lay.items || []) if (it && it.button && it.button.action === 'email' && it.button.body === OLD) { it.button.body = 'Buenos días:\n\nLe enviamos los datos de su solicitud.'; changed = true; }
      if (changed) await pool.query('UPDATE apps SET form_layout = ? WHERE id = ?', [JSON.stringify(lay), a.id]);
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_mail_intro_v1', '1')");
  }
  // Clientes: se guardan solos desde los partes (Recados) y se autocompletan. Una sola vez.
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS client_sync TEXT NULL');
  const cl1 = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_clientes_v1'");
  if (!cl1.length) {
    await require('./clientes').ensureClientes();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_clientes_v1', '1')");
  }
  // v2: el solicitante es el cliente; el enlace a su ficha queda oculto (no es un campo más del formulario). Una vez.
  const cl2 = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_clientes_v2'");
  if (!cl2.length) {
    for (const a of await pool.query('SELECT id, client_sync, form_layout FROM apps WHERE client_sync IS NOT NULL')) {
      let cfg; try { cfg = JSON.parse(a.client_sync); } catch { continue; }
      if (cfg.link) {
        const [f] = await pool.query('SELECT id, options FROM fields WHERE app_id = ? AND `key` = ?', [a.id, cfg.link]);
        if (f) {
          let o = {}; try { o = JSON.parse(f.options || '{}'); } catch { o = {}; }
          o.hidden = true;
          await pool.query("UPDATE fields SET options = ?, label = 'Ficha del cliente', help = NULL, show_in_list = 0 WHERE id = ?", [JSON.stringify(o), f.id]);
        }
        let lay = null; try { lay = JSON.parse(a.form_layout || 'null'); } catch { lay = null; }
        if (lay && Array.isArray(lay.items)) { lay.items = lay.items.filter((x) => x !== cfg.link); await pool.query('UPDATE apps SET form_layout = ? WHERE id = ?', [JSON.stringify(lay), a.id]); }
      }
      if (cfg.map && cfg.map.nombre) await pool.query("UPDATE fields SET label = 'Cliente' WHERE app_id = ? AND `key` = ? AND label = 'Solicitante' AND user_edited = 0", [a.id, cfg.map.nombre]);
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_clientes_v2', '1')");
  }
  // v3: sin relaciones (se quita el enlace parte → cliente) y el DNI del cliente no se puede repetir. Una vez.
  // subapartados de registros que ya estaban en la papelera: van con ellos (antes se quedaban «vivos» y seguían avisando)
  await pool.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS deleted_with INT NULL');
  const casc = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_trash_cascade_v1'");
  if (!casc.length) {
    await pool.query('UPDATE records c JOIN records p ON p.id = c.parent_id SET c.deleted_at = p.deleted_at, c.deleted_by = p.deleted_by, c.deleted_with = p.id WHERE p.deleted_at IS NOT NULL AND c.deleted_at IS NULL');
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_trash_cascade_v1', '1')");
  }
  const cl3 = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_clientes_v3'");
  if (!cl3.length) {
    for (const a of await pool.query('SELECT id, client_sync FROM apps WHERE client_sync IS NOT NULL')) {
      let cfg; try { cfg = JSON.parse(a.client_sync); } catch { continue; }
      if (cfg.link) await pool.query('UPDATE fields SET active = 0 WHERE app_id = ? AND `key` = ?', [a.id, cfg.link]);
      cfg.link = null;
      await pool.query('UPDATE apps SET client_sync = ? WHERE id = ?', [JSON.stringify(cfg), a.id]);
    }
    await pool.query("UPDATE fields f JOIN apps a ON a.id = f.app_id AND a.`key` = 'clientes' SET f.unique_value = 1 WHERE f.`key` = 'dni' AND f.user_edited = 0");
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_clientes_v3', '1')");
  }
  // Inicio configurable de cada usuario (paneles con totales, vencimientos…)
  await pool.query(`CREATE TABLE IF NOT EXISTS user_home (
    user_id INT NOT NULL, company_id INT NOT NULL, config MEDIUMTEXT NOT NULL,
    PRIMARY KEY (user_id, company_id)
  )`);
  const vh5 = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_vehiculos_v5'");
  if (!vh5.length) {
    // vehículos ya instalados: avisos de ITV, seguro, tarjeta y documentos que vencen; vista calendario
    if ((await pool.query("SELECT 1 FROM apps WHERE `key` = 'vehiculos'")).length) {
      const { importStructure } = require('./structure');
      const { VEHICULOS } = require('./templates/vehiculos');
      await importStructure({ format: VEHICULOS.format, version: 1, app: { key: 'vehiculos', name: 'Vehículos', calendar: 1, rules: VEHICULOS.app.rules,
        children: VEHICULOS.app.children.map((c) => ({ key: c.key, name: c.name, rules: c.rules || [] })) } });
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_vehiculos_v5', '1')");
  }
  // Informe «Parte diario por grupo» en Recados (si aún no tiene informes). Una sola vez.
  const repDone = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_recados_report_v1'");
  if (!repDone.length) {
    const [rec] = await pool.query("SELECT id FROM apps WHERE `key` = 'recados'");
    if (rec && !(await pool.query('SELECT 1 FROM app_reports WHERE app_id = ?', [rec.id])).length) {
      const { recadosDailyReport } = require('./reports');
      const r = recadosDailyReport(await pool.query('SELECT `key`, type FROM fields WHERE app_id = ? AND active = 1', [rec.id]));
      await pool.query('INSERT INTO app_reports (app_id, name, config) VALUES (?,?,?)', [rec.id, r.name, JSON.stringify(r.config)]);
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_recados_report_v1', '1')");
  }
  // Programa de fichas (Asociación Reto): pre-ingresos, fichas con estancias y datos sensibles aparte, PDF y roles. Una sola vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_fichas_v1'")).length) {
    await require('./templates/fichas_install').installFichas();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_fichas_v1', '1')");
  }
  // Fichas v2: casas por centro, municipios y vademécum, teléfonos, domicilio desglosado, tratamientos, traspasos. Una sola vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_fichas_v2'")).length) {
    await require('./templates/fichas_install').installFichas({ update: true });
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_fichas_v2', '1')");
  }
  // Fichas v3: informes por nacionalidad, edad, sexo, casa, comunidad y consumos; arregla la columna Nº del primero
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_fichas_v3'")).length) {
    await pool.query(`UPDATE app_reports SET config = REPLACE(config, '"_number"', '"_num"') WHERE config LIKE '%"_number"%'`);
    await require('./templates/fichas_install').installFichas({ update: true });
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_fichas_v3', '1')");
  }
  // Fichas v4: el pre-ingreso enseña los ingresos anteriores de la persona y recupera sus datos al vincular la ficha
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_fichas_v4'")).length) {
    await require('./templates/fichas_install').installFichas({ update: true });
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_fichas_v4', '1')");
  }
  // Casas: pasan de la lista maestra a su propio apartado (como los grupos de trabajo). La comunidad autónoma, que
  // estaba en el centro, pasa a cada casa de ese centro.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_houses_v1'")).length) {
    await pool.query(`INSERT INTO houses (center_id, name, region, active)
      SELECT c.id, k.value, c.region, k.active FROM catalog k JOIN centers c ON k.parent REGEXP '^[0-9]+$' AND c.id = CAST(k.parent AS UNSIGNED)
      WHERE k.list_key = 'casa' AND NOT EXISTS (SELECT 1 FROM houses h WHERE h.center_id = c.id AND h.name = k.value)`);
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_houses_v1', '1')");
  }
  // Fichas v5: las estancias son las líneas de cada ingreso y se ven dentro de la ficha; la casa, las fechas y el estado de la
  // ficha se rellenan solos desde ellas; motivo, vía de acceso y derivación pasan de la ficha a cada estancia.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_fichas_v5'")).length) {
    await require('./templates/fichas_install').installFichas({ update: true });
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_fichas_v5', '1')");
  }
  // Fichas v6: sin estancias. La ficha lleva el centro y, dentro del centro, la casa; también el ingreso, normas, pertenencias
  // y baja. Lo de la estancia actual pasa a la ficha y el subapartado Estancias se desactiva (sus datos se conservan).
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_fichas_v6'")).length) {
    await require('./templates/fichas_install').installFichas({ update: true });
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_fichas_v6', '1')");
  }
  // comunidad de las casas con el nombre oficial («Comunidad Valenciana» → «Comunitat Valenciana»…): así no se parten los recuentos
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_house_region'")).length) {
    const { normRegion } = require('./regions');
    for (const h of await pool.query('SELECT id, region FROM houses WHERE region IS NOT NULL')) {
      let v; try { v = normRegion(h.region); } catch { continue; } // desconocida: se deja como está
      if (v !== h.region) await pool.query('UPDATE houses SET region = ? WHERE id = ?', [v, h.id]);
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_house_region', '1')");
  }
  // textos sin «estancias» (descripciones de roles y del subapartado Incidencias)
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_fichas_v7'")).length) {
    if ((await pool.query("SELECT 1 FROM apps WHERE `key` = 'fichas'")).length) await require('./templates/fichas_install').installFichas({ update: true });
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_fichas_v7', '1')");
  }
  // Estancias de vuelta: historial automático de cada ficha (se abre al ingresar y se cierra al poner la baja en la ficha)
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_fichas_v8'")).length) {
    if ((await pool.query("SELECT 1 FROM apps WHERE `key` = 'fichas'")).length) await require('./templates/fichas_install').installFichas({ update: true });
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_fichas_v8', '1')");
  }
  // Expediente: el ingreso y la baja son de cada estancia (la ficha guarda a la persona); lo apuntado en la ficha pasa a su estancia
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_fichas_v9'")).length) {
    if ((await pool.query("SELECT 1 FROM apps WHERE `key` = 'fichas'")).length) await require('./templates/fichas_install').installFichas({ update: true });
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_fichas_v9', '1')");
  }
  // «Estancias» pasa a llamarse «Ingresos y bajas» (es el historial del expediente) y vuelve a activarse si se desactivó
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_fichas_v10'")).length) {
    await pool.query("UPDATE apps SET name = 'Ingresos y bajas' WHERE `key` = 'fichas_estancias' AND name = 'Estancias'");
    await pool.query("UPDATE apps SET active = 1 WHERE `key` = 'fichas_estancias' AND episodes IS NOT NULL AND episodes <> ''");
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_fichas_v10', '1')");
  }
  // Tratamientos: «Finalizado» solo cuando llega la fecha «Hasta» (antes bastaba con apuntarla)
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_fichas_v11'")).length) {
    if ((await pool.query("SELECT 1 FROM apps WHERE `key` = 'fichas'")).length) await require('./templates/fichas_install').installFichas({ update: true });
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_fichas_v11', '1')");
  }
  // Lectura de documentos: qué campo recibe cada dato (facturas, fichas técnicas…). Gastos queda lista para leer
  // facturas, con la app Proveedores (como Recados con Clientes). Una vez.
  await pool.query('ALTER TABLE apps ADD COLUMN IF NOT EXISTS doc_reader TEXT NULL');
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_proveedores_v1'")).length) {
    await require('./proveedores').ensureGastos();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_proveedores_v1', '1')");
  }
  // Proveedores siempre (aunque la app de gastos se llame de otra forma) y enlazada con Gastos. Una vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_proveedores_v2'")).length) {
    await require('./proveedores').ensureGastos();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_proveedores_v2', '1')");
  }
  // Proveedores comunes a todas las empresas: una ficha por proveedor (los repetidos se juntan por su CIF). Una vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_proveedores_comunes_v1'")).length) {
    const prov = (await pool.query("SELECT * FROM apps WHERE `key` = 'proveedores'"))[0];
    if (prov && !Number(prov.shared_all)) {
      const r = await require('./shared').makeShared({ user: { id: null, name: 'Sistema (proveedores comunes)' }, ip: '' }, prov);
      if (r.merged || r.renumbered) console.log(`Proveedores comunes: ${r.merged} repetidos juntados por CIF, ${r.renumbered} con número nuevo, ${r.review} grupos por revisar`);
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_proveedores_comunes_v1', '1')");
  }
  // Vehículos: leer el permiso de circulación y la ficha técnica (y sus campos técnicos). Una vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_vehiculo_ocr_v1'")).length) {
    await require('./vehiculo').ensureVehiculos();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_vehiculo_ocr_v1', '1')");
  }
  // Fichas: un campo de archivos para guardar la copia en PDF de los documentos leídos con la cámara. Una vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_fichas_copias_v1'")).length) {
    await require('./dnifrente').ensureFichasCopias();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_fichas_copias_v1', '1')");
  }
  // Vehículos › Documentos: leer multas (campos de la multa, visibles con el tipo «Multa», y la lectura). Una vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_multas_v1'")).length) {
    await require('./multa').ensureMultas();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_multas_v1', '1')");
  }
  // Recados: certificado de donación (bienes donados, valoración, plantilla PDF y botón para enviarlo al guardar). Una vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_donaciones_v1'")).length) {
    await require('./donaciones').ensureDonaciones();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_donaciones_v1', '1')");
  }
  // Certificado de donación: hueco para la imagen del sello y la firma (elemento «stamp» de las plantillas). Una vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_donaciones_v2'")).length) {
    await require('./donaciones').addStampSlot();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_donaciones_v2', '1')");
  }
  // TPV: tablas de tickets, caja y numeración (siempre); apps Artículos y TPV con sus roles (una vez)
  await require('./tpv').ensureTables(pool);
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_tpv_v1'")).length) {
    await require('./tpv').install();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_tpv_v1', '1')");
  }
  // TPV: campos «Origen» y «Valor de la donación» en Artículos (donado / comprado). Una vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_tpv_v2'")).length) {
    await require('./tpv').addDonationFields();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_tpv_v2', '1')");
  }
  // TPV: campo «Precio de compra (sin IVA)» en Artículos (coste y margen), detrás del precio de venta. Una vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_tpv_v3'")).length) {
    await require('./tpv').addCostField();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_tpv_v3', '1')");
  }
  // Avisos ya enviados a quien no puede ver ese registro (p. ej. ITV de un vehículo a quien no tiene la app Vehículos,
  // por estar puesto su rol en el aviso): se quitan de su campana. Desde ahora ya no se envían (canSeeRecord). Una vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_notif_perm_v1'")).length) {
    await purgeNotificationsWithoutAccess();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_notif_perm_v1', '1')");
  }
  // Vehículos: código QR para la pegatina del vehículo (en lugar de la tarjeta de «próxima revisión»). Al escanearlo se
  // ve la próxima revisión y se pueden comunicar los km, que confirma quien puede editar el vehículo. Una vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_veh_qr_v1'")).length) {
    await require('./vehiculo').ensureVehicleQr();
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_veh_qr_v1', '1')");
  }
  // DNI y matrículas: el texto buscable incluye también la forma compacta (sin guiones ni puntos). Se rehace una vez.
  if (!(await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_search_docid'")).length) {
    await pool.query("UPDATE records SET search_text = NULL WHERE app_id IN (SELECT app_id FROM fields WHERE type IN ('docid', 'plate'))");
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_search_docid', '1')");
  }
  // El asistente de Recados pasa a preguntar todos los campos (menos firmas, imágenes y contraseñas). Una sola vez.
  const vaDone = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_voice_all_v1'");
  if (!vaDone.length) {
    await pool.query(`UPDATE apps SET voice_fields = '["*"]' WHERE \`key\` = 'recados' AND voice_fields = ?`,
      [JSON.stringify(['direccion', 'solicitante', 'telefono', 'email', 'descripcion', 'fecha_limite'])]);
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_voice_all_v1', '1')");
  }
  // «IP fija» de Fibras pasa al nuevo tipo «Dirección IP» (una sola vez)
  const ipDone = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_ip_type_v1'");
  if (!ipDone.length) {
    await pool.query("UPDATE fields f JOIN apps a ON a.id = f.app_id SET f.type = 'ip' WHERE a.`key` = 'fibras' AND f.`key` = 'ip_fija' AND f.type = 'text' AND f.user_edited = 0");
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_ip_type_v1', '1')");
  }
  // Campos dinámicos de centros: la cuenta corriente pasa a ser un campo dinámico (una sola vez).
  const done = await pool.query("SELECT 1 FROM settings WHERE `key` = 'migr_entity_fields_v1'");
  if (!done.length) {
    await pool.query(`INSERT IGNORE INTO entity_fields (entity, \`key\`, label, type, help, sort)
      VALUES ('centers', 'iban', 'Cuenta corriente (IBAN)', 'iban', 'Se comprueban los dígitos de control', 0)`);
    const hasIban = await pool.query(`SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'centers' AND COLUMN_NAME = 'iban'`, [DB_NAME]);
    if (hasIban.length) {
      await pool.query(`UPDATE centers SET extra = JSON_SET(COALESCE(extra, '{}'), '$.iban', iban) WHERE iban IS NOT NULL AND iban <> ''`);
      await pool.query('ALTER TABLE centers DROP COLUMN iban');
    }
    await pool.query("INSERT INTO settings (`key`, value) VALUES ('migr_entity_fields_v1', '1')");
  }
}

/**
 * Diseño por secciones del formulario de Recados. Devuelve null si el diseño actual ya tiene secciones
 * (lo ha hecho el super admin y se respeta). Los campos que no conoce van a la sección que mejor encaja.
 */
function recadosLayout(fields, current) {
  let lay = {};
  try { lay = current ? JSON.parse(current) : {}; } catch { lay = {}; }
  const items = Array.isArray(lay.items) ? lay.items : [];
  if (items.some((it) => it && typeof it === 'object' && 'section' in it)) return null;
  const buttons = items.filter((it) => it && typeof it === 'object' && it.button);
  const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
  const S = {
    trabajo: { title: 'Trabajo', keys: [['titulo', 'full'], ['descripcion', 'full', 2]] },
    cliente: { title: 'Solicitante y ubicación', keys: [['solicitante', 'md'], ['telefono', 'md'], ['email', 'md'], ['direccion', 'full']] },
    plan: { title: 'Planificación y asignación', keys: [['estado', 'sm'], ['prioridad', 'sm'], ['fecha_limite', 'sm'], ['fecha_realizado', 'sm'], ['asignado_a', 'lg'], ['grupo', 'lg']] },
    firmas: { title: 'Firmas y fotos', keys: [] },
    otros: { title: 'Otros datos', keys: [] },
  };
  const known = new Set(Object.values(S).flatMap((s) => s.keys.map((k) => k[0])));
  for (const f of fields) {
    if (known.has(f.key)) continue;
    const t = `${f.key} ${f.label}`.toLowerCase();
    if (f.type === 'signature' || f.type === 'image') S.firmas.keys.push([f.key, 'lg']);
    else if (/direcc|ubicac|domicil|lugar|poblac|localidad|codigo_postal|c\.p\./.test(t)) S.cliente.keys.push([f.key, 'lg']);
    else if (/telef|movil|m[oó]vil|email|correo|contacto|cliente|dni|nif/.test(t)) S.cliente.keys.push([f.key, 'md']);
    else if (/fecha|hora|plazo|prior|estado|grupo|asignad|t[eé]cnico|responsable/.test(t) || ['date', 'datetime', 'user', 'group'].includes(f.type)) S.plan.keys.push([f.key, 'sm']);
    else S.otros.keys.push([f.key, f.type === 'textarea' ? 'full' : 'md']);
  }
  const out = [...buttons];
  const widths = [];
  for (const s of Object.values(S)) {
    const keys = s.keys.filter(([k]) => byKey[k]);
    if (!keys.length) continue;
    out.push({ section: s.title });
    for (const [k, w, h] of keys) { out.push(k); widths.push([k, w, h || 1]); }
  }
  return { layout: { ...lay, tabs: false, items: out }, widths };
}

/** Marca como «cambiado a mano» lo que el registro de actividad dice que tocó una persona (campos, apps, plantillas PDF). */
async function markUserEdits(p) {
  await p.query(`UPDATE fields f JOIN audit_log l ON l.entity = 'fields' AND l.entity_id = f.id AND l.user_id IS NOT NULL
    AND l.action IN ('create', 'update') AND l.summary NOT LIKE 'Revisión de %' SET f.user_edited = 1`);
  await p.query(`UPDATE apps a JOIN audit_log l ON l.entity = 'apps' AND l.entity_id = a.id AND l.user_id IS NOT NULL
    AND (l.summary LIKE 'Diseño del formulario%' OR l.summary LIKE 'Reordenación de campos%') SET a.layout_edited = 1`);
  await p.query(`UPDATE apps a JOIN audit_log l ON l.entity = 'apps' AND l.entity_id = a.id AND l.user_id IS NOT NULL
    AND l.action IN ('create', 'update') AND l.summary = CONCAT('Aplicación ', a.name) SET a.user_edited = 1`);
  await p.query(`UPDATE apps a JOIN audit_log l ON l.entity = 'apps' AND l.entity_id = a.id AND l.user_id IS NOT NULL
    AND l.action = 'create' AND l.summary LIKE 'Nueva aplicación:%' SET a.user_edited = 1, a.layout_edited = 1`);
  await p.query('UPDATE app_templates SET user_edited = 1 WHERE created_by IS NOT NULL');
  await p.query(`UPDATE app_templates t JOIN audit_log l ON l.entity = 'apps' AND l.entity_id = t.app_id AND l.user_id IS NOT NULL
    AND l.summary LIKE CONCAT('Plantilla de impresión «', t.name, '» modificada%') SET t.user_edited = 1`);
}

// Cambios de estructura posteriores a la primera versión (idempotentes).
const MIGRATIONS = [
  'ALTER TABLE companies ADD COLUMN IF NOT EXISTS logo MEDIUMTEXT NULL',
  'ALTER TABLE apps ADD COLUMN IF NOT EXISTS form_layout LONGTEXT NULL', // diseño del formulario (secciones, pestañas)
  'ALTER TABLE centers ADD COLUMN IF NOT EXISTS extra LONGTEXT NULL',
  'ALTER TABLE centers ADD COLUMN IF NOT EXISTS region VARCHAR(80) NULL',
  'ALTER TABLE companies ADD COLUMN IF NOT EXISTS extra LONGTEXT NULL',
  'ALTER TABLE companies ADD COLUMN IF NOT EXISTS smtp TEXT NULL', // correo de envío propio de la empresa (JSON; la contraseña cifrada)
  'ALTER TABLE settings MODIFY value MEDIUMTEXT', // cabe el logo de la pantalla de acceso (data URI)
  'ALTER TABLE users ADD COLUMN IF NOT EXISTS notice_ack VARCHAR(20) NULL', // versión del aviso al iniciar sesión que ha aceptado
  'ALTER TABLE users ADD COLUMN IF NOT EXISTS font_size VARCHAR(8) NULL', // tamaño de letra que ha elegido (xs, sm, lg, xl; vacío = normal)
  // Lo que ha configurado el administrador no lo pisan las actualizaciones (plantillas, migraciones). Va en las propias
  // tablas, así que se conserva en las copias de seguridad, los traslados y la alta disponibilidad.
  'ALTER TABLE fields ADD COLUMN IF NOT EXISTS user_edited TINYINT(1) NOT NULL DEFAULT 0', // campo creado o cambiado a mano
  'ALTER TABLE apps ADD COLUMN IF NOT EXISTS user_edited TINYINT(1) NOT NULL DEFAULT 0', // ajustes de la app cambiados a mano
  'ALTER TABLE companies ADD COLUMN IF NOT EXISTS accepts_donations TINYINT(1) NOT NULL DEFAULT 1', // si no, sin certificado de donación en Recados
  'ALTER TABLE apps ADD COLUMN IF NOT EXISTS layout_edited TINYINT(1) NOT NULL DEFAULT 0', // diseño del formulario / orden cambiados a mano
  'ALTER TABLE app_templates ADD COLUMN IF NOT EXISTS user_edited TINYINT(1) NOT NULL DEFAULT 0', // plantilla PDF creada o cambiada a mano
];

/**
 * Da número a los registros que no lo tienen (los existentes al actualizar, o los de una copia antigua restaurada),
 * en orden de creación, y deja los contadores por encima del mayor número usado.
 */
async function assignMissingNumbers() {
  const pending = await pool.query(`SELECT r.id, r.app_id, r.company_id FROM records r WHERE r.number IS NULL ORDER BY r.app_id, r.company_id, r.id`);
  if (pending.length) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const next = {};
      for (const r of pending) {
        const k = `${r.app_id}:${r.company_id}`;
        if (next[k] === undefined) {
          const [x] = await conn.query(`SELECT GREATEST(COALESCE(MAX(r.number) + 1, 0), a.number_start) n FROM apps a
            LEFT JOIN records r ON r.app_id = a.id AND r.company_id = ? WHERE a.id = ? GROUP BY a.id`, [r.company_id, r.app_id]);
          next[k] = x ? x.n : 1000;
        }
        await conn.query('UPDATE records SET number = ? WHERE id = ?', [next[k]++, r.id]);
      }
      await conn.commit();
    } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  }
  await pool.query(`INSERT INTO record_counters (app_id, company_id, next_number)
    SELECT app_id, company_id, MAX(number) + 1 FROM records GROUP BY app_id, company_id
    ON DUPLICATE KEY UPDATE next_number = GREATEST(next_number, VALUES(next_number))`);
}

/** Siguiente número de la app en la empresa (llamar dentro de tx: bloquea el contador). */
/** La numeración de cada app y empresa sigue después del último Nº que hay (tras restaurar o traer datos de otro servidor). */
async function syncCounters() {
  await query(`INSERT INTO record_counters (app_id, company_id, next_number)
    SELECT app_id, company_id, MAX(number) + 1 FROM records WHERE number IS NOT NULL GROUP BY app_id, company_id
    ON DUPLICATE KEY UPDATE next_number = GREATEST(next_number, VALUES(next_number))`);
}
async function nextNumber(appId, companyId) {
  const app = (await query('SELECT number_start, shared_all FROM apps WHERE id = ?', [appId]))[0];
  let start = app ? app.number_start : 1000;
  if (app && Number(app.shared_all)) { // app común a todas las empresas (Proveedores): una sola numeración, sin repetir las de antes
    companyId = 0;
    const m = (await query('SELECT MAX(number) m FROM records WHERE app_id = ?', [appId]))[0];
    start = Math.max(start, Number(m && m.m ? m.m : 0) + 1);
  }
  await query('INSERT IGNORE INTO record_counters (app_id, company_id, next_number) VALUES (?,?,?)', [appId, companyId, start]);
  const row = (await query('SELECT next_number FROM record_counters WHERE app_id = ? AND company_id = ? FOR UPDATE', [appId, companyId]))[0];
  const n = Math.max(row.next_number, start);
  await query('UPDATE record_counters SET next_number = ? WHERE app_id = ? AND company_id = ?', [n + 1, appId, companyId]);
  return n;
}

/** Tablas que se incluyen en las copias de seguridad (las sesiones no). */
const BACKUP_TABLES = ['companies', 'centers', 'work_groups', 'work_group_members', 'houses', 'users', 'apps', 'fields', 'roles', 'role_permissions', 'user_assignments',
  'records', 'audit_log', 'user_layouts', 'settings', 'share_links', 'entity_fields', 'record_files', 'app_reports', 'record_transfers', 'catalog', 'notify_rules', 'notifications', 'notify_sent', 'user_home', 'due_done', 'app_files', 'record_counters', 'stores', 'blobs', 'qr_tokens', 'qr_inputs', 'mail_connect', 'mail_boxes', 'mail_rules', 'mail_log', 'mail_docs', 'trusted_devices', 'access_codes', 'chat_conversations', 'chat_members', 'chat_messages', 'chat_files', 'api_keys', 'app_templates', 'oficial_cfg', 'oficial_notices',
  'tpv_terminals', 'tpv_terminal_users', 'tpv_counters', 'tpv_chain', 'tpv_sessions', 'tpv_tickets', 'tpv_lines', 'tpv_payments'];

const close = () => pool.end();

/** Quita de la campana los avisos de registros que su destinatario no puede ver según sus roles. Devuelve cuántos. */
async function purgeNotificationsWithoutAccess() {
  const { canSeeRecord } = require('./notify');
  const { permAppId } = require('./auth');
  // solo vencimientos (date) y avisos de reglas (rule); los traspasos y asignaciones van a quien aún no ve el registro
  const rows = await pool.query(`SELECT n.id, n.user_id, n.company_id, n.app_id, n.record_id, n.kind, a.parent_app_id, a.own_perms FROM notifications n
    JOIN users u ON u.id = n.user_id AND u.is_superadmin = 0 JOIN apps a ON a.id = n.app_id
    JOIN records r ON r.id = n.record_id WHERE n.company_id IS NOT NULL AND n.kind IN ('date', 'rule')`);
  const ok = new Map(); const del = [];
  for (const n of rows) {
    let k, fn;
    if (n.kind === 'date') { // la fecha de un registro que no puede ver
      k = `r:${n.user_id}:${n.record_id}`; fn = async () => (await canSeeRecord([n.user_id], n.app_id, n.company_id, n.record_id)).length > 0;
    } else { // altas y multas: solo si no tiene la app en ningún centro (un vehículo traspasado después no lo quita)
      const pa = permAppId({ id: n.app_id, parent_app_id: n.parent_app_id, own_perms: n.own_perms });
      k = `a:${n.user_id}:${n.company_id}:${pa}`;
      fn = async () => !!(await pool.query(`SELECT 1 FROM user_assignments x JOIN roles ro ON ro.id = x.role_id AND ro.deleted_at IS NULL
        JOIN role_permissions rp ON rp.role_id = x.role_id AND rp.app_id = ? AND rp.can_view = 1 WHERE x.user_id = ? AND x.company_id = ? LIMIT 1`, [pa, n.user_id, n.company_id])).length;
    }
    if (!ok.has(k)) ok.set(k, await fn());
    if (!ok.get(k)) del.push(n.id);
  }
  for (let i = 0; i < del.length; i += 500) await pool.query(`DELETE FROM notifications WHERE id IN (${del.slice(i, i + 500).join(',')})`);
  if (del.length) console.log(`Avisos quitados a quien no puede ver su registro: ${del.length}`);
  return del.length;
}

module.exports = { recadosLayout, purgeNotificationsWithoutAccess, pool, all, get, run, tx, init, close, sqlDate, DATA_DIR, DB_NAME, BACKUP_TABLES, nextNumber, assignMissingNumbers, syncCounters };
