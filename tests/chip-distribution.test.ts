import { describe, expect, it } from 'vitest';
import { estimateChips } from '../src/shared/chart/chip-distribution';
import type { KLineBar } from '../src/shared/market/types';

const bars = (overrides: Partial<KLineBar> = {}): KLineBar[] =>
  Array.from({ length: 240 }, (_, i) => ({
    timestamp: i + 1,
    open: 10,
    close: 11,
    high: 12,
    low: 9,
    volume: 100,
    turnover: 1000,
    turnoverRate: 5,
    ...overrides,
  }));

describe('chip distribution estimation', () => {
  it('normalizes distribution and orders cost intervals', () => {
    const result = estimateChips(bars());
    if ('error' in result) throw new Error(result.error);
    expect(result.bins.reduce((sum, b) => sum + b.percent, 0)).toBeCloseTo(100, 8);
    expect(result.average).toBeGreaterThan(9);
    expect(result.average).toBeLessThan(12);
    expect(result.range90.lower).toBeLessThanOrEqual(result.range70.lower);
    expect(result.range90.upper).toBeGreaterThanOrEqual(result.range70.upper);
  });
  it('handles a single price without dividing by zero', () => {
    const result = estimateChips(bars({ open: 10, close: 10, high: 10, low: 10 }));
    if ('error' in result) throw new Error(result.error);
    expect(result.average).toBeCloseTo(10);
    expect(result.range90.concentration).toBe(0);
    expect(result.profit).toBeCloseTo(100);
  });
  it('does not use future bars in historical estimates', () => {
    const history = bars();
    expect(estimateChips(history, 150)).toEqual(estimateChips(history.slice(0, 150)));
  });
  it('rejects missing turnover, insufficient history and no trading', () => {
    expect(estimateChips(bars({ turnoverRate: undefined }))).toHaveProperty('error');
    expect(estimateChips(bars().slice(0, 50))).toHaveProperty('error');
    expect(estimateChips(bars({ turnoverRate: 0 }))).toHaveProperty('error');
  });
});
