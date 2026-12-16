'use strict';
// Informes configurables por aplicación (listados para imprimir): columnas, agrupación, periodo, columnas en blanco y firma.

const META_COLS = ['_num', '_center', '_created_at', '_updated_at', '_updated_by'];
const GROUP_TYPES = ['select', 'user', 'group', 'checkbox'];
const PERIODS = ['', 'today', 'tomorrow', 'week', 'next7', 'month', 'prev_month', 'quarter', 'year', 'prev_year', 'future', 'past'];
// informes numéricos (resumen): filas por un campo o por fecha (día, semana, mes, trimestre, año), columnas opcionales y cálculos
const SUM_GROUP_TYPES = ['select', 'user', 'group', 'checkbox', 'lookup', 'center', 'multiselect'];
const BUCKETS = ['day', 'week', 'month', 'quarter', 'year'];
const FNS = ['count', 'sum', 'avg', 'min', 'max'];
const NUMERIC = ['number', 'decimal', 'miles', 'importe'];
const NO_COLUMN = ['password', 'signature', 'image'];

const err = (msg) => Object.assign(new Error(msg), { status: 400 });
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);

/** Valida y normaliza la configuración de un informe contra los campos de la app. */
function cleanReport(input, fields, app) {
  const c = input && typeof input === 'object' ? input : {};
  const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
  const okCol = (k) => META_COLS.includes(k) || (byKey[k] && !NO_COLUMN.includes(byKey[k].type));
  const kind = c.kind === 'summary' ? 'summary' : 'list';
  const columns = (Array.isArray(c.columns) ? c.columns : []).map(String).filter((k, i, a) => a.indexOf(k) === i && okCol(k)).slice(0, 30);
  if (kind === 'list' && !columns.length) throw err('Elige al menos un campo para el informe');
  // totales (listado): campos numéricos que se suman por grupo y en total
  const totals = (Array.isArray(c.totals) ? c.totals : []).map(String).filter((k, i, a) => a.indexOf(k) === i && byKey[k] && NUMERIC.includes(byKey[k].type)).slice(0, 10);
  // resumen: filas, columnas y cálculos
  const dim = (v, allowDate) => {
    const x = str(v, 80);
    if (!x) return '';
    if (x === '_center' || x === '_region') return x;
    if (/^child:[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(x)) return x; // dato de un subapartado (se comprueba al consultarlo)
    const a = x.match(/^age:([a-z][a-z0-9_]*)$/);
    if (a) { if (!byKey[a[1]] || byKey[a[1]].type !== 'date') throw err('Agrupación por edad no válida'); return x; }
    const m = x.match(/^date:([a-z][a-z0-9_]*):([a-z]+)$/);
    if (m) {
      if (!allowDate || !byKey[m[1]] || !['date', 'datetime'].includes(byKey[m[1]].type) || !BUCKETS.includes(m[2])) throw err('Agrupación por fecha no válida');
      return x;
    }
    if (!(byKey[x] && SUM_GROUP_TYPES.includes(byKey[x].type))) throw err('Campo de agrupación no válido');
    return x;
  };
  const rowsBy = kind === 'summary' ? dim(c.rows_by, true) : '';
  const colsBy = kind === 'summary' ? dim(c.cols_by, true) : '';
  if (colsBy && colsBy === rowsBy) throw err('Filas y columnas no pueden ser el mismo campo');
  const metrics = kind !== 'summary' ? [] : (Array.isArray(c.metrics) ? c.metrics : []).map((m) => ({ fn: String(m && m.fn), field: str(m && m.field, 50) }))
    .filter((m) => FNS.includes(m.fn) && (m.fn === 'count' ? !m.field : byKey[m.field] && NUMERIC.includes(byKey[m.field].type)))
    .map((m) => (m.fn === 'count' ? { fn: 'count' } : m))
    .filter((m, i, a) => a.findIndex((x) => x.fn === m.fn && x.field === m.field) === i).slice(0, 8);
  if (kind === 'summary' && !metrics.length) throw err('Elige al menos un cálculo (suma, número de registros…)');
  const groupBy = str(c.group_by, 50);
  if (groupBy && groupBy !== '_center' && !(byKey[groupBy] && GROUP_TYPES.includes(byKey[groupBy].type))) throw err('Campo de agrupación no válido');
  const dateField = str(c.date_field, 50);
  if (dateField && !(byKey[dateField] && ['date', 'datetime'].includes(byKey[dateField].type))) throw err('Campo de fecha no válido');
  const period = PERIODS.includes(c.period) ? c.period : '';
  const sort = str(c.sort, 50);
  if (sort && !(okCol(sort) || (byKey[sort] && ['date', 'datetime'].includes(byKey[sort].type)))) throw err('Campo de orden no válido');
  const blank = (Array.isArray(c.blank_cols) ? c.blank_cols : String(c.blank_cols || '').split(','))
    .map((x) => str(x, 40)).filter(Boolean).slice(0, 6);
  // condiciones fijas del informe: { t: campo | hija.campo | _region, op, v }
  const OPS = ['eq', 'not', 'in', 'like', 'notlike', 'has', 'hasnot', 'from', 'to', 'agemin', 'agemax', 'min', 'max', 'empty', 'filled'];
  const filters = (Array.isArray(c.filters) ? c.filters : []).slice(0, 20)
    .map((x) => ({ t: str(x && x.t, 120), op: String(x && x.op), v: str(x && x.v, 2000) }))
    .filter((x) => /^(_region|[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?)$/.test(x.t) && OPS.includes(x.op) && (x.t.includes('.') || x.t === '_region' || byKey[x.t]));
  return {
    kind, columns, totals, filters,
    rows_by: rowsBy, cols_by: colsBy, metrics,
    group_by: groupBy,
    page_per_group: !!c.page_per_group && !!groupBy,
    date_field: dateField,
    period: dateField ? period : '',
    sort, dir: c.dir === 'desc' ? 'desc' : 'asc',
    layout: c.layout === 'cards' ? 'cards' : 'table',
    landscape: !!c.landscape,
    only_open: !!c.only_open && !!app.status_field,
    blank_cols: blank,
    signature: str(c.signature, 120),
    notes: str(c.notes, 500),
  };
}

/** Informe por defecto de Recados: parte diario de trabajos por grupo (citas de hoy). */
function recadosDailyReport(fields) {
  const has = (k) => fields.some((f) => f.key === k);
  const cols = ['_num', 'fecha_realizado', 'titulo', 'solicitante', 'direccion', 'telefono', 'descripcion', 'prioridad', 'estado'].filter((k) => k.startsWith('_') || has(k));
  return {
    name: 'Parte diario por grupo',
    config: {
      columns: cols,
      group_by: has('grupo') ? 'grupo' : (has('asignado_a') ? 'asignado_a' : ''),
      page_per_group: true,
      date_field: has('fecha_realizado') ? 'fecha_realizado' : (has('fecha_limite') ? 'fecha_limite' : ''),
      period: 'today',
      sort: has('fecha_realizado') ? 'fecha_realizado' : '_num', dir: 'asc',
      layout: 'table', landscape: true, only_open: true,
      blank_cols: ['Hora llegada', 'Hora salida', 'Firma cliente'],
      signature: 'Firma del responsable del grupo',
      notes: '',
    },
  };
}

module.exports = { cleanReport, recadosDailyReport, META_COLS, GROUP_TYPES, SUM_GROUP_TYPES };
