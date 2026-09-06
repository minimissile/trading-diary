import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppDatabase } from '../src/service/database/database';
import { LlmRunner } from '../src/service/llm/llm-runner';
import { MockProvider } from '../src/service/llm/providers/mock';
import { TradingSystemAiService } from '../src/service/trading-system/system-ai-service';
import { PROMPT_IDS, type PromptId } from '../src/shared/llm/prompt-id';
import { emptyAllocation, splitFees, summarizeStrategy } from '../src/shared/trading-system/calculator';
import type { SystemDefinition, SystemEvaluation } from '../src/shared/trading-system/types';
import { serviceRequestSchema } from '../src/shared/service.schemas';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const definition: SystemDefinition = {
  name: '突破',
  description: '测试规则',
  timeframe: '日线',
  instruments: ['股票'],
  tags: [],
  environment: '上升趋势',
  entry: '突破后确认',
  position: '限制风险',
  exit: '结构失效退出',
  discipline: '记录原因',
  notes: '',
  checklist: ['条件成立'],
  referencedRules: [],
  attachments: [],
};
const resources: Array<{ db: AppDatabase; dir: string }> = [];
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trading-system-test-'));
  const db = new AppDatabase(path.join(dir, 'app.sqlite'));
  resources.push({ db, dir });
  const system = db.tradingSystems.save({ definition, changeReason: '创建', status: 'active' });
  return { db, system, v: system.currentVersionId };
}
afterEach(() => {
  vi.useRealTimers();
  for (const { db, dir } of resources.splice(0)) {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
const day = (n: number): string => `2026-08-${String(n).padStart(2, '0')}T02:00:00.000Z`;
function trade(
  db: AppDatabase,
  side: 'buy' | 'sell',
  n: number,
  quantity = 100,
  price = side === 'buy' ? 10 : 12,
  versionId?: string,
) {
  return db.portfolio.addLedgerEntry({
    symbol: '600519',
    side,
    quantity,
    price,
    fees: 1,
    tradeAt: day(n),
    ...(versionId ? { strategyAllocations: [emptyAllocation(quantity, versionId)] } : {}),
  });
}

describe('交易策略版本与真实成交', () => {
  it('同一时间成交按稳定录入顺序结转，不按随机 UUID 排序', () => {
    const { db, v } = setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-01T00:00:00Z'));
    for (let i = 0; i < 12; i++) {
      trade(db, 'buy', 1, 100, 10, v);
      trade(db, 'sell', 1, 100, 12);
    }
    expect(db.tradingSystems.snapshot().issues).toEqual([]);
    expect(summarizeStrategy(db.tradingSystems.snapshot().rounds).closedCount).toBe(12);
  });
  it('拆分买入成本、卖出金额和手续费分别以分为单位守恒', () => {
    const { db, v } = setup();
    const versions = [
      v,
      ...['第二策略', '第三策略'].map(
        (name) =>
          db.tradingSystems.save({
            definition: { ...definition, name },
            changeReason: '测试分配',
            status: 'active',
          }).currentVersionId,
      ),
    ];
    for (const [side, price, date] of [
      ['buy', 0.015, day(1)],
      ['sell', 0.025, day(2)],
    ] as const) {
      db.portfolio.addLedgerEntry({
        symbol: '600519',
        side,
        price,
        quantity: 3,
        fees: 0.01,
        tradeAt: date,
        strategyAllocations: versions.map((id) => emptyAllocation(1, id)),
      });
    }
    const snapshot = db.tradingSystems.snapshot();
    expect(snapshot.rounds).toHaveLength(3);
    expect(snapshot.rounds.reduce((n, r) => n + r.totalFees, 0)).toBeCloseTo(0.02, 8);
    expect(summarizeStrategy(snapshot.rounds).realizedPnl).toBe(0.01);
  });
  it('币种、账户和版本筛选不会混合金额', () => {
    const { db, v } = setup();
    trade(db, 'buy', 1, 100, 10, v);
    trade(db, 'sell', 2);
    const round = db.tradingSystems.snapshot().rounds[0]!;
    const usd = {
      ...round,
      id: 'us-round',
      venue: 'US',
      accountId: 'us-account',
      realizedPnl: 400,
      fills: round.fills.map((f) => ({ ...f, realizedPnl: f.side === 'sell' ? 400 : 0 })),
    };
    expect(summarizeStrategy([round, usd], { currency: 'CNY' }).realizedPnl).toBe(198);
    expect(summarizeStrategy([round, usd], { currency: 'USD', accountId: 'us-account' }).realizedPnl).toBe(400);
    expect(summarizeStrategy([round, usd], { versionId: randomUUID() }).closedCount).toBe(0);
  });
  it('编辑生成不可变新版本，并拒绝覆盖过期编辑', () => {
    const { db, system, v } = setup();
    const next = db.tradingSystems.save({
      id: system.id,
      baseVersionId: v,
      definition: { ...definition, entry: '新规则' },
      changeReason: '调整确认条件',
    });
    expect(next.versions).toHaveLength(2);
    expect(db.tradingSystems.version(v).definition.entry).toBe('突破后确认');
    expect(() => db.tradingSystems.save({ id: system.id, baseVersionId: v, definition, changeReason: '旧编辑' })).toThrow(
      '已更新',
    );
  });
  it('分批买卖只在策略持仓全部结束后计一次胜负', () => {
    const { db, v } = setup();
    trade(db, 'buy', 1, 100, 10, v);
    trade(db, 'buy', 2, 100, 11, v);
    trade(db, 'sell', 3, 50, 12);
    let stats = summarizeStrategy(db.tradingSystems.snapshot().rounds);
    expect(stats.closedCount).toBe(0);
    expect(stats.winRate).toBeNull();
    expect(stats.realizedPnl).toBe(73.5);
    trade(db, 'sell', 4, 150, 12);
    stats = summarizeStrategy(db.tradingSystems.snapshot().rounds);
    expect(stats.closedCount).toBe(1);
    expect(stats.winRate).toBe(100);
    expect(stats.closedPnl).toBe(296);
  });
  it('多策略卖出按数量分摊费用和独立成本，不能静默选策略', () => {
    const { db, v } = setup();
    const b = db.tradingSystems.save({
      definition: { ...definition, name: '回踩' },
      changeReason: '创建',
      status: 'active',
    }).currentVersionId;
    trade(db, 'buy', 1, 100, 10, v);
    trade(db, 'buy', 2, 100, 20, b);
    expect(() => trade(db, 'sell', 3, 150, 22)).toThrow('多个策略');
    expect(db.portfolio.listAllLedger()).toHaveLength(2);
    db.portfolio.addLedgerEntry({
      symbol: '600519',
      side: 'sell',
      quantity: 150,
      price: 22,
      fees: 0.03,
      tradeAt: day(3),
      strategyAllocations: [emptyAllocation(100, v), emptyAllocation(50, b)],
    });
    const snap = db.tradingSystems.snapshot();
    expect(snap.issues).toEqual([]);
    expect(snap.rounds.find((r) => r.versionId === v)?.closedAt).toBe(day(3));
    expect(snap.rounds.find((r) => r.versionId === b)?.quantity).toBe(50);
    expect(
      snap.rounds
        .flatMap((r) => r.fills)
        .filter((f) => f.side === 'sell')
        .reduce((n, f) => n + f.fees, 0),
    ).toBeCloseTo(0.03, 8);
    expect(summarizeStrategy(snap.rounds).realizedPnl).toBeCloseTo(1298.47, 2);
  });
  it('错误策略卖出与错误历史修正均回滚原始成交和归属', () => {
    const { db, v } = setup();
    const buy = trade(db, 'buy', 1, 100, 10, v);
    const sell = trade(db, 'sell', 2, 100, 12);
    expect(() =>
      db.portfolio.updateLedgerEntry(buy.id, { quantity: 50, strategyAllocations: [emptyAllocation(50, v)] }),
    ).toThrow();
    expect(db.portfolio.listAllLedger().find((t) => t.id === buy.id)!.quantity).toBe(100);
    expect(() => db.portfolio.deleteLedgerEntry(buy.id)).toThrow();
    expect(db.portfolio.listAllLedger().find((t) => t.id === sell.id)!.quantity).toBe(100);
  });
  it('补关联历史整组买卖，金额保持不变并留下审计', () => {
    const { db, v } = setup();
    const a = trade(db, 'buy', 1),
      b = trade(db, 'sell', 2);
    const original = db.portfolio.listAllLedger();
    db.tradingSystems.assign({
      reason: '事后补充',
      items: [a, b].map((t) => ({ tradeId: `ledger:${t.id}`, allocations: [emptyAllocation(t.quantity, v)] })),
    });
    expect(db.portfolio.listAllLedger()).toEqual(original);
    expect(db.tradingSystems.snapshot().rounds[0]?.versionId).toBe(v);
    expect(db.tradingSystems.snapshot().audit[0]?.action).toBe('成交策略归属');
  });
  it('持平计入胜率分母，重新开仓产生新回合', () => {
    const { db, v } = setup();
    trade(db, 'buy', 1, 100, 10, v);
    trade(db, 'sell', 2, 100, 10.02);
    trade(db, 'buy', 3, 100, 10, v);
    trade(db, 'sell', 4, 100, 12);
    const stat = summarizeStrategy(db.tradingSystems.snapshot().rounds);
    expect(stat.flatCount).toBe(1);
    expect(stat.closedCount).toBe(2);
    expect(stat.winRate).toBe(50);
  });
  it('平仓日期与期间已实现盈亏各按其口径筛选', () => {
    const { db, v } = setup();
    trade(db, 'buy', 1, 100, 10, v);
    trade(db, 'sell', 2, 50, 12);
    trade(db, 'sell', 4, 50, 12);
    const stat = summarizeStrategy(db.tradingSystems.snapshot().rounds, { from: '2026-08-02', to: '2026-08-03' });
    expect(stat.closedCount).toBe(0);
    expect(stat.realizedPnl).toBe(98.5);
  });
  it('日期更正触发重新匹配，费用更正重算策略盈亏', () => {
    const { db, v } = setup();
    const buy = trade(db, 'buy', 1, 100, 10, v);
    const sell = trade(db, 'sell', 2);
    db.portfolio.updateLedgerEntry(sell.id, { fees: 5 });
    expect(summarizeStrategy(db.tradingSystems.snapshot().rounds).realizedPnl).toBe(194);
    expect(() => db.portfolio.updateLedgerEntry(buy.id, { tradeAt: day(3) })).toThrow();
    expect(db.portfolio.listAllLedger().find((t) => t.id === buy.id)!.tradeAt).toBe(day(1));
  });
  it('计划带入固定版本；已有持仓在升级后继续归属于原版本', () => {
    const { db, v, system } = setup();
    const plan = db.createTradingPlan({
      symbol: '600519',
      name: '计划',
      direction: 'long',
      thesis: '确认',
      entryPrice: 10,
      stopPrice: 9,
      targetPrice: 12,
      riskAmount: 100,
      activateNow: false,
      strategyVersionId: v,
    });
    trade(db, 'buy', 1, 100, 10, v);
    const next = db.tradingSystems.save({
      id: system.id,
      baseVersionId: v,
      definition: { ...definition, entry: '新版' },
      changeReason: '调整',
    });
    const plan2 = db.createTradingPlan({
      symbol: '600519',
      name: '计划2',
      direction: 'long',
      thesis: '确认',
      entryPrice: 10,
      stopPrice: 9,
      targetPrice: 12,
      riskAmount: 100,
      activateNow: false,
      strategyVersionId: next.currentVersionId,
    });
    db.portfolio.addLedgerEntry({ symbol: '600519', side: 'buy', quantity: 100, price: 10, tradeAt: day(2), planId: plan2.id });
    expect(db.tradingSystems.snapshot().rounds).toHaveLength(1);
    expect(db.tradingSystems.snapshot().rounds[0]?.versionId).toBe(v);
    expect(db.listTradingPlans().find((p) => p.id === plan.id)?.strategyVersionId).toBe(v);
  });
  it('交易回合录入同样支持策略归属与自动继承', () => {
    const { db, v } = setup();
    db.episodes.addExecution({ symbol: '600519', side: 'buy', quantity: 100, price: 10, tradeAt: day(1), strategyVersionId: v });
    db.episodes.addExecution({ symbol: '600519', side: 'sell', quantity: 100, price: 12, tradeAt: day(2) });
    const snap = db.tradingSystems.snapshot();
    expect(snap.rounds[0]?.versionId).toBe(v);
    expect(summarizeStrategy(snap.rounds).closedCount).toBe(1);
    expect(snap.trades[0]?.episodeId).toBeTruthy();
  });
  it('跨来源疑似重复先待核对，确认后只统计一次', () => {
    const { db } = setup();
    const ledger = trade(db, 'buy', 1);
    // 新入口已统一写流水；直接构造升级前的旧数据来验证历史来源核对。
    const ep = { id: randomUUID(), executions: [{ id: randomUUID() }] };
    const raw = new DatabaseSync(path.join(resources.find((item) => item.db === db)!.dir, 'app.sqlite'));
    try {
      raw
        .prepare(
          `INSERT INTO trade_episodes (id, account_id, symbol, direction, status, title, opened_at, created_at, updated_at)
        VALUES (?, ?, '600519', 'long', 'open', '旧成交回合', ?, ?, ?)`,
        )
        .run(ep.id, ledger.accountId, day(1), day(1), day(1));
      raw
        .prepare(
          `INSERT INTO executions (id, episode_id, account_id, symbol, side, quantity_micros, price_micros,
        fees_cents, trade_at, note, source, created_at) VALUES (?, ?, ?, '600519', 'buy', 1000000, 100000, 100, ?, '', 'manual', ?)`,
        )
        .run(ep.executions[0]!.id, ep.id, ledger.accountId, day(1), day(1));
    } finally {
      raw.close();
    }
    let snap = db.tradingSystems.snapshot();
    expect(snap.duplicates).toHaveLength(1);
    expect(snap.rounds).toHaveLength(0);
    db.tradingSystems.resolveDuplicate({ ledgerId: ledger.id, executionId: ep.executions[0]!.id, sameTrade: true });
    snap = db.tradingSystems.snapshot();
    expect(snap.trades).toHaveLength(1);
    expect(snap.rounds[0]?.quantity).toBe(100);
    expect(snap.trades[0]?.episodeId).toBe(ep.id);
  });
  it('分配数量校验、版本外键与批量事务在后端生效', () => {
    const { db, v } = setup();
    const a = trade(db, 'buy', 1);
    expect(() =>
      db.tradingSystems.assign({
        reason: '错误',
        items: [{ tradeId: `ledger:${a.id}`, allocations: [emptyAllocation(101, v)] }],
      }),
    ).toThrow('超过');
    expect(() =>
      db.tradingSystems.assign({
        reason: '错误',
        items: [{ tradeId: `ledger:${a.id}`, allocations: [emptyAllocation(100, randomUUID())] }],
      }),
    ).toThrow('不存在');
    expect(db.tradingSystems.allocations()).toEqual([]);
  });
  it('费用分配以分为单位守恒，输入契约拒绝非法字段', () => {
    expect(splitFees(0.01, [1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(0.01);
    expect(
      serviceRequestSchema.safeParse({ id: randomUUID(), method: 'tradingSystem.assign', params: { items: [], reason: 'test' } })
        .success,
    ).toBe(false);
    expect(
      serviceRequestSchema.safeParse({
        id: randomUUID(),
        method: 'portfolio.addLedgerEntry',
        params: {
          symbol: '600519',
          side: 'buy',
          price: 1,
          quantity: 1,
          tradeAt: day(1),
          strategyAllocations: [emptyAllocation(1, randomUUID())],
        },
      }).success,
    ).toBe(true);
  });
});

describe('AI 策略草稿、证据与报告', () => {
  const evaluation: SystemEvaluation = {
    dimensions: [
      { name: '规则完整度', score: 80, evidence: '有入场与退出规则' },
      { name: '实盘验证', score: 90, evidence: '当前样本' },
    ],
    summary: '待继续记录',
    suggestions: [],
  };
  function ai(db: AppDatabase, response: unknown, prompt: PromptId = PROMPT_IDS.SYSTEM_EVALUATE): TradingSystemAiService {
    const runner = new LlmRunner({ enforcePolicy: false, provider: new MockProvider({ [prompt]: JSON.stringify(response) }) });
    return new TradingSystemAiService(db.tradingSystems, runner);
  }
  it('小样本禁止实盘验证评分，数据更正使旧报告过期', async () => {
    const { db, v } = setup();
    trade(db, 'buy', 1, 100, 10, v);
    const sell = trade(db, 'sell', 2);
    const report = await ai(db, evaluation).evaluate({ versionId: v });
    expect(report.sampleCount).toBe(1);
    expect(report.evaluation.dimensions.find((d) => d.name === '实盘验证')?.score).toBeNull();
    expect(db.tradingSystems.snapshot().reports[0]?.stale).toBe(false);
    db.portfolio.updateLedgerEntry(sell.id, { fees: 5 });
    expect(db.tradingSystems.snapshot().reports[0]?.stale).toBe(true);
  });
  it('拒绝虚构成交引用且不保存错误报告', async () => {
    const { db, v } = setup();
    await expect(
      ai(db, {
        ...evaluation,
        suggestions: [
          { title: '调整', problem: '问题', tradeIds: ['ledger:fake'], field: 'entry', replacement: '建议', validation: '观察' },
        ],
      }).evaluate({ versionId: v }),
    ).rejects.toThrow('引用');
    expect(db.tradingSystems.snapshot().reports).toHaveLength(0);
  });
  it('AI 局部编辑保留其他字段与历史版本', async () => {
    const { db, v } = setup();
    const service = ai(db, { ...definition, name: '不应改名', entry: '建议的入场规则' }, PROMPT_IDS.SYSTEM_DRAFT);
    const draft = await service.draft({ instruction: '只改入场', definition, field: 'entry' });
    expect(draft.name).toBe(definition.name);
    expect(draft.entry).toBe('建议的入场规则');
    expect(db.tradingSystems.version(v).definition.entry).toBe(definition.entry);
  });
  it('自动评估达到回合阈值才运行，重复扫描不重复计费', async () => {
    const { db, v, system } = setup();
    db.tradingSystems.configure({ id: system.id, autoReviewEvery: 1 });
    const service = ai(db, evaluation);
    await service.autoReview();
    expect(db.tradingSystems.snapshot().reports).toHaveLength(0);
    trade(db, 'buy', 1, 100, 10, v);
    trade(db, 'sell', 2);
    await service.autoReview();
    await service.autoReview();
    expect(db.tradingSystems.snapshot().reports).toHaveLength(1);
  });
});
