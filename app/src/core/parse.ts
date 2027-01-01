// Парсинг Excellon (сверловка) через freestanding Blood WASM (`gerber_blood.wasm`).
import { bloodParseDrill } from './bloodWasm';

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

/** Метрики + позиции отверстий одного drill-файла (выполняется в Blood WASM) */
export async function parseDrillFile(content: string): Promise<DrillInfo> {
  const out = await bloodParseDrill(content);
  return {
    minDrillMm: out.min_drill_mm,
    holes: out.holes,
    positions: out.positions,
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
