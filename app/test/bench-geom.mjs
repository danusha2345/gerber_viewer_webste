// Бенчмарк построения 3D-геометрии (computeBoardGeom) на тяжёлых реальных платах.
// Показывает время по слоям и число вершин — для сравнения бэкендов булевых операций.
// Запуск: node test/bench-geom.mjs [имя-архива...]
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import JSZip from 'jszip';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(here, '../../test-data/real');
const req = createRequire(import.meta.url);

const outfile = path.join(mkdtempSync(path.join(tmpdir(), 'gv-bench-')), 'core.cjs');
await build({
  stdin: {
    contents: `export { classifyFiles, analyzeBoard } from './analysis';
export { plotLayer } from './plot3d';
export { computeBoardGeom } from './boardGeom';
export { initClip } from './clip';`,
    resolveDir: path.join(here, '../src/core'),
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  logLevel: 'silent',
  // '<file>.wasm?url' (Vite-ассет) → в Node просто абсолютный путь к файлу;
  // import.meta.url внутри бандла эмскриптена подменяем на валидный URL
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
const { classifyFiles, analyzeBoard, plotLayer, computeBoardGeom, initClip } = req(outfile);
await initClip();

const boards = process.argv.slice(2).length ? process.argv.slice(2) : [
  'heavy_beagleboard_xm_6layer_allegro.zip',
  'heavy_imx8mp_som_6layer.zip',
  'heavy_imx8mp_evb_4layer.zip',
];

for (const name of boards) {
  const zip = await JSZip.loadAsync(await readFile(path.join(dataDir, name)));
  const entries = [];
  for (const f of Object.values(zip.files)) {
    if (f.dir) continue;
    entries.push({ path: f.name, text: await f.async('string') });
  }
  const { layers, texts, dets } = classifyFiles(entries);
  const mapping = layers.map((l, i) => ({ name: l.name, type: l.detection.type, side: l.detection.side, enabled: true, order: i }));
  const res = await analyzeBoard(texts, dets, mapping);

  // как doBuild3d в pcb.worker.ts: плоттим слои по типу/стороне
  const find = (type, side) => mapping.find((m) => m.type === type && m.side === side && texts[m.name] != null)?.name;
  const plot = (n) => (n ? plotLayer(texts[n], 'gerber').catch(() => null) : null);
  const [copperTop, copperBottom, maskTop, maskBottom, silkTop, silkBottom, pasteTop, pasteBottom, outline] = await Promise.all([
    plot(find('copper', 'top')), plot(find('copper', 'bottom')),
    plot(find('soldermask', 'top')), plot(find('soldermask', 'bottom')),
    plot(find('silkscreen', 'top')), plot(find('silkscreen', 'bottom')),
    plot(find('solderpaste', 'top')), plot(find('solderpaste', 'bottom')),
    plot(mapping.find((m) => m.type === 'outline' && texts[m.name] != null)?.name),
  ]);
  const data = { copperTop, copperBottom, maskTop, maskBottom, silkTop, silkBottom, pasteTop, pasteBottom, outline, units: res.units };

  const boardK = res.units === 'in' ? 25.4 : 1;
  const vb = res.viewBox ?? [0, 0, 100000, 80000];
  const mmW = (vb[2] / 1000) * boardK || 100;
  const mmH = (vb[3] / 1000) * boardK || 80;
  const thickness = Math.max(0.8, Math.min(mmW, mmH) * 0.016);

  let last = performance.now();
  const stages = [];
  const t0 = last;
  const geom = computeBoardGeom({
    data, holes: res.holes, viewBox: res.viewBox, units: res.units, thickness,
    onProgress: (msg) => { const t = performance.now(); stages.push(`${msg} +${((t - last) / 1000).toFixed(1)}с`); last = t; },
  });
  const total = (performance.now() - t0) / 1000;
  const verts = geom.parts.reduce((s, p) => s + p.positions.length / 3, 0);
  console.log(`${name}: ${total.toFixed(1)}с, вершин ${(verts / 1e6).toFixed(2)}М, частей ${geom.parts.length}`);
  console.log(`  ${stages.join(' | ')} | конец +${((performance.now() - last) / 1000).toFixed(1)}с`);
}
