import { useEffect, useRef, useState } from 'preact/hooks';

interface Props {
  topSvg: string;
  bottomSvg: string;
  side: 'top' | 'bottom';
  /** ЗАМОРОЖЕННЫЕ габариты платы [x,y,w,h] — кадрируем по ним, а не по viewBox каждого SVG
   *  (иначе выключение контура меняет bbox → плата «скачет» в размере) */
  viewBox: [number, number, number, number] | null;
  onSide: (s: 'top' | 'bottom') => void;
  onExport: () => void;
  on3D: () => void;
}

interface View { x: number; y: number; w: number; h: number; }

const BG2D: Record<string, string> = {
  graphite: 'radial-gradient(circle at 30% 20%, #16223c, #0e1726)',
  white: '#f2f4f8',
  gray: '#808691',
  black: '#000000',
};

// Зум/панорама через viewBox SVG (вектор ре-растеризуется браузером → резко на любом
// увеличении, без лимитов текстуры GPU и без пропадания частей изображения).
export function Viewer2D({ topSvg, bottomSvg, side, viewBox, onSide, onExport, on3D }: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const home = useRef<View | null>(null);
  const view = useRef<View | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [grabbing, setGrabbing] = useState(false);
  const [bg, setBg] = useState<keyof typeof BG2D>('graphite');

  const svgText = side === 'top' ? topSvg : bottomSvg;

  const applyView = () => {
    const v = view.current, svg = svgRef.current;
    if (v && svg) svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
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
      view.current = { ...home.current };
      applyView();
    }
  };

  // вставка SVG; вид СОХРАНЯЕТСЯ при смене содержимого (toggle слоёв), если габариты те же —
  // fit делаем только при первой загрузке или смене платы (другой viewBox).
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const prev = home.current;
    stage.innerHTML = svgText || '';
    const svg = stage.querySelector('svg') as SVGSVGElement | null;
    svgRef.current = svg;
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
    if (same) applyView(); // сохранить текущий зум/позицию
    else fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svgText]);

  // ресайз контейнера (напр. сворачивание боковой панели) → переустановить кадр,
  // иначе при смене ширины вьюпорта плата может «пропасть» из видимой области
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const ro = new ResizeObserver(() => { if (view.current) applyView(); });
    ro.observe(stage);
    return () => ro.disconnect();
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
    const f = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    // ограничим зум: не глубже 1/2000 home и не дальше 4× home
    const minW = (home.current?.w ?? v.w) / 2000;
    const maxW = (home.current?.w ?? v.w) * 4;
    let nw = v.w / f, nh = v.h / f;
    if (nw < minW || nw > maxW) return;
    view.current = { x: ux - (ux - v.x) / f, y: uy - (uy - v.y) / f, w: nw, h: nh };
    applyView();
  };

  const onDown = (e: PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY };
    setGrabbing(true);
  };
  const onMove = (e: PointerEvent) => {
    const v = view.current;
    if (!drag.current || !v) return;
    const { s } = contentScale();
    const dx = (e.clientX - drag.current.x) / s;
    const dy = (e.clientY - drag.current.y) / s;
    drag.current = { x: e.clientX, y: e.clientY };
    view.current = { ...v, x: v.x - dx, y: v.y - dy };
    applyView();
  };
  const onUp = () => { drag.current = null; setGrabbing(false); };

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
          <button class={side === 'top' ? 'on' : ''} onClick={() => onSide('top')}>Верх</button>
          <button class={side === 'bottom' ? 'on' : ''} onClick={() => onSide('bottom')}>Низ</button>
        </div>
        <button title="3D-просмотр" onClick={on3D}>3D</button>
        <button title="Уменьшить" onClick={() => zoomBy(1 / 1.4)}>−</button>
        <button title="Увеличить" onClick={() => zoomBy(1.4)}>+</button>
        <button title="Вписать" onClick={fit}>⤢</button>
        <button title="Сохранить PNG" onClick={onExport}>PNG</button>
        <div class="seg" title="Фон (виден сквозь отверстия)">
          <button class={bg === 'graphite' ? 'on' : ''} onClick={() => setBg('graphite')}>Тёмный</button>
          <button class={bg === 'white' ? 'on' : ''} onClick={() => setBg('white')}>Белый</button>
          <button class={bg === 'gray' ? 'on' : ''} onClick={() => setBg('gray')}>Серый</button>
          <button class={bg === 'black' ? 'on' : ''} onClick={() => setBg('black')}>Чёрный</button>
        </div>
      </div>
      <div
        ref={stageRef}
        style={`background:${BG2D[bg]}`}
        class={`viewer-stage${grabbing ? ' grabbing' : ''}`}
        onWheel={onWheel}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerLeave={onUp}
      />
    </>
  );
}
