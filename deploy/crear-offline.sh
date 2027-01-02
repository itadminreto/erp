#!/usr/bin/env bash
# Crea el paquete «sin Internet» del ERP: todo lo que instalar.sh descargaría, para un servidor Ubuntu 24.04 (x86_64)
# que no tiene salida a Internet al instalar.
#   apt/        paquetes de Ubuntu (MariaDB, Nginx, git, Python…) con todas sus dependencias, como repositorio local
#   node-v22…   Node.js oficial de nodejs.org (comprobado con su SHA-256)
#   npm-cache/  dependencias de la aplicación (npm ci --offline)
#   pip/        librerías del lector de documentos (OCR) para Python 3.12
# instalar.sh lo usa solo si está en /opt/erp-offline y el servidor no llega a Internet (o con OFFLINE=1).
# crear-iso.sh lo mete dentro de la ISO.
#
# Uso (en un Ubuntu o Debian CON Internet; no hace falta root):
#   bash deploy/crear-offline.sh [carpeta-destino]      → erp-offline-FECHA.tar.gz (unos 300 MB)
#   bash deploy/crear-offline.sh --carpeta DIR           → deja la carpeta sin comprimir (lo usa crear-iso.sh)
# En el servidor:  sudo tar xzf erp-offline-*.tar.gz -C /opt   (junto a /opt/erp) y luego instalar.sh como siempre.
set -euo pipefail
trap 'echo "[error] crear-offline.sh: falló la línea $LINENO: $BASH_COMMAND" >&2' ERR
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CODENAME=noble          # Ubuntu 24.04
PYVER=3.12              # Python de Ubuntu 24.04
NODE_WANT=22
# Lo que instalan instalar.sh, node-instalar.sh, ocr-instalar.sh y almacen-sistema.sh (con sus dependencias)
PKGS=(ca-certificates curl gnupg git rsync openssh-client xz-utils mariadb-server mariadb-client nginx
      python3 python3-venv cifs-utils nfs-common)
# Y lo que trae Ubuntu Server de serie, en su última versión: si instalar algo obliga a actualizar un paquete del
# sistema (p. ej. python3.12), apt encuentra aquí sus compañeros y actualiza en lugar de desinstalar (vim, ubuntu-server…)
BASE=(ubuntu-server ubuntu-server-minimal ubuntu-minimal ubuntu-standard openssh-server libpython3.12t64)

die() { printf '\033[1;31m[error] %s\033[0m\n' "$*" >&2; exit 1; }
log() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

DEST="$PWD"; CARPETA=""; KEYRING="${KEYRING:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --carpeta) CARPETA="${2:-}"; shift 2 ;;
    --keyring) KEYRING="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    -*) die "Opción desconocida: $1" ;;
    *) DEST="$1"; shift ;;
  esac
done
for c in apt-get dpkg-deb curl python3 sha256sum xz; do command -v "$c" >/dev/null || die "Falta $c (hace falta un Ubuntu o Debian con apt, curl, python3 y xz-utils)"; done
python3 -c 'import venv, ensurepip' 2>/dev/null || die "Falta python3-venv (sudo apt install python3-venv)"
[[ "$(uname -m)" == x86_64 ]] || die "Hay que crearlo en un equipo x86_64 (como el servidor)"
if [[ -z "$KEYRING" ]]; then
  KEYRING=/usr/share/keyrings/ubuntu-archive-keyring.gpg
  [[ -r "$KEYRING" ]] || die "Falta la clave del archivo de Ubuntu ($KEYRING): en Debian, sudo apt install ubuntu-keyring (o pásala con --keyring)"
fi

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
OUT="${CARPETA:-$WORK/erp-offline}"
[[ -n "$CARPETA" ]] && rm -rf "$OUT"
mkdir -p "$OUT"/{apt,pip}

# ---------- paquetes de Ubuntu (resolución completa: como si el servidor no tuviera nada instalado) ----------
log "Paquetes de Ubuntu 24.04 ($CODENAME) con sus dependencias"
R="$WORK/apt"; mkdir -p "$R"/{lists/partial,archives/partial,prefs.d,trusted.d}; : > "$R/status"
{
  for s in "$CODENAME" "$CODENAME-updates"; do echo "deb [signed-by=$KEYRING] http://archive.ubuntu.com/ubuntu $s main restricted universe"; done
  echo "deb [signed-by=$KEYRING] http://security.ubuntu.com/ubuntu $CODENAME-security main restricted universe"
} > "$R/sources.list"
cat > "$R/apt.conf" <<EOF
Dir::State "$R"; Dir::State::Lists "$R/lists"; Dir::State::status "$R/status";
Dir::Cache "$R"; Dir::Cache::Archives "$R/archives";
Dir::Etc::SourceList "$R/sources.list"; Dir::Etc::SourceParts "$R/none";
Dir::Etc::Preferences "$R/none"; Dir::Etc::PreferencesParts "$R/prefs.d"; Dir::Etc::TrustedParts "$R/trusted.d";
APT::Architecture "amd64"; APT::Architectures { "amd64"; }; APT::Install-Recommends "true";
APT::Sandbox::User "root";
EOF
APT_CONFIG="$R/apt.conf" apt-get -q update >/dev/null || die "No puedo leer el archivo de Ubuntu (¿sin Internet?)"
APT_CONFIG="$R/apt.conf" apt-get -q -y --download-only install "${PKGS[@]}" "${BASE[@]}" >/dev/null || die "No se han podido descargar los paquetes de Ubuntu"
mv "$R"/archives/*.deb "$OUT/apt/"
# índice del repositorio local (sin dpkg-dev: con dpkg-deb)
(
  cd "$OUT/apt"
  for d in *.deb; do
    dpkg-deb -f "$d"
    echo "Filename: ./$d"
    echo "Size: $(stat -c %s "$d")"
    echo "SHA256: $(sha256sum "$d" | cut -d' ' -f1)"
    echo
  done > Packages
)
echo "  ✔ $(ls "$OUT"/apt/*.deb | wc -l) paquetes ($(du -sh "$OUT/apt" | cut -f1))"

# ---------- Node.js ----------
log "Node.js $NODE_WANT (nodejs.org)"
NODE_BASE="https://nodejs.org/dist/latest-v$NODE_WANT.x"
curl -fsSL --retry 3 "$NODE_BASE/SHASUMS256.txt" -o "$WORK/SHASUMS256.txt" || die "No puedo leer $NODE_BASE/SHASUMS256.txt"
NODE_FILE="$(grep -oE "node-v$NODE_WANT\.[0-9]+\.[0-9]+-linux-x64\.tar\.xz" "$WORK/SHASUMS256.txt" | head -1)"
[[ -n "$NODE_FILE" ]] || die "No encuentro Node.js $NODE_WANT para Linux x64"
curl -fsSL --retry 3 "$NODE_BASE/$NODE_FILE" -o "$OUT/$NODE_FILE"
(cd "$OUT" && grep " $NODE_FILE\$" "$WORK/SHASUMS256.txt" | sha256sum -c --status) || die "El SHA-256 de $NODE_FILE no coincide"
echo "  ✔ $NODE_FILE"

# ---------- dependencias de la aplicación (caché de npm) ----------
log "Dependencias de la aplicación (npm)"
mkdir -p "$WORK/node" "$WORK/app"
tar -xJf "$OUT/$NODE_FILE" -C "$WORK/node" --strip-components=1
cp "$APP_DIR/package.json" "$APP_DIR/package-lock.json" "$WORK/app/"
(cd "$WORK/app" && PATH="$WORK/node/bin:$PATH" npm ci --omit=dev --no-audit --no-fund --ignore-scripts --loglevel=error --cache "$OUT/npm-cache" >/dev/null) \
  || die "npm ci ha fallado"
rm -rf "$OUT/npm-cache/_logs" "$OUT/npm-cache/_update-notifier-last-checked"
echo "  ✔ caché de npm ($(du -sh "$OUT/npm-cache" | cut -f1))"

# ---------- lector de documentos (Python 3.12, manylinux x86_64) ----------
log "Librerías del lector de documentos (Python $PYVER)"
python3 -m venv "$WORK/pyv" >/dev/null
"$WORK/pyv/bin/pip" -q download --disable-pip-version-check --only-binary=:all: \
  --platform manylinux2014_x86_64 --platform manylinux_2_17_x86_64 --platform manylinux_2_27_x86_64 --platform manylinux_2_28_x86_64 \
  --python-version "$PYVER" --implementation cp --abi "cp${PYVER/./}" --abi abi3 --abi none \
  -r "$APP_DIR/ocr/requirements.txt" -d "$OUT/pip" || die "No se han podido descargar las librerías del OCR"
echo "  ✔ $(ls "$OUT"/pip | wc -l) librerías ($(du -sh "$OUT/pip" | cut -f1))"

cat > "$OUT/VERSION" <<EOF
# Paquete sin Internet del ERP (deploy/crear-offline.sh)
CREADO=$(date +%Y-%m-%d)
UBUNTU=$CODENAME
ARQUITECTURA=amd64
NODE=$NODE_FILE
COMMIT=$(git -C "$APP_DIR" rev-parse --short HEAD 2>/dev/null || echo desconocido)
PAQUETES=${PKGS[*]}
EOF

if [[ -n "$CARPETA" ]]; then
  echo; echo "✔ Paquete sin Internet en $OUT ($(du -sh "$OUT" | cut -f1))"
else
  mkdir -p "$DEST"
  F="$(cd "$DEST" && pwd)/erp-offline-$(date +%Y%m%d).tar.gz"
  tar -czf "$F" -C "$WORK" erp-offline
  echo; echo "✔ Paquete sin Internet: $F ($(du -h "$F" | cut -f1))"
  echo "  En el servidor: sudo tar xzf $(basename "$F") -C /opt   y después instalar.sh como siempre."
fi
