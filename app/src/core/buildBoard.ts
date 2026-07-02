// Векторная 3D-геометрия платы из image-trees плоттера — ПРАВИЛЬНАЯ модель слоёв.
// Стек сверху вниз: шелкография(белая) → маска(зелёная, полупрозрачная, с окнами) →
// медь(золото) → текстолит(FR4). Сквозные отверстия пробиты во всех слоях. Медные стволы.
// Триангуляция через libtess (NONZERO): заливки CCW + отверстия CW → объединение минус дыры
// за один проход, без «вееров» (earcut на сложных арт-заливках давал артефакты).
import * as pcNs from 'polygon-clipping';
import type { MultiPolygon, Polygon } from 'polygon-clipping';
import type { PathSeg, Plot3DData, PlotObj, ToolPrim } from './plot3d';
import { tessellate } from './tessellate';

// polygon-clipping: ESM-сборка отдаёт ТОЛЬКО default (объект {union,difference,...}); .d.ts декларирует
// именованные экспорты, которых в рантайме НЕТ → `import {union}` падает «no export named union» (белый
// экран). Берём через default (тот же CJS-паттерн, что для @sctg/gerber-* в detect.ts/parse.ts).
type PcGeom = Polygon | MultiPolygon;
type PcFn = (geom: PcGeom, ...geoms: PcGeom[]) => MultiPolygon;
const pc = (((pcNs as Record<string, unknown>).default ?? pcNs) as { union: PcFn; difference: PcFn; intersection: PcFn });
const { union, difference, intersection } = pc;

type THREENS = typeof import('three');
type Merge = (geoms: import('three').BufferGeometry[]) => import('three').BufferGeometry | null;
type Hole = { x: number; y: number; d: number };

export interface BuildOpts {
  THREE: THREENS;
  merge: Merge;
  data: Plot3DData;
  holes: Hole[];
  viewBox: [number, number, number, number] | null;
  units: 'mm' | 'in';
  thickness: number;
}
export interface BuiltBoard {
  group: import('three').Group;
  dispose: () => void;
  /** скрыть/показать слои по ролям (copperTop/maskTop/silkTop/pasteTop/...Bottom) без пересборки */
  setVisible: (enabled: Record<string, boolean>) => void;
  mmW: number;
  mmH: number;
}

// цвета по модели pcb-stackup: медь под маской (cu), открытая медь ENIG (cf, золото),
// зелёная полупрозрачная маска (sm), белый шелк (ss), серая паста (sp).
const COL = { fr4: 0x3e4248, cu: 0xb07a42, cf: 0xcca838, mask: 0x0b6b34, silk: 0xf2f2f2, paste: 0x9aa0a8, barrel: 0xb5743a };
const ARC = 0.1; // мм на сегмент дуги/окружности (мелкий шаг → гладкие круги, не «ступенями»)

export function buildBoard(opts: BuildOpts): BuiltBoard {
  const { THREE, merge, data, holes, viewBox, units, thickness } = opts;
  const boardK = units === 'in' ? 25.4 : 1;
  const vb = viewBox ?? [0, 0, 100000, 80000];
  const cx = ((vb[0] + vb[2] / 2) / 1000) * boardK;
  const cy = ((vb[1] + vb[3] / 2) / 1000) * boardK;
  const mmW = (vb[2] / 1000) * boardK;
  const mmH = (vb[3] / 1000) * boardK;

  const disposables: { dispose: () => void }[] = [];
  const track = <T extends { dispose: () => void }>(o: T): T => { disposables.push(o); return o; };
  const group = new THREE.Group();

  const layerK = (tree: PlotObj[] | null): number => {
    const sz = tree?.find((o) => o.type === 'size') as { units?: string } | undefined;
    return sz?.units === 'in' ? 25.4 : 1;
  };

  // --- геометрия контуров (плоские [x,y,...] в мм, центрировано) ---
  const circle = (ccx: number, ccy: number, r: number, segs?: number): number[] => {
    // ≥32 граней — мелкие пятаки/дыры тоже выглядят круглыми, без «ступенек»; segs — явная грубость (стыки дорожек)
    const n = segs ?? Math.max(32, Math.min(128, Math.ceil((2 * Math.PI * r) / ARC)));
    const out: number[] = [];
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; out.push(ccx + r * Math.cos(a), ccy + r * Math.sin(a)); }
    return out;
  };
  const signedArea = (c: number[]): number => {
    let s = 0;
    for (let i = 0; i + 1 < c.length; i += 2) { const j = (i + 2) % c.length; s += c[i] * c[j + 1] - c[j] * c[i + 1]; }
    return s / 2;
  };
  const reverse = (c: number[]): number[] => { const o: number[] = []; for (let i = c.length - 2; i >= 0; i -= 2) o.push(c[i], c[i + 1]); return o; };
  const ccw = (c: number[]): number[] => (signedArea(c) >= 0 ? c : reverse(c));
  const cw = (c: number[]): number[] => (signedArea(c) <= 0 ? c : reverse(c));

  const pathContour = (segs: PathSeg[], k: number): number[] => {
    const X = (v: number) => v * k - cx, Y = (v: number) => v * k - cy;
    const out: number[] = [];
    let started = false;
    for (const s of segs) {
      if (!started) { out.push(X(s.start[0]), Y(s.start[1])); started = true; }
      if (s.type === 'line') out.push(X(s.end[0]), Y(s.end[1]));
      else {
        const cax = X(s.center[0]), cay = Y(s.center[1]);
        let a0 = Math.atan2(Y(s.start[1]) - cay, X(s.start[0]) - cax);
        let a1 = Math.atan2(Y(s.end[1]) - cay, X(s.end[0]) - cax);
        const r = s.radius * k;
        const cwArc = (s.dir || '').toLowerCase() === 'cw' || s.sweep < 0;
        if (cwArc && a1 > a0) a1 -= Math.PI * 2;
        if (!cwArc && a1 < a0) a1 += Math.PI * 2;
        const steps = Math.max(2, Math.min(64, Math.ceil((Math.abs(a1 - a0) * r) / ARC)));
        for (let i = 1; i <= steps; i++) { const a = a0 + (a1 - a0) * (i / steps); out.push(cax + r * Math.cos(a), cay + r * Math.sin(a)); }
      }
    }
    return out;
  };
  // точки сегмента дорожки в мм (центрировано): line → 2 точки, arc → полилиния с шагом ARC
  // (иначе дуги G02/G03 рисуются прямыми хордами и кривые дорожки искажаются)
  const segPoints = (s: PathSeg, k: number): [number, number][] => {
    const X = (v: number) => v * k - cx, Y = (v: number) => v * k - cy;
    const p0: [number, number] = [X(s.start[0]), Y(s.start[1])];
    const p1: [number, number] = [X(s.end[0]), Y(s.end[1])];
    if (s.type !== 'arc') return [p0, p1];
    const cax = X(s.center[0]), cay = Y(s.center[1]);
    const a0 = Math.atan2(p0[1] - cay, p0[0] - cax);
    let a1 = Math.atan2(p1[1] - cay, p1[0] - cax);
    const r = s.radius * k;
    const cwArc = (s.dir || '').toLowerCase() === 'cw' || s.sweep < 0;
    if (cwArc && a1 > a0) a1 -= Math.PI * 2;
    if (!cwArc && a1 < a0) a1 += Math.PI * 2;
    const steps = Math.max(2, Math.min(64, Math.ceil((Math.abs(a1 - a0) * r) / ARC)));
    const out: [number, number][] = [p0];
    for (let i = 1; i <= steps; i++) { const a = a0 + (a1 - a0) * (i / steps); out.push([cax + r * Math.cos(a), cay + r * Math.sin(a)]); }
    return out;
  };

  const primContours = (prims: ToolPrim[], px: number, py: number, k: number): number[][] => {
    const X = (v: number) => v * k - cx, Y = (v: number) => v * k - cy;
    const out: number[][] = [];
    for (const pr of prims) {
      if (pr.type === 'circle' || pr.type === 'ring') out.push(circle(X(px + pr.cx), Y(py + pr.cy), pr.r * k));
      else if (pr.type === 'rect') {
        const w = (pr.width * k) / 2, h = (pr.height * k) / 2, mx = X(px + pr.cx), my = Y(py + pr.cy);
        out.push([mx - w, my - h, mx + w, my - h, mx + w, my + h, mx - w, my + h]);
      } else if (pr.type === 'poly') {
        const c: number[] = []; for (const p of pr.points) c.push(X(px + p[0]), Y(py + p[1])); out.push(c);
      }
    }
    return out;
  };

  // все контуры слоя (pads + fills) с учётом ПОЛЯРНОСТИ: dark → CCW (добавить),
  // clear → CW (вычесть, напр. зазоры/антипады в заливке). NONZERO даёт dark минус clear.
  const fillContours = (tree: PlotObj[] | null): number[][] => {
    if (!tree) return [];
    const k = layerK(tree);
    const tools = new Map<string, ToolPrim[]>();
    for (const o of tree) if (o.type === 'shape') tools.set((o as { tool: string }).tool, (o as { shape: ToolPrim[] }).shape);
    const out: number[][] = [];
    let clear = false;
    const add = (c: number[]) => { if (c.length >= 6) out.push(clear ? cw(c) : ccw(c)); };
    for (const o of tree) {
      if (o.type === 'polarity') { clear = (o as { polarity: string }).polarity === 'clear'; continue; }
      if (o.type === 'pad') {
        const p = o as { tool: string; x: number; y: number };
        const prims = tools.get(p.tool);
        if (prims) for (const c of primContours(prims, p.x, p.y, k)) add(c);
      } else if (o.type === 'fill') {
        add(pathContour((o as { path: PathSeg[] }).path, k));
      }
    }
    return out;
  };

  // отверстия для МЕДИ/ЗОЛОТА: радиус 0.95 сверла — ободок меди доходит ровно до ствола (тоже 0.95),
  // стыкуются без зазора; а текстолит сверлим полным радиусом (стенка дыры шире ствола → нет z-fighting/зебры)
  const BARREL_K = 0.95;
  const holeCW: number[][] = holes.filter((h) => h.d > 0).map((h) => cw(circle(h.x - cx, h.y - cy, (h.d / 2) * BARREL_K)));
  const rectCCW = (): number[] => [-mmW / 2, -mmH / 2, mmW / 2, -mmH / 2, mmW / 2, mmH / 2, -mmW / 2, mmH / 2];

  // --- НАСТОЯЩАЯ булева геометрия слоя через polygon-clipping ---
  // Координаты на сетку 1e-5 мм: float-шум от cos/sin рождает почти-вырожденные пересечения,
  // на которых polygon-clipping падает («Unable to find segment in SweepLine tree»).
  const snap = (v: number) => Math.round(v * 1e5) / 1e5;
  const toRing = (flat: number[]): [number, number][] => {
    const r: [number, number][] = [];
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const x = snap(flat[i]), y = snap(flat[i + 1]);
      const p = r[r.length - 1];
      if (p && p[0] === x && p[1] === y) continue; // схлопнутые снапом дубли → вырожденные рёбра
      r.push([x, y]);
    }
    return r;
  };
  // страховка от редких крашей polygon-clipping: вместо падения всего 3D — фолбэк
  // (для union — простая конкатенация: NONZERO-тесселяция объединяет перекрытия сама)
  const safeMP = (op: () => MultiPolygon, fallback: MultiPolygon): MultiPolygon => {
    try { return op(); } catch { return fallback; }
  };
  // union с чанк-редукцией и бисекцией: на плотных платах union всего супа за раз падает
  // («Unable to find segment in SweepLine tree») либо неподъёмно долог. Куски по CHUNK
  // объединяются честно и сливаются попарно; при сбое бисекция изолирует ядовитое сочетание,
  // в худшем случае кусок остаётся сырым (NONZERO-тесселяция дорисует перекрытия).
  const CHUNK = 4096;
  const unionSafe = (polys: MultiPolygon): MultiPolygon => {
    if (!polys.length) return [];
    if (polys.length > CHUNK) {
      let acc: MultiPolygon = [];
      for (let i = 0; i < polys.length; i += CHUNK) {
        const part = unionSafe(polys.slice(i, i + CHUNK));
        if (!acc.length) { acc = part; continue; }
        try { acc = union(acc, part); } catch { acc = acc.concat(part); }
      }
      return acc;
    }
    try { return union(polys); } catch { /* бисекция ниже */ }
    if (polys.length === 1) return polys;
    const mid = polys.length >> 1;
    const a = unionSafe(polys.slice(0, mid));
    const b = unionSafe(polys.slice(mid));
    try { return union(a, b); } catch { return a.concat(b); }
  };
  // отверстия как полигоны (для difference из готового региона меди/золота)
  const holePolys: Polygon[] = holeCW.map((c) => [toRing(c)] as Polygon);
  const flatRing = (ring: [number, number][]): number[] => { const f: number[] = []; for (const p of ring) f.push(p[0], p[1]); return f; };
  const regionToContours = (mp: MultiPolygon): number[][] => {
    const out: number[][] = [];
    for (const poly of mp) poly.forEach((ring, i) => { const f = flatRing(ring); out.push(i === 0 ? ccw(f) : cw(f)); });
    return out;
  };
  // Регион слоя ПОСЛЕДОВАТЕЛЬНО по операциям image-tree: dark→union, clear→difference СТРОГО по порядку.
  // Порядок важен: дорожка/пятак, нарисованные dark ПОСЛЕ clear-зазора (типичный bottom-полив с термо-
  // антипадами), должны остаться. Наивное union(всех dark)−union(всех clear) их стирает → инверсия
  // заливки и пропажа колец/дорожек на bottom. Отверстия вычитаются на вызывающей стороне.
  const layerRegionMP = (tree: PlotObj[] | null): MultiPolygon => {
    if (!tree) return [];
    const k = layerK(tree);
    const maxLen = Math.hypot(mmW, mmH);
    const tools = new Map<string, ToolPrim[]>();
    for (const o of tree) if (o.type === 'shape') tools.set((o as { tool: string }).tool, (o as { shape: ToolPrim[] }).shape);
    let region: MultiPolygon = [];
    let polarity = 'dark';
    let run: number[][] = [];
    const flush = () => {
      const polys = run.filter((c) => c.length >= 6).map((c) => [toRing(c)] as Polygon);
      run = [];
      if (!polys.length) return;
      if (polarity === 'clear') { if (region.length) region = safeMP(() => difference(region, polys), region); }
      else region = unionSafe(region.length ? region.concat(polys) : polys);
    };
    for (const o of tree) {
      if (o.type === 'polarity') { const p = (o as { polarity: string }).polarity; if (p !== polarity) { flush(); polarity = p; } continue; }
      if (o.type === 'pad') {
        const p = o as { tool: string; x: number; y: number };
        const prims = tools.get(p.tool);
        if (prims) for (const c of primContours(prims, p.x, p.y, k)) run.push(c);
      } else if (o.type === 'fill') run.push(pathContour((o as { path: PathSeg[] }).path, k));
      else if (o.type === 'stroke') {
        const st = o as { width: number; path: PathSeg[] };
        const hw = Math.max((st.width || 0.12) * k, 0.06) / 2;
        for (const s of st.path) {
          const pts = segPoints(s, k);
          for (let i = 0; i + 1 < pts.length; i++) {
            const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
            const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
            if (len > maxLen) continue;
            if (len >= 1e-3) {
              const nx = (-dy / len) * hw, ny = (dx / len) * hw;
              run.push([x1 + nx, y1 + ny, x2 + nx, y2 + ny, x2 - nx, y2 - ny, x1 - nx, y1 - ny]);
            }
          }
          // круглые концы/стыки (как круглая апертура Gerber) — иначе на изломах дорожки щели.
          // 14 граней: стыки крошечные, фасок не видно, зато polygon-clipping не тонет.
          // Внутренние точки дуги не скругляем: шаг мелкий, щелей не видно.
          const [fx, fy] = pts[0], [lx, ly] = pts[pts.length - 1];
          run.push(circle(fx, fy, hw, 14));
          run.push(circle(lx, ly, hw, 14));
        }
      }
    }
    flush();
    return region;
  };

  // меш слоя: триангуляция контуров (CCW заливки + CW дыры) → BufferGeometry на высоте z
  const tessMesh = (contours: number[][], z: number, mat: import('three').Material): import('three').Mesh | null => {
    if (!contours.length) return null;
    const tris = tessellate(contours);
    if (tris.length < 6) return null;
    const pos = new Float32Array((tris.length / 2) * 3);
    for (let i = 0, j = 0; i < tris.length; i += 2, j += 3) { pos[j] = tris[i]; pos[j + 1] = tris[i + 1]; pos[j + 2] = z; }
    const g = track(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return new THREE.Mesh(g, mat);
  };

  // дорожки шелка (stroke) как тонкие плоскости
  const strokeMesh = (tree: PlotObj[] | null, z: number, mat: import('three').Material): import('three').Mesh | null => {
    if (!tree) return null;
    const k = layerK(tree);
    const geoms: import('three').BufferGeometry[] = [];
    const bxs = mmW / 2 + 1, bys = mmH / 2 + 1, maxLen = Math.hypot(mmW, mmH);
    for (const o of tree) {
      if (o.type !== 'stroke') continue;
      const st = o as { width: number; path: PathSeg[] };
      const w = Math.max((st.width || 0.12) * k, 0.06);
      for (const s of st.path) {
        const pts = segPoints(s, k);
        for (let i = 0; i + 1 < pts.length; i++) {
          const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
          const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
          if (len < 1e-3 || len > maxLen) continue;
          if (Math.abs(x1) > bxs || Math.abs(y1) > bys || Math.abs(x2) > bxs || Math.abs(y2) > bys) continue;
          const g = new THREE.PlaneGeometry(len, w);
          g.rotateZ(Math.atan2(dy, dx)); g.translate((x1 + x2) / 2, (y1 + y2) / 2, z);
          geoms.push(g);
          // круглые концы/стыки — иначе на изломах шелка щели (как было у меди)
          const c1 = new THREE.CircleGeometry(w / 2, 12); c1.translate(x1, y1, z); geoms.push(c1);
          const c2 = new THREE.CircleGeometry(w / 2, 12); c2.translate(x2, y2, z); geoms.push(c2);
        }
      }
    }
    if (!geoms.length) return null;
    const m = merge(geoms); geoms.forEach((g) => g.dispose());
    return m ? new THREE.Mesh(track(m), mat) : null;
  };

  const T = thickness;
  // === текстолит: контур (bbox) со сквозными отверстиями ===
  const board = new THREE.Shape();
  board.moveTo(-mmW / 2, -mmH / 2); board.lineTo(mmW / 2, -mmH / 2); board.lineTo(mmW / 2, mmH / 2); board.lineTo(-mmW / 2, mmH / 2); board.closePath();
  board.holes = holes.filter((h) => h.d > 0).map((h) => { const p = new THREE.Path(); p.absarc(h.x - cx, h.y - cy, h.d / 2, 0, Math.PI * 2, true); return p; });
  const subGeo = track(new THREE.ExtrudeGeometry(board, { depth: T, bevelEnabled: false }));
  subGeo.translate(0, 0, -T / 2);
  const fr4M = track(new THREE.MeshStandardMaterial({ color: COL.fr4, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide }));
  const subHoled = new THREE.Mesh(subGeo, fr4M);
  subHoled.userData.role = 'base'; // подложка с отверстиями — когда слой сверловки включён
  group.add(subHoled);
  // сплошная подложка (без отверстий) — когда сверловка выключена
  const solidShape = new THREE.Shape();
  solidShape.moveTo(-mmW / 2, -mmH / 2); solidShape.lineTo(mmW / 2, -mmH / 2); solidShape.lineTo(mmW / 2, mmH / 2); solidShape.lineTo(-mmW / 2, mmH / 2); solidShape.closePath();
  const subSolidGeo = track(new THREE.ExtrudeGeometry(solidShape, { depth: T, bevelEnabled: false }));
  subSolidGeo.translate(0, 0, -T / 2);
  const subSolid = new THREE.Mesh(subSolidGeo, fr4M);
  subSolid.userData.role = 'baseSolid'; subSolid.visible = false;
  group.add(subSolid);

  const cuMat = track(new THREE.MeshStandardMaterial({ color: COL.cu, roughness: 0.55, metalness: 0.45, side: THREE.DoubleSide }));
  const cfMat = track(new THREE.MeshStandardMaterial({ color: COL.cf, roughness: 0.45, metalness: 0.55, side: THREE.DoubleSide }));
  // маска полупрозрачная → медь/дорожки под ней просвечивают (как в 2D)
  const maskMat = () => track(new THREE.MeshStandardMaterial({ color: COL.mask, roughness: 0.5, metalness: 0.05, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide }));
  const silkMat = track(new THREE.MeshStandardMaterial({ color: COL.silk, roughness: 0.8, metalness: 0, side: THREE.DoubleSide }));
  const pasteMat = track(new THREE.MeshStandardMaterial({ color: COL.paste, roughness: 0.6, metalness: 0.25, side: THREE.DoubleSide }));

  // === слои сверху/снизу. Стек (снаружи внутрь): паста → шелк → маска(зелёная, КРОМЕ окон)
  //     → открытая медь ENIG(золото, в окнах) → медь(под маской) → FR4. Всё со сквозными отверстиями.
  // Каждый слой рисуется ТОЛЬКО если его данные есть (выключение слоя его убирает).
  const buildSide = (sign: 1 | -1, copper: PlotObj[] | null, mask: PlotObj[] | null, silk: PlotObj[] | null, paste: PlotObj[] | null) => {
    const z = (o: number) => sign * (T / 2 + o);
    const sd = sign === 1 ? 'Top' : 'Bottom';
    const tag = (m: import('three').Mesh | null, role: string) => { if (m) { m.userData.role = role; group.add(m); } };
    // holed=true → вариант со сквозными отверстиями (сверловка вкл); holed=false → сплошной (выкл)
    const tagH = (m: import('three').Mesh | null, role: string, holed: boolean) => { if (m) { m.userData.role = role; m.userData.holed = holed; group.add(m); } };
    const maskOpenMP = mask ? layerRegionMP(mask) : []; // окна маски (MultiPolygon)
    // медь = регион слоя (последовательно dark/clear); union считаем ОДИН раз (это самая
    // дорогая операция), отверстия — дешёвый difference от готовой базы. Два варианта:
    // holed (с дырами, сверловка вкл) и solid (сплошной, выкл).
    const cuSolid = copper ? layerRegionMP(copper) : [];
    const cuHoled = cuSolid.length && holePolys.length ? safeMP(() => difference(cuSolid, holePolys), cuSolid) : cuSolid;
    if (copper) {
      tagH(tessMesh(regionToContours(cuHoled), z(0.012), cuMat), 'copper' + sd, true);
      tagH(tessMesh(regionToContours(cuSolid), z(0.012), cuMat), 'copper' + sd, false);
    }
    // золото ENIG = открытая медь = ПЕРЕСЕЧЕНИЕ окна маски и МЕДИ (НЕ всё окно: над подложкой, где меди
    // нет — напр. кольцо вокруг репера/пятака, — золота быть не должно, там видна подложка).
    if (mask && maskOpenMP.length) {
      const cfSolid = cuSolid.length ? safeMP(() => intersection(maskOpenMP, cuSolid), []) : [];
      const cfHoled = cfSolid.length && holePolys.length ? safeMP(() => difference(cfSolid, holePolys), cfSolid) : cfSolid;
      if (cfHoled.length) tagH(tessMesh(regionToContours(cfHoled), z(0.022), cfMat), 'mask' + sd, true);
      if (cfSolid.length) tagH(tessMesh(regionToContours(cfSolid), z(0.022), cfMat), 'mask' + sd, false);
    }
    // зелёная маска = bbox МИНУС окна (полигональное вычитание)
    if (mask) {
      const rectPoly: Polygon = [toRing(ccw(rectCCW()))];
      const greenMP = maskOpenMP.length ? safeMP(() => difference(rectPoly, maskOpenMP), [rectPoly]) : [rectPoly];
      tag(tessMesh(regionToContours(greenMP), z(0.034), maskMat()), 'mask' + sd);
    }
    // паста/шелк РАЗРЕЖЕНЫ (не покрывают отверстия) → holeCW НЕ добавляем: иначе одинокий
    // контур отверстия по правилу NONZERO сам становится залитым диском (паста в отверстиях!).
    if (silk) {
      tag(tessMesh(fillContours(silk), z(0.05), silkMat), 'silk' + sd);
      tag(strokeMesh(silk, z(0.05), silkMat), 'silk' + sd);
    }
    if (paste) tag(tessMesh(fillContours(paste), z(0.062), pasteMat), 'paste' + sd);
  };
  buildSide(1, data.copperTop, data.maskTop, data.silkTop, data.pasteTop);
  buildSide(-1, data.copperBottom, data.maskBottom, data.silkBottom, data.pasteBottom);

  // === медные стволы (металлизация) во всех отверстиях ===
  // Радиус ствола = радиус сверла (как у ободка меди → стыкуются БЕЗ зазора). Зебру (z-fighting
  // ствола со стенкой текстолита того же радиуса) убираем polygonOffset — ствол всегда поверх стенки.
  // 32 сегмента = гладкая стенка.
  const plated = holes.filter((h) => h.d > 0);
  if (plated.length) {
    const cyl = track(new THREE.CylinderGeometry(1, 1, T * 1.06, 48, 1, true)); cyl.rotateX(Math.PI / 2);
    const barMat = track(new THREE.MeshStandardMaterial({ color: COL.barrel, roughness: 0.5, metalness: 0.7, side: THREE.DoubleSide }));
    const inst = new THREE.InstancedMesh(cyl, barMat, plated.length);
    const m = new THREE.Matrix4();
    plated.forEach((h, i) => { const r = (h.d / 2) * BARREL_K; m.makeScale(r, r, 1); m.setPosition(h.x - cx, h.y - cy, 0); inst.setMatrixAt(i, m); });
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

  return { group, mmW, mmH, setVisible, dispose: () => disposables.forEach((d) => d.dispose()) };
}
