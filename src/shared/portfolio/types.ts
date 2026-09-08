import type { FundProfileSummary } from '../market/fund-profile';
import type { InstrumentKind } from '../market/types';
import type { InstrumentVenue, QuoteCurrency } from '../market/venues';

export type PortfolioLedgerSide = 'buy' | 'sell' | 'dividend_reinvest';
export type PortfolioLedgerSource = 'manual' | 'csv' | 'plan' | 'sip' | 'ai_import';
export type DividendRecordStatus = 'estimated' | 'confirmed' | 'rejected';
export type DividendRecordSource = 'api' | 'manual';
export type DividendPayoutMode = 'cash' | 'reinvest';

export interface CreatePortfolioLedgerInput {
  strategyAllocations?: import('../trading-system/types').StrategyAllocationInput[];
  strategyVersionId?: string | null;
  accountId?: string;
  symbol: string;
  venue?: InstrumentVenue;
  kind?: InstrumentKind;
  side: PortfolioLedgerSide;
  quantity: number;
  price: number;
  fees?: number;
  tradeAt: string;
  planId?: string | null;
  note?: string;
  chartSnapshot?: string | null;
  source?: PortfolioLedgerSource;
  sipOccurrenceId?: string | null;
  /** 场外基金申购/定投扣款总额（含手续费），用于对齐蚂蚁持仓成本。 */
  cashOutflow?: number | null;
}

export interface UpdatePortfolioLedgerInput {
  strategyAllocations?: import('../trading-system/types').StrategyAllocationInput[];
  side?: PortfolioLedgerSide;
  quantity?: number;
  price?: number;
  fees?: number;
  tradeAt?: string;
  note?: string;
  chartSnapshot?: string | null;
}

export interface PortfolioPositionView {
  symbol: string;
  venue: InstrumentVenue;
  quoteCurrency: QuoteCurrency;
  name: string;
  kind: InstrumentKind;
  quantity: number;
  /** 不含费用的加权成交均价（对齐券商「成本价」展示）。 */
  avgPrice: number;
  /** 含买入费用的摊薄成本。 */
  avgCost: number;
  marketPrice: number | null;
  marketValue: number | null;
  /** 浮动盈亏 = 市值 − 净投入/成本 − 预估卖出费用（场内统一扣费）。 */
  unrealizedPnl: number | null;
  /** 参考收益率 = 浮动盈亏 / 净投入或总成本。 */
  unrealizedReturnPercent: number | null;
  /** 当日盈亏（持仓数量 × 当日涨跌额），无行情时为 null。 */
  dailyPnl: number | null;
  firstBuyAt: string | null;
  ytdDividendReceived: number;
  expectedDividend: number;
  dividendYieldTtm: number | null;
  /** 基金档案摘要（本地缓存，入库时拉取）。 */
  fundProfile?: FundProfileSummary | null;
}

export interface MilestoneDefinition {
  id: string;
  threshold: number;
  emoji: string;
  name: string;
  caption: string;
}

export interface MilestoneState extends MilestoneDefinition {
  lit: boolean;
  progress: number;
}

export interface PortfolioSummaryView {
  year: number;
  ytdReceived: number;
  expectedDividend: number;
  dailyAverage: number;
  totalMarketValue: number;
  totalCost: number;
  /** 浮动盈亏合计（已扣预估卖出费用）。 */
  unrealizedPnl: number;
  /** 组合当日盈亏合计。 */
  dailyPnl: number;
  milestones: MilestoneState[];
  litMilestoneCount: number;
  lastRefreshedAt: string | null;
}

export interface PortfolioDividendRecord {
  id: string;
  accountId: string;
  symbol: string;
  name: string;
  kind: InstrumentKind;
  exDividendDate: string;
  recordDate: string | null;
  payDate: string | null;
  cashPerShare: number;
  eligibleQuantity: number;
  cashAmount: number;
  status: DividendRecordStatus;
  source: DividendRecordSource;
  payoutMode: DividendPayoutMode;
  reinvestLedgerId: string | null;
  /** 红利再投资对应持仓流水份额；无流水时为 null。 */
  reinvestQuantity: number | null;
}

export interface DividendCalendarDay {
  date: string;
  items: Array<{
    accountId?: string;
    symbol: string;
    name: string;
    kind: InstrumentKind;
    cashAmount: number;
    status: 'confirmed' | 'expected' | 'projected';
  }>;
}

export interface PortfolioRefreshResult {
  synced: number;
  estimated: number;
}

export interface RealizedTradeView {
  id: string;
  accountId: string;
  symbol: string;
  name: string;
  kind: InstrumentKind;
  tradeAt: string;
  quantity: number;
  sellPrice: number;
  sellFees: number;
  proceeds: number;
  costBasis: number;
  realizedPnl: number;
  /** 同日先买后卖配对的做 T 收益；无配对时为 null。 */
  tTradingPnl: number | null;
  returnPercent: number | null;
  note: string;
  remainingQuantity: number;
}

export interface ClosedPositionSummary {
  accountId: string;
  symbol: string;
  name: string;
  kind: InstrumentKind;
  /** 含已确认分红的累计收益。 */
  totalRealizedPnl: number;
  dividendPnl: number;
  sellCount: number;
  totalQuantitySold: number;
  firstSellAt: string;
  lastSellAt: string;
}

export interface RealizedHistorySummary {
  /** 含已确认分红的累计收益。 */
  totalRealizedPnl: number;
  dividendPnl: number;
  tradeCount: number;
  winCount: number;
  lossCount: number;
}

export interface PortfolioRealizedHistoryView {
  trades: RealizedTradeView[];
  closedPositions: ClosedPositionSummary[];
  summary: RealizedHistorySummary;
}

export interface PnlCalendarDay {
  date: string;
  totalPnl: number;
  dividendPnl: number;
  positionPnl: number;
}

export interface PnlCalendarSummary {
  totalPnl: number;
  positiveDays: number;
  negativeDays: number;
  activeDays: number;
  dividendPnl: number;
}

export interface PnlCalendarMonthSummary {
  month: string;
  summary: PnlCalendarSummary;
}

export interface PnlCalendarSyncItem {
  symbol: string;
  name: string;
  synced: boolean;
  skipped: boolean;
  error?: string;
}

export interface PortfolioPnlCalendarSyncResult {
  items: PnlCalendarSyncItem[];
}

export interface PortfolioPnlCalendarView {
  month: string;
  days: PnlCalendarDay[];
  summary: PnlCalendarSummary;
  windowStart: string;
  windowEnd: string;
  missingBarSymbols: string[];
}

export interface PortfolioLedgerEntry {
  id: string;
  accountId: string;
  symbol: string;
  venue: InstrumentVenue;
  kind: InstrumentKind;
  side: PortfolioLedgerSide;
  quantity: number;
  price: number;
  fees: number;
  tradeAt: string;
  planId: string | null;
  note: string;
  chartSnapshot?: string | null;
  source: PortfolioLedgerSource;
  sipOccurrenceId: string | null;
  /** 场外申购/定投扣款总额；null 表示按净成本或就近整数档推断。 */
  cashOutflow: number | null;
  createdAt: string;
}
