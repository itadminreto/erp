#!/usr/bin/env bash
# Primer arranque de un servidor instalado con la ISO del ERP (deploy/crear-iso.sh): instala el ERP con instalar.sh.
# Lo lanza erp-primer-arranque.service una sola vez; si falla (p. ej. sin Internet), se reintenta en el siguiente
# arranque o a mano:  sudo systemctl start erp-primer-arranque
# Deja el resumen (con la contraseña inicial del administrador) en /root/ERP-INSTALACION.txt (solo root).
set -uo pipefail
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
LOG=/var/log/erp-instalacion.log
RESUMEN=/root/ERP-INSTALACION.txt
HECHO=/var/lib/erp-iso/instalado
CONF=/etc/erp-iso.env
APP_DIR=/opt/erp

[[ -f "$LOG" ]] || install -m 0600 /dev/null "$LOG"   # llevará la contraseña inicial: solo root
say() { echo "[ERP] $*"; echo "[ERP] $*" >> "$LOG"; }
aviso() { # mensaje en la pantalla de inicio de sesión (consola) y al entrar por SSH
  install -d /etc/issue.d
  printf '\n%s\n\n' "$1" > /etc/issue.d/erp.issue
  printf '\n%s\n\n' "$1" > /etc/motd
}

ERP_NOMBRES=""; ERP_ADMIN_EMAIL="admin@erp.local"
# shellcheck source=/dev/null
[[ -f "$CONF" ]] && . "$CONF"

say "Instalando el ERP (primer arranque). Puede tardar 10-20 minutos; el detalle queda en $LOG"
aviso "ERP: instalándose (primer arranque). Progreso: sudo tail -f $LOG"

# red: la IP del servidor y, si la hay, salida a Internet (hasta 5 minutos; con el paquete sin Internet de la ISO,
# /opt/erp-offline, basta 1 minuto: si no hay Internet, se instala con él)
IP=""; ESPERA=60; [[ -f /opt/erp-offline/apt/Packages ]] && ESPERA=12
for _ in $(seq 1 "$ESPERA"); do
  IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}' | head -1)"
  [[ -n "$IP" ]] && getent hosts archive.ubuntu.com >/dev/null 2>&1 && break
  sleep 5
done
# red aislada (sin puerta de enlace): la primera IP de la red local
[[ -n "$IP" ]] || IP="$(ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1)"
if [[ -z "$IP" ]]; then
  say "Sin red: no se puede instalar."
  aviso "ERP: NO instalado (sin red). Revisa la red (sudo nano /etc/netplan/*.yaml; sudo netplan apply) y ejecuta: sudo systemctl start erp-primer-arranque"
  exit 1
fi

# el nombre (si se dio al crear la ISO) va primero: es el que se usará con HTTPS; la IP también responde
SERVER_NAME="$(echo "$ERP_NOMBRES $IP" | xargs)"
say "Dirección: $SERVER_NAME · administrador: $ERP_ADMIN_EMAIL"
SERVER_NAME="$SERVER_NAME" ADMIN_EMAIL="$ERP_ADMIN_EMAIL" GITHUB=0 \
  bash "$APP_DIR/deploy/instalar.sh" </dev/null 2>&1 | tee /root/.erp-instalacion-ultima.log
RC=${PIPESTATUS[0]}
cat /root/.erp-instalacion-ultima.log >> "$LOG"

if (( RC != 0 )); then
  say "La instalación ha fallado (código $RC)."
  aviso "ERP: la instalación ha FALLADO. Mira el final de $LOG (sudo tail -50 $LOG) y reinténtalo con: sudo systemctl start erp-primer-arranque"
  exit 1
fi

# resumen sin colores, solo para root (lleva la contraseña inicial, que no se vuelve a mostrar)
umask 077
{
  echo "ERP instalado el $(date '+%d/%m/%Y %H:%M') en $(hostname) ($IP)"
  echo
  sed -n '/Instalación completada/,$p' /root/.erp-instalacion-ultima.log | sed -E 's/\x1b\[[0-9;]*m//g'
  echo
  echo "Siguientes pasos (manual de instalación, /opt/erp/docs/MANUAL-INSTALACION.md):"
  echo "  1. Entra en http://$IP con el usuario y la contraseña de arriba y cámbiala."
  echo "  2. Acceso a GitHub para actualizar:  sudo bash /opt/erp/deploy/github-clave.sh"
  D="${ERP_NOMBRES%% *}"; [[ -z "$D" || "$D" =~ ^[0-9.]+$ ]] && D=erp.midominio.org
  echo "  3. HTTPS (si tienes dominio):        sudo bash /opt/erp/deploy/https.sh --dominio $D --dns arsys --email ..."
  echo
  echo "Cuando hayas entrado y cambiado la contraseña, borra este archivo:  sudo rm $RESUMEN"
} > "$RESUMEN"
chmod 0600 "$RESUMEN"
rm -f /root/.erp-instalacion-ultima.log

install -d /var/lib/erp-iso; touch "$HECHO"
systemctl disable erp-primer-arranque.service >/dev/null 2>&1 || true
aviso "ERP instalado: http://$IP
Usuario y contraseña inicial:  sudo cat $RESUMEN"
say "Listo. Usuario y contraseña inicial en $RESUMEN"
