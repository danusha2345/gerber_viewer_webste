import type { LayerEntry } from '../core/types';
import { getSideLabel, getTypeLabel, TYPE_COLOR } from '../core/layerMeta';
import { translate, type Locale, type TranslationKey } from '../core/i18n';

interface Props {
  layers: LayerEntry[];
  onToggle: (name: string, enabled: boolean) => void;
  onAll: (enabled: boolean) => void;
  locale: Locale;
}

const GROUPS: { key: string; titleKey: TranslationKey; match: (l: LayerEntry) => boolean }[] = [
  { key: 'top', titleKey: 'layers.groupTop', match: (l) => l.side === 'top' },
  { key: 'inner', titleKey: 'layers.groupInner', match: (l) => l.side === 'inner' },
  { key: 'bottom', titleKey: 'layers.groupBottom', match: (l) => l.side === 'bottom' },
  { key: 'drill', titleKey: 'layers.groupDrill', match: (l) => l.type === 'drill' },
  { key: 'other', titleKey: 'layers.groupOther', match: (l) => l.type !== 'drill' && (l.side === 'all' || l.side == null) },
];

export function LayerPanel({ layers, onToggle, onAll, locale }: Props) {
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
          const items = layers.filter((l) => l.type !== 'drill' || g.key === 'drill').filter(g.match);
          if (!items.length) return null;
          return (
            <div key={g.key}>
              <div class="layer-group">{translate(locale, g.titleKey)}</div>
              {items.map((l) => (
                <label class="layer-item" key={l.name}>
                  <input type="checkbox" checked={l.enabled}
                    onChange={(e) => onToggle(l.name, (e.target as HTMLInputElement).checked)} />
                  <span class="dot" style={`background:${TYPE_COLOR[l.type]}`}></span>
                  <span class="nm" title={l.name}>{l.name}</span>
                  <span class="layer-ru">
                    {getTypeLabel(l.type, locale)}{l.side && l.side !== 'all' ? ` ${getSideLabel(String(l.side), locale).toLowerCase()}` : ''}
                  </span>
                </label>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
