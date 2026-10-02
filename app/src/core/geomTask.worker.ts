// Под-воркер ЗАДАЧИ геометрии: сам плоттит свои слои (парсинг Gerber — тоже секунды,
// теперь он распараллелен) и считает свою часть платы: медь ИЛИ маска+шелк+паста одной
// стороны. Четыре таких воркера работают одновременно (2 стороны × 2 задачи); для золота
// (окна маски ∩ медь) родитель пересылает cuSolid из медной задачи в масочную той же
// стороны — причём регион уходит сразу после union, до тесселяции меди.
import './boot-polyfills';
import { plotLayer, type Plot3DData, type PlotObj } from './plot3d';
import { initClip, type Contours } from './clip';
import { computeBoardGeom, type GeomScope } from './boardGeom';

export interface GeomTaskParams {
  part: 'copper' | 'mask';
  side: 'top' | 'bottom';
  texts: { copper?: string; mask?: string; silk?: string; paste?: string };
  holes: { x: number; y: number; d: number }[];
  routes?: PlotObj[][];
  viewBox: [number, number, number, number] | null;
  units: 'mm' | 'in';
  thickness: number;
  outline: PlotObj[] | null;
}

const w = self as unknown as Worker;
let cuResolve: (c: Contours) => void;
const cuSolidIn = new Promise<Contours>((res) => { cuResolve = res; });

self.onmessage = async (e: MessageEvent<GeomTaskParams | { cuSolid: Contours }>) => {
  const msg = e.data;
  if ('cuSolid' in msg) { cuResolve(msg.cuSolid); return; }
  try {
    const clipReady = initClip(); // wasm грузится параллельно с плоттингом
    const sdRu = msg.side === 'top' ? 'верх' : 'низ';
    const top = msg.side === 'top';
    const plot = (text?: string) => (text != null ? plotLayer(text, 'gerber') : Promise.resolve(null));
    const data: Plot3DData = {
      copperTop: null, copperBottom: null, maskTop: null, maskBottom: null,
      silkTop: null, silkBottom: null, pasteTop: null, pasteBottom: null,
      outline: msg.outline, units: msg.units,
    };
    let scope: GeomScope;
    let cuSolid: Contours | undefined;
    if (msg.part === 'copper') {
      w.postMessage({ progress: `3D: плоттинг меди (${sdRu})…` });
      const tree = await plot(msg.texts.copper);
      if (top) data.copperTop = tree; else data.copperBottom = tree;
      scope = top ? 'copperTop' : 'copperBottom';
    } else {
      w.postMessage({ progress: `3D: плоттинг маски/шелка (${sdRu})…` });
      const [mask, silk, paste] = await Promise.all([plot(msg.texts.mask), plot(msg.texts.silk), plot(msg.texts.paste)]);
      if (top) { data.maskTop = mask; data.silkTop = silk; data.pasteTop = paste; }
      else { data.maskBottom = mask; data.silkBottom = silk; data.pasteBottom = paste; }
      scope = top ? 'maskTop' : 'maskBottom';
      cuSolid = await cuSolidIn; // от медной задачи той же стороны (или [] если меди нет)
    }
    await clipReady;
    const geom = computeBoardGeom({
      data, holes: msg.holes, routes: msg.routes, viewBox: msg.viewBox, units: msg.units, thickness: msg.thickness,
      scope, cuSolid,
      onCuSolid: msg.part === 'copper' ? (c) => w.postMessage({ cuSolid: c }) : undefined,
      onProgress: (m) => w.postMessage({ progress: m }),
    });
    w.postMessage({ ok: true, parts: geom.parts }, geom.parts.map((p) => p.positions.buffer as Transferable));
  } catch (err) {
    w.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
