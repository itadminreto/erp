# Documentación técnica del ERP

> **Documento vivo.** Se actualiza con cada cambio que se sube al repositorio. La sección
> [Registro de cambios](#13-registro-de-cambios) dice qué se ha hecho y cuándo.
> Última revisión: **19/12/2026** (mejoras de usabilidad).
>
> Los diagramas son imágenes de `docs/img/`. Se generan desde su texto en `docs/diagramas/*.mmd` (formato Mermaid)
> con `bash docs/diagramas/generar.sh`. Para cambiar un diagrama se edita el `.mmd` y se vuelve a generar.

Índice

1. [Qué es](#1-qué-es)
2. [Tecnologías y lenguajes](#2-tecnologías-y-lenguajes)
3. [Arquitectura](#3-arquitectura)
4. [Estructura del código](#4-estructura-del-código)
5. [Base de datos](#5-base-de-datos): [tipos de campo](#54-cómo-se-guarda-cada-tipo-de-campo), [archivos escaneados](#55-archivos-y-documentos-escaneados-dónde-y-cómo-se-guardan) y [codificación](#56-codificación-fechas-y-cifrado)
6. [Permisos y seguridad](#6-permisos-y-seguridad): [dominio y acceso desde fuera](#61-dominio-active-directory-y-acceso-desde-fuera)
7. [Lector de documentos (OCR)](#7-lector-de-documentos-ocr)
8. [Instalación](#8-instalación): [paquete](#81-con-el-paquete-servidor-con-internet), [ISO](#82-con-la-iso) y [sin Internet](#83-sin-internet)
9. [Actualización, copias y recuperación](#9-actualización-copias-y-recuperación)
10. [Configuración (variables de entorno)](#10-configuración-variables-de-entorno)
11. [Pruebas](#11-pruebas)
12. [Lista para pasar a producción](#12-lista-para-pasar-a-producción)
13. [Registro de cambios](#13-registro-de-cambios)

Anexo A. [Diccionario de la base de datos](#anexo-a-diccionario-de-la-base-de-datos)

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
  envía por correo con un botón o con la casilla «Enviar certificado de donación» junto a «Guardar». Solo en las empresas
  con **Acepta donaciones** (`companies.accepts_donations`, casilla en *Empresas*; por defecto sí): en las demás el
  servidor quita del diseño el botón `certdonacion` y cualquier botón de correo que adjunte la plantilla «Certificado de
  donación» (no sale, ni su casilla, y el envío da 404).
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
| ldapts | Inicio de sesión con la cuenta del dominio (Active Directory por LDAP/LDAPS) |
| sortablejs, flag-icons, html2pdf.js | En el navegador: arrastrar para ordenar, banderas y PDF |

`overrides` en `package.json` fuerza versiones corregidas de `unzipper`, `uuid`, `archiver` y `glob` (15), que son
dependencias internas de exceljs, y cambia `lodash.isequal` (abandonado, lo usa el CSV de exceljs) por
`fast-deep-equal`, que hace lo mismo. Así `npm ci --omit=dev` (instalar y actualizar) no muestra avisos.

## 3. Arquitectura

![Arquitectura del sistema](img/arquitectura.png)

- **Un solo proceso Node** atiende la API (`/api/...`), los archivos estáticos (`public/`) y las páginas públicas
  (`/s/:code` para compartir contraseñas y `/qr/:token` para el código QR; desde esta, si el campo lo permite, quien
  escanea envía datos —p. ej. los km del vehículo— que quedan pendientes en `qr_inputs` hasta que alguien con permiso
  de edición los acepta).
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
│   ├── css/app.css, icons/iconos.svg (iconos de la interfaz, Lucide)
│   └── js/*.js             Un módulo por pantalla o función (tabla de abajo)
├── ocr/servicio.py         Servicio local de lectura de documentos (+ requirements.txt)
├── deploy/                 Instalación y operación del servidor (bash) y guía LEEME.md
├── scripts/                Herramientas de consola (restaurar, importar vehículos de Delphi, generar los iconos)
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
| ldap.js | Inicio de sesión con la cuenta del dominio (Active Directory): busca la cuenta con una cuenta de servicio, comprueba que está en el grupo permitido (también por grupos anidados) y valida la contraseña entrando como esa persona; la primera vez puede crear el usuario del ERP con el rol, la empresa y el centro por defecto |
| geoip.js | Base de países por IP (DB-IP «IP to Country Lite», CC BY 4.0): descarga mensual, subida a mano y búsqueda en memoria (IPv4 e IPv6) |
| access.js, routes/access.js | Acceso desde fuera: redes internas, países permitidos y dispositivos de confianza (códigos del administrador y solicitudes con aprobación); en `routes/access.js`, además, los *enlaces activos* (contraseñas enviadas, códigos QR, claves de API) para quitarlos. `guard` va en todas las peticiones tras cargar la sesión |
| apikeys.js | Claves de API para integraciones (caducidad, IP permitidas, revocar) |
| crypto.js | Cifrado AES-256-GCM de los campos «contraseña» y de los secretos de los ajustes |
| audit.js, auditkeep.js | Auditoría de todo lo que se hace y archivo de la antigua en `.jsonl.gz` |
| errlog.js | Registro de errores del servidor en un archivo propio |
| fields.js, validators.js | Tipos de campo, validación y conversión; DNI/NIE/CIF/IBAN/matrículas/bastidores; números con separador de miles (`parseNum`, `fmtNum`) |
| catalog.js | Listas maestras (marcas y modelos, aceites, municipios, medicamentos…) |
| catalog-update.js | Actualizar listas maestras: marcas, modelos y logos de vehículo desde internet (raw.githubusercontent.com) y aceites que falten |
| search.js | Texto de búsqueda de cada registro (`search_text`) y búsqueda global |
| notify.js, datestatus.js | Avisos por fecha y por evento, y estados que cambian solos con la fecha |
| periods.js | Periodos de los paneles de inicio (hoy, esta semana, este mes…) y los periodos anteriores para comparar; lo usan los paneles de totales y el del TPV |
| live.js | Tiempo real (Server-Sent Events) para el chat y los avisos; avisos en el escritorio (API `Notification`) que cada usuario activa o desactiva por tipo (chat / campana) desde el menú de la cuenta, guardado en el navegador (`localStorage` `deskNotify:<usuario>`) |
| chat.js | Chat interno |
| reports.js, printtpl.js | Informes imprimibles y plantillas PDF (`printtpl` valida los elementos; la imagen fija `stamp` solo admite PNG/JPG/WebP en `data:` y hasta ~650 KB) |
| clientes.js, proveedores.js | Altas automáticas de clientes (Recados) y proveedores (Gastos); cifras y tarjetas de las pantallas de Proveedores (`board`) y Gastos (`expenseBoard`) |
| qr.js, public/js/qrinputs.js | Campo «Código QR», su página pública, el plan de mantenimiento que se ve al escanear y los datos que envía quien escanea (pendientes hasta que se aceptan) |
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
| buzon.js, routes/buzon.js | Lectura del correo: conexión con Microsoft 365 / Google Workspace, buzones y reglas de cada usuario, y sus acciones (multa, ITV, póliza, documentos de proveedores, adjunto a una ficha, aviso) |
| shared.js | Apps comunes a todas las empresas (`apps.shared_all`, p. ej. Proveedores): condición de empresa (`coEq`), permisos sin centro (`flatGrants`), juntar fichas repetidas (`mergeRecords`, `makeShared`) y posibles repetidos (`nameDups`) |
| pdftext.js | Texto de un PDF con `pdftotext` sin bloquear el servidor (proceso aparte, prioridad baja, dos a la vez como mucho) |
| maildocs.js, routes/maildocs.js | Documentos de proveedores llegados por correo: tipo, empresa y proveedor de cada adjunto, Proveedores › Documentos y los que esperan (`mail_docs`, `/api/mail-docs`) |
| dehu.js | Cliente del servicio web LEMA de la DEHú (SOAP con firma WS-Security del certificado de la empresa): Localiza, PeticionAcceso, ConsultaAcusePdf; lectura de certificados .p12/.pem |
| teu.js | Búsqueda en el Tablón Edictal Único del BOE (suplemento de notificaciones) y descarga del PDF de cada anuncio |
| oficial.js, routes/oficial.js | Notificaciones oficiales: certificado y opciones por empresa, consulta periódica de la DEHú y del BOE, avisos, abrir (comparecer), multa al vehículo |
| internal.js | Llamadas a la propia API como un usuario (para la lectura del correo), por un servidor interno en 127.0.0.1 |
| tpv.js, tpvcalc.js, escpos.js, tpvticket.js | TPV (punto de venta): tablas `tpv_*`, apps «Artículos» y «TPV», roles «TPV · Cajero/a» y «TPV · Encargado/a» (migración `migr_tpv_v1`), terminales, secciones de la registradora, apertura y cierre de caja, ventas, devoluciones por líneas, numeración por serie y año, huella encadenada y exportación a Excel por fechas (ver 5.7). `tpvcalc.js` hace los cálculos de importes e IVA y lo usa también el navegador (`/js/tpv-calc.js`, generado como módulo ES). `escpos.js` compone los tickets, el cierre y la apertura del cajón en ESC/POS y los manda a una impresora de red (TCP 9100). `tpvticket.js` es el diseño del ticket por bloques (plantilla de la empresa → renglones de ancho fijo → ESC/POS o HTML); el navegador lo recibe como `/js/tpv-ticket.js` |
| donaciones.js | Certificado de donación en Recados: campos (fecha, bienes, valoración), plantilla «Certificado de donación» y botón de correo (`ensureDonaciones`, migración `migr_donaciones_v1`; `migr_donaciones_v2` le añade el hueco del sello y la firma). Solo se añade lo que falta: lo que se cambie después se respeta |

### Módulos del navegador (`public/js/`)

| Módulo | Qué hace |
|---|---|
| app.js | Arranque, acceso, menú y rutas (`#/app/<clave>/<id>`, `#/admin/...`). Estilo de la interfaz: `<html data-look="verde|clasico">` según el ajuste `ui_look` (en `/api/me` y `/api/login-options`; guardado también en `localStorage.look` para que no parpadee al cargar) |
| core.js | Llamadas a la API, creación de elementos, ventanas y avisos (`fieldInput()`: el control de un campo, común a `promptDlg` y las fichas de administración) |
| records.js | Listado (cabecera de la aplicación con sus apartados y barra de búsqueda y filtros en tarjetas, como en Roles; en Proveedores y Gastos, cifras arriba y vista «Tarjetas»), formulario dinámico, papelera, historial, importar/exportar y lectores de documentos |
| scan.js | Cámara o subida del documento, y el PDF del documento escaneado |
| admin.js, storage.js, ha.js, migration.js, system.js | Paneles del super admin. Empresas, Centros, Casas y Grupos de trabajo comparten `simpleEntity()`: lista a la izquierda y ficha por tarjetas a la derecha con barra de guardar (el mismo diseño que Roles, clases `rl-*` y `ad-*`); `renderUsers()` sigue ese mismo diseño con sus tarjetas propias (opciones, contacto, inicio de sesión y accesos), `renderAudit()` (Auditoría: filtros a la izquierda —buscador, tipos de evento con su número, periodo, usuario, empresa, app y acción— y a la derecha la cabecera con el tipo y el periodo, los eventos en una tarjeta por día y la paginación fija abajo), `renderAppsAdmin()` (Aplicaciones y campos: lista de apps con icono en su color, campos y subapartados, cabecera en tarjeta) y `renderSettings()` también (lista de secciones con buscador y estado, cabecera en tarjeta, casillas como interruptores y barra de guardar fija en cada tarjeta, que pasa a «Guardado» con el evento `erp-saved` que lanza `api()` tras cada envío correcto) *Listas maestras* (`renderCatalog`) también: pestañas por lista y, en cada una, los elementos a la izquierda (marcas, provincias…) y el elegido a la derecha con filas `.sec-row`; «Toda la lista» reúne las herramientas y lo escrito en los registros que no está en la lista. |
| buzon.js | Lectura del correo: conexión de la empresa (Empresas) y buzones con reglas y actividad de cada usuario (Usuarios › 📬 Correo) |
| maildocs.js | Documentos del correo por revisar (`#/documentos-correo`): dar de alta el proveedor, guardar en otro o descartar |
| oficial.js | Notificaciones oficiales: configuración por empresa (ficha de la empresa › 📮) y bandeja `#/notificaciones` (diseño de Roles: filtros de estado, origen, tipo y empresa a la izquierda; cabecera, consulta de cada empresa y notificaciones a la derecha) |
| roles.js | «Roles y permisos» (`#/admin/roles`): lista de roles y editor con un nivel por aplicación (Sin acceso · Consultar · Trabajar · Completo; lo demás sale «Trabajar +»/«Consultar +»), detalle permiso a permiso agrupado, duplicar, y pestaña «Cuadro de permisos» (roles × aplicaciones). Usa la misma API (`/api/admin/roles`, que ahora devuelve `users` = usuarios activos con el rol) |
| home.js, dossier.js, filters.js, search.js | Inicio configurable con el diseño de Roles (cabecera en tarjeta, índice de programas y paneles a la izquierda que lleva a cada uno; oculto al personalizar y en el móvil) (también el panel «🛒 Ventas del TPV»), expediente, filtros avanzados y búsqueda global |
| notifications.js, transfers.js, live.js, chat.js | Avisos (diseño de Roles: apartados Avisos, Vencimientos y Traspasos con su número a la izquierda; cabecera con los botones y contenido a la derecha), traspasos, tiempo real y chat (*Comunicaciones* también con el diseño de Roles: conversaciones en la lista de la izquierda, cabecera y conversación en tarjetas a la derecha) |
| reports.js, tpl.js, print.js | Informes, diseñador de plantillas e impresión |
| outbox.js | Cambios sin enviar cuando no hay conexión |
| security.js, totp.js | *Seguridad* (diseño de Roles: apartados Bloqueados, Intentos fallidos y, para el super admin, Solicitudes, Dispositivos de confianza, Códigos y Rechazados con su número; filas con icono, datos y acciones) y doble factor |
| access.js | Acceso desde fuera: pantalla del dispositivo que no es de confianza (código o solicitud), *Ajustes › Dominio* y *Ajustes › Acceso desde fuera*, y `newCode()` para crear los códigos de dispositivo que usa *Seguridad* |
| a11y.js, voice.js, voice-parse.js | Accesibilidad y asistente por voz |
| icons.js | Iconos de línea en lugar de emojis. El código sigue escribiendo emojis en botones, menús, pestañas y títulos; al pintarse, los que están en `ICON_MAP` se cambian por su icono de `/icons/iconos.svg` (nunca en campos, celdas, chat ni textos del usuario). Los botones de solo icono reciben su nombre para los lectores de pantalla. Para añadir uno: ponerlo en `ICON_MAP` y ejecutar `node scripts/iconos.js <carpeta icons de lucide-static>`. Para volver a los emojis en un navegador: `localStorage.emojis = '1'` |
| dates.js, fecha.js | Campos de fecha en formato español en cualquier navegador: cada `input` de tipo `date` o `datetime-local` se convierte al pintarse en un campo de texto `dd/mm/aaaa` con calendario propio (lunes a domingo). Su `.value` sigue siendo `AAAA-MM-DD` (o `AAAA-MM-DDTHH:MM`) y dispara los mismos eventos. `fecha.js` interpreta lo escrito («hoy», «ayer», «15/3», «15/3/26», «+7»…; probado en `test/fecha.test.mjs`). Un campo concreto se deja con el del navegador con `data-native` |
| drafts.js | Borradores de altas: lo escrito en un «Nuevo» que se cierra sin guardar se guarda en `localStorage` (`erp-borrador:<usuario>:<empresa>:<app>:<padre>`) y se ofrece al volver a pulsar «Nuevo». Caducan a los 7 días y se borran al guardar, al descartarlos y al cerrar sesión. No guarda contraseñas, firmas, imágenes, archivos ni QR |
| shortcuts.js | Atajos de teclado (N nuevo, F buscador del listado, Ctrl+S guardar la ficha, ? ayuda). Los elementos con `data-kbd="<tecla>"` dentro de `main` se activan con esa tecla |
| tpv.js | Pantalla del TPV (`#/app/tpv`), pensada como una **caja registradora**: descripción opcional, importe tecleado en euros (12 → 12,00 €; con 0 delante o con la coma, céntimos: 050 → 0,50 €, 12,5 → 12,50 €; `typedAmount`/`typeKey`) con teclado en pantalla o físico, × para la cantidad, botones de **IVA** (el marcado, 21 %, vuelve tras cada línea), teclas de **sección** y botones grandes **Efectivo** / **Tarjeta**. Pestaña «Artículos» (catálogo con familias) si hay artículos dados de alta; el lector de códigos de barras funciona en las dos. Líneas con cantidad/precio/descuento/sección, cobro en efectivo con cambio (teclado en pantalla), Bizum o mixto, ticket de 80 mm, devoluciones por líneas, tickets del día, cierre de caja, exportación a Excel y ajustes (terminales con su impresora y cajón, IVA y secciones). Con impresora de red o USB/serie: botón «🗄 Cajón», apertura del cajón al cobrar en efectivo y envío por Web Serial (`navigator.serial`) cuando la impresora va al ordenador. El ticket en curso se guarda en `localStorage` (`tpvCart:<empresa>:<terminal>`) |
| qr-page.js, share-page.js | Páginas públicas, sin sesión |

## 5. Base de datos

MariaDB con `utf8mb4`. **Las tablas se crean y actualizan solas al arrancar** (`server/db.js`): cada migración tiene un
nombre (`migr_…`) que se guarda en `settings` y no se repite. No hay que lanzar ningún SQL a mano al actualizar.

### 5.1 Modelo de datos de las aplicaciones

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

### 5.2 Diagramas de la base de datos

**Organización, usuarios y acceso**

![Base de datos: organización y acceso](img/bd-1-organizacion.png)

**Aplicaciones, registros y archivos**

![Base de datos: aplicaciones y registros](img/bd-2-aplicaciones.png)

**Avisos, chat y auditoría**

![Base de datos: avisos, chat y auditoría](img/bd-3-avisos-chat.png)

**TPV (punto de venta)**

![Base de datos: TPV](img/bd-4-tpv.png)

### 5.3 Tablas

| Grupo | Tablas |
|---|---|
| Organización | `companies` (empresas), `centers` (centros), `houses` (casas), `work_groups`, `work_group_members` |
| Usuarios y acceso | `users`, `sessions`, `roles`, `role_permissions` (14 permisos por app y rol, y «solo los suyos»), `user_assignments` (usuario → empresa › centro › casa › rol), `security_blocks`, `api_keys`, `trusted_devices` (dispositivos de confianza y solicitudes de acceso desde fuera), `access_codes` (códigos para hacer de confianza un dispositivo; solo su huella) |
| Aplicaciones | `apps` (`user_edited`, `layout_edited`), `fields` (`user_edited`), `entity_fields` (campos extra de empresas y centros), `app_reports`, `app_templates`, `app_files`, `catalog` (listas maestras; `logo` de las marcas en data URI) |
| Datos | `records`, `record_counters`, `record_files`, `record_transfers`, `client_ops` (envíos sin conexión ya aplicados), `qr_tokens`, `qr_inputs` (datos enviados desde un QR, pendientes / aceptados / rechazados), `share_links` |
| Avisos | `notify_rules`, `notify_sent`, `notifications`, `due_done` |
| Notificaciones oficiales | `oficial_cfg` (certificado con la clave cifrada y opciones de cada empresa), `oficial_notices` (notificaciones de la DEHú y anuncios del BOE, con su estado) |
| Lectura del correo | `mail_connect` (conexión de la empresa, secreto cifrado), `mail_boxes` (buzones de cada usuario), `mail_rules` (reglas), `mail_log` (correos mirados y lo que se hizo), `mail_docs` (documentos de proveedores por revisar) |
| Chat | `chat_conversations`, `chat_members`, `chat_messages`, `chat_files` |
| Personalización | `user_home`, `user_layouts` |
| Archivos | `stores` (almacenes), `blobs`, `blob_copies` |
| TPV | `tpv_terminals`, `tpv_terminal_users` (usuarios de cada terminal), `tpv_sessions` (caja), `tpv_tickets`, `tpv_lines`, `tpv_payments`, `tpv_counters` (numeración), `tpv_chain` (última huella por empresa). Los artículos son registros de la app «Artículos» (`tpv_articulos`) |
| Sistema | `settings` (ajustes y migraciones aplicadas), `audit_log` |

Para ver las columnas exactas en un servidor:

```bash
mariadb erp -e "SHOW TABLES"
```

```bash
mariadb erp -e "SHOW CREATE TABLE records\G"
```

### 5.4 Cómo se guarda cada tipo de campo

Cada registro guarda sus valores en la columna `records.data`, un objeto JSON cuya clave es la clave del campo
(`fields.key`). Por ejemplo, un vehículo:

```json
{"matricula": "1111AAA", "marca": "Ford", "tipo": "Furgoneta", "itv_proxima": "2027-03-15",
 "km": 125000, "centro_trabajo": 1, "fotos": [{"id": 10, "name": "frontal.jpg", "mime": "image/jpeg", "w": 1600, "h": 1200, "at": "2026-11-02T09:14:00.000Z"}]}
```

El servidor (`server/fields.js`) **limpia y normaliza** cada valor antes de guardarlo, así que en la base de datos
siempre tiene el mismo formato aunque el usuario lo escriba de otra forma:

| Tipo | Cómo queda en el JSON | Ejemplo |
|---|---|---|
| `text`, `textarea` | Texto | `"Calle Mayor 3"` |
| `number` | Número entero | `42` |
| `decimal` | Número con decimales | `3.75` |
| `miles` | Entero (se redondea) | `125000` |
| `importe` | Número con 2 decimales | `149.9` |
| `date` | Texto `AAAA-MM-DD` | `"2027-03-15"` |
| `datetime` | Texto `AAAA-MM-DDTHH:MM` (hora local del usuario); la hora es opcional: sin hora, `AAAA-MM-DD` | `"2026-12-17T10:30"`, `"2026-12-17"` |
| `email` | Texto en minúsculas | `"ana@ejemplo.es"` |
| `phone` | Solo cifras; los internacionales con `+` y prefijo | `"612345678"`, `"+33612345678"` |
| `url` | Texto; se añade `https://` si falta | `"https://ejemplo.es"` |
| `select` | La opción elegida, tal como está en la lista | `"Web"` |
| `multiselect` | Lista de opciones | `["Filtro de aceite", "Filtro de aire"]` |
| `checkbox` | `true` o `false` | `true` |
| `password` | Cifrado (ver 5.6) | `"enc:v1:3q2+7w…"` |
| `user`, `group`, `center` | Número de identificador (`users.id`, `work_groups.id`, `centers.id`) | `7` |
| `color` | Texto `#rrggbb` | `"#1e88e5"` |
| `iban` | Mayúsculas y sin espacios; se comprueba el dígito de control | `"ES9121000418450200051332"` |
| `ip` | Dirección normalizada | `"192.168.1.10"` |
| `signature` | Objeto con la firma en PNG (data URI) y la fecha | `{"img": "data:image/png;base64,…", "at": "2026-12-17T09:00:00.000Z"}` |
| `image` | Lista de fotos; `id` es `record_files.id` | `[{"id": 10, "name": "…", "mime": "image/jpeg", "w": 1600, "h": 1200, "at": "…"}]` |
| `file` | Lista de archivos; `id` es `record_files.id` | `[{"id": 11, "name": "factura.pdf", "mime": "application/pdf", "size": 84211, "at": "…"}]` |
| `lookup` | Texto elegido de una lista maestra (`catalog`) | `"Ford"` |
| `link` | Número de registro enlazado (`records.id`) | `2` |
| `docid` | DNI/NIE/CIF sin espacios ni guiones; pasaporte con país delante | `"12345678Z"`, `"FR:12AB34567"` |
| `plate` | Matrícula sin espacios ni guiones; las antiguas y extranjeras conservan su formato | `"1111AAA"`, `"M-1234-AB"`, `"DE:B AB 1234"` |
| `vin` | Bastidor en mayúsculas | `"WF0XXXTTGXKA12345"` |
| `qr` | Objeto con el código de la etiqueta y el PIN | `{"token": "…", "pin": "…"}` |

Un campo vacío puede no aparecer o guardarse como `""`; los dos se tratan igual. Los **nombres de los archivos y las fotos no se guardan dentro del
JSON**: solo su `id`, que apunta a la tabla `record_files` (ver 5.5).

**Opciones de cada campo** (`fields.options`, JSON). Las más usadas:

| Opción | Para qué | Ejemplo |
|---|---|---|
| `choices` | Lista de opciones de `select` y `multiselect` | `{"choices": ["Web", "Banca", "Otro"]}` |
| `list` | Lista maestra de un `lookup` (`catalog.list`) | `{"list": "vehiculo_marca"}` |
| `app`, `show` | Aplicación enlazada de un `link` y qué campos suyos se ven | `{"app": "vehiculos", "show": ["marca", "modelo"]}` |
| `show_if` | Mostrar el campo solo si otro tiene ciertos valores | `{"show_if": {"field": "tipo", "values": ["Multa"]}}` |
| `default` | Valor inicial: `{hoy}`, `{ahora}`, `{usuario}` o un texto fijo | `{"default": "{usuario}"}` |
| `allowed` | Documentos admitidos en `docid` | `{"allowed": ["dni", "nie", "cif", "pas"]}` |
| `unique_all` | Único en todas las empresas, no solo en la propia | `{"unique_all": true}` |
| `multiple` | Varias fotos o archivos | `{"multiple": true}` |
| `kind` | Tipo de centro que se ofrece en `center` | `{"kind": "trabajo"}` |
| `readonly`, `hidden` | Solo lectura u oculto en el formulario | `{"readonly": true}` |
| `protect` | En `qr`: pedir el PIN para ver la ficha | `{"protect": true}` |
| `public_fields` | En `qr`: datos que ve quien lo escanea | `{"public_fields": ["matricula", "marca"]}` |
| `inputs` | En `qr`: datos que puede enviar quien lo escanea (quedan en `qr_inputs` hasta que alguien con permiso de edición los acepta) | `{"inputs": ["km"]}` |
| `due_alert` | La fecha genera aviso de vencimiento | `{"due_alert": true}` |

Además, `fields` tiene columnas propias: `required` (obligatorio), `unique_value` (sin repetir), `show_in_list`
(columna del listado), `max_length`, `width`, `height`, `help`, `sort` (orden) y `active`.

### 5.5 Archivos y documentos escaneados: dónde y cómo se guardan

**Qué se guarda al escanear.** Cuando se escanea un documento (DNI, pasaporte, factura, multa, ficha técnica…):

- la foto se toma en el navegador y se guarda en **JPEG** (calidad 90 %), recortada al marco;
- con esa foto se hace un **PDF de una página A4** con la imagen dentro, sin volver a comprimirla
  (`documentPdf` en `public/js/scan.js`); si lo que se sube ya es un PDF, se guarda **tal cual**;
- las fotos de los campos de tipo imagen se reducen a 1600 px por el lado mayor y se guardan en JPEG al 82 %
  (las PNG pequeñas con transparencia se dejan en PNG).

**Dónde.** Los archivos **no van dentro de la base de datos**. Van a un **almacén**, por defecto la carpeta
`/var/lib/erp/archivos` del servidor (en desarrollo, `data/archivos`). Se puede añadir un almacén de red
(Ajustes › Almacenamiento): SMB/Windows, NFS, SFTP, FTP o S3.

**Cómo se llaman.** Cada archivo se guarda **con su huella SHA-256 como nombre**, en dos niveles de subcarpetas
con los 2 primeros y los 2 siguientes caracteres de la huella:

```text
/var/lib/erp/archivos/
└── 27/
    └── 60/
        └── 276014490eec06ea916a62957381873ff6d30536b2e6994b12aeb690deed5742
```

- La huella es el SHA-256 del contenido, en hexadecimal (64 caracteres en minúsculas).
- **Sin extensión**: el tipo (`image/jpeg`, `application/pdf`…) y el nombre original están en la base de datos.
- **Sin cifrar y sin comprimir**: son los bytes exactos del archivo. Si se copia y se le pone `.pdf` o `.jpg`, se abre.
- **Un archivo repetido se guarda una sola vez**: si dos registros suben el mismo PDF, la huella es la misma y
  comparten el archivo.
- La huella sirve también para comprobar que el archivo no se ha estropeado: `sha256sum` del archivo tiene que dar
  su propio nombre.
- Se escribe primero en un `.tmp` y luego se renombra, para que nunca quede un archivo a medias. Permisos `0640`,
  dueño `erp`.
- Las dos subcarpetas sirven para que ninguna carpeta tenga demasiados archivos (como mucho 256 × 256 carpetas).
- En un almacén **S3**, la clave del objeto es `prefijo/27/60/2760144…`.
- En un almacén de red, la raíz tiene un archivo `.erp-almacen` que lo identifica. Las carpetas de red se montan en
  `/mnt/erp/almacen-<id>`. Las copias de seguridad del servidor (alta disponibilidad) van en la carpeta `copias/`
  del almacén.

**Cómo se enlazan con los registros.**

| Tabla | Qué guarda |
|---|---|
| `record_files` | Un adjunto de un registro: `record_id`, `field_key` (en qué campo está), `name` (nombre original), `mime`, `size`, `width`/`height` (fotos) y `blob_hash` (la huella). La columna `data` es el formato antiguo (base64 dentro de la base de datos); queda vacía cuando el archivo pasa al almacén. |
| `chat_files`, `app_files` | Lo mismo para los adjuntos del chat y los archivos de las aplicaciones (plantillas, logotipos). |
| `blobs` | Una fila por contenido: `hash`, `size`, `store_id` (en qué almacén está) y `orphan_since`. |
| `blob_copies` | Copias del mismo contenido en otros almacenes (réplica). |
| `stores` | Los almacenes: `type` (`local`, `smb`, `nfs`, `sftp`, `ftp`, `s3`) y `config` (JSON con la ruta o el servidor; las contraseñas y claves van cifradas, ver 5.6). |

Para encontrar en el disco los archivos de un registro:

```sql
SELECT f.name, f.mime, f.size, s.type, s.config,
       CONCAT(LEFT(b.hash,2), '/', SUBSTRING(b.hash,3,2), '/', b.hash) AS ruta_en_almacen
FROM record_files f
JOIN blobs b  ON b.hash = f.blob_hash
JOIN stores s ON s.id = b.store_id
WHERE f.record_id = 2;
```

La ruta completa es la `path` del `config` del almacén más `ruta_en_almacen`.

**Borrado.** Al borrar un adjunto, el archivo no se borra en el momento: si ningún registro lo usa, `blobs.orphan_since`
toma la fecha y la limpieza diaria lo borra a los **35 días**. Así una restauración de la papelera o de una copia
reciente sigue encontrando sus archivos.

**Copias.** La copia que se hace desde la aplicación (`.json.gz`) lleva dentro los archivos; la copia completa del
servidor (`copia-completa.sh`, `.tar`) copia la carpeta del almacén tal cual.

### 5.6 Codificación, fechas y cifrado

| Qué | Cómo |
|---|---|
| Juego de caracteres | Todas las tablas en `utf8mb4` con orden `utf8mb4_unicode_ci` (tildes, «ñ» y emojis; las búsquedas no distinguen mayúsculas ni acentos). |
| Fechas y horas | Columnas `DATETIME` en **hora UTC** (`UTC_TIMESTAMP()`); el navegador las pasa a la hora local. Los campos `date`/`datetime` de los registros van en el JSON como texto (ver 5.4). |
| JSON | `records.data` tiene la comprobación `CHECK (JSON_VALID(data))`. Otras columnas JSON (`fields.options`, `stores.config`, `apps.form_layout`…) son texto con JSON. |
| Borrado | Borrado suave: `deleted_at` y `deleted_by`. `deleted_with` agrupa lo borrado a la vez (registro y sus subapartados) para restaurarlo junto. |
| Contraseñas de los usuarios | `bcrypt` (coste 10). No se pueden descifrar. |
| Claves de la API, códigos de recuperación del doble factor | Solo su huella SHA-256. |
| Secretos guardados (campos `password`, contraseñas de almacenes, correo, RADIUS, alta disponibilidad) | **AES-256-GCM**. El texto guardado es `enc:v1:` + base64 de: vector inicial (12 bytes) + etiqueta de autenticación (16 bytes) + datos cifrados. La clave es el SHA-256 de `APP_SECRET` (`/etc/erp/erp.env`); sin `APP_SECRET`, la de `data/secret.key`. **Si se pierde `APP_SECRET`, estos secretos no se pueden recuperar** (el resto de los datos sí). |
| Archivos del almacén | Sin cifrar (ver 5.5). Para cifrarlos, cifrar el disco o el almacén de red. |
| Copia para pasar a otro servidor | Cifrada con una contraseña (`scrypt` + AES-256-GCM). |

El diccionario completo de la base de datos, tabla por tabla y columna por columna, está en el
[Anexo A](#anexo-a-diccionario-de-la-base-de-datos).

### 5.7 TPV: tickets, huella y exportación

- **Uso**: como una caja registradora. Casi todo se vende sin dar de alta el artículo: se teclea el importe, se pulsa
  una **sección** y, si se quiere, se escribe una descripción. Las secciones (nombre y color) se guardan en el ajuste
  `tpv_secciones_<empresa>` (por defecto, solo «Otros»); la sección va en `tpv_lines.family`.
- **IVA al vender**: se elige en cada línea entre los tipos dados de alta en ⚙ (ajuste `tpv_iva_<empresa>`:
  `{"rates":[21,10],"default":21}` por defecto; `PUT /api/tpv/vat`). El marcado sale puesto y vuelve tras cada línea.
  El servidor solo acepta los tipos dados de alta (o los de los artículos: 21, 10, 4, 0); una línea sin IVA lleva el
  marcado.
- **Artículos** (opcional): app «Artículos» (`tpv_articulos`), con nombre, código de barras, familia, precio **IVA
  incluido**, tipo de IVA, **origen** (Donado / Comprado) y **valor de la donación** (migración `migr_tpv_v2`), activo, foto,
  color y, si se quiere, control de stock. Con control de stock, cada venta lo baja
  y cada devolución lo sube (`JSON_SET` sobre `records.data`).
- **Donado / comprado**: cada línea guarda `origin` (`donado`, `comprado` o nada) y `donation_value` (valor de la donación
  de toda la línea). El origen se toma, por este orden, de la línea (el cajero lo puede cambiar), del artículo o de la
  sección (`origin` en `tpv_secciones_<empresa>`); en la registradora (sin artículo) es `donado` salvo que la sección sea
  `comprado`. En lo donado, el valor es `donation_unit` de la línea (casilla «Valor donación» de la registradora o del
  diálogo de la línea, por unidad) o, si no viene, el «Valor de la donación» del artículo (o su precio), por la cantidad;
  sin artículo, lo cobrado. Las devoluciones copian el origen y devuelven el valor en proporción.
  El panel de inicio puede agrupar por origen (`group_by: 'origin'`).
- **Opciones de la empresa** (ajuste `tpv_opciones_<empresa>`, `PUT /api/tpv/options`, en `config.donations` y
  `config.color`): `donations` (por defecto sí). Sin donaciones, toda línea se guarda como `comprado` sin
  `donation_value`, la pantalla quita el origen y el valor de la donación y el Excel quita sus columnas y la hoja «Donado
  y comprado» (salvo que haya líneas donadas en las fechas); la app «Artículos» de esa empresa no lleva los campos
  `origen` ni `valor_donacion` (los quita `server/routes/records.js` al cargar los campos; los datos guardados se conservan). `color`: el de la empresa en el TPV (cajas emparejadas).
- **Precio de compra y margen**: campo opcional `precio_compra` (sin IVA) en «Artículos» (en instalaciones anteriores lo
  añade una vez la migración `migr_tpv_v3`, `addCostField`, detrás del precio de venta y también en el diseño del formulario). Al vender se copia en
  `tpv_lines.cost` (por unidad; las devoluciones lo copian). El Excel añade en «Líneas» base, coste y margen y la hoja
  **«Coste y margen»** por terminal y sección (margen = base − coste × cantidad; lo que no tiene precio de compra, aparte).
- **Cajas emparejadas** (dos empresas en un puesto): `tpv_terminals.pair_id` apunta a la caja de otra empresa, en los dos
  sentidos. Se empareja con `PUT /api/tpv/terminals/:id` (`pair_id`, `null` para quitarlo); hace falta poder configurar
  el TPV en el centro de las dos cajas (`GET /api/tpv/pair-candidates?terminal=` lista las posibles). `config.terminals[].pair`
  da la caja, su empresa, su color y `usable` (quien pide tiene esa empresa, el permiso de vender en su centro y está
  asignado: `pairOf`). La pantalla cambia de empresa con «Vendiendo como»: las peticiones del TPV van entonces con la
  cabecera `X-Company-Id` de la otra empresa (`TCO` en `public/js/tpv.js`); cada empresa guarda su ticket en curso. Los
  botones, la cabecera del ticket y el aviso al cambiar llevan el logotipo de la empresa (`/api/companies/:id/logo`;
  `has_logo` en `config.company` y en `pair`) o sus iniciales en su color.
- **Eliminar una caja**: `GET /api/tpv/terminals/:id/usage` (tickets, devoluciones, fechas, cierres, si está abierta) y
  `DELETE /api/tpv/terminals/:id?tickets=keep|delete` (permiso de configurar en su centro; 409 si está abierta).
  `keep` pone `tpv_terminals.deleted_at` (y `active = 0`, sin pareja): deja de salir en la configuración y en el TPV,
  pero sus tickets siguen en las consultas, los paneles y el Excel (los ve quien tiene el permiso en su centro, ya que
  no tiene usuarios) y su serie queda reservada. `delete` (con tickets, solo el super administrador: 403 a los demás; `usage.can_delete_all`) borra caja, tickets, líneas, cobros, cierres y contadores de
  su serie y vuelve a poner la última huella de `tpv_chain` en el último ticket que queda (409 si otra caja devolvió
  tickets de esta o esta devolvió tickets de otra: lo devuelto se calcula con los tickets de devolución, `returnedOf`).
  Queda en la auditoría. Los tickets de una caja eliminada se devuelven desde otra (`terminal_deleted` en el ticket).
  **Cierre del puesto**: `POST /api/tpv/sessions/:id/close` con `joint: true` cierra también la caja emparejada abierta
  (409 si ya está cerrada; 403 sin permiso en ella). Del total contado, a cada empresa le toca su efectivo esperado y el
  descuadre va a la de `difference_to` (`this` o `pair`; 400 si alguna quedaría en negativo). Devuelve las dos cajas
  (`pair`) y cada una imprime su cierre.
- **No es una factura**: el TPV da tickets; las facturas se hacen con otro programa. No se envía nada a la AEAT.
- **Terminales**: cada punto de venta tiene su **serie** (`T1`, `BAR`…); sus devoluciones usan la serie seguida de `R`
  (`T1R`). La numeración es por serie y año, sin huecos (`tpv_counters`, con bloqueo de fila): `T1-2026-000001`.
- **Devoluciones**: un ticket aparte con importes negativos que apunta al ticket original (`original_id`) y a cada
  línea (`orig_line_id`). No se puede devolver más de lo vendido en cada línea. Los tickets no se modifican ni se borran.
- **IVA**: los precios llevan el IVA. El desglose se calcula por tipo sobre el total del ticket:
  base = redondeo(total ÷ (1 + tipo)), cuota = total − base. El ticket impreso lleva el IVA de cada línea y el desglose
  (base y cuota por tipo), según el diseño del ticket.
- **Huella encadenada**: cada ticket guarda la huella SHA-256 (con el formato del registro de VeriFactu:
  `IDEmisorFactura=<CIF>&NumSerieFactura=<código>&FechaExpedicionFactura=dd-mm-aaaa&TipoFactura=F2|R5&CuotaTotal=…&ImporteTotal=…&Huella=<anterior>&FechaHoraHusoGenRegistro=<fecha ISO con huso de Madrid>`)
  y la del anterior (`prev_hash`), en una sola cadena por empresa (`tpv_chain`). Sirve para comprobar que no falta ni se
  ha cambiado ningún ticket.
- **Caja**: se abre con un fondo; al cerrar se cuenta el efectivo y queda el descuadre (`expected_cash`, `counted_cash`) y
  un resumen en JSON (cobros por forma de pago, IVA, devoluciones) que se imprime.
- **Panel de inicio «🛒 Ventas del TPV»** (tipo de panel `tpv` de `user_home`; `POST /api/tpv/home` con la configuración del
  panel; si la empresa aún no tiene cajas devuelve `none: true` y todo a cero): `view` = `total` (métrica `net`/`sales`/`returns`/`count`/`avg`/`base`/`tax`/`units`, periodo con comparación y serie
  de 6 periodos, desglose `terminal`/`center`/`user`/`method`/`vat`/`family`/`article`/`day`/`hour`; se calcula sobre
  `tpv_tickets`, `tpv_lines` o `tpv_payments` según el desglose), `cajas` (caja abierta, efectivo esperado, ventas de hoy,
  último cierre y descuadre) o `tickets` (los últimos N). Filtros: cajas (`terminals`, vacío = todas) y `center`. Solo
  terminales con permiso Ver en su centro. Si el super admin no ha fijado el inicio del programa TPV, salen
  `HOME_DEFAULT` (ventas de hoy por caja, del mes por forma de pago, estado de las cajas y tickets de hoy). Los periodos
  (`periodRange`, `shiftedRange`) están en `server/periods.js`, compartido con los paneles de totales.
- **Exportación a Excel** (`GET /api/tpv/export/tickets.xlsx?from=&to=&terminal=`), para hacer el asiento del día:
  - «Por terminal e IVA»: por terminal y tipo de IVA, ventas, devoluciones, total, base y cuota; subtotal por terminal
    y, con varios, total de todos por tipo.
  - «Por día y terminal»: nº de ventas, primer y último ticket, nº de devoluciones, ventas, devoluciones, total, cobrado por
    forma de pago y base e IVA por tipo (con fila de total si hay varios días).
  - «Tickets»: un renglón por ticket. «Líneas»: un renglón por línea (terminal, descripción, sección, código, cantidad, precio,
    descuento, importe, IVA, origen, valor de la donación y diferencia).
  - «Donado y comprado»: por terminal, origen y tipo de IVA, unidades, cobrado, base, cuota, valor de la donación y
    diferencia (cobrado − valor), con los totales de lo donado y lo comprado.
- **Diseño del ticket** (`server/tpvticket.js`, ajuste `tpv_ticket_<empresa>`; sin él, `DEFAULT_TEMPLATE`): lista de
  bloques `logo`, `text` (con `{empresa}`, `{nif}`, `{direccion}`, `{telefono}`, `{email}`, `{terminal}`, `{centro}`,
  `{usuario}`, `{ticket}`, `{fecha}`, `{hora}`, `{total}`; un renglón cuyos datos están todos vacíos no sale; y datos de
  otras partes del ERP: `{centro_direccion}`, `{centro_codigo}`, `{centro.<campo dinámico>}`, `{empresa.<campo
  dinámico>}` y `{app.<app>.<campo>}`, el registro de esa app del centro del ticket o, si no hay, el de la empresa sin
  centro. Los calcula el servidor (`ticketVars`) y van en `t.vars` del ticket; `POST /api/tpv/ticket-vars` los da para
  la vista previa; `config.ticket_fields` los lista para el diseñador, solo de las apps que ve quien diseña, y al
  guardar se rechazan los de apps que no ve), `title`,
  `info`, `lines`, `total`, `payments`, `taxes`, `footer`, `hr` y `blank` (máximo 40). `layout()` los convierte en
  renglones del ancho del papel (48, 42 o 32 letras; la letra grande es de doble ancho y alto); `escpos.js` los imprime
  (logo con `GS v 0`) y `html()` los pinta para el diálogo de imprimir y la vista previa. El logo se guarda como imagen
  (máx. 800 px) y, hecho en el navegador, en 1 bit a 576 y 384 puntos (`raster`), con una vista previa en blanco y
  negro. Rutas: `PUT /api/tpv/ticket-template` (`{template}`; `null` = el de serie; permiso de editar) y
  `POST /api/tpv/ticket-template/test` (ticket de ejemplo por la impresora del terminal).
- **Impresora de tickets y cajón** (`tpv_terminals.printer`, JSON; `server/escpos.js`). Tres formas por terminal:
  - `browser`: el diálogo de imprimir del navegador (HTML de 80 mm); el cajón lo abre el controlador de Windows.
  - `network` (la única que vale desde una tablet; el servidor tiene que llegar a la IP): el servidor manda ESC/POS por TCP a `host:port` (normalmente 9100). Solo IP de red privada
    (10/8, 172.16/12, 192.168/16, 169.254/16, 127/8) y puerto 1024–65535; tiempo de espera de 6 s; si falla, error 502.
  - `serial`: el servidor devuelve los bytes en base64 (`{sent:'serial', baud, bytes}`) y el navegador los escribe por
    Web Serial (Chrome/Edge, con https). El puerto se elige una vez por ordenador.
  Ajustes: ancho (32, 42 o 48 letras), página de códigos (`pc858` con €, `pc850`, `ascii`), corte, avance, cuándo abrir
  el cajón (`cash` = cobro o devolución en efectivo, `always`, `never`) y **código del cajón** (bytes en decimal o
  hexadecimal, 1–16; por defecto `27,112,0,25,250` = ESC p 0 25 250). Rutas: `POST /api/tpv/tickets/:id/print`
  (`{terminal_id, print, drawer, copy}`), `POST /api/tpv/terminals/:id/drawer` (apertura sin venta, queda en la
  auditoría con acción `drawer`), `POST /api/tpv/terminals/:id/test` (prueba con la configuración aún sin guardar;
  permiso de editar) y `POST /api/tpv/sessions/:id/print` (cierre). Abrir el cajón pide el permiso de crear (vender).
- **Usuarios de cada terminal** (`tpv_terminal_users`): solo los usuarios asignados pueden vender, abrir y cerrar la
  caja y abrir el cajón en él (`needSell`), y solo ellos lo **ven** (`canSee`/`ticketVisible`: configuración, tickets,
  búsqueda, impresión, cierres, devoluciones y panel de inicio). Vale también para quien tiene el permiso de editar
  (encargado/a): configura todas las cajas de su centro, pero solo usa las suyas. Solo el super administrador las usa
  todas sin estar asignado. `GET /api/tpv/config` devuelve las suyas con `mine: true` y, a quien configura, también las
  demás de su centro con `mine: false` (solo para configurarlas), y `terminals_total` (activos de la empresa) para avisar
  «No tienes ninguna caja asignada». `GET /api/tpv/users` lista los usuarios con un rol que puede vender en el TPV (`centers`) y los centros en los que lo configuran (`manages`).
  `PUT /api/tpv/terminal-users` (`{terminals:[{id, users}]}`, permiso de editar en cada terminal) guarda de una vez el
  cuadro «👥 Quién vende en cada caja» (personas × cajas), con una sola línea de auditoría.
- **Caja de otro día**: si la caja abierta es de un día anterior (fecha de Madrid), `needFresh` rechaza ventas y
  devoluciones con 409 (`code: 'stale_session'`) hasta hacer el cierre; `GET /api/tpv/terminals/:id/session` y el panel
  de cajas devuelven `stale` y `opened_date`, y la pantalla enseña solo «🔒 Cerrar la caja del …».
- **Permisos** (sobre la app «TPV», por centro del terminal): **ver** = tickets y cierres; **crear** = vender,
  **devolver**, abrir y cerrar la caja (y estar entre los usuarios de la caja); **editar** = configurar el TPV
  (terminales, usuarios de cada caja, tipos de IVA, secciones y diseño del ticket); **exportar** = Excel.
- **Ticket por correo** (`POST /api/tpv/tickets/:id/email {to}`): el mismo diseño que el impreso (`tpvticket.js` → HTML,
  el logo como imagen adjunta `cid:`), por el SMTP de la empresa; queda en la auditoría (`action: 'email'`).
- **Pantalla completa**: el TPV se abre sin el menú (`body.tpv-focus`) y pide la pantalla completa del navegador al
  primer toque o tecla (sin gesto del usuario el navegador no la permite). ⛶ la quita; se recuerda en `localStorage`
  (`tpvFull`).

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
- **Acceso**: bloqueo por intentos fallidos (usuario e IP), doble factor opcional u obligatorio, RADIUS o dominio
  (Active Directory) opcionales, acceso desde fuera limitado por país y por dispositivo de confianza (§6.1), y cierre de
  sesión por inactividad.
- **Auditoría**: queda registrado quién ve, crea, cambia o borra, con el antes y el después. La pantalla lo muestra por días,
  con filtros (usuario, empresa, aplicación, acción, fechas), categorías con su recuento (`/admin/audit/stats`; cambios en
  los datos, accesos, datos sensibles, envíos, seguridad) y el detalle de cada cambio en una tabla «Antes / Después». Las lecturas con la cámara
  se apuntan **sin los datos del documento**. Las apps sensibles registran también las lecturas.
- **Errores**: al usuario solo se le muestra un mensaje genérico. El detalle queda en `/var/lib/erp/logs/errores.log`.
- **Dependencias con avisos conocidos** (`npm audit`, revisado el 02/01/2027):
  - `xlsx`: avisos sin versión corregida en npm. Solo lo usa `scripts/importar-vehiculos-delphi.js`, desde la consola, con
    un archivo que pone el administrador. No se usa desde la web.
  - `glob` y `minimatch` dentro de `archiver` (exceljs): corregidos forzando `glob` 15 en `overrides` (02/01/2027).
  - Las de desarrollo (`mailparser` de las pruebas) están corregidas.

### 6.1 Dominio (Active Directory) y acceso desde fuera

**Dominio** (*Ajustes › Seguridad › Dominio (Active Directory)*, módulo `server/ldap.js`):

- Se conecta a los controladores (`ldaps://…:636`, varios separados por espacios; si uno no responde se prueba el
  siguiente) con una cuenta de servicio de solo lectura (su contraseña, cifrada en `settings.ldap_bind_password`).
- Busca la cuenta por `sAMAccountName`, `userPrincipalName` o `mail` (se admite «DOMINIO\usuario»), descarta las
  desactivadas (`userAccountControl` & 2) y comprueba el grupo con `memberOf:1.2.840.113556.1.4.1941:=` (grupos dentro de
  grupos) o `memberOf=`. La contraseña se valida entrando (bind) como esa persona en otra conexión.
- **Alta de las personas del grupo**: *Usuarios › 🏛️ Importar del dominio* lista los miembros del grupo (también por
  grupos anidados; búsqueda paginada), marca los que ya tienen usuario, los desactivados y los que no tienen correo, y da
  de alta a los elegidos con los accesos indicados (empresa › centro › casa › rol). El servidor vuelve a leer cada cuenta
  del dominio; no usa los datos que manda el navegador.
- Usuario del ERP: el que tiene ese `users.ad_username`, o el de ese correo (y se enlaza). Si no hay y está activado
  «Crear su usuario al entrar», se crea (`auth_method = 'ldap'`, sin contraseña local) con una asignación a la empresa, el centro
  y el rol por defecto. Los usuarios con autenticación «Según Ajustes» usan el dominio si RADIUS no está activado; con
  «Cuenta del dominio» siempre. Un super admin puede entrar siempre con su contraseña local (por si el dominio falla).
- Errores de AD en español (`data 52e` contraseña, `532/773` caducada, `533` desactivada, `775` bloqueada, certificado,
  conexión). Los fallos cuentan para el bloqueo por intentos. «Guardar y probar» busca el grupo (si su DN no existe,
  busca grupos con ese nombre y propone su DN) y, si se indica, un usuario y si está en el grupo (sin contraseña). Con
  `ldap://` sin StartTLS, *Ajustes* avisa de que las contraseñas viajan sin cifrar.
- Ajustes `ldap_*`: `enabled`, `url`, `starttls`, `tls_verify`, `ca` (PEM de la entidad emisora), `base_dn`, `bind_dn`,
  `bind_password`, `group_dn`, `nested`, `timeout`, `auto_create`, `default_company`, `default_center`, `default_role`.

**Acceso desde fuera** (*Ajustes › Seguridad › Acceso desde fuera*, módulos `server/access.js` y `server/geoip.js`):

- **Sin HTTPS**: si la página se abre por `http://`, *Ajustes › Acceso desde fuera* avisa de que hay que activar HTTPS
  (`deploy/https.sh`) y abrir solo el 443 antes de redirigir un puerto del router: si no, las contraseñas irían sin cifrar.
- **Redes internas**: las privadas (127/8, 10/8, 172.16/12, 192.168/16, ::1, fc00::/7, fe80::/10) y las de
  `access_internal` (una por línea, con comentarios `# …` o `(…)`). Desde ellas no se comprueba nada más. La IP es la
  que pasa Nginx: hace falta `TRUST_PROXY=1` (si no, todas parecerían internas; *Ajustes* lo avisa).
- **Países** (`access_geo`, `access_countries`): desde otro país no se ve ni la página (403). Sin base de países cargada no
  se bloquea a nadie. La base (`DATA_DIR/geoip/paises.csv.gz`) se descarga de download.db-ip.com al activar la opción y
  después cada mes (o «Descargar ahora»); también se puede subir el CSV a mano.
- **Dispositivos de confianza** (`access_device`): desde fuera, la API pide la cookie `erp_dev` (aleatoria, 400 días,
  HttpOnly; en la tabla solo su SHA-256) de un dispositivo activo. Siguen abiertas las páginas públicas (QR, enlaces de
  contraseñas), la sincronización entre servidores, el traslado, `/api/health` y las claves de API. Dos formas:
  - **Código del administrador** (*Seguridad › Nuevo código*): 10 caracteres (XXXXX-XXXXX), 1–90 días, 1–50 usos,
    para una persona o para cualquiera; se guarda su huella. Se escribe en la pantalla del dispositivo o se abre el
    enlace `…/#/acceso?c=CÓDIGO`. Los códigos erróneos cuentan para el bloqueo por IP.
  - **Solicitud**: usuario y contraseña (también del dominio o RADIUS); queda pendiente, se avisa a los super admin
    (campana, `kind = 'access'`) y, al aprobarla o rechazarla, a la persona.
  - **Por correo** (`access_mail_approve`, sí por defecto): cada super admin con email recibe la solicitud con un enlace
    `…/acceso/decidir?d=&u=&s=` firmado con HMAC (clave del servidor) sobre el dispositivo, el administrador y la huella
    de la solicitud. Vale 3 días y solo mientras esté pendiente. `GET` solo muestra la solicitud (los antivirus del
    correo abren los enlaces); `POST` con Aprobar o Rechazar decide como ese administrador (`decide()`) y lo apunta en
    la auditoría. La dirección sale de `public_url` (nunca de la cabecera Host de quien pide); sin ella o sin correo de
    envío no se manda nada.
  - Un dispositivo de una persona solo vale para ella. Caducidad opcional (`access_device_days`). Se puede renombrar y
    quitar la confianza. «Confiar en este dispositivo» lo hace el super admin para el suyo.
  - `access_device_any_country`: un dispositivo de confianza entra desde cualquier país (de viaje). Con esta opción,
    desde un país no permitido se ve la pantalla de acceso para meter un código, pero nada más.
- Al guardar se comprueba que el administrador no se deje fuera a sí mismo (409).
- API pública: `GET /api/access/status`, `POST /api/access/enroll`, `POST /api/access/request`. Super admin, en
  `/api/admin/access`: `GET /`, `POST /codes`, `DELETE /codes/:id`, `POST /devices/:id/(approve|deny|revoke|rename)`,
  `POST /devices/this`, `POST /geoip/update`, `POST /geoip/upload`, `GET /geoip/lookup?ip=`, `POST /ldap/test`,
  `GET /ldap/members`, `POST /ldap/import`.
  Todo queda en la auditoría (`entity = 'device'`).

**Endurecimiento** (auditoría de intrusión del 30/12/2026):

- **Tamaño de las peticiones**: con sesión se admiten JSON de hasta 80 MB (fotos); sin sesión, 256 KB (413 si se pasa),
  salvo `POST /api/sync/delta` con `X-Sync-Key`. El usuario del inicio de sesión se corta a 254 caracteres y la contraseña
  a 1.024: antes, un usuario de decenas de MB llegaba a la auditoría y rompía la conexión con MariaDB.
- **Cambio de la propia contraseña** (`PUT /api/me`): la contraseña actual errónea cuenta para el bloqueo por intentos;
  al cambiarla se cierran las demás sesiones de esa persona; no se puede con una clave de API.
- **Archivos subidos** (fichas y chat): además de `nosniff` y de la lista de tipos admitidos, se sirven con
  `Content-Security-Policy: default-src 'none'; … sandbox` (los PDF, con la política general), para que un archivo nunca
  pueda ejecutar código en la página.
- **Diseño guardado por persona** (`user_layouts`): máximo 200.000 caracteres. **Paneles del inicio**: el `id` solo admite
  letras, números, `-` y `_`.
- Revisado sin fallos: acceso sin sesión, CSRF, permisos por aplicación, empresa y centro (ver, editar, borrar, historial,
  lote, exportar, buscar, totales, vencimientos), escalada en el perfil, inyección SQL (orden, búsqueda, centro,
  condiciones, totales), inyección de HTML en listados, ficha, inicio, chat y avisos, archivos con tipo falso, rutas con
  `..`, fuerza bruta (inicio de sesión, doble factor, códigos, QR, réplica, traslado), páginas públicas y cabeceras.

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
    («Documento que vence»). Al guardar se dice a quién ha llegado. Todos los avisos (por evento y por fecha) llegan solo
    a quien **puede ver ese registro** según sus roles (`canSeeRecord` en `server/notify.js`: centro, «solo los suyos» y
    casas; en un subapartado, los permisos de la app padre), también los roles y usuarios puestos a mano en el aviso;
    los ya enviados a quien no puede verlos se quitaron una vez al actualizar (`migr_notif_perm_v1`,
    `purgeNotificationsWithoutAccess` en `server/db.js`: vencimientos del registro que no ve y avisos de reglas de una
    app que no tiene en ningún centro; los traspasos y asignaciones no se tocan), y `GET /api/apps/_due` (Vencimientos, calendario y panel
    de inicio) filtra con los mismos permisos (`sqlFilter`);
  - si el vehículo cambió de centro después de la multa (traspasos aceptados), se avisa de en qué centro estaba ese día;
  - «Vence» es el plazo de **20 días naturales** para pagar con la reducción del 50 % o identificar al conductor. Se
    cuenta desde la fecha de notificación si viene en el documento; si no, desde hoy (y se avisa de que se revise);
  - los campos de la multa (`multa_expediente`, `multa_organismo`, `multa_hora`, `multa_lugar`, `multa_hecho`,
    `multa_precepto`, `multa_importe`, `multa_importe_reducido`, `multa_puntos`, `multa_conductor` y `multa_estado`) solo
    se ven con el tipo «Multa» (campo condicional). Del titular no se lee nada.

### 7.1 Lectura del correo (buzones con reglas)

El ERP puede **leer** el buzón de un usuario (Microsoft 365 o Google Workspace) y, con cada correo nuevo, aplicar la
primera regla que encaje: leer el PDF de una **multa**, de un **informe de la ITV** o de una **póliza del seguro** y
guardarlo en el vehículo, o solo **avisar en la campana**. De momento lo configura el super admin desde **Usuarios ›
📬 Correo**; más adelante cada usuario podrá hacer sus propias reglas.

**1. Conexión de la empresa** (*Empresas › (la empresa) › tarjeta «Imagen, correo y conexiones» › 📬 Lectura del correo*). Una sola «aplicación de
empresa» por empresa, aprobada por quien administra el correo:

![Conexión con Microsoft 365](img/correo-conexion.png)

- **Microsoft 365**: en entra.microsoft.com se registra la aplicación «ERP», se le da el permiso de aplicación
  **Mail.Read** (Microsoft Graph) con «Conceder consentimiento de administrador» y se crea un secreto. En el ERP se
  ponen el id. de directorio (tenant), el id. de la aplicación y el secreto. **Recomendado**: limitar a qué buzones
  puede entrar con una directiva de acceso de Exchange (`New-ApplicationAccessPolicy` con un grupo que tenga solo
  esos buzones); sin ella, la aplicación podría leer cualquier buzón de la organización.
- **Google Workspace**: en Google Cloud se crea una cuenta de servicio con su clave JSON, se activa la API de Gmail y,
  en admin.google.com › Seguridad › Delegación de todo el dominio, se le autoriza el permiso
  `https://www.googleapis.com/auth/gmail.readonly`. En el ERP se pega el JSON.
- El secreto (o el JSON) se guarda **cifrado** con `APP_SECRET` y nunca se devuelve a la pantalla. «🔌 Guardar y probar»
  entra en un buzón y dice cuántos correos ve; los errores se explican en español (secreto caducado, falta el
  consentimiento, falta la delegación, el buzón no existe…).
- Se elige cada cuánto se revisan los buzones (5 minutos por defecto) y se puede pausar toda la empresa.
- El servidor necesita **salida a Internet** a `login.microsoftonline.com` y `graph.microsoft.com` (Microsoft) o a
  `oauth2.googleapis.com` y `gmail.googleapis.com` (Google).
- **Solo lectura**: el ERP no borra, no mueve y no marca nada como leído.

**2. Buzones y reglas de cada usuario** (*Usuarios › 📬 Correo*). El botón muestra cuántos buzones tiene y ⚠ si alguno
da error.

![Buzón de un usuario con sus reglas y lo último que se ha hecho](img/correo-buzon.png)

- Un buzón es una dirección de correo de la empresa; cada dirección solo puede estar en un usuario. Al añadirlo se
  elige desde cuándo mirar (desde ahora, o los últimos días). «↺ Volver a mirar…» repasa otra vez los últimos días (lo
  ya hecho no se repite).
- **Todo se hace como ese usuario**: con sus permisos, en sus empresas y centros, y los avisos que salen son los mismos
  que si lo hiciera él a mano (por ejemplo, el aviso «Multa» a los usuarios del centro del vehículo). Si el usuario no
  puede crear documentos en ese vehículo, la regla falla y se explica por qué.
- Plantillas rápidas: **Multas**, **ITV**, **Pólizas** y **Aviso**.

![Una regla](img/correo-regla.png)

- Condiciones (se cumplen todas las que se rellenen; dentro de cada una, palabras separadas por comas, basta una; da
  igual mayúsculas o tildes): **viene de**, **asunto contiene**, **asunto o texto contienen** y **trae un PDF**. Una
  regla sin condiciones no se acepta. Se prueban en orden y a cada correo se le aplica solo la primera que encaje.
- Acciones:

| Acción | Qué hace |
|---|---|
| 🚨 Multa | Lee el PDF con el lector de multas, busca el vehículo por la matrícula y guarda la multa con su PDF en Vehículos › Documentos (con el aviso «Multa»). Si el expediente ya estaba, no la repite |
| 🔧 ITV | Lee el informe y pone en la ficha la próxima ITV (solo si es posterior a la que hay), la fecha, el resultado y los km (solo si son más). El PDF va a Documentos |
| 🛡 Póliza | Lee la póliza y, si vence después de la que hay, pone en la ficha aseguradora, nº, efecto, vencimiento y prima. El PDF va a Documentos |
| 📄 Documentos de proveedores | Lee cada adjunto (PDF con `pdftotext`; el lector de documentos solo para PDF escaneados y, si el correo no trae PDF, hasta dos fotos de 80 KB o más) y reconoce el tipo (factura, factura rectificativa, albarán, presupuesto, pedido, contrato, recibo, otro), la empresa a la que va (su CIF o nombre en el documento; si no, la del buzón; solo entre las del usuario) y el proveedor (CIF del documento; si no, correo del remitente o su dominio). Lo guarda en Proveedores › Documentos de esa empresa con tipo, número, fecha, importe y origen (se crea el apartado si falta; si Proveedores ya tiene un apartado con archivos, usa ese). Sin proveedor: «preguntar» (queda en `mail_docs` con un aviso 📄 y se resuelve en `#/documentos-correo`) o «darlo de alta solo». Opción «solo facturas». No repite el mismo archivo |
| 📎 Adjunto a una ficha | Guarda los adjuntos (PDF, o también imágenes y Office; nunca imágenes de menos de 30 KB) en la ficha de la aplicación elegida. La ficha se busca por el correo del remitente en sus campos de correo (o su dominio, salvo gmail, hotmail…), por el CIF/NIF que sale en el PDF (`pdftotext`) o en el correo (sin los de las empresas propias), o es siempre la misma. Va a un apartado con archivos (con su tipo, p. ej. «Factura», título y fecha) o a un campo de archivos; «campo nuevo» crea `documentos` al guardar la regla. Si hay varias fichas o ninguna, no guarda y avisa. El mismo archivo no se repite |
| 🔔 Aviso | Solo avisa en la campana (al dueño del buzón y a quien se elija) con el remitente y el asunto |

- Quien tiene el buzón recibe en la campana lo que se ha hecho o por qué no se ha podido (por ejemplo, «la matrícula
  0001 XXX no está en Vehículos»), con enlace a la ficha. Cada correo queda en «Lo último que se ha hecho».

**Cómo funciona por dentro** (`server/buzon.js`, `server/routes/buzon.js`, `server/internal.js`,
`public/js/buzon.js`):

- Cada minuto se miran los buzones a los que les toca (según el intervalo de su empresa), con la conexión activa, el
  usuario activo y alguna regla activa. En el servidor de réplica no se hace nada.
- Microsoft: token de aplicación (`client_credentials`) y `GET /v1.0/users/{buzón}/mailFolders/inbox/messages` con
  `receivedDateTime ge` y los adjuntos. Google: JWT firmado con la clave de la cuenta de servicio (`sub` = el buzón,
  permiso `gmail.readonly`) y `users/me/messages?q=in:inbox after:`.
- Cada correo mirado se apunta en `mail_log` (único por buzón e id. del mensaje), así nunca se procesa dos veces; el
  cursor `since_at` avanza con el último correo visto.
- Las acciones llaman a la **API del propio ERP como el usuario** (`server/internal.js`): un servidor HTTP interno en
  `127.0.0.1` con un puerto al azar y una cabecera con un token de un solo uso, que `server/auth.js` solo acepta si la
  petición entra por ese servidor interno. Así se reutilizan los lectores (`/ocr/multa`, `/ocr/itv`, `/ocr/poliza`), la
  creación de registros con sus reglas de aviso y los permisos, sin duplicar nada.
- Tablas: `mail_connect`, `mail_boxes`, `mail_rules`, `mail_log` y `mail_docs` (ver el Anexo A). Entran en las copias; `mail_log` y
  `mail_docs` son de datos (se trasladan con ellos). El archivo de un documento por revisar está en el almacén (`blobs`) y la limpieza
  no lo borra mientras esté pendiente.
- Documentos por revisar (cada usuario los suyos; el super admin todos), en `/api/mail-docs`: `GET /`, `GET /:id/file`,
  `GET /:id/suppliers?q=`, `POST /:id/create` (alta del proveedor en la empresa del documento), `POST /:id/assign`
  (`record_id` de un proveedor de esa empresa), `POST /:id/discard`. `/api/me` lleva `mail_docs` (cuántos esperan) para el menú.
- API (solo super admin), en `/api/admin/mail`: `GET|PUT /connect/:empresa`, `POST /connect/:empresa/test`,
  `GET /users`, `GET /users/:id`, `POST /users/:id/boxes`, `PUT|DELETE /boxes/:id`, `POST /boxes/:id/check`,
  `POST /boxes/:id/rules`, `PUT|DELETE /rules/:id`, `GET /boxes/:id/people`. Todo cambio queda en la auditoría.

### 7.2 Notificaciones oficiales (DEHú y Tablón Edictal del BOE)

Cada empresa puede tener su **certificado digital** (de representante de persona jurídica o sello de entidad). Con él el
ERP consulta la **DEHú** (Dirección Electrónica Habilitada única: DGT, Agencia Tributaria, Seguridad Social,
ayuntamientos adheridos…) y, con el NIF, busca en el **Tablón Edictal Único** del BOE los anuncios de notificaciones
que no se pudieron entregar. Se configura en *Empresas › (la empresa) › 📮* (solo super admin) y se trabaja en *Notificaciones
oficiales* (`#/notificaciones`), visible para quien tenga acceso a alguna empresa configurada.

**Requisitos fuera del ERP:**

- Dar de alta la empresa como **Gran Destinatario** en la DEHú (dehu.redsara.es, «Alta de Gran Destinatario» con la
  declaración responsable), con el mismo certificado. Sin el alta la DEHú responde 4101/4102 y el ERP lo dice así.
- Salida a Internet desde el servidor a `gd-dehuws.redsara.es` (DEHú; `se-gd-dehuws.redsara.es` para el entorno de
  pruebas) y `www.boe.es` (puerto 443).

**Cómo funciona por dentro** (`server/dehu.js`, `server/teu.js`, `server/oficial.js`, `server/routes/oficial.js`,
`public/js/oficial.js`):

- Certificado: se lee con `openssl pkcs12` (la contraseña va por variable de entorno, nunca en la línea de órdenes;
  reintenta con `-legacy`). Se guarda el certificado y la **clave privada cifrada** con la clave de `APP_SECRET`; la
  contraseña no se guarda. El NIF sale de `organizationIdentifier` (VATES-…) o `serialNumber` (IDCES-…). No se aceptan
  certificados caducados; avisa a los 30, 15 y 3 días de caducar.
- DEHú: servicio LEMA v2 (SOAP 1.1). Cada mensaje lleva WS-Security: `BinarySecurityToken` X.509, firma RSA-SHA512 con
  resúmenes SHA-512 y `exc-c14n` del `Body` y del `Timestamp` (5 minutos). El XML se escribe ya canónico, así lo firmado
  es lo enviado. Se envía con `Content-Length` y `Expect: 100-continue` (sin *chunked*); las respuestas pueden venir en
  multipart (SwA o MTOM).
- Cada *N* horas (1–24, por empresa) `Localiza` trae las pendientes (de 50 en 50, hasta 10 páginas). Las nuevas se
  guardan en `oficial_notices` (`ext_id` = `codigoOrigen:identificador`), con fecha límite = puesta a disposición + 10
  días naturales, y se avisa al responsable y a los elegidos (campana y correo si no están conectados). Las que dejan
  de salir pasan a «caducada» (pasado el plazo: se entiende rechazada) o «abierta fuera» (se abrió por otra vía).
- **Documento de las ya realizadas**: al pasar a «abierta fuera» (o con `POST /api/oficial/notices/:id/realizada`,
  botón «📥 Traer documento») se llama a `ConsultaRealizadas` en el servicio `/ws/v1/realizadas` (mismo servidor que
  `/ws/v2/lema`), que devuelve el documento de una notificación ya aceptada/rechazada o una comunicación ya leída sin
  comparecer ni cambiar nada en la DEHú (por eso vale también en «solo consultar»). Si es de Tráfico se guarda como
  multa en el vehículo.
- **Solo consultar** (`oficial_cfg.read_only`, sí por defecto, pensado para las pruebas): el ERP solo llama a
  `Localiza`, que no cambia nada en la DEHú; nunca llama a `PeticionAcceso` (ni a mano ni sola): `POST /open` da 409.
- **Tipos y quién ve qué**: cada notificación lleva `category` (`trafico`, `hacienda`, `social`, `otras`), puesto por
  el organismo (nombres claros: DGT/Jefatura de Tráfico, Agencia Tributaria/Hacienda, Seguridad Social/TGSS/SEPE…) y,
  si no, por el texto (primero Tráfico) y el texto del PDF. `oficial_cfg.access` = `{ idUsuario: [tipos] }`. El super
  admin y el responsable lo ven todo; los demás solo sus tipos, en la lista, el contador de `/api/me`, las descargas y
  las acciones (403 si no), y solo reciben los avisos de sus tipos (los fallos y la caducidad del certificado, solo
  el responsable). El responsable puede cambiar el tipo (`POST /notices/:id/category`, queda en la auditoría).
- **Abrir** (`PeticionAcceso`, evento 1) es **comparecer**: la notificación queda practicada y empiezan los plazos.
  Solo se hace cuando alguien pulsa «Abrir» (con confirmación) o, si la empresa lo activa, solo las de Tráfico. Se
  guardan el documento y el acuse (`ConsultaAcusePdf`) en el almacén de archivos, y queda en la auditoría.
- Si es de Tráfico y el documento es un PDF, se pasa por el lector de multas (`buzon.saveFine`, como el usuario
  responsable): crea la multa en *Vehículos › Documentos* del vehículo de la matrícula.
- BOE: cada 12 horas busca el NIF y los textos que se configuren (matrículas, nombre…) en
  `www.boe.es/notificaciones/notificaciones.php` desde la última consulta buena (el buscador solo llega a unos 3
  meses). Como el buscador es aproximado, se descarga el PDF de cada anuncio y se comprueba que el texto aparece
  (`pdftotext` si está instalado; si no, el lector de documentos). Los que no lo llevan quedan «descartados».
- En el servidor de réplica no se consulta nada.
- API en `/api/oficial`: solo super admin `GET /config`, `GET|PUT /config/:empresa`, `POST|DELETE /config/:empresa/cert`;
  con acceso a la empresa `POST /check/:empresa`, `GET /notices`, `POST /notices/:id/open`, `POST /notices/:id/multa`, `POST /notices/:id/realizada`,
  `POST /notices/:id/done`, `POST /notices/:id/category`, `GET /notices/:id/file`, `GET /notices/:id/acuse`.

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
| `COOKIE_SECURE=1` | **Obligatorio con HTTPS** (aunque falte, las cookies llevan `Secure` si la conexión llega por HTTPS) |
| `TRUST_PROXY=1` | Fiarse de la IP que pasa Nginx en la misma máquina. **Necesario** para el acceso desde fuera (países y dispositivos de confianza); el instalador lo pone |
| `DATA_DIR` | Carpeta de datos (`/var/lib/erp`) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Super admin inicial |
| `SEED_DEMO=0` | No crear la empresa de ejemplo |
| `OCR=0`, `OCR_URL` | No instalar el lector o usar otro |
| `SMTP_*` | Correo por defecto (también en *Ajustes*); cada empresa puede tener el suyo en *Empresas* |
| `GEOIP_URL` | Otra dirección para descargar la base de países (`{YYYY-MM}` se cambia por el mes) |
| `MAIL_MS_LOGIN_URL`, `MAIL_MS_GRAPH_URL`, `MAIL_GOOGLE_TOKEN_URL`, `MAIL_GOOGLE_API_URL` | Solo para las pruebas: otras direcciones para Microsoft y Google en la lectura del correo |
| `DEHU_URL`, `BOE_URL` | Solo para las pruebas: otra dirección para el servicio LEMA de la DEHú y para el BOE |

## 11. Pruebas

- En desarrollo (necesita MariaDB; usa y borra la base `erp_test`):

```bash
npm test
```

- Hay **162 pruebas** a fecha 02/01/2027. Cubren la API completa, los permisos, las copias, el traslado, el chat, la
  réplica, los lectores de documentos, la voz, RADIUS, el dominio (con un Active Directory simulado), los países y los
  dispositivos de confianza, las notificaciones oficiales (con una DEHú y un BOE simulados)…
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
6. Comprobar que el cortafuegos solo deja pasar 80 y 443 (y SSH). De salida, para «Actualizar» las listas maestras: cima.aemps.es (vademécum) y raw.githubusercontent.com (marcas, modelos y logos de vehículo); si se usa la lectura del correo, login.microsoftonline.com y graph.microsoft.com (Microsoft 365) o oauth2.googleapis.com y gmail.googleapis.com (Google Workspace); con el acceso desde fuera por países, download.db-ip.com; con el dominio, los controladores por LDAPS (636); con las notificaciones oficiales, gd-dehuws.redsara.es y www.boe.es. MariaDB (3306) y el lector (8765) solo escuchan en local.
7. Si se traen datos del servidor interno: *Ajustes → Llevar a otro servidor*.
8. Si se abre el ERP a Internet (reenvío de puertos): en *Ajustes → Acceso desde fuera*, poner la red de la VPN si no
   es privada, elegir los países y exigir dispositivo de confianza. Comprobar desde fuera (p. ej. con los datos del
   móvil) que «Tu conexión» muestra la IP pública: si muestra la del router, el router cambia el origen y todo
   parecería interno.
9. Con el dominio: `ldaps://` y el certificado de la entidad emisora; una cuenta de servicio sin privilegios.
10. Subir el logo de la organización y elegir su color en *Ajustes → Pantalla de acceso*; ahí también el aviso legal al
   iniciar sesión y el texto del aviso de la extensión (VPN).
11. Notificaciones oficiales: dar de alta cada empresa como Gran Destinatario en la DEHú, subir su certificado en
   *Empresas › (la empresa) › 📮* y pulsar «Guardar y consultar ahora».

## 13. Registro de cambios

Lo más reciente, arriba. Cada entrega añade una línea (fecha, commit y qué cambia).

| Fecha | Commit | Cambio |
|---|---|---|
| 02/01/2027 | (pendiente) | **Anular de verdad en Enlaces activos**: anular un código QR ya no crea otro; lo marca `disabled` (con `disabled_at`) en el valor del campo, se quita de `qr_tokens` (sin página pública, fuera de la lista) y guardar la ficha no lo reactiva. La ficha enseña «⛔ Anulado» y **Activar con un código nuevo** (el `regenerate` de siempre); la imagen y la pegatina dan 409 mientras está anulado. Nuevas rutas `POST /api/admin/access/links/qr/revoke-all` (`{ items }` o `{ all: true }`) y `DELETE /api/admin/access/links/codes`; botones **Anular todos** (QR, o solo los buscados) y en Códigos de acceso. 162 pruebas. |
| 02/01/2027 | 3c4610b | **Sin avisos al actualizar**: `npm ci` avisaba de `glob@10.5.0` (obsoleto, con fallos de seguridad) y de `lodash.isequal` (abandonado), dependencias internas de exceljs. `overrides` fuerza `glob` 15.0.21 (que trae `minimatch` 11, también corregido) y sustituye `lodash.isequal` por `fast-deep-equal` 3.1.3. `npm audit --omit=dev` ya solo marca `xlsx` (script de consola). 162 pruebas. |
| 02/01/2027 | fc195e2 | **Enlaces activos y revisión para producción**. *Seguridad › Enlaces activos* (super admin): contraseñas enviadas por enlace aún válidas (quitar una o todas), páginas públicas de los códigos QR (anular = cambiar el código; avisa de las que no piden código de 6 cifras), códigos de acceso activos y claves de API (revocar); rutas `GET /api/admin/access/links`, `DELETE /links/share/:code` (o `todos`), `POST /links/qr/:recordId/:field/revoke` (y `/links/qr/revoke-all`), `DELETE /links/codes`, `DELETE /links/key/:id`, con auditoría (`share_revoke`, `qr_revoke`). Arreglos de la revisión: `restaurar.sh` (y otros scripts de `deploy/`) usaban `… | grep -q` con `pipefail`, que con copias grandes daba «no encontrado» aunque lo estuviera (la carpeta `archivos/` se restauraba mal); la cookie de sesión y la del dispositivo llevan `Secure` siempre que la conexión es HTTPS (también sin `COOKIE_SECURE=1`); los avisos del propio Node («… Warning: …») se anotan como aviso y no cuentan como error del servidor. 162 pruebas. |
| 02/01/2027 | c446eef | **Vista de tarjetas en Pre-ingresos y Credenciales**: Pre-ingresos con nombre y apellidos, documento y edad, estado, fecha de la solicitud (y hace cuánto), teléfono, quién lo deriva, centro y casa asignados, fecha de ingreso, «ya estuvo antes» y nº de documentos (sin el problema ni la situación: se ven al abrirlo); Credenciales con el servicio, la categoría y la web (botón «↗ Abrir»), el usuario, el correo, el responsable y la caducidad (roja o ámbar). La contraseña nunca sale en la tarjeta (el listado ya la manda tapada). |
| 02/01/2027 | 5026286 | **Vista de tarjetas en Recados y Fichas**: Recados con el título, el estado, el cliente, la descripción, la dirección, el teléfono, quién lo lleva, la prioridad (con su color), la fecha límite (en rojo o ámbar si se pasa o está cerca, salvo los cerrados) y la cita; Fichas con la foto, nombre y apellidos, documento, edad, estado, casa y centro, fecha de ingreso (y hace cuánto), baja, teléfono, nº de ingresos y nacionalidad. Los listados llevan, de cada campo de imagen, cuántas hay y el id de la primera (`{ count, first }`) para la foto de la tarjeta; las imágenes siguen sin ir en el listado y la foto se pide con los permisos del registro. 161 pruebas. |
| 02/01/2027 | 8d4eaad | **Vista de tarjetas en Clientes, Vehículos, Líneas y Fibras** (`public/js/records.js`, `cardKind`; se reconocen por su clave o su nombre): Clientes con DNI/CIF, teléfonos, correo y dirección; Vehículos con la matrícula como placa, marca (y su logo) y modelo, estado, conductor, centro, combustible y km, y las fechas de ITV, seguro y tarjeta en rojo si han vencido o en ámbar si vencen en un mes; Líneas con el número, quién la tiene, extensión, operador, tarifa y terminal; Fibras con la ubicación, la velocidad, la IP fija, la wifi (nunca la contraseña), la cuota y la permanencia (avisa si se acaba). Es la vista al abrirlas; «☰ Lista» sigue disponible. Sin cambios en el servidor. |
| 01/01/2027 | fa512f8 | **Proveedores comunes a todas las empresas** (`apps.shared_all`, `server/shared.js`): una sola ficha por proveedor para todas las empresas, sin centro; se ve, se busca y se enlaza desde cualquier empresa con permiso en Proveedores (los permisos por centro o casa no se aplican a sus fichas). Sus documentos (Proveedores › Documentos), sus gastos y las cifras de la pantalla siguen siendo de cada empresa. El CIF no se repite en ninguna empresa y la numeración es única. Al actualizar (migración `migr_proveedores_comunes_v1`) se quitan los centros y se juntan solos los repetidos con el mismo CIF y un nombre parecido (datos que faltan, archivos, documentos, enlaces y avisos pasan a la más antigua; las repetidas van a la papelera); los de mismo nombre sin CIF, o mismo CIF y otro nombre, quedan en **👯 Posibles repetidos** (aviso en Proveedores para el super admin, `GET /api/admin/apps/:id/duplicates`, `POST /api/admin/apps/:id/merge`). Casilla «🤝 Común a todas las empresas» en Apps y campos. La lectura del correo y de facturas busca el proveedor en todas. 160 pruebas. |
| 01/01/2027 | 61f6973 | **Avisos de la campana y notificaciones oficiales, enlazados**: la campana decía que había notificaciones de la DEHú/BOE que en `#/notificaciones` ya no estaban por revisar, porque el aviso y la notificación iban por separado. Ahora el aviso guarda la notificación en `notifications.record_id` (`kind = 'oficial'`) y al marcarla como revisada o abrirla (comparecer) su aviso queda leído para todos sus avisados (`readNotifs`). Los avisos de antes se enlazan solos al arrancar por su texto y se dan por leídos si su notificación ya está revisada o si su empresa no tiene nada por revisar (`syncNotifs`). Lo mismo con los documentos del correo: al darlos de alta, guardarlos o descartarlos, su aviso 📄 queda leído. Arreglado también que esos avisos salieran como «borrados» (`gone` solo mira `records` en los demás tipos). 159 pruebas. |
| 01/01/2027 | 6c46669 | **Arreglo de rendimiento** (el servidor se quedaba parado o muy lento): la lectura de los PDF del correo («📄 Documentos de proveedores») y la de los anuncios del BOE usaban `pdftotext` con `spawnSync`, que **bloquea todo Node** mientras dura (hasta 30 s por archivo): nadie podía entrar ni cargar nada. Ahora `server/pdftext.js` (`pdfToText`) lo lanza en un proceso aparte, asíncrono, con prioridad baja (`nice -n 15`), como mucho dos a la vez, 30 s de tiempo máximo y 8 MB de salida. Además, los documentos del correo se leen primero con `pdftotext` y solo pasan por el lector de documentos (OCR, muy costoso en CPU) si el PDF no trae texto; las fotos solo se leen si el correo no trae ningún PDF, de 80 KB o más y como mucho dos. 159 pruebas. |
| 01/01/2027 | 8b7fb62 | **Pantalla de Gastos** (la app con lectura de facturas, `doc_reader.kind = 'invoice'`) con el mismo estilo que Proveedores: cifras de gastado este mes (y cuánto más o menos que el mes pasado), gastado este año, IVA soportado y proveedor principal del año, y la vista **▦ Tarjetas** (la de entrada): un gasto por tarjeta con el proveedor, nº de factura y fecha, importe, concepto, categoría, IVA y «📎 factura» o «⚠ sin factura». La ruta pasa a ser `GET /api/apps/:app/board` (Proveedores: `board`; Gastos: `expenseBoard` en `server/proveedores.js`, con los campos de `doc_reader.map`). 159 pruebas. |
| 01/01/2027 | bc92608 | **Pantalla de Proveedores** con el estilo del Inicio: cuatro tarjetas de cifras (proveedores de la empresa, documentos de este mes, facturado este año —documentos de tipo «Factura…» con importe— y documentos del correo por revisar, con enlace a `#/documentos-correo`) y la vista nueva **▦ Tarjetas** (la primera vez, la de entrada): cada proveedor con sus iniciales, CIF, categoría, contacto y cuántos documentos tiene, el último y lo facturado este año. Nueva ruta `GET /api/apps/proveedores/supplier-board?ids=…` (hoy `/board`) (`board` en `server/proveedores.js`; con los permisos del usuario en Proveedores y en su apartado de documentos; `docFields` en `maildocs.js` dice qué campo guarda cada dato). 159 pruebas. |
| 01/01/2027 | b41efe6 | **Lectura del correo: 📄 Documentos de proveedores** (acción `proveedor`, `server/maildocs.js`): cada adjunto (PDF, o foto con el lector de documentos) se lee, se reconoce su tipo (factura, factura rectificativa, albarán, presupuesto, pedido, contrato, recibo u otro; por el título, el nombre del archivo, el texto o el asunto), la empresa a la que va (su CIF o su nombre en el documento; si no, la del buzón) y el proveedor (su CIF con `factura.parseInvoice`, o el correo del remitente o su dominio) y se guarda en el apartado nuevo **Proveedores › Documentos** (`proveedores_documentos`: tipo, título, fecha, número, importe, archivo, origen) de esa empresa. Si el proveedor no está: «preguntar» (por defecto) lo deja en la tabla nueva `mail_docs` con un aviso `kind = 'maildoc'` y la pantalla **#/documentos-correo** (dar de alta con los datos leídos, guardar en otro proveedor de esa empresa o descartar; `/api/mail-docs`), o «darlo de alta solo». Todo como el usuario, con sus permisos. **Pantalla del TPV** con el estilo Verde (barra, visor, teclas, IVA, secciones y ticket como las tarjetas de cifras; solo CSS). 159 pruebas. |
| 01/01/2027 | d368a94 | Inicio: **ventas de hoy en el TPV**. Los inicios ya guardados sin ningún panel del TPV reciben una vez «Ventas de hoy por caja» (si el usuario ve el TPV); queda apuntado en `user_home.config.added` (`tpv_today`) para no volver a ponerlo si se quita. Si la empresa aún no tiene cajas, `POST /api/tpv/home` devuelve `none: true` a cero en vez de 403: el total sale a 0 € con el aviso «esta empresa aún no tiene cajas» y los paneles de cajas y tickets no salen. Si un programa se queda sin paneles (sin permiso, sin cajas…), su título del Inicio también se quita. 159 pruebas. |
| 01/01/2027 | 0b5dd0c | Estilo «Verde»: el resto del **Inicio** como las tarjetas de cifras: cabecera, índice, Avisos, Estado del sistema y notas con esquinas de 22 px, sin borde y con sombra suave; la cabecera de cada programa (Fichas, Pre-ingresos, TPV…) con el icono en un círculo, el título con serifa y «Abrir …» como botón redondeado. Solo CSS (`.dash-sec`, `.home-*`); el Clásico no cambia. 159 pruebas. |
| 01/01/2027 | 4e85ac8 | **Tus aplicaciones** con las tarjetas del estilo Verde (nombre arriba, icono en círculo, número grande y abiertos/pendientes debajo). **Tamaño de la letra por usuario** (menú de la cuenta › 🔠 Tamaño de la letra: más pequeña, pequeña, normal, grande, más grande): columna `users.font_size`, `PUT /api/me/font`, `font_size` en `/api/me`; cambia la base `rem` (`html[data-fs]`, el cuerpo pasa de 14px a .875rem), sin zoom. **Lectura del correo: 📎 Guardar el adjunto en una ficha** (p. ej. la factura en su proveedor): aplicación, cómo buscar la ficha (correo del remitente o su dominio, CIF/NIF del PDF o del correo sin contar el de las empresas propias, o siempre la misma), dónde va (apartado de documentos con su tipo, campo de archivos o un campo «Documentos» nuevo que se crea al guardar la regla) y solo PDF o también imágenes y Office; columna `mail_rules.target`, `GET /api/admin/mail/targets` y `/targets/:appId/records`. **Solicitudes de acceso desde fuera por correo** a los super admin (`access_mail_approve`, sí por defecto; hace falta la URL pública y el correo de envío): enlace firmado con HMAC (`crypto.sign`) por dispositivo y administrador, vale 3 días y mientras esté pendiente; `GET /acceso/decidir` solo enseña la solicitud y `POST /acceso/decidir` aprueba o rechaza (queda en la auditoría «desde el correo»). 159 pruebas. |
| 01/01/2027 | 964ecee | Estilo «Verde»: **tarjetas de cifras** del Inicio (`.kpi2`) como en las apps de suscripciones: esquinas de 22 px, sin la raya de color de arriba, etiqueta en gris sin mayúsculas, icono en un círculo a la derecha, cifra grande y la variación en color sin cápsula; las casillas del Estado del sistema (`.sys-tile`), igual (etiqueta e icono arriba, cifra debajo). Solo con `data-look="verde"`: el Clásico no cambia. 158 pruebas. |
| 01/01/2027 | 8fbcccc | **Estilo «Verde»** de la interfaz (como la primera referencia): menú verde oscuro, fondo crema, tarjetas blanco roto, títulos con serifa y botones verdes; también en modo oscuro y en la pantalla de acceso. Va por variables CSS bajo `:root[data-look="verde"]` (dentro del menú se redefinen para el fondo oscuro). Ajuste `ui_look` (Ajustes › General › Estilo de la interfaz): «verde» por defecto o «clasico» para volver al de antes, para todos y al momento. Arreglada la prueba de la ITV que fallaba de enero a mayo (usaba una fecha del año en curso). 158 pruebas. |
| 31/12/2026 | 2e68ee9 | DEHú: documento de las notificaciones **abiertas por otra vía** (web de la DEHú, sede…). Con el servicio `ConsultaRealizadas` (`/ws/v1/realizadas`), que no comparece ni cambia nada en la DEHú, el ERP trae el PDF solo cuando una deja de estar pendiente; si es de Tráfico la guarda como multa en el vehículo. Botón «📥 Traer documento» para reintentarlo (`POST /api/oficial/notices/:id/realizada`) y «Guardar como multa» también en estas. Lectura del contenido en línea anidado (`<contenido><contenido>…`). 158 pruebas. |
| 31/12/2026 | f397d1a | Notificaciones oficiales: el botón **📂 Abrir** no hacía nada. Tras la ventana de confirmación se leía `ev.currentTarget`, que el navegador ya ha vaciado (null), y fallaba antes de llamar al servidor. Ahora se guarda el botón antes de confirmar. Además, las acciones sin datos (Abrir, Guardar como multa) mandaban el cuerpo `null`, que el servidor rechazaba («"null" is not valid JSON»); ahora mandan `{}`. 158 pruebas. |
| 31/12/2026 | 945e20c | DEHú: la respuesta **1216** («el número de página solicitado excede el máximo de páginas») ya no es un error. La DEHú la da cuando la empresa no tiene nada pendiente (cero páginas) o cuando se acaban las páginas; ahora se toma como «no hay más» y la consulta termina bien (y las que estaban pendientes y ya no salen pasan a «abierta por otra vía»). La DEHú falsa de las pruebas contesta igual. 158 pruebas. |
| 30/12/2026 | 54bdfdb | **Inicio** y el resto de pantallas con el mismo diseño que Roles y permisos. Inicio: cabecera en tarjeta (iniciales, saludo, fecha, empresa y Personalizar) e índice a la izquierda con cada programa y panel (con su número) que lleva hasta él; al personalizar y en el móvil los paneles ocupan todo el ancho. Pantallas de cada aplicación (Vehículos, Fichas…): cabecera en tarjeta con el icono grande, los botones y sus apartados debajo, y la barra de búsqueda y filtros en otra tarjeta. TPV (sin caja) y Recoger por voz: cabecera en tarjeta. Sin cambios en la API. 158 pruebas. |
| 30/12/2026 | d174f70 | **Comunicaciones** con el mismo diseño que Roles y permisos: las conversaciones en la tarjeta de la izquierda (buscador, avatar, último mensaje y número sin leer en rojo) y a la derecha la cabecera de la conversación en tarjeta (avatar grande, nombre, miembros y botones Personas, Renombrar, Salir) y los mensajes con el cuadro de escribir en otra tarjeta. En el móvil sigue siendo lista o conversación con «←». Sin cambios en la API. 158 pruebas. |
| 30/12/2026 | b44715c | **Avisos** con el mismo diseño que Roles y permisos: a la izquierda los apartados Avisos, Vencimientos y Traspasos con su número (en rojo si hay avisos sin leer, vencimientos ya pasados o traspasos por aceptar); a la derecha la cabecera (icono, título, resumen y, en Avisos, Sin leer / Todos, Marcar todo como leído y Borrar los leídos) y el contenido en tarjetas. Las pestañas desaparecen; `#/avisos?tab=…` sigue abriendo cada apartado. Sin cambios en la API. 158 pruebas. |
| 30/12/2026 | 10cb1d6 | **Notificaciones oficiales** y **Listas maestras** con el mismo diseño que Roles y permisos. Notificaciones: a la izquierda buscar y filtrar por estado (Por revisar con su número), origen (DEHú, BOE), tipo y empresa; a la derecha cabecera con lo que se está viendo, tarjeta con la consulta de cada empresa (última consulta, errores, «Consultar») y las notificaciones. Listas maestras: pestañas por lista; en marcas y modelos y en aceites, las marcas (con logo) a la izquierda y a la derecha su cabecera (logo, renombrar, unificar, eliminar) y sus modelos o aceites en filas; «Toda la lista» con Actualizar, Importar CSV, Corregir mayúsculas y lo escrito en los registros que no está en la lista; municipios por provincia a la izquierda; medicamentos con buscador. Sin cambios en la API. 158 pruebas. |
| 30/12/2026 | 94c4380 | **Seguridad** con el mismo diseño que Roles y permisos: a la izquierda los apartados (Bloqueados, Intentos fallidos y, para el super admin, Solicitudes, Dispositivos de confianza, Códigos y Rechazados y retirados) con su número, en rojo si hay bloqueados o solicitudes pendientes; se abre de entrada el que pide atención. A la derecha, cabecera en tarjeta con sus botones (Confiar en este dispositivo, Nuevo código) y filas con icono, datos, etiquetas (bloqueado hasta, fallos, IP y país, cómo se dio la confianza, caducidad) y acciones; las reglas de bloqueo en tarjetas. `devicesPanel()` de `access.js` pasa a `security.js` (se exportan `newCode` y `flag`). Sin cambios en la API. 158 pruebas. |
| 30/12/2026 | b3a8867 | **Auditoría** con el mismo diseño que Roles y permisos: a la izquierda el buscador, los tipos de evento como lista con icono y número de eventos, el periodo (Hoy, 7 días, 30 días, Todo y fechas) y los filtros de usuario, empresa, aplicación y acción; a la derecha una cabecera en tarjeta con el tipo elegido, cuántos eventos hay y el periodo (y el usuario o el texto buscado), los eventos en una tarjeta por día y la paginación en una barra fija abajo. Sin cambios en la API. 158 pruebas. |
| 30/12/2026 | ebff408 | **Aplicaciones y campos** con el mismo diseño que Roles y permisos: lista con buscador donde cada app lleva su icono en su color, el número de campos y de subapartados (los subapartados, sangrados y más pequeños; se sigue ordenando arrastrando ⋮⋮) y los Datos maestros con sus campos adicionales; cabecera de la app en tarjeta con descripción, clave y etiquetas, y las pestañas y tarjetas con el estilo de Roles. Sin cambios en la API. 158 pruebas. |
| 30/12/2026 | dc0ed2c | **Ajustes** con el mismo diseño que Roles y permisos: lista de secciones con buscador, agrupada (Plataforma, Seguridad, Integraciones, Datos y servidor), con icono, explicación y punto de activado; cabecera de la sección en tarjeta con su grupo y «Activado/Desactivado»; las opciones son tarjetas con interruptor; la barra de guardar de cada tarjeta queda fija abajo y avisa de «Cambios sin guardar» (también al cambiar de sección). `api()` lanza el evento `erp-saved` tras cada envío correcto. Sin cambios en la API. 158 pruebas. |
| 30/12/2026 | fdb5082 | **Usuarios** con el mismo diseño que Roles y permisos: lista con buscador, filtro por empresa (o «Sin accesos») y papelera, con iniciales, número de accesos, roles e iconos (🛡️ super admin, 🔐 doble factor, 🏛️ dominio, 📬 correo); ficha por tarjetas: cabecera con nombre, último acceso y botones 📬 Correo, ⧉ Copiar y 🗑, interruptores (activo, super administrador, cambiar contraseña, modo accesible, doble factor obligatorio con «Quitar»), Datos de contacto, Inicio de sesión y Accesos (empresa › centro › casa › rol, una fila por acceso), con la barra «Guardar» fija. En el móvil la cabecera de la ficha pasa los botones a otra línea. Sin cambios en la API. 158 pruebas. |
| 30/12/2026 | 3361a2d | Administración: **Empresas**, **Centros**, **Casas** y **Grupos de trabajo** con el mismo diseño que Roles y permisos: lista con buscador y papelera a la izquierda (agrupada por empresa, con logo o iniciales) y ficha a la derecha por tarjetas (nombre e interruptores Activo/Donaciones, Datos, Datos adicionales) con la barra «Guardar» fija abajo y aviso de cambios sin guardar. La empresa reúne en una tarjeta logo, correo de envío, lectura del correo y notificaciones oficiales; los miembros del grupo se eligen con buscador y pastillas (antes Ctrl+clic). Sin cambios en la API. 158 pruebas. |
| 30/12/2026 | 2205f3e | Notificaciones oficiales: modo **solo consultar** por empresa (`oficial_cfg.read_only`, sí por defecto): el ERP nunca abre nada en la DEHú, ni a mano ni solo. **Tipos** de notificación (`oficial_notices.category`: Tráfico, Hacienda, Seguridad Social y trabajo, Otras) por el organismo y el texto, y **quién ve cada tipo** (`oficial_cfg.access`): el responsable y el super admin todo, los demás solo lo suyo (lista, contador, archivos, acciones y avisos); el responsable puede cambiar el tipo. Filtro por tipo en la bandeja y en la campana (`kind=oficial`). Corregido: «ora» marcaba como Tráfico textos con «ahora», «deudora»… 158 pruebas. |
| 30/12/2026 | 69dcd5c | Notificaciones oficiales: certificado digital por empresa (*Empresas › 📮*; clave privada cifrada, contraseña sin guardar, aviso antes de caducar), consulta automática de la DEHú por el servicio LEMA (SOAP firmado con WS-Security) y búsqueda del NIF y otros textos en el Tablón Edictal Único del BOE comprobando el anuncio en su PDF. Bandeja *Notificaciones oficiales* (`#/notificaciones`): plazo de 10 días para abrir, abrir con confirmación (comparecencia) guardando documento y acuse, multas de Tráfico al vehículo por el lector de multas, revisadas. Módulos `server/dehu.js`, `server/teu.js`, `server/oficial.js`, `server/routes/oficial.js`, `public/js/oficial.js`; tablas `oficial_cfg` y `oficial_notices`. 158 pruebas. |
| 30/12/2026 | 2b381ed | Seguridad (auditoría de intrusión): JSON sin sesión limitado a 256 KB (antes 80 MB: cualquiera podía saturar el servidor) y usuario/contraseña del inicio de sesión acotados (un usuario enorme rompía la conexión con MariaDB); el cambio de la propia contraseña cuenta los fallos, cierra las demás sesiones y no se permite con clave de API; archivos subidos servidos con CSP `sandbox`; límite al diseño guardado y al id de los paneles. Nueva prueba de seguridad: 157 pruebas. |
| 30/12/2026 | 575a88f | Inicio: casilla «Títulos por programa» al personalizar (`sections` en `user_home.config`, por defecto sí); sin títulos los paneles van seguidos en la rejilla. Paneles del TPV «Estado de las cajas» y «Últimos tickets» con el estilo de los demás: total grande (vendido hoy / suma del periodo), resumen de cajas (abiertas, sin cerrar, cerradas), filas con icono de estado, efectivo en cajón e importe a la derecha; devoluciones en rojo. Iconos store y wallet. 156 pruebas. |
| 30/12/2026 | 62a971a | Inicio, paneles de totales y del TPV: nuevo ajuste «Gráfico» del desglose (`chart`: `bars` por defecto, `donut` circular con leyenda y «Otros», `columns`), guardado en la configuración del panel (`user_home.config`, limpiado en `cleanWidget` y `tpv.cleanHome`). Iconos chart-pie y chart-column en `iconos.svg`. Manual: apartado «Personalizar el inicio». 156 pruebas. |
| 30/12/2026 | 1454c76 | Inicio, paneles de lista y de vencimientos con el mismo estilo que los de totales: cabecera con etiqueta e icono, total grande con las condiciones, filas con iniciales, título y datos debajo, y los campos de opciones como etiquetas de color (estado: abiertos en ámbar/azul, cerrados en verde/gris); en paneles estrechos las etiquetas pasan debajo. Vencimientos: incluye los ya vencidos, resumen («N vencidos», «N esta semana», «N más adelante»), fecha en bloque de color y botón «Hecho»; estado vacío con icono. 156 pruebas. |
| 30/12/2026 | a48b934 | Inicio, paneles de totales: el desglose quita las filas a cero («N sin datos»), enseña las primeras (5, 8 o 12 según el tamaño) con «Ver N más», el % del total junto a cada valor y barras más finas; sin datos en el periodo anterior dice «Sin datos en … para comparar» en vez de «▲ nuevo» y no dibuja la curva vacía; icono de línea de la aplicación; la tarjeta «Añadir panel» ya no se estira. 156 pruebas. |
| 30/12/2026 | bb57d9e | Inicio: personalización rediseñada. Barra fija («Añadir panel», «⋯» con restablecer e inicio de un programa, «Listo»); cada panel con marco, asa, icono y nombre, tamaño rápido (¼, ½, fila entera), configurar y «⋯» (mover, quitar); tarjeta «Añadir panel» al final. «Añadir panel» es una galería de tipos y de paneles listos por programa. Configurar: apartados (Datos, Qué registros cuentan, Desglose, Apariencia), muestras de color y vista previa en vivo. Iconos nuevos en `iconos.svg` (grip-vertical, shopping-cart, sticky-note, calendar-clock, list, layout-dashboard). Manual: «Personalizar el inicio» (u62–u64). 156 pruebas. |
| 30/12/2026 | 0d59054 | «Todas mis empresas»: la sede común se reconoce por el mismo código **o** el mismo nombre (sin mayúsculas ni tildes); antes solo por el nombre, y las sedes con el mismo código y distinto nombre en cada empresa salían separadas. La opción se ve como «Santander (2 empresas)». 156 pruebas. |
| 30/12/2026 | c0dd2f2 | «Todas mis empresas»: una sede con el mismo nombre en varias empresas sale una sola vez en el filtro de centro y muestra los registros de esa sede en todas (`center` admite varios ids separados por comas). Empresas: casilla **Acepta donaciones** (`companies.accepts_donations`); si no, en Recados no sale «Enviar certificado de donación». 156 pruebas. |
| 29/12/2026 | d125f86 | Listados con «🏢 Todas mis empresas»: el filtro de centro ya no se oculta; ofrece los centros que el usuario ve en cada empresa, agrupados por empresa (`GET /apps/:app/scope-centers`), y filtra por ellos (antes solo salían los de la empresa activa). Revisión de seguridad: `npm audit fix` (dependencias de desarrollo), aviso en *Acceso desde fuera* si se entra por http:// (activar HTTPS antes de abrir el puerto). 156 pruebas. |
| 29/12/2026 | 897e5ec | Dominio: *Usuarios › 🏛️ Importar del dominio* lista las personas del grupo y da de alta a las elegidas con sus accesos (empresa › centro › casa › rol), en vez de crearlas solas al entrar. «Guardar y probar» propone el DN correcto del grupo cuando el escrito no existe. Aviso en *Ajustes* al usar `ldap://` sin cifrar (el texto anterior decía, mal, que no se enviaban contraseñas). Errores más claros si el DN de la cuenta de servicio no existe. 156 pruebas. |
| 29/12/2026 | 8cc407a | Dominio y acceso desde fuera. **Dominio (Active Directory)**: entrar con la cuenta de Windows, solo las personas de un grupo (también por grupos anidados), con alta automática la primera vez (rol, empresa y centro por defecto); nuevo método de autenticación «Cuenta del dominio» y campo «Usuario del dominio» (`users.ad_username`). **Acceso desde fuera**: redes internas (VPN), países permitidos (base DB-IP) y dispositivos de confianza con código del administrador o solicitud y aprobación; pantalla de acceso para el dispositivo, apartados nuevos en *Ajustes* y en *Seguridad*. Módulos `server/ldap.js`, `server/geoip.js`, `server/access.js`, `server/routes/access.js` y `public/js/access.js`; tablas nuevas `trusted_devices` y `access_codes`; dependencia `ldapts` (y `ldapjs` solo para las pruebas). 156 pruebas. |
| 28/12/2026 | 768b7f1 | «Imprimir vista actual» ya no deja colgada la pantalla: en el móvil y la tableta (o con la ventana estrecha) imprimir desde un marco oculto fallaba, y ahora se abre una pestaña con «🖨 Imprimir» y «Cerrar» (`printWindow` en `public/js/print.js`; también al imprimir el calendario y, si el navegador deja abrir la pestaña, el resto de impresiones; si no la deja, se imprime como antes). La lista impresa se limita a 1.000 registros: si hay más, se avisa (antes cargaba hasta 10.000 sin decir nada y el navegador se bloqueaba preparando cientos de hojas). Una imagen que no termina de cargar ya no deja la impresión esperando. 154 pruebas. |
| 24/12/2026 | 3c65c7c | Lectura del correo: el ERP lee los buzones de Microsoft 365 o Google Workspace (solo lectura, con una aplicación de empresa: Mail.Read o cuenta de servicio con `gmail.readonly`) y aplica reglas por remitente, asunto, texto y PDF adjunto: 🚨 multa a Vehículos › Documentos (con su aviso), 🔧 ITV y 🛡 póliza a la ficha del vehículo y a sus Documentos, o 🔔 aviso en la campana (`kind = 'mail'`). Conexión por empresa en *Empresas › 📬 Lectura del correo*; buzones y reglas en *Usuarios › 📬 Correo*. Todo se hace como el usuario del buzón, por la propia API (`server/internal.js`, servidor interno en 127.0.0.1). Módulos `server/buzon.js`, `server/routes/buzon.js` y `public/js/buzon.js`; tablas nuevas `mail_connect`, `mail_boxes`, `mail_rules` y `mail_log`. 154 pruebas. |
| 23/12/2026 | 84dc714 | Los km enviados desde el QR no pueden ser menos de los que ya tenía el vehículo (los de la ficha o los de su última revisión; `kmFloor` en `server/qr.js`): se rechaza el envío (400) y tampoco se pueden aceptar (si mientras tanto se guardaron más km, hay que corregirlo o rechazarlo). 153 pruebas. |
| 23/12/2026 | bcc4cf3 | Código QR que admite datos: en el campo «Código QR», «📲 Datos que puede enviar quien lo escanea» (`options.inputs`, campos numéricos, de texto o fecha). Quien escanea (`/qr/:token`, sin sesión) ve además el plan de mantenimiento si el registro tiene un subapartado con km y «próxima» (`maintenancePlan` en `server/qr.js`) y envía los datos (`POST /api/public/qr/:token/report`; 10 envíos/hora por IP, 20 pendientes por registro, con el código de 6 cifras si está protegido). Quedan en la tabla nueva `qr_inputs` y llega un aviso de campana (`kind = 'qr'`) a quien puede editar el registro en su centro; lo acepta (pudiendo corregirlo: se aplica con `updateRecord` y queda en la auditoría) o lo rechaza (`GET /api/apps/:app/records/:id/qr-inputs`, `POST …/qr-inputs/:iid/accept|reject`), desde la campana o desde el recuadro de la ficha (`public/js/qrinputs.js`). Vehículos trae el campo «Código QR (pegatina)» con los km (migración única `migr_veh_qr_v1`, `ensureVehicleQr` en `server/vehiculo.js`) y el botón «🖨 Pegatina» (85 × 55 mm con la próxima revisión). 153 pruebas. |
| 23/12/2026 | 5e0a502 | Formulario de la revisión del vehículo como orden de trabajo de taller (`workOrder` en `public/js/records.js`, clases `.ws-wo`/`.ws-form` en `app.css`): cabecera con OT Nº, matrícula, marca y modelo, km del vehículo, revisión anterior y lo que tocaba (botón «Marcar todo como hecho»), secciones numeradas, km con aspecto de cuentakilómetros y aviso si son menos que en la anterior, lista de comprobación, tipo con su color y botones rápidos para la próxima revisión (+10/15/20/30 mil km, +6 meses, +1 o +2 años). Solo presentación: los campos y lo que se guarda no cambian. 152 pruebas. |
| 23/12/2026 | a3087e4 | Revisiones del vehículo con aspecto de taller: la vista Historial de un subapartado con kilómetros y campos «próxima» (`drawShop` en `public/js/records.js`) muestra un panel «Plan de mantenimiento» (semáforo al día / próxima / vencida, días y km que faltan, barra de avance, lo que toca revisar, km actuales, coste total y por 1.000 km) y cada revisión como orden de trabajo (Nº de OT, tipo, lista de trabajos con ✓, importe, cuentakilómetros). Solo cambia la presentación; los campos y datos no. 152 pruebas. |
| 23/12/2026 | 3a663b5 | Se deshace el cambio 8f74be1 (comprobación de «Depende de» en las listas maestras): vuelve a funcionar como antes. 152 pruebas. |
| 23/12/2026 | 2923879 | TPV: eliminar una caja **con todos sus tickets** solo lo puede hacer el super administrador (cajas de prueba o creadas por error); el resto solo puede eliminarla guardando sus tickets. 152 pruebas. |
| 23/12/2026 | 6db04d3 | Revisión: la limpieza única de avisos ya no quita traspasos ni asignaciones (van a quien aún no ve el registro) ni multas de un vehículo traspasado después; un ticket de una caja eliminada se puede devolver desde otra; no se puede borrar con todo una caja que devolvió tickets de otra (se podrían devolver dos veces). 152 pruebas. |
| 23/12/2026 | ba312f1 | Avisos: quien **no tiene acceso a la app** (p. ej. Vehículos) no recibe sus avisos aunque su rol o su usuario esté puesto en el aviso; al actualizar se quitan de la campana los que ya le habían llegado (`migr_notif_perm_v1`). Nota en el editor de avisos. 152 pruebas. |
| 23/12/2026 | 328072d | TPV: **eliminar una caja** preguntando si se **guardan sus tickets** (`tpv_terminals.deleted_at`) o se **borran con ella** (`DELETE /api/tpv/terminals/:id?tickets=keep\|delete`, `GET …/usage`). Avisos y vencimientos: los avisos (por evento y por fecha: ITV, seguro, documentos…) solo llegan a quien puede ver ese registro según sus roles (centro, «solo los suyos», casas; `canSeeRecord`). 152 pruebas. |
| 23/12/2026 | ba39e61 | TPV: en una empresa que **no vende donaciones**, los Artículos no muestran «Origen» ni «Valor de la donación» (formulario, lista, filtros, Excel). |
| 22/12/2026 | ccd63cc | TPV: el campo **«Precio de compra (sin IVA)»** llega también a las instalaciones que ya existían (migración `migr_tpv_v3`, detrás del precio de venta). **Logotipo de la empresa** en «Vendiendo como», encima del ticket y en un aviso grande al cambiar de empresa. |
| 22/12/2026 | 16b55f2 | TPV para **dos empresas en un puesto**: opción por empresa **«Vende donaciones»** (sin ella todo es comprado; ajuste `tpv_opciones_<empresa>`, `PUT /api/tpv/options`), **precio de compra** opcional en Artículos (`tpv_lines.cost`) con hoja **«Coste y margen»** en el Excel, **cajas emparejadas** de dos empresas (`tpv_terminals.pair_id`, `GET /api/tpv/pair-candidates`) con cambio de empresa «Vendiendo como» y **cierre del puesto** con un solo cajón (`joint`, `difference_to`). Arreglo: al volver a pintar el TPV ya no queda activo el teclado de la pantalla anterior. 152 pruebas. |
| 22/12/2026 | f46cc3c | TPV: el ticket puede llevar **datos del centro** de cada caja (dirección, código, cualquier campo de los centros como el teléfono), campos de la empresa y **campos de otras apps** (el registro de ese centro): `{centro_direccion}`, `{centro.<campo>}`, `{empresa.<campo>}`, `{app.<app>.<campo>}`; selector «Otro dato» en el diseñador, solo con las apps que se ven. 151 pruebas. |
| 22/12/2026 | 9772378 | TPV: **devolver va con vender** (permiso crear) y **configurar el TPV** queda aparte (editar); **ticket por correo** (`POST /api/tpv/tickets/:id/email`, botón ✉ Correo); el TPV se abre **a pantalla completa** (⛶ la quita y se recuerda en el dispositivo). 150 pruebas. |
| 22/12/2026 | d79395c | **Fechas**: el servidor rechaza fechas que no existen (31/02, mes 13: antes se guardaban como `2027-13-15` y la ficha parecía guardada sin la fecha) y horas mal escritas, con el nombre del campo en el error; direcciones web con espacios, también. Campos de **fecha y hora con la hora opcional** (sin hora se guarda `AAAA-MM-DD`; ya no se arrastra la hora anterior ni se pone 00:00); el formulario no envía si hay una fecha marcada en rojo y dice cuál. 150 pruebas. |
| 22/12/2026 | d6fa34f | TPV: en la registradora lo vendido es **donado** por defecto (salvo secciones «Comprado») y casilla **Valor donación** junto a la descripción (`donation_unit` en `POST /api/tpv/sales`, también en el diálogo de la línea). |
| 22/12/2026 | a9b272e | TPV: **donado / comprado** en cada línea (`tpv_lines.origin`, `donation_value`), con origen por sección y por artículo (campos «Origen» y «Valor de la donación», migración `migr_tpv_v2`); se puede cambiar en la línea. Excel: columnas nuevas en «Líneas» y hoja **«Donado y comprado»** con el valor de la donación y la diferencia con lo cobrado (regateo). Panel de inicio por origen. 150 pruebas. |
| 22/12/2026 | a3f0c91 | TPV: la asignación a la caja vale **también para el encargado/a** (permiso de editar): configura todas las cajas de su centro pero solo ve, vende y devuelve en las suyas (`mine` en `/api/tpv/config`). Solo el super administrador las usa todas. |
| 22/12/2026 | 6421dc5 | TPV: **cada caja solo la ven y la usan las personas asignadas** (antes, una caja sin nadie asignado la podía usar cualquier cajero/a); sin nadie, solo quien configura el TPV. Aviso «No tienes ninguna caja asignada». En el cuadro «Quién vende en cada caja», 🔑 marca a quien configura (ve todas). |
| 22/12/2026 | e4a697d | TPV: el **importe se teclea en euros** (12 → 12,00 €; 0 delante o la tecla «,» para céntimos); la tecla «00» pasa a ser «,». Una **caja abierta de otro día** obliga a cerrarla antes de vender (`needFresh`, 409 `stale_session`). Cajas con usuarios asignados: **solo ellos las ven** (`canSee`); cuadro **«👥 Quién vende en cada caja»** (`PUT /api/tpv/terminal-users`). **Roles y permisos** rediseñado (nuevo `public/js/roles.js`): niveles por aplicación, detalle agrupado, duplicar y cuadro roles × aplicaciones; `GET /api/admin/roles` devuelve los usuarios de cada rol. |
| 21/12/2026 | 7596ad9 | **TPV en el inicio**: panel «🛒 Ventas del TPV» (`POST /api/tpv/home`) con totales por caja, centro, usuario, forma de pago, IVA, sección, artículo, día u hora; estado de las cajas; últimos tickets; filtro por cajas y centro; paneles por defecto del TPV. Los paneles de totales/listas ya no ofrecen la app TPV (no tiene registros); los antiguos se ven como panel del TPV. Nuevo `server/periods.js`. |
| 21/12/2026 | 2c73eeb | **Avisos en el escritorio a elección del usuario**: menú de la cuenta › «🔔 Avisos en el escritorio» (activar con el permiso del navegador, elegir chat y/o campana, desactivar todos, probar; estado bloqueado con ayuda). Preferencia por usuario y navegador en `localStorage` (`live.js`). |
| 21/12/2026 | 7e9d59e | TPV: **diseño del ticket editable** (⚙ › ✏️ Diseñar el ticket): plantilla por bloques de la empresa (ajuste `tpv_ticket_<empresa>`, módulo `tpvticket.js`, `/js/tpv-ticket.js`) con **logotipo** (1 bit para la impresora, `GS v 0`), textos con datos, orden de las partes, vista previa igual a la impresora y prueba de impresión. Rutas `PUT /api/tpv/ticket-template` y `POST /api/tpv/ticket-template/test`. |
| 21/12/2026 | 5996de4 | TPV: el ticket (impreso y ESC/POS) lleva el **IVA de cada línea** y el desglose base/cuota por tipo. Excel por fechas con la hoja **«Por terminal e IVA»** (ventas, devoluciones, total, base y cuota por terminal y tipo, con subtotales) y «Por día y terminal». **Usuarios de cada terminal** (tabla `tpv_terminal_users`, `GET /api/tpv/users`): si un terminal tiene usuarios, solo ellos venden en él. Usuarios: botón **«⧉ Copiar»** (`copy_from` en `POST /api/admin/users` copia grupos de trabajo y terminales). Las tablas `tpv_*` entran ya en las copias, el traslado y la alta disponibilidad. |
| 21/12/2026 | 5161ed0 | TPV en **tablet y PC**: la registradora ya no aplasta las teclas de sección en tablet horizontal con el menú lateral; en la configuración de la impresora se indica qué forma vale para cada aparato (la de red, para tablet y PC; USB/serie, solo PC con Chrome o Edge). |
| 21/12/2026 | c58bf5a | TPV: **impresora de tickets y cajón portamonedas** por terminal (`tpv_terminals.printer`, módulo `escpos.js`): impresora de red (el servidor manda ESC/POS al puerto 9100), USB/serie desde Chrome (Web Serial) o la del navegador. Código de apertura del cajón configurable, cajón al cobrar en efectivo, botón «🗄 Cajón» (queda en la auditoría), prueba de impresión y cierre por la impresora de tickets. |
| 21/12/2026 | 1f2d1ae | TPV: el **IVA se elige al vender** con botones grandes (21 % marcado, 10 %…); vuelve al marcado tras cada línea y las líneas con otro IVA se ven en naranja. Los tipos de IVA se dan de alta en ⚙ (ajuste `tpv_iva_<empresa>`, `PUT /api/tpv/vat`); las secciones ya no llevan IVA. |
| 21/12/2026 | 484c780 | TPV como **caja registradora**: teclado numérico grande (importe en céntimos, × para la cantidad), teclas de **sección** con su IVA (ajuste `tpv_secciones_<empresa>`, editable en ⚙) y descripción opcional; botones directos **Efectivo** (con teclado para lo entregado y el cambio) y **Tarjeta**; los artículos pasan a una pestaña opcional. El ticket ya no es factura simplificada. Las cuentas contables y los tres CSV se sustituyen por **un Excel por fechas** (resumen por día, tickets y líneas). |
| 21/12/2026 | 2172e87 | **TPV** (punto de venta): apps «Artículos» y «TPV», roles «TPV · Cajero/a» y «TPV · Encargado/a», tablas `tpv_*` (migración `migr_tpv_v1`), pantalla táctil con catálogo, lector de códigos de barras, artículo libre, líneas editables, cobro en efectivo/tarjeta/Bizum/mixto con cambio, ticket de 80 mm, **devoluciones por líneas** (rectificativas), apertura y cierre de caja con informe Z, huella encadenada preparada para VeriFactu (sin envío) y **exportación diaria para el asiento contable** (asiento, resumen SII y detalle). Nuevo diagrama `bd-4-tpv`. 149 pruebas. |
| 19/12/2026 | cabce59 | Fechas siempre en **dd/mm/aaaa** con calendario propio en español, sea cual sea el idioma del navegador; se puede escribir «hoy», «ayer», «15/3», «+7»…, ↑ ↓ cambian el día y Alt+↓ abre el calendario (`dates.js`, `fecha.js`). **Borradores** de altas en el navegador (`drafts.js`): se ofrecen al volver a pulsar «Nuevo» y se borran al guardar o al cerrar sesión. **Atajos de teclado** (`shortcuts.js`): N, F, Ctrl+S y ? (ayuda, también en el menú de la cuenta). 148 pruebas. |
| 19/12/2026 | e10ba4a | Ficha: botón **⤢ Pantalla completa** en la cabecera (se recuerda por aplicación en `localStorage` `recFull:<app>`; de entrada en las aplicaciones con expediente, como Fichas); las pestañas que no caben pasan a **Más (n)** (`overflowTabs()` en `core.js`, recoloca al cambiar el ancho y deja siempre a la vista la activa). Línea de estancias del expediente: eje por meses si todo cabe en año y medio (si no, por años), marca de «hoy», estancias anteriores en color y leyenda. Manual de usuario: textos y capturas. |
| 19/12/2026 | 7f66caa | Iconos de línea (Lucide 0.460, licencia ISC) en lugar de emojis en el menú, las aplicaciones, las barras de las listas, los menús, las pestañas, los botones de la ficha y los paneles: se ven igual en Windows, Android e iPhone y toman el color del texto o de la aplicación. Nuevo `public/js/icons.js` (tabla emoji → icono, se aplica al pintar), `public/icons/iconos.svg` (113 iconos, 22 KB, se guarda para trabajar sin conexión) y `scripts/iconos.js` para generarlo. Manual de usuario: capturas nuevas. |
| 19/12/2026 | 43a4f19 | Usabilidad: en el menú lateral ya no sale el «0» de las aplicaciones vacías; en la ficha, «Pasar a otra empresa» y «Enviar a la papelera» pasan al botón **⋯** (lejos de Imprimir y PDF; papelera en rojo y con confirmación); en el móvil, los filtros, la vista y las columnas de la lista se recogen tras **⚲ Filtros** (con el número de filtros puestos), «Nuevo» es un botón redondo flotante abajo a la derecha, y en el inicio el estado del sistema se ve en una línea y, si todo va bien, al final. `dropdown()` admite elementos `danger`. Manual de usuario: textos y capturas del móvil y de la ficha. |
| 17/12/2026 | f2c800e | Documentación de la base de datos: cómo se guarda cada tipo de campo en `records.data` y sus opciones (5.4); dónde y cómo se guardan los archivos escaneados, con el nombre por huella SHA-256 en `ab/cd/<huella>` (5.5); juego de caracteres, fechas en UTC y cifrado (5.6); Anexo A con el diccionario de las 41 tablas, generado con `docs/diccionario-bd.sh`. |
| 17/12/2026 | ea84c75 | Documentación técnica: el apartado 8 se ordena en las tres formas de instalar (8.1 paquete con Internet, 8.2 ISO, 8.3 sin Internet) con una tabla comparativa, y 8.4 con lo común (HTTPS y rutas). |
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

## Anexo A. Diccionario de la base de datos

Todas las tablas con sus columnas, sacado de una base de datos real. Se vuelve a generar con:

```bash
bash docs/diccionario-bd.sh
```

<!-- diccionario:inicio -->

Generado con `bash docs/diccionario-bd.sh` el 01/01/2027 sobre MariaDB 10.11.14.
Columnas: **PRI** clave primaria · **UNI** única · **MUL** con índice · *virtual* = calculada (no ocupa, se lee de `data`).

#### Tabla `access_codes`

Acceso desde fuera: códigos del administrador para hacer de confianza un dispositivo (solo su SHA-256, `code_hash`), con usos (`max_uses`, `uses`), caducidad y, si se indica, para qué usuario.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `code_hash` | char(64) | no | UNI |  |
| `user_id` | int(11) | sí |  |  |
| `note` | varchar(200) | sí |  |  |
| `max_uses` | int(11) | no |  | 1 |
| `uses` | int(11) | no |  | 0 |
| `expires_at` | datetime | no |  |  |
| `last_used_at` | datetime | sí |  |  |
| `revoked_at` | datetime | sí |  |  |
| `created_by` | int(11) | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |

#### Tabla `api_keys`

Claves de la API (solo se guarda su huella).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `key_id` | char(8) | no | UNI |  |
| `name` | varchar(100) | no |  |  |
| `user_id` | int(11) | no |  |  |
| `hash` | char(64) | no |  |  |
| `allow_ips` | varchar(1000) | sí |  |  |
| `expires_at` | datetime | sí |  |  |
| `created_by` | int(11) | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `last_used_at` | datetime | sí |  |  |
| `last_ip` | varchar(64) | sí |  |  |
| `uses` | bigint(20) | no |  | 0 |
| `revoked_at` | datetime | sí |  |  |

#### Tabla `apps`

Aplicaciones (Vehículos, Fichas, Recados…): nombre, icono, diseño del formulario (`form_layout`), subapartado (`parent_app_id`), común a todas las empresas (`shared_all`)…

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `key` | varchar(50) | no | UNI |  |
| `name` | varchar(100) | no |  |  |
| `icon` | varchar(20) | sí |  |  |
| `color` | varchar(20) | sí |  |  |
| `description` | varchar(500) | sí |  |  |
| `sort` | int(11) | no |  | 0 |
| `active` | tinyint(1) | no |  | 1 |
| `title_field` | varchar(50) | sí |  |  |
| `form_layout` | longtext | sí |  |  |
| `user_edited` | tinyint(1) | no |  | 0 |
| `layout_edited` | tinyint(1) | no |  | 0 |
| `calendar` | tinyint(1) | no |  | 0 |
| `number_start` | int(11) | no |  | 1000 |
| `state_filter` | tinyint(1) | no |  | 1 |
| `timeline` | tinyint(1) | no |  | 0 |
| `parent_app_id` | int(11) | sí |  |  |
| `transfers` | tinyint(1) | no |  | 0 |
| `center_kind` | varchar(10) | no |  | '' |
| `status_field` | varchar(50) | sí |  |  |
| `closed_values` | text | sí |  |  |
| `owner_field` | varchar(50) | sí |  |  |
| `open_label` | varchar(40) | sí |  |  |
| `own_perms` | tinyint(1) | no |  | 0 |
| `audit_reads` | tinyint(1) | no |  | 0 |
| `single_open` | tinyint(1) | no |  | 0 |
| `episodes` | text | sí |  |  |
| `home_widgets` | longtext | sí |  |  |
| `no_company_move` | tinyint(1) | no |  | 0 |
| `closed_label` | varchar(40) | sí |  |  |
| `voice_fields` | text | sí |  |  |
| `calendar_fields` | text | sí |  |  |
| `client_sync` | text | sí |  |  |
| `doc_reader` | text | sí |  |  |
| `shared_all` | tinyint(1) | no |  | 0 |

#### Tabla `app_files`

Archivos de una aplicación (fondos de plantillas…). El contenido va al almacén (`blob_hash`).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `app_id` | int(11) | no | MUL |  |
| `name` | varchar(200) | no |  |  |
| `mime` | varchar(100) | no |  |  |
| `size` | int(11) | no |  |  |
| `data` | longblob | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `deleted_at` | datetime | sí |  |  |
| `blob_hash` | char(64) | sí | MUL |  |

#### Tabla `app_reports`

Informes guardados de cada aplicación.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `app_id` | int(11) | no | MUL |  |
| `name` | varchar(150) | no |  |  |
| `config` | longtext | no |  |  |
| `sort` | int(11) | no |  | 0 |
| `created_at` | datetime | no |  | current_timestamp() |
| `deleted_at` | datetime | sí |  |  |

#### Tabla `app_templates`

Plantillas PDF de cada aplicación (diseñador).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `app_id` | int(11) | no | MUL |  |
| `name` | varchar(150) | no |  |  |
| `config` | longtext | no |  |  |
| `is_default` | tinyint(1) | no |  | 0 |
| `created_by` | int(11) | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `updated_at` | datetime | sí |  |  |
| `deleted_at` | datetime | sí |  |  |
| `user_edited` | tinyint(1) | no |  | 0 |

#### Tabla `audit_log`

Registro de actividad (quién, cuándo, qué cambió; `changes` en JSON).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | bigint(20) | no | PRI | autonumérico |
| `ts` | datetime | no | MUL | current_timestamp() |
| `user_id` | int(11) | sí | MUL |  |
| `user_name` | varchar(200) | sí |  |  |
| `company_id` | int(11) | sí |  |  |
| `app_id` | int(11) | sí | MUL |  |
| `entity` | varchar(30) | no | MUL |  |
| `entity_id` | int(11) | sí |  |  |
| `action` | varchar(30) | no |  |  |
| `summary` | varchar(1000) | sí |  |  |
| `changes` | longtext | sí |  |  |
| `ip` | varchar(64) | sí |  |  |

#### Tabla `blobs`

Un archivo por contenido: huella SHA-256, tamaño y en qué almacén está.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `hash` | char(64) | no | PRI |  |
| `size` | bigint(20) | no |  |  |
| `store_id` | int(11) | no | MUL |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `orphan_since` | datetime | sí | MUL |  |

#### Tabla `blob_copies`

Copias de cada archivo en otros almacenes (alta disponibilidad).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `hash` | char(64) | no | PRI |  |
| `store_id` | int(11) | no | PRI |  |
| `copied_at` | datetime | no |  | current_timestamp() |

#### Tabla `catalog`

Listas maestras (marcas, modelos, aceites, vademécum…), con valor padre y logo.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `list_key` | varchar(40) | no | MUL |  |
| `value` | varchar(150) | no |  |  |
| `parent` | varchar(150) | no |  | '' |
| `active` | tinyint(1) | no |  | 1 |
| `logo` | mediumtext | sí |  |  |

#### Tabla `centers`

Centros de cada empresa: de trabajo, de coste o ambos (`kind`).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `company_id` | int(11) | no | MUL |  |
| `code` | varchar(50) | sí |  |  |
| `name` | varchar(200) | no |  |  |
| `kind` | varchar(20) | no |  | 'trabajo' |
| `address` | varchar(300) | sí |  |  |
| `notes` | text | sí |  |  |
| `active` | tinyint(1) | no |  | 1 |
| `created_at` | datetime | no |  | current_timestamp() |
| `deleted_at` | datetime | sí |  |  |
| `extra` | longtext | sí |  |  |
| `region` | varchar(80) | sí |  |  |

#### Tabla `chat_conversations`

Conversaciones del chat interno.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `kind` | varchar(10) | no |  | 'direct' |
| `title` | varchar(200) | sí |  |  |
| `direct_key` | varchar(40) | sí | UNI |  |
| `created_by` | int(11) | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `last_message_at` | datetime | sí |  |  |

#### Tabla `chat_files`

Adjuntos del chat (contenido en el almacén, `blob_hash`).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `message_id` | bigint(20) | no | MUL |  |
| `conversation_id` | int(11) | no |  |  |
| `name` | varchar(255) | no |  |  |
| `mime` | varchar(120) | no |  |  |
| `size` | int(11) | no |  |  |
| `blob_hash` | char(64) | no | MUL |  |
| `created_at` | datetime | no |  | current_timestamp() |

#### Tabla `chat_members`

Quién está en cada conversación y hasta dónde ha leído.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `conversation_id` | int(11) | no | PRI |  |
| `user_id` | int(11) | no | PRI |  |
| `last_read_id` | bigint(20) | no |  | 0 |
| `joined_at` | datetime | no |  | current_timestamp() |
| `left_at` | datetime | sí |  |  |
| `emailed_id` | bigint(20) | no |  | 0 |

#### Tabla `chat_messages`

Mensajes del chat.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | bigint(20) | no | PRI | autonumérico |
| `conversation_id` | int(11) | no | MUL |  |
| `user_id` | int(11) | sí |  |  |
| `body` | text | no |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `deleted_at` | datetime | sí |  |  |

#### Tabla `client_ops`

Altas hechas sin conexión ya aplicadas (para no duplicarlas si se reenvían).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `op_key` | varchar(64) | no | PRI |  |
| `user_id` | int(11) | no |  |  |
| `record_id` | int(11) | no |  |  |
| `created_at` | datetime | no | MUL | current_timestamp() |

#### Tabla `companies`

Empresas (organizaciones). Logo en data URI, correo propio (SMTP) en JSON.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `name` | varchar(200) | no |  |  |
| `cif` | varchar(30) | sí |  |  |
| `address` | varchar(300) | sí |  |  |
| `email` | varchar(200) | sí |  |  |
| `phone` | varchar(50) | sí |  |  |
| `notes` | text | sí |  |  |
| `active` | tinyint(1) | no |  | 1 |
| `created_at` | datetime | no |  | current_timestamp() |
| `deleted_at` | datetime | sí |  |  |
| `logo` | mediumtext | sí |  |  |
| `extra` | longtext | sí |  |  |
| `smtp` | text | sí |  |  |
| `accepts_donations` | tinyint(1) | no |  | 1 |

#### Tabla `due_done`

Vencimientos marcados como hechos.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `rule_id` | int(11) | no | PRI |  |
| `record_id` | int(11) | no | PRI |  |
| `due` | varchar(10) | no | PRI |  |
| `done_by` | int(11) | sí |  |  |
| `done_at` | datetime | no |  | current_timestamp() |
| `note` | varchar(300) | sí |  |  |

#### Tabla `entity_fields`

Campos extra de empresas, centros y casas.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `entity` | varchar(20) | no | MUL |  |
| `key` | varchar(50) | no |  |  |
| `label` | varchar(150) | no |  |  |
| `type` | varchar(20) | no |  | 'text' |
| `options` | text | sí |  |  |
| `required` | tinyint(1) | no |  | 0 |
| `unique_value` | tinyint(1) | no |  | 0 |
| `show_in_list` | tinyint(1) | no |  | 1 |
| `width` | varchar(10) | no |  | 'md' |
| `max_length` | int(11) | sí |  |  |
| `height` | tinyint(4) | no |  | 1 |
| `help` | varchar(500) | sí |  |  |
| `sort` | int(11) | no |  | 0 |
| `active` | tinyint(1) | no |  | 1 |

#### Tabla `fields`

Campos de cada aplicación: clave, etiqueta, tipo y opciones (JSON).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `app_id` | int(11) | no | MUL |  |
| `key` | varchar(50) | no |  |  |
| `label` | varchar(150) | no |  |  |
| `type` | varchar(20) | no |  | 'text' |
| `options` | text | sí |  |  |
| `required` | tinyint(1) | no |  | 0 |
| `unique_value` | tinyint(1) | no |  | 0 |
| `show_in_list` | tinyint(1) | no |  | 1 |
| `width` | varchar(10) | no |  | 'md' |
| `max_length` | int(11) | sí |  |  |
| `height` | tinyint(4) | no |  | 1 |
| `help` | varchar(500) | sí |  |  |
| `sort` | int(11) | no |  | 0 |
| `active` | tinyint(1) | no |  | 1 |
| `user_edited` | tinyint(1) | no |  | 0 |

#### Tabla `houses`

Casas (pisos, viviendas) de un centro. `extra`: campos propios en JSON.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `center_id` | int(11) | no | MUL |  |
| `code` | varchar(50) | sí |  |  |
| `name` | varchar(150) | no |  |  |
| `region` | varchar(80) | sí |  |  |
| `address` | varchar(300) | sí |  |  |
| `notes` | text | sí |  |  |
| `active` | tinyint(1) | no |  | 1 |
| `extra` | longtext | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `deleted_at` | datetime | sí |  |  |

#### Tabla `mail_boxes`

Lectura del correo: buzones que se leen y de qué usuario son (todo se hace como él). `since_at`: hasta dónde se ha mirado; `last_error`: el último error, en español.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `company_id` | int(11) | no | MUL |  |
| `user_id` | int(11) | no | MUL |  |
| `address` | varchar(200) | no |  |  |
| `active` | tinyint(1) | no |  | 1 |
| `since_at` | datetime | sí |  |  |
| `last_check_at` | datetime | sí |  |  |
| `last_ok_at` | datetime | sí |  |  |
| `last_error` | varchar(500) | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |

#### Tabla `mail_connect`

Lectura del correo: conexión de cada empresa con Microsoft 365 (`m365`: tenant, id. de la aplicación y secreto) o Google Workspace (`google`: JSON de la cuenta de servicio). `secret` va cifrado. `interval_min`: cada cuánto se revisan sus buzones.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `company_id` | int(11) | no | PRI |  |
| `provider` | varchar(10) | no |  |  |
| `tenant_id` | varchar(100) | sí |  |  |
| `client_id` | varchar(300) | sí |  |  |
| `secret` | text | sí |  |  |
| `interval_min` | int(11) | no |  | 5 |
| `active` | tinyint(1) | no |  | 1 |
| `updated_by` | int(11) | sí |  |  |
| `updated_at` | datetime | no |  | current_timestamp() |

#### Tabla `mail_docs`

Lectura del correo: documentos de proveedores (facturas, albaranes…) que esperan porque el proveedor no está en Proveedores: empresa a la que van, tipo, datos leídos (`info`, JSON) y el archivo en el almacén (`file_hash`). `status`: pending, done (guardado en `record_id`) o discarded.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `box_id` | int(11) | no |  |  |
| `user_id` | int(11) | no | MUL |  |
| `company_id` | int(11) | no | MUL |  |
| `rule_id` | int(11) | sí |  |  |
| `message_id` | varchar(250) | sí |  |  |
| `from_addr` | varchar(300) | sí |  |  |
| `subject` | varchar(300) | sí |  |  |
| `received_at` | datetime | sí |  |  |
| `file_hash` | char(64) | no |  |  |
| `file_name` | varchar(200) | no |  |  |
| `mime` | varchar(100) | no |  |  |
| `doc_type` | varchar(40) | no |  |  |
| `info` | text | sí |  |  |
| `status` | varchar(12) | no |  | 'pending' |
| `record_id` | int(11) | sí |  |  |
| `done_by` | int(11) | sí |  |  |
| `done_at` | datetime | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |

#### Tabla `mail_log`

Lectura del correo: cada correo mirado (único por buzón e id. del mensaje, para no repetirlo), con la regla aplicada, el resultado y el registro creado.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `box_id` | int(11) | no | MUL |  |
| `message_id` | varchar(250) | no |  |  |
| `rule_id` | int(11) | sí |  |  |
| `received_at` | datetime | sí |  |  |
| `from_addr` | varchar(300) | sí |  |  |
| `subject` | varchar(300) | sí |  |  |
| `status` | varchar(10) | no |  |  |
| `result` | varchar(1000) | sí |  |  |
| `app_key` | varchar(64) | sí |  |  |
| `record_id` | int(11) | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |

#### Tabla `mail_rules`

Lectura del correo: reglas de cada buzón (condiciones `match_*` separadas por comas, `need_pdf`, `action`: multa, itv, poliza o aviso; `notify_users`: a quién más avisar, en JSON).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `box_id` | int(11) | no | MUL |  |
| `name` | varchar(120) | no |  |  |
| `sort` | int(11) | no |  | 0 |
| `active` | tinyint(1) | no |  | 1 |
| `match_from` | varchar(500) | sí |  |  |
| `match_subject` | varchar(500) | sí |  |  |
| `match_text` | varchar(500) | sí |  |  |
| `need_pdf` | tinyint(1) | no |  | 0 |
| `action` | varchar(20) | no |  |  |
| `notify_users` | text | sí |  |  |
| `hits` | int(11) | no |  | 0 |
| `last_hit_at` | datetime | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `target` | text | sí |  |  |

#### Tabla `notifications`

Avisos de cada usuario (campana).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | bigint(20) | no | PRI | autonumérico |
| `user_id` | int(11) | no | MUL |  |
| `company_id` | int(11) | sí |  |  |
| `app_id` | int(11) | sí |  |  |
| `record_id` | int(11) | sí |  |  |
| `kind` | varchar(20) | no |  | 'rule' |
| `title` | varchar(300) | no |  |  |
| `body` | varchar(1000) | sí |  |  |
| `link_app` | varchar(60) | sí |  |  |
| `link_record` | int(11) | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `read_at` | datetime | sí |  |  |
| `rule_id` | int(11) | sí |  |  |
| `due` | varchar(10) | sí |  |  |

#### Tabla `notify_rules`

Reglas de aviso (por evento o por fecha).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `app_id` | int(11) | no | MUL |  |
| `name` | varchar(150) | no |  |  |
| `event` | varchar(10) | no |  | 'create' |
| `cond_field` | varchar(50) | sí |  |  |
| `cond_value` | varchar(200) | sí |  |  |
| `to_center` | tinyint(1) | no |  | 1 |
| `roles` | text | sí |  |  |
| `users` | text | sí |  |  |
| `email` | tinyint(1) | no |  | 0 |
| `active` | tinyint(1) | no |  | 1 |
| `created_at` | datetime | no |  | current_timestamp() |
| `date_field` | varchar(50) | sí |  |  |
| `days_before` | int(11) | no |  | 30 |
| `latest_only` | tinyint(1) | no |  | 0 |

#### Tabla `notify_sent`

Avisos por fecha ya enviados (para no repetirlos).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `rule_id` | int(11) | no | PRI |  |
| `record_id` | int(11) | no | PRI |  |
| `due` | varchar(10) | no | PRI |  |
| `stage` | varchar(5) | no | PRI |  |
| `created_at` | datetime | no |  | current_timestamp() |

#### Tabla `oficial_cfg`

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `company_id` | int(11) | no | PRI |  |
| `cert_pem` | text | sí |  |  |
| `key_enc` | text | sí |  |  |
| `cert_nif` | varchar(20) | sí |  |  |
| `cert_subject` | varchar(500) | sí |  |  |
| `cert_issuer` | varchar(500) | sí |  |  |
| `cert_until` | datetime | sí |  |  |
| `cert_warned` | int(11) | sí |  |  |
| `dehu` | tinyint(1) | no |  | 0 |
| `dehu_env` | varchar(4) | no |  | 'pro' |
| `interval_h` | int(11) | no |  | 4 |
| `auto_open` | tinyint(1) | no |  | 0 |
| `boe` | tinyint(1) | no |  | 0 |
| `terms` | text | sí |  |  |
| `user_id` | int(11) | sí |  |  |
| `notify_ids` | text | sí |  |  |
| `last_dehu_at` | datetime | sí |  |  |
| `last_dehu_error` | varchar(500) | sí |  |  |
| `last_boe_at` | datetime | sí |  |  |
| `last_boe_ok` | datetime | sí |  |  |
| `last_boe_error` | varchar(500) | sí |  |  |
| `updated_by` | int(11) | sí |  |  |
| `updated_at` | datetime | no |  | current_timestamp() |
| `read_only` | tinyint(1) | no |  | 1 |
| `access` | text | sí |  |  |

#### Tabla `oficial_notices`

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `company_id` | int(11) | no | MUL |  |
| `source` | varchar(5) | no |  |  |
| `ext_id` | varchar(120) | no |  |  |
| `origin` | varchar(20) | sí |  |  |
| `kind` | varchar(15) | no |  |  |
| `concepto` | varchar(500) | sí |  |  |
| `descripcion` | varchar(1000) | sí |  |  |
| `organismo` | varchar(300) | sí |  |  |
| `organismo_raiz` | varchar(300) | sí |  |  |
| `titular` | varchar(300) | sí |  |  |
| `published_at` | datetime | sí |  |  |
| `expires_at` | datetime | sí |  |  |
| `traffic` | tinyint(1) | no |  | 0 |
| `state` | varchar(12) | no | MUL | 'pendiente' |
| `opened_at` | datetime | sí |  |  |
| `opened_by` | int(11) | sí |  |  |
| `file_hash` | char(64) | sí |  |  |
| `file_name` | varchar(200) | sí |  |  |
| `file_mime` | varchar(100) | sí |  |  |
| `acuse_hash` | char(64) | sí |  |  |
| `acuse_csv` | varchar(200) | sí |  |  |
| `links` | text | sí |  |  |
| `result` | varchar(1000) | sí |  |  |
| `link_app` | varchar(64) | sí |  |  |
| `link_record` | int(11) | sí |  |  |
| `done_by` | int(11) | sí |  |  |
| `done_at` | datetime | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `category` | varchar(12) | no |  | '' |

#### Tabla `qr_inputs`

Datos enviados al escanear un código QR (p. ej. los km del vehículo), en JSON. `status`: pending, accepted (con lo aplicado en `applied`) o rejected.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `record_id` | int(11) | no | MUL |  |
| `app_id` | int(11) | no |  |  |
| `company_id` | int(11) | sí |  |  |
| `field_key` | varchar(64) | no |  |  |
| `data` | text | no |  |  |
| `note` | varchar(500) | sí |  |  |
| `sender` | varchar(120) | sí |  |  |
| `ip` | varchar(64) | sí | MUL |  |
| `status` | varchar(10) | no |  | 'pending' |
| `applied` | text | sí |  |  |
| `response` | varchar(500) | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `resolved_by` | int(11) | sí |  |  |
| `resolved_at` | datetime | sí |  |  |

#### Tabla `qr_tokens`

Códigos QR de los registros.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `token` | varchar(64) | no | PRI |  |
| `record_id` | int(11) | no | MUL |  |
| `field_key` | varchar(64) | no |  |  |
| `created_at` | datetime | no |  | current_timestamp() |

#### Tabla `records`

TODOS los registros de todas las aplicaciones. Los valores van en `data` (JSON, ver 5.4).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `app_id` | int(11) | no | MUL |  |
| `company_id` | int(11) | no | MUL |  |
| `number` | int(11) | sí |  |  |
| `center_id` | int(11) | sí | MUL |  |
| `data` | longtext | no |  |  |
| `created_by` | int(11) | sí |  |  |
| `updated_by` | int(11) | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `updated_at` | datetime | no |  | current_timestamp() |
| `deleted_at` | datetime | sí |  |  |
| `deleted_by` | int(11) | sí |  |  |
| `parent_id` | int(11) | sí | MUL |  |
| `search_text` | mediumtext | sí |  |  |
| `deleted_with` | int(11) | sí |  |  |
| `dx_itv_proxima` | varchar(10) | sí |  | *virtual* |
| `dx_seguro_vencimiento` | varchar(10) | sí |  | *virtual* |
| `dx_tarjeta_vencimiento` | varchar(10) | sí |  | *virtual* |
| `dx_vencimiento` | varchar(10) | sí |  | *virtual* |
| `dx_fecha_proxima` | varchar(10) | sí |  | *virtual* |

#### Tabla `record_counters`

Último número correlativo por aplicación y empresa.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `app_id` | int(11) | no | PRI |  |
| `company_id` | int(11) | no | PRI |  |
| `next_number` | int(11) | no |  |  |

#### Tabla `record_files`

Archivos e imágenes de los registros: nombre, tipo y huella del contenido (`blob_hash`).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `record_id` | int(11) | no | MUL |  |
| `field_key` | varchar(50) | no |  |  |
| `name` | varchar(200) | sí |  |  |
| `mime` | varchar(120) | no |  |  |
| `size` | int(11) | no |  |  |
| `width` | int(11) | sí |  |  |
| `height` | int(11) | sí |  |  |
| `data` | longtext | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `created_by` | int(11) | sí |  |  |
| `blob_hash` | char(64) | sí | MUL |  |

#### Tabla `record_transfers`

Traspasos de registros entre centros o empresas (pendiente, aceptado, rechazado).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `app_id` | int(11) | no |  |  |
| `company_id` | int(11) | no | MUL |  |
| `record_id` | int(11) | no | MUL |  |
| `from_center` | int(11) | sí |  |  |
| `to_center` | int(11) | no |  |  |
| `status` | varchar(12) | no |  | 'pending' |
| `note` | varchar(1000) | sí |  |  |
| `response` | varchar(1000) | sí |  |  |
| `requested_by` | int(11) | sí |  |  |
| `requested_at` | datetime | no |  | current_timestamp() |
| `resolved_by` | int(11) | sí |  |  |
| `resolved_at` | datetime | sí |  |  |

#### Tabla `roles`

Roles (perfiles de permisos).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `name` | varchar(100) | no |  |  |
| `description` | varchar(500) | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `deleted_at` | datetime | sí |  |  |
| `chat_enabled` | tinyint(1) | no |  | 1 |
| `chat_scope` | varchar(10) | no |  | 'company' |
| `chat_roles` | text | sí |  |  |
| `is_center_admin` | tinyint(1) | no |  | 0 |

#### Tabla `role_permissions`

Permisos de cada rol en cada aplicación (ver, crear, editar, borrar, exportar…; «solo los suyos»).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `role_id` | int(11) | no | PRI |  |
| `app_id` | int(11) | no | PRI |  |
| `can_view` | tinyint(1) | no |  | 0 |
| `can_create` | tinyint(1) | no |  | 0 |
| `can_edit` | tinyint(1) | no |  | 0 |
| `can_delete` | tinyint(1) | no |  | 0 |
| `can_view_trash` | tinyint(1) | no |  | 0 |
| `can_restore` | tinyint(1) | no |  | 0 |
| `can_purge` | tinyint(1) | no |  | 0 |
| `can_import` | tinyint(1) | no |  | 0 |
| `can_export` | tinyint(1) | no |  | 0 |
| `can_email` | tinyint(1) | no |  | 0 |
| `can_view_passwords` | tinyint(1) | no |  | 0 |
| `can_share_passwords` | tinyint(1) | no |  | 0 |
| `can_view_history` | tinyint(1) | no |  | 0 |
| `can_scan` | tinyint(1) | no |  | 0 |
| `only_own` | tinyint(1) | no |  | 0 |

#### Tabla `security_blocks`

Usuarios e IP bloqueados por intentos fallidos.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `kind` | varchar(10) | no | MUL |  |
| `target` | varchar(190) | no |  |  |
| `user_id` | int(11) | sí | MUL |  |
| `failures` | int(11) | no |  | 0 |
| `window_start` | datetime | no |  |  |
| `blocked_until` | datetime | sí |  |  |
| `blocked_at` | datetime | sí |  |  |
| `last_at` | datetime | no |  |  |
| `last_ip` | varchar(64) | sí |  |  |
| `last_ident` | varchar(200) | sí |  |  |

#### Tabla `sessions`

Sesiones abiertas (cookie `token`), con IP, navegador y última actividad.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | bigint(20) | no | UNI | autonumérico |
| `token` | varchar(64) | no | PRI |  |
| `user_id` | int(11) | no | MUL |  |
| `expires_at` | datetime | no |  |  |
| `created_at` | datetime | sí |  |  |
| `last_seen` | datetime | sí |  |  |
| `ip` | varchar(64) | sí |  |  |
| `user_agent` | varchar(300) | sí |  |  |
| `extension` | varchar(20) | sí |  |  |

#### Tabla `settings`

Ajustes (clave → valor) y migraciones ya aplicadas (`migr_…`). Los secretos van cifrados (`enc:v1:`).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `key` | varchar(50) | no | PRI |  |
| `value` | mediumtext | sí |  |  |

#### Tabla `share_links`

Enlaces de un solo uso para enviar una contraseña.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `code` | varchar(20) | no | PRI |  |
| `record_id` | int(11) | no | MUL |  |
| `field_key` | varchar(50) | no |  |  |
| `created_by` | int(11) | no |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `expires_at` | datetime | no |  |  |
| `max_views` | int(11) | no |  | 1 |
| `views` | int(11) | no |  | 0 |

#### Tabla `stores`

Almacenes de archivos (disco, SMB, NFS, SFTP, FTP, S3). Contraseñas cifradas dentro de `config`.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `name` | varchar(100) | no |  |  |
| `type` | varchar(10) | no |  |  |
| `config` | text | no |  |  |
| `active` | tinyint(4) | no |  | 0 |
| `created_at` | datetime | no |  | current_timestamp() |
| `deleted_at` | datetime | sí |  |  |

#### Tabla `tpv_chain`

TPV: última huella de la cadena de cada empresa.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `company_id` | int(11) | no | PRI |  |
| `last_hash` | char(64) | sí |  |  |
| `last_ticket_id` | int(11) | sí |  |  |

#### Tabla `tpv_counters`

TPV: último número por empresa, serie y año.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `company_id` | int(11) | no | PRI |  |
| `serie` | varchar(12) | no | PRI |  |
| `year` | smallint(6) | no | PRI |  |
| `last` | int(11) | no |  | 0 |

#### Tabla `tpv_lines`

TPV: líneas de cada ticket (cantidad negativa en las devoluciones; `orig_line_id` = línea devuelta).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `ticket_id` | int(11) | no | MUL |  |
| `line_no` | smallint(6) | no |  |  |
| `article_id` | int(11) | sí |  |  |
| `code` | varchar(60) | sí |  |  |
| `description` | varchar(200) | no |  |  |
| `family` | varchar(100) | sí |  |  |
| `qty` | decimal(10,3) | no |  |  |
| `price` | decimal(12,4) | no |  |  |
| `discount` | decimal(5,2) | no |  | 0.00 |
| `vat` | decimal(5,2) | no |  |  |
| `total` | decimal(12,2) | no |  |  |
| `orig_line_id` | int(11) | sí | MUL |  |
| `origin` | varchar(10) | sí |  |  |
| `donation_value` | decimal(12,2) | sí |  |  |
| `cost` | decimal(12,4) | sí |  |  |

#### Tabla `tpv_payments`

TPV: cobros de cada ticket por forma de pago (entregado y cambio en efectivo).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `ticket_id` | int(11) | no | MUL |  |
| `method` | varchar(20) | no |  |  |
| `amount` | decimal(12,2) | no |  |  |
| `given` | decimal(12,2) | sí |  |  |
| `change_given` | decimal(12,2) | sí |  |  |

#### Tabla `tpv_sessions`

TPV: aperturas y cierres de caja (fondo, efectivo esperado y contado, resumen en JSON).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `terminal_id` | int(11) | no | MUL |  |
| `opened_by` | int(11) | sí |  |  |
| `opened_by_name` | varchar(200) | sí |  |  |
| `opened_at` | datetime | no |  |  |
| `opening_cash` | decimal(12,2) | no |  | 0.00 |
| `closed_by` | int(11) | sí |  |  |
| `closed_by_name` | varchar(200) | sí |  |  |
| `closed_at` | datetime | sí |  |  |
| `expected_cash` | decimal(12,2) | sí |  |  |
| `counted_cash` | decimal(12,2) | sí |  |  |
| `notes` | varchar(1000) | sí |  |  |
| `summary` | longtext | sí |  |  |

#### Tabla `tpv_terminals`

TPV: terminales (puntos de venta) con su serie de numeración (las devoluciones usan la serie + R) y su impresora de tickets y cajón (printer, JSON).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `company_id` | int(11) | no | MUL |  |
| `center_id` | int(11) | sí |  |  |
| `name` | varchar(100) | no |  |  |
| `serie` | varchar(10) | no |  |  |
| `footer` | varchar(500) | sí |  |  |
| `active` | tinyint(1) | no |  | 1 |
| `created_at` | datetime | no |  | current_timestamp() |
| `printer` | text | sí |  |  |
| `pair_id` | int(11) | sí |  |  |
| `deleted_at` | datetime | sí |  |  |

#### Tabla `tpv_terminal_users`

TPV: usuarios que venden en cada terminal (si un terminal no tiene ninguno, vende cualquiera con permiso).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `terminal_id` | int(11) | no | PRI |  |
| `user_id` | int(11) | no | PRI |  |

#### Tabla `tpv_tickets`

TPV: tickets (venta o devolución), totales, IVA por tipo en JSON y huella encadenada (`prev_hash`, `hash`).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `company_id` | int(11) | no | MUL |  |
| `center_id` | int(11) | sí |  |  |
| `terminal_id` | int(11) | no |  |  |
| `session_id` | int(11) | no |  |  |
| `kind` | varchar(10) | no |  | 'sale' |
| `serie` | varchar(12) | no |  |  |
| `year` | smallint(6) | no |  |  |
| `number` | int(11) | no |  |  |
| `code` | varchar(30) | no |  |  |
| `issued_at` | datetime | no |  |  |
| `issued_date` | date | no |  |  |
| `user_id` | int(11) | sí |  |  |
| `user_name` | varchar(200) | sí |  |  |
| `total` | decimal(12,2) | no |  |  |
| `base` | decimal(12,2) | no |  |  |
| `tax` | decimal(12,2) | no |  |  |
| `taxes` | text | no |  |  |
| `original_id` | int(11) | sí | MUL |  |
| `reason` | varchar(300) | sí |  |  |
| `prev_hash` | char(64) | sí |  |  |
| `hash` | char(64) | no |  |  |
| `hash_ts` | varchar(30) | no |  |  |

#### Tabla `trusted_devices`

Acceso desde fuera: dispositivos de confianza y solicitudes de acceso (`status`: pending, active, denied o revoked; `via`: code o request). De la cookie `erp_dev` solo se guarda su SHA-256 (`token_hash`). Con `user_id`, el dispositivo solo vale para esa persona.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `token_hash` | char(64) | no | UNI |  |
| `user_id` | int(11) | sí | MUL |  |
| `name` | varchar(80) | no |  |  |
| `status` | varchar(10) | no |  | 'pending' |
| `via` | varchar(10) | no |  | 'code' |
| `note` | varchar(300) | sí |  |  |
| `user_agent` | varchar(300) | sí |  |  |
| `last_ip` | varchar(64) | sí |  |  |
| `last_country` | char(2) | sí |  |  |
| `last_seen_at` | datetime | sí |  |  |
| `expires_at` | datetime | sí |  |  |
| `created_by` | int(11) | sí |  |  |
| `decided_by` | int(11) | sí |  |  |
| `decided_at` | datetime | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |

#### Tabla `users`

Usuarios. Contraseña con bcrypt (`password_hash`); doble factor cifrado con APP_SECRET (`totp_*`).

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `email` | varchar(200) | no | UNI |  |
| `name` | varchar(200) | no |  |  |
| `phone` | varchar(50) | sí |  |  |
| `password_hash` | varchar(100) | sí |  |  |
| `is_superadmin` | tinyint(1) | no |  | 0 |
| `is_accessible` | tinyint(1) | no |  | 0 |
| `active` | tinyint(1) | no |  | 1 |
| `must_change_password` | tinyint(1) | no |  | 0 |
| `created_at` | datetime | no |  | current_timestamp() |
| `last_login` | datetime | sí |  |  |
| `deleted_at` | datetime | sí |  |  |
| `notice_ack` | varchar(20) | sí |  |  |
| `auth_method` | varchar(10) | no |  | '' |
| `radius_username` | varchar(200) | sí |  |  |
| `totp_secret` | text | sí |  |  |
| `totp_pending` | text | sí |  |  |
| `totp_enabled` | tinyint(1) | no |  | 0 |
| `totp_last_step` | bigint(20) | sí |  |  |
| `totp_recovery` | text | sí |  |  |
| `totp_required` | tinyint(1) | no |  | 0 |
| `ad_username` | varchar(200) | sí |  |  |
| `font_size` | varchar(8) | sí |  |  |

#### Tabla `user_assignments`

Asignaciones: usuario → empresa › centro › casa › rol.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `user_id` | int(11) | no | MUL |  |
| `role_id` | int(11) | no | MUL |  |
| `company_id` | int(11) | no | MUL |  |
| `center_id` | int(11) | sí | MUL |  |
| `house_id` | int(11) | sí |  |  |

#### Tabla `user_home`

Panel de inicio personalizado de cada usuario.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `user_id` | int(11) | no | PRI |  |
| `company_id` | int(11) | no | PRI |  |
| `config` | mediumtext | no |  |  |

#### Tabla `user_layouts`

Columnas y orden de los listados de cada usuario.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `user_id` | int(11) | no | PRI |  |
| `app_id` | int(11) | no | PRI |  |
| `kind` | varchar(10) | no | PRI |  |
| `config` | text | no |  |  |

#### Tabla `work_groups`

Grupos de trabajo de un centro.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `id` | int(11) | no | PRI | autonumérico |
| `center_id` | int(11) | no | MUL |  |
| `code` | varchar(50) | sí |  |  |
| `name` | varchar(200) | no |  |  |
| `notes` | text | sí |  |  |
| `active` | tinyint(1) | no |  | 1 |
| `extra` | longtext | sí |  |  |
| `created_at` | datetime | no |  | current_timestamp() |
| `deleted_at` | datetime | sí |  |  |

#### Tabla `work_group_members`

Quién está en cada grupo de trabajo.

| Columna | Tipo | Nulo | Clave | Por defecto / notas |
|---|---|---|---|---|
| `group_id` | int(11) | no | PRI |  |
| `user_id` | int(11) | no | PRI |  |

<!-- diccionario:fin -->
