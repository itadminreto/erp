#!/usr/bin/env bash
# Crea el paquete de instalación para un servidor nuevo: una copia limpia del repositorio (con su historial .git,
# para poder actualizar después con deploy/actualizar.sh) de la rama actual, sin archivos sueltos fuera de git.
# Uso: bash deploy/crear-paquete.sh [carpeta-destino]      → erp-instalacion-FECHA-COMMIT.tar.gz
set -euo pipefail
trap 'echo "[error] crear-paquete.sh: falló la línea $LINENO: $BASH_COMMAND" >&2' ERR
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${1:-$PWD}"
mkdir -p "$DEST"; DEST="$(cd "$DEST" && pwd)"
BRANCH="$(git -C "$APP_DIR" rev-parse --abbrev-ref HEAD)"
REMOTE="$(git -C "$APP_DIR" remote get-url origin 2>/dev/null || echo git@github.com:itadminreto/erp.git)"
[[ "$REMOTE" == http* && "$REMOTE" != *github.com/* ]] && REMOTE="git@github.com:itadminreto/erp.git" # proxy local: el de GitHub
[[ -z "$(git -C "$APP_DIR" status --porcelain --untracked-files=no)" ]] || echo "Aviso: hay cambios sin confirmar (commit): el paquete lleva solo lo confirmado." >&2
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
git clone -q --branch "$BRANCH" "$APP_DIR" "$WORK/erp"
git -C "$WORK/erp" remote set-url origin "$REMOTE"
COMMIT="$(git -C "$WORK/erp" rev-parse --short HEAD)"
OUT="$DEST/erp-instalacion-$(date +%Y%m%d)-$COMMIT.tar.gz"
tar -czf "$OUT" -C "$WORK" erp
echo "✔ Paquete: $OUT"
echo "  Rama $BRANCH · versión $COMMIT · origen $REMOTE"
echo "  Instrucciones: LEEME-INSTALAR.txt (dentro del paquete, en /opt/erp)"
