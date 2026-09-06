import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chartAlertsSchema, liveDailyMovingAverage } from '../src/shared/alerts/chart-alerts';
import { AppDatabase } from '../src/service/database/database';
import { migrations } from '../src/service/database/migrations';
import { MovingAverageAlertService } from '../src/service/alerts/moving-average-alert-service';
import type { KLineBar, KLineListResult, MarketQuote } from '../src/shared/market/types';

const date = '2026-09-04';
const now = `${date}T10:00:00+08:00`;
const symbol = '600519';
const average = { period: 20, tolerancePercent: 0.3 };
const bar = (index: number, close = 100): KLineBar => ({
  timestamp: Date.parse(`${date}T00:00:00+08:00`) - index * 86400_000,
  open: close,
  close,
  high: close,
  low: close,
  volume: 100,
  turnover: 10000,
});
const daily: KLineListResult = {
  symbol,
  name: '测试',
  kind: 'stock',
  period: '1d',
  adjust: 'forward',
  bars: Array.from({ length: 30 }, (_, i) => bar(29 - i)),
  hasMoreHistory: false,
};
const fixed = { symbol, title: '上限', condition: 'at_or_above' as const, targetPrice: 110 };
const ma = { ...fixed, title: 'MA20', targetPrice: 100, movingAverage: average };
let dir: string;
let database: AppDatabase;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chart-alerts-'));
  database = new AppDatabase(path.join(dir, 'app.sqlite'));
});
afterEach(() => {
  database.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('chart reminders use shared alert rules', () => {
  it('accepts independent or combined conditions and rejects empty/inverted/invalid rules', () => {
    const input = { symbol, name: '测试' };
    expect(chartAlertsSchema.safeParse({ ...input, upperPrice: 110 }).success).toBe(true);
    expect(chartAlertsSchema.safeParse({ ...input, lowerPrice: 90 }).success).toBe(true);
    expect(chartAlertsSchema.safeParse({ ...input, upperPrice: 110, lowerPrice: 90, movingAverage: average }).success).toBe(true);
    for (const extra of [
      {},
      { lowerPrice: 110, upperPrice: 100 },
      { upperPrice: 0 },
      { movingAverage: { ...average, period: 1 } },
      { movingAverage: { ...average, tolerancePercent: -1 } },
    ]) {
      expect(chartAlertsSchema.safeParse({ ...input, ...extra }).success).toBe(false);
    }
  });

  it('replaces today’s unfinished close, appends a new trading day, and refuses insufficient history', () => {
    expect(liveDailyMovingAverage(daily.bars, 20, 120, date)).toBe(101);
    expect(
      liveDailyMovingAverage(
        daily.bars.filter((row) => row.timestamp < bar(0).timestamp),
        20,
        120,
        date,
      ),
    ).toBe(101);
    expect(liveDailyMovingAverage([bar(1)], 20, 120, date)).toBeNull();
    expect(liveDailyMovingAverage([...daily.bars, bar(0, 10000)], 20, 120, date)).toBe(101);
  });

  it('persists an entire batch, preserves existing rules, and rolls back all inserts if one fails', () => {
    database.createTradeAlert(fixed);
    const created = database.createTradeAlerts([ma, { ...fixed, condition: 'at_or_below', targetPrice: 90 }]);
    expect(created).toHaveLength(2);
    expect(() => database.createTradeAlerts([fixed, { ...fixed, targetPrice: 0 }])).toThrow();
    expect(database.listTradeAlerts()).toHaveLength(3);
    database.close();
    database = new AppDatabase(path.join(dir, 'app.sqlite'));
    expect(database.listTradeAlerts().find((row) => row.id === created[0]!.id)?.movingAverage).toEqual(average);
  });

  it('never evaluates an MA as a fixed price, uses its current target, and triggers only once', () => {
    const rule = database.createTradeAlert(ma);
    expect(database.evaluatePrice(symbol, 120).evaluatedCount).toBe(0);
    const first = database.evaluatePrice(symbol, 120, new Map([[rule.id, 100]]));
    expect(first.newlyTriggered).toEqual([]);
    const hit = database.evaluatePrice(symbol, 110.2, new Map([[rule.id, 110]]));
    expect(hit.newlyTriggered).toHaveLength(1);
    expect(hit.newlyTriggeredEvents[0]).toMatchObject({ movingAverage: average, targetPrice: 110, triggerPrice: 110.2 });
    expect(database.evaluatePrice(symbol, 110, new Map([[rule.id, 110]])).newlyTriggered).toEqual([]);
    database.close();
    database = new AppDatabase(path.join(dir, 'app.sqlite'));
    expect(database.alertEvents.listEvents()[0]?.movingAverage).toEqual(average);
  });

  it('detects either crossing direction and resets its baseline on reactivation', () => {
    const rule = database.createTradeAlert(ma);
    database.evaluatePrice(symbol, 90, new Map([[rule.id, 100]]));
    expect(database.evaluatePrice(symbol, 110, new Map([[rule.id, 100]])).newlyTriggered).toHaveLength(1);
    database.setTradeAlertStatus(rule.id, 'active');
    expect(database.evaluatePrice(symbol, 90, new Map([[rule.id, 100]])).newlyTriggered).toEqual([]);
    database.setTradeAlertStatus(rule.id, 'disabled');
    expect(database.evaluatePrice(symbol, 100, new Map([[rule.id, 100]])).newlyTriggered).toEqual([]);
    database.setTradeAlertStatus(rule.id, 'active');
    database.evaluatePrice(symbol, 110, new Map([[rule.id, 100]]));
    expect(database.evaluatePrice(symbol, 90, new Map([[rule.id, 100]])).newlyTriggered).toHaveLength(1);
  });

  it('migrates a version-29 database without changing existing price rules', () => {
    database.close();
    const oldPath = path.join(dir, 'old.sqlite');
    const old = new DatabaseSync(oldPath);
    old.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL) STRICT');
    for (const migration of migrations.filter((row) => row.version < 30)) {
      old.exec(migration.sql);
      old.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)').run(migration.version, migration.name, now);
    }
    old
      .prepare(
        "INSERT INTO alert_rules VALUES ('old-rule', NULL, ?, '旧价格提醒', 'at_or_above', 'custom', 1100000, NULL, 'active', NULL, ?, ?)",
      )
      .run(symbol, now, now);
    old.close();
    database = new AppDatabase(oldPath);
    expect(database.listTradeAlerts()[0]).toMatchObject({ id: 'old-rule', targetPrice: 110, status: 'active' });
    expect(database.listTradeAlerts()[0]?.movingAverage).toBeUndefined();
    expect(database.evaluatePrice(symbol, 110).newlyTriggeredEvents).toHaveLength(1);
  });
});

describe('daily MA evaluation service', () => {
  const provider = () => ({
    getQuote: vi.fn(async () => ({ price: 120, quotedAt: now, fetchedAt: now }) as MarketQuote),
    listKlines: vi.fn(async () => daily),
  });

  it('shares the candle request across rules while recomputing with each live price', async () => {
    const source = provider();
    const service = new MovingAverageAlertService(source);
    const inputs = await service.createInputs({ symbol, name: '测试', upperPrice: 130, lowerPrice: 90, movingAverage: average });
    expect(inputs.map((row) => row.targetPrice)).toEqual([130, 90, 101]);
    expect(await service.target(symbol, average, 100, now)).toBe(100);
    expect(source.listKlines).toHaveBeenCalledTimes(1);
    expect(source.listKlines).toHaveBeenCalledWith(symbol, '1d', 'forward', 300);
  });

  it('skips failed MA data and never reuses an old stored target as a trigger threshold', async () => {
    database.createTradeAlert(ma);
    const source = provider();
    source.listKlines.mockRejectedValue(new Error('offline'));
    const result = await new MovingAverageAlertService(source).evaluate(database, symbol, 100, now);
    expect(result).toMatchObject({ evaluatedCount: 0, newlyTriggered: [], warning: expect.any(String) });
    expect(database.listTradeAlerts()[0]?.status).toBe('active');
  });

  it('drops late results for a superseded or disconnected quote before writing to the database', async () => {
    database.createTradeAlert(ma);
    const result = await new MovingAverageAlertService(provider()).evaluate(database, symbol, 100, now, () => false);
    expect(result).toBeNull();
    expect(database.listTradeAlerts()[0]?.lastPrice).toBeNull();
    expect(database.alertEvents.listEvents()).toEqual([]);
  });

  it('refreshes the daily history after its cache expires', async () => {
    const source = provider();
    let clock = 0;
    const service = new MovingAverageAlertService(source, () => clock);
    await service.target(symbol, average, 100, now);
    clock = 60_001;
    source.listKlines.mockResolvedValue({ ...daily, bars: daily.bars.map((row) => ({ ...row, close: 200 })) });
    expect(await service.target(symbol, average, 100, now)).toBe(195);
    expect(source.listKlines).toHaveBeenCalledTimes(2);
  });
});
