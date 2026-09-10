import type {
  DividendListResult,
  KLineAdjust,
  KLineListResult,
  KLinePeriod,
  MarketNewsItem,
  MarketQuote,
  MarketSearchHit,
  MarketSnapshot,
} from '../../shared/market/types';
import type { InstrumentVenue } from '../../shared/market/venues';
import { computeOtcFundDividendYield, listDividends, listUpcomingDividends } from './eastmoney/dividend-service';
import { lookupHistoricalPriceOnDate as fetchHistoricalPriceOnDate } from './eastmoney/historical-price-service';
import { listKlines as fetchKlines } from './eastmoney/kline-service';
import { tonghuashunTurnoverProvider } from './tonghuashun-turnover';
import { getIntraday } from './eastmoney/intraday-service';
import { listNews } from './eastmoney/news-service';
import { fetchFundBasicInformation } from './eastmoney/fund-profile-service';
import { buildFundProfileSummary, shouldCacheFundProfile, type FundProfileSummary } from '../../shared/market/fund-profile';
import { getQuoteMulti, getQuotesMulti, resolveInstrumentMulti, searchInstrumentsMulti } from './market-router';

export interface MarketSnapshotExtended extends MarketSnapshot {
  upcomingDividends: Awaited<ReturnType<typeof listUpcomingDividends>>;
  fundProfile?: FundProfileSummary | null;
}

export class MarketService {
  private readonly fundDetails = new Map<string, { value: FundProfileSummary | null; expiresAt: number }>();

  private async getFundDetails(symbol: string): Promise<FundProfileSummary | null> {
    const cached = this.fundDetails.get(symbol);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const value = await fetchFundBasicInformation(symbol)
      .then(buildFundProfileSummary)
      .catch(() => null);
    if (this.fundDetails.size >= 100) this.fundDetails.delete(this.fundDetails.keys().next().value!);
    this.fundDetails.set(symbol, { value, expiresAt: Date.now() + (value ? 300_000 : 30_000) });
    return value;
  }
  resolve(symbol: string) {
    return resolveInstrumentMulti(symbol);
  }

  search(
    query: string,
    limit?: number,
    marketScopes?: readonly string[],
    assetKind?: 'stock' | 'fund',
  ): Promise<MarketSearchHit[]> {
    return searchInstrumentsMulti(query, marketScopes ?? ['CN_A'], limit, assetKind);
  }

  async getQuote(symbol: string): Promise<MarketQuote> {
    const quote = await getQuoteMulti(symbol);
    if (!quote.dividendYieldTtm || quote.dividendYieldTtm <= 0) {
      if (quote.venue === 'SH' || quote.venue === 'SZ' || quote.venue === 'OTC') {
        const computed = await computeOtcFundDividendYield(quote.symbol, quote.price ?? quote.nav);
        if (computed !== null) {
          quote.dividendYieldTtm = computed;
        }
      }
    }
    return quote;
  }

  getQuotes(items: Array<{ symbol: string; venue?: InstrumentVenue }>): Promise<MarketQuote[]> {
    return getQuotesMulti(items);
  }

  /** @deprecated 请使用 getQuotes([{ symbol, venue }]) */
  getQuotesBySymbols(symbols: string[]): Promise<MarketQuote[]> {
    return getQuotesMulti(symbols.map((symbol) => ({ symbol })));
  }

  async getSnapshot(symbol: string): Promise<MarketSnapshotExtended> {
    const instrument = await resolveInstrumentMulti(symbol);
    const [quote, upcomingDividends, fundProfile] = await Promise.all([
      this.getQuote(symbol),
      instrument.venue === 'HK' || instrument.venue === 'US'
        ? Promise.resolve([])
        : listUpcomingDividends(symbol, 5).catch(() => []),
      shouldCacheFundProfile(instrument.kind) ? this.getFundDetails(instrument.symbol) : Promise.resolve(null),
    ]);
    return { instrument, quote, upcomingDividends, fundProfile };
  }

  listDividends(symbol: string, page?: number, pageSize?: number): Promise<DividendListResult> {
    return listDividends(symbol, page, pageSize);
  }

  listNews(symbol: string, pageSize?: number): Promise<MarketNewsItem[]> {
    return listNews(symbol, pageSize);
  }

  listKlines(
    symbol: string,
    period?: KLinePeriod,
    adjust?: KLineAdjust,
    limit?: number,
    beforeTimestamp?: number,
  ): Promise<KLineListResult> {
    return fetchKlines(symbol, period, adjust, limit, beforeTimestamp).then((data) => tonghuashunTurnoverProvider.enrich(data));
  }

  lookupHistoricalPriceOnDate(symbol: string, dateKey: string) {
    return fetchHistoricalPriceOnDate(symbol, dateKey);
  }

  getIntraday(symbol: string, date?: string) {
    return getIntraday(symbol, date);
  }
}

export const marketService = new MarketService();
