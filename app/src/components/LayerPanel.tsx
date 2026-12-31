import { useState } from 'preact/hooks';
import type { LayerEntry } from '../core/types';
import { getSideLabel, getTypeLabel, sortLayersStackup, TYPE_COLOR } from '../core/layerMeta';
import { MASK_PRESETS } from '../core/buildBoard';
import { translate, type Locale, type TranslationKey } from '../core/i18n';

interface Props {
  layers: LayerEntry[];
  onToggle: (name: string, enabled: boolean) => void;
  onAll: (enabled: boolean) => void;
  maskColor: string;
  onMaskColor: (hex: string) => void;
  locale: Locale;
}

const GROUPS: { key: string; titleKey: TranslationKey; match: (l: LayerEntry) => boolean }[] = [
  { key: 'top', titleKey: 'layers.groupTop', match: (l) => l.side === 'top' },
  { key: 'inner', titleKey: 'layers.groupInner', match: (l) => l.side === 'inner' },
  { key: 'bottom', titleKey: 'layers.groupBottom', match: (l) => l.side === 'bottom' },
  { key: 'drill', titleKey: 'layers.groupDrill', match: (l) => l.type === 'drill' },
  { key: 'other', titleKey: 'layers.groupOther', match: (l) => l.type !== 'drill' && (l.side === 'all' || l.side == null) },
];

export function LayerPanel({ layers, onToggle, onAll, maskColor, onMaskColor, locale }: Props) {
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const maskTitle = translate(locale, 'layers.maskColorTitle');
  return (
    <div class="card">
      <div class="row" style="margin-bottom:6px">
        <h2 style="margin:0">{translate(locale, 'layers.title')}</h2>
        <span class="spacer"></span>
        <button class="small" style="padding:3px 8px" onClick={() => onAll(true)}>{translate(locale, 'layers.all')}</button>
        <button class="small" style="padding:3px 8px" onClick={() => onAll(false)}>{translate(locale, 'layers.none')}</button>
      </div>
      <div class="layer-list">
        {GROUPS.map((g) => {
          const items = sortLayersStackup(
            layers.filter((l) => l.type !== 'drill' || g.key === 'drill').filter(g.match),
          );
          if (!items.length) return null;
          return (
            <div key={g.key}>
              <div class="layer-group">{translate(locale, g.titleKey)}</div>
              {items.map((l) => {
                const isMask = l.type === 'soldermask';
                return (
                  <div key={l.name}>
                    <label class="layer-item">
                      <input type="checkbox" checked={l.enabled}
                        onChange={(e) => onToggle(l.name, (e.target as HTMLInputElement).checked)} />
                      {isMask ? (
                        <button
                          type="button"
                          class="dot dot-picker"
                          style={`background:${maskColor}`}
                          title={maskTitle}
                          aria-label={maskTitle}
                          aria-expanded={pickerFor === l.name}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setPickerFor((cur) => (cur === l.name ? null : l.name));
                          }}
                        />
                      ) : (
                        <span class="dot" style={`background:${TYPE_COLOR[l.type]}`}></span>
                      )}
                      <span class="nm" title={l.name}>{l.name}</span>
                      <span class="layer-ru">
                        {getTypeLabel(l.type, locale)}{l.side && l.side !== 'all' ? ` ${getSideLabel(String(l.side), locale).toLowerCase()}` : ''}
                      </span>
                    </label>
                    {isMask && pickerFor === l.name && (
                      <div class="mask-palette" role="group" aria-label={maskTitle}>
                        {MASK_PRESETS.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            class={`mask-swatch${maskColor.toLowerCase() === p.hex.toLowerCase() ? ' on' : ''}`}
                            style={`background:${p.hex}`}
                            title={p.id}
                            aria-label={p.id}
                            aria-pressed={maskColor.toLowerCase() === p.hex.toLowerCase()}
                            onClick={() => { onMaskColor(p.hex); setPickerFor(null); }}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
