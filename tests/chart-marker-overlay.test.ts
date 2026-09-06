import { expect, it, vi } from 'vitest';
import type { Chart, OverlayCreate } from 'klinecharts';
import { buildChartTradeMarkers } from '../src/shared/chart/trade-markers';
import { applyTradeMarkersToChart, type TradeMarkerOverlayStyle } from '../src/renderer/lib/chart/apply-trade-markers';
import type { PortfolioLedgerEntry } from '../src/shared/portfolio/types';

vi.mock('klinecharts', () => ({ registerOverlay: vi.fn() }));

it('keeps execution markers visible on adjusted stock candles while retaining the actual trade price', () => {
  const trade = {
    id: 'buy-1',
    accountId: 'a',
    symbol: '600518',
    kind: 'stock',
    venue: 'SH',
    side: 'buy',
    tradeAt: '2026-09-04T10:30:00+08:00',
    price: 1.38,
    quantity: 100,
    fees: 0,
    note: '',
    source: 'manual',
    planId: null,
    sipOccurrenceId: null,
    cashOutflow: null,
    createdAt: '2026-09-04',
  } satisfies PortfolioLedgerEntry;
  const markers = buildChartTradeMarkers([trade, { ...trade, id: 'sell-1', side: 'sell' }], '1d');
  const createOverlay = vi.fn<(overlays: OverlayCreate<TradeMarkerOverlayStyle>[]) => void>();
  const chart = {
    getDataList: () => [{ timestamp: Date.parse('2026-09-04T00:00:00+08:00'), high: 81, low: 78 }],
    removeOverlay: vi.fn(),
    createOverlay,
  } as unknown as Chart;
  applyTradeMarkersToChart(chart, markers, { visible: true });
  const overlays = createOverlay.mock.calls[0]![0];
  expect(overlays[0]?.paneId).toBe('candle_pane');
  expect(overlays[0]?.points).toEqual([{ timestamp: markers[0]!.timestamp, value: 78 }]);
  expect(overlays[0]?.extendData?.tooltip).toContain('@ 1.38');
  expect(overlays[1]?.points).toEqual([{ timestamp: markers[1]!.timestamp, value: 81 }]);
});
