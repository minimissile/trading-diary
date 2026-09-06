import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KLineListResult, MarketQuote } from '../src/shared/market/types';
import { chartBarsQueryOptions, chartKlineRequestSymbol, indexChartQuotes } from '../src/renderer/lib/chart/chart-data';

const result = (symbol: string): KLineListResult => ({
  symbol,
  name: symbol,
  kind: 'stock',
  period: '1d',
  adjust: 'forward',
  bars: [],
  hasMoreHistory: false,
});
let client: QueryClient;
const listKlines = vi.fn();

beforeEach(() => {
  client = new QueryClient();
  listKlines.mockReset();
  vi.stubGlobal('window', { desktop: { market: { listKlines } } });
});
afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

describe('chart data switching', () => {
  it('keeps offshore identity across initial and history requests when providers return bare symbols', async () => {
    listKlines.mockResolvedValue(result('00700'));
    const data = await client.fetchQuery(chartBarsQueryOptions('00700.HK', '1d', 'forward'));
    expect(listKlines).toHaveBeenCalledWith('HK:00700', '1d', 'forward', 240);
    expect(data.symbol).toBe('00700.HK');
    expect(chartKlineRequestSymbol(data.symbol)).toBe('HK:00700');
    expect(chartKlineRequestSymbol('AAPL')).toBe('US:AAPL');
    expect(chartKlineRequestSymbol('510300')).toBe('510300');
    expect(chartKlineRequestSymbol('600519')).toBe('600519');
    expect(chartKlineRequestSymbol('HK:00700')).toBe('HK:00700');
  });

  it('matches watchlist HK quote keys and retains the newer price for legacy and canonical aliases', () => {
    const newer = { symbol: '00700', venue: 'HK', price: 400, fetchedAt: '2026-09-06T09:00:00Z' } as MarketQuote;
    const older = { ...newer, price: 399, fetchedAt: '2026-09-06T08:59:00Z' };
    const quotes = indexChartQuotes([newer], older);
    expect(quotes.get('00700.HK')?.price).toBe(400);
    expect(quotes.get('00700')?.price).toBe(400);
    expect(indexChartQuotes([], newer).get('00700.HK')).toBe(newer);
  });

  it('shares an in-flight preload with selection and reuses fresh bars when switching back', async () => {
    let finish!: (value: KLineListResult) => void;
    listKlines.mockReturnValue(
      new Promise<KLineListResult>((resolve) => {
        finish = resolve;
      }),
    );
    const options = chartBarsQueryOptions('600310', '1d', 'forward');
    const preload = client.prefetchQuery(options);
    const selection = client.fetchQuery(options);
    finish(result('600310'));
    await preload;
    expect(await selection).toMatchObject({ symbol: '600310' });
    await client.fetchQuery(options);
    expect(listKlines).toHaveBeenCalledTimes(1);
  });

  it('isolates caches by symbol, period and adjustment', async () => {
    listKlines.mockImplementation((symbol: string) => Promise.resolve(result(symbol)));
    await Promise.all([
      client.fetchQuery(chartBarsQueryOptions('A', '1d', 'forward')),
      client.fetchQuery(chartBarsQueryOptions('B', '1d', 'forward')),
      client.fetchQuery(chartBarsQueryOptions('A', '1w', 'forward')),
      client.fetchQuery(chartBarsQueryOptions('A', '1d', 'none')),
    ]);
    expect(listKlines).toHaveBeenCalledTimes(4);
  });

  it('does not replace the selected stock when a previous slow request finishes later', async () => {
    let finishFirst!: (value: KLineListResult) => void;
    listKlines.mockImplementation((symbol: string) =>
      symbol === 'US:A'
        ? new Promise<KLineListResult>((resolve) => {
            finishFirst = resolve;
          })
        : Promise.resolve(result(symbol)),
    );
    const observer = new QueryObserver(client, chartBarsQueryOptions('A', '1d', 'forward'));
    const unsubscribe = observer.subscribe(() => {});
    observer.setOptions(chartBarsQueryOptions('B', '1d', 'forward'));
    await client.fetchQuery(chartBarsQueryOptions('B', '1d', 'forward'));
    finishFirst(result('A'));
    await client.fetchQuery(chartBarsQueryOptions('A', '1d', 'forward'));
    expect(observer.getCurrentResult().data).toMatchObject({ symbol: 'B' });
    unsubscribe();
  });
});
