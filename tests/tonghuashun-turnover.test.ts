import { describe, expect, it, vi } from 'vitest';
import { parseTonghuashunTurnover, TonghuashunTurnoverProvider } from '../src/service/market/tonghuashun-turnover';
import type { KLineListResult } from '../src/shared/market/types';

const jsonp = (data: string) => `quotebridge_v6_line_hs_000001_01_2026(${JSON.stringify({ data })})`;
const data = (): KLineListResult => ({
  symbol: '000001',
  name: '平安银行',
  kind: 'stock',
  period: '1d',
  adjust: 'forward',
  hasMoreHistory: true,
  bars: [8, 9].map((day) => ({
    timestamp: Date.parse(`2026-09-0${day}T00:00:00+08:00`),
    open: 10,
    high: 12,
    low: 9,
    close: 11,
    volume: 100,
    turnover: 1000,
  })),
});

describe('Tonghuashun historical turnover', () => {
  it('parses percentage units, preserves zero and rejects absent or invalid fields', () => {
    const rates = parseTonghuashunTurnover(
      jsonp(
        '20260908,1,2,1,2,100,200,0.382,,,0;20260909,1,2,1,2,100,200,0;20260910,1,2,1,2,100,200,;20260911,1,2,1,2,100,200,-1',
      ),
    );
    expect([...rates]).toEqual([
      ['20260908', 0.382],
      ['20260909', 0],
    ]);
    expect(() => parseTonghuashunTurnover('<html>blocked</html>')).toThrow();
  });
  it('joins on Shanghai date without replacing prices or existing turnover', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(jsonp('20260908,99,100,98,99,1,1,0.382;20260909,99,100,98,99,1,1,0.254')));
    const provider = new TonghuashunTurnoverProvider(fetcher);
    const input = data();
    input.bars[0]!.turnoverRate = 1.23;
    const result = await provider.enrich(input);
    expect(result.bars[0]).toEqual(input.bars[0]);
    expect(result.bars[1]).toEqual({ ...input.bars[1], turnoverRate: 0.254, turnoverRateSource: 'tonghuashun' });
    expect(input.bars[1]!.turnoverRate).toBeUndefined();
    await provider.enrich(input);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('keeps K lines usable on provider failure and does not fabricate zero', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    const provider = new TonghuashunTurnoverProvider(fetcher);
    expect(await provider.enrich(data())).toEqual(data());
    await provider.enrich(data());
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('skips non-stock, offshore and non-daily requests', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const provider = new TonghuashunTurnoverProvider(fetcher);
    await provider.enrich({ ...data(), kind: 'etf' });
    await provider.enrich({ ...data(), symbol: 'HK:00001' });
    await provider.enrich({ ...data(), period: '1w' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('deduplicates concurrent requests and handles explicit venue keys', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(jsonp('20260909,1,2,1,2,100,200,0.254')));
    const provider = new TonghuashunTurnoverProvider(fetcher);
    const input = { ...data(), symbol: 'SZ:000001' };
    const [a, b] = await Promise.all([provider.enrich(input), provider.enrich(input)]);
    expect(a).toEqual(b);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(a.bars[0]!.turnoverRate).toBeUndefined();
  });
  it('fills an annual-file update lag from the latest daily file', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(
        async (url) =>
          new Response(
            jsonp(String(url).endsWith('/last.js') ? '20260909,1,2,1,2,100,200,0.916' : '20260908,1,2,1,2,100,200,1.220'),
          ),
      );
    const result = await new TonghuashunTurnoverProvider(fetcher).enrich(data());
    expect(result.bars.map((bar) => bar.turnoverRate)).toEqual([1.22, 0.916]);
  });
});
