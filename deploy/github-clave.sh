#!/usr/bin/env bash
# Prepara el acceso de este servidor al repositorio de GitHub (para actualizar con actualizar.sh):
# genera una clave de despliegue (solo lectura), la muestra para darla de alta en GitHub y comprueba que funciona.
#   sudo bash deploy/github-clave.sh            (lo ejecuta instalar.sh al terminar)
#   sudo bash deploy/github-clave.sh --nueva    (otra clave, p. ej. si se ha perdido)
set -euo pipefail
trap 'echo "[error] github-clave.sh: falló la línea $LINENO: $BASH_COMMAND" >&2' ERR
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
[[ $EUID -eq 0 ]] || { echo "Ejecuta como root: sudo bash deploy/github-clave.sh" >&2; exit 1; }
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OWNER=itadminreto
REPO=erp
SSH_URL="git@github.com:$OWNER/$REPO.git"
KEY=/root/.ssh/erp_deploy
BRANCH="$(git -C "$APP_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)"

command -v ssh-keygen >/dev/null || { DEBIAN_FRONTEND=noninteractive apt-get install -y -q openssh-client </dev/null >/dev/null; }
install -d -m 0700 /root/.ssh
if [[ "${1:-}" == "--nueva" ]]; then rm -f "$KEY" "$KEY.pub"; fi
[[ -f "$KEY" ]] || ssh-keygen -q -t ed25519 -N "" -C "erp-$(hostname)" -f "$KEY"
touch /root/.ssh/config; chmod 0600 /root/.ssh/config
if ! grep -q "IdentityFile $KEY" /root/.ssh/config; then
  cat >> /root/.ssh/config <<CFG

# ERP: clave de despliegue (solo lectura) para github.com/$OWNER/$REPO
Host github.com
  HostName github.com
  User git
  IdentityFile $KEY
  IdentitiesOnly yes
  StrictHostKeyChecking accept-new
CFG
fi
# el código apunta al repositorio por SSH (con la clave), en la rama instalada
if [[ -d "$APP_DIR/.git" ]]; then
  git -C "$APP_DIR" remote get-url origin >/dev/null 2>&1 && git -C "$APP_DIR" remote set-url origin "$SSH_URL" || git -C "$APP_DIR" remote add origin "$SSH_URL"
  git config --global --add safe.directory "$APP_DIR" 2>/dev/null || true
fi

test_access() { ssh -o BatchMode=yes -o ConnectTimeout=10 -T git@github.com 2>&1 | grep "successfully authenticated" >/dev/null; }

B='\033[1m'; G='\033[1;32m'; Y='\033[1;33m'; N='\033[0m'
if test_access; then
  printf "\n${G}✔ GitHub: este servidor ya tiene acceso a %s/%s${N}\n" "$OWNER" "$REPO"
  echo "  Rama: $BRANCH · actualizar: sudo bash $APP_DIR/deploy/actualizar.sh"
  exit 0
fi

printf "\n${B}================ GitHub: acceso para actualizar ================${N}\n"
echo "  Cuenta:       $OWNER"
echo "  Repositorio:  https://github.com/$OWNER/$REPO"
echo "  Rama:         $BRANCH"
echo "  Servidor:     $(hostname)"
echo
echo "  1) Abre esta dirección (con la cuenta $OWNER):"
printf "     ${B}https://github.com/%s/%s/settings/keys/new${N}\n" "$OWNER" "$REPO"
echo "  2) Title:  erp-$(hostname)"
echo "  3) Key:    copia la línea completa de abajo (empieza por ssh-ed25519)"
echo
printf "${Y}%s${N}\n" "$(cat "$KEY.pub")"
echo
echo "  4) NO marques «Allow write access» y pulsa «Add key»."
printf "${B}================================================================${N}\n"

if [[ -t 0 ]]; then
  read -r -p "Cuando la hayas añadido pulsa Intro (o escribe «luego» para hacerlo más tarde): " R
  if [[ "$R" != "luego" ]]; then
    for _ in 1 2 3; do
      if test_access; then
        printf "${G}✔ Acceso correcto${N}\n"
        [[ -d "$APP_DIR/.git" ]] && git -C "$APP_DIR" fetch -q origin "$BRANCH" && echo "  Repositorio comprobado: rama $BRANCH al día para actualizar"
        exit 0
      fi
      read -r -p "Aún no hay acceso (¿añadida en el repositorio $OWNER/$REPO?). Intro para reintentar: " _
    done
  fi
fi
echo "Cuando la hayas añadido, compruébalo con:  sudo bash $APP_DIR/deploy/github-clave.sh"
