'use strict';
// Periodos de los paneles de inicio (hoy, esta semana, este mes…): rango de fechas y periodos anteriores para comparar.
/** Rango de fechas de un periodo (fechas locales AAAA-MM-DD). */
function periodRange(period, now = new Date()) {
  const { ymd } = require('./notify');
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const dow = (now.getDay() + 6) % 7; // lunes = 0
  const fmt = (dt) => ymd(dt);
  switch (period) {
    case 'today': return [fmt(now), fmt(now)];
    case 'week': return [fmt(new Date(y, m, d - dow)), fmt(new Date(y, m, d - dow + 6))];
    case 'month': return [fmt(new Date(y, m, 1)), fmt(new Date(y, m + 1, 0))];
    case 'prev_month': return [fmt(new Date(y, m - 1, 1)), fmt(new Date(y, m, 0))];
    case 'year': return [fmt(new Date(y, 0, 1)), fmt(new Date(y, 11, 31))];
    case 'last30': return [fmt(new Date(y, m, d - 29)), fmt(now)];
    case 'next30': return [fmt(now), fmt(new Date(y, m, d + 30))];
    default: return null;
  }
}
/** Periodos que se pueden comparar con el anterior (y cuánto se desplazan). */
const PERIOD_STEP = { today: ['day', 1], week: ['day', 7], month: ['month', 1], prev_month: ['month', 1], year: ['year', 1], last30: ['day', 30], next30: ['day', 30] };
const PERIOD_PREV_LABEL = { today: 'ayer', week: 'semana anterior', month: 'mes anterior', prev_month: 'mes previo', year: 'año anterior', last30: '30 días anteriores', next30: '30 días anteriores' };
/** El rango del periodo, `k` periodos hacia atrás. */
function shiftedRange(period, k) {
  const [unit, n] = PERIOD_STEP[period];
  const now = new Date();
  const ref = unit === 'day' ? new Date(now.getFullYear(), now.getMonth(), now.getDate() - n * k)
    : unit === 'month' ? new Date(now.getFullYear(), now.getMonth() - n * k, Math.min(now.getDate(), 28)) : new Date(now.getFullYear() - n * k, now.getMonth(), Math.min(now.getDate(), 28));
  return periodRange(period, ref);
}

module.exports = { periodRange, shiftedRange, PERIOD_STEP, PERIOD_PREV_LABEL };
