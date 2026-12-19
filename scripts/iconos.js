#!/usr/bin/env node
// Genera public/icons/iconos.svg (un solo archivo con todos los iconos de la interfaz) a partir de Lucide.
// Toma los nombres de la tabla ICON_MAP de public/js/icons.js (entre «iconos:inicio» y «iconos:fin»).
//
// Uso:
//   cd /tmp && npm pack lucide-static@0.460.0 && tar xzf lucide-static-0.460.0.tgz
//   node scripts/iconos.js /tmp/package/icons
'use strict';
const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
if (!dir || !fs.existsSync(path.join(dir, 'house.svg'))) {
  console.error('Indica la carpeta «icons» de lucide-static. Ejemplo:\n  cd /tmp && npm pack lucide-static@0.460.0 && tar xzf lucide-static-0.460.0.tgz\n  node scripts/iconos.js /tmp/package/icons');
  process.exit(1);
}
const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'public/js/icons.js'), 'utf8');
const table = src.split('// iconos:inicio')[1].split('// iconos:fin')[0];
const names = [...new Set([...table.matchAll(/\['([a-z0-9-]+)'/g)].map((m) => m[1]))].sort();
let version = '';
try { version = JSON.parse(fs.readFileSync(path.join(dir, '..', 'package.json'), 'utf8')).version; } catch { /* sin versión */ }

const symbols = names.map((n) => {
  const f = path.join(dir, `${n}.svg`);
  if (!fs.existsSync(f)) { console.error(`✖ No existe el icono «${n}» en ${dir}`); process.exit(1); }
  const body = fs.readFileSync(f, 'utf8').replace(/<!--[\s\S]*?-->/g, '').replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
    .replace(/\s*\n\s*/g, '').replace(/\s+\/>/g, '/>');
  return `<symbol id="${n}" viewBox="0 0 24 24">${body}</symbol>`;
});
const out = `<svg xmlns="http://www.w3.org/2000/svg">\n<!-- Lucide${version ? ' ' + version : ''} (https://lucide.dev), licencia ISC. Generado con scripts/iconos.js: no editar a mano. -->\n${symbols.join('\n')}\n</svg>\n`;
fs.mkdirSync(path.join(root, 'public/icons'), { recursive: true });
fs.writeFileSync(path.join(root, 'public/icons/iconos.svg'), out);
console.log(`✔ public/icons/iconos.svg: ${names.length} iconos (${Math.round(out.length / 1024)} KB)`);
