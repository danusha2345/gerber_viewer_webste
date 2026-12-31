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
  /** минимальный диаметр использованного сверла, мм; null, если отверстий нет */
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
  const dias = objs.filter((o) => o.type === 'tool').map((o) => o.tool?.params?.[0])
    .filter((d): d is number => typeof d === 'number' && d > 0);
  const isUnits = (o: ParsedObj) => o.type === 'set' && (o.value === 'in' || o.value === 'mm');
  // Начинаем с первого объявления в потоке: поздний M71/M72 не должен менять
  // инструменты/отверстия, заданные до него в единицах FORMAT-заголовка.
  const unitCommand = objs.find((o) => isUnits(o) && (o.prop === 'units' || o.prop === 'backupUnits'));
  const units = unitCommand?.value === 'in' ? 'in' : unitCommand?.value === 'mm' ? 'mm'
    : resolveDrillUnits(content, dias.length ? Math.max(...dias) : undefined);
  let k = units === 'in' ? 25.4 : 1;
  // Диаметры и текущая позиция хранятся в мм: M71/M72 не меняют уже заданные значения.
  const tools: Record<string, number | undefined> = {};
  let currentTool: string | null = null;
  let incremental = false, explicitNota = false;
  // В G90 пропущенная ось сохраняется, в G91 её приращение равно нулю.
  let lastX = 0, lastY = 0;
  let minDrillMm: number | null = null;
  const positions: HolePos[] = [];
  for (const o of objs) {
    if (isUnits(o) && o.prop === 'units') k = o.value === 'in' ? 25.4 : 1;
    if (o.type === 'set' && (o.prop === 'nota' || (o.prop === 'backupNota' && !explicitNota))) {
      incremental = o.value === 'I';
      if (o.prop === 'nota') explicitNota = true;
    }
    if (o.type === 'set' && o.prop === 'tool') currentTool = String(o.value);
    if (o.type === 'tool') {
      const params = o.tool?.params;
      tools[o.code as string] = Array.isArray(params) && typeof params[0] === 'number' && Number.isFinite(params[0])
        ? params[0] * k
        : undefined;
      currentTool = o.code as string; // выбор инструмента часто совпадает с определением
    }
    if (o.type === 'op') {
      // move/int также меняют позицию перед следующим модальным сверлением.
      if (o.coord?.x != null) lastX = (incremental ? lastX : 0) + o.coord.x * k;
      if (o.coord?.y != null) lastY = (incremental ? lastY : 0) + o.coord.y * k;
      if (o.op === 'flash') {
        // T0 / T00 без определения инструмента — команда парковки в конце Excellon, не отверстие
        if (currentTool != null && /^0+$/.test(currentTool) && tools[currentTool] == null) continue;
        const d = currentTool == null ? 0 : (tools[currentTool] ?? 0);
        positions.push({ x: lastX, y: lastY, d });
        if (d > 0) minDrillMm = minDrillMm == null ? d : Math.min(minDrillMm, d);
      }
    }
  }
  return {
    minDrillMm,
    holes: positions.length,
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
