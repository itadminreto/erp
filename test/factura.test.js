'use strict';
// Lectura de facturas: QR Veri*Factu / TicketBAI, NIF, número, fecha e importes a partir del texto (PDF u OCR).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseInvoice, parseQr, parseDate, amounts, nifsIn, toRows } = require('../server/factura');

const pdf = (rows) => rows.map((t, i) => ({ t, c: 1, b: [0, i, 0, 0] }));

test('fechas y importes en formato español', () => {
  assert.equal(parseDate('Fecha: 03/12/2026'), '2026-12-03');
  assert.equal(parseDate('15-11-26'), '2026-11-15');
  assert.equal(parseDate('2026-01-31'), '2026-01-31');
  assert.equal(parseDate('3 de diciembre de 2026'), '2026-12-03');
  assert.equal(parseDate('03-dic-2026'), '2026-12-03');
  assert.equal(parseDate('32/13/2026'), '');
  assert.deepEqual(amounts('IVA 21% 1.234,56 €'), [1234.56]);
  assert.deepEqual(amounts('Total 243,09€  12.50'), [243.09, 12.5]);
});

test('NIF/CIF con su control; con puntos, guiones o prefijo ES', () => {
  assert.deepEqual(nifsIn('CIF: B-12.345.674 Tel. 916 123 456'), ['B12345674']);
  assert.deepEqual(nifsIn('VAT ESB12345674'), ['B12345674']);
  assert.deepEqual(nifsIn('NIF 12345678Z y 12345678A (mal)'), ['12345678Z']);
});

test('QR tributario: Veri*Factu y TicketBAI', () => {
  const v = parseQr(['https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR?nif=B12345674&numserie=F2026-0147&fecha=03-12-2026&importe=243.09']);
  assert.deepEqual(v, { kind: 'Veri*Factu', nif: 'B12345674', numero: 'F2026-0147', fecha: '2026-12-03', total: 243.09 });
  const t = parseQr(['https://batuz.eus/QRTBAI/?id=TBAI-B12345674-031226-btFpwP8dcLGAF-237&s=A&nf=27174&i=4.70&cr=007']);
  assert.deepEqual(t, { kind: 'TicketBAI', nif: 'B12345674', numero: 'A27174', fecha: '2026-12-03', total: 4.7 });
  assert.equal(parseQr(['hola', 'https://example.com']), null);
});

test('factura en PDF: proveedor, nuestro NIF excluido, número, fecha, base + IVA = total', () => {
  const r = parseInvoice({ lines: pdf(['TALLERES HERMANOS GARCÍA, S.L.', 'Polígono Las Nieves, nave 7 · 28935 Móstoles', 'CIF: B12345674 Tel. 916 123 456', 'FACTURA',
    'Nº factura: F2026-0147', 'Fecha: 03/12/2026', 'Vencimiento: 02/01/2027', 'Cliente: NUESTRA ASOCIACIÓN', 'NIF: G78350521', 'Base imponible 200,90 €', 'IVA 21% 42,19 €', 'TOTAL FACTURA 243,09 €']) }, ['G78350521']);
  assert.equal(r.nif, 'B12345674'); assert.equal(r.proveedor, 'TALLERES HERMANOS GARCÍA, S.L.');
  assert.equal(r.numero, 'F2026-0147'); assert.equal(r.fecha, '2026-12-03');
  assert.equal(r.base, 200.9); assert.equal(r.iva, 42.19); assert.equal(r.tipo_iva, 21); assert.equal(r.total, 243.09);
  assert.ok(r.checks.cuadra); assert.ok(r.ok); assert.deepEqual(r.warnings, []);
});

test('foto: cajas del OCR agrupadas por renglón (etiqueta e importe separados)', () => {
  const box = (t, x, y) => ({ t, c: 0.99, b: [x, y, 200, 30] });
  const lines = [box('SUMINISTROS ÁLAMO, S.A.', 50, 40), box('CIF: A58818501', 50, 80), box('Factura nº 2026/A/0099', 600, 80), box('Fecha 15-11-2026', 600, 120),
    box('Base imponible', 500, 700), box('198,00 €', 900, 704), box('IVA 21%', 500, 740), box('41,58 €', 900, 738), box('TOTAL', 500, 780), box('239,58 €', 900, 783)];
  assert.ok(toRows(lines).includes('TOTAL  239,58 €'));
  const r = parseInvoice({ lines });
  assert.equal(r.proveedor, 'SUMINISTROS ÁLAMO, S.A.'); assert.equal(r.nif, 'A58818501'); assert.equal(r.numero, '2026/A/0099');
  assert.equal(r.total, 239.58); assert.equal(r.iva, 41.58); assert.equal(r.base, 198); assert.ok(r.ok);
});

test('el QR manda sobre el texto y se avisa si no coinciden; si no cuadra, aviso', () => {
  const qr = ['https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR?nif=B12345674&numserie=F1&fecha=01-12-2026&importe=121.00'];
  const r = parseInvoice({ lines: pdf(['ACME, S.L.', 'CIF B12345674', 'Factura F1', 'Fecha 01/12/2026', 'Base 100,00', 'IVA 21% 21,00', 'Total 112,00']), qr });
  assert.equal(r.total, 121); assert.equal(r.qr, 'Veri*Factu'); assert.ok(r.warnings.some((w) => /QR/.test(w)));
  const bad = parseInvoice({ lines: pdf(['ACME, S.L.', 'CIF B12345674', 'Factura F1', 'Fecha 01/12/2026', 'Base 100,00', 'IVA 21% 21,00', 'Total 150,00']) });
  assert.equal(bad.checks.cuadra, false); assert.equal(bad.ok, false); assert.ok(bad.warnings.some((w) => /no da el total/.test(w)));
});

test('sin datos de factura', () => {
  const r = parseInvoice({ lines: pdf(['Hola', 'nada que ver']) });
  assert.equal(r.nif, ''); assert.equal(r.total, null); assert.equal(r.ok, false);
});

test('contacto del proveedor: teléfono y dirección de su cabecera, nunca del cliente', () => {
  const { parseInvoice } = require('../server/factura');
  const rows = ['TALLERES HERMANOS GARCÍA, S.L.  FACTURA', 'Polígono Industrial Las Nieves, nave 7 · 28935 Móstoles (Madrid)  CIF: B12345674 Tel. 916 123 456', 'info@talleresgarcia.es',
    'Fecha: 03/12/2026', 'Cliente: ASOCIACIÓN EJEMPLO', 'NIF: G78350521  C/ Ejemplo 1, 39001 Santander  Tel. 942 000 000', 'TOTAL 100,00 €'];
  const r = parseInvoice({ lines: rows.map((t, i) => ({ t, c: 1, b: [0, i, 0, 0] })) }, ['G78350521']);
  assert.equal(r.contacto.telefono, '916 123 456');
  assert.equal(r.contacto.email, 'info@talleresgarcia.es');
  assert.equal(r.contacto.direccion, 'Polígono Industrial Las Nieves, nave 7, 28935 Móstoles (Madrid)');
});
