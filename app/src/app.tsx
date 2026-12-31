import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import './core/boot-polyfills';
import { PcbWorker } from './core/workerClient';
import { postMetrics, postQuote, postReady, postReset } from './core/bridge';
import { exportSvgToPng } from './core/exportPng';
import { DEFAULT_MASK_COLOR } from './core/buildBoard';
import { sortLayersStackup } from './core/layerMeta';
import {
  getLocale, LOCALE_LABEL, LOCALES, setLocale as persistLocale,
  translate, translateProgress, type Locale,
} from './core/i18n';
import type { MappingEntry } from './core/pcb.worker';
import type { AnalyzeResult, ArchiveExtras, LayerEntry } from './core/types';
import { DonateBadge, DropZone } from './components/DropZone';
import { MappingTable } from './components/MappingTable';
import { LayerPanel } from './components/LayerPanel';
import { MetricsPanel } from './components/MetricsPanel';
import { Viewer2D } from './components/Viewer2D';
import { ViewerGL, type InitView2D } from './components/ViewerGL';

type Phase = 'idle' | 'busy' | 'mapping' | 'viewing';
const compactScreen = () => window.matchMedia('(max-width: 820px), (max-height: 500px)').matches;

function LangSwitch({ locale, onChange }: { locale: Locale; onChange: (l: Locale) => void }) {
  return (
    <div class="lang-switch" role="group" aria-label={translate(locale, 'app.langAria')}>
      {LOCALES.map((l) => (
        <button
          key={l}
          type="button"
          class={locale === l ? 'on' : ''}
          aria-pressed={locale === l}
          onClick={() => onChange(l)}
        >
          {LOCALE_LABEL[l]}
        </button>
      ))}
    </div>
  );
}

export function App() {
  const [locale, setLocaleState] = useState<Locale>(() => getLocale());
  const t = useCallback(
    (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate(locale, key, vars),
    [locale],
  );
  const changeLocale = useCallback((next: Locale) => {
    persistLocale(next);
    setLocaleState(next);
  }, []);
  useEffect(() => {
    try {
      document.documentElement.lang = locale;
      document.title = translate(locale, 'app.title');
    } catch { /* ignore */ }
  }, [locale]);

  const workerRef = useRef<PcbWorker | null>(null);
  const getWorker = () => (workerRef.current ??= new PcbWorker());
  const boardVersion = useRef(0);
  const reanalyzeRef = useRef(0);

  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState('');
  const originalFile = useRef<File | null>(null);
  const [layers, setLayers] = useState<LayerEntry[]>([]);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [result, setResult] = useState<AnalyzeResult | null>(null);
  const [side, setSide] = useState<'top' | 'bottom'>('top');
  const [maskColor, setMaskColor] = useState<string>(DEFAULT_MASK_COLOR);
  const [viewMode, setViewMode] = useState<'2d' | '3d'>('2d');
  const [sidebarOpen, setSidebarOpen] = useState(() => !compactScreen());
  const [geom3d, setGeom3d] = useState<import('./core/boardGeom').BoardGeom | null>(null);
  const [extras, setExtras] = useState<ArchiveExtras | null>(null);
  const [glReady, setGlReady] = useState(false);
  const geometryQueue = useRef<Promise<void>>(Promise.resolve());
  const builtSelection = useRef<{ version: number; drills: string } | null>(null);
  const [glFailed, setGlFailed] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [progress3d, setProgress3d] = useState(''); // прогресс фоновой сборки 3D (в воркере)
  const [analysisId, setAnalysisId] = useState(0); // ++ на каждый «Применить» (новый анализ)
  const layersRef = useRef<LayerEntry[]>([]);
  layersRef.current = layers;
  const geom3dRef = useRef(geom3d);
  geom3dRef.current = geom3d;
  const glFailedRef = useRef(glFailed);
  glFailedRef.current = glFailed;
  const svgDirtyRef = useRef(false);
  const resultRef = useRef<AnalyzeResult | null>(null);
  // последний кадр SVG-вьювера (координаты viewBox) — GL-вьювер продолжает вид с того же места
  const svgViewRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);

  // сообщить родителю (WordPress), что вьювер в iframe готов принимать/слать сообщения
  useEffect(() => { postReady(); }, []);
  useEffect(() => () => {
    boardVersion.current++;
    reanalyzeRef.current++;
    workerRef.current?.dispose();
    workerRef.current = null;
  }, []);

  const mapping = (ls: LayerEntry[]): MappingEntry[] =>
    ls.map((l) => ({ name: l.name, type: l.type, side: l.side, enabled: l.enabled, order: l.order }));

  const handleFile = useCallback(async (file: File) => {
    const version = ++boardVersion.current;
    reanalyzeRef.current++;
    workerRef.current?.dispose();
    workerRef.current = null;
    postReset();
    setResult(null);
    resultRef.current = null;
    svgViewRef.current = null;
    svgDirtyRef.current = false;
    setLayers([]);
    setIgnored([]);
    setExtras(null);
    setGeom3d(null);
    setGlReady(false);
    builtSelection.current = null;
    setGlFailed(false);
    setExporting(false);
    setProgress3d('');
    setAnalysisId(0);
    setError(null);
    setFileName(file.name);
    originalFile.current = file;
    setPhase('busy');
    setProgress('Чтение архива…');
    try {
      const buf = await file.arrayBuffer(); // КОПИЯ байтов; оригинальный File остаётся целым
      if (version !== boardVersion.current) return;
      const res = await getWorker().unzip(buf, (msg) => { if (version === boardVersion.current) setProgress(msg); });
      if (version !== boardVersion.current) return;
      const ls: LayerEntry[] = sortLayersStackup(
        res.layers.map((l, i) => ({
          name: l.name,
          detection: l.detection,
          cls: l.cls,
          type: l.detection.type,
          side: l.detection.side,
          enabled: true,
          order: i,
        })),
      ).map((l, i) => ({ ...l, order: i }));
      setLayers(ls);
      setIgnored(res.ignored);
      setExtras(res.extras ?? null);
      setPhase('mapping');
    } catch (e) {
      if (version !== boardVersion.current) return;
      setError(e instanceof Error ? e.message : String(e));
      setPhase('idle');
    }
  }, []);

  const analyze = useCallback(async (ls: LayerEntry[]) => {
    const version = ++boardVersion.current;
    reanalyzeRef.current++;
    resultRef.current = null;
    postReset();
    setError(null);
    setGlFailed(false);
    setPhase('busy');
    setProgress('Анализ платы…');
    try {
      const res = await getWorker().analyze(mapping(ls), (msg) => { if (version === boardVersion.current) setProgress(msg); });
      if (version !== boardVersion.current) return;
      setResult(res);
      resultRef.current = res;
      const m = res.metrics;
      postMetrics({ length: m.length, width: m.width, layersCount: m.layersCount, minDrill: m.minDrill, holeCount: m.holeCount }, originalFile.current?.name ?? '');
      setAnalysisId((n) => n + 1); // новый анализ → перестроить 3D-геометрию
      setPhase('viewing');
    } catch (e) {
      if (version !== boardVersion.current) return;
      setError(e instanceof Error ? e.message : String(e));
      setPhase('mapping');
    }
  }, []);

  // SVG синхронизирован с галочками в SVG-режиме; в активном WebGL-режиме пересчёт SVG
  // пропускаем (видимость переключается через mesh.visible мгновенно). Экспорт PNG запрашивает
  // свежий SVG по требованию, а при позднем переходе на SVG-фолбэк догоняем одним пересчётом.
  const reanalyzeForView = (next: LayerEntry[]) => {
    const version = boardVersion.current;
    const token = ++reanalyzeRef.current;
    svgDirtyRef.current = false;
    getWorker().analyze(mapping(next)).then((res) => {
      if (version !== boardVersion.current || token !== reanalyzeRef.current) return;
      setResult((prev) => (prev ? { ...prev, topSvg: res.topSvg, bottomSvg: res.bottomSvg } : prev)); // только SVG, метрики заморожены
    }).catch((e) => { if (version === boardVersion.current && token === reanalyzeRef.current) setError(e instanceof Error ? e.message : String(e)); });
  };
  const syncSvgAfterToggle = (next: LayerEntry[]) => {
    if (!glFailedRef.current && geom3dRef.current !== null) {
      svgDirtyRef.current = true;
      return;
    }
    reanalyzeForView(next);
  };
  const onToggleLayer = (name: string, enabled: boolean) => {
    setLayers((prev) => { const next = prev.map((l) => (l.name === name ? { ...l, enabled } : l)); syncSvgAfterToggle(next); return next; });
  };
  const onAllLayers = (enabled: boolean) => {
    setLayers((prev) => { const next = prev.map((l) => ({ ...l, enabled })); syncSvgAfterToggle(next); return next; });
  };

  useEffect(() => {
    if (glFailed && svgDirtyRef.current && phase === 'viewing') {
      reanalyzeForView(layersRef.current);
    }
  }, [glFailed, phase]);

  // видимость слоёв 3D по ролям (copperTop/maskTop/silkTop/pasteTop/...Bottom)
  const roleEnabled = useMemo(() => {
    const m: Record<string, boolean> = { drill: layers.some((l) => l.type === 'drill' && l.enabled) };
    for (const l of layers) {
      const sd = l.side === 'top' ? 'Top' : l.side === 'bottom' ? 'Bottom' : null;
      if (!sd) continue;
      const role = l.type === 'copper' ? 'copper' + sd : l.type === 'soldermask' ? 'mask' + sd
        : l.type === 'silkscreen' ? 'silk' + sd : l.type === 'solderpaste' ? 'paste' + sd : null;
      if (role) m[role] = (m[role] ?? false) || l.enabled;
    }
    return m;
  }, [layers]);

  const selectedDrills = useMemo(() => JSON.stringify(layers
    .filter((l) => l.type === 'drill' && l.enabled).map((l) => l.name).sort()), [layers]);

  // Материалы переключаются мгновенно. Выбор отдельных файлов сверловки меняет
  // отверстия во всей плате и требует геометрии из Worker; быстрые клики объединяем
  // в последнюю очередь, не запуская несколько тяжёлых сборок одновременно.
  useEffect(() => {
    if (!analysisId || phase !== 'viewing') return;
    const res = resultRef.current;
    if (!res) return;
    const version = boardVersion.current;
    const built = builtSelection.current;
    if (built?.version === version && (built.drills === selectedDrills || selectedDrills === '[]')) {
      setProgress3d(''); // все drill off: уже готовый сплошной вариант без пересборки
      return;
    }
    let alive = true;
    const current = () => alive && version === boardVersion.current;
    const selection = mapping(layersRef.current);
    if (built?.version !== version) { setGeom3d(null); setGlReady(false); }
    setProgress3d(built?.version === version ? 'Обновление отверстий…' : 'Построение 3D-геометрии…');
    const job = geometryQueue.current.then(async () => {
      if (!current()) return;
      const g = await getWorker().build3d(
        { mapping: selection, viewBox: res.viewBox, units: res.units },
        (msg) => { if (current()) setProgress3d(msg); },
      );
      if (current()) {
        builtSelection.current = { version, drills: selectedDrills };
        setGeom3d(g); setProgress3d('');
      }
    })
      .catch((e) => {
        if (current()) {
          setProgress3d(''); setGlFailed(true); setViewMode('2d');
          setError(translate(getLocale(), 'app.build3dFailed', { error: e instanceof Error ? e.message : String(e) }));
        }
      });
    geometryQueue.current = job;
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysisId, selectedDrills, phase]);

  const onCalculate = useCallback(() => {
    const res = resultRef.current;
    const file = originalFile.current;
    if (!res || !file) return;
    const m = res.metrics;
    // метрики → калькулятор WP + исходный .zip → Contact Form 7 (через мост postMessage)
    postQuote(
      { length: m.length, width: m.width, layersCount: m.layersCount, minDrill: m.minDrill, holeCount: m.holeCount },
      file.name,
      file,
    );
  }, []);

  const onExport = useCallback(async () => {
    if (exporting) return;
    const version = boardVersion.current;
    setExporting(true);
    try {
      // Не экспортируем прежний SVG, если ответ на последние галочки ещё в пути.
      const res = await getWorker().analyze(mapping(layersRef.current));
      if (version !== boardVersion.current) return;
      const svg = side === 'top' ? res.topSvg : res.bottomSvg;
      await exportSvgToPng(svg, `${fileName.replace(/\.zip$/i, '')}-${side}.png`, undefined, res.units);
    } catch (e) {
      if (version === boardVersion.current) setError(String(e));
    } finally {
      if (version === boardVersion.current) setExporting(false);
    }
  }, [exporting, side, fileName]);

  const onGlError = useCallback((message: string) => {
    console.warn('Gerber Viewer: 3D недоступно', message);
    setGlFailed(true);
    setGlReady(false);
    setViewMode('2d');
    setError(translate(getLocale(), 'app.glUnavailable'));
  }, []);

  const onGlReady = useCallback(() => {
    setGlReady(true);
  }, []);

  const loadExtraBytes = useCallback((path: string) => getWorker().getExtraBytes(path), []);
  const loadExtraText = useCallback((path: string) => getWorker().getExtraText(path), []);

  const boardCenter = useMemo(() => {
    const vb = result?.viewBox;
    if (!vb) return null;
    const k = (result?.units === 'in' ? 25.4 : 1) / 1000;
    return { cxMm: (vb[0] + vb[2] / 2) * k, cyMm: (vb[1] + vb[3] / 2) * k };
  }, [result?.viewBox, result?.units]);

  // кадр SVG → стартовый кадр 2D-GL (мм от центра платы, y вверх): вид не прыгает при подмене.
  // SVG отображает контент зеркально по y (g transform scale(1,-1)) → анти-флип через 2*y0+h.
  const initView2d = (): InitView2D | null => {
    const iv = svgViewRef.current;
    const vb = resultRef.current?.viewBox;
    if (!iv || !vb || !vb[2]) return null;
    const k = (resultRef.current?.units === 'in' ? 25.4 : 1) / 1000;
    const gx = (iv.x + iv.w / 2) * k;
    const gy = (2 * vb[1] + vb[3] - (iv.y + iv.h / 2)) * k;
    return { dx: gx - (vb[0] + vb[2] / 2) * k, dy: gy - (vb[1] + vb[3] / 2) * k, wMM: iv.w * k, hMM: iv.h * k };
  };

  const reset = () => {
    boardVersion.current++;
    reanalyzeRef.current++;
    workerRef.current?.dispose();
    workerRef.current = null;
    postReset();
    setAnalysisId(0);
    setPhase('idle');
    setResult(null);
    resultRef.current = null;
    svgViewRef.current = null;
    svgDirtyRef.current = false;
    setLayers([]);
    setExtras(null);
    setGeom3d(null);
    setGlReady(false);
    builtSelection.current = null;
    setGlFailed(false);
    setExporting(false);
    setProgress3d('');
    originalFile.current = null;
    setError(null);
    setViewMode('2d');
    setSide('top');
    if (compactScreen()) setSidebarOpen(false);
    setIgnored([]);
  };

  const canCalc = !!result && result.metrics.length != null;
  const hasContent = phase !== 'idle' && layers.length > 0;
  const glMounted = !glFailed && (viewMode === '3d' || geom3d !== null);
  const showSvg = !glMounted || (viewMode === '2d' && !glReady);
  const glHidden = viewMode === '2d' && !glReady;

  return (
    <div class="app">
      {!hasContent && (
        <div class="idle-topbar">
          <LangSwitch locale={locale} onChange={changeLocale} />
        </div>
      )}

      {hasContent && (
        <div class="appbar">
          <h1><img src="./favicon.svg" class="brand-ico" alt="" />{t('app.title')}</h1>
          <div class="appbar-meta">
            <span class="badge file-badge" title={fileName}>{fileName}</span>
            {ignored.length > 0 && <span class="badge ignored-badge" title={ignored.join('\n')}>{t('app.skipped', { count: ignored.length })}</span>}
          </div>
          <div class="appbar-actions">
            {phase === 'viewing' && (
              <button class={sidebarOpen ? 'on' : ''} title={t('app.panelTitle')}
                onClick={() => setSidebarOpen((o) => !o)}>{sidebarOpen ? t('app.panelHide') : t('app.panelShow')}</button>
            )}
            {phase === 'viewing' && <button onClick={() => setPhase('mapping')}>{t('app.backMapping')}</button>}
            <button onClick={reset}>{t('app.newFile')}</button>
            <DonateBadge locale={locale} />
            <LangSwitch locale={locale} onChange={changeLocale} />
          </div>
        </div>
      )}

      {error && <div class="err-banner" style="margin:10px 14px">{t('app.errorPrefix', { error })}</div>}

      {phase === 'idle' && <DropZone onFile={handleFile} locale={locale} />}

      {phase === 'busy' && layers.length === 0 && (
        <div class="center-wrap"><div class="overlay-msg" style="position:static;background:none"><div class="spinner" /><div>{translateProgress(progress, locale)}</div></div></div>
      )}

      {hasContent && (
        <div class={`workspace phase-${phase}${!sidebarOpen && phase === 'viewing' ? ' collapsed' : ''}`}>
          <div class="sidebar">
            {phase === 'viewing' && result && (
              <>
                <MetricsPanel metrics={result.metrics} warnings={result.warnings} onCalculate={onCalculate} canCalculate={canCalc} locale={locale} />
                <LayerPanel layers={layers} onToggle={onToggleLayer} onAll={onAllLayers} maskColor={maskColor} onMaskColor={setMaskColor} locale={locale} />
              </>
            )}
            {(phase === 'mapping' || (phase === 'busy' && !result)) && (
              <MappingTable layers={layers} onChange={setLayers} onApply={() => analyze(layers)} busy={phase === 'busy'} locale={locale} />
            )}
            {phase === 'busy' && result && (
              <div class="card"><div class="row"><div class="spinner" /><span>{translateProgress(progress, locale)}</span></div></div>
            )}
          </div>

          <div class="viewport">
            {result ? (
              <>
                {showSvg && (
                  <Viewer2D topSvg={result.topSvg} bottomSvg={result.bottomSvg} side={side} viewBox={result.viewBox}
                    onSide={setSide} onExport={onExport} exporting={exporting} on3D={() => setViewMode('3d')} can3D={!glFailed}
                    onViewChange={(v) => { svgViewRef.current = v; }} locale={locale} />
                )}
                {glMounted && (
                  <div class={`gl-host${glHidden ? ' gl-warming' : ''}`}>
                    {/* единый GL-вьювер: в 2D греется скрыто до первого кадра, затем бесшовно
                        подменяет SVG без пустого экрана и без вспышки «Построение 3D…». */}
                    <ViewerGL geom={geom3d} progress={progress3d} enabled={roleEnabled} mode={geom3d ? viewMode : '3d'}
                      side={side} initView2d={initView2d()} onMode={setViewMode} onSide={setSide} onExport={onExport}
                      exporting={exporting} onError={onGlError} onReady={onGlReady} locale={locale} maskColor={maskColor}
                      extras={extras} boardCenter={boardCenter} onLoadExtraBytes={loadExtraBytes} onLoadExtraText={loadExtraText} />
                  </div>
                )}
              </>
            ) : (
              <div class="center-wrap"><div class="muted">{phase === 'mapping' ? t('app.mappingHint') : '…'}</div></div>
            )}
            {phase === 'busy' && layers.length > 0 && (
              <div class="overlay-msg"><div class="spinner" /><div>{translateProgress(progress, locale)}</div></div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
