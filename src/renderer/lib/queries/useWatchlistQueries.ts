import { useQuery } from '@tanstack/react-query';
import type { WatchlistPoolId, WatchlistPoolMeta, WatchlistPoolSnapshot } from '../../../shared/api.types';
import { PORTFOLIO_QUOTE_STALE_MS } from '../query-client';
import { queryKeys } from './keys';
import type { PersonalWatchlistItem } from '../../../shared/watchlist/personal';
import { instrumentPositionKey } from '../../../shared/market/instrument-id';
import { useLiveQuoteSnapshot } from './useLiveQuoteSnapshot';

export function usePersonalWatchlistQuery() {
  return useQuery({
    queryKey: queryKeys.watchlist.personal(),
    queryFn: () => window.desktop.watchlist.listPersonal(),
  });
}

export function useWatchlistQuotesQuery(items: PersonalWatchlistItem[]) {
  const query = useLiveQuoteSnapshot();
  const keys = new Set(items.map(instrumentPositionKey));
  return {
    ...query,
    data: query.data?.quotes.filter((quote) => keys.has(instrumentPositionKey(quote))),
    subscriptions: query.data?.subscriptions.filter((subscription) => keys.has(subscription.key)) ?? [],
  };
}

export function useTrackingLogsQuery(itemId: string) {
  return useQuery({
    queryKey: queryKeys.watchlist.logs(itemId),
    queryFn: () => window.desktop.watchlist.listLogs(itemId),
    placeholderData: undefined,
  });
}

export function useWatchlistPoolsQuery(): {
  pools: WatchlistPoolMeta[];
  isLoading: boolean;
} {
  const query = useQuery({
    queryKey: queryKeys.watchlist.pools(),
    queryFn: () => window.desktop.watchlist.listPools(),
  });
  return { pools: query.data ?? [], isLoading: query.isLoading };
}

export function useWatchlistPoolSnapshotQuery(poolId: WatchlistPoolId): {
  snapshot: WatchlistPoolSnapshot | null | undefined;
  error: Error | null;
  isLoading: boolean;
  isFetching: boolean;
  refetch: () => Promise<void>;
} {
  const query = useQuery({
    queryKey: queryKeys.watchlist.poolSnapshot(poolId),
    queryFn: () => window.desktop.watchlist.getPoolSnapshot(poolId),
    staleTime: PORTFOLIO_QUOTE_STALE_MS,
  });
  return {
    snapshot: query.data,
    error: query.error,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    refetch: async () => {
      await query.refetch();
    },
  };
}
