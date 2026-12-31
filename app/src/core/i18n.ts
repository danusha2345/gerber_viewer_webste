// Локализация UI без сторонних зависимостей: русский (ru), английский (en), упрощённый китайский (zh).
// Совместима с Node (без падений при отсутствии window / localStorage / navigator / document).
import type { LayerSide, LayerType } from './types';

export type Locale = 'ru' | 'en' | 'zh';
export const LOCALES: readonly Locale[] = ['ru', 'en', 'zh'];
export const LOCALE_LABEL: Record<Locale, string> = { ru: 'RU', en: 'EN', zh: '中文' };
export const DONATE_URL = 'https://boosty.to/danusha/donate';

const STORAGE_KEY = 'gv-locale';

const RU = {
  'app.title': 'Gerber Viewer',
  'app.donate': 'Поблагодарить автора',
  'app.donateTitle': 'Поддержать проект на Boosty',
  'app.langAria': 'Язык интерфейса',
  'app.skipped': 'Пропущено: {count}',
  'app.panelHide': '⮜ Панель',
  'app.panelShow': 'Панель ⮞',
  'app.panelTitle': 'Свернуть/развернуть панель — плата на всю ширину',
  'app.backMapping': '← Маппинг',
  'app.newFile': 'Новый файл',
  'app.errorPrefix': 'Ошибка: {error}',
  'app.mappingHint': 'Проверьте маппинг и нажмите «Применить»',
  'app.readingArchive': 'Чтение архива…',
  'app.analyzingBoard': 'Анализ платы…',
  'app.updatingHoles': 'Обновление отверстий…',
  'app.building3d': 'Построение 3D-геометрии…',
  'app.glUnavailable': '3D-просмотр недоступен. Можно продолжить в 2D.',
  'app.build3dFailed': 'Не удалось построить 3D. Просмотр 2D доступен. {error}',

  'dropzone.title': 'Перетащите .zip с Gerber/Excellon',
  'dropzone.subtitle': 'или нажмите, чтобы выбрать файл — обработка только в браузере, ничего не отправляется на сервер',
  'dropzone.sampleBtn': '📋 Открыть пример платы',
  'dropzone.sampleHeavyBtn': '🧩 Сложная плата (8 слоёв, FPGA)',
  'dropzone.sample3dBtn': '🧊 Плата с 3D-деталями (STEP + CPL)',
  'dropzone.sampleLoading': 'Загрузка примера…',
  'dropzone.sampleError': 'Не удалось загрузить пример: {error}',
  'dropzone.devSamples': 'примеры (dev):',

  'mapping.heading': 'Маппинг слоёв ({count})',
  'mapping.colFile': 'Файл',
  'mapping.colType': 'Тип',
  'mapping.colSide': 'Сторона',
  'mapping.enableLayer': 'Включить слой {name}',
  'mapping.typeAria': 'Тип слоя {name}',
  'mapping.sideAria': 'Сторона слоя {name}',
  'mapping.moveUp': 'Выше',
  'mapping.moveDown': 'Ниже',
  'mapping.showLayerTitle': 'Показывать слой',
  'mapping.apply': 'Применить маппинг →',
  'mapping.applying': 'Анализ платы…',
  'mapping.srcContent': 'content',
  'mapping.srcX2': 'x2',
  'mapping.srcFilename': 'filename',
  'mapping.srcNone': 'none',

  'layers.title': 'Слои',
  'layers.all': 'Все',
  'layers.none': 'Ничего',
  'layers.groupTop': 'Верх',
  'layers.groupInner': 'Внутренние',
  'layers.groupBottom': 'Низ',
  'layers.groupDrill': 'Сверловка',
  'layers.groupOther': 'Прочее',
  'layers.maskColorTitle': 'Выбрать цвет паяльной маски',

  'metrics.heading': 'Параметры платы',
  'metrics.dimensions': 'Габариты, мм',
  'metrics.fromOutline': '(по контуру)',
  'metrics.fromBbox': '(по bbox)',
  'metrics.copperLayers': 'Слоёв меди',
  'metrics.minDrill': 'Мин. сверло',
  'metrics.holes': 'Отверстий',
  'metrics.unitMm': ' мм',
  'metrics.calculate': 'Рассчитать стоимость →',

  'viewer.top': 'Верх',
  'viewer.bottom': 'Низ',
  'viewer.to3d': '3D',
  'viewer.to3dTitle': '3D-просмотр',
  'viewer.to2d': '← 2D',
  'viewer.to2dTitle': 'Вернуться к 2D',
  'viewer.zoomOut': 'Уменьшить',
  'viewer.zoomIn': 'Увеличить',
  'viewer.fit': 'Вписать',
  'viewer.exportPng': 'PNG',
  'viewer.exportPngTitle': 'Сохранить PNG',
  'viewer.exportingPng': 'PNG…',
  'viewer.projTitle': 'Проекция',
  'viewer.persp': 'Перспектива',
  'viewer.ortho': 'Орто',
  'viewer.bgTitle': 'Фон',
  'viewer.bgTitle2d': 'Фон (виден сквозь отверстия)',
  'viewer.bgGraphite': 'Тёмный',
  'viewer.bgWhite': 'Белый',
  'viewer.bgGray': 'Серый',
  'viewer.bgBlack': 'Чёрный',
  'viewer.building3d': 'Построение 3D…',
  'viewer.building3dGeom': 'Построение 3D-геометрии…',
  'viewer.error3d': 'Ошибка 3D: {error}',
  'viewer.xray': 'X-Ray',
  'viewer.xrayTitle': 'Полупрозрачный текстолит для осмотра отверстий и обратной стороны (X)',
  'viewer.measure': 'Линейка',
  'viewer.measureTitle': 'Измерение расстояний между двумя точками (M, Esc — сброс)',
  'viewer.measurePickA': 'Кликните первую точку',
  'viewer.measurePickB': 'Кликните вторую точку',
  'viewer.unitMm': 'мм',
  'viewer.shortcutsTitle': 'Горячие клавиши: F вписать · T верх · B низ · 2/3 режим · M линейка · X X-Ray',

  'models.btn': '3D Детали',
  'models.btnTitle': 'Показать 3D-модели корпуса/деталей или Pick-and-Place (CPL)',
  'models.addFile': '+ 3D / CPL',
  'models.addFileTitle': 'Загрузить GLB, GLTF, WRL, STL, OBJ, STEP/STP или .pos/.csv поверх платы',
  'models.loading': 'Загрузка 3D-модели…',
  'models.loadingStep': 'Разбор и тесселяция STEP (WASM)…',
  'models.error': 'Ошибка 3D-модели: {error}',
  'models.visible': 'Видимость',
  'models.opacity': 'Прозрачность',
  'models.zOffset': 'Смещение Z',
  'models.scale': 'Масштаб',
  'models.scaleAuto': 'Авто',
  'models.rotX': 'Поворот X +90°',
  'models.rotZ': 'Поворот Z +90°',
  'models.flipY': 'Отразить Y',
  'models.reset': 'Сброс',
  'models.clear': 'Убрать',
  'models.count': 'Деталей: {count}',
  'models.allCpl': 'Все CPL (Верх + Низ)',
  'models.none': 'В архиве нет 3D/CPL — загрузите файл кнопкой выше',

  'layerType.copper': 'Медь',
  'layerType.soldermask': 'Паяльная маска',
  'layerType.silkscreen': 'Шелкография',
  'layerType.solderpaste': 'Паста',
  'layerType.outline': 'Контур',
  'layerType.drill': 'Сверловка',
  'layerType.drawing': 'Чертёж',
  'layerType.unknown': '— не задан —',

  'layerSide.top': 'Верх',
  'layerSide.bottom': 'Низ',
  'layerSide.inner': 'Внутр.',
  'layerSide.all': 'Обе',
  'layerSide.none': '—',
} as const;

export type TranslationKey = keyof typeof RU;

const EN: Record<TranslationKey, string> = {
  'app.title': 'Gerber Viewer',
  'app.donate': 'Support the author',
  'app.donateTitle': 'Support the project on Boosty',
  'app.langAria': 'Interface language',
  'app.skipped': 'Skipped: {count}',
  'app.panelHide': '⮜ Panel',
  'app.panelShow': 'Panel ⮞',
  'app.panelTitle': 'Collapse/expand panel — full-width board view',
  'app.backMapping': '← Mapping',
  'app.newFile': 'New file',
  'app.errorPrefix': 'Error: {error}',
  'app.mappingHint': 'Check the mapping and click “Apply”',
  'app.readingArchive': 'Reading archive…',
  'app.analyzingBoard': 'Analyzing board…',
  'app.updatingHoles': 'Updating holes…',
  'app.building3d': 'Building 3D geometry…',
  'app.glUnavailable': '3D view is unavailable. You can continue in 2D.',
  'app.build3dFailed': 'Failed to build 3D. 2D view is available. {error}',

  'dropzone.title': 'Drop a .zip with Gerber/Excellon files',
  'dropzone.subtitle': 'or click to choose a file — processed entirely in your browser, nothing is uploaded',
  'dropzone.sampleBtn': '📋 Open sample board',
  'dropzone.sampleHeavyBtn': '🧩 Complex board (8 layers, FPGA)',
  'dropzone.sample3dBtn': '🧊 Board with 3D parts (STEP + CPL)',
  'dropzone.sampleLoading': 'Loading sample…',
  'dropzone.sampleError': 'Failed to load sample: {error}',
  'dropzone.devSamples': 'samples (dev):',

  'mapping.heading': 'Layer mapping ({count})',
  'mapping.colFile': 'File',
  'mapping.colType': 'Type',
  'mapping.colSide': 'Side',
  'mapping.enableLayer': 'Enable layer {name}',
  'mapping.typeAria': 'Layer type for {name}',
  'mapping.sideAria': 'Layer side for {name}',
  'mapping.moveUp': 'Move up',
  'mapping.moveDown': 'Move down',
  'mapping.showLayerTitle': 'Show layer',
  'mapping.apply': 'Apply mapping →',
  'mapping.applying': 'Analyzing board…',
  'mapping.srcContent': 'content',
  'mapping.srcX2': 'x2',
  'mapping.srcFilename': 'filename',
  'mapping.srcNone': 'none',

  'layers.title': 'Layers',
  'layers.all': 'All',
  'layers.none': 'None',
  'layers.groupTop': 'Top',
  'layers.groupInner': 'Inner',
  'layers.groupBottom': 'Bottom',
  'layers.groupDrill': 'Drill',
  'layers.groupOther': 'Other',
  'layers.maskColorTitle': 'Choose solder mask color',

  'metrics.heading': 'Board parameters',
  'metrics.dimensions': 'Dimensions, mm',
  'metrics.fromOutline': '(from outline)',
  'metrics.fromBbox': '(from bbox)',
  'metrics.copperLayers': 'Copper layers',
  'metrics.minDrill': 'Min. drill',
  'metrics.holes': 'Holes',
  'metrics.unitMm': ' mm',
  'metrics.calculate': 'Calculate quote →',

  'viewer.top': 'Top',
  'viewer.bottom': 'Bottom',
  'viewer.to3d': '3D',
  'viewer.to3dTitle': '3D view',
  'viewer.to2d': '← 2D',
  'viewer.to2dTitle': 'Back to 2D',
  'viewer.zoomOut': 'Zoom out',
  'viewer.zoomIn': 'Zoom in',
  'viewer.fit': 'Fit',
  'viewer.exportPng': 'PNG',
  'viewer.exportPngTitle': 'Save PNG',
  'viewer.exportingPng': 'PNG…',
  'viewer.projTitle': 'Projection',
  'viewer.persp': 'Perspective',
  'viewer.ortho': 'Ortho',
  'viewer.bgTitle': 'Background',
  'viewer.bgTitle2d': 'Background (visible through holes)',
  'viewer.bgGraphite': 'Dark',
  'viewer.bgWhite': 'White',
  'viewer.bgGray': 'Gray',
  'viewer.bgBlack': 'Black',
  'viewer.building3d': 'Building 3D…',
  'viewer.building3dGeom': 'Building 3D geometry…',
  'viewer.error3d': '3D error: {error}',
  'viewer.xray': 'X-Ray',
  'viewer.xrayTitle': 'Translucent substrate to inspect vias and opposite side (X)',
  'viewer.measure': 'Measure',
  'viewer.measureTitle': 'Measure distance between two points (M, Esc to clear)',
  'viewer.measurePickA': 'Click first point',
  'viewer.measurePickB': 'Click second point',
  'viewer.unitMm': 'mm',
  'viewer.shortcutsTitle': 'Shortcuts: F fit · T top · B bottom · 2/3 mode · M measure · X X-Ray',

  'models.btn': '3D Parts',
  'models.btnTitle': 'Show 3D component models or Pick-and-Place (CPL)',
  'models.addFile': '+ 3D / CPL',
  'models.addFileTitle': 'Load GLB, GLTF, WRL, STL, OBJ, STEP/STP or .pos/.csv onto the board',
  'models.loading': 'Loading 3D model…',
  'models.loadingStep': 'Parsing and tessellating STEP (WASM)…',
  'models.error': '3D model error: {error}',
  'models.visible': 'Visible',
  'models.opacity': 'Opacity',
  'models.zOffset': 'Z offset',
  'models.scale': 'Scale',
  'models.scaleAuto': 'Auto',
  'models.rotX': 'Rotate X +90°',
  'models.rotZ': 'Rotate Z +90°',
  'models.flipY': 'Flip Y',
  'models.reset': 'Reset',
  'models.clear': 'Clear',
  'models.count': 'Parts: {count}',
  'models.allCpl': 'All CPL (Top + Bottom)',
  'models.none': 'No 3D/CPL files in archive — upload one above',

  'layerType.copper': 'Copper',
  'layerType.soldermask': 'Solder mask',
  'layerType.silkscreen': 'Silkscreen',
  'layerType.solderpaste': 'Solder paste',
  'layerType.outline': 'Outline',
  'layerType.drill': 'Drill',
  'layerType.drawing': 'Drawing',
  'layerType.unknown': '— unset —',

  'layerSide.top': 'Top',
  'layerSide.bottom': 'Bottom',
  'layerSide.inner': 'Inner',
  'layerSide.all': 'Both',
  'layerSide.none': '—',
};

const ZH: Record<TranslationKey, string> = {
  'app.title': 'Gerber Viewer',
  'app.donate': '支持作者',
  'app.donateTitle': '在 Boosty 支持本项目',
  'app.langAria': '界面语言',
  'app.skipped': '已跳过：{count}',
  'app.panelHide': '⮜ 面板',
  'app.panelShow': '面板 ⮞',
  'app.panelTitle': '收起/展开面板 — 全宽查看电路板',
  'app.backMapping': '← 图层映射',
  'app.newFile': '打开新文件',
  'app.errorPrefix': '错误：{error}',
  'app.mappingHint': '请检查图层映射后点击“应用”',
  'app.readingArchive': '正在读取压缩包…',
  'app.analyzingBoard': '正在分析电路板…',
  'app.updatingHoles': '正在更新钻孔…',
  'app.building3d': '正在构建 3D 几何体…',
  'app.glUnavailable': '3D 视图不可用，可继续使用 2D 视图。',
  'app.build3dFailed': '构建 3D 失败，仍可使用 2D 视图。{error}',

  'dropzone.title': '拖入包含 Gerber/Excellon 文件的 .zip',
  'dropzone.subtitle': '或点击选择文件 — 全部在浏览器本地处理，不会上传到服务器',
  'dropzone.sampleBtn': '📋 打开示例电路板',
  'dropzone.sampleHeavyBtn': '🧩 复杂多层板 (8 层 FPGA)',
  'dropzone.sample3dBtn': '🧊 带 3D 元件板 (STEP + CPL)',
  'dropzone.sampleLoading': '正在加载示例…',
  'dropzone.sampleError': '加载示例失败：{error}',
  'dropzone.devSamples': '示例 (dev)：',

  'mapping.heading': '图层映射 ({count})',
  'mapping.colFile': '文件',
  'mapping.colType': '类型',
  'mapping.colSide': '面',
  'mapping.enableLayer': '启用图层 {name}',
  'mapping.typeAria': '{name} 的图层类型',
  'mapping.sideAria': '{name} 的图层面',
  'mapping.moveUp': '上移',
  'mapping.moveDown': '下移',
  'mapping.showLayerTitle': '显示图层',
  'mapping.apply': '应用映射 →',
  'mapping.applying': '正在分析电路板…',
  'mapping.srcContent': 'content',
  'mapping.srcX2': 'x2',
  'mapping.srcFilename': 'filename',
  'mapping.srcNone': 'none',

  'layers.title': '图层',
  'layers.all': '全选',
  'layers.none': '全不选',
  'layers.groupTop': '顶层',
  'layers.groupInner': '内层',
  'layers.groupBottom': '底层',
  'layers.groupDrill': '钻孔',
  'layers.groupOther': '其他',
  'layers.maskColorTitle': '选择阻焊层颜色',

  'metrics.heading': '电路板参数',
  'metrics.dimensions': '尺寸，mm',
  'metrics.fromOutline': '(按外形)',
  'metrics.fromBbox': '(按边界框)',
  'metrics.copperLayers': '铜层数',
  'metrics.minDrill': '最小钻孔',
  'metrics.holes': '孔数',
  'metrics.unitMm': ' mm',
  'metrics.calculate': '计算报价 →',

  'viewer.top': '顶面',
  'viewer.bottom': '底面',
  'viewer.to3d': '3D',
  'viewer.to3dTitle': '3D 视图',
  'viewer.to2d': '← 2D',
  'viewer.to2dTitle': '返回 2D',
  'viewer.zoomOut': '缩小',
  'viewer.zoomIn': '放大',
  'viewer.fit': '适应窗口',
  'viewer.exportPng': 'PNG',
  'viewer.exportPngTitle': '保存 PNG',
  'viewer.exportingPng': 'PNG…',
  'viewer.projTitle': '投影',
  'viewer.persp': '透视',
  'viewer.ortho': '正交',
  'viewer.bgTitle': '背景',
  'viewer.bgTitle2d': '背景（透过钻孔可见）',
  'viewer.bgGraphite': '深色',
  'viewer.bgWhite': '白色',
  'viewer.bgGray': '灰色',
  'viewer.bgBlack': '黑色',
  'viewer.building3d': '正在构建 3D…',
  'viewer.building3dGeom': '正在构建 3D 几何体…',
  'viewer.error3d': '3D 错误：{error}',
  'viewer.xray': '透视',
  'viewer.xrayTitle': '半透明基材，便于查看过孔与背面 (X)',
  'viewer.measure': '测量',
  'viewer.measureTitle': '测量两点间距 (M，Esc 清除)',
  'viewer.measurePickA': '点击起点',
  'viewer.measurePickB': '点击终点',
  'viewer.unitMm': 'mm',
  'viewer.shortcutsTitle': '快捷键：F 适应 · T 顶面 · B 底面 · 2/3 模式 · M 测量 · X 透视',

  'models.btn': '3D 元件',
  'models.btnTitle': '显示 3D 模型或贴片坐标文件 (CPL)',
  'models.addFile': '+ 3D / CPL',
  'models.addFileTitle': '叠加加载 GLB、GLTF、WRL、STL、OBJ、STEP/STP 或 .pos/.csv',
  'models.loading': '正在加载 3D 模型…',
  'models.loadingStep': '正在解析并三角化 STEP (WASM)…',
  'models.error': '3D 模型错误：{error}',
  'models.visible': '显示',
  'models.opacity': '透明度',
  'models.zOffset': 'Z 偏移',
  'models.scale': '缩放',
  'models.scaleAuto': '自动',
  'models.rotX': '绕 X 旋转 +90°',
  'models.rotZ': '绕 Z 旋转 +90°',
  'models.flipY': '翻转 Y',
  'models.reset': '重置',
  'models.clear': '清除',
  'models.count': '元件数：{count}',
  'models.allCpl': '全部 CPL (顶面 + 底面)',
  'models.none': '压缩包中无 3D/CPL 文件 — 请点击上方按钮上传',

  'layerType.copper': '铜箔',
  'layerType.soldermask': '阻焊层',
  'layerType.silkscreen': '丝印层',
  'layerType.solderpaste': '锡膏层',
  'layerType.outline': '外形',
  'layerType.drill': '钻孔',
  'layerType.drawing': '图纸',
  'layerType.unknown': '— 未指定 —',

  'layerSide.top': '顶层',
  'layerSide.bottom': '底层',
  'layerSide.inner': '内层',
  'layerSide.all': '双面',
  'layerSide.none': '—',
};

export const MESSAGES: Record<Locale, Record<TranslationKey, string>> = {
  ru: RU,
  en: EN,
  zh: ZH,
};

function isLocale(v: string | null | undefined): v is Locale {
  return v === 'ru' || v === 'en' || v === 'zh';
}

export function detectLocale(): Locale {
  try {
    if (typeof window !== 'undefined' && window.location?.search) {
      const lang = new URLSearchParams(window.location.search).get('lang')?.toLowerCase();
      if (isLocale(lang)) return lang;
    }
  } catch { /* ignore */ }
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(STORAGE_KEY)?.toLowerCase();
      if (isLocale(saved)) return saved;
    }
  } catch { /* ignore */ }
  try {
    if (typeof navigator !== 'undefined' && navigator.language) {
      const nav = navigator.language.toLowerCase();
      if (nav.startsWith('zh')) return 'zh';
      if (nav.startsWith('en')) return 'en';
    }
  } catch { /* ignore */ }
  return 'ru';
}

let currentLocale: Locale | null = null;

export function getLocale(): Locale {
  if (!currentLocale) currentLocale = detectLocale();
  return currentLocale;
}

export function setLocale(locale: Locale): void {
  currentLocale = locale;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, locale);
  } catch { /* ignore */ }
  try {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.lang = locale;
    }
  } catch { /* ignore */ }
}

export function translate(
  locale: Locale,
  key: TranslationKey,
  vars?: Record<string, string | number>,
): string {
  const dict = MESSAGES[locale] ?? RU;
  let s = dict[key] ?? RU[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      s = s.split(`{${k}}`).join(String(v));
    }
  }
  return s;
}

export function translateLayerType(type: LayerType, locale: Locale): string {
  return translate(locale, `layerType.${type}` as TranslationKey);
}

export function translateLayerSide(side: LayerSide | string | null | undefined, locale: Locale): string {
  if (side === 'top' || side === 'bottom' || side === 'inner' || side === 'all') {
    return translate(locale, `layerSide.${side}` as TranslationKey);
  }
  return translate(locale, 'layerSide.none');
}

// --- Перевод предупреждений из core/metrics.ts без изменения протокола воркера ---
const EXACT_WARNINGS: Record<string, { en: string; zh: string }> = {
  'Слой контура (outline) не найден — габариты вычислены по габаритному прямоугольнику слоёв.': {
    en: 'Outline layer not found — dimensions were computed from the layer bounding box.',
    zh: '未找到外形层 (outline) — 尺寸按图层边界框计算。',
  },
  'Файлы сверловки (Excellon) не найдены — минимальный диаметр и число отверстий недоступны.': {
    en: 'No Excellon drill files found — minimum drill diameter and hole count are unavailable.',
    zh: '未找到钻孔文件 (Excellon) — 无法获取最小孔径和孔数。',
  },
  'Медные слои не определены — задайте тип «copper» нужным файлам в таблице.': {
    en: 'No copper layers detected — assign type “copper” to the appropriate files in the table.',
    zh: '未检测到铜层 — 请在表格中将对应文件设为“铜箔 (copper)”。',
  },
  'Не удалось вычислить габариты платы.': {
    en: 'Could not compute board dimensions.',
    zh: '无法计算电路板尺寸。',
  },
};

export function translateWarning(msg: string, locale: Locale): string {
  if (locale === 'ru') return msg;
  const exact = EXACT_WARNINGS[msg];
  if (exact) return exact[locale];
  const unk = msg.match(/^Не распознаны слои \((\d+)\): (.+)\. Задайте им тип в таблице маппинга\.$/);
  if (unk) {
    return locale === 'en'
      ? `Unrecognized layers (${unk[1]}): ${unk[2]}. Assign their type in the mapping table.`
      : `未识别的图层 (${unk[1]})：${unk[2]}。请在映射表中指定类型。`;
  }
  return msg;
}

// --- Перевод статусов прогресса из analysis.ts, pcb.worker.ts, geomTask.worker.ts, boardGeom.ts ---
const EXACT_PROGRESS: Record<string, { en: string; zh: string }> = {
  'Чтение архива…': { en: 'Reading archive…', zh: '正在读取压缩包…' },
  'Анализ платы…': { en: 'Analyzing board…', zh: '正在分析电路板…' },
  'Рендер платы…': { en: 'Rendering board…', zh: '正在渲染电路板…' },
  'Парсинг сверловки…': { en: 'Parsing drill files…', zh: '正在解析钻孔文件…' },
  'Плоттинг слоёв…': { en: 'Plotting layers…', zh: '正在绘图图层…' },
  'Обновление отверстий…': { en: 'Updating holes…', zh: '正在更新钻孔…' },
  'Построение 3D…': { en: 'Building 3D…', zh: '正在构建 3D…' },
  'Построение 3D-геометрии…': { en: 'Building 3D geometry…', zh: '正在构建 3D 几何体…' },
  '3D: сверловка выбранных файлов…': { en: '3D: processing selected drill files…', zh: '3D：正在处理所选钻孔文件…' },
  '3D: текстолит…': { en: '3D: substrate…', zh: '3D：正在生成基材…' },
  '3D: медь (верх)…': { en: '3D: copper (top)…', zh: '3D：铜层（顶层）…' },
  '3D: медь (низ)…': { en: '3D: copper (bottom)…', zh: '3D：铜层（底层）…' },
  '3D: маска (верх)…': { en: '3D: solder mask (top)…', zh: '3D：阻焊层（顶层）…' },
  '3D: маска (низ)…': { en: '3D: solder mask (bottom)…', zh: '3D：阻焊层（底层）…' },
  '3D: плоттинг меди (верх)…': { en: '3D: plotting copper (top)…', zh: '3D：正在绘制铜层（顶层）…' },
  '3D: плоттинг меди (низ)…': { en: '3D: plotting copper (bottom)…', zh: '3D：正在绘制铜层（底层）…' },
  '3D: плоттинг маски/шелка (верх)…': { en: '3D: plotting mask/silk (top)…', zh: '3D：正在绘制阻焊/丝印（顶层）…' },
  '3D: плоттинг маски/шелка (низ)…': { en: '3D: plotting mask/silk (bottom)…', zh: '3D：正在绘制阻焊/丝印（底层）…' },
};

export function translateProgress(msg: string, locale: Locale): string {
  if (locale === 'ru') return msg;
  const exact = EXACT_PROGRESS[msg];
  if (exact) return exact[locale];
  const unz = msg.match(/^Распаковка (\d+) файлов…$/);
  if (unz) {
    return locale === 'en'
      ? `Extracting ${unz[1]} files…`
      : `正在解压 ${unz[1]} 个文件…`;
  }
  return msg;
}
