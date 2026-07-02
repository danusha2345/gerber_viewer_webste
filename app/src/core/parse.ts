// Парсинг Excellon (сверловка) через @sctg/gerber-parser: диаметры инструментов,
// число отверстий, единицы. Выполняется в воркере.
import { detectDrillFormat, resolveDrillUnits } from './detect';

// @sctg/gerber-parser: type:module, но CJS (export =) — namespace+каст (см. detect.ts).
import * as gpNs from '@sctg/gerber-parser';
type ParserStream = NodeJS.ReadWriteStream;
const gerberParser = (((gpNs as Record<string, unknown>).default ?? gpNs) as
  (opts: { filetype?: 'gerber' | 'drill'; places?: [number, number]; zero?: 'L' | 'T' }) => ParserStream);

export interface HolePos {
  /** координаты центра, мм (в системе координат gerber) */
  x: number;
  y: number;
  /** диаметр, мм */
  d: number;
}

export interface DrillInfo {
  /** минимальный диаметр сверла, мм */
  minDrillMm: number | null;
  /** число отверстий (flash-операции; пазы-линии не считаем как отверстия) */
  holes: number;
  /** позиции отверстий (для 3D сквозных отверстий) */
  positions: HolePos[];
}

interface ParsedObj {
  type: string;
  op?: string;
  prop?: string;
  value?: unknown;
  code?: string;
  tool?: { params?: number[] };
  coord?: { x?: number; y?: number };
}

function parseObjects(content: string, filetype: 'gerber' | 'drill'): Promise<ParsedObj[]> {
  return new Promise((resolve, reject) => {
    const objs: ParsedObj[] = [];
    // фикс-ширина без объявленного формата (Allegro 3.5 и т.п.) — иначе дефолт 2.4/T
    // читает координаты в 10 раз меньше и отверстия слипаются у угла платы
    const fmt = filetype === 'drill' ? detectDrillFormat(content) : null;
    const p = gerberParser(fmt ? { filetype, places: fmt.places, zero: fmt.zero } : { filetype });
    p.on('data', (o: ParsedObj) => objs.push(o));
    p.on('error', reject);
    p.on('end', () => resolve(objs));
    p.write(content);
    p.end();
  });
}

/** Метрики + позиции отверстий одного drill-файла */
export async function parseDrillFile(content: string): Promise<DrillInfo> {
  const objs = await parseObjects(content, 'drill');
  const tools: Record<string, number | undefined> = {};
  let headerUnits: 'mm' | 'in' | null = null;
  let currentTool: string | null = null;
  // Excellon-координаты МОДАЛЬНЫЕ: неизменная ось опускается → переносим последние X/Y.
  let lastX = 0, lastY = 0, seen = false;
  const rawHits: { code: string | null; x: number; y: number }[] = [];
  for (const o of objs) {
    if (o.type === 'set' && o.prop === 'units') headerUnits = o.value === 'in' ? 'in' : 'mm';
    if (o.type === 'set' && o.prop === 'tool') currentTool = String(o.value);
    if (o.type === 'tool') {
      const params = o.tool?.params;
      tools[o.code as string] = Array.isArray(params) ? params[0] : undefined;
      currentTool = o.code as string; // выбор инструмента часто совпадает с определением
    }
    if (o.type === 'op' && o.op === 'flash') {
      if (o.coord?.x != null) lastX = o.coord.x;
      if (o.coord?.y != null) lastY = o.coord.y;
      seen = true;
      rawHits.push({ code: currentTool, x: lastX, y: lastY });
    }
  }
  void seen;
  const dias = Object.values(tools).filter((d): d is number => typeof d === 'number' && d > 0);
  const units = headerUnits ?? resolveDrillUnits(content, dias.length ? Math.max(...dias) : undefined);
  const k = units === 'in' ? 25.4 : 1;
  const positions: HolePos[] = rawHits.map((h) => ({
    x: h.x * k,
    y: h.y * k,
    d: ((h.code && tools[h.code]) || 0) * k,
  }));
  return {
    minDrillMm: dias.length ? Math.min(...dias) * k : null,
    holes: rawHits.length,
    positions,
  };
}

/** Агрегат по всем drill-файлам */
export async function aggregateDrill(contents: string[]): Promise<DrillInfo> {
  let minDrillMm: number | null = null;
  let holes = 0;
  const positions: HolePos[] = [];
  for (const c of contents) {
    const info = await parseDrillFile(c);
    holes += info.holes;
    positions.push(...info.positions);
    if (info.minDrillMm != null) {
      minDrillMm = minDrillMm == null ? info.minDrillMm : Math.min(minDrillMm, info.minDrillMm);
    }
  }
  return { minDrillMm, holes, positions };
}
