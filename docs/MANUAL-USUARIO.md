# Manual de usuario del ERP

Guía para el trabajo diario con el ERP: entrar, moverse por el menú, buscar, trabajar con los listados y las fichas,
los avisos, las comunicaciones y el programa de fichas de personas. No hace falta leerla entera: cada apartado se
entiende solo.

> **Sobre las pantallas.** Son capturas reales con datos inventados («Asociación Ejemplo», usuaria Ana López).
> En tu instalación cambiarán el nombre, los colores, el logotipo y, sobre todo, **las aplicaciones y los botones
> que ves**, porque dependen de los permisos de tu usuario. Si falta algo de lo que aquí se cuenta, pídeselo a
> quien administra el ERP.

**Índice**

1. [Entrar y salir](#1-entrar-y-salir)
2. [La pantalla de inicio y el menú](#2-la-pantalla-de-inicio-y-el-menú)
3. [Buscar en todo (Ctrl+K)](#3-buscar-en-todo-ctrlk)
4. [Los listados](#4-los-listados)
5. [Otras vistas: tablero, calendario y estadísticas](#5-otras-vistas-tablero-calendario-y-estadísticas)
6. [Abrir y editar un registro](#6-abrir-y-editar-un-registro)
7. [Crear un registro](#7-crear-un-registro)
8. [Trabajar con varios registros a la vez](#8-trabajar-con-varios-registros-a-la-vez)
9. [Exportar e imprimir](#9-exportar-e-imprimir)
10. [Avisos, vencimientos y traspasos](#10-avisos-vencimientos-y-traspasos)
11. [Comunicaciones (chat)](#11-comunicaciones-chat)
12. [El programa de fichas](#12-el-programa-de-fichas)
13. [El TPV (punto de venta)](#13-el-tpv-punto-de-venta)
14. [Mi cuenta: perfil, contraseña y verificación en dos pasos](#14-mi-cuenta-perfil-contraseña-y-verificación-en-dos-pasos)
15. [En el móvil y sin conexión](#15-en-el-móvil-y-sin-conexión)
16. [Preguntas frecuentes](#16-preguntas-frecuentes)

---

## 1. Entrar y salir

Abre el navegador (Chrome, Edge o Firefox) y escribe la dirección que te hayan dado, por ejemplo
`http://192.168.0.201` o `https://erp.miasociacion.org`.

![Pantalla de acceso](img/manual-usuario/u01-acceso.png)

1. Escribe tu **correo** (o tu nombre de usuario, si te lo han dado así) y tu **contraseña**.
2. Pulsa **Entrar**.

- **La primera vez** te pedirá que cambies la contraseña que te dieron por una tuya (mínimo 8 caracteres).
- Si tienes activada la **verificación en dos pasos**, después te pedirá el código de 6 cifras de la app del móvil
  (ver el [apartado 14](#14-mi-cuenta-perfil-contraseña-y-verificación-en-dos-pasos)).
- Si fallas la contraseña varias veces seguidas, el acceso se bloquea un rato. Espera o avisa a quien administra el ERP.
- **¿Has olvidado la contraseña?** No hay botón para recuperarla: pide a quien administra el ERP que te ponga una
  nueva. Nadie (tampoco el administrador) puede ver la tuya.

### Entrar con la cuenta del dominio (Windows)

Si el administrador lo ha activado, entras con el **mismo usuario y contraseña que en Windows**: escribe tu usuario
(`ana.lopez`), `DOMINIO\ana.lopez` o tu correo. La contraseña se cambia en Windows, no en el ERP. Solo pueden entrar
las personas del grupo que haya elegido el administrador; la primera vez, el ERP te da de alta solo.

### Entrar desde fuera de la oficina

Desde la oficina o con la VPN se entra como siempre. Desde fuera (en casa, con los datos del móvil…), si el
administrador lo ha configurado así, el ERP solo deja entrar desde **dispositivos de confianza**. La primera vez verás
esta pantalla:

![Conexión desde fuera](img/manual-usuario/u60-fuera-codigo.png)

Tienes dos formas de que tu ordenador o tu móvil pase a ser de confianza:

- **Con un código del administrador**: escríbelo (o abre el enlace que te haya mandado), pon un nombre al dispositivo
  («Portátil de casa») y pulsa **🔐 Hacer de confianza este dispositivo**. El código sirve una vez y caduca.
- **Pidiendo acceso**: pulsa **No tengo código: pedir acceso**, escribe tu usuario y contraseña del ERP y, si quieres,
  el motivo. Cuando el administrador lo apruebe te llegará un aviso; pulsa **Comprobar ahora** (o espera: la
  pantalla lo comprueba sola) y ya podrás entrar. A los administradores les llega también por correo, con un enlace
  para aprobarlo sin entrar en el ERP, así que no hace falta que estén en la oficina.

![Pedir acceso](img/manual-usuario/u61-fuera-pedir.png)

Un dispositivo de confianza es **solo tuyo**: otra persona no puede entrar con él. Si borras los datos del navegador
o usas otro navegador, tendrás que volver a pedirlo. Desde algunos países puede que no se pueda entrar: si vas a
viajar, avísalo antes al administrador.

### Enlaces activos (super administrador)

En **Seguridad › Enlaces activos** están, en un solo sitio, todos los enlaces y claves que dan acceso a datos del ERP
sin entrar con usuario y contraseña, para quitar los que ya no hagan falta:

- **🔗 Contraseñas enviadas**: los enlaces de «Enviar contraseña» que aún no han caducado ni se han gastado (de qué
  ficha y qué contraseña, quién lo envió, cuántas veces se ha abierto y cuándo caduca). **Quitar** lo anula al
  momento; **Quitar todos** los anula todos.
- **📱 Códigos QR**: las páginas públicas que se abren al escanear el QR de una ficha (pegatinas de vehículos,
  partes…), con aviso de las que no piden el código de 6 cifras. **Anular** deja la ficha sin página pública: el QR
  impreso ya no abre nada y la ficha sale de la lista. **Anular todos** anula todos o, si has buscado, solo los que
  salen en la búsqueda. Para volver a usarlo, abre la ficha: en el campo del QR pone **⛔ Anulado**; pulsa **🔄 Activar
  con un código nuevo** y guarda (habrá que imprimir el QR nuevo).
- **🔑 Códigos de acceso**: los códigos (y sus enlaces) para dar de alta un dispositivo de confianza que aún valen, con
  **Anular** y **Anular todos** (los dispositivos que ya son de confianza no se tocan).
- **🧩 Claves de API**: las claves con las que entran otros programas. **Revocar** la deja sin acceso.

Cada fila tiene **Abrir** para ir a la ficha. Todo queda anotado en la auditoría.

**Para salir**, pulsa la puerta roja 🚪 que hay abajo a la izquierda, junto a tu nombre. Hazlo siempre en
ordenadores compartidos. La sesión caduca pasado un tiempo (y, si el administrador lo ha configurado, también tras un rato sin usarla).

---

## 2. La pantalla de inicio y el menú

![Pantalla de inicio](img/manual-usuario/u02-inicio.png)

**El menú de la izquierda** tiene:

- arriba, el nombre del ERP y la **empresa** en la que estás. Si trabajas en varias, pulsa sobre ella para cambiar;
- **Buscar…** (o la tecla **Ctrl+K**): busca en todas las aplicaciones a la vez;
- **Inicio**, **Avisos** y **Comunicaciones**; el número de la derecha indica cuántos tienes pendientes;
- **Aplicaciones**: las que puedes usar, con el número de registros de cada una;
- abajo, **tu nombre**, el botón **⋯** (tu cuenta) y la puerta para salir.

La flecha **«** de arriba pliega el menú para dejar más sitio.

El aspecto es el estilo **Verde** (menú verde oscuro, fondo crema y títulos con letra de imprenta). El super
administrador puede volver al **Clásico** (blanco y morado, el de antes) en **Ajustes › General › Estilo de la
interfaz**; cambia para todos. Con **⋯ › Tema claro / oscuro** cada uno elige además el modo oscuro.

**La pantalla de inicio** muestra tarjetas con un resumen: personas en programa, ingresos del mes, avisos, últimos
registros… A la izquierda tienes el **índice** del inicio (cada programa y cada panel, con su número): pulsa uno y la
pantalla baja hasta él. Pulsa en el enlace de cada tarjeta para ir a los datos. Con **✎ Personalizar** eliges qué
tarjetas quieres ver y en qué orden; ese diseño es solo tuyo. Las ventas del TPV tienen su propio panel
(**🛒 Ventas del TPV**, ver [apartado 13](#13-el-tpv-punto-de-venta)).

### Personalizar el inicio

Pulsa **✎ Personalizar** (arriba a la derecha). Aparece una barra con **＋ Añadir panel**, **⋯** (restablecer el
inicio por defecto) y **✔ Listo**. Cada panel lleva arriba:

- el **asa** ⠿: arrástrala para ponerlo en otro sitio;
- el **tamaño**: ¼ (un cuarto de fila), ½ (media fila) o 1 (la fila entera);
- el **engranaje**: qué muestra el panel;
- **⋯**: moverlo antes o después (sin arrastrar) y quitarlo del inicio.

Los cambios se guardan solos. Pulsa **✔ Listo** al terminar.

La casilla **Títulos por programa** de la barra pone el nombre del programa (Vehículos, TPV…) encima de sus
paneles. Cada título empieza una fila nueva, así que un panel solo de un programa ocupa su fila aunque sea pequeño.
Desmárcala para que todos los paneles vayan seguidos, unos al lado de otros.

![Personalizar el inicio](img/manual-usuario/u62-inicio-personalizar.png)

**＋ Añadir panel** abre una galería: arriba, los tipos de panel (totales de una aplicación, lista de registros,
próximos vencimientos, nota…); debajo, paneles **listos para añadir** de tus programas, que se añaden con un clic.

![Añadir un panel](img/manual-usuario/u63-inicio-anadir-panel.png)

Al crear o configurar un panel, a la derecha se ve una **vista previa** con tus datos de ahora, que cambia a medida
que eliges la aplicación, qué calcular, las condiciones, el tamaño o el color.

Si repartes el total (por centro, por casa, por caja…), en **Gráfico** eliges cómo se dibuja:

- **Barras**: una fila por grupo, con su valor y su porcentaje del total;
- **Circular**: un anillo con cada grupo en un color, el porcentaje del mayor en el centro y la leyenda debajo
  (o al lado, si el panel es ancho); los grupos pequeños se juntan en «Otros»;
- **Columnas**: una columna por grupo, útil para comparar o para ver las horas y los días del TPV en orden.

![Configurar un panel con vista previa](img/manual-usuario/u64-inicio-configurar-panel.png)

### El menú de tu cuenta

Pulsa **⋯** junto a tu nombre:

![Menú de la cuenta](img/manual-usuario/u03-menu-cuenta.png)

| Opción | Para qué sirve |
|---|---|
| **Mi perfil y contraseña** | Cambiar tu nombre, teléfono y contraseña ([apartado 14](#14-mi-cuenta-perfil-contraseña-y-verificación-en-dos-pasos)) |
| **Verificación en dos pasos** | Proteger tu cuenta con un código del móvil |
| **Avisos en el escritorio** | Activar o desactivar los avisos de Windows cuando llega un mensaje o un aviso ([apartado 10](#10-avisos-vencimientos-y-traspasos)) |
| **Tema claro / oscuro** | Cambiar los colores de la pantalla. Se recuerda en ese navegador |
| **Tamaño de la letra** | Elegir entre Más pequeña, Pequeña, Normal, Grande y Más grande. Se ve al momento, solo te afecta a ti y se guarda en tu cuenta: lo verás igual en cualquier ordenador |
| **Atajos de teclado** | Ver las teclas que ahorran clics (también con la tecla **?**). Mira el [apartado 7](#7-crear-un-registro) |
| **Volver a mostrar los avisos ocultos** | Recuperar los mensajes de ayuda que marcaste como «no volver a mostrar» |
| **Cerrar sesión** | Salir |

---

## 3. Buscar en todo (Ctrl+K)

Pulsa **Ctrl+K** (o **Buscar…** en el menú) y escribe lo que busques: un nombre, un DNI, una matrícula, un número
de registro, un teléfono…

![Búsqueda global](img/manual-usuario/u04-buscar.png)

- Los resultados salen agrupados por aplicación, con su número, su estado y su centro.
- Muévete con las flechas **↑ ↓** y pulsa **Intro** para abrir, o haz clic.
- Solo aparecen registros que tienes permiso para ver.

---

## 4. Los listados

Al pulsar una aplicación del menú ves su listado. Como ejemplo, **Vehículos**:

![Listado de vehículos](img/manual-usuario/u05-listado.png)

De arriba abajo:

- **Pestañas de la aplicación** (Vehículos, Documentos, Revisiones, Siniestros). La primera es el listado
  principal; las demás muestran juntos los **subapartados** de todos los registros (por ejemplo, todas las
  revisiones de todos los vehículos).
- **Buscar…**: filtra el listado mientras escribes.
- **Todos los centros**: muestra solo los registros de un centro.
- **Abiertos / Cerrados / Todos** y **👤 Míos** (en las aplicaciones que los tienen, como Recados): los pendientes,
  los terminados, o solo los que tienes asignados.
- **Filtros**: condiciones más detalladas (ver abajo).
- **Ver papelera**: muestra los registros borrados (si tienes permiso).
- **Lista / Tablero / Estadísticas / Calendario**: formas de ver los mismos datos
  ([apartado 5](#5-otras-vistas-tablero-calendario-y-estadísticas)).
- **Columnas**: qué columnas se ven y en qué orden.
- Arriba a la derecha: **Importar**, **Exportar**, **Imprimir** y **+ Nuevo**.

En la tabla:

- **Haz clic en una fila** para abrir el registro.
- **Pulsa el título de una columna** para ordenar por ella (otra vez, para invertir el orden).
- Las casillas de la izquierda sirven para [seleccionar varios](#8-trabajar-con-varios-registros-a-la-vez).
- La papelera 🗑 de la derecha borra el registro (va a la papelera, se puede recuperar).
- Abajo: cuántos registros hay, cuántos se ven por página y las flechas para pasar de página.

### Filtros

![Filtros](img/manual-usuario/u06-filtros.png)

Elige los valores que quieras (por ejemplo, **Prioridad: Alta**) y pulsa **Aplicar**. Las fechas permiten rangos
(«próximos 30 días», «este mes», entre dos fechas…). En **Más condiciones → Añadir condición** puedes combinar
cualquier campo: «Nacionalidad no es España», «Fecha de nacimiento, edad mínima 65»… **Limpiar** quita todos los
filtros. Mientras hay un filtro puesto, el botón **Filtros** aparece marcado.

Si trabajas en varias empresas, **🏢 Todas mis empresas** muestra los registros de todas a la vez. El filtro de centro
ofrece entonces los centros de todas tus empresas. Una sede que está en varias empresas con el mismo **código** o el
mismo **nombre** (por ejemplo «Santander») sale una sola vez, con «(2 empresas)», y muestra los registros de esa sede en
todas ellas.

### Columnas

![Columnas visibles](img/manual-usuario/u07-columnas.png)

Marca las columnas que quieres ver y **arrástralas** por el asa ⋮⋮ para cambiar el orden. **Restablecer** vuelve
al diseño original. Este diseño se guarda para tu usuario: lo verás igual en cualquier ordenador.

---

## 5. Otras vistas: tablero, calendario y estadísticas

### Proveedores: cifras y tarjetas

**Proveedores** se abre con cuatro cifras arriba: cuántos proveedores hay, cuántos documentos han llegado
este mes, lo **facturado este año** (la suma de sus facturas) y los documentos del correo **por revisar** (púlsala
para ir a revisarlos). Debajo, cada proveedor es una **tarjeta** con su CIF, su contacto y cuántos documentos tiene, cuál
fue el último y lo que te ha facturado este año. Pulsa una tarjeta para abrir su ficha. Si prefieres la tabla, elige
**☰ Lista** (se recuerda mientras no cierres la pestaña).

Los proveedores son **comunes a todas tus empresas**: cada proveedor tiene una sola ficha y la ves desde cualquier
empresa, así que si cambia su teléfono o su cuenta lo corriges una vez. Lo de cada empresa sigue separado: sus
**documentos** (facturas, albaranes…), sus gastos y las cifras de arriba son solo los de la empresa en la que estás. El
mismo CIF no se puede dar de alta dos veces. Si eres super admin y el programa ve fichas que parecen el mismo proveedor
(el mismo nombre sin CIF, o el mismo CIF con otro nombre), aparece el aviso **👯 Posibles repetidos**: pulsa
**Revisar**, marca la ficha que se queda y pulsa **Juntar** (sus datos, documentos y enlaces pasan a la que se queda), o
**No son el mismo**.

**Gastos** se ve igual: arriba lo **gastado este mes** (y si es más o menos que el mes pasado), lo gastado **este año**, el
**IVA soportado** y el **proveedor** al que más has pagado este año. Cada gasto es una tarjeta con el proveedor, el número
de factura y la fecha, el importe, el concepto, la categoría y el IVA; **📎 factura** indica que lleva la factura adjunta y
**⚠ sin factura**, que falta.

### Tarjetas en Clientes, Vehículos, Líneas, Fibras, Recados, Fichas, Pre-ingresos y Credenciales

Estas aplicaciones también se abren como **tarjetas** (pulsa **☰ Lista** si prefieres la tabla):

- **Clientes**: nombre, DNI o CIF, teléfonos, correo y dirección.
- **Vehículos**: la matrícula como una placa, la marca (con su logo) y el modelo, el estado, el conductor, el centro, el
  combustible y los kilómetros. Abajo, la **ITV**, el **seguro** y la tarjeta de transporte: en **rojo** si ya han
  vencido y en **ámbar** si vencen en menos de un mes.
- **Líneas**: el número, quién la tiene, su **extensión**, el operador, la tarifa y el terminal.
- **Fibras**: dónde está, la **velocidad**, la IP fija, el nombre de la wifi (la contraseña no se enseña), la cuota al
  mes y hasta cuándo dura la **permanencia** (en ámbar o rojo si se acaba o ya terminó).
- **Recados**: qué hay que hacer, su estado, el cliente, la dirección y el teléfono, quién lo lleva, la **prioridad** y la
  **fecha límite** (en rojo si ya pasó y en ámbar si está cerca, salvo los hechos o cancelados) y la cita con el cliente.
- **Fichas**: la **foto**, el nombre y los apellidos, el documento y la edad, el estado (En programa, Voluntario, Baja),
  la casa y el centro, la fecha de ingreso (y cuántos días hace), el teléfono y cuántos ingresos lleva.
- **Pre-ingresos**: el nombre y los apellidos, el documento y la edad, el estado, la fecha de la solicitud (y cuántos
  días lleva esperando), el teléfono, quién lo deriva, el centro y la casa asignados, la fecha de ingreso, si **ya estuvo
  antes** y cuántos documentos tiene. El problema y la situación no salen en la tarjeta: se ven al abrirla.
- **Credenciales**: el servicio, la categoría y la web (con **↗ Abrir** para ir directamente), el usuario, el correo, el
  responsable y la **caducidad** (en rojo si ya caducó, en ámbar si caduca en un mes). La contraseña nunca sale en la
  tarjeta: ábrela para verla o copiarla.

### Tablero

Muestra los registros como tarjetas en columnas según su estado (Pendiente, En curso…). **Arrastra una tarjeta a
otra columna** para cambiarle el estado (o usa el botón ⇄ de la tarjeta). Cada cambio queda en el historial. Las
tarjetas con fecha límite cercana o pasada se marcan en naranja.

![Vista de tablero](img/manual-usuario/u08-tablero.png)

### Calendario

Coloca cada registro en el día de una de sus fechas. En **Fecha** eliges cuál (fecha límite, cita…) y en
**Color**, qué dato decide el color. **Mes / Semana / Día** cambian la escala; **Hoy** y las flechas, el periodo.
Pulsa un registro para abrirlo.

![Vista de calendario](img/manual-usuario/u09-calendario.png)

### Estadísticas

Cifras y gráficos de los registros que cumplen los filtros puestos: totales, altas por mes, reparto por estado,
por persona asignada, por grupo… **Pulsa una barra** para ver esos registros, y **Ver tabla** para ver los números
en una tabla.

![Vista de estadísticas](img/manual-usuario/u10-estadisticas.png)

---

## 6. Abrir y editar un registro

Al hacer clic en una fila se abre la ficha del registro:

![Ficha de un vehículo](img/manual-usuario/u11-registro.png)

- Arriba: el **número** del registro (Nº 1000), su título y su estado.
- **Pestañas**: **Datos** y, debajo, los subapartados (Documentos, Revisiones, Siniestros…), **Traspasos** e
  **Historial**. Si no caben todas, las últimas pasan a **Más (n)**, a la derecha.
- **⤢ Pantalla completa** (arriba a la derecha, junto a ✕): la ficha ocupa toda la pantalla; **⤡** la devuelve a
  su tamaño. Se recuerda para cada aplicación; las fichas de personas se abren a pantalla completa de entrada.
- Los datos están agrupados en secciones. Los campos con **\*** son obligatorios.
- Abajo: **Imprimir**, **PDF**, **⋯** (más acciones: **Pasar a otra empresa** y **Enviar a la papelera**),
  **Cancelar** y **Guardar**. Borrar está dentro de **⋯** para no pulsarlo sin querer.

Cambia lo que necesites y pulsa **Guardar**. Si cierras sin guardar, el ERP te avisa. Si otra persona ha cambiado
el mismo registro mientras lo tenías abierto, también te avisará para que no se pierdan sus cambios.

**Ayudas al escribir**: los teléfonos, DNI/NIE, CIF, IBAN y matrículas se comprueban al escribirlos; los importes y
kilómetros se ven con separador de miles (`125.300`, `18.450,50 €`); los campos de fecha abren un calendario.
En los campos de **fecha y hora** (por ejemplo, una cita) la **hora es opcional**: si solo pones la fecha, se guarda
la fecha sin hora.

**Si algo está mal escrito, no se guarda nada**: una fecha que no existe (31/02, mes 13), una hora mal puesta
(«10» en vez de «10:00»), un DNI o un IBAN con el control mal… El ERP te dice qué campo está mal, te lleva a él y
el formulario se queda abierto para que lo corrijas. Solo cuando sale «Cambios guardados» está guardado.

**✥ Mover campos** te deja reordenar los campos del formulario a tu gusto (solo para ti).

### Subapartados

Las pestañas como **Revisiones** son listas que cuelgan del registro: cada revisión, documento o siniestro es una
línea con sus propios datos y adjuntos. Pulsa **+ Nuevo** dentro de la pestaña para añadir una, o haz clic en una
línea para abrirla.

![Subapartado Revisiones](img/manual-usuario/u12-subapartado.png)

En **Revisiones** del vehículo, la vista **Historial** tiene aspecto de taller:

- Arriba, el **plan de mantenimiento**: la próxima revisión (fecha y kilómetros) con un semáforo —verde **Al día**,
  naranja **Revisión próxima** (falta un mes o menos de 1.500 km), rojo **Revisión vencida**—, cuánto falta, una barra
  de avance desde la última revisión y lo que toca revisar. A la derecha, los kilómetros actuales, el número de
  intervenciones, el coste total, el coste por cada 1.000 km y la fecha del último servicio.
- Debajo, cada revisión como una **orden de trabajo** (OT Nº…): fecha, kilómetros del cuentakilómetros, tipo
  (mantenimiento, avería…), lo que se revisó o cambió marcado con ✓, el taller, el importe y la próxima prevista.

Pulsa una orden para abrirla. **☰ Lista** vuelve a la tabla de siempre.

![Revisiones con aspecto de taller](img/manual-usuario/u54-revisiones-taller.png)

Al abrir o crear una revisión, el formulario es una **orden de trabajo**:

- Arriba, la **cabecera**: el número de orden (OT Nº…), la matrícula, la marca y el modelo, los kilómetros del vehículo
  y la revisión anterior. Si en la anterior se dejó apuntado qué tocaba revisar, sale en **«Tocaba en esta revisión»**;
  **✓ Marcar todo como hecho** lo marca de una vez en «Revisado / cambiado».
- Los **kilómetros** se escriben en un recuadro tipo cuentakilómetros. Si son menos que en la revisión anterior, sale
  un aviso para que los compruebes (se puede guardar igual).
- Lo **revisado o cambiado** es una lista de casillas: verde lo hecho; en «A revisar en la próxima», naranja.
- En **Próxima revisión**, los botones **+10 mil… +30 mil** ponen los km de esta revisión más esa cantidad, y
  **+6 meses / +1 año / +2 años** ponen la fecha a partir de la de esta revisión.

![Revisión como orden de trabajo](img/manual-usuario/u55-revision-orden-trabajo.png)

### Pegatina con código QR del vehículo (km que envía el conductor)

En lugar de la tarjeta de «próxima revisión», cada vehículo tiene su **Código QR (pegatina)** (en **Estado y
ubicación**, junto a los kilómetros).

1. En la ficha del vehículo, pulsa **🖨 Pegatina**. Sale una pegatina de 85 × 55 mm con la próxima revisión (fecha,
   km y lo que toca), la matrícula y el QR. Pégala en el vehículo (parabrisas, puerta…).
2. Quien conduce la escanea con el móvil, **sin entrar en el ERP**. Ve la próxima revisión con su semáforo y cuánto
   falta, y puede escribir los **kilómetros** del cuentakilómetros, su nombre y un comentario (por ejemplo, «se
   enciende el testigo de aceite»). Al enviarlo ve cuánto le falta con esos km. **No deja enviar menos kilómetros de
   los que ya tenía** el vehículo (en la ficha o en su última revisión).
3. **No se cambia nada todavía.** A quien puede editar ese vehículo en su centro (el taller) le llega un aviso 🔔
   «Dato por confirmar: matrícula». Con **📲 Revisar** (en el aviso o en el recuadro naranja de arriba de la ficha)
   ve los km que hay ahora y los enviados, y avisa si son menos que los actuales o es un salto muy grande.
4. **✔ Aceptar** los guarda en el vehículo (puedes corregir el número antes). Tampoco deja guardar menos km de los que
   tiene ahora (por ejemplo, si mientras tanto se apuntaron más en una revisión): corrígelo o recházalo. **✕ Rechazar** los descarta (puedes
   poner por qué). Queda apuntado en el historial del vehículo quién lo confirmó.

Si se vuelve a imprimir la pegatina después de una revisión, sale con la próxima nueva. **🔄 Nuevo código** invalida
el QR anterior (por ejemplo, si se vende el vehículo).

![Lo que ve el conductor al escanear la pegatina](img/manual-usuario/u56-qr-vehiculo-movil.png)

![El taller revisa los km enviados desde el aviso](img/manual-usuario/u57-qr-revisar-km.png)

![Pegatina del vehículo](img/manual-usuario/u58-qr-pegatina.png)

En otras aplicaciones, el administrador puede elegir en el campo **Código QR** qué datos puede enviar quien lo escanea
(**Administración › Aplicaciones › campo › 📲 Datos que puede enviar quien lo escanea**).

### Historial

La pestaña **Historial** muestra quién cambió qué y cuándo: el valor anterior (en rojo) y el nuevo (en verde).
No se puede modificar.

![Historial de cambios](img/manual-usuario/u13-historial.png)

### Cambiar de centro (traspasos)

Para pasar un registro a otro centro, elige el nuevo en **Centro de trabajo / coste** y pulsa **Guardar**. No se
cambia en el momento: se envía un **traspaso** que el centro de destino tiene que **aceptar** (ver
[apartado 10](#10-avisos-vencimientos-y-traspasos)). Mientras, sigue en tu centro. El apartado **Traspasos** muestra
los que ha tenido.

### Borrar y recuperar

En la ficha, **⋯ › Enviar a la papelera** envía el registro a la papelera; no se pierde. Para recuperarlo, en el listado marca **Ver papelera**,
pulsa **↩ Restaurar** en su fila (o selecciona varios y pulsa **↩ Restaurar** en la barra). Solo quien tiene permiso puede borrarlo definitivamente.

---

## 7. Crear un registro

Pulsa **+ Nuevo** en el listado. Se abre el formulario vacío:

![Nuevo recado](img/manual-usuario/u14-nuevo.png)

1. Comprueba el **centro** de arriba (sale el tuyo por defecto).
2. Rellena los campos; los marcados con **\*** son obligatorios.
3. Pulsa **Crear**.

El registro recibe su número automáticamente. Si falta algo obligatorio o un dato no es válido (un DNI mal escrito,
por ejemplo), el campo se marca en rojo y no se guarda hasta corregirlo.

En algunos documentos (DNI, facturas, multas, pólizas…) hay un botón para **leer el documento** con una foto o un
escaneo: rellena los campos solo. **Revisa siempre lo leído** con el documento delante.

**Importar** (arriba en el listado) sirve para dar de alta muchos registros de golpe desde una hoja de Excel o CSV.
Antes de guardar, el ERP muestra qué filas tienen errores.

### Fechas

Las fechas se escriben y se ven siempre como **día/mes/año** (15/03/2026), aunque el navegador esté en otro idioma.
Puedes escribirlas o pulsar el **📅** del campo para elegirlas en el calendario (la semana empieza en lunes):

![Calendario de un campo de fecha](img/manual-usuario/u14b-fecha.png)

Al escribir vale también:

| Escribes | Queda |
|---|---|
| `hoy`, `ayer`, `mañana`, `anteayer` | Esa fecha |
| `15` | El día 15 de este mes |
| `15/3` o `15-3` | El 15 de marzo de este año |
| `15/3/26`, `150326` o `15 de marzo de 2026` | 15/03/2026 |
| `+7` / `-7` | Dentro de 7 días / hace 7 días (`+2s` semanas, `+1m` meses) |
| `15/3 10:30` | En los campos con hora, el 15 de marzo a las 10:30 |

Con el cursor en una fecha, las flechas **↑** y **↓** suman o restan un día. Si la fecha no existe (por ejemplo,
31/2), el campo se marca en rojo.

### Borradores

Si cierras un formulario de **Nuevo** sin guardar (sin querer, con **Esc**, o porque se apagó el móvil), lo escrito
queda guardado **en ese navegador**. La próxima vez que pulses **+ Nuevo** en esa aplicación verás arriba:
«Tienes un alta sin guardar…». Pulsa **Recuperar** para seguir donde lo dejaste o **Descartar** para empezar de
cero.

![Aviso de borrador al pulsar Nuevo](img/manual-usuario/u14c-borrador.png)

Los borradores se borran solos al guardar, a los 7 días y al cerrar sesión. Las fotos, firmas y archivos
adjuntos no se guardan en el borrador: vuelve a añadirlos.

### Atajos de teclado

| Tecla | Qué hace |
|---|---|
| **N** | Nuevo registro (en un listado) |
| **F** | Escribir en el buscador del listado |
| **Ctrl+S** | Guardar la ficha abierta (o Crear, si es nueva) |
| **Esc** | Cerrar la ventana |
| **Ctrl+K** o **/** | Buscar en todo el ERP |
| **?** | Ver la lista de atajos |

Las letras no hacen nada mientras escribes en un campo. La tecla **?** (o **Atajos de teclado** en el menú de tu
cuenta) muestra esta lista:

![Atajos de teclado](img/manual-usuario/u14d-atajos.png)

---

## 8. Trabajar con varios registros a la vez

Marca las casillas de la izquierda (o la de la cabecera, para todos los de la página). Aparece una barra de acciones:

![Selección múltiple](img/manual-usuario/u15-seleccion.png)

| Acción | Qué hace |
|---|---|
| **A la papelera** | Borra los seleccionados (se pueden recuperar) |
| **Cambiar un dato** | Pone el mismo valor en un campo de todos (por ejemplo, asignarlos a una persona) |
| **Cambiar de centro** | Envía un traspaso de todos a otro centro |
| **Exportar selección** | Descarga solo esos registros |
| **Con plantilla** | Imprime los seleccionados con una plantilla PDF |
| **Quitar selección** | Desmarca todo |

Te pedirá confirmación antes de cambiar nada.

---

## 9. Exportar e imprimir

### Exportar

![Menú Exportar](img/manual-usuario/u16-exportar.png)

- **Excel (.xlsx), vista actual**: exactamente lo que ves, con las columnas visibles, la búsqueda, el centro y los
  filtros puestos. No incluye la papelera.
- **CSV, vista actual**: lo mismo, en texto separado por comas.
- **Excel con contraseñas**: solo en aplicaciones con contraseñas y si tienes permiso para verlas.

### Imprimir e informes

![Menú Imprimir](img/manual-usuario/u17-imprimir.png)

- **Lista actual** (en el móvil, **⋯ › Imprimir vista actual**): imprime la tabla tal como la ves. Si hay más de
  1.000 registros, avisa y saca los 1.000 primeros: para tenerlos todos, filtra la lista o usa **Exportar a Excel**.
- **En el móvil o la tableta**, lo que se imprime se abre en una **pestaña nueva** con los botones **🖨 Imprimir** y
  **Cerrar**. Si el navegador pide permiso para abrir ventanas, dáselo para el ERP.
- **Elegir campos e imprimir…**: eliges qué datos salen.
- **Plantillas** (por ejemplo, *Parte diario por grupo*): informes con formato preparados por el administrador.

Desde un registro abierto, **Imprimir** saca su ficha completa y **PDF** la descarga. En el cuadro de impresión
del navegador puedes elegir «Guardar como PDF».

---

## 10. Avisos, vencimientos y traspasos

En **Avisos** (menú de la izquierda) hay tres apartados, a la izquierda de la pantalla y cada uno con su número:
**Avisos**, **Vencimientos** y **Traspasos** (en rojo si hay algo sin leer, vencido o por aceptar). Al elegir uno, a la
derecha sale su cabecera con sus botones (en Avisos: **Sin leer** / **Todos** y **Marcar todo como leído**) y debajo
su contenido.

### Avisos

Mensajes que te llegan: una ITV que vence, una multa leída, un recado que te han asignado…

![Avisos](img/manual-usuario/u18-avisos.png)

- **✔ Leído**: lo quita de **tus** pendientes (solo para ti).
- **✔ Hecho** (en los vencimientos): da el asunto por resuelto **para todos**; deja de avisar.
- **📲 Revisar** (en los datos enviados desde un código QR, como los km de un vehículo): para aceptarlos o rechazarlos.
- **🗑**: borra el aviso.
- **Marcar todo como leído**: limpia la lista de una vez.

Haz clic en el texto del aviso para abrir el registro.

#### Avisos de tu correo (📬)

Si quien administra el ERP ha conectado tu buzón de correo, el ERP lo **lee** cada pocos minutos (no borra ni mueve
nada) y hace cosas solo, según las reglas que te haya puesto. Por ejemplo:

- llega una **multa** en PDF: la guarda en los Documentos del vehículo y avisa a los de su centro;
- llega el **informe de la ITV** o la **póliza del seguro**: pone la próxima ITV o el vencimiento en la ficha del
  vehículo y guarda el PDF;
- llega una **factura**, un **albarán**, un **presupuesto**… de un proveedor: reconoce qué es, a cuál de tus empresas va
  dirigido (por su CIF o su nombre en el documento) y de qué proveedor es (por su CIF o por el correo desde el que lo
  envía), y lo guarda en **Proveedores › Documentos** de esa empresa, con el tipo, el número, la fecha y el importe;
- llega un correo de alguien concreto: te avisa en la campana.

Cada cosa que hace te llega como un aviso con 📬, con lo que ha hecho (o por qué no ha podido) y el enlace a la ficha.

**Si el proveedor todavía no está en Proveedores**, te llega un aviso 📄 y el documento queda en **📄 Documentos del
correo** (en el menú, con cuántos hay). Allí ves qué es, de quién (nombre, CIF, correo leídos del documento) y para qué
empresa, y eliges:

- **➕ Dar de alta y guardar**: crea el proveedor en esa empresa con esos datos (puedes corregirlos antes) y le guarda
  el documento;
- **📎 En otro proveedor**: lo guardas en un proveedor que ya existe (por ejemplo, si factura con otro nombre);
- **Descartar**: si no es nada que haya que guardar.

Con **👁** abres el documento para verlo antes de decidir. Quien administra el ERP puede poner la regla para que, en vez
de preguntar, dé de alta al proveedor solo.
Lo hace **con tus permisos**: si no puedes ver o añadir documentos en ese vehículo, te avisa de que no ha podido.

![Avisos de lo que se ha hecho con el correo](img/manual-usuario/u59-correo-avisos.png)

### Notificaciones oficiales (DEHú y BOE) (📮)

Si tu empresa tiene puesto su **certificado digital**, el ERP mira solo cada pocas horas la **DEHú** (donde dejan sus
notificaciones la DGT, Hacienda, la Seguridad Social, los ayuntamientos…) y busca su NIF en el **Tablón Edictal del
BOE** (donde se publican las que no se pudieron entregar). Cuando hay algo nuevo te llega un aviso con 📮 y, en el
menú, **Notificaciones oficiales** con el número de las que faltan por revisar.

![Bandeja de notificaciones oficiales](img/manual-usuario/u65-notificaciones-oficiales.png)

- Arriba, cada empresa con la última consulta; **🔄 Consultar** mira en ese momento.
- Cada una lleva su **tipo**: 🚗 Tráfico, 🏛 Hacienda, 👷 Seguridad Social y trabajo u 📁 Otras. **Solo ves los
  tipos que te han dado** (por ejemplo, quien lleva los vehículos ve solo las de Tráfico, no las de Hacienda), y solo
  te llegan avisos de esos.
- A la izquierda buscas (organismo, expediente…) y filtras por **Por revisar**, **Todas** o **Descartados**, por DEHú o
  BOE, por tipo y por empresa. Arriba a la derecha ves cuándo se consultó cada empresa y el botón **🔄 Consultar**.
- Las de la DEHú muestran los **días que quedan para abrirla** (hay 10 días naturales; si nadie la abre, se entiende
  rechazada y el procedimiento sigue igual).
- **📂 Abrir**: ⚠ al abrirla **te das por notificado** y desde ese momento corren los plazos (pagar con reducción,
  identificar al conductor, recurrir). El ERP pide confirmación, guarda el documento y el **🧾 acuse** y apunta
  quién la abrió. Si es una multa de Tráfico, la guarda en los Documentos del vehículo (**🚗 Ver multa**).
- **Abierta por otra vía**: alguien la abrió fuera del ERP (en la web de la DEHú, en la sede del organismo…). El ERP
  trae solo su documento de la DEHú (si no puede, sale **📥 Traer documento** para reintentarlo). Esto **no cambia
  nada** en la DEHú: la notificación ya estaba hecha. Si es una multa, la guarda también en el vehículo.
- Los anuncios del BOE ya son públicos: **📄 Ver anuncio** abre el PDF, sin efectos.
- **✓ Revisada** la quita de «Por revisar» cuando ya se ha hecho lo que tocaba. Es solo del ERP: en la DEHú no cambia
  nada.
- Si la empresa está en **🔒 Solo consultar** (el modo de pruebas, puesto de entrada), el ERP solo mira y avisa: no
  sale el botón Abrir y en la DEHú todo sigue pendiente como estaba. Consultar no marca nada como leído.
- El responsable de la empresa puede **cambiar el tipo** pulsando en la etiqueta (🚗 Tráfico, 🏛 Hacienda…) si el ERP
  se ha equivocado; así deja de verla quien no debe.

Quien administra el ERP lo configura en *Empresas › (la empresa) › 📮 Notificaciones oficiales*: sube el certificado (.p12 o .pfx con su contraseña), elige
DEHú y/o BOE, cada cuánto se consulta, si se queda en **solo consultar**, el responsable (lo ve todo) y **quién ve
cada tipo**. Para la DEHú, la empresa tiene que estar dada de alta como **Gran Destinatario** en dehu.redsara.es con
ese mismo certificado.

![Configurar las notificaciones oficiales de una empresa](img/manual-usuario/u66-notificaciones-configurar.png)

![Quién ve cada tipo de notificación](img/manual-usuario/u67-notificaciones-quien-ve.png)

### Avisos en el escritorio

Si entras al ERP por **https**, el navegador puede enseñarte un aviso del sistema (abajo a la derecha en Windows)
cuando te llega un mensaje del chat o un aviso de la campana y estás trabajando en otra cosa: otra pestaña, el ERP
minimizado u otro programa delante. **Cada usuario decide** si los quiere: menú de tu cuenta (**⋯**) ›
**🔔 Avisos en el escritorio**.

![Avisos en el escritorio](img/manual-usuario/u44-avisos-escritorio.png)

- La primera vez pulsa **🔔 Activar los avisos** y, en la pregunta del navegador, **Permitir**.
- Marca o desmarca **Mensajes del chat** y **Avisos de la campana** para elegir de qué quieres que te avise.
- **🔕 Desactivar todos** los quita de golpe (y **🔔 Activar todos** los vuelve a poner). **Probar** saca uno de ejemplo.
- El menú indica cómo están: *activar*, *activados*, *desactivados* o *bloqueados*. Si salen **bloqueados** es que
  en ese navegador se dijo «Bloquear»: pulsa el candado 🔒 a la izquierda de la dirección › Notificaciones ›
  Permitir y vuelve a cargar la página.

Se guarda para ese navegador de ese ordenador (en otro equipo lo eliges de nuevo). Solo llegan mientras el ERP está
abierto en alguna pestaña; dentro del ERP la campana y Comunicaciones funcionan igual tengas o no los avisos activados.

### Vencimientos

Todas las fechas que vencen en los próximos 90 días (ITV, seguros, revisiones…), ordenadas y con los días que
faltan. También se pueden ver en **Calendario**.

Cada persona ve **solo los vencimientos de lo que puede ver según sus roles**: los vehículos de sus centros (o de sus
casas) y, si su rol tiene «solo los suyos», solo los que ha dado de alta. Quien tiene acceso a todo (por ejemplo, el
super administrador o un rol para toda la empresa) los ve todos. Los **avisos de la campana** (ITV que vence, multa…)
siguen la misma regla: no llegan a quien no podría abrir ese vehículo o documento. Por ejemplo, quien solo tiene acceso
al TPV y a Recados **no recibe ningún aviso de vehículos**, aunque sea de la misma sede o su rol esté puesto en el aviso.
Los avisos de este tipo que ya le hubieran llegado antes se quitan solos al actualizar el ERP.

![Vencimientos](img/manual-usuario/u19-vencimientos.png)

Pulsa **✔ Hecho** cuando se haya resuelto (ITV pasada, seguro renovado…): deja de salir y de avisar. También
desaparece si cambias la fecha en la ficha. Si te equivocas, en «Hechos en los últimos 30 días» puedes
**Deshacer**.

### Traspasos

- **Por aceptar**: registros que otros centros quieren pasar al tuyo. **Acepta** (pasa a tu centro con todo su
  historial) o **Rechaza**; puedes añadir una nota.
- **Enviados**: los que has enviado tú y siguen pendientes. Puedes **anularlos**.

---

## 11. Comunicaciones (chat)

Mensajería interna entre compañeros. Con quién puedes hablar depende de tu rol.

![Comunicaciones](img/manual-usuario/u20-chat.png)

- A la izquierda, tus conversaciones; el número indica mensajes sin leer.
- Escribe abajo y pulsa **Intro** (o la flecha) para enviar. Con **Mayúsculas+Intro** haces un salto de línea.
- El 📎 adjunta un archivo o una foto.
- Escribe **#** seguido de un número o nombre para enlazar un registro (por ejemplo, `#1234 KLM`); quien lo reciba
  podrá abrirlo con un clic si tiene permiso.
- **✓✓ Visto** indica que la otra persona lo ha leído.

Para empezar una conversación, pulsa **+ Nueva**:

![Nueva conversación](img/manual-usuario/u21-chat-nueva.png)

Busca a la persona y pulsa **Abrir conversación**. Marca **Crear un grupo** para hablar con varias a la vez y
ponerle un nombre.

---

## 12. El programa de fichas

Si tu asociación usa el programa de fichas de personas, verás **Fichas** y **Pre-ingresos** en el menú.

### El listado de fichas

![Listado de fichas](img/manual-usuario/u22-fichas.png)

Funciona como cualquier listado ([apartado 4](#4-los-listados)). Arriba están las pestañas de la aplicación
(Incidencias, Autorizados, Tratamientos, Administración de medicación) y los filtros rápidos **En programa / De
baja / Todas**. El buscador encuentra por nombre y apellidos, DNI/NIE/pasaporte, número de ficha o teléfono.

### El expediente de una persona

![Expediente](img/manual-usuario/u23-ficha-persona.png)

- **Cabecera**: nombre, número, documento y edad; situación, dónde está (centro y casa), desde cuándo, cuánto tiempo
  lleva y cuántos ingresos ha tenido.
- **Línea de estancias**: cada ingreso es una barra en el tiempo (en verde la estancia en curso, en morado si es
  como voluntario y en azul claro las anteriores), con la marca roja de **hoy**. Si todo cabe en año y medio, el eje
  va por meses; si no, por años. Pasa el ratón por una barra para ver sus fechas o púlsala para abrirla. Debajo, la
  tabla con fecha de ingreso, baja, centro y casa, cómo terminó y duración.
- **Ver el ingreso actual**: abre la estancia en curso (casa, fechas, datos del ingreso).
- **Dar de baja**: cierra la estancia actual. Se abre la estancia con la fecha de hoy propuesta como baja; completa cómo terminó y guarda. La persona pasa a «De baja», pero su
  expediente se conserva entero.
- Las pestañas **Incidencias**, **Autorizados**, **Tratamientos**, **Administración de medicación** y
  **Traspasos** guardan todo lo de esa persona.
- La casa y la situación se calculan solas a partir de las estancias: no se escriben a mano.

Al dar de alta una ficha nueva, si ya existe una persona con el mismo documento o un nombre parecido, el ERP te
avisa («Esta persona ya consta» o «Ya constan personas parecidas») para que abras su expediente en lugar de duplicarlo.

### Pre-ingresos: de la solicitud al ingreso

Las solicitudes se registran primero en **Pre-ingresos**, con su estado (Pendiente, Aprobado, No admitido…).

![Pre-ingreso aprobado](img/manual-usuario/u24-preingreso.png)

Cuando se acepta a la persona, abre el pre-ingreso y pulsa **Dar ingreso**:

![Dar ingreso](img/manual-usuario/u25-dar-ingreso.png)

El ERP crea la ficha con los datos del pre-ingreso (o reutiliza la que ya había, si la persona estuvo antes) y le
abre un ingreso nuevo en el centro y la casa asignados. El pre-ingreso queda enlazado con la ficha.

---

## 13. El TPV (punto de venta)

El TPV funciona **como una caja registradora**: se marca el precio con los números, se pulsa la sección y, al final,
**Efectivo** o **Tarjeta**. No hace facturas (se facturan con el otro programa): da un ticket y guarda las ventas
para pasarlas a la contabilidad con un Excel.

Está en el menú, en **TPV**. Quien está en la caja (rol **TPV · Cajero/a**) vende, hace devoluciones, abre y cierra la
caja. Quien lo lleva (**TPV · Encargado/a**) además **configura** el TPV (terminales, quién vende en cada uno, secciones,
IVA y diseño del ticket) y saca el Excel. En *Roles y permisos* son permisos separados: «Vender, devolver, abrir y
cerrar la caja» y «Configurar el TPV».

### Abrir la caja

Al empezar el día, el TPV pide el **fondo de caja**: cuenta el dinero con el que empiezas (el cambio), escríbelo y
pulsa **Abrir la caja**.

El TPV se abre **a pantalla completa**, sin el menú: al primer toque ocupa toda la pantalla (el navegador no deja hacerlo
antes). El botón **⛶** lo quita y vuelve a enseñar el menú; ese dispositivo lo recuerda hasta que vuelvas a pulsar ⛶.

Si la caja **se quedó abierta otro día** (nadie hizo el cierre), el TPV no deja vender: sale el aviso «La caja se quedó
abierta el …» y el botón **🔒 Cerrar la caja del …**. Primero se hace el cierre de ese día (contando el cajón) y
después se abre la de hoy con su fondo.

### Vender

![La registradora](img/manual-usuario/u31-tpv-venta.png)

1. Si quieres, escribe arriba **qué es** (pantalón, libro…). Si no escribes nada, en el ticket sale el nombre de la
   sección.
2. **Marca el precio con los números**, en euros: **1 2** son **12,00 €**. Para poner céntimos, **empieza por 0**
   (**0 5 0** son 0,50 €; **0 1 2 5 0** son 12,50 €) o pulsa la **coma** (**1 2 , 5** son 12,50 €). Lo ves en grande
   en la pantalla verde. Con el teclado del ordenador, la coma o el punto hacen lo mismo.
3. **Mira el IVA**: sale marcado el **21 %**. Si lo que vendes va al **10 %**, pulsa **10 %** antes de seguir (sale un
   aviso naranja «Esta línea va al 10 %»).
4. **Pulsa la sección** (Otros, Ropa, Libros…). La línea pasa al ticket de la derecha. Si solo hay una sección, el botón
   dice **Añadir al ticket**. Después de cada línea, el IVA vuelve solo al 21 %.

- **Varias unidades iguales**: marca cuántas, pulsa **×** y luego el precio de una. Por ejemplo **3 × 2 0 0** y la
  sección: 3 a 2,00 €.
- **Te has equivocado al marcar**: **⌫** borra la última cifra y **C** borra todo el importe.
- **Con el teclado del ordenador** también vale: los números, Intro (va a la primera sección), la tecla de borrar y Esc.
- En el ticket, las líneas que no van al 21 % lo dicen en naranja («IVA 10 %»).
- **−** y **+** cambian la cantidad. **Toca la línea** para cambiar el precio, el IVA, poner un descuento, cambiarle la
  sección o **quitarla**. **Borrar todo** vacía el ticket.

![Cambiar una línea](img/manual-usuario/u32-tpv-linea.png)

Si hay artículos dados de alta en la aplicación **Artículos**, sale también la pestaña **🏷 Artículos** con sus fotos,
y el **lector de códigos de barras** funciona en las dos pestañas: se pasa el artículo y entra en el ticket.

### Cobrar

- **Tarjeta**: pulsa **Tarjeta** y la venta queda cobrada.
- **Efectivo**: pulsa **Efectivo**, marca con los números lo que te da (o toca uno de los botones: **Justo**, 30 €,
  50 €…) y el TPV te dice el **cambio**. Pulsa **Cobrar**.
- **Bizum, otra forma o pago mixto** (una parte en efectivo y otra con tarjeta): el enlace de debajo.

| ![Cobrar en efectivo](img/manual-usuario/u33-tpv-cobro.png) | ![Cambio a devolver](img/manual-usuario/u34-tpv-cambio.png) |
|---|---|

Al cobrar, sale en grande el cambio que hay que devolver. En el ticket, cada línea lleva su **IVA** y, al final, el
desglose de base y cuota por tipo de IVA. El diseño del ticket (logo, textos…) se cambia en ⚙ (ver «Diseño del
ticket»). Cada ticket lleva su número (por ejemplo `T1-2026-000011`).
Para sacarlo en papel, marca **Imprimir el ticket** al cobrar en efectivo o pulsa **🖨 Imprimir** en la ventana del
cambio. El TPV se acuerda de si lo marcaste. Si hay cajón portamonedas, se abre solo al cobrar en efectivo (ver
«Impresora de tickets y cajón portamonedas»).

### Devoluciones

Pulsa **↩ Devolución**, escribe o escanea el número del ticket (o toca uno de los de hoy) y marca, **línea a línea**,
cuántas unidades se devuelven (**Todo** devuelve la línea entera). Escribe el motivo, elige cómo se devuelve el dinero y
pulsa **Devolver**. No se puede devolver más de lo que se vendió, ni dos veces lo mismo.

![Devolución por líneas](img/manual-usuario/u35-tpv-devolucion.png)

La devolución sale como un ticket aparte, en negativo, con su número (`T1R-…`) y el número del ticket de la compra.

### Enviar el ticket por correo

Después de cobrar (y en cualquier ticket de **🧾 Tickets**) está el botón **✉ Correo**: escribe el correo del cliente y
pulsa **Enviar**. Le llega el ticket tal cual se imprime, con el logo. El correo del cliente no se guarda. Hace falta
tener configurado el correo de envío de la empresa (Empresas) o el de Ajustes.

### Consultar los tickets

**🧾 Tickets** muestra los tickets de un día; las devoluciones salen en rojo. Toca uno para verlo, reimprimirlo o hacer
una devolución desde él.

![Tickets del día](img/manual-usuario/u36-tpv-tickets.png)

### Las ventas en la pantalla de inicio

Quien tiene acceso al TPV ve en el **Inicio** un apartado **🛒 TPV** con las ventas de hoy por caja, las del mes por
forma de pago, el **estado de las cajas** (abierta o cerrada, quién la abrió, lo vendido desde que se abrió, el efectivo
que debería haber en el cajón y lo de hoy) y los **tickets de hoy**. Toca una caja para abrir el TPV en ella, o un
ticket para verlo e imprimirlo. Si tu inicio estaba personalizado de antes, las **ventas de hoy** se añaden solas una
vez; y si la empresa aún no tiene cajas, salen a 0 € con el aviso «esta empresa aún no tiene cajas».

![Ventas del TPV en el inicio](img/manual-usuario/u45-tpv-inicio.png)

Para cambiarlos o añadir otros: **✎ Personalizar** › **＋ Añadir panel** › **🛒 Ventas del TPV**.

![Panel de ventas del TPV](img/manual-usuario/u46-tpv-panel.png)

| Opción | Qué puedes elegir |
|---|---|
| **Qué mostrar** | *Totales* (un importe con la comparación con el periodo anterior, la minigráfica y las barras del desglose), *Estado de las cajas* o *Últimos tickets* |
| **Qué calcular** | Ventas netas (ventas − devoluciones), ventas, devoluciones, número de tickets, ticket medio, base imponible, cuota de IVA o unidades vendidas |
| **Periodo** | Hoy, esta semana, este mes, el mes anterior, este año, los últimos 30 días o todo |
| **Desglose** | Por caja, por centro, por usuario (quién cobra), por forma de pago, por tipo de IVA, por sección o familia, por artículo (los más vendidos), por día o por hora del día |
| **Cajas** | Una, varias o ninguna marcada (= todas las que puedes ver, también las nuevas) |
| **Centro** | Solo las cajas de un centro (si hay varios) |

Cada uno ve solo las cajas de los centros en los que tiene permiso para ver el TPV.

### Donado o comprado

Cada línea del ticket lleva si lo vendido es **🎁 Donado** o **🛍 Comprado**. No hay que hacer nada al vender:

- Con la **registradora**, lo vendido es **donado**, salvo en las secciones marcadas como **compradas** (en ⚙, columna
  «Origen»). Cada tecla de sección lo indica debajo del nombre.
- Con **artículos**, lo dice el artículo (campos **Origen** y **Valor de la donación** en *Artículos*) o, si no, su
  sección.

Si un caso concreto es distinto, toca la línea y cámbialo en **Origen**.

El **valor de la donación** es lo que vale la cosa en la contabilidad. Si se vende por menos (regateo), se cobra lo que
se acuerde y la diferencia queda apuntada. Por ejemplo, una mesa dada de alta con valor de donación 100 €: se toca, se
cambia el precio a 90 € y en la línea sale «🎁 Donado · valor 100,00 €». En el Excel aparece cobrado 90 €, valor 100 € y
diferencia −10 €.

En la **registradora**, junto a «Qué es», está la casilla **Valor donación**. Si lo que se vende vale más de lo que se
cobra, escribe ahí su valor antes de pulsar la sección (por ejemplo, un sofá: «Sofá», valor 50, se teclea 40 y se pulsa
la sección). Si se deja vacía, el valor es lo que se cobra. También se puede poner o cambiar después tocando la línea.

![Valor de la donación en la registradora](img/manual-usuario/u49-tpv-registradora-valor.png)

![Donado o comprado](img/manual-usuario/u48-tpv-donado.png)

El ticket del cliente no cambia: solo lleva lo cobrado.

**Empresa que no vende donaciones.** Una empresa que compra y vende (por ejemplo, una cooperativa) quita en **⚙** la
casilla **Vende donaciones**. En su TPV todo lo vendido es **comprado**: no salen el origen, la casilla «Valor donación»
ni la hoja «Donado y comprado» del Excel. En sus *Artículos* tampoco salen los campos «Origen» ni «Valor de la donación».

### Precio de compra y margen

En *Artículos*, el campo **Precio de compra (sin IVA)** es **opcional**: lo que costó la unidad. Si se rellena, el Excel
saca el **coste** y el **margen** de lo vendido (lo vendido sin IVA menos el precio de compra) en la hoja **Coste y
margen**, por terminal y sección. Lo que no tiene precio de compra sale aparte, sin margen. Las devoluciones restan.

### Dos empresas en un mismo puesto

En un rastro o una tienda se puede vender unas veces por una empresa y otras por otra (por ejemplo, la asociación y la
cooperativa). **Un ticket es siempre de una sola empresa** (su NIF, su numeración, su IVA y su contabilidad): si un
cliente compra cosas de las dos, se le hacen dos tickets.

Para prepararlo (quien lleva el TPV, con acceso a las dos empresas):

1. Crea una caja en cada empresa (por ejemplo, «Mercadillo» en las dos) y pon en las dos a las personas que venden allí.
   Esas personas tienen que tener acceso a las dos empresas.
2. En **⚙ › Cambiar** de una de ellas, en **⇄ Otra empresa en el mismo puesto**, elige la caja de la otra empresa y
   guarda. Quedan **emparejadas** las dos.
3. En **⚙**, cada empresa puede tener su **color**: así se distingue con cuál se vende.

En el TPV sale arriba **Vendiendo como** con un botón por empresa. La de color relleno es con la que se vende ahora;
tocando la otra se cambia al momento y sale un momento en grande **«Ahora vendes como …»** con su logotipo. Cada botón
lleva el **logotipo** de su empresa (el de Administración › Empresas; si no tiene, sus iniciales en su color), y encima
del ticket se ve siempre de qué empresa es. La pantalla lleva una franja con el color de la empresa. Cada empresa tiene su
caja abierta, su ticket en curso (si se deja uno a medias, el botón de esa empresa lo indica con un número), su
numeración, su ticket impreso y su Excel.

![Dos empresas en un puesto](img/manual-usuario/u51-tpv-dos-empresas.png)

### Cerrar la caja

Al acabar, pulsa **🔒 Cerrar caja**. Verás las ventas, las devoluciones, lo cobrado en efectivo y con tarjeta y el
**efectivo que debería haber** (fondo + efectivo cobrado − efectivo devuelto). Cuenta el cajón, escribe lo que hay y,
si no cuadra, explica por qué en las notas. Al cerrar se imprime el **cierre de caja**.

![Cierre de caja](img/manual-usuario/u37-tpv-cierre.png)

**Cerrar el puesto entero (dos empresas, un solo cajón).** Si la caja está emparejada con la de otra empresa y las dos
están abiertas, al cerrar sale marcada **Cerrar también la caja de …**. Se ve el efectivo de cada empresa y el que
debería haber en el cajón. Se cuenta el cajón **una sola vez** y se escribe el total. A cada empresa se le apunta su
fondo y su efectivo cobrado; si hay **descuadre**, eliges en qué empresa se apunta. Se cierran las dos y se imprime el
cierre de cada una. Si se quita la marca, se cierra solo la caja de la empresa en la que estás.

![Cierre del puesto](img/manual-usuario/u52-tpv-cierre-puesto.png)

### Sacar las ventas a Excel

**⬇ Excel** descarga en un Excel los tickets de las fechas que elijas (desde y hasta), para hacer el asiento en la
contabilidad. Tiene estas hojas:

- **Por terminal e IVA**: para cada terminal, lo vendido, lo devuelto y el total de cada **tipo de IVA**, con su base
  imponible y su cuota; un subtotal por terminal y, si hay varios, el total de todos por tipo de IVA.
- **Por día y terminal**: número de ventas, primer y último ticket, devoluciones, total, lo cobrado en efectivo y con
  tarjeta (y Bizum u otros), y la base y el IVA de cada tipo.
- **Tickets**: un renglón por ticket, con la hora, la forma de pago y quién lo atendió.
- **Líneas**: cada cosa vendida o devuelta, con su terminal, descripción, sección, cantidad, precio e IVA, y su
  **origen** (donado o comprado), el **valor de la donación** y la **diferencia** con lo cobrado.
- **Donado y comprado**: para cada terminal, tipo de IVA y origen, las unidades, lo cobrado, la base y la cuota y, en lo
  donado, el valor de las donaciones y la diferencia; al final, el total de lo donado y de lo comprado. Solo si la
  empresa vende donaciones.
- **Coste y margen**: si algún artículo vendido tiene precio de compra (ver «Precio de compra y margen»).

![Exportar a Excel](img/manual-usuario/u38-tpv-exportar.png)

### IVA, secciones y terminales (para quien lleva el TPV)

En **⚙** se cambian:

- Los **tipos de IVA** que se pueden elegir al vender y cuál sale **marcado**. De partida, el **21 %** (marcado) y el
  **10 %**. Con **＋ Añadir tipo de IVA** se da de alta otro (por ejemplo, el 4 %). Los precios llevan el IVA incluido.
- Las **secciones** de la registradora: las teclas grandes de colores, con su nombre y su color. De partida solo está
  **Otros**.
- Los **terminales** (puntos de venta): nombre, pie del ticket, **usuarios** e impresora (ver más abajo).

En cada terminal se marcan los **usuarios que venden en él**. Solo esas personas **ven** la caja (sus tickets y sus
cierres) y venden en ella; las demás ni siquiera la ven. Vale también para el **encargado/a**: puede configurar todas
las cajas de su centro, pero solo vende, devuelve y ve los tickets de las suyas (si quiere usar otra, se marca en ella).
Solo el super administrador las ve todas. Quien no tiene ninguna caja asignada ve el aviso «No tienes ninguna caja
asignada». Un usuario puede estar en varios terminales: al entrar en el
TPV elige en cuál trabaja.

Con muchas cajas es más cómodo **⚙ › 👥 Quién vende en cada caja**: un cuadro con las personas en filas y las cajas en
columnas. Se pulsa la casilla para poner o quitar a alguien; pulsando el nombre de la caja se pone o se quita a todos en
esa caja, y pulsando el de la persona, a esa persona en todas. Se puede buscar a alguien, ver solo un centro o solo las
cajas activas. La fila de arriba dice cuántas personas tiene cada caja (**Nadie** si no tiene a nadie: no se puede vender en ella).
Una raya (—) es que su rol no le deja vender en el centro de esa caja. Al **Guardar** se cambian todas a la vez.

**Eliminar una caja**: en **⚙ › Cambiar** (el terminal) › **🗑 Eliminar la caja**. Tiene que estar **cerrada**. Si tiene
tickets, pregunta qué hacer con ellos:

- **Eliminar la caja y guardar sus tickets** (lo recomendado): la caja deja de salir en el TPV y en la configuración,
  pero sus tickets, cierres y cobros siguen en **Tickets**, en los paneles y en el Excel. Su serie no se puede volver a
  usar, para que no se repitan números de ticket.
- **Eliminar la caja y todos sus tickets** (solo el **super administrador**, para cajas de prueba o creadas por error:
  borrar ventas ya cobradas no está permitido en una caja real): se borran también sus tickets, cierres y cobros, y su
  serie queda libre.
  Pide confirmarlo otra vez y **no se puede deshacer**. Las existencias de los artículos no cambian. No se puede si
  otra caja ha devuelto tickets de esta, ni si esta ha devuelto tickets de otra (esos tickets podrían devolverse dos
  veces): en ese caso, elimínala guardando los tickets.

Los tickets de una caja eliminada (guardando sus tickets) **se pueden devolver desde otra caja** de la empresa: se buscan
por su número en **↩ Devolución**.

Si solo quieres dejar de usarla un tiempo, mejor quita **Activo** en vez de eliminarla.

![Eliminar una caja](img/manual-usuario/u53-tpv-eliminar-caja.png)

![Quién vende en cada caja](img/manual-usuario/u47-tpv-cajas-personas.png)

![Usuarios del terminal](img/manual-usuario/u42-tpv-usuarios.png)

![IVA y secciones](img/manual-usuario/u39-tpv-secciones.png)

### Diseño del ticket

En **⚙ › ✏️ Diseñar el ticket** se cambia cómo sale el ticket (el mismo diseño para todos los terminales de la empresa).
El ticket está hecho de **bloques** que se ponen uno debajo de otro: a la izquierda está la lista y a la derecha la
**vista previa**, que es igual a lo que sale por la impresora de tickets.

![Diseño del ticket](img/manual-usuario/u43-tpv-diseno-ticket.png)

- **＋ Añadir…** pone un bloque nuevo debajo del que está marcado. **↑ ↓** lo mueven y **✕** lo quita.
- **Logotipo**: pulsa **📁 Elegir imagen** o **🏢 Usar el logo de la empresa**. Elige el tamaño (pequeño, mediano o todo
  el ancho) y la **intensidad**: las impresoras de tickets imprimen en blanco y negro y así se ve en el recuadro. Un logo
  sencillo y con fondo blanco sale mejor.
- **Texto**: lo que quieras (por ejemplo, el horario, «Cambios con el ticket en 15 días» o la web), centrado o no, en
  negrita o con letra grande. Con los botones `{empresa}`, `{nif}`, `{direccion}`, `{telefono}`, `{usuario}`, `{fecha}`…
  se ponen esos datos. Un renglón con un dato que no está puesto (por ejemplo, «Tel. {telefono}» sin teléfono) no sale.
- **Datos del centro y de otras apps**: en **Otro dato** eliges, por ejemplo, la **dirección del centro**
  (`{centro_direccion}`), el **teléfono del centro** (`{centro.telefono}`, o cualquier otro campo de los centros), un
  campo de la empresa o un campo de otra aplicación (de ella se toma el registro de **ese centro**). Cada caja saca
  los de su centro: con un solo diseño, cada tienda imprime su dirección y su teléfono. Solo salen las aplicaciones que
  tú puedes ver. Los datos del centro se rellenan en Administración › Centros.

![Datos del centro en el ticket](img/manual-usuario/u50-tpv-ticket-datos.png)
- **Título**, **número, fecha, terminal y quién atiende**, **líneas** (con o sin el IVA y la sección de cada una),
  **total** (puede ir en letra grande), **forma de pago y cambio**, **desglose del IVA**, **pie del terminal**,
  **rayas** y **líneas en blanco**.

**🖨 Imprimir una prueba** saca un ticket de ejemplo por la impresora del terminal antes de guardar. **Volver al de
serie** deja el diseño como venía.

### Impresora de tickets y cajón portamonedas

El cajón se enchufa a la impresora de tickets (cable RJ11/RJ12, el de teléfono) y se abre cuando la impresora recibe
el **código de apertura**. Se configura en **⚙ › Cambiar** (el terminal) › **Impresora de tickets y cajón**:

![Impresora y cajón del terminal](img/manual-usuario/u40-tpv-impresora.png)

- **Impresora**, una de estas tres formas:
  - **Impresora de red (IP)** (la recomendable, y la única que vale desde una **tablet**): la impresora va con cable
    de red o wifi. Escribe su **IP** (sale en la
    hoja que imprime al encenderla con el botón FEED pulsado) y el puerto **9100**. Imprime el servidor del ERP: no
    hace falta instalar nada en el ordenador ni en la tablet y no sale ningún diálogo. El servidor del ERP tiene que
    llegar a esa IP (misma red o VPN). Dale a la impresora una IP fija.
  - **USB o serie** (solo en un PC con Chrome o Edge, no en tablets): la impresora va al ordenador por USB o por cable serie. Pulsa
    **🔌 Elegir el puerto** una vez en ese ordenador y elige la impresora. Hace falta entrar al ERP por **https**. En
    Windows, si la impresora USB no aparece, instala el controlador «USB virtual COM» (puerto serie) del fabricante.
  - **La instalada en el ordenador**: imprime con el diálogo normal del navegador. El cajón lo abre el **controlador de
    la impresora**: Propiedades de la impresora › Preferencias › «Cajón portamonedas: abrir al imprimir». Para que no
    salga el diálogo, arranca Chrome con `--kiosk-printing`.
- **Papel**: 80 mm (48 o 42 letras por renglón, según el modelo) o 58 mm (32).
- **Caracteres**: PC858 para que salgan los acentos y el €. Si salen letras raras, prueba PC850 o «Sin acentos».
- **Abrir el cajón**: al cobrar o devolver en **efectivo** (lo normal), en **cada venta** o **nunca**.
- **Código del cajón**: el de casi todas las impresoras (Epson y compatibles) es `27,112,0,25,250`. Si el cajón va al
  segundo conector, `27,112,1,25,250`; algunas marcas usan `16,20,1,0,5`. Mira el manual de la impresora («cash
  drawer» / «ESC p»). También se puede escribir en hexadecimal: `1B 70 00 19 FA`.
- **Cortar el papel al acabar**, si la impresora tiene cuchilla.

Con **🖨 Imprimir una prueba** y **🗄 Probar el cajón** se comprueba antes de guardar.

Con la impresora de red o USB, en la barra del TPV aparece el botón **🗄 Cajón**, que abre el cajón **sin venta** (por
ejemplo, para dar cambio). Cada apertura sin venta queda apuntada en la auditoría. Al cerrar la caja, el botón
**🗄 Abrir el cajón para contar** lo abre para hacer el recuento, y el cierre sale por la impresora de tickets.

---

## 14. Mi cuenta: perfil, contraseña y verificación en dos pasos

### Perfil y contraseña

**⋯ → Mi perfil y contraseña**:

![Mi perfil](img/manual-usuario/u26-perfil.png)

Puedes cambiar tu nombre y teléfono. Para cambiar la contraseña, escribe la actual y dos veces la nueva (mínimo 8
caracteres) y pulsa **Guardar**. Tu correo solo lo puede cambiar el administrador.

### Verificación en dos pasos

Protege tu cuenta aunque alguien averigüe tu contraseña: además de ella, el ERP pedirá un código que cambia cada
30 segundos en tu móvil.

![Activar la verificación en dos pasos](img/manual-usuario/u27-doble-factor.png)

1. Instala en el móvil una app de autenticación (Google Authenticator, Microsoft Authenticator, FreeOTP…).
2. En la app, **Añadir cuenta** y escanea el código QR (o escribe la clave que aparece debajo).
3. Escribe el código de 6 cifras que muestra la app y pulsa **Activar**.

A partir de entonces, al entrar te pedirá ese código. **Si cambias o pierdes el móvil**, pide al administrador que
te la desactive para volver a configurarla.

---

## 15. En el móvil y sin conexión

El ERP funciona en el navegador del móvil o la tableta. Los listados se ven como tarjetas y el menú se abre con
el botón ☰ de arriba a la izquierda. En el móvil:

- **El botón redondo ＋** de abajo a la derecha crea un registro nuevo.
- **⚲ Filtros**, junto al buscador, despliega los filtros (centro, empresas, papelera…), la forma de ver los datos
  (lista, tablero, estadísticas, calendario) y las columnas. Si hay filtros puestos, el botón lleva el número.
  **✕ Cerrar** los vuelve a recoger.
- En el **inicio**, el estado del sistema (solo para el administrador) se ve en una línea, y si todo va bien
  aparece al final, después de los avisos y los datos del trabajo.
- En el menú, las aplicaciones solo llevan número si tienen registros.

| Inicio | Listado | Filtros | Menú |
|:---:|:---:|:---:|:---:|
| ![Inicio en el móvil](img/manual-usuario/m01-movil-inicio.png) | ![Listado en el móvil](img/manual-usuario/m02-movil-lista.png) | ![Filtros en el móvil](img/manual-usuario/m04-movil-filtros.png) | ![Menú en el móvil](img/manual-usuario/m03-movil-menu.png) |

**Instalarlo como aplicación**: si el ERP se abre con `https://`, en Chrome o Edge aparece la opción **Instalar
como aplicación** (o «Añadir a pantalla de inicio» en el menú del navegador; en iPhone, Compartir → «Añadir a
pantalla de inicio»). Se abre entonces como una app más, a pantalla completa.

**Sin conexión**: si se corta la red, verás un aviso **Sin conexión**. Puedes seguir consultando lo que ya habías
abierto en ese dispositivo (puede no estar al día). Lo que guardes se queda en el dispositivo y **se envía solo
en cuanto vuelve la red**. Lo que no hayas abierto antes no se puede consultar sin conexión.

> Instalar la app, usar la cámara para leer documentos y el dictado por voz necesitan que el ERP funcione con
> **HTTPS**. Si tu dirección empieza por `http://`, esas funciones pueden no estar disponibles.

---

## 16. Preguntas frecuentes

**No veo una aplicación, un centro o un botón que usa mi compañero.**
Lo que ves depende de tus permisos (rol, empresa, centro y casa). Pídeselo a quien administra el ERP.

**He borrado algo sin querer.**
Está en la papelera: en el listado, marca **Ver papelera** y pulsa **↩ Restaurar** en su fila. Si no ves
«Ver papelera», pide a alguien con permiso que lo recupere.

**He cambiado un dato y no recuerdo el valor anterior.**
Abre el registro, pestaña **Historial**: ahí está el valor de antes.

**He cambiado el centro de un registro pero sigue en el mío.**
Es normal: es un traspaso y tiene que aceptarlo el centro de destino. Mientras, lo verás en **Avisos → Traspasos →
Enviados**.

**Un vencimiento ya está resuelto pero sigue avisando.**
Pulsa **✔ Hecho** en **Avisos → Vencimientos**, o pon la nueva fecha en la ficha (por ejemplo, la próxima ITV).

**La lista no muestra todo lo que esperaba.**
Revisa el buscador, el selector de centro, **Abiertos/Cerrados/Todos**, **Míos** y **Filtros**: se quedan puestos
mientras navegas. Pulsa **Limpiar** en Filtros.

**Exporté a Excel y faltan columnas.**
La exportación saca la vista actual: añade las columnas que quieras en **Columnas** y vuelve a exportar.

**He olvidado la contraseña o he perdido el móvil de la verificación en dos pasos.**
Pide al administrador una contraseña nueva o que te desactive la verificación.

**Estaba dando de alta algo y se cerró la ventana.**
Vuelve a pulsar **+ Nuevo** en la misma aplicación y en el mismo navegador: pulsa **Recuperar** en el aviso de
arriba.

**Desde casa me sale «Conexión desde fuera» o «Acceso no permitido».**
Tu dispositivo todavía no es de confianza, o estás en un país desde el que no se puede entrar. Mira
[Entrar desde fuera de la oficina](#entrar-desde-fuera-de-la-oficina).

**Me sale «Sin conexión».**
Comprueba la red (wifi, cable). Lo que guardes mientras tanto se enviará al volver. Si el resto de compañeros
tampoco puede entrar, avisa al administrador: puede que el servidor esté parado.
