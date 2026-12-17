# Instalación en servidor Ubuntu 24.04

> Manual paso a paso con pantallas: [docs/MANUAL-INSTALACION.md](../docs/MANUAL-INSTALACION.md).
>
> Manual de usuario con pantallas (para quien usa el ERP): [docs/MANUAL-USUARIO.md](../docs/MANUAL-USUARIO.md).

Guía para el servidor interno (`192.168.0.201`) y, después, para el de producción. Los dos funcionan igual:
el código se descarga con **git** y se actualiza con **git pull**.

Lo que se instala: Node.js 22, MariaDB, la aplicación como servicio (`erp`, arranca sola al reiniciar),
un virtual host en Nginx (o en Apache si ya está funcionando en el servidor) y una copia de seguridad diaria.

Node.js se instala con `deploy/node-instalar.sh`, que prueba por orden: un `node-v22.x.x-linux-*.tar.gz` copiado a mano
en `/root` (servidores sin Internet), el repositorio NodeSource y los binarios oficiales de nodejs.org (comprobados con
su SHA-256). Todas las descargas tienen tiempo máximo y, si IPv6 no funciona, se usa IPv4. Si algún paso falla, los
scripts dicen la línea y la orden que ha fallado.

Para crear el paquete de instalación de un servidor nuevo: `bash deploy/crear-paquete.sh` (copia limpia con `.git`).

---

## 1. Dar acceso al servidor al repositorio (una sola vez por servidor)

El repositorio es privado, así que el servidor necesita una **clave de despliegue** de solo lectura.

En el servidor, como root:

```bash
sudo -i
```

```bash
ssh-keygen -t ed25519 -N "" -C "erp-$(hostname)" -f /root/.ssh/erp_deploy
```

```bash
cat /root/.ssh/erp_deploy.pub
```

Copia la línea que aparece y añádela en GitHub: repositorio **itadminreto/erp → Settings → Deploy keys → Add deploy key**
(ponle de nombre el del servidor y **no** marques *Allow write access*).

Después indica a git que use esa clave con GitHub:

```bash
cat >> /root/.ssh/config <<'EOF'
Host github.com
  IdentityFile /root/.ssh/erp_deploy
  IdentitiesOnly yes
EOF
```

## 2. Descargar la aplicación

Siempre en `/opt/erp` (el servicio no tiene acceso a `/root` ni `/home`):

```bash
git clone -b claude/beautiful-archimedes-9cw7x1 git@github.com:itadminreto/erp.git /opt/erp
```

> Si más adelante fusionáis los cambios en la rama `main`, usa `-b main`.

## 3. Instalar

Cambia el email por el del administrador:

```bash
SERVER_NAME=192.168.0.201 ADMIN_EMAIL=admin@tuempresa.com bash /opt/erp/deploy/instalar.sh
```

Al terminar muestra la **dirección**, el **usuario** y una **contraseña temporal** (apúntala: solo se muestra una vez;
al entrar te obligará a cambiarla).

Abre `http://192.168.0.201` desde cualquier equipo de la red.

### Primeros pasos en la aplicación

1. **Empresas** → crea tu empresa (no se crea ninguna de ejemplo).
2. **Centros** → crea los centros de trabajo / coste.
3. **Usuarios** → crea los usuarios y asígnales empresa › centro › rol.
4. **Ajustes** → configura el correo saliente (SMTP) si vas a enviar contraseñas por email.

---

## Servidor nuevo desde cero (y recuperar una copia)

Todo con el paquete de instalación (`erp-instalacion-….tar.gz`), sin necesitar antes la clave de GitHub:

```bash
sudo tar xzf erp-instalacion-*.tar.gz -C /opt && sudo chown -R root:root /opt/erp
```
```bash
sudo -i SERVER_NAME=192.168.0.201 ADMIN_EMAIL=admin@tuempresa.com bash /opt/erp/deploy/instalar.sh
```

Al terminar, el instalador:

1. **Pregunta si quieres recuperar una copia** (escribe la ruta del archivo, o Intro para empezar de cero).
   También se puede indicar de antemano: `RESTAURAR=/root/erp-copia-completa_….tar`.
2. Muestra la dirección y el usuario.
3. **Genera la clave de GitHub** de este servidor, muestra los datos del repositorio y el enlace directo para darla de alta
   (*itadminreto/erp → Settings → Deploy keys*), espera a que la añadas y comprueba que funciona. Si lo dejas para luego:
   `sudo bash /opt/erp/deploy/github-clave.sh`.

### Con una ISO (Ubuntu Server 24.04 + ERP de una vez)

`deploy/crear-iso.sh` hace una ISO que instala Ubuntu y el ERP: el instalador de Ubuntu solo pregunta la red, el
disco y el usuario (idioma, teclado, zona horaria y SSH ya puestos) y el ERP se instala solo en el primer arranque
(`erp-primer-arranque.service`; no necesita Internet porque la ISO lleva el paquete sin conexión). El usuario y la contraseña inicial quedan en
`/root/ERP-INSTALACION.txt`; el detalle, en `/var/log/erp-instalacion.log`.

```bash
sudo apt install xorriso
```
```bash
bash /opt/erp/deploy/crear-iso.sh --nombre erp.midominio.org --admin admin@midominio.org --salida /root/isos
```

Sin `--ubuntu ruta.iso`, descarga la última Ubuntu Server 24.04 de releases.ubuntu.com y comprueba su SHA256. Pasos
con pantallas: apartado 16 de [docs/MANUAL-INSTALACION.md](../docs/MANUAL-INSTALACION.md). Si el primer arranque
falla: `sudo systemctl start erp-primer-arranque`. `--sin-offline` hace una ISO más pequeña que sí necesita
Internet; `--offline erp-offline-FECHA.tar.gz` usa un paquete sin conexión ya hecho.

### Sin Internet en el servidor

En un equipo con Internet: `bash deploy/crear-offline.sh` → `erp-offline-FECHA.tar.gz` (~420 MB: repositorio apt
local con los paquetes de Ubuntu 24.04 y sus dependencias, más la última versión de lo que trae Ubuntu Server, Node.js 22, caché de npm y ruedas de pip para Python
3.12). En el servidor: `sudo tar xzf erp-offline-*.tar.gz -C /opt` y `instalar.sh` como siempre: si no llega al
espejo de Ubuntu (o con `OFFLINE=1`) instala desde `/opt/erp-offline` (`OFFLINE=0` lo desactiva); si apt tuviera que desinstalar algo del servidor, se para antes y lo dice. GitHub, HTTPS con
Let's Encrypt y las actualizaciones quedan para cuando haya Internet.

### Copias para llevar a otro servidor

| Copia | Cómo se hace | Qué lleva |
|---|---|---|
| **Copia completa** (recomendada) | `sudo bash /opt/erp/deploy/copia-completa.sh [/carpeta/destino]` | Base de datos, claves (`erp.env`) y archivos del almacén en disco. Un solo `.tar` |
| Copia diaria del sistema | Automática a las 03:15 en `/var/backups/erp` | Base de datos (`.sql.gz`) y `erp.env_FECHA` al lado |
| Copia de la aplicación | *Ajustes → Copias de seguridad* | Base de datos (`.json.gz`), sin claves ni archivos |

Recuperar cualquiera en un servidor ya instalado (sustituye todos sus datos; antes hace una copia de lo que hay):

```bash
sudo bash /opt/erp/deploy/restaurar.sh /ruta/erp-copia-completa_2026-12-04_0315.tar
```

- La copia completa y la diaria traen las **claves del servidor antiguo** (`APP_SECRET`), así se siguen leyendo las
  contraseñas guardadas. Para una copia `.json.gz` de otro servidor: `--clave /ruta/erp.env` (el de aquel servidor).
- Archivos del almacén aparte: `--archivos /ruta/carpeta` o `--archivos archivos.tar`.
- La copia completa lleva las claves: **guárdala en un sitio seguro** (solo root puede leerla).
- Si los archivos están en un NAS o S3, la copia completa no los lleva (`--sin-archivos`): el servidor nuevo los lee de allí.

## Actualizar a una versión nueva

```bash
sudo bash /opt/erp/deploy/actualizar.sh
```

Hace una copia de seguridad, `git pull`, instala dependencias, ajusta MariaDB, reinicia el servicio y comprueba que responde.
Si algo falla te indica el comando para volver a la versión anterior.

## Ajustes de MariaDB

`instalar.sh` y `actualizar.sh` ejecutan `deploy/mariadb-ajustes.sh`, que escribe `/etc/mysql/mariadb.conf.d/90-erp.cnf`
según el servidor:

| Ajuste | Valor |
|---|---|
| Memoria para datos (`innodb_buffer_pool_size`) | 256 MB con 2 GB de RAM o menos · 40 % hasta 4 GB · 50 % hasta 16 GB · 60 % con más (dejando siempre 2 GB para el sistema y la aplicación) |
| Diario de cambios (`innodb_log_file_size`) | ¼ de la memoria anterior (entre 256 MB y 2 GB) |
| Tamaño de paquete (`max_allowed_packet`) | 256 MB: fotos y PDF grandes, y restaurar copias (de serie, 16 MB) |
| Disco (`innodb_io_capacity`) | SSD/NVMe 2000 · máquina virtual 1000 · disco mecánico 200 |
| Consultas lentas | Las de más de 2 s, en `/var/log/mysql/mariadb-slow.log` |
| Seguridad | Cada guardado queda en disco al momento (sin pérdidas si se va la luz) |

Solo reinicia MariaDB si algo cambia (unos segundos), y si no arranca con los ajustes nuevos vuelve sola a los anteriores.
Si se amplía la RAM del servidor, se recalcula en la siguiente actualización (o a mano). El panel del sistema (Inicio del
super admin) muestra la memoria asignada.

```bash
sudo bash /opt/erp/deploy/mariadb-ajustes.sh          # aplicar ahora
sudo bash /opt/erp/deploy/mariadb-ajustes.sh --ver    # ver qué pondría, sin cambiar nada
sudo ERP_DB_POOL=8G bash /opt/erp/deploy/mariadb-ajustes.sh   # fijar la memoria a mano
```

Para ajustes propios usa `/etc/mysql/mariadb.conf.d/91-erp-local.cnf` (se lee después y no se toca). Si editas a mano
`90-erp.cnf` y quitas su primera línea, el script deja de cambiarlo.

## Almacén de archivos (escaneos, PDF, fotos)

Los archivos se guardan fuera de la base de datos, de serie en `/var/lib/erp/archivos`. Para llevarlos a un NAS o a otro
sitio: *Ajustes → 🗄️ Almacén de archivos → ➕ Añadir almacén* (NFS, SMB, disco, S3/MinIO, SFTP o FTP), **Probar**,
**Usar para los nuevos** y, si se quiere, **Pasar aquí todos**.

`instalar.sh` y `actualizar.sh` ejecutan `deploy/almacen-sistema.sh`, que:

- instala `cifs-utils` y `nfs-common` (montar carpetas de Windows/NAS);
- crea la cola de montaje `/var/lib/erp-montaje` y la unidad `erp-almacen.path`, que monta las carpetas de red como root
  con `deploy/almacen-montar.js` (la aplicación sigue sin permisos de root);
- deja escribir al servicio en `/mnt`, `/srv` y `/media` (`/etc/systemd/system/erp.service.d/almacen.conf`).

Para un **segundo disco** en este servidor: móntalo (p. ej. en `/srv/archivos`), dale la carpeta al usuario del servicio
(`sudo chown erp:erp /srv/archivos`) y añádelo como «Disco de este servidor».

En el **NAS**:

- **NFS** (Synology: *Carpeta compartida → Editar → Permisos NFS*): la IP de este servidor con lectura/escritura y
  «Asignar todos los usuarios a admin» (o el UID del usuario `erp`: `id -u erp`).
- **SMB**: un usuario solo para el ERP con lectura/escritura en la carpeta.

Comprobar el montaje:

```bash
findmnt /mnt/erp/almacen-2                 # (el número es el del almacén)
systemctl status 'mnt-erp-almacen\x2d2.mount'
journalctl -u erp-almacen -n 20            # lo que ha hecho el ayudante de montaje
```

**Copias**: las copias del ERP llevan la lista de archivos, no los archivos. Copia también el almacén (instantáneas del NAS,
versionado de S3 o `rsync -a /var/lib/erp/archivos/ destino/`: los archivos nunca cambian, solo se añaden).

## Alta disponibilidad (réplica y almacén de copias)

En **Ajustes** del super admin:

- **Almacén de copias**: cada copia de seguridad se guarda también en otro almacén (un NAS, SFTP, FTP o S3
  dado de alta en «Almacenamiento de archivos», sin activarlo para los datos), con sus propios días de
  retención. Si se marca, se copian también los archivos (escaneos, PDF, fotos), solo los nuevos cada vez.
  Desde allí se puede «Traer a este servidor» una copia y restaurarla.
- **Réplica en otro servidor**: en el principal, «Crear clave de sincronización» (se puede limitar a la IP de
  la réplica). En el segundo servidor (instalado con `instalar.sh` y la **misma versión**), «Este servidor como
  réplica» con la dirección del principal y la clave. Cada X minutos la réplica se trae **solo lo que ha
  cambiado** (altas, cambios y borrados, por bloques de filas; ver `server/syncdelta.js`) y los archivos nuevos;
  la primera vez, al actualizar, al cambiar de principal y una vez por semana se trae todo («⟳ Copia completa»
  lo fuerza). El estado de la última sincronización se guarda en `<datos>/replica-estado.json`.
  Arriba se ve el aviso «Servidor de réplica»: lo que se cambie allí se pierde (como tarde, en la copia completa).
- **Si el principal cae**: en la réplica, «⭐ Pasar a principal» y que todos entren en ella (cambiando el DNS
  o la dirección). Cuando el antiguo principal vuelva, se configura como réplica del nuevo.
- Actualiza siempre primero la réplica y después el principal (la réplica no acepta datos de una versión más nueva).

## Trabajar sin conexión

Activado por defecto (Ajustes generales → «📡 Permitir trabajar sin conexión»). Funciona en cualquier navegador,
también cuando el ERP va por http (p. ej. `http://192.168.1.10`):
- Lo que se ha abierto con red (listados, fichas) se guarda en el dispositivo y se puede consultar sin ella
  (o con el servidor caído). Se borra al cerrar sesión o si entra otra persona en ese dispositivo.
- Las altas y modificaciones hechas sin red se guardan en el dispositivo («⏳ N cambios sin enviar», abajo a la
  derecha) y se envían solas al volver la conexión. Las altas no se duplican aunque se reenvíen.
- Control de conflictos (también con red): al guardar solo se envían los campos cambiados; si otra persona ha
  cambiado esos mismos campos desde que se abrió la ficha, no se pisa nada y se pregunta, campo a campo, con qué
  valor quedarse.
- Con el ERP por **http**, todo lo anterior funciona mientras la pestaña siga abierta. Para poder **abrir o
  recargar** el ERP sin red (o instalarlo como app) hace falta **HTTPS**: el navegador solo guarda la propia
  aplicación en el dispositivo con HTTPS. Si se recarga sin red por http, los cambios pendientes no se pierden:
  se envían la próxima vez que se abra el ERP con conexión.

## Verificación en dos pasos (doble factor)

Es opcional. Cada usuario puede activarla en «Mi cuenta» con una app de autenticación del móvil (Google Authenticator, Microsoft Authenticator, FreeOTP…); al entrar se le pide, además de la contraseña, el código de 6 cifras de la app (o uno de sus códigos de recuperación).

- Para **exigírsela a un usuario concreto**, marca en su ficha (Administración → Usuarios) la casilla «🔐 Verificación en dos pasos (doble factor) obligatoria». La próxima vez que entre tendrá que configurarla y, mientras la casilla siga marcada, no podrá desactivarla. En la lista sale «🔐 Pendiente» hasta que la configure.
- En Ajustes se puede exigir a todos los super administradores.
- Si alguien pierde el móvil y los códigos, el super admin se la quita desde su ficha («Quitar») y podrá volver a configurarla.

## Plantillas de impresión (PDF)

Cada aplicación puede tener sus propias plantillas para imprimir o sacar PDF de sus fichas (albaranes, partes, certificados…). Se crean en **Administración → Aplicaciones → (la aplicación) → Plantillas de impresión**:

- El diseñador muestra la hoja a tamaño real (A4, A5, A6, carta o medida propia, vertical u horizontal). Los elementos se añaden desde la paleta: texto libre, campo de la ficha, logotipo, imagen, firma, código QR, línea, recuadro y tabla de una sublista.
- Se colocan arrastrando y se redimensionan desde la esquina (ajuste a 1 mm; con Alt se mueve libre). Con el teclado: flechas para mover, Supr para borrar, Ctrl+D para duplicar, Ctrl+Z / Ctrl+Y para deshacer y rehacer y Ctrl+S para guardar.
- En los textos se pueden poner huecos como `{{campo}}`, `{{_number}}`, `{{_hoy}}`, `{{_usuario}}`, `{{_empresa}}`, `{{_cif}}` o `{{_direccion}}`, que se rellenan con los datos de cada ficha.
- «Imprimir prueba» y «PDF de prueba» usan la ficha de muestra elegida arriba.
- La plantilla marcada **por defecto** es la que usan los botones Imprimir y PDF de la ficha. Las demás salen en el menú «📄 ▾» de la ficha y en «🖨 Con plantilla» al seleccionar varias fichas en la lista (una página por ficha).
- Si una aplicación no tiene plantillas, se sigue imprimiendo la ficha estándar de siempre. Las plantillas entran en las copias de seguridad y en la réplica.

## Programa de fichas (Asociación Reto)

Al actualizar se instalan solas dos aplicaciones nuevas:

- **Pre-ingresos**: datos iniciales (aunque estén incompletos), derivación, documentos aportados, valoración y **centro asignado** (puede ser de otra comunidad). Cuando el estado es «Aprobado» aparece el botón **🏠 Dar ingreso**: crea la ficha en el centro asignado (o actualiza la que ya exista con el mismo DNI), abre una estancia nueva y deja el pre-ingreso como «Ingresado». Al escribir el nombre, el apellido o el DNI avisa si esa persona ya tiene ficha, con un enlace a su historial.
- **Fichas**: datos iniciales, personales, contacto, ingreso y sociales, con subapartados:
  - **Estancias** (historial de ingresos): normas de ingreso y protección de datos firmadas, inventario de pertenencias con fotos y firma, y la baja (voluntaria, terapéutica o traslado) con la devolución de pertenencias y, si se niega a firmar, 2 testigos.
  - **Incidencias**: problemas en estancias anteriores (lo ve quien atiende un nuevo ingreso).
  - **Autorizados**: familiares a los que se puede informar.
  - **Curso clínico** y **Situación jurídica**: datos sensibles **aparte**, con **permisos propios** (no los de Fichas) y **cada consulta queda en la auditoría** («Consulta (datos sensibles)»). Se guardan en registros separados unidos solo por el Nº de ficha. Además, el navegador **no guarda copia** de ellos para trabajar sin conexión.

Todos los apartados tienen su espacio de observaciones, y los campos condicionales («¿Cuáles?», «¿Por qué?»…) solo aparecen si se marca «Sí».

Plantillas PDF incluidas: **Autorización a familiares** (en Fichas), **Baja voluntaria** e **Inventario de pertenencias** (en Estancias). Se pueden retocar en *Apps y campos › Plantillas*.

**Roles**: se crean cuatro roles propuestos que hay que **asignar a los usuarios** de la empresa de Reto (los roles genéricos no ven fichas):

| Rol | Ve |
|---|---|
| Fichas · Acogida | Pre-ingresos, fichas, estancias, incidencias y autorizados (alta y edición). Sin datos médicos ni judiciales. |
| Fichas · Sanitario | Curso clínico (alta y edición) y consulta de fichas, estancias e incidencias. |
| Fichas · Jurídico | Situación jurídica (alta y edición) y consulta de fichas, estancias e incidencias. |
| Fichas · Consulta | Solo ver, sin datos médicos ni judiciales. |

Se pueden cambiar en *Roles y políticas*: «Curso clínico 🔒» y «Situación jurídica 🔒» aparecen como filas propias. Cualquier otro subapartado puede tener permisos propios marcando «Permisos propios por rol» en sus propiedades.

## Pasar a producción

En el servidor de producción repite los pasos 1, 2 y 3 con su IP o dominio:

```bash
SERVER_NAME="erp.tuempresa.com" ADMIN_EMAIL=admin@tuempresa.com bash /opt/erp/deploy/instalar.sh
```

### HTTPS (también solo en la red local o por VPN, sin aviso de certificado)

`deploy/https.sh` lo deja todo hecho:
- pide un certificado real a Let's Encrypt validando el dominio **por DNS**, así que el servidor **no tiene que estar
  abierto a Internet**;
- pone Nginx o Apache en el puerto 443 y hace que http lleve a https; con una sola dirección: entrar por `http://IP`
  (la privada o, en el futuro, la pública) lleva a `https://dominio` sin aviso. `https://IP` siempre avisa, porque
  nadie firma certificados para IP privadas: hay que entrar por el nombre (ver el apartado 11.3 del manual de instalación);
- ajusta el ERP (`PUBLIC_URL`, `COOKIE_SECURE=1`, la URL pública de Ajustes);
- deja la **renovación automática** (certbot.timer, o erp-certbot-renovar.timer con Arsys; recarga el servidor web al renovar).

Antes:
1. Elige un nombre dentro de vuestro dominio, p. ej. `erp.midominio.org`.
2. Crea un registro **A** que apunte a la IP del servidor. Vale la IP interna (192.168.x.x o la de la VPN), en el DNS
   público o solo en el DNS interno de la red y de la VPN.
3. Saca en el panel de vuestro proveedor DNS una **clave de API** que pueda editar esa zona (en Cloudflare: un token
   con permiso *Zone → DNS → Edit*). El script la pide al ejecutarlo (no se ve al escribirla) y la guarda solo para root.

```bash
sudo bash /opt/erp/deploy/https.sh --dominio erp.midominio.org --dns cloudflare --email informatica@midominio.org --prueba
```

Con `--prueba` usa el certificado de pruebas de Let's Encrypt (el navegador avisará). Si todo va bien, repite sin
`--prueba` para el definitivo.

```bash
sudo bash /opt/erp/deploy/https.sh --dominio erp.midominio.org --dns cloudflare --email informatica@midominio.org
```

- **Proveedores DNS**: `cloudflare`, `ovh`, `arsys`, `route53`, `digitalocean`, `rfc2136` (servidor DNS propio, p. ej.
  BIND) y `manual`. En `manual` creas tú el registro TXT que indica certbot, y hay que repetirlo antes de 90 días.
  Si vuestro proveedor no está (IONOS, Dinahosting…), lo más sencillo es llevar la gestión del DNS del dominio
  a Cloudflare (gratis), o usar `manual`.
- **Arsys** (`--dns arsys`):
  1. En el panel de Arsys, en el dominio → DNS, activa el **acceso por API** y copia la **clave de la API**.
  2. El servidor tiene que poder salir a `api.servidoresdns.net`, puerto **54321** (la API de Arsys), y a `pypi.org`.
  3. Ejecuta `https.sh` con `--dns arsys`: pide la clave (no se ve al escribirla). Toma como zona y usuario de la API
     el dominio base (`midominio.org`); si no es así, pásalos con `ARSYS_DOMAIN=… ARSYS_API_LOGIN=…` delante del comando.
  - Usa el plugin `certbot-dns-arsys` (de terceros, en PyPI; no es de Arsys ni de certbot). Se instala aparte, en
    `/opt/erp-certbot`, sin tocar el Python del sistema, y renueva con su propio temporizador
    (`erp-certbot-renovar.timer`; se desactiva `certbot.timer`). Comprobar la renovación:
    `sudo /opt/erp-certbot/bin/certbot renew --dry-run`.
- **Certificado de una autoridad propia** (p. ej. la del dominio de Windows): `--cert cert.pem --clave clave.pem`.
  Los equipos tienen que tener instalada esa autoridad.
- **Comprobar la renovación**: `sudo certbot renew --dry-run`.
- **Volver a http**: `sudo bash /opt/erp/deploy/https.sh --quitar`. Los navegadores que ya entraron por HTTPS lo
  recuerdan hasta 180 días (HSTS).
- **Reinstalar** con `instalar.sh` mantiene HTTPS.
- **Alta disponibilidad**: en la réplica, el mismo script con su propio nombre (p. ej. `erp2.midominio.org`). En
  *Ajustes → Alta disponibilidad* pon las direcciones con `https://`.

### ¿Llevar los datos del servidor interno a producción?

Desde la propia aplicación: **Ajustes → 🚚 Llevar a otro servidor**. Instala primero el servidor nuevo (pasos 1–3) y,
en él, «🌐 Traer de otro servidor» con la dirección del servidor antiguo y el código que da «🔑 Preparar traslado directo».
Pregunta si quieres **solo la estructura** o **todos los datos**, y las contraseñas guardadas pasan sin copiar `APP_SECRET`.
Si los servidores no se ven por la red, usa «📦 Crear paquete» y «📦 Traer desde un paquete».

### Con HTTPS, además

- **App instalable**: en el móvil o el ordenador, menú del usuario → «📲 Instalar como aplicación» (necesita HTTPS).
- **Avisos en el escritorio**: menú del usuario → «🔔 Avisos en el escritorio»; avisa de mensajes y avisos aunque el ERP
  esté en segundo plano.

## Integraciones por API

Para que otro programa lea o escriba registros: **Ajustes → 🔑 Acceso por API → Nueva clave**. La clave actúa como el
usuario elegido, con sus permisos (crea un usuario solo para eso). Se muestra una sola vez.

```bash
curl -H "Authorization: Bearer erpk_XXXXXXXX_..." https://erp.tuempresa.com/api/apps/recados/records?q=router
```

Con `-H "X-Company-Id: <id>"` se trabaja en otra empresa del usuario. Puede caducar, limitarse a unas IP y revocarse;
todo lo que hace queda en el historial como «Usuario (API: nombre de la clave)».

## Pruebas automáticas (GitHub Actions)

En cada envío al repositorio, GitHub comprueba la sintaxis y pasa todas las pruebas contra un MariaDB
(`.github/workflows/ci.yml`). El resultado sale en la pestaña **Actions** del repositorio y junto a cada commit.

---

## Dónde está cada cosa

| Qué | Dónde |
|---|---|
| Código (git) | `/opt/erp` |
| Configuración y claves | `/etc/erp/erp.env` (solo root) — **haz copia** |
| Copias de seguridad diarias del sistema (03:15, 14 días) | `/var/backups/erp` |
| Copias hechas desde la aplicación (*Ajustes → Copias de seguridad*) | `/var/lib/erp/backups` |
| Escaneos, PDF y fotos (almacén de serie) | `/var/lib/erp/archivos` — **haz copia** |
| Carpetas de red montadas (almacenes SMB/NFS) | `/mnt/erp/almacen-<n>` |
| Copia manual | `sudo bash /opt/erp/deploy/backup.sh` |
| Ver registros del servicio | `journalctl -u erp -f` |
| Errores del servidor (también en *Inicio → Errores del servidor*) | `/var/lib/erp/logs/errores.log` (rota solo, máx. ~25 MB) |
| Auditoría antigua archivada (*Ajustes → Auditoría: retención*) | `/var/lib/erp/auditoria/*.jsonl.gz` |
| Reiniciar / estado | `systemctl restart erp` · `systemctl status erp` |
| Virtual host | `/etc/nginx/sites-available/erp` (o `/etc/apache2/sites-available/erp.conf`) |

## Problemas frecuentes

- **No abre la página desde otro equipo:** comprueba que el cortafuegos permite el puerto 80 (`ufw status`) y que el
  servicio está activo (`systemctl status erp`).
- **`Permission denied (publickey)` al clonar:** la clave de despliegue no está añadida en GitHub o falta el paso de `/root/.ssh/config`.
- **Error 502 en el navegador:** el servicio no está arrancado; mira `journalctl -u erp -n 50`.
