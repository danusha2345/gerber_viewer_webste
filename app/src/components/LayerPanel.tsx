import type { LayerEntry } from '../core/types';
import { SIDE_LABEL, TYPE_COLOR, TYPE_LABEL } from '../core/layerMeta';

interface Props {
  layers: LayerEntry[];
  onToggle: (name: string, enabled: boolean) => void;
  onAll: (enabled: boolean) => void;
}

const GROUPS: { key: string; title: string; match: (l: LayerEntry) => boolean }[] = [
  { key: 'top', title: 'Верх', match: (l) => l.side === 'top' },
  { key: 'inner', title: 'Внутренние', match: (l) => l.side === 'inner' },
  { key: 'bottom', title: 'Низ', match: (l) => l.side === 'bottom' },
  { key: 'drill', title: 'Сверловка', match: (l) => l.type === 'drill' },
  { key: 'other', title: 'Прочее', match: (l) => l.type !== 'drill' && (l.side === 'all' || l.side == null) },
];

export function LayerPanel({ layers, onToggle, onAll }: Props) {
  return (
    <div class="card">
      <div class="row" style="margin-bottom:6px">
        <h2 style="margin:0">Слои</h2>
        <span class="spacer"></span>
        <button class="small" style="padding:3px 8px" onClick={() => onAll(true)}>Все</button>
        <button class="small" style="padding:3px 8px" onClick={() => onAll(false)}>Ничего</button>
      </div>
      <div class="layer-list">
        {GROUPS.map((g) => {
          const items = layers.filter((l) => l.type !== 'drill' || g.key === 'drill').filter(g.match);
          if (!items.length) return null;
          return (
            <div key={g.key}>
              <div class="layer-group">{g.title}</div>
              {items.map((l) => (
                <label class="layer-item" key={l.name}>
                  <input type="checkbox" checked={l.enabled}
                    onChange={(e) => onToggle(l.name, (e.target as HTMLInputElement).checked)} />
                  <span class="dot" style={`background:${TYPE_COLOR[l.type]}`}></span>
                  <span class="nm" title={l.name}>{l.name}</span>
                  <span class="layer-ru">
                    {TYPE_LABEL[l.type]}{l.side && l.side !== 'all' ? ` ${SIDE_LABEL[String(l.side)].toLowerCase()}` : ''}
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
