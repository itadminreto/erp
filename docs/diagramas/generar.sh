#!/usr/bin/env bash
# Regenera las imágenes de docs/img a partir de los diagramas de esta carpeta (texto Mermaid, .mmd).
# Uso: bash docs/diagramas/generar.sh   (necesita Node y un Chromium; con Playwright: CHROME=/opt/pw-browsers/chromium/...)
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="$DIR/../img"
CFG="$(mktemp -d)"; trap 'rm -rf "$CFG"' EXIT
echo "{\"args\":[\"--no-sandbox\"]${CHROME:+,\"executablePath\":\"$CHROME\"}}" > "$CFG/p.json"
cat > "$CFG/c.json" <<'JSON'
{ "theme": "base", "themeVariables": { "fontFamily": "Inter, Segoe UI, Arial, sans-serif", "fontSize": "15px",
  "primaryColor": "#eef0ff", "primaryBorderColor": "#4f46e5", "primaryTextColor": "#1e1b4b", "lineColor": "#64748b",
  "secondaryColor": "#ecfdf5", "tertiaryColor": "#f8fafc", "clusterBkg": "#f8fafc", "clusterBorder": "#cbd5e1",
  "actorBkg": "#eef0ff", "actorBorder": "#4f46e5", "noteBkgColor": "#fff7ed" } }
JSON
MMDC="${MMDC:-npx -y -p @mermaid-js/mermaid-cli@11.4.2 mmdc}"
for f in "$DIR"/*.mmd; do
  n="$(basename "$f" .mmd)"
  $MMDC -q -i "$f" -o "$OUT/$n.png" -c "$CFG/c.json" -p "$CFG/p.json" -b white -s 2 -w 1400
  echo "✔ $n.png"
done
