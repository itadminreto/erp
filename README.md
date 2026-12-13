# Gestión de Aplicaciones (ERP multi-empresa)

Plataforma web para gestionar **Credenciales, Correo, Fibras, Líneas, Vehículos y Recados** (y cualquier otra
aplicación que se cree desde el panel de super admin, sin programar).

> Documentación técnica completa (tecnologías, arquitectura, base de datos, instalación, seguridad y registro de cambios):
> **[docs/DOCUMENTACION-TECNICA.md](docs/DOCUMENTACION-TECNICA.md)**.

## Puesta en marcha

La aplicación usa **MariaDB** (10.6 o superior) como base de datos y **Node.js ≥ 18**.

### Servidor Ubuntu (recomendado)

Instalador automático con MariaDB, servicio, virtual host Nginx/Apache y copias diarias: ver **[deploy/LEEME.md](deploy/LEEME.md)**.

### Opción A: Docker (MariaDB + aplicación)

```bash
docker compose up -d
```

Abre http://localhost:3000. Cambia antes las claves `DB_PASSWORD`, `DB_ROOT_PASSWORD` y `APP_SECRET` (en un fichero `.env` junto a `docker-compose.yml`).

### Opción B: MariaDB ya instalado

1. Crea la base de datos y un usuario (como root en MariaDB):

```sql
CREATE DATABASE erp CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'erp'@'%' IDENTIFIED BY 'cambia_esta_clave';
GRANT ALL PRIVILEGES ON erp.* TO 'erp'@'%';
```

2. Copia `.env.example` a `.env`, rellena `DB_HOST`, `DB_USER`, `DB_PASSWORD`… y exporta las variables (o defínelas en el servicio).
3. Instala y arranca:

```bash
npm install
```

```bash
npm start
```

Las tablas se crean solas en el primer arranque. También se crean el super admin `admin@erp.local` / `admin1234`
(se obliga a cambiarla en el primer acceso), una empresa de ejemplo con dos centros, las 6 aplicaciones con sus campos
y tres roles (Admin centro, Editor, Consulta).

### Pruebas

Necesitan un MariaDB accesible; usan (y **borran**) la base de datos `erp_test`, así que el usuario debe tener permiso sobre ella:

```bash
npm test
```

### Variables de entorno

| Variable | Uso |
|---|---|
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Conexión a MariaDB (por defecto `127.0.0.1:3306`, base `erp`, usuario `erp`) |
| `DB_CREATE=0` | No intentar `CREATE DATABASE` al arrancar |
| `DB_POOL` | Número máximo de conexiones (10) |
| `PORT` | Puerto HTTP (3000) |
| `APP_SECRET` | Clave para cifrar contraseñas. Si no se indica se genera `data/secret.key` — **haz copia de seguridad**: sin ella no se pueden descifrar las contraseñas guardadas en la BD |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Credenciales del super admin inicial |
| `SEED_DEMO=0` | No crear la empresa de ejemplo |
| `PUBLIC_URL` | URL pública para los enlaces que se envían (también en Ajustes) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_SECURE` | Correo saliente (también en Ajustes) |
| `COOKIE_SECURE=1`, `TRUST_PROXY=1` | Al publicar detrás de HTTPS / proxy inverso |

### Copias de seguridad

```bash
mariadb-dump --single-transaction erp > erp_$(date +%F).sql
```

Guarda también `APP_SECRET` o `data/secret.key`.

Las copias de *Ajustes* se hacen **por flujo** (fila a fila, comprimidas): no cargan la base de datos en memoria, así que
sirven igual con cientos de miles de registros (700.000 filas: unos 40 s y menos de 100 MB de memoria). Incluyen la
numeración de cada aplicación. Las copias antiguas se siguen pudiendo restaurar. Los archivos grandes se suben por trozos
(el proxy Nginx/Apache admite 25 MB por petición).

### Almacén de archivos (escaneos, PDF, fotos)

*Ajustes → 🗄️ Almacén de archivos*. Los archivos **no van dentro de la base de datos**: se guardan en un almacén y la base de
datos solo guarda su nombre, tipo, tamaño y **huella SHA-256**. Así la base de datos sigue siendo pequeña (copias y
restauraciones rápidas, la memoria de MariaDB se dedica a los datos) aunque haya millones de archivos. Cada archivo se guarda
**una sola vez por contenido** (`ab/cd/abcd…`): el mismo PDF subido diez veces ocupa una, y un archivo guardado nunca cambia,
así que las copias incrementales del almacén son triviales.

| Tipo | Cuándo |
|---|---|
| 🗄️ **NFS** de un NAS (Synology, QNAP, TrueNAS, Linux) | Recomendado con muchos archivos en la oficina. Lo monta el sistema |
| 🗂️ **SMB** (carpeta compartida de Windows o NAS) | Igual de bueno si el servidor de archivos es Windows. Lo monta el sistema |
| 💽 **Disco de este servidor** (o un segundo disco en `/srv`, `/mnt`, `/media`) | Lo más rápido; vigilar espacio y copias. Es el de serie (`/var/lib/erp/archivos`) |
| ☁️ **S3 / MinIO** (Amazon, Wasabi, Backblaze B2, Cloudflare R2, MinIO propio) | Para crecer sin límite. Firma AWS v4 propia, sin dependencias |
| 🔐 **SFTP** | Servidor fuera de la oficina; más lento con cientos de miles de archivos |
| 📡 **FTP / FTPS** | Último recurso (lento con muchos archivos; sin TLS la contraseña viaja en claro) |

- **Probar conexión** escribe, lee y borra un archivo de prueba. Un almacén que no responde no se puede activar.
- **Usar para los nuevos**: los archivos nuevos van ahí; los demás se quedan donde están y se siguen viendo.
- **Pasar aquí todos**: copia, comprueba la huella de cada archivo y lo borra del anterior. Por detrás, sin parar el ERP;
  se puede detener y reanudar.
- Las carpetas de red las monta el sistema en `/mnt/erp/almacen-<n>` (unidad de systemd, vuelve a montarse al reiniciar).
  La aplicación no tiene permisos de root: deja la petición en `/var/lib/erp-montaje/peticiones` y la unidad
  `erp-almacen.path` lanza `deploy/almacen-montar.js` como root, que valida cada dato. La contraseña SMB queda en
  `/etc/erp/almacen-<n>.cred` (solo root). Si el NAS no está montado **no se escribe en el disco local** por error
  (cada almacén de red lleva la marca `.erp-almacen`).
- Contraseñas y claves de los almacenes, cifradas como el resto de secretos.
- Al actualizar, los archivos de versiones anteriores (dentro de la base de datos) **se pasan solos** al almacén, por lotes.
- Un archivo que ya no usa ningún registro se borra a los **35 días** (por si se restaura una copia de esos días).
- **Copias**: las copias del ERP guardan la lista de archivos, no los archivos. Haz copia del almacén con sus herramientas
  (instantáneas del NAS, versionado de S3, `rsync` de la carpeta).

### Servidor nuevo desde cero

`deploy/instalar.sh` instala todo y al final pregunta si se recupera una copia (`deploy/restaurar.sh`: copia completa
`.tar` de `deploy/copia-completa.sh`, copia diaria `.sql.gz` o copia de la aplicación `.json.gz`) y prepara la clave de
GitHub para actualizar (`deploy/github-clave.sh`). Detalle en `deploy/LEEME.md`.

### Llevar la aplicación a otro servidor

*Ajustes → 🚚 Llevar a otro servidor*. Primero se instala el servidor nuevo con `instalar.sh`; luego, en cualquiera de los dos modos,
**se pregunta qué pasar**:

- **🧩 Solo la estructura**: empresas, centros, usuarios, roles y permisos, aplicaciones, campos, formularios, listas maestras,
  avisos, informes y ajustes. Sin registros: el servidor nuevo empieza de cero.
- **📦 Todos los datos**: además, registros, fotos y documentos, papelera, historial y auditoría.

Dos formas:

1. **Directo** (los servidores se ven por la red): en el **origen**, «🔑 Preparar traslado directo» da un código (caduca en 1–24 h;
   10 intentos fallidos lo anulan). En el **nuevo**, «🌐 Traer de otro servidor» con la dirección del origen y el código: muestra
   lo que hay (empresas, registros, archivos…) y pregunta qué traer. Los datos viajan según se leen, sin archivos intermedios.
2. **Por archivo**: en el origen, «📦 Crear paquete» con una **clave del traslado**; en el nuevo, «📦 Traer desde un paquete».
   Los paquetes se borran solos a las 48 h.

Las contraseñas guardadas (y las de correo, RADIUS y centralita) viajan cifradas con el código o la clave, y el servidor nuevo
las vuelve a cifrar con la suya (no hace falta copiar `APP_SECRET`). Con «todos los datos», el traslado directo copia después los
archivos del almacén en disco del origen (6 a la vez, comprobando cada uno; el código no caduca mientras se copian, hasta 7 días);
los de un NAS o S3 no se copian: el servidor nuevo los lee de allí. Los paquetes no llevan los archivos: copia la carpeta del
almacén (`/var/lib/erp/archivos`) al servidor nuevo. «Solo la estructura» no trae los almacenes: el nuevo se queda con el suyo. Antes de aplicar se hace una copia de seguridad del
servidor nuevo; se conserva su dirección pública y se cierran las sesiones (se entra con los usuarios del origen). Si el
origen tiene una versión más nueva, hay que actualizar antes el servidor nuevo.

## Cómo cubre cada requisito

| Requisito | Implementación |
|---|---|
| **Base de datos** | MariaDB (InnoDB, utf8mb4, transacciones). Los datos de cada registro se guardan en una columna JSON validada, por eso se pueden añadir campos sin tocar la estructura de tablas; las búsquedas, filtros y ordenaciones usan `JSON_VALUE`. |
| **Usuarios comunes** | Una única tabla de usuarios para todas las apps y empresas. |
| **Permisos por aplicación dentro de roles** | *Roles y políticas*: matriz rol × aplicación con ver, crear, editar, borrar, ver papelera, restaurar, borrado definitivo, importar, exportar, ver contraseñas, enviar contraseñas, ver historial y «solo sus registros». |
| **Centros de trabajo / coste** | Cada registro pertenece a un centro. Un usuario recibe *asignaciones* empresa › centro (o todos) › rol, así un admin de centro solo ve su centro. |
| **Multi-empresa** | Selector de empresa en el menú; datos, centros y permisos separados por empresa. |
| **Dinámico sin programar** | *Apps y campos*: crear aplicaciones nuevas, añadir/editar/desactivar campos (15 tipos: texto, número, fecha, lista, multiselección, sí/no, email, teléfono, URL, usuario, contraseña cifrada, color…), obligatorios, únicos, ancho, ayuda, orden por defecto. |
| **Campos movibles por el usuario** | En el formulario, «✥ Mover campos» permite arrastrarlos; en el listado se arrastran las columnas o se eligen en «Columnas». El diseño se guarda por usuario y aplicación. |
| **Importar / exportar CSV y Excel** | Asistente con plantilla, mapeo automático de columnas, simulación, actualización de existentes por campo clave y errores por fila. Exportación a .xlsx/.csv de la vista filtrada o de la selección (contraseñas solo si se piden y se tiene permiso). |
| **Contraseñas** | Cifradas con AES-256-GCM. Las ven el super admin y los roles con «Ver contraseñas» (Admin centro). Se pueden copiar, generar y **enviar** por correo, WhatsApp, SMS o con un enlace/código de un solo uso con caducidad. |
| **Trazabilidad** | Cada alta, cambio (campo a campo, antes → después), borrado, restauración, consulta/envío de contraseña, importación, exportación y acceso queda en la auditoría. Pestaña *Historial* en cada registro y vista global filtrable y exportable. |
| **Papelera** | Borrar = enviar a la papelera. La casilla «🗑️ Ver papelera» muestra los borrados **en rojo**, con restaurar y (si se tiene permiso) eliminar definitivamente. Al borrar un registro con apartados (p. ej. un vehículo) sus revisiones, documentos y siniestros van con él —dejan de avisar y de contar— y vuelven al restaurarlo. También para empresas, centros, usuarios y roles. |
| **Empresas y centros dinámicos** | En *Apps y campos → Datos maestros* se añaden campos propios a empresas y centros (p. ej. cuenta corriente, banco, responsable), con los mismos tipos que las aplicaciones. Incluye el tipo *Cuenta bancaria (IBAN)* con validación de dígitos de control. |
| **Diseñador de formularios** | En *Apps y campos → 🎨 Diseñar formulario*: lienzo con vista previa (ordenador/móvil) para arrastrar campos, cambiar su ancho tirando del borde, agrupar en secciones y mostrarlas como pestañas. La ficha impresa respeta las secciones. |
| **Nº de trabajo** | Cada aplicación numera sus registros por empresa empezando en 1000 (configurable en *Propiedades*); el número no se reutiliza, se busca desde el buscador y sale en listados, exportación y parte impreso. |
| **Firma en pantalla** | Tipo de campo *Firma*: se firma con el dedo, lápiz o ratón; guarda la imagen y la fecha y aparece en el parte impreso. |
| **Imágenes y fotos** | Tipo de campo *Imagen / foto* (una o varias): hacer foto con la cámara del móvil/tableta o subir imágenes (p. ej. firmas escaneadas). Se reducen en el navegador (máx. 1600 px) antes de subirlas, se guardan en la tabla `record_files` y salen en el parte impreso. |
| **Botones de acción** | En el diseñador, «＋ Añadir botón»: rellenar campos (y guardar), abrir enlaces con datos del registro (mapa, llamar, WhatsApp, web), enviar por correo, imprimir parte o duplicar. Con condición de visibilidad, confirmación, color e icono. |
| **Logo de empresa** | Se sube en *Empresas*; aparece en el menú y en la cabecera de todo lo que se imprime. |
| **Imprimir y calendario** | Botón *Imprimir* en cada aplicación (listado filtrado o selección), en cada ficha (los recados incluyen líneas de firma) y en el calendario. Las aplicaciones con campos de fecha tienen vista *Calendario* mensual, coloreada por un campo de lista (p. ej. prioridad); doble clic en un día para crear. |
| **Copias de seguridad** | En *Ajustes*: crear y descargar copia, copia automática diaria (con días de conservación), restaurar una copia del servidor o desde un archivo. Antes de restaurar se guarda automáticamente el estado actual. |
| **Responsive e intuitivo** | Menú lateral plegable, tablas que pasan a tarjetas en móvil, formularios a pantalla completa en móvil, tema claro/oscuro. |
| **Datos generales (super admin)** | Empresas, centros, usuarios, roles, aplicaciones/campos y ajustes (nombre, URL pública, SMTP). |

## Vehículos: subapartados, centros de coste y traspasos

- **Subapartados**: una app puede tener apps hijas (Vehículos → Revisiones, Siniestros). Se ven como pestañas en la ficha
  del vehículo y como subpestañas en la lista; usan los permisos y el centro de su vehículo. Se crean en
  **Apps y campos → ＋ Subapartado**. Se pueden importar desde Excel indicando la matrícula (o el Nº) del vehículo.
- **Centros de coste**: en Propiedades de la app, «Centros que usa» (Vehículos: solo centros de coste).
- **Traspasos** (Propiedades → «Traspasos entre centros»): el centro de origen pulsa **⇄ Traspasar** en la ficha;
  el de destino lo ve en **Inicio** y en el menú **⇄ Traspasos** y lo **acepta** o **rechaza** (el origen puede anularlo).
  Al aceptarlo, el vehículo pasa al nuevo centro con sus revisiones y siniestros. Historial en la pestaña «⇄ Traspasos».
- **Estructura exportable**: **⬇ Exportar estructura** (app + subapartados + campos + diseño + listas + informes, sin datos)
  y **⬆ Importar estructura** en otra instalación (crea o completa; nunca borra). Plantilla de Vehículos en
  `deploy/plantillas/estructura-vehiculos.json` (recoge los datos del antiguo programa Delphi).

### Ficha del vehículo

- **Centro de coste** (arriba; manda en permisos y traspasos) y **Centro de trabajo** (campo tipo «Centro»).
- **Traspaso al guardar**: si se cambia el centro de coste y se pulsa Guardar, pregunta, guarda el resto y envía el
  traspaso; el vehículo cambia de centro cuando el destino lo acepta (Inicio / ⇄ Traspasos).
- **Marca y modelo** se eligen de la lista maestra (el modelo según la marca). Super admin → **📚 Listas maestras**:
  añadir, renombrar, unificar (cambia los registros), eliminar, importar CSV «Marca;Modelo», corregir mayúsculas y
  tildes, y unificar automáticamente las variantes mal escritas (MERCEDES → Mercedes-Benz, VOLSWAGEN → Volkswagen…).
- **📎 Documentos**: subapartado para subir PDF, imágenes, Word o Excel (máx. 15 MB por archivo) con tipo, fechas y
  aviso de vencimiento; se abren en el navegador o se descargan.
- Sin el filtro «Abiertos / Cerrados / Todos» (Propiedades de la app → se puede volver a mostrar).

### Avisos (🔔)

- El menú **🔔 Avisos** (antes «Traspasos») reúne los avisos automáticos y los traspasos por aceptar; el número indica
  los pendientes, se comprueba cada minuto y aparece un mensaje al llegar uno nuevo. También en Inicio.
- **Avisos automáticos por app** (Apps y campos → la app → 🔔 Avisos automáticos): al dar de alta y/o modificar un registro
  que cumple una condición (campo = valor), avisar a los usuarios del centro del registro, a roles o a usuarios concretos,
  y opcionalmente por correo. En una modificación solo avisa cuando la condición pasa a cumplirse; quien hace el cambio
  no recibe el aviso. Vehículos → Documentos trae **«Multa»**: al añadir un documento de tipo Multa avisa a los usuarios
  del centro del vehículo. Los traspasos también avisan (al destino al pedirlo; al que lo pidió al aceptarlo o rechazarlo).

### Carga del maestro de vehículos del antiguo programa (Delphi / SQL Server)

Solo el maestro (hoja RET001 de la exportación a Excel, con sus tablas de códigos). **Por defecto solo simula**:

    sudo bash /opt/erp/deploy/importar-vehiculos.sh /ruta/vehiculos.xls --empresa "Nombre de la empresa"
    sudo bash /opt/erp/deploy/importar-vehiculos.sh /ruta/vehiculos.xls --empresa "Nombre de la empresa" --crear-centros --ejecutar

Cada delegación va a un centro de coste (se busca por código o nombre; `--crear-centros` crea los que falten).
Códigos → listas del ERP (aseguradora, tipo, ubicación, ámbito, motivo de baja, titular), fechas AAAAMMDD → fechas,
estado Activo / En venta / Baja. Matrículas repetidas: se carga la que está en activo (o la más reciente).
Las que ya existen en el ERP no se tocan, así que se puede repetir. Fechas imposibles: vacías. Todo va en una
transacción: o se carga todo o nada. Deja un informe CSV (omitidas y avisos) junto al fichero.

## Revisiones de vehículos (vista historial)

Dentro de la ficha del vehículo, la pestaña **🔧 Revisiones** se ve como **historial**: una tarjeta por revisión, de la más reciente
a la más antigua, con la fecha y los km, el tipo (Mantenimiento, Avería…), qué se hizo, las piezas revisadas o cambiadas, el taller,
el **coste** y, en un recuadro, **lo próximo** (fecha, km y qué toca). Arriba, el número de revisiones, la última y el **coste total**.
Sigue disponible la vista «☰ Lista». La factura, si la hay, se sube en 📎 Documentos.

El aviso **«Próxima revisión»** (30 días antes de la fecha próxima) cuenta solo la última revisión de cada vehículo.
La vista historial se puede activar en cualquier aplicación con fecha (Apps y campos → Propiedades → «Vista historial»).
Los campos de varias opciones se marcan como etiquetas con un clic.

## Inicio configurable (paneles)

Cada usuario pulsa **✎ Personalizar inicio** y añade, configura (⚙), mueve (arrastrando o con ↑ ↓) y quita paneles:

- **Total de una aplicación**: número de registros, suma, media, mínimo o máximo de un campo numérico
  (p. ej. *suma del valor de compra de los vehículos*, *suma del importe de los recados*), con periodo (hoy, semana, mes, año…
  según la fecha de alta o cualquier fecha del registro), condiciones, «solo abiertos» y desglose en barras por centro, comunidad o campo.
- **Próximos vencimientos**, **Avisos**, **Accesos a las aplicaciones**, **Recogida por voz**, **Nota** y **Sistema** (super admin).

- **Lista de registros**: los registros de una aplicación que cumplen unas condiciones (p. ej. *personas de la Casa Norte*,
  *pre-ingresos pendientes*), con las columnas, el orden y cuántos mostrar; «Ver todos →» abre el listado ya filtrado.

Los totales y las listas admiten **condiciones** (las mismas que en Filtros e informes: «Casa es…», «Comunidad autónoma es…»,
edad mínima, datos de un subapartado…) y el desglose puede ser **por comunidad autónoma** de la casa.

**Inicio por programa.** Cada aplicación puede traer sus paneles por defecto: quien no ha personalizado su inicio ve los de los
programas a los que tiene acceso (p. ej. Fichas: personas en programa por casa, por centro y por comunidad, voluntarios,
ingresos del mes y últimos ingresos; Pre-ingresos: pendientes). En «＋ Añadir panel» salen como **Sugeridos para tus programas**.
El super admin, en modo personalizar, puede guardar los paneles de una aplicación como **inicio por defecto de ese programa**.

Con periodo, cada total se compara con el **periodo anterior** (▲/▼ %) y muestra una **minigráfica de los últimos 6 periodos**. Los totales solo cuentan lo que ese usuario puede ver (sus centros). Sin personalizar, el inicio es el de siempre; «Restablecer» vuelve a él.

## Avisos por fecha y calendario de vencimientos

En **Apps y campos → Avisos automáticos**, «Cuándo: **Por fecha**» vigila un campo de fecha (Próxima ITV, Vencimiento del seguro…):
avisa en la campana 🔔 (y por correo si se marca) al entrar en los días de antelación y otra vez el mismo día. Se revisa cada hora;
si la fecha cambia (ITV renovada) vuelve a avisar en su momento. Los registros cerrados (vehículos de baja) no avisan.
Vehículos trae ya: Próxima ITV, Vencimiento del seguro, Vencimiento de la tarjeta de transporte y Documento que vence (30 días).

En **🔔 Avisos → 📅 Vencimientos** se ven en lista o en **calendario** mensual (solo los de los centros de cada usuario).
Vehículos tiene además la vista calendario propia (elige la fecha: ITV, seguro…).

**Calendario de las aplicaciones** (p. ej. Recados con la cita con el cliente): vistas **Mes, Semana y Día**. En semana y día los trabajos
se colocan en su **franja horaria** (con línea de «ahora»), los que coinciden se reparten el ancho y los que no tienen hora van arriba.
Cada trabajo muestra su **hora**; al pasar el ratón, sus datos. Doble clic en una hora crea el trabajo a esa hora; el número del día abre la vista Día.

**Finalizar un vencimiento**: «✔ Hecho» en la lista (Avisos o panel de inicio). Deja de salir y de avisar, y sus avisos de la campana
quedan leídos. Opcionalmente se pone ya la nueva fecha (se guarda en la ficha y avisará cuando se acerque) y una nota.
Lo puede hacer quien puede modificar ese registro; queda en la auditoría y en «Hechos en los últimos 30 días», con «Deshacer».
Cambiar la fecha en la ficha, o dar el registro de baja, también lo quita.

**Gestionar los avisos de la campana** (🔔 Avisos), en tres pestañas: «🔔 Avisos» (mensajes recibidos, «Sin leer / Todos»), «📅 Vencimientos» (fechas pendientes en lista o calendario) y «⇄ Traspasos». El número del menú es avisos sin leer + traspasos por aceptar.
En cada aviso: «✔ Hecho» (solo vencimientos: lo finaliza para todos), «✓ Leído» / «No leído» (solo para uno mismo) y 🗑 borrar.
Arriba, «Marcar todo como leído» y «Borrar los leídos». Los leídos se borran solos a los 6 meses.
Las reglas (qué avisa y a quién) se configuran en Apps y campos → la aplicación → Avisos automáticos.

## Campos comprobados: DNI / NIE / pasaporte y matrícula

Dos tipos de campo que no dejan guardar un dato erróneo (se comprueba al escribir y otra vez en el servidor, también al importar):

- **DNI / NIE / pasaporte**: letra del DNI y del NIE, dígito de control del **CIF** (si se admite) y formato del **pasaporte** según su país
  (España, Francia, Italia, Portugal, Alemania, Reino Unido, EE. UU., Marruecos, Rumanía; el resto, de 5 a 12 letras y números).
  En cada campo se eligen los documentos que se admiten. Si la letra no corresponde, ofrece la correcta («Usar 12345678Z»).
- **Matrícula**: España (1234 BCD sin vocales, Ñ ni Q; provinciales antiguas M-1234-AB con su provincia; ciclomotor, remolque…)
  o extranjera eligiendo el país (Francia, Portugal, Italia, Alemania, Reino Unido, Bélgica, Andorra y genérica para el resto).

- **Teléfono**: español de 9 cifras (móvil 6/7, fijo 8/9 con su **provincia y comunidad autónoma** por el prefijo, 900, 902…) o de otro país
  con su prefijo (+33, 0044…), comprobando la longitud de los más habituales. Se guarda sin espacios y se ve agrupado, con bandera.
- **Cuenta bancaria (IBAN)**: longitud del país y dígitos de control; en las españolas, también el control interno de la cuenta y el
  **banco** (distintivo con sus siglas y color). Si se escribe la cuenta de 20 cifras sin IBAN, propone el IBAN completo.

Se muestran con la **bandera del país**. Al pasar un campo existente a uno de estos tipos (o con «🔍 Revisar los datos que ya hay» en el campo) se revisan sus datos: los correctos se ponen en
su formato y los erróneos se listan (no se borran; se pedirá corregirlos cuando alguien los cambie).

## Leer documentos con la cámara (DNI, NIE/TIE, pasaporte)

Junto a cada campo **DNI / NIE / pasaporte** (menos en Clientes y Proveedores) aparece **📷 Leer**: se hace una foto de la cara de atrás del DNI o NIE (la de las líneas
con «<<<») o de la página de la foto del pasaporte, y se proponen **número, nombre, apellidos, fecha de nacimiento, sexo, nacionalidad**
(y caducidad, si el formulario tiene ese campo). Nada se rellena sin pasar por la **pantalla de revisión**: se marca qué datos usar,
se pueden corregir (la banda no lleva tildes ni «ñ») y se ve qué hay ahora en la ficha. No se guarda hasta pulsar «Guardar».

- **Fiable**: se lee la **zona MRZ** y se comprueban sus **dígitos de control** (ICAO 9303) y la **letra del DNI/NIE**. Si algo no cuadra
  se avisa y ese dato no se propone. Corrige las confusiones típicas (O/0, I/1, «‹» por «<»…) solo si así cuadra el control.
- **Con HTTPS**: cámara en directo con un **marco** donde encajar el documento (la foto se recorta a ese marco).
  **Con HTTP** (el navegador no deja usar la cámara en directo): botón **Hacer foto** (abre la cámara del móvil) o **Elegir imagen**.
- **Protección de datos**: el lector funciona **en el propio servidor** (servicio `erp-ocr`, solo en 127.0.0.1 y **sin acceso a la red**).
  La foto **no se guarda** (ni en el almacén ni en registros): solo pasa por memoria. En la auditoría queda «Lectura de documento
  (cámara)», el tipo (DNI, NIE/TIE, pasaporte) y si hubo avisos, **nunca los datos leídos**. Solo se devuelven los datos que el formulario puede usar.
- **Permiso por rol**: «Leer documentos (cámara)» en Roles (se concede al crearlo a los roles que pueden crear o editar en cada app).
- **Instalación**: `instalar.sh` y `actualizar.sh` lo instalan solos (Python, OpenCV, PDFium, zxing-cpp para los códigos de barras y los modelos PP-OCRv6 de PaddleOCR en formato ONNX,
  que vienen dentro del paquete de PyPI `rapidocr`; ~400 MB en `/opt/erp-ocr`). A mano: `sudo bash deploy/ocr-instalar.sh`;
  quitarlo: `sudo bash deploy/ocr-instalar.sh --quitar`; no instalarlo nunca: `OCR=0` en `/etc/erp/erp.env`. Si no está, el botón no aparece.
  Su estado se ve en el panel del sistema.

## Tarjeta sanitaria con la cámara

En la ficha, junto al campo **Nº tarjeta sanitaria** aparece **📷 Leer**: foto de la tarjeta sanitaria individual (de cualquier
comunidad) por la cara del nombre, o de la **tarjeta sanitaria europea**. Se proponen el **nº de tarjeta (CIP autonómico)**, el
**código SNS**, el **nº de la Seguridad Social** y, si la ficha está vacía, el **nombre y apellidos** (y en la europea, la fecha de nacimiento).

- **Comprobaciones**: el nº de la Seguridad Social se valida con su **dígito de control** (módulo 97) y, si la tarjeta lleva
  **código de barras**, se compara con el número leído (si el texto no se lee, el número sale del código). Avisa si la tarjeta está **caducada**.
- **¿Es de esta persona?** Si la ficha ya tiene nombre, se compara con el de la tarjeta y se avisa si no coinciden. Si está vacía, el nombre
  solo se reparte en nombre y apellidos cuando la tarjeta lo deja claro («APELLIDOS, NOMBRE», o los campos 3 y 4 de la europea);
  si no, se muestra para escribirlo a mano.
- Vale para cualquier app con un campo de **tarjeta sanitaria / CIP / SIP / TIS** o de **Seguridad Social**. Mismo permiso
  («Leer documentos (cámara)»), la foto no se guarda y la auditoría apunta solo «Lectura de tarjeta sanitaria con la cámara».

## Facturas con la cámara y Proveedores

En **Gastos** aparece arriba **🧾 ¿Tienes la factura? → 📷 Leer factura**: se hace una foto de la factura o se sube el **PDF** del proveedor.
Se proponen **proveedor, NIF/CIF, nº de factura, fecha, base imponible, IVA, total** (y el concepto), se ven en la pantalla de revisión
y, al aceptar, se **adjunta la factura** al gasto (foto o PDF, en «Factura»).

- **Orden de fiabilidad**: 1) el **código QR tributario** (Veri*Factu de la AEAT o TicketBAI): NIF, número, fecha e importe oficiales;
  2) el **texto del PDF** (sin OCR); 3) el **OCR** de la foto (se endereza si está girada o boca abajo). Se comprueba el **control del NIF/CIF**
  y que **base + IVA = total**; si no cuadra (retención, recargo, varios tipos) se avisa. Nuestro propio CIF (el de las empresas) nunca se toma como proveedor.
- **Proveedor nuevo = alta automática**: si el NIF de la factura no está en **Proveedores**, en la revisión aparece marcado
  «darlo de alta» y, al pulsar «Rellenar», se crea con su **nombre, NIF, teléfono, email y dirección** (de la cabecera del proveedor,
  nunca del bloque del cliente). Si ya está, se reconoce por su NIF (y se propone su categoría habitual). Al escribir el proveedor
  o su NIF se sugieren los existentes. Si se desmarca, al guardar el gasto se pregunta como con los clientes.
- **Proveedores** es una app propia, enlazada con Gastos, y tiene su propio **📷 Leer factura**: con una factura del proveedor se rellena
  su ficha (y avisa si ya existe). En **Clientes** no hay lectura de DNI con la cámara.
- **Gastos** se prepara sola al actualizar (la app de clave «gastos» o, si no, la primera que se llame «Gastos…»): Proveedores existe
  siempre (con los permisos de Gastos) y se añaden **solo los campos que falten**
  (proveedor, NIF, nº de factura, base, IVA, factura); no se quita ni cambia nada. Para otra app de gastos: **Apps y campos → ⋯ → 🧾 Leer facturas en esta app**.
- La auditoría apunta «Lectura de factura con la cámara» (si venía del QR o del PDF y si el proveedor ya existía), sin importes ni datos.

## Vehículos: permiso de circulación y ficha técnica con la cámara

En **Vehículos** aparece arriba **🚗 ¿Tienes la documentación del vehículo? → 📷 Leer permiso / ficha**: foto del **permiso de circulación**
o de la **ficha técnica** (tarjeta ITV), o el **PDF** (permiso electrónico de la DGT). Se proponen **matrícula, bastidor, marca, modelo,
tipo, fecha de matriculación, tara, PMA, combustible, potencia (kW, con su equivalencia en CV), cilindrada y plazas**; se revisan y
solo se rellenan las casillas marcadas.

- Se leen los **códigos armonizados de la UE** que llevan los dos documentos (A matrícula, B/I fechas, D.1 marca, D.3 denominación
  comercial, E bastidor, F.1/F.2 masas máximas, G masa en servicio, J categoría, P.1 cilindrada, P.2 potencia, P.3 combustible, S.1 plazas)
  y también las **fichas antiguas** con palabras («Marca», «Tara», «M.M.A.», «Cilindrada»…). La potencia fiscal (P.1.1) no se confunde con la real.
- **Comprobaciones**: la matrícula con el mismo validador que el formulario; el bastidor con su forma (17 caracteres, sin I/O/Q: las O
  del OCR pasan a 0) y, si lo tiene, su dígito de control; el fabricante del bastidor (VF1 Renault, WVW Volkswagen…) se compara con la marca
  leída y, si no se ve la marca, se deduce. Avisa de fechas futuras o masas incoherentes, y si **ya hay un vehículo con esa matrícula o bastidor**.
- **Marca y modelo** se casan con la **lista maestra** (VOLKSWAGEN → Volkswagen, «GOLF VARIANT» → Golf); si no están en la lista se dice y se eligen a mano.
  El **tipo** sale de la categoría (M1 turismo, N1 furgoneta, N2/N3 camión, L3e motocicleta…), solo si existe en el desplegable.
- **No se leen los datos del titular** (C.1) y la foto no se guarda. La auditoría apunta «Lectura de permiso de circulación con la cámara», sin datos.
- Vehículos se prepara sola al actualizar: se añaden **solo los campos técnicos que falten** (combustible, potencia, cilindrada, plazas),
  detrás de los de identificación. Para otra app con matrícula: **Apps y campos → ⋯ → 🚗 Leer permiso / ficha técnica en esta app**.

## Clientes

El **solicitante es el cliente** (en Recados el campo se llama «Cliente»). La aplicación **Clientes** (nombre, teléfonos, email,
dirección, DNI/NIE/CIF, notas) guarda sus datos para no tener que escribirlos otra vez:

- Al **guardar un parte nuevo** se comprueba si el cliente ya existe por su **DNI, teléfono o nombre**. Solo si **no existe**
  se pregunta **«¿Guardar como cliente?»** y se guarda si se dice que sí. Si ya existe no se pregunta nada y no se duplica
  ni se cambia su ficha.
- El **DNI/NIE/CIF es único**: no se puede dar de alta (ni cambiar) un cliente con un DNI que ya tiene otro; el aviso dice quién lo tiene.
  La comprobación es por empresa. Los duplicados que ya hubiera no se borran solos: se ven buscando el DNI en Clientes.
- Al **rellenar un parte nuevo**, al escribir el **nombre, el teléfono o el DNI** salen los clientes guardados y, al elegir uno,
  se rellenan todos sus datos.

Se configura en Apps y campos → Recados → «👤 Guardar clientes automáticamente» (vale para cualquier aplicación).

## Cambios en bloque y cambio de empresa

- **Selección múltiple** en los listados → **«✎ Cambiar un dato»**: pone el mismo valor en todos (operador, tipo de vehículo, estado…).
  No se ofrecen los datos únicos de cada registro (matrícula, bastidor, nº de línea, SIM) ni el título. Queda en el historial de cada uno.
- **«⇆ Otra empresa»** en la ficha: pasa el registro (con sus apartados e historial) a otra empresa y centro; allí recibe su Nº.

## Campos de otras aplicaciones (sin duplicar datos)

En **Apps y campos → Nuevo campo**, el tipo **«Registro de otra aplicación»** enlaza con un registro de otra app
(por ejemplo, en Recados un campo «Vehículo» que apunta a Vehículos):

- Se elige la aplicación (también subapartados) y qué **datos suyos se muestran** (marca, modelo, centro de trabajo…).
- En el formulario se busca el registro (por matrícula, título o Nº) y debajo aparecen sus datos **en solo lectura y siempre
  actualizados**: solo se guarda la referencia, nunca una copia. «↗ Abrir» abre su ficha en otra pestaña.
- **Permisos**: solo se pueden enlazar registros que el usuario puede ver; quien no tenga acceso a la otra app solo ve su Nº
  (y puede seguir modificando el resto del registro sin perder el enlace).
- En listados, exportaciones, plantillas de correo e importación se usa el título del registro enlazado
  (al importar se puede poner la matrícula o el Nº).

## Panel del sistema (inicio del super admin)

Tarjetas que se actualizan cada 30 s y se pueden ocultar u ordenar (**⚙ Personalizar**): **base de datos** (tamaño,
versión, conexiones, registros, imágenes, auditoría, tablas más grandes), **servidor** (memoria, CPU y carga,
tiempo encendido, versiones), **disco** (espacio libre, carpeta de datos, copias), **usuarios conectados** (IP,
navegador, inicio, última actividad y caducidad; **Desconectar** una sesión o **todas** las de un usuario, cerrar
las inactivas de más de 24 h), **duración máxima de la sesión y cierre por inactividad**, **actividad de 24 h**
(accesos, fallidos, altas, cambios…) y **copias de seguridad** (última, avisos y «Hacer copia ahora»).

## Llamar con la centralita (Asterisk / FreePBX por AMI)

**Ajustes → 📞 Centralita**: IP, puerto AMI (5038), usuario y contraseña AMI (cifrada), contexto (FreePBX: `from-internal`), tipo de
extensión (PJSIP, SIP, IAX2 o Local), prefijo de línea exterior opcional, segundos que suena la extensión y si se permiten internacionales.
«Probar conexión» y «Llamada de prueba».

En la pantalla de acceso aparece **«📞 Usar mi extensión de la centralita»** (se recuerda en ese ordenador); también se puede cambiar
abajo en el menú («📞 Ext. 201»). Con extensión, **cualquier teléfono del ERP llama por la centralita**: suena la extensión y, al descolgar,
se marca el número (AMI `Originate`). Cada llamada queda en la auditoría.

**Número que ve el cliente**: por defecto la llamada sale *como la extensión* (se envían `AMPUSER` y `REALCALLERIDNUM`), y FreePBX /
Issabel aplican el DDI configurado en esa extensión (*Outbound CID*). Si una centralita no lo hace, en Ajustes se puede elegir
«Forzar un DDI por extensión» y escribir `extensión=DDI` (una por línea).

La extensión se comprueba en la centralita (al entrar y al cambiarla); si la centralita no responde, se deja pasar. En la centralita: usuario en `manager.conf` (FreePBX: *Asterisk Manager Users*) con permiso de escritura `originate`, y en `permit`
la IP del servidor del ERP.

## Autenticación RADIUS

En **Ajustes → Autenticación RADIUS**: servidor principal y secundario, puerto (1812), secreto compartido (cifrado),
NAS-Identifier, espera y reintentos, formato del usuario (email completo o la parte antes de la @) y, opcionalmente,
permitir la contraseña local si el servidor no responde. Botón **Probar** con un usuario real.
Se usa PAP con Message-Authenticator y se verifica la respuesta (protección BlastRADIUS); UDP saliente al puerto 1812.
En el servidor RADIUS hay que dar de alta el ERP como cliente (su IP y el mismo secreto).
Los usuarios siguen existiendo en el ERP (roles, centros); en su ficha se puede indicar un **Usuario RADIUS** distinto
o **«Siempre contraseña local»**. El **super admin** siempre puede entrar con su contraseña local.

## Enviar por correo (constructor de envío)

En **Apps y campos → 🎨 Diseñar formulario → ＋ Añadir botón → «Enviar por correo»** se monta el correo:
destinatarios (email de un campo y/o fijos), **copia (CC)**, asunto con `{campos}`, **aspecto** (profesional con el logo de la empresa,
los datos en una tabla y la firma; o texto sencillo), **saludo**, **qué datos se envían y en qué orden** (arrastrando; los vacíos se pueden
omitir), **despedida** y **PDF adjuntos**: el parte del registro, y **PDF fijos** subidos en el propio botón (condiciones, folleto…).

Con «Revisar antes de enviar», al pulsar el botón se abre una ventana para cambiar destinatarios, asunto y mensaje, marcar o desmarcar
adjuntos, **añadir otro PDF** desde el ordenador y ver **la vista previa** tal como llegará. El encabezado y la firma llevan **el centro de coste de quien lo envía** (nombre, código, dirección y los teléfonos, emails o webs que tenga el centro en sus campos); si no tiene centro asignado, el del registro. Las respuestas van al correo de quien lo envía,
y cada envío queda en el historial del registro.

## Imprimir e informes

**Informes numéricos.** Al crear un informe (Apps y campos → Informes, o «Imprimir → Elegir campos») se elige el tipo:

- **☰ Listado** (una fila por registro) con **Totales**: se marcan los campos numéricos a sumar (p. ej. Importe) y salen
  el subtotal de cada grupo y el total general.
- **∑ Resumen numérico**: qué calcular (suma, media, mínimo, máximo de un campo numérico y/o número de registros) y cómo agrupar:
  por **filas** (centro, una lista, o una fecha por día, semana, mes, trimestre o año) y, opcionalmente, por **columnas**
  (tabla cruzada, p. ej. *gastos por mes × categoría*), con fila de total.

Periodos: hoy, semana, este mes, **mes anterior**, **trimestre**, **este año**, **año anterior** o entre dos fechas.
Cada informe se puede **ver en pantalla (👁)**, imprimir, descargar en PDF o en **Excel** (CSV con coma decimal).

El botón **🖨 Imprimir ▾** de cada aplicación ofrece: la lista actual, **«Elegir campos a imprimir…»** (marcar y ordenar
campos, agrupar, apaisado, columnas en blanco y firma) y los **informes guardados**. El super admin los crea en
**Apps y campos → (app) → Informes** o desde «Guardar como informe…». Cada informe tiene campos y orden, agrupación
(p. ej. por grupo de trabajo, una hoja por grupo), campo de fecha y periodo por defecto (hoy, mañana, semana…),
solo abiertos, tabla o fichas, columnas en blanco para rellenar a mano y firma. Al lanzarlo se elige día/periodo,
grupo y centro, y se imprime o descarga en PDF. Recados trae **«Parte diario por grupo»** (citas de hoy).

**Condiciones (filtros avanzados).** En **⚲ Filtros** de cada listado y al lanzar cualquier informe se añaden condiciones
«campo · condición · valor» que se cumplen todas a la vez: *es / no es / es uno de*, *contiene*, *incluye / no incluye*
(listas de varias opciones), *desde / hasta*, **edad mínima / máxima** (sobre una fecha de nacimiento), *mayor / menor que*,
*vacío / con valor*. También por la **comunidad autónoma de la casa** (se pone en Administración → Casas) y por los datos de un **subapartado**
(p. ej. *Curso clínico › Adicciones incluye Cocaína*), solo si el usuario puede ver ese subapartado. El super admin puede
**guardar las condiciones en el informe**. Los resúmenes se agrupan además por **edad por tramos**, **comunidad autónoma**,
listas de varias opciones (cada valor cuenta) y datos de un subapartado (la consulta de datos sensibles queda en la auditoría).

## Programa de fichas (Asociación Reto)

Aplicaciones **Pre-ingresos** y **Fichas** con sus subapartados (Incidencias, Autorizados, Curso clínico, Jurídico,
**Tratamientos** y **Administraciones de medicación**), roles propios (Acogida, Sanitario, Jurídico, Consulta, **Medicación**)
y plantillas PDF (normas, baja voluntaria, autorización, pertenencias). Se instala y actualiza solo al arrancar.

- **Casas** (Administración → 🏠 Casas, como Grupos de trabajo y Centros): cada casa se asigna a un centro y lleva su
  **comunidad autónoma**, dirección y estado (abierta / cerrada). El formulario de la ficha solo ofrece las casas abiertas del
  centro; al renombrar una casa se actualizan los registros. Los filtros, informes y paneles «por comunidad» usan la de la casa.
- **Datos maestros**: *Municipios* del INE
  por provincia (combo: se escribe y se elige) y *Medicamentos* (vademécum de la AEMPS, actualizable con «⬇ Actualizar desde la AEMPS»).
- Teléfonos (también de padre, madre y contacto) son campos de teléfono; la **edad** se calcula sola de la fecha de nacimiento.
- **Expediente de la persona**: la ficha guarda solo lo que no cambia (datos personales, contacto y familia, datos
  sociales). Cada vez que la persona entra en el programa es un **ingreso**, con sus datos (fecha, centro, casa, motivo, vía
  de acceso), sus normas y pertenencias y su baja (fecha, hora, cómo terminó, firmas). Al abrir la ficha se ve arriba la
  **cabecera del expediente**: situación, dónde está, desde cuándo y cuánto lleva, cuántos ingresos, una **línea de tiempo**
  y la tabla de ingresos y bajas. Desde ahí, **«Dar de baja»** abre el ingreso actual en la pestaña Baja con la fecha y la
  hora de hoy, y **«＋ Nuevo ingreso»** abre un formulario corto con lo que se suele repetir (motivo, vía de acceso…) ya
  rellenado. Todo se hace desde la ficha: no hay que dar de baja en dos sitios.
- Los ingresos se guardan en el subapartado **«Ingresos y bajas»** de Fichas, que es el historial del expediente: no tiene
  pestaña propia (se maneja dentro de cada ficha) y **no se puede desactivar**, porque sin él no funcionan «Dar ingreso»,
  «Dar de baja» ni el expediente. Su lista completa (todos los ingresos de todas las personas) y su importación se abren
  desde Fichas: «Exportar → Lista completa de ingresos y bajas» e «Importar → Ingresos y bajas».
- La situación, la casa y las fechas que se ven en la lista de fichas salen **solas del ingreso actual** y no se pueden
  escribir en la ficha. «Dar ingreso» desde el pre-ingreso crea la ficha (o reutiliza la de su DNI) y abre su ingreso; no se
  puede dar otro mientras siga dentro. Un traslado aceptado da de baja el ingreso del origen («Traslado») y abre otro en el
  destino, sin casa: allí se le asigna.
- **Buscar a una persona**: el buscador de la lista busca por nombre y apellidos, DNI/NIE/pasaporte (escrito de cualquier
  forma), Nº o teléfono; la lista muestra cuántos **ingresos** tiene cada uno. Al crear una ficha a mano, en cuanto se escribe
  el nombre y el apellido o el documento aparece **«Ya constan personas parecidas»** con su último ingreso y su baja, y se le
  puede **dar un nuevo ingreso** en su expediente en vez de duplicarla. Una ficha nueva abre a continuación su primer ingreso.
- Al importar desde Excel, los ingresos y bajas van en la hoja **«Ingresos y bajas»** (la columna «Fichas» con el DNI o el Nº).
- **Permisos por casa**: en Usuarios, cada acceso es empresa › centro › **casa** (opcional) › rol. Con una casa, la persona
  solo ve y gestiona las fichas de esa casa y sus apartados (incidencias, curso clínico…); el formulario solo le ofrece su
  casa (una ficha nueva nace en ella) y no puede llevar a nadie a otra casa desde su ingreso. Si se renombra la casa, el permiso la sigue. En los pre-ingresos vale para su centro.
- **Importar**: un mismo Excel puede traer varias hojas (se usa la que se llama como la aplicación, p. ej. «Fichas» o
  «Incidencias»). En los apartados, la columna «Fichas» puede ser el **DNI/NIE** de la persona (también vale su Nº).
- **Traslado entre sedes** como en vehículos: el centro de destino lo acepta y le asigna su casa. Las fichas no se pasan a otra empresa.
- **Tratamientos**: medicamento del vademécum, dosis, pauta y vía; **administraciones**: cuándo, si se administró y quién.
- El aviso «ya consta en Fichas» del pre-ingreso funciona con el nombre, el Nº y el **DNI escrito de cualquier forma**.
- Al vincular la ficha en un pre-ingreso se ve su **último ingreso y su baja** y se **recuperan sus datos personales** en los
  campos vacíos; la fecha, el centro y la casa del nuevo ingreso no se recuperan. Los datos vacíos del pre-ingreso nunca borran los de la ficha.
- Informes incluidos: por centro, por casa, mujeres, 65 años o más, extranjeros y resúmenes por nacionalidad, edad y sexo,
  centro y estado, comunidad, casa y consumos.

## Grupos de trabajo por sede

**Super admin → Grupos de trabajo**: cada grupo pertenece a una sede (centro) y tiene código, nombre, notas y estado,
con papelera, auditoría y copia de seguridad como el resto. Sus campos adicionales se crean sin programar en
**Apps y campos → Datos maestros → Grupos de trabajo** (igual que en Empresas y Centros).

Sirven para **asignar trabajos**: el tipo de campo **«Grupo de trabajo»** (Recados ya lo trae) solo ofrece los grupos
de la sede del registro; los **miembros** del grupo ven esos trabajos en **«Míos»** y en el resumen de Inicio.
Se puede filtrar por grupo, aparece en la impresión y en la exportación, y al importar se acepta el código o el nombre.

## Accesibilidad (usuarios invidentes o con baja visión)

Solo para los usuarios marcados en **Usuarios → ♿ Usuario invidente (modo accesible)**; el resto ve la aplicación igual que siempre.
La pantalla de acceso es accesible para todos (aún no se sabe quién entra).

- Compatible con lectores de pantalla: NVDA, JAWS, Narrador, VoiceOver (Mac/iPhone) y TalkBack (Android).
- Todo se maneja con teclado: «Saltar al contenido» con el primer Tab, foco visible, Esc cierra ventanas y menús,
  flechas en los menús desplegables, el foco queda atrapado en la ventana abierta y vuelve a su sitio al cerrarla.
- Campos con su etiqueta, obligatorios y ayudas anunciados; botones de solo icono con nombre; avisos y errores leídos en voz alta;
  número de resultados anunciado al buscar o filtrar; tablas con título, columnas ordenables con Intro y botón «Abrir» por fila.
- Firma sin dibujar: «Firmar escribiendo el nombre». Columnas reordenables con ▲ ▼ además de arrastrar.
- Menú de usuario → **♿ Accesibilidad**: tamaño de texto (hasta 150 %), alto contraste, subrayar enlaces y quitar animaciones
  (se guarda en cada navegador). El código está en `public/js/a11y.js` y se aplica solo a las pantallas nuevas.

### Asistente por voz («Recoger · Recados»)

Para los usuarios marcados como invidentes aparece en el menú **📞 Recoger · Recados**: una pregunta cada vez,
leída en voz alta por el navegador: todos los campos en el orden del formulario, menos firmas, imágenes y contraseñas.
Se contesta escribiendo o dictando (dictado de Windows: tecla Windows + H; botón 🎤 solo con HTTPS) y se pulsa Intro.
Entiende fechas como «hoy», «mañana», «el lunes», «dentro de 3 días» o «15 de diciembre»; repite teléfono y email
cifra a cifra; Esc vuelve atrás, F2 repite la pregunta; al final lee un resumen (un número corrige ese dato) e Intro guarda.
Qué campos pregunta cada app se configura en **Apps y campos → Propiedades → Asistente por voz**.
Si el usuario ya usa NVDA/JAWS, puede desmarcar «Leer en voz alta» para que no hablen los dos a la vez.

## Estructura

```
server/
  index.js        arranque, login, sesiones, enlaces compartidos
  db.js           conexión a MariaDB (pool, transacciones) y esquema
  auth.js         sesiones y motor de permisos (rol × app × centro)
  fields.js       tipos de campo, validación y conversión
  routes/records.js  registros, papelera, historial, contraseñas, import/export
  routes/admin.js    panel de super admin y auditoría
  seed.js         datos iniciales (apps, campos, roles)
  storage.js      almacén de archivos (disco, SMB/NFS, SFTP, FTP, S3) por huella SHA-256
  dump.js         copias y traslados por flujo
  migrate.js      llevar la aplicación a otro servidor
  ocr.js, mrz.js  lector de documentos (cliente del servicio local) y banda MRZ con sus controles
  factura.js      datos de una factura (QR Veri*Factu/TicketBAI, NIF, importes); proveedores.js: app Proveedores
  sanitaria.js    datos de la tarjeta sanitaria (CIP, código SNS, nº de la Seguridad Social, TSE)
  vehiculo.js     datos del permiso de circulación / ficha técnica (códigos UE, bastidor, matrícula)
ocr/servicio.py   servicio local de lectura (OpenCV + PP-OCRv6 en ONNX + PDFium), solo en 127.0.0.1
deploy/
  instalar.sh, actualizar.sh   instalación y actualización en Ubuntu
  mariadb-ajustes.sh           MariaDB según la RAM y el disco
  almacen-sistema.sh           montaje de carpetas de red (cola + erp-almacen.path)
  almacen-montar.js            ayudante de montaje (root, valida cada dato)
  copia-completa.sh            base de datos + claves + archivos en un .tar
  restaurar.sh                 recuperar una copia (.tar, .sql.gz o .json.gz)
  github-clave.sh              clave de despliegue para actualizar desde GitHub
  ocr-instalar.sh              lector de documentos con la cámara (opcional)
scripts/restaurar.js           restaura una copia de la aplicación desde la consola
public/           frontend (HTML + JS sin compilación)
test/api.test.js  pruebas de integración (contra MariaDB)
test/mrz.test.js, test/factura.test.js  banda MRZ y facturas (sin base de datos)
docker-compose.yml  MariaDB + aplicación
```
