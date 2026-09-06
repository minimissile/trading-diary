import { queryOptions } from '@tanstack/react-query';
import type { KLineAdjust, KLinePeriod } from '../../../shared/market/types';

export const CHART_BAR_LIMIT = 240;

/** Shared by the active chart, adjacent-stock preloads and row hover preloads. */
export function chartBarsQueryOptions(symbol: string, period: KLinePeriod, adjust: KLineAdjust) {
  return queryOptions({
    queryKey: ['chart-workspace', 'bars', symbol, period, adjust] as const,
    queryFn: () => window.desktop.market.listKlines(symbol, period, adjust, CHART_BAR_LIMIT),
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
}
