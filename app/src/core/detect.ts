// Определение типа файлов в архиве платы.
// Стратегия (по убыванию авторитетности): содержимое (класс файла) -> X2 FileFunction
// -> имя файла (whats-that-gerber) -> 'unknown' (правит пользователь в таблице).
// Спайки показали: filename-детекта мало (ekf2/hellboard/orcad/README/Allegro ломаются),
// поэтому КЛАСС файла (gerber/drill/other) определяется ТОЛЬКО по содержимому.

import type { Detection, FileClass, LayerSide, LayerType } from './types';

// @sctg/* помечены type:module, но реально CJS (export =) — их .d.ts ломает дефолтный
// импорт под bundler-резолюцией. Берём через namespace+каст; рантайм (esbuild) видит CJS.
import * as wtgNs from '@sctg/whats-that-gerber';
type WtgResult = Record<string, { type: string | null; side: string | null }>;
const whatsThatGerber = (((wtgNs as Record<string, unknown>).default ?? wtgNs) as
  (filenames: readonly string[]) => WtgResult);

// --- 1. КЛАСС файла по содержимому (перебивает расширение) ---
// Gerber RS-274X: параметры в %...%: %FS, %MO, %AD
// Excellon/XNC: M48 заголовок, либо строки инструментов T..C.., METRIC/INCH
export function classifyContent(content: string): FileClass {
  if (typeof content !== 'string' || !content.length) return 'other';
  const head = content.slice(0, 8192); // заголовка достаточно
  const isGerber = /%(FSLA|FSTA|MOMM|MOIN|ADD)/.test(head);
  const isDrill =
    /^\s*M48\b/m.test(head) ||
    /;\s*(FILE_FORMAT|TYPE=|HEADER)/i.test(head) ||
    (/^\s*T\d+C[\d.]/m.test(head) && !/%FS|%MO|%AD/.test(content));
  if (isGerber) return 'gerber'; // gerber приоритетнее (в нём всегда есть %FS/%MO/%AD)
  if (isDrill) return 'drill';
  return 'other';
}

// --- 2. X2 FileFunction (сырой текст; gerber-parser его выбрасывает) ---
// Формы: "%TF.FileFunction,Copper,L1,Top*%" или "G04 #@! TF.FileFunction,Copper,L1,Top*"
const FF_RE = /TF\.FileFunction,([^*%\n\r]+)/i;

export function fileFunctionType(
  content: string
): { type: LayerType; side: LayerSide; source: 'x2' } | null {
  const m = content.match(FF_RE);
  if (!m) return null;
  const parts = m[1].split(',').map((s) => s.trim());
  const fn = (parts[0] || '').toLowerCase();
  const sideOf = (tok: string | undefined): LayerSide => {
    const t = (tok || '').toLowerCase();
    if (t === 'top') return 'top';
    if (t === 'bot' || t === 'bottom') return 'bottom';
    if (t === 'inr' || t === 'inner') return 'inner';
    return null;
  };
  switch (fn) {
    case 'copper':
      return { type: 'copper', side: sideOf(parts[2]) || 'inner', source: 'x2' };
    case 'soldermask':
      return { type: 'soldermask', side: sideOf(parts[1]) || 'all', source: 'x2' };
    case 'legend':
      return { type: 'silkscreen', side: sideOf(parts[1]) || 'all', source: 'x2' };
    case 'paste':
      return { type: 'solderpaste', side: sideOf(parts[1]) || 'all', source: 'x2' };
    case 'profile':
      return { type: 'outline', side: 'all', source: 'x2' };
    default:
      return null;
  }
}

// --- 3. Единицы Excellon из заголовка (gerber-parser иногда отдаёт null) ---
export function drillUnits(content: string): 'mm' | 'in' | null {
  const head = content.slice(0, 8192);
  if (/^\s*METRIC\b/im.test(head) || /\bM71\b/.test(head)) return 'mm';
  if (/^\s*INCH\b/im.test(head) || /\bM72\b/.test(head)) return 'in';
  if (/;\s*FILE_FORMAT/i.test(head) && /INCH/i.test(head)) return 'in';
  return null;
}

/**
 * Формат координат Excellon, когда он НЕ объявлен в файле (нет FILE_FORMAT/FMAT/
 * ;FORMAT/LZ/TZ и координаты без десятичной точки). Такие файлы (напр. Allegro,
 * SUPPRESS-LEAD/TRAIL-ZEROES NO) пишут координаты фиксированной ширины, а парсер
 * по умолчанию читает их как 2.4 (inch) с trailing-подавлением → координаты в
 * 10 раз меньше, все отверстия слипаются у угла платы. Если все координаты одной
 * длины и она не совпадает с дефолтом — вычисляем places по ширине.
 */
export function detectDrillFormat(content: string): { places: [number, number]; zero: 'L' | 'T' } | null {
  const head = content.slice(0, 8192);
  // формат объявлен явно → парсер справится сам
  if (/;\s*FILE_FORMAT\s*=/i.test(head)) return null; // Altium
  if (/;\s*FORMAT\s*=?\s*\{/i.test(head)) return null; // KiCad
  if (/\b(?:METRIC|INCH)\s*,\s*(?:LZ|TZ)/i.test(head)) return null; // подавление объявлено
  if (/\bFMAT\b/.test(head)) return null;

  let len = 0;
  let count = 0;
  for (const line of content.split(/\r?\n/)) {
    if (line[0] !== 'X' && line[0] !== 'Y') continue;
    for (const m of line.matchAll(/[XY](-?)(\d+(?:\.\d+)?)/g)) {
      if (m[2].includes('.')) return null; // явная десятичная точка — формат не нужен
      if (!len) len = m[2].length;
      else if (m[2].length !== len) return null; // ширина плавает → есть подавление нулей
      count++;
    }
    if (count >= 400) break;
  }
  if (count < 4 || !len) return null;
  const inch = drillUnits(content) !== 'mm';
  // типовые фикс-ширины: inch 2.4 (дефолт), 2.5, 3.5; metric 3.3 (дефолт), 3.4, 4.4
  const trailing = inch ? (len <= 6 ? 4 : 5) : (len <= 6 ? 3 : 4);
  const leading = len - trailing;
  if (leading < 1 || leading > 4) return null;
  const dflt: [number, number] = inch ? [2, 4] : [3, 3];
  if (leading === dflt[0] && trailing === dflt[1]) return null; // совпало с дефолтом
  return { places: [leading, trailing], zero: 'L' }; // фикс-ширина: padLeft — no-op
}

/**
 * Итоговые единицы Excellon: шапка приоритетна; иначе эвристика по максимальному
 * диаметру инструмента (дюймовые свёрла ~0.01–0.25", метрические ~0.2–6мм;
 * максимум < 0.16 практически наверняка дюймы).
 */
export function resolveDrillUnits(content: string, maxToolDiaRaw?: number): 'mm' | 'in' {
  const header = drillUnits(content);
  if (header) return header;
  if (typeof maxToolDiaRaw === 'number' && maxToolDiaRaw > 0 && maxToolDiaRaw < 0.16) return 'in';
  return 'mm';
}

/** Карта имён по вендорским конвенциям (Altium/Protel, gEDA, Allegro .art, OrCAD) —
 *  для этих схем авторитетнее whats-that-gerber (он их не знает и отдаёт 'drawing'). */
function vendorName(filename: string): { type: LayerType; side: LayerSide; conf: 'high' | 'low' } | null {
  const f = filename.toLowerCase();

  // Legacy EKF-style CAD экспортируют l0.grb…lN.grb (l0 — solder, l1 — component).
  // Стороны определяются только для полного набора в classifyFiles; имя — эвристика.
  if (/^l\d+\.grb$/.test(f)) return { type: 'copper', side: 'inner', conf: 'low' };

  // gEDA/PCB: <плата>.<роль>.gbr
  const geda = f.match(/\.([a-z]+\d*)\.gbr$/);
  if (geda) {
    const r = geda[1];
    if (r === 'front') return { type: 'copper', side: 'top', conf: 'high' };
    if (r === 'back') return { type: 'copper', side: 'bottom', conf: 'high' };
    if (/^group\d+$/.test(r)) return { type: 'copper', side: 'inner', conf: 'high' };
    if (r === 'frontmask' || r === 'topmask') return { type: 'soldermask', side: 'top', conf: 'high' };
    if (r === 'backmask' || r === 'bottommask') return { type: 'soldermask', side: 'bottom', conf: 'high' };
    if (r === 'frontsilk' || r === 'topsilk') return { type: 'silkscreen', side: 'top', conf: 'high' };
    if (r === 'backsilk' || r === 'bottomsilk') return { type: 'silkscreen', side: 'bottom', conf: 'high' };
    if (r === 'frontpaste' || r === 'toppaste') return { type: 'solderpaste', side: 'top', conf: 'high' };
    if (r === 'backpaste' || r === 'bottompaste') return { type: 'solderpaste', side: 'bottom', conf: 'high' };
    if (r === 'outline') return { type: 'outline', side: 'all', conf: 'high' };
    if (r === 'fab') return { type: 'drawing', side: 'all', conf: 'low' };
  }

  // Cadence Allegro: <плата>_<роль>.art
  const art = f.match(/(?:^|[._-])([a-z]+\d*)\.art$/);
  if (art) {
    const r = art[1];
    const lyr = r.match(/^lyr(\d+)$/);
    // сторона lyrN уточняется пост-обработкой в classifyFiles (min→top, max→bottom)
    if (lyr) return { type: 'copper', side: 'inner', conf: 'low' };
    if (r === 'smc') return { type: 'soldermask', side: 'top', conf: 'high' };
    if (r === 'sms') return { type: 'soldermask', side: 'bottom', conf: 'high' };
    if (r === 'spc') return { type: 'solderpaste', side: 'top', conf: 'high' };
    if (r === 'sps') return { type: 'solderpaste', side: 'bottom', conf: 'high' };
    if (r === 'tslk' || r === 'ssc') return { type: 'silkscreen', side: 'top', conf: 'high' };
    if (r === 'bslk' || r === 'sss') return { type: 'silkscreen', side: 'bottom', conf: 'high' };
    if (/^(assy|fab)\d*$/.test(r)) return { type: 'drawing', side: 'all', conf: 'low' };
  }

  // OrCAD: чертежи сверловки/сборки (не данные) — иначе wtg принимает .drd за контур
  // и габариты платы раздуваются рамкой/легендой чертежа
  if (/\.(drd|ast|asb)$/.test(f)) return { type: 'drawing', side: 'all', conf: 'low' };

  return altiumExt(filename);
}

/** Карта расширений Altium/Protel → тип/сторона слоя (для Altium-файлов авторитетна). */
function altiumExt(filename: string): { type: LayerType; side: LayerSide; conf: 'high' | 'low' } | null {
  const m = filename.toLowerCase().match(/\.([a-z]+\d*)$/);
  if (!m) return null;
  const e = m[1];
  // медь
  if (e === 'gtl') return { type: 'copper', side: 'top', conf: 'high' };
  if (e === 'gbl') return { type: 'copper', side: 'bottom', conf: 'high' };
  if (e === 'gpt' || e === 'gpb') return { type: 'drawing', side: 'all', conf: 'low' }; // pad master
  if (/^g\d+$/.test(e) || /^gp\d+$/.test(e)) return { type: 'copper', side: 'inner', conf: 'high' }; // G1/G2 сигнал, GP1 план
  // маска / шелк / паста
  if (e === 'gts') return { type: 'soldermask', side: 'top', conf: 'high' };
  if (e === 'gbs') return { type: 'soldermask', side: 'bottom', conf: 'high' };
  if (e === 'gto') return { type: 'silkscreen', side: 'top', conf: 'high' };
  if (e === 'gbo') return { type: 'silkscreen', side: 'bottom', conf: 'high' };
  if (e === 'gtp') return { type: 'solderpaste', side: 'top', conf: 'high' };
  if (e === 'gbp') return { type: 'solderpaste', side: 'bottom', conf: 'high' };
  // механика/контур (часто несёт контур платы) и keep-out
  if (/^gm\d+$/.test(e) || e === 'gko') return { type: 'outline', side: 'all', conf: 'low' };
  // документные чертежи сверловки (gerber, не данные Excellon)
  if (/^gd\d+$/.test(e) || /^gg\d+$/.test(e)) return { type: 'drawing', side: 'all', conf: 'low' };
  return null;
}

/** Классификация одного файла */
export function detectFile(filename: string, content: string): Detection {
  const cls = classifyContent(content);

  if (cls === 'other') {
    return { class: 'other', type: 'unknown', side: null, source: 'content', confidence: 'high' };
  }
  if (cls === 'drill') {
    return { class: 'drill', type: 'drill', side: 'all', source: 'content', confidence: 'high' };
  }

  // gerber -> уточняем тип
  const ff = fileFunctionType(content);
  if (ff) {
    return { class: 'gerber', type: ff.type, side: ff.side, source: 'x2', confidence: 'high' };
  }
  // Вендорские конвенции имён (Altium/Protel, gEDA, Allegro, OrCAD) — авторитетнее whats-that-gerber
  const ax = vendorName(filename);
  if (ax) return { class: 'gerber', type: ax.type, side: ax.side, source: 'filename', confidence: ax.conf };
  const wtg = whatsThatGerber([filename])[filename];
  if (wtg && wtg.type && wtg.type !== 'drill') {
    // 'drawing' у whats-that-gerber фактически = «не знаю» (нераспознанные имена,
    // напр. Allegro lyr1/smc/tslk) -> низкая уверенность, чтобы UI предложил правку.
    const confidence = wtg.type === 'drawing' ? 'low' : 'medium';
    return {
      class: 'gerber',
      type: wtg.type as LayerType,
      side: (wtg.side as LayerSide) || 'all',
      source: 'filename',
      confidence,
    };
  }
  return { class: 'gerber', type: 'unknown', side: null, source: 'none', confidence: 'low' };
}

/** Классифицировать весь набор {filename: content} */
export function detectArchive(files: Record<string, string>): Record<string, Detection> {
  const out: Record<string, Detection> = {};
  for (const [name, content] of Object.entries(files)) out[name] = detectFile(name, content);
  return out;
}
