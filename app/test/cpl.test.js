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
      contents: `export { parseCpl, buildCplGroup, dedupeCpl } from './cpl';`,
      resolveDir: path.join(here, '../src/core'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'silent',
  });
  const { parseCpl, buildCplGroup, dedupeCpl } = createRequire(import.meta.url)(outfile);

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

  // 6. Регрессии точного определения размеров корпусов (OrangeCrab r0.2) и пропуска нефизических меток
  const sizeCases = [
    { ref: 'U1', pkg: 'WLCSP-20_1.934x2.434mm_Layout4x5_P0.4mm', want: [1.934, 2.434] },
    { ref: 'U10', pkg: 'Texas_X2SON-4_1x1mm_P0.65mm', want: [1.0, 1.0] },
    { ref: 'U8', pkg: 'WSON-10-1EP_2x2mm_P0.4mm', want: [2.0, 2.0] },
    { ref: 'U4', pkg: 'BGA-96_9.0x13.0mm_Layout2x3x16_P0.8mm', want: [9.0, 13.0] },
    { ref: 'U5', pkg: 'QFN-16-1EP_3x3mm_P0.5mm_EP1.75x1.75mm', want: [3.0, 3.0] },
    { ref: 'OSC1', pkg: 'Oscilator_2.5x2.0', want: [2.5, 2.0] },
    { ref: 'C2', pkg: 'C_0201_0603Metric', want: [0.6, 0.3] },
    { ref: 'FID2', pkg: 'Fiducial_0.75mm_Mask1.5mm', skip: true },
    { ref: 'MH1', pkg: 'MountingHole_2.2mm', skip: true },
    { ref: 'TP3', pkg: 'TestPoint_Pad_D1.0mm', skip: true },
  ];
  const sItems = sizeCases.map((c, i) => ({
    ref: c.ref, val: 'X', pkg: c.pkg, xMm: i * 15, yMm: 0, rotDeg: 0, side: 'top',
  }));
  const sBuilt = buildCplGroup(THREE, sItems, board);
  assert.equal(sBuilt.count, sizeCases.filter((c) => !c.skip).length, 'fiducial/MH/TP должны быть исключены');
  const mat = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const foundRefs = new Set();
  for (const child of sBuilt.group.children) {
    for (let i = 0; i < child.count; i++) {
      const info = sBuilt.pickInfo(child, i);
      foundRefs.add(info.ref);
      const tc = sizeCases.find((c) => c.ref === info.ref);
      assert.ok(!tc.skip, `${info.ref} не должен рендериться`);
      child.getMatrixAt(i, mat);
      mat.decompose(pos, quat, scl);
      assert.ok(Math.abs(scl.x - tc.want[0]) < 1e-4 && Math.abs(scl.y - tc.want[1]) < 1e-4,
        `${info.ref} (${info.pkg}): ожидалось ${tc.want.join('×')}, получено ${scl.x.toFixed(3)}×${scl.y.toFixed(3)}`);
    }
  }
  assert.equal(foundRefs.size, sBuilt.count);
  sBuilt.dispose();

  // 7. Мульти-CAD edge cases: Altium (mil)/(mm)/(in) в заголовках, EasyEDA (китайский), Eagle .mnt/.mnb, dedupeCpl
  const altiumUnits = `Designator,Footprint,Mid X(mil),Mid Y(mil),Layer,Rotation,Comment
R5,0603,1000,500,Top,90,10k
C7,0402,2000,1000,Bottom,0,1uF`;
  const rMil = parseCpl(altiumUnits);
  assert.equal(rMil.length, 2);
  assert.ok(Math.abs(rMil[0].xMm - 25.4) < 1e-6);
  assert.ok(Math.abs(rMil[0].yMm - 12.7) < 1e-6);
  assert.equal(rMil[1].side, 'bottom');

  const easyeda = `位号,封装,层,旋转,中心X,中心Y,参数
U9,QFN-16_3x3mm,顶层,0,12.5mm,8.0mm,MCU
R20,R0402,底层,180,20.0mm,10.0mm,4.7k`;
  const rZh = parseCpl(easyeda);
  assert.equal(rZh.length, 2);
  assert.equal(rZh[0].ref, 'U9');
  assert.equal(rZh[0].side, 'top');
  assert.equal(rZh[1].side, 'bottom');
  assert.ok(Math.abs(rZh[0].xMm - 12.5) < 1e-6);

  const eagleMnt = `R1 10.5 20.0 90 10k 0603\nU1 30.0 15.0 0 MCU QFN-32`;
  const rMnt = parseCpl(eagleMnt, { filename: 'board.mnt' });
  const rMnb = parseCpl(eagleMnt, { filename: 'board.mnb' });
  assert.equal(rMnt.length, 2);
  assert.ok(rMnt.every((x) => x.side === 'top'));
  assert.ok(rMnb.every((x) => x.side === 'bottom'));

  const rNoSideBottom = parseCpl(`Ref,Val,Package,PosX,PosY,Rot\nC1,100nF,0402,1,2,0`, { filename: 'proj-bottom-pos.csv' });
  assert.equal(rNoSideBottom[0].side, 'bottom');

  const rRobotTop = parseCpl(`Ref,Val,Package,PosX,PosY,Rot\nU1,MCU,QFN-32,10,20,0`, { filename: 'robot_cpl.csv' });
  assert.equal(rRobotTop[0].side, 'top', 'подстрока bot в robot_cpl.csv не должна давать bottom');

  const rMils = parseCpl(`Designator,Mid X,Mid Y,Rotation\nU1,100mils,200mil,0`);
  assert.equal(rMils.length, 1);
  assert.ok(Math.abs(rMils[0].xMm - 2.54) < 1e-6);
  assert.ok(Math.abs(rMils[0].yMm - 5.08) < 1e-6);

  const duped = dedupeCpl([
    { ref: 'R1', val: '10k', pkg: '', xMm: 1, yMm: 2, rotDeg: 0, side: 'top' },
    { ref: 'r1', val: '10k', pkg: '0603', xMm: 1, yMm: 2, rotDeg: 0, side: 'top' },
    { ref: 'R1', val: '10k', pkg: '0603', xMm: 1, yMm: 2, rotDeg: 0, side: 'bottom' },
  ]);
  assert.equal(duped.length, 2);
  assert.equal(duped[0].pkg, '0603', 'предпочитает запись с заполненным pkg');

  console.log('OK: parseCpl (KiCad/JLCPCB/Altium/EasyEDA/Eagle/units) + dedupeCpl + buildCplGroup (InstancedMesh, pickInfo, explicit dims, fiducial skip, 2000 parts)');
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
