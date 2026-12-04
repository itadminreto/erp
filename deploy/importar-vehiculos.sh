#!/usr/bin/env bash
# Carga el maestro de vehículos del antiguo programa (exportación .xls de Delphi / SQL Server).
# Por defecto SOLO SIMULA. Uso:
#   sudo bash /opt/erp/deploy/importar-vehiculos.sh /ruta/vehiculos.xls [--empresa "Nombre"] [--crear-centros] [--ejecutar]
set -euo pipefail
trap 'echo "[error] importar-vehiculos.sh: falló la línea $LINENO: $BASH_COMMAND" >&2' ERR
# con «su» (sin el guion) o algunos «sudo», PATH no trae /usr/sbin (useradd, visudo…): se completa
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ -f /etc/erp/erp.env ]; then set -a; . /etc/erp/erp.env; set +a; fi
cd "$APP_DIR"
exec node scripts/importar-vehiculos-delphi.js "$@"
