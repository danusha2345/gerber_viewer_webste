// Растеризация SVG-строки в canvas (для текстур 3D и экспорта PNG).
// Вектор → растр нужного размера; чем больше maxPx, тем чётче.

export interface RasterResult {
  canvas: HTMLCanvasElement;
  /** ширина/высота платы в мм (из viewBox, ÷1000) */
  mmW: number;
  mmH: number;
}

function readViewBox(svg: string): [number, number, number, number] {
  const m = svg.match(/viewBox="([\d.eE+\s,-]+)"/);
  const vb = m ? m[1].split(/[\s,]+/).map(Number) : [0, 0, 1000, 1000];
  return [vb[0] || 0, vb[1] || 0, vb[2] || 1000, vb[3] || 1000];
}

/** Габариты платы в мм из viewBox SVG (÷1000). */
export function svgMm(svg: string): { mmW: number; mmH: number } {
  const vb = readViewBox(svg);
  return { mmW: vb[2] / 1000, mmH: vb[3] / 1000 };
}

/** Растеризовать SVG; длинная сторона = maxPx. */
export async function svgToCanvas(svg: string, maxPx = 2048): Promise<RasterResult> {
  const vb = readViewBox(svg);
  const aspect = vb[2] / vb[3];
  let w = maxPx, h = maxPx;
  if (aspect >= 1) h = Math.max(1, Math.round(maxPx / aspect));
  else w = Math.max(1, Math.round(maxPx * aspect));

  // зададим явные пиксельные размеры SVG для растеризации (убрав исходные width/height)
  const sized = svg.replace(/<svg([^>]*?)>/, (_m, attrs: string) => {
    const cleaned = attrs.replace(/\s(width|height)="[^"]*"/g, '');
    return `<svg${cleaned} width="${w}" height="${h}">`;
  });
  const blob = new Blob([sized], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error('Не удалось растеризовать SVG'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0, w, h);
    return { canvas, mmW: vb[2] / 1000, mmH: vb[3] / 1000 };
  } finally {
    URL.revokeObjectURL(url);
  }
}
