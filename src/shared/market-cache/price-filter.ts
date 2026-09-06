export const CACHE_PRICE_FILTER = 'gt2-lt20' as const;

/** Nominal yuan price; historical adjusted prices do not define the current stock universe. */
export function isCachePriceEligible(price: unknown): price is number {
  return typeof price === 'number' && Number.isFinite(price) && price > 2 && price < 20;
}
