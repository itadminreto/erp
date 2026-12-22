// Campos de fecha: lo que se puede escribir a mano (sin base de datos).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFecha, fmtFecha } from '../public/js/fecha.js';

const now = new Date(2026, 11, 19, 17, 5); // sábado 19/12/2026 17:05
const iso = (t, o = {}) => { const r = parseFecha(t, { now, ...o }); return r && r.iso; };

test('fechas escritas a mano', () => {
  const casos = {
    hoy: '2026-12-19', Ayer: '2026-12-18', 'mañana': '2026-12-20', manana: '2026-12-20', anteayer: '2026-12-17', 'pasado mañana': '2026-12-21',
    '+7': '2026-12-26', '-1': '2026-12-18', '+2s': '2027-01-02', '+1m': '2027-01-19', '-1a': '2025-12-19',
    15: '2026-12-15', '15/3': '2026-03-15', '5-3': '2026-03-05', '15/3/26': '2026-03-15', '15.03.2026': '2026-03-15', '1 2 2027': '2027-02-01',
    '15/3/60': '1960-03-15', '150326': '2026-03-15', '15032026': '2026-03-15', '1503': '2026-03-15',
    '15 mar': '2026-03-15', '15 de marzo de 2026': '2026-03-15', '3 enero 27': '2027-01-03', '1 set 2026': '2026-09-01', '2026-03-15': '2026-03-15',
    '': '',
  };
  for (const [t, esp] of Object.entries(casos)) assert.equal(iso(t), esp, t);
});

test('fechas que no existen o no se entienden', () => {
  for (const t of ['31/2', '29/2/2026', '32', '15/13', 'mañanita', 'xx', '123', '15 marzote', '1234567']) assert.equal(parseFecha(t, { now }), null, t);
  assert.equal(iso('29/2/2028'), '2028-02-29');
});

test('fecha con hora', () => {
  const o = { conHora: true };
  assert.equal(iso('hoy', o), '2026-12-19T17:05');
  assert.equal(iso('ahora', o), '2026-12-19T17:05');
  assert.equal(iso('15/3 10:30', o), '2026-03-15T10:30');
  assert.equal(iso('15/3/2026, 9.15', o), '2026-03-15T09:15');
  assert.equal(iso('mañana 8h', o), '2026-12-20T08:00');
  assert.equal(iso('10:30', o), '2026-12-19T10:30');
  assert.equal(iso('2026-03-15T10:30', o), '2026-03-15T10:30');
  // la hora es opcional: sin hora queda solo la fecha (no se arrastra la que tenía ni se pone 00:00)
  assert.equal(iso('15/3', { ...o, horaPrevia: '12:00' }), '2026-03-15');
  assert.equal(iso('15/3', o), '2026-03-15');
  assert.equal(parseFecha('15/03/2026 10', { now, ...o }), null);
  assert.equal(parseFecha('15/3 25:00', { now, ...o }), null);
});

test('se muestran en formato español', () => {
  assert.equal(fmtFecha('2026-03-15'), '15/03/2026');
  assert.equal(fmtFecha('2026-03-15T10:30'), '15/03/2026 10:30');
  assert.equal(fmtFecha(''), '');
});
