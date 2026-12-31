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
    <div class="card mapping-card">
      <h2>Маппинг слоёв ({layers.length})</h2>
      <div class="maprow maphead">
        <span></span><span>Файл</span><span>Тип</span><span>Сторона</span><span></span>
      </div>
      <div class="maplist">
        {layers.map((l, i) => (
          <div class={`maprow${l.enabled ? '' : ' disabled'}${l.type === 'copper' && l.side === 'inner' ? ' orderable' : ''}`} key={l.name}>
            <input type="checkbox" checked={l.enabled} title="Показывать слой" disabled={busy} aria-label={`Включить слой ${l.name}`}
              onChange={(e) => update(l.name, { enabled: (e.target as HTMLInputElement).checked })} />
            <div class="mapfile">
              <span class="fn" title={l.name}>{l.name}</span>
              <span class={`conf ${l.detection?.confidence ?? 'low'}`}>{l.detection?.source ?? '—'}</span>
            </div>
            <select class="map-type" aria-label={`Тип слоя ${l.name}`} value={l.type} disabled={busy || l.cls === 'drill'}
              onChange={(e) => update(l.name, { type: (e.target as HTMLSelectElement).value as LayerType })}>
              {LAYER_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
            <select class="map-side" aria-label={`Сторона слоя ${l.name}`} value={l.side ?? 'all'} disabled={busy || l.cls === 'drill'}
              onChange={(e) => update(l.name, { side: (e.target as HTMLSelectElement).value as LayerSide })}>
              {LAYER_SIDES.map((s) => <option key={s} value={s}>{SIDE_LABEL[s]}</option>)}
            </select>
            <span class="ord">
              {l.type === 'copper' && l.side === 'inner' && (
                <>
                  <button title="Выше" disabled={busy} onClick={() => move(i, -1)}>↑</button>
                  <button title="Ниже" disabled={busy} onClick={() => move(i, 1)}>↓</button>
                </>
              )}
            </span>
          </div>
        ))}
      </div>
      <div class="row mapping-actions" style="margin-top:10px">
        <span class="spacer"></span>
        <button class="primary" disabled={busy} onClick={onApply}>{busy ? 'Анализ платы…' : 'Применить маппинг →'}</button>
      </div>
    </div>
  );
}
