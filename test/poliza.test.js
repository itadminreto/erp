'use strict';
// Lectura de la póliza del seguro de un vehículo: aseguradora, nº de póliza, fechas, prima, matrícula y modalidad.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parsePolicy, policyFields } = require('../server/poliza');

const year = new Date().getFullYear() + 1;
test('póliza con etiquetas en renglones (estilo Mapfre)', () => {
  const r = parsePolicy({ lines: [
    'MAPFRE ESPAÑA COMPAÑÍA DE SEGUROS Y REASEGUROS, S.A.', 'CONDICIONES PARTICULARES - SEGURO DE AUTOMÓVILES',
    'Nº de póliza: 0961780123456', 'Tomador: ASOCIACIÓN EJEMPLO', 'Matrícula: 4821 KLM   Marca/Modelo: RENAULT TRAFIC',
    `Efecto: 01/03/${year - 1}   Vencimiento: 01/03/${year}`, 'Modalidad: Todo riesgo con franquicia de 300 €', 'Prima total: 1.234,56 €', 'MAPFRE - www.mapfre.es'] });
  assert.equal(r.aseguradora, 'Mapfre'); assert.equal(r.poliza, '0961780123456'); assert.equal(r.matricula, '4821 KLM');
  assert.equal(r.efecto, `${year - 1}-03-01`); assert.equal(r.vencimiento, `${year}-03-01`); assert.equal(r.prima, 1234.56);
  assert.match(r.modalidad, /^Todo riesgo con franquicia/); assert.ok(r.ok, r.warnings.join('; ')); assert.ok(r.found);
});

test('«desde … hasta …», etiqueta y valor en renglones distintos, fechas con el mes en letra', () => {
  const r = parsePolicy({ lines: [
    'Línea Directa Aseguradora', 'PÓLIZA NÚMERO', 'AB-778123/04', `Duración: desde las 00:00 h del 15 de junio de ${year - 1} hasta las 24:00 h del 14 de junio de ${year}`,
    'Vehículo asegurado 1234 BCD', 'Terceros ampliado', 'Total recibo', '412,80'] });
  assert.equal(r.aseguradora, 'Línea Directa'); assert.equal(r.poliza, 'AB-778123/04'); assert.equal(r.matricula, '1234 BCD');
  assert.equal(r.efecto, `${year - 1}-06-15`); assert.equal(r.vencimiento, `${year}-06-14`); assert.equal(r.prima, 412.8); assert.equal(r.modalidad, 'Terceros ampliado');
});

test('sin etiquetas de fecha: dos fechas separadas un año; avisos de lo que falta', () => {
  const r = parsePolicy({ lines: ['Seguro del automóvil', 'Allianz Seguros', `Emitido el 20/02/${year - 1}`, `Periodo 01/03/${year - 1} - 01/03/${year}`] });
  assert.equal(r.aseguradora, 'Allianz'); assert.equal(r.efecto, `${year - 1}-03-01`); assert.equal(r.vencimiento, `${year}-03-01`);
  assert.equal(r.ok, false); assert.ok(r.warnings.some((w) => /póliza/.test(w)));
  assert.equal(parsePolicy({ lines: ['FACTURA 123', 'TOTAL 45,00 EUR'] }).found, false);
});

test('cajas del OCR sueltas: se juntan por renglones', () => {
  const box = (t, x, y) => ({ t, b: [x, y, 200, 30] });
  const r = parsePolicy({ lines: [box('AXA Seguros Generales', 50, 20), box('Nº Póliza', 50, 100), box('77-88123456', 300, 102),
    box('Fecha de efecto', 50, 150), box(`10/01/${year - 1}`, 300, 151), box('Fecha de vencimiento', 50, 200), box(`10/01/${year}`, 300, 198), box('Prima total', 50, 250), box('689,00 €', 300, 251)] });
  assert.equal(r.aseguradora, 'AXA'); assert.equal(r.poliza, '77-88123456'); assert.equal(r.efecto, `${year - 1}-01-10`); assert.equal(r.vencimiento, `${year}-01-10`); assert.equal(r.prima, 689);
});

test('campos del seguro en la app de vehículos', () => {
  const m = policyFields([{ key: 'matricula', label: 'Matrícula', type: 'plate' }, { key: 'seguro_compania', label: 'Aseguradora', type: 'select' },
    { key: 'seguro_poliza', label: 'Nº póliza', type: 'text' }, { key: 'seguro_importe', label: 'Importe (€)', type: 'decimal' }, { key: 'itv_importe', label: 'Importe ITV', type: 'decimal' },
    { key: 'seguro_alta', label: 'Alta del seguro', type: 'date' }, { key: 'seguro_vencimiento', label: 'Vencimiento seguro', type: 'date' }, { key: 'itv_vencimiento', label: 'Vencimiento ITV', type: 'date' }]);
  assert.deepEqual(m, { matricula: 'matricula', aseguradora: 'seguro_compania', poliza: 'seguro_poliza', prima: 'seguro_importe', efecto: 'seguro_alta', vencimiento: 'seguro_vencimiento' });
});

test('campos con otros nombres: el del aviso del seguro y los de la sección «Seguro»', () => {
  const fields = [{ key: 'matricula', label: 'Matrícula', type: 'plate' }, { key: 'itv', label: 'Vencimiento ITV', type: 'date' },
    { key: 'compania', label: 'Compañía', type: 'select' }, { key: 'num_poliza', label: 'Póliza', type: 'text' }, { key: 'precio', label: 'Precio', type: 'decimal' },
    { key: 'desde', label: 'Alta', type: 'date' }, { key: 'vto', label: 'Vto.', type: 'date' }, { key: 'fecha_x', label: 'Renueva', type: 'date' }];
  const layout = { items: [{ section: 'Vehículo' }, 'matricula', 'itv', { section: 'Seguro' }, 'compania', 'num_poliza', 'precio', 'desde', 'vto', { section: 'Otros' }, 'fecha_x'] };
  assert.deepEqual(policyFields(fields, {}, { layout }), { matricula: 'matricula', aseguradora: 'compania', poliza: 'num_poliza', prima: 'precio', efecto: 'desde', vencimiento: 'vto' });
  // si hay un aviso del seguro, su fecha manda
  const m = policyFields(fields, {}, { layout, rules: [{ name: 'Próxima ITV', date_field: 'itv' }, { name: 'Vencimiento del seguro', date_field: 'fecha_x' }] });
  assert.equal(m.vencimiento, 'fecha_x');
});
