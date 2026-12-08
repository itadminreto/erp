'use strict';
// Programa de fichas (Asociación Reto): pre-ingresos → ficha de la persona (ingreso, normas, baja) con su historial de estancias,
// incidencias, autorizados, y los datos sensibles (curso clínico y situación jurídica) en subapartados
// con permisos propios: se guardan aparte, enlazados solo por el Nº de ficha, y cada consulta queda registrada.
// Campos tomados del Excel «fichas» (hojas PRE INGRESOS, HISTORIAL INGRESOS, DATOS PRINCIPALES, DATOS SOCIALES,
// SITUACION JURIDICA y CURSO CLINICO). Se instala con importStructure() y installFichas().

const { COUNTRIES } = require('../validators');
// informes: bases para los listados y los resúmenes (recuentos)
const LISTA = { kind: 'list', columns: ['_num', 'nombre', 'apellido1', 'apellido2', 'dni', 'casa', 'fecha_ingreso', 'estado'], group_by: '', page_per_group: false,
  date_field: '', period: '', sort: 'apellido1', dir: 'asc', layout: 'table', landscape: false, only_open: false, blank_cols: [], signature: '', notes: '', filters: [] };
const RESUMEN = { kind: 'summary', columns: [], metrics: [{ fn: 'count' }], rows_by: '', cols_by: '', date_field: 'fecha_ingreso', period: '', only_open: true, landscape: false, filters: [], notes: '' };
const PROVINCIAS = require('./municipios.json').provincias.map((p) => p.name);

const f = (key, label, type, width = 'md', extra = {}) => ({ key, label, type, width, show_in_list: 0, required: 0, unique_value: 0, height: 1, options: {}, ...extra });
const sel = (choices, more = {}) => ({ options: { choices, ...more } });
const list = { show_in_list: 1 };
/** Campo que solo se ve si otro tiene ciertos valores (p. ej. «¿Cuáles?» si Alergias = Sí). */
const si = (field, values, extra = {}) => ({ ...extra, options: { ...(extra.options || {}), show_if: { field, values } } });
const obs = (key, label = 'Observaciones') => f(key, label, 'textarea', 'full', { height: 2 });
const layout = (secs) => ({ tabs: false, items: secs.flatMap(([title, keys]) => [{ section: title }, ...keys]) });
// [título, campos, subapartado que se ve dentro de esa sección (p. ej. el historial de estancias)]
const layoutTabs = (secs) => ({ tabs: true, items: secs.flatMap(([title, keys, child]) => [{ section: title, ...(child ? { child } : {}) }, ...keys]) });

const SI_NO = ['Sí', 'No'];
const SI_NO_DESC = ['Sí', 'No', 'Desconoce'];
const ESTADO_CIVIL = ['Soltero/a', 'Casado/a', 'Pareja de hecho', 'Separado/a', 'Divorciado/a', 'Viudo/a'];
const PAISES = [...new Set(['España', ...Object.values(COUNTRIES).sort((a, b) => a.localeCompare(b, 'es')), 'Otro'])];
const PARENTESCO = ['Padre', 'Madre', 'Hijo/a', 'Hermano/a', 'Pareja', 'Cónyuge', 'Abuelo/a', 'Tío/a', 'Primo/a', 'Sobrino/a', 'Amigo/a', 'Profesional / trabajador social', 'Otro'];
const EXTRANJERO = PAISES.filter((p) => p !== 'España');
/** Domicilio desglosado (calle, piso, CP, provincia y municipio de la lista del INE). */
const domicilio = () => [
  f('domicilio', 'Calle / plaza y número', 'text', 'lg'),
  f('dom_piso', 'Piso / puerta', 'text', 'xs'),
  f('dom_cp', 'C.P.', 'text', 'xs'),
  f('dom_provincia', 'Provincia', 'select', 'sm', sel(PROVINCIAS)),
  f('dom_municipio', 'Municipio', 'lookup', 'md', { options: { list: 'municipio', depends_on: 'dom_provincia' } }),
];
const DOM_KEYS = ['domicilio', 'dom_piso', 'dom_cp', 'dom_provincia', 'dom_municipio'];
/** Persona de contacto con su parentesco y teléfono. */
const contacto = () => [
  f('contacto', 'Persona de contacto', 'text', 'md'),
  f('contacto_parentesco', 'Parentesco / relación', 'select', 'sm', sel(PARENTESCO)),
  f('contacto_telefono', 'Teléfono de contacto', 'phone', 'sm'),
];
const DOCUMENTOS = ['DNI / NIE / Pasaporte', 'Tarjeta sanitaria', 'Informe médico', 'Informe social', 'Empadronamiento', 'Documentos judiciales', 'Permiso de residencia', 'Otros'];

// ---------------------------------------------------------------- PRE-INGRESOS
// Las claves coinciden con las de la ficha: al dar ingreso se copian (y si la persona ya tiene ficha, se actualiza).
const preFields = [
  f('fecha', 'Fecha', 'date', 'sm', { required: 1, show_in_list: 1, options: { default: '{hoy}' } }),
  f('nombre', 'Nombre', 'text', 'md', { required: 1, show_in_list: 1 }),
  f('apellido1', 'Primer apellido', 'text', 'md', { required: 1, show_in_list: 1 }),
  f('apellido2', 'Segundo apellido', 'text', 'md'),
  f('dni', 'DNI / NIE / Pasaporte', 'docid', 'sm', { ...list, help: 'No obligatorio: muchas personas llegan sin documentación' }),
  f('fecha_nacimiento', 'Fecha de nacimiento', 'date', 'sm', { options: { show_age: true } }),
  f('nacionalidad', 'Nacionalidad', 'select', 'sm', sel(PAISES)),
  ...domicilio(),
  f('telefono', 'Teléfono', 'phone', 'sm', list),
  f('ficha', 'Ficha de la persona', 'link', 'md', { help: 'Se rellena sola al dar ingreso. Si al escribir el nombre o el DNI ya existe una ficha, se avisa: al vincularla se ve su último ingreso y su baja, y se recuperan sus datos personales.',
    options: { app: 'fichas', show: ['apellido1', 'apellido2', 'dni', 'estado', 'casa', 'fecha_ingreso', 'fecha_baja', 'tipo_baja'], suggest_from: ['dni', 'nombre', 'apellido1'],
      // datos personales que se recuperan de la ficha (los del ingreso —fecha, centro, casa— son nuevos)
      fill: ['nombre', 'apellido1', 'apellido2', 'dni', 'fecha_nacimiento', 'nacionalidad', 'domicilio', 'dom_piso', 'dom_cp', 'dom_provincia', 'dom_municipio',
        'telefono', 'estado_civil', 'patologia_dual', 'contacto', 'contacto_parentesco', 'contacto_telefono'] } }),
  obs('obs_datos'),
  // Derivación y situación
  f('derivacion', 'Derivación', 'select', 'sm', sel(SI_NO)),
  f('derivacion_quien', 'Profesional y/o institución que deriva', 'text', 'lg', si('derivacion', ['Sí'])),
  f('estado_civil', 'Estado civil', 'select', 'sm', { ...sel(ESTADO_CIVIL), help: 'Se pasa a la ficha al dar ingreso (y la actualiza si ya existía)' }),
  f('patologia_dual', 'Patología dual', 'select', 'sm', sel(SI_NO)),
  ...contacto(),
  f('problema', 'Problema que motiva la intervención', 'textarea', 'full', { height: 3 }),
  f('ingresos_anteriores', 'Ingresos anteriores en Reto', 'select', 'sm', sel(SI_NO)),
  f('ingresos_anteriores_com', 'Comentario sobre ingresos anteriores', 'text', 'lg', si('ingresos_anteriores', ['Sí'])),
  obs('obs_situacion'),
  // Documentos
  f('documentos', 'Documentos aportados', 'multiselect', 'full', { ...sel(DOCUMENTOS), height: 2 }),
  f('documentos_com', 'Comentario sobre los documentos', 'textarea', 'full', si('documentos', [], { height: 2 })),
  f('documentos_archivos', 'Copias de los documentos', 'file', 'full'),
  obs('obs_documentos'),
  // Valoración y asignación de centro
  f('estado', 'Estado', 'select', 'sm', { ...list, options: { choices: ['Pendiente', 'Aprobado', 'No admitido', 'Ingresado'],
    colors: { Pendiente: '#f59e0b', Aprobado: '#0ea5e9', 'No admitido': '#94a3b8', Ingresado: '#10b981' } } }),
  f('valoracion', 'Valoración (historial de ingresos, motivo de la decisión)', 'textarea', 'full', { height: 2 }),
  f('centro', 'Centro asignado', 'center', 'md', { ...list, help: 'Puede ser de otra comunidad: la ficha se crea en ese centro' }),
  f('casa', 'Casa', 'lookup', 'sm', { options: { list: 'casa', depends_on: 'centro' } }),
  f('fecha_ingreso', 'Fecha de ingreso', 'date', 'sm', list),
  f('hora_ingreso', 'Hora de ingreso', 'text', 'xs', { help: 'hh:mm' }),
  obs('obs_valoracion'),
];

// ---------------------------------------------------------------- FICHA (datos principales y sociales)
const SITUACION_FAMILIAR = ['Vive solo/a', 'Familia nuclear: pareja', 'Familia nuclear: hijos', 'Familia de origen: padre / madre', 'Familia de origen: hermano/a',
  'Familia extensa: abuelo/a', 'Familia extensa: tío/a', 'Familia extensa: primo/a', 'Familia extensa: nieto/a', 'Sin hogar', 'Otros'];
const SITUACION_ECONOMICA = ['Sin ingresos', 'Trabajador en activo', 'Trabajador en activo: baja', 'Trabajador en activo: excedencia', 'Prestación por desempleo',
  'Pensión no contributiva', 'Pensión contributiva', 'Pensión de viudedad', 'Pensión de jubilación', 'Pensión de orfandad', 'Otros'];

const fichaFields = [
  // Ingreso: centro (arriba, el de la ficha) y, dentro del centro, la casa
  f('estado', 'Estado', 'select', 'sm', { ...list, help: 'Pasa a «Baja» sola al poner la fecha de baja', options: { choices: ['En programa', 'Voluntario', 'Baja'],
    colors: { 'En programa': '#10b981', Voluntario: '#8b5cf6', Baja: '#94a3b8' }, default: 'En programa', set_if: { field: 'fecha_baja', value: 'Baja' } } }),
  f('casa', 'Casa', 'lookup', 'sm', { ...list, help: 'Las casas del centro de la ficha', options: { list: 'casa', depends_on: '_center' } }),
  f('fecha_ingreso', 'Fecha de ingreso', 'date', 'sm', { ...list, help: 'Si vuelve a ingresar: la fecha del nuevo ingreso (y borra la baja). Se abre otra estancia y la anterior queda en el historial', options: { default: '{hoy}' } }),
  f('hora_ingreso', 'Hora de ingreso', 'text', 'xs', { help: 'hh:mm', options: { default: '{ahora}' } }),
  f('voluntario_desde', 'Voluntario desde', 'date', 'sm', si('estado', ['Voluntario'])),
  f('foto', 'Foto', 'image', 'sm'),
  obs('obs_iniciales', 'Observaciones generales'),
  // Datos personales
  f('nombre', 'Nombre', 'text', 'md', { required: 1, show_in_list: 1 }),
  f('apellido1', 'Primer apellido', 'text', 'md', { required: 1, show_in_list: 1 }),
  f('apellido2', 'Segundo apellido', 'text', 'md', list),
  f('dni', 'DNI / NIE / Pasaporte', 'docid', 'sm', { ...list, unique_value: 1 }),
  f('sexo', 'Sexo', 'select', 'xs', sel(['Hombre', 'Mujer'])),
  f('fecha_nacimiento', 'Fecha de nacimiento', 'date', 'sm', { options: { show_age: true } }),
  f('pais_nacimiento', 'País de nacimiento', 'select', 'sm', { options: { choices: PAISES, default: 'España' } }),
  f('provincia_nacimiento', 'Provincia de nacimiento', 'select', 'sm', si('pais_nacimiento', ['España'], sel(PROVINCIAS))),
  f('ciudad_nacimiento', 'Municipio de nacimiento', 'lookup', 'md', si('pais_nacimiento', ['España'], { options: { list: 'municipio', depends_on: 'provincia_nacimiento' } })),
  f('ciudad_nacimiento_ext', 'Ciudad de nacimiento', 'text', 'md', si('pais_nacimiento', EXTRANJERO)),
  f('nacionalidad', 'Nacionalidad', 'select', 'sm', sel(PAISES)),
  f('tarjeta_sanitaria', 'Nº tarjeta sanitaria', 'text', 'sm'),
  f('nss', 'Nº Seguridad Social', 'text', 'sm'),
  obs('obs_personales'),
  // Contacto y familia
  f('telefono', 'Teléfono 1', 'phone', 'sm'),
  f('telefono2', 'Teléfono 2', 'phone', 'sm'),
  f('email', 'Email', 'email', 'md'),
  ...domicilio(),
  f('padre', 'Nombre del padre', 'text', 'md'),
  f('padre_telefono', 'Teléfono del padre', 'phone', 'sm'),
  f('madre', 'Nombre de la madre', 'text', 'md'),
  f('madre_telefono', 'Teléfono de la madre', 'phone', 'sm'),
  ...contacto(),
  obs('obs_contacto', 'Observaciones (las personas autorizadas a recibir información están en «Autorizados»)'),
  // (motivo, vía de acceso y derivación están en la pestaña «Ingreso»)
  // Datos sociales
  f('estado_civil', 'Estado civil', 'select', 'sm', sel(ESTADO_CIVIL)),
  f('num_hijos', 'Número de hijos', 'number', 'xs'),
  f('situacion_familiar', 'Situación familiar', 'multiselect', 'full', { ...sel(SITUACION_FAMILIAR), height: 2 }),
  f('situacion_familiar_otros', 'Situación familiar: otros', 'text', 'lg', si('situacion_familiar', ['Otros'])),
  f('tutelado', 'Tutelado', 'select', 'xs', sel(SI_NO)),
  f('tutor', 'Quién es el tutor', 'text', 'md', si('tutelado', ['Sí'])),
  f('apoyo_familiar', 'Apoyo familiar', 'select', 'sm', sel(['Sí', 'No', 'Otros'])),
  f('idiomas', 'Idiomas', 'text', 'md'),
  f('estudios', 'Nivel de estudios', 'select', 'sm', sel(['Sin estudios', 'Lee y escribe', 'Estudios primarios', 'Estudios secundarios', 'FP / Bachillerato', 'Universidad', 'Otros'])),
  f('situacion_economica', 'Situación económica / laboral', 'multiselect', 'full', { ...sel(SITUACION_ECONOMICA), height: 2 }),
  f('profesion', 'Profesión', 'text', 'md'),
  obs('obs_sociales'),
];

// ---------------------------------------------------------------- ESTANCIAS (historial de ingresos)
const estanciaFields = [
  f('fecha_ingreso', 'Fecha de ingreso', 'date', 'sm', { required: 1, show_in_list: 1, options: { default: '{hoy}', to_parent: 'fecha_ingreso', on_transfer_open: '{hoy}' } }),
  f('hora_ingreso', 'Hora de ingreso', 'text', 'xs', { help: 'hh:mm', options: { default: '{ahora}', to_parent: 'hora_ingreso', on_transfer_open: '{ahora}' } }),
  f('centro', 'Centro', 'center', 'md', { ...list, options: { on_transfer_open: '{destino}' } }),
  f('casa', 'Casa', 'lookup', 'sm', { ...list, options: { list: 'casa', depends_on: 'centro', to_parent: 'casa' } }),
  f('situacion', 'Situación', 'select', 'sm', { ...list, help: 'Se cierra sola al poner la fecha de baja en la ficha',
    options: { choices: ['En curso', 'Finalizada'], colors: { 'En curso': '#10b981', Finalizada: '#94a3b8' }, default: 'En curso', set_if: { field: 'fecha_baja', value: 'Finalizada' }, on_transfer_open: 'En curso' } }),
  f('etapa', 'La persona está', 'select', 'sm', { ...list, help: 'El estado de la ficha (en programa, voluntario o baja)',
    options: { choices: ['En programa', 'Voluntario', 'Baja'], colors: { 'En programa': '#10b981', Voluntario: '#8b5cf6', Baja: '#94a3b8' }, default: 'En programa',
      set_if: { field: 'fecha_baja', value: 'Baja' }, from_parent: 'estado', on_transfer_open: '{copiar}' } }),
  f('voluntario_desde', 'Voluntario desde', 'date', 'sm', si('etapa', ['Voluntario'], { options: { on_transfer_open: '{copiar}' } })),
  // de este ingreso (cambian de una vez a otra)
  f('motivo_ingreso', 'Motivo de ingreso', 'multiselect', 'lg', sel(['Desintoxicación', 'Recaída', 'Situación de calle', 'Prevención', 'Otros'])),
  f('via_acceso', 'Vía de acceso', 'multiselect', 'lg', sel(['Iniciativa propia', 'Derivación: hospital', 'Derivación: albergue', 'Derivación: servicios sociales', 'Orden judicial', 'Otros'])),
  f('derivacion_quien', 'Profesional y/o institución que deriva', 'text', 'lg'),
  obs('obs_ingreso', 'Observaciones del ingreso'),
  // Normas de ingreso
  f('normas_entregadas', 'Se le han leído y entregado las normas de ingreso', 'checkbox', 'lg'),
  f('normas_documento', 'Normas de ingreso firmadas (escaneadas)', 'file', 'lg'),
  f('normas_firma', 'Firma de las normas de ingreso', 'signature', 'md'),
  f('proteccion_datos_firma', 'Firma de la protección de datos', 'signature', 'md'),
  obs('obs_normas'),
  // Pertenencias
  f('pertenencias', 'Pertenencias que trae al ingresar', 'textarea', 'full', { height: 3, help: 'Ropa, objetos de valor, dinero, documentación, móvil, medicación…' }),
  f('pertenencias_fotos', 'Fotos de las pertenencias', 'image', 'full'),
  f('pertenencias_firma', 'Firma de conformidad con el inventario', 'signature', 'md'),
  obs('obs_pertenencias'),
  // Baja
  f('fecha_baja', 'Fecha de baja', 'date', 'sm', { ...list, options: { to_parent: 'fecha_baja', on_transfer_close: '{hoy}' } }),
  f('hora_baja', 'Hora de baja', 'text', 'xs', { help: 'hh:mm', options: { on_transfer_close: '{ahora}' } }),
  f('tipo_baja', 'Tipo de baja', 'select', 'sm', { ...list, options: { choices: ['Voluntaria', 'Terapéutica', 'Otra', 'Traslado'], on_transfer_close: 'Traslado' } }),
  f('motivo_terapeutica', 'Baja terapéutica', 'select', 'sm', si('tipo_baja', ['Terapéutica'], sel(['Salida del centro', 'Contratado', 'Otros']))),
  f('motivo_otros', '¿Qué otro motivo?', 'text', 'lg', si('motivo_terapeutica', ['Otros'])),
  f('traslado_fecha', 'Fecha del traslado', 'date', 'sm', si('tipo_baja', ['Traslado'], { options: { on_transfer_close: '{hoy}' } })),
  f('traslado_centro', 'Centro de destino', 'center', 'md', si('tipo_baja', ['Traslado'], { options: { on_transfer_close: '{destino}' } })),
  f('pertenencias_devueltas', 'Se le devuelven todas sus pertenencias, objetos de valor y documentación', 'checkbox', 'full', si('tipo_baja', [])),
  f('baja_firma', 'Firma de la persona', 'signature', 'md', si('tipo_baja', [])),
  f('se_niega', 'Se niega a firmar (firman 2 testigos)', 'checkbox', 'md', si('tipo_baja', [])),
  f('testigo1', 'Testigo 1 (nombre y DNI)', 'text', 'md', si('se_niega', ['Sí'])),
  f('testigo1_firma', 'Firma del testigo 1', 'signature', 'md', si('se_niega', ['Sí'])),
  f('testigo2', 'Testigo 2 (nombre y DNI)', 'text', 'md', si('se_niega', ['Sí'])),
  f('testigo2_firma', 'Firma del testigo 2', 'signature', 'md', si('se_niega', ['Sí'])),
  obs('obs_baja'),
];

// ---------------------------------------------------------------- CURSO CLÍNICO (datos sensibles)
const ADICCIONES = ['Tabaco', 'Alcohol', 'Alucinógenos', 'Anfetaminas', 'Cannabis', 'Cocaína', 'Éxtasis', 'Heroína', 'Hipnosedantes', 'Inhalantes',
  'Fentanilo', 'Metadona', 'Nuevas tecnologías', 'Ludopatía'];
const DSM = ['Demencia / Alzheimer', 'Esquizofrenia y otros trastornos psicóticos', 'Trastornos depresivos', 'Trastornos de ansiedad y/o estrés',
  'Trastorno obsesivo compulsivo', 'Trastorno sueño-vigilia', 'Trastorno de control de impulsos y conductas disruptivas',
  'Trastorno por uso de sustancias y trastornos adictivos', 'Trastorno de personalidad', 'Patología dual'];
const clinicoFields = [
  f('fecha', 'Fecha de la valoración', 'date', 'sm', { required: 1, show_in_list: 1 }),
  f('profesional', 'Profesional', 'user', 'md', list),
  // Situación clínica
  f('discapacidad', 'Discapacidad', 'select', 'xs', sel(SI_NO)),
  f('discapacidad_tipo', 'Tipo de discapacidad', 'multiselect', 'md', si('discapacidad', ['Sí'], sel(['Física', 'Psíquica', 'Sensorial']))),
  f('discapacidad_grado', 'Grado (%)', 'text', 'xs', si('discapacidad', ['Sí'])),
  f('vulnerabilidad', 'Situación de vulnerabilidad', 'select', 'xs', sel(SI_NO)),
  f('vulnerabilidad_porque', '¿Por qué?', 'text', 'lg', si('vulnerabilidad', ['Sí'])),
  f('fecha_analitica', 'Fecha de la última analítica', 'date', 'sm'),
  obs('obs_situacion'),
  // Alergias
  f('alergia_alimentaria', 'Alergias alimentarias', 'select', 'xs', sel(SI_NO)),
  f('alergia_alimentaria_cual', '¿Cuáles? (alimentarias)', 'text', 'lg', si('alergia_alimentaria', ['Sí'])),
  f('alergia_medicamentos', 'Alergias a medicamentos', 'select', 'xs', sel(SI_NO)),
  f('alergia_medicamentos_cual', '¿Cuáles? (medicamentos)', 'text', 'lg', si('alergia_medicamentos', ['Sí'])),
  f('alergia_otras', 'Otras alergias', 'select', 'xs', sel(SI_NO)),
  f('alergia_otras_cual', '¿Cuáles? (otras)', 'text', 'lg', si('alergia_otras', ['Sí'])),
  obs('obs_alergias'),
  // Enfermedades
  f('enfermedades', 'Enfermedades', 'multiselect', 'full', { ...sel(['Endocrinas', 'Cardiovasculares (dislipemias, colesterol, hipertensión…)', 'Digestivas',
    'Dermatológicas', 'Respiratorias', 'Urinarias', 'Sistema nervioso', 'Musculoesqueléticas', 'Otras']), height: 2 }),
  f('enfermedades_diagnostico', 'Diagnósticos', 'textarea', 'full', si('enfermedades', [], { height: 2 })),
  f('vih', 'VIH', 'select', 'xs', sel(SI_NO_DESC)), f('vih_tto', 'Tratamiento VIH', 'text', 'lg', si('vih', ['Sí'])),
  f('vhc', 'VHC', 'select', 'xs', sel(SI_NO_DESC)), f('vhc_tto', 'Tratamiento VHC', 'text', 'lg', si('vhc', ['Sí'])),
  f('vhb', 'VHB', 'select', 'xs', sel(SI_NO_DESC)), f('vhb_tto', 'Tratamiento VHB', 'text', 'lg', si('vhb', ['Sí'])),
  f('ets', 'ETS', 'select', 'xs', sel(SI_NO_DESC)), f('ets_tto', 'Tratamiento ETS', 'text', 'lg', si('ets', ['Sí'])),
  f('infecciosas_otras', 'Otras infecciosas y su tratamiento', 'text', 'full'),
  f('tuberculina', 'Tuberculina', 'select', 'xs', sel(SI_NO)),
  f('tuberculina_cuando', '¿Cuándo?', 'date', 'sm', si('tuberculina', ['Sí'])),
  f('tuberculina_resultado', 'Resultado', 'text', 'md', si('tuberculina', ['Sí'])),
  f('tbc', 'Tratamiento TBC', 'select', 'xs', sel(SI_NO)),
  f('tbc_cuando', '¿Cuándo?', 'date', 'sm', si('tbc', ['Sí'])),
  f('tbc_cual', '¿Cuál?', 'text', 'md', si('tbc', ['Sí'])),
  f('vacunas', 'Vacunas', 'multiselect', 'full', sel(['Covid', 'Gripe', 'Neumococo', 'VHS', 'Tétanos', 'VPH', 'Otras'])),
  f('tratamientos', 'Tratamientos habituales (medicación)', 'textarea', 'full', { height: 2 }),
  f('quirurgicas', 'Intervenciones quirúrgicas', 'select', 'xs', sel(SI_NO)),
  f('quirurgicas_cual', '¿Cuáles?', 'text', 'lg', si('quirurgicas', ['Sí'])),
  obs('obs_enfermedades'),
  // Adicciones
  f('adicciones', 'Adicciones', 'multiselect', 'full', { ...sel(ADICCIONES), height: 2 }),
  f('adiccion_principal', 'Sustancia principal (por la que ingresa)', 'select', 'md', si('adicciones', [], sel(ADICCIONES))),
  f('frecuencia', 'Frecuencia de consumo', 'select', 'sm', si('adicciones', [], sel(['Todos los días', 'Varias veces por semana', 'Esporádico']))),
  f('tiempo_consumo', 'Tiempo de consumo', 'select', 'sm', si('adicciones', [], sel(['Menos de 1 año', 'Entre 1 y 3 años', 'Más de 3 años']))),
  f('adicciones_detalle', 'Detalle por sustancia (frecuencia y tiempo de cada una)', 'textarea', 'full', si('adicciones', [], { height: 2 })),
  f('tto_previo', 'Tratamiento previo por drogas', 'select', 'xs', sel(SI_NO)),
  f('tto_previo_tipo', 'Tratamiento previo', 'select', 'md', si('tto_previo', ['Sí'], sel(['Por la misma droga que ingresa', 'Por una droga diferente', 'Por la misma droga y una diferente', 'Desconocido']))),
  f('tto_previo_donde', '¿Cuál y dónde?', 'text', 'lg', si('tto_previo', ['Sí'])),
  f('tto_opiaceos', 'Tratamiento sustitutivo con opiáceos', 'select', 'md', sel(['No', 'Alguna vez (no el último año)', 'Último año (no el último mes)', 'Último mes', 'Desconocido'])),
  f('tto_sustancia', 'Sustancia del tratamiento', 'multiselect', 'md', si('tto_opiaceos', ['Alguna vez (no el último año)', 'Último año (no el último mes)', 'Último mes'], sel(['Metadona', 'Buprenorfina', 'Otros']))),
  f('tto_tiempo', 'Tiempo de tratamiento', 'text', 'sm', si('tto_opiaceos', ['Alguna vez (no el último año)', 'Último año (no el último mes)', 'Último mes'])),
  obs('obs_adicciones'),
  // Salud mental
  f('salud_mental', 'Historial de salud mental', 'select', 'xs', sel(SI_NO)),
  f('psiquiatria', 'Ingresos previos en unidad de psiquiatría', 'select', 'xs', sel(SI_NO)),
  f('psiquiatria_cuando', 'Cuándo, periodo y dónde', 'text', 'full', si('psiquiatria', ['Sí'])),
  f('salud_mental_familia', 'Antecedentes familiares de salud mental', 'select', 'xs', sel(SI_NO)),
  f('salud_mental_familia_quien', '¿Quién?', 'text', 'md', si('salud_mental_familia', ['Sí'])),
  f('diagnosticos_dsm', 'Diagnósticos (DSM-5)', 'multiselect', 'full', { ...sel(DSM), height: 3 }),
  f('diagnosticado_por', 'Diagnosticado por (centro / profesional)', 'text', 'lg', si('diagnosticos_dsm', [])),
  f('informes', 'Informes médicos', 'file', 'full'),
  obs('obs_salud_mental'),
];

// ---------------------------------------------------------------- SITUACIÓN JURÍDICA (datos sensibles)
const juridicoFields = [
  f('fecha', 'Fecha', 'date', 'sm', { required: 1, show_in_list: 1 }),
  f('situacion_legal', 'Situación legal (extranjería)', 'select', 'md', { ...list, ...sel(['Regular', 'Sin permiso', 'Permiso de residencia', 'Permiso de trabajo',
    'Documentación en gestión', 'Refugiado / asilado', 'Indocumentado', 'Otros']) }),
  f('situacion_legal_otros', '¿Cuál?', 'text', 'md', si('situacion_legal', ['Otros'])),
  obs('obs_legal'),
  f('situacion_juridica', 'Situación jurídica', 'multiselect', 'full', { ...list, ...sel(['Sin antecedentes', 'Habiendo cumplido condena', 'Cumpliendo condena',
    'Pendiente de juicio', 'Con orden de alejamiento', 'Violencia de género', 'TBC (trabajos en beneficio de la comunidad)', 'Otros']), height: 2 }),
  f('juzgado', 'Juzgado', 'text', 'md', si('situacion_juridica', ['Habiendo cumplido condena', 'Cumpliendo condena', 'Pendiente de juicio', 'Con orden de alejamiento', 'Violencia de género', 'TBC (trabajos en beneficio de la comunidad)', 'Otros'])),
  f('procedimiento', 'Nº de procedimiento / ejecutoria', 'text', 'md', si('juzgado', [])),
  f('condena', 'Condena / medida (qué y hasta cuándo)', 'textarea', 'full', si('situacion_juridica', ['Cumpliendo condena', 'Con orden de alejamiento', 'TBC (trabajos en beneficio de la comunidad)'], { height: 2 })),
  f('fecha_juicio', 'Fecha del juicio', 'date', 'sm', si('situacion_juridica', ['Pendiente de juicio'])),
  f('presentaciones', 'Presentaciones / comparecencias', 'text', 'lg', si('situacion_juridica', ['Cumpliendo condena', 'Pendiente de juicio'])),
  f('abogado', 'Abogado/a y teléfono', 'text', 'lg', si('situacion_juridica', ['Habiendo cumplido condena', 'Cumpliendo condena', 'Pendiente de juicio', 'Con orden de alejamiento', 'Violencia de género', 'TBC (trabajos en beneficio de la comunidad)', 'Otros'])),
  f('documentos', 'Documentos judiciales', 'file', 'full'),
  obs('obs_juridica'),
];

// Ingreso, normas, pertenencias y baja: en la propia ficha (los mismos campos que tenía cada estancia)
const STAY_KEYS = ['motivo_ingreso', 'via_acceso', 'derivacion_quien', 'obs_ingreso', 'normas_entregadas', 'normas_documento', 'normas_firma',
  'proteccion_datos_firma', 'obs_normas', 'pertenencias', 'pertenencias_fotos', 'pertenencias_firma', 'obs_pertenencias', 'fecha_baja', 'hora_baja',
  'tipo_baja', 'motivo_terapeutica', 'motivo_otros', 'pertenencias_devueltas', 'baja_firma', 'se_niega', 'testigo1', 'testigo1_firma', 'testigo2',
  'testigo2_firma', 'obs_baja'];
const fromStay = (k) => {
  const x = estanciaFields.find((y) => y.key === k);
  const o = { ...(x.options || {}) };
  for (const d of ['to_parent', 'from_parent', 'on_transfer_open', 'on_transfer_close']) delete o[d];
  if (k === 'tipo_baja') o.choices = ['Voluntaria', 'Terapéutica', 'Otra'];
  if (k === 'fecha_baja') o.set_if = undefined;
  return { ...x, options: JSON.parse(JSON.stringify(o)), ...(k === 'fecha_baja' ? { show_in_list: 1 } : {}) };
};

const FICHAS = {
  format: 'erp-app-structure', version: 1,
  app: {
    key: 'fichas', name: 'Fichas', icon: '🪪', color: '#0d9488',
    description: 'Personas del programa de rehabilitación: ingreso (centro y casa), baja, datos personales y sociales, incidencias y datos sensibles separados',
    title_field: 'nombre', status_field: 'estado', closed_values: ['Baja'], open_label: 'En programa', closed_label: 'De baja', state_filter: 1,
    // inicio por defecto de quien tiene acceso a las fichas (cada persona lo puede cambiar)
    home_widgets: [
      { id: 'fx_casas', type: 'kpi', size: 'md', title: 'Personas en programa por casa', app: 'fichas', metric: 'count', only_open: true, group_by: 'casa', color: '#0d9488' },
      { id: 'fx_centros', type: 'kpi', size: 'sm', title: 'Por centro', app: 'fichas', metric: 'count', only_open: true, group_by: '_center', color: '#0d9488' },
      { id: 'fx_ccaa', type: 'kpi', size: 'sm', title: 'Por comunidad autónoma', app: 'fichas', metric: 'count', only_open: true, group_by: '_region', color: '#0891b2' },
      { id: 'fx_volunt', type: 'kpi', size: 'sm', title: 'Voluntarios', app: 'fichas', metric: 'count', group_by: 'casa', conds: [{ t: 'estado', op: 'eq', v: 'Voluntario' }], color: '#7c3aed' },
      { id: 'fx_ingresos', type: 'kpi', size: 'sm', title: 'Ingresos este mes', app: 'fichas', metric: 'count', period: 'month', date_field: 'fecha_ingreso', group_by: '_center', color: '#16a34a' },
      { id: 'fx_ultimos', type: 'list', size: 'md', title: 'Últimos ingresos', app: 'fichas', only_open: true, columns: ['nombre', 'apellido1', 'casa', 'fecha_ingreso'], sort: 'fecha_ingreso', dir: 'desc', limit: 8 },
    ],
    transfers: 1, no_company_move: 1, // cambio de centro: lo acepta el centro de destino (y allí se le asigna la casa)
    form_layout: layoutTabs([
      ['Ingreso', ['estado', 'casa', 'fecha_ingreso', 'hora_ingreso', 'voluntario_desde', 'motivo_ingreso', 'via_acceso', 'derivacion_quien', 'obs_ingreso', 'obs_iniciales']],
      ['Normas y pertenencias', ['normas_entregadas', 'normas_documento', 'normas_firma', 'proteccion_datos_firma', 'obs_normas', 'pertenencias', 'pertenencias_fotos', 'pertenencias_firma', 'obs_pertenencias']],
      ['Baja', ['fecha_baja', 'hora_baja', 'tipo_baja', 'motivo_terapeutica', 'motivo_otros', 'pertenencias_devueltas', 'baja_firma', 'se_niega', 'testigo1', 'testigo1_firma', 'testigo2', 'testigo2_firma', 'obs_baja']],
      ['Historial de estancias', [], 'fichas_estancias'],
      ['Datos personales', ['foto', 'nombre', 'apellido1', 'apellido2', 'dni', 'sexo', 'fecha_nacimiento', 'pais_nacimiento', 'provincia_nacimiento', 'ciudad_nacimiento', 'ciudad_nacimiento_ext', 'nacionalidad', 'tarjeta_sanitaria', 'nss', 'obs_personales']],
      ['Contacto y familia', ['telefono', 'telefono2', 'email', ...DOM_KEYS, 'padre', 'padre_telefono', 'madre', 'madre_telefono', 'contacto', 'contacto_parentesco', 'contacto_telefono', 'obs_contacto']],
      ['Datos sociales', ['estado_civil', 'num_hijos', 'situacion_familiar', 'situacion_familiar_otros', 'tutelado', 'tutor', 'apoyo_familiar', 'idiomas', 'estudios', 'situacion_economica', 'profesion', 'obs_sociales']],
    ]),
    fields: [...fichaFields, ...STAY_KEYS.map(fromStay)],
    reports: [
      { name: 'Personas en programa por centro', config: { ...LISTA, group_by: '_center', only_open: true } },
      { name: 'Personas por casa', config: { ...LISTA, columns: ['_num', 'nombre', 'apellido1', 'apellido2', 'dni', 'fecha_nacimiento', 'fecha_ingreso', 'estado'], group_by: 'casa', only_open: true } },
      { name: 'Mujeres en programa', config: { ...LISTA, group_by: '_center', only_open: true, filters: [{ t: 'sexo', op: 'eq', v: 'Mujer' }] } },
      { name: 'Personas de 65 años o más', config: { ...LISTA, columns: ['_num', 'nombre', 'apellido1', 'apellido2', 'dni', 'fecha_nacimiento', 'casa', 'estado'], group_by: '_center', only_open: true, filters: [{ t: 'fecha_nacimiento', op: 'agemin', v: '65' }] } },
      { name: 'Personas extranjeras', config: { ...LISTA, columns: ['_num', 'nombre', 'apellido1', 'apellido2', 'dni', 'nacionalidad', 'casa', 'estado'], group_by: 'nacionalidad', only_open: true, filters: [{ t: 'nacionalidad', op: 'not', v: 'España' }] } },
      { name: 'Resumen por nacionalidad', config: { ...RESUMEN, rows_by: 'nacionalidad', cols_by: 'sexo' } },
      { name: 'Resumen por edad y sexo', config: { ...RESUMEN, rows_by: 'age:fecha_nacimiento', cols_by: 'sexo' } },
      { name: 'Resumen por centro y estado', config: { ...RESUMEN, rows_by: '_center', cols_by: 'estado', only_open: false } },
      { name: 'Resumen por comunidad autónoma', config: { ...RESUMEN, rows_by: '_region', cols_by: 'sexo' } },
      { name: 'Resumen por casa', config: { ...RESUMEN, rows_by: 'casa', cols_by: 'sexo' } },
      { name: 'Resumen por consumos', config: { ...RESUMEN, rows_by: 'child:fichas_clinico.adicciones', cols_by: 'sexo',
        notes: 'Una persona con varios consumos cuenta en cada uno, así que la suma de filas puede ser mayor que el total de personas.' } },
    ],
    children: [
      {
        key: 'fichas_estancias', name: 'Estancias', icon: '🏠', color: '#10b981',
        description: 'Se abren al dar ingreso y se cierran solas al poner la fecha de baja en la ficha; cada reingreso abre otra y las anteriores quedan como historial',
        title_field: 'casa', status_field: 'situacion', closed_values: ['Finalizada'], open_label: 'En curso', closed_label: 'Finalizadas', timeline: 1,
        single_open: 1, // una sola en curso; al aceptar un traspaso se cierra (Traslado) y se abre otra en el centro de destino
        episodes: { start: 'fecha_ingreso', end: 'fecha_baja' }, // se llevan solas desde la ficha: nadie las crea ni las cierra a mano
        fields: estanciaFields,
        form_layout: layout([
          ['Ingreso', ['fecha_ingreso', 'hora_ingreso', 'centro', 'casa', 'situacion', 'etapa', 'voluntario_desde', 'motivo_ingreso', 'via_acceso', 'derivacion_quien', 'obs_ingreso']],
          ['Normas de ingreso y protección de datos', ['normas_entregadas', 'normas_documento', 'normas_firma', 'proteccion_datos_firma', 'obs_normas']],
          ['Pertenencias al ingresar', ['pertenencias', 'pertenencias_fotos', 'pertenencias_firma', 'obs_pertenencias']],
          ['Baja', ['fecha_baja', 'hora_baja', 'tipo_baja', 'motivo_terapeutica', 'motivo_otros', 'traslado_fecha', 'traslado_centro', 'pertenencias_devueltas',
            'baja_firma', 'se_niega', 'testigo1', 'testigo1_firma', 'testigo2', 'testigo2_firma', 'obs_baja']],
        ]),
      },
      {
        key: 'fichas_incidencias', name: 'Incidencias', icon: '⚠️', color: '#f59e0b',
        description: 'Problemas durante su paso por el programa: los ve quien atiende un nuevo ingreso',
        title_field: 'resumen', timeline: 1,
        fields: [
          f('fecha', 'Fecha', 'date', 'sm', { required: 1, show_in_list: 1 }),
          f('tipo', 'Tipo', 'select', 'sm', { ...list, options: { choices: ['Convivencia', 'Incumplimiento de normas', 'Consumo', 'Agresión', 'Salud', 'Abandono', 'Otro'],
            colors: { Agresión: '#ef4444', Consumo: '#f97316', Convivencia: '#f59e0b', 'Incumplimiento de normas': '#eab308', Salud: '#0ea5e9', Abandono: '#64748b', Otro: '#94a3b8' } } }),
          f('gravedad', 'Gravedad', 'select', 'sm', { ...list, options: { choices: ['Leve', 'Grave', 'Muy grave'], colors: { Leve: '#94a3b8', Grave: '#f59e0b', 'Muy grave': '#ef4444' } } }),
          f('resumen', 'Resumen', 'text', 'lg', { required: 1, show_in_list: 1 }),
          f('descripcion', 'Qué pasó', 'textarea', 'full', { height: 3 }),
          f('medidas', 'Medidas tomadas', 'textarea', 'full', { height: 2 }),
          f('readmision', 'Desaconseja un nuevo ingreso', 'checkbox', 'md', list),
          obs('observaciones'),
        ],
        form_layout: layout([['Incidencia', ['fecha', 'tipo', 'gravedad', 'resumen', 'descripcion', 'medidas', 'readmision', 'observaciones']]]),
      },
      {
        key: 'fichas_autorizados', name: 'Autorizados', icon: '👪', color: '#6366f1',
        description: 'Familiares y amigos a los que se puede dar información (autorización firmada)',
        title_field: 'nombre',
        fields: [
          f('nombre', 'Nombre y apellidos', 'text', 'lg', { required: 1, show_in_list: 1 }),
          f('dni', 'DNI / Pasaporte', 'text', 'sm', list),
          f('parentesco', 'Relación / parentesco', 'text', 'sm', list),
          f('telefono', 'Teléfono', 'text', 'sm', list),
          f('fecha', 'Fecha de la autorización', 'date', 'sm', list),
          f('documento', 'Autorización firmada (escaneada)', 'file', 'lg'),
          obs('observaciones'),
        ],
        form_layout: layout([['Persona autorizada', ['nombre', 'dni', 'parentesco', 'telefono', 'fecha', 'documento', 'observaciones']]]),
      },
      {
        key: 'fichas_tratamientos', name: 'Tratamientos', icon: '💊', color: '#db2777',
        description: 'Medicación que toma (del vademécum de la AEMPS), dosis y pauta. Datos sensibles: permisos propios y registro de consultas',
        title_field: 'medicamento', status_field: 'situacion', closed_values: ['Finalizado'], open_label: 'En curso', closed_label: 'Finalizados',
        own_perms: 1, audit_reads: 1,
        fields: [
          f('medicamento', 'Medicamento', 'lookup', 'lg', { required: 1, show_in_list: 1, help: 'Escribe parte del nombre o del principio activo (p. ej. «diazepam 5»)', options: { list: 'medicamento' } }),
          f('dosis', 'Dosis', 'text', 'sm', { required: 1, show_in_list: 1, help: 'p. ej. 1 comprimido, 5 mg, 10 ml' }),
          f('pauta', 'Pauta (cuándo)', 'multiselect', 'lg', { ...list, ...sel(['Ayunas', 'Desayuno', 'Comida', 'Merienda', 'Cena', 'Al acostarse', 'Si precisa', 'Otra']) }),
          f('pauta_otra', 'Otra pauta', 'text', 'md', si('pauta', ['Otra'])),
          f('via', 'Vía', 'select', 'sm', sel(['Oral', 'Sublingual', 'Inhalada', 'Tópica', 'Subcutánea', 'Intramuscular', 'Oftálmica', 'Ótica', 'Nasal', 'Rectal', 'Otra'])),
          f('fecha_inicio', 'Desde', 'date', 'sm', { ...list, options: { default: '{hoy}' } }),
          f('fecha_fin', 'Hasta', 'date', 'sm', list),
          f('situacion', 'Situación', 'select', 'sm', { ...list, options: { choices: ['En curso', 'Finalizado'], colors: { 'En curso': '#10b981', Finalizado: '#94a3b8' },
            default: 'En curso', set_if: { field: 'fecha_fin', value: 'Finalizado' } } }),
          f('prescrito_por', 'Prescrito por (médico / centro de salud)', 'text', 'md'),
          f('receta', 'Receta / informe', 'file', 'lg'),
          obs('observaciones'),
        ],
        form_layout: layout([['Tratamiento', ['medicamento', 'dosis', 'pauta', 'pauta_otra', 'via', 'fecha_inicio', 'fecha_fin', 'situacion', 'prescrito_por', 'receta', 'observaciones']]]),
      },
      {
        key: 'fichas_administraciones', name: 'Administración de medicación', icon: '🕒', color: '#be185d',
        description: 'Cada toma: si se ha administrado, cuándo y quién la ha administrado',
        title_field: 'medicamento', own_perms: 1, audit_reads: 1, timeline: 1,
        fields: [
          f('fecha', 'Fecha y hora', 'datetime', 'sm', { required: 1, show_in_list: 1, options: { default: '{ahora}' } }),
          f('medicamento', 'Medicamento', 'lookup', 'lg', { required: 1, show_in_list: 1, options: { list: 'medicamento' } }),
          f('dosis', 'Dosis', 'text', 'sm', list),
          f('administrado', '¿Se ha administrado?', 'select', 'sm', { required: 1, show_in_list: 1, options: { choices: ['Sí', 'No: la rechaza', 'No: no estaba', 'No: otro motivo'],
            colors: { Sí: '#10b981', 'No: la rechaza': '#ef4444', 'No: no estaba': '#f59e0b', 'No: otro motivo': '#94a3b8' }, default: 'Sí' } }),
          f('administrado_por', 'Administrado por', 'user', 'md', { required: 1, show_in_list: 1, options: { default: '{usuario}' } }),
          obs('observaciones'),
        ],
        form_layout: layout([['Toma', ['fecha', 'medicamento', 'dosis', 'administrado', 'administrado_por', 'observaciones']]]),
      },
      {
        key: 'fichas_clinico', name: 'Curso clínico', icon: '🩺', color: '#e11d48',
        description: 'Datos médicos y de consumos: aparte, con permisos propios y registro de quién los consulta',
        title_field: 'fecha', own_perms: 1, audit_reads: 1, timeline: 1,
        fields: clinicoFields,
        form_layout: layoutTabs([
          ['Situación clínica', ['fecha', 'profesional', 'discapacidad', 'discapacidad_tipo', 'discapacidad_grado', 'vulnerabilidad', 'vulnerabilidad_porque', 'fecha_analitica', 'obs_situacion']],
          ['Alergias', ['alergia_alimentaria', 'alergia_alimentaria_cual', 'alergia_medicamentos', 'alergia_medicamentos_cual', 'alergia_otras', 'alergia_otras_cual', 'obs_alergias']],
          ['Enfermedades y tratamientos', ['enfermedades', 'enfermedades_diagnostico', 'vih', 'vih_tto', 'vhc', 'vhc_tto', 'vhb', 'vhb_tto', 'ets', 'ets_tto', 'infecciosas_otras',
            'tuberculina', 'tuberculina_cuando', 'tuberculina_resultado', 'tbc', 'tbc_cuando', 'tbc_cual', 'vacunas', 'tratamientos', 'quirurgicas', 'quirurgicas_cual', 'obs_enfermedades']],
          ['Adicciones', ['adicciones', 'adiccion_principal', 'frecuencia', 'tiempo_consumo', 'adicciones_detalle', 'tto_previo', 'tto_previo_tipo', 'tto_previo_donde',
            'tto_opiaceos', 'tto_sustancia', 'tto_tiempo', 'obs_adicciones']],
          ['Salud mental', ['salud_mental', 'psiquiatria', 'psiquiatria_cuando', 'salud_mental_familia', 'salud_mental_familia_quien', 'diagnosticos_dsm', 'diagnosticado_por', 'informes', 'obs_salud_mental']],
        ]),
      },
      {
        key: 'fichas_juridico', name: 'Situación jurídica', icon: '⚖️', color: '#7c3aed',
        description: 'Situación legal y judicial (condenas, juicios, órdenes): con permisos propios y registro de consultas',
        title_field: 'fecha', own_perms: 1, audit_reads: 1, timeline: 1,
        fields: juridicoFields,
        form_layout: layout([
          ['Situación legal', ['fecha', 'situacion_legal', 'situacion_legal_otros', 'obs_legal']],
          ['Situación jurídica / curso legal', ['situacion_juridica', 'juzgado', 'procedimiento', 'condena', 'fecha_juicio', 'presentaciones', 'abogado', 'documentos', 'obs_juridica']],
        ]),
      },
    ],
  },
};

// Botón «Dar ingreso» del pre-ingreso: crea (o actualiza, si ya existe por DNI) la ficha con el centro, la casa y la fecha de
// ingreso, y deja el pre-ingreso como Ingresado. Si vuelve, se limpian los datos de su baja anterior.
const BAJA_KEYS = ['fecha_baja', 'hora_baja', 'tipo_baja', 'motivo_terapeutica', 'motivo_otros', 'pertenencias_devueltas', 'se_niega', 'testigo1', 'testigo2', 'obs_baja'];
const DAR_INGRESO = {
  id: 'daringreso', label: 'Dar ingreso', icon: '🏠', color: 'ok', width: 'md', action: 'convert',
  confirm: 'Se creará (o actualizará) la ficha de la persona en el centro y la casa asignados. ¿Continuar?',
  condition: { field: 'estado', op: 'eq', value: 'Aprobado' },
  target: 'fichas', match: ['dni'], link_field: 'ficha', center_field: 'centro', block_open: true,
  sets: [{ field: 'estado', value: 'Ingresado' }],
  target_sets: [{ field: 'estado', value: 'En programa' }, { field: 'fecha_ingreso', value: '{hoy}', if_empty: true }, ...BAJA_KEYS.map((field) => ({ field, value: '' }))],
};

const PREINGRESOS = {
  format: 'erp-app-structure', version: 1,
  app: {
    key: 'preingresos', name: 'Pre-ingresos', icon: '📝', color: '#f59e0b',
    description: 'Solicitudes de ingreso: datos iniciales, valoración, centro asignado y paso a ficha',
    title_field: 'nombre', status_field: 'estado', closed_values: ['No admitido', 'Ingresado'], open_label: 'Pendientes', closed_label: 'Resueltos', state_filter: 1,
    home_widgets: [
      { id: 'pi_pend', type: 'list', size: 'md', title: 'Pre-ingresos pendientes', app: 'preingresos', only_open: true, columns: ['fecha', 'nombre', 'apellido1', 'estado'], sort: 'fecha', dir: 'desc', limit: 8 },
    ],
    form_layout: layout([
      ['Datos de la persona', ['fecha', 'nombre', 'apellido1', 'apellido2', 'dni', 'fecha_nacimiento', 'nacionalidad', ...DOM_KEYS, 'telefono', 'ficha', 'obs_datos']],
      ['Derivación y situación', ['derivacion', 'derivacion_quien', 'estado_civil', 'patologia_dual', 'contacto', 'contacto_parentesco', 'contacto_telefono', 'problema', 'ingresos_anteriores', 'ingresos_anteriores_com', 'obs_situacion']],
      ['Documentos', ['documentos', 'documentos_com', 'documentos_archivos', 'obs_documentos']],
      ['Valoración y centro asignado', ['estado', 'valoracion', 'centro', 'casa', 'fecha_ingreso', 'hora_ingreso', { button: DAR_INGRESO }, 'obs_valoracion']],
    ]),
    fields: preFields,
  },
};

// ---------------------------------------------------------------- plantillas de impresión (PDF)
const T = (id, x, y, w, h, text, more = {}) => ({ id, type: 'text', x, y, w, h, text, size: 10, ...more });
const AUTORIZACION = {
  name: 'Autorización a familiares', app: 'fichas',
  config: { page: { size: 'A4', orientation: 'portrait' }, font: 'sans', elements: [
    { id: 'logo', type: 'logo', x: 15, y: 12, w: 40, h: 18 },
    T('tit', 15, 40, 180, 10, 'AUTORIZACIÓN PARA FACILITAR INFORMACIÓN A FAMILIARES Y AMIGOS', { size: 13, bold: true, align: 'center' }),
    T('ref', 150, 14, 45, 6, 'Ficha Nº {{_number}}', { size: 9, align: 'right' }),
    T('p1', 15, 58, 180, 12, 'D/Dña. {{nombre}} {{apellido1}} {{apellido2}} con DNI/Pasaporte {{dni}}', { size: 11 }),
    T('p2', 15, 72, 180, 14, 'AUTORIZA al Equipo del Centro a que, según criterio, faciliten información sobre su persona a los siguientes familiares y/o amigos:', { size: 11 }),
    { id: 'tabla', type: 'table', x: 15, y: 90, w: 180, h: 70, size: 10, child: 'fichas_autorizados', columns: ['nombre', 'dni', 'parentesco'], max_rows: 12, border: 0.2 },
    T('p3', 15, 168, 180, 10, 'En todo caso se respetará el derecho a la confidencialidad de los datos según la legislación vigente*.', { size: 11 }),
    T('p4', 15, 182, 180, 8, 'Para que conste y surta los efectos oportunos firma a fecha de hoy.', { size: 11 }),
    T('firma', 15, 200, 80, 8, 'FIRMA', { size: 11, bold: true }),
    T('fecha', 115, 200, 80, 8, '{{_hoy}}', { size: 11, align: 'right' }),
    { id: 'linea', type: 'line', x: 15, y: 235, w: 80, h: 0.3, border: 0.3 },
    T('ley', 15, 270, 180, 10, '* En cumplimiento del Reglamento de Protección de Datos UE/2016/679 del Parlamento Europeo y del Consejo de 27.04.2016.', { size: 8, italic: true }),
  ] },
};
const BAJA_VOLUNTARIA = {
  name: 'Baja voluntaria', app: 'fichas', refresh: true,
  config: { page: { size: 'A4', orientation: 'portrait' }, font: 'sans', elements: [
    { id: 'logo', type: 'logo', x: 15, y: 12, w: 40, h: 18 },
    T('ref', 120, 14, 75, 6, 'N.º Ref.: {{_number}}', { size: 10, align: 'right' }),
    T('tit', 15, 40, 180, 10, 'BAJA VOLUNTARIA', { size: 14, bold: true, align: 'center' }),
    T('p1', 15, 58, 180, 20, 'D/Dña. {{nombre}} {{apellido1}} {{apellido2}} con DNI/Pasaporte {{dni}} y domicilio en {{domicilio}} {{dom_piso}}, C.P. {{dom_cp}} {{dom_municipio}} ({{dom_provincia}})', { size: 11 }),
    T('man', 15, 82, 180, 8, 'MANIFIESTA:', { size: 11, bold: true }),
    T('p2', 15, 92, 180, 30, 'Que a las {{hora_baja}} horas del día {{fecha_baja}} abandona de forma voluntaria el programa de rehabilitación psicosocial de {{_empresa}}, llevando consigo todas sus pertenencias, objetos de valor y documentación, que le son entregados y recibe de conformidad.', { size: 11 }),
    T('p3', 15, 126, 180, 10, 'En todo caso respetará el derecho a la confidencialidad de los datos según la legislación vigente.', { size: 11 }),
    T('p4', 15, 138, 180, 8, 'Para que conste y surta los efectos oportunos firma a fecha de hoy, {{_hoy}}.', { size: 11 }),
    T('f1', 15, 156, 60, 6, 'FIRMA:', { size: 11, bold: true }),
    { id: 'sig', type: 'signature', x: 15, y: 163, w: 70, h: 28, field: 'baja_firma', border: 0.2 },
    T('neg', 15, 200, 180, 6, 'En caso de negativa, firman 2 testigos:', { size: 11 }),
    T('t1', 15, 208, 85, 6, 'FIRMA: {{testigo1}}', { size: 9 }),
    { id: 'sig1', type: 'signature', x: 15, y: 215, w: 80, h: 26, field: 'testigo1_firma', border: 0.2 },
    T('t2', 110, 208, 85, 6, 'FIRMA: {{testigo2}}', { size: 9 }),
    { id: 'sig2', type: 'signature', x: 110, y: 215, w: 80, h: 26, field: 'testigo2_firma', border: 0.2 },
  ] },
};
const INVENTARIO = {
  name: 'Inventario de pertenencias', app: 'fichas',
  config: { page: { size: 'A4', orientation: 'portrait' }, font: 'sans', elements: [
    { id: 'logo', type: 'logo', x: 15, y: 12, w: 40, h: 18 },
    T('ref', 120, 14, 75, 6, 'Ficha Nº {{_number}}', { size: 10, align: 'right' }),
    T('tit', 15, 40, 180, 10, 'INVENTARIO DE PERTENENCIAS AL INGRESAR', { size: 14, bold: true, align: 'center' }),
    T('p1', 15, 56, 180, 12, 'D/Dña. {{nombre}} {{apellido1}} {{apellido2}} con DNI/Pasaporte {{dni}}, que ingresa el {{fecha_ingreso}} en {{_center}} (casa {{casa}}), trae consigo:', { size: 11 }),
    { id: 'pert', type: 'field', x: 15, y: 74, w: 180, h: 110, field: 'pertenencias', size: 11, label: false, border: 0.2 },
    T('p2', 15, 190, 180, 8, 'Firma de conformidad con el inventario, a {{_hoy}}:', { size: 11 }),
    { id: 'sig', type: 'signature', x: 15, y: 200, w: 80, h: 30, field: 'pertenencias_firma', border: 0.2 },
  ] },
};
const TEMPLATES = [AUTORIZACION, BAJA_VOLUNTARIA, INVENTARIO];

// ---------------------------------------------------------------- roles propuestos (se pueden cambiar en Administración › Roles)
const P = (view, create = 0, edit = 0, del = 0, extra = {}) => ({ view, create, edit, delete: del, ...extra });
const ROLES = [
  ['Fichas · Acogida', 'Pre-ingresos, fichas, incidencias y autorizados. No ve datos médicos ni judiciales.',
    { preingresos: P(1, 1, 1), fichas: P(1, 1, 1), fichas_incidencias: P(1, 1, 1), fichas_autorizados: P(1, 1, 1) }],
  ['Fichas · Sanitario', 'Curso clínico (datos médicos y de consumos) y consulta de las fichas.',
    { fichas: P(1), fichas_incidencias: P(1), fichas_clinico: P(1, 1, 1, 0, { view_history: 1 }),
      fichas_tratamientos: P(1, 1, 1, 0, { view_history: 1 }), fichas_administraciones: P(1, 1, 1, 0, { view_history: 1 }) }],
  ['Fichas · Medicación', 'Ver los tratamientos y registrar cada toma (quién la da y cuándo). Se suma a Acogida para el personal de las casas.',
    { fichas: P(1), fichas_tratamientos: P(1), fichas_administraciones: P(1, 1) }],
  ['Fichas · Jurídico', 'Situación jurídica (condenas, juicios, órdenes) y consulta de las fichas.',
    { fichas: P(1), fichas_incidencias: P(1), fichas_juridico: P(1, 1, 1, 0, { view_history: 1 }) }],
  ['Fichas · Consulta', 'Solo ver pre-ingresos, fichas e incidencias. Sin datos médicos ni judiciales.',
    { preingresos: P(1), fichas: P(1), fichas_incidencias: P(1), fichas_autorizados: P(1) }],
];

// la ficha recupera de su estancia más reciente (la en curso o la de fecha más reciente) lo que no tenga
const FROM_STAY = ['casa', 'fecha_ingreso', 'hora_ingreso', 'voluntario_desde', ...STAY_KEYS];

module.exports = { FROM_STAY, STAY_KEYS, FICHAS, PREINGRESOS, TEMPLATES, ROLES, DAR_INGRESO };
