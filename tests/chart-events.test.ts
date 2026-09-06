import { describe, expect, it, vi } from 'vitest';
import type { Chart, OverlayCreate, OverlayTemplate } from 'klinecharts';
import { registerOverlay } from 'klinecharts';
import { chartEventSchema, prepareChartEventsForBars, type ChartEvent } from '../src/shared/chart/chart-events';
import { applyEventsToChart, CHART_EVENT_OVERLAY_GROUP } from '../src/renderer/lib/chart/apply-chart-events';

vi.mock('klinecharts', () => ({ registerOverlay: vi.fn() }));
const event = (date: string, id = date): ChartEvent => ({
  id,
  date,
  label: '榜',
  title: '龙虎榜上榜',
  details: ['单日榜 · 涨幅偏离'],
});
const bar = (date: string, time = '00:00:00') => ({ timestamp: Date.parse(`${date}T${time}+08:00`), low: 8, high: 10 });

describe('shared chart source events', () => {
  it('matches China calendar dates, deduplicates ids, and skips missing or unloaded days', () => {
    const bars = [bar('2026-09-01'), bar('2026-09-03')];
    const result = prepareChartEventsForBars(
      [
        event('2026-08-31'),
        event('2026-09-01'),
        event('2026-09-01'),
        event('2026-09-02'),
        event('2026-09-03'),
        event('2026-09-04'),
      ],
      bars,
      '1d',
    );
    expect(result.map((item) => item.timestamp)).toEqual(bars.map((item) => item.timestamp));
    expect(result.map((item) => item.events.length)).toEqual([1, 1]);
    expect(chartEventSchema.safeParse(event('2026-02-30')).success).toBe(false);
  });

  it('groups weekly and monthly events using calendar periods, including year boundaries', () => {
    const events = [event('2024-12-30'), event('2025-01-02'), event('2025-01-06')];
    const weekly = prepareChartEventsForBars(events, [bar('2025-01-03'), bar('2025-01-10')], '1w');
    expect(weekly.map((item) => item.events.map((entry) => entry.date))).toEqual([['2024-12-30', '2025-01-02'], ['2025-01-06']]);
    // Providers may timestamp an aggregate candle at either the start or the end of its period.
    expect(prepareChartEventsForBars(events, [bar('2024-12-30')], '1w')[0]?.events).toHaveLength(2);
    const monthly = prepareChartEventsForBars(events, [bar('2024-12-31'), bar('2025-01-31')], '1M');
    expect(monthly.map((item) => item.events.length)).toEqual([1, 2]);
  });

  it('puts a date-only event on the last loaded intraday candle of that exact day', () => {
    const bars = [bar('2026-09-01', '09:35:00'), bar('2026-09-01', '15:00:00'), bar('2026-09-02', '09:35:00')];
    expect(prepareChartEventsForBars([event('2026-09-01')], bars, '5m')[0]?.timestamp).toBe(bars[1]!.timestamp);
    expect(prepareChartEventsForBars([event('2026-09-01')], [], '1d')).toEqual([]);
  });

  it('uses an independent overlay group, exposes event hover details, and clears annotations when disabled', () => {
    const createOverlay = vi.fn<(items: OverlayCreate[]) => void>();
    const removeOverlay = vi.fn();
    const chart = { getDataList: () => [bar('2026-09-01')], createOverlay, removeOverlay } as unknown as Chart;
    const onHover = vi.fn();
    applyEventsToChart(chart, [event('2026-09-01')], { period: '1d', visible: true, onHover });
    const overlay = createOverlay.mock.calls[0]![0][0]!;
    expect(overlay.groupId).toBe(CHART_EVENT_OVERLAY_GROUP);
    expect(overlay.paneId).toBe('candle_pane');
    expect(overlay.points).toEqual([{ timestamp: bar('2026-09-01').timestamp, value: 8 }]);
    overlay.onMouseEnter?.({ overlay, chart, x: 90, y: 100 } as Parameters<NonNullable<typeof overlay.onMouseEnter>>[0]);
    expect(onHover).toHaveBeenLastCalledWith({ events: [event('2026-09-01')], x: 90, y: 100 });
    const template = vi.mocked(registerOverlay).mock.calls[0]![0] as OverlayTemplate;
    const figures = template.createPointFigures?.({
      overlay,
      coordinates: [{ x: 90, y: 42 }],
      bounding: { height: 400 },
    } as Parameters<NonNullable<typeof template.createPointFigures>>[0]);
    expect(figures).toMatchObject([{ attrs: { x: 90, y: 386, text: '榜' } }]);
    applyEventsToChart(chart, [], { period: '1d', visible: false, onHover });
    expect(removeOverlay.mock.calls).toEqual([
      [{ groupId: CHART_EVENT_OVERLAY_GROUP }],
      [{ groupId: CHART_EVENT_OVERLAY_GROUP }],
    ]);
    expect(createOverlay).toHaveBeenCalledTimes(1);
    expect(onHover).toHaveBeenLastCalledWith(null);
  });
});
