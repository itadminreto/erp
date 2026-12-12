'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseVehicleDoc, fixVin, isVin, vinCheck, tipoFromCategory, fuelIn, codedPairs, parseDate } = require('../server/vehiculo');

// renglones de OCR con su caja [x, y, ancho, alto]; varias piezas en el mismo renglón
const ocr = (rows) => rows.flatMap((r, y) => (Array.isArray(r) ? r : [r]).map((t, x) => ({ t, c: 0.95, b: [x * 400, y * 40, 300, 30] })));

test('permiso de circulación con los códigos de la UE', () => {
  const v = parseVehicleDoc({ lines: ocr([
    'PERMISO DE CIRCULACIÓN', 'REINO DE ESPAÑA',
    ['A 1234 BCD', 'B 15/03/2018'], ['I 15/03/2018'],
    'C.1.1 ASOCIACION EJEMPLO', ['D.1 SEAT', 'D.2 5F'], 'D.3 LEON ST 1.6 TDI',
    'E VSSZZZ5FZKR123456', ['F.1 1.890', 'F.2 1890', 'G 1.320'], 'J M1',
    ['P.1 1.598', 'P.1.1 11,7', 'P.2 85', 'P.3 GASOIL'], 'S.1 5',
  ]) }, new Date('2026-12-12'));
  assert.equal(v.kind, 'permiso');
  assert.equal(v.matricula, '1234 BCD');
  assert.equal(v.bastidor, 'VSSZZZ5FZKR123456');
  assert.equal(v.marca, 'Seat');
  assert.equal(v.modelo, 'Leon ST 1.6 TDI');
  assert.equal(v.fecha_matriculacion, '2018-03-15');
  assert.equal(v.mma, 1890); assert.equal(v.masa, 1320);
  assert.equal(v.cilindrada, 1598); assert.equal(v.potencia_kw, 85); assert.equal(v.combustible, 'Gasóleo'); assert.equal(v.plazas, 5);
  assert.deepEqual(v.tipos, ['Turismo']);
  assert.equal(v.ok, true, v.warnings.join(' / '));
  assert.ok(!JSON.stringify(v).includes('ASOCIACION'), 'no lee el titular');
});

test('ficha técnica antigua con palabras y confusiones del OCR', () => {
  const v = parseVehicleDoc({ lines: ocr([
    'TARJETA DE INSPECCIÓN TÉCNICA DE VEHÍCULOS', 'Matrícula: M-4521-XZ',
    'Marca: RENAULT', 'Denominación comercial: KANGOO EXPRESS', 'Nº de bastidor', 'VF1FC0OAH12345678',
    'Tara  1.240 kg', 'M.M.A.  1.950 kg', 'Cilindrada  1.461 cm3', 'Potencia fiscal 11,25', 'Potencia máxima 55 kW', 'Nº de plazas 2', 'Combustible: Gasóleo',
    'Categoría N1', 'Fecha de primera matriculación 02-06-1999',
  ]) }, new Date('2026-12-12'));
  assert.equal(v.kind, 'ficha');
  assert.equal(v.matricula, 'M-4521-XZ');
  assert.equal(v.bastidor, 'VF1FC00AH12345678', 'la O del OCR pasa a 0');
  assert.equal(v.marca, 'Renault'); assert.equal(v.modelo, 'Kangoo Express');
  assert.equal(v.masa, 1240); assert.equal(v.mma, 1950); assert.equal(v.cilindrada, 1461);
  assert.equal(v.potencia_kw, 55, 'no confunde la potencia fiscal'); assert.equal(v.plazas, 2); assert.equal(v.combustible, 'Gasóleo');
  assert.equal(v.fecha_matriculacion, '1999-06-02');
  assert.deepEqual(v.tipos, ['Furgoneta', 'Vehículo ligero']);
});

test('PDF por renglones, marca deducida del bastidor y avisos', () => {
  const pdf = (rows) => rows.map((t) => ({ t, c: 1, b: [0, 0, 0, 0] }));
  const v = parseVehicleDoc({ lines: pdf(['Permiso de circulación electrónico', 'A 5678 FGH', 'E WVWZZZ1KZ8W123456', 'D.1 MERCEDES-BENZ', 'B 01/01/2030']) }, new Date('2026-12-12'));
  assert.equal(v.matricula, '5678 FGH');
  assert.ok(v.warnings.some((w) => /Volkswagen/.test(w)), 'bastidor de VW con marca Mercedes');
  assert.ok(v.warnings.some((w) => /posterior a hoy/.test(w)));
  assert.equal(v.ok, false);
  const w = parseVehicleDoc({ lines: pdf(['E WF0XXXTTGXKA12345']) });
  assert.equal(w.marca, 'Ford'); assert.equal(w.checks.marca_por_bastidor, true);
});

test('una letra dentro de un texto no es un código', () => {
  assert.deepEqual(codedPairs('D.3 CLASE A 180 D  E WDD1760421J123456').map((p) => p.code), ['D.3', 'E']);
  assert.equal(codedPairs('D.3 CLASE A 180 D  E WDD1760421J123456')[0].value, 'CLASE A 180 D');
  assert.deepEqual(codedPairs('P.1 1968  P.1.1 14,5  P.2 110').map((p) => p.code), ['P.1', 'P.1.1', 'P.2']);
  assert.equal(codedPairs('D.l Marca: IVECO')[0].code, 'D.1');
  assert.equal(codedPairs('D.l Marca: IVECO')[0].value, 'IVECO');
});

test('bastidor, categoría, combustible y fechas', () => {
  assert.equal(fixVin('wvw zzz 1kz 8w 12345o'), 'WVWZZZ1KZ8W123450');
  assert.equal(isVin('WVWZZZ1KZ8W123456'), true);
  assert.equal(isVin('WVWZZZ1KZ8W12345'), false);
  assert.equal(isVin('ABCDEFGHJKLMNPRST'), false, 'sin números no es un bastidor');
  assert.equal(vinCheck('1M8GDM9AXKP042788'), true);
  assert.equal(vinCheck('1M8GDM9A1KP042788'), false);
  assert.deepEqual(tipoFromCategory('N3'), ['Camión', 'Vehículo pesado']);
  assert.deepEqual(tipoFromCategory('L3e'), ['Motocicleta', 'Moto']);
  assert.deepEqual(tipoFromCategory('O4'), ['Semirremolque', 'Remolque']);
  assert.equal(fuelIn('DIESEL'), 'Gasóleo'); assert.equal(fuelIn('Gasolina'), 'Gasolina'); assert.equal(fuelIn('ELÉCTRICO'), 'Eléctrico'); assert.equal(fuelIn('Híbrido gasolina'), 'Híbrido');
  assert.equal(fuelIn('G'), 'Gasolina');
  assert.equal(parseDate('7.11.98'), '1998-11-07'); assert.equal(parseDate('31/02/2020'), '');
});
