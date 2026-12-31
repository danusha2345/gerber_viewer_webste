// Отдельный ленивый воркер для разбора и тесселяции CAD-файлов STEP/STP через occt-import-js.
// Модуль и WASM (~7.6 МБ сырой / ~2 МБ gzip) загружаются ТОЛЬКО при реальном открытии .step/.stp.

interface OcctMesh {
  attributes?: {
    position?: { array: number[] | Float32Array };
    normal?: { array: number[] | Float32Array };
  };
  index?: { array: number[] | Uint32Array | Uint16Array };
  color?: [number, number, number];
}
interface OcctResult {
  success: boolean;
  meshes?: OcctMesh[];
}
interface OcctModule {
  ReadStepFile(buf: Uint8Array, params?: Record<string, unknown>): OcctResult;
}

export interface StepMeshData {
  positions: Float32Array;
  normals?: Float32Array;
  indices?: Uint32Array;
  color?: [number, number, number];
}

let occtPromise: Promise<OcctModule> | null = null;

async function getOcct(): Promise<OcctModule> {
  if (!occtPromise) {
    occtPromise = (async () => {
      const wasmUrl = (await import('occt-import-js/dist/occt-import-js.wasm?url')).default;
      // @ts-expect-error occt-import-js ships without TypeScript declarations
      const mod = await import('occt-import-js');
      const factory = (mod.default ?? mod) as (opts?: Record<string, unknown>) => Promise<OcctModule>;
      return factory({ locateFile: () => wasmUrl });
    })().catch((err) => {
      occtPromise = null;
      throw err;
    });
  }
  return occtPromise;
}

const w = self as unknown as Worker;

self.onmessage = async (e: MessageEvent<{ id: number; buffer: ArrayBuffer }>) => {
  const { id, buffer } = e.data;
  try {
    w.postMessage({ id, progress: 'loading-wasm' });
    const occt = await getOcct();
    w.postMessage({ id, progress: 'tessellating' });
    const res = occt.ReadStepFile(new Uint8Array(buffer), {
      linearUnit: 'millimeter',
      linearDeflectionType: 'bounding_box_ratio',
      linearDeflection: 0.002,
      angularDeflection: 0.5,
    });
    if (!res?.success || !Array.isArray(res.meshes)) {
      throw new Error('Failed to parse STEP file');
    }
    const meshes: StepMeshData[] = [];
    const transfers = new Set<Transferable>();
    for (const m of res.meshes) {
      const posArr = m.attributes?.position?.array;
      if (!posArr || posArr.length < 9) continue;
      const positions = posArr instanceof Float32Array ? new Float32Array(posArr) : Float32Array.from(posArr);
      transfers.add(positions.buffer as Transferable);
      const item: StepMeshData = { positions };
      const normArr = m.attributes?.normal?.array;
      if (normArr && normArr.length === positions.length) {
        const normals = normArr instanceof Float32Array ? new Float32Array(normArr) : Float32Array.from(normArr);
        transfers.add(normals.buffer as Transferable);
        item.normals = normals;
      }
      const idxArr = m.index?.array;
      if (idxArr && idxArr.length >= 3) {
        const indices = idxArr instanceof Uint32Array ? new Uint32Array(idxArr) : Uint32Array.from(idxArr);
        transfers.add(indices.buffer as Transferable);
        item.indices = indices;
      }
      if (Array.isArray(m.color) && m.color.length >= 3) {
        item.color = [m.color[0], m.color[1], m.color[2]];
      }
      meshes.push(item);
    }
    w.postMessage({ id, ok: true, meshes }, [...transfers]);
  } catch (err) {
    w.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
