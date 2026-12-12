#!/usr/bin/env bash
# Lector de documentos con la cámara (OCR local, opcional): DNI, NIE/TIE, pasaportes y facturas (foto o PDF).
# Instala un entorno de Python aparte (/opt/erp-ocr) con los modelos PP-OCRv6 de PaddleOCR en ONNX (vienen dentro del
# paquete «rapidocr» de PyPI: no se descarga nada más), OpenCV (QR) y PDFium (facturas en PDF) y el servicio «erp-ocr», que solo escucha en 127.0.0.1 y no puede salir a la red.
# Uso: sudo bash deploy/ocr-instalar.sh            (instalar o actualizar)
#      sudo bash deploy/ocr-instalar.sh --quitar   (parar y quitar el servicio)
# Para no instalarlo nunca con instalar.sh / actualizar.sh: OCR=0 en /etc/erp/erp.env
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Ejecuta como root: sudo bash deploy/ocr-instalar.sh" >&2; exit 1; }
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OCR_DIR=/opt/erp-ocr
SVC=erp-ocr
SVC_USER="${SVC_USER:-erp}"
OCR_PORT="${OCR_PORT:-8765}"

if [[ "${1:-}" == "--quitar" ]]; then
  systemctl disable --now "$SVC" 2>/dev/null || true
  rm -f /etc/systemd/system/$SVC.service; systemctl daemon-reload
  rm -rf "$OCR_DIR"
  echo "✔ Lector de documentos quitado (el botón de la cámara deja de aparecer)"; exit 0
fi

echo "==> Lector de documentos: Python y entorno propio"
if ! command -v python3 >/dev/null || ! python3 -c 'import venv, ensurepip' >/dev/null 2>&1; then
  DEBIAN_FRONTEND=noninteractive apt-get -y -q install python3 python3-venv </dev/null
fi
PYV="$(python3 -c 'import sys; print("%d.%d" % sys.version_info[:2])')"
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' || { echo "[aviso] Python $PYV es demasiado antiguo (hace falta 3.9 o más)" >&2; exit 1; }
install -d -m 0755 "$OCR_DIR"
[[ -x "$OCR_DIR/venv/bin/python" ]] || python3 -m venv "$OCR_DIR/venv"
PIP=("$OCR_DIR/venv/bin/pip" --disable-pip-version-check --no-input -q --timeout 60 --retries 3)
"${PIP[@]}" install --upgrade pip >/dev/null 2>&1 || true
# versión anterior del motor (rapidocr_onnxruntime + opencv-python): se quita
"$OCR_DIR/venv/bin/pip" show rapidocr_onnxruntime >/dev/null 2>&1 && "${PIP[@]}" uninstall -y rapidocr_onnxruntime >/dev/null || true
CV_OLD=0; if "$OCR_DIR/venv/bin/pip" show opencv-python >/dev/null 2>&1; then "${PIP[@]}" uninstall -y opencv-python >/dev/null; CV_OLD=1; fi
"${PIP[@]}" install -r "$APP_DIR/ocr/requirements.txt"
# las dos versiones de OpenCV comparten carpeta: al quitar la antigua, se reinstala la «headless» (sin librerías gráficas)
(( CV_OLD )) && "${PIP[@]}" install --force-reinstall --no-deps opencv-python-headless
install -m 0644 "$APP_DIR/ocr/servicio.py" "$OCR_DIR/servicio.py"
"$OCR_DIR/venv/bin/python" -I "$OCR_DIR/servicio.py" --probar

echo "==> Servicio $SVC (127.0.0.1:$OCR_PORT, sin acceso a la red)"
id "$SVC_USER" >/dev/null 2>&1 || SVC_USER=nobody
cat > /etc/systemd/system/$SVC.service <<UNIT
[Unit]
Description=ERP - Lector de documentos (OCR local)
After=network.target

[Service]
Type=simple
User=$SVC_USER
Group=$(id -gn "$SVC_USER")
Environment=OCR_PORT=$OCR_PORT
Environment=OCR_HOST=127.0.0.1
Environment=OMP_NUM_THREADS=2
ExecStart=$OCR_DIR/venv/bin/python -I $OCR_DIR/servicio.py
Restart=always
RestartSec=3
MemoryMax=2G
# Endurecimiento: solo puede hablar con este mismo servidor y no escribe en disco
IPAddressDeny=any
IPAddressAllow=localhost
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable "$SVC" >/dev/null
systemctl restart "$SVC"
for _ in $(seq 1 60); do curl -fsS "http://127.0.0.1:$OCR_PORT/salud" >/dev/null 2>&1 && break; sleep 1; done
if curl -fsS "http://127.0.0.1:$OCR_PORT/salud" >/dev/null 2>&1; then
  echo "✔ Lector de documentos en marcha (el botón 📷 aparece junto a los campos DNI / NIE / pasaporte)"
else
  journalctl -u "$SVC" -n 30 --no-pager || true
  echo "[aviso] El lector de documentos no responde; el ERP funciona igual, sin el botón de la cámara" >&2; exit 1
fi
