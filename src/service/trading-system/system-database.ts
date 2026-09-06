import type { SystemAutomationReport } from '../../shared/trading-system/automation';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { parseInstrumentInput } from '../../shared/market/instrument-id';
import { buildStrategyRounds, emptyAllocation, filterStrategyRounds } from '../../shared/trading-system/calculator';
import { strategyAllocationsSchema, systemSaveSchema } from '../../shared/trading-system/schemas';
import type {
  StrategyAllocation,
  StrategyAllocationInput,
  StrategyTrade,
  SystemAiReport,
  SystemAssignInput,
  SystemAudit,
  SystemFilters,
  SystemSaveInput,
  SystemSnapshot,
  TradingSystem,
  TradingSystemStatus,
  TradingSystemVersion,
} from '../../shared/trading-system/types';

interface SystemRow {
  id: string;
  status: TradingSystemStatus;
  current_version_id: string;
  auto_review_every: number;
  auto_review_error: string | null;
  created_at: string;
  updated_at: string;
}
interface VersionRow {
  id: string;
  system_id: string;
  number: number;
  definition_json: string;
  change_reason: string;
  created_at: string;
}
interface TradeRow {
  sequence: number;
  id: string;
  account_id: string;
  symbol: string;
  venue?: StrategyTrade['venue'];
  kind?: StrategyTrade['kind'];
  side: StrategyTrade['side'];
  quantity_micros: number;
  price_micros: number;
  fees_cents: number;
  trade_at: string;
  note: string;
  source: StrategyTrade['source'];
  created_at: string;
  plan_id: string | null;
  chart_snapshot?: string | null;
  cash_outflow_cents?: number | null;
  episode_id?: string;
  review_id?: string | null;
}
interface LinkRow {
  ledger_id: string;
  execution_id: string;
  same_trade: number;
}
const issueKey = (issue: { tradeId: string; message: string }): string => `${issue.tradeId}:${issue.message}`;

export class TradingSystemDatabase {
  constructor(private readonly db: DatabaseSync) {}

  transaction<T>(work: () => T): T {
    const name = `strategy_${randomUUID().replaceAll('-', '')}`;
    this.db.exec(`SAVEPOINT ${name}`);
    try {
      const result = work();
      this.db.exec(`RELEASE ${name}`);
      return result;
    } catch (error) {
      this.db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
      throw error;
    }
  }

  list(): TradingSystem[] {
    const versions = (
      this.db.prepare('SELECT * FROM trading_system_versions ORDER BY number DESC').all() as unknown as VersionRow[]
    ).map((row) => ({
      id: row.id,
      systemId: row.system_id,
      number: row.number,
      definition: { kind: 'discretionary' as const, ...JSON.parse(row.definition_json) } as TradingSystemVersion['definition'],
      changeReason: row.change_reason,
      createdAt: row.created_at,
    }));
    return (this.db.prepare('SELECT * FROM trading_systems ORDER BY updated_at DESC, id').all() as unknown as SystemRow[]).map(
      (row) => ({
        id: row.id,
        status: row.status,
        currentVersionId: row.current_version_id,
        autoReviewEvery: row.auto_review_every,
        autoReviewError: row.auto_review_error,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        versions: versions.filter((v) => v.systemId === row.id),
      }),
    );
  }
  get(id: string): TradingSystem {
    const item = this.list().find((s) => s.id === id);
    if (!item) throw new Error('交易策略不存在');
    return item;
  }
  version(id: string): TradingSystemVersion {
    const v = this.list()
      .flatMap((s) => s.versions)
      .find((v) => v.id === id);
    if (!v) throw new Error('策略版本不存在');
    return v;
  }

  save(raw: SystemSaveInput): TradingSystem {
    const input = systemSaveSchema.parse(raw);
    return this.transaction(() => {
      const old = input.id ? this.get(input.id) : null;
      if (input.definition.sourceVersionId) {
        const source = this.version(input.definition.sourceVersionId);
        if (!old && this.get(source.systemId).currentVersionId !== source.id)
          throw new Error('来源策略已更新，请重新分析当前版本');
        if (source.definition.kind === 'programmatic' || source.systemId === old?.id)
          throw new Error('升级来源必须是另一套经验策略的版本');
      }
      if (old) {
        const previous = this.version(old.currentVersionId).definition;
        if ((previous.kind ?? 'discretionary') !== input.definition.kind)
          throw new Error('请创建独立策略进行类型转换，以保留历史统计口径');
        if (previous.sourceVersionId !== input.definition.sourceVersionId) throw new Error('升级来源不能修改');
      }
      if (old && input.baseVersionId !== old.currentVersionId) throw new Error('策略已更新，请重新打开编辑器后保存');
      const id = old?.id ?? randomUUID(),
        versionId = randomUUID(),
        now = new Date().toISOString();
      const number = old ? Math.max(...old.versions.map((v) => v.number)) + 1 : 1;
      if (!old)
        this.db
          .prepare('INSERT INTO trading_systems(id,status,current_version_id,created_at,updated_at) VALUES(?,?,?,?,?)')
          .run(id, input.status ?? 'draft', versionId, now, now);
      this.db
        .prepare('INSERT INTO trading_system_versions VALUES(?,?,?,?,?,?)')
        .run(versionId, id, number, JSON.stringify(input.definition), input.changeReason, now);
      this.db
        .prepare('UPDATE trading_systems SET current_version_id=?, status=?, updated_at=?, auto_review_error=NULL WHERE id=?')
        .run(versionId, input.status ?? old?.status ?? 'draft', now, id);
      this.audit(
        '策略版本',
        JSON.stringify({ systemId: id, from: old?.currentVersionId ?? null, to: versionId, reason: input.changeReason }),
      );
      return this.get(id);
    });
  }
  configure(input: { id: string; status?: TradingSystemStatus; autoReviewEvery?: number }): TradingSystem {
    const old = this.get(input.id);
    this.db
      .prepare('UPDATE trading_systems SET status=?,auto_review_every=?,auto_review_error=NULL,updated_at=? WHERE id=?')
      .run(input.status ?? old.status, input.autoReviewEvery ?? old.autoReviewEvery, new Date().toISOString(), input.id);
    this.audit(
      '策略设置',
      JSON.stringify({ before: { status: old.status, autoReviewEvery: old.autoReviewEvery }, after: input }),
    );
    return this.get(input.id);
  }

  private readTrades(): { trades: StrategyTrade[]; duplicates: SystemSnapshot['duplicates'] } {
    const links = this.db.prepare('SELECT * FROM strategy_trade_links').all() as unknown as LinkRow[];
    const merged = new Map(links.filter((l) => l.same_trade).map((l) => [l.execution_id, l.ledger_id]));
    const executions = this.db
      .prepare(
        `SELECT e.rowid AS sequence, e.*, t.plan_id, t.review_id FROM executions e JOIN trade_episodes t ON t.id=e.episode_id`,
      )
      .all() as unknown as TradeRow[];
    const ledger = this.db
      .prepare(
        `SELECT l.rowid AS sequence, l.*, m.episode_id, t.review_id
        FROM portfolio_ledger l LEFT JOIN ledger_episode_members m ON m.ledger_id = l.id
        LEFT JOIN trade_episodes t ON t.id = m.episode_id`,
      )
      .all() as unknown as TradeRow[];
    const map = (row: TradeRow, sourceTable: 'ledger' | 'execution'): StrategyTrade => {
      const venue = row.venue ?? parseInstrumentInput(row.symbol, { kind: row.kind ?? 'stock' }).venue;
      return {
        id: `${sourceTable}:${row.id}`,
        sequence: row.sequence,
        originalId: row.id,
        sourceTable,
        accountId: row.account_id,
        symbol: row.symbol,
        venue,
        kind: row.kind ?? 'stock',
        side: row.side,
        quantity: Math.abs(row.quantity_micros) / 10000,
        price: row.price_micros / 10000,
        fees: row.fees_cents / 100,
        tradeAt: row.trade_at,
        planId: row.plan_id,
        note: row.note,
        source: row.source,
        createdAt: row.created_at,
        chartSnapshot: row.chart_snapshot ?? null,
        cashOutflow: row.cash_outflow_cents == null ? null : row.cash_outflow_cents / 100,
        sipOccurrenceId: null,
        episodeId: row.episode_id ?? null,
        reviewId: row.review_id ?? null,
      };
    };
    const ledgerTrades = ledger.map((row) => {
      const linked = executions.find((e) => merged.get(e.id) === row.id);
      return map({ ...row, episode_id: row.episode_id ?? linked?.episode_id, review_id: row.review_id ?? linked?.review_id }, 'ledger');
    });
    const independent = executions.filter((e) => !merged.has(e.id)).map((e) => map(e, 'execution'));
    const duplicates: SystemSnapshot['duplicates'] = [];
    const byFact = new Map<string, StrategyTrade[]>();
    const key = (t: StrategyTrade): string =>
      JSON.stringify([t.accountId, t.venue, t.symbol, t.side, Date.parse(t.tradeAt), t.quantity, t.price, t.fees]);
    for (const t of ledgerTrades) byFact.set(key(t), [...(byFact.get(key(t)) ?? []), t]);
    for (const e of independent)
      for (const l of byFact.get(key(e)) ?? []) {
        if (!links.some((link) => link.ledger_id === l.originalId && link.execution_id === e.originalId))
          duplicates.push({ ledgerId: l.originalId, executionId: e.originalId, symbol: e.symbol, tradeAt: e.tradeAt });
      }
    return { trades: [...ledgerTrades, ...independent].sort((a, b) => b.tradeAt.localeCompare(a.tradeAt)), duplicates };
  }
  allocations(): StrategyAllocation[] {
    const rows = this.db.prepare('SELECT * FROM strategy_allocations ORDER BY rowid').all() as unknown as Array<{
      id: string;
      ledger_id: string | null;
      execution_id: string | null;
      version_id: string | null;
      quantity_micros: number;
      payload_json: string;
    }>;
    return rows.map((row) => ({
      ...(JSON.parse(row.payload_json) as StrategyAllocationInput),
      id: row.id,
      tradeId: row.ledger_id ? `ledger:${row.ledger_id}` : `execution:${row.execution_id}`,
      versionId: row.version_id,
      quantity: row.quantity_micros / 10000,
    }));
  }
  snapshot(includeReports = true): SystemSnapshot {
    const systems = this.list(),
      allocations = this.allocations(),
      { trades, duplicates } = this.readTrades();
    const blocked = new Set(duplicates.flatMap((d) => [`ledger:${d.ledgerId}`, `execution:${d.executionId}`]));
    const calculated = buildStrategyRounds(
      trades.filter((t) => !blocked.has(t.id)),
      allocations,
      systems,
    );
    const reports = includeReports
      ? (
          this.db
            .prepare('SELECT payload_json FROM strategy_ai_reports ORDER BY created_at DESC LIMIT 300')
            .all() as unknown as Array<{ payload_json: string }>
        ).map((r) => JSON.parse(r.payload_json) as SystemAiReport)
      : [];
    const snapshot: SystemSnapshot = {
      systems,
      trades,
      allocations,
      ...calculated,
      duplicates,
      reports: [],
      automationReports: includeReports ? this.automationReports() : [],
      audit: this.db
        .prepare('SELECT id,created_at AS createdAt,action,detail FROM strategy_audit ORDER BY rowid DESC LIMIT 100')
        .all() as unknown as SystemAudit[],
    };
    snapshot.reports = reports.map((r) => ({
      ...r,
      stale: r.fingerprint !== this.fingerprint(snapshot, r.versionId, r.filters),
    }));
    return snapshot;
  }
  fingerprint(
    snapshot: Pick<SystemSnapshot, 'rounds' | 'systems' | 'trades' | 'allocations' | 'duplicates'>,
    versionId: string,
    filters: SystemFilters = {},
  ): string {
    const rounds = filterStrategyRounds(
      snapshot.rounds.filter((r) => r.versionId === versionId),
      { ...filters, from: undefined, to: undefined },
    );
    const tradeIds = new Set(rounds.flatMap((r) => r.fills.map((f) => f.tradeId)));
    for (const a of snapshot.allocations) if (a.versionId === versionId) tradeIds.add(a.tradeId);
    return createHash('sha256')
      .update(
        JSON.stringify({
          version: snapshot.systems.flatMap((s) => s.versions).find((v) => v.id === versionId),
          filters,
          trades: snapshot.trades.filter((t) => tradeIds.has(t.id)),
          allocations: snapshot.allocations.filter((a) => tradeIds.has(a.tradeId)),
          duplicates: snapshot.duplicates,
        }),
      )
      .digest('hex');
  }

  assign(input: SystemAssignInput): void {
    this.transaction(() => {
      const before = this.snapshot(false);
      if (new Set(input.items.map((i) => i.tradeId)).size !== input.items.length) throw new Error('同一成交不能重复分配');
      for (const item of input.items) this.writeAllocation(item.tradeId, item.allocations);
      this.assertNoNewIssues(before);
      this.audit(
        '成交策略归属',
        JSON.stringify({
          reason: input.reason,
          before: before.allocations.filter((a) => input.items.some((i) => i.tradeId === a.tradeId)),
          after: input.items,
        }),
      );
    });
  }
  private writeAllocation(tradeId: string, raw: StrategyAllocationInput[]): void {
    const parts = strategyAllocationsSchema.parse(raw),
      trade = this.readTrades().trades.find((t) => t.id === tradeId);
    if (!trade) throw new Error('成交不存在或已合并，请刷新');
    const quantity = Math.round(trade.quantity * 10000);
    if (
      parts.some(
        (p) => Math.round(p.quantity * 10000) <= 0 || Math.abs(p.quantity * 10000 - Math.round(p.quantity * 10000)) > 1e-6,
      )
    )
      throw new Error('策略分配数量最多支持四位小数');
    if (parts.reduce((n, p) => n + Math.round(p.quantity * 10000), 0) > quantity) throw new Error('分配数量不能超过成交数量');
    if (new Set(parts.map((p) => p.versionId)).size !== parts.length) throw new Error('同一成交的策略版本不能重复，请合并数量');
    for (const p of parts) if (p.versionId) this.version(p.versionId);
    const field = trade.sourceTable === 'ledger' ? 'ledger_id' : 'execution_id';
    this.db.prepare(`DELETE FROM strategy_allocations WHERE ${field}=?`).run(trade.originalId);
    for (const p of parts)
      this.db
        .prepare('INSERT INTO strategy_allocations VALUES(?,?,?,?,?,?)')
        .run(
          randomUUID(),
          trade.sourceTable === 'ledger' ? trade.originalId : null,
          trade.sourceTable === 'execution' ? trade.originalId : null,
          p.versionId,
          Math.round(p.quantity * 10000),
          JSON.stringify(p),
        );
  }
  assertNoNewIssues(before: SystemSnapshot): void {
    const existing = new Set(before.issues.map(issueKey));
    const issue = this.snapshot(false).issues.find((i) => !existing.has(issueKey(i)));
    if (issue) throw new Error(`${issue.message}。历史买卖请一起批量关联。`);
  }

  recordTrade(tradeId: string, allocations?: StrategyAllocationInput[], planId?: string | null, versionId?: string | null): void {
    const trade = this.readTrades().trades.find((t) => t.id === tradeId);
    if (!trade) return;
    if (planId) {
      const plan = this.db.prepare('SELECT symbol,direction FROM trading_plans WHERE id=?').get(planId) as
        { symbol: string; direction: string } | undefined;
      if (!plan || plan.symbol.toUpperCase() !== trade.symbol.toUpperCase()) throw new Error('交易标的与关联计划不一致');
      if (plan.direction === 'short') throw new Error('当前成交录入仅支持做多买卖，请关联做多计划');
    }
    const snap = this.snapshot(false);
    const before = buildStrategyRounds(
      snap.trades.filter((t) => t.id !== tradeId && Date.parse(t.tradeAt) <= Date.parse(trade.tradeAt)),
      snap.allocations,
      snap.systems,
    );
    let parts = allocations;
    const planVersion = versionId ?? (planId ? this.planVersion(planId) : null);
    if (!parts && trade.side !== 'sell' && planVersion) {
      const system = this.version(planVersion).systemId;
      const open = before.rounds.filter(
        (r) =>
          !r.closedAt &&
          r.accountId === trade.accountId &&
          r.symbol === trade.symbol &&
          r.venue === trade.venue &&
          r.systemId === system,
      );
      parts = [emptyAllocation(trade.quantity, open.length === 1 ? open[0]!.versionId : planVersion)];
    }
    if (!parts && trade.side === 'sell') {
      const requestedSystem = planVersion ? this.version(planVersion).systemId : null;
      const open = before.rounds.filter(
        (r) =>
          !r.closedAt &&
          r.accountId === trade.accountId &&
          r.symbol === trade.symbol &&
          r.venue === trade.venue &&
          r.quantity > 0 &&
          (!requestedSystem || r.systemId === requestedSystem),
      );
      if (requestedSystem || open.some((r) => r.versionId)) {
        if (open.length !== 1 || open[0]!.quantity + 1e-8 < trade.quantity)
          throw new Error('该标的有多个策略持仓，请选择卖出归属及各策略数量');
        parts = [emptyAllocation(trade.quantity, open[0]!.versionId)];
      }
    }
    if (parts) {
      this.writeAllocation(tradeId, parts);
      const issues = this.snapshot(false).issues.filter((i) => i.tradeId === tradeId);
      if (issues.length) throw new Error(issues[0]!.message);
    }
  }

  linkPlan(planId: string, versionId: string): void {
    this.version(versionId);
    this.db
      .prepare('INSERT INTO strategy_plan_links VALUES(?,?) ON CONFLICT(plan_id) DO UPDATE SET version_id=excluded.version_id')
      .run(planId, versionId);
  }
  planVersion(planId: string): string | null {
    return (
      (
        this.db.prepare('SELECT version_id FROM strategy_plan_links WHERE plan_id=?').get(planId) as
          { version_id: string } | undefined
      )?.version_id ?? null
    );
  }
  resolveDuplicate(input: { ledgerId: string; executionId: string; sameTrade: boolean }): void {
    this.transaction(() => {
      const before = this.snapshot(false);
      if (!before.duplicates.some((d) => d.ledgerId === input.ledgerId && d.executionId === input.executionId))
        throw new Error('待确认的重复成交已变化，请刷新');
      if (input.sameTrade) {
        const a = before.allocations.filter((a) => a.tradeId === `ledger:${input.ledgerId}`),
          b = before.allocations.filter((a) => a.tradeId === `execution:${input.executionId}`);
        if (a.length && b.length) throw new Error('两条记录均已分配策略，请先清除其中一条的归属再合并');
        if (b.length)
          this.db
            .prepare('UPDATE strategy_allocations SET execution_id=NULL,ledger_id=? WHERE execution_id=?')
            .run(input.ledgerId, input.executionId);
      }
      this.db
        .prepare('INSERT INTO strategy_trade_links VALUES(?,?,?)')
        .run(input.ledgerId, input.executionId, Number(input.sameTrade));
      this.audit('成交来源核对', JSON.stringify(input));
    });
  }
  automationReports(): SystemAutomationReport[] {
    return (
      this.db
        .prepare('SELECT payload_json FROM strategy_automation_reports ORDER BY created_at DESC, rowid DESC LIMIT 300')
        .all() as unknown as Array<{ payload_json: string }>
    ).map((row) => JSON.parse(row.payload_json) as SystemAutomationReport);
  }
  saveAutomationReport(report: SystemAutomationReport): void {
    this.db
      .prepare('INSERT INTO strategy_automation_reports VALUES(?,?,?,?,?)')
      .run(report.id, report.systemId, report.versionId, report.createdAt, JSON.stringify(report));
  }
  saveReport(report: SystemAiReport): void {
    this.db
      .prepare('INSERT INTO strategy_ai_reports VALUES(?,?,?,?,?)')
      .run(report.id, report.systemId, report.versionId, report.createdAt, JSON.stringify(report));
    this.db.prepare('UPDATE trading_systems SET auto_review_error=NULL WHERE id=?').run(report.systemId);
  }
  autoReviewAttempt(id: string, error: string | null): void {
    this.db
      .prepare('UPDATE trading_systems SET auto_review_at=?,auto_review_error=? WHERE id=?')
      .run(new Date().toISOString(), error, id);
  }
  canAutoReview(id: string): boolean {
    const row = this.db.prepare('SELECT auto_review_at FROM trading_systems WHERE id=?').get(id) as {
      auto_review_at: string | null;
    };
    return !row.auto_review_at || Date.now() - Date.parse(row.auto_review_at) > 30 * 60_000;
  }
  audit(action: string, detail: string): void {
    this.db.prepare('INSERT INTO strategy_audit VALUES(?,?,?,?)').run(randomUUID(), new Date().toISOString(), action, detail);
  }
}
