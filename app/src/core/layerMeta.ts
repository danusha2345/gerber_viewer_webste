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
