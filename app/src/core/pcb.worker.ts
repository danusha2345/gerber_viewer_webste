// Воркер: вся тяжёлая работа (распаковка zip, парсинг, рендер pcb-stackup, метрики)
// вне главного потока — UI не блокируется даже на 100 МБ / 50 файлах.
// Сама логика анализа — в analysis.ts (общая с Node-тестами).
import './boot-polyfills';
import JSZip from 'jszip';
import { analyzeBoard, classifyFiles } from './analysis';
import { plotLayer, type Plot3DData } from './plot3d';
import type { MappingEntry, UnzipLayer } from './analysis';
import type { AnalyzeResult, Detection, LayerSide, LayerType } from './types';

export type { MappingEntry, UnzipLayer } from './analysis';

// --- протокол ---
export interface UnzipResult {
  layers: UnzipLayer[];
  ignored: string[]; // файлы, не являющиеся gerber/drill (README/BOM и пр.)
}
type Req =
  | { id: number; cmd: 'unzip'; buffer: ArrayBuffer }
  | { id: number; cmd: 'analyze'; mapping: MappingEntry[] }
  | { id: number; cmd: 'plot3d'; mapping: MappingEntry[] };
type Res =
  | { id: number; ok: true; result: UnzipResult | AnalyzeResult | Plot3DData }
  | { id: number; ok: false; error: string }
  | { id: number; progress: string };

// --- состояние воркера: распакованные тексты файлов ---
let FILES: Record<string, string> = {};
let DET: Record<string, Detection> = {};

const post = (m: Res) => (self as unknown as Worker).postMessage(m);

async function doUnzip(buffer: ArrayBuffer, id: number): Promise<UnzipResult> {
  FILES = {};
  DET = {};
  const zip = await JSZip.loadAsync(buffer);
  const raw: { path: string; entry: JSZip.JSZipObject }[] = [];
  zip.forEach((path, entry) => {
    if (entry.dir) return;
    raw.push({ path, entry });
  });
  post({ id, progress: `Распаковка ${raw.length} файлов…` });

  const entries: { path: string; text: string }[] = [];
  for (const { path, entry } of raw) entries.push({ path, text: await entry.async('string') });
  const res = classifyFiles(entries);
  FILES = res.texts;
  DET = res.dets;
  return { layers: res.layers, ignored: res.ignored };
}

async function doAnalyze(mapping: MappingEntry[], id: number): Promise<AnalyzeResult> {
  return analyzeBoard(FILES, DET, mapping, (msg) => post({ id, progress: msg }));
}

async function doPlot3d(mapping: MappingEntry[], id: number): Promise<Plot3DData> {
  post({ id, progress: 'Построение 3D-геометрии…' });
  // плоттим ВСЕ слои по типу/стороне (без учёта видимости) — toggle потом только скрывает меши
  const find = (type: LayerType, side: LayerSide) =>
    mapping.find((m) => m.type === type && m.side === side && FILES[m.name] != null)?.name;
  const plot = async (name: string | undefined) =>
    name ? plotLayer(FILES[name], 'gerber').catch(() => null) : null;

  const [copperTop, copperBottom, maskTop, maskBottom, silkTop, silkBottom, pasteTop, pasteBottom, outline] = await Promise.all([
    plot(find('copper', 'top')),
    plot(find('copper', 'bottom')),
    plot(find('soldermask', 'top')),
    plot(find('soldermask', 'bottom')),
    plot(find('silkscreen', 'top')),
    plot(find('silkscreen', 'bottom')),
    plot(find('solderpaste', 'top')),
    plot(find('solderpaste', 'bottom')),
    plot(mapping.find((m) => m.type === 'outline' && FILES[m.name] != null)?.name),
  ]);

  // единицы — из любого slice 'size'
  const allTrees = [copperTop, copperBottom, maskTop, maskBottom, outline];
  let units: 'mm' | 'in' = 'mm';
  for (const t of allTrees) {
    const sz = t?.find((o) => o.type === 'size') as { units?: string } | undefined;
    if (sz?.units) { units = sz.units === 'in' ? 'in' : 'mm'; break; }
  }
  return { copperTop, copperBottom, maskTop, maskBottom, silkTop, silkBottom, pasteTop, pasteBottom, outline, units };
}

self.onmessage = async (e: MessageEvent<Req>) => {
  const msg = e.data;
  try {
    if (msg.cmd === 'unzip') {
      const result = await doUnzip(msg.buffer, msg.id);
      post({ id: msg.id, ok: true, result });
    } else if (msg.cmd === 'analyze') {
      const result = await doAnalyze(msg.mapping, msg.id);
      post({ id: msg.id, ok: true, result });
    } else if (msg.cmd === 'plot3d') {
      const result = await doPlot3d(msg.mapping, msg.id);
      post({ id: msg.id, ok: true, result });
    }
  } catch (err) {
    post({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
