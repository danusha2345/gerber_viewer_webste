// Метаданные типов слоёв: подписи, цвета (для панели слоёв), списки для select'ов.
import type { LayerSide, LayerType } from './types';
import { translateLayerSide, translateLayerType, type Locale } from './i18n';

export const LAYER_TYPES: LayerType[] = [
  'copper', 'soldermask', 'silkscreen', 'solderpaste', 'outline', 'drill', 'drawing', 'unknown',
];
export const LAYER_SIDES: Exclude<LayerSide, null>[] = ['top', 'bottom', 'inner', 'all'];

export const TYPE_LABEL: Record<LayerType, string> = {
  copper: 'Медь',
  soldermask: 'Паяльная маска',
  silkscreen: 'Шелкография',
  solderpaste: 'Паста',
  outline: 'Контур',
  drill: 'Сверловка',
  drawing: 'Чертёж',
  unknown: '— не задан —',
};
export const SIDE_LABEL: Record<string, string> = {
  top: 'Верх', bottom: 'Низ', inner: 'Внутр.', all: 'Обе', null: '—',
};
export const TYPE_COLOR: Record<LayerType, string> = {
  copper: '#e9c558',
  soldermask: '#1aa05a',
  silkscreen: '#e8eef7',
  solderpaste: '#b9c2cc',
  outline: '#c9a0ff',
  drill: '#8ab4ff',
  drawing: '#7f8da6',
  unknown: '#ef5350',
};

export const getTypeLabel = (type: LayerType, locale: Locale): string =>
  translateLayerType(type, locale);

export const getSideLabel = (side: LayerSide | string | null | undefined, locale: Locale): string =>
  translateLayerSide(side, locale);

const TOP_TYPE_RANK: Partial<Record<LayerType, number>> = {
  silkscreen: 0,
  soldermask: 1,
  solderpaste: 2,
  copper: 3,
};
const BOTTOM_TYPE_RANK: Partial<Record<LayerType, number>> = {
  copper: 0,
  solderpaste: 1,
  soldermask: 2,
  silkscreen: 3,
};
const OTHER_TYPE_RANK: Partial<Record<LayerType, number>> = {
  outline: 0,
  drawing: 1,
  unknown: 2,
};

function stackupGroupRank(l: { type: LayerType; side: LayerSide }): number {
  if (l.type === 'drill') return 3;
  if (l.side === 'top') return 0;
  if (l.side === 'inner') return 1;
  if (l.side === 'bottom') return 2;
  return 4;
}

function stackupTypeRank(l: { type: LayerType; side: LayerSide }): number {
  if (l.type === 'drill') return 0;
  if (l.side === 'top') return TOP_TYPE_RANK[l.type] ?? 4;
  if (l.side === 'bottom') return BOTTOM_TYPE_RANK[l.type] ?? 4;
  if (l.side === 'inner') return 0;
  return OTHER_TYPE_RANK[l.type] ?? 3;
}

/** Сортировка слоёв в физическом порядке стека платы:
 *  Верх (шёлк → маска → паста → медь), Внутренние (natural sort),
 *  Низ (медь → паста → маска → шёлк), Сверловка, Прочее (контур → чертёж → unknown). */
export function sortLayersStackup<T extends { name: string; type: LayerType; side: LayerSide }>(layers: T[]): T[] {
  return [...layers].sort((a, b) => {
    const ga = stackupGroupRank(a), gb = stackupGroupRank(b);
    if (ga !== gb) return ga - gb;
    const ta = stackupTypeRank(a), tb = stackupTypeRank(b);
    if (ta !== tb) return ta - tb;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}
