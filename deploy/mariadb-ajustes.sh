#!/usr/bin/env bash
# Ajusta MariaDB al servidor: memoria para datos según la RAM, tamaño de paquetes (fotos y PDF grandes),
# registro de consultas lentas… Lo ejecutan instalar.sh y actualizar.sh; se puede lanzar a mano:
#   sudo bash deploy/mariadb-ajustes.sh            (aplica y reinicia MariaDB solo si algo cambia)
#   sudo bash deploy/mariadb-ajustes.sh --ver      (solo muestra lo que pondría)
# Para fijar la memoria a mano:   sudo ERP_DB_POOL=8G bash deploy/mariadb-ajustes.sh
# Cambios propios que no se toquen: /etc/mysql/mariadb.conf.d/91-erp-local.cnf (se lee después de este).
set -euo pipefail
trap 'echo "[error] mariadb-ajustes.sh: falló la línea $LINENO: $BASH_COMMAND" >&2' ERR
# con «su» (sin el guion) o algunos «sudo», PATH no trae /usr/sbin (useradd, visudo…): se completa
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
[[ $EUID -eq 0 ]] || { echo "Ejecuta como root: sudo bash deploy/mariadb-ajustes.sh" >&2; exit 1; }

DRY=0; [[ "${1:-}" == "--ver" ]] && DRY=1
MARK='# Generado por deploy/mariadb-ajustes.sh'
if [[ -d /etc/mysql/mariadb.conf.d ]]; then CONF=/etc/mysql/mariadb.conf.d/90-erp.cnf
elif [[ -d /etc/my.cnf.d ]]; then CONF=/etc/my.cnf.d/90-erp.cnf
else echo "[aviso] No encuentro la carpeta de configuración de MariaDB: no se ajusta" >&2; exit 0; fi

if [[ -f "$CONF" ]] && ! grep -q "^$MARK" "$CONF"; then
  echo "[aviso] $CONF lo ha cambiado alguien a mano: no se toca"; exit 0
fi

# ---------- cálculo según la RAM ----------
RAM_MB=$(( $(awk '/^MemTotal:/ {print $2}' /proc/meminfo) / 1024 ))
to_mb() { # 8G / 512M / 1024 → MB
  local v="${1^^}"
  case "$v" in *G) echo $(( ${v%G} * 1024 ));; *M) echo "${v%M}";; *) echo "$v";; esac
}
if [[ -n "${ERP_DB_POOL:-}" ]]; then
  POOL=$(to_mb "$ERP_DB_POOL")
elif (( RAM_MB <= 2048 )); then POOL=256
elif (( RAM_MB <= 4096 )); then POOL=$(( RAM_MB * 40 / 100 ))
elif (( RAM_MB <= 16384 )); then POOL=$(( RAM_MB * 50 / 100 ))
else POOL=$(( RAM_MB * 60 / 100 ))
fi
# la aplicación (Node) y el sistema necesitan su parte: al menos 2 GB libres en servidores de más de 4 GB
if (( RAM_MB > 4096 && POOL > RAM_MB - 2048 )); then POOL=$(( RAM_MB - 2048 )); fi
POOL=$(( POOL / 128 * 128 )); (( POOL < 128 )) && POOL=128

LOG=$(( POOL / 4 )); (( LOG < 256 )) && LOG=256; (( LOG > 2048 )) && LOG=2048
TMP=32; (( RAM_MB >= 8192 )) && TMP=64; (( RAM_MB >= 32768 )) && TMP=128

# disco sólido (SSD/NVMe) o mecánico
DEV="$(findmnt -no SOURCE -T /var/lib/mysql 2>/dev/null || true)"
DISK="$(lsblk -no PKNAME "$DEV" 2>/dev/null | head -1 || true)"; [[ -z "$DISK" ]] && DISK="$(basename "$DEV" 2>/dev/null || true)"
IO=2000; IOMAX=4000; KIND='SSD/NVMe'
if [[ -n "$DISK" && -r "/sys/block/$DISK/queue/rotational" && "$(cat "/sys/block/$DISK/queue/rotational")" == "1" ]]; then
  # los discos de máquina virtual (virtio, Xen, VMware…) dicen ser mecánicos aunque debajo haya SSD: valor intermedio
  if [[ "$DISK" =~ ^(vd|xvd) ]] || { command -v systemd-detect-virt >/dev/null && systemd-detect-virt -q; }; then IO=1000; IOMAX=2000; KIND='disco virtual'
  else IO=200; IOMAX=400; KIND='disco mecánico'; fi
fi

NEW="$(cat <<EOF
$MARK — se recalcula al actualizar.
# Servidor: ${RAM_MB} MB de RAM, ${KIND}. Cambios propios en 91-erp-local.cnf (no se tocan).
[mysqld]
# memoria para tener en RAM los datos y los índices que más se usan
innodb_buffer_pool_size        = ${POOL}M
# diario de cambios: escrituras más fluidas con muchos usuarios a la vez
innodb_log_file_size           = ${LOG}M
innodb_log_buffer_size         = 32M
# seguridad ante cortes de luz: cada guardado queda en disco
innodb_flush_log_at_trx_commit = 1
innodb_flush_method            = O_DIRECT
innodb_io_capacity             = ${IO}
innodb_io_capacity_max         = ${IOMAX}
innodb_file_per_table          = 1
# fotos y PDF grandes (en base64 ocupan un tercio más) y restauración de copias
max_allowed_packet             = 256M
# conexiones: la aplicación usa unas pocas; margen para copias y mantenimiento
max_connections                = 200
table_open_cache               = 4000
table_definition_cache         = 2000
tmp_table_size                 = ${TMP}M
max_heap_table_size            = ${TMP}M
# consultas de más de 2 s: para saber qué mejorar cuando crezcan los datos
slow_query_log                 = 1
slow_query_log_file            = /var/log/mysql/mariadb-slow.log
long_query_time                = 2
character-set-server           = utf8mb4
collation-server               = utf8mb4_unicode_ci

[mariadb-dump]
max_allowed_packet             = 256M
[mysqldump]
max_allowed_packet             = 256M
EOF
)"

echo "MariaDB: RAM ${RAM_MB} MB (${KIND}) → memoria para datos ${POOL} MB, diario ${LOG} MB, paquetes 256 MB"
if (( DRY )); then echo "$NEW"; exit 0; fi

if [[ -f "$CONF" ]] && [[ "$(cat "$CONF")" == "$NEW" ]]; then echo "MariaDB ya estaba ajustado"; exit 0; fi

install -d -m 0755 /var/log/mysql
chown mysql:adm /var/log/mysql 2>/dev/null || chown mysql /var/log/mysql 2>/dev/null || true
OLD=""; [[ -f "$CONF" ]] && OLD="$(cat "$CONF")"
printf '%s\n' "$NEW" > "$CONF"; chmod 0644 "$CONF"

restart() { if [[ -d /run/systemd/system ]]; then systemctl restart mariadb; else service mariadb restart >/dev/null; fi; }
ok() { for _ in $(seq 1 30); do mariadb -e 'SELECT 1' >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }

echo "Reiniciando MariaDB con los ajustes nuevos…"
if restart && ok; then
  echo "✔ MariaDB ajustado ($(mariadb -N -e 'SELECT ROUND(@@innodb_buffer_pool_size/1048576)') MB para datos)"
else
  echo "[aviso] MariaDB no arranca con los ajustes nuevos: se vuelve a la configuración anterior" >&2
  if [[ -n "$OLD" ]]; then printf '%s\n' "$OLD" > "$CONF"; else rm -f "$CONF"; fi
  restart || true
  ok || { echo "[error] MariaDB sigue sin arrancar: revisa journalctl -u mariadb" >&2; exit 1; }
  exit 0
fi
