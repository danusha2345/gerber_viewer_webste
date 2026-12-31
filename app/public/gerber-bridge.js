/*!
 * Gerber Viewer ↔ WordPress мост (конфиг-управляемый, без сборки и зависимостей).
 *
 * Принимает сообщения из iframe-вьювера и:
 *   • заполняет поля калькулятора стоимости значениями метрик;
 *   • кладёт исходный .zip в файловое поле Contact Form 7 (через DataTransfer).
 * Ничего не уходит на сторонний сервер — только обмен внутри браузера.
 *
 * Подключение на странице WordPress:
 *   <iframe id="gerber-viewer"
 *           src="https://ВАШ-ВЬЮВЕР/?parentOrigin=https://ВАШ-САЙT"
 *           style="width:100%;height:680px;border:0"></iframe>
 *   <script src="/wp-content/uploads/gerber-bridge.js"></script>
 *   <script>
 *     GerberBridge.init({
 *       viewerOrigin: 'https://ВАШ-ВЬЮВЕР',          // проверка источника сообщений (важно для безопасности)
 *       fields: {                                     // CSS-селектор поля калькулятора ← ключ метрики
 *         length:      '#calc-length',                // длина, мм
 *         width:       '#calc-width',                 // ширина, мм
 *         layersCount: '#calc-layers',                // слоёв меди
 *         minDrill:    '#calc-drill',                 // мин. сверло, мм
 *         holeCount:   '#calc-holes'                  // число отверстий
 *       },
 *       fileInput: 'form.wpcf7-form input[type="file"]', // файловое поле CF7 для архива
 *       round: { length: 1, width: 1, minDrill: 2 },     // знаков после запятой (опц.)
 *       onMetrics: null,   // function(metrics, fileName) — свой обработчик (опц.)
 *       onReset:   null,   // function() — очистить состояние предыдущей заявки (опц.)
 *       onQuote:   null    // function(metrics, file, fileName, attached) (опц.)
 *     });
 *   </script>
 */
(function (global) {
  'use strict';

  function setFieldValue(el, value) {
    if (!el) return;
    el.value = value;
    // диспатчим input+change — чтобы среагировали и нативные формы, и React/Vue/jQuery-калькуляторы
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function fmt(v, digits) {
    if (v === null || v === undefined || isNaN(v)) return '';
    return (digits !== null && digits !== undefined) ? Number(v).toFixed(digits) : String(v);
  }

  function fillFields(cfg, metrics) {
    var fields = cfg.fields || {};
    var round = cfg.round || {};
    Object.keys(fields).forEach(function (key) {
      if (!(key in metrics)) return;
      var el = document.querySelector(fields[key]);
      if (!el) { console.warn('[GerberBridge] поле не найдено:', key, fields[key]); return; }
      setFieldValue(el, fmt(metrics[key], round[key]));
    });
  }

  function clearFile(cfg) {
    var input = cfg.fileInput && document.querySelector(cfg.fileInput);
    if (input) {
      input.value = '';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return input;
  }

  function injectFile(cfg, file, fileName) {
    var input = clearFile(cfg); // при сбое не оставлять вручную выбранный старый ZIP
    if (!file || !cfg.fileInput) return false;
    if (!input) { console.warn('[GerberBridge] файловое поле CF7 не найдено:', cfg.fileInput); return false; }
    try {
      var f = (file instanceof File) ? file : new File([file], fileName || 'gerber.zip', { type: 'application/zip' });
      var dt = new DataTransfer();
      dt.items.add(f);
      input.files = dt.files;                          // программно подставляем файл в <input type=file>
      input.dispatchEvent(new Event('change', { bubbles: true })); // CF7 валидирует на change
      return true;
    } catch (e) {
      console.warn('[GerberBridge] не удалось положить файл в CF7:', e);
      return false;
    }
  }

  function resetQuote(cfg) {
    Object.keys(cfg.fields || {}).forEach(function (key) {
      setFieldValue(document.querySelector(cfg.fields[key]), '');
    });
    clearFile(cfg);
    if (typeof cfg.onReset === 'function') cfg.onReset();
  }

  function init(cfg) {
    cfg = cfg || {};
    var origin = cfg.viewerOrigin || null;
    if (!origin) {
      console.warn('[GerberBridge] viewerOrigin не задан — сообщения принимаются от любого origin');
    }
    var iframeCfg = cfg.iframe || null;
    if (typeof iframeCfg === 'string' && !document.querySelector(iframeCfg)) {
      console.warn('[GerberBridge] iframe не найден:', iframeCfg);
    }

    window.addEventListener('message', function (ev) {
      if (origin && ev.origin !== origin) return;       // принимаем сообщения только от своего вьювера
      if (iframeCfg) {
        var iframeEl = (typeof iframeCfg === 'string') ? document.querySelector(iframeCfg) : iframeCfg;
        if (!iframeEl || ev.source !== iframeEl.contentWindow) return;
      }
      var d = ev.data;
      if (!d || typeof d !== 'object' || !d.type) return;

      switch (d.type) {
        case 'gerber-viewer:ready':
          if (typeof cfg.onReady === 'function') cfg.onReady();
          break;
        case 'gerber-viewer:reset':
          resetQuote(cfg);
          break;
        case 'gerber-viewer:metrics':                   // живое превью после анализа
          resetQuote(cfg); // preview новой платы не должен сохранять ZIP предыдущей заявки
          fillFields(cfg, d.metrics || {});
          if (typeof cfg.onMetrics === 'function') cfg.onMetrics(d.metrics, d.fileName);
          break;
        case 'gerber-viewer:quote':                     // кнопка «Рассчитать стоимость»
          fillFields(cfg, d.metrics || {});
          var attached = injectFile(cfg, d.file, d.fileName);
          if (typeof cfg.onQuote === 'function') cfg.onQuote(d.metrics, d.file, d.fileName, attached);
          break;
      }
    });
  }

  global.GerberBridge = { init: init };
})(window);
