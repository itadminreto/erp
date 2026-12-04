#!/usr/bin/env node
'use strict';
// Restaura en este servidor una copia hecha desde la aplicación (Ajustes → Copias de seguridad, .json.gz) o un
// paquete de traslado (Ajustes → Llevar a otro servidor → Crear paquete). Lo usa deploy/restaurar.sh, que antes
// para el servicio y carga la configuración de /etc/erp/erp.env:
//   node scripts/restaurar.js <archivo.json.gz> [--forzar] [--estructura]
//   ERP_CLAVE_TRASLADO=…  clave de un paquete de traslado (si no, se pregunta)
const readline = require('readline');

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const force = args.includes('--forzar');
const onlyStructure = args.includes('--estructura');
if (!file) { console.error('Uso: node scripts/restaurar.js <copia.json.gz> [--forzar] [--estructura]'); process.exit(2); }

function ask(question) {
  if (!process.stdin.isTTY) return Promise.resolve('');
  return new Promise((ok) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (a) => { rl.close(); ok(a.trim()); });
  });
}

(async () => {
  const db = require('../server/db');
  const dump = require('../server/dump');
  await db.init(); // crea las tablas que falten (servidor recién instalado)
  const h = await dump.readHeader(file);
  const mode = onlyStructure || h.mode === 'structure' ? 'structure' : 'full';
  console.log(`Copia del ${String(h.created_at || '').replace('T', ' ').slice(0, 16)} · ${h.kind === 'migration' ? 'paquete de traslado' : 'copia de seguridad'} · ${mode === 'full' ? 'todos los datos' : 'solo la estructura'} · versión ${h.app_version || '?'}`);
  let pass = null, dropSecrets = false;
  if (h.transfer) {
    pass = process.env.ERP_CLAVE_TRASLADO || await ask('Clave del traslado (vacía = sin las contraseñas guardadas): ');
    if (!pass) dropSecrets = true;
    else if (!dump.checkPass(h, pass)) throw new Error('La clave del traslado no es correcta');
  } else if (!dump.sameSecret(h) && !force) {
    console.error('\nLa copia se hizo con otra clave (APP_SECRET): las contraseñas guardadas no se podrían leer.');
    console.error('  · Con la configuración del servidor antiguo:  sudo bash deploy/restaurar.sh <copia> --clave /ruta/erp.env');
    console.error('  · O restaurar sin poder leerlas:               sudo bash deploy/restaurar.sh <copia> --forzar');
    process.exit(3);
  }
  let last = 0;
  const r = await dump.applyDump(file, {
    mode, pass, dropSecrets, force: true,
    onProgress: ({ done, total }) => { if (total && Date.now() - last > 2000) { last = Date.now(); process.stdout.write(`\r  ${done.toLocaleString('es-ES')} de ${total.toLocaleString('es-ES')} filas…`); } },
  });
  const c = r.counts || {};
  console.log(`\r✔ Restaurado: ${(c.companies || 0)} empresa(s), ${(c.users || 0)} usuario(s), ${(c.apps || 0)} aplicación(es), ${(c.records || 0).toLocaleString('es-ES')} registro(s), ${(c.record_files || 0).toLocaleString('es-ES')} archivo(s)`);
  if (dropSecrets) console.log('  (sin las contraseñas guardadas: se pueden volver a escribir en cada registro)');
  await db.close();
  process.exit(0);
})().catch((e) => { console.error(`\n✘ ${e.message}`); process.exit(1); });
