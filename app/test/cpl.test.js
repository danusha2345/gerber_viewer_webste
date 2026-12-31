// Тест парсера CPL / Pick-and-Place (KiCad CSV/.pos, JLCPCB, Altium, единицы mm/mil/in)
// и сборки InstancedMesh в buildCplGroup (количество draw calls, pickInfo, flipY, dispose).
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmpDir = mkdtempSync(path.join(tmpdir(), 'gv-cpl-'));
const outfile = path.join(tmpDir, 'cpl.cjs');

try {
  await build({
    stdin: {
      contents: `export { parseCpl, buildCplGroup } from './cpl';`,
      resolveDir: path.join(here, '../src/core'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'silent',
  });
  const { parseCpl, buildCplGroup } = createRequire(import.meta.url)(outfile);

  // 1. KiCad CSV
  const kicadCsv = `Ref,Val,Package,PosX,PosY,Rot,Side
R1,"10k, 1%",R_0603_1608Metric,12.5,-8.25,90,top
C1,100nF,C_0402_1005Metric,15.0,-8.0,0,bottom
U1,STM32F4,LQFP-48_7x7mm,30.0,-20.0,180,top`;
  const r1 = parseCpl(kicadCsv);
  assert.equal(r1.length, 3);
  assert.deepEqual(r1[0], { ref: 'R1', val: '10k, 1%', pkg: 'R_0603_1608Metric', xMm: 12.5, yMm: -8.25, rotDeg: 90, side: 'top' });
  assert.equal(r1[1].side, 'bottom');
  assert.equal(r1[2].pkg, 'LQFP-48_7x7mm');

  // 2. KiCad whitespace .pos с заголовком в комментарии
  const kicadPos = `### Footprint positions - created on 2026-01-01 ###
### Printed by KiCad
## Unit = mm, Angle = deg.
## Side : All
# Ref     Val       Package            PosX       PosY       Rot  Side
D1        LED_G     LED_0603           5.0000    -4.0000    90.0  top
J1        USB_C     USB_C_Receptacle  20.0000   -10.0000     0.0  bottom
## End`;
  const r2 = parseCpl(kicadPos);
  assert.equal(r2.length, 2);
  assert.equal(r2[0].ref, 'D1');
  assert.equal(r2[1].side, 'bottom');

  // 3. JLCPCB CPL (mm suffix + Layer)
  const jlc = `Designator,Mid X,Mid Y,Layer,Rotation
R12,10.2mm,20.4mm,Top,45
C3,1000mil,500mil,Bottom,270`;
  const r3 = parseCpl(jlc);
  assert.equal(r3.length, 2);
  assert.ok(Math.abs(r3[1].xMm - 25.4) < 1e-6);
  assert.ok(Math.abs(r3[1].yMm - 12.7) < 1e-6);
  assert.equal(r3[1].side, 'bottom');

  // 4. Altium Pick Place CSV (preamble + semicolon + quoted inches)
  const altium = `Altium Designer Pick and Place Locations
Date: 2026-01-01
Units: inches

"Designator";"Footprint";"Mid X";"Mid Y";"TB";"Rotation";"Comment"
"U2";"QFN-24";"1.0in";"0.5in";"T";"0";"Sensor"
"R9";"0805";"2.0in";"1.0in";"B";"90";"1k"`;
  const r4 = parseCpl(altium);
  assert.equal(r4.length, 2);
  assert.ok(Math.abs(r4[0].xMm - 25.4) < 1e-6);
  assert.equal(r4[0].side, 'top');
  assert.equal(r4[1].side, 'bottom');

  // 5. buildCplGroup InstancedMesh + pickInfo + flipY + dispose
  const board = { cxMm: 25, cyMm: 15, mmW: 50, mmH: 30, thickness: 1.6 };
  const built = buildCplGroup(THREE, [...r1, ...r2], board, { flipY: true });
  assert.equal(built.count, 5);
  assert.ok(built.group.children.length <= 5 && built.group.children.length >= 3);
  for (const child of built.group.children) {
    assert.equal(child.isInstancedMesh, true);
    const info = built.pickInfo(child, 0);
    assert.ok(info && info.ref.length > 0);
  }
  assert.equal(built.pickInfo(built.group.children[0], 999), null);
  built.dispose();

  // Проверка масштабируемости на 2000 компонентах (≤7 InstancedMesh draw calls)
  const big = Array.from({ length: 2000 }, (_, i) => ({
    ref: i % 3 === 0 ? `R${i}` : i % 3 === 1 ? `C${i}` : `U${i}`,
    val: 'X',
    pkg: i % 3 === 2 ? 'QFN-24' : '0603',
    xMm: (i % 50) * 1.5,
    yMm: Math.floor(i / 50) * 1.5,
    rotDeg: (i % 4) * 90,
    side: i % 2 === 0 ? 'top' : 'bottom',
  }));
  const bigBuilt = buildCplGroup(THREE, big, board);
  assert.equal(bigBuilt.count, 2000);
  assert.ok(bigBuilt.group.children.length <= 7, `слишком много draw calls: ${bigBuilt.group.children.length}`);
  bigBuilt.dispose();

  console.log('OK: parseCpl (KiCad/JLCPCB/Altium/units) + buildCplGroup (InstancedMesh, pickInfo, 2000 parts)');
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
