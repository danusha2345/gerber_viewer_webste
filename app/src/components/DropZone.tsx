import { useState, useRef } from 'preact/hooks';
import { DONATE_URL, translate, type Locale } from '../core/i18n';

export function DonateBadge({ locale }: { locale: Locale }) {
  return (
    <a
      class="donate-pill"
      href={DONATE_URL}
      target="_blank"
      rel="noopener noreferrer"
      title={translate(locale, 'app.donateTitle')}
    >
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
      </svg>
      <span>{translate(locale, 'app.donate')}</span>
    </a>
  );
}

export function DropZone({ onFile, locale }: { onFile: (f: File) => void; locale: Locale }) {
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) =>
    translate(locale, key, vars);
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
  const DEMO_HEAVY_SAMPLE = 'butterstick_r1.0a_8layer.zip';
  const DEMO_3D_SAMPLE = 'orangecrab_r0.2_6layer_3d.zip';
  const SAMPLES = ['synthetic_2layer_50x30.zip', 'Ruthie_V1R0_altium_2layer.zip', 'butterstick_r1.0a_8layer.zip', 'orangecrab_r0.2_6layer_3d.zip', 'heavy_imx8mp_som_6layer.zip'];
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
      setSampleError(e instanceof Error ? e.message : String(e));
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
        <img src="./favicon.svg" class="dz-emblem" alt="" />
        <div class="big">{t('dropzone.title')}</div>
        <div class="muted small">{t('dropzone.subtitle')}</div>
        <input
          ref={inputRef}
          type="file"
          accept=".zip,application/zip"
          style="display:none"
          onChange={(e) => pick((e.target as HTMLInputElement).files)}
        />
      </div>
      {/* всегда: кнопки-примеры — заказчик может попробовать простую или сложную плату без своих файлов */}
      <div class="row" style="margin-top:16px;justify-content:center;flex-wrap:wrap">
        <button class="sample-btn" disabled={loadingSample}
          onClick={(e) => { e.stopPropagation(); loadSample(DEMO_SAMPLE); }}>
          {loadingSample ? t('dropzone.sampleLoading') : t('dropzone.sampleBtn')}
        </button>
        <button class="sample-btn sample-btn-secondary" disabled={loadingSample}
          onClick={(e) => { e.stopPropagation(); loadSample(DEMO_HEAVY_SAMPLE); }}>
          {loadingSample ? t('dropzone.sampleLoading') : t('dropzone.sampleHeavyBtn')}
        </button>
        <button class="sample-btn sample-btn-secondary" disabled={loadingSample}
          onClick={(e) => { e.stopPropagation(); loadSample(DEMO_3D_SAMPLE); }}>
          {loadingSample ? t('dropzone.sampleLoading') : t('dropzone.sample3dBtn')}
        </button>
      </div>
      {sampleError && <div class="row small muted" style="margin-top:8px;justify-content:center">{t('dropzone.sampleError', { error: sampleError })}</div>}
      {DEV && (
        <div class="row small muted" style="margin-top:10px;justify-content:center;flex-wrap:wrap">
          <span>{t('dropzone.devSamples')}</span>
          {SAMPLES.map((s) => (
            <button key={s} class="small" style="padding:3px 8px" onClick={(e) => { e.stopPropagation(); loadSample(s); }}>
              {s.replace('.zip', '')}
            </button>
          ))}
        </div>
      )}
      <div class="dz-donate">
        <DonateBadge locale={locale} />
      </div>
      </div>
    </div>
  );
}
