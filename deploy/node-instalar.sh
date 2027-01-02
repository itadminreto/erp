#!/usr/bin/env bash
# Instala Node.js 22 (o deja el que haya si es 20 o superior) de la forma que funcione en este servidor:
#   1) un paquete descargado a mano (sin Internet):  NODE_TARBALL=/root/node-v22.x.x-linux-x64.tar.gz
#      (o un node-v2*-linux-*.tar.gz / .tar.xz que esté en /root, /tmp, /opt o junto a la aplicación)
#   2) el repositorio oficial NodeSource (apt; se actualiza con el sistema)
#   3) los binarios oficiales de nodejs.org (cualquier Linux x64 / arm64 / armv7), comprobados con su SHA-256
# Todas las descargas tienen tiempo máximo (nunca se queda colgado) y, si IPv6 no funciona, se usa IPv4.
# Lo usa instalar.sh; también se puede ejecutar solo:  sudo bash deploy/node-instalar.sh
set -euo pipefail
trap 'echo "[error] node-instalar.sh: falló la línea $LINENO: $BASH_COMMAND" >&2' ERR
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
export DEBIAN_FRONTEND=noninteractive
# sin preguntas al terminar apt (needrestart de Ubuntu: «¿qué servicios reinicio?») ni con los ficheros de configuración
export NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1 UCF_FORCE_CONFOLD=1
[[ $EUID -eq 0 ]] || { echo "Ejecuta como root: sudo bash deploy/node-instalar.sh" >&2; exit 1; }
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_WANT="${NODE_WANT:-22}"
NODE_MIN="${NODE_MIN:-20}"

say()  { printf '    %s\n' "$*"; }
warn() { printf '\033[1;33m[aviso] %s\033[0m\n' "$*"; }
node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
have_node() { hash -r; command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 && (( $(node_major) >= NODE_MIN )); }

if have_node; then say "Node.js $(node -v) ya instalado"; exit 0; fi

# ---------- red: tiempos máximos e IPv4 si IPv6 no va ----------
CURL_IP=()
if ! curl -fsS -o /dev/null --connect-timeout 8 --max-time 15 https://nodejs.org/dist/index.json 2>/dev/null \
  && curl -4 -fsS -o /dev/null --connect-timeout 8 --max-time 15 https://nodejs.org/dist/index.json 2>/dev/null; then
  warn "La conexión por IPv6 no funciona en este servidor: se usa IPv4"
  CURL_IP=(-4)
fi
fetch() { curl ${CURL_IP[@]+"${CURL_IP[@]}"} -fsSL --connect-timeout 15 --max-time "${FETCH_MAX:-600}" --retry 2 --retry-delay 3 "$@"; }
APT_OPTS=(-o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 -o Acquire::Retries=2 -o Dpkg::Options::=--force-confold)
[[ ${#CURL_IP[@]} -gt 0 ]] && APT_OPTS+=(-o Acquire::ForceIPv4=true)
apt_q() { timeout --foreground 900 apt-get "${APT_OPTS[@]}" -y -q "$@" </dev/null; }

# ---------- binarios oficiales (tarball) en /usr/local ----------
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) NARCH=x64 ;;
  aarch64|arm64) NARCH=arm64 ;;
  armv7l|armv7*) NARCH=armv7l ;;
  ppc64le) NARCH=ppc64le ;;
  s390x) NARCH=s390x ;;
  *) NARCH="" ;;
esac
install_tarball() { # $1 = archivo .tar.gz / .tar.xz de nodejs.org
  local f="$1" dir name
  case "$f" in *.tar.xz) command -v xz >/dev/null 2>&1 || { command -v apt-get >/dev/null 2>&1 && apt_q install xz-utils >/dev/null 2>&1; } ;; esac
  name="$(tar -tf "$f" 2>/dev/null | head -1 | cut -d/ -f1)"
  [[ "$name" == node-v* ]] || { warn "$f no parece un Node.js de nodejs.org"; return 1; }
  dir=/usr/local/lib/nodejs
  install -d "$dir"
  rm -rf "${dir:?}/$name"
  tar -xf "$f" -C "$dir" || return 1
  for b in node npm npx corepack; do [[ -e "$dir/$name/bin/$b" ]] && ln -sfn "$dir/$name/bin/$b" "/usr/local/bin/$b"; done
  hash -r
  say "Node.js instalado en $dir/$name"
}

# 1) paquete descargado a mano
TB="${NODE_TARBALL:-}"
if [[ -z "$TB" ]]; then
  TB="$(ls -1t /root/node-v2*-linux-*.tar.* /tmp/node-v2*-linux-*.tar.* /opt/node-v2*-linux-*.tar.* "$APP_DIR"/../node-v2*-linux-*.tar.* 2>/dev/null | head -1 || true)"
fi
if [[ -n "$TB" ]]; then
  say "Usando el paquete de Node.js: $TB"
  install_tarball "$TB" || warn "No se ha podido instalar $TB"
  have_node && exit 0
fi

# 2) NodeSource (Debian / Ubuntu)
if command -v apt-get >/dev/null 2>&1 && command -v dpkg >/dev/null 2>&1; then
  say "Probando el repositorio NodeSource…"
  # el Node de Ubuntu (18) y sus paquetes chocan con el de NodeSource («trying to overwrite … libnode-dev»): se quitan
  OLD_PKGS="$(dpkg-query -W -f='${Package} ${Status}\n' nodejs libnode-dev libnode72 libnode109 npm nodejs-doc 2>/dev/null | awk '/ installed$/ {print $1}' | tr '\n' ' ' || true)" # dpkg-query falla si alguno no existe
  if [[ -n "$OLD_PKGS" ]] && ! apt-cache policy nodejs 2>/dev/null | grep '\*\*\*.*nodesource' >/dev/null; then
    warn "Quitando el Node.js antiguo del sistema: $OLD_PKGS"
    apt_q remove $OLD_PKGS || true
    apt_q autoremove || true
  fi
  install -d -m 0755 /etc/apt/keyrings
  KEY="$(mktemp)"
  if FETCH_MAX=60 fetch https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o "$KEY" \
    && gpg --batch --yes --dearmor -o /etc/apt/keyrings/nodesource.gpg < "$KEY"; then
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_WANT}.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
    printf 'Package: nodejs\nPin: origin deb.nodesource.com\nPin-Priority: 600\n' > /etc/apt/preferences.d/nodesource
    if apt_q update && { apt_q install nodejs || { apt_q -f install || true; apt_q install nodejs; }; }; then :; fi
  else
    warn "No se puede descargar de deb.nodesource.com"
  fi
  rm -f "$KEY"
  if have_node; then exit 0; fi
  # no ha ido: se quita el repositorio para que no estorbe a los siguientes apt-get
  warn "NodeSource no ha funcionado: se prueba con los binarios oficiales de nodejs.org"
  rm -f /etc/apt/sources.list.d/nodesource.list /etc/apt/preferences.d/nodesource
fi

# 3) binarios oficiales de nodejs.org
if [[ -n "$NARCH" ]]; then
  BASE="https://nodejs.org/dist/latest-v${NODE_WANT}.x"
  WORK="$(mktemp -d)"
  if FETCH_MAX=60 fetch "$BASE/SHASUMS256.txt" -o "$WORK/SHASUMS256.txt"; then
    FILE="$(grep -oE "node-v[0-9.]+-linux-${NARCH}\.tar\.gz" "$WORK/SHASUMS256.txt" | head -1 || true)"
    if [[ -n "$FILE" ]]; then
      say "Descargando $FILE…"
      if fetch "$BASE/$FILE" -o "$WORK/$FILE" && (cd "$WORK" && grep " $FILE\$" SHASUMS256.txt | sha256sum -c --status); then
        install_tarball "$WORK/$FILE" || true
      else warn "La descarga de $FILE ha fallado o no coincide su SHA-256"; fi
    fi
  else warn "No se puede descargar de nodejs.org"; fi
  rm -rf "$WORK"
  have_node && exit 0
else
  warn "Arquitectura $ARCH sin binarios oficiales de Node.js"
fi

# 4) el Node.js de la distribución, si es lo bastante nuevo
if command -v apt-get >/dev/null 2>&1; then apt_q install nodejs npm >/dev/null 2>&1 || true
elif command -v dnf >/dev/null 2>&1; then timeout --foreground 900 dnf -y module install "nodejs:${NODE_WANT}" >/dev/null 2>&1 || timeout --foreground 900 dnf -y install nodejs npm >/dev/null 2>&1 || true
elif command -v yum >/dev/null 2>&1; then timeout --foreground 900 yum -y install nodejs npm >/dev/null 2>&1 || true
elif command -v zypper >/dev/null 2>&1; then timeout --foreground 900 zypper -n install nodejs22 npm22 >/dev/null 2>&1 || true
fi
have_node && exit 0

cat >&2 <<EOF
[error] No se ha podido instalar Node.js ${NODE_MIN} o superior (¿el servidor no tiene salida a Internet o hay un proxy?).
  Compruébalo:   curl -I https://nodejs.org     y     curl -I https://deb.nodesource.com
  Sin Internet:  descarga en otro equipo node-v${NODE_WANT}.x.x-linux-${NARCH:-x64}.tar.gz de https://nodejs.org/dist/latest-v${NODE_WANT}.x/
                 cópialo a /root del servidor y vuelve a ejecutar el instalador (lo usa solo).
  Con proxy:     export https_proxy=http://proxy:puerto http_proxy=http://proxy:puerto  y vuelve a ejecutarlo.
EOF
exit 1
