import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eastMoneyFetchJson } from '../src/service/market/eastmoney/client';
import { getQuoteByVenue, getQuotesByVenue } from '../src/service/market/eastmoney/quote-service';

vi.mock('../src/service/market/eastmoney/client', () => ({ eastMoneyFetchJson: vi.fn() }));
beforeEach(() => vi.mocked(eastMoneyFetchJson).mockReset());

describe('Eastmoney endpoint-specific quote fields', () => {
  it('maps ulist OHLC, amount and market values without interpreting unrelated stock/get fields', async () => {
    vi.mocked(eastMoneyFetchJson).mockResolvedValue({
      rc: 0,
      data: {
        diff: [
          {
            f12: '600310',
            f14: '广西能源',
            f2: 4.48,
            f3: 0.67,
            f4: 0.03,
            f18: 4.45,
            f15: 4.57,
            f16: 4.42,
            f17: 4.45,
            f5: 90000,
            f6: 40000000,
            f7: 3.37,
            f8: 1.2,
            f10: 1.1,
            f20: 6500000000,
            f21: 6300000000,
            f9: 26.44,
            f23: 2.32,
            f124: 1788509493,
            f44: 265127608,
            f45: 124166708,
            f46: 275,
            f47: 435000000,
            f48: 0.3,
          },
        ],
      },
    });
    const [quote] = await getQuotesByVenue([{ venue: 'SH', symbol: '600310' }]);
    expect(quote).toMatchObject({
      price: 4.48,
      high: 4.57,
      low: 4.42,
      open: 4.45,
      prevClose: 4.45,
      change: 0.03,
      changePercent: 0.67,
      volume: 90000,
      amount: 40000000,
      amplitude: 3.37,
      turnoverRate: 1.2,
      volumeRatio: 1.1,
      totalMarketValue: 6500000000,
      circulatingMarketValue: 6300000000,
      quotedAt: new Date(1788509493000).toISOString(),
    });
    const url = vi.mocked(eastMoneyFetchJson).mock.calls[0]![0] as URL;
    expect(url.searchParams.get('fields')).toContain('f15,f16,f17,f18');
    expect(url.searchParams.get('fields')).not.toContain('f44');
  });
  it('keeps decimal precision when falling back to stock/get with fltt=2', async () => {
    vi.mocked(eastMoneyFetchJson)
      .mockResolvedValueOnce({ rc: 0, data: { diff: [] } })
      .mockResolvedValueOnce({
        data: {
          f43: 2.357,
          f44: 2.36,
          f45: 2.31,
          f46: 2.32,
          f60: 2.36,
          f169: -0.003,
          f170: -0.13,
          f47: 1500,
          f48: 350000,
          f162: '-',
          f167: 1.2,
        },
      });
    const quote = await getQuoteByVenue('SH', '510300');
    expect(quote).toMatchObject({
      price: 2.357,
      high: 2.36,
      low: 2.31,
      open: 2.32,
      prevClose: 2.36,
      change: -0.003,
      changePercent: -0.13,
      peTtm: null,
    });
    const url = vi.mocked(eastMoneyFetchJson).mock.calls[1]![0] as URL;
    expect(url.searchParams.get('fltt')).toBe('2');
  });
});
