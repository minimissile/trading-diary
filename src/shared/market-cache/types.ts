import type { StockBacktestInput, StockBacktestResult, StockCandidate, StockStrategyId, StrategySeries } from '../strategy/types';

export type CacheBoard = 'sh-main' | 'sz-main' | 'chinext';
export interface CacheInstrument {
  symbol: string;
  name: string;
  board: CacheBoard;
}
export interface CacheWindow {
  startDate: string;
  researchStart: string;
  endDate: string;
  warmupBars: 61;
}
export interface CacheIssue {
  symbol: string;
  name: string;
  reason: string;
}
export interface CacheJob {
  id: string;
  kind: 'sync' | 'scan' | 'backtest';
  status: 'running' | 'completed' | 'partial' | 'cancelled' | 'failed' | 'interrupted';
  phase: string;
  completed: number;
  total: number;
  failed: number;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}
export interface CacheScanInput {
  strategyId: StockStrategyId;
  topN: number;
}
export interface CacheScanReport {
  id: string;
  priceFilter?: 'gt2-lt20';
  createdAt: string;
  input: CacheScanInput;
  window: CacheWindow;
  universeCount: number;
  evaluatedCount: number;
  matchedCount: number;
  candidates: StockCandidate[];
  excludedCount: number;
  exclusions: CacheIssue[];
  warnings: string[];
}
export interface CacheBacktestInput extends StockBacktestInput {
  scanId: string;
}
export interface MarketCacheState {
  window: CacheWindow | null;
  instrumentCount: number;
  barCount: number;
  readyCount: number;
  failedCount: number;
  bytes: number;
  boards: Record<CacheBoard, number>;
  lastSyncAt: string | null;
  issues: CacheIssue[];
  job: CacheJob | null;
  lastScan: CacheScanReport | null;
  lastBacktest: StockBacktestResult | null;
}
export interface MarketCacheApi {
  getState: () => Promise<MarketCacheState>;
  sync: () => Promise<MarketCacheState>;
  scan: (input: CacheScanInput) => Promise<MarketCacheState>;
  backtest: (input: CacheBacktestInput) => Promise<MarketCacheState>;
  cancel: () => Promise<MarketCacheState>;
  clear: () => Promise<MarketCacheState>;
}
export interface CacheDataSource {
  getUniverse(signal: AbortSignal): Promise<CacheInstrument[]>;
  getSeries(
    symbol: string,
    endDate: string,
    signal: AbortSignal,
    startDate?: string,
    benchmark?: boolean,
  ): Promise<StrategySeries>;
}
