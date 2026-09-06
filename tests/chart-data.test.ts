import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KLineListResult } from '../src/shared/market/types';
import { chartBarsQueryOptions } from '../src/renderer/lib/chart/chart-data';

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
      symbol === 'A'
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
