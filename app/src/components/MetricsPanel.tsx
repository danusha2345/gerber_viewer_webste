import type { BoardMetrics } from '../core/types';
import { translate, translateWarning, type Locale } from '../core/i18n';

interface Props {
  metrics: BoardMetrics;
  warnings: string[];
  onCalculate: () => void;
  canCalculate: boolean;
  locale: Locale;
}

const fmt = (v: number | null, unit = '') => (v == null ? '—' : `${v}${unit}`);

export function MetricsPanel({ metrics, warnings, onCalculate, canCalculate, locale }: Props) {
  const t = (key: Parameters<typeof translate>[1]) => translate(locale, key);
  return (
    <div class="card">
      <h2>{t('metrics.heading')}</h2>
      <div class="metrics">
        <div class="metric">
          <div class="v">{metrics.length != null && metrics.width != null ? `${metrics.length} × ${metrics.width}` : '—'}</div>
          <div class="k">{t('metrics.dimensions')} {metrics.fromOutline ? t('metrics.fromOutline') : t('metrics.fromBbox')}</div>
        </div>
        <div class="metric">
          <div class="v">{metrics.layersCount}</div>
          <div class="k">{t('metrics.copperLayers')}</div>
        </div>
        <div class="metric">
          <div class="v">{fmt(metrics.minDrill, t('metrics.unitMm'))}</div>
          <div class="k">{t('metrics.minDrill')}</div>
        </div>
        <div class="metric">
          <div class="v">{metrics.holeCount}</div>
          <div class="k">{t('metrics.holes')}</div>
        </div>
      </div>

      {warnings.length > 0 && (
        <div class="warnings">
          {warnings.map((w, i) => <div class="warn-item" key={i}>⚠ {translateWarning(w, locale)}</div>)}
        </div>
      )}

      <button class="cta" style="width:100%;margin-top:12px" disabled={!canCalculate} onClick={onCalculate}>
        {t('metrics.calculate')}
      </button>
    </div>
  );
}
