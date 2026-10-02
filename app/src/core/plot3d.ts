// Плоттинг слоёв в image-tree (структурные фигуры) для построения ВЕКТОРНОЙ 3D-геометрии.
// Выполняется в воркере (gerber-parser → gerber-plotter).
// @sctg/* CJS под type:module — берём через namespace (см. detect.ts).
import { detectDrillFormat } from './detect';
import * as gpNs from '@sctg/gerber-parser';
import * as plNs from '@sctg/gerber-plotter';
const gerberParser = (((gpNs as Record<string, unknown>).default ?? gpNs) as
  (opts: { filetype?: 'gerber' | 'drill'; places?: [number, number]; zero?: 'L' | 'T' }) => NodeJS.ReadWriteStream);
const plotterFactory = (((plNs as Record<string, unknown>).default ?? plNs) as
  (opts?: { plotAsOutline?: boolean }) => NodeJS.ReadWriteStream);

export type Pt = [number, number];
export type PathSeg =
  | { type: 'line'; start: Pt; end: Pt }
  | { type: 'arc'; start: Pt; end: Pt; center: Pt; radius: number; sweep: number; dir?: string };
export type ToolPrim =
  | { type: 'circle'; cx: number; cy: number; r: number }
  | { type: 'rect'; cx: number; cy: number; width: number; height: number; r?: number }
  | { type: 'poly'; points: Pt[] }
  | { type: 'ring'; cx: number; cy: number; r: number; width: number }
  | { type: 'clip'; shape: ToolPrim[]; clip: ToolPrim | ToolPrim[] }
  | { type: 'layer'; polarity: 'dark' | 'clear'; box: number[] };
export type PlotObj =
  | { type: 'shape'; tool: string; shape: ToolPrim[] }
  | { type: 'pad'; tool: string; x: number; y: number }
  | { type: 'fill'; path: PathSeg[] }
  | { type: 'stroke'; width: number; path: PathSeg[] }
  | { type: 'polarity'; polarity: 'dark' | 'clear'; box: number[] }
  | { type: 'size'; box: number[]; units: string }
  | { type: string; [k: string]: unknown };

export interface Plot3DData {
  copperTop: PlotObj[] | null;
  copperBottom: PlotObj[] | null;
  maskTop: PlotObj[] | null;
  maskBottom: PlotObj[] | null;
  silkTop: PlotObj[] | null;
  silkBottom: PlotObj[] | null;
  pasteTop: PlotObj[] | null;
  pasteBottom: PlotObj[] | null;
  outline: PlotObj[] | null;
  units: 'mm' | 'in';
}

/** Плоттинг одного файла слоя в image-tree. */
export function plotLayer(content: string, filetype: 'gerber' | 'drill', outline = false): Promise<PlotObj[]> {
  return new Promise((resolve, reject) => {
    // Тот же формат Excellon, что у SVG и парсера круглых отверстий: без заголовка
    // фиксированные координаты иначе могут сдвинуть фрезерованные пазы в 10 раз.
    const fmt = filetype === 'drill' ? detectDrillFormat(content) : null;
    const parser = gerberParser(fmt ? { filetype, places: fmt.places, zero: fmt.zero } : { filetype });
    const plotter = plotterFactory(outline ? { plotAsOutline: true } : undefined);
    const out: PlotObj[] = [];
    parser.on('error', reject);
    plotter.on('error', reject);
    plotter.on('data', (o: PlotObj) => out.push(o));
    plotter.on('end', () => resolve(out));
    (parser as unknown as NodeJS.ReadableStream).pipe(plotter as unknown as NodeJS.WritableStream);
    parser.write(content);
    parser.end();
  });
}
