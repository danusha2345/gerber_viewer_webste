import type { LayerEntry, LayerSide, LayerType } from '../core/types';
import { LAYER_SIDES, LAYER_TYPES, SIDE_LABEL, TYPE_LABEL } from '../core/layerMeta';

interface Props {
  layers: LayerEntry[];
  onChange: (layers: LayerEntry[]) => void;
  onApply: () => void;
  busy: boolean;
}

export function MappingTable({ layers, onChange, onApply, busy }: Props) {
  const update = (name: string, patch: Partial<LayerEntry>) =>
    onChange(layers.map((l) => (l.name === name ? { ...l, ...patch } : l)));

  const move = (idx: number, dir: -1 | 1) => {
    const next = [...layers];
    const j = idx + dir;
    if (j < 0 || j >= next.length) return;
    [next[idx], next[j]] = [next[j], next[idx]];
    onChange(next.map((l, i) => ({ ...l, order: i })));
  };

  return (
    <div class="card">
      <h2>Маппинг слоёв ({layers.length})</h2>
      <div class="maprow maphead">
        <span></span><span>Файл</span><span>Тип</span><span>Сторона</span><span></span>
      </div>
      <div class="maplist">
        {layers.map((l, i) => (
          <div class={`maprow${l.enabled ? '' : ' disabled'}`} key={l.name}>
            <input type="checkbox" checked={l.enabled} title="Показывать слой"
              onChange={(e) => update(l.name, { enabled: (e.target as HTMLInputElement).checked })} />
            <div class="mapfile">
              <span class="fn" title={l.name}>{l.name}</span>
              <span class={`conf ${l.detection?.confidence ?? 'low'}`}>{l.detection?.source ?? '—'}</span>
            </div>
            <select value={l.type} disabled={l.cls === 'drill'}
              onChange={(e) => update(l.name, { type: (e.target as HTMLSelectElement).value as LayerType })}>
              {LAYER_TYPES.map((t) => <option value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
            <select value={l.side ?? 'all'} disabled={l.cls === 'drill'}
              onChange={(e) => update(l.name, { side: (e.target as HTMLSelectElement).value as LayerSide })}>
              {LAYER_SIDES.map((s) => <option value={s}>{SIDE_LABEL[s]}</option>)}
            </select>
            <span class="ord">
              {l.type === 'copper' && l.side === 'inner' && (
                <>
                  <button title="Выше" onClick={() => move(i, -1)}>↑</button>
                  <button title="Ниже" onClick={() => move(i, 1)}>↓</button>
                </>
              )}
            </span>
          </div>
        ))}
      </div>
      <div class="row" style="margin-top:10px">
        <span class="spacer"></span>
        <button class="primary" disabled={busy} onClick={onApply}>Применить маппинг →</button>
      </div>
    </div>
  );
}
