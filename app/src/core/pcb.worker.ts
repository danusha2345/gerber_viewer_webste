// Воркер: вся тяжёлая работа (распаковка zip, парсинг, рендер pcb-stackup, метрики)
// вне главного потока — UI не блокируется даже на 100 МБ / 50 файлах.
import './boot-polyfills';
import JSZip from 'jszip';
import { detectFile } from './detect';
import { aggregateDrill } from './parse';
import { buildStackup, type RenderLayer } from './render';
import { computeMetrics } from './metrics';
import { plotLayer, type Plot3DData } from './plot3d';
import type { AnalyzeResult, Detection, FileClass, LayerEntry, LayerSide, LayerType } from './types';

// --- протокол ---
export interface UnzipLayer {
  name: string;
  detection: Detection;
  cls: FileClass;
}
export interface UnzipResult {
  layers: UnzipLayer[];
  ignored: string[]; // файлы, не являющиеся gerber/drill (README/BOM и пр.)
}
export interface MappingEntry {
  name: string;
  type: LayerType;
  side: LayerSide;
  enabled: boolean;
  order: number;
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
  const entries: { name: string; entry: JSZip.JSZipObject }[] = [];
  zip.forEach((path, entry) => {
    if (entry.dir) return;
    entries.push({ name: path.split('/').pop() || path, entry });
  });
  post({ id, progress: `Распаковка ${entries.length} файлов…` });

  const layers: UnzipLayer[] = [];
  const ignored: string[] = [];
  for (const { name, entry } of entries) {
    const text = await entry.async('string');
    const det = detectFile(name, text);
    if (det.class === 'other') {
      ignored.push(name);
      continue;
    }
    FILES[name] = text;
    DET[name] = det;
    layers.push({ name, detection: det, cls: det.class });
  }
  return { layers, ignored };
}

async function doAnalyze(mapping: MappingEntry[], id: number): Promise<AnalyzeResult> {
  post({ id, progress: 'Рендер платы…' });

  // Контур ВСЕГДА в рендере (даже выключенный): он задаёт форму/габариты платы. Иначе при его
  // переключении меняется bbox pcb-stackup (а с ним Y-флип-transform) → плата «скачет» в размере.
  const forRender = mapping.filter((m) => FILES[m.name] != null && (m.enabled || m.type === 'outline'));
  const renderLayers: RenderLayer[] = forRender.map((m) => ({
    name: m.name,
    text: FILES[m.name],
    type: m.type,
    side: m.side,
  }));
  const stackup = await buildStackup(renderLayers);

  post({ id, progress: 'Парсинг сверловки…' });
  const drillTexts = mapping
    .filter((m) => m.type === 'drill' && FILES[m.name] != null)
    .map((m) => FILES[m.name]);
  const drill = await aggregateDrill(drillTexts);

  // эффективные слои для метрик
  const layerEntries: LayerEntry[] = mapping.map((m) => ({
    name: m.name,
    detection: DET[m.name],
    cls: DET[m.name]?.class ?? 'gerber',
    type: m.type,
    side: m.side,
    enabled: m.enabled,
    order: m.order,
  }));
  const { metrics, warnings } = computeMetrics(layerEntries, stackup, drill);

  return {
    topSvg: stackup.topSvg,
    bottomSvg: stackup.bottomSvg,
    metrics,
    warnings,
    holes: drill.positions,
    viewBox: stackup.viewBox,
    units: stackup.units,
  };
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
