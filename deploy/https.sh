#!/usr/bin/env bash
# Pasa el ERP a HTTPS sin aviso de certificado, también si solo se usa en la red local o por VPN.
#
# El certificado se pide a Let's Encrypt validando el dominio por DNS (un registro TXT temporal que crea certbot
# con la API del proveedor de DNS): el servidor NO tiene que estar abierto a Internet. Se renueva solo.
# También vale un certificado de una autoridad propia (--cert y --clave).
#
# Uso (como root):
#   sudo bash deploy/https.sh --dominio erp.midominio.org --dns cloudflare --email informatica@midominio.org
#   sudo bash deploy/https.sh --dominio erp.midominio.org --dns ovh --email ... [--prueba]
#   sudo bash deploy/https.sh --dominio erp.midominio.org --dns arsys --email ...
#   sudo bash deploy/https.sh --dominio erp.midominio.org --dns manual --email ...     (TXT a mano; sin renovación sola)
#   sudo bash deploy/https.sh --dominio erp.midominio.org --cert /ruta/cert.pem --clave /ruta/clave.pem
#   sudo bash deploy/https.sh --servidor-web     (vuelve a escribir el virtual host con HTTPS; lo usa instalar.sh)
#   sudo bash deploy/https.sh --quitar           (vuelve a http)
#
# Proveedores DNS: cloudflare, ovh, arsys, route53, digitalocean, rfc2136 (BIND/servidor DNS propio) y manual.
# Arsys usa un plugin de terceros (certbot-dns-arsys, de PyPI) que se instala aparte, en /opt/erp-certbot,
# con su propia renovación (erp-certbot-renovar.timer); necesita salida a api.servidoresdns.net:54321.
# Las claves de la API se piden aquí (no se ven al escribirlas) o se pasan por variables de entorno
# (CF_API_TOKEN; OVH_ENDPOINT, OVH_APP_KEY, OVH_APP_SECRET, OVH_CONSUMER_KEY; ARSYS_API_LOGIN, ARSYS_API_KEY,
# ARSYS_DOMAIN; AWS_ACCESS_KEY_ID y
# AWS_SECRET_ACCESS_KEY; DO_TOKEN; RFC2136_SERVER, RFC2136_PORT, RFC2136_NAME, RFC2136_SECRET, RFC2136_ALGORITHM)
# y se guardan en /etc/letsencrypt/erp-dns-*.ini (solo root) para las renovaciones.
#
# El dominio tiene que apuntar a la IP del servidor (la interna vale: 192.168.x.x o la de la VPN), en el DNS
# público o en el DNS interno de la red y de la VPN.
set -euo pipefail

SERVICE=erp
ENV_FILE=/etc/erp/erp.env
HTTPS_CONF=/etc/erp/https.env
CERT_NAME=erp
ARSYS_VENV=/opt/erp-certbot
ARSYS_PLUGIN=1.0.0

log()  { echo "==> $*"; }
warn() { echo "[aviso] $*" >&2; }
die()  { echo "✘ $*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "Ejecuta como root: sudo bash deploy/https.sh …"

DOMINIO="" DNS="" EMAIL="" PRUEBA=0 CERT="" CLAVE="" SOLO_WEB=0 QUITAR=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dominio) DOMINIO="${2:-}"; shift 2 ;;
    --dns) DNS="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --prueba) PRUEBA=1; shift ;;
    --cert) CERT="${2:-}"; shift 2 ;;
    --clave) CLAVE="${2:-}"; shift 2 ;;
    --servidor-web) SOLO_WEB=1; shift ;;
    --quitar) QUITAR=1; shift ;;
    -h|--help) sed -n '2,29p' "$0"; exit 0 ;;
    *) die "Opción desconocida: $1 (mira: bash deploy/https.sh --help)" ;;
  esac
done

[[ -f "$ENV_FILE" ]] || die "No encuentro $ENV_FILE: instala antes el ERP (deploy/instalar.sh)"
PORT="$(grep -E '^PORT=' "$ENV_FILE" | cut -d= -f2 || true)"; PORT="${PORT:-3000}"

if systemctl is-active --quiet apache2 2>/dev/null && [[ -f /etc/apache2/sites-available/$SERVICE.conf ]]; then WEB=apache
elif [[ -f /etc/nginx/sites-available/$SERVICE ]]; then WEB=nginx
else die "No encuentro el virtual host del ERP (/etc/nginx/sites-available/$SERVICE ni /etc/apache2/sites-available/$SERVICE.conf)"; fi
VHOST=$([[ $WEB == nginx ]] && echo /etc/nginx/sites-available/$SERVICE || echo /etc/apache2/sites-available/$SERVICE.conf)

# Cambia (o añade) una variable en erp.env
set_env() {
  if grep -qE "^$1=" "$ENV_FILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"; else echo "$1=$2" >> "$ENV_FILE"; fi
}
# La URL pública guardada en Ajustes (si la hay) también pasa a https (o vuelve a http)
set_db_url() {
  local url="$1" from="$2"
  local DB_HOST DB_PORT DB_NAME DB_USER DB_PASSWORD
  DB_HOST="$(grep -E '^DB_HOST=' "$ENV_FILE" | cut -d= -f2-)"; DB_PORT="$(grep -E '^DB_PORT=' "$ENV_FILE" | cut -d= -f2-)"
  DB_NAME="$(grep -E '^DB_NAME=' "$ENV_FILE" | cut -d= -f2-)"; DB_USER="$(grep -E '^DB_USER=' "$ENV_FILE" | cut -d= -f2-)"
  DB_PASSWORD="$(grep -E '^DB_PASSWORD=' "$ENV_FILE" | cut -d= -f2-)"
  command -v mysql >/dev/null || { warn "Sin cliente mysql: revisa a mano la URL pública en Ajustes"; return 0; }
  MYSQL_PWD="$DB_PASSWORD" mysql -h "${DB_HOST:-127.0.0.1}" -P "${DB_PORT:-3306}" -u "$DB_USER" "$DB_NAME" \
    -e "UPDATE settings SET value = '$url' WHERE \`key\` = 'public_url' AND value LIKE '$from%'" \
    || warn "No he podido cambiar la URL pública de Ajustes: cámbiala a mano a $url"
}
reload_web() {
  if [[ $WEB == nginx ]]; then nginx -t && systemctl reload nginx; else apache2ctl configtest && systemctl reload apache2; fi
}

# ---------- volver a http ----------
if (( QUITAR )); then
  [[ -f "$VHOST.antes-https" ]] || die "No hay copia del virtual host de antes de HTTPS ($VHOST.antes-https)"
  log "Volviendo a http"
  cp "$VHOST.antes-https" "$VHOST"
  [[ -f "$HTTPS_CONF" ]] && { # shellcheck source=/dev/null
    DOMINIO="$(. "$HTTPS_CONF"; echo "$DOMINIO")"; }
  OLD_NAME="$(grep -E '^\s*(server_name|ServerName)\s' "$VHOST" | head -1 | awk '{print $2}' | tr -d ';')"
  set_env COOKIE_SECURE 0
  set_env PUBLIC_URL "http://${OLD_NAME:-$DOMINIO}"
  set_db_url "http://${OLD_NAME:-$DOMINIO}" "https://"
  rm -f "$HTTPS_CONF" /etc/letsencrypt/renewal-hooks/deploy/$SERVICE-recargar.sh
  reload_web
  systemctl restart "$SERVICE"
  echo "✔ El ERP vuelve a ir por http://${OLD_NAME:-$DOMINIO}"
  echo "  Los navegadores que ya entraron por HTTPS lo recuerdan (HSTS, hasta 180 días): en ellos usa la IP o borra"
  echo "  los datos del sitio."
  [[ -d /etc/letsencrypt/live/$CERT_NAME ]] && echo "  El certificado sigue en /etc/letsencrypt (para quitarlo: certbot delete --cert-name $CERT_NAME)."
  exit 0
fi

# ---------- configuración guardada (--servidor-web) ----------
if (( SOLO_WEB )); then
  [[ -f "$HTTPS_CONF" ]] || { echo "HTTPS no está configurado: no hay nada que hacer."; exit 0; }
  # shellcheck source=/dev/null
  . "$HTTPS_CONF"
fi

[[ -n "$DOMINIO" ]] || die "Falta --dominio (p. ej. --dominio erp.midominio.org)"
[[ "$DOMINIO" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || die "Dominio no válido: $DOMINIO (en minúsculas, p. ej. erp.midominio.org)"

# ---------- certificado ----------
if (( ! SOLO_WEB )); then
  if [[ -n "$CERT" || -n "$CLAVE" ]]; then
    [[ -r "$CERT" && -r "$CLAVE" ]] || die "No puedo leer --cert o --clave"
    openssl x509 -in "$CERT" -noout >/dev/null 2>&1 || die "$CERT no es un certificado PEM"
    [[ "$(openssl x509 -in "$CERT" -noout -pubkey | openssl sha256)" == "$(openssl pkey -in "$CLAVE" -pubout | openssl sha256)" ]] \
      || die "El certificado y la clave no son pareja"
    openssl x509 -in "$CERT" -noout -checkhost "$DOMINIO" | grep "does match" >/dev/null || die "El certificado no es para $DOMINIO"
    install -d -m 0700 /etc/erp/tls
    install -m 0644 "$CERT" /etc/erp/tls/cert.pem; install -m 0600 "$CLAVE" /etc/erp/tls/clave.pem
    CERT=/etc/erp/tls/cert.pem; CLAVE=/etc/erp/tls/clave.pem; MODO=propio
    log "Certificado propio instalado (caduca: $(openssl x509 -in "$CERT" -noout -enddate | cut -d= -f2)). Renuévalo tú antes de esa fecha."
  else
    [[ -n "$DNS" ]] || die "Falta --dns (cloudflare, ovh, arsys, route53, digitalocean, rfc2136 o manual) o --cert y --clave"
    [[ -n "$EMAIL" ]] || die "Falta --email (Let's Encrypt avisa ahí si un certificado no se renueva)"
    ask() { # ask VAR "Texto" [secreto]: usa la variable de entorno si ya viene puesta
      local v="${!1:-}"
      if [[ -z "$v" ]]; then
        [[ -t 0 ]] || die "Falta $1 (pásala como variable de entorno)"
        if [[ "${3:-}" == secreto ]]; then read -r -s -p "$2: " v; echo; else read -r -p "$2: " v; fi
      fi
      [[ -n "$v" ]] || die "Falta $2"
      printf -v "$1" '%s' "$v"
    }
    case "$DNS" in cloudflare|ovh|arsys|route53|digitalocean|rfc2136|manual) ;; *) die "Proveedor DNS no previsto: $DNS (cloudflare, ovh, arsys, route53, digitalocean, rfc2136 o manual)" ;; esac
    log "Instalando certbot"
    export DEBIAN_FRONTEND=noninteractive
    CERTBOT=certbot
    if [[ "$DNS" == arsys ]]; then
      # Arsys no tiene paquete de Ubuntu: certbot y el plugin van en un entorno Python aparte (no tocan el del sistema)
      apt-get install -y -q python3-venv >/dev/null || die "No se ha podido instalar python3-venv"
      [[ -x $ARSYS_VENV/bin/pip ]] || python3 -m venv "$ARSYS_VENV" || die "No se ha podido crear $ARSYS_VENV"
      "$ARSYS_VENV/bin/pip" install -q --upgrade pip >/dev/null 2>&1 || true
      "$ARSYS_VENV/bin/pip" install -q "certbot>=2.9,<6" "certbot-dns-arsys==$ARSYS_PLUGIN" \
        || die "No se ha podido instalar certbot-dns-arsys desde PyPI (¿salida a pypi.org?)"
      CERTBOT=$ARSYS_VENV/bin/certbot
      timeout 8 bash -c '</dev/tcp/api.servidoresdns.net/54321' 2>/dev/null \
        || warn "No llego a api.servidoresdns.net:54321 (la API de Arsys): abre esa salida en el cortafuegos o fallará."
    else
      PKG=certbot
      [[ "$DNS" != manual ]] && PKG="certbot python3-certbot-dns-$DNS"
      # shellcheck disable=SC2086
      apt-get install -y -q $PKG >/dev/null || die "No se ha podido instalar $PKG"
    fi
    install -d -m 0700 /etc/letsencrypt
    CRED=/etc/letsencrypt/erp-dns-$DNS.ini
    ARGS=()
    umask 077
    case "$DNS" in
      cloudflare)
        ask CF_API_TOKEN "Token de la API de Cloudflare (permiso Zone:DNS:Edit de la zona)" secreto
        printf 'dns_cloudflare_api_token = %s\n' "$CF_API_TOKEN" > "$CRED"
        ARGS=(--dns-cloudflare --dns-cloudflare-credentials "$CRED" --dns-cloudflare-propagation-seconds 30) ;;
      ovh)
        OVH_ENDPOINT="${OVH_ENDPOINT:-ovh-eu}"
        ask OVH_APP_KEY "OVH application key"; ask OVH_APP_SECRET "OVH application secret" secreto; ask OVH_CONSUMER_KEY "OVH consumer key" secreto
        printf 'dns_ovh_endpoint = %s\ndns_ovh_application_key = %s\ndns_ovh_application_secret = %s\ndns_ovh_consumer_key = %s\n' \
          "$OVH_ENDPOINT" "$OVH_APP_KEY" "$OVH_APP_SECRET" "$OVH_CONSUMER_KEY" > "$CRED"
        ARGS=(--dns-ovh --dns-ovh-credentials "$CRED" --dns-ovh-propagation-seconds 60) ;;
      arsys)
        BASE="$(echo "$DOMINIO" | awk -F. '{print $(NF-1)"."$NF}')"
        [[ "$DOMINIO" =~ \.(com|org|nom|gob|edu)\.es$ ]] && BASE="$(echo "$DOMINIO" | awk -F. '{print $(NF-2)"."$(NF-1)"."$NF}')"
        ARSYS_DOMAIN="${ARSYS_DOMAIN:-$BASE}"; ARSYS_API_LOGIN="${ARSYS_API_LOGIN:-$ARSYS_DOMAIN}"
        log "Zona DNS en Arsys: $ARSYS_DOMAIN (usuario de la API: $ARSYS_API_LOGIN; cámbialos con ARSYS_DOMAIN y ARSYS_API_LOGIN)"
        ask ARSYS_API_KEY "Clave de la API DNS de Arsys (panel de Arsys → el dominio → DNS → acceso por API)" secreto
        printf 'dns_arsys_api_login = %s\ndns_arsys_api_key = %s\ndns_arsys_domain = %s\n' \
          "$ARSYS_API_LOGIN" "$ARSYS_API_KEY" "$ARSYS_DOMAIN" > "$CRED"
        ARGS=(--authenticator dns-arsys --dns-arsys-credentials "$CRED" --dns-arsys-propagation-seconds 120) ;;
      route53)
        ask AWS_ACCESS_KEY_ID "AWS access key id"; ask AWS_SECRET_ACCESS_KEY "AWS secret access key" secreto
        install -d -m 0700 /root/.aws
        printf '[default]\naws_access_key_id = %s\naws_secret_access_key = %s\n' "$AWS_ACCESS_KEY_ID" "$AWS_SECRET_ACCESS_KEY" > /root/.aws/credentials
        CRED=/root/.aws/credentials
        ARGS=(--dns-route53) ;;
      digitalocean)
        ask DO_TOKEN "Token de la API de DigitalOcean" secreto
        printf 'dns_digitalocean_token = %s\n' "$DO_TOKEN" > "$CRED"
        ARGS=(--dns-digitalocean --dns-digitalocean-credentials "$CRED") ;;
      rfc2136)
        ask RFC2136_SERVER "IP del servidor DNS"; RFC2136_PORT="${RFC2136_PORT:-53}"
        ask RFC2136_NAME "Nombre de la clave TSIG"; ask RFC2136_SECRET "Secreto TSIG (base64)" secreto
        RFC2136_ALGORITHM="${RFC2136_ALGORITHM:-HMAC-SHA512}"
        printf 'dns_rfc2136_server = %s\ndns_rfc2136_port = %s\ndns_rfc2136_name = %s\ndns_rfc2136_secret = %s\ndns_rfc2136_algorithm = %s\n' \
          "$RFC2136_SERVER" "$RFC2136_PORT" "$RFC2136_NAME" "$RFC2136_SECRET" "$RFC2136_ALGORITHM" > "$CRED"
        ARGS=(--dns-rfc2136 --dns-rfc2136-credentials "$CRED") ;;
      manual)
        [[ -t 0 ]] || die "El modo manual es interactivo: ejecútalo en una terminal"
        warn "Modo manual: certbot te dirá qué registro TXT crear (_acme-challenge.$DOMINIO). Este certificado NO se renueva solo:"
        warn "repite este mismo comando antes de 90 días (Let's Encrypt te avisa por correo)."
        CRED=""
        ARGS=(--manual --preferred-challenges dns) ;;
    esac
    umask 022
    (( PRUEBA )) && ARGS+=(--test-cert) && warn "Modo prueba: certificado de pruebas de Let's Encrypt (el navegador avisará). Sin --prueba, el definitivo."
    NONINT=(--non-interactive); [[ "$DNS" == manual ]] && NONINT=()
    log "Pidiendo el certificado para $DOMINIO (validación por DNS; puede tardar un par de minutos)"
    "$CERTBOT" certonly "${NONINT[@]}" --agree-tos -m "$EMAIL" --cert-name "$CERT_NAME" -d "$DOMINIO" --keep-until-expiring "${ARGS[@]}" \
      || die "Let's Encrypt no ha emitido el certificado. Revisa la clave de la API y que $DOMINIO esté en esa zona DNS."
    CERT=/etc/letsencrypt/live/$CERT_NAME/fullchain.pem; CLAVE=/etc/letsencrypt/live/$CERT_NAME/privkey.pem; MODO=letsencrypt
    if [[ "$DNS" == arsys ]]; then
      # El certbot del sistema no ve el plugin: la renovación la hace el de $ARSYS_VENV con su propio temporizador
      cat > /etc/systemd/system/erp-certbot-renovar.service <<EOF
[Unit]
Description=Renovación del certificado HTTPS del ERP (certbot con el plugin de Arsys)
After=network-online.target
[Service]
Type=oneshot
ExecStart=$CERTBOT -q renew
EOF
      cat > /etc/systemd/system/erp-certbot-renovar.timer <<'EOF'
[Unit]
Description=Renovación diaria del certificado HTTPS del ERP
[Timer]
OnCalendar=*-*-* 03,15:17:00
RandomizedDelaySec=1h
Persistent=true
[Install]
WantedBy=timers.target
EOF
      systemctl daemon-reload
      systemctl enable --now erp-certbot-renovar.timer >/dev/null 2>&1 || warn "No he podido activar erp-certbot-renovar.timer"
      if systemctl is-enabled --quiet certbot.timer 2>/dev/null; then
        systemctl disable --now certbot.timer >/dev/null 2>&1 || true
        warn "Desactivado certbot.timer del sistema (no ve el plugin de Arsys y fallaría); renueva erp-certbot-renovar.timer."
      fi
    fi
  fi
  cat > "$HTTPS_CONF" <<EOF
# HTTPS del ERP (lo escribe deploy/https.sh; instalar.sh lo usa para no volver a http)
DOMINIO=$DOMINIO
MODO=$MODO
CERT=$CERT
CLAVE=$CLAVE
EOF
  chmod 0640 "$HTTPS_CONF"
fi

# ---------- virtual host con HTTPS ----------
[[ -r "$CERT" && -r "$CLAVE" ]] || die "No encuentro el certificado ($CERT)"
[[ -f "$VHOST.antes-https" ]] || cp "$VHOST" "$VHOST.antes-https"
# nombres que ya tenía (IP, otros nombres): siguen respondiendo por http, pero llevan a https://dominio
NAMES="$(grep -hE '^\s*(server_name|ServerName|ServerAlias)\s' "$VHOST.antes-https" | sed -E 's/^\s*(server_name|ServerName|ServerAlias)\s+//; s/;//' | tr '\n' ' ')"
NAMES="$(echo "$DOMINIO $NAMES" | tr ' ' '\n' | awk 'NF && !seen[$0]++' | tr '\n' ' ')"
log "Virtual host con HTTPS ($WEB) para $DOMINIO"
if [[ $WEB == nginx ]]; then
  # Por http, cualquier nombre o IP (también la IP pública, si algún día se abre) lleva a https://dominio.
  # El sitio «default» de nginx (la página de bienvenida) se quita; si otro sitio ya es el predeterminado, se respeta.
  DEF=""
  if ! grep -lsE 'listen[^;]*:?80[^;]*default_server' /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf 2>/dev/null \
       | grep -vE "/(default|$SERVICE)\$" | grep . >/dev/null; then
    DEF=" default_server"
    [[ -L /etc/nginx/sites-enabled/default ]] && rm -f /etc/nginx/sites-enabled/default && log "Quitado el sitio de bienvenida de nginx"
  fi
  L6_80=""; L6_443=""
  [[ -s /proc/net/if_inet6 ]] && { L6_80="listen [::]:80$DEF;"; L6_443="listen [::]:443 ssl;"; }
  cat > "$VHOST" <<EOF
# HTTPS del ERP (deploy/https.sh). Copia de antes: $VHOST.antes-https
server {
    listen 80$DEF;
    $L6_80
    server_name $NAMES;
    # 308: se conserva el método (POST de la réplica de alta disponibilidad, subidas…)
    return 308 https://$DOMINIO\$request_uri;
}
server {
    listen 443 ssl;
    $L6_443
    http2 on;
    server_name $NAMES;

    ssl_certificate     $CERT;
    ssl_certificate_key $CLAVE;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;
    ssl_session_cache shared:ERP_SSL:10m;
    ssl_session_timeout 1d;

    # Quien entra por https://IP (aviso de certificado: ninguna autoridad pública firma IP privadas) pasa al nombre,
    # para que todos usen la misma dirección (sesión, app instalada y datos sin conexión van por dirección).
    if (\$host != "$DOMINIO") { return 308 https://$DOMINIO\$request_uri; }

    client_max_body_size 25m;          # importación de ficheros Excel/CSV
    access_log /var/log/nginx/$SERVICE-access.log;
    error_log  /var/log/nginx/$SERVICE-error.log;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 300s;
        proxy_buffering off;           # avisos en tiempo real (SSE)
    }
}
EOF
  # nginx antiguo (< 1.25.1) no entiende «http2 on;»: se pone en el listen
  if ! nginx -t >/dev/null 2>&1; then
    sed -i -e '/^\s*http2 on;/d' -e 's/listen 443 ssl;/listen 443 ssl http2;/' -e 's/listen \[::\]:443 ssl;/listen [::]:443 ssl http2;/' "$VHOST"
  fi
else
  a2enmod -q ssl proxy proxy_http headers rewrite >/dev/null
  ALIASES="$(for n in $NAMES; do [[ "$n" != "$DOMINIO" ]] && echo "    ServerAlias $n"; done)"
  cat > "$VHOST" <<EOF
# HTTPS del ERP (deploy/https.sh). Copia de antes: $VHOST.antes-https
<VirtualHost *:80>
    ServerName $DOMINIO
$ALIASES
    # 308: se conserva el método (POST de la réplica de alta disponibilidad, subidas…)
    RedirectMatch 308 ^/(.*)\$ https://$DOMINIO/\$1
</VirtualHost>
<VirtualHost *:443>
    ServerName $DOMINIO
$ALIASES
    SSLEngine on
    SSLCertificateFile    $CERT
    SSLCertificateKeyFile $CLAVE
    SSLProtocol -all +TLSv1.2 +TLSv1.3
    # Quien entra por https://IP u otro nombre pasa a https://dominio
    RewriteEngine On
    RewriteCond %{HTTP_HOST} !^$DOMINIO(:443)?\$ [NC]
    RewriteRule ^/(.*)\$ https://$DOMINIO/\$1 [R=308,L]
    ProxyPreserveHost On
    ProxyTimeout 300
    RequestHeader set X-Forwarded-Proto "https"
    ProxyPass        / http://127.0.0.1:$PORT/
    ProxyPassReverse / http://127.0.0.1:$PORT/
    LimitRequestBody 26214400
    ErrorLog \${APACHE_LOG_DIR}/$SERVICE-error.log
    CustomLog \${APACHE_LOG_DIR}/$SERVICE-access.log combined
</VirtualHost>
EOF
fi
if ! reload_web; then
  cp "$VHOST.antes-https" "$VHOST"; reload_web || true
  die "El servidor web no acepta la configuración: he dejado la de antes"
fi

# al renovarse el certificado, el servidor web lo vuelve a leer
if [[ "${MODO:-}" == letsencrypt ]]; then
  install -d /etc/letsencrypt/renewal-hooks/deploy
  cat > /etc/letsencrypt/renewal-hooks/deploy/$SERVICE-recargar.sh <<EOF
#!/bin/sh
# Lo escribe deploy/https.sh: recarga el servidor web del ERP con el certificado renovado
systemctl reload $([[ $WEB == nginx ]] && echo nginx || echo apache2)
EOF
  chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/$SERVICE-recargar.sh
fi

# ---------- cortafuegos (solo si ya está activo) ----------
if command -v ufw >/dev/null && ufw status 2>/dev/null | grep "Status: active" >/dev/null; then
  ufw allow 443/tcp >/dev/null && log "Cortafuegos: puerto 443 abierto"
fi

# ---------- el ERP sabe que va por HTTPS ----------
if (( ! SOLO_WEB )); then
  log "Ajustando el ERP (URL pública y cookie solo por HTTPS)"
  set_env PUBLIC_URL "https://$DOMINIO"
  set_env COOKIE_SECURE 1
  set_env TRUST_PROXY 1
  set_db_url "https://$DOMINIO" "http://"
  systemctl restart "$SERVICE"
  for _ in $(seq 1 30); do curl -fsS --noproxy "*" "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break; sleep 1; done
fi

# ---------- comprobación ----------
CURL_K=(); (( PRUEBA )) && CURL_K=(-k)
[[ "${MODO:-}" == propio ]] && CURL_K=(-k) # la autoridad propia no está en este servidor
if curl -fsS --noproxy "*" "${CURL_K[@]}" --resolve "$DOMINIO:443:127.0.0.1" "https://$DOMINIO/api/health" >/dev/null 2>&1; then
  echo "✔ El ERP responde en https://$DOMINIO"
else
  warn "No he podido comprobar https://$DOMINIO/api/health desde el propio servidor: revisa 'journalctl -u $SERVICE' y el servidor web"
fi
IP_DNS="$(getent hosts "$DOMINIO" | awk '{print $1}' | head -1 || true)"
if [[ -z "$IP_DNS" ]]; then
  warn "$DOMINIO todavía no resuelve a ninguna IP. Crea en el DNS (público o el interno de la red/VPN) un registro A"
  warn "con la IP de este servidor: $(hostname -I 2>/dev/null | awk '{print $1}')"
else
  echo "  $DOMINIO → $IP_DNS"
fi
if [[ "${MODO:-}" == letsencrypt ]]; then
  if [[ -x $ARSYS_VENV/bin/certbot && -f /etc/systemd/system/erp-certbot-renovar.timer ]]; then
    echo "  Renovación automática: $(systemctl is-active --quiet erp-certbot-renovar.timer && echo 'activa (erp-certbot-renovar.timer)' || echo 'revisa erp-certbot-renovar.timer')"
    echo "  Comprobarla sin tocar nada: sudo $ARSYS_VENV/bin/certbot renew --dry-run"
  else
    echo "  Renovación automática: $(systemctl list-timers 2>/dev/null | grep certbot >/dev/null && echo 'activa (certbot.timer)' || echo 'revisa que exista certbot.timer o un cron de certbot')"
    echo "  Comprobarla sin tocar nada: sudo certbot renew --dry-run"
  fi
fi
echo "  Si tienes réplica de alta disponibilidad, pon su dirección con https:// en Ajustes → Alta disponibilidad."
