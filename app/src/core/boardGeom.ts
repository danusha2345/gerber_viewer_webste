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
  /** Подготовленные в Worker плоские поверхности; legacy/non-planar остаются soup. */
  normals?: Float32Array;
  indices?: Uint16Array | Uint32Array;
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
  /** Фрезерованные пазы выбранных drill-файлов; size.units сохраняется для каждого дерева. */
  routes?: PlotObj[][];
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

// Plotter хранит sweep отдельно от углов endpoints: у полной окружности endpoints
// совпадают, но sweep=2π. Направление задаётся dir, сам sweep обычно положительный.
const arcSweep = (s: Extract<PathSeg, { type: 'arc' }>, a0: number, a1: number): number => {
  const clockwise = (s.dir ?? '').toLowerCase() === 'cw' || s.sweep < 0;
  if (Number.isFinite(s.sweep) && s.sweep > 0) return clockwise ? -s.sweep : s.sweep;
  if (s.sweep < 0) return s.sweep;
  if (clockwise && a1 > a0) a1 -= Math.PI * 2;
  if (!clockwise && a1 < a0) a1 += Math.PI * 2;
  return a1 - a0;
};

export function computeBoardGeom(opts: ComputeOpts): BoardGeom {
  const { data, holes, routes = [], viewBox, units, thickness, scope, onProgress } = opts;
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
  const safeC = (op: () => Contours, fallback: Contours): Contours => {
    try { return op(); } catch { return fallback; }
  };

  const pathContour = (segs: PathSeg[], k: number): number[] => {
    const X = (v: number) => v * k - cx, Y = (v: number) => v * k - cy;
    const out: number[] = [];
    let started = false;
    for (const s of segs) {
      if (!started) { out.push(X(s.start[0]), Y(s.start[1])); started = true; }
      if (s.type === 'line') out.push(X(s.end[0]), Y(s.end[1]));
      else {
        const cax = X(s.center[0]), cay = Y(s.center[1]);
        const a0 = Math.atan2(Y(s.start[1]) - cay, X(s.start[0]) - cax);
        const a1 = Math.atan2(Y(s.end[1]) - cay, X(s.end[0]) - cax);
        const r = s.radius * k;
        const sweep = arcSweep(s, a0, a1);
        const steps = Math.max(2, Math.ceil((circleSegs(r) * Math.abs(sweep)) / (2 * Math.PI)));
        for (let i = 1; i <= steps; i++) { const a = a0 + sweep * (i / steps); out.push(cax + r * Math.cos(a), cay + r * Math.sin(a)); }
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
    const a1 = Math.atan2(p1[1] - cay, p1[0] - cax);
    const r = s.radius * k;
    const sweep = arcSweep(s, a0, a1);
    const steps = Math.max(2, Math.ceil((circleSegs(r) * Math.abs(sweep)) / (2 * Math.PI)));
    const out: [number, number][] = [p0];
    for (let i = 1; i <= steps; i++) { const a = a0 + sweep * (i / steps); out.push([cax + r * Math.cos(a), cay + r * Math.sin(a)]); }
    return out;
  };

  // Апертуры — отдельные изображения: внутренний clear вычитает только примитивы
  // этой апертуры, не прежнюю медь слоя. Результат имеет CCW внешние кольца и CW дыры.
  const primContours = (prims: ToolPrim[], k: number): Contours => {
    let region: Contours = [];
    let clear = false;
    let run: Contours = [];
    const flush = () => {
      if (clear) region = safeC(() => difference(region, run), region);
      else region.push(...run);
      run = [];
    };
    for (const pr of prims) {
      if (pr.type === 'layer') { flush(); clear = pr.polarity === 'clear'; continue; }
      if (pr.type === 'circle') run.push(circle(pr.cx * k, pr.cy * k, pr.r * k));
      else if (pr.type === 'ring') {
        run.push(circle(pr.cx * k, pr.cy * k, (pr.r + pr.width / 2) * k));
        const inner = pr.r - pr.width / 2;
        if (inner > 0) run.push(cw(circle(pr.cx * k, pr.cy * k, inner * k)));
      } else if (pr.type === 'rect') {
        const w = (pr.width * k) / 2, h = (pr.height * k) / 2, mx = pr.cx * k, my = pr.cy * k;
        const r = Math.min((pr.r ?? 0) * k, w, h);
        if (r <= 0) run.push([mx - w, my - h, mx + w, my - h, mx + w, my + h, mx - w, my + h]);
        else {
          const c: number[] = [];
          const steps = Math.ceil(circleSegs(r) / 4);
          for (let corner = 0; corner < 4; corner++) {
            const ox = mx + (corner === 0 || corner === 3 ? w - r : r - w);
            const oy = my + (corner < 2 ? h - r : r - h);
            for (let i = 0; i <= steps; i++) {
              const a = (corner + i / steps) * Math.PI / 2;
              c.push(ox + r * Math.cos(a), oy + r * Math.sin(a));
            }
          }
          run.push(c);
        }
      } else if (pr.type === 'poly') {
        const c: number[] = []; for (const p of pr.points) c.push(p[0] * k, p[1] * k); run.push(ccw(c));
      } else if (pr.type === 'clip') {
        const shape = primContours(pr.shape, k);
        const clip = primContours(Array.isArray(pr.clip) ? pr.clip : [pr.clip], k);
        run.push(...safeC(() => intersection(shape, clip), []));
      }
    }
    flush();
    return region;
  };

  // отверстия для МЕДИ/ЗОЛОТА: радиус 0.95 сверла — ободок меди доходит ровно до ствола (тоже 0.95),
  // стыкуются без зазора; а текстолит сверлим полным радиусом (стенка дыры шире ствола → нет z-fighting/зебры)
  const BARREL_K = 0.95;
  const rectCCW = (): number[] => [-mmW / 2, -mmH / 2, mmW / 2, -mmH / 2, mmW / 2, mmH / 2, -mmW / 2, mmH / 2];

  // Контур платы задают осевые линии, а не ширина outline-апертуры. D02 и порядок
  // сегментов не определяют топологию: собираем граф концов и принимаем только
  // замкнутые кольца без развилок/самопересечений. Вложенное кольцо — фрезерный вырез,
  // независимо от направления его записи. Повреждённый/open outline -> прежний bbox.
  const outlineRegion = (): Contours | null => {
    if (!data.outline) return null;
    const k = layerK(data.outline), gap = 0.00011;
    type Node = { p: [number, number]; edges: number[] };
    const nodes: Node[] = [], buckets = new Map<string, number[]>();
    const node = (p: [number, number]): number => {
      const x = Math.floor(p[0] / gap), y = Math.floor(p[1] / gap);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const i of buckets.get(`${x + dx},${y + dy}`) ?? []) {
          if (Math.hypot(nodes[i].p[0] - p[0], nodes[i].p[1] - p[1]) <= gap) return i;
        }
      }
      const i = nodes.length, key = `${x},${y}`;
      nodes.push({ p, edges: [] }); buckets.set(key, [...(buckets.get(key) ?? []), i]);
      return i;
    };
    const edges: { a: number; b: number; pts: [number, number][] }[] = [];
    for (const o of data.outline) {
      // Flashes и step-repeat не являются однозначными контурными линиями.
      if (o.type === 'pad' || (o.type === 'repeat' && (o as { offsets?: unknown[] }).offsets?.length)) return null;
      if (o.type !== 'stroke' && o.type !== 'fill') continue;
      let segments = (o as { path: PathSeg[] }).path;
      if (o.type === 'fill') {
        // Gerber G36/G37, как и SVG fill, замыкает каждый subpath неявно.
        // Для stroke такое замыкание запрещено: незаконченный Edge.Cuts — invalid.
        segments = [];
        let start: [number, number] | undefined, last: [number, number] | undefined;
        const close = () => {
          if (start && last && Math.hypot(last[0] - start[0], last[1] - start[1]) * k > gap) segments.push({ type: 'line', start: last, end: start });
        };
        for (const s of (o as { path: PathSeg[] }).path) {
          if (!last || Math.hypot(last[0] - s.start[0], last[1] - s.start[1]) * k > gap) { close(); start = s.start; }
          segments.push(s); last = s.end;
        }
        close();
      }
      for (const s of segments) {
        if (!s.start.every(Number.isFinite) || !s.end.every(Number.isFinite)) return null;
        if (s.type === 'arc' && (!s.center.every(Number.isFinite) || !Number.isFinite(s.radius) || s.radius <= 0 || !Number.isFinite(s.sweep))) return null;
        if (s.type === 'line' && s.start[0] === s.end[0] && s.start[1] === s.end[1]) continue;
        const pts = segPoints(s, k);
        if (!pts.every((p) => p.every(Number.isFinite))) return null;
        const a = node(pts[0]), b = node(pts[pts.length - 1]), i = edges.length;
        nodes[a].edges.push(i); nodes[b].edges.push(i); edges.push({ a, b, pts });
      }
    }
    if (!edges.length || nodes.some((n) => n.edges.length !== 2)) return null;
    const walked = new Set<number>(), rings: Contours = [];
    for (let first = 0; first < edges.length; first++) {
      if (walked.has(first)) continue;
      const start = edges[first].a;
      let at = start, edge = first;
      const ring: number[] = [nodes[start].p[0], nodes[start].p[1]];
      do {
        if (walked.has(edge)) return null;
        walked.add(edge);
        const e = edges[edge], pts = e.a === at ? e.pts : [...e.pts].reverse();
        const end = e.a === at ? e.b : e.a;
        for (let j = 1; j < pts.length - 1; j++) ring.push(...pts[j]);
        ring.push(...nodes[end].p);
        at = end; edge = nodes[at].edges.find((i) => !walked.has(i)) ?? -1;
      } while (at !== start);
      ring.length -= 2; // конечная точка уже равна начальной
      if (ring.length < 6 || Math.abs(signedArea(ring)) < 1e-8) return null;
      rings.push(ring);
    }
    const crosses = (a: number[], i: number, b: number[], j: number): boolean => {
      const ix = (i + 2) % a.length, jx = (j + 2) % b.length;
      const ax = a[i], ay = a[i + 1], bx = a[ix], by = a[ix + 1];
      const cx2 = b[j], cy2 = b[j + 1], dx = b[jx], dy = b[jx + 1];
      const eps = 1e-8;
      if (Math.max(ax, bx) + eps < Math.min(cx2, dx) || Math.max(cx2, dx) + eps < Math.min(ax, bx) ||
          Math.max(ay, by) + eps < Math.min(cy2, dy) || Math.max(cy2, dy) + eps < Math.min(ay, by)) return false;
      const cross = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) =>
        (x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1);
      const c1 = cross(ax, ay, bx, by, cx2, cy2), c2 = cross(ax, ay, bx, by, dx, dy);
      const c3 = cross(cx2, cy2, dx, dy, ax, ay), c4 = cross(cx2, cy2, dx, dy, bx, by);
      return ((c1 <= eps && c2 >= -eps) || (c2 <= eps && c1 >= -eps)) &&
        ((c3 <= eps && c4 >= -eps) || (c4 <= eps && c3 >= -eps));
    };
    for (let r = 0; r < rings.length; r++) for (let i = 0; i < rings[r].length; i += 2) {
      for (let s = r; s < rings.length; s++) for (let j = s === r ? i + 2 : 0; j < rings[s].length; j += 2) {
        if (s === r && (j === i + 2 || (i === 0 && j === rings[r].length - 2))) continue;
        if (crosses(rings[r], i, rings[s], j)) return null;
      }
    }
    const inside = (ring: number[], x: number, y: number): boolean => {
      let yes = false;
      for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
        if ((ring[i + 1] > y) !== (ring[j + 1] > y) &&
            x < (ring[j] - ring[i]) * (y - ring[i + 1]) / (ring[j + 1] - ring[i + 1]) + ring[i]) yes = !yes;
      }
      return yes;
    };
    const oriented = rings.map((r, i) => {
      const depth = rings.filter((other, j) => j !== i && inside(other, r[0], r[1])).length;
      return depth % 2 ? cw(r) : ccw(r);
    });
    try { const region = union(oriented); return region.length ? region : null; } catch { return null; }
  };
  const outline = outlineRegion();
  const boardRegion: Contours = outline ?? [rectCCW()];
  const clipToBoard = (region: Contours): Contours => outline ? safeC(() => intersection(region, boardRegion), []) : region;
  const inBoard = (x: number, y: number): boolean => {
    let yes = false;
    for (const c of boardRegion) for (let i = 0, j = c.length - 2; i < c.length; j = i, i += 2) {
      if ((c[i + 1] > y) !== (c[j + 1] > y) &&
          x < (c[j] - c[i]) * (y - c[i + 1]) / (c[j + 1] - c[i + 1]) + c[i]) yes = !yes;
    }
    return yes;
  };
  const boardEdges = outline ? boardRegion.flatMap((c) => {
    const out: { x0: number; y0: number; x1: number; y1: number }[] = [];
    for (let i = 0; i < c.length; i += 2) {
      const j = (i + 2) % c.length;
      out.push({ x0: Math.min(c[i], c[j]), y0: Math.min(c[i + 1], c[j + 1]), x1: Math.max(c[i], c[j]), y1: Math.max(c[i + 1], c[j + 1]) });
    }
    return out;
  }) : [];

  // --- НАСТОЯЩАЯ булева геометрия слоя через Clipper2 (clip.ts) ---
  // Регион = плоские ориентированные кольца (дырки противоположны внешним) — ровно то,
  // что ест libtess-тесселяция, без структуры вложенности.
  // Страховка на случай сбоя клиппера: вместо падения всего 3D — фолбэк
  // (для union — простая конкатенация: NONZERO-тесселяция объединяет перекрытия сама)
  // отверстия как контуры (для difference из готового региона меди/золота)
  const holePolys: Contours = holes.filter((h) => h.d > 0).map((h) => cw(circle(h.x - cx, h.y - cy, (h.d / 2) * BARREL_K)));
  // и полным радиусом сверла — для текстолита и зелёной маски (сверло пробивает всё,
  // как в pcb-stackup; кольцо 0.95 здесь дало бы зелёный «козырёк» над дыркой)
  const holeFull: Contours = holes.filter((h) => h.d > 0).map((h) => cw(circle(h.x - cx, h.y - cy, h.d / 2)));
  // Регион слоя ПОСЛЕДОВАТЕЛЬНО по операциям image-tree: dark→union, clear→difference СТРОГО по порядку.
  // Порядок важен: дорожка/пятак, нарисованные dark ПОСЛЕ clear-зазора (типичный bottom-полив с термо-
  // антипадами), должны остаться. Наивное union(всех dark)−union(всех clear) их стирает → инверсия
  // заливки и пропажа колец/дорожек на bottom. Отверстия вычитаются на вызывающей стороне.
  const layerRegion = (tree: PlotObj[] | null, strokes = true, routing = false): Contours => {
    if (!tree) return [];
    const k = layerK(tree);
    const maxLen = Math.hypot(mmW, mmH);
    const tools = new Map<string, ToolPrim[]>();
    for (const o of tree) if (o.type === 'shape') tools.set((o as { tool: string }).tool, (o as { shape: ToolPrim[] }).shape);
    // Булевы операции апертуры — один раз на инструмент; flash лишь переносит контуры.
    const toolContours = new Map<string, Contours>();
    let region: Contours = [];
    let polarity = 'dark';
    let run: number[][] = [];
    const flush = () => {
      // Fills/strokes нормализованы при добавлении; готовые апертуры уже ориентированы.
      // Принудительный CCW для ВСЕХ колец здесь залил бы внутренние отверстия апертур.
      const polys = run.filter((c) => c.length >= 6);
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
        if (prims) {
          let contours = toolContours.get(p.tool);
          if (!contours) { contours = primContours(prims, k); toolContours.set(p.tool, contours); }
          const dx = p.x * k - cx, dy = p.y * k - cy;
          for (const c of contours) run.push(c.map((v, i) => v + (i % 2 ? dy : dx)));
        }
      } else if (o.type === 'fill') run.push(ccw(pathContour((o as { path: PathSeg[] }).path, k)));
      else if (o.type === 'stroke' && strokes) {
        const st = o as { width: number; path: PathSeg[] };
        const hw = ((Number.isFinite(st.width) && st.width > 0 ? st.width : 0.12) * k) / 2;
        for (const s of st.path) {
          // Полная окружность дорожки — кольцо, без щелей на стыках полилинии.
          if (s.type === 'arc' && Math.abs(Math.abs(s.sweep) - 2 * Math.PI) < 1e-9) {
            const x = s.center[0] * k - cx, y = s.center[1] * k - cy, r = s.radius * k;
            run.push(circle(x, y, r + hw));
            if (r > hw) run.push(cw(circle(x, y, r - hw)));
            continue;
          }
          const pts = segPoints(s, k);
          for (let i = 0; i + 1 < pts.length; i++) {
            const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
            const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
            if (!routing && len > maxLen) continue;
            if (len >= 1e-3) {
              const nx = (-dy / len) * hw, ny = (dx / len) * hw;
              run.push(ccw([x1 + nx, y1 + ny, x2 + nx, y2 + ny, x2 - nx, y2 - ny, x1 - nx, y1 - ny]));
            }
          }
          // круглые концы/стыки (как круглая апертура Gerber) — иначе на изломах дорожки щели.
          // Routing скругляет и внутренние стыки дуги: иначе паз теряет площадь.
          const [fx, fy] = pts[0], [lx, ly] = pts[pts.length - 1];
          run.push(circle(fx, fy, hw));
          run.push(circle(lx, ly, hw));
          if (routing && s.type === 'arc') for (const [x, y] of pts.slice(1, -1)) run.push(circle(x, y, hw));
        }
      }
    }
    flush();
    return region;
  };

  // Routing Excellon уже плоттится как stroke реальной ширины инструмента, без
  // быстрых G00-переездов. Flash-отверстия учтены в holes, поэтому pads исключены.
  // Одинаковый winding с кругами важен: иначе перекрытие паза и сверла взаимно
  // погасится по NONZERO. Медь/стволы, как у круглых отверстий, на радиусе 0.95.
  const routeRegion = (scale: number): Contours => routes.flatMap((tree) => layerRegion(tree.filter((o) =>
    o.type === 'size' || (o.type === 'stroke' && Number.isFinite(o.width) && (o.width as number) > 0))
    .map((o) => o.type === 'stroke' ? { ...o, width: (o.width as number) * scale } : o), true, true).map(reverse));
  const routePolys = routeRegion(BARREL_K);
  holePolys.push(...routePolys);
  holeFull.push(...routeRegion(1));

  // треугольный суп слоя: триангуляция контуров (CCW заливки + CW дыры) на высоте z —
  // в wasm (union+ear-clip, быстро); libtess остаётся страховкой на случай отказа
  const tessPositions = (contours: number[][], z: number): Float32Array | null => {
    if (!contours.length) return null;
    const tris = triangulate(contours) ?? tessellate(contours);
    if (tris.length < 6) return null;
    const pos = new Float32Array((tris.length / 2) * 3);
    for (let i = 0, j = 0; i < tris.length; i += 2, j += 3) { pos[j] = tris[i]; pos[j + 1] = tris[i + 1]; pos[j + 2] = z; }
    return pos;
  };
  const addTess = (contours: number[][], z: number, mat: MatKey, role: string, holed?: boolean) => {
    const positions = tessPositions(contours, z);
    if (positions) parts.push({ role, holed, mat, positions });
  };
  // слой с двумя вариантами (сверловка вкл/выкл): дырявый триангулируется честно, а
  // сплошной = дырявый + «пробки» (регион ∩ отверстия) — БЕЗ повторной триангуляции
  // всего региона (на тяжёлой меди это секунды). Без отверстий вариант один (holed
  // не задаём — меш виден при любом состоянии сверловки).
  const addTwoVariants = (solidRegion: Contours, z: number, mat: MatKey, role: string, clipHoles: Contours = holePolys) => {
    if (!solidRegion.length) return;
    if (!clipHoles.length) { addTess(solidRegion, z, mat, role); return; }
    const holed = safeC(() => difference(solidRegion, clipHoles), solidRegion);
    const holedPos = tessPositions(holed, z);
    if (holedPos) parts.push({ role, holed: true, mat, positions: holedPos });
    const caps = safeC(() => intersection(solidRegion, clipHoles), []);
    const capsPos = tessPositions(caps, z);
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
    const tri = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
      if (outline) {
        const x0 = Math.min(x1, x2, x3), y0 = Math.min(y1, y2, y3), xmax = Math.max(x1, x2, x3), ymax = Math.max(y1, y2, y3);
        // Большинство треугольников шелка далеко от края: сохраняем быстрый путь без
        // union тысяч дорожек. Только треугольники около границ/вырезов требуют Clipper.
        if (boardEdges.some((e) => e.x0 <= xmax && e.x1 >= x0 && e.y0 <= ymax && e.y1 >= y0)) {
          const contours = clipToBoard([ccw([x1, y1, x2, y2, x3, y3])]);
          const flat = tessellate(contours);
          for (let i = 0; i < flat.length; i += 2) pos.push(flat[i], flat[i + 1], z);
          return;
        }
        if (!inBoard((x1 + x2 + x3) / 3, (y1 + y2 + y3) / 3)) return;
      }
      pos.push(x1, y1, z, x2, y2, z, x3, y3, z);
    };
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
      const w = (Number.isFinite(st.width) && st.width > 0 ? st.width : 0.12) * k;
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
  // === текстолит: настоящий контур платы со сквозными отверстиями ===
  // Грани — wasm-триангуляция (ExtrudeGeometry уходил в earcut на ~10 секунд при тысячах
  // отверстий), стенки (борта платы и цилиндры отверстий) — квады по рёбрам контуров.
  const withBase = !scope || scope === 'base';
  if (withBase) onProgress?.('3D: текстолит…');
  const plate = (withHoles: boolean): Float32Array => {
    // Difference также обрезает сверловку на краю/снаружи и внутри фрезерного выреза:
    // простая конкатенация превратила бы наружный CW-контур в отдельный диск FR4.
    const contours: Contours = withHoles ? safeC(() => difference(boardRegion, holeFull), boardRegion) : boardRegion;
    const tris = triangulate(contours) ?? tessellate(contours);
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
    if (routePolys.length) {
      // Стенки металлизации — только сохранившиеся границы паза. Difference
      // обрезает их по outline, внутренним вырезам и пересекающимся сверлениям;
      // новые границы самого outline не получают медный борт.
      const cutBoard = safeC(() => difference(boardRegion, holePolys), boardRegion);
      const onRouteEdge = (x: number, y: number): boolean => routePolys.some((c) => {
        for (let i = 0; i < c.length; i += 2) {
          const j = (i + 2) % c.length, dx = c[j] - c[i], dy = c[j + 1] - c[i + 1];
          const len = Math.hypot(dx, dy), dot = (x - c[i]) * dx + (y - c[i + 1]) * dy;
          if (len > 0 && dot >= -1e-5 * len && dot <= len * len + 1e-5 * len &&
              Math.abs((x - c[i]) * dy - (y - c[i + 1]) * dx) <= 1e-5 * len) return true;
        }
        return false;
      });
      const walls: number[] = [], hz = T / 2 * 1.06;
      for (const c of cutBoard) for (let i = 0; i < c.length; i += 2) {
        const j = (i + 2) % c.length, x1 = c[i], y1 = c[i + 1], x2 = c[j], y2 = c[j + 1];
        if (!onRouteEdge((x1 + x2) / 2, (y1 + y2) / 2)) continue;
        walls.push(x1, y1, -hz, x2, y2, -hz, x2, y2, hz,
          x1, y1, -hz, x2, y2, hz, x1, y1, hz);
      }
      if (walls.length) parts.push({ role: 'drill', mat: 'cu', positions: new Float32Array(walls) });
    }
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
    const cuSolid = copper ? clipToBoard(layerRegion(copper)) : [];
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
    // зелёная маска = контур платы МИНУС окна; сверловка пробивает
    // и маску (как в pcb-stackup) — иначе tented-vias выглядят зелёными «затычками»
    if (mask) {
      const green = maskOpen.length ? safeC(() => difference(boardRegion, maskOpen), boardRegion) : boardRegion;
      addTwoVariants(green, z(0.034), 'mask', 'mask' + sd, holeFull);
    }
    // паста/шелк РАЗРЕЖЕНЫ (не покрывают отверстия) → holeCW НЕ добавляем: иначе одинокий
    // контур отверстия по правилу NONZERO сам становится залитым диском (паста в отверстиях!).
    if (silk) {
      addTess(clipToBoard(layerRegion(silk, false)), z(0.05), 'silk', 'silk' + sd);
      const sp = strokePositions(silk, z(0.05));
      if (sp) parts.push({ role: 'silk' + sd, mat: 'silk', positions: sp });
    }
    if (paste) addTess(clipToBoard(layerRegion(paste, false)), z(0.062), 'paste', 'paste' + sd);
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
  const barrels = holes.filter((h) => h.d > 0 && (!outline || inBoard(h.x - cx, h.y - cy)))
    .map((h) => ({ x: h.x - cx, y: h.y - cy, r: (h.d / 2) * BARREL_K }));

  return { parts, barrels, thickness: T, mmW, mmH, cuSolid: cuOut };
}
