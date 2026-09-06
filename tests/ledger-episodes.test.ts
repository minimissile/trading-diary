import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/service/database/database';
import type { TradeEpisodeView } from '../src/shared/episodes/types';

const resources: Array<{ db: AppDatabase; raw: DatabaseSync; dir: string }> = [];
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-episodes-'));
  const file = path.join(dir, 'app.sqlite');
  const db = new AppDatabase(file);
  const raw = new DatabaseSync(file);
  const resource = { db, raw, dir };
  resources.push(resource);
  return resource;
}
afterEach(() => {
  for (const { db, raw, dir } of resources.splice(0)) {
    raw.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
const day = (n: number) => `2026-08-${String(n).padStart(2, '0')}T02:00:00.000Z`;
const buy = { symbol: '600519', side: 'buy' as const, quantity: 100, price: 10, fees: 1, tradeAt: day(1) };
const sell = { ...buy, side: 'sell' as const, price: 12, tradeAt: day(2) };
function review(db: AppDatabase, episode: TradeEpisodeView) {
  return db.createTradeReview({
    episodeId: episode.id,
    planId: null,
    symbol: episode.symbol,
    title: '回合复盘',
    direction: 'long',
    planned: false,
    entryPrice: episode.avgEntryPrice!,
    exitPrice: episode.avgExitPrice!,
    quantity: episode.closedQuantity,
    fees: episode.totalFees,
    executionScore: 4,
    summary: '按计划执行',
    lesson: '等待确认',
    saveToPlaybook: false,
  });
}
function seedLegacy(db: AppDatabase, raw: DatabaseSync) {
  const account = db.episodes.resolveAccountId();
  raw
    .prepare(
      `INSERT INTO trade_episodes (id, account_id, symbol, direction, plan_id, status, title, opened_at, closed_at, review_id, created_at, updated_at) VALUES ('legacy', ?, '600519', 'long', NULL,
    'closed', '原有回合', ?, ?, NULL, ?, ?)`,
    )
    .run(account, day(1), day(2), day(1), day(2));
  for (const [index, input] of [buy, sell].entries()) {
    raw
      .prepare(
        `INSERT INTO executions (id, episode_id, account_id, symbol, side, quantity_micros, price_micros, fees_cents, trade_at, note, idempotency_key, source, created_at) VALUES (?, 'legacy', ?, '600519', ?, ?, ?, ?, ?, '', NULL, 'manual', ?)`,
      )
      .run(
        `old-${index}`,
        account,
        input.side,
        input.quantity * 10000,
        input.price * 10000,
        input.fees * 100,
        input.tradeAt,
        input.tradeAt,
      );
  }
}

describe('流水与回合统一', () => {
  it.each([true, false])('升级第 33 号数据库：缺失成员表=%s，保留流水和复盘', (missingMembers) => {
    const resource = setup();
    const { db, raw, dir } = resource;
    db.portfolio.addLedgerEntry(buy);
    db.portfolio.addLedgerEntry(sell);
    const episode = db.episodes.listPendingReview()[0]!;
    const saved = review(db, episode);
    const ledgerBefore = db.portfolio.listLedgerEntries();
    const projectionBefore = raw.prepare('SELECT * FROM ledger_episode_projection').all();
    db.close();

    // 模拟已经执行旧版 33 的数据库，而不是从空库运行最新迁移。
    if (missingMembers) raw.exec('DROP TABLE ledger_episode_members');
    raw.prepare('DELETE FROM schema_migrations WHERE version = 34').run();
    resource.db = new AppDatabase(path.join(dir, 'app.sqlite'));

    expect(resource.db.workspaceSnapshot().pendingReviewCount).toBe(0);
    expect(resource.db.episodes.getEpisode(episode.id).reviewId).toBe(saved.id);
    expect(resource.db.portfolio.listLedgerEntries()).toEqual(ledgerBefore);
    expect(raw.prepare('SELECT * FROM ledger_episode_projection').all()).toEqual(projectionBefore);
    expect(raw.prepare('SELECT COUNT(*) AS n FROM ledger_episode_members').get()?.n).toBe(2);
    expect(resource.db.tradingSystems.snapshot().trades.every((trade) => trade.episodeId === episode.id)).toBe(true);
  });

  it('持仓流水自动归组，清仓后进入工作台，重新买入开启新回合', () => {
    const { db, raw } = setup();
    db.portfolio.addLedgerEntry(buy);
    db.portfolio.addLedgerEntry({ ...buy, quantity: 50, tradeAt: day(2) });
    db.portfolio.addLedgerEntry({ ...sell, quantity: 80, tradeAt: day(3) });
    expect(db.episodes.listEpisodes()[0]?.netQuantity).toBe(70);
    db.portfolio.addLedgerEntry({ ...sell, quantity: 70, tradeAt: day(4) });
    expect(db.workspaceSnapshot().pendingReviewCount).toBe(1);
    expect(db.episodes.listPendingReview()[0]?.realizedPnl).toBeCloseTo(296);
    db.portfolio.addLedgerEntry({ ...buy, tradeAt: day(5) });
    expect(db.workspaceSnapshot().openEpisodeCount).toBe(1);
    expect(db.episodes.listEpisodes()).toHaveLength(2);
    expect(raw.prepare('SELECT COUNT(*) AS n FROM executions').get()?.n).toBe(0);
  });

  it('旧成交接口写入同一份流水，跨入口的重复导入会被拒绝', () => {
    const { db } = setup();
    const episode = db.episodes.addExecution(buy);
    expect(db.portfolio.listLedgerEntries()).toHaveLength(1);
    expect(() => db.episodes.addExecution(buy)).toThrow('重复');
    db.portfolio.addLedgerEntry(sell);
    expect(db.episodes.getEpisode(episode.id).status).toBe('closed');
    expect(db.tradingSystems.snapshot().trades).toHaveLength(2);
  });

  it('场内、场外同代码与不同账户分别归组', () => {
    const { db } = setup();
    const account = db.accounts.createAccount({ name: '第二账户', accountKind: 'securities' });
    db.portfolio.addLedgerEntry({ ...buy, symbol: '000001', venue: 'SZ', kind: 'stock' });
    db.portfolio.addLedgerEntry({ ...buy, symbol: '000001', venue: 'OTC', kind: 'otc_fund' });
    db.portfolio.addLedgerEntry({ ...buy, symbol: '000001', accountId: account.id });
    expect(db.episodes.listEpisodes()).toHaveLength(3);
    expect(db.episodes.listEpisodes(account.id)).toHaveLength(1);
    expect(db.episodes.listEpisodes('__all__')).toHaveLength(3);
  });

  it('修改金额重算并重新待复盘，历史复盘保留；删除卖出后回合恢复持仓中', () => {
    const { db } = setup();
    db.portfolio.addLedgerEntry(buy);
    const exit = db.portfolio.addLedgerEntry(sell);
    const episode = db.episodes.listPendingReview()[0]!;
    const saved = review(db, episode);
    expect(db.episodes.getEpisode(episode.id).reviewId).toBe(saved.id);
    db.portfolio.updateLedgerEntry(exit.id, { note: '补充备注' });
    expect(db.episodes.getEpisode(episode.id).reviewId).toBe(saved.id);
    db.portfolio.updateLedgerEntry(exit.id, { price: 13 });
    expect(db.episodes.getEpisode(episode.id).realizedPnl).toBeCloseTo(298);
    expect(db.episodes.listPendingReview()).toHaveLength(1);
    expect(db.listTradeReviews()).toHaveLength(1);
    db.portfolio.deleteLedgerEntry(exit.id);
    expect(db.episodes.getEpisode(episode.id).status).toBe('open');
    expect(db.episodes.listPendingReview()).toHaveLength(0);
  });

  it('补录较早买入重组回合；删除全部流水后不留下虚假持仓', () => {
    const { db } = setup();
    const later = db.portfolio.addLedgerEntry({ ...buy, tradeAt: day(3) });
    db.episodes.listEpisodes();
    const earlier = db.portfolio.addLedgerEntry(buy);
    expect(db.episodes.listEpisodes()).toHaveLength(1);
    expect(db.episodes.listEpisodes()[0]?.netQuantity).toBe(200);
    db.portfolio.deleteLedgerEntry(later.id);
    db.portfolio.deleteLedgerEntry(earlier.id);
    expect(db.episodes.listEpisodes()).toHaveLength(0);
  });

  it('完整匹配的旧回合沿用复盘关联，不复制任何持仓流水', () => {
    const { db, raw } = setup();
    seedLegacy(db, raw);
    const saved = review(db, db.episodes.getEpisode('legacy'));
    // 模拟升级前两张表已经各存一份历史事实，不通过新入口制造重复成交。
    for (const [index, input] of [buy, sell].entries()) {
      raw
        .prepare(
          `INSERT INTO portfolio_ledger (id, account_id, symbol, venue, kind, side,
        quantity_micros, price_micros, fees_cents, trade_at, note, source, created_at)
        VALUES (?, ?, '600519', 'SH', 'stock', ?, ?, ?, ?, ?, '', 'manual', ?)`,
        )
        .run(
          `ledger-old-${index}`,
          db.episodes.resolveAccountId(),
          input.side,
          input.quantity * 10000 * (input.side === 'sell' ? -1 : 1),
          input.price * 10000,
          input.fees * 100,
          input.tradeAt,
          input.tradeAt,
        );
    }
    const episodes = db.episodes.listEpisodes();
    expect(episodes).toHaveLength(1);
    expect(episodes[0]).toMatchObject({ id: 'legacy', origin: 'ledger', reviewId: saved.id });
    expect(db.portfolio.listLedgerEntries()).toHaveLength(2);
    expect(db.workspaceSnapshot().pendingReviewCount).toBe(0);
  });

  it('无法匹配的旧记录只保留为历史，不自动增加持仓', () => {
    const { db, raw } = setup();
    seedLegacy(db, raw);
    expect(db.episodes.listEpisodes()[0]?.origin).toBe('legacy');
    expect(db.portfolio.listLedgerEntries()).toHaveLength(0);
  });

  it('场外基金按实际扣款金额计算回合成本', () => {
    const { db } = setup();
    db.portfolio.addLedgerEntry({ ...buy, symbol: '000001', kind: 'otc_fund', cashOutflow: 1002 });
    db.portfolio.addLedgerEntry({ ...sell, symbol: '000001', kind: 'otc_fund' });
    expect(db.episodes.listPendingReview()[0]?.realizedPnl).toBeCloseTo(197);
  });
});
