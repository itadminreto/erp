#!/usr/bin/env bash
# Regenera el «Anexo A. Diccionario de la base de datos» de docs/DOCUMENTACION-TECNICA.md a partir de una base de
# datos real (con todas las migraciones aplicadas: basta con que el ERP haya arrancado una vez contra ella).
#   bash docs/diccionario-bd.sh            # base de datos «erp» (o DB_NAME)
# Sustituye lo que hay entre <!-- diccionario:inicio --> y <!-- diccionario:fin -->.
set -euo pipefail
cd "$(dirname "$0")/.."
DB="${DB_NAME:-erp}"
DOC=docs/DOCUMENTACION-TECNICA.md
OUT="$(mktemp)"; trap 'rm -f "$OUT" "$OUT.cols"' EXIT

# Qué guarda cada tabla (las que no estén aquí salen sin descripción)
declare -A DESC=(
  [companies]='Empresas (organizaciones). Logo en data URI, correo propio (SMTP) en JSON.'
  [centers]='Centros de cada empresa: de trabajo, de coste o ambos (`kind`).'
  [houses]='Casas (pisos, viviendas) de un centro. `extra`: campos propios en JSON.'
  [work_groups]='Grupos de trabajo de un centro.'
  [work_group_members]='Quién está en cada grupo de trabajo.'
  [users]='Usuarios. Contraseña con bcrypt (`password_hash`); doble factor cifrado con APP_SECRET (`totp_*`).'
  [sessions]='Sesiones abiertas (cookie `token`), con IP, navegador y última actividad.'
  [roles]='Roles (perfiles de permisos).'
  [role_permissions]='Permisos de cada rol en cada aplicación (ver, crear, editar, borrar, exportar…; «solo los suyos»).'
  [user_assignments]='Asignaciones: usuario → empresa › centro › casa › rol.'
  [security_blocks]='Usuarios e IP bloqueados por intentos fallidos.'
  [api_keys]='Claves de la API (solo se guarda su huella).'
  [apps]='Aplicaciones (Vehículos, Fichas, Recados…): nombre, icono, diseño del formulario (`form_layout`), subapartado (`parent_app_id`), común a todas las empresas (`shared_all`)…'
  [fields]='Campos de cada aplicación: clave, etiqueta, tipo y opciones (JSON).'
  [entity_fields]='Campos extra de empresas, centros y casas.'
  [app_reports]='Informes guardados de cada aplicación.'
  [app_templates]='Plantillas PDF de cada aplicación (diseñador).'
  [app_files]='Archivos de una aplicación (fondos de plantillas…). El contenido va al almacén (`blob_hash`).'
  [catalog]='Listas maestras (marcas, modelos, aceites, vademécum…), con valor padre y logo.'
  [records]='TODOS los registros de todas las aplicaciones. Los valores van en `data` (JSON, ver 5.4).'
  [record_counters]='Último número correlativo por aplicación y empresa.'
  [record_files]='Archivos e imágenes de los registros: nombre, tipo y huella del contenido (`blob_hash`).'
  [record_transfers]='Traspasos de registros entre centros o empresas (pendiente, aceptado, rechazado).'
  [client_ops]='Altas hechas sin conexión ya aplicadas (para no duplicarlas si se reenvían).'
  [qr_tokens]='Códigos QR de los registros.'
  [qr_inputs]='Datos enviados al escanear un código QR (p. ej. los km del vehículo), en JSON. `status`: pending, accepted (con lo aplicado en `applied`) o rejected.'
  [share_links]='Enlaces de un solo uso para enviar una contraseña.'
  [notify_rules]='Reglas de aviso (por evento o por fecha).'
  [notify_sent]='Avisos por fecha ya enviados (para no repetirlos).'
  [mail_connect]='Lectura del correo: conexión de cada empresa con Microsoft 365 (`m365`: tenant, id. de la aplicación y secreto) o Google Workspace (`google`: JSON de la cuenta de servicio). `secret` va cifrado. `interval_min`: cada cuánto se revisan sus buzones.'
  [mail_boxes]='Lectura del correo: buzones que se leen y de qué usuario son (todo se hace como él). `since_at`: hasta dónde se ha mirado; `last_error`: el último error, en español.'
  [mail_rules]='Lectura del correo: reglas de cada buzón (condiciones `match_*` separadas por comas, `need_pdf`, `action`: multa, itv, poliza o aviso; `notify_users`: a quién más avisar, en JSON).'
  [mail_docs]='Lectura del correo: documentos de proveedores (facturas, albaranes…) que esperan porque el proveedor no está en Proveedores: empresa a la que van, tipo, datos leídos (`info`, JSON) y el archivo en el almacén (`file_hash`). `status`: pending, done (guardado en `record_id`) o discarded.'
  [mail_log]='Lectura del correo: cada correo mirado (único por buzón e id. del mensaje, para no repetirlo), con la regla aplicada, el resultado y el registro creado.'
  [trusted_devices]='Acceso desde fuera: dispositivos de confianza y solicitudes de acceso (`status`: pending, active, denied o revoked; `via`: code o request). De la cookie `erp_dev` solo se guarda su SHA-256 (`token_hash`). Con `user_id`, el dispositivo solo vale para esa persona.'
  [access_codes]='Acceso desde fuera: códigos del administrador para hacer de confianza un dispositivo (solo su SHA-256, `code_hash`), con usos (`max_uses`, `uses`), caducidad y, si se indica, para qué usuario.'
  [notifications]='Avisos de cada usuario (campana).'
  [due_done]='Vencimientos marcados como hechos.'
  [chat_conversations]='Conversaciones del chat interno.'
  [chat_members]='Quién está en cada conversación y hasta dónde ha leído.'
  [chat_messages]='Mensajes del chat.'
  [chat_files]='Adjuntos del chat (contenido en el almacén, `blob_hash`).'
  [tpv_terminals]='TPV: terminales (puntos de venta) con su serie de numeración (las devoluciones usan la serie + R) y su impresora de tickets y cajón (printer, JSON).'
  [tpv_terminal_users]='TPV: usuarios que venden en cada terminal (si un terminal no tiene ninguno, vende cualquiera con permiso).'
  [tpv_sessions]='TPV: aperturas y cierres de caja (fondo, efectivo esperado y contado, resumen en JSON).'
  [tpv_tickets]='TPV: tickets (venta o devolución), totales, IVA por tipo en JSON y huella encadenada (`prev_hash`, `hash`).'
  [tpv_lines]='TPV: líneas de cada ticket (cantidad negativa en las devoluciones; `orig_line_id` = línea devuelta).'
  [tpv_payments]='TPV: cobros de cada ticket por forma de pago (entregado y cambio en efectivo).'
  [tpv_counters]='TPV: último número por empresa, serie y año.'
  [tpv_chain]='TPV: última huella de la cadena de cada empresa.'
  [user_home]='Panel de inicio personalizado de cada usuario.'
  [user_layouts]='Columnas y orden de los listados de cada usuario.'
  [stores]='Almacenes de archivos (disco, SMB, NFS, SFTP, FTP, S3). Contraseñas cifradas dentro de `config`.'
  [blobs]='Un archivo por contenido: huella SHA-256, tamaño y en qué almacén está.'
  [blob_copies]='Copias de cada archivo en otros almacenes (alta disponibilidad).'
  [settings]='Ajustes (clave → valor) y migraciones ya aplicadas (`migr_…`). Los secretos van cifrados (`enc:v1:`).'
  [audit_log]='Registro de actividad (quién, cuándo, qué cambió; `changes` en JSON).'
)

{
  echo '<!-- diccionario:inicio -->'
  echo
  echo "Generado con \`bash docs/diccionario-bd.sh\` el $(date +%d/%m/%Y) sobre MariaDB $(mariadb -N -e 'SELECT VERSION()' | cut -d- -f1)."
  echo 'Columnas: **PRI** clave primaria · **UNI** única · **MUL** con índice · *virtual* = calculada (no ocupa, se lee de `data`).'
  echo
} > "$OUT"

mariadb -N -B "$DB" -e "SELECT CONCAT_WS(CHAR(31), TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, IFNULL(COLUMN_DEFAULT,''), EXTRA)
  FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION" > "$OUT.cols"

prev=''
while IFS=$'\x1f' read -r t c ty nul key def extra; do
  if [[ "$t" != "$prev" ]]; then
    [[ -n "$prev" ]] && echo
    echo "#### Tabla \`$t\`"
    echo
    [[ -n "${DESC[$t]:-}" ]] && { echo "${DESC[$t]}"; echo; }
    echo '| Columna | Tipo | Nulo | Clave | Por defecto / notas |'
    echo '|---|---|---|---|---|'
    prev="$t"
  fi
  notes="$def"
  [[ "$def" == "NULL" ]] && notes=''
  [[ "$extra" == *VIRTUAL* || "$extra" == *STORED* ]] && notes="*virtual*"
  [[ "$extra" == *auto_increment* ]] && notes="autonumérico"
  notes="${notes//|/\\|}"
  echo "| \`$c\` | ${ty//|/\\|} | $([[ $nul == YES ]] && echo sí || echo no) | $key | $notes |"
done < "$OUT.cols" >> "$OUT"
printf '\n<!-- diccionario:fin -->\n' >> "$OUT"

python3 - "$DOC" "$OUT" <<'EOF'
import sys, re
doc, new = sys.argv[1], open(sys.argv[2]).read().rstrip('\n')
s = open(doc).read()
pat = re.compile(r'<!-- diccionario:inicio -->.*?<!-- diccionario:fin -->', re.S)
if not pat.search(s): sys.exit('No encuentro las marcas <!-- diccionario:inicio --> / fin en ' + doc)
open(doc, 'w').write(pat.sub(lambda m: new, s, count=1))
EOF
echo "✔ Diccionario actualizado en $DOC ($(cut -d$'\x1f' -f1 "$OUT.cols" | sort -u | wc -l) tablas, $(wc -l < "$OUT.cols") columnas)"
