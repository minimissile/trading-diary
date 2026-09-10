import { describe, expect, it } from 'vitest';
import { dividendTargetPrice, dividendTargetYields } from '../src/shared/watchlist/dividend-targets';

describe('dividend yield target prices', () => {
  it('covers 5% through 10% in half-point increments', () => {
    expect(dividendTargetYields).toEqual([5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10]);
    expect(dividendTargetPrice(1, 5)).toBe(20);
    expect(dividendTargetPrice(1, 10)).toBe(10);
    expect(dividendTargetPrice(1.38, 6.5)?.toFixed(2)).toBe('21.23');
  });
  it('does not produce target prices for unavailable or invalid dividends', () => {
    for (const value of [null, undefined, 0, -1, NaN, Infinity]) expect(dividendTargetPrice(value, 5)).toBeNull();
    expect(dividendTargetPrice(1, 0)).toBeNull();
  });
});
