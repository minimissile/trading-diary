import { useEffect } from 'react';
import type { WatchlistQuoteSnapshot } from '../../../shared/market/quote-stream';
import { queryClient } from '../query-client';
import { queryKeys } from './keys';
import { newestQuoteSnapshot, useLiveQuoteSnapshot } from './useLiveQuoteSnapshot';

const key = queryKeys.watchlist.quotes([]);

/** 应用级监听只更新本地缓存；路由卸载不会影响后台订阅或提醒。 */
export function QuoteStreamSync(): null {
  useLiveQuoteSnapshot();
  useEffect(
    () =>
      window.desktop.watchlist.onQuotes((snapshot) => {
        queryClient.setQueryData<WatchlistQuoteSnapshot>(key, (current) => newestQuoteSnapshot(snapshot, current));
      }),
    [],
  );
  return null;
}
