#!/usr/bin/env bash
# Copia COMPLETA del ERP en un solo archivo, para recuperar todo en un servidor nuevo:
#   base de datos + configuración (claves, APP_SECRET) + almacén de archivos en este disco (escaneos, PDF, fotos)
#
#   sudo bash deploy/copia-completa.sh                       → /var/backups/erp/erp-copia-completa_FECHA.tar
#   sudo bash deploy/copia-completa.sh /media/usb             → en otra carpeta (disco USB, NAS montado…)
#   sudo bash deploy/copia-completa.sh --sin-archivos         → sin los archivos (si están en un NAS o S3 con su propia copia)
#
# Se recupera en un servidor recién instalado con:  sudo bash deploy/restaurar.sh erp-copia-completa_FECHA.tar
# ¡Lleva las claves de la aplicación! Guárdala en un sitio seguro.
set -euo pipefail
trap 'echo "[error] copia-completa.sh: falló la línea $LINENO: $BASH_COMMAND" >&2' ERR
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
[[ $EUID -eq 0 ]] || { echo "Ejecuta como root: sudo bash deploy/copia-completa.sh" >&2; exit 1; }
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE=/etc/erp/erp.env
[[ -f "$ENV_FILE" ]] || { echo "No encuentro $ENV_FILE: ¿está instalado el ERP?" >&2; exit 1; }

DEST=/var/backups/erp; WITH_FILES=1
for a in "$@"; do
  case "$a" in
    --sin-archivos) WITH_FILES=0 ;;
    -*) echo "Opción desconocida: $a" >&2; exit 2 ;;
    *) DEST="$a" ;;
  esac
done
val() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2-; }
DB_NAME="$(val DB_NAME)"; DB_NAME="${DB_NAME:-erp}"
DATA_DIR="$(val DATA_DIR)"; DATA_DIR="${DATA_DIR:-/var/lib/erp}"
STAMP="$(date +%F_%H%M)"
umask 077
install -d -m 0700 "$DEST"
WORK="$(mktemp -d "$DEST/.copia-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

echo "==> Base de datos ($DB_NAME)"
mariadb-dump --single-transaction --quick --routines --triggers --max-allowed-packet=256M "$DB_NAME" | gzip > "$WORK/base-de-datos.sql.gz"
echo "==> Configuración y claves"
cp "$ENV_FILE" "$WORK/erp.env"
cat > "$WORK/LEEME.txt" <<TXT
Copia completa del ERP
  Fecha:     $(date '+%F %T')
  Servidor:  $(hostname)
  Versión:   $(git -C "$APP_DIR" log -1 --format='%h %s' 2>/dev/null || node -p "require('$APP_DIR/package.json').version")
  Archivos:  $([[ $WITH_FILES == 1 ]] && echo "incluidos (almacén en el disco de este servidor)" || echo "NO incluidos")
Para recuperarla en un servidor nuevo (después de instalar):
  sudo bash /opt/erp/deploy/restaurar.sh $(basename "$DEST")/erp-copia-completa_$STAMP.tar
Contiene las claves de la aplicación (erp.env): guárdala en un sitio seguro.
TXT

OUT="$DEST/erp-copia-completa_$STAMP.tar"
if (( WITH_FILES )) && [[ -d "$DATA_DIR/archivos" ]]; then
  N="$(find "$DATA_DIR/archivos" -type f | wc -l)"
  echo "==> Archivos del almacén: $N ($(du -sh "$DATA_DIR/archivos" | cut -f1)) — puede tardar"
  # los archivos (PDF, JPG) ya van comprimidos: se guardan tal cual
  tar -cf "$OUT.part" -C "$WORK" base-de-datos.sql.gz erp.env LEEME.txt -C "$DATA_DIR" archivos
else
  tar -cf "$OUT.part" -C "$WORK" base-de-datos.sql.gz erp.env LEEME.txt
fi
mv "$OUT.part" "$OUT"
chmod 0600 "$OUT"
echo "✔ Copia completa: $OUT ($(du -h "$OUT" | cut -f1))"
