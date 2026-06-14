import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import './core/boot-polyfills';
import { PcbWorker } from './core/workerClient';
import type { MappingEntry } from './core/pcb.worker';
import type { AnalyzeResult, LayerEntry } from './core/types';
import { DropZone } from './components/DropZone';
import { MappingTable } from './components/MappingTable';
import { LayerPanel } from './components/LayerPanel';
import { MetricsPanel } from './components/MetricsPanel';
import { Viewer2D } from './components/Viewer2D';
import { Viewer3D } from './components/Viewer3D';

type Phase = 'idle' | 'busy' | 'mapping' | 'viewing';

export function App() {
  const workerRef = useRef<PcbWorker | null>(null);
  const getWorker = () => (workerRef.current ??= new PcbWorker());

  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState('');
  const originalFile = useRef<File | null>(null);
  const [layers, setLayers] = useState<LayerEntry[]>([]);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [result, setResult] = useState<AnalyzeResult | null>(null);
  const [side, setSide] = useState<'top' | 'bottom'>('top');
  const [viewMode, setViewMode] = useState<'2d' | '3d'>('2d');
  const [plot3d, setPlot3d] = useState<import('./core/plot3d').Plot3DData | null>(null);
  const [analysisId, setAnalysisId] = useState(0); // ++ на каждый «Применить» (новый анализ)
  const layersRef = useRef<LayerEntry[]>([]);
  layersRef.current = layers;

  const mapping = (ls: LayerEntry[]): MappingEntry[] =>
    ls.map((l) => ({ name: l.name, type: l.type, side: l.side, enabled: l.enabled, order: l.order }));

  const handleFile = useCallback(async (file: File) => {
    setError(null);
    setFileName(file.name);
    originalFile.current = file;
    setPhase('busy');
    setProgress('Чтение архива…');
    try {
      const buf = await file.arrayBuffer(); // КОПИЯ байтов; оригинальный File остаётся целым
      const res = await getWorker().unzip(buf, setProgress);
      const ls: LayerEntry[] = res.layers.map((l, i) => ({
        name: l.name,
        detection: l.detection,
        cls: l.cls,
        type: l.detection.type,
        side: l.detection.side,
        enabled: true,
        order: i,
      }));
      setLayers(ls);
      setIgnored(res.ignored);
      setPhase('mapping');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase('idle');
    }
  }, []);

  const analyze = useCallback(async (ls: LayerEntry[]) => {
    setPhase('busy');
    setProgress('Анализ платы…');
    try {
      const res = await getWorker().analyze(mapping(ls), setProgress);
      setResult(res);
      setAnalysisId((n) => n + 1); // новый анализ → перестроить 3D-геометрию
      setPhase('viewing');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase('mapping');
    }
  }, []);

  // вкл/выкл слоя: в 2D — пере-композит SVG (метрики ЗАМОРОЖЕНЫ, видимость не меняет габариты);
  // в 3D — ничего не перефетчим, видимость идёт через setVisible (см. roleEnabled → Viewer3D).
  const reanalyzeRef = useRef<number>(0);
  const reanalyzeForView = (next: LayerEntry[]) => {
    if (viewMode !== '2d') return; // 3D: мгновенный toggle без пересборки
    const token = ++reanalyzeRef.current;
    getWorker().analyze(mapping(next)).then((res) => {
      if (token !== reanalyzeRef.current) return;
      setResult((prev) => (prev ? { ...prev, topSvg: res.topSvg, bottomSvg: res.bottomSvg } : res)); // только SVG, метрики заморожены
    }).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  };
  const onToggleLayer = (name: string, enabled: boolean) => {
    setLayers((prev) => { const next = prev.map((l) => (l.name === name ? { ...l, enabled } : l)); reanalyzeForView(next); return next; });
  };
  const onAllLayers = (enabled: boolean) => {
    setLayers((prev) => { const next = prev.map((l) => ({ ...l, enabled })); reanalyzeForView(next); return next; });
  };

  // видимость слоёв 3D по ролям (copperTop/maskTop/silkTop/pasteTop/...Bottom)
  const roleEnabled = useMemo(() => {
    const m: Record<string, boolean> = { drill: layers.some((l) => l.cls === 'drill' && l.enabled) };
    for (const l of layers) {
      const sd = l.side === 'top' ? 'Top' : l.side === 'bottom' ? 'Bottom' : null;
      if (!sd) continue;
      const role = l.type === 'copper' ? 'copper' + sd : l.type === 'soldermask' ? 'mask' + sd
        : l.type === 'silkscreen' ? 'silk' + sd : l.type === 'solderpaste' ? 'paste' + sd : null;
      if (role) m[role] = l.enabled;
    }
    return m;
  }, [layers]);

  // 3D: векторная геометрия (image-trees ВСЕХ слоёв) — раз на анализ (apply), НЕ на toggle/смену режима.
  // Видимость потом регулируется setVisible (мгновенно).
  useEffect(() => {
    if (!analysisId) return;
    let alive = true;
    getWorker().plot3d(mapping(layersRef.current)).then((d) => { if (alive) setPlot3d(d); }).catch((e) => setError(e instanceof Error ? e.message : String(e)));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysisId]);

  // при входе в 2D пересобрать SVG под текущую видимость (синхронизация выключенных слоёв с 3D)
  useEffect(() => {
    if (viewMode !== '2d' || !analysisId) return;
    const token = ++reanalyzeRef.current;
    getWorker().analyze(mapping(layersRef.current)).then((res) => {
      if (token === reanalyzeRef.current) setResult((prev) => (prev ? { ...prev, topSvg: res.topSvg, bottomSvg: res.bottomSvg } : res));
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode]);

  const onCalculate = useCallback(() => {
    if (!result || !originalFile.current) return;
    // postMessage в родительское окно — задача #7. Пока лог для проверки полезной нагрузки.
    const payload = {
      type: 'gerber-viewer:quote',
      length: result.metrics.length,
      width: result.metrics.width,
      layersCount: result.metrics.layersCount,
      minDrill: result.metrics.minDrill,
      fileName: originalFile.current.name,
    };
    console.log('[bridge] payload →', payload, originalFile.current);
  }, [result]);

  const onExport = useCallback(() => {
    // базовый экспорт (высокий DPI + pHYs — задача #6)
    const svg = side === 'top' ? result?.topSvg : result?.bottomSvg;
    if (!svg) return;
    exportPng(svg, `${fileName.replace(/\.zip$/i, '')}-${side}.png`).catch((e) => setError(String(e)));
  }, [result, side, fileName]);

  const reset = () => {
    setPhase('idle');
    setResult(null);
    setLayers([]);
    setPlot3d(null);
    originalFile.current = null;
    setError(null);
  };

  const canCalc = !!result && result.metrics.length != null;
  const hasContent = useMemo(() => phase === 'mapping' || phase === 'viewing', [phase]);

  return (
    <div class="app">
      {hasContent && (
        <div class="appbar">
          <h1>Gerber Viewer</h1>
          <span class="badge">{fileName}</span>
          {ignored.length > 0 && <span class="badge">проигнорировано: {ignored.length}</span>}
          <span class="spacer"></span>
          {phase === 'viewing' && <button onClick={() => setPhase('mapping')}>← Маппинг</button>}
          <button onClick={reset}>Новый файл</button>
        </div>
      )}

      {error && <div class="err-banner" style="margin:10px 14px">Ошибка: {error}</div>}

      {phase === 'idle' && <DropZone onFile={handleFile} />}

      {phase === 'busy' && layers.length === 0 && (
        <div class="center-wrap"><div class="overlay-msg" style="position:static;background:none"><div class="spinner" /><div>{progress}</div></div></div>
      )}

      {hasContent && (
        <div class="workspace">
          <div class="sidebar">
            {phase === 'viewing' && result && (
              <>
                <MetricsPanel metrics={result.metrics} warnings={result.warnings} onCalculate={onCalculate} canCalculate={canCalc} />
                <LayerPanel layers={layers} onToggle={onToggleLayer} onAll={onAllLayers} />
              </>
            )}
            {phase === 'mapping' && (
              <MappingTable layers={layers} onChange={setLayers} onApply={() => analyze(layers)} busy={false} />
            )}
            {phase === 'busy' && layers.length > 0 && (
              <div class="card"><div class="row"><div class="spinner" /><span>{progress}</span></div></div>
            )}
          </div>

          <div class="viewport">
            {result ? (
              viewMode === '3d' ? (
                <Viewer3D plot3d={plot3d} holes={result.holes} viewBox={result.viewBox}
                  units={result.units} enabled={roleEnabled} on2D={() => setViewMode('2d')} />
              ) : (
                <Viewer2D topSvg={result.topSvg} bottomSvg={result.bottomSvg} side={side} viewBox={result.viewBox}
                  onSide={setSide} onExport={onExport} on3D={() => setViewMode('3d')} />
              )
            ) : (
              <div class="center-wrap"><div class="muted">{phase === 'mapping' ? 'Проверьте маппинг и нажмите «Применить»' : '…'}</div></div>
            )}
            {phase === 'busy' && layers.length > 0 && (
              <div class="overlay-msg"><div class="spinner" /><div>{progress}</div></div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// --- базовый PNG-экспорт (растеризация SVG);高-DPI+pHYs придёт в задаче #6 ---
async function exportPng(svg: string, filename: string, scale = 4) {
  const m = svg.match(/viewBox="([\d.\s-]+)"/);
  const vb = m ? m[1].split(/[\s,]+/).map(Number) : [0, 0, 1000, 1000];
  const wmm = vb[2] / 1000, hmm = vb[3] / 1000;
  const px = Math.max(1, Math.round(wmm * 8 * scale));
  const py = Math.max(1, Math.round(hmm * 8 * scale));
  const blob = new Blob([svg], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error('svg load')); img.src = url; });
    const canvas = document.createElement('canvas');
    canvas.width = px; canvas.height = py;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0, px, py);
    const out: Blob = await new Promise((res) => canvas.toBlob((b) => res(b!), 'image/png'));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(out);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  } finally {
    URL.revokeObjectURL(url);
  }
}
