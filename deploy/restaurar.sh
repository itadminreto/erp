#!/usr/bin/env bash
# Recupera el ERP desde una copia, por ejemplo en un servidor recién instalado con instalar.sh.
# Admite:
#   erp-copia-completa_FECHA.tar   copia completa (deploy/copia-completa.sh): base de datos + claves + archivos
#   erp_FECHA.sql.gz               copia diaria del sistema (/var/backups/erp; su erp.env_FECHA, si está al lado, se usa)
#   erp_backup_….json.gz           copia hecha desde la aplicación (Ajustes → Copias de seguridad)
#   erp_traslado_….json.gz         paquete de traslado (pide su clave)
#
#   sudo bash deploy/restaurar.sh <archivo> [opciones]
#     --clave /ruta/erp.env     usar las claves (APP_SECRET) del servidor antiguo: así se leen las contraseñas guardadas
#     --archivos <carpeta|.tar> copiar también los archivos del almacén (escaneos, PDF, fotos)
#     --forzar                  restaurar aunque las contraseñas guardadas no se puedan leer
#     --si                      no preguntar
set -euo pipefail
trap 'echo "[error] restaurar.sh: falló la línea $LINENO: $BASH_COMMAND" >&2' ERR
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
[[ $EUID -eq 0 ]] || { echo "Ejecuta como root: sudo bash deploy/restaurar.sh <archivo>" >&2; exit 1; }
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE=/etc/erp/erp.env
SERVICE=erp; SVC_USER=erp
log()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m[aviso] %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m[error] %s\033[0m\n' "$*" >&2; exit 1; }
[[ -f "$ENV_FILE" ]] || die "Instala antes la aplicación: sudo bash $APP_DIR/deploy/instalar.sh"

SRC=""; KEYFILE=""; FILES=""; FORCE=""; YES=0
while (( $# )); do
  case "$1" in
    --clave) KEYFILE="${2:-}"; shift ;;
    --archivos) FILES="${2:-}"; shift ;;
    --forzar) FORCE="--forzar" ;;
    --si) YES=1 ;;
    -*) die "Opción desconocida: $1" ;;
    *) SRC="$1" ;;
  esac
  shift
done
[[ -n "$SRC" && -f "$SRC" ]] || die "Indica el archivo de la copia: sudo bash deploy/restaurar.sh /ruta/copia"
SRC="$(readlink -f "$SRC")"
val() { grep -E "^$1=" "${2:-$ENV_FILE}" | tail -1 | cut -d= -f2-; }
DB_NAME="$(val DB_NAME)"; DB_NAME="${DB_NAME:-erp}"
DATA_DIR="$(val DATA_DIR)"; DATA_DIR="${DATA_DIR:-/var/lib/erp}"
PORT="$(val PORT)"; PORT="${PORT:-3000}"

WORK="$(mktemp -d /var/tmp/erp-restaurar-XXXXXX)"; chmod 0711 "$WORK"
trap 'rm -rf "$WORK"' EXIT

# ---------- qué es ----------
KIND=""
case "$SRC" in
  *.tar)
    log "Abriendo la copia completa"
    tar -tf "$SRC" base-de-datos.sql.gz >/dev/null 2>&1 || die "No es una copia completa del ERP (falta base-de-datos.sql.gz)"
    tar -xf "$SRC" -C "$WORK" base-de-datos.sql.gz erp.env LEEME.txt 2>/dev/null || tar -xf "$SRC" -C "$WORK" base-de-datos.sql.gz
    [[ -f "$WORK/LEEME.txt" ]] && sed -n '1,5p' "$WORK/LEEME.txt"
    SQL="$WORK/base-de-datos.sql.gz"; KIND=sql
    [[ -z "$KEYFILE" && -f "$WORK/erp.env" ]] && KEYFILE="$WORK/erp.env"
    if [[ -z "$FILES" ]] && tar -tf "$SRC" | grep '^archivos/' >/dev/null; then FILES="$SRC"; fi ;;
  *.sql.gz|*.sql)
    SQL="$SRC"; KIND=sql
    if [[ -z "$KEYFILE" ]]; then # copia diaria: erp_2026-12-04_0315.sql.gz → erp.env_2026-12-04_0315
      STAMP="$(basename "$SRC" | sed -nE 's/.*_([0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4})\.sql(\.gz)?$/\1/p')"
      [[ -n "$STAMP" && -f "$(dirname "$SRC")/erp.env_$STAMP" ]] && KEYFILE="$(dirname "$SRC")/erp.env_$STAMP"
    fi ;;
  *.json.gz) KIND=app ;;
  *) die "No reconozco el archivo (se admite .tar de copia completa, .sql.gz o .json.gz)" ;;
esac

echo
echo "Se van a SUSTITUIR todos los datos de este servidor por los de: $(basename "$SRC")"
[[ -n "$KEYFILE" ]] && echo "  · con las claves (APP_SECRET) de: $KEYFILE"
[[ -n "$FILES" ]] && echo "  · y los archivos del almacén de: $FILES"
if (( ! YES )) && [[ -t 0 ]]; then
  read -r -p "¿Seguir? (escribe SI): " R; [[ "$R" == "SI" || "$R" == "si" || "$R" == "sí" ]] || die "Cancelado"
fi

# se trabaja con una copia: la copia previa de abajo podría pisar el archivo si está en /var/backups/erp
if [[ "$KIND" == sql && "$SQL" == "$SRC" ]]; then cp "$SRC" "$WORK/copia.sql${SRC##*.sql}"; SQL="$WORK/copia.sql${SRC##*.sql}"; fi
if [[ "$KIND" == app ]]; then cp "$SRC" "$WORK/copia.json.gz"; chmod 0644 "$WORK/copia.json.gz"; fi
if [[ -n "$KEYFILE" && "$KEYFILE" != "$WORK/"* ]]; then cp "$KEYFILE" "$WORK/clave.env"; KEYFILE="$WORK/clave.env"; fi

# ---------- copia de seguridad del estado actual (por si acaso) ----------
log "Copia de seguridad de lo que hay ahora"
bash "$APP_DIR/deploy/backup.sh" || warn "No se ha podido hacer la copia previa"

# ---------- claves del servidor antiguo ----------
if [[ -n "$KEYFILE" ]]; then
  OLD_SECRET="$(val APP_SECRET "$KEYFILE")"
  [[ -n "$OLD_SECRET" ]] || die "$KEYFILE no tiene APP_SECRET"
  if [[ "$OLD_SECRET" != "$(val APP_SECRET)" ]]; then
    log "Usando las claves (APP_SECRET) del servidor antiguo"
    cp -p "$ENV_FILE" "$ENV_FILE.antes-restaurar_$(date +%F_%H%M)"
    # solo la clave: la contraseña de MariaDB, el puerto y la dirección son los de este servidor
    awk -v s="$OLD_SECRET" 'BEGIN{d=0} /^APP_SECRET=/{print "APP_SECRET=" s; d=1; next} {print} END{if(!d) print "APP_SECRET=" s}' "$ENV_FILE" > "$ENV_FILE.nuevo"
    chown root:"$SVC_USER" "$ENV_FILE.nuevo"; chmod 0640 "$ENV_FILE.nuevo"; mv "$ENV_FILE.nuevo" "$ENV_FILE"
  fi
fi

log "Parando la aplicación"
systemctl stop "$SERVICE" || true

# ---------- base de datos ----------
if [[ "$KIND" == sql ]]; then
  log "Restaurando la base de datos $DB_NAME"
  mariadb -e "DROP DATABASE IF EXISTS \`$DB_NAME\`; CREATE DATABASE \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
  if [[ "$SQL" == *.gz ]]; then gunzip -c "$SQL"; else cat "$SQL"; fi | mariadb --max-allowed-packet=256M "$DB_NAME"
  echo "✔ Base de datos restaurada"
else
  log "Restaurando la copia de la aplicación"
  ( set -a; . "$ENV_FILE"; set +a; cd "$APP_DIR"
    runuser -u "$SVC_USER" -- env "PATH=$PATH" node scripts/restaurar.js "$WORK/copia.json.gz" $FORCE ) \
    || { systemctl start "$SERVICE" || true; die "No se ha restaurado (los datos de este servidor siguen como estaban)"; }
fi
# las sesiones del servidor antiguo no valen aquí
mariadb "$DB_NAME" -e "DELETE FROM sessions" 2>/dev/null || true
# almacenes en disco con la carpeta del servidor antiguo que aquí no existe: pasan a la de este servidor
while IFS=$'\t' read -r SID SPATH; do
  [[ -z "$SID" || -z "$SPATH" || -d "$SPATH" || "$SPATH" == "$DATA_DIR/archivos" ]] && continue
  if [[ "$SPATH" == */archivos ]]; then
    warn "El almacén $SID apuntaba a $SPATH (no existe aquí): pasa a $DATA_DIR/archivos"
    mariadb "$DB_NAME" -e "UPDATE stores SET config = JSON_SET(config, '$.path', '$DATA_DIR/archivos') WHERE id = $SID"
  else
    warn "El almacén $SID apunta a $SPATH, que no existe en este servidor: créala o cámbiala en Ajustes → Almacén de archivos"
  fi
done < <(mariadb -N "$DB_NAME" -e "SELECT id, JSON_VALUE(config, '$.path') FROM stores WHERE type = 'local' AND deleted_at IS NULL" 2>/dev/null || true)

# ---------- archivos del almacén ----------
if [[ -n "$FILES" ]]; then
  log "Copiando los archivos del almacén a $DATA_DIR/archivos"
  install -d -o "$SVC_USER" -g "$SVC_USER" -m 0750 "$DATA_DIR/archivos"
  if [[ -d "$FILES" ]]; then
    SRCDIR="${FILES%/}"; [[ -d "$SRCDIR/archivos" ]] && SRCDIR="$SRCDIR/archivos"
    if command -v rsync >/dev/null; then rsync -a "$SRCDIR/" "$DATA_DIR/archivos/"; else cp -a "$SRCDIR/." "$DATA_DIR/archivos/"; fi
  elif [[ "$FILES" == *.tar || "$FILES" == *.tar.gz || "$FILES" == *.tgz ]]; then
    if tar -tf "$FILES" | grep '^archivos/' >/dev/null; then tar -xf "$FILES" -C "$DATA_DIR" archivos; else tar -xf "$FILES" -C "$DATA_DIR/archivos"; fi
  else die "--archivos: indica una carpeta o un .tar"; fi
  chown -R "$SVC_USER:$SVC_USER" "$DATA_DIR/archivos"
  echo "✔ $(find "$DATA_DIR/archivos" -type f | wc -l) archivo(s) en el almacén"
fi

log "Arrancando la aplicación"
systemctl start "$SERVICE"
for _ in $(seq 1 120); do curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 || { journalctl -u "$SERVICE" -n 40 --no-pager -o cat; die "La aplicación no responde tras restaurar"; }
printf '\n\033[1;32m✔ Copia recuperada\033[0m\n'
echo "  Entra con los usuarios y contraseñas de la copia."
echo "  Si los archivos estaban en un NAS o S3: Ajustes → 🗄️ Almacén de archivos → Probar."
