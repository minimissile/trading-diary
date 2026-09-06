import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Execution, TradeEpisodeView } from '../../shared/episodes/types';
import type { InstrumentVenue } from '../../shared/market/venues';
import { resolveOtcBuyCashOutflow } from '../portfolio/otc-fund-cash-outflow';
import type { InstrumentKind } from '../../shared/market/types';
import { computeEpisodeMetrics } from './episode-calculator';
import { TradingSystemDatabase } from '../trading-system/system-database';

interface LedgerRow {
  id: string;
  account_id: string;
  symbol: string;
  venue: InstrumentVenue;
  kind: InstrumentKind;
  cash_outflow_cents: number | null;
  side: 'buy' | 'sell' | 'dividend_reinvest';
  quantity_micros: number;
  price_micros: number;
  fees_cents: number;
  trade_at: string;
  plan_id: string | null;
  note: string;
  source: Execution['source'];
  created_at: string;
}
interface ProjectionRow {
  episode_id: string;
  anchor_id: string | null;
  fingerprint: string;
}

function signature(executions: Execution[]): string {
  return JSON.stringify(
    executions.map((e) => [
      e.side,
      Math.round(e.quantity * 10000),
      Math.round(e.price * 10000),
      Math.round(e.fees * 100),
      Date.parse(e.tradeAt),
    ]),
  );
}

/** 流水是成交事实；这里只持久化回合身份与复盘关联，不复制成交或更改持仓。 */
export function projectLedgerEpisodes(db: DatabaseSync, legacy: TradeEpisodeView[]): TradeEpisodeView[] {
  const rows = db
    .prepare(
      `SELECT id, account_id, symbol, venue, kind, cash_outflow_cents, side, quantity_micros,
    price_micros, fees_cents, trade_at, plan_id, note, source, created_at
    FROM portfolio_ledger ORDER BY julianday(trade_at), created_at, rowid`,
    )
    .all() as unknown as LedgerRow[];
  const groups: LedgerRow[][] = [];
  const active = new Map<string, { rows: LedgerRow[]; quantity: number }>();
  for (const row of rows) {
    const key = `${row.account_id}|${row.venue}|${row.symbol}`;
    let group = active.get(key);
    if (!group) {
      // 不用一笔无对应买入的历史卖出虚构完整回合。
      if (row.side === 'sell') continue;
      group = { rows: [], quantity: 0 };
      active.set(key, group);
      groups.push(group.rows);
    }
    group.rows.push(row);
    group.quantity += (row.side === 'sell' ? -1 : 1) * Math.abs(row.quantity_micros);
    if (group.quantity <= 0) active.delete(key);
  }
  const previous = db.prepare('SELECT * FROM ledger_episode_projection').all() as unknown as ProjectionRow[];
  const members = new Map(
    (db.prepare('SELECT ledger_id, episode_id FROM ledger_episode_members').all() as unknown as
      Array<{ ledger_id: string; episode_id: string }>).map((row) => [row.ledger_id, row.episode_id]),
  );
  const byAnchor = new Map(previous.map((row) => [row.anchor_id, row]));
  const claimed = new Set(previous.map((row) => row.episode_id));
  const rejected = new Set(
    (
      db.prepare('SELECT ledger_id, execution_id FROM strategy_trade_links WHERE same_trade = 0').all() as unknown as Array<{
        ledger_id: string;
        execution_id: string;
      }>
    ).map((row) => `${row.ledger_id}|${row.execution_id}`),
  );
  const legacyByFact = new Map<string, TradeEpisodeView[]>();
  const factKey = (account: string, symbol: string, venue: string | undefined, executions: Execution[]) =>
    `${account}|${symbol}|${venue}|${signature(executions)}`;
  for (const old of legacy) {
    const key = factKey(old.accountId, old.symbol, old.venue, old.executions);
    legacyByFact.set(key, [...(legacyByFact.get(key) ?? []), old]);
  }
  const candidates = groups.map((group) => {
    const executions: Execution[] = group.map((row) => ({
      id: row.id,
      episodeId: '',
      accountId: row.account_id,
      symbol: row.symbol,
      side: row.side === 'sell' ? 'sell' : 'buy',
      quantity: Math.abs(row.quantity_micros) / 10000,
      price: row.price_micros / 10000,
      fees: row.fees_cents / 100,
      tradeAt: row.trade_at,
      note: row.note,
      source: row.source,
      createdAt: row.created_at,
      cashOutflow:
        row.side === 'buy'
          ? resolveOtcBuyCashOutflow({
              kind: row.kind,
              side: row.side,
              quantity: Math.abs(row.quantity_micros) / 10000,
              price: row.price_micros / 10000,
              fees: row.fees_cents / 100,
              cashOutflow: row.cash_outflow_cents === null ? null : row.cash_outflow_cents / 100,
            })
          : undefined,
    }));
    const first = group[0]!;
    const matches = (legacyByFact.get(factKey(first.account_id, first.symbol, first.venue, executions)) ?? []).filter(
      (old) =>
        old.direction === 'long' &&
        !old.executions.some((execution, index) => rejected.has(`${group[index]!.id}|${execution.id}`)),
    );
    return { group, executions, matches };
  });
  const matchCounts = new Map<string, number>();
  for (const { matches } of candidates) for (const old of matches) matchCounts.set(old.id, (matchCounts.get(old.id) ?? 0) + 1);
  return new TradingSystemDatabase(db).transaction(() => {
    const projected: TradeEpisodeView[] = candidates.map(({ group, executions, matches }) => {
      const first = group[0]!;
      const oldState = byAnchor.get(first.id);
      // 只接续一对一完整匹配的旧回合。场内/场外同代码或重复历史有歧义时保留原记录。
      const match =
        matches.length === 1 && matchCounts.get(matches[0]!.id) === 1 && !claimed.has(matches[0]!.id) ? matches[0] : undefined;
      const id = oldState?.episode_id ?? match?.id ?? `ledger:${first.id}`;
      claimed.add(id);
      for (const execution of executions) execution.episodeId = id;
      const metrics = computeEpisodeMetrics('long', executions);
      const fingerprint = createHash('sha256')
        .update(
          JSON.stringify(
            group.map((row) => [
              row.id,
              row.side,
              row.quantity_micros,
              row.price_micros,
              row.fees_cents,
              row.trade_at,
              row.plan_id,
              row.cash_outflow_cents,
            ]),
          ),
        )
        .digest('hex');
      const stored = db.prepare('SELECT review_id, updated_at FROM trade_episodes WHERE id = ?').get(id) as
        { review_id: string | null; updated_at: string } | undefined;
      const changed = oldState && oldState.fingerprint !== fingerprint;
      const reviewId = changed ? null : (stored?.review_id ?? null);
      const now = new Date().toISOString();
      const updatedAt = !changed && stored ? stored.updated_at : now;
      const planId = group.find((row) => row.plan_id)?.plan_id ?? null;
      const plan = planId
        ? (db.prepare('SELECT name FROM trading_plans WHERE id = ?').get(planId) as { name: string } | undefined)
        : undefined;
      const title = plan?.name ?? `${first.symbol} · ${first.venue} 交易回合`;
      const closedAt = metrics.status === 'closed' ? group[group.length - 1]!.trade_at : null;
      if (!oldState || changed) {
        db.prepare(
          `INSERT INTO trade_episodes (id, account_id, symbol, direction, plan_id, status, title,
        opened_at, closed_at, review_id, created_at, updated_at, venue) VALUES (?, ?, ?, 'long', ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET plan_id=excluded.plan_id, status=excluded.status, title=excluded.title,
        opened_at=excluded.opened_at, closed_at=excluded.closed_at, review_id=excluded.review_id, updated_at=excluded.updated_at`,
        ).run(
          id,
          first.account_id,
          first.symbol,
          planId,
          metrics.status,
          title,
          first.trade_at,
          closedAt,
          reviewId,
          first.created_at,
          updatedAt,
          first.venue,
        );
        db.prepare(
          `INSERT INTO ledger_episode_projection VALUES (?, ?, ?)
        ON CONFLICT(episode_id) DO UPDATE SET anchor_id=excluded.anchor_id, fingerprint=excluded.fingerprint`,
        ).run(id, first.id, fingerprint);
      }
      // 补建关联表后恢复成员关系，不把结构修复当成交易变更而清除复盘关联。
      if (!oldState || changed || group.some((row) => members.get(row.id) !== id)) {
        db.prepare('DELETE FROM ledger_episode_members WHERE episode_id = ?').run(id);
        for (const row of group)
          db.prepare(
            `INSERT INTO ledger_episode_members VALUES (?, ?)
        ON CONFLICT(ledger_id) DO UPDATE SET episode_id=excluded.episode_id`,
          ).run(row.id, id);
      }
      return {
        id,
        accountId: first.account_id,
        symbol: first.symbol,
        venue: first.venue,
        origin: 'ledger' as const,
        direction: 'long' as const,
        planId,
        title,
        openedAt: first.trade_at,
        closedAt,
        reviewId,
        ...metrics,
        executions,
        createdAt: first.created_at,
        updatedAt,
      };
    });
    const currentIds = new Set(projected.map((episode) => episode.id));
    for (const old of previous) {
      if (!currentIds.has(old.episode_id))
        db.prepare('DELETE FROM ledger_episode_members WHERE episode_id = ?').run(old.episode_id);
    }
    return projected;
  });
}
