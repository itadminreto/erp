'use strict';
// Lectura de multas de tráfico: organismo, expediente, fecha, lugar, hecho, precepto, importes, puntos, matrícula y plazo.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseFine, PLAZO_DIAS } = require('../server/multa');

const y = new Date().getFullYear() - 1;
const plus = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

test('notificación de denuncia de la DGT', () => {
  const r = parseFine({ lines: ['MINISTERIO DEL INTERIOR', 'DIRECCIÓN GENERAL DE TRÁFICO', 'Jefatura Provincial de Tráfico de Cantabria',
    'NOTIFICACIÓN DE DENUNCIA', 'Nº de expediente: 390123456789', 'Titular: PERSONA DE PRUEBA', `Fecha de la denuncia: 14/03/${y}   Hora: 10:45`,
    'Lugar: A-67 km 182,5 Torrelavega (sentido Santander)', 'Vehículo: RENAULT KANGOO   Matrícula: 4821 KLM',
    'Hecho denunciado: Circular a 112 km/h teniendo limitada la velocidad máxima a 90 km/h.',
    'Precepto infringido: Art. 48.1 RGC', 'Puntos a detraer: 2', 'Importe de la multa: 300,00 €', 'Con reducción del 50 %: 150,00 €',
    `Fecha de notificación: 20/03/${y}`] });
  assert.ok(r.found);
  assert.equal(r.organismo, 'DGT'); assert.equal(r.expediente, '390123456789'); assert.equal(r.clase, 'Notificación de denuncia');
  assert.equal(r.fecha, `${y}-03-14`); assert.equal(r.hora, '10:45'); assert.match(r.lugar, /A-67 km 182,5/);
  assert.match(r.hecho, /^Circular a 112 km\/h/); assert.equal(r.precepto, 'Art. 48.1 RGC');
  assert.equal(r.importe, 300); assert.equal(r.importe_reducido, 150); assert.equal(r.puntos, 2); assert.equal(r.matricula, '4821 KLM');
  assert.equal(r.notificacion, `${y}-03-20`); assert.equal(r.plazo, plus(`${y}-03-20`, PLAZO_DIAS)); assert.equal(r.plazo_desde, 'notificacion');
  assert.ok(r.ok, r.warnings.join('; '));
  assert.ok(!JSON.stringify(r).includes('PERSONA'), 'el titular no se lee');
});

test('multa de un ayuntamiento, valores en el renglón de debajo y sin puntos', () => {
  const r = parseFine({ lines: ['EXCMO. AYUNTAMIENTO DE SANTANDER', 'Policía Local', 'Boletín de denuncia nº', 'B-2024/001234', 'Fecha', `02/07/${y}`,
    'Hora', '18.20 h', 'Lugar de la infracción', 'Calle Jesús de Monasterio, 12', 'Hechos:', 'ESTACIONAR EN LUGAR PROHIBIDO DEBIDAMENTE SEÑALIZADO',
    'Ordenanza Municipal de Tráfico, artículo 39', 'Sin pérdida de puntos', 'Matrícula 1234-BCD', 'Importe 90,00 €', 'Pronto pago 45,00 €'] });
  assert.equal(r.organismo, 'Ayuntamiento de Santander'); assert.equal(r.expediente, 'B-2024/001234');
  assert.equal(r.fecha, `${y}-07-02`); assert.equal(r.hora, '18:20'); assert.match(r.lugar, /Jesús de Monasterio/);
  assert.match(r.hecho, /^Estacionar en lugar prohibido/); assert.equal(r.puntos, 0);
  assert.equal(r.importe, 90); assert.equal(r.importe_reducido, 45); assert.equal(r.matricula, '1234 BCD');
  assert.equal(r.plazo_desde, 'hoy'); assert.ok(r.warnings.some((w) => /desde hoy/.test(w)));
});

test('requerimiento para identificar al conductor; un papel cualquiera no es una multa', () => {
  const r = parseFine({ lines: ['Dirección General de Tráfico', 'REQUERIMIENTO DE IDENTIFICACIÓN DEL CONDUCTOR', 'Expediente 391122334455',
    'Matrícula 9999 ZZZ', `Fecha ${'  '}05/05/${y}`, 'Importe 200 euros'] });
  assert.equal(r.clase, 'Requerimiento de identificación del conductor'); assert.equal(r.matricula, '9999 ZZZ'); assert.equal(r.importe, 200);
  assert.equal(r.importe_reducido, undefined);
  assert.equal(parseFine({ lines: ['FACTURA 123', `01/01/${y}`, 'Total 12,00 €'] }).found, false);
});
