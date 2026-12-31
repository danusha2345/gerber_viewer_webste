// Чистое ядро анализа архива (без Worker-обвязки): классификация файлов и
// рендер+метрики. Используется воркером (pcb.worker.ts) и Node-тестами (test/metrics.test.js),
// чтобы тест гонял ровно тот же код, что работает в браузере.
import { detectFile } from './detect';
import { aggregateDrill } from './parse';
import { buildStackup, type RenderLayer } from './render';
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
  ignored: string[]; // файлы, не являющиеся gerber/drill (README/BOM и пр.)
  texts: Record<string, string>;
  dets: Record<string, Detection>;
}

/** Классифицировать распакованные файлы архива. Ключ — базовое имя; при коллизии
 *  (одинаковые имена в разных папках) — полный путь, иначе слои молча затирают друг друга. */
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

// Legacy EKF-style l0.grb…lN.grb: l0 solder/bottom, l1 component/top, остальные inner.
// Это low-confidence filename convention; X2 всегда авторитетнее имён.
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

// Allegro lyrN.art: номер слоя известен, сторона — нет (per-file). По всей серии
// минимальный N — top, максимальный — bottom, остальные inner.
function fixAllegroSides(layers: UnzipLayer[]): void {
  const series = layers
    .map((l) => ({ l, m: l.name.toLowerCase().match(/lyr(\d+)\.art$/) }))
    .filter((x): x is { l: UnzipLayer; m: RegExpMatchArray } => !!x.m && x.l.detection.type === 'copper');
  if (series.length < 2) return;
  const ns = series.map((x) => parseInt(x.m[1], 10));
  const min = Math.min(...ns), max = Math.max(...ns);
  for (const x of series) {
    const n = parseInt(x.m[1], 10);
    if (x.l.detection.source !== 'filename') continue;
    if (n === min) x.l.detection.side = 'top';
    else if (n === max) x.l.detection.side = 'bottom';
  }
}

/** Рендер pcb-stackup + сверловка + метрики по эффективному маппингу. */
export async function analyzeBoard(
  texts: Record<string, string>,
  dets: Record<string, Detection>,
  mapping: MappingEntry[],
  onProgress?: (msg: string) => void
): Promise<AnalyzeResult> {
  onProgress?.('Рендер платы…');

  // Контур ВСЕГДА в рендере (даже выключенный): он задаёт форму/габариты платы. Иначе при его
  // переключении меняется bbox pcb-stackup (а с ним Y-флип-transform) → плата «скачет» в размере.
  // Внутренние медные слои pcb-stackup не отображает в topSvg/bottomSvg: при наличии контура или
  // внешних слоёв пропускаем их в рендере, чтобы не парсить 6–14+ тяжёлых внутренних файлов впустую
  // (в computeMetrics ниже по-прежнему передаётся полный mapping).
  const hasOuterOrOutline = mapping.some((m) =>
    texts[m.name] != null && (m.type === 'outline' || (m.enabled && m.type !== 'unknown' && (m.side === 'top' || m.side === 'bottom')))
  );
  const forRender = mapping.filter((m) =>
    texts[m.name] != null &&
    (m.enabled || m.type === 'outline') &&
    !(hasOuterOrOutline && m.type === 'copper' && m.side === 'inner')
  );
  const renderLayers: RenderLayer[] = forRender.map((m) => ({
    name: m.name,
    text: texts[m.name],
    type: m.type,
    side: m.side,
  }));
  const stackup = await buildStackup(renderLayers);

  onProgress?.('Парсинг сверловки…');
  // только включённые: выключение лишнего drill-файла (дубликат/репорт) должно убирать его из метрик
  const drillTexts = mapping
    .filter((m) => m.enabled && m.type === 'drill' && texts[m.name] != null)
    .map((m) => texts[m.name]);
  const drill = await aggregateDrill(drillTexts);

  // эффективные слои для метрик
  const layerEntries: LayerEntry[] = mapping.map((m) => ({
    name: m.name,
    detection: dets[m.name],
    cls: dets[m.name]?.class ?? 'gerber',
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
