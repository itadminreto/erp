# Manual de instalación del ERP

Guía paso a paso para instalar el ERP en un servidor nuevo y dejarlo listo: desde el servidor recién instalado
hasta el primer usuario, las copias de seguridad, HTTPS y la réplica. Está pensada para seguirla de principio a fin.

> **Sobre las pantallas.** Las del navegador son capturas reales de una instalación recién hecha (datos de ejemplo:
> «Asociación Ejemplo», `192.168.0.201`). Las del terminal reproducen los mensajes que muestran los scripts; entre
> mensaje y mensaje puede salir más texto (marcado con «…»), y los números de versión pueden cambiar.

**Índice**

1. [Antes de empezar](#1-antes-de-empezar)
2. [Preparar el servidor](#2-preparar-el-servidor)
3. [Copiar el paquete al servidor](#3-copiar-el-paquete-al-servidor)
4. [Ejecutar el instalador](#4-ejecutar-el-instalador)
5. [Acceso a GitHub para las actualizaciones](#5-acceso-a-github-para-las-actualizaciones)
6. [Comprobar que funciona](#6-comprobar-que-funciona)
7. [Primer acceso](#7-primer-acceso)
8. [Ajustes básicos](#8-ajustes-básicos)
9. [Empresa, centros y usuarios](#9-empresa-centros-y-usuarios)
10. [Copias de seguridad](#10-copias-de-seguridad)
11. [HTTPS](#11-https)
12. [Alta disponibilidad (opcional)](#12-alta-disponibilidad-opcional)
13. [Actualizar](#13-actualizar)
14. [Problemas frecuentes](#14-problemas-frecuentes)
15. [Lista final de comprobación](#15-lista-final-de-comprobación)
16. [Otra forma: instalar con la ISO](#16-otra-forma-instalar-con-la-iso)
17. [Instalar sin Internet](#17-instalar-sin-internet)

---

## 1. Antes de empezar

### Lo que hace falta

| Qué | Recomendado |
|---|---|
| Sistema | **Ubuntu Server 24.04 LTS**, recién instalado (físico o máquina virtual) |
| Procesador y memoria | 2 núcleos y 4 GB de RAM (funciona con 2 GB; con más, MariaDB usa más memoria y va más rápido) |
| Disco | 40 GB para el sistema y la base de datos, más el espacio de los escaneos, PDF y fotos (o un NAS) |
| Red | **IP fija** en la red local (en los ejemplos, `192.168.0.201`) |
| Acceso | Un usuario con `sudo` y acceso por SSH (o la consola del servidor) |
| Internet (salida) | Durante la instalación y las actualizaciones: repositorios de Ubuntu, `nodejs.org` / `deb.nodesource.com`, `registry.npmjs.org` y `github.com` (puerto 22) |
| Paquete | `erp-instalacion-AAAAMMDD-xxxxxxx.tar.gz` (el que te pasa informática) |

Y un ordenador de la red con un navegador actual (Chrome, Edge o Firefox) para el primer acceso.

### Qué se instala

- **Node.js 22**, **MariaDB** y la aplicación como servicio `erp` (arranca sola al encender el servidor).
- **Nginx** como servidor web en el puerto 80 (o **Apache**, si ya estaba funcionando en el servidor).
- El lector de documentos (OCR local, para leer DNI, NIE y pasaportes con la cámara).
- Una **copia de seguridad diaria** a las 03:15 en `/var/backups/erp`.

### Datos que conviene tener a mano

- La IP del servidor (o el nombre, si ya tenéis uno: `erp.miasociacion.org`).
- El **correo del administrador** (será el usuario del super administrador).
- Los datos del **correo saliente** (servidor SMTP, puerto, usuario y contraseña), para enviar avisos y contraseñas.
- Si vais a usar HTTPS: acceso al panel del proveedor del dominio (p. ej. Arsys).

---

## 2. Preparar el servidor

> **¿Tienes la ISO del ERP?** Con ella, Ubuntu y el ERP se instalan de una vez desde un USB o en una máquina virtual,
> y te saltas los pasos 2 a 4. Ver el [apartado 16](#16-otra-forma-instalar-con-la-iso).

Entra en el servidor (por SSH o en su consola), hazte root y pon el sistema al día:

![Preparar el servidor](img/manual/t01-preparar.png)

```bash
sudo -i
```

```bash
apt update && apt -y upgrade
```

```bash
timedatectl set-timezone Europe/Madrid
```

- `lsb_release -ds` debe decir **Ubuntu 24.04**.
- `hostname -I` muestra la IP del servidor: debe ser la **fija** que habéis reservado.
- La zona horaria importa: con ella se hacen la copia de las 03:15 y las fechas de la auditoría.

---

## 3. Copiar el paquete al servidor

Desde el ordenador donde tienes el paquete. En **Windows**, abre *PowerShell* en la carpeta del paquete
(en el Explorador: clic derecho en un hueco de la carpeta → «Abrir en Terminal»):

![Copiar el paquete desde Windows](img/manual/t02-copiar-windows.png)

```bash
scp .\erp-instalacion-*.tar.gz admin@192.168.0.201:/tmp/
```

(Cambia `admin` por tu usuario del servidor. También vale WinSCP o FileZilla en modo SFTP.)

Después, **en el servidor**, descomprímelo en `/opt` (tiene que quedar en `/opt/erp`: el servicio no puede leer `/root` ni `/home`):

![Descomprimir en /opt](img/manual/t03-descomprimir.png)

```bash
tar xzf /tmp/erp-instalacion-*.tar.gz -C /opt && chown -R root:root /opt/erp
```

> **¿Vienes de otro servidor?** Copia también la **copia completa** (`erp-copia-completa_….tar`) a `/root`:
> el instalador te preguntará por ella al final (ver el paso 4).

---

## 4. Ejecutar el instalador

Cambia la IP y el correo del administrador por los vuestros:

```bash
SERVER_NAME=192.168.0.201 ADMIN_EMAIL=admin@miasociacion.org bash /opt/erp/deploy/instalar.sh
```

- `SERVER_NAME`: la IP o el nombre con el que se abrirá el ERP. Varios, separados por espacios:
  `SERVER_NAME="erp.miasociacion.org 192.168.0.201"`. Si vas a poner HTTPS (apartado 11), pon primero el nombre.
- `ADMIN_EMAIL`: el usuario del super administrador.

Tarda entre 5 y 15 minutos según la conexión. Cada paso empieza con `==>`:

![El instalador trabajando](img/manual/t04-instalar.png)

Al final pregunta si quieres **recuperar una copia**:

- **Instalación nueva**: pulsa **Intro**.
- **Servidor que sustituye a otro**: escribe la ruta de la copia (p. ej. `/root/erp-copia-completa_2026-12-17_0912.tar`).
  Se recuperan los datos, los usuarios con sus contraseñas, las claves y los archivos.

Y muestra el resumen:

![Instalación completada](img/manual/t05-instalado.png)

> ⚠️ **Apunta la contraseña temporal**: solo se muestra esta vez. Al entrar por primera vez obliga a cambiarla.
> (Si la instalación se cortó antes de este resumen, al repetir el instalador sale la misma contraseña.)

El instalador **se puede repetir** sin problema: no regenera las claves ni borra datos. Si un paso falla, dice la
línea y la orden que ha fallado; arregla la causa (casi siempre la conexión a Internet) y vuelve a lanzarlo.

> **Servidor sin Internet**: prepara antes el paquete «sin conexión» en otro equipo y cópialo al servidor
> (apartado 17). Con él, el instalador no descarga nada.

---

## 5. Acceso a GitHub para las actualizaciones

Justo después del resumen, el instalador prepara una **clave de despliegue** (solo lectura) para que el servidor
pueda descargar las versiones nuevas:

![Clave de GitHub](img/manual/t06-github.png)

1. Abre el enlace que muestra (`https://github.com/itadminreto/erp/settings/keys/new`) con la cuenta de GitHub de informática.
2. En **Title** escribe el nombre que indica (`erp-<nombre del servidor>`).
3. En **Key** pega la línea completa que empieza por `ssh-ed25519`.
4. **No** marques *Allow write access* y pulsa **Add key**.
5. Vuelve al servidor y pulsa **Intro**: comprueba el acceso y dice **✔ Acceso correcto**.

Si no tienes ahora la cuenta de GitHub, escribe `luego`. Más adelante:

```bash
sudo bash /opt/erp/deploy/github-clave.sh
```

---

## 6. Comprobar que funciona

![Comprobaciones](img/manual/t07-comprobar.png)

```bash
systemctl is-active erp mariadb nginx
```

```bash
curl -s http://127.0.0.1:3000/api/health
```

- Los tres servicios deben decir `active` (con Apache, pon `apache2` en lugar de `nginx`).
- La comprobación de salud debe responder `{"ok":true}`.
- Si el cortafuegos (`ufw`) está activo, el instalador abre el **puerto 80**. Si usáis otro cortafuegos, ábrelo para la red local.

---

## 7. Primer acceso

Desde cualquier ordenador de la red, abre `http://192.168.0.201` (la dirección del resumen).
Entra con el **correo del administrador** y la **contraseña temporal**:

![Pantalla de acceso](img/manual/w01-acceso.png)

Lo primero que pide es **cambiar la contraseña**. Escribe la temporal y dos veces la nueva (mínimo 8 caracteres;
mejor una frase larga). Guárdala en el gestor de contraseñas de informática:

![Cambio de contraseña obligatorio](img/manual/w02-cambiar-clave.png)

Llegas al **Inicio** del super administrador:

![Inicio recién instalado](img/manual/w03-inicio.png)

- Arriba a la izquierda sale **«Sin empresa asignada»**: es normal, aún no hay ninguna (se crea en el paso 9).
- **Estado del sistema** avisa de que **no hay ninguna copia de seguridad**: la primera automática se hace esa
  noche a las 03:15, o puedes hacerla ya (paso 10).
- En el menú de la izquierda, bajo **SUPER ADMIN**, están todas las pantallas de administración.

---

## 8. Ajustes básicos

Menú **⚙️ Ajustes**. A la izquierda están los apartados; cada uno tiene su botón **Guardar cambios**.

### 8.1 General

![Ajustes generales](img/manual/w04-ajustes-general.png)

- **Nombre de la plataforma**: sale en el menú, en los correos y en los PDF.
- **URL pública**: la dirección con la que se abre el ERP (`http://192.168.0.201` o, con HTTPS,
  `https://erp.miasociacion.org`). Se usa en los enlaces de los correos y en los códigos QR.
- **Permitir trabajar sin conexión**: déjalo marcado.

### 8.2 Pantalla de acceso

Logo, nombre y texto de bienvenida de la pantalla de entrada, y un aviso legal opcional al iniciar sesión:

![Pantalla de acceso](img/manual/w05-pantalla-acceso.png)

- **Logo**: PNG con fondo transparente o SVG, mejor horizontal (máx. 2 MB).
- **Aviso al iniciar sesión**: para el texto de confidencialidad o protección de datos; puede pedir que lo acepten
  (queda registrado en *Auditoría → Accesos*).

Así queda la pantalla de entrada:

![Pantalla de acceso personalizada](img/manual/w17-acceso-final.png)

### 8.3 Correo por defecto

Para enviar contraseñas, avisos y documentos por correo:

![Correo saliente](img/manual/w06-correo.png)

| Campo | Ejemplo |
|---|---|
| Servidor | `smtp.miasociacion.org` (el de vuestro proveedor de correo) |
| Puerto | `465` con **SSL/TLS directo** marcado, o `587` sin marcarlo |
| Usuario y contraseña | Los de la cuenta que envía |
| Remitente | `ERP Asociación Ejemplo <erp@miasociacion.org>` |

Pulsa **Guardar cambios** y después **✉️ Enviar correo de prueba**. Cada empresa puede tener además su propio
correo de envío (en *Empresas*); este se usa para las que no lo tengan.

---

## 9. Empresa, centros y usuarios

El orden importa: **empresa → centros → usuarios**.

### 9.1 Empresa

Menú **🏢 Empresas → ＋ Nueva empresa**:

![Empresas sin ninguna todavía](img/manual/w07-empresas-vacio.png)

![Nueva empresa](img/manual/w08-nueva-empresa.png)

Rellena al menos el **nombre** y el **CIF** (salen en los PDF y los certificados) y **Guardar**. En la lista se puede
subir su **logo** y configurar su **correo de envío**:

![Lista de empresas](img/manual/w09-empresas.png)

Al crear la primera empresa aparecen en el menú las **aplicaciones** (Fichas, Vehículos, Recados…).

### 9.2 Centros

Menú **📍 Centros → ＋ Nuevo centro**. Los registros se asignan a un centro, y los permisos pueden limitarse por centro:

![Nuevo centro](img/manual/w10-nuevo-centro.png)

- **Empresa**: la del paso anterior.
- **Código** y **Nombre**: p. ej. `CC01` · `Sede central`.
- **Tipo**: centro de trabajo, de coste o los dos.

Si trabajáis con casas (programa de fichas), se crean después en **🏠 Casas**, dentro de cada centro.

### 9.3 Usuarios

Menú **👥 Usuarios → ＋ Nuevo usuario**:

![Nuevo usuario](img/manual/w11-nuevo-usuario.png)

1. **Nombre** y **Email** (es el usuario con el que entra).
2. **Contraseña inicial** y **Debe cambiar la contraseña** marcado: la cambiará al entrar.
3. **Accesos**: pulsa **＋ Añadir acceso** y elige **empresa › centro › casa › rol**. «Todos los centros» da acceso a
   toda la empresa. Un usuario puede tener varios accesos.
4. Opcional: **Verificación en dos pasos obligatoria** (recomendada para los administradores).

![Lista de usuarios](img/manual/w12-usuarios.png)

Pásale la contraseña inicial por un canal seguro; al entrar tendrá que cambiarla.

**Muchos usuarios iguales**: en la lista, pulsa **⧉ Copiar** en uno que ya esté bien hecho. Se abre un usuario nuevo con
sus mismos **accesos** (empresa, centro, casa y rol) y opciones, y al guardar también se copian sus **grupos de trabajo**
y sus **terminales del TPV**. Solo hay que escribir el nombre, el email y la contraseña.

![Copiar un usuario](img/manual/w11b-copiar-usuario.png)

> **Crea un segundo super administrador** (marcando «Super administrador»), para informática: si un día se pierde la
> contraseña del primero, el otro puede cambiarla desde *Usuarios*.

### 9.4 Roles

Menú **🛡️ Roles y permisos**. Vienen hechos los roles habituales (Admin centro, Editor, Consulta), los del programa
de fichas (Acogida, Sanitario, Jurídico, Consulta, Medicación) y los del TPV (Cajero/a, Encargado/a). Se pueden
cambiar o crear otros con **＋ Nuevo rol** (o **⧉ Duplicar** uno parecido y cambiarle algo).

A la izquierda está la lista de roles, con cuántas aplicaciones y cuántos usuarios tiene cada uno. A la derecha, el rol
elegido: su nombre, si es **administrador de centro** o usa **Comunicaciones**, y una fila por aplicación con cuatro
niveles:

| Nivel | Qué puede hacer |
|---|---|
| **Sin acceso** | No ve la aplicación |
| **Consultar** | Solo ver |
| **Trabajar** | Ver, crear y editar (no borrar) |
| **Completo** | Todo: también borrar, papelera, importar, exportar, contraseñas… |

**Detalle ▾** abre los permisos uno a uno, agrupados (registros, papelera, datos, contraseñas…), y la opción **Solo sus
registros**. Si se marca algo que no es uno de los cuatro niveles, la fila sale como **Trabajar +** o **Consultar +**
(ese nivel y algo más). Los cambios no se guardan hasta pulsar **Guardar** en la barra de abajo:

![Roles](img/manual/w13-roles.png)

La pestaña **▦ Cuadro de permisos** pone todos los roles frente a todas las aplicaciones, para ver de un vistazo quién
puede qué. Pulsando una casilla se abre ese rol en esa aplicación:

![Cuadro de permisos](img/manual/w13b-roles-cuadro.png)

Con todo esto, el Inicio ya muestra la empresa y los paneles de sus aplicaciones:

![Inicio con la empresa creada](img/manual/w16-inicio-empresa.png)

---

## 10. Copias de seguridad

Hay tres copias, y conviene tenerlas todas:

| Copia | Cuándo | Dónde | Qué lleva |
|---|---|---|---|
| **Diaria del sistema** | Sola, cada noche a las 03:15 (14 días) | `/var/backups/erp` | Base de datos y claves (`erp.env`) |
| **De la aplicación** | Sola cada día, o a mano | *Ajustes → Copias de seguridad* | Base de datos (sin claves ni archivos) |
| **Completa** | A mano, para llevar a otro servidor | Donde digas | Base de datos, claves y archivos |

### 10.1 Desde la aplicación

**⚙️ Ajustes → 💾 Copias de seguridad**:

![Copias de seguridad](img/manual/w14-copias.png)

- **Copia automática diaria** y los **días que se conservan**.
- **Guardar las copias también en**: un NAS, SFTP, FTP o S3 dado de alta en *Almacén de archivos*. **Muy recomendable**:
  si el servidor se estropea, las copias que solo están en él se pierden con él.
- **💾 Crear copia ahora y descargar**: hace una copia y la descarga en tu ordenador.
- **↩ Restaurar**: vuelve a una copia (antes hace una de lo que hay).

### 10.2 Copia completa (para otro servidor)

![Copia completa](img/manual/t10-copia-completa.png)

```bash
sudo bash /opt/erp/deploy/copia-completa.sh /root
```

> ⚠️ La copia completa y la diaria llevan las **claves** del servidor (`APP_SECRET`, con la que se cifran las contraseñas
> guardadas). Guárdalas en un sitio seguro y con acceso restringido.

Para recuperarla en un servidor nuevo: en el paso 4, escribe su ruta cuando pregunte, o en uno ya instalado:

```bash
sudo bash /opt/erp/deploy/restaurar.sh /root/erp-copia-completa_2026-12-17_0912.tar
```

---

## 11. HTTPS

Con HTTPS el navegador no muestra el aviso de «No seguro», los datos viajan cifrados y funcionan la **cámara en
directo**, el **dictado por voz**, la **app instalable**, los **avisos en el escritorio** y abrir el ERP **sin conexión**.
Sirve también si el ERP solo se usa en la red local o por VPN: el certificado se valida por DNS y **no hace falta
abrir el servidor a Internet**.

### 11.1 Antes

1. Elige un nombre dentro de vuestro dominio, p. ej. `erp.miasociacion.org`.
2. En el DNS crea un registro **A** con la IP del servidor (vale la interna, `192.168.0.201`).
3. Saca la **clave de la API** del proveedor del DNS. En **Arsys**: panel → el dominio → **DNS** → activar el
   **acceso por API** y copiar la clave. El servidor tiene que poder salir a `api.servidoresdns.net` por el **puerto 54321**.

### 11.2 Pedir el certificado

Primero con el certificado **de prueba** (`--prueba`; el navegador avisará, es normal):

```bash
sudo bash /opt/erp/deploy/https.sh --dominio erp.miasociacion.org --dns arsys --email informatica@miasociacion.org --prueba
```

![HTTPS con Arsys](img/manual/t08-https-arsys.png)

La clave de la API se escribe cuando la pide y **no se ve** al escribirla (se guarda solo para root, para las
renovaciones). **No la pegues nunca en un chat ni en un correo.**

Si todo va bien, repite **sin `--prueba`** para el certificado definitivo y comprueba la renovación automática:

```bash
sudo bash /opt/erp/deploy/https.sh --dominio erp.miasociacion.org --dns arsys --email informatica@miasociacion.org
```

```bash
sudo /opt/erp-certbot/bin/certbot renew --dry-run
```

- El script cambia solo la **URL pública** (paso 8.1) a `https://…` y redirige `http` a `https`.
- Otros proveedores: `--dns cloudflare`, `ovh`, `route53`, `digitalocean`, `rfc2136` o `manual` (ver `deploy/LEEME.md`).
- Para volver a http: `sudo bash /opt/erp/deploy/https.sh --quitar`.

> Arsys funciona con un complemento de terceros para certbot (`certbot-dns-arsys`), que se instala aparte en
> `/opt/erp-certbot` y renueva con su propio temporizador (`erp-certbot-renovar.timer`).

### 11.3 Entrar por el nombre, por la IP y, más adelante, desde Internet

Con HTTPS, el ERP tiene **una sola dirección**: `https://erp.miasociacion.org`. Todo lo demás lleva a ella.

| Cómo se entra | Qué pasa |
|---|---|
| `https://erp.miasociacion.org` | Entra, sin avisos. Dentro de la red, el **DNS interno** (registro A → `192.168.0.201`) lo lleva a la IP privada. |
| `http://erp.miasociacion.org` | Pasa solo a `https://erp.miasociacion.org`. |
| `http://192.168.0.201` (o la IP que sea) | Pasa solo a `https://erp.miasociacion.org`, **sin aviso de certificado**. |
| `https://192.168.0.201` | El navegador **avisa del certificado** antes de nada; si se acepta, pasa al nombre. |
| Enlaces de los correos y avisos | Usan la URL pública (`https://erp.miasociacion.org`), y valen dentro y fuera. |

**¿Por qué `https://IP` avisa?** Ninguna autoridad pública (Let's Encrypt incluida) firma certificados para IP
privadas como `192.168.x.x`: no hay forma de evitar ese aviso sin instalar una autoridad propia en cada equipo. Por
eso hay que **entrar siempre por el nombre**: pon `https://erp.miasociacion.org` en los accesos directos,
favoritos y la app instalada, y en la VPN usa el mismo DNS interno. Quien escriba solo la IP (`192.168.0.201`)
entra por `http` y pasa al nombre sin aviso.

Usar siempre el mismo nombre importa también porque la sesión, la app instalada y los datos guardados para
trabajar sin conexión van ligados a la dirección: si unos entran por IP y otros por nombre, son «dos sitios» distintos.

**Abrirlo a Internet más adelante** no obliga a cambiar nada del ERP ni del certificado (se valida por DNS, no
por el puerto 80):

1. En el router, redirige el puerto **443** (y, si quieres, el 80) de la IP pública a `192.168.0.201`.
2. En el DNS **público** (Arsys), crea el registro **A** `erp` → la **IP pública**.
3. **Mantén el registro del DNS interno** apuntando a `192.168.0.201`: así, dentro de la red se sigue entrando
   directamente y no depende de que el router permita «volver a entrar» por la IP pública.
4. Antes de abrirlo, activa la **verificación en dos pasos** al menos para los administradores (mejor para todos;
   se puede obligar por usuario) y revisa que no queden usuarios de prueba ni contraseñas iniciales.

Si alguien entra por la IP pública directamente, pasa también al nombre. Para que entren a la vez con
`erp.miasociacion.org` y con otros nombres (por ejemplo, `erp.otrodominio.org`), cada nombre necesitaría su
propio certificado; por ahora el script trabaja con uno.

---

## 12. Alta disponibilidad (opcional)

Un segundo servidor con una copia al día de todo, listo para tomar el relevo si el principal falla.

![Alta disponibilidad](img/manual/w15-replica.png)

1. Instala el segundo servidor con este mismo manual (pasos 2 a 6), con la **misma versión**.
2. En el **principal**: *Ajustes → 🔁 Alta disponibilidad → 🔑 Crear clave de sincronización* (se puede limitar a la IP de la réplica).
3. En la **réplica**: misma pantalla, «Este servidor como réplica»: dirección del principal, la clave y cada cuánto
   sincroniza → **Conectar como réplica**.
4. **Si el principal cae**: en la réplica, **⭐ Pasar a principal** y que todos entren en ella.

- Actualiza siempre **primero la réplica** y después el principal.
- Con HTTPS, pon las direcciones con `https://`.

---

## 13. Actualizar

```bash
sudo bash /opt/erp/deploy/actualizar.sh
```

![Actualizar](img/manual/t09-actualizar.png)

Hace una copia de seguridad, descarga la versión nueva, la instala y comprueba que responde. Si algo falla, dice
la orden exacta para volver a la versión anterior. Lo configurado a mano en *Apps y campos* se respeta.

---

## 14. Problemas frecuentes

| Síntoma | Qué mirar |
|---|---|
| No abre la página desde otro equipo | `systemctl status erp` y el cortafuegos (`ufw status`: puerto 80, y 443 con HTTPS) |
| Error **502** en el navegador | El servicio está parado: `journalctl -u erp -n 50` |
| El instalador se para en «Node.js» o en los paquetes | Sin salida a Internet: apartado 17 |
| `Permission denied (publickey)` al actualizar | La clave de GitHub no está dada de alta: `sudo bash /opt/erp/deploy/github-clave.sh` |
| No llegan los correos | *Ajustes → Correo por defecto → Enviar correo de prueba* y el error que dé |
| Se ha perdido la contraseña de un usuario | Un super admin le pone una nueva en *Usuarios* (con «Debe cambiar la contraseña») |
| HTTPS: «no llego a api.servidoresdns.net:54321» | Abre esa salida en el cortafuegos de la red |
| Tras restaurar una copia de otro servidor, el correo, RADIUS o las contraseñas guardadas no funcionan | La copia hecha desde la aplicación no lleva la clave `APP_SECRET`. Pon en `/etc/erp/erp.env` la `APP_SECRET` del servidor antiguo y `sudo systemctl restart erp`, o vuelve a escribir esas contraseñas en el ERP. Para mudar un servidor, mejor `copia-completa.sh` (lleva la clave) |

Registros útiles:

```bash
journalctl -u erp -f
```

```bash
tail -n 50 /var/lib/erp/logs/errores.log
```

### Dónde está cada cosa

| Qué | Dónde |
|---|---|
| Aplicación | `/opt/erp` |
| Configuración y claves | `/etc/erp/erp.env` (solo root) — **haz copia** |
| Escaneos, PDF y fotos | `/var/lib/erp/archivos` — **haz copia** |
| Copias diarias del sistema | `/var/backups/erp` |
| Copias de la aplicación | `/var/lib/erp/backups` |
| Servidor web | `/etc/nginx/sites-available/erp` (o `/etc/apache2/sites-available/erp.conf`) |
| HTTPS | `/etc/erp/https.env` y `/etc/letsencrypt` |

---

## 15. Lista final de comprobación

- [ ] El ERP abre desde otro equipo de la red.
- [ ] La contraseña del super admin está cambiada y guardada en un sitio seguro, y hay un segundo super admin.
- [ ] La clave de GitHub está dada de alta (**✔ Acceso correcto**).
- [ ] Nombre, URL pública y logo puestos en *Ajustes*.
- [ ] El correo de prueba llega.
- [ ] Empresa, centros, usuarios y sus accesos creados.
- [ ] Hay al menos una copia de seguridad y se guardan también **fuera del servidor**.
- [ ] Hay una **copia de `/etc/erp/erp.env`** fuera del servidor.
- [ ] (Recomendado) HTTPS con certificado definitivo y `renew --dry-run` correcto.
- [ ] (Opcional) Réplica conectada y sincronizando.

Más detalle técnico: `deploy/LEEME.md` y `docs/DOCUMENTACION-TECNICA.md`.

---

## 16. Otra forma: instalar con la ISO

En lugar de instalar Ubuntu y luego copiar y ejecutar el paquete (pasos 2 a 4), se puede preparar **una ISO que lo
hace todo**: es la ISO oficial de Ubuntu Server 24.04 con el ERP dentro. Sirve para una máquina virtual (Proxmox,
VMware, Hyper-V…) o para un servidor físico con un USB.

- El instalador de Ubuntu **solo pregunta la red, el disco y el usuario**. El idioma (español), el teclado
  (español), la zona horaria (Madrid) y el servidor SSH van ya puestos.
- En el **primer arranque** se instala el ERP solo. **No necesita Internet**: la ISO lleva todo lo necesario
  (paquetes de Ubuntu, Node.js y dependencias). Si hay Internet, los paquetes de Ubuntu se bajan al día.
- La ISO **no lleva contraseñas ni claves**: se generan en cada servidor al instalar. Sí lleva el código del ERP, así
  que guárdala como algo interno.

### 16.1 Crear la ISO

En un Linux con `xorriso`: el servidor del ERP que ya tengas, una máquina virtual con Ubuntu o, en Windows, **WSL** (Ubuntu). Necesita unos 8 GB libres:

```bash
sudo apt install xorriso
```

```bash
bash /opt/erp/deploy/crear-iso.sh --nombre erp.miasociacion.org --admin admin@miasociacion.org --salida /root/isos
```

- `--nombre`: el nombre con el que se entrará (el del DNS interno; ver el apartado 11.3). La IP se añade sola.
  Si aún no tienes nombre, quita esta opción.
- `--admin`: el correo del primer super administrador.
- Si no le das la ISO de Ubuntu (`--ubuntu ruta.iso`), descarga la última 24.04 de `releases.ubuntu.com`
  (unos 3 GB) y comprueba su firma SHA256.
- Usa la versión del ERP de esa carpeta (o un paquete con `--paquete erp-instalacion-….tar.gz`).
- Para instalar sin Internet mete dentro el paquete «sin conexión» (apartado 17); lo prepara ella sola y la ISO
  queda en algo más de 4 GB. Si sabes que el servidor tendrá Internet, puedes añadir `--sin-offline` (unos 3 GB).
  Si ya lo tienes hecho, pásaselo con `--offline erp-offline-FECHA.tar.gz`.

Al terminar dice dónde ha dejado `erp-ubuntu-24.04-FECHA-VERSIÓN.iso` (y su `.sha256`). Cópiala a tu PC con `scp`,
como en el paso 3.

Para un **servidor físico**, grábala en un USB con **Rufus** o **balenaEtcher** (en Windows). Para una **máquina
virtual**, súbela al almacén de ISO y crea la máquina con al menos 2 CPU, 4 GB de RAM y 40 GB de disco.

### 16.2 Instalar

Arranca desde la ISO. El menú tiene la opción **«Instalar Ubuntu Server + ERP (borra el disco que elijas)»**, que se
elige sola a los 30 segundos (o pulsa Intro). Las pantallas del instalador de Ubuntu salen en inglés.

**1. Red (Network configuration).** Elige la tarjeta → **Edit IPv4** → **Manual** y escribe la IP fija:

| Campo | Ejemplo |
|---|---|
| Subnet | `192.168.0.0/24` |
| Address | `192.168.0.201` |
| Gateway | `192.168.0.1` |
| Name servers | la IP de tu DNS interno, p. ej. `192.168.0.10` |
| Search domains | (vacío, o vuestro dominio interno) |

Pulsa **Save** y luego **Done**.

![Red en el instalador](img/manual/i01-red.png)

Pon como DNS **el servidor DNS interno** que resuelve `erp.miasociacion.org`.

**2. Disco (Guided storage configuration).** Deja **Use an entire disk** con el disco correcto y **Set up this
disk as an LVM group** marcado. Pulsa **Done**: se ve el resumen; vuelve a pulsar **Done** y confirma con
**Continue**. **Se borra todo lo que hubiera en ese disco.**

![Disco](img/manual/i02-disco.png)

En el resumen el sistema solo ocupa una parte del disco (`ubuntu-lv`). No hace falta cambiarlo: al terminar, la
instalación lo amplía a todo el espacio libre.

![Confirmar el borrado del disco](img/manual/i04-confirmar.png)

**3. Usuario (Profile configuration).** Tu nombre, el **nombre del servidor** (p. ej. `erp`), el **usuario** con el
que entrarás por SSH y su contraseña. **`admin` no se puede usar** (Ubuntu lo reserva): usa, por ejemplo,
`soporte`. Apunta la contraseña en un sitio seguro.

![Usuario del servidor](img/manual/i05-usuario.png)

A partir de aquí la instalación sigue sola: copia Ubuntu, instala el servidor SSH, prepara el ERP y **reinicia**.
Cuando lo pida, **quita el USB** (o desconecta la ISO de la máquina virtual) y pulsa Intro.

### 16.3 Primer arranque

Al arrancar por primera vez, el servidor **instala el ERP solo** (entre 10 y 20 minutos; se ve el avance en la
pantalla). Cuando termina, la pantalla de inicio de sesión lo dice:

![Primer arranque terminado](img/manual/i06-primer-arranque.png)

Entra (en la consola o por SSH con tu usuario) y mira el usuario y la contraseña inicial del ERP:

```bash
sudo cat /root/ERP-INSTALACION.txt
```

Desde aquí, sigue el manual en el **paso 5** (acceso a GitHub: `sudo bash /opt/erp/deploy/github-clave.sh`), el
**paso 6** (comprobar que funciona) y siguientes. Cuando hayas entrado en el ERP y cambiado la contraseña, borra
ese archivo: `sudo rm /root/ERP-INSTALACION.txt`.

**Si algo falla**, la pantalla de inicio de sesión lo dice. Arregla la red y reinténtalo:

```bash
sudo systemctl start erp-primer-arranque
```

El detalle queda en `/var/log/erp-instalacion.log` (`sudo tail -50 /var/log/erp-instalacion.log`). También se
reintenta solo en cada arranque hasta que salga bien.

**Sin Internet**, el ERP se instala igual (con lo que lleva la ISO). Lo que sí necesita Internet, y se hace más
adelante, cuando lo haya: el acceso a GitHub y las actualizaciones (paso 5), HTTPS con Let's Encrypt (apartado 11)
y las actualizaciones de seguridad de Ubuntu.

---

## 17. Instalar sin Internet

Si el servidor no tiene salida a Internet durante la instalación, prepara en **otro equipo con Internet** el paquete
«sin conexión»: lleva los paquetes de Ubuntu 24.04 que hacen falta (MariaDB, Nginx, Python…), Node.js 22 y las
dependencias del ERP y del lector de documentos, y la última versión de lo que trae Ubuntu Server de serie (para
que al instalar no haga falta quitar nada del servidor). Ocupa unos 420 MB.

En ese equipo (un Linux, o WSL en Windows), con el paquete del ERP descomprimido:

```bash
bash deploy/crear-offline.sh
```

Si ese equipo no es Ubuntu (por ejemplo, Debian), antes: `sudo apt install ubuntu-keyring`.

Deja `erp-offline-FECHA.tar.gz` en la carpeta actual. Cópialo al servidor junto al paquete del ERP (como en el
paso 3) y descomprímelo en `/opt`:

```bash
sudo tar xzf erp-offline-*.tar.gz -C /opt
```

Luego ejecuta el instalador como siempre (paso 4). Él solo ve que no hay Internet y usa lo de `/opt/erp-offline`:

```
==> Sin Internet: se usan los paquetes de /opt/erp-offline
```

- Para obligarlo a usarlo aunque haya Internet: `sudo OFFLINE=1 bash instalar.sh`. Para no usarlo nunca:
  `OFFLINE=0`.
- El paquete sin conexión es para **Ubuntu 24.04** y para la versión del ERP con la que se hizo: hazlo de nuevo si
  cambias de versión.
- Si con ese paquete apt tuviera que **desinstalar** algo del servidor (por ejemplo, porque el servidor está más
  actualizado que el paquete), el instalador se para antes de tocar nada y dice qué. Haz un paquete nuevo.
- Al terminar se puede borrar: `sudo rm -rf /opt/erp-offline`.
- Lo que necesita Internet se deja para más adelante: el acceso a GitHub y las actualizaciones (paso 5), HTTPS con
  Let's Encrypt (apartado 11) y las actualizaciones de Ubuntu.

