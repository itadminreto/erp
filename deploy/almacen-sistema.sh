#!/usr/bin/env bash
# Prepara el sistema para los almacenes de archivos en carpetas de red (SMB/CIFS y NFS) y en otros discos.
# Lo ejecutan instalar.sh y actualizar.sh (se puede volver a ejecutar sin problema):
#   - instala cifs-utils y nfs-common (para montar carpetas de Windows/NAS)
#   - cola de peticiones de montaje: la aplicación (sin permisos de root) deja la petición en
#     /var/lib/erp-montaje/peticiones y la unidad erp-almacen.path lanza deploy/almacen-montar.js como root
#   - el servicio erp puede escribir en /mnt, /srv y /media (discos y carpetas de red de los almacenes)
set -euo pipefail
trap 'echo "[error] almacen-sistema.sh: falló la línea $LINENO: $BASH_COMMAND" >&2' ERR
# con «su» (sin el guion) o algunos «sudo», PATH no trae /usr/sbin (useradd, visudo…): se completa
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
[[ $EUID -eq 0 ]] || { echo "Ejecuta como root: sudo bash deploy/almacen-sistema.sh" >&2; exit 1; }
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SVC_USER="${SVC_USER:-erp}"
SERVICE="${SERVICE:-erp}"
QUEUE=/var/lib/erp-montaje
HELPER="$APP_DIR/deploy/almacen-montar.js"
NODE="$(command -v node)"

id -u "$SVC_USER" >/dev/null 2>&1 || { echo "[aviso] No existe el usuario $SVC_USER: ejecuta antes instalar.sh" >&2; exit 0; }

# ---------- paquetes para montar carpetas de red ----------
NEED=()
command -v mount.cifs >/dev/null 2>&1 || [[ -x /sbin/mount.cifs ]] || NEED+=(cifs-utils)
command -v mount.nfs >/dev/null 2>&1 || [[ -x /sbin/mount.nfs ]] || NEED+=(nfs-common)
if (( ${#NEED[@]} )); then
  echo "Instalando ${NEED[*]} (carpetas de red SMB/NFS)"
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q "${NEED[@]}" </dev/null >/dev/null || echo "[aviso] No se ha podido instalar ${NEED[*]}: las carpetas de red no se podrán montar" >&2
fi

# ---------- cola de peticiones de montaje ----------
# montaje/ y resultados/ son de root (la aplicación no puede colar enlaces); peticiones/ es del servicio
install -d -m 0755 -o root -g root "$QUEUE"
install -d -m 0700 -o "$SVC_USER" -g "$SVC_USER" "$QUEUE/peticiones"
install -d -m 0750 -o root -g "$SVC_USER" "$QUEUE/resultados"
install -d -m 0755 -o root -g root /mnt/erp
# el ayudante se ejecuta como root: solo root puede cambiarlo
chown root:root "$HELPER"; chmod 0755 "$HELPER"
if [[ "$(stat -c %U "$APP_DIR")" != "root" ]] || [[ -n "$(find "$APP_DIR" "$APP_DIR/deploy" -maxdepth 0 -perm /022 2>/dev/null)" ]]; then
  echo "[aviso] $APP_DIR debería ser de root y no escribible por otros (el ayudante de montaje se ejecuta como root)" >&2
fi

cat > /etc/systemd/system/erp-almacen.service <<UNIT
[Unit]
Description=ERP - monta las carpetas de red de los almacenes de archivos

[Service]
Type=oneshot
Environment=ERP_SVC_USER=$SVC_USER
ExecStart=$NODE $HELPER --cola $QUEUE
UNIT
cat > /etc/systemd/system/erp-almacen.path <<UNIT
[Unit]
Description=ERP - peticiones de montaje de los almacenes de archivos

[Path]
PathExistsGlob=$QUEUE/peticiones/*.json
Unit=erp-almacen.service

[Install]
WantedBy=multi-user.target
UNIT

# ---------- el servicio puede escribir en los almacenes ----------
install -d "/etc/systemd/system/$SERVICE.service.d"
cat > "/etc/systemd/system/$SERVICE.service.d/almacen.conf" <<UNIT
# Generado por deploy/almacen-sistema.sh: almacenes de archivos (carpetas de red y otros discos)
[Service]
Environment=ERP_MOUNT_QUEUE=$QUEUE
ReadWritePaths=$QUEUE/peticiones -/mnt -/srv -/media
UNIT

systemctl daemon-reload
systemctl enable --now erp-almacen.path >/dev/null 2>&1 || echo "[aviso] No se ha podido activar erp-almacen.path" >&2
echo "✔ Almacenes de archivos: listo para montar carpetas de red (SMB/NFS)"
