'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHealthCard, checkNss, nssIn, parseDate, sameName } = require('../server/sanitaria');

const ocr = (rows) => rows.flatMap((r, y) => (Array.isArray(r) ? r : [r]).map((t, x) => ({ t, c: 0.95, b: [x * 400, y * 40, 300, 30] })));
const HOY = new Date('2026-12-12');

test('nº de la Seguridad Social: control módulo 97', () => {
  assert.equal(checkNss('391234567858'), '39/12345678/58');
  assert.equal(checkNss('39 12345678 59'), '', 'control erróneo');
  assert.equal(checkNss('280123456742'), '28/01234567/42', 'número de menos de 8 cifras');
  assert.equal(nssIn('NAF: 33/87654321/34  otro 1234'), '33/87654321/34');
  assert.equal(nssIn('Nº SS 39 1234567 8 58'), '', 'sin la forma 2+8+2 no se adivina');
  assert.equal(nssIn('39/12345678/5O'.replace('O', '8')), '39/12345678/58');
});

test('tarjeta autonómica: CIP, código SNS, nombre «APELLIDOS, NOMBRE», caducidad y código de barras', () => {
  const v = parseHealthCard({ lines: ocr([
    'Gobierno de Cantabria', 'Servicio Cántabro de Salud', 'TARJETA SANITARIA INDIVIDUAL',
    'GARCÍA LÓPEZ, MARÍA JOSÉ', 'CIP: CNTB 0123456789', 'Cód. SNS BBBBBBBBQR648597', 'Nº S.S. 39 12345678 58', 'Válida hasta 05/2030',
  ]), codes: ['CNTB0123456789'] }, HOY);
  assert.equal(v.kind, 'tsi'); assert.equal(v.comunidad, 'Cantabria');
  assert.equal(v.cip, 'CNTB0123456789'); assert.equal(v.checks.cip, true, 'coincide con el código de barras');
  assert.equal(v.sns, 'BBBBBBBBQR648597');
  assert.equal(v.nss, '39/12345678/58');
  assert.equal(v.apellidos, 'GARCÍA LÓPEZ'); assert.equal(v.nombre, 'MARÍA JOSÉ');
  assert.equal(v.caducidad, '2030-05-31');
  assert.equal(v.ok, true, v.warnings.join(' / '));
});

test('tarjeta sin etiquetas: el CIP sale del código de barras, el nombre sin coma no se parte', () => {
  const v = parseHealthCard({ lines: ocr(['Comunidad de Madrid', 'Tarjeta Sanitaria', 'ANA BELÉN RUIZ PÉREZ', 'Caduca 31/12/2025']), codes: ['1234567890'] }, HOY);
  assert.equal(v.comunidad, 'Madrid');
  assert.equal(v.cip, '1234567890'); assert.equal(v.de_barras, true);
  assert.equal(v.nombre_completo, 'ANA BELÉN RUIZ PÉREZ'); assert.equal(v.nombre, ''); assert.equal(v.apellidos, '');
  assert.ok(v.warnings.some((w) => /caducada/.test(w))); assert.equal(v.ok, false);
});

test('tarjeta sanitaria europea: campos numerados', () => {
  const v = parseHealthCard({ lines: ocr([
    'TARJETA SANITARIA EUROPEA', 'ES', '3. Apellidos', 'MARTÍN SANZ', '4. Nombre', 'PEDRO', '5. Fecha de nacimiento 14/02/1985',
    '6. Número de identificación personal', '28 01234567 42', '7. Número de identificación de la institución', '28000 - INSS',
    '8. Número de identificación de la tarjeta', '80724000012345678901', '9. Fecha de caducidad 30/06/2028',
  ]) }, HOY);
  assert.equal(v.kind, 'tse');
  assert.equal(v.apellidos, 'MARTÍN SANZ'); assert.equal(v.nombre, 'PEDRO');
  assert.equal(v.fecha_nacimiento, '1985-02-14'); assert.equal(v.nss, '28/01234567/42');
  assert.equal(v.cip, '80724000012345678901'); assert.equal(v.caducidad, '2028-06-30');
  assert.match(v.institucion, /INSS/);
});

test('nada legible y fechas', () => {
  const v = parseHealthCard({ lines: ocr(['hola']) });
  assert.equal(v.found, false);
  assert.equal(parseDate('12/2027', true), '2027-12-31'); assert.equal(parseDate('02/28', true), '2028-02-29');
  assert.equal(parseDate('31/02/2020'), '');
  assert.equal(sameName('María José García López', 'GARCIA LOPEZ, MARIA JOSE'), true);
  assert.equal(sameName('Pedro Martín Sanz', 'ANA RUIZ PEREZ'), false);
});
