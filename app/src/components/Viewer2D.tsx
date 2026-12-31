import { useEffect, useRef, useState } from 'preact/hooks';
import { translate, type Locale } from '../core/i18n';

interface Props {
  topSvg: string;
  bottomSvg: string;
  side: 'top' | 'bottom';
  /** ЗАМОРОЖЕННЫЕ габариты платы [x,y,w,h] — кадрируем по ним, а не по viewBox каждого SVG
   *  (иначе выключение контура меняет bbox → плата «скачет» в размере) */
  viewBox: [number, number, number, number] | null;
  onSide: (s: 'top' | 'bottom') => void;
  onExport: () => void;
  exporting?: boolean;
  on3D: () => void;
  can3D?: boolean;
  /** текущий кадр (координаты viewBox) — чтобы GL-вьювер продолжил вид с того же места */
  onViewChange?: (v: { x: number; y: number; w: number; h: number }) => void;
  locale: Locale;
}

interface View { x: number; y: number; w: number; h: number; }

const BG2D: Record<string, string> = {
  graphite: 'radial-gradient(circle at 30% 20%, #141b24, #0b0e12)',
  white: '#f2f4f8',
  gray: '#808691',
  black: '#000000',
};

// Зум/панорама через viewBox SVG (вектор ре-растеризуется браузером → резко на любом
// увеличении, без лимитов текстуры GPU и без пропадания частей изображения).
// На тяжёлых платах каждая смена viewBox = полная перерисовка SVG (сотни мс) → жест
// ведём CSS-transform'ом обёртки (GPU-композитинг, плавно), а настоящий viewBox
// коммитим с дебаунсом после остановки жеста — тогда снова резкий вектор.
export function Viewer2D({ topSvg, bottomSvg, side, viewBox, onSide, onExport, exporting, on3D, onViewChange, can3D = true, locale }: Props) {
  const t = (key: Parameters<typeof translate>[1]) => translate(locale, key);
  const stageRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement | null>(null); // обёртка SVG для transform-жеста
  const svgRef = useRef<SVGSVGElement | null>(null);
  const home = useRef<View | null>(null);
  const view = useRef<View | null>(null); // логический (целевой) кадр
  const committed = useRef<View | null>(null); // viewBox, реально установленный в SVG
  const commitTimer = useRef<number | undefined>(undefined);
  const drag = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const [grabbing, setGrabbing] = useState(false);
  const [bg, setBg] = useState<keyof typeof BG2D>('graphite');

  const svgText = side === 'top' ? topSvg : bottomSvg;

  const scaleFor = (v: View, r: { width: number; height: number }) => Math.min(r.width / v.w, r.height / v.h);

  // применить view.current в сам SVG (перерисовка вектора) и снять transform
  const commit = () => {
    clearTimeout(commitTimer.current);
    const v = view.current, svg = svgRef.current;
    if (!v || !svg) return;
    svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
    committed.current = { ...v };
    if (boxRef.current) boxRef.current.style.transform = '';
    onViewChange?.({ ...v });
  };

  // во время жеста: CSS-transform от закоммиченного кадра к целевому (без перерисовки SVG)
  const applyView = () => {
    const v = view.current, svg = svgRef.current, box = boxRef.current, stage = stageRef.current;
    if (!v || !svg) return;
    const c = committed.current;
    if (!c || !box || !stage) { commit(); return; }
    const r = stage.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const s0 = scaleFor(c, r), s1 = scaleFor(v, r);
    const ratio = s1 / s0;
    // letterbox-отступы (preserveAspectRatio=meet) для обоих кадров
    const p0x = (r.width - c.w * s0) / 2, p0y = (r.height - c.h * s0) / 2;
    const p1x = (r.width - v.w * s1) / 2, p1y = (r.height - v.h * s1) / 2;
    const tx = p1x - v.x * s1 - ratio * (p0x - c.x * s0);
    const ty = p1y - v.y * s1 - ratio * (p0y - c.y * s0);
    box.style.transformOrigin = '0 0';
    box.style.transform = `translate(${tx}px, ${ty}px) scale(${ratio})`;
    clearTimeout(commitTimer.current);
    commitTimer.current = window.setTimeout(commit, 200);
  };

  // масштаб «пиксель экрана → единица SVG» с учётом preserveAspectRatio=meet (letterbox)
  const contentScale = () => {
    const stage = stageRef.current, v = view.current;
    if (!stage || !v) return { s: 1, padX: 0, padY: 0, rectLeft: 0, rectTop: 0 };
    const r = stage.getBoundingClientRect();
    const s = Math.min(r.width / v.w, r.height / v.h);
    return { s, padX: (r.width - v.w * s) / 2, padY: (r.height - v.h * s) / 2, rectLeft: r.left, rectTop: r.top };
  };

  const fit = () => {
    if (home.current) {
      const h = home.current;
      view.current = { x: h.x - h.w * 0.025, y: h.y - h.h * 0.025, w: h.w * 1.05, h: h.h * 1.05 };
      commit();
    }
  };

  // вставка SVG; вид СОХРАНЯЕТСЯ при смене содержимого (toggle слоёв), если габариты те же —
  // fit делаем только при первой загрузке или смене платы (другой viewBox).
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const prev = home.current;
    stage.innerHTML = '';
    const box = document.createElement('div');
    box.style.width = '100%'; box.style.height = '100%'; box.style.willChange = 'transform';
    let svg: SVGSVGElement | null = null;
    if (svgText) {
      const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
      const parsed = !doc.querySelector('parsererror') ? doc.documentElement : null;
      if (parsed && parsed.localName.toLowerCase() === 'svg') {
        svg = document.importNode(parsed, true) as unknown as SVGSVGElement;
        box.appendChild(svg);
      }
    }
    stage.appendChild(box);
    boxRef.current = box;
    svgRef.current = svg;
    committed.current = null;
    if (!svg) return;
    // габариты платы — из ЗАМОРОЖЕННОГО viewBox (prop); fallback на viewBox самого SVG.
    // Так выключение контура (другой bbox у SVG) НЕ меняет кадр/размер платы.
    let vb: number[];
    if (viewBox && viewBox[2]) vb = viewBox;
    else { const a = svg.getAttribute('viewBox'); vb = a ? a.split(/[\s,]+/).map(Number) : [0, 0, 1000, 1000]; }
    home.current = { x: vb[0], y: vb[1], w: vb[2] || 1000, h: vb[3] || 1000 };
    svg.removeAttribute('width');
    svg.removeAttribute('height');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    (svg as unknown as HTMLElement).style.width = '100%';
    (svg as unknown as HTMLElement).style.height = '100%';
    (svg as unknown as HTMLElement).style.display = 'block';
    const same = prev && view.current &&
      prev.x === home.current.x && prev.y === home.current.y && prev.w === home.current.w && prev.h === home.current.h;
    if (same) commit(); // сохранить текущий зум/позицию
    else fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svgText]);

  // ресайз контейнера (напр. сворачивание боковой панели) → переустановить кадр,
  // иначе при смене ширины вьюпорта плата может «пропасть» из видимой области
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const ro = new ResizeObserver(() => { if (view.current) commit(); });
    ro.observe(stage);
    return () => { ro.disconnect(); clearTimeout(commitTimer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const v = view.current;
    if (!v) return;
    const { s, padX, padY, rectLeft, rectTop } = contentScale();
    const offX = e.clientX - rectLeft - padX;
    const offY = e.clientY - rectTop - padY;
    const ux = v.x + offX / s; // точка под курсором в координатах SVG
    const uy = v.y + offY / s;
    let f = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    // ограничим зум: не глубже 1/2000 home и не дальше 4× home (клампим, а не блокируем)
    const minW = (home.current?.w ?? v.w) / 2000;
    const maxW = (home.current?.w ?? v.w) * 4;
    const nw = Math.min(maxW, Math.max(minW, v.w / f));
    if (nw === v.w) return;
    f = v.w / nw;
    view.current = { x: ux - (ux - v.x) / f, y: uy - (uy - v.y) / f, w: nw, h: v.h / f };
    applyView();
  };

  const onDown = (e: PointerEvent) => {
    if (drag.current) return; // второй палец не подменяет начало текущего drag
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    setGrabbing(true);
  };
  const onMove = (e: PointerEvent) => {
    const v = view.current;
    if (!drag.current || !v || drag.current.pointerId !== e.pointerId) return;
    const { s } = contentScale();
    const dx = (e.clientX - drag.current.x) / s;
    const dy = (e.clientY - drag.current.y) / s;
    drag.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    view.current = { ...v, x: v.x - dx, y: v.y - dy };
    applyView();
  };
  const onUp = (e: PointerEvent) => {
    if (drag.current?.pointerId !== e.pointerId) return;
    drag.current = null; setGrabbing(false); if (view.current) commit();
  };

  const zoomBy = (f: number) => {
    const v = view.current;
    if (!v) return;
    const cx = v.x + v.w / 2, cy = v.y + v.h / 2;
    view.current = { x: cx - (cx - v.x) / f, y: cy - (cy - v.y) / f, w: v.w / f, h: v.h / f };
    applyView();
  };

  return (
    <>
      <div class="viewer-toolbar">
        <div class="seg">
          <button class={side === 'top' ? 'on' : ''} onClick={() => onSide('top')}>{t('viewer.top')}</button>
          <button class={side === 'bottom' ? 'on' : ''} onClick={() => onSide('bottom')}>{t('viewer.bottom')}</button>
        </div>
        <button title={t('viewer.to3dTitle')} disabled={!can3D} onClick={on3D}>{t('viewer.to3d')}</button>
        <button title={t('viewer.zoomOut')} onClick={() => zoomBy(1 / 1.4)}>−</button>
        <button title={t('viewer.zoomIn')} onClick={() => zoomBy(1.4)}>+</button>
        <button title={t('viewer.fit')} onClick={fit}>⤢</button>
        <button title={t('viewer.exportPngTitle')} disabled={exporting} onClick={onExport}>{exporting ? t('viewer.exportingPng') : t('viewer.exportPng')}</button>
        <div class="seg" title={t('viewer.bgTitle2d')}>
          <button class={bg === 'graphite' ? 'on' : ''} onClick={() => setBg('graphite')}>{t('viewer.bgGraphite')}</button>
          <button class={bg === 'white' ? 'on' : ''} onClick={() => setBg('white')}>{t('viewer.bgWhite')}</button>
          <button class={bg === 'gray' ? 'on' : ''} onClick={() => setBg('gray')}>{t('viewer.bgGray')}</button>
          <button class={bg === 'black' ? 'on' : ''} onClick={() => setBg('black')}>{t('viewer.bgBlack')}</button>
        </div>
      </div>
      <div
        ref={stageRef}
        style={`background:${BG2D[bg]};overflow:hidden`}
        class={`viewer-stage${grabbing ? ' grabbing' : ''}`}
        onWheel={onWheel}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      />
    </>
  );
}
