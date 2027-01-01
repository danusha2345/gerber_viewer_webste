// Чистое ядро анализа архива (без Worker-обвязки): классификация файлов и
// рендер+сверловка+метрики через Blood WASM (`gerber_blood.wasm`).
import { detectFile } from './detect';
import { bloodAnalyzeMapped, type BloodMappedLayer } from './bloodWasm';
import { computeMetrics } from './metrics';
import type { AnalyzeResult, Detection, FileClass, LayerEntry, LayerSide, LayerType } from './types';

export interface UnzipLayer {
  name: string;
  detection: Detection;
  cls: FileClass;
}
export interface MappingEntry {
  name: string;
  type: LayerType;
  side: LayerSide;
  enabled: boolean;
  order: number;
}

export interface ClassifiedArchive {
  layers: UnzipLayer[];
  ignored: string[];
  texts: Record<string, string>;
  dets: Record<string, Detection>;
}

export function classifyFiles(entries: { path: string; text: string }[]): ClassifiedArchive {
  const texts: Record<string, string> = {};
  const dets: Record<string, Detection> = {};
  const layers: UnzipLayer[] = [];
  const ignored: string[] = [];
  for (const { path, text } of entries) {
    const base = path.split('/').pop() || path;
    const det = detectFile(base, text);
    if (det.class === 'other') {
      ignored.push(base);
      continue;
    }
    const name = texts[base] == null ? base : path;
    texts[name] = text;
    dets[name] = det;
    layers.push({ name, detection: det, cls: det.class });
  }
  fixAllegroSides(layers);
  fixNumberedSides(layers);
  return { layers, ignored, texts, dets };
}

function fixNumberedSides(layers: UnzipLayer[]): void {
  const series = layers.map((l) => ({ l, m: l.name.match(/(?:^|\/)l(\d+)\.grb$/i) }))
    .filter((x): x is { l: UnzipLayer; m: RegExpMatchArray } => !!x.m && x.l.detection.type === 'copper');
  if (series.length < 2 || series.some((x) => x.l.detection.source !== 'filename')) return;
  const ns = series.map((x) => Number(x.m[1]));
  const max = Math.max(...ns);
  if (Math.min(...ns) !== 0 || new Set(ns).size !== max + 1) return;
  for (const { l, m } of series) {
    const n = Number(m[1]);
    l.detection.side = n === 0 ? 'bottom' : n === 1 ? 'top' : 'inner';
  }
}

function fixAllegroSides(layers: UnzipLayer[]): void {
  const series = layers
    .map((l) => ({ l, m: l.name.toLowerCase().match(/lyr(\d+)\.art$/) }))
    .filter((x): x is { l: UnzipLayer; m: RegExpMatchArray } => !!x.m && x.l.detection.type === 'copper');
  if (series.length < 2) return;
  const ns = series.map((x) => parseInt(x.m[1], 10));
  const min = Math.min(...ns), max = Math.max(...ns);
  if (min === max) return;
  for (const x of series) {
    const n = parseInt(x.m[1], 10);
    if (x.l.detection.source !== 'filename') continue;
    if (n === min) x.l.detection.side = 'top';
    else if (n === max) x.l.detection.side = 'bottom';
  }
}

/** Рендер + сверловка + метрики в одном вызове Blood WASM. */
export async function analyzeBoard(
  texts: Record<string, string>,
  dets: Record<string, Detection>,
  mapping: MappingEntry[],
  onProgress?: (msg: string) => void
): Promise<AnalyzeResult> {
  onProgress?.('Анализ и рендер платы (Blood WASM)…');

  const wasmLayers: BloodMappedLayer[] = [];
  for (const m of mapping) {
    const text = texts[m.name];
    if (text == null) continue;
    wasmLayers.push({
      name: m.name,
      text,
      layer_type: m.type,
      side: m.side ?? 'none',
      enabled: m.enabled,
      cls: dets[m.name]?.class ?? 'gerber',
    });
  }

  const out = await bloodAnalyzeMapped(wasmLayers);
  const viewBox: [number, number, number, number] | null = out.has_view_box
    ? [out.vb_x, out.vb_y, out.vb_w, out.vb_h]
    : null;

  const layerEntries: LayerEntry[] = mapping.map((m) => ({
    name: m.name,
    detection: dets[m.name],
    cls: dets[m.name]?.class ?? 'gerber',
    type: m.type,
    side: m.side,
    enabled: m.enabled,
    order: m.order,
  }));

  const { metrics, warnings } = computeMetrics(
    layerEntries,
    { topSvg: out.top_svg, bottomSvg: out.bottom_svg, viewBox, units: out.units },
    { minDrillMm: out.metrics.min_drill_mm, holes: out.metrics.hole_count, positions: out.holes }
  );

  return {
    topSvg: out.top_svg,
    bottomSvg: out.bottom_svg,
    metrics,
    warnings,
    holes: out.holes,
    viewBox,
    units: out.units,
  };
}
