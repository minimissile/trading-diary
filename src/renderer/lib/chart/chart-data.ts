import { queryOptions } from '@tanstack/react-query';
import type { KLineAdjust, KLinePeriod, MarketQuote } from '../../../shared/market/types';
import { instrumentPositionKey, marketLookupKey, parseInstrumentInput } from '../../../shared/market/instrument-id';

export const CHART_BAR_LIMIT = 240;

/** Offshore candle endpoints require an explicit venue; retain legacy mainland/fund lookup keys. */
export function chartKlineRequestSymbol(symbol: string): string {
  try {
    const ref = parseInstrumentInput(symbol);
    return ref.venue === 'HK' || ref.venue === 'US' ? instrumentPositionKey(ref) : symbol;
  } catch {
    return symbol;
  }
}

export function indexChartQuotes(quotes: readonly MarketQuote[], activeQuote?: MarketQuote): Map<string, MarketQuote> {
  const result = new Map<string, MarketQuote>();
  for (const quote of activeQuote ? [...quotes, activeQuote] : quotes) {
    // Canonical lookups carry HK suffixes; bare-code aliases preserve older chart entries.
    for (const key of new Set([marketLookupKey(quote), quote.symbol])) {
      const previous = result.get(key);
      if (!previous || quote.fetchedAt >= previous.fetchedAt) result.set(key, quote);
    }
  }
  return result;
}

/** Shared by the active chart, adjacent-stock preloads and row hover preloads. */
export function chartBarsQueryOptions(symbol: string, period: KLinePeriod, adjust: KLineAdjust) {
  return queryOptions({
    queryKey: ['chart-workspace', 'bars', symbol, period, adjust] as const,
    queryFn: async () => {
      const data = await window.desktop.market.listKlines(chartKlineRequestSymbol(symbol), period, adjust, CHART_BAR_LIMIT);
      // Preserve the session's lookup key for history loading and symbol switching, even when a provider strips suffixes.
      return { ...data, symbol };
    },
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
}
