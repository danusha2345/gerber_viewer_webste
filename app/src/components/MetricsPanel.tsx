import type { BoardMetrics } from '../core/types';

interface Props {
  metrics: BoardMetrics;
  warnings: string[];
  onCalculate: () => void;
  canCalculate: boolean;
}

const fmt = (v: number | null, unit = '') => (v == null ? '—' : `${v}${unit}`);

export function MetricsPanel({ metrics, warnings, onCalculate, canCalculate }: Props) {
  return (
    <div class="card">
      <h2>Параметры платы</h2>
      <div class="metrics">
        <div class="metric">
          <div class="v">{metrics.length != null && metrics.width != null ? `${metrics.length} × ${metrics.width}` : '—'}</div>
          <div class="k">Габариты, мм {metrics.fromOutline ? '(по контуру)' : '(по bbox)'}</div>
        </div>
        <div class="metric">
          <div class="v">{metrics.layersCount}</div>
          <div class="k">Слоёв меди</div>
        </div>
        <div class="metric">
          <div class="v">{fmt(metrics.minDrill, ' мм')}</div>
          <div class="k">Мин. сверло</div>
        </div>
        <div class="metric">
          <div class="v">{metrics.holeCount}</div>
          <div class="k">Отверстий</div>
        </div>
      </div>

      {warnings.length > 0 && (
        <div class="warnings">
          {warnings.map((w, i) => <div class="warn-item" key={i}>⚠ {w}</div>)}
        </div>
      )}

      <button class="cta" style="width:100%;margin-top:12px" disabled={!canCalculate} onClick={onCalculate}>
        Рассчитать стоимость →
      </button>
    </div>
  );
}
