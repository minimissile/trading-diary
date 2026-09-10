import type { QuoteStreamState } from './quote-stream';
import type { InstrumentVenue, QuoteCurrency } from './venues';

/** 标的类型：A 股、场内 ETF/LOF、场外开放式基金。 */
export type InstrumentKind = 'stock' | 'etf' | 'lof' | 'otc_fund';

export type DividendEventStatus = 'implemented' | 'announced' | 'proposed' | 'unknown';

export type MarketDataSource = 'eastmoney' | 'yahoo';

export interface InstrumentInfo {
  symbol: string;
  name: string;
  kind: InstrumentKind;
  /** A 股交易所；港美股为 null。 */
  market: 'SH' | 'SZ' | null;
  /** 上市地（多市场扩展）。 */
  venue: InstrumentVenue;
  quoteCurrency: QuoteCurrency;
  secid: string | null;
  f10Code: string | null;
  securityTypeName: string | null;
  source: MarketDataSource;
}

export interface MarketQuote {
  /** 上游实际报价时间；fetchedAt 仍表示本地接收时间。 */
  quotedAt?: string;
  streamState?: QuoteStreamState;
  symbol: string;
  name: string;
  kind: InstrumentKind;
  venue: InstrumentVenue;
  quoteCurrency: QuoteCurrency;
  price: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  prevClose: number | null;
  change: number | null;
  changePercent: number | null;
  volume: number | null;
  amount: number | null;
  peTtm: number | null;
  pb: number | null;
  amplitude?: number | null;
  turnoverRate?: number | null;
  volumeRatio?: number | null;
  totalMarketValue?: number | null;
  circulatingMarketValue?: number | null;
  dividendYieldTtm: number | null;
  nav: number | null;
  navDate: string | null;
  estimatedNav: number | null;
  estimatedNavChangePercent: number | null;
  source: MarketDataSource;
  fetchedAt: string;
}

export interface MarketSnapshot {
  instrument: InstrumentInfo;
  quote: MarketQuote;
}

export interface DividendEvent {
  symbol: string;
  planText: string;
  cashPerShare: number | null;
  status: DividendEventStatus;
  progress: string;
  reportDate: string | null;
  noticeDate: string | null;
  recordDate: string | null;
  exDividendDate: string | null;
  payDate: string | null;
  daysToExDividend: number | null;
  source: 'eastmoney';
}

export interface DividendListResult {
  symbol: string;
  kind: InstrumentKind;
  total: number;
  items: DividendEvent[];
}

export interface MarketNewsItem {
  title: string;
  summary: string | null;
  url: string | null;
  publishedAt: string | null;
  source: 'eastmoney-f10';
}

export interface MarketSearchHit {
  symbol: string;
  name: string;
  securityTypeName: string | null;
  kind: InstrumentKind | 'unknown';
  venue: InstrumentVenue;
  quoteCurrency: QuoteCurrency;
  source: MarketDataSource;
}

/** K 线周期，与看盘软件常用粒度对齐。 */
export type KLinePeriod = '1m' | '5m' | '15m' | '30m' | '60m' | '1d' | '1w' | '1M';

/** K 线复权方式。 */
export type KLineAdjust = 'none' | 'forward' | 'backward';

/** 单根 K 线，字段与 klinecharts 数据模型兼容。 */
export interface KLineBar {
  /** 历史当日换手率，百分数；缺失时不能进行筹码估算。 */
  turnoverRate?: number;
  /** 历史换手率补充来源。 */
  turnoverRateSource?: 'tonghuashun';
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  turnover: number;
  [key: string]: unknown;
}

/** K 线查询结果。 */
export interface KLineListResult {
  symbol: string;
  name: string;
  kind: InstrumentKind;
  period: KLinePeriod;
  adjust: KLineAdjust;
  bars: KLineBar[];
  /** 是否仍存在更早历史（可用于图表向左加载）。 */
  hasMoreHistory: boolean;
}

export interface IntradayPoint {
  timestamp: number;
  time: string;
  price: number;
  average: number | null;
  /** 单分钟成交量，单位为股 / 份。 */
  volume: number;
  amount: number | null;
}

export interface IntradayResult {
  symbol: string;
  name: string;
  date: string;
  prevClose: number | null;
  points: IntradayPoint[];
  availableDates: string[];
  source: 'eastmoney' | 'tencent' | 'tdx';
}
