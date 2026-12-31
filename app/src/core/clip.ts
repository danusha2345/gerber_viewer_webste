// Булевы операции над плоскими контурами ([x0,y0,x1,y1,...] в мм) через Clipper2-WASM
// (настоящий C++ Clipper2: целочисленный движок Vatti — устойчивый и на порядки быстрее
// martinez/polygon-clipping, на котором 6-слойные платы считались десятки секунд и падали
// в SweepLine; чистый TS-порт clipper2-js тоже отпал — считал одну плату дольше 9 минут).
// Контуры ОРИЕНТИРОВАННЫЕ: дырки противоположны внешним (правило NONZERO) — ровно то,
// что принимает libtess-тесселяция, поэтому вложенность (MultiPolygon) не нужна:
// и вход, и выход — просто список колец.
//
// WASM инициализируется асинхронно: перед первым использованием вызвать await initClip()
// (см. doBuild3d в pcb.worker.ts); сами операции после этого синхронные.
import Clipper2ZFactory from 'clipper2-wasm/dist/es/clipper2z.js';
// адрес .wasm-бинаря: Vite отдаёт как ассет; в Node-тестах esbuild-плагин подставляет путь
import wasmUrl from 'clipper2-wasm/dist/es/clipper2z.wasm?url';

export type Contours = number[][];

// точность: 5 знаков после запятой (сетка 10 нм) — выше любой апертуры
const PRECISION = 5;

interface PathD { assign(a: Float64Array): void; view(): Float64Array; size(): number; delete(): void; }
interface PathsD { push_back(p: PathD): void; get(i: number): PathD; size(): number; delete(): void; }
interface ClipModule {
  PathD: new () => PathD;
  PathsD: new () => PathsD;
  FillRule: { NonZero: unknown };
  TriangulateResult: { Success: unknown };
  UnionSelfD(s: PathsD, f: unknown, precision: number): PathsD;
  DifferenceD(s: PathsD, c: PathsD, f: unknown, precision: number): PathsD;
  IntersectD(s: PathsD, c: PathsD, f: unknown, precision: number): PathsD;
  SimplifyPathsD(p: PathsD, epsilon: number, isClosedPath: boolean): PathsD;
  TriangulateD(p: PathsD, decimalPlaces: number, useDelaunay: boolean): { result: unknown; solution: PathsD };
}

// ДВА независимых wasm-инстанса: булевы операции (стабильные) и триангулятор (может
// кинуть C++-исключение → abort() эмскриптена, после которого инстанс в неопределённом
// состоянии). Изоляция не даёт упавшей триангуляции отравить булевы операции; мёртвый
// инстанс пересоздаётся при следующем initClip() (каждый build3d).
let M: ClipModule | null = null; // булевы операции
let MT: ClipModule | null = null; // триангуляция
let deadM = false;
let deadT = false;

const factory = (): Promise<ClipModule> =>
  (Clipper2ZFactory as (o?: Record<string, unknown>) => Promise<unknown>)({
    locateFile: () => wasmUrl,
  }) as Promise<ClipModule>;

export async function initClip(): Promise<void> {
  if (!M || deadM) { M = await factory(); deadM = false; }
  if (!MT || deadT) { MT = await factory(); deadT = false; }
}

const mod = (): ClipModule => {
  if (deadM) throw new Error('clip.ts: wasm-модуль аварийно остановлен (перезапуск при следующем построении)');
  if (!M) throw new Error('clip.ts: initClip() не вызван до булевых операций');
  return M;
};

const isAbort = (e: unknown): boolean =>
  e instanceof Error && (e.constructor.name === 'RuntimeError' || /[Aa]bort/.test(e.message));

// переиспользуемый буфер под (x,y,z)-триплеты — снижает нагрузку на GC в toPaths()
let scratchBuf = new Float64Array(1024 * 3);

// PathD хранит точки триплетами (x,y,z) в куче wasm — заливаем одним assign() без
// пообъектного маршалинга (миллионы точек на тяжёлых платах)
function toPaths(m: ClipModule, contours: Contours): PathsD {
  const ps = new m.PathsD();
  try {
    for (const c of contours) {
      const n = c.length >> 1;
      if (n < 3) continue;
      const need = n * 3;
      if (scratchBuf.length < need) {
        let cap = scratchBuf.length || 1024;
        while (cap < need) cap *= 2;
        scratchBuf = new Float64Array(cap);
      }
      const arr = need === scratchBuf.length ? scratchBuf : scratchBuf.subarray(0, need);
      for (let i = 0; i < n; i++) {
        arr[i * 3] = c[i * 2];
        arr[i * 3 + 1] = c[i * 2 + 1];
        arr[i * 3 + 2] = 0;
      }
      const p = new m.PathD();
      try {
        p.assign(arr);
        ps.push_back(p); // push_back копирует — временный wrapper освобождаем
      } finally {
        p.delete();
      }
    }
    return ps;
  } catch (e) {
    ps.delete();
    throw e;
  }
}

function fromPaths(paths: PathsD): Contours {
  const out: Contours = [];
  const np = paths.size();
  for (let i = 0; i < np; i++) {
    const p = paths.get(i); // копия — удаляем после чтения
    try {
      const v = p.view();
      const n = v.length / 3;
      if (n >= 3) {
        const c = new Array<number>(n * 2);
        for (let j = 0; j < n; j++) { c[j * 2] = v[j * 3]; c[j * 2 + 1] = v[j * 3 + 1]; }
        out.push(c);
      }
    } finally {
      p.delete();
    }
  }
  return out;
}

// abort внутри операции → пометить инстанс мёртвым и пробросить (вызывающие в boardGeom
// обёрнуты в safeC-фолбэки)
function guardM<T>(op: () => T): T {
  try { return op(); } catch (e) { if (isAbort(e)) deadM = true; throw e; }
}

function unionRaw(m: ClipModule, subject: Contours, eps = 0): Contours {
  let s: PathsD | null = null;
  let r: PathsD | null = null;
  try {
    s = toPaths(m, subject);
    r = m.UnionSelfD(s, m.FillRule.NonZero, PRECISION);
    if (eps > 0) { const sim = m.SimplifyPathsD(r, eps, true); r.delete(); r = sim; }
    return fromPaths(r);
  } finally {
    r?.delete();
    s?.delete();
  }
}

const SPATIAL_UNION_THRESHOLD = 4096;
const SPATIAL_UNION_GRID = 8;

/** eps > 0 → RDP-упрощение результата: последующие булевы операции/триангуляция работают
 *  на кратно меньшем числе точек. Возможные самопересечения от RDP булевым операциям не
 *  страшны (NONZERO), а перед триангуляцией их вычищает triangulate().
 *  Для больших чисто-положительных наборов (без CW-дыр) используется 8×8 пространственное
 *  разбиение (A∪B)∪(C∪D) ≡ A∪B∪C∪D — в 2.5–5× быстрее одного UnionSelfD на тяжёлых платах. */
export function union(subject: Contours, eps = 0): Contours {
  if (!subject.length) return [];
  const m = mod();
  return guardM(() => {
    if (subject.length < SPATIAL_UNION_THRESHOLD || hasHoleContour(subject)) {
      return unionRaw(m, subject, eps);
    }
    const n = subject.length;
    const bx = new Float64Array(n * 4);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const c = subject[i];
      let x0 = c[0], y0 = c[1], x1 = c[0], y1 = c[1];
      for (let j = 2; j < c.length; j += 2) {
        const x = c[j], y = c[j + 1];
        if (x < x0) x0 = x; else if (x > x1) x1 = x;
        if (y < y0) y0 = y; else if (y > y1) y1 = y;
      }
      const o = i * 4;
      bx[o] = x0; bx[o + 1] = y0; bx[o + 2] = x1; bx[o + 3] = y1;
      if (x0 < minX) minX = x0;
      if (y0 < minY) minY = y0;
      if (x1 > maxX) maxX = x1;
      if (y1 > maxY) maxY = y1;
    }
    const G = SPATIAL_UNION_GRID;
    const w = (maxX - minX) / G || 1;
    const h = (maxY - minY) / G || 1;
    const buckets: Contours[] = Array.from({ length: G * G }, () => []);
    const merged: Contours = [];
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const x0 = bx[o], y0 = bx[o + 1], x1 = bx[o + 2], y1 = bx[o + 3];
      if (x1 - x0 > w || y1 - y0 > h) { merged.push(subject[i]); continue; }
      const gx = Math.min(G - 1, Math.max(0, Math.floor(((x0 + x1) * 0.5 - minX) / w)));
      const gy = Math.min(G - 1, Math.max(0, Math.floor(((y0 + y1) * 0.5 - minY) / h)));
      buckets[gy * G + gx].push(subject[i]);
    }
    for (const b of buckets) {
      if (!b.length) continue;
      if (b.length === 1) { merged.push(b[0]); continue; }
      const u = unionRaw(m, b);
      for (let i = 0; i < u.length; i++) merged.push(u[i]);
    }
    return unionRaw(m, merged, eps);
  });
}

export function difference(subject: Contours, clip: Contours): Contours {
  if (!subject.length) return [];
  if (!clip.length) return subject;
  const m = mod();
  return guardM(() => {
    let s: PathsD | null = null;
    let c: PathsD | null = null;
    let r: PathsD | null = null;
    try {
      s = toPaths(m, subject);
      c = toPaths(m, clip);
      r = m.DifferenceD(s, c, m.FillRule.NonZero, PRECISION);
      return fromPaths(r);
    } finally {
      r?.delete();
      c?.delete();
      s?.delete();
    }
  });
}

export function intersection(subject: Contours, clip: Contours): Contours {
  if (!subject.length || !clip.length) return [];
  const m = mod();
  return guardM(() => {
    let s: PathsD | null = null;
    let c: PathsD | null = null;
    let r: PathsD | null = null;
    try {
      s = toPaths(m, subject);
      c = toPaths(m, clip);
      r = m.IntersectD(s, c, m.FillRule.NonZero, PRECISION);
      return fromPaths(r);
    } finally {
      r?.delete();
      c?.delete();
      s?.delete();
    }
  });
}

function hasHoleContour(contours: Contours): boolean {
  for (const c of contours) {
    const n = c.length;
    if (n < 6) continue;
    let acc = 0;
    for (let i = 0; i < n; i += 2) {
      const j = i + 2 < n ? i + 2 : 0;
      acc += c[i] * c[j + 1] - c[j] * c[i + 1];
    }
    if (acc < 0) return true;
  }
  return false;
}

/** Триангуляция контуров ЦЕЛИКОМ в wasm (на порядок быстрее libtess):
 *  union NONZERO (нормализует перекрытия/полярность как libtess И вычищает почти-
 *  вырожденные фичи, на которых триангулятор кидает C++-исключение) → ушная триангуляция.
 *  БЕЗ RDP-упрощения: SimplifyPathsD(eps=CHORD) схлопывал мелкие кольца-окна маски
 *  (стрелка хорды ~ eps) — окна над via исчезали, маска «заливала» их.
 *  ВАЛИДАЦИЯ ПЛОЩАДИ: TriangulateD на некоторых конфигурациях МОЛЧА теряет мелкие
 *  дыры (возвращает Success, но заливает окна). Сумма |треугольников| обязана сойтись
 *  с площадью региона — иначе фолбэк libtess.
 *  Регионы с отверстиями идут сразу в libtess (проверяем до маршалинга в WASM, чтобы не
 *  тратить UnionSelfD впустую на тяжёлых масках/меди): на сложных масках WASM TriangulateD
 *  аварийно останавливается, а GLU сохраняет вложенную топологию.
 *  Выход — плоские пары [x1,y1,x2,y2,x3,y3,...] как у tessellate(); null → фолбэк libtess. */
export function triangulate(contours: Contours): number[] | null {
  if (!contours.length || deadT || !MT) return null;
  // быстрый JS-префильтр: регионы с отверстиями всё равно уходят в libtess
  if (hasHoleContour(contours)) return null;
  const m = MT;
  let tr: { result: unknown; solution: PathsD };
  let regionArea = 0;
  let hasHoles = false;
  try {
    let s: PathsD | null = null;
    let paths: PathsD | null = null;
    try {
      s = toPaths(m, contours);
      paths = m.UnionSelfD(s, m.FillRule.NonZero, PRECISION);
      s.delete();
      s = null;
      // площадь региона (дыры со знаком минус) — эталон для проверки триангуляции
      const np = paths.size();
      for (let i = 0; i < np; i++) {
        const p = paths.get(i);
        try {
          const v = p.view();
          const n = v.length / 3;
          let acc = 0;
          for (let j = 0; j < n; j++) { const jj = (j + 1) % n; acc += v[j * 3] * v[jj * 3 + 1] - v[jj * 3] * v[j * 3 + 1]; }
          regionArea += acc / 2;
          if (acc < 0) hasHoles = true;
        } finally {
          p.delete();
        }
      }
      if (hasHoles) return null;
      tr = m.TriangulateD(paths, PRECISION, false);
    } finally {
      paths?.delete();
      s?.delete();
    }
  } catch (e) {
    if (isAbort(e)) deadT = true; // инстанс триангулятора мёртв до следующего initClip()
    console.warn('clip.triangulate: сбой wasm-триангуляции, фолбэк libtess', e);
    return null;
  }
  const sol = tr.solution;
  let out: number[];
  let o = 0;
  let triArea = 0;
  try {
    if (tr.result !== m.TriangulateResult.Success) {
      return null; // напр. PathsIntersect — молча уходим на libtess
    }
    const nt = sol.size();
    out = new Array<number>(nt * 6);
    for (let i = 0; i < nt; i++) {
      const p = sol.get(i); // копия — удаляем после чтения
      try {
        const v = p.view(); // (x,y,z)×3
        if (v.length >= 9) {
          out[o] = v[0]; out[o + 1] = v[1]; out[o + 2] = v[3];
          out[o + 3] = v[4]; out[o + 4] = v[6]; out[o + 5] = v[7];
          triArea += Math.abs((v[3] - v[0]) * (v[7] - v[1]) - (v[6] - v[0]) * (v[4] - v[1])) / 2;
          o += 6;
        }
      } finally {
        p.delete();
      }
    }
  } finally {
    sol.delete();
  }
  const want = Math.abs(regionArea);
  if (Math.abs(triArea - want) > Math.max(1e-6, want * 1e-3)) {
    console.warn(`clip.triangulate: триангулятор потерял дыры (S=${triArea.toFixed(2)} вместо ${want.toFixed(2)}) — фолбэк libtess`);
    return null;
  }
  out.length = o;
  return out;
}
