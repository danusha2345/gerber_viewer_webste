// Мост iframe → родительское окно (WordPress): метрики в калькулятор стоимости и
// исходный .zip в Contact Form 7. Ничего не уходит на сервер — только postMessage родителю.
//
// Протокол (viewer → parent):
//   { type: 'gerber-viewer:ready' }                         — вьювер загрузился
//   { type: 'gerber-viewer:reset' }                         — предыдущая заявка недействительна
//   { type: 'gerber-viewer:metrics', metrics, fileName }    — после анализа (живое превью)
//   { type: 'gerber-viewer:quote',   metrics, fileName, file } — по кнопке «Рассчитать стоимость»
//                                                                (file: оригинальный File .zip)

export interface QuoteMetrics {
  /** длина X, мм */
  length: number | null;
  /** ширина Y, мм */
  width: number | null;
  /** число слоёв меди */
  layersCount: number;
  /** мин. диаметр отверстия, мм */
  minDrill: number | null;
  /** число отверстий */
  holeCount: number;
}

const inIframe = (): boolean => {
  try { return window.parent && window.parent !== window; } catch { return true; }
};

// origin родителя: из ?parentOrigin=, иначе из document.referrer, иначе '*' (широко, но без данных
// сверх метрик/файла, которые юзер и так грузит). Явно заданный origin — безопаснее.
let cachedOrigin: string | null = null;
const parentOrigin = (): string => {
  if (cachedOrigin) return cachedOrigin;
  const p = new URLSearchParams(location.search).get('parentOrigin');
  if (p) {
    try {
      const u = new URL(p);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        return (cachedOrigin = u.origin);
      }
      console.warn('[bridge] неверный протокол parentOrigin, игнорируем:', p);
    } catch {
      console.warn('[bridge] некорректный parentOrigin, игнорируем:', p);
    }
  }
  try {
    if (document.referrer) {
      const ref = new URL(document.referrer);
      if (ref.protocol === 'http:' || ref.protocol === 'https:') return (cachedOrigin = ref.origin);
    }
  } catch { /* noop */ }
  console.warn('[bridge] parentOrigin не задан и document.referrer недоступен — fallback на "*"');
  return (cachedOrigin = '*');
};

const send = (msg: Record<string, unknown>): void => {
  if (!inIframe()) { console.log('[bridge] standalone (нет родителя):', msg); return; }
  const targetOrigin = parentOrigin();
  if (targetOrigin === '*' && msg.type === 'gerber-viewer:quote' && msg.file != null) {
    console.warn('[bridge] не отправляем File на origin "*" — укажите ?parentOrigin=');
    msg = { ...msg, file: null };
  }
  try { window.parent.postMessage(msg, targetOrigin); }
  catch (e) { console.warn('[bridge] postMessage не удался:', e); }
};

export const postReady = (): void => send({ type: 'gerber-viewer:ready' });

export const postReset = (): void => send({ type: 'gerber-viewer:reset' });

export const postMetrics = (metrics: QuoteMetrics, fileName: string): void =>
  send({ type: 'gerber-viewer:metrics', metrics, fileName });

// file передаётся структурным клонированием (File/Blob клонируются) — родитель кладёт его в CF7
export const postQuote = (metrics: QuoteMetrics, fileName: string, file: File | null): void =>
  send({ type: 'gerber-viewer:quote', metrics, fileName, file });
