// Рендер реалистичной платы (Top/Bottom) через @sctg/pcb-stackup. SVG-строки,
// без DOM — выполняется в воркере. Цвета: зелёная маска, золото ENIG, текстолит.
import { detectDrillFormat } from './detect';
import type { LayerSide, LayerType } from './types';

// @sctg/pcb-stackup: type:module, но CJS (export =) — namespace+каст (см. detect.ts).
import * as psNs from '@sctg/pcb-stackup';
interface StackupSide { svg: string; viewBox?: number[]; units?: string }
interface StackupResult { top?: StackupSide; bottom?: StackupSide; units?: string }
const pcbStackup = (((psNs as Record<string, unknown>).default ?? psNs) as
  (layers: unknown[], opts?: unknown) => Promise<StackupResult>);

export interface RenderLayer {
  name: string;
  text: string;
  type: LayerType;
  side: LayerSide;
}

export interface StackupOut {
  topSvg: string;
  bottomSvg: string;
  /** [x,y,w,h] в 1000× единиц платы (из pcb-stackup) */
  viewBox: [number, number, number, number] | null;
  units: 'mm' | 'in';
}

// Цвета под ТЗ (зелёная паяльная маска, золотые ENIG-площадки, светлый текстолит).
const COLOR = {
  fr4: '#3e4248', // текстолит тёмно-серый (как в 3D), виден там, где нет маски
  cu: '#9c6b30', // медь под маской
  cf: '#e9c558', // финиш меди = золото ENIG (открытые площадки)
  sm: 'rgba(18, 105, 52, 0.80)', // паяльная маска (зелёная, полупрозрачная)
  ss: '#f4f4f4', // шелкография
  sp: '#c0c0c0', // паста
  out: '#1b1b1b',
};

export async function buildStackup(layers: RenderLayer[]): Promise<StackupOut> {
  const input = layers.map((l) => {
    // Excellon с фикс-шириной без объявленного формата: прокинуть places/zero в
    // gerber-parser внутри pcb-stackup — иначе отверстия в 2D в 10 раз меньше (см. parse.ts)
    const fmt = l.type === 'drill' ? detectDrillFormat(l.text) : null;
    return {
      filename: l.name,
      gerber: l.text,
      // подсказки pcb-stackup (тот же словарь, что whats-that-gerber); unknown -> пусть решает сам
      type: l.type !== 'unknown' ? l.type : undefined,
      side: l.side || undefined,
      options: fmt ? { places: fmt.places, zero: fmt.zero, filetype: 'drill' } : undefined,
    };
  });

  const stackup = await pcbStackup(input, { color: COLOR });
  const top = stackup.top;
  const bottom = stackup.bottom;
  const units = ((stackup as { units?: string }).units || top?.units || 'mm') as 'mm' | 'in';
  const vb = (top?.viewBox && top.viewBox[2] ? top.viewBox : bottom?.viewBox) as
    | [number, number, number, number]
    | undefined;

  return {
    topSvg: top?.svg || '',
    bottomSvg: bottom?.svg || '',
    viewBox: vb && vb.length === 4 ? vb : null,
    units,
  };
}
