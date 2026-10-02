// Worker выбирает сверловку по текущим галочкам, независимо от frozen Apply.
// Проверяем реальные Excellon-парсеры, анализ SVG и ключ кэша геометрии.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const here = path.dirname(fileURLToPath(import.meta.url));
const tempDir = mkdtempSync(path.join(tmpdir(), 'gv-drill-selection-'));
const savedCrypto = globalThis.crypto;
if (!savedCrypto) globalThis.crypto = webcrypto;
try {
  const outfile = path.join(tempDir, 'core.cjs');
  await build({
    stdin: {
      contents: `export { classifyFiles, analyzeBoard } from './analysis';
export { drillForMapping, routesForMapping } from './drillSelection';
export { geomCacheKey } from './geomCache';`,
      resolveDir: path.join(here, '../src/core'), loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent',
  });
  const { classifyFiles, analyzeBoard, drillForMapping, routesForMapping, geomCacheKey } = createRequire(import.meta.url)(outfile);
  const gerber = (aperture, body) => `%FSLAX24Y24*%\n%MOMM*%\n${aperture}\nD10*\n${body}\nM02*`;
  const drill = (units, tool, commands) => `M48\n${units}\nT01C${tool}\n%\nG90\nT01\n${commands}\nM30\n`;
  const fixture = classifyFiles([
    { path: 'board.gko', text: gerber('%ADD10C,0.1*%', 'X000000Y000000D02*\nX100000Y000000D01*\nX100000Y100000D01*\nX000000Y100000D01*\nX000000Y000000D01*') },
    { path: 'board.gtl', text: gerber('%ADD10R,10X10*%', 'X050000Y050000D03*') },
    { path: 'plated.drl', text: drill('METRIC,TZ', '0.8', 'X2.0Y5.0\nG00X2.0Y3.0\nM15\nG01X4.0Y3.0\nM16') },
    { path: 'mechanical.drl', text: drill('INCH,TZ', '0.03125', 'X0.125Y0.25\nG00X0.125Y0.125\nM15\nG01X0.25Y0.125\nM16') },
  ]);
  const initial = fixture.layers.map((l, order) => ({ name: l.name, type: l.detection.type,
    side: l.detection.side, enabled: true, order }));
  const selection = (base, names) => base.map((m) => m.type === 'drill' ? { ...m, enabled: names.includes(m.name) } : m);
  const positions = [{ x: 2, y: 5, d: 0.8 }, { x: 3.175, y: 6.35, d: 0.79375 }];
  const cases = [
    ['оба включены', ['plated.drl', 'mechanical.drl'], positions],
    ['только первый', ['plated.drl'], positions.slice(0, 1)],
    ['только второй', ['mechanical.drl'], positions.slice(1)],
    ['оба выключены', [], []],
  ];
  const keys = [];
  for (const [label, names, expected] of cases) {
    const mapping = selection(initial, names);
    const selected = await drillForMapping(fixture.texts, mapping);
    const routes = await routesForMapping(fixture.texts, mapping);
    const analyzed = await analyzeBoard(fixture.texts, fixture.dets, mapping);
    assert.deepEqual(selected.positions, expected, label);
    assert.deepEqual(selected.positions, analyzed.holes, `${label}: Worker и SVG анализ выбирают одну сверловку`);
    assert.equal(selected.holes, expected.length, label);
    assert.equal(analyzed.metrics.holeCount, expected.length, label);
    assert.equal(selected.minDrillMm, expected.length ? Math.min(...expected.map((h) => h.d)) : null, label);
    assert.equal(routes.length, names.length, `${label}: выбранные routing-файлы`);
    assert.deepEqual(routes.map((tree) => tree.find((o) => o.type === 'size').units),
      names.map((name) => name === 'plated.drl' ? 'mm' : 'in'), `${label}: native units сохранены`);
    assert.ok(routes.flat().every((o) => o.type === 'stroke' || o.type === 'size'), 'flash не дублирует круглые отверстия');
    const key = await geomCacheKey(['same-board', selected.positions, routes, [0, 0, 10000, 10000], 'mm', 1.6]);
    assert.match(key, /^[0-9a-f]{64}$/);
    keys.push(key);
    console.log(`✓ ${label}: отверстия, единицы, SVG-анализ и кэш`);
  }
  assert.equal(new Set(keys).size, cases.length, 'разная активная сверловка не переиспользует прежнюю геометрию');
  const restored = await drillForMapping(fixture.texts, initial);
  const restoredRoutes = await routesForMapping(fixture.texts, initial);
  assert.equal(await geomCacheKey(['same-board', restored.positions, restoredRoutes, [0, 0, 10000, 10000], 'mm', 1.6]), keys[0], 'возврат галочек переиспользует исходный кэш');

  const applied = await analyzeBoard(fixture.texts, fixture.dets, selection(initial, ['plated.drl']));
  const enabledAfterApply = await drillForMapping(fixture.texts, initial);
  assert.deepEqual(applied.holes, positions.slice(0, 1), 'снимок Apply сохраняет исходную сверловку');
  assert.equal(applied.metrics.holeCount, 1, 'просмотр не меняет frozen метрики');
  assert.deepEqual(enabledAfterApply.positions, positions, 'выключенный при Apply файл включается в геометрию просмотра');
  const retyped = initial.map((m) => m.type === 'drill' ? { ...m, type: 'drawing' } : m);
  assert.deepEqual((await drillForMapping(fixture.texts, retyped)).positions, [], 'effective mapping важнее первоначального класса файла');
  assert.deepEqual(await routesForMapping(fixture.texts, retyped), [], 'effective mapping отключает и routing');
  console.log('✓ включение после Apply и effective mapping');

  const routeTree = async (body) => (await routesForMapping({ 'route.drl': drill('METRIC,TZ', '0.8', body) },
    [{ name: 'route.drl', type: 'drill', side: 'all', enabled: true, order: 0 }]))[0];
  const g85 = await routeTree('X2.0Y3.0G85X5.0Y3.0');
  const g01 = await routeTree('G00X2.0Y3.0\nM15\nG01X5.0Y3.0\nM16');
  assert.deepEqual(g85, g01, 'G85 и линейный routing сохраняют один image-tree');
  assert.deepEqual(g85.find((o) => o.type === 'stroke').path, [{ type: 'line', start: [2, 3], end: [5, 3] }]);
  const fixed = await routeTree('G00X002000Y003000\nM15\nG01X005000Y003000\nM16');
  assert.deepEqual(fixed, g01, 'Excellon без FILE_FORMAT: fixed-width routing совпадает с decimal/SVG форматом');
  for (const [mode, end, dir] of [['G02', 'Y4.0', 'cw'], ['G03', 'Y2.0', 'ccw']]) {
    const tree = await routeTree(`G00X2.0Y3.0\nM15\n${mode}X3.0${end}I1.0J0.0\nM16`);
    const arc = tree.find((o) => o.type === 'stroke').path[0];
    assert.equal(arc.type, 'arc'); assert.equal(arc.dir, dir);
    assert.deepEqual(arc.center, [3, 3]); assert.equal(arc.radius, 1);
    assert.equal(arc.sweep, Math.PI / 2);
  }
  console.log('✓ routing G85/G01/G02/G03 и fixed-width формат без заголовка');

  // Архив со снимка пользователя: обычная сверловка и отдельные фрезерные пазы.
  const zip = await JSZip.loadAsync(await readFile(path.join(here, '../../test-data/real/Ruthie_V1R0_altium_2layer.zip')));
  const entries = [];
  for (const f of Object.values(zip.files)) if (!f.dir) entries.push({ path: f.name, text: await f.async('string') });
  const real = classifyFiles(entries);
  const realMapping = real.layers.map((l, order) => ({ name: l.name, type: l.detection.type,
    side: l.detection.side, enabled: true, order }));
  const realDrills = realMapping.filter((m) => m.type === 'drill').map((m) => m.name);
  assert.equal(realDrills.length, 2, 'Ruthie содержит два файла сверловки');
  const allReal = await drillForMapping(real.texts, realMapping);
  const allRealRoutes = await routesForMapping(real.texts, realMapping);
  assert.ok(allReal.holes > 0, 'реальная круглая сверловка не пустая');
  assert.equal(allRealRoutes.length, 1, 'Ruthie: только RectHoles даёт routing-дерево');
  assert.equal(allRealRoutes[0].find((o) => o.type === 'size').units, 'in');
  const realStroke = allRealRoutes[0].find((o) => o.type === 'stroke');
  assert.equal(realStroke.width, 0.0315); assert.equal(realStroke.path.length, 3, 'Ruthie: все три паза');
  assert.deepEqual(realStroke.path[0], { type: 'line', start: [2.79134, 3.73819], end: [2.79134, 3.71063] });
  for (const names of [realDrills, realDrills.slice(0, 1), realDrills.slice(1), []]) {
    const mapping = selection(realMapping, names);
    const selected = await drillForMapping(real.texts, mapping);
    const analyzed = await analyzeBoard(real.texts, real.dets, mapping);
    assert.deepEqual(selected.positions, analyzed.holes, `Ruthie: ${names.join(', ') || 'нет сверловки'}`);
    assert.equal(selected.holes, analyzed.metrics.holeCount);
  }
  const withoutPlated = await drillForMapping(real.texts, selection(realMapping, ['Ruthie_V1R0-RectHoles-Plated.TXT']));
  assert.equal(withoutPlated.holes, 0, 'отключение Plated не оставляет его круглые отверстия при включённом файле пазов');
  assert.deepEqual(await routesForMapping(real.texts, selection(realMapping, ['Ruthie_V1R0-RectHoles-Plated.TXT'])), allRealRoutes, 'Plated off сохраняет пазы RectHoles');
  const platedOnly = selection(realMapping, ['Ruthie_V1R0-Plated.TXT']);
  assert.deepEqual((await drillForMapping(real.texts, platedOnly)).positions, allReal.positions, 'RectHoles не добавляет flash');
  assert.deepEqual(await routesForMapping(real.texts, platedOnly), [], 'RectHoles off скрывает только пазы');
  assert.deepEqual(await routesForMapping(real.texts, selection(realMapping, [])), [], 'all drill off скрывает пазы');
  assert.notEqual(await geomCacheKey([allReal.positions, allRealRoutes]), await geomCacheKey([allReal.positions, []]), 'routing меняет ключ даже при одинаковых круглых отверстиях');
  console.log('✓ Ruthie: оба файла, каждый отдельно, все off и включённые пазы без круглых отверстий');
  console.log('OK: выбранная сверловка не зависит от снимка Apply');
} finally {
  if (!savedCrypto) delete globalThis.crypto;
  rmSync(tempDir, { recursive: true, force: true });
}
