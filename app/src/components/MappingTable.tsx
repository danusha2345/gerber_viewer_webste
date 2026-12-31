import type { LayerEntry, LayerSide, LayerType } from '../core/types';
import { getSideLabel, getTypeLabel, LAYER_SIDES, LAYER_TYPES } from '../core/layerMeta';
import { translate, type Locale } from '../core/i18n';

interface Props {
  layers: LayerEntry[];
  onChange: (layers: LayerEntry[]) => void;
  onApply: () => void;
  busy: boolean;
  locale: Locale;
}

export function MappingTable({ layers, onChange, onApply, busy, locale }: Props) {
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) =>
    translate(locale, key, vars);
  const srcLabel = (src: string | undefined) => {
    if (src === 'content') return t('mapping.srcContent');
    if (src === 'x2') return t('mapping.srcX2');
    if (src === 'filename') return t('mapping.srcFilename');
    if (src === 'none') return t('mapping.srcNone');
    return src ?? '—';
  };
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
      <h2>{t('mapping.heading', { count: layers.length })}</h2>
      <div class="maprow maphead">
        <span></span><span>{t('mapping.colFile')}</span><span>{t('mapping.colType')}</span><span>{t('mapping.colSide')}</span><span></span>
      </div>
      <div class="maplist">
        {layers.map((l, i) => (
          <div class={`maprow${l.enabled ? '' : ' disabled'}${l.type === 'copper' && l.side === 'inner' ? ' orderable' : ''}`} key={l.name}>
            <input type="checkbox" checked={l.enabled} title={t('mapping.showLayerTitle')} disabled={busy} aria-label={t('mapping.enableLayer', { name: l.name })}
              onChange={(e) => update(l.name, { enabled: (e.target as HTMLInputElement).checked })} />
            <div class="mapfile">
              <span class="fn" title={l.name}>{l.name}</span>
              <span class={`conf ${l.detection?.confidence ?? 'low'}`}>{srcLabel(l.detection?.source)}</span>
            </div>
            <select class="map-type" aria-label={t('mapping.typeAria', { name: l.name })} value={l.type} disabled={busy || l.cls === 'drill'}
              onChange={(e) => update(l.name, { type: (e.target as HTMLSelectElement).value as LayerType })}>
              {LAYER_TYPES.map((tp) => <option key={tp} value={tp}>{getTypeLabel(tp, locale)}</option>)}
            </select>
            <select class="map-side" aria-label={t('mapping.sideAria', { name: l.name })} value={l.side ?? 'all'} disabled={busy || l.cls === 'drill'}
              onChange={(e) => update(l.name, { side: (e.target as HTMLSelectElement).value as LayerSide })}>
              {LAYER_SIDES.map((s) => <option key={s} value={s}>{getSideLabel(s, locale)}</option>)}
            </select>
            <span class="ord">
              {l.type === 'copper' && l.side === 'inner' && (
                <>
                  <button title={t('mapping.moveUp')} disabled={busy} onClick={() => move(i, -1)}>↑</button>
                  <button title={t('mapping.moveDown')} disabled={busy} onClick={() => move(i, 1)}>↓</button>
                </>
              )}
            </span>
          </div>
        ))}
      </div>
      <div class="row mapping-actions" style="margin-top:10px">
        <span class="spacer"></span>
        <button class="primary" disabled={busy} onClick={onApply}>{busy ? t('mapping.applying') : t('mapping.apply')}</button>
      </div>
    </div>
  );
}
