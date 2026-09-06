import { useQuery } from '@tanstack/react-query';
import type { WatchlistQuoteSnapshot } from '../../../shared/market/quote-stream';
import { queryClient } from '../query-client';
import { queryKeys } from './keys';

const key = queryKeys.watchlist.quotes([]);

export function newestQuoteSnapshot(snapshot: WatchlistQuoteSnapshot, current?: WatchlistQuoteSnapshot): WatchlistQuoteSnapshot {
  return current && current.revision > snapshot.revision ? current : snapshot;
}

export function useLiveQuoteSnapshot() {
  return useQuery({
    queryKey: key,
    queryFn: async () => newestQuoteSnapshot(await window.desktop.watchlist.getQuotes(), queryClient.getQueryData(key)),
    placeholderData: undefined,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export async function reconnectWatchlistQuotes(): Promise<void> {
  const snapshot = await window.desktop.watchlist.getQuotes(true);
  queryClient.setQueryData<WatchlistQuoteSnapshot>(key, (current) => newestQuoteSnapshot(snapshot, current));
}

