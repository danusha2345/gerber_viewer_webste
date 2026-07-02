// Под-воркер: 3D-геометрия ОДНОЙ стороны платы (медь/золото/маска/шелк/паста).
// doBuild3d (pcb.worker.ts) запускает два таких параллельно — верх и низ считаются
// одновременно, стены/текстолит родитель строит сам. Ускорение ~2× на тяжёлых платах.
import { initClip } from './clip';
import { computeBoardGeom, type ComputeOpts } from './boardGeom';

export type GeomSideParams = Omit<ComputeOpts, 'onProgress'>;

self.onmessage = async (e: MessageEvent<GeomSideParams>) => {
  const w = self as unknown as Worker;
  try {
    await initClip();
    const geom = computeBoardGeom({
      ...e.data,
      onProgress: (msg) => w.postMessage({ progress: msg }),
    });
    w.postMessage({ ok: true, parts: geom.parts }, geom.parts.map((p) => p.positions.buffer as Transferable));
  } catch (err) {
    w.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
