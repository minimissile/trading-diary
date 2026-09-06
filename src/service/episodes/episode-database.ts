import type { InstrumentVenue } from '../../shared/market/venues';
import { classifyExchangeCode } from '../market/eastmoney/symbols';
import { PortfolioDatabase } from '../portfolio/portfolio-database';
import { isAllAccountsId } from '../../shared/accounts/constants';
import { parseInstrumentInput } from '../../shared/market/instrument-id';
import { projectLedgerEpisodes } from './ledger-episodes';
import { TradingSystemDatabase } from '../trading-system/system-database';
import type { DatabaseSync } from 'node:sqlite';
import type { TradeDirection } from '../../shared/api.types';
import type {
  CreateExecutionInput,
  Execution,
  ExecutionSource,
  TradeEpisodeStatus,
  TradeEpisodeView,
} from '../../shared/episodes/types';
import { computeEpisodeMetrics } from './episode-calculator';

const PRICE_SCALE = 10_000;
const QUANTITY_SCALE = 10_000;
const MONEY_SCALE = 100;

function toScaledInteger(value: number, scale: number): number {
  if (!Number.isFinite(value)) throw new Error('数值必须是有限数字');
  return Math.round(value * scale);
}

function fromScaledInteger(value: number, scale: number): number {
  return value / scale;
}

interface EpisodeRow {
  venue: InstrumentVenue;
  id: string;
  account_id: string;
  symbol: string;
  direction: TradeDirection;
  plan_id: string | null;
  status: TradeEpisodeStatus;
  title: string;
  opened_at: string;
  closed_at: string | null;
  review_id: string | null;
  created_at: string;
  updated_at: string;
}

interface ExecutionRow {
  id: string;
  episode_id: string;
  account_id: string;
  symbol: string;
  side: 'buy' | 'sell';
  quantity_micros: number;
  price_micros: number;
  fees_cents: number;
  trade_at: string;
  note: string;
  idempotency_key: string | null;
  source: ExecutionSource;
  created_at: string;
}

export class EpisodeDatabase {
  constructor(private readonly db: DatabaseSync) {}

  resolveAccountId(accountId?: string): string {
    const row = accountId
      ? (this.db.prepare('SELECT id FROM portfolio_accounts WHERE id = ?').get(accountId) as { id: string } | undefined)
      : (this.db.prepare('SELECT id FROM portfolio_accounts WHERE is_default = 1 LIMIT 1').get() as { id: string } | undefined);
    if (!row) throw new Error('未找到可用交易账户，请先在账户管理中创建');
    return row.id;
  }

  listEpisodes(accountId?: string): TradeEpisodeView[] {
    const resolvedAccountId = accountId && !isAllAccountsId(accountId) ? this.resolveAccountId(accountId) : undefined;
    const rows = this.db.prepare(`SELECT * FROM trade_episodes WHERE id NOT IN
      (SELECT episode_id FROM ledger_episode_projection) ORDER BY updated_at DESC`).all() as unknown as EpisodeRow[];
    const legacy = rows.map((row) => ({ ...this.buildEpisodeView(row), origin: 'legacy' as const }));
    const projected = projectLedgerEpisodes(this.db, legacy);
    const linked = new Set((this.db.prepare('SELECT episode_id FROM ledger_episode_projection').all() as
      unknown as Array<{ episode_id: string }>).map((row) => row.episode_id));
    return [...projected, ...legacy.filter((episode) => !linked.has(episode.id))]
      .filter((episode) => !resolvedAccountId || episode.accountId === resolvedAccountId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getEpisode(id: string): TradeEpisodeView {
    const episode = this.listEpisodes().find((item) => item.id === id);
    if (!episode) throw new Error('交易回合不存在或流水已变化，请刷新');
    return episode;
  }

  /** 兼容旧入口和 CSV 导入，所有新成交只写持仓流水。 */
  addExecution(input: CreateExecutionInput): TradeEpisodeView {
    const portfolio = new PortfolioDatabase(this.db);
    const accountId = this.resolveAccountId(input.accountId);
    const account = this.db.prepare('SELECT account_kind FROM portfolio_accounts WHERE id = ?').get(accountId) as
      { account_kind: string };
    const kind = account.account_kind === 'fund' ? 'otc_fund' as const : undefined;
    const ref = parseInstrumentInput(input.symbol, { kind });
    return new TradingSystemDatabase(this.db).transaction(() => {
      const duplicate = this.db.prepare(`SELECT id FROM portfolio_ledger WHERE account_id=? AND symbol=? AND venue=?
        AND side=? AND ABS(quantity_micros)=? AND price_micros=? AND julianday(trade_at)=julianday(?) LIMIT 1`)
        .get(accountId, ref.symbol, ref.venue, input.side, toScaledInteger(input.quantity, QUANTITY_SCALE),
          toScaledInteger(input.price, PRICE_SCALE), input.tradeAt);
      if (duplicate) throw new Error('该成交已存在，请勿重复录入');
      const entry = portfolio.addLedgerEntry({ ...input, accountId, symbol: ref.symbol, venue: ref.venue,
        kind: kind ?? classifyExchangeCode(ref.symbol) });
      const episode = this.listEpisodes(accountId).find((item) => item.origin === 'ledger' &&
        item.executions.some((execution) => execution.id === entry.id));
      if (!episode) throw new Error('无法归入回合，请检查成交时间与历史买卖顺序');
      return episode;
    });
  }

  linkReview(episodeId: string, reviewId: string): void {
    this.getEpisode(episodeId);
    const now = new Date().toISOString();
    this.db.prepare('UPDATE trade_episodes SET review_id = ?, updated_at = ? WHERE id = ?').run(reviewId, now, episodeId);
  }

  listPendingReview(accountId?: string): TradeEpisodeView[] {
    return this.listEpisodes(accountId).filter((episode) => episode.status === 'closed' && episode.reviewId === null);
  }

  private listExecutions(episodeId: string): Execution[] {
    const rows = this.db
      .prepare('SELECT * FROM executions WHERE episode_id = ? ORDER BY trade_at ASC, created_at ASC')
      .all(episodeId) as unknown as ExecutionRow[];
    return rows.map((row) => this.mapExecution(row));
  }

  private buildEpisodeView(row: EpisodeRow): TradeEpisodeView {
    const executions = this.listExecutions(row.id);
    const metrics = computeEpisodeMetrics(
      row.direction,
      executions.map((execution) => ({
        side: execution.side,
        quantity: execution.quantity,
        price: execution.price,
        fees: execution.fees,
        tradeAt: execution.tradeAt,
      })),
    );

    return {
      id: row.id,
      venue: row.venue,
      accountId: row.account_id,
      symbol: row.symbol,
      direction: row.direction,
      planId: row.plan_id,
      status: row.review_id ? 'closed' : metrics.status,
      title: row.title,
      openedAt: row.opened_at,
      closedAt: row.closed_at,
      reviewId: row.review_id,
      netQuantity: metrics.netQuantity,
      avgEntryPrice: metrics.avgEntryPrice,
      avgExitPrice: metrics.avgExitPrice,
      closedQuantity: metrics.closedQuantity,
      totalFees: metrics.totalFees,
      realizedPnl: metrics.realizedPnl,
      executions,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapExecution(row: ExecutionRow): Execution {
    return {
      id: row.id,
      episodeId: row.episode_id,
      accountId: row.account_id,
      symbol: row.symbol,
      side: row.side,
      quantity: fromScaledInteger(row.quantity_micros, QUANTITY_SCALE),
      price: fromScaledInteger(row.price_micros, PRICE_SCALE),
      fees: fromScaledInteger(row.fees_cents, MONEY_SCALE),
      tradeAt: row.trade_at,
      note: row.note,
      source: row.source,
      createdAt: row.created_at,
    };
  }

}
