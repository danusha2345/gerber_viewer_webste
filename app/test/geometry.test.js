// Регрессии геометрии: реальные Gerber-команды → image-tree → регион и треугольники.
// Проверяем площадь и принадлежность точек, чтобы не принять залитое отверстие
// или схлопнувшуюся окружность за успешную триангуляцию.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import JSZip from 'jszip';

const here = path.dirname(fileURLToPath(import.meta.url));
const req = createRequire(import.meta.url);
const outfile = path.join(mkdtempSync(path.join(tmpdir(), 'gv-geometry-')), 'core.cjs');
await build({
  stdin: {
    contents: `export { plotLayer } from './plot3d';
export { computeBoardGeom } from './boardGeom';
export { buildStackup } from './render';
export { initClip, union, triangulate } from './clip';
export { tessellate } from './tessellate';`,
    resolveDir: path.join(here, '../src/core'),
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  logLevel: 'silent',
  define: { 'import.meta.url': JSON.stringify(pathToFileURL(path.join(here, '../src/core/x.ts')).href) },
  plugins: [{
    name: 'wasm-url',
    setup(b) {
      b.onResolve({ filter: /\.wasm\?url$/ }, (args) => ({
        path: req.resolve(args.path.replace(/\?url$/, '')),
        namespace: 'wasm-url',
      }));
      b.onLoad({ filter: /.*/, namespace: 'wasm-url' }, (args) => ({
        contents: `export default ${JSON.stringify(args.path)}`,
        loader: 'js',
      }));
    },
  }],
});
const { plotLayer, computeBoardGeom, buildStackup, initClip, union, triangulate, tessellate } = req(outfile);
await initClip();

// Сотни маленьких via не должны зависеть от успешности слабого WASM TriangulateD.
const perforated = [[0, 0, 100, 0, 100, 100, 0, 100]];
for (let i = 0; i < 256; i++) {
  const x = 2 + i % 16 * 5, y = 2 + Math.floor(i / 16) * 5, d = 0.02;
  perforated.push([x, y, x, y + d, x + d, y + d, x + d, y]);
}
assert.equal(triangulate(perforated), null, 'Перфорированный регион сразу использует GLU');
const perforatedTris = tessellate(perforated);
let perforatedArea = 0;
for (let i = 0; i < perforatedTris.length; i += 6) {
  const [ax, ay, bx, by, cx, cy] = perforatedTris.slice(i, i + 6);
  perforatedArea += Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
}
assert.ok(Math.abs(perforatedArea - (10000 - 256 * 0.02 ** 2)) < 1e-6);
console.log('✓ сложная маска: 256 маленьких via сохраняют площадь без WASM abort');

const gerber = (tools, body) => `%FSLAX24Y24*%\n%MOMM*%\n${tools}\n${body}\nM02*`;
const area = (positions) => {
  let sum = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const [ax, ay, , bx, by, , cx, cy] = positions.subarray(i, i + 9);
    sum += Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
  }
  return sum;
};
const contains = (positions, x, y) => {
  const cross = (ax, ay, bx, by) => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  for (let i = 0; i < positions.length; i += 9) {
    const [ax, ay, , bx, by, , cx, cy] = positions.subarray(i, i + 9);
    const signs = [cross(ax, ay, bx, by), cross(bx, by, cx, cy), cross(cx, cy, ax, ay)];
    if (signs.every((v) => v >= -1e-7) || signs.every((v) => v <= 1e-7)) return true;
  }
  return false;
};
function layerGeometry(tree, role) {
  const data = Object.fromEntries(['copperTop', 'copperBottom', 'maskTop', 'maskBottom',
    'silkTop', 'silkBottom', 'pasteTop', 'pasteBottom', 'outline'].map((key) => [key, null]));
  data[role] = tree;
  data.units = 'mm';
  const geom = computeBoardGeom({
    data, holes: [], viewBox: [0, 0, 10000, 10000], units: 'mm', thickness: 1.6,
    scope: role === 'copperTop' ? 'copperTop' : 'maskTop',
  });
  const positions = geom.parts.find((p) => p.role === role)?.positions ?? new Float32Array();
  return { tree, positions, region: geom.cuSolid };
}
async function copper(content) {
  return layerGeometry(await plotLayer(content, 'gerber'), 'copperTop');
}
function near(actual, expected, tolerance = 0.03) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `площадь ${actual}, ожидалось ${expected} ± ${tolerance}`);
}

// Шёлк рисуется перекрывающимися треугольниками; площадь силуэта берём после union,
// чтобы пересечения круглых концов и тела дорожки не считались дважды.
function visibleArea(positions) {
  const triangles = [];
  for (let i = 0; i < positions.length; i += 9) {
    const [ax, ay, , bx, by, , cx, cy] = positions.subarray(i, i + 9);
    const cross = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    triangles.push(cross >= 0 ? [ax, ay, bx, by, cx, cy] : [ax, ay, cx, cy, bx, by]);
  }
  return union(triangles).reduce((sum, c) => {
    let acc = 0;
    for (let i = 0; i < c.length; i += 2) {
      const j = (i + 2) % c.length;
      acc += c[i] * c[j + 1] - c[j] * c[i + 1];
    }
    return sum + acc / 2;
  }, 0);
}
for (const width of [0.02, 0.05]) {
  const tree = await plotLayer(gerber(`%ADD10C,${width}*%`,
    'D10*\nX030000Y050000D02*\nX070000Y050000D01*'), 'gerber');
  assert.equal(tree.find((o) => o.type === 'stroke').width, width);
  for (const role of ['copperTop', 'silkTop']) {
    const { positions } = layerGeometry(tree, role);
    const xs = [], ys = [];
    for (let i = 0; i < positions.length; i += 3) { xs.push(positions[i]); ys.push(positions[i + 1]); }
    assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - (4 + width)) < 1e-6);
    assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - width) < 1e-6);
    near(visibleArea(positions), 4 * width + Math.PI * (width / 2) ** 2, 0.00006);
    assert.ok(!contains(positions, 0, width));
    console.log(`✓ ${role}: дорожка ${width * 1000} мкм — ширина, длина, площадь`);
  }
}

for (const mode of ['G02', 'G03']) {
  const full = `${mode}X070000Y050000I-020000J0D01*`;
  const stroke = await copper(gerber('%ADD10C,0.2*%', `D10*\nG75*\nX070000Y050000D02*\n${full}`));
  assert.equal(stroke.tree.find((o) => o.type === 'stroke').path[0].sweep, 2 * Math.PI);
  near(area(stroke.positions), 2 * Math.PI * 2 * 0.2);
  assert.ok(contains(stroke.positions, 0, 2));
  assert.ok(contains(stroke.positions, -2, 0));
  assert.ok(!contains(stroke.positions, 0, 0));
  const region = await copper(gerber('%ADD10C,0.2*%', `D10*\nG75*\nG36*\nX070000Y050000D02*\n${full}\nG37*`));
  near(area(region.positions), Math.PI * 4);
  assert.ok(contains(region.positions, 0, 0));
  assert.ok(!contains(region.positions, 2.2, 0));
  console.log(`✓ ${mode}: полная окружность дорожки и региона`);
}

// Четверть и три четверти окружности: direction и sweep не перепутаны.
for (const [mode, sweep] of [['G03', Math.PI / 2], ['G02', 3 * Math.PI / 2]]) {
  const { positions } = await copper(gerber('%ADD10C,0.2*%',
    `D10*\nG75*\nG36*\nX050000Y050000D02*\nG01X070000Y050000D01*\n${mode}X050000Y070000I-020000J0D01*\nG01X050000Y050000D01*\nG37*`));
  near(area(positions), sweep * 2);
  assert.equal(contains(positions, 0.5, 0.5), mode === 'G03');
  console.log(`✓ ${mode}: обычная дуга ${sweep / Math.PI}π`);
}

const ring = await copper(gerber('%ADD10C,2X1*%', 'D10*\nX050000Y050000D03*'));
near(area(ring.positions), Math.PI * 0.75);
assert.equal(ring.region.length, 2, 'внешний контур и отверстие');
assert.ok(!contains(ring.positions, 0, 0));
assert.ok(contains(ring.positions, 0.75, 0));
console.log('✓ круглая апертура с внутренним отверстием');

const rectangularHole = await copper(gerber('%ADD10R,4X3X1X0.5*%', 'D10*\nX050000Y050000D03*'));
near(area(rectangularHole.positions), 11.5, 1e-5);
assert.equal(rectangularHole.region.length, 2);
assert.ok(!contains(rectangularHole.positions, 0, 0));
assert.ok(contains(rectangularHole.positions, 1.5, 1));
const tinyPad = await copper(gerber('%ADD10C,0.02X0.01*%', 'D10*\nX050000Y050000D03*'));
near(area(tinyPad.positions), Math.PI * 0.000075, 0.000007);
assert.ok(!contains(tinyPad.positions, 0, 0));
assert.ok(contains(tinyPad.positions, 0.0075, 0));
console.log('✓ прямоугольное отверстие и малая апертура 20 мкм');

// Clear-примитив макроса вычитает только собственную апертуру, а не прежнюю медь.
const background = '%ADD11R,8X8*%';
const overlap = await copper(gerber(`%ADD10C,2X1*%\n${background}`,
  'D11*\nX050000Y050000D03*\nD10*\nX050000Y050000D03*'));
near(area(overlap.positions), 64, 1e-5);
assert.ok(contains(overlap.positions, 0, 0));
const clearRing = await copper(gerber(`%ADD10C,2X1*%\n${background}`,
  'D11*\nX050000Y050000D03*\n%LPC*%\nD10*\nX050000Y050000D03*'));
near(area(clearRing.positions), 64 - Math.PI * 0.75);
assert.ok(contains(clearRing.positions, 0, 0));
assert.ok(!contains(clearRing.positions, 0.75, 0));
console.log('✓ отверстие апертуры и clear-flash поверх прежней меди');

// Exposure 1 → 0 → 1: центральный dark-круг возвращается после вычитания.
const macro = await copper(gerber('%AMTARGET*1,1,4,0,0*1,0,2,0,0*1,1,0.5,0,0*%\n%ADD10TARGET*%',
  'D10*\nX050000Y050000D03*'));
near(area(macro.positions), Math.PI * (4 - 1 + 0.0625));
assert.ok(contains(macro.positions, 0, 0));
assert.ok(!contains(macro.positions, 0.5, 0));
assert.ok(contains(macro.positions, 1.5, 0));
console.log('✓ последовательные dark/clear примитивы макроса');

const obround = await copper(gerber('%ADD10O,4X2*%', 'D10*\nX050000Y050000D03*'));
near(area(obround.positions), 4 + Math.PI);
assert.ok(!contains(obround.positions, 1.9, 0.9));
assert.ok(contains(obround.positions, 1.9, 0));
console.log('✓ obround с округлёнными концами');

const moire = await copper(gerber('%AMMOIRE*6,0,0,4,0.5,0.5,1,0,0,0*%\n%ADD10MOIRE*%',
  'D10*\nX050000Y050000D03*'));
near(area(moire.positions), Math.PI * (4 - 2.25));
assert.ok(!contains(moire.positions, 0, 0));
assert.ok(contains(moire.positions, 1.75, 0));
console.log('✓ ring-примитив moire-макроса');

const thermal = await copper(gerber('%AMTHERMAL*7,0,0,4,2,0.5,0*%\n%ADD10THERMAL*%',
  'D10*\nX050000Y050000D03*'));
assert.ok(area(thermal.positions) > 5 && area(thermal.positions) < Math.PI * 3);
assert.equal(thermal.region.length, 4, 'четыре изолированных сектора thermal');
assert.ok(contains(thermal.positions, 1.1, 1.1));
assert.ok(!contains(thermal.positions, 0, 0));
assert.ok(!contains(thermal.positions, 1.5, 0));
assert.ok(!contains(thermal.positions, 0, 1.5));
console.log('✓ clip/ring thermal-макроса');

// Осевые линии Edge.Cuts должны совпадать с SVG и задавать реальный силуэт всех
// поверхностей в 3D. Изолируем верхнюю грань, чтобы стенки не удвоили её площадь.
function face(positions, z) {
  const out = [];
  for (let i = 0; i < positions.length; i += 9) {
    if ([positions[i + 2], positions[i + 5], positions[i + 8]].every((v) => Math.abs(v - z) < 1e-6)) out.push(...positions.subarray(i, i + 9));
  }
  return new Float32Array(out);
}
const fullBoardLayer = gerber('%ADD10R,20X20*%', 'D10*\nX050000Y050000D03*');
const emptyMask = gerber('%ADD10C,0.1*%', 'D10*');
const crossingSilk = gerber('%ADD10C,0.2*%', 'D10*\nX000000Y070000D02*\nX100000Y070000D01*');
async function boardOutline(body, { holes = [], routes = [], vb = [1000, 1000, 8000, 8000], content = gerber('%ADD10C,0.1*%', `D10*\n${body}`) } = {}) {
  const [outline, copperTop, maskTop, silkTop, pasteTop] = await Promise.all([
    plotLayer(content, 'gerber', true), plotLayer(fullBoardLayer, 'gerber'),
    plotLayer(emptyMask, 'gerber'), plotLayer(crossingSilk, 'gerber'), plotLayer(fullBoardLayer, 'gerber'),
  ]);
  const data = { copperTop, copperBottom: null, maskTop, maskBottom: null, silkTop, silkBottom: null, pasteTop, pasteBottom: null, outline, units: 'mm' };
  const opts = { data, holes, routes, viewBox: vb, units: 'mm', thickness: 1.6 };
  const geom = computeBoardGeom(opts);
  const top = (role) => geom.parts.filter((p) => p.role === role && p.holed !== false)
    .map((p) => p.positions).reduce((a, b) => [...a, ...b], []);
  const base = face(geom.parts.find((p) => p.role === 'baseSolid').positions, 0.8);
  const drilled = face(geom.parts.find((p) => p.role === 'base').positions, 0.8);
  // Четыре под-воркера и локальный fallback используют одинаковые контуры.
  for (const scope of ['base', 'copperTop', 'maskTop']) {
    const scoped = computeBoardGeom({ ...opts, scope, cuSolid: geom.parts.length ? computeBoardGeom({ ...opts, scope: 'copperTop' }).cuSolid : [] });
    const expected = geom.parts.filter((p) => scope === 'base' ? p.role.startsWith('base') || p.role === 'drill' : scope === 'copperTop' ? p.role === 'copperTop' : ['maskTop', 'silkTop', 'pasteTop'].includes(p.role));
    assert.deepEqual(scoped.parts, expected, `${scope}: совпадение parallel/local`);
  }
  return { geom, base, drilled, top, content };
}
const lBody = 'G01*\nX010000Y010000D02*\nX090000Y010000D01*\nX090000Y050000D01*\nX050000Y050000D01*\nX050000Y090000D01*\nX010000Y090000D01*\nX010000Y010000D01*';
const lBoard = await boardOutline(lBody);
near(area(lBoard.base), 48, 1e-5);
for (const role of ['copperTop', 'maskTop', 'pasteTop']) {
  const positions = new Float32Array(lBoard.top(role));
  near(area(positions), 48, 1e-5);
  assert.ok(contains(positions, -2, 2), role);
  assert.ok(!contains(positions, 2, 2), `${role}: вырез L-контура`);
}
const clippedSilk = new Float32Array(lBoard.top('silkTop'));
near(visibleArea(clippedSilk), 0.8, 0.0001);
assert.ok(contains(clippedSilk, -2, 2));
assert.ok(!contains(clippedSilk, 2, 2));
const svg = await buildStackup([{ name: 'board.gko', text: lBoard.content, type: 'outline', side: 'all' }, { name: 'board.gtl', text: fullBoardLayer, type: 'copper', side: 'top' }]);
assert.deepEqual(svg.viewBox, [1000, 1000, 8000, 8000]);
assert.match(svg.topSvg, /<clipPath[^>]*>[\s\S]*?d="M 1000 1000 9000 1000 9000 5000 5000 5000 5000 9000 1000 9000 1000 1000"/);
assert.match(svg.topSvg, /clip-path="url\(#/);
console.log('✓ L-образный outline: SVG, текстолит, маска, медь, паста и обрезанный шёлк');
const regionBoard = await boardOutline(`G36*\n${lBody.replace(/\nX010000Y010000D01\*$/, '')}\nG37*`);
near(area(regionBoard.base), 48, 1e-5);
assert.ok(!contains(regionBoard.base, 2, 2));
console.log('✓ G36/G37 outline: неявно замкнутый Gerber-регион');

const outer = 'G01*\nX010000Y010000D02*\nX090000Y010000D01*\nX090000Y090000D01*\nX010000Y090000D01*\nX010000Y010000D01*';
const inner = 'X030000Y030000D02*\nX030000Y070000D01*\nX070000Y070000D01*\nX070000Y030000D01*\nX030000Y030000D01*';
const cutBoard = await boardOutline(`${outer}\n${inner}`, { holes: [{ x: 2, y: 2, d: 1 }, { x: 5, y: 5, d: 1 }, { x: 12, y: 12, d: 1 }] });
near(area(cutBoard.base), 48, 1e-5);
near(area(cutBoard.drilled), 48 - Math.PI * 0.25, 0.01);
assert.equal(cutBoard.geom.barrels.length, 1, 'сверловка вне платы/в вырезе не создаёт стволы');
assert.ok(!contains(cutBoard.base, 0, 0), 'вырез остаётся при выключенной сверловке');
assert.ok(!contains(cutBoard.drilled, -3, -3));
for (const role of ['copperTop', 'maskTop', 'pasteTop']) assert.ok(!contains(new Float32Array(cutBoard.top(role)), 0, 0), role);
const cutSvg = await buildStackup([{ name: 'board.gko', text: cutBoard.content, type: 'outline', side: 'all' }]);
assert.match(cutSvg.topSvg, /M 3000 3000 3000 7000 7000 7000 7000 3000 3000 3000/);
console.log('✓ внутренний фрезерный вырез, стенки, сверловка внутри/снаружи платы');

// Направление записи внутреннего механического контура не должно залить вырез.
const sameWinding = 'X030000Y030000D02*\nX070000Y030000D01*\nX070000Y070000D01*\nX030000Y070000D01*\nX030000Y030000D01*';
const sameBoard = await boardOutline(`${outer}\n${sameWinding}`);
near(area(sameBoard.base), 48, 1e-5);
assert.ok(!contains(sameBoard.base, 0, 0));
console.log('✓ внутренний outline с тем же winding автоматически становится вырезом');

for (const mode of ['G02', 'G03']) {
  const round = await boardOutline(`G75*\nX090000Y050000D02*\n${mode}X090000Y050000I-040000J0D01*`);
  near(area(round.base), Math.PI * 16, 0.04);
  assert.ok(contains(round.base, 0, 0));
  assert.ok(!contains(round.base, 3.5, 3.5));
  const roundSvg = await buildStackup([{ name: 'round.gko', text: round.content, type: 'outline', side: 'all' }]);
  assert.deepEqual(roundSvg.viewBox, [1000, 1000, 8000, 8000]);
  assert.match(roundSvg.topSvg, /A 4000 4000 0 0 [01] 1000 5000 4000 4000 0 0 [01] 9000 5000/);
  console.log(`✓ круглый outline ${mode}: полная дуга в SVG и 3D`);
}

const arcBoard = await boardOutline('G75*\nG01*\nX010000Y010000D02*\nX090000Y010000D01*\nX090000Y050000D01*\nG03X010000Y050000I-040000J0D01*\nG01X010000Y010000D01*');
near(area(arcBoard.base), 32 + Math.PI * 8, 0.04);
assert.ok(!contains(arcBoard.base, 3.5, 3.5));
assert.ok(contains(arcBoard.base, 0, 3.5));
console.log('✓ outline из линий и полуокружности');

for (const [label, body] of [
  ['открытый', lBody.replace(/\nX010000Y010000D01\*$/, '')],
  ['самопересечение', 'G01*\nX010000Y010000D02*\nX090000Y090000D01*\nX090000Y010000D01*\nX010000Y090000D01*\nX010000Y010000D01*'],
  ['развилка', `${outer}\nX010000Y010000D02*\nX050000Y050000D01*`],
]) {
  const fallback = await boardOutline(body);
  near(area(fallback.base), 64, 1e-5);
  assert.ok(contains(fallback.base, 3, 3));
  console.log(`✓ ${label} outline: безопасный bbox fallback`);
}
const noOutline = computeBoardGeom({ data: { units: 'mm' }, holes: [], viewBox: [1000, 1000, 8000, 8000], units: 'mm', thickness: 1.6, scope: 'base' });
near(area(face(noOutline.parts.find((p) => p.role === 'baseSolid').positions, 0.8)), 64, 1e-5);
console.log('✓ отсутствующий outline: bbox fallback');

// Пазы — настоящие Excellon-routing strokes, без отверстий на G00-переездах.
const routed = (body, units = 'METRIC,TZ', tool = 0.8) =>
  `M48\n${units}\nT01C${tool}\n%\nG90\nT01\n${body}\nM30\n`;
const slotTree = await plotLayer(routed('G00X3.0Y5.0\nM15\nG01X7.0Y5.0\nM16\nG00X8.0Y8.0'), 'drill');
const slotStroke = slotTree.find((o) => o.type === 'stroke');
assert.equal(slotStroke.width, 0.8);
assert.deepEqual(slotStroke.path[0].start.slice(0, 2), [3, 5]);
assert.deepEqual(slotStroke.path[0].end.slice(0, 2), [7, 5]);
const slotArea = 4 * 0.8 + Math.PI * 0.4 ** 2;
const slotCuArea = 4 * 0.76 + Math.PI * 0.38 ** 2;
const slotBoard = await boardOutline(outer, { routes: [slotTree] });
near(area(slotBoard.drilled), 64 - slotArea, 0.005);
near(area(slotBoard.base), 64, 1e-5);
near(area(new Float32Array(slotBoard.top('copperTop'))), 64 - slotCuArea, 0.005);
near(area(new Float32Array(slotBoard.top('maskTop'))), 64 - slotArea, 0.005);
assert.ok(!contains(slotBoard.drilled, 0, 0));
assert.ok(!contains(slotBoard.drilled, 2.39, 0), 'округлый конец реального инструмента');
assert.ok(contains(slotBoard.drilled, 2.41, 0));
assert.ok(contains(slotBoard.drilled, 2.5, 1.5), 'G00 не вырезает перемычку');
assert.ok(contains(slotBoard.base, 0, 0), 'выключенная сверловка заполняет паз');
assert.ok(slotBoard.geom.parts.some((p) => p.role === 'drill' && p.mat === 'cu'), 'металлизированные стенки паза');
const noSlots = await boardOutline(outer);
near(area(noSlots.drilled), 64, 1e-5);
assert.ok(contains(noSlots.drilled, 0, 0), 'отключение файла пазов восстанавливает поверхность');
const g85Tree = await plotLayer(routed('X3.0Y5.0G85X7.0Y5.0'), 'drill');
const g85Board = await boardOutline(outer, { routes: [g85Tree] });
assert.deepEqual(g85Board.drilled, slotBoard.drilled, 'G85 и G00/M15/G01/M16 задают тот же паз');
console.log('✓ Excellon G85 и routing: реальные ширина/концы, on/off, медь/маска, стены и parallel/local');

const arcTree = await plotLayer(routed('G00X2.0Y3.0\nM15\nG02X3.0Y4.0I1.0J0.0\nM16', 'METRIC,TZ', 0.2), 'drill');
assert.equal(arcTree.find((o) => o.type === 'stroke').path[0].type, 'arc');
const arcSlot = await boardOutline(outer, { routes: [arcTree] });
near(area(arcSlot.drilled), 64 - (Math.PI / 2 * 0.2 + Math.PI * 0.1 ** 2), 0.004);
assert.ok(!contains(arcSlot.drilled, -2 - Math.SQRT1_2, -2 + Math.SQRT1_2), 'дуга, а не прямая хорда');
assert.ok(contains(arcSlot.drilled, -2.5, -1.5), 'медь внутри хорды не вырезается');
console.log('✓ Excellon G02: дуговой паз сохраняет sweep, площадь и кривую');

// Radius A: координаты X и Y начала различаются, чтобы поймать ошибку центра
// upstream-плоттера (deltaX ошибочно вычитался из startY вместо startX).
for (const [mode, dir, y] of [['G02', 'cw', -1], ['G03', 'ccw', -3]]) {
  const radiusText = routed(`G00X2.0Y3.0\nM15\n${mode}X4.0Y3.0A1.0\nM16`, 'METRIC,TZ', 0.2);
  const radiusTree = await plotLayer(radiusText, 'drill');
  const arc = radiusTree.find((o) => o.type === 'stroke').path[0];
  assert.equal(arc.type, 'arc');
  assert.deepEqual(arc.center, [3, 3], `${mode}: центр из радиуса A`);
  assert.equal(arc.radius, 1);
  assert.equal(arc.sweep, Math.PI);
  assert.equal(arc.dir, dir);
  const radiusBoard = await boardOutline(outer, { routes: [radiusTree] });
  near(area(radiusBoard.drilled), 64 - (0.2 * Math.PI + Math.PI * 0.1 ** 2), 0.004);
  assert.ok(!contains(radiusBoard.drilled, -2, y), `${mode}: середина кривой вырезана`);
  assert.ok(!contains(radiusBoard.drilled, -3, -2), `${mode}: начало паза вырезано`);
  assert.ok(!contains(radiusBoard.drilled, -1, -2), `${mode}: конец паза вырезан`);
  assert.ok(contains(radiusBoard.drilled, -2, -2), `${mode}: центр окружности сохраняется`);
  assert.ok(contains(radiusBoard.base, -2, y), `${mode}: сплошной вариант закрывает паз`);
  const radiusSvg = await buildStackup([
    { name: 'board.gko', text: gerber('%ADD10C,0.1*%', `D10*\n${outer}`), type: 'outline', side: 'all' },
    { name: 'radius.drl', text: radiusText, type: 'drill', side: 'all' },
  ]);
  assert.match(radiusSvg.topSvg, new RegExp(`M 2000 3000 A 1000 1000 0 0 ${dir === 'cw' ? 0 : 1} 4000 3000`), `${mode}: SVG и 3D используют ту же полуокружность`);
  console.log(`✓ Excellon ${mode} radius A: верный центр, sweep, площадь, on/off и SVG`);
}

const metricSlot = await plotLayer(routed('X3.0Y3.0G85X7.0Y3.0'), 'drill');
const inchSlot = await plotLayer(routed('X0.1181102362Y0.2755905512G85X0.2755905512Y0.2755905512', 'INCH,TZ', 0.8 / 25.4), 'drill');
const mixedSlots = await boardOutline(outer, { routes: [metricSlot, inchSlot] });
near(area(mixedSlots.drilled), 64 - 2 * slotArea, 0.01);
assert.ok(!contains(mixedSlots.drilled, 0, -2));
assert.ok(!contains(mixedSlots.drilled, 0, 2));
assert.ok(contains(mixedSlots.drilled, 0, 0));
const overlappingHole = await boardOutline(outer, { routes: [slotTree], holes: [{ x: 5, y: 5, d: 0.5 }] });
near(area(overlappingHole.drilled), area(slotBoard.drilled), 0.0001);
assert.ok(!contains(overlappingHole.drilled, 0, 0), 'перекрытие круга и паза не отменяет сверление');
const invalidRoute = await boardOutline(outer, { routes: [[{ type: 'size', units: 'mm' }, { ...slotStroke, width: 0 }]] });
near(area(invalidRoute.drilled), 64, 1e-5);
console.log('✓ независимые mm/inch-файлы, пересечение паза со сверлом и отсутствие выдуманной ширины');

const edgeTree = await plotLayer(routed('X0.0Y2.0G85X2.0Y2.0'), 'drill');
const edgeSlot = await boardOutline(outer, { routes: [edgeTree] });
near(area(edgeSlot.drilled), 64 - (0.8 + Math.PI * 0.4 ** 2 / 2), 0.005);
assert.ok(!contains(edgeSlot.drilled, -3.5, -3));
const edgeWalls = edgeSlot.geom.parts.find((p) => p.role === 'drill').positions;
for (let i = 0; i < edgeWalls.length; i += 9) {
  const xs = [edgeWalls[i], edgeWalls[i + 3], edgeWalls[i + 6]];
  assert.ok(xs.every((x) => x >= -4 - 1e-5), 'стенки не выходят за outline');
  assert.ok(!xs.every((x) => Math.abs(x + 4) < 1e-5), 'на открытом краю не появляется медная заглушка');
}
const throughTree = await plotLayer(routed('X-1.0Y5.0G85X11.0Y5.0'), 'drill');
const throughSlot = await boardOutline(outer, { routes: [throughTree] });
near(area(throughSlot.drilled), 64 - 8 * 0.8, 0.0001);
assert.ok(!contains(throughSlot.drilled, 0, 0), 'длинный паз обрезается outline, а не отбрасывается');
const crossingCutTree = await plotLayer(routed('X2.0Y5.0G85X8.0Y5.0'), 'drill');
const crossingCut = await boardOutline(`${outer}\n${inner}`, { routes: [crossingCutTree] });
near(area(crossingCut.drilled), 48 - (2 * 0.8 + Math.PI * 0.4 ** 2), 0.005);
assert.ok(!contains(crossingCut.drilled, -2.5, 0));
assert.ok(!contains(crossingCut.base, 0, 0), 'outline-вырез остаётся при выключении пазов');
const cutWalls = crossingCut.geom.parts.find((p) => p.role === 'drill').positions;
for (let i = 0; i < cutWalls.length; i += 9) {
  const xs = [cutWalls[i], cutWalls[i + 3], cutWalls[i + 6]];
  assert.ok(xs.every((x) => x <= -2 + 1e-5) || xs.every((x) => x >= 2 - 1e-5), 'нет стенок внутри outline-выреза');
  assert.ok(!xs.every((x) => Math.abs(Math.abs(x) - 2) < 1e-5), 'граница выреза не покрывается медью');
}
console.log('✓ пазы пересекают внешний outline и внутренний вырез без наружной геометрии/заглушек');

const realZip = await JSZip.loadAsync(await readFile(path.join(here, '../../test-data/real/Ruthie_V1R0_altium_2layer.zip')));
const realFile = Object.values(realZip.files).find((f) => f.name.endsWith('RectHoles-Plated.TXT'));
assert.ok(realFile);
const realRoutes = await plotLayer(await realFile.async('string'), 'drill');
const realStroke = realRoutes.find((o) => o.type === 'stroke');
assert.equal(realStroke.path.length, 3, 'три паза из файла пользователя');
assert.equal(realRoutes.find((o) => o.type === 'size').units, 'in');
const realOpts = { data: { units: 'in' }, holes: [], routes: [realRoutes], viewBox: [2600, 3500, 500, 500], units: 'in', thickness: 1.6, scope: 'base' };
const realGeom = computeBoardGeom(realOpts);
const realDrilled = face(realGeom.parts.find((p) => p.role === 'base').positions, 0.8);
const realWidth = 0.0315 * 25.4, realLength = 0.02756 * 25.4;
near(area(realDrilled), 12.7 ** 2 - 3 * (realWidth * realLength + Math.PI * (realWidth / 2) ** 2), 0.01);
for (const s of realStroke.path) {
  const x = (s.start[0] + s.end[0]) / 2 * 25.4 - 2.85 * 25.4;
  const y = (s.start[1] + s.end[1]) / 2 * 25.4 - 3.75 * 25.4;
  assert.ok(!contains(realDrilled, x, y));
  const restored = computeBoardGeom({ ...realOpts, routes: [] });
  assert.ok(contains(face(restored.parts.find((p) => p.role === 'base').positions, 0.8), x, y));
}
console.log('✓ Ruthie RectHoles: все три паза .0315in прорезаются и исчезают при отключении файла');

console.log('OK: регрессии геометрии пройдены');
