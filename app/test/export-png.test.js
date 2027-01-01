// Проверка расчёта размеров PNG-экспорта: mm, явные inches, автоопределение единиц из SVG,
// потолок MAX_SIDE и реальные архивы orcad_rs232.zip (in) + hellboard_geda.zip (mm).
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(here, '../../test-data/real');
const tmpDir = mkdtempSync(path.join(tmpdir(), 'gv-export-png-'));
const outfile = path.join(tmpDir, 'core.cjs');

const near = (a, b, tol) => Math.abs(a - b) <= tol;

try {
  await build({
    stdin: {
      contents: `export { computePngDimensions } from './exportPng';
export { classifyFiles, analyzeBoard } from './analysis';`,
      resolveDir: path.join(here, '../src/core'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'silent',
  });
  const { computePngDimensions, classifyFiles, analyzeBoard } = createRequire(import.meta.url)(outfile);

  // 1. Базовый mm (явно и по умолчанию)
  const mmSvg = '<svg viewBox="0 0 50000 25000" width="50mm" height="25mm"></svg>';
  const mmAuto = computePngDimensions(mmSvg, 1200);
  const mmExplicit = computePngDimensions(mmSvg, 1200, 'mm');
  assert.deepEqual(mmAuto, mmExplicit);
  assert.equal(mmAuto.wmm, 50);
  assert.equal(mmAuto.hmm, 25);
  assert.equal(mmAuto.pw, Math.round((50 * 1200) / 25.4));
  assert.equal(mmAuto.ph, Math.round((25 * 1200) / 25.4));
  assert.ok(near(mmAuto.effDpi, 1200, 1e-6));

  // stroke-width="1in" не должен приниматься за единицы ширины платы
  const strokeSvg = '<svg viewBox="0 0 50000 25000" stroke-width="1in"></svg>';
  assert.equal(computePngDimensions(strokeSvg, 1200).wmm, 50);

  // 2. Явный units: 'in' (масштаб ровно ×25.4)
  const bareSvg = '<svg viewBox="0 0 1000 2000"></svg>';
  const asMm = computePngDimensions(bareSvg, 600, 'mm');
  const asIn = computePngDimensions(bareSvg, 600, 'in');
  assert.ok(near(asIn.wmm, asMm.wmm * 25.4, 1e-9));
  assert.ok(near(asIn.hmm, asMm.hmm * 25.4, 1e-9));
  assert.equal(asIn.pw, 600);
  assert.equal(asIn.ph, 1200);
  assert.ok(near(asIn.effDpi, 600, 1e-6));

  // 3. Автоопределение width="1.4658in"
  const inSvg = '<svg viewBox="0 0 1465.8 1000" width="1.4658in" height="1in"></svg>';
  const inAuto = computePngDimensions(inSvg, 1200);
  const inExplicit = computePngDimensions(inSvg, 1200, 'in');
  assert.deepEqual(inAuto, inExplicit);
  assert.ok(near(inAuto.wmm, 1.4658 * 25.4, 1e-6));
  assert.ok(near(inAuto.hmm, 25.4, 1e-6));
  assert.equal(inAuto.pw, Math.round(1.4658 * 1200));
  assert.equal(inAuto.ph, 1200);

  // 4. Ограничение MAX_SIDE = 8000 с сохранением пропорций и effDpi
  const hugeSvg = '<svg viewBox="0 0 400000 200000" width="400mm" height="200mm"></svg>';
  const clamped = computePngDimensions(hugeSvg, 1200);
  assert.equal(clamped.pw, 8000);
  assert.equal(clamped.ph, 4000);
  assert.ok(near(clamped.effDpi, 8000 / (400 / 25.4), 0.05), `effDpi=${clamped.effDpi}`);

  // 4b. Некорректный/отрицательный viewBox и нулевой dpi не дают отрицательных размеров
  const negDim = computePngDimensions('<svg viewBox="0 0 -10000 -5000" width="10mm"></svg>', 1200);
  assert.ok(negDim.wmm > 0 && negDim.hmm > 0);
  assert.ok(negDim.pw >= 1 && negDim.pw <= 8000);
  assert.ok(negDim.ph >= 1 && negDim.ph <= 8000);
  assert.ok(negDim.effDpi > 0);

  // 4c. Дубликаты Allegro lyr1.art в разных подпапках не назначают оба слоя на top
  const dupAllegro = classifyFiles([
    { path: 'a/board_lyr1.art', text: '%FSLAX24Y24*%\n%MOMM*%\n%ADD10C,0.1*%\n' },
    { path: 'b/board_lyr1.art', text: '%FSLAX24Y24*%\n%MOMM*%\n%ADD10C,0.1*%\n' },
  ]);
  assert.ok(dupAllegro.layers.every((l) => l.detection.side === 'inner'));

  // 5. Реальные архивы: orcad_rs232.zip и hellboard_geda.zip
  for (const zipName of ['orcad_rs232.zip', 'hellboard_geda.zip']) {
    const zip = await JSZip.loadAsync(await readFile(path.join(dataDir, zipName)));
    const entries = [];
    for (const f of Object.values(zip.files)) {
      if (f.dir) continue;
      entries.push({ path: f.name, text: await f.async('string') });
    }
    const { layers, texts, dets } = classifyFiles(entries);
    const mapping = layers.map((l, i) => ({
      name: l.name,
      type: l.detection.type,
      side: l.detection.side,
      enabled: true,
      order: i,
    }));
    const res = await analyzeBoard(texts, dets, mapping);
    const autoDim = computePngDimensions(res.topSvg, 1200);
    const expDim = computePngDimensions(res.topSvg, 1200, res.units);
    assert.deepEqual(autoDim, expDim, `${zipName}: auto units должен совпадать с res.units (${res.units})`);
    assert.ok(near(autoDim.wmm, res.metrics.length, 0.05), `${zipName}: wmm=${autoDim.wmm} vs length=${res.metrics.length}`);
    assert.ok(near(autoDim.hmm, res.metrics.width, 0.05), `${zipName}: hmm=${autoDim.hmm} vs width=${res.metrics.width}`);
    assert.ok(Math.max(autoDim.pw, autoDim.ph) <= 8000, `${zipName}: превышен MAX_SIDE`);
    console.log(`  ✓ ${zipName} (${res.units}): ${autoDim.wmm.toFixed(2)}×${autoDim.hmm.toFixed(2)} мм → ${autoDim.pw}×${autoDim.ph} px @ ${autoDim.effDpi.toFixed(1)} dpi`);
  }

  console.log('OK: computePngDimensions (mm, in, auto-detect, MAX_SIDE, real archives)');
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
