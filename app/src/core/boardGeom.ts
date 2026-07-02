// Вычисление векторной 3D-геометрии платы из image-trees плоттера — тяжёлая часть
// (булевы операции Clipper2 + триангуляция libtess). Выполняется В ВОРКЕРЕ:
// результат — сериализуемые массивы треугольников (transferable Float32Array), из
// которых главный поток мгновенно собирает меши (см. buildBoard.ts / assembleBoard).
// Стек сверху вниз: шелкография(белая) → маска(зелёная, полупрозрачная, с окнами) →
// медь(золото) → текстолит(FR4). Сквозные отверстия пробиты во всех слоях. Медные стволы.
// Триангуляция через libtess (NONZERO): заливки CCW + отверстия CW → объединение минус дыры
// за один проход, без «вееров» (earcut на сложных арт-заливках давал артефакты).
import { difference, intersection, triangulate, union, type Contours } from './clip';
import type { PathSeg, Plot3DData, PlotObj, ToolPrim } from './plot3d';
import { tessellate } from './tessellate';

type Hole = { x: number; y: number; d: number };

export type MatKey = 'fr4' | 'cu' | 'cf' | 'mask' | 'silk' | 'paste';

/** один меш: треугольный суп (x,y,z-триплеты), роль для setVisible, материал */
export interface GeomPart {
  role: string; // base/baseSolid/copperTop/maskTop/silkTop/pasteTop/...Bottom
  /** true → вариант со сквозными отверстиями (сверловка вкл); false → сплошной; undefined → всегда */
  holed?: boolean;
  mat: MatKey;
  positions: Float32Array;
}

export interface BoardGeom {
  parts: GeomPart[];
  /** медные стволы металлизации: центр (центрировано) + радиус */
  barrels: { x: number; y: number; r: number }[];
  thickness: number;
  mmW: number;
  mmH: number;
  /** регион меди (только при scope='copper*') — для mask-задачи той же стороны */
  cuSolid?: Contours;
}

/** Область счёта для параллельных задач (см. doBuild3d в pcb.worker.ts):
 *  base — текстолит+стволы; copperX/maskX — медь или маска+шелк+паста стороны X.
 *  Без scope считается всё (фолбэк и Node-тесты). */
export type GeomScope = 'base' | 'copperTop' | 'copperBottom' | 'maskTop' | 'maskBottom';

export interface ComputeOpts {
  data: Plot3DData;
  holes: Hole[];
  viewBox: [number, number, number, number] | null;
  units: 'mm' | 'in';
  thickness: number;
  scope?: GeomScope;
  /** регион меди стороны — вход mask-задачи (золото = окна маски ∩ медь) */
  cuSolid?: Contours;
  /** copper-задача: регион меди готов (ещё ДО его тесселяции) — отдать mask-задаче */
  onCuSolid?: (c: Contours) => void;
  onProgress?: (msg: string) => void;
}

// Сегментация дуг по ХОРДОВОЙ ошибке (стрелке), а не по фиксированному шагу: у мелких
// пятаков и у больших окружностей одинаковая ВИДИМАЯ гладкость — фасок не видно даже на
// сильном зуме (раньше кап 128 сегментов давал заметные грани при увеличении).
const CHORD = 0.002; // мм максимального отклонения хорды от дуги
const circleSegs = (r: number): number =>
  r > CHORD ? Math.max(16, Math.min(256, Math.ceil(Math.PI / Math.acos(1 - CHORD / r)))) : 16;

export function computeBoardGeom(opts: ComputeOpts): BoardGeom {
  const { data, holes, viewBox, units, thickness, scope, onProgress } = opts;
  const boardK = units === 'in' ? 25.4 : 1;
  const vb = viewBox ?? [0, 0, 100000, 80000];
  const cx = ((vb[0] + vb[2] / 2) / 1000) * boardK;
  const cy = ((vb[1] + vb[3] / 2) / 1000) * boardK;
  const mmW = (vb[2] / 1000) * boardK;
  const mmH = (vb[3] / 1000) * boardK;

  const parts: GeomPart[] = [];

  const layerK = (tree: PlotObj[] | null): number => {
    const sz = tree?.find((o) => o.type === 'size') as { units?: string } | undefined;
    return sz?.units === 'in' ? 25.4 : 1;
  };

  // --- геометрия контуров (плоские [x,y,...] в мм, центрировано) ---
  const circle = (ccx: number, ccy: number, r: number, segs?: number): number[] => {
    const n = segs ?? circleSegs(r);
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
        const steps = Math.max(2, Math.ceil((circleSegs(r) * Math.abs(a1 - a0)) / (2 * Math.PI)));
        for (let i = 1; i <= steps; i++) { const a = a0 + (a1 - a0) * (i / steps); out.push(cax + r * Math.cos(a), cay + r * Math.sin(a)); }
      }
    }
    return out;
  };
  // точки сегмента дорожки в мм (центрировано): line → 2 точки, arc → полилиния по хорде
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
    const steps = Math.max(2, Math.ceil((circleSegs(r) * Math.abs(a1 - a0)) / (2 * Math.PI)));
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
  const rectCCW = (): number[] => [-mmW / 2, -mmH / 2, mmW / 2, -mmH / 2, mmW / 2, mmH / 2, -mmW / 2, mmH / 2];

  // --- НАСТОЯЩАЯ булева геометрия слоя через Clipper2 (clip.ts) ---
  // Регион = плоские ориентированные кольца (дырки противоположны внешним) — ровно то,
  // что ест libtess-тесселяция, без структуры вложенности.
  // Страховка на случай сбоя клиппера: вместо падения всего 3D — фолбэк
  // (для union — простая конкатенация: NONZERO-тесселяция объединяет перекрытия сама)
  const safeC = (op: () => Contours, fallback: Contours): Contours => {
    try { return op(); } catch { return fallback; }
  };
  // отверстия как контуры (для difference из готового региона меди/золота)
  const holePolys: Contours = holes.filter((h) => h.d > 0).map((h) => cw(circle(h.x - cx, h.y - cy, (h.d / 2) * BARREL_K)));
  // и полным радиусом сверла — для текстолита и зелёной маски (сверло пробивает всё,
  // как в pcb-stackup; кольцо 0.95 здесь дало бы зелёный «козырёк» над дыркой)
  const holeFull: Contours = holes.filter((h) => h.d > 0).map((h) => cw(circle(h.x - cx, h.y - cy, h.d / 2)));
  // Регион слоя ПОСЛЕДОВАТЕЛЬНО по операциям image-tree: dark→union, clear→difference СТРОГО по порядку.
  // Порядок важен: дорожка/пятак, нарисованные dark ПОСЛЕ clear-зазора (типичный bottom-полив с термо-
  // антипадами), должны остаться. Наивное union(всех dark)−union(всех clear) их стирает → инверсия
  // заливки и пропажа колец/дорожек на bottom. Отверстия вычитаются на вызывающей стороне.
  const layerRegion = (tree: PlotObj[] | null): Contours => {
    if (!tree) return [];
    const k = layerK(tree);
    const maxLen = Math.hypot(mmW, mmH);
    const tools = new Map<string, ToolPrim[]>();
    for (const o of tree) if (o.type === 'shape') tools.set((o as { tool: string }).tool, (o as { shape: ToolPrim[] }).shape);
    let region: Contours = [];
    let polarity = 'dark';
    let run: number[][] = [];
    const flush = () => {
      // ВСЕ контуры супа — в CCW: fills из Gerber (G36) приходят с произвольной ориентацией,
      // а NonZero-union в Clipper2 чувствителен к обходу — CW-полив поверх CCW-падов
      // ВЗАИМНО УНИЧТОЖАЮТСЯ в перекрытии (медь «инвертируется»). martinez нормализовал
      // полигоны сам, Clipper2 — нет. Cut-in дыры внутри одного контура нормализация
      // не ломает (полный reverse сохраняет относительный обход перемычки).
      const polys = run.filter((c) => c.length >= 6).map(ccw);
      run = [];
      if (!polys.length) return;
      if (polarity === 'clear') { if (region.length) region = safeC(() => difference(region, polys), region); }
      else { const all = region.concat(polys); region = safeC(() => union(all), all); }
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
          // Внутренние точки дуги не скругляем: шаг мелкий, щелей не видно.
          const [fx, fy] = pts[0], [lx, ly] = pts[pts.length - 1];
          run.push(circle(fx, fy, hw));
          run.push(circle(lx, ly, hw));
        }
      }
    }
    flush();
    return region;
  };

  // треугольный суп слоя: триангуляция контуров (CCW заливки + CW дыры) на высоте z —
  // в wasm (union+simplify+ear-clip, быстро); libtess остаётся страховкой на случай отказа.
  // clean=true — контуры уже выход булевой операции (см. clip.triangulate)
  const tessPositions = (contours: number[][], z: number, clean = false): Float32Array | null => {
    if (!contours.length) return null;
    const tris = triangulate(contours, undefined, clean) ?? tessellate(contours);
    if (tris.length < 6) return null;
    const pos = new Float32Array((tris.length / 2) * 3);
    for (let i = 0, j = 0; i < tris.length; i += 2, j += 3) { pos[j] = tris[i]; pos[j + 1] = tris[i + 1]; pos[j + 2] = z; }
    return pos;
  };
  const addTess = (contours: number[][], z: number, mat: MatKey, role: string, holed?: boolean, clean = false) => {
    const positions = tessPositions(contours, z, clean);
    if (positions) parts.push({ role, holed, mat, positions });
  };
  // слой с двумя вариантами (сверловка вкл/выкл): дырявый триангулируется честно, а
  // сплошной = дырявый + «пробки» (регион ∩ отверстия) — БЕЗ повторной триангуляции
  // всего региона (на тяжёлой меди это секунды). Без отверстий вариант один (holed
  // не задаём — меш виден при любом состоянии сверловки).
  const addTwoVariants = (solidRegion: Contours, z: number, mat: MatKey, role: string, clipHoles: Contours = holePolys) => {
    if (!solidRegion.length) return;
    if (!clipHoles.length) { addTess(solidRegion, z, mat, role, undefined, true); return; }
    const holed = safeC(() => difference(solidRegion, clipHoles), solidRegion);
    const holedPos = tessPositions(holed, z, true);
    if (holedPos) parts.push({ role, holed: true, mat, positions: holedPos });
    const caps = safeC(() => intersection(solidRegion, clipHoles), []);
    const capsPos = tessPositions(caps, z, true);
    let solidPos: Float32Array | null = null;
    if (holedPos && capsPos) {
      solidPos = new Float32Array(holedPos.length + capsPos.length);
      solidPos.set(holedPos); solidPos.set(capsPos, holedPos.length);
    } else solidPos = holedPos ? holedPos.slice() : capsPos;
    if (solidPos) parts.push({ role, holed: false, mat, positions: solidPos });
  };

  // дорожки шелка (stroke) как тонкие плоскости — треугольники напрямую (без THREE-объектов
  // и mergeGeometries: на тяжёлых платах их десятки тысяч, сборка/merge стоили секунды)
  const strokePositions = (tree: PlotObj[] | null, z: number): Float32Array | null => {
    if (!tree) return null;
    const k = layerK(tree);
    const pos: number[] = [];
    const tri = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) =>
      pos.push(x1, y1, z, x2, y2, z, x3, y3, z);
    const fanSeen = new Set<string>(); // общие концы сегментов → одинаковые круги, рисуем раз
    const fan = (fcx: number, fcy: number, r: number) => {
      const key = `${Math.round(fcx * 1e4)},${Math.round(fcy * 1e4)},${Math.round(r * 1e4)}`;
      if (fanSeen.has(key)) return;
      fanSeen.add(key);
      const n = circleSegs(r);
      let px = fcx + r, py = fcy;
      for (let i = 1; i <= n; i++) {
        const a = (i / n) * Math.PI * 2;
        const nx2 = fcx + r * Math.cos(a), ny2 = fcy + r * Math.sin(a);
        tri(fcx, fcy, px, py, nx2, ny2);
        px = nx2; py = ny2;
      }
    };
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
          const nx = (-dy / len) * (w / 2), ny = (dx / len) * (w / 2);
          tri(x1 + nx, y1 + ny, x2 + nx, y2 + ny, x2 - nx, y2 - ny);
          tri(x1 + nx, y1 + ny, x2 - nx, y2 - ny, x1 - nx, y1 - ny);
          // круглые концы/стыки — иначе на изломах шелка щели (как было у меди)
          fan(x1, y1, w / 2);
          fan(x2, y2, w / 2);
        }
      }
    }
    return pos.length ? new Float32Array(pos) : null;
  };

  const T = thickness;
  // === текстолит: пластина (bbox) со сквозными отверстиями ===
  // Грани — wasm-триангуляция (ExtrudeGeometry уходил в earcut на ~10 секунд при тысячах
  // отверстий), стенки (борта платы и цилиндры отверстий) — квады по рёбрам контуров.
  const withBase = !scope || scope === 'base';
  if (withBase) onProgress?.('3D: текстолит…');
  const plate = (withHoles: boolean): Float32Array => {
    const contours: Contours = withHoles ? [rectCCW(), ...holeFull] : [rectCCW()];
    const tris = triangulate(contours, 0) ?? tessellate(contours);
    let wallEdges = 0;
    for (const c of contours) wallEdges += c.length / 2;
    const pos = new Float32Array((tris.length / 6) * 2 * 9 + wallEdges * 2 * 9);
    let o = 0;
    const hz = T / 2;
    for (let i = 0; i < tris.length; i += 6) {
      // верхняя грань (CCW сверху) и нижняя (обратный обход — нормаль вниз)
      pos[o++] = tris[i]; pos[o++] = tris[i + 1]; pos[o++] = hz;
      pos[o++] = tris[i + 2]; pos[o++] = tris[i + 3]; pos[o++] = hz;
      pos[o++] = tris[i + 4]; pos[o++] = tris[i + 5]; pos[o++] = hz;
      pos[o++] = tris[i]; pos[o++] = tris[i + 1]; pos[o++] = -hz;
      pos[o++] = tris[i + 4]; pos[o++] = tris[i + 5]; pos[o++] = -hz;
      pos[o++] = tris[i + 2]; pos[o++] = tris[i + 3]; pos[o++] = -hz;
    }
    for (const c of contours) {
      const n = c.length / 2;
      for (let i = 0; i < n; i++) {
        const x1 = c[i * 2], y1 = c[i * 2 + 1];
        const j = (i + 1) % n;
        const x2 = c[j * 2], y2 = c[j * 2 + 1];
        pos[o++] = x1; pos[o++] = y1; pos[o++] = -hz;
        pos[o++] = x2; pos[o++] = y2; pos[o++] = -hz;
        pos[o++] = x2; pos[o++] = y2; pos[o++] = hz;
        pos[o++] = x1; pos[o++] = y1; pos[o++] = -hz;
        pos[o++] = x2; pos[o++] = y2; pos[o++] = hz;
        pos[o++] = x1; pos[o++] = y1; pos[o++] = hz;
      }
    }
    return o === pos.length ? pos : pos.slice(0, o);
  };
  if (withBase) {
    parts.push({ role: 'base', mat: 'fr4', positions: plate(true) }); // с отверстиями — сверловка вкл
    parts.push({ role: 'baseSolid', mat: 'fr4', positions: plate(false) }); // сплошная — сверловка выкл
  }

  // === слои сверху/снизу. Стек (снаружи внутрь): паста → шелк → маска(зелёная, КРОМЕ окон)
  //     → открытая медь ENIG(золото, в окнах) → медь(под маской) → FR4. Всё со сквозными отверстиями.
  // Каждый слой рисуется ТОЛЬКО если его данные есть (выключение слоя его убирает).
  // Медь и маска разнесены в ОТДЕЛЬНЫЕ функции: в параллельном режиме это независимые
  // задачи в разных под-воркерах, связанные только регионом меди (для золота).
  const copperSide = (sign: 1 | -1, copper: PlotObj[] | null): Contours => {
    const z = (o: number) => sign * (T / 2 + o);
    const sd = sign === 1 ? 'Top' : 'Bottom';
    // медь = регион слоя (последовательно dark/clear); union считаем ОДИН раз (это самая
    // дорогая операция), отверстия — дешёвый difference от готовой базы. Два варианта:
    // holed (с дырами, сверловка вкл) и solid (сплошной, выкл).
    onProgress?.(`3D: медь (${sign === 1 ? 'верх' : 'низ'})…`);
    const cuSolid = copper ? layerRegion(copper) : [];
    opts.onCuSolid?.(cuSolid); // mask-задача может начинать золото уже сейчас
    if (copper) addTwoVariants(cuSolid, z(0.012), 'cu', 'copper' + sd);
    return cuSolid;
  };
  const maskSide = (sign: 1 | -1, mask: PlotObj[] | null, silk: PlotObj[] | null, paste: PlotObj[] | null, cuSolid: Contours) => {
    const z = (o: number) => sign * (T / 2 + o);
    const sd = sign === 1 ? 'Top' : 'Bottom';
    onProgress?.(`3D: маска (${sign === 1 ? 'верх' : 'низ'})…`);
    const maskOpen = mask ? layerRegion(mask) : []; // окна маски
    // золото ENIG = открытая медь = ПЕРЕСЕЧЕНИЕ окна маски и МЕДИ (НЕ всё окно: над подложкой, где меди
    // нет — напр. кольцо вокруг репера/пятака, — золота быть не должно, там видна подложка).
    if (mask && maskOpen.length) {
      const cfSolid = cuSolid.length ? safeC(() => intersection(maskOpen, cuSolid), []) : [];
      addTwoVariants(cfSolid, z(0.022), 'cf', 'mask' + sd);
    }
    // зелёная маска = bbox МИНУС окна (полигональное вычитание); сверловка пробивает
    // и маску (как в pcb-stackup) — иначе tented-vias выглядят зелёными «затычками»
    if (mask) {
      const rectPoly: Contours = [rectCCW()];
      const green = maskOpen.length ? safeC(() => difference(rectPoly, maskOpen), rectPoly) : rectPoly;
      addTwoVariants(green, z(0.034), 'mask', 'mask' + sd, holeFull);
    }
    // паста/шелк РАЗРЕЖЕНЫ (не покрывают отверстия) → holeCW НЕ добавляем: иначе одинокий
    // контур отверстия по правилу NONZERO сам становится залитым диском (паста в отверстиях!).
    if (silk) {
      addTess(fillContours(silk), z(0.05), 'silk', 'silk' + sd);
      const sp = strokePositions(silk, z(0.05));
      if (sp) parts.push({ role: 'silk' + sd, mat: 'silk', positions: sp });
    }
    if (paste) addTess(fillContours(paste), z(0.062), 'paste', 'paste' + sd);
  };

  let cuOut: Contours | undefined;
  if (!scope) {
    const cuTop = copperSide(1, data.copperTop);
    maskSide(1, data.maskTop, data.silkTop, data.pasteTop, cuTop);
    const cuBottom = copperSide(-1, data.copperBottom);
    maskSide(-1, data.maskBottom, data.silkBottom, data.pasteBottom, cuBottom);
  } else if (scope === 'copperTop') cuOut = copperSide(1, data.copperTop);
  else if (scope === 'copperBottom') cuOut = copperSide(-1, data.copperBottom);
  else if (scope === 'maskTop') maskSide(1, data.maskTop, data.silkTop, data.pasteTop, opts.cuSolid ?? []);
  else if (scope === 'maskBottom') maskSide(-1, data.maskBottom, data.silkBottom, data.pasteBottom, opts.cuSolid ?? []);

  // === медные стволы (металлизация) во всех отверстиях ===
  const barrels = holes.filter((h) => h.d > 0).map((h) => ({ x: h.x - cx, y: h.y - cy, r: (h.d / 2) * BARREL_K }));

  return { parts, barrels, thickness: T, mmW, mmH, cuSolid: cuOut };
}
