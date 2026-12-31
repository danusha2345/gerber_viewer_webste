// Сборка метрик платы + предупреждений валидации из эффективного маппинга,
// результата pcb-stackup (габариты) и агрегата сверловки.
import type { BoardMetrics, LayerEntry } from './types';
import type { DrillInfo } from './parse';
import type { StackupOut } from './render';

export interface MetricsResult {
  metrics: BoardMetrics;
  warnings: string[];
}

export function computeMetrics(
  layers: LayerEntry[],
  stackup: StackupOut,
  drill: DrillInfo
): MetricsResult {
  const enabled = layers.filter((l) => l.enabled);
  const copper = enabled.filter((l) => l.type === 'copper');
  // Контур всегда участвует в рендере (analyzeBoard: m.enabled || m.type === 'outline').
  const hasOutline = layers.some((l) => l.type === 'outline');
  const drillFiles = enabled.filter((l) => l.type === 'drill');
  const unknown = layers.filter((l) => l.cls === 'gerber' && l.type === 'unknown');

  // габариты из pcb-stackup viewBox (истинный контур; ÷1000, дюймы→мм)
  let length: number | null = null;
  let width: number | null = null;
  if (stackup.viewBox) {
    const k = stackup.units === 'in' ? 25.4 : 1;
    length = round2((stackup.viewBox[2] / 1000) * k);
    width = round2((stackup.viewBox[3] / 1000) * k);
  }

  const metrics: BoardMetrics = {
    length,
    width,
    layersCount: copper.length,
    minDrill: drill.minDrillMm != null ? round3(drill.minDrillMm) : null,
    holeCount: drill.holes,
    fromOutline: hasOutline,
  };

  const warnings: string[] = [];
  if (!hasOutline) warnings.push('Слой контура (outline) не найден — габариты вычислены по габаритному прямоугольнику слоёв.');
  if (!drillFiles.length) warnings.push('Файлы сверловки (Excellon) не найдены — минимальный диаметр и число отверстий недоступны.');
  if (!copper.length) warnings.push('Медные слои не определены — задайте тип «copper» нужным файлам в таблице.');
  if (unknown.length) {
    const names = unknown.map((l) => l.name).join(', ');
    warnings.push(`Не распознаны слои (${unknown.length}): ${names}. Задайте им тип в таблице маппинга.`);
  }
  if (length == null || width == null) warnings.push('Не удалось вычислить габариты платы.');

  return { metrics, warnings };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
