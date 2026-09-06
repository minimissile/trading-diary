import type { InstrumentKind, MarketQuote } from './types';
import type { InstrumentVenue, QuoteCurrency } from './venues';

export type QuoteStreamState = 'connecting' | 'live' | 'reconnecting' | 'unsupported';

export interface QuoteStreamTarget {
  symbol: string;
  venue: InstrumentVenue;
  quoteCurrency: QuoteCurrency;
  kind: InstrumentKind;
  name: string;
}

export interface QuoteSubscription {
  key: string;
  state: QuoteStreamState;
  message: string | null;
}

export interface WatchlistQuoteSnapshot {
  revision: number;
  quotes: MarketQuote[];
  subscriptions: QuoteSubscription[];
}

/** 报价时间与连接状态分开判断，休市首包可以展示，但不拿旧价格触发新提醒。 */
export function canEvaluatePushedQuote(quote: MarketQuote, now = Date.now()): boolean {
  if (quote.streamState !== 'live' || quote.price === null || !Number.isFinite(quote.price) || quote.price <= 0) return false;
  const age = now - Date.parse(quote.quotedAt ?? '');
  return age >= -5000 && age <= 120_000;
}
