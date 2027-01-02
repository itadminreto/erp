#!/usr/bin/env bash
# Crea una ISO de instalación: Ubuntu Server 24.04 (la ISO oficial, sin tocar el sistema) + el ERP.
#
# Al arrancar el servidor con ella, el instalador de Ubuntu solo pregunta la RED (pon la IP fija), el DISCO y el
# USUARIO; el idioma, el teclado (español), la zona horaria y el servidor SSH van ya puestos. En el primer arranque
# se instala el ERP solo (instalar.sh) y la pantalla de inicio de sesión dice dónde está la
# contraseña inicial del administrador (/root/ERP-INSTALACION.txt).
# Funciona SIN Internet: la ISO lleva el paquete sin Internet (deploy/crear-offline.sh: paquetes de Ubuntu, Node.js,
# dependencias de npm y del OCR). Si el servidor tiene Internet, se instala igual que siempre.
#
# Uso (en un Linux con xorriso; Ubuntu/Debian: sudo apt install xorriso):
#   bash deploy/crear-iso.sh --nombre erp.miasociacion.org --admin admin@miasociacion.org
#   bash deploy/crear-iso.sh --ubuntu ~/ubuntu-24.04.5-live-server-amd64.iso --salida ~/isos
# Opciones:
#   --ubuntu ISO     ISO oficial de Ubuntu Server 24.04 (live-server amd64). Si no se da, se descarga la última 24.04.x
#                    de releases.ubuntu.com (unos 3 GB) y se comprueba su SHA256.
#   --paquete TGZ    paquete del ERP (deploy/crear-paquete.sh). Si no se da, se crea con la versión confirmada actual.
#   --nombre "N…"    nombre(s) con los que se entrará (p. ej. erp.miasociacion.org); la IP se añade sola.
#   --admin CORREO   correo del primer administrador (por defecto admin@erp.local).
#   --salida DIR     carpeta donde dejar la ISO (por defecto, la actual).
#   --offline DIR    usar un paquete sin Internet ya creado (carpeta erp-offline o erp-offline-….tar.gz).
#   --sin-offline    no meter el paquete sin Internet (ISO unos 300 MB más pequeña; el servidor necesitará Internet).
#
# La ISO NO lleva contraseñas ni claves (se generan en cada servidor al instalar), pero sí el código del ERP:
# guárdala como algo interno. Borra el disco que se elija en el instalador.
set -euo pipefail
trap 'echo "[error] crear-iso.sh: falló la línea $LINENO: $BASH_COMMAND" >&2' ERR
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

die() { printf '\033[1;31m[error] %s\033[0m\n' "$*" >&2; exit 1; }
log() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

UBU=""; PAQ=""; OFF=""; SIN_OFF=0; NOMBRES=""; ADMIN="admin@erp.local"; SALIDA="$PWD"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --ubuntu) UBU="${2:-}"; shift 2 ;;
    --paquete) PAQ="${2:-}"; shift 2 ;;
    --offline) OFF="${2:-}"; shift 2 ;;
    --sin-offline) SIN_OFF=1; shift ;;
    --nombre) NOMBRES="${2:-}"; shift 2 ;;
    --admin) ADMIN="${2:-}"; shift 2 ;;
    --salida) SALIDA="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,27p' "$0"; exit 0 ;;
    *) die "Opción desconocida: $1 (ver --help)" ;;
  esac
done
command -v xorriso >/dev/null || die "Falta xorriso (Ubuntu/Debian: sudo apt install xorriso)"
[[ "$ADMIN" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || die "Correo del administrador no válido: $ADMIN"
for n in $NOMBRES; do
  [[ "$n" =~ ^[A-Za-z0-9.-]+$ ]] || die "Nombre no válido: $n"
done
mkdir -p "$SALIDA"; SALIDA="$(cd "$SALIDA" && pwd)"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

# ---------- ISO de Ubuntu ----------
if [[ -z "$UBU" ]]; then
  BASE=https://releases.ubuntu.com/24.04
  log "Buscando la última Ubuntu Server 24.04 en releases.ubuntu.com"
  curl -fsS "$BASE/SHA256SUMS" -o "$WORK/SHA256SUMS" || die "No puedo descargar $BASE/SHA256SUMS"
  NOMBRE_ISO="$(grep -oE 'ubuntu-24\.04(\.[0-9]+)*-live-server-amd64\.iso' "$WORK/SHA256SUMS" | sort -uV | tail -1)"
  [[ -n "$NOMBRE_ISO" ]] || die "No encuentro la ISO de Ubuntu Server en SHA256SUMS"
  UBU="$SALIDA/$NOMBRE_ISO"
  if [[ ! -f "$UBU" ]] || ! (cd "$SALIDA" && grep " \*$NOMBRE_ISO\$" "$WORK/SHA256SUMS" | sha256sum -c --status); then
    log "Descargando $NOMBRE_ISO (unos 3 GB) en $SALIDA"
    curl -fL -C - --retry 5 -o "$UBU" "$BASE/$NOMBRE_ISO"
  fi
  (cd "$SALIDA" && grep " \*$NOMBRE_ISO\$" "$WORK/SHA256SUMS" | sha256sum -c --status) || die "La ISO descargada no coincide con su SHA256: bórrala ($UBU) y repite"
  echo "  ✔ SHA256 correcto"
fi
[[ -r "$UBU" ]] || die "No puedo leer la ISO de Ubuntu: $UBU"
xorriso -indev "$UBU" -report_el_torito plain 2>/dev/null | grep "El Torito" >/dev/null || die "$UBU no parece una ISO arrancable"
xorriso -osirrox on -indev "$UBU" -extract /boot/grub/grub.cfg "$WORK/grub.cfg" >/dev/null 2>&1 \
  || die "$UBU no es la ISO de Ubuntu Server 24.04 (no tiene /boot/grub/grub.cfg)"
xorriso -osirrox on -indev "$UBU" -extract /.disk/info "$WORK/info" >/dev/null 2>&1 || true
grep -q "24.04" "$WORK/info" 2>/dev/null || die "La ISO no es Ubuntu 24.04 ($(cat "$WORK/info" 2>/dev/null || echo desconocida))"
grep -qi "server" "$WORK/info" || grep -q "subiquity" "$WORK/grub.cfg" || \
  xorriso -indev "$UBU" -find /casper -name '*server*' 2>/dev/null | grep server >/dev/null || die "La ISO no es la de Ubuntu SERVER (live-server)"

# ---------- paquete del ERP ----------
if [[ -z "$PAQ" ]]; then
  log "Creando el paquete del ERP"
  bash "$APP_DIR/deploy/crear-paquete.sh" "$WORK" >/dev/null
  PAQ="$(ls "$WORK"/erp-instalacion-*.tar.gz)"
fi
[[ -r "$PAQ" ]] || die "No puedo leer el paquete: $PAQ"
tar -tzf "$PAQ" erp/deploy/iso/primer-arranque.sh >/dev/null 2>&1 || die "El paquete $PAQ es antiguo (no trae deploy/iso/primer-arranque.sh): crea uno nuevo"
VERSION="$(basename "$PAQ" .tar.gz | sed 's/^erp-instalacion-//')"

# ---------- paquete sin Internet ----------
mkdir -p "$WORK/offline"
if (( ! SIN_OFF )); then
  if [[ -z "$OFF" ]]; then
    log "Creando el paquete sin Internet (paquetes de Ubuntu, Node.js, npm y OCR; unos 300 MB)"
    bash "$APP_DIR/deploy/crear-offline.sh" --carpeta "$WORK/offline/erp-offline" \
      || die "No se ha podido crear el paquete sin Internet (hace falta Internet aquí). Sin él: --sin-offline"
  elif [[ -d "$OFF" ]]; then
    [[ -f "$OFF/apt/Packages" ]] || die "$OFF no es un paquete sin Internet (falta apt/Packages)"
    cp -a "$OFF" "$WORK/offline/erp-offline"
  else
    tar -xzf "$OFF" -C "$WORK/offline" || die "No puedo descomprimir $OFF"
    [[ -f "$WORK/offline/erp-offline/apt/Packages" ]] || die "$OFF no es un paquete sin Internet"
  fi
  chmod -R a+rX "$WORK/offline/erp-offline"
fi

# ---------- contenido añadido a la ISO ----------
log "Preparando la instalación automática"
mkdir -p "$WORK/erp"
cp "$PAQ" "$WORK/erp/erp.tar.gz"
tar -xzf "$PAQ" -C "$WORK" erp/deploy/iso/erp-primer-arranque.service
mv "$WORK/erp/deploy/iso/erp-primer-arranque.service" "$WORK/erp/"; rm -rf "$WORK/erp/deploy"
{
  echo "# Lo escribe deploy/crear-iso.sh: datos para la instalación del ERP en el primer arranque"
  printf 'ERP_NOMBRES=%q\n' "$NOMBRES"
  printf 'ERP_ADMIN_EMAIL=%q\n' "$ADMIN"
  printf 'ERP_VERSION=%q\n' "$VERSION"
} > "$WORK/erp/erp-iso.env"

cat > "$WORK/autoinstall.yaml" <<'EOF'
# Instalación de Ubuntu Server para el ERP (deploy/crear-iso.sh). Se pregunta solo: red, disco y usuario.
autoinstall:
  version: 1
  interactive-sections:
    - network
    - storage
    - identity
  refresh-installer:
    update: false
  locale: es_ES.UTF-8
  keyboard:
    layout: es
  timezone: Europe/Madrid
  source:
    id: ubuntu-server
  storage:
    layout:
      name: lvm
      sizing-policy: all
  ssh:
    install-server: true
    allow-pw: true
  updates: security
  apt:
    # sin Internet (o sin llegar al mirror) se instala solo con lo que trae la ISO, en vez de pararse
    fallback: offline-install
  shutdown: reboot
  late-commands:
    # el disco guiado con LVM de Ubuntu deja libre la mitad del espacio: el sistema (y los datos del ERP) usan todo
    - "lvextend -r -l +100%FREE /dev/ubuntu-vg/ubuntu-lv 2>/dev/null || true"
    - mkdir -p /target/opt && tar -xzf /cdrom/erp/erp.tar.gz -C /target/opt
    - install -m 0644 /cdrom/erp/erp-primer-arranque.service /target/etc/systemd/system/erp-primer-arranque.service
    - install -m 0600 /cdrom/erp/erp-iso.env /target/etc/erp-iso.env
    - "if [ -d /cdrom/erp-offline ]; then cp -r /cdrom/erp-offline /target/opt/ && chmod -R u+w /target/opt/erp-offline; fi"
    - curtin in-target --target=/target -- systemctl enable erp-primer-arranque.service
EOF

# menú de arranque: el título dice qué se instala; lo demás, igual que la ISO oficial
sed -i -E '0,/menuentry "[^"]*"/s//menuentry "Instalar Ubuntu Server + ERP (borra el disco que elijas)"/' "$WORK/grub.cfg"
grep -q 'Instalar Ubuntu Server + ERP' "$WORK/grub.cfg" || die "No he podido cambiar el menú de arranque"

# lista de sumas de la ISO (Ubuntu la comprueba al arrancar y avisaría de «disco dañado» por el grub.cfg cambiado)
xorriso -osirrox on -indev "$UBU" -extract /md5sum.txt "$WORK/md5sum.txt" >/dev/null 2>&1 || die "La ISO no tiene md5sum.txt"
chmod u+w "$WORK/md5sum.txt"
G="$(md5sum < "$WORK/grub.cfg" | cut -d' ' -f1)"
sed -i -E "s|^[0-9a-f]{32}  \./boot/grub/grub\.cfg\$|$G  ./boot/grub/grub.cfg|" "$WORK/md5sum.txt"
grep -q "^$G  ./boot/grub/grub.cfg\$" "$WORK/md5sum.txt" || die "No he podido actualizar md5sum.txt"
{ echo "$(md5sum < "$WORK/autoinstall.yaml" | cut -d' ' -f1)  ./autoinstall.yaml"
  for f in "$WORK"/erp/*; do echo "$(md5sum < "$f" | cut -d' ' -f1)  ./erp/$(basename "$f")"; done; } >> "$WORK/md5sum.txt"

# ---------- ISO nueva ----------
OUT="$SALIDA/erp-ubuntu-24.04-$VERSION.iso"
log "Creando $OUT"
rm -f "$OUT"
MAP_OFF=(); (( SIN_OFF )) || MAP_OFF=(-map "$WORK/offline/erp-offline" /erp-offline)
xorriso -indev "$UBU" -outdev "$OUT" \
  -map "$WORK/autoinstall.yaml" /autoinstall.yaml \
  -map "$WORK/erp" /erp \
  "${MAP_OFF[@]}" \
  -map "$WORK/grub.cfg" /boot/grub/grub.cfg \
  -map "$WORK/md5sum.txt" /md5sum.txt \
  -boot_image any replay >/dev/null 2>"$WORK/xorriso.log" || { cat "$WORK/xorriso.log" >&2; die "xorriso no ha podido crear la ISO"; }
(cd "$SALIDA" && sha256sum "$(basename "$OUT")" > "$(basename "$OUT").sha256")

printf '\n\033[1;32m✔ ISO creada\033[0m\n'
echo "  $OUT  ($(du -h "$OUT" | cut -f1))"
echo "  SHA256: $(cut -d' ' -f1 "$OUT.sha256")"
echo "  Ubuntu: $(cat "$WORK/info" 2>/dev/null) · ERP: $VERSION · nombre: ${NOMBRES:-solo la IP} · administrador: $ADMIN"
(( SIN_OFF )) && echo "  Sin el paquete sin Internet: el servidor necesitará Internet en el primer arranque." \
              || echo "  Con el paquete sin Internet ($(sed -n 's/^CREADO=//p' "$WORK/offline/erp-offline/VERSION")): instala con o sin Internet."
echo "  Para un USB: Rufus o balenaEtcher (Windows), o: sudo dd if=$(basename "$OUT") of=/dev/sdX bs=4M status=progress"
echo "  Pasos: docs/MANUAL-INSTALACION.md, apartado «Instalar con la ISO»."
