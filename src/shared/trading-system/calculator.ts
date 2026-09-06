import type {
  StrategyAllocation,
  StrategyAllocationInput,
  StrategyRound,
  StrategyTrade,
  SystemFilters,
  SystemStats,
  TradingSystem,
} from './types';

const MICRO = 1_000_000;
const units = (n: number): number => Math.round(n * MICRO);
const money = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
export const emptyAllocation = (quantity: number, versionId: string | null = null): StrategyAllocationInput => ({
  quantity,
  versionId,
  rationale: '',
  exitReason: '',
  tags: [],
  checks: [],
});

/** Fees are split in integer cents. The last part absorbs rounding, preserving the original fee. */
export function splitFees(fees: number, quantities: number[]): number[] {
  const total = quantities.reduce((a, b) => a + units(b), 0);
  let remaining = Math.round(fees * 100);
  return quantities.map((quantity, i) => {
    const cents = i === quantities.length - 1 ? remaining : Math.round((Math.round(fees * 100) * units(quantity)) / total);
    const assigned = Math.min(remaining, cents);
    remaining -= assigned;
    return assigned / 100;
  });
}

export function buildStrategyRounds(
  trades: StrategyTrade[],
  allocations: StrategyAllocation[],
  systems: TradingSystem[],
): {
  rounds: StrategyRound[];
  issues: Array<{ tradeId: string; message: string }>;
} {
  const versionSystems = new Map(systems.flatMap((s) => s.versions.map((v) => [v.id, s.id] as const)));
  const assignments = new Map<string, StrategyAllocationInput[]>();
  for (const a of allocations) assignments.set(a.tradeId, [...(assignments.get(a.tradeId) ?? []), a]);
  const open = new Map<string, StrategyRound>();
  const rounds: StrategyRound[] = [];
  const issues: Array<{ tradeId: string; message: string }> = [];
  const sorted = [...trades].sort(
    (a, b) =>
      Date.parse(a.tradeAt) - Date.parse(b.tradeAt) ||
      a.createdAt.localeCompare(b.createdAt) ||
      (a.sourceTable === b.sourceTable
        ? (a.sequence ?? 0) - (b.sequence ?? 0)
        : Number(a.side === 'sell') - Number(b.side === 'sell')),
  );
  for (const trade of sorted) {
    const assigned = assignments.get(trade.id) ?? [];
    const remaining = units(trade.quantity) - assigned.reduce((n, a) => n + units(a.quantity), 0);
    if (remaining < 0) {
      issues.push({ tradeId: trade.id, message: '策略分配数量超过成交数量，请重新分配' });
      continue;
    }
    const parts = [...assigned, ...(remaining > 0 ? [emptyAllocation(remaining / MICRO)] : [])];
    const fees = splitFees(
      trade.fees,
      parts.map((p) => p.quantity),
    );
    const amounts = splitFees(
      trade.side === 'sell' ? trade.quantity * trade.price : (trade.cashOutflow ?? trade.quantity * trade.price + trade.fees),
      parts.map((p) => p.quantity),
    );
    for (const [index, part] of parts.entries()) {
      const key = JSON.stringify([trade.accountId, trade.venue, trade.symbol, part.versionId]);
      let round = open.get(key);
      if (trade.side === 'sell' && (!round || units(part.quantity) > units(round.quantity))) {
        issues.push({
          tradeId: trade.id,
          message: part.versionId
            ? '该策略版本在成交时点的持仓不足，请关联对应买入或调整卖出分配'
            : '未关联策略的买入数量不足，请补录或关联对应买入',
        });
        continue;
      }
      if (!round) {
        round = {
          id: `${trade.id}:${part.versionId ?? 'none'}`,
          systemId: part.versionId ? (versionSystems.get(part.versionId) ?? null) : null,
          versionId: part.versionId,
          accountId: trade.accountId,
          symbol: trade.symbol,
          venue: trade.venue,
          kind: trade.kind,
          openedAt: trade.tradeAt,
          closedAt: null,
          quantity: 0,
          costBasis: 0,
          realizedPnl: 0,
          totalFees: 0,
          fills: [],
        };
        rounds.push(round);
        open.set(key, round);
      }
      const fee = fees[index] ?? 0;
      let fillPnl = 0;
      if (trade.side === 'sell') {
        const cost =
          units(part.quantity) === units(round.quantity)
            ? round.costBasis
            : money((round.costBasis * part.quantity) / round.quantity);
        fillPnl = money((amounts[index] ?? 0) - fee - cost);
        round.realizedPnl = money(round.realizedPnl + fillPnl);
        round.costBasis = money(round.costBasis - cost);
        round.quantity = (units(round.quantity) - units(part.quantity)) / MICRO;
        if (round.quantity === 0) {
          round.closedAt = trade.tradeAt;
          open.delete(key);
        }
      } else {
        round.quantity = (units(round.quantity) + units(part.quantity)) / MICRO;
        const cashCost = amounts[index] ?? 0;
        round.costBasis = money(round.costBasis + cashCost);
      }
      round.totalFees = money(round.totalFees + fee);
      round.fills.push({
        ...part,
        tradeId: trade.id,
        price: trade.price,
        realizedPnl: fillPnl,
        fees: fee,
        tradeAt: trade.tradeAt,
        side: trade.side,
        note: trade.note,
        chartSnapshot: trade.chartSnapshot ?? null,
        reviewId: trade.reviewId,
        episodeId: trade.episodeId,
      });
    }
  }
  return { rounds, issues };
}

export function filterStrategyRounds(rounds: StrategyRound[], filters: SystemFilters = {}): StrategyRound[] {
  return rounds.filter(
    (r) =>
      (!filters.currency || currencyForVenue(r.venue) === filters.currency) &&
      (!filters.kind || r.kind === filters.kind) &&
      (!filters.accountId || filters.accountId === 'all' || r.accountId === filters.accountId) &&
      (!filters.symbol || r.symbol.toLowerCase().includes(filters.symbol.toLowerCase())) &&
      (!filters.versionId || r.versionId === filters.versionId) &&
      (!r.closedAt ||
        ((!filters.from || localDay(r.closedAt) >= filters.from) && (!filters.to || localDay(r.closedAt) <= filters.to))),
  );
}
export const currencyForVenue = (venue: string): 'CNY' | 'HKD' | 'USD' =>
  venue === 'HK' ? 'HKD' : venue === 'US' ? 'USD' : 'CNY';
export const localDay = (at: string): string => new Date(at).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });

export function summarizeStrategy(rounds: StrategyRound[], filters: SystemFilters = {}): SystemStats {
  const selected = filterStrategyRounds(rounds, filters);
  const closed = selected.filter((r) => r.closedAt).sort((a, b) => a.closedAt!.localeCompare(b.closedAt!));
  const wins = closed.filter((r) => r.realizedPnl > 0),
    losses = closed.filter((r) => r.realizedPnl < 0);
  const profit = wins.reduce((n, r) => n + r.realizedPnl, 0),
    loss = -losses.reduce((n, r) => n + r.realizedPnl, 0);
  let streak = 0,
    maxStreak = 0,
    cumulative = 0,
    peak = 0,
    drawdown = 0;
  const curve = closed.map((r) => {
    cumulative = money(cumulative + r.realizedPnl);
    peak = Math.max(peak, cumulative);
    drawdown = Math.max(drawdown, peak - cumulative);
    streak = r.realizedPnl < 0 ? streak + 1 : 0;
    maxStreak = Math.max(maxStreak, streak);
    return { date: r.closedAt!, pnl: cumulative };
  });
  const fills = selected
    .flatMap((r) => r.fills)
    .filter((f) => (!filters.from || localDay(f.tradeAt) >= filters.from) && (!filters.to || localDay(f.tradeAt) <= filters.to));
  const checks = fills.flatMap((f) => f.checks),
    known = checks.filter((c) => c.outcome !== 'unknown');
  const violations = new Map<string, number>();
  for (const c of checks) if (c.outcome === 'failed') violations.set(c.rule, (violations.get(c.rule) ?? 0) + 1);
  // Cash P/L in the selected period uses all rounds, including those closed after the window.
  let realizedPnl = 0;
  for (const r of filterStrategyRounds(rounds, { ...filters, from: undefined, to: undefined })) {
    for (const f of r.fills)
      if (
        f.side === 'sell' &&
        (!filters.from || localDay(f.tradeAt) >= filters.from) &&
        (!filters.to || localDay(f.tradeAt) <= filters.to)
      )
        realizedPnl += f.realizedPnl;
  }
  const compliant = closed.filter((r) => {
    const c = r.fills.flatMap((f) => f.checks);
    return c.length > 0 && c.every((x) => x.outcome === 'passed');
  });
  const deviating = closed.filter((r) => r.fills.some((f) => f.checks.some((c) => c.outcome === 'failed')));
  return {
    closedCount: closed.length,
    openCount: selected.filter((r) => !r.closedAt).length,
    winCount: wins.length,
    lossCount: losses.length,
    flatCount: closed.length - wins.length - losses.length,
    winRate: closed.length ? (wins.length / closed.length) * 100 : null,
    realizedPnl: money(realizedPnl),
    closedPnl: money(profit - loss),
    profitLossRatio: wins.length && losses.length ? profit / wins.length / (loss / losses.length) : null,
    profitFactor: loss ? profit / loss : null,
    expectancy: closed.length ? money((profit - loss) / closed.length) : null,
    averageHoldingDays: closed.length
      ? closed.reduce((n, r) => n + (Date.parse(r.closedAt!) - Date.parse(r.openedAt)) / 86400000, 0) / closed.length
      : null,
    maxConsecutiveLosses: maxStreak,
    adherenceRate: known.length ? (known.filter((c) => c.outcome === 'passed').length / known.length) * 100 : null,
    checkedCount: known.length,
    unknownCheckCount: checks.length - known.length,
    compliantPnl: money(compliant.reduce((n, r) => n + r.realizedPnl, 0)),
    deviatingPnl: money(deviating.reduce((n, r) => n + r.realizedPnl, 0)),
    commonViolations: [...violations].map(([rule, count]) => ({ rule, count })).sort((a, b) => b.count - a.count),
    curve,
    maxRealizedDrawdown: money(drawdown),
  };
}
