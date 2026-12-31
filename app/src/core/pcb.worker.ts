// Воркер: вся тяжёлая работа (распаковка zip, парсинг, рендер pcb-stackup, метрики)
// вне главного потока — UI не блокируется даже на 100 МБ / 50 файлах.
// Сама логика анализа — в analysis.ts (общая с Node-тестами).
import './boot-polyfills';
import JSZip from 'jszip';
import { analyzeBoard, classifyFiles } from './analysis';
import { plotLayer, type Plot3DData, type PlotObj } from './plot3d';
import { computeBoardGeom, type BoardGeom, type GeomPart } from './boardGeom';
import { initClip, type Contours } from './clip';
import { cacheGet, cachePut, geomCacheKey } from './geomCache';
import { indexGeometry } from './indexGeometry';
import { drillForMapping, routesForMapping } from './drillSelection';
import type { GeomTaskParams } from './geomTask.worker';
import type { MappingEntry, UnzipLayer } from './analysis';
import type { AnalyzeResult, ArchiveExtras, Detection, ExtraCplInfo, ExtraModelInfo, LayerSide, LayerType } from './types';

export type { MappingEntry, UnzipLayer } from './analysis';

// --- протокол ---
export interface UnzipResult {
  layers: UnzipLayer[];
  ignored: string[]; // файлы, не являющиеся gerber/drill (README/BOM и пр.)
  extras: ArchiveExtras; // опциональные 3D-модели и Pick-and-Place (CPL) файлы из архива
}
export interface Build3DParams {
  mapping: MappingEntry[];
  viewBox: [number, number, number, number] | null;
  units: 'mm' | 'in';
}
type Req =
  | { id: number; cmd: 'unzip'; buffer: ArrayBuffer }
  | { id: number; cmd: 'analyze'; mapping: MappingEntry[] }
  | ({ id: number; cmd: 'build3d' } & Build3DParams)
  | { id: number; cmd: 'getExtraBytes'; path: string }
  | { id: number; cmd: 'getExtraText'; path: string };
type Res =
  | { id: number; ok: true; result: UnzipResult | AnalyzeResult | BoardGeom | ArrayBuffer | string }
  | { id: number; ok: false; error: string }
  | { id: number; progress: string };

// --- состояние воркера: распакованные тексты файлов ---
let FILES: Record<string, string> = {};
let DET: Record<string, Detection> = {};
const EXTRA_ENTRIES = new Map<string, JSZip.JSZipObject>();

const post = (m: Res, transfer?: Transferable[]) =>
  (self as unknown as Worker).postMessage(m, transfer ?? []);

const BINARY_EXT_RE = /\.(png|jpe?g|gif|bmp|webp|ico|pdf|zip|7z|tar|gz|step|stp|stl|obj|glb|gltf|wrl|mtl|bin|xlsx?|docx?|exe|dll|so)$/i;
const MODEL_EXT_RE = /\.(glb|gltf|wrl|stl|obj|step|stp)$/i;
const MODEL_AUX_EXT_RE = /\.(mtl|bin|png|jpe?g|webp)$/i;
const CPL_NAME_RE = /(?:pos|cpl|pick|pnp|centroid|placement)/i;
const CPL_EXT_RE = /\.(pos|csv|txt|mnt|mnb|pnp|pik)$/i;
const EAGLE_MOUNT_EXT_RE = /\.(mnt|mnb)$/i;
const MAX_ENTRY_BYTES = 50 * 1024 * 1024; // защита от OOM при распаковке гигантских бинарных вложений
const MAX_EXTRA_BYTES = 25 * 1024 * 1024;
const MAX_EXTRA_TEXT_BYTES = 10 * 1024 * 1024;

function looksLikeCplHeader(head: string): boolean {
  const hasRef = /\b(?:ref|refdes|designator)\b/i.test(head) || /位号/.test(head);
  const hasX = /\b(?:posx|pos[_\s-]?x|mid[_\s-]?x|center[_\s-]?x)\b/i.test(head) || /中心\s*x/i.test(head);
  const hasY = /\b(?:posy|pos[_\s-]?y|mid[_\s-]?y|center[_\s-]?y)\b/i.test(head) || /中心\s*y/i.test(head);
  return hasRef && hasX && hasY;
}

async function doUnzip(buffer: ArrayBuffer, id: number): Promise<UnzipResult> {
  FILES = {};
  DET = {};
  EXTRA_ENTRIES.clear();
  const zip = await JSZip.loadAsync(buffer);
  const raw: { path: string; entry: JSZip.JSZipObject; size: number }[] = [];
  const binaryIgnored: string[] = [];
  const extraModels: ExtraModelInfo[] = [];
  const extraCpl: ExtraCplInfo[] = [];
  zip.forEach((path, entry) => {
    if (entry.dir) return;
    const base = path.split('/').pop() || path;
    const rawSize = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
    const size = typeof rawSize === 'number' && Number.isFinite(rawSize) ? rawSize : 0;
    const extMatch = base.match(/\.([^.]+)$/);
    const ext = extMatch ? extMatch[1].toLowerCase() : '';
    if (MODEL_EXT_RE.test(base)) {
      EXTRA_ENTRIES.set(path, entry);
      extraModels.push({ path, name: base, ext, size });
      binaryIgnored.push(base);
      return;
    }
    if (MODEL_AUX_EXT_RE.test(base)) {
      EXTRA_ENTRIES.set(path, entry);
      binaryIgnored.push(base);
      return;
    }
    if (BINARY_EXT_RE.test(base)) {
      binaryIgnored.push(base);
      return;
    }
    if (size > MAX_ENTRY_BYTES) {
      console.warn(`pcb.worker: skipped oversized entry ${path} (${size} bytes)`);
      binaryIgnored.push(base);
      return;
    }
    raw.push({ path, entry, size });
  });
  post({ id, progress: `Распаковка ${raw.length} файлов…` });

  const entries: { path: string; text: string }[] = [];
  for (const { path, entry, size } of raw) {
    const text = await entry.async('string');
    entries.push({ path, text });
    const base = path.split('/').pop() || path;
    if (CPL_EXT_RE.test(base) && (EAGLE_MOUNT_EXT_RE.test(base) || CPL_NAME_RE.test(base) || looksLikeCplHeader(text.slice(0, 1024)))) {
      EXTRA_ENTRIES.set(path, entry);
      extraCpl.push({ path, name: base, size: size || text.length });
    }
  }
  const res = classifyFiles(entries);
  FILES = res.texts;
  DET = res.dets;
  return {
    layers: res.layers,
    ignored: [...res.ignored, ...binaryIgnored],
    extras: { models: extraModels, cpl: extraCpl },
  };
}

async function doGetExtraBytes(path: string): Promise<ArrayBuffer> {
  const entry = EXTRA_ENTRIES.get(path);
  if (!entry) throw new Error(`Файл не найден в архиве: ${path}`);
  const rawSize = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
  if (typeof rawSize === 'number' && rawSize > MAX_EXTRA_BYTES) {
    throw new Error(`Файл слишком большой (${(rawSize / 1048576).toFixed(1)} МБ, лимит 25 МБ)`);
  }
  const buf = await entry.async('arraybuffer');
  if (buf.byteLength > MAX_EXTRA_BYTES) {
    throw new Error(`Файл слишком большой (${(buf.byteLength / 1048576).toFixed(1)} МБ, лимит 25 МБ)`);
  }
  return buf;
}

async function doGetExtraText(path: string): Promise<string> {
  const entry = EXTRA_ENTRIES.get(path);
  if (!entry) throw new Error(`Файл не найден в архиве: ${path}`);
  const rawSize = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
  if (typeof rawSize === 'number' && rawSize > MAX_EXTRA_TEXT_BYTES) {
    throw new Error(`Файл слишком большой (${(rawSize / 1048576).toFixed(1)} МБ, лимит 10 МБ)`);
  }
  const text = await entry.async('string');
  if (text.length > MAX_EXTRA_TEXT_BYTES) {
    throw new Error(`Файл слишком большой (${(text.length / 1048576).toFixed(1)} МБ, лимит 10 МБ)`);
  }
  return text;
}

async function doAnalyze(mapping: MappingEntry[], id: number): Promise<AnalyzeResult> {
  return analyzeBoard(FILES, DET, mapping, (msg) => post({ id, progress: msg }));
}

type SideTexts = { copper?: string; mask?: string; silk?: string; paste?: string };
type BoardTexts = { top: SideTexts; bottom: SideTexts; outline?: string };
type GeomCommon = {
  holes: { x: number; y: number; d: number }[];
  routes: PlotObj[][];
  viewBox: [number, number, number, number] | null;
  units: 'mm' | 'in';
  thickness: number;
  outline: PlotObj[] | null;
};

const emptyTrees = (units: 'mm' | 'in'): Plot3DData => ({
  copperTop: null, copperBottom: null, maskTop: null, maskBottom: null,
  silkTop: null, silkBottom: null, pasteTop: null, pasteBottom: null,
  outline: null, units,
});

// 4 параллельные задачи (2 стороны × медь/маска+шелк+паста) в под-воркерах; каждая сама
// плоттит свои слои. Медная задача шлёт cuSolid масочной той же стороны (для золота).
// Текстолит/стволы считаются здесь. Ускорение до ~3-4× на тяжёлых платах.
async function buildParallel(texts: BoardTexts, common: GeomCommon, clipReady: Promise<void>, onProgress: (m: string) => void): Promise<BoardGeom> {
  const workers: Worker[] = [];
  try {
    const maskW: Partial<Record<'top' | 'bottom', Worker>> = {};
    const tasks: Promise<GeomPart[]>[] = [];
    const spawn = (part: 'copper' | 'mask', side: 'top' | 'bottom') => new Promise<GeomPart[]>((resolve, reject) => {
      const w = new Worker(new URL('./geomTask.worker.ts', import.meta.url), { type: 'module' });
      workers.push(w);
      if (part === 'mask') maskW[side] = w;
      w.onmessage = (ev: MessageEvent<{ progress?: string; cuSolid?: Contours; ok?: boolean; parts?: GeomPart[]; error?: string }>) => {
        const m = ev.data;
        if (m.progress != null) { onProgress(m.progress); return; }
        if (m.cuSolid) { maskW[side]?.postMessage({ cuSolid: m.cuSolid }); return; }
        if (m.ok) resolve(m.parts ?? []);
        else reject(new Error(m.error ?? 'geomTask error'));
      };
      w.onerror = (ev: ErrorEvent) => reject(new Error(ev.message || 'geomTask worker error'));
      w.postMessage({ part, side, texts: texts[side], ...common } satisfies GeomTaskParams);
    });
    for (const side of ['top', 'bottom'] as const) {
      const t = texts[side];
      // масочную задачу создаём ПЕРВОЙ: к приходу cuSolid от меди она уже в maskW
      if (t.mask != null || t.silk != null || t.paste != null) tasks.push(spawn('mask', side));
      if (t.copper != null) tasks.push(spawn('copper', side));
      else maskW[side]?.postMessage({ cuSolid: [] }); // меди нет — золото пустое
    }
    // считаем текстолит/стволы ПАРАЛЛЕЛЬНО с 4 под-воркерами меди и маски
    const basePromise = clipReady.then(() =>
      computeBoardGeom({ data: { ...emptyTrees(common.units), outline: common.outline }, scope: 'base', ...common, onProgress })
    );
    const [partsArr, base] = await Promise.all([Promise.all(tasks), basePromise]);
    return { ...base, parts: [...base.parts, ...partsArr.flat()] };
  } finally {
    workers.forEach((w) => w.terminate()); // и по успеху, и по сбою (иначе mask-задача ждёт cuSolid вечно)
  }
}

// фолбэк (вложенные воркеры недоступны / задача упала): плоттинг и геометрия целиком здесь
async function buildLocal(texts: BoardTexts, common: GeomCommon, clipReady: Promise<void>, onProgress: (m: string) => void): Promise<BoardGeom> {
  onProgress('Плоттинг слоёв…');
  const plot = (text?: string) => (text != null ? plotLayer(text, 'gerber') : Promise.resolve(null));
  const [copperTop, copperBottom, maskTop, maskBottom, silkTop, silkBottom, pasteTop, pasteBottom] = await Promise.all([
    plot(texts.top.copper), plot(texts.bottom.copper), plot(texts.top.mask), plot(texts.bottom.mask),
    plot(texts.top.silk), plot(texts.bottom.silk), plot(texts.top.paste), plot(texts.bottom.paste),
  ]);
  await clipReady;
  const data: Plot3DData = { ...emptyTrees(common.units), copperTop, copperBottom, maskTop, maskBottom, silkTop, silkBottom, pasteTop, pasteBottom, outline: common.outline };
  return computeBoardGeom({ data, ...common, onProgress });
}

// Вычисление 3D-геометрии: кэш IndexedDB → параллельные задачи → локальный фолбэк.
// Всё вне главного потока; наружу уходят transferable Float32Array (см. boardGeom.ts).
async function doBuild3d(p: Build3DParams, id: number): Promise<{ result: BoardGeom; transfer: Transferable[] }> {
  const { mapping, viewBox, units } = p;
  const onProgress = (msg: string) => post({ id, progress: msg });
  onProgress('3D: сверловка выбранных файлов…');
  const [drill, routes] = await Promise.all([drillForMapping(FILES, mapping), routesForMapping(FILES, mapping)]);
  const holes = drill.positions;
  // тексты ВСЕХ слоёв по типу/стороне (без учёта видимости) — toggle потом только скрывает меши;
  // при дубликатах предпочитаем включённый слой
  const find = (type: LayerType, side: LayerSide) =>
    mapping.find((m) => m.enabled && m.type === type && m.side === side && FILES[m.name] != null)?.name
    ?? mapping.find((m) => m.type === type && m.side === side && FILES[m.name] != null)?.name;
  const text = (name: string | undefined): string | undefined => (name != null ? FILES[name] : undefined);
  const sideTexts = (side: LayerSide): SideTexts => ({
    copper: text(find('copper', side)),
    mask: text(find('soldermask', side)),
    silk: text(find('silkscreen', side)),
    paste: text(find('solderpaste', side)),
  });
  const texts: BoardTexts = {
    top: sideTexts('top'), bottom: sideTexts('bottom'),
    outline: text(
      mapping.find((m) => m.enabled && m.type === 'outline' && FILES[m.name] != null)?.name
      ?? mapping.find((m) => m.type === 'outline' && FILES[m.name] != null)?.name
    ),
  };

  const boardK = units === 'in' ? 25.4 : 1;
  const vb = viewBox ?? [0, 0, 100000, 80000];
  const mmW = (vb[2] / 1000) * boardK || 100;
  const mmH = (vb[3] / 1000) * boardK || 80;
  const thickness = Math.max(0.8, Math.min(mmW, mmH) * 0.016);

  // кэш готовой геометрии: та же плата (тексты слоёв + отверстия + габариты) — мгновенно
  const cacheKey = await geomCacheKey([texts, holes, routes, viewBox, units, thickness]);
  if (cacheKey) {
    const cached = await cacheGet(cacheKey);
    if (cached) return { result: cached, transfer: geomTransfers(cached) };
  }

  const clipReady = initClip(); // wasm Clipper2 грузится параллельно с плоттингом
  // Тот же outline-плоттинг, что у pcb-stackup в SVG: сегменты соединяются по концам,
  // микрозазоры до 0,00011 мм закрываются. Дерево небольшое — парсим один раз для всех задач.
  const outline = texts.outline != null ? await plotLayer(texts.outline, 'gerber', true).catch(() => null) : null;
  const common: GeomCommon = { holes, routes, viewBox, units, thickness, outline };
  const geom = await buildParallel(texts, common, clipReady, onProgress)
    .catch((e) => {
      console.warn('pcb.worker: buildParallel failed, falling back to buildLocal', e);
      return buildLocal(texts, common, clipReady, onProgress);
    });
  // Хэш и нормали строятся вне UI; кэш и transfer содержат уже компактные буферы.
  for (const part of geom.parts) {
    const indexed = indexGeometry(part.positions);
    if (indexed) Object.assign(part, indexed);
  }
  if (cacheKey) await cachePut(cacheKey, geom); // клон происходит при put() — ДО передачи буферов
  return { result: geom, transfer: geomTransfers(geom) };
}

function geomTransfers(geom: BoardGeom): Transferable[] {
  const buffers = new Set<Transferable>();
  for (const part of geom.parts) {
    buffers.add(part.positions.buffer as Transferable);
    if (part.normals) buffers.add(part.normals.buffer as Transferable);
    if (part.indices) buffers.add(part.indices.buffer as Transferable);
  }
  return [...buffers];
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
    } else if (msg.cmd === 'getExtraBytes') {
      const result = await doGetExtraBytes(msg.path);
      post({ id: msg.id, ok: true, result }, [result]);
    } else if (msg.cmd === 'getExtraText') {
      const result = await doGetExtraText(msg.path);
      post({ id: msg.id, ok: true, result });
    }
  } catch (err) {
    post({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
