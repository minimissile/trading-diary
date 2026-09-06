import type { Chart } from 'klinecharts';
import type { ChartSettings } from './chart-session';

export function resolveChartIndicators(
  settings: Pick<ChartSettings, 'mainIndicators' | 'subIndicators' | 'movingAveragePlacement'>,
): { main: string[]; sub: string[] } {
  const main: string[] = [];
  const sub: string[] = [];
  for (const name of settings.mainIndicators) {
    const inSub = (name === 'MA' || name === 'EMA') && settings.movingAveragePlacement[name] === 'sub';
    (inSub ? sub : main).push(name);
  }
  return { main, sub: [...sub, ...settings.subIndicators] };
}

/** In klinecharts 10, stacking does not select the candle pane; paneId must be explicit. */
export function applyChartIndicators(
  chart: Pick<Chart, 'removeIndicator' | 'createIndicator' | 'setPaneOptions'>,
  main: string[],
  sub: string[],
  paneHeights: Record<string, number> = {},
): void {
  chart.removeIndicator();
  for (const name of main) chart.createIndicator({ name, paneId: 'candle_pane' }, true);
  for (const name of sub) {
    const paneId = `chart_indicator_${name}`;
    chart.createIndicator({ name, paneId }, false);
    const height = paneHeights[paneId];
    if (height !== undefined) chart.setPaneOptions({ id: paneId, height });
  }
}
