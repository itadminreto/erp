'use strict';
// Lectura del informe de la ITV: resultado, fechas, kilómetros, estación y matrícula; campos de la ficha.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseItv, itvFields } = require('../server/itv');

const y = new Date().getFullYear();
test('informe favorable con etiquetas', () => {
  const y = new Date().getFullYear() - 1; // una inspección ya pasada (con el año en curso, entre enero y mayo sería futura)
  const r = parseItv({ lines: ['INFORME DE INSPECCIÓN TÉCNICA DE VEHÍCULOS', 'Estación ITV nº 3901 - Santander (El Bojar)', 'Matrícula: 4821 KLM   Bastidor: VF1FL000567891234',
    'Tipo de inspección: Periódica', `Fecha de inspección: 12/05/${y}`, 'Lectura del cuentakilómetros: 145.230 km', 'RESULTADO DE LA INSPECCIÓN: FAVORABLE',
    `Fecha límite de validez: 12/05/${y + 1}`] });
  assert.equal(r.resultado, 'Favorable'); assert.equal(r.favorable, true); assert.equal(r.tipo, 'Periódica');
  assert.equal(r.fecha, `${y}-05-12`); assert.equal(r.proxima, `${y + 1}-05-12`); assert.equal(r.km, 145230);
  assert.equal(r.matricula, '4821 KLM'); assert.match(r.estacion, /3901/); assert.ok(r.found); assert.ok(r.ok, r.warnings.join('; '));
});

test('desfavorable: aviso visible y el plazo para volver', () => {
  const r = parseItv({ lines: ['ITV Cantabria', 'Resultado', 'DESFAVORABLE', 'Defectos graves: 1.1.3 Frenado', `Fecha ${'  '}03-02-${y}`, 'Próxima inspección antes de', `03-04-${y}`, 'Kilometraje', '98 450'] });
  assert.equal(r.resultado, 'Desfavorable'); assert.equal(r.favorable, false); assert.equal(r.proxima, `${y}-04-03`); assert.equal(r.km, 98450);
  assert.match(r.warnings[0], /no ha pasado la ITV/); assert.equal(r.ok, false);
});

test('sin etiquetas de fecha: la inspección y otra a un año; un papel cualquiera no es una ITV', () => {
  const r = parseItv({ lines: ['Inspección técnica de vehículos', 'Favorable con defectos leves', `20/06/${y}`, `20/06/${y + 1}`] });
  assert.equal(r.fecha, `${y}-06-20`); assert.equal(r.proxima, `${y + 1}-06-20`); assert.equal(r.resultado, 'Favorable con defectos leves');
  assert.equal(parseItv({ lines: ['FACTURA 123', `01/01/${y}`] }).found, false);
});

test('campos: la próxima ITV es la del aviso; los km, los de la ficha', () => {
  const fields = [{ key: 'matricula', label: 'Matrícula', type: 'plate' }, { key: 'km', label: 'Kilómetros', type: 'number' },
    { key: 'itv_proxima', label: 'Próxima ITV', type: 'date' }, { key: 'seguro_vencimiento', label: 'Vencimiento seguro', type: 'date' }, { key: 'fecha_itv_x', label: 'Fecha ITV', type: 'date' }];
  assert.deepEqual(itvFields(fields), { matricula: 'matricula', proxima: 'itv_proxima', fecha: 'fecha_itv_x', resultado: null, km: 'km' });
  assert.equal(itvFields(fields, {}, { rules: [{ name: 'Vencimiento del seguro', date_field: 'seguro_vencimiento' }, { name: 'Pasar la ITV', date_field: 'fecha_itv_x' }] }).proxima, 'fecha_itv_x');
});
