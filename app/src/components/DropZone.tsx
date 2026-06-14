import { useState, useRef } from 'preact/hooks';

export function DropZone({ onFile }: { onFile: (f: File) => void }) {
  const [drag, setDrag] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const pick = (files: FileList | null) => {
    const f = files && files[0];
    if (f) onFile(f);
  };

  // dev-примеры: подгрузка из public/test-data как File (только в dev-сборке)
  const DEV = import.meta.env.DEV;
  const SAMPLES = ['synthetic_2layer_50x30.zip', 'Ruthie_V1R0_altium_2layer.zip', 'heavy_imx8mp_som_6layer.zip'];
  const loadSample = async (name: string) => {
    const blob = await (await fetch(`./test-data/${name}`)).blob();
    onFile(new File([blob], name, { type: 'application/zip' }));
  };

  return (
    <div class="center-wrap">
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
      {DEV && (
        <div class="row small muted" style="margin-top:14px;justify-content:center;flex-wrap:wrap">
          <span>примеры (dev):</span>
          {SAMPLES.map((s) => (
            <button class="small" style="padding:3px 8px" onClick={(e) => { e.stopPropagation(); loadSample(s); }}>
              {s.replace('.zip', '')}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
