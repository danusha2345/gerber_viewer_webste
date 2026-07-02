import { useEffect, useRef, useState } from 'preact/hooks';
import type { Plot3DData } from '../core/plot3d';
import { buildBoard, type BuiltBoard } from '../core/buildBoard';

interface Props {
  plot3d: Plot3DData | null;
  holes: { x: number; y: number; d: number }[];
  viewBox: [number, number, number, number] | null;
  units: 'mm' | 'in';
  /** видимость слоёв по ролям (copperTop/maskTop/...) — toggle без пересборки */
  enabled: Record<string, boolean>;
  on2D: () => void;
}

const BG: Record<string, number> = { graphite: 0x0e1726, white: 0xf2f4f8, gray: 0x808691, black: 0x000000 };

// ВЕКТОРНЫЙ 3D-просмотр (как JLCPCB): геометрия из плоттера — текстолит со сквозными отверстиями,
// зелёная маска, золотые площадки, белый шелк, медные стволы. Чётко на любом зуме (нет текстур).
// Мышь: ЛКМ вращ., колесо зум, ПКМ сдвиг. Проекция перспектива/орто, фон на выбор.
export function Viewer3D({ plot3d, holes, viewBox, units, enabled, on2D }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<{ setBg: (c: number) => void; setProj: (m: 'persp' | 'ortho') => void } | null>(null);
  const builtRef = useRef<BuiltBoard | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const camState = useRef<{ pos: [number, number, number]; tgt: [number, number, number]; zoom: number } | null>(null);
  const [status, setStatus] = useState('Построение 3D…');
  const [bg, setBg] = useState<keyof typeof BG>('graphite');
  const [proj, setProj] = useState<'persp' | 'ortho'>('persp');

  useEffect(() => { apiRef.current?.setBg(BG[bg]); }, [bg]);
  useEffect(() => { apiRef.current?.setProj(proj); }, [proj]);
  // toggle видимости слоёв — мгновенно, без пересборки сцены
  useEffect(() => { builtRef.current?.setVisible(enabled); }, [enabled]);

  useEffect(() => {
    if (!plot3d) return;
    let cancelled = false;
    let cleanup = () => {};
    (async () => {
      const mount = mountRef.current;
      if (!mount) return;
      try {
        const THREE = await import('three');
        const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
        const { mergeGeometries } = await import('three/addons/utils/BufferGeometryUtils.js');
        if (cancelled) return;

        const boardK = units === 'in' ? 25.4 : 1;
        const vb = viewBox ?? [0, 0, 100000, 80000];
        const mmW = (vb[2] / 1000) * boardK || 100;
        const mmH = (vb[3] / 1000) * boardK || 80;
        const diag = Math.hypot(mmW, mmH) || 100;
        const thickness = Math.max(0.8, Math.min(mmW, mmH) * 0.016);

        const built = buildBoard({ THREE, merge: mergeGeometries, data: plot3d, holes, viewBox, units, thickness });
        if (cancelled) { built.dispose(); return; }
        builtRef.current = built;
        built.setVisible(enabledRef.current); // начальная видимость

        let cw = mount.clientWidth || 800, ch = mount.clientHeight || 600;
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(BG[bg]);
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
        const dpr = Math.min(devicePixelRatio || 1, 2);
        renderer.setPixelRatio(dpr); renderer.setSize(cw, ch);
        mount.appendChild(renderer.domElement);

        const FOV = 45, tanHalf = Math.tan(((FOV * Math.PI) / 180) / 2);
        let cam: import('three').PerspectiveCamera | import('three').OrthographicCamera =
          new THREE.PerspectiveCamera(FOV, cw / ch, 0.05, diag * 40);
        // по умолчанию — вид СВЕРХУ (почти как 2D), лёгкий наклон ~10° чтобы читался объём
        cam.position.set(0, diag * 0.85, diag * 0.15);
        let controls = new OrbitControls(cam, renderer.domElement);
        const tune = () => {
          controls.enableDamping = true; controls.dampingFactor = 0.08;
          controls.minDistance = Math.max(thickness * 1.5, diag * 0.015);
          controls.maxDistance = diag * 12; controls.minZoom = 0.15; controls.maxZoom = 600;
        };
        tune(); controls.target.set(0, 0, 0);

        // восстановить камеру (сохранение вида между перестроениями при toggle слоёв)
        if (camState.current) {
          cam.position.set(...camState.current.pos);
          controls.target.set(...camState.current.tgt);
          cam.zoom = camState.current.zoom;
          cam.updateProjectionMatrix();
        }
        const saveCam = () => {
          camState.current = {
            pos: [cam.position.x, cam.position.y, cam.position.z],
            tgt: [controls.target.x, controls.target.y, controls.target.z],
            zoom: cam.zoom ?? 1,
          };
        };
        controls.addEventListener('change', saveCam);

        const swapProj = (mode: 'persp' | 'ortho') => {
          const pos = cam.position.clone(), target = controls.target.clone();
          const dist = pos.distanceTo(target), aspect = cw / ch;
          let next: typeof cam;
          if (mode === 'ortho') {
            const hh = dist * tanHalf;
            next = new THREE.OrthographicCamera(-hh * aspect, hh * aspect, hh, -hh, -diag * 40, diag * 40);
          } else next = new THREE.PerspectiveCamera(FOV, aspect, 0.05, diag * 40);
          next.position.copy(pos); next.updateProjectionMatrix();
          controls.removeEventListener('change', saveCam); controls.dispose();
          cam = next; controls = new OrbitControls(cam, renderer.domElement); tune();
          controls.target.copy(target); controls.addEventListener('change', saveCam); controls.update();
        };

        apiRef.current = { setBg: (c) => { scene.background = new THREE.Color(c); }, setProj: swapProj };
        setStatus('');

        let raf = 0;
        const loop = () => {
          controls.update();
          head.position.copy(cam.position); // свет всегда со стороны камеры
          headTarget.position.copy(controls.target); headTarget.updateMatrixWorld();
          renderer.render(scene, cam);
          raf = requestAnimationFrame(loop);
        };
        loop();
        const onResize = () => {
          if (!mount.clientWidth || !mount.clientHeight) return; // скрытый контейнер → aspect NaN
          cw = mount.clientWidth; ch = mount.clientHeight; const aspect = cw / ch;
          if ((cam as import('three').OrthographicCamera).isOrthographicCamera) {
            const o = cam as import('three').OrthographicCamera; const hh = (o.top - o.bottom) / 2;
            o.left = -hh * aspect; o.right = hh * aspect; o.updateProjectionMatrix();
          } else { (cam as import('three').PerspectiveCamera).aspect = aspect; (cam as import('three').PerspectiveCamera).updateProjectionMatrix(); }
          renderer.setSize(cw, ch);
        };
        const ro = new ResizeObserver(onResize); ro.observe(mount);

        cleanup = () => {
          cancelAnimationFrame(raf); ro.disconnect();
          controls.removeEventListener('change', saveCam); controls.dispose();
          built.dispose(); builtRef.current = null;
          renderer.dispose(); renderer.domElement.remove(); apiRef.current = null;
        };
      } catch (e) {
        if (!cancelled) setStatus('Ошибка 3D: ' + (e instanceof Error ? e.message : String(e)));
      }
    })();
    return () => { cancelled = true; cleanup(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plot3d]);

  return (
    <>
      <div class="viewer-toolbar">
        <button title="Вернуться к 2D" onClick={on2D}>← 2D</button>
        <div class="seg" title="Проекция">
          <button class={proj === 'persp' ? 'on' : ''} onClick={() => setProj('persp')}>Перспектива</button>
          <button class={proj === 'ortho' ? 'on' : ''} onClick={() => setProj('ortho')}>Орто</button>
        </div>
        <div class="seg" title="Фон">
          <button class={bg === 'graphite' ? 'on' : ''} onClick={() => setBg('graphite')}>Тёмный</button>
          <button class={bg === 'white' ? 'on' : ''} onClick={() => setBg('white')}>Белый</button>
          <button class={bg === 'gray' ? 'on' : ''} onClick={() => setBg('gray')}>Серый</button>
          <button class={bg === 'black' ? 'on' : ''} onClick={() => setBg('black')}>Чёрный</button>
        </div>
      </div>
      <div ref={mountRef} style="position:absolute;inset:0" />
      {status && <div class="overlay-msg"><div class="spinner" /><div>{status}</div></div>}
    </>
  );
}
