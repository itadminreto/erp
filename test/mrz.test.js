'use strict';
// Lectura de la banda MRZ (DNI, NIE/TIE, pasaporte): dígitos de control, confusiones del OCR y datos que se proponen.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseMrz, checkDigit } = require('../server/mrz');

const pad = (s, n) => (s + '<'.repeat(n)).slice(0, n);
/** DNI/TIE (TD1, 3 líneas de 30) con sus dígitos de control bien calculados. */
function td1({ soporte, doc, birth, sex, exp, nat = 'ESP', names }) {
  const l1 = `ID${'ESP'}${pad(soporte, 9)}${checkDigit(pad(soporte, 9))}${pad(doc, 15)}`;
  const mid = `${birth}${checkDigit(birth)}${sex}${exp}${checkDigit(exp)}${nat}${'<'.repeat(11)}`;
  const comp = l1.slice(5, 30) + mid.slice(0, 7) + mid.slice(8, 15) + mid.slice(18, 29);
  return [l1, mid + checkDigit(comp), pad(names, 30)];
}
function td3({ country = 'ESP', names, num, nat = 'ESP', birth, sex, exp, opt = '' }) {
  const l1 = pad(`P<${country}${names}`, 44);
  const o = pad(opt, 14);
  const body = `${pad(num, 9)}${checkDigit(pad(num, 9))}${nat}${birth}${checkDigit(birth)}${sex}${exp}${checkDigit(exp)}${o}${checkDigit(o)}`;
  const comp = body.slice(0, 10) + body.slice(13, 20) + body.slice(21, 43);
  return [l1, body + checkDigit(comp)];
}

test('dígito de control ICAO (ejemplo de la norma)', () => {
  assert.equal(checkDigit('L898902C3'), '6');
  assert.equal(checkDigit('740812'), '2');
  assert.equal(checkDigit('120415'), '9');
});

test('pasaporte de ejemplo ICAO 9303', () => {
  const r = parseMrz(['P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<', 'L898902C36UTO7408122F1204159ZE184226B<<<<<10']);
  assert.equal(r.format, 'TD3'); assert.equal(r.kind, 'pas');
  assert.equal(r.numero, 'L898902C3'); assert.equal(r.nombre, 'Anna Maria'); assert.equal(r.apellido1, 'Eriksson');
  assert.equal(r.fecha_nacimiento, '1974-08-12'); assert.equal(r.sexo, 'F'); assert.equal(r.caducidad, '2012-04-15');
  assert.ok(r.checks.global); assert.ok(r.warnings.some((w) => /caducado/i.test(w)));
});

test('DNI español: el número va en los datos opcionales y se comprueba la letra', () => {
  const lines = td1({ soporte: 'BAA000589', doc: '99999999R', birth: '800101', sex: 'F', exp: '310602', names: 'ESPANOLA<ESPANOLA<<CARMEN' });
  const r = parseMrz(['DOMICILIO C MAYOR 1', ...lines, 'otra cosa']);
  assert.equal(r.format, 'TD1'); assert.equal(r.kind, 'dni');
  assert.equal(r.doc_value, '99999999R'); assert.equal(r.numero_soporte, 'BAA000589');
  assert.equal(r.nombre, 'Carmen'); assert.equal(r.apellido1, 'Espanola'); assert.equal(r.apellido2, 'Espanola');
  assert.equal(r.fecha_nacimiento, '1980-01-01'); assert.equal(r.caducidad, '2031-06-02'); assert.equal(r.nacionalidad, 'ES');
  assert.ok(r.ok); assert.ok(r.checks.global);
});

test('NIE (TIE) con apellido compuesto y nombre de dos palabras', () => {
  const lines = td1({ soporte: 'E01234567', doc: 'X1234567L', birth: '950315', sex: 'M', exp: '290101', nat: 'MAR', names: 'EL<AMRANI<<MOHAMED<ALI' });
  const r = parseMrz(lines);
  assert.equal(r.kind, 'nie'); assert.equal(r.doc_value, 'X1234567L'); assert.equal(r.nacionalidad, 'MA'); assert.equal(r.sexo, 'M');
  assert.equal(r.apellidos, 'El Amrani'); assert.equal(r.nombre, 'Mohamed Ali');
});

test('confusiones del OCR: espacios, O por 0 en fechas, «‹» por «<»', () => {
  const [a, b, c] = td1({ soporte: 'BAA000589', doc: '99999999R', birth: '800101', sex: 'F', exp: '310602', names: 'GARCIA<LOPEZ<<ANA' });
  const r = parseMrz([a.replace(/</g, '‹'), b.replace('800101', '8OO1O1').replace(/^(.{10})/, '$1 '), c.toLowerCase()]);
  assert.equal(r.fecha_nacimiento, '1980-01-01'); assert.equal(r.doc_value, '99999999R'); assert.equal(r.apellido1, 'Garcia'); assert.ok(r.ok);
});

test('un dígito mal leído se detecta y no se da por bueno', () => {
  const [a, b, c] = td1({ soporte: 'BAA000589', doc: '99999999R', birth: '800101', sex: 'F', exp: '310602', names: 'X<<Y' });
  const r = parseMrz([a, b.replace('800101', '800107'), c]);
  assert.equal(r.checks.nacimiento, false); assert.equal(r.fecha_nacimiento, ''); assert.equal(r.ok, false);
  assert.ok(r.warnings.some((w) => /nacimiento/.test(w)));
});

test('pasaporte español con el DNI en los datos opcionales; otro país de la lista', () => {
  const r = parseMrz(td3({ names: 'PEREZ<RUIZ<<JUAN', num: 'PAA123456', birth: '700520', sex: 'M', exp: '300101', opt: '12345678Z' }));
  assert.equal(r.kind, 'pas'); assert.equal(r.doc_value, 'ES:PAA123456'); assert.equal(r.dni_en_pasaporte, '12345678Z'); assert.ok(r.ok);
  const co = parseMrz(td3({ country: 'COL', nat: 'COL', names: 'RESTREPO<<ANDRES', num: 'AB1234567', birth: '010203', sex: 'M', exp: '320101' }));
  assert.equal(co.doc_value, 'CO:AB1234567'); assert.equal(co.nacionalidad, 'CO'); assert.equal(co.fecha_nacimiento, '2001-02-03');
});

test('sin banda MRZ: null', () => {
  assert.equal(parseMrz(['FACTURA 123', 'TOTAL 45,00 EUR']), null);
  assert.equal(parseMrz([]), null);
});

test('relleno «<<<» leído como «KKK» y banda partida en trozos', () => {
  const { joinRows } = require('../server/ocr');
  const [a, b, c] = td1({ soporte: 'BAA000589', doc: '99999999R', birth: '800101', sex: 'F', exp: '310602', names: 'GARCIA<LOPEZ<<ANA' });
  const r = parseMrz([a.replace(/<<<+$/, (m) => 'K'.repeat(m.length)), b, c.replace(/<<<+$/, (m) => 'K'.repeat(m.length))]);
  assert.ok(r && r.ok); assert.equal(r.nombre, 'Ana'); assert.equal(r.apellido2, 'Lopez');
  // el OCR parte cada renglón en dos cajas: se juntan por su posición
  const boxes = [[a, 600], [b, 700], [c, 800]].flatMap(([t, y]) => [{ t: t.slice(14), b: [500, y, 300, 60] }, { t: t.slice(0, 14), b: [60, y + 4, 400, 60] }]);
  assert.equal(parseMrz(boxes.map((x) => x.t)), null);
  const j = parseMrz(joinRows(boxes));
  assert.ok(j && j.ok); assert.equal(j.doc_value, '99999999R');
});

test('cara de delante del DNI 4.0 y 3.0: etiquetas y su valor debajo', () => {
  const { parseDniFront } = require('../server/dnifrente');
  const box = (t, x, y, w = 200, h = 40) => ({ t, b: [x, y, w, h] });
  const v4 = [box('ESPAÑA', 56, 36), box('DOCUMENTO NACIONAL DE IDENTIDAD', 398, 39, 517, 30), box('APELLIDOS / COGNOMS / ABIZENAK / APELIDOS', 576, 198, 625, 33),
    box('GARCÍA', 575, 232, 179, 47), box('LÓPEZ', 575, 281, 155, 48), box('NOMBRE /NOM /IZENA', 575, 356, 315, 36), box('MARÍA JOSÉ', 573, 389, 280, 56),
    box('NACIONALIDAD', 796, 467, 206, 35), box('SEXO', 573, 468, 82, 34), box('FECHA DE NACIMIENTO', 1117, 469, 310, 30), box('ESP', 795, 504, 97, 46),
    box('01 01 1980', 1116, 506, 258, 42), box('F', 574, 507, 37, 42), box('VALIDEZ', 1115, 578, 121, 34), box('NUM SOPORT', 576, 580, 181, 30),
    box('BAA000589', 577, 617, 264, 40), box('02 06 2031', 1117, 617, 255, 40), box('DNI 99999999R', 576, 720, 355, 44), box('CAN 123456', 1196, 899, 170, 32)];
  const r = parseDniFront(v4);
  assert.equal(r.format, 'frente'); assert.equal(r.kind, 'dni'); assert.equal(r.doc_value, '99999999R'); assert.equal(r.numero_soporte, 'BAA000589');
  assert.equal(r.nombre, 'María José'); assert.equal(r.apellido1, 'García'); assert.equal(r.apellido2, 'López');
  assert.equal(r.sexo, 'F'); assert.equal(r.nacionalidad, 'ES'); assert.equal(r.fecha_nacimiento, '1980-01-01'); assert.equal(r.caducidad, '2031-06-02');
  assert.equal(r.ok, false); assert.ok(r.checks.letra); assert.deepEqual(r.warnings, []);
  const v3 = [box('PRIMER APELLIDO', 583, 210, 242, 45), box('GARCÍA', 584, 244, 185, 60), box('SEGUNDO APELLIDO', 588, 307, 278, 47), box('LÓPEZ', 589, 345, 160, 60),
    box('NOMBRE', 593, 414, 126, 41), box('MARÍA JOSÉ', 593, 437, 283, 72), box('SEXO', 597, 516, 84, 41), box('F', 599, 556, 42, 49),
    box('FECHA DE NACIMIENTO', 604, 606, 314, 48), box('01.O1.1980', 607, 645, 260, 58), box('VALIDO HASTA', 1079, 686, 201, 43), box('02 06 2031', 1081, 720, 261, 57),
    box('DNI NUM 99999999R', 113, 956, 478, 67)];
  const q = parseDniFront(v3);
  assert.equal(q.apellido1, 'García'); assert.equal(q.apellido2, 'López'); assert.equal(q.nombre, 'María José');
  assert.equal(q.fecha_nacimiento, '1980-01-01'); assert.equal(q.caducidad, '2031-06-02'); assert.equal(q.doc_value, '99999999R');
  // letra mal leída: no se da por bueno el número
  const bad = parseDniFront(v3.map((x) => (/99999999R/.test(x.t) ? { ...x, t: 'DNI NUM 99999999T' } : x)));
  assert.equal(bad.doc_value, undefined); assert.ok(bad.warnings.some((w) => /número/.test(w)));
  // otra cosa (una factura): null
  assert.equal(parseDniFront([box('FACTURA 123', 0, 0), box('TOTAL 45,00', 0, 50)]), null);
});
