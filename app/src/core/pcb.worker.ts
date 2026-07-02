// Воркер: вся тяжёлая работа (распаковка zip, парсинг, рендер pcb-stackup, метрики)
// вне главного потока — UI не блокируется даже на 100 МБ / 50 файлах.
// Сама логика анализа — в analysis.ts (общая с Node-тестами).
import './boot-polyfills';
import JSZip from 'jszip';
import { analyzeBoard, classifyFiles } from './analysis';
import { plotLayer, type Plot3DData } from './plot3d';
import { computeBoardGeom, type BoardGeom, type GeomPart } from './boardGeom';
import { initClip } from './clip';
import type { MappingEntry, UnzipLayer } from './analysis';
import type { AnalyzeResult, Detection, LayerSide, LayerType } from './types';

export type { MappingEntry, UnzipLayer } from './analysis';

// --- протокол ---
export interface UnzipResult {
  layers: UnzipLayer[];
  ignored: string[]; // файлы, не являющиеся gerber/drill (README/BOM и пр.)
}
export interface Build3DParams {
  mapping: MappingEntry[];
  holes: { x: number; y: number; d: number }[];
  viewBox: [number, number, number, number] | null;
  units: 'mm' | 'in';
}
type Req =
  | { id: number; cmd: 'unzip'; buffer: ArrayBuffer }
  | { id: number; cmd: 'analyze'; mapping: MappingEntry[] }
  | ({ id: number; cmd: 'build3d' } & Build3DParams);
type Res =
  | { id: number; ok: true; result: UnzipResult | AnalyzeResult | BoardGeom }
  | { id: number; ok: false; error: string }
  | { id: number; progress: string };

// --- состояние воркера: распакованные тексты файлов ---
let FILES: Record<string, string> = {};
let DET: Record<string, Detection> = {};

const post = (m: Res, transfer?: Transferable[]) =>
  (self as unknown as Worker).postMessage(m, transfer ?? []);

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

// Плоттинг слоёв + вычисление 3D-геометрии ЦЕЛИКОМ в воркере: булевы операции и
// триангуляция на тяжёлых платах занимают десятки секунд — на главном потоке это
// морозило вкладку. Наружу уходят transferable Float32Array (см. boardGeom.ts).
async function doBuild3d(p: Build3DParams, id: number): Promise<{ result: BoardGeom; transfer: Transferable[] }> {
  const { mapping, holes, viewBox, units } = p;
  post({ id, progress: 'Плоттинг слоёв…' });
  const clipReady = initClip(); // wasm Clipper2 грузится параллельно с плоттингом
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
  const data: Plot3DData = { copperTop, copperBottom, maskTop, maskBottom, silkTop, silkBottom, pasteTop, pasteBottom, outline, units };

  await clipReady;
  const boardK = units === 'in' ? 25.4 : 1;
  const vb = viewBox ?? [0, 0, 100000, 80000];
  const mmW = (vb[2] / 1000) * boardK || 100;
  const mmH = (vb[3] / 1000) * boardK || 80;
  const thickness = Math.max(0.8, Math.min(mmW, mmH) * 0.016);
  const onProgress = (msg: string) => post({ id, progress: msg });

  // верх и низ считаются ПАРАЛЛЕЛЬНО в двух под-воркерах (~2× на тяжёлых платах);
  // текстолит/стволы — здесь. Если вложенные воркеры недоступны/упали — локальный счёт.
  let geom: BoardGeom;
  try {
    const spawnSide = (only: 'top' | 'bottom') => new Promise<GeomPart[]>((resolve, reject) => {
      const w = new Worker(new URL('./geomSide.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<{ progress?: string; ok?: boolean; parts?: GeomPart[]; error?: string }>) => {
        const m = ev.data;
        if (m.progress != null) { onProgress(m.progress); return; }
        w.terminate();
        if (m.ok) resolve(m.parts ?? []);
        else reject(new Error(m.error ?? 'geomSide error'));
      };
      w.onerror = (ev: ErrorEvent) => { w.terminate(); reject(new Error(ev.message || 'geomSide worker error')); };
      const sided: Plot3DData = only === 'top'
        ? { ...data, copperBottom: null, maskBottom: null, silkBottom: null, pasteBottom: null }
        : { ...data, copperTop: null, maskTop: null, silkTop: null, pasteTop: null };
      w.postMessage({ data: sided, holes, viewBox, units, thickness, only });
    });
    const [top, bottom] = await Promise.all([spawnSide('top'), spawnSide('bottom')]);
    const base = computeBoardGeom({
      data: { ...data, copperTop: null, copperBottom: null, maskTop: null, maskBottom: null, silkTop: null, silkBottom: null, pasteTop: null, pasteBottom: null },
      holes, viewBox, units, thickness, onProgress,
    });
    geom = { ...base, parts: [...base.parts, ...top, ...bottom] };
  } catch {
    geom = computeBoardGeom({ data, holes, viewBox, units, thickness, onProgress });
  }
  return { result: geom, transfer: geom.parts.map((pt) => pt.positions.buffer as Transferable) };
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
    } else if (msg.cmd === 'build3d') {
      const { result, transfer } = await doBuild3d(msg, msg.id);
      post({ id: msg.id, ok: true, result }, transfer);
    }
  } catch (err) {
    post({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
