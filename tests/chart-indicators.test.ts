import { describe, expect, it, vi } from 'vitest';
import { defaultChartSettings } from '../src/renderer/lib/chart/chart-session';
import { applyChartIndicators, resolveChartIndicators } from '../src/renderer/lib/chart/chart-indicators';

describe('chart indicator panes', () => {
  it('puts selected price indicators in the candle pane by default', () => {
    const chart = { createIndicator: vi.fn(), removeIndicator: vi.fn(), setPaneOptions: vi.fn() };
    const indicators = resolveChartIndicators(defaultChartSettings);
    applyChartIndicators(chart, indicators.main, indicators.sub);
    expect(chart.createIndicator.mock.calls).toEqual([
      [{ name: 'MA', paneId: 'candle_pane' }, true],
      [{ name: 'BOLL', paneId: 'candle_pane' }, true],
      [{ name: 'VOL', paneId: 'chart_indicator_VOL' }, false],
      [{ name: 'MACD', paneId: 'chart_indicator_MACD' }, false],
    ]);
  });
  it('restores each visible sub-pane height without recreating a hidden indicator', () => {
    const chart = { createIndicator: vi.fn(), removeIndicator: vi.fn(), setPaneOptions: vi.fn() };
    applyChartIndicators(chart, ['BOLL'], ['MA', 'VOL'], {
      chart_indicator_MA: 110,
      chart_indicator_VOL: 156,
      chart_indicator_MACD: 90,
    });
    expect(chart.setPaneOptions.mock.calls).toEqual([
      [{ id: 'chart_indicator_MA', height: 110 }],
      [{ id: 'chart_indicator_VOL', height: 156 }],
    ]);
    expect(chart.createIndicator).toHaveBeenCalledTimes(3);
    expect(chart.createIndicator).toHaveBeenCalledWith({ name: 'BOLL', paneId: 'candle_pane' }, true);
    expect(chart.createIndicator).toHaveBeenCalledWith({ name: 'MA', paneId: 'chart_indicator_MA' }, false);
    expect(chart.createIndicator).toHaveBeenCalledWith({ name: 'VOL', paneId: 'chart_indicator_VOL' }, false);
  });
  it('can move MA and EMA independently without duplicating them or enabling unchecked indicators', () => {
    const settings = { ...defaultChartSettings, mainIndicators: ['MA', 'EMA', 'BOLL'] as const };
    const result = resolveChartIndicators({
      ...settings,
      mainIndicators: [...settings.mainIndicators],
      movingAveragePlacement: { MA: 'sub', EMA: 'main' },
    });
    expect(result).toEqual({ main: ['EMA', 'BOLL'], sub: ['MA', 'VOL', 'MACD'] });
    expect(
      resolveChartIndicators({
        ...defaultChartSettings,
        mainIndicators: [],
        subIndicators: [],
        movingAveragePlacement: { MA: 'sub', EMA: 'sub' },
      }),
    ).toEqual({ main: [], sub: [] });
  });
});
