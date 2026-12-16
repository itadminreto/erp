'use strict';
// Aceites de motor habituales en España: marca → aceites con su viscosidad. Lista inicial de «Listas maestras → Aceites»;
// se amplía a mano o importando un CSV «Marca;Aceite». Al actualizar la aplicación, «Actualizar» añade los nuevos de aquí.
const ACEITES = {
  Castrol: ['Edge 0W-20', 'Edge 0W-30', 'Edge 0W-40', 'Edge 5W-30 LL', 'Edge 5W-30 M', 'Edge 5W-30 C3', 'Edge 5W-40', 'Magnatec 5W-30 A5',
    'Magnatec 5W-30 C3', 'Magnatec 5W-40', 'Magnatec 10W-40', 'GTX 10W-40', 'GTX 15W-40', 'Vecton 10W-40', 'Vecton 15W-40', 'Power 1 4T 10W-40'],
  Repsol: ['Elite Evolution 0W-20', 'Elite Evolution 5W-30', 'Elite Evolution 5W-40', 'Elite Long Life 5W-30', 'Elite Multiválvulas 10W-40',
    'Elite Injection 10W-40', 'Elite TDI 5W-40', 'Diesel Turbo THPD 10W-40', 'Diesel Turbo THPD 15W-40', 'Moto 4T 10W-40'],
  Cepsa: ['Xtar 0W-20', 'Xtar 5W-30', 'Xtar 5W-40', 'Xtar 10W-40', 'Eurotrans HPD 10W-40', 'Eurotrans SHPD 15W-40'],
  TotalEnergies: ['Quartz Ineo ECS 5W-30', 'Quartz Ineo MC3 5W-30', 'Quartz Ineo First 0W-30', 'Quartz 9000 5W-40', 'Quartz 9000 Energy 0W-40',
    'Quartz 7000 10W-40', 'Rubia TIR 7400 15W-40', 'Rubia TIR 8900 10W-40'],
  Elf: ['Evolution 900 SXR 5W-30', 'Evolution 900 SXR 5W-40', 'Evolution 900 NF 5W-40', 'Evolution Full-Tech FE 5W-30', 'Evolution 700 STI 10W-40'],
  Mobil: ['Mobil 1 ESP 5W-30', 'Mobil 1 ESP 0W-30', 'Mobil 1 FS 0W-40', 'Mobil 1 FS 5W-40', 'Mobil Super 3000 5W-30', 'Mobil Super 3000 5W-40',
    'Mobil Super 2000 10W-40', 'Delvac MX 15W-40'],
  Shell: ['Helix Ultra 0W-20', 'Helix Ultra 5W-30', 'Helix Ultra 5W-40', 'Helix Ultra ECT C3 5W-30', 'Helix Ultra Professional AV-L 5W-30',
    'Helix HX8 5W-30', 'Helix HX8 5W-40', 'Helix HX7 10W-40', 'Rimula R4 L 15W-40', 'Rimula R6 LM 10W-40'],
  Motul: ['8100 X-clean 5W-30', '8100 X-clean 5W-40', '8100 X-cess 5W-40', '8100 Eco-nergy 5W-30', '8100 Eco-clean 0W-20', '6100 Synergie+ 10W-40',
    '7100 4T 10W-40', '5100 4T 10W-40'],
  'Liqui Moly': ['Top Tec 4200 5W-30', 'Top Tec 4100 5W-40', 'Top Tec 6200 0W-20', 'Special Tec AA 5W-30', 'Leichtlauf 10W-40', 'Synthoil High Tech 5W-40'],
  Valvoline: ['SynPower 5W-30', 'SynPower 5W-40', 'SynPower ENV C2 5W-30', 'MaxLife 10W-40'],
  Petronas: ['Syntium 5000 XS 5W-30', 'Syntium 5000 AV 5W-30', 'Syntium 3000 E 5W-40', 'Syntium 800 10W-40'],
  Fuchs: ['Titan GT1 Pro C-3 5W-30', 'Titan GT1 Pro C-4 5W-30', 'Titan Supersyn 5W-40'],
  Ravenol: ['VMP 5W-30', 'VST 5W-40'],
  Q8: ['Formula Excel 5W-40', 'Formula Techno 5W-30', 'Formula Advanced 10W-40'],
  Eni: ['i-Sint 5W-30', 'i-Sint 5W-40', 'i-Sint tech 0W-20'],
  Ford: ['Formula F 5W-20', 'Formula E 5W-30'],
  'Mercedes-Benz': ['MB 229.5 5W-30', 'MB 229.51 5W-30', 'MB 229.52 5W-30'],
  Volkswagen: ['VW 504.00 / 507.00 5W-30', 'VW 508.00 / 509.00 0W-20'],
};

module.exports = { ACEITES };
