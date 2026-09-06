import type { SystemAutomationReport, SystemProgram } from './automation';
import type { PortfolioLedgerEntry } from '../portfolio/types';

export type TradingSystemStatus = 'draft' | 'active' | 'paused' | 'archived';
export const systemSectionLabels = {
  environment: '适用环境与禁入条件',
  entry: '入场规则',
  position: '仓位与风险管理',
  exit: '出场与止损规则',
  discipline: '执行纪律',
  notes: '逻辑、案例与补充笔记',
} as const;
export type SystemSection = keyof typeof systemSectionLabels;
export interface SystemDefinition {
  kind?: 'discretionary' | 'programmatic';
  program?: SystemProgram;
  sourceVersionId?: string;
  name: string;
  description: string;
  instruments: string[];
  timeframe: string;
  tags: string[];
  environment: string;
  entry: string;
  position: string;
  exit: string;
  discipline: string;
  notes: string;
  checklist: string[];
  referencedRules: Array<{ id: string; content: string }>;
  attachments: string[];
}
export interface TradingSystemVersion {
  id: string;
  systemId: string;
  number: number;
  definition: SystemDefinition;
  changeReason: string;
  createdAt: string;
}
export interface TradingSystem {
  id: string;
  status: TradingSystemStatus;
  currentVersionId: string;
  versions: TradingSystemVersion[];
  autoReviewEvery: number;
  autoReviewError: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface SystemSaveInput {
  id?: string;
  baseVersionId?: string;
  definition: SystemDefinition;
  changeReason: string;
  status?: TradingSystemStatus;
}
export interface StrategyCheck {
  rule: string;
  outcome: 'passed' | 'failed' | 'unknown';
}
export interface StrategyAllocationInput {
  versionId: string | null;
  quantity: number;
  rationale: string;
  exitReason: string;
  tags: string[];
  checks: StrategyCheck[];
}
export interface StrategyAllocation extends StrategyAllocationInput {
  tradeId: string;
  id: string;
}
/** Stable references to original facts; an execution linked to a ledger is counted once. */
export interface StrategyTrade extends PortfolioLedgerEntry {
  sequence?: number;
  sourceTable: 'ledger' | 'execution';
  originalId: string;
  episodeId: string | null;
  reviewId: string | null;
}
export interface StrategyFill extends StrategyAllocationInput {
  tradeId: string;
  price: number;
  realizedPnl: number;
  fees: number;
  tradeAt: string;
  side: PortfolioLedgerEntry['side'];
  note: string;
  chartSnapshot: string | null;
  reviewId: string | null;
  episodeId: string | null;
}
export interface StrategyRound {
  id: string;
  systemId: string | null;
  versionId: string | null;
  accountId: string;
  symbol: string;
  venue: string;
  kind: string;
  openedAt: string;
  closedAt: string | null;
  quantity: number;
  costBasis: number;
  realizedPnl: number;
  totalFees: number;
  fills: StrategyFill[];
}
export interface SystemStats {
  closedCount: number;
  openCount: number;
  winCount: number;
  lossCount: number;
  flatCount: number;
  winRate: number | null;
  realizedPnl: number;
  closedPnl: number;
  profitLossRatio: number | null;
  profitFactor: number | null;
  expectancy: number | null;
  averageHoldingDays: number | null;
  maxConsecutiveLosses: number;
  adherenceRate: number | null;
  checkedCount: number;
  unknownCheckCount: number;
  compliantPnl: number;
  deviatingPnl: number;
  commonViolations: Array<{ rule: string; count: number }>;
  curve: Array<{ date: string; pnl: number }>;
  maxRealizedDrawdown: number;
}
export interface SystemFilters {
  currency?: 'CNY' | 'HKD' | 'USD';
  kind?: string;
  accountId?: string;
  symbol?: string;
  versionId?: string;
  from?: string;
  to?: string;
}
export interface SystemEvaluation {
  dimensions: Array<{ name: string; score: number | null; evidence: string }>;
  summary: string;
  suggestions: Array<{
    title: string;
    problem: string;
    tradeIds: string[];
    field: SystemSection;
    replacement: string;
    validation: string;
  }>;
}
export interface SystemAiReport {
  id: string;
  systemId: string;
  versionId: string;
  createdAt: string;
  model: string;
  sampleCount: number;
  fingerprint: string;
  filters: SystemFilters;
  evaluation: SystemEvaluation;
  stale: boolean;
}
export interface SystemAudit {
  id: string;
  createdAt: string;
  action: string;
  detail: string;
}
export interface SystemSnapshot {
  systems: TradingSystem[];
  trades: StrategyTrade[];
  allocations: StrategyAllocation[];
  rounds: StrategyRound[];
  reports: SystemAiReport[];
  automationReports: SystemAutomationReport[];
  audit: SystemAudit[];
  issues: Array<{ tradeId: string; message: string }>;
  duplicates: Array<{ ledgerId: string; executionId: string; symbol: string; tradeAt: string }>;
}
export interface SystemDraftInput {
  instruction: string;
  definition?: SystemDefinition;
  field?: SystemSection;
}
export interface SystemAssignInput {
  items: Array<{ tradeId: string; allocations: StrategyAllocationInput[] }>;
  reason: string;
}
export interface SystemEvaluateInput {
  versionId: string;
  filters?: SystemFilters;
}
export interface SystemApi {
  analyzeAutomation: (input: { versionId: string }) => Promise<SystemAutomationReport>;
  snapshot: () => Promise<SystemSnapshot>;
  save: (input: SystemSaveInput) => Promise<TradingSystem>;
  configure: (input: { id: string; status?: TradingSystemStatus; autoReviewEvery?: number }) => Promise<TradingSystem>;
  assign: (input: SystemAssignInput) => Promise<void>;
  draft: (input: SystemDraftInput) => Promise<SystemDefinition>;
  evaluate: (input: SystemEvaluateInput) => Promise<SystemAiReport>;
  suggestAssignments: (input: {
    tradeIds: string[];
  }) => Promise<Array<{ tradeId: string; versionId: string | null; reason: string }>>;
  resolveDuplicate: (input: { ledgerId: string; executionId: string; sameTrade: boolean }) => Promise<void>;
}
export interface TradingSystemMethods {
  'tradingSystem.analyzeAutomation': { params: { versionId: string }; result: SystemAutomationReport };
  'tradingSystem.snapshot': { params: Record<string, never>; result: SystemSnapshot };
  'tradingSystem.save': { params: SystemSaveInput; result: TradingSystem };
  'tradingSystem.configure': { params: Parameters<SystemApi['configure']>[0]; result: TradingSystem };
  'tradingSystem.assign': { params: SystemAssignInput; result: void };
  'tradingSystem.draft': { params: SystemDraftInput; result: SystemDefinition };
  'tradingSystem.evaluate': { params: SystemEvaluateInput; result: SystemAiReport };
  'tradingSystem.suggestAssignments': {
    params: Parameters<SystemApi['suggestAssignments']>[0];
    result: Awaited<ReturnType<SystemApi['suggestAssignments']>>;
  };
  'tradingSystem.resolveDuplicate': { params: Parameters<SystemApi['resolveDuplicate']>[0]; result: void };
  'tradingSystem.autoReview': { params: Record<string, never>; result: void };
}
