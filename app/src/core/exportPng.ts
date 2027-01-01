// Экспорт текущего вида (SVG из pcb-stackup) в PNG высокого DPI с чанком pHYs —
// чтобы PNG нёс физический размер платы и печатался 1:1. По умолчанию 1200 dpi.

const DEFAULT_DPI = 1200;
const MAX_SIDE = 8000; // потолок стороны (пиксели) — чтобы не падать на крупных платах

export interface PngDimensions {
  wmm: number;
  hmm: number;
  pw: number;
  ph: number;
  effDpi: number;
}

export function computePngDimensions(svg: string, dpi = DEFAULT_DPI, units?: 'mm' | 'in'): PngDimensions {
  const m = svg.match(/viewBox=["']([-\d.\s,]+)["']/);
  const vb = m ? m[1].split(/[\s,]+/).map(Number) : [0, 0, 100000, 80000];
  let resolvedUnits: 'mm' | 'in' = units ?? 'mm';
  if (!units) {
    const svgTag = svg.match(/<svg\b[^>]*>/i)?.[0] ?? '';
    const um = svgTag.match(/(?:^|\s)width\s*=\s*["']\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?\s*(in|mm)\s*["']/i);
    if (um) resolvedUnits = um[1].toLowerCase() === 'in' ? 'in' : 'mm';
  }
  const unitScale = resolvedUnits === 'in' ? 25.4 : 1;
  const rawW = Number.isFinite(vb[2]) && vb[2] > 0 ? vb[2] : 100000;
  const rawH = Number.isFinite(vb[3]) && vb[3] > 0 ? vb[3] : 80000;
  const wmm = (rawW / 1000) * unitScale; // pcb-stackup рисует в 1000× единиц платы
  const hmm = (rawH / 1000) * unitScale;
  const safeDpi = Number.isFinite(dpi) && dpi > 0 ? dpi : DEFAULT_DPI;

  let pxPerMm = safeDpi / 25.4;
  let pw = Math.max(1, Math.round(wmm * pxPerMm));
  let ph = Math.max(1, Math.round(hmm * pxPerMm));
  const k = Math.min(1, MAX_SIDE / Math.max(pw, ph, 1)); // ужать, если упёрлись в потолок
  if (k < 1) { pw = Math.max(1, Math.round(pw * k)); ph = Math.max(1, Math.round(ph * k)); pxPerMm *= k; }
  const effDpi = pxPerMm * 25.4;

  return { wmm, hmm, pw, ph, effDpi };
}

export async function exportSvgToPng(svg: string, filename: string, dpi = DEFAULT_DPI, units?: 'mm' | 'in'): Promise<void> {
  const { pw, ph, effDpi } = computePngDimensions(svg, dpi, units);

  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error('SVG не загрузился')); img.src = url; });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, pw);
    canvas.height = Math.max(1, ph);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d недоступен');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const blob: Blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('toBlob null'))), 'image/png'));
    const png = new Uint8Array(await blob.arrayBuffer());
    const out = injectPhys(png, effDpi); // добавить физический размер
    download(new Blob([out as BlobPart], { type: 'image/png' }), filename);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// --- вставка pHYs (пикселей на метр) сразу после IHDR ---
function injectPhys(png: Uint8Array, dpi: number): Uint8Array {
  const ppm = Math.round(dpi / 0.0254); // пикселей на метр
  const data = new Uint8Array(9);
  const dv = new DataView(data.buffer);
  dv.setUint32(0, ppm); // X
  dv.setUint32(4, ppm); // Y
  data[8] = 1;          // единица = метр
  const chunk = makeChunk('pHYs', data);
  // PNG: 8 (сигнатура) + IHDR(4 длина + 4 тип + 13 данные + 4 CRC = 25) → вставляем на offset 33
  const at = 33;
  if (png.length < at) return png; // на всякий
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, at), 0);
  out.set(chunk, at);
  out.set(png.subarray(at), at + chunk.length);
  return out;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const body = new Uint8Array(4 + 4 + data.length + 4);
  const dv = new DataView(body.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) body[4 + i] = type.charCodeAt(i);
  body.set(data, 8);
  const crc = crc32(body.subarray(4, 8 + data.length)); // CRC по типу+данным
  dv.setUint32(8 + data.length, crc);
  return body;
}

let CRC_TABLE: Uint32Array | null = null;
function crc32(buf: Uint8Array): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function download(blob: Blob, filename: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
