import { useState, useRef } from 'preact/hooks';

export function DropZone({ onFile }: { onFile: (f: File) => void }) {
  const [drag, setDrag] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const pick = (files: FileList | null) => {
    const f = files && files[0];
    if (f) onFile(f);
  };

  // примеры из public/test-data как File. Одна кнопка-пример видна всегда (чтобы заказчик мог
  // попробовать без своих файлов); расширенный набор — только в dev-сборке.
  const DEV = import.meta.env.DEV;
  const DEMO_SAMPLE = 'Ruthie_V1R0_altium_2layer.zip';
  const SAMPLES = ['synthetic_2layer_50x30.zip', 'Ruthie_V1R0_altium_2layer.zip', 'heavy_imx8mp_som_6layer.zip'];
  const [loadingSample, setLoadingSample] = useState(false);
  const [sampleError, setSampleError] = useState<string | null>(null);
  const loadSample = async (name: string) => {
    setLoadingSample(true);
    setSampleError(null);
    try {
      const resp = await fetch(`./test-data/${name}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      onFile(new File([blob], name, { type: 'application/zip' }));
    } catch (e) {
      setSampleError(`Не удалось загрузить пример: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setLoadingSample(false); }
  };

  return (
    <div class="center-wrap">
      <div class="dz-stack">
      <div
        class={`dropzone${drag ? ' drag' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer?.files ?? null); }}
        onClick={() => inputRef.current?.click()}
        role="button"
      >
        <div class="ico">📂</div>
        <div class="big">Перетащите .zip с Gerber/Excellon</div>
        <div class="muted small">или нажмите, чтобы выбрать файл — обработка только в браузере, ничего не отправляется на сервер</div>
        <input
          ref={inputRef}
          type="file"
          accept=".zip,application/zip"
          style="display:none"
          onChange={(e) => pick((e.target as HTMLInputElement).files)}
        />
      </div>
      {/* всегда: одна кнопка-пример — заказчик может попробовать без своих файлов */}
      <div class="row" style="margin-top:16px;justify-content:center">
        <button class="sample-btn" disabled={loadingSample}
          onClick={(e) => { e.stopPropagation(); loadSample(DEMO_SAMPLE); }}>
          {loadingSample ? 'Загрузка примера…' : '📋 Открыть пример платы'}
        </button>
      </div>
      {sampleError && <div class="row small muted" style="margin-top:8px;justify-content:center">{sampleError}</div>}
      {DEV && (
        <div class="row small muted" style="margin-top:10px;justify-content:center;flex-wrap:wrap">
          <span>примеры (dev):</span>
          {SAMPLES.map((s) => (
            <button key={s} class="small" style="padding:3px 8px" onClick={(e) => { e.stopPropagation(); loadSample(s); }}>
              {s.replace('.zip', '')}
            </button>
          ))}
        </div>
      )}
      </div>
    </div>
  );
}
