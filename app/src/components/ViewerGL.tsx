import { useEffect, useRef, useState } from 'preact/hooks';
import type { BoardGeom } from '../core/boardGeom';
import { assembleBoard, type BuiltBoard } from '../core/buildBoard';
import { translate, translateProgress, type Locale } from '../core/i18n';

/** начальный кадр 2D (продолжение вида SVG-вьювера): смещение центра от центра платы
 *  в мм (y вверх) + высота кадра в мм */
export interface InitView2D { dx: number; dy: number; wMM: number; hMM: number; }

interface Props {
  /** готовая геометрия из воркера (null → ещё считается, показываем progress) */
  geom: BoardGeom | null;
  /** текст прогресса фоновой сборки геометрии */
  progress: string;
  /** видимость слоёв по ролям (copperTop/maskTop/...) — toggle без пересборки */
  enabled: Record<string, boolean>;
  /** 2d — ортографический вид сверху/снизу той же сцены (резко на любом зуме, без перерисовок) */
  mode: '2d' | '3d';
  side: 'top' | 'bottom';
  initView2d?: InitView2D | null;
  onMode: (m: '2d' | '3d') => void;
  onSide: (s: 'top' | 'bottom') => void;
  onExport: () => void;
  exporting?: boolean;
  onError?: (message: string) => void;
  locale: Locale;
}

const BG: Record<string, number> = { graphite: 0x0e1726, white: 0xf2f4f8, gray: 0x808691, black: 0x000000 };

interface GlApi {
  setBg: (c: number) => void;
  setProj: (m: 'persp' | 'ortho') => void;
  setMode: (mode: '2d' | '3d', side: 'top' | 'bottom') => void;
  setXray: (on: boolean) => void;
  syncMeasure: () => void;
  zoomBy: (f: number) => void;
  fit: () => void;
  invalidate: () => void;
  setGeometry: (geom: BoardGeom) => void;
}

interface BoardPoint { bx: number; by: number; wx: number; wz: number; }

// ЕДИНЫЙ WebGL-вьювер (как у JLCPCB): одна сцена из векторной геометрии платы (boardGeom),
// два режима камеры. 3D — орбита (ЛКМ вращ., колесо зум, ПКМ сдвиг), перспектива/орто.
// 2D — ортокамера строго сверху/снизу, вращение выключено, ЛКМ = панорама, зум к курсору:
// пан/зум меняют ТОЛЬКО матрицу камеры → 60 fps, идеальная резкость на любом масштабе,
// ноль перерисовок геометрии (в отличие от SVG, где смена viewBox перерисовывала всё).
// Кадры рисуются ПО ТРЕБОВАНИЮ (движение камеры/смена фона/слоёв) — без нагрузки в простое.
export function ViewerGL({ geom, progress, enabled, mode, side, initView2d, onMode, onSide, onExport, exporting, onError, locale }: Props) {
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) =>
    translate(locale, key, vars);
  const mountRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<GlApi | null>(null);
  const builtRef = useRef<BuiltBoard | null>(null);
  const geomRef = useRef(geom);
  geomRef.current = geom;
  const hasGeometry = geom !== null;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const modeRef = useRef({ mode, side });
  modeRef.current = { mode, side };
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const onModeRef = useRef(onMode);
  onModeRef.current = onMode;
  const onSideRef = useRef(onSide);
  onSideRef.current = onSide;
  const coordHudRef = useRef<HTMLDivElement>(null);
  const measureHudRef = useRef<HTMLDivElement>(null);
  const measureStateRef = useRef<{ a: BoardPoint | null; b: BoardPoint | null; hover: BoardPoint | null }>({ a: null, b: null, hover: null });
  const initViewRef = useRef(initView2d); // только для ПЕРВОГО входа в 2D (продолжение SVG-вида)
  // сохранённые виды per-режим (переключение 2D↔3D не теряет камеру)
  const cam3d = useRef<{ pos: [number, number, number]; tgt: [number, number, number]; zoom: number } | null>(null);
  const cam2d = useRef<{ tgt: [number, number, number]; zoom: number } | null>(null);
  const [status, setStatus] = useState<'building' | 'error' | ''>('building');
  const [statusMsg, setStatusMsg] = useState('');
  const [bg, setBg] = useState<keyof typeof BG>('graphite');
  const bgRef = useRef(bg);
  bgRef.current = bg;
  const [proj, setProj] = useState<'persp' | 'ortho'>('persp');
  const projRef = useRef(proj);
  projRef.current = proj;
  const [xray, setXray] = useState(false);
  const xrayRef = useRef(xray);
  xrayRef.current = xray;
  const [measure, setMeasure] = useState(false);
  const measureRef = useRef(measure);
  measureRef.current = measure;

  useEffect(() => { apiRef.current?.setBg(BG[bg]); }, [bg]);
  useEffect(() => { if (mode === '3d') apiRef.current?.setProj(proj); }, [proj]);
  useEffect(() => { apiRef.current?.setMode(mode, side); }, [mode, side]);
  useEffect(() => { apiRef.current?.setXray(xray); }, [xray]);
  useEffect(() => {
    if (!measure) measureStateRef.current = { a: null, b: null, hover: null };
    apiRef.current?.syncMeasure();
  }, [measure, mode, side, locale]);
  // toggle видимости слоёв — мгновенно, без пересборки сцены
  useEffect(() => { builtRef.current?.setVisible(enabled); apiRef.current?.invalidate(); }, [enabled]);
  useEffect(() => { if (geom) apiRef.current?.setGeometry(geom); }, [geom]);

  useEffect(() => {
    if (!hasGeometry) return;
    let cancelled = false;
    let cleanup = () => {};
    (async () => {
      const mount = mountRef.current;
      if (!mount) return;
      try {
        const THREE = await import('three');
        const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
        if (cancelled) return;
        const initialGeom = geomRef.current;
        if (!initialGeom) return;

        let mmW = initialGeom.mmW || 100;
        let mmH = initialGeom.mmH || 80;
        let diag = Math.hypot(mmW, mmH) || 100;
        let thickness = initialGeom.thickness;

        let built = assembleBoard(THREE, initialGeom);
        if (cancelled) { built.dispose(); return; }
        builtRef.current = built;
        cleanup = () => { built.dispose(); builtRef.current = null; };
        built.setVisible(enabledRef.current); // начальная видимость
        built.setXray(xrayRef.current);

        let cw = mount.clientWidth || 800, ch = mount.clientHeight || 600;
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(BG[bgRef.current]);
        scene.add(built.group);
        // свет «от глаз» (headlight): следует за камерой → одинаковое освещение при вращении,
        // без «бегающего» блеска. Плюс яркий ambient, чтобы плата не была тёмной.
        scene.add(new THREE.AmbientLight(0xffffff, 1.7));
        const head = new THREE.DirectionalLight(0xffffff, 1.25);
        const headTarget = new THREE.Object3D();
        scene.add(head); scene.add(headTarget);
        head.target = headTarget;

        // logarithmicDepthBuffer убирает z-fighting между близкими плоскими слоями (мерцание)
        const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
        const onContextLost = (ev: Event) => {
          ev.preventDefault();
          if (!cancelled) {
            const message = 'WebGL context lost';
            if (onError) onError(message);
            else { setStatus('error'); setStatusMsg(message); }
          }
        };
        renderer.domElement.addEventListener('webglcontextlost', onContextLost);
        cleanup = () => {
          renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
          built.dispose(); builtRef.current = null;
          renderer.dispose(); renderer.domElement.remove(); apiRef.current = null;
        };
        const dpr = Math.min(devicePixelRatio || 1, 2);
        renderer.setPixelRatio(dpr); renderer.setSize(cw, ch);
        mount.appendChild(renderer.domElement);

        // рендер по требованию: кадр рисуется только когда что-то изменилось
        let needs = true;
        const invalidate = () => { needs = true; };

        // === линейка в 2D GL: линия и точки в сцене (двигаются вместе с pan/zoom без дрейфа) ===
        const measureGroup = new THREE.Group();
        const linePositions = new Float32Array(6);
        const lineGeo = new THREE.BufferGeometry();
        lineGeo.setAttribute('position', new THREE.BufferAttribute(linePositions, 3));
        const lineMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, depthTest: false, depthWrite: false, transparent: true, opacity: 0.95 });
        const measureLine = new THREE.Line(lineGeo, lineMat);
        measureLine.renderOrder = 999;
        measureLine.frustumCulled = false;
        const dotGeo = new THREE.CircleGeometry(1, 24);
        dotGeo.rotateX(-Math.PI / 2);
        const dotMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
        const dotA = new THREE.Mesh(dotGeo, dotMat);
        dotA.renderOrder = 1000;
        dotA.frustumCulled = false;
        const dotB = new THREE.Mesh(dotGeo, dotMat);
        dotB.renderOrder = 1000;
        dotB.frustumCulled = false;
        measureGroup.add(measureLine, dotA, dotB);
        measureGroup.visible = false;
        scene.add(measureGroup);

        const FOV = 45, tanHalf = Math.tan(((FOV * Math.PI) / 180) / 2);
        // половина высоты орто-кадра 2D при zoom=1 — плата вписана с полем 5%
        const fitHalfH = () => Math.max(mmH, mmW / (cw / ch)) * 0.525;
        // Запас для перспективы и наклона: diag не гарантирует fit вытянутой платы.
        const fit3dDistance = () => Math.max(mmH, mmW / (cw / ch)) * 0.6 / tanHalf + thickness;
        const fit3dPosition = () => {
          const distance = fit3dDistance();
          return [0, distance * Math.cos(Math.PI / 18), distance * Math.sin(Math.PI / 18)] as const;
        };

        let cam: import('three').PerspectiveCamera | import('three').OrthographicCamera =
          new THREE.PerspectiveCamera(FOV, cw / ch, 0.05, diag * 40);
        let controls: import('three/addons/controls/OrbitControls.js').OrbitControls<
          import('three').PerspectiveCamera | import('three').OrthographicCamera
        > = new OrbitControls(cam, renderer.domElement);
        let curMode: '2d' | '3d' = '3d';

        const tune3d = () => {
          controls.enableRotate = true; controls.zoomToCursor = false;
          controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
          controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
          controls.enableDamping = true; controls.dampingFactor = 0.08;
          controls.minDistance = Math.max(thickness * 1.5, diag * 0.015);
          controls.maxDistance = diag * 12; controls.minZoom = 0.15; controls.maxZoom = 600;
        };
        // 2D: без вращения, ЛКМ = панорама, зум к курсору, масштаб без «дна» и «потолка» в разумных пределах
        const tune2d = () => {
          controls.enableRotate = false; controls.zoomToCursor = true;
          controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
          controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
          controls.enableDamping = true; controls.dampingFactor = 0.08;
          controls.minZoom = 0.15; controls.maxZoom = 20000;
        };

        const saveCam = () => {
          if (curMode === '3d') {
            cam3d.current = {
              pos: [cam.position.x, cam.position.y, cam.position.z],
              tgt: [controls.target.x, controls.target.y, controls.target.z],
              zoom: cam.zoom ?? 1,
            };
          } else {
            cam2d.current = { tgt: [controls.target.x, controls.target.y, controls.target.z], zoom: cam.zoom ?? 1 };
          }
        };

        const swapControls = (nextCam: typeof cam) => {
          controls.removeEventListener('change', saveCam);
          controls.removeEventListener('change', invalidate);
          controls.dispose();
          cam = nextCam;
          controls = new OrbitControls(cam, renderer.domElement);
          controls.addEventListener('change', saveCam);
          controls.addEventListener('change', invalidate);
        };

        const makeOrtho3d = (pos: import('three').Vector3, target: import('three').Vector3, aspect: number) => {
          const hh = Math.max(pos.distanceTo(target) * tanHalf, 0.01);
          return new THREE.OrthographicCamera(-hh * aspect, hh * aspect, hh, -hh, -diag * 40, diag * 40);
        };

        // перспектива/орто в 3D-режиме (сохранением точки взгляда)
        const swapProj = (m: 'persp' | 'ortho') => {
          if (curMode !== '3d') return;
          const pos = cam.position.clone(), target = controls.target.clone();
          const aspect = cw / ch;
          const next: typeof cam = m === 'ortho'
            ? makeOrtho3d(pos, target, aspect)
            : new THREE.PerspectiveCamera(FOV, aspect, 0.05, diag * 40);
          next.position.copy(pos); next.updateProjectionMatrix();
          swapControls(next); tune3d();
          controls.target.copy(target); controls.update();
          invalidate();
        };

        const updateMeasureDotScale = () => {
          if (!measureGroup.visible || !(cam as import('three').OrthographicCamera).isOrthographicCamera) return;
          const o = cam as import('three').OrthographicCamera;
          const worldPerPx = ((o.top - o.bottom) / (o.zoom || 1)) / Math.max(ch, 1);
          const r = Math.max(worldPerPx * 5, 1e-4);
          dotA.scale.set(r, 1, r);
          dotB.scale.set(r, 1, r);
        };

        const syncMeasure = () => {
          const st = measureStateRef.current;
          const active = curMode === '2d' && measureRef.current;
          const hud = measureHudRef.current;
          const unit = translate(localeRef.current, 'viewer.unitMm');
          if (!active) {
            measureGroup.visible = false;
            if (hud) { hud.style.display = 'none'; hud.textContent = ''; }
            if (curMode !== '2d' && coordHudRef.current) coordHudRef.current.style.opacity = '0';
            invalidate();
            return;
          }
          const y = (modeRef.current.side === 'top' ? 1 : -1) * (thickness / 2 + 0.5);
          const end = st.b ?? st.hover;
          measureGroup.visible = true;
          if (st.a) {
            dotA.visible = true;
            dotA.position.set(st.a.wx, y, st.a.wz);
          } else dotA.visible = false;
          if (st.a && end) {
            dotB.visible = true;
            dotB.position.set(end.wx, y, end.wz);
            linePositions[0] = st.a.wx; linePositions[1] = y; linePositions[2] = st.a.wz;
            linePositions[3] = end.wx; linePositions[4] = y; linePositions[5] = end.wz;
            (lineGeo.attributes.position as import('three').BufferAttribute).needsUpdate = true;
            measureLine.visible = true;
          } else {
            dotB.visible = false;
            measureLine.visible = false;
          }
          updateMeasureDotScale();
          if (hud) {
            hud.style.display = 'block';
            if (!st.a) {
              hud.textContent = translate(localeRef.current, 'viewer.measurePickA');
            } else if (!end) {
              hud.textContent = translate(localeRef.current, 'viewer.measurePickB');
            } else {
              const dx = end.bx - st.a.bx;
              const dy = end.by - st.a.by;
              const dist = Math.hypot(dx, dy);
              hud.textContent = `L: ${dist.toFixed(2)} ${unit}  ΔX: ${dx.toFixed(2)}  ΔY: ${dy.toFixed(2)}`;
            }
          }
          invalidate();
        };

        // переключение режима камеры 2D↔3D / смена стороны в 2D
        const setMode = (m: '2d' | '3d', sd: 'top' | 'bottom') => {
          const aspect = cw / ch;
          if (m === '3d') {
            if (curMode === '3d') return;
            curMode = '3d';
            const pos = cam3d.current ? new THREE.Vector3(...cam3d.current.pos) : new THREE.Vector3(...fit3dPosition());
            const tgt = cam3d.current ? new THREE.Vector3(...cam3d.current.tgt) : new THREE.Vector3(0, 0, 0);
            const next: typeof cam = projRef.current === 'ortho'
              ? makeOrtho3d(pos, tgt, aspect)
              : new THREE.PerspectiveCamera(FOV, aspect, 0.05, diag * 40);
            // по умолчанию — вид СВЕРХУ (почти как 2D), лёгкий наклон ~10° чтобы читался объём
            next.position.copy(pos);
            if (cam3d.current) next.zoom = cam3d.current.zoom;
            next.updateProjectionMatrix();
            swapControls(next); tune3d();
            controls.target.copy(tgt);
            controls.update(); syncMeasure();
            return;
          }
          // 2D: ортокамера строго сверху (низ — снизу, зеркальность вида получается сама собой)
          const wasMode = curMode;
          curMode = '2d';
          const hh = fitHalfH();
          const next = new THREE.OrthographicCamera(-hh * aspect, hh * aspect, hh, -hh, -diag * 40, diag * 40);
          next.up.set(0, 0, -1); // «север» экрана = дальний край платы (y платы вверх)
          let tgt = new THREE.Vector3(0, 0, 0);
          let zoom = 1;
          if (wasMode === '2d' || cam2d.current) {
            // тот же кадр (смена стороны/возврат из 3D): цель и зум сохраняются
            if (cam2d.current) { tgt = new THREE.Vector3(...cam2d.current.tgt); zoom = cam2d.current.zoom; }
          } else if (initViewRef.current) {
            // первый вход: продолжить кадр SVG-вьювера (без скачка вида при подмене)
            const iv = initViewRef.current;
            tgt = new THREE.Vector3(iv.dx, 0, -iv.dy); // мм платы (y вверх) → мир (group повёрнут на -90° по X)
            const homeView = Math.abs(iv.dx) < 1e-4 && Math.abs(iv.dy) < 1e-4
              && Math.abs(iv.wMM - mmW) < 1e-4 && Math.abs(iv.hMM - mmH) < 1e-4;
            const visibleHeight = Math.max(iv.hMM, iv.wMM / aspect, 0.01) * (homeView ? 1.05 : 1);
            zoom = Math.max(0.15, Math.min(20000, (hh * 2) / visibleHeight));
          }
          initViewRef.current = null;
          tgt.y = 0;
          next.position.set(tgt.x, sd === 'top' ? diag : -diag, tgt.z);
          next.zoom = zoom; next.updateProjectionMatrix();
          swapControls(next); tune2d();
          controls.target.copy(tgt);
          controls.update(); saveCam(); syncMeasure();
        };

        const zoomBy = (f: number) => {
          cam.zoom = Math.max(controls.minZoom, Math.min(controls.maxZoom, cam.zoom * f));
          cam.updateProjectionMatrix(); saveCam(); invalidate();
        };
        const fit = () => {
          if (curMode === '2d') {
            controls.target.set(0, 0, 0);
            cam.position.set(0, modeRef.current.side === 'top' ? diag : -diag, 0);
            cam.zoom = 1; cam.updateProjectionMatrix();
          } else {
            controls.target.set(0, 0, 0);
            cam.position.set(...fit3dPosition());
            if ((cam as import('three').OrthographicCamera).isOrthographicCamera) {
              const o = cam as import('three').OrthographicCamera;
              const hh = Math.max(mmH, mmW / (cw / ch)) * 0.6;
              o.left = -hh * cw / ch; o.right = hh * cw / ch; o.top = hh; o.bottom = -hh;
            }
            cam.zoom = 1; cam.updateProjectionMatrix();
          }
          controls.update(); saveCam(); invalidate();
        };

        controls.addEventListener('change', saveCam);
        controls.addEventListener('change', invalidate);
        tune3d();
        // стартовый режим — какой запрошен снаружи
        if (modeRef.current.mode === '2d') setMode('2d', modeRef.current.side);
        else {
          const pos = cam3d.current ? new THREE.Vector3(...cam3d.current.pos) : new THREE.Vector3(...fit3dPosition());
          const tgt = cam3d.current ? new THREE.Vector3(...cam3d.current.tgt) : new THREE.Vector3(0, 0, 0);
          if (projRef.current === 'ortho') {
            const next = makeOrtho3d(pos, tgt, cw / ch);
            next.position.copy(pos);
            if (cam3d.current) next.zoom = cam3d.current.zoom;
            next.updateProjectionMatrix();
            swapControls(next); tune3d();
            controls.target.copy(tgt); controls.update();
          } else {
            cam.position.copy(pos);
            controls.target.copy(tgt);
            if (cam3d.current) cam.zoom = cam3d.current.zoom;
            cam.updateProjectionMatrix(); controls.update();
          }
        }

        apiRef.current = {
          setBg: (c) => { scene.background = new THREE.Color(c); invalidate(); },
          setProj: swapProj, setMode,
          setXray: (on) => { built.setXray(on); invalidate(); },
          syncMeasure, zoomBy, fit, invalidate,
          setGeometry: (next) => {
            try {
              const replacement = assembleBoard(THREE, next);
              mmW = next.mmW || 100;
              mmH = next.mmH || 80;
              diag = Math.hypot(mmW, mmH) || 100;
              thickness = next.thickness;
              replacement.setVisible(enabledRef.current);
              replacement.setXray(xrayRef.current);
              scene.remove(built.group); built.dispose();
              built = replacement; builtRef.current = built;
              scene.add(built.group); syncMeasure();
            } catch (e) {
              const message = e instanceof Error ? e.message : String(e);
              if (onError) onError(message);
              else { setStatus('error'); setStatusMsg(message); }
            }
          },
        };
        setStatus('');
        setStatusMsg('');
        syncMeasure();

        // === XY координаты под курсором + клик-клик линейка в 2D GL (без React re-render на mousemove) ===
        const raycaster = new THREE.Raycaster();
        const boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
        const planeHit = new THREE.Vector3();
        const ndc = new THREE.Vector2();
        const unprojectToBoard = (clientX: number, clientY: number): BoardPoint | null => {
          if (curMode !== '2d') return null;
          const r = renderer.domElement.getBoundingClientRect();
          if (!r.width || !r.height) return null;
          ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
          raycaster.setFromCamera(ndc, cam);
          if (!raycaster.ray.intersectPlane(boardPlane, planeHit)) return null;
          return { wx: planeHit.x, wz: planeHit.z, bx: planeHit.x + mmW / 2, by: -planeHit.z + mmH / 2 };
        };
        let downInfo: { x: number; y: number; id: number } | null = null;
        const onPointerDown = (e: PointerEvent) => {
          if (e.button !== 0) { downInfo = null; return; }
          downInfo = { x: e.clientX, y: e.clientY, id: e.pointerId };
        };
        const onPointerMove = (e: PointerEvent) => {
          const hud = coordHudRef.current;
          if (curMode !== '2d') { if (hud) hud.style.opacity = '0'; return; }
          const pt = unprojectToBoard(e.clientX, e.clientY);
          if (!pt) return;
          if (hud) {
            const unit = translate(localeRef.current, 'viewer.unitMm');
            hud.textContent = `X: ${pt.bx.toFixed(2)}  Y: ${pt.by.toFixed(2)} ${unit}`;
            hud.style.opacity = '1';
          }
          if (measureRef.current) {
            const st = measureStateRef.current;
            if (st.a && !st.b) { st.hover = pt; syncMeasure(); }
          }
        };
        const onPointerUp = (e: PointerEvent) => {
          const prev = downInfo;
          downInfo = null;
          if (!prev || prev.id !== e.pointerId || !measureRef.current || curMode !== '2d') return;
          if (Math.hypot(e.clientX - prev.x, e.clientY - prev.y) >= 5) return;
          const pt = unprojectToBoard(e.clientX, e.clientY);
          if (!pt) return;
          const st = measureStateRef.current;
          if (!st.a || (st.a && st.b)) { st.a = pt; st.b = null; st.hover = pt; }
          else { st.b = pt; st.hover = null; }
          syncMeasure();
        };
        const onPointerLeave = () => {
          if (coordHudRef.current) coordHudRef.current.style.opacity = '0';
          const st = measureStateRef.current;
          if (measureRef.current && st.a && !st.b && st.hover) { st.hover = null; syncMeasure(); }
        };
        const onKeyDown = (e: KeyboardEvent) => {
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          const tag = (e.target as HTMLElement | null)?.tagName;
          if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || (e.target as HTMLElement | null)?.isContentEditable) return;
          const k = e.key.toLowerCase();
          if (k === 'f') { e.preventDefault(); fit(); }
          else if (k === 't') { onSideRef.current('top'); }
          else if (k === 'b') { onSideRef.current('bottom'); }
          else if (k === '2') { onModeRef.current('2d'); }
          else if (k === '3') { onModeRef.current('3d'); }
          else if (k === 'm' && curMode === '2d') { setMeasure((v) => !v); }
          else if (k === 'x' && curMode === '3d') { setXray((v) => !v); }
          else if (e.key === 'Escape' && measureRef.current) { setMeasure(false); }
        };
        renderer.domElement.addEventListener('pointerdown', onPointerDown);
        renderer.domElement.addEventListener('pointermove', onPointerMove);
        renderer.domElement.addEventListener('pointerup', onPointerUp);
        renderer.domElement.addEventListener('pointerleave', onPointerLeave);
        window.addEventListener('keydown', onKeyDown);

        let raf = 0;
        const loop = () => {
          raf = requestAnimationFrame(loop);
          const moved = controls.update(); // true пока идёт damping/жест
          if (!needs && !moved) return; // простой → кадр не рисуем (GPU отдыхает)
          needs = false;
          updateMeasureDotScale();
          head.position.copy(cam.position); // свет всегда со стороны камеры
          headTarget.position.copy(controls.target); headTarget.updateMatrixWorld();
          renderer.render(scene, cam);
        };
        const onResize = () => {
          if (!mount.clientWidth || !mount.clientHeight) return; // скрытый контейнер → aspect NaN
          cw = mount.clientWidth; ch = mount.clientHeight; const aspect = cw / ch;
          if ((cam as import('three').OrthographicCamera).isOrthographicCamera) {
            const o = cam as import('three').OrthographicCamera;
            const hh = curMode === '2d' ? fitHalfH() : (o.top - o.bottom) / 2;
            o.top = hh; o.bottom = -hh; o.left = -hh * aspect; o.right = hh * aspect; o.updateProjectionMatrix();
          } else { (cam as import('three').PerspectiveCamera).aspect = aspect; (cam as import('three').PerspectiveCamera).updateProjectionMatrix(); }
          renderer.setSize(cw, ch);
          updateMeasureDotScale();
          invalidate();
        };
        const ro = new ResizeObserver(onResize); ro.observe(mount);

        cleanup = () => {
          cancelAnimationFrame(raf); ro.disconnect();
          renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
          renderer.domElement.removeEventListener('pointerdown', onPointerDown);
          renderer.domElement.removeEventListener('pointermove', onPointerMove);
          renderer.domElement.removeEventListener('pointerup', onPointerUp);
          renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
          window.removeEventListener('keydown', onKeyDown);
          controls.removeEventListener('change', saveCam);
          controls.removeEventListener('change', invalidate);
          controls.dispose();
          lineGeo.dispose(); lineMat.dispose(); dotGeo.dispose(); dotMat.dispose();
          built.dispose(); builtRef.current = null;
          renderer.dispose(); renderer.domElement.remove(); apiRef.current = null;
        };
        loop(); // cleanup уже готов даже при ошибке первого render
      } catch (e) {
        cleanup();
        if (!cancelled) {
          const message = e instanceof Error ? e.message : String(e);
          if (onError) onError(message);
          else { setStatus('error'); setStatusMsg(message); }
        }
      }
    })();
    return () => { cancelled = true; cleanup(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasGeometry]); // смена отверстий заменяет меши, сохраняя canvas, камеру и controls

  const overlay = progress
    ? translateProgress(progress, locale)
    : !geom
      ? t('viewer.building3dGeom')
      : status === 'building'
        ? t('viewer.building3d')
        : status === 'error'
          ? t('viewer.error3d', { error: statusMsg })
          : '';
  return (
    <>
      <div class="viewer-toolbar" title={t('viewer.shortcutsTitle')}>
        {mode === '2d' ? (
          <>
            <div class="seg">
              <button class={side === 'top' ? 'on' : ''} onClick={() => onSide('top')}>{t('viewer.top')}</button>
              <button class={side === 'bottom' ? 'on' : ''} onClick={() => onSide('bottom')}>{t('viewer.bottom')}</button>
            </div>
            <button title={t('viewer.to3dTitle')} onClick={() => onMode('3d')}>{t('viewer.to3d')}</button>
            <button title={t('viewer.zoomOut')} onClick={() => apiRef.current?.zoomBy(1 / 1.4)}>−</button>
            <button title={t('viewer.zoomIn')} onClick={() => apiRef.current?.zoomBy(1.4)}>+</button>
            <button title={t('viewer.fit')} onClick={() => apiRef.current?.fit()}>⤢</button>
            <button class={measure ? 'on' : ''} title={t('viewer.measureTitle')} aria-label={t('viewer.measure')} aria-pressed={measure} onClick={() => setMeasure((v) => !v)}>📏</button>
            <button title={t('viewer.exportPngTitle')} disabled={exporting} onClick={onExport}>{exporting ? t('viewer.exportingPng') : t('viewer.exportPng')}</button>
          </>
        ) : (
          <>
            <button title={t('viewer.to2dTitle')} onClick={() => onMode('2d')}>{t('viewer.to2d')}</button>
            <div class="seg" title={t('viewer.projTitle')}>
              <button class={proj === 'persp' ? 'on' : ''} onClick={() => setProj('persp')}>{t('viewer.persp')}</button>
              <button class={proj === 'ortho' ? 'on' : ''} onClick={() => setProj('ortho')}>{t('viewer.ortho')}</button>
            </div>
            <button class={xray ? 'on' : ''} title={t('viewer.xrayTitle')} aria-pressed={xray} onClick={() => setXray((v) => !v)}>{t('viewer.xray')}</button>
          </>
        )}
        <div class="seg" title={t('viewer.bgTitle')}>
          <button class={bg === 'graphite' ? 'on' : ''} onClick={() => setBg('graphite')}>{t('viewer.bgGraphite')}</button>
          <button class={bg === 'white' ? 'on' : ''} onClick={() => setBg('white')}>{t('viewer.bgWhite')}</button>
          <button class={bg === 'gray' ? 'on' : ''} onClick={() => setBg('gray')}>{t('viewer.bgGray')}</button>
          <button class={bg === 'black' ? 'on' : ''} onClick={() => setBg('black')}>{t('viewer.bgBlack')}</button>
        </div>
      </div>
      <div ref={mountRef} class={`viewer-gl-stage${mode === '2d' && measure ? ' measuring' : ''}`} />
      <div class="viewer-hud">
        <div ref={coordHudRef} class="hud-chip" style="opacity:0" />
        <div ref={measureHudRef} class="hud-chip hud-measure" style="display:none" />
      </div>
      {overlay && <div class="overlay-msg viewer-loading"><div class="spinner" /><div>{overlay}</div></div>}
    </>
  );
}
