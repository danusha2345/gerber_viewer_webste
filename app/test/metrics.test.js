// Тест метрик: бандлит ядро анализа (src/core/analysis.ts) esbuild'ом и гоняет
// ВСЕ архивы из ../../test-data через тот же код, что работает в браузерном воркере.
// Синтетические платы сверяются с expected.json (габариты/слои/сверло/отверстия),
// реальные — смоук: анализ не падает, габариты вычислены, SVG не пустой.
// Запуск: npm run test:metrics
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(here, '../../test-data');

// --- бандл ядра (CJS: у @sctg/* динамические require) ---
const tmpDir = mkdtempSync(path.join(tmpdir(), 'gv-core-'));
const outfile = path.join(tmpDir, 'core.cjs');
let failures = 0;
try {
await build({
  stdin: {
    contents: `export { classifyFiles, analyzeBoard } from './analysis';`,
    resolveDir: path.join(here, '../src/core'),
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  logLevel: 'silent',
});
const { classifyFiles, analyzeBoard } = createRequire(import.meta.url)(outfile);

// --- прогон одного архива (как doUnzip+doAnalyze в воркере) ---
async function runZip(zipPath) {
  const zip = await JSZip.loadAsync(await readFile(zipPath));
  const entries = [];
  for (const f of Object.values(zip.files)) {
    if (f.dir) continue;
    entries.push({ path: f.name, text: await f.async('string') });
  }
  const { layers, ignored, texts, dets } = classifyFiles(entries);
  const mapping = layers.map((l, i) => ({
    name: l.name,
    type: l.detection.type,
    side: l.detection.side,
    enabled: true,
    order: i,
  }));
  const res = await analyzeBoard(texts, dets, mapping);
  return { ...res, layersDetected: layers.length, ignored };
}

const check = (label, cond, detail) => {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`); }
};
const near = (a, b, tol) => a != null && Math.abs(a - b) <= tol;

// Номерная legacy-серия — только low-confidence эвристика, не замена X2.
const minimalGerber = '%FSLAX24Y24*%\n%MOMM*%\n%ADD10C,1*%\nD10*\nX000000Y000000D03*\nM02*';
const numbered = classifyFiles(Array.from({ length: 6 }, (_, i) => ({ path: `l${i}.grb`, text: minimalGerber })));
check('l0…l5: шесть медных слоёв', numbered.layers.every((l) => l.detection.type === 'copper'));
check('legacy l0 solder/bottom, l1 component/top, l2…l5 inner', numbered.layers.map((l) => l.detection.side).join(',') === 'bottom,top,inner,inner,inner,inner');
check('legacy имена требуют проверки маппинга', numbered.layers.every((l) => l.detection.confidence === 'low'));
const incomplete = classifyFiles([{ path: 'l2.grb', text: minimalGerber }, { path: 'l5.grb', text: minimalGerber }]);
check('неполная серия не получает выдуманные стороны', incomplete.layers.every((l) => l.detection.side === 'inner'));
const explicit = classifyFiles([{ path: 'l0.grb', text: minimalGerber.replace('%MOMM*%', '%MOMM*%\n%TF.FileFunction,Copper,L1,Bot*%') }, { path: 'l1.grb', text: minimalGerber }]);
check('X2 приоритетнее номера файла', explicit.layers[0].detection.side === 'bottom' && explicit.layers[0].detection.source === 'x2');

// --- синтетические: точная сверка с expected.json ---
const expected = JSON.parse(await readFile(path.join(dataDir, 'generated/expected.json'), 'utf8'));
for (const exp of expected) {
  console.log(`\n${exp.name}`);
  const res = await runZip(path.join(dataDir, 'generated', exp.zip));
  const m = res.metrics;
  // допуск 0.3 мм: bbox контура включает толщину линии Edge_Cuts
  check(`габариты ${exp.width_mm}×${exp.height_mm}`, near(m.length, exp.width_mm, 0.3) && near(m.width, exp.height_mm, 0.3), `получено ${m.length}×${m.width}`);
  check(`слоёв меди ${exp.copper_layers}`, m.layersCount === exp.copper_layers, `получено ${m.layersCount}`);
  check(`мин. сверло ${exp.min_drill_mm}`, near(m.minDrill, exp.min_drill_mm, 0.001), `получено ${m.minDrill}`);
  check(`отверстий ${exp.hole_count}`, m.holeCount === exp.hole_count, `получено ${m.holeCount}`);
}

// --- реальные: смоук (не падает, метрики есть, SVG не пустой) ---
const real = [
  'Ruthie_V1R0_altium_2layer.zip',
  'hellboard_geda.zip',
  'orcad_rs232.zip',
  'ekf2_multilayer_6copper.zip',
  'heavy_imx8mp_evb_4layer.zip',
  'heavy_imx8mp_som_6layer.zip',
  'heavy_beagleboard_xm_6layer_allegro.zip',
  'tracespace_parser_stress.zip',
];
for (const name of real) {
  console.log(`\n${name}`);
  try {
    const res = await runZip(path.join(dataDir, 'real', name));
    const m = res.metrics;
    check('габариты вычислены', m.length != null && m.width != null && m.length > 1 && m.width > 1, `${m.length}×${m.width}`);
    check('SVG не пустой', res.topSvg.length > 500, `top ${res.topSvg.length} байт`);
    if (name === 'ekf2_multilayer_6copper.zip') check('legacy набор: 6 медных слоёв', m.layersCount === 6, `получено ${m.layersCount}`);
    // отверстия внутри платы (ловит регрессии формата Excellon: не тот places/zero →
    // координаты в 10 раз меньше/больше и все дырки слипаются у угла)
    if (res.holes.length && res.viewBox) {
      const k = res.units === 'in' ? 25.4 : 1;
      const [vx, vy, vw, vh] = res.viewBox.map((v) => (v / 1000) * k);
      const pad = Math.max(vw, vh) * 0.05;
      const inside = res.holes.filter((h) => h.x >= vx - pad && h.x <= vx + vw + pad && h.y >= vy - pad && h.y <= vy + vh + pad).length;
      check(`отверстия внутри платы (${inside}/${res.holes.length})`, inside >= res.holes.length * 0.9);
    }
    console.log(`  · ${m.length}×${m.width} мм, меди: ${m.layersCount}, сверло: ${m.minDrill}, отверстий: ${m.holeCount}, слоёв: ${res.layersDetected}, игнор: ${res.ignored.length}${res.warnings.length ? `, предупреждений: ${res.warnings.length}` : ''}`);
  } catch (e) {
    failures++;
    console.error(`  ✗ упал: ${e && e.message}`);
  }
}

console.log(failures ? `\nПРОВАЛ: ${failures} ошибок` : '\nOK: все проверки пройдены');
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
process.exit(failures ? 1 : 0);
