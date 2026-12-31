// Сборка THREE-мешей платы из готовой геометрии (BoardGeom), посчитанной в воркере
// (см. boardGeom.ts / computeBoardGeom). Здесь только лёгкая часть: BufferGeometry из
// транcфернутых Float32Array, материалы и InstancedMesh стволов.
import type { BoardGeom, MatKey } from './boardGeom';

type THREENS = typeof import('three');

export const MASK_PRESETS = [
  { id: 'green', hex: '#065c29', opacity: 0.85, roughness: 0.42, silk: 0xf2f2f2 },
  { id: 'black', hex: '#111419', opacity: 0.93, roughness: 0.62, silk: 0xf2f2f2 },
  { id: 'blue', hex: '#083b8a', opacity: 0.89, roughness: 0.38, silk: 0xf2f2f2 },
  { id: 'red', hex: '#9e1118', opacity: 0.89, roughness: 0.38, silk: 0xf2f2f2 },
  { id: 'white', hex: '#eef1f5', opacity: 0.94, roughness: 0.45, silk: 0x181c22 },
  { id: 'purple', hex: '#46167a', opacity: 0.89, roughness: 0.38, silk: 0xf2f2f2 },
] as const;

export const DEFAULT_MASK_COLOR = MASK_PRESETS[0].hex;

export interface BuiltBoard {
  group: import('three').Group;
  dispose: () => void;
  /** скрыть/показать слои по ролям (copperTop/maskTop/silkTop/pasteTop/...Bottom) без пересборки */
  setVisible: (enabled: Record<string, boolean>) => void;
  /** полупрозрачный текстолит (X-Ray) для осмотра отверстий и обратной стороны */
  setXray: (on: boolean) => void;
  /** цвет паяльной маски (авто-подбор контраста шелкографии и сохранение X-Ray) */
  setMaskColor: (hex: string) => void;
  mmW: number;
  mmH: number;
}

// цвета по модели pcb-stackup: медь под маской (cu), открытая медь ENIG (cf, золото),
// зелёная полупрозрачная маска (sm), белый шелк (ss), серая паста (sp).
const COL = { fr4: 0x3e4248, cu: 0xb07a42, cf: 0xcca838, mask: 0x065c29, silk: 0xf2f2f2, paste: 0x9aa0a8, barrel: 0xb5743a };

export function assembleBoard(THREE: THREENS, geom: BoardGeom): BuiltBoard {
  const disposables: { dispose: () => void }[] = [];
  const track = <T extends { dispose: () => void }>(o: T): T => { disposables.push(o); return o; };
  const group = new THREE.Group();

  const fr4Mat = track(new THREE.MeshStandardMaterial({ color: COL.fr4, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide }));
  const cuMat = track(new THREE.MeshStandardMaterial({ color: COL.cu, roughness: 0.55, metalness: 0.45, side: THREE.DoubleSide }));
  const maskMat = track(new THREE.MeshStandardMaterial({ color: COL.mask, roughness: 0.42, metalness: 0.05, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide }));
  const silkMat = track(new THREE.MeshStandardMaterial({ color: COL.silk, roughness: 0.8, metalness: 0, side: THREE.DoubleSide }));
  const mats: Record<MatKey, import('three').Material> = {
    fr4: fr4Mat,
    cu: cuMat,
    cf: track(new THREE.MeshStandardMaterial({ color: COL.cf, roughness: 0.45, metalness: 0.55, side: THREE.DoubleSide })),
    // маска полупрозрачная → медь/дорожки под ней просвечивают; 0.78 — как у pcb-stackup:
    // полив читается мягко, а не «вторым салатовым слоем»
    mask: maskMat,
    silk: silkMat,
    paste: track(new THREE.MeshStandardMaterial({ color: COL.paste, roughness: 0.6, metalness: 0.25, side: THREE.DoubleSide })),
  };

  for (const part of geom.parts) {
    const g = track(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(part.positions, 3));
    if (part.indices && part.normals) {
      // Индексирование и flat normals уже рассчитаны в Worker, здесь только обёртки.
      g.setAttribute('normal', new THREE.BufferAttribute(part.normals, 3));
      g.setIndex(new THREE.BufferAttribute(part.indices, 1));
    } else {
      g.computeVertexNormals();
    }
    const mesh = new THREE.Mesh(g, mats[part.mat]);
    mesh.userData.role = part.role;
    if (part.holed != null) mesh.userData.holed = part.holed;
    if (part.role === 'baseSolid') mesh.visible = false;
    group.add(mesh);
  }

  // === медные стволы (металлизация) во всех отверстиях ===
  // Радиус ствола = радиус сверла × 0.95 (как у ободка меди → стыкуются БЕЗ зазора).
  if (geom.barrels.length) {
    // 96 граней: геометрия ОДНА на все стволы (InstancedMesh) — гладкая даже у крупных отверстий на зуме
    const cyl = track(new THREE.CylinderGeometry(1, 1, geom.thickness * 1.06, 96, 1, true)); cyl.rotateX(Math.PI / 2);
    const barMat = track(new THREE.MeshStandardMaterial({ color: COL.barrel, roughness: 0.5, metalness: 0.7, side: THREE.DoubleSide }));
    const inst = track(new THREE.InstancedMesh(cyl, barMat, geom.barrels.length));
    const m = new THREE.Matrix4();
    geom.barrels.forEach((b, i) => { m.makeScale(b.r, b.r, 1); m.setPosition(b.x, b.y, 0); inst.setMatrixAt(i, m); });
    inst.instanceMatrix.needsUpdate = true;
    inst.userData.role = 'drill'; // стволы — по слою сверловки
    group.add(inst);
  }

  group.rotation.x = -Math.PI / 2;

  // «Ничего» (все слои off) → пусто; отверстия/стволы по слою сверловки (enabled.drill)
  const setVisible = (enabled: Record<string, boolean>) => {
    const any = Object.values(enabled).some((v) => v === true);
    const drillOn = enabled.drill === true;
    group.traverse((o) => {
      const ud = o.userData as { role?: string; holed?: boolean };
      const role = ud.role;
      if (!role) return;
      if (role === 'base') { o.visible = any && drillOn; return; } // подложка с отверстиями
      if (role === 'baseSolid') { o.visible = any && !drillOn; return; } // сплошная (сверловка off)
      if (role === 'drill') { o.visible = any && drillOn; return; } // стволы
      const on = enabled[role] === true; // слой меди/маски/шелка/пасты
      // у меди/золота два варианта (holed/solid) — выбираем по состоянию сверловки
      if (ud.holed === true) o.visible = on && drillOn;
      else if (ud.holed === false) o.visible = on && !drillOn;
      else o.visible = on;
    });
  };

  let curMaskHex: string = DEFAULT_MASK_COLOR;
  let xrayOn = false;
  const applyMaskAndXray = () => {
    const preset = MASK_PRESETS.find((p) => p.hex.toLowerCase() === curMaskHex.toLowerCase()) ?? MASK_PRESETS[0];
    fr4Mat.transparent = xrayOn;
    fr4Mat.opacity = xrayOn ? 0.18 : 1;
    fr4Mat.depthWrite = !xrayOn;
    fr4Mat.needsUpdate = true;
    maskMat.color.set(curMaskHex);
    maskMat.opacity = xrayOn ? 0.25 : preset.opacity;
    maskMat.roughness = preset.roughness;
    maskMat.needsUpdate = true;
    silkMat.color.setHex(preset.silk);
    silkMat.needsUpdate = true;
    cuMat.transparent = xrayOn;
    cuMat.opacity = xrayOn ? 0.55 : 1;
    cuMat.depthWrite = !xrayOn;
    cuMat.needsUpdate = true;
  };
  const setXray = (on: boolean) => {
    xrayOn = on;
    applyMaskAndXray();
  };
  const setMaskColor = (hex: string) => {
    curMaskHex = hex;
    applyMaskAndXray();
  };

  return { group, mmW: geom.mmW, mmH: geom.mmH, setVisible, setXray, setMaskColor, dispose: () => disposables.forEach((d) => d.dispose()) };
}
