#!/usr/bin/env bash
# Instalador para Ubuntu 24.04: Node.js 22, MariaDB, servicio systemd, virtual host (Nginx o Apache) y copias diarias.
#
# Uso (como root, desde la carpeta clonada del repositorio):
#   sudo SERVER_NAME=192.168.0.201 ADMIN_EMAIL=admin@empresa.com bash deploy/instalar.sh
#
# Se puede volver a ejecutar sin problema: no regenera claves ni borra datos.
#
# Servidor nuevo recuperando una copia (copia completa .tar, copia diaria .sql.gz o copia de la aplicación .json.gz):
#   sudo SERVER_NAME=192.168.0.201 RESTAURAR=/root/erp-copia-completa_2026-12-04_0315.tar bash deploy/instalar.sh
#   (opcionales: RESTAURAR_CLAVE=/ruta/erp.env del servidor antiguo · RESTAURAR_ARCHIVOS=/ruta/archivos)
# Si no se indica y se ejecuta a mano, pregunta al final si se quiere recuperar una copia.
# Al terminar prepara el acceso a GitHub para actualizar (clave de despliegue): GITHUB=0 para saltarlo.
set -euo pipefail
trap 'echo "[error] instalar.sh: falló la línea $LINENO: $BASH_COMMAND" >&2' ERR
# con «su» (sin el guion) o algunos «sudo», PATH no trae /usr/sbin (useradd, visudo…): se completa
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"

# ---------- parámetros ----------
SERVER_NAME="${SERVER_NAME:-192.168.0.201}"   # IP o dominio del virtual host (varios separados por espacio)
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@erp.local}"
APP_PORT="${APP_PORT:-3000}"
DB_NAME="${DB_NAME:-erp}"
DB_USER="${DB_USER:-erp}"
SERVICE=erp
SVC_USER=erp
ENV_DIR=/etc/erp
ENV_FILE=$ENV_DIR/erp.env
DATA_DIR=/var/lib/erp
BACKUP_DIR=/var/backups/erp
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

log()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m[aviso] %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m[error] %s\033[0m\n' "$*" >&2; exit 1; }
rand() { tr -dc 'A-Za-z0-9' </dev/urandom | head -c "${1:-32}" || true; }

[[ $EUID -eq 0 ]] || die "Ejecuta el script como root: sudo bash deploy/instalar.sh"
if [[ ! -f "$APP_DIR/server/index.js" ]]; then
  # Ejecutado fuera del proyecto (p. ej. una copia suelta del script): se usa /opt/erp si existe.
  if [[ -f /opt/erp/server/index.js ]]; then
    APP_DIR=/opt/erp
  else
    die "No encuentro la aplicación. Descomprime o clona el proyecto en /opt/erp y ejecuta: bash /opt/erp/deploy/instalar.sh"
  fi
fi
case "$APP_DIR" in
  /root/*|/home/*) die "Clona el repositorio en /opt/erp (el servicio no tiene acceso a /root ni /home). Ver deploy/LEEME.md" ;;
esac
. /etc/os-release
[[ "${ID:-}" == "ubuntu" ]] || warn "Probado en Ubuntu 24.04; detectado: ${PRETTY_NAME:-desconocido}"

export DEBIAN_FRONTEND=noninteractive
# sin preguntas al terminar apt (needrestart de Ubuntu: «¿qué servicios reinicio?») ni con los ficheros de configuración
export NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1 UCF_FORCE_CONFOLD=1
# apt con tiempos máximos (con la red mal, nunca se queda colgado sin decir nada)
apt_q() { timeout --foreground 1800 apt-get -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 -o Acquire::Retries=3 -o Dpkg::Options::=--force-confold -y -q "$@" </dev/null; }

# ---------- sin Internet: lo necesario viene en /opt/erp-offline (deploy/crear-offline.sh; la ISO lo trae) ----------
# Se usa si existe y el servidor no llega a Internet (OFFLINE=1 lo fuerza; OFFLINE=0 no lo usa nunca).
OFFLINE_DIR="${OFFLINE_DIR:-/opt/erp-offline}"
if [[ -f "$OFFLINE_DIR/apt/Packages" && "${OFFLINE:-auto}" != "0" ]]; then
  if [[ "${OFFLINE:-auto}" == "1" ]]; then USE_OFFLINE=1
  else
    MIRROR="$(sed -n 's/^URIs: *\([^ ]*\).*/\1/p' /etc/apt/sources.list.d/ubuntu.sources 2>/dev/null | head -1)"
    curl -fsS -o /dev/null --connect-timeout 8 --max-time 20 "${MIRROR:-http://archive.ubuntu.com/ubuntu/}" 2>/dev/null && USE_OFFLINE=0 || USE_OFFLINE=1
  fi
  if (( USE_OFFLINE )); then
    OFF_UBUNTU="$(sed -n 's/^UBUNTU=//p' "$OFFLINE_DIR/VERSION" 2>/dev/null)"
    [[ -z "$OFF_UBUNTU" || "$OFF_UBUNTU" == "${VERSION_CODENAME:-}" ]] \
      || die "El paquete sin Internet es para Ubuntu $OFF_UBUNTU y este servidor es ${VERSION_CODENAME:-otro}"
    log "Sin Internet: se usan los paquetes de $OFFLINE_DIR ($(sed -n 's/^CREADO=//p' "$OFFLINE_DIR/VERSION" 2>/dev/null))"
    install -d -m 0755 /var/lib/erp-offline/lists/partial
    printf 'deb [trusted=yes] file:%s/apt ./\n' "$OFFLINE_DIR" > /var/lib/erp-offline/sources.list
    cat > /var/lib/erp-offline/apt.conf <<EOF
Dir::Etc::SourceList "/var/lib/erp-offline/sources.list";
Dir::Etc::SourceParts "/var/lib/erp-offline/ninguna";
Dir::State::Lists "/var/lib/erp-offline/lists";
EOF
    # apt (también el de los scripts que se llaman desde aquí) solo mira el repositorio local; npm y pip, sus cachés
    export APT_CONFIG=/var/lib/erp-offline/apt.conf
    NODE_TARBALL="$(ls -1 "$OFFLINE_DIR"/node-v*-linux-x64.tar.* 2>/dev/null | head -1)"; export NODE_TARBALL
    export npm_config_cache="$OFFLINE_DIR/npm-cache" npm_config_offline=true npm_config_update_notifier=false
    export PIP_NO_INDEX=1 PIP_FIND_LINKS="$OFFLINE_DIR/pip"
    GITHUB=0   # la clave de GitHub se prepara cuando haya Internet: sudo bash deploy/github-clave.sh
    # Antes de tocar nada: si para instalar con lo que hay en el paquete apt tuviera que DESINSTALAR algo del servidor
    # (p. ej. openssh-server porque el paquete trae un openssh-client más nuevo sin su pareja), se para aquí.
    OFF_PKGS="$(sed -n 's/^PAQUETES=//p' "$OFFLINE_DIR/VERSION" 2>/dev/null)"
    OFF_PKGS="${OFF_PKGS:-ca-certificates curl gnupg git rsync openssh-client xz-utils mariadb-server mariadb-client nginx python3 python3-venv cifs-utils nfs-common}"
    apt-get -q update >/dev/null 2>&1 || die "No puedo leer el repositorio de $OFFLINE_DIR/apt"
    # shellcheck disable=SC2086
    QUITA="$(apt-get -s -q install $OFF_PKGS 2>&1 | sed -n 's/^Remv \([^ ]*\).*/\1/p' | tr '\n' ' ')"
    if [[ -n "$QUITA" && "${OFFLINE_QUITAR:-0}" != "1" ]]; then
      die "Con el paquete sin Internet habría que desinstalar: $QUITA
    El paquete es más antiguo o distinto de lo que tiene este servidor. Haz uno nuevo con deploy/crear-offline.sh
    (o, si de verdad no importa quitar eso, repite con OFFLINE_QUITAR=1)."
    fi
  fi
fi

# ---------- paquetes del sistema ----------
log "Instalando paquetes base y MariaDB"
if ! apt_q update; then
  # un intento anterior pudo dejar el repositorio de NodeSource y que ahora no se pueda llegar a él: se quita y se reintenta
  if [[ -f /etc/apt/sources.list.d/nodesource.list ]]; then
    warn "Quitando el repositorio de NodeSource (no responde); Node.js se instalará de otra forma"
    rm -f /etc/apt/sources.list.d/nodesource.list /etc/apt/preferences.d/nodesource
  fi
  apt_q update || die "apt-get update ha fallado o ha tardado demasiado: revisa la conexión a Internet (o el proxy) del servidor"
fi
apt_q install ca-certificates curl gnupg git rsync openssh-client xz-utils mariadb-server mariadb-client
systemctl enable --now mariadb
log "Ajustando MariaDB a este servidor (memoria, paquetes grandes, consultas lentas)"
bash "$APP_DIR/deploy/mariadb-ajustes.sh" || warn "No se ha podido ajustar MariaDB: funciona con su configuración de serie"

# ---------- Node.js 22 ----------
log "Node.js (22; vale 20 o superior)"
bash "$APP_DIR/deploy/node-instalar.sh" || die "Sin Node.js no se puede seguir: mira el mensaje de arriba"
hash -r
log "Node.js $(node -v) · npm $(npm -v)"

# ---------- usuario del servicio ----------
if ! id -u "$SVC_USER" >/dev/null 2>&1; then
  NOLOGIN="$(command -v nologin || echo /usr/sbin/nologin)"
  if command -v useradd >/dev/null 2>&1; then useradd --system --home "$DATA_DIR" --shell "$NOLOGIN" "$SVC_USER"
  elif command -v adduser >/dev/null 2>&1; then adduser --system --group --home "$DATA_DIR" --shell "$NOLOGIN" "$SVC_USER"
  else die "No encuentro useradd ni adduser: instala el paquete passwd (apt-get install passwd)"; fi
fi
install -d -o "$SVC_USER" -g "$SVC_USER" -m 0750 "$DATA_DIR"

# ---------- configuración y claves (solo la primera vez) ----------
install -d -m 0750 -o root -g "$SVC_USER" "$ENV_DIR"
FIRST_INSTALL=0
ADMIN_PASSWORD=""
if [[ ! -f "$ENV_FILE" ]]; then
  FIRST_INSTALL=1
  log "Generando claves en $ENV_FILE"
  DB_PASSWORD="$(rand 32)"
  ADMIN_PASSWORD="$(rand 16)"
  FIRST_NAME="${SERVER_NAME%% *}"
  cat > "$ENV_FILE" <<EOF
# Configuración de la aplicación. NO subir a git. Haz copia de seguridad de este fichero.
NODE_ENV=production
HOST=127.0.0.1
PORT=$APP_PORT
TRUST_PROXY=1
PUBLIC_URL=http://$FIRST_NAME
COOKIE_SECURE=0
DB_HOST=127.0.0.1
DB_PORT=3306
DB_NAME=$DB_NAME
DB_USER=$DB_USER
DB_PASSWORD=$DB_PASSWORD
DB_CREATE=0
DATA_DIR=$DATA_DIR
# Clave que cifra las contraseñas guardadas. Si se pierde, no se pueden descifrar.
# Si llevas la base de datos a otro servidor, copia también esta clave.
APP_SECRET=$(rand 48)
ADMIN_EMAIL=$ADMIN_EMAIL
SEED_DEMO=0
EOF
  chown root:"$SVC_USER" "$ENV_FILE"
  chmod 0640 "$ENV_FILE"
fi
# una instalación anterior que no llegó a terminar: se sigue con la misma contraseña inicial (aún no se ha mostrado)
FIRST_CONF=/etc/systemd/system/$SERVICE.service.d/primer-arranque.conf
if (( ! FIRST_INSTALL )) && [[ -f "$FIRST_CONF" ]]; then
  ADMIN_PASSWORD="$(sed -n 's/^Environment=ADMIN_PASSWORD=//p' "$FIRST_CONF")"
  if [[ -n "$ADMIN_PASSWORD" ]]; then FIRST_INSTALL=1; log "Continuando la instalación anterior (no llegó a terminar)"; fi
fi
set -a
# shellcheck source=/dev/null
. "$ENV_FILE"
set +a

# ---------- base de datos ----------
log "Preparando la base de datos $DB_NAME"
mariadb <<SQL
CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '$DB_USER'@'localhost' IDENTIFIED BY '$DB_PASSWORD';
CREATE USER IF NOT EXISTS '$DB_USER'@'127.0.0.1' IDENTIFIED BY '$DB_PASSWORD';
ALTER USER '$DB_USER'@'localhost' IDENTIFIED BY '$DB_PASSWORD';
ALTER USER '$DB_USER'@'127.0.0.1' IDENTIFIED BY '$DB_PASSWORD';
GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$DB_USER'@'localhost';
GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$DB_USER'@'127.0.0.1';
FLUSH PRIVILEGES;
SQL

# ---------- dependencias de la aplicación ----------
log "Instalando dependencias de la aplicación"
cd "$APP_DIR"
npm ci --omit=dev --no-audit --no-fund || {
  warn "npm ci ha fallado; se reintenta limpiando la caché"
  [[ "${npm_config_offline:-}" == true ]] || npm cache clean --force >/dev/null 2>&1 || true   # la de /opt/erp-offline no se borra
  rm -rf "$APP_DIR/node_modules"
  npm ci --omit=dev --no-audit --no-fund || die "No se han podido instalar las dependencias (¿sin acceso a registry.npmjs.org?). Copia el error de arriba."
}
chmod -R o+rX "$APP_DIR"   # el usuario del servicio solo necesita leer el código

# ---------- servicio systemd ----------
log "Creando el servicio $SERVICE"
cat > /etc/systemd/system/$SERVICE.service <<EOF
[Unit]
Description=ERP - Gestión de Aplicaciones
After=network.target mariadb.service
Requires=mariadb.service

[Service]
Type=simple
User=$SVC_USER
Group=$SVC_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$(command -v node) server/index.js
Restart=always
RestartSec=3
# Endurecimiento
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA_DIR
ProtectKernelTunables=true
ProtectControlGroups=true

[Install]
WantedBy=multi-user.target
EOF

# La contraseña inicial del super admin solo se pasa en el primer arranque y luego se elimina.
if (( FIRST_INSTALL )); then
  install -d /etc/systemd/system/$SERVICE.service.d
  printf '[Service]\nEnvironment=ADMIN_PASSWORD=%s\nEnvironment=ADMIN_MUST_CHANGE=1\n' "$ADMIN_PASSWORD" > /etc/systemd/system/$SERVICE.service.d/primer-arranque.conf
  chmod 0600 /etc/systemd/system/$SERVICE.service.d/primer-arranque.conf
fi
log "Preparando los almacenes de archivos (carpetas de red SMB/NFS)"
SVC_USER="$SVC_USER" SERVICE="$SERVICE" bash "$APP_DIR/deploy/almacen-sistema.sh" || warn "No se ha podido preparar el montaje de carpetas de red"
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null
systemctl restart "$SERVICE"

log "Esperando a que la aplicación arranque"
for _ in $(seq 1 120); do
  curl -fsS "http://127.0.0.1:$APP_PORT/api/health" >/dev/null 2>&1 && break
  sleep 1
done
if ! curl -fsS "http://127.0.0.1:$APP_PORT/api/health" >/dev/null 2>&1; then
  echo; echo "----- Estado del servicio -----"
  systemctl status "$SERVICE" --no-pager -l 2>&1 | head -20 || true
  echo; echo "----- Registro de la aplicación (últimas 60 líneas) -----"
  journalctl -u "$SERVICE" -n 60 --no-pager -o cat 2>&1 || true
  echo; echo "----- Comprobaciones -----"
  systemctl is-active --quiet mariadb && echo "MariaDB: en marcha" || echo "MariaDB: PARADO (systemctl status mariadb)"
  if mariadb -h 127.0.0.1 -P "${DB_PORT:-3306}" -u "$DB_USER" -p"$DB_PASSWORD" -e 'SELECT 1' "$DB_NAME" >/dev/null 2>&1; then echo "Conexión a MariaDB por 127.0.0.1:${DB_PORT:-3306} con el usuario $DB_USER: correcta"
  else echo "Conexión a MariaDB por 127.0.0.1:${DB_PORT:-3306} con el usuario $DB_USER: FALLA ($(mariadb -h 127.0.0.1 -P "${DB_PORT:-3306}" -u "$DB_USER" -p"$DB_PASSWORD" -e 'SELECT 1' "$DB_NAME" 2>&1 | tail -1))"; fi
  echo "Escuchando en el puerto $APP_PORT: $(ss -ltnp 2>/dev/null | awk -v p=":$APP_PORT" '$4 ~ p"$" {print $NF}' | head -1 || true)"
  die "La aplicación no responde. Copia todo lo que aparece desde «Estado del servicio»."
fi
if (( FIRST_INSTALL )); then
  rm -f /etc/systemd/system/$SERVICE.service.d/primer-arranque.conf
  systemctl daemon-reload
fi

# ---------- lector de documentos con la cámara (opcional) ----------
if [[ "${OCR:-1}" != "0" ]] && ! grep -qE '^OCR=0' "$ENV_FILE" 2>/dev/null; then
  log "Instalando el lector de documentos (OCR local: DNI, NIE, pasaporte)"
  SVC_USER="$SVC_USER" bash "$APP_DIR/deploy/ocr-instalar.sh" || warn "No se ha podido instalar el lector de documentos: el ERP funciona igual, sin el botón de la cámara. Reinténtalo con: sudo bash $APP_DIR/deploy/ocr-instalar.sh"
fi

# ---------- virtual host ----------
if systemctl is-active --quiet apache2; then
  log "Apache detectado: creando virtual host"
  a2enmod -q proxy proxy_http headers >/dev/null
  cat > /etc/apache2/sites-available/$SERVICE.conf <<EOF
<VirtualHost *:80>
    ServerName ${SERVER_NAME%% *}
$(for n in ${SERVER_NAME#* }; do [[ "$n" != "${SERVER_NAME%% *}" ]] && echo "    ServerAlias $n"; done)
    ProxyPreserveHost On
    ProxyTimeout 300
    RequestHeader set X-Forwarded-Proto "http"
    ProxyPass        / http://127.0.0.1:$APP_PORT/
    ProxyPassReverse / http://127.0.0.1:$APP_PORT/
    LimitRequestBody 26214400
    ErrorLog \${APACHE_LOG_DIR}/$SERVICE-error.log
    CustomLog \${APACHE_LOG_DIR}/$SERVICE-access.log combined
</VirtualHost>
EOF
  a2ensite -q "$SERVICE" >/dev/null
  apache2ctl configtest
  systemctl reload apache2
else
  log "Instalando Nginx y creando virtual host"
  apt_q install nginx
  # El ERP es el sitio predeterminado: se abre por cualquier nombre o IP del servidor (no la página de bienvenida de
  # nginx). Si otro sitio ya es el predeterminado, se respeta.
  DEF=""
  if ! grep -lsE 'listen[^;]*:?80[^;]*default_server' /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf 2>/dev/null \
       | grep -vE "/(default|$SERVICE)\$" | grep . >/dev/null; then
    DEF=" default_server"
    rm -f /etc/nginx/sites-enabled/default
  fi
  LISTEN6=""
  [[ -s /proc/net/if_inet6 ]] && LISTEN6="listen [::]:80$DEF;"   # solo si el servidor tiene IPv6
  cat > /etc/nginx/sites-available/$SERVICE <<EOF
server {
    listen 80$DEF;
    $LISTEN6
    server_name $SERVER_NAME;

    client_max_body_size 25m;          # importación de ficheros Excel/CSV
    access_log /var/log/nginx/$SERVICE-access.log;
    error_log  /var/log/nginx/$SERVICE-error.log;

    location / {
        proxy_pass http://127.0.0.1:$APP_PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 300s;
    }
}
EOF
  ln -sf /etc/nginx/sites-available/$SERVICE /etc/nginx/sites-enabled/$SERVICE
  nginx -t
  systemctl enable --now nginx >/dev/null
  systemctl reload nginx
fi

# ---------- HTTPS (si ya estaba puesto con deploy/https.sh, se mantiene) ----------
if [[ -f /etc/erp/https.env ]]; then
  log "HTTPS ya configurado: se mantiene"
  bash "$APP_DIR/deploy/https.sh" --servidor-web || warn "No se ha podido volver a poner HTTPS: ejecuta sudo bash $APP_DIR/deploy/https.sh --servidor-web"
fi

# ---------- cortafuegos (solo si ya está activo) ----------
if command -v ufw >/dev/null && ufw status | grep "Status: active" >/dev/null; then
  ufw allow 80/tcp >/dev/null && log "Cortafuegos: puerto 80 abierto"
fi

# ---------- copias de seguridad diarias ----------
log "Programando copia de seguridad diaria (03:15) en $BACKUP_DIR"
install -d -m 0700 "$BACKUP_DIR"
cat > /etc/cron.d/$SERVICE-backup <<EOF
# Copia diaria de la base de datos y la configuración del ERP (se guardan 14 días)
15 3 * * * root bash $APP_DIR/deploy/backup.sh >> /var/log/$SERVICE-backup.log 2>&1
EOF
chmod 0644 /etc/cron.d/$SERVICE-backup

# ---------- recuperar una copia (opcional) ----------
RESTORED=0
if [[ -z "${RESTAURAR:-}" && -t 0 ]]; then
  echo
  read -r -p "¿Recuperar ahora una copia de seguridad? Escribe la ruta del archivo (Intro = no, empezar de cero): " RESTAURAR || true
fi
if [[ -n "${RESTAURAR:-}" ]]; then
  [[ -f "$RESTAURAR" ]] || die "No encuentro la copia $RESTAURAR"
  log "Recuperando la copia $RESTAURAR"
  ARGS=("$RESTAURAR" --si)
  [[ -n "${RESTAURAR_CLAVE:-}" ]] && ARGS+=(--clave "$RESTAURAR_CLAVE")
  [[ -n "${RESTAURAR_ARCHIVOS:-}" ]] && ARGS+=(--archivos "$RESTAURAR_ARCHIVOS")
  if bash "$APP_DIR/deploy/restaurar.sh" "${ARGS[@]}"; then RESTORED=1
  else warn "No se ha podido recuperar la copia: la aplicación queda instalada vacía. Reinténtalo con: sudo bash $APP_DIR/deploy/restaurar.sh <copia>"; fi
fi

# ---------- resumen ----------
URL="http://${SERVER_NAME%% *}"
printf '\n\033[1;32m✔ Instalación completada\033[0m\n'
echo "  Dirección:      $URL"
if (( RESTORED )); then
  echo "  Usuarios:       los de la copia recuperada (con sus contraseñas)"
elif (( FIRST_INSTALL )); then
  echo "  Usuario:        $ADMIN_EMAIL"
  echo "  Contraseña:     $ADMIN_PASSWORD   (temporal: te pedirá cambiarla al entrar; no se volverá a mostrar)"
fi
echo "  Configuración:  $ENV_FILE  (contiene APP_SECRET: haz copia de seguridad)"
echo "  Registros:      journalctl -u $SERVICE -f"
echo "  Actualizar:     sudo bash $APP_DIR/deploy/actualizar.sh"
echo "  Copia completa: sudo bash $APP_DIR/deploy/copia-completa.sh   (base de datos + claves + archivos, para otro servidor)"
echo "  Recuperar:      sudo bash $APP_DIR/deploy/restaurar.sh <copia>"

# ---------- acceso a GitHub para actualizar ----------
if [[ "${GITHUB:-1}" != "0" ]]; then
  bash "$APP_DIR/deploy/github-clave.sh" || warn "No se ha podido preparar el acceso a GitHub: sudo bash $APP_DIR/deploy/github-clave.sh"
fi
