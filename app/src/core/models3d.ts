// Ленивая загрузка 3D-моделей платы/деталей (GLB/GLTF, WRL, STL, OBJ, STEP/STP)
// и файлов расстановки компонентов CPL (.pos / .csv). Ни один загрузчик не попадает
// в начальный бандл index-*.js — всё подтягивается через dynamic import().
import { buildCplGroup, parseCpl, type CplBoardInfo, type CplComponent } from './cpl';
import type { StepMeshData } from './step.worker';

export interface Model3DInput {
  name: string;
  ext: string;
  bytes?: ArrayBuffer;
  text?: string;
}

export interface LoadedModel3D {
  group: import('three').Group;
  dispose: () => void;
  autoScale: number;
  kind: 'mesh' | 'step' | 'cpl';
  count?: number;
  pickInfo?: (mesh: import('three').Object3D, instanceId: number) => CplComponent | null;
  /** исходные данные CPL — чтобы UI мог мгновенно переключить flipY без повторного чтения файла */
  cplItems?: CplComponent[];
}

function disposeObjectTree(root: import('three').Object3D): void {
  const seen = new Set<{ dispose?: () => void }>();
  root.traverse((obj) => {
    const mesh = obj as import('three').Mesh;
    if (mesh.geometry && !seen.has(mesh.geometry)) {
      seen.add(mesh.geometry);
      mesh.geometry.dispose();
    }
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const mat of mats) {
      if (seen.has(mat)) continue;
      seen.add(mat);
      const anyMat = mat as unknown as Record<string, unknown>;
      for (const v of Object.values(anyMat)) {
        if (v && typeof v === 'object' && 'isTexture' in v && typeof (v as { dispose?: () => void }).dispose === 'function') {
          const tex = v as unknown as { dispose: () => void };
          if (!seen.has(tex)) { seen.add(tex); tex.dispose(); }
        }
      }
      mat.dispose();
    }
  });
}

function runStepWorker(buffer: ArrayBuffer, onProgress?: (msg: string) => void): Promise<StepMeshData[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./step.worker.ts', import.meta.url), { type: 'module' });
    const cleanup = () => worker.terminate();
    worker.onmessage = (ev: MessageEvent<{ ok?: boolean; meshes?: StepMeshData[]; error?: string; progress?: string }>) => {
      const m = ev.data;
      if (m.progress) { onProgress?.(m.progress); return; }
      cleanup();
      if (m.ok && m.meshes) resolve(m.meshes);
      else reject(new Error(m.error ?? 'STEP worker failed'));
    };
    worker.onerror = (ev: ErrorEvent) => {
      cleanup();
      reject(new Error(ev.message || 'STEP worker error'));
    };
    const copy = buffer.slice(0);
    worker.postMessage({ id: 1, buffer: copy }, [copy]);
  });
}

function detectAutoScale(ext: string, maxExtent: number, board: CplBoardInfo): number {
  if (ext === 'wrl') {
    const boardSpan = Math.max(board.mmW, board.mmH, 10);
    return maxExtent > 0 && maxExtent < boardSpan * 1.1 ? 2.54 : 1; // KiCad VRML = 0.1 inch
  }
  if ((ext === 'glb' || ext === 'gltf') && maxExtent > 0 && maxExtent < 1.5) {
    return 1000; // glTF часто экспортируется в метрах
  }
  return 1;
}

function centerAndWrap(
  THREE: typeof import('three'),
  content: import('three').Object3D,
  ext: string,
  board: CplBoardInfo,
): { group: import('three').Group; autoScale: number } {
  const box = new THREE.Box3().setFromObject(content);
  const group = new THREE.Group();
  if (box.isEmpty()) {
    group.add(content);
    return { group, autoScale: 1 };
  }
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  const maxExtent = Math.max(size.x, size.y, size.z);
  const autoScale = Number.isFinite(maxExtent) ? detectAutoScale(ext, maxExtent, board) : 1;
  if (Number.isFinite(center.x) && Number.isFinite(center.y) && Number.isFinite(center.z)) {
    content.position.set(-center.x, -center.y, -center.z);
  }
  group.add(content);
  group.scale.setScalar(autoScale);
  return { group, autoScale };
}

export async function loadModel3D(
  THREE: typeof import('three'),
  file: Model3DInput,
  board: CplBoardInfo,
  onProgress?: (msg: string) => void,
): Promise<LoadedModel3D> {
  const ext = file.ext.toLowerCase().replace(/^\./, '');

  // --- Pick-and-Place / CPL (.pos / .csv / .mnt / .mnb / .pnp / .pik) ---
  if (ext === 'pos' || ext === 'csv' || ext === 'txt' || ext === 'mnt' || ext === 'mnb' || ext === 'pnp' || ext === 'pik') {
    const text = file.text ?? (file.bytes ? new TextDecoder().decode(file.bytes) : '');
    const items = parseCpl(text, { filename: file.name });
    if (!items.length) throw new Error(`В файле «${file.name}» не найдены позиции компонентов`);
    const built = buildCplGroup(THREE, items, board);
    return {
      group: built.group,
      dispose: built.dispose,
      autoScale: 1,
      kind: 'cpl',
      count: built.count,
      pickInfo: built.pickInfo,
      cplItems: items,
    };
  }

  const bytes = file.bytes;
  if (!bytes) throw new Error(`Пустой файл модели: ${file.name}`);

  // --- STEP / STP (occt-import-js в отдельном воркере) ---
  if (ext === 'step' || ext === 'stp') {
    const meshes = await runStepWorker(bytes, onProgress);
    const content = new THREE.Group();
    for (const m of meshes) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
      if (m.normals) geo.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
      else geo.computeVertexNormals();
      if (m.indices) geo.setIndex(new THREE.BufferAttribute(m.indices, 1));
      const color = m.color
        ? new THREE.Color(m.color[0], m.color[1], m.color[2])
        : new THREE.Color(0x9aa4b2);
      const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.25, side: THREE.DoubleSide });
      content.add(new THREE.Mesh(geo, mat));
    }
    if (!content.children.length) {
      throw new Error(`В файле STEP «${file.name}» не найдена 3D-геометрия`);
    }
    const { group, autoScale } = centerAndWrap(THREE, content, ext, board);
    return { group, autoScale, kind: 'step', dispose: () => disposeObjectTree(group) };
  }

  // --- GLB / GLTF ---
  if (ext === 'glb' || ext === 'gltf') {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const loader = new GLTFLoader();
    const gltf = await new Promise<{ scene: import('three').Group }>((resolve, reject) => {
      loader.parse(bytes.slice(0), '', resolve, (err) => reject(err instanceof Error ? err : new Error(String(err))));
    });
    const { group, autoScale } = centerAndWrap(THREE, gltf.scene, ext, board);
    return { group, autoScale, kind: 'mesh', dispose: () => disposeObjectTree(group) };
  }

  // --- VRML (.wrl) ---
  if (ext === 'wrl') {
    const { VRMLLoader } = await import('three/addons/loaders/VRMLLoader.js');
    const loader = new VRMLLoader();
    const text = file.text ?? new TextDecoder().decode(bytes);
    const parsed = loader.parse(text, '');
    const { group, autoScale } = centerAndWrap(THREE, parsed, ext, board);
    return { group, autoScale, kind: 'mesh', dispose: () => disposeObjectTree(group) };
  }

  // --- STL ---
  if (ext === 'stl') {
    const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
    const loader = new STLLoader();
    const geo = loader.parse(bytes.slice(0));
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: 0xaab2bd, roughness: 0.55, metalness: 0.3 });
    const mesh = new THREE.Mesh(geo, mat);
    const { group, autoScale } = centerAndWrap(THREE, mesh, ext, board);
    return { group, autoScale, kind: 'mesh', dispose: () => disposeObjectTree(group) };
  }

  // --- OBJ ---
  if (ext === 'obj') {
    const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
    const loader = new OBJLoader();
    const text = file.text ?? new TextDecoder().decode(bytes);
    const parsed = loader.parse(text);
    const { group, autoScale } = centerAndWrap(THREE, parsed, ext, board);
    return { group, autoScale, kind: 'mesh', dispose: () => disposeObjectTree(group) };
  }

  throw new Error(`Неподдерживаемый формат 3D-файла: .${ext}`);
}
