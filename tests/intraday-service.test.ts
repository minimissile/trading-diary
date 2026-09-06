import { describe, expect, it } from 'vitest';
import { normalizeTencentIntraday, parseIntradayPayload } from '../src/service/market/eastmoney/intraday-service';

const payload = {
  rc: 0,
  data: {
    code: '600519',
    name: '贵州茅台',
    preClose: 110,
    trends: [
      '2026-09-02 09:30,0,100,100,100,2,20000,100',
      '2026-09-02 15:00,0,105,105,105,3,31500,103',
      '2026-09-03 09:30,0,106,106,106,2,21200,106',
      '2026-09-03 15:00,0,110,110,110,3,33000,109',
      '2026-09-04 09:30,0,111,111,111,5,55500,111',
      '2026-09-04 15:30,0,111,111,111,0,0,111',
      'invalid,0,0,0,0,0,0,0',
    ],
  },
};

describe('intraday history', () => {
  it('converts Tencent cumulative volume into minute volume and a weighted average, resetting each day', () => {
    const normalized = normalizeTencentIntraday(
      {
        code: 0,
        data: {
          sh600519: {
            qt: { sh600519: ['1', '贵州茅台', '600519', '101', '100'] },
            data: [
              { date: '20260904', data: ['0930 100 2 20000', '0931 102 5 50600'] },
              { date: '20260903', data: ['0930 99 1 9900'] },
            ],
          },
        },
      },
      'sh600519',
    );
    const parsed = parseIntradayPayload(normalized, '600519');
    expect(parsed.source).toBe('tencent');
    expect(parsed.points.map((point) => point.volume)).toEqual([200, 300]);
    expect(parsed.points[1]?.average).toBe(101.2);
    expect(parseIntradayPayload(normalized, '600519', '2026-09-03').points[0]?.volume).toBe(100);
  });
  it('shows the latest trading day and parses exchange time, averages and share volume', () => {
    const result = parseIntradayPayload(payload, '600519');
    expect(result.date).toBe('2026-09-04');
    expect(result.prevClose).toBe(110);
    expect(result.points).toEqual([
      {
        timestamp: Date.parse('2026-09-04T09:30:00+08:00'),
        time: '09:30',
        price: 111,
        average: 111,
        volume: 500,
        amount: 55500,
      },
    ]);
  });
  it('uses the selected day and its own previous close, not the latest day’s baseline', () => {
    const result = parseIntradayPayload(payload, '600519', '2026-09-03');
    expect(result.points.map((point) => point.price)).toEqual([106, 110]);
    expect(result.prevClose).toBe(105);
    expect(parseIntradayPayload(payload, '600519', '2026-09-02').prevClose).toBeNull();
  });
  it('returns no points for unavailable history or non-trading days without substituting another date', () => {
    const result = parseIntradayPayload(payload, '600519', '2025-01-01');
    expect(result.date).toBe('2025-01-01');
    expect(result.points).toEqual([]);
    expect(result.availableDates).toEqual(['2026-09-02', '2026-09-03', '2026-09-04']);
  });
  it('distinguishes a failed source from a missing historical day', () => {
    expect(() => parseIntradayPayload({ rc: 1, data: null }, '600519')).toThrow('分时行情暂不可用');
  });
});
