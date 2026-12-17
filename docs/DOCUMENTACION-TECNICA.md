# Documentación técnica del ERP

> **Documento vivo.** Se actualiza con cada cambio que se sube al repositorio. La sección
> [Registro de cambios](#13-registro-de-cambios) dice qué se ha hecho y cuándo.
> Última revisión: **13/12/2026** (preparación para producción).
>
> Los diagramas son imágenes de `docs/img/`. Se generan desde su texto en `docs/diagramas/*.mmd` (formato Mermaid)
> con `bash docs/diagramas/generar.sh`. Para cambiar un diagrama se edita el `.mmd` y se vuelve a generar.

Índice

1. [Qué es](#1-qué-es)
2. [Tecnologías y lenguajes](#2-tecnologías-y-lenguajes)
3. [Arquitectura](#3-arquitectura)
4. [Estructura del código](#4-estructura-del-código)
5. [Base de datos](#5-base-de-datos)
6. [Permisos y seguridad](#6-permisos-y-seguridad)
7. [Lector de documentos (OCR)](#7-lector-de-documentos-ocr)
8. [Instalación](#8-instalación): [paquete](#81-con-el-paquete-servidor-con-internet), [ISO](#82-con-la-iso) y [sin Internet](#83-sin-internet)
9. [Actualización, copias y recuperación](#9-actualización-copias-y-recuperación)
10. [Configuración (variables de entorno)](#10-configuración-variables-de-entorno)
11. [Pruebas](#11-pruebas)
12. [Lista para pasar a producción](#12-lista-para-pasar-a-producción)
13. [Registro de cambios](#13-registro-de-cambios)

---

## 1. Qué es

Es una plataforma web **multi-empresa** de «aplicaciones sin programar». El super administrador crea aplicaciones (Vehículos,
Fichas, Gastos, Recados, Credenciales…) con sus campos, el diseño del formulario, los avisos, los informes y las plantillas
PDF. Después cada usuario trabaja con ellas según su rol, su empresa, su centro y su casa.

Para quien usa el ERP a diario: **[manual de usuario con pantallas](MANUAL-USUARIO.md)** (capturas en `docs/img/manual-usuario/`,
hechas con Playwright sobre datos de ejemplo).

Funciones principales:

- **Aplicaciones dinámicas**: 30 tipos de campo (con «Número con separador de miles» e «Importe en euros»), subapartados (por ejemplo Revisiones dentro de Vehículos) y campos
  condicionales. Vistas de lista, tablero Kanban, estadísticas y calendario.
- **Empresas, centros, casas y grupos de trabajo**. Cada empresa puede enviar los correos desde su propia cuenta. Los registros se pueden traspasar entre centros y pasar a otra empresa.
- **Avisos** por fecha y por evento: campana, correo y escritorio. También avisos en tiempo real (SSE).
- **Chat interno** con permisos de quién habla con quién, y adjuntos.
- **Lectura de documentos con la cámara (OCR local)**: DNI/NIE/pasaporte, tarjeta sanitaria, facturas, permiso de
  circulación, póliza de seguro, informe de la ITV y **multas** (la multa va sola al vehículo de su matrícula y a su sede).
  Además ofrece **guardar el documento en PDF** en la ficha.
- **Programa de fichas** (Asociación Reto): expediente de cada persona, estancias, tratamientos con el vademécum de la
  AEMPS, pre-ingresos e informes.
- **Impresión**: informes configurables y un diseñador de plantillas PDF (con imágenes fijas, p. ej. el sello y la firma
  escaneados, a los que se les puede quitar el fondo blanco).
- **Certificado de donación** (Recados): con la valoración de lo donado se genera desde una plantilla PDF editable y se
  envía por correo con un botón o con la casilla «Enviar certificado de donación» junto a «Guardar».
- **Listas maestras con logo**: marcas y modelos de vehículo (botón «Actualizar» que descarga de internet las marcas,
  modelos y logos que falten, como el vademécum) y aceites de motor (marca → aceite con su viscosidad). El logo de la
  marca sale en la lista maestra, en el formulario y en el listado.
- **Pantalla de acceso** con el logo, el nombre, el texto y el color de la organización, y aviso legal al iniciar sesión
  con aceptación registrada (*Ajustes → Pantalla de acceso*).
- **Importación y exportación** CSV/Excel (al importar se emparejan los valores que no están en la lista y se suben fotos y
  documentos, asociados por el nombre del archivo o por el DNI/Nº), carga del maestro de vehículos del programa Delphi y
  API con clave.
- **Seguridad**: contraseñas cifradas, doble factor (TOTP), RADIUS, bloqueo por intentos fallidos, auditoría completa y
  retención de la auditoría.
- **Operación**: copias de seguridad, almacén de archivos (disco, NAS SMB/NFS, S3, SFTP o FTP), réplica en otro servidor,
  traslado a otro servidor, trabajo sin conexión (PWA), accesibilidad y asistente por voz.

## 2. Tecnologías y lenguajes

![Tecnologías por capas](img/tecnologias.png)

| Capa | Tecnología | Versión |
|---|---|---|
| Servidor | **JavaScript** con **Node.js** (CommonJS) y **Express 4** | Node 22 (vale 20 o más) |
| Base de datos | **MariaDB** (SQL; los datos de cada registro van en una columna **JSON**) | 10.6 o más (probado con 10.11 y 11.4) |
| Navegador | **JavaScript** con módulos ES, **HTML5** y **CSS3**, sin framework ni compilación | Navegadores actuales |
| Lector de documentos | **Python 3** (servicio aparte): rapidocr (PaddleOCR PP-OCRv6 en ONNX), OpenCV, PDFium y zxing-cpp | Python 3.9 o más |
| Scripts de sistema | **Bash** (instalación, actualización, copias, almacenes) | Ubuntu 24.04 |
| Servidor web | **Nginx** (o Apache si ya existe), como proxy inverso | Paquete de Ubuntu |
| Pruebas | `node:test` (incluido en Node) y **Playwright** para revisar la interfaz | — |
| Integración continua | **GitHub Actions** con MariaDB 11.4 | `.github/workflows/ci.yml` |
| Contenedor (opcional) | Docker / docker compose | `Dockerfile`, `docker-compose.yml` |

**Dependencias de Node** (`package.json`). Son pocas a propósito: lo demás está hecho en el propio código (CSV, RADIUS,
firma S3 v4, TOTP, cifrado, SSE…).

| Paquete | Para qué |
|---|---|
| express | Servidor HTTP y rutas |
| mariadb | Conexión con la base de datos |
| bcryptjs | Huella de las contraseñas de los usuarios |
| multer | Subida de archivos |
| exceljs | Exportar e importar Excel (.xlsx) |
| xlsx | **Solo** el script de consola que carga el `.xls` antiguo de Delphi. No se usa desde la web (ver §6) |
| nodemailer | Correo saliente (SMTP) |
| qrcode | Campo «Código QR» |
| basic-ftp, ssh2-sftp-client | Almacén de archivos por FTP/FTPS y SFTP |
| sortablejs, flag-icons, html2pdf.js | En el navegador: arrastrar para ordenar, banderas y PDF |

`overrides` en `package.json` fuerza versiones corregidas de `unzipper`, `uuid` y `archiver`, que son dependencias
internas de exceljs.

## 3. Arquitectura

![Arquitectura del sistema](img/arquitectura.png)

- **Un solo proceso Node** atiende la API (`/api/...`), los archivos estáticos (`public/`) y las páginas públicas
  (`/s/:code` para compartir contraseñas y `/qr/:token` para el código QR).
- **Servicios systemd**: `erp` (la aplicación), `erp-ocr` (el lector, opcional) y `erp-almacen.path` (monta las carpetas
  de red como root a petición de la aplicación). La copia diaria se lanza a las 03:15.
- El navegador habla solo con su servidor (la política CSP no permite scripts de fuera ni en línea).
- Las peticiones que cambian datos llevan la cabecera `X-Requested-With: erp` (protección CSRF) y la cookie de sesión
  (`HttpOnly`, `SameSite=Lax` y `Secure` con HTTPS). Las integraciones usan `Authorization: Bearer erpk_…`.

## 4. Estructura del código

![Estructura del código](img/codigo.png)

```
erp/
├── server/                 Servidor (Node.js)
│   ├── index.js            Arranque, cabeceras de seguridad, acceso, sesión, rutas generales
│   ├── routes/records.js   API de las aplicaciones: listados, registros, archivos, OCR, traspasos, importar/exportar
│   ├── routes/admin.js     API del super admin: empresas, usuarios, roles, apps, campos, ajustes, copias, almacén…
│   ├── db.js               Pool de MariaDB, transacciones, esquema y migraciones (se aplican solas al arrancar)
│   ├── seed.js             Datos iniciales: super admin, aplicaciones de serie y roles
│   ├── templates/          Plantillas de aplicaciones (vehículos, fichas), marcas, municipios y vademécum
│   └── *.js                Un módulo por función (tabla de abajo)
├── public/                 Navegador
│   ├── index.html, sw.js, manifest.webmanifest, qr.html, share.html
│   ├── css/app.css
│   └── js/*.js             Un módulo por pantalla o función (tabla de abajo)
├── ocr/servicio.py         Servicio local de lectura de documentos (+ requirements.txt)
├── deploy/                 Instalación y operación del servidor (bash) y guía LEEME.md
├── scripts/                Herramientas de consola (restaurar, importar vehículos de Delphi)
├── test/                   Pruebas automáticas (node:test)
├── docs/                   Esta documentación
└── .github/workflows/ci.yml  Pruebas en cada envío
```

### Módulos del servidor (`server/`)

| Módulo | Qué hace |
|---|---|
| auth.js | Sesiones, cookie, permisos por rol (`grantsFor`, `can`), duración y cierre por inactividad |
| security.js | Bloqueo de usuario o IP por intentos fallidos |
| totp.js | Doble factor con app de autenticación y códigos de recuperación |
| radius.js | Validar contraseñas contra un servidor RADIUS (PAP), sin dependencias |
| apikeys.js | Claves de API para integraciones (caducidad, IP permitidas, revocar) |
| crypto.js | Cifrado AES-256-GCM de los campos «contraseña» y de los secretos de los ajustes |
| audit.js, auditkeep.js | Auditoría de todo lo que se hace y archivo de la antigua en `.jsonl.gz` |
| errlog.js | Registro de errores del servidor en un archivo propio |
| fields.js, validators.js | Tipos de campo, validación y conversión; DNI/NIE/CIF/IBAN/matrículas/bastidores; números con separador de miles (`parseNum`, `fmtNum`) |
| catalog.js | Listas maestras (marcas y modelos, aceites, municipios, medicamentos…) |
| catalog-update.js | Actualizar listas maestras: marcas, modelos y logos de vehículo desde internet (raw.githubusercontent.com) y aceites que falten |
| search.js | Texto de búsqueda de cada registro (`search_text`) y búsqueda global |
| notify.js, datestatus.js | Avisos por fecha y por evento, y estados que cambian solos con la fecha |
| live.js | Tiempo real (Server-Sent Events) para el chat y los avisos |
| chat.js | Chat interno |
| reports.js, printtpl.js | Informes imprimibles y plantillas PDF (`printtpl` valida los elementos; la imagen fija `stamp` solo admite PNG/JPG/WebP en `data:` y hasta ~650 KB) |
| clientes.js, proveedores.js | Altas automáticas de clientes (Recados) y proveedores (Gastos) |
| qr.js | Campo «Código QR» y su página pública |
| ami.js | Llamar desde el ERP con la centralita (Asterisk/FreePBX) |
| mailer.js | Correo saliente: el de la empresa (`companies.smtp`, contraseña cifrada) y, si no tiene, el de Ajustes o `SMTP_*` |
| storage.js | Almacén de archivos con huella SHA-256 y sin duplicados (disco, SMB, NFS, S3, SFTP, FTP) |
| backup.js, dump.js | Copias de la aplicación (volcado por flujo) y restauración |
| migrate.js | Traslado a otro servidor (directo con código o por paquete) |
| ha.js, syncdelta.js | Alta disponibilidad: almacén de copias y réplica incremental |
| system.js | Estado del sistema para el panel del super admin |
| structure.js | Exportar e importar la estructura de una aplicación en JSON |
| ocr.js | Cliente del servicio OCR |
| mrz.js, dnifrente.js | DNI/NIE/pasaporte: zona MRZ (`<<<`) y cara de delante |
| sanitaria.js | Tarjeta sanitaria (CIP, código SNS, NSS) |
| factura.js | Facturas (también por su código QR VeriFactu/TicketBAI) |
| vehiculo.js, poliza.js, itv.js | Permiso de circulación y ficha técnica, póliza del seguro e informe de la ITV |
| multa.js | Multas de tráfico: lectura, campos de la multa en Vehículos › Documentos (`ensureMultas`, migración `migr_multas_v1`) |
| donaciones.js | Certificado de donación en Recados: campos (fecha, bienes, valoración), plantilla «Certificado de donación» y botón de correo (`ensureDonaciones`, migración `migr_donaciones_v1`; `migr_donaciones_v2` le añade el hueco del sello y la firma). Solo se añade lo que falta: lo que se cambie después se respeta |

### Módulos del navegador (`public/js/`)

| Módulo | Qué hace |
|---|---|
| app.js | Arranque, acceso, menú y rutas (`#/app/<clave>/<id>`, `#/admin/...`) |
| core.js | Llamadas a la API, creación de elementos, ventanas y avisos |
| records.js | Listado, formulario dinámico, papelera, historial, importar/exportar y lectores de documentos |
| scan.js | Cámara o subida del documento, y el PDF del documento escaneado |
| admin.js, storage.js, ha.js, migration.js, system.js | Paneles del super admin |
| home.js, dossier.js, filters.js, search.js | Inicio configurable, expediente, filtros avanzados y búsqueda global |
| notifications.js, transfers.js, live.js, chat.js | Avisos, traspasos, tiempo real y chat |
| reports.js, tpl.js, print.js | Informes, diseñador de plantillas e impresión |
| outbox.js | Cambios sin enviar cuando no hay conexión |
| security.js, totp.js | Bloqueos y doble factor |
| a11y.js, voice.js, voice-parse.js | Accesibilidad y asistente por voz |
| qr-page.js, share-page.js | Páginas públicas, sin sesión |

## 5. Base de datos

MariaDB con `utf8mb4`. **Las tablas se crean y actualizan solas al arrancar** (`server/db.js`): cada migración tiene un
nombre (`migr_…`) que se guarda en `settings` y no se repite. No hay que lanzar ningún SQL a mano al actualizar.

### Modelo de datos de las aplicaciones

- La definición está en `apps` (la aplicación) y `fields` (sus campos, con su tipo y opciones en JSON).
- Todos los registros de todas las aplicaciones están en **una sola tabla `records`**, con estas columnas:
  - `data` (JSON) guarda los valores por clave de campo;
  - `company_id` y `center_id` dicen de quién es el registro;
  - `parent_id` lo enlaza con su registro padre en los subapartados;
  - `number` es el número correlativo por aplicación y empresa;
  - `search_text` es el texto para la búsqueda rápida;
  - `deleted_at` lo manda a la papelera (borrado suave).
- Las columnas `dx_<campo>` son **columnas virtuales indexadas** sobre las fechas de los avisos (por ejemplo
  `dx_itv_proxima`). Se crean solas al crear una regla de aviso por fecha.
- Los archivos **no van dentro de la base de datos**. Se guardan en el almacén y la tabla `blobs` lleva la huella SHA-256
  y en qué almacén están. `record_files`, `chat_files` y `app_files` apuntan a esa huella.

### Diagramas de la base de datos

**Organización, usuarios y acceso**

![Base de datos: organización y acceso](img/bd-1-organizacion.png)

**Aplicaciones, registros y archivos**

![Base de datos: aplicaciones y registros](img/bd-2-aplicaciones.png)

**Avisos, chat y auditoría**

![Base de datos: avisos, chat y auditoría](img/bd-3-avisos-chat.png)

### Tablas

| Grupo | Tablas |
|---|---|
| Organización | `companies` (empresas), `centers` (centros), `houses` (casas), `work_groups`, `work_group_members` |
| Usuarios y acceso | `users`, `sessions`, `roles`, `role_permissions` (14 permisos por app y rol, y «solo los suyos»), `user_assignments` (usuario → empresa › centro › casa › rol), `security_blocks`, `api_keys` |
| Aplicaciones | `apps` (`user_edited`, `layout_edited`), `fields` (`user_edited`), `entity_fields` (campos extra de empresas y centros), `app_reports`, `app_templates`, `app_files`, `catalog` (listas maestras; `logo` de las marcas en data URI) |
| Datos | `records`, `record_counters`, `record_files`, `record_transfers`, `client_ops` (envíos sin conexión ya aplicados), `qr_tokens`, `share_links` |
| Avisos | `notify_rules`, `notify_sent`, `notifications`, `due_done` |
| Chat | `chat_conversations`, `chat_members`, `chat_messages`, `chat_files` |
| Personalización | `user_home`, `user_layouts` |
| Archivos | `stores` (almacenes), `blobs`, `blob_copies` |
| Sistema | `settings` (ajustes y migraciones aplicadas), `audit_log` |

Para ver las columnas exactas en un servidor:

```bash
mariadb erp -e "SHOW TABLES"
```

```bash
mariadb erp -e "SHOW CREATE TABLE records\G"
```

## 6. Permisos y seguridad

![Cómo se dan los permisos](img/permisos.png)

Qué comprueba el servidor en cada cambio de datos:

![Recorrido de una petición](img/peticion.png)

- **Permisos**: un rol tiene, por aplicación, estos permisos: ver, crear, editar, borrar, ver papelera, restaurar,
  eliminar definitivamente, importar, exportar, enviar por correo, ver contraseñas, compartir contraseñas, ver historial y
  leer documentos con la cámara. Además puede limitarse a «solo los suyos».
- Los permisos se asignan **por empresa › centro › casa**. Cada consulta filtra por la empresa activa y comprueba el
  permiso sobre el registro (`getRecord` → `can`). Un subapartado usa los permisos de su aplicación padre, salvo que tenga
  permisos propios (por ejemplo el curso clínico).
- **Contraseñas de los usuarios**: bcrypt. **Contraseñas guardadas en campos** y secretos de los ajustes: AES-256-GCM con
  `APP_SECRET`. Si se pierde esa clave, no se pueden descifrar. Un dato cifrado con otra clave (p. ej. tras restaurar en
  otro servidor una copia `.json.gz` hecha desde la aplicación, que no lleva `APP_SECRET`) no tumba nada: `decryptSafe`
  lo trata como vacío y lo avisa una vez en el registro (secreto de RADIUS, contraseña SMTP, exportaciones) y
  `decryptOrFail` responde 409 con un mensaje claro (ver o enviar una contraseña de un registro, clave de sincronización).
- **Cabeceras**: CSP estricta (sin scripts en línea ni de fuera), `X-Frame-Options DENY`, `nosniff`, HSTS con HTTPS y
  `Permissions-Policy`.
- **Acceso**: bloqueo por intentos fallidos (usuario e IP), doble factor opcional u obligatorio, RADIUS opcional, y
  cierre de sesión por inactividad.
- **Auditoría**: queda registrado quién ve, crea, cambia o borra, con el antes y el después. La pantalla lo muestra por días,
  con filtros (usuario, empresa, aplicación, acción, fechas), categorías con su recuento (`/admin/audit/stats`; cambios en
  los datos, accesos, datos sensibles, envíos, seguridad) y el detalle de cada cambio en una tabla «Antes / Después». Las lecturas con la cámara
  se apuntan **sin los datos del documento**. Las apps sensibles registran también las lecturas.
- **Errores**: al usuario solo se le muestra un mensaje genérico. El detalle queda en `/var/lib/erp/logs/errores.log`.
- **Dependencias con avisos conocidos** (`npm audit`, revisado el 13/12/2026):
  - `xlsx`: avisos sin versión corregida en npm. Solo lo usa `scripts/importar-vehiculos-delphi.js`, desde la consola, con
    un archivo que pone el administrador. No se usa desde la web.
  - `glob` y `minimatch` dentro de `archiver` (exceljs): avisos moderados al comprimir carpetas del disco con patrones.
    exceljs solo comprime datos en memoria, así que no se usa esa parte.

## 7. Lector de documentos (OCR)

![Lectura de un documento con la cámara](img/lector.png)

- Es un servicio Python **local** (`ocr/servicio.py`). Escucha solo en `127.0.0.1:8765` y no puede salir a la red
  (systemd lo limita).
- Se instala en `/opt/erp-ocr` con `deploy/ocr-instalar.sh`. Lo instalan solos `instalar.sh` y `actualizar.sh`, salvo que
  `/etc/erp/erp.env` tenga `OCR=0`.
- **Las fotos no se guardan**: pasan solo por memoria. Después de leer, el ERP **pregunta siempre** si quieres guardar el
  documento en PDF en la ficha (en un campo de archivo o en el subapartado «Documentos»).
- Lo que se lee y dónde se pone:

| Documento | Datos | Dónde |
|---|---|---|
| DNI, NIE/TIE, pasaporte | Nombre, apellidos, número, fechas, sexo y nacionalidad (MRZ o cara de delante) | Fichas, pre-ingresos, cualquier app con campo «documento» |
| Tarjeta sanitaria | CIP, código SNS y nº de la Seguridad Social | Apps con esos campos |
| Factura | Proveedor (NIF), número, fecha, base, IVA, total y QR | Gastos (da de alta el proveedor) |
| Permiso de circulación / ficha técnica | Matrícula, bastidor, marca, modelo, fechas y masas | Vehículos |
| Póliza del seguro | Aseguradora, nº de póliza, efecto, **vencimiento**, prima y modalidad | Vehículos |
| Informe de la ITV | Resultado, fecha, **próxima ITV** y kilómetros | Vehículos |
| Multa de tráfico | Organismo, expediente, fecha y hora, lugar, hecho, precepto, importe (y con el 50 %), puntos, matrícula y plazo | Vehículos › Documentos |

- El vencimiento del seguro y la próxima ITV van **al campo que usa su regla de aviso**, para que salgan en Avisos.
- **Multas** (`POST /api/apps/vehiculos_documentos/ocr/multa`):
  - se leen con el botón «📷 Leer la multa» o solas, al elegir el tipo «Multa» y adjuntar el archivo;
  - con la matrícula se busca el vehículo en **todas las empresas del usuario** (donde pueda ver los vehículos). El
    documento se guarda en ese vehículo, y por eso en su centro (si es de otra empresa, se guarda en esa empresa). El
    aviso «Multa» llega a los usuarios de ese centro (menos a quien la añade). Si el centro no tiene a nadie asignado,
    el aviso va a los super admin y, si quien la añade es el único, a él mismo, y se le explica en pantalla. Esto vale
    para todos los avisos por evento enviados «a los usuarios del centro», y también para los avisos por fecha
    de los vehículos (próxima ITV, vencimiento del seguro y de la tarjeta de transporte) y de sus documentos
    («Documento que vence»). Al guardar se dice a quién ha llegado;
  - si el vehículo cambió de centro después de la multa (traspasos aceptados), se avisa de en qué centro estaba ese día;
  - «Vence» es el plazo de **20 días naturales** para pagar con la reducción del 50 % o identificar al conductor. Se
    cuenta desde la fecha de notificación si viene en el documento; si no, desde hoy (y se avisa de que se revise);
  - los campos de la multa (`multa_expediente`, `multa_organismo`, `multa_hora`, `multa_lugar`, `multa_hecho`,
    `multa_precepto`, `multa_importe`, `multa_importe_reducido`, `multa_puntos`, `multa_conductor` y `multa_estado`) solo
    se ven con el tipo «Multa» (campo condicional). Del titular no se lee nada.

## 8. Instalación

La guía paso a paso está en **[deploy/LEEME.md](../deploy/LEEME.md)**; para quien instala, el **[manual de instalación con pantallas](MANUAL-INSTALACION.md)** (capturas en `docs/img/manual/`, hechas con Playwright sobre una instalación vacía). El ERP se instala en **Ubuntu Server 24.04** (x86_64) de tres formas; las tres terminan ejecutando el mismo `deploy/instalar.sh` y dejan el servidor igual:

| | 8.1 Paquete (con Internet) | 8.2 ISO | 8.3 Sin Internet |
|---|---|---|---|
| Se parte de | Ubuntu Server 24.04 ya instalado | Servidor o máquina virtual vacíos | Ubuntu Server 24.04 ya instalado |
| Qué se lleva al servidor | `erp-instalacion-FECHA-COMMIT.tar.gz` (~55 MB) | `erp-ubuntu-24.04-FECHA-COMMIT.iso` (~4,3 GB; USB o almacén de ISO) | El paquete + `erp-offline-FECHA.tar.gz` (~420 MB) |
| Cómo se crea | `deploy/crear-paquete.sh` | `deploy/crear-iso.sh` (xorriso) | `deploy/crear-paquete.sh` + `deploy/crear-offline.sh` (en un equipo con Internet) |
| Qué se pregunta | Lo que pide `instalar.sh` | Solo red, disco y usuario de Ubuntu | Lo que pide `instalar.sh` |
| Internet al instalar | Sí (Ubuntu, Node.js, npm, PyPI) | No hace falta (lleva el paquete sin Internet; si hay, se usa) | No |
| Cuándo usarla | Lo normal | Servidor nuevo desde cero, varias instalaciones iguales | Red aislada o sin salida |
| Manual de instalación | Pasos 2 a 4 | Apartado 16 | Apartado 17 |

En las tres, lo que necesita Internet se hace después, cuando lo haya: la clave de GitHub para actualizar (`deploy/github-clave.sh`), HTTPS con Let's Encrypt (`deploy/https.sh`) y las actualizaciones de Ubuntu.

### 8.1 Con el paquete (servidor con Internet)

1. Copia el paquete `erp-instalacion-AAAAMMDD-<commit>.tar.gz` al servidor y descomprímelo en `/opt`:

```bash
sudo tar xzf erp-instalacion-*.tar.gz -C /opt && sudo chown -R root:root /opt/erp
```

2. Instala (con el nombre o IP del servidor y el correo del administrador):

```bash
sudo -i SERVER_NAME=erp.tuempresa.com ADMIN_EMAIL=admin@tuempresa.com bash /opt/erp/deploy/instalar.sh
```

`instalar.sh` hace esto:

- instala MariaDB y Node.js 22 y crea el usuario de sistema `erp`;
- genera `/etc/erp/erp.env` con claves aleatorias (base de datos y `APP_SECRET`);
- crea la base de datos, el servicio `erp`, el virtual host de Nginx (o Apache) y la copia diaria;
- instala el lector de documentos;
- al final pregunta si se recupera una copia, enseña la **contraseña temporal** del administrador (solo una vez) y prepara
  la clave de GitHub para poder actualizar.

![Pasos de la instalación](img/instalacion.png)

3. Entra con el navegador, cambia la contraseña y crea la empresa, los centros, los usuarios y los roles.

### 8.2 Con la ISO

`deploy/crear-iso.sh` toma la ISO oficial de Ubuntu Server 24.04 (o la descarga y comprueba su SHA256) y le añade, con `xorriso` sin tocar el arranque (`-boot_image any replay`): `/autoinstall.yaml` (autoinstall de Ubuntu con `interactive-sections` red, disco y usuario; español, Europe/Madrid, SSH; `late-commands` que amplían `ubuntu-lv` a todo el disco, copian el paquete a `/opt/erp` y activan `erp-primer-arranque.service`), `/erp/` (paquete, servicio y `erp-iso.env` con el nombre y el correo del administrador), el menú de GRUB retitulado y `md5sum.txt` corregido. En el primer arranque, `deploy/iso/primer-arranque.sh` espera la red, ejecuta `instalar.sh` con `SERVER_NAME="nombre IP"` y `GITHUB=0`, deja el resumen en `/root/ERP-INSTALACION.txt` (0600) y avisa en la consola (`/etc/issue.d/erp.issue`) y en `/etc/motd`. Si falla, se reintenta en cada arranque o con `systemctl start erp-primer-arranque`. Manual: apartado 16 de `MANUAL-INSTALACION.md`.

Pasos:

```bash
sudo apt install xorriso
```

```bash
bash /opt/erp/deploy/crear-iso.sh --nombre erp.midominio.org --admin admin@midominio.org --salida /root/isos
```

Se arranca el servidor con la ISO (USB con Rufus/balenaEtcher o almacén de ISO de la máquina virtual), se eligen red, disco y usuario (no vale `admin`, lo reserva Ubuntu) y, tras reiniciar, el primer arranque instala el ERP (10-20 min). Resumen y contraseña inicial: `sudo cat /root/ERP-INSTALACION.txt`; detalle: `/var/log/erp-instalacion.log`. Probada en QEMU (UEFI) con y sin red, y con CPU sin AVX (como el tipo por defecto de Proxmox).

### 8.3 Sin Internet

`deploy/crear-offline.sh` (en un equipo con Internet) prepara `erp-offline-FECHA.tar.gz` (~420 MB) con: `apt/` (repositorio plano con los `.deb` de noble, noble-updates y noble-security que hacen falta para los paquetes del ERP y para `ubuntu-server`, `ubuntu-server-minimal`, `ubuntu-minimal`, `ubuntu-standard`, `openssh-server` y `libpython3.12t64` en su última versión, resueltos desde un estado de dpkg vacío con un `APT_CONFIG` propio y el llavero de Ubuntu; índice `Packages` hecho con `dpkg-deb`), `node/` (Node.js 22 de nodejs.org, comprobado con SHASUMS256), `npm-cache/` (caché de `npm ci --omit=dev`) y `pip/` (ruedas manylinux x86_64 para CPython 3.12) y `VERSION`. En el servidor va en `/opt/erp-offline`; `instalar.sh` lo usa si no llega al espejo de Ubuntu o con `OFFLINE=1` (`OFFLINE=0` lo desactiva): exporta `APT_CONFIG` (solo `deb [trusted=yes] file:/opt/erp-offline/apt ./`), `NODE_TARBALL`, `npm_config_cache`/`npm_config_offline`, `PIP_NO_INDEX`/`PIP_FIND_LINKS` y `GITHUB=0`. Antes de instalar simula con `apt-get -s` los paquetes de `PAQUETES=` (en `VERSION`) y se para si apt tuviera que desinstalar algo (`OFFLINE_QUITAR=1` lo permite): sin los metapaquetes base, subir `openssh-client` o `python3.12` desde el paquete desinstalaba `openssh-server`, `vim`, `ubuntu-server` y `linux-tools` porque sus parejas de la misma versión no estaban. `crear-iso.sh` lo mete por defecto en `/erp-offline` de la ISO (`--sin-offline` no; `--offline DIR|TGZ` usa uno hecho); el autoinstall lleva `apt: fallback: offline-install` y un `late-command` lo copia a `/target/opt/erp-offline`. `primer-arranque.sh` espera menos a la red si lo hay y, sin ruta por defecto, toma la primera IP global.

Pasos:

1. En un equipo con Internet (Ubuntu o Debian x86_64 con `python3-venv`; en Debian, `ubuntu-keyring`), con la misma versión del ERP:

```bash
bash deploy/crear-offline.sh
```

2. Copiar al servidor el paquete del ERP y `erp-offline-FECHA.tar.gz`, y descomprimir los dos en `/opt`:

```bash
sudo tar xzf erp-instalacion-*.tar.gz -C /opt && sudo tar xzf erp-offline-*.tar.gz -C /opt
```

3. Instalar como en 8.1 (`instalar.sh`): dice «Sin Internet: se usan los paquetes de /opt/erp-offline». Al terminar se puede borrar `/opt/erp-offline`.

### 8.4 Común a las tres: HTTPS y dónde queda cada cosa

**HTTPS** (recomendado aunque solo se entre por la red local o por VPN). Sin HTTPS el navegador no deja usar la
   cámara en directo, el dictado, trabajar sin conexión recargando, la app instalable ni las notificaciones, y los
   datos viajan sin cifrar por la red. Ver «HTTPS» en `deploy/LEEME.md`:

```bash
sudo bash /opt/erp/deploy/https.sh --dominio erp.midominio.org --dns cloudflare --email informatica@midominio.org
```

   `https.sh` pide a Let's Encrypt un certificado validando el dominio **por DNS**, así que no hace falta abrir el
   servidor a Internet: basta con que el nombre apunte a la IP interna. Proveedores: cloudflare, ovh, arsys,
   route53, digitalocean, rfc2136 y manual (Arsys con el plugin de terceros `certbot-dns-arsys` 1.0.0, instalado en
   `/opt/erp-certbot` y renovado por `erp-certbot-renovar.timer`; necesita salida a `api.servidoresdns.net:54321`); también vale un certificado de una autoridad propia (`--cert`/`--clave`).
   - Escribe el virtual host (443, http → https con 308) y la renovación automática (recarga del servidor web).
   - Una sola dirección: por http, cualquier nombre o IP (también una IP pública futura) pasa a `https://dominio` (con Nginx, el bloque del 80 es `default_server` y se quita el sitio de bienvenida, salvo que otro sitio ya sea el predeterminado); por https, otro nombre o la IP pasa también al dominio. `https://IP` siempre avisa del certificado: ninguna autoridad pública firma IP privadas.
   - Ajusta `PUBLIC_URL`, `COOKIE_SECURE=1` y la URL pública de Ajustes.
   - Guarda la configuración en `/etc/erp/https.env`, con la que `instalar.sh` lo mantiene al reinstalar.
   - `--quitar` vuelve a http.

| Qué | Dónde |
|---|---|
| Código | `/opt/erp` |
| Configuración y claves | `/etc/erp/erp.env` (solo root) — **hacer copia** |
| HTTPS | `/etc/erp/https.env` (dominio y certificado); certificados de Let's Encrypt en `/etc/letsencrypt` (claves de la API DNS en `erp-dns-*.ini`, solo root; con Arsys, certbot y su plugin en `/opt/erp-certbot`) |
| Datos de la aplicación, registros de errores y auditoría archivada | `/var/lib/erp` |
| Archivos (almacén de serie) | `/var/lib/erp/archivos` — **hacer copia** |
| Copias diarias del sistema | `/var/backups/erp` (03:15, 14 días) |
| Lector de documentos | `/opt/erp-ocr` |
| Servicios | `systemctl status erp erp-ocr` · `journalctl -u erp -f` |

## 9. Actualización, copias y recuperación

| Actualización | Copias y recuperación |
|---|---|
| ![Actualización](img/actualizacion.png) | ![Copias](img/copias.png) |

- **Actualizar**:

```bash
sudo bash /opt/erp/deploy/actualizar.sh
```

  Hace una copia, `git pull`, `npm ci`, ajusta MariaDB, prepara los almacenes y el lector, reinicia y comprueba
  `/api/health`. Las migraciones de la base de datos se aplican solas al arrancar.
- **Lo configurado a mano se respeta**: las actualizaciones (plantillas como el Programa de fichas, `importStructure`
  y las migraciones) no cambian lo que el administrador ha tocado. Marcas en las propias tablas: `fields.user_edited`
  (campo creado o editado en *Apps y campos*; casilla «Mantenerlo así en las actualizaciones» y etiqueta «✋ A tu
  manera»), `apps.user_edited` (ajustes de la app), `apps.layout_edited` (diseño del formulario u orden de campos) y
  `app_templates.user_edited` (plantillas PDF). Solo se añade lo que falta. Al ir en las tablas, las marcas se conservan
  en las copias, los traslados y la réplica de alta disponibilidad. La migración `migr_user_edited_v1` marca lo que ya
  se había cambiado según el registro de actividad (y vuelve a hacerlo si se recupera una copia anterior a este cambio).
- **Crear el paquete** de instalación (en desarrollo):

```bash
bash deploy/crear-paquete.sh
```

- **Copias**: hay tres tipos.
  - La copia diaria del sistema (`.sql.gz`, automática).
  - La copia de la aplicación (*Ajustes → Copias de seguridad*, `.json.gz`), que puede ir también a un almacén externo.
  - La copia completa: `deploy/copia-completa.sh` genera un `.tar` con la base de datos, las claves y los archivos.
- **Recuperar**: `deploy/restaurar.sh <copia>`. Antes guarda una copia de lo que hay.
- **Traslado a otro servidor**: *Ajustes → Llevar a otro servidor*.
- **Réplica**: *Ajustes → Alta disponibilidad*.

## 10. Configuración (variables de entorno)

Están en `/etc/erp/erp.env` (o en `.env` en desarrollo). Las más importantes:

| Variable | Uso |
|---|---|
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Conexión a MariaDB |
| `PORT`, `HOST` | Dónde escucha Node (`127.0.0.1:3000` detrás de Nginx) |
| `APP_SECRET` | Clave de cifrado. **No perderla y no cambiarla** |
| `PUBLIC_URL` | Dirección pública para los enlaces que se envían |
| `COOKIE_SECURE=1` | **Obligatorio con HTTPS** |
| `TRUST_PROXY=1` | Fiarse de la IP que pasa Nginx en la misma máquina |
| `DATA_DIR` | Carpeta de datos (`/var/lib/erp`) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Super admin inicial |
| `SEED_DEMO=0` | No crear la empresa de ejemplo |
| `OCR=0`, `OCR_URL` | No instalar el lector o usar otro |
| `SMTP_*` | Correo por defecto (también en *Ajustes*); cada empresa puede tener el suyo en *Empresas* |

## 11. Pruebas

- En desarrollo (necesita MariaDB; usa y borra la base `erp_test`):

```bash
npm test
```

- Hay **144 pruebas** a fecha 17/12/2026. Cubren la API completa, los permisos, las copias, el traslado, el chat, la
  réplica, los lectores de documentos, la voz, RADIUS…
- GitHub Actions las pasa en cada envío a cualquier rama.
- Antes de cada entrega también se revisa la interfaz con Playwright (pantallas, formularios y lectores con fotos reales).

## 12. Lista para pasar a producción

Revisión hecha el 13/12/2026:

- ✔ Las 129 pruebas automáticas pasaban el 13/12/2026 (134 el 15/12/2026, con las multas, el certificado de donación y el correo por empresa; 135 a 142 el 16/12/2026 y 143 el 17/12/2026, con la pantalla de acceso, el aviso al iniciar sesión, el cierre por inactividad, las matrículas extranjeras, los logos de las listas maestras, el bastidor comprobado y el separador de miles; el 17/12/2026, lo configurado a mano se respeta al actualizar).
- ✔ Instalación sobre una base de datos vacía: se crean todas las tablas y los datos iniciales sin errores.
- ✔ Recorrido automático de 45 pantallas en una instalación limpia y de 88 con datos (todas las empresas, listas, tablero,
  estadísticas, calendario, formularios nuevos, fichas y subapartados). Sin errores de JavaScript ni del servidor.
- ✔ Los scripts de instalación pasan la revisión de `shellcheck`, y el servicio OCR la de sintaxis de Python.
- ✔ Rutas revisadas:
  - las de administración exigen super admin;
  - las de aplicaciones comprueban empresa, aplicación y permiso;
  - los nombres de archivo en descargas de copias, paquetes y auditoría están validados (sin rutas a otras carpetas);
  - las órdenes SQL usan parámetros y el orden de los listados está en una lista cerrada.
- ✔ Corregido: subir un archivo de más de 20 MB daba «Error interno del servidor». Ahora dice «El archivo es demasiado
  grande» (413).
- ✔ Corregido: dependencias internas de exceljs con fallos conocidos (`unzipper`, `uuid`, `archiver`), forzadas a
  versiones corregidas.

**En el servidor de producción:**

1. Activar **HTTPS** con `sudo bash deploy/https.sh --dominio erp.midominio.org --dns <proveedor> --email …`.
   Certificado de Let's Encrypt validado por DNS, también para acceso solo local o por VPN, sin aviso y con renovación
   automática. Deja `COOKIE_SECURE=1` y `PUBLIC_URL=https://…`. Detalles en `deploy/LEEME.md`.
2. **Guardar fuera del servidor** una copia de `/etc/erp/erp.env` (lleva `APP_SECRET`).
3. Configurar el correo de envío de cada empresa (*Empresas* → «Correo de envío») y probarlo. El de *Ajustes* queda
   como correo por defecto para las empresas que no tengan el suyo (puede quedar vacío).
4. Revisar *Ajustes → Copias de seguridad* (copia diaria y almacén externo) y hacer una copia completa de prueba.
5. Activar el doble factor al menos para los super admin.
6. Comprobar que el cortafuegos solo deja pasar 80 y 443 (y SSH). De salida, para «Actualizar» las listas maestras: cima.aemps.es (vademécum) y raw.githubusercontent.com (marcas, modelos y logos de vehículo). MariaDB (3306) y el lector (8765) solo escuchan en local.
7. Si se traen datos del servidor interno: *Ajustes → Llevar a otro servidor*.
8. Subir el logo de la organización y elegir su color en *Ajustes → Pantalla de acceso*; ahí también el aviso legal al
   iniciar sesión y el texto del aviso de la extensión (VPN).

## 13. Registro de cambios

Lo más reciente, arriba. Cada entrega añade una línea (fecha, commit y qué cambia).

| Fecha | Commit | Cambio |
|---|---|---|
| 17/12/2026 | (pendiente) | Documentación técnica: el apartado 8 se ordena en las tres formas de instalar (8.1 paquete con Internet, 8.2 ISO, 8.3 sin Internet) con una tabla comparativa, y 8.4 con lo común (HTTPS y rutas). |
| 17/12/2026 | c86ee25 | Arreglo: tras restaurar en un servidor nuevo una copia hecha desde la aplicación (`.json.gz`, sin `APP_SECRET`), **nadie podía entrar** («Error interno del servidor») si el servidor antiguo tenía guardado el secreto de RADIUS: cada inicio de sesión lo descifraba y fallaba. Nuevos `decryptSafe` y `decryptOrFail` en `server/crypto.js`, usados en RADIUS, correo, alta disponibilidad y contraseñas de registros. Manual de instalación: nueva fila en «Problemas frecuentes». 144 pruebas. |
| 17/12/2026 | e1b4164 | Instalación sin Internet: nuevo `deploy/crear-offline.sh` (paquete `erp-offline-FECHA.tar.gz` con repositorio apt local de Ubuntu 24.04 y lo de serie de Ubuntu Server al día, Node.js 22, caché de npm y ruedas de pip); antes de instalar comprueba que apt no tenga que desinstalar nada del servidor; `instalar.sh` lo usa desde `/opt/erp-offline` si no hay Internet (`OFFLINE=1/0`). La ISO lo lleva dentro por defecto (`--sin-offline`, `--offline`) y el autoinstall no necesita espejo. Manual de instalación: apartado 17 y apartado 16 actualizado. Probado en QEMU con la red aislada y CPU sin AVX (Nehalem): instalación, primer arranque sin Internet (ERP, MariaDB, Nginx y lector de documentos activos, nada desinstalado) y entrada en el ERP. |
| 17/12/2026 | 4316ac8 | Nuevo `deploy/crear-iso.sh`: ISO de instalación Ubuntu Server 24.04 + ERP. El instalador solo pregunta red, disco y usuario; el ERP se instala solo en el primer arranque (`deploy/iso/primer-arranque.sh`, `erp-primer-arranque.service`) y deja el resumen en `/root/ERP-INSTALACION.txt`. `instalar.sh`: con Nginx, el ERP es el sitio predeterminado del puerto 80 y responde a cualquier nombre o IP, no la página de bienvenida (se respeta si otro sitio ya lo es). Manual de instalación, nuevo apartado 16. Probado en QEMU (UEFI): construcción, esquema de autoinstall, arranque, pantallas, instalación y primer arranque. |
| 17/12/2026 | 61b0799 | `deploy/https.sh`: el ERP tiene una sola dirección con HTTPS. Por http, cualquier nombre o IP, también una IP pública futura, lleva a `https://dominio` sin aviso (Nginx: `default_server` y fuera la página de bienvenida). Por https, la IP u otro nombre pasa al dominio (Nginx y Apache). Manual de instalación, nuevo 11.3: DNS interno, entrar por IP, abrir a Internet más adelante (puerto 443, registro A público, mantener el DNS interno, doble factor). Probado con Nginx y un certificado de prueba. |
| 17/12/2026 | ca6426a | Nuevo `docs/MANUAL-USUARIO.md`: manual de usuario con pantallas (acceso, inicio y menú, Ctrl+K, listados, filtros y columnas, tablero, calendario, estadísticas, registros, subapartados, historial, traspasos, papelera, acciones en bloque, exportar e imprimir, avisos y vencimientos, chat, programa de fichas y pre-ingresos, perfil y doble factor, móvil y sin conexión, preguntas frecuentes). Arreglos: en la búsqueda global las fechas salen como dd/mm/aaaa y los importes, kilómetros y teléfonos con su formato; en el historial el centro sale con su nombre y los importes y kilómetros con separador de miles. |
| 17/12/2026 | 90021c9 | Nuevo `docs/MANUAL-INSTALACION.md`: manual de instalación paso a paso con pantallas (terminal y navegador), del servidor vacío al primer usuario, copias, HTTPS con Arsys, réplica y actualización. Inicio: en una instalación recién hecha ya no salen paneles con «Aplicación no encontrada» y el saludo muestra la empresa recién creada. |
| 17/12/2026 | 77c9170 | `deploy/https.sh --dns arsys`: certificado de Let's Encrypt con el DNS de Arsys mediante el plugin de terceros `certbot-dns-arsys` 1.0.0 (código revisado: solo llama a la API SOAP de Arsys en `api.servidoresdns.net:54321`). Se instala en un entorno Python aparte (`/opt/erp-certbot`) con su temporizador de renovación `erp-certbot-renovar.timer`. Pide la clave de la API sin mostrarla y avisa si no llega a la API. Sin probar contra Arsys. |
| 17/12/2026 | 77aeaa1 | HTTPS sin aviso de certificado también con acceso solo local o por VPN: nuevo `deploy/https.sh`. Pide un certificado de Let's Encrypt validado por DNS (Cloudflare, OVH, Route53, DigitalOcean, RFC2136 o manual), sin abrir el servidor a Internet, o usa uno de una autoridad propia. Configura Nginx o Apache en el 443 con redirección 308, renovación automática con recarga del servidor web, `PUBLIC_URL`, `COOKIE_SECURE=1` y la URL pública de Ajustes. `--quitar` vuelve a http. `instalar.sh` mantiene HTTPS al reinstalar (`/etc/erp/https.env`). Probado con Nginx y un certificado de autoridad propia; la parte de Let's Encrypt, sin probar aquí. |
| 17/12/2026 | 4fcd0b6 | Las actualizaciones ya no cambian lo configurado a mano. Antes, cada actualización del Programa de fichas volvía a poner sus campos como en la plantilla (etiqueta, tipo, opciones, obligatorio, ancho, columnas, diseño y plantillas PDF) y reactivaba los desactivados. Ahora hay marcas `fields.user_edited`, `apps.user_edited`, `apps.layout_edited` y `app_templates.user_edited`, que se ponen al editar en Administración. `importStructure`, `syncFields`, el refresco de plantillas PDF y las migraciones que tocan campos respetan esas marcas. La migración `migr_user_edited_v1` marca lo ya cambiado según el registro de actividad. En *Apps y campos*: etiqueta «✋ A tu manera» y casilla «Mantenerlo así en las actualizaciones». Las marcas viajan en las copias, los traslados y la alta disponibilidad. 143 pruebas. |
| 16/12/2026 | 90a144b | Separador de miles: dos tipos de campo nuevos, «Número con separador de miles (12.500)» (`miles`, entero) e «Importe en euros (1.234,56 €)» (`importe`, 2 decimales). Se guardan como número; se escriben a la española o a la inglesa («12.500», «1.234,56», «1,234.56», «12 500 km») con `V.parseNum` y se ven con `V.fmtNum` en formulario (casilla `numInput`: su `.value` da el número limpio), listas, informes, PDF, correo, voz y exportación (CSV con formato; Excel como número con formato `#,##0` / `#,##0.00 "€"`). Cuentan como números en filtros (mín./máx. entienden «12.500»), orden, sumas, estadísticas y acciones en bloque. Migración `migr_miles_importe_v1`: los campos numéricos de kilómetros pasan a `miles` y los decimales con «€» en la etiqueta a `importe`; plantillas de Vehículos, multas, donaciones y datos de ejemplo actualizados. 142 pruebas. |
| 16/12/2026 | 3221223 | Vehículos sin duplicar entre empresas: opción de campo «Único en todas las empresas» (`options.unique_all`, casilla bajo «Valor único»). Matrícula y bastidor de Vehículos la llevan (migración `migr_vehiculos_unique_all_v1`): no se puede dar de alta en una empresa un vehículo que ya está en otra; el aviso dice en qué empresa está y que se traslade desde allí. Editar el vehículo sigue permitido (un duplicado antiguo no bloquea) |
| 16/12/2026 | 8877eba | Bastidor comprobado: tipo de campo nuevo «Bastidor / VIN» (`vin`; `V.checkVin` en validators.js, compartido con el navegador): 17 caracteres sin I, O ni Q (propone el cambio O→0, I→1), dígito de control obligatorio en los de Norteamérica, fabricante por los tres primeros; los de menos de 17 se aceptan con aviso solo si no empiezan por un fabricante actual (vehículos anteriores a 1981). En Vehículos el bastidor pasa a `vin` y único por empresa (migración `migr_vehiculos_vin_v1`); bastidor y matrícula se comparan sin espacios, guiones ni país. Un duplicado antiguo ya guardado no impide editar el resto del registro. Centros: no se puede repetir el nombre (sin distinguir mayúsculas ni tildes) ni el código dentro de una empresa |
| 16/12/2026 | 4c6acec | Listas maestras con logo: columna `catalog.logo` (data URI). *Marcas y modelos*: botón «⬇ Actualizar» que descarga en segundo plano las marcas y modelos que falten (car-list) y el logo de cada marca sin logo (car-logos-dataset, MIT; los logos son de sus marcas); 🖼 para subir o quitar el logo a mano. Nueva lista *Aceites de motor* (`aceite_marca` → `aceite`, lista inicial en `server/templates/aceites.js`, 18 marcas y 103 aceites; «Actualizar» añade los nuevos). El logo sale en la lista maestra, delante del desplegable del formulario y en el listado (`lookup_logos` en los datos de la app). Rutas `GET /api/catalog-logo/:id`, `POST/DELETE /api/admin/catalog/item/:id/logo`, `GET/POST /api/admin/catalog/:list/update` |
| 16/12/2026 | 47f8aa1 | Matrículas de otros países: el campo Matrícula detecta el país por el formato sin tener que elegirlo (Portugal, Francia, Italia, Marruecos, Rumanía, Reino Unido, Alemania, Bélgica, Países Bajos, Andorra, Bulgaria, Ucrania, Suiza, Irlanda, Polonia… 29 formatos), con su bandera y botones «Es de…» cuando el formato vale para varios. Los lectores de multas, ITV, pólizas y permiso de circulación leen también matrículas extranjeras (y el país si el documento lo pone). Al buscar el vehículo de una multa, ITV o póliza se compara sin el país. «A1234» sin guion es de Andorra; las antiguas españolas con letras llevan 4 cifras. `validators.js`: `guessPlate`, `plateText` |
| 16/12/2026 | 0c59825 | Sesión cerrada sola (inactividad, administrador, usuario desactivado o caducada): la página vuelve a la pantalla de acceso con un aviso del motivo. El servidor avisa al momento por la conexión en tiempo real (evento `logout`) y revisa cada minuto las sesiones inactivas. Las consultas automáticas llevan `X-Background: 1` y no cuentan como actividad (antes, con la pestaña abierta, nunca se cerraba por inactividad). El 401 incluye `reason` |
| 16/12/2026 | e42cc52 | Logo del menú: el de la empresa seleccionada (cambia al cambiar de empresa); si no tiene, el de la organización (*Ajustes → Pantalla de acceso*); si tampoco, la «G». Se ve en grande, como el de la organización |
| 16/12/2026 | 85f17f1 | Inicio rediseñado: cabecera con saludo y fecha, paneles agrupados por programa con su título («Fichas», «Pre-ingresos»… y «Abrir →»), tarjetas de la misma fila a la misma altura, listas con tabla clara, accesos a las aplicaciones en fichas compactas (dos por fila en el móvil) y el estado del sistema resumido en una tarjeta (salud y seis cifras) con «Ver panel completo». El logo de la organización sale arriba en el menú (antes que el de la empresa) |
| 16/12/2026 | 209a6b2 | Usuario siempre a la vista: en el menú lateral solo se desplaza la lista de aplicaciones y el pie (nombre, menú de la cuenta y botón 🚪 «Cerrar sesión») queda fijo abajo; en el móvil, avatar con el menú de la cuenta arriba a la derecha. El nombre de la plataforma vacío vuelve a «Gestión de Aplicaciones» |
| 16/12/2026 | fe2250f | Aviso al iniciar sesión configurable (*Ajustes → Pantalla de acceso*): título y texto (párrafos, **negrita**, enlaces), una vez por persona o en cada inicio, y opción de pedir que lo acepten (si no, se cierra la sesión; queda en la auditoría como «Aviso aceptado / no aceptado»). Texto del aviso de la extensión (VPN) editable. Columna `users.notice_ack`; ruta `POST /api/me/notice` |
| 16/12/2026 | cbcfefd | Pantalla de acceso nueva (panel de la organización + formulario; en el móvil, tarjeta con el logo). *Ajustes → Pantalla de acceso*: logo (PNG, JPG, WebP, GIF o SVG sin código), nombre, texto de bienvenida y color; el logo también sale en el menú si la empresa no tiene el suyo. `settings.value` pasa a MEDIUMTEXT; rutas `GET /api/login-logo` y `POST/DELETE /api/admin/settings/login-logo` |
| 16/12/2026 | a9a3db3 | Importar: se ignoran las columnas propias de la exportación («Estado del registro», Creado, Modificado, Empresa) y las repetidas; los valores que no están en la lista se emparejan con una opción antes de importar; se pueden importar fotos y documentos (por el nombre del archivo en la columna o por el DNI/Nº). La exportación llama «Estado del registro» a su última columna
| 15/12/2026 | 7f1c004 | Ajustes: al cambiar de apartado y volver (Inicio de sesión, Centralita, Correo…) se ve lo guardado, y los puntos de «activado» del menú se actualizan al guardar |
| 15/12/2026 | 25f8d81 | Auditoría rediseñada: eventos por días, categorías con recuento, filtros ordenados (plegables en el móvil) y cambios en tabla «Antes / Después» con los nombres de los campos y valores legibles |
| 15/12/2026 | a95282a | Correo de envío por empresa (Empresas → «Correo de envío», con prueba); el de Ajustes pasa a ser el correo por defecto. Los documentos y avisos salen por el de la empresa del registro |
| 15/12/2026 | 16c645b | Plantillas PDF: elemento «Sello o firma (imagen)» con la imagen guardada en la plantilla y opción de quitar el fondo blanco; el certificado de donación trae su hueco |
| 14/12/2026 | 44e1f2e | Certificado de donación en Recados: plantilla PDF editable, botón de correo que la adjunta (`template_id`) y casilla «al guardar» (`on_save`). Arreglo: la lista de datos del botón de correo ya no se aplasta |
| 14/12/2026 | 706256d | Avisos de ITV, seguro y tarjeta de transporte: si la sede no tiene usuarios, van a los super admin |
| 14/12/2026 | 314a4ca | Aviso «Documento que vence» (documentos de vehículos): si la sede no tiene usuarios, va a los super admin |
| 14/12/2026 | 47aaae1 | Firma: el botón «Firmar escribiendo el nombre» sale siempre (antes solo en modo accesible) |
| 14/12/2026 | c8f1c71 | Avisos «a los usuarios del centro»: si la sede no tiene usuarios, van a los super admin (o a quien guarda) y se avisa en pantalla; al guardar se dice a quién llegó |
| 14/12/2026 | daa298e | Vehículos › Documentos: leer multas (datos de la multa, plazo de 20 días y, por la matrícula, el vehículo y su sede en cualquiera de las empresas del usuario) |
| 13/12/2026 | 6841b60 | Documento gráfico: 12 diagramas (tecnologías, arquitectura, código, base de datos, permisos, peticiones, lector, instalación, actualización y copias) generados desde `docs/diagramas` |
| 13/12/2026 | ce88b68 | Revisión previa a producción: versiones corregidas de dependencias de exceljs, mensaje claro con archivos de más de 20 MB y esta documentación |
| 13/12/2026 | 8250df3 | Vehículos: leer el informe de la ITV (próxima ITV al campo del aviso, kilómetros y resultado) y guardar el PDF |
| 13/12/2026 | 3033e5f | Póliza: el vencimiento va al campo del aviso del seguro |
| 13/12/2026 | 3d4d669 | Vehículos: leer la póliza del seguro; preguntar siempre si se guarda el PDF del documento |
| 13/12/2026 | c8787a1 | Guardar en PDF el documento escaneado (DNI, tarjeta, permiso, factura) en la ficha |
| 12/12/2026 | c01356c | DNI: lectura de la cara de delante y banda MRZ más robusta |
| 12/12/2026 | fb7c852 | Copias: la copia diaria se guarda bien y se puede elegir el almacén |

Para la historia completa:

```bash
git log --oneline
```
