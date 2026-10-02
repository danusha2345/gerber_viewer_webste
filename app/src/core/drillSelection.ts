import type { MappingEntry } from './analysis';
import { aggregateDrill, type DrillInfo } from './parse';
import { plotLayer, type PlotObj } from './plot3d';

/** Сверловка текущего отображения; метрики Apply хранятся отдельно в App. */
export async function drillForMapping(texts: Record<string, string>, mapping: MappingEntry[]): Promise<DrillInfo> {
  return aggregateDrill(mapping
    .filter((m) => m.type === 'drill' && m.enabled && texts[m.name] != null)
    .map((m) => texts[m.name]));
}

/** Фрезерованные пазы в native units каждого файла; flash уже входит в positions. */
export async function routesForMapping(texts: Record<string, string>, mapping: MappingEntry[]): Promise<PlotObj[][]> {
  const trees = await Promise.all(mapping
    .filter((m) => m.type === 'drill' && m.enabled && texts[m.name] != null)
    .map((m) => plotLayer(texts[m.name], 'drill')));
  return trees.map((tree) => tree.filter((o) => o.type === 'stroke' || o.type === 'size'))
    .filter((tree) => tree.some((o) => o.type === 'stroke'));
}
