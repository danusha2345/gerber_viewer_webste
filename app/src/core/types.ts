// Доменные типы вьювера.

export type LayerType =
  | 'copper'
  | 'soldermask'
  | 'silkscreen'
  | 'solderpaste'
  | 'outline'
  | 'drill'
  | 'drawing'
  | 'unknown';

export type LayerSide = 'top' | 'bottom' | 'inner' | 'all' | null;

export type FileClass = 'gerber' | 'drill' | 'other';

export interface Detection {
  /** класс файла по содержимому (перебивает расширение) */
  class: FileClass;
  type: LayerType;
  side: LayerSide;
  /** откуда взят тип */
  source: 'content' | 'x2' | 'filename' | 'none';
  confidence: 'high' | 'medium' | 'low';
}

/** Файл из архива (после распаковки в воркере) */
export interface ArchiveFile {
  /** базовое имя файла */
  name: string;
  /** текстовое содержимое (gerber/drill); для 'other' может быть пустым */
  text: string;
  /** результат автоопределения */
  detection: Detection;
  /** порядок внутреннего слоя (правится пользователем) */
  order?: number;
}

/** Слой в таблице маппинга (эффективные тип/сторона правятся пользователем) */
export interface LayerEntry {
  /** базовое имя файла */
  name: string;
  /** результат автоопределения (для подсказок/уверенности) */
  detection: Detection;
  /** класс файла */
  cls: FileClass;
  /** эффективный тип (по умолчанию из detection, правится в таблице) */
  type: LayerType;
  /** эффективная сторона */
  side: LayerSide;
  /** показывать ли слой в рендере */
  enabled: boolean;
  /** порядок (для внутренних медных слоёв) */
  order: number;
}

/** Результат рендера+анализа (из воркера) */
export interface AnalyzeResult {
  topSvg: string;
  bottomSvg: string;
  metrics: BoardMetrics;
  warnings: string[];
  /** позиции отверстий (мм, координаты gerber) — для сквозных отверстий в 3D */
  holes: { x: number; y: number; d: number }[];
  /** [x,y,w,h] в 1000× единиц платы (для геометрии 3D) */
  viewBox: [number, number, number, number] | null;
  units: 'mm' | 'in';
}

export interface ExtraModelInfo {
  path: string;
  name: string;
  ext: string;
  size: number;
}

export interface ExtraCplInfo {
  path: string;
  name: string;
  size: number;
}

export interface ArchiveExtras {
  models: ExtraModelInfo[];
  cpl: ExtraCplInfo[];
}

/** Извлечённые метрики платы для передачи в калькулятор */
export interface BoardMetrics {
  /** длина (X), мм */
  length: number | null;
  /** ширина (Y), мм */
  width: number | null;
  /** число медных слоёв */
  layersCount: number;
  /** минимальный диаметр отверстия, мм */
  minDrill: number | null;
  /** общее число отверстий */
  holeCount: number;
  /** габариты получены по контуру (true) или по bbox меди (false) */
  fromOutline: boolean;
}
