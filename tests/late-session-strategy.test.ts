import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LATE_SESSION_SETTINGS,
  lateReplayDataSchema,
  lateSessionSettingsSchema,
} from '../src/shared/strategy/late-session';
import { createLateReplayExample } from '../src/shared/strategy/late-session-example';
import { evaluateLateSession, runLateBacktest, validateLateReplay } from '../src/service/strategy/late-session-engine';
import { LateSessionService, chinaClock, type LateDataProvider } from '../src/service/strategy/late-session-service';

const settings = { ...DEFAULT_LATE_SESSION_SETTINGS, topN: 1 };
const directories: string[] = [];
afterEach(() => {
  directories.splice(0).forEach((directory) => rmSync(directory, { force: true, recursive: true }));
});
const temp = (): string => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'late-session-test-'));
  directories.push(directory);
  return directory;
};
function fixture() {
  const data = createLateReplayExample();
  const stock = data.stocks[0]!,
    day = stock.days[0]!,
    benchmark = data.benchmark[0]!;
  const evaluate = (at = '14:32') => evaluateLateSession(stock.symbol, stock.name, day, benchmark, at, settings);
  return { data, stock, day, benchmark, evaluate };
}

describe('late-session screenshot rules', () => {
  it('confirms all rules only after the afternoon breakout, VWAP retest and bounce', () => {
    const { evaluate } = fixture();
    expect(evaluate('14:30').qualified).toBe(false);
    expect(evaluate('14:31').qualified).toBe(false);
    const result = evaluate();
    expect(result.checks.filter((check) => check.status !== 'pass')).toEqual([]);
    expect(result.qualified).toBe(true);
    expect(result.checks.find((check) => check.id === 'breakout')?.detail).toContain('14:32 确认');
  });
  it('uses inclusive 3–5% gains but strict volume ratio, turnover and market-cap bounds', () => {
    const { day, evaluate } = fixture();
    for (const price of [103, 105]) {
      day.points.find((point) => point.time === '14:32')!.price = price;
      expect(evaluate().checks.find((check) => check.id === 'gain')?.status).toBe('pass');
    }
    const fact = day.facts.find((item) => item.time === '14:32')!;
    fact.volumeRatio = 1;
    fact.turnoverRate = 5;
    fact.marketCap = 50e8;
    expect(
      evaluate()
        .checks.filter((check) => ['ratio', 'turnover', 'cap'].includes(check.id))
        .every((check) => check.status === 'fail'),
    ).toBe(true);
    fact.turnoverRate = 10;
    fact.marketCap = 200e8;
    expect(
      evaluate()
        .checks.filter((check) => ['turnover', 'cap'].includes(check.id))
        .every((check) => check.status === 'fail'),
    ).toBe(true);
  });
  it('does not let later prices, benchmarks or fact snapshots affect an earlier decision', () => {
    const { day, benchmark, evaluate } = fixture();
    const before = evaluate();
    day.points
      .filter((point) => point.time > '14:32')
      .forEach((point) => {
        point.price *= 5;
        point.average = 999;
        point.volume = 1e8;
      });
    benchmark.points
      .filter((point) => point.time > '14:32')
      .forEach((point) => {
        point.price = 900;
      });
    day.facts
      .filter((fact) => fact.time > '14:32')
      .forEach((fact) => {
        fact.marketCap = 1;
        fact.turnoverRate = 99;
      });
    expect(evaluate()).toEqual(before);
  });
  it('uses completed 10-minute closes and requires a newly positive MA5 slope', () => {
    const { day, evaluate } = fixture();
    const before = evaluate('14:39').checks.find((check) => check.id === 'ten-ma');
    day.points.find((point) => point.time === '14:39')!.price = 500;
    expect(evaluate('14:39').checks.find((check) => check.id === 'ten-ma')).toEqual(before);
    day.points.find((point) => point.time === '14:20')!.price = 104;
    expect(evaluate().checks.find((check) => check.id === 'ten-ma')?.status).toBe('fail');
  });
  it('does not substitute a mean or treat missing/stale metrics as a failed financial condition', () => {
    const { day, evaluate } = fixture();
    day.points[10]!.average = null;
    day.facts = day.facts.filter((fact) => fact.time < '14:29');
    const result = evaluate();
    expect(result.qualified).toBe(false);
    expect(result.checks.find((check) => check.id === 'vwap')?.status).toBe('missing');
    expect(result.checks.find((check) => check.id === 'ratio')?.status).toBe('missing');
    day.points.splice(20, 1);
    expect(evaluate().checks.find((check) => check.id === 'coverage')?.status).toBe('missing');
  });
  it('requires matching benchmark dates, intraday strength and first-red definition', () => {
    const { day, benchmark, evaluate } = fixture();
    day.history.at(-1)!.open = 99;
    expect(evaluate().checks.find((check) => check.id === 'first-red')?.status).toBe('fail');
    benchmark.points[20]!.price = 105;
    expect(evaluate().checks.find((check) => check.id === 'relative')?.status).toBe('fail');
    benchmark.date = '2026-09-02';
    expect(evaluate().checks.find((check) => check.id === 'relative')?.status).toBe('missing');
  });
  it('enforces the entry window and uses current cumulative volume rather than projecting close volume', () => {
    const { day, evaluate } = fixture();
    expect(evaluate('14:29').checks.find((check) => check.id === 'session')?.status).toBe('fail');
    expect(evaluate('15:00').qualified).toBe(false);
    day.history.at(-1)!.volume = 23900;
    expect(evaluate().checks.find((check) => check.id === 'volume')?.status).toBe('fail');
  });
});

describe('minute replay execution and accounting', () => {
  it('executes on the next minute, observes T+1, and exits after a peak rather than at that peak', () => {
    const { data } = fixture();
    const result = runLateBacktest(data, settings);
    expect(result.trades).toHaveLength(2);
    const [buy, sell] = result.trades;
    expect(buy).toMatchObject({ date: '2026-09-03', signalTime: '2026-09-03 14:32', time: '14:33', side: 'buy' });
    expect(sell).toMatchObject({
      date: '2026-09-04',
      signalTime: '2026-09-04 09:33',
      time: '09:34',
      side: 'sell',
      reason: '次日冲高回撤退出',
    });
    expect(sell!.price).toBeLessThan(106);
    expect(buy!.quantity % 100).toBe(0);
    expect(result.curve.every((point) => point.cash >= 0)).toBe(true);
    expect(result.fees).toBeCloseTo(
      result.trades.reduce((sum, trade) => sum + trade.fees, 0),
      2,
    );
    expect(sell!.pnl).toBeCloseTo(sell!.amount - sell!.fees - buy!.amount - buy!.fees, 2);
    expect(result.finalEquity).toBeCloseTo(settings.initialCapital + sell!.pnl!, 2);
    expect(result.warnings[0]).toContain('模拟示例');
  });
  it('generates the deadline instruction one minute before the configured exit time', () => {
    const { data } = fixture();
    const result = runLateBacktest(data, { ...settings, stopLossPercent: 20, takeProfitPercent: 30, trailingPercent: 10 });
    expect(result.trades[1]).toMatchObject({ time: '10:30', signalTime: '2026-09-04 10:29', reason: '次日限时退出' });
  });
  it('carries an exit instruction past limit-down and zero-volume minutes', () => {
    const { data, stock } = fixture();
    const points = stock.days[1]!.points;
    points[0]!.price = 99;
    points[1]!.price = 93;
    points[2]!.volume = 0;
    const result = runLateBacktest(data, settings);
    expect(result.trades[1]?.time).toBe('09:34');
    expect(result.skippedOrders).toBe(2);
  });
  it('blocks buying limit-up and keeps last-day positions marked to market', () => {
    const { data, day } = fixture();
    day.points.find((point) => point.time === '14:33')!.price = 110;
    const result = runLateBacktest(data, settings);
    expect(result.trades.some((trade) => trade.side === 'buy' && trade.time === '14:33')).toBe(false);
    const fresh = fixture().data;
    fresh.stocks[0]!.days[1]!.points.forEach((point) => {
      point.volume = 0;
    });
    const held = runLateBacktest(fresh, settings);
    expect(held.openPositions).toBe(1);
    expect(held.closedTrades).toBe(0);
    expect(held.winRatePercent).toBeNull();
  });
  it('rejects incomplete sessions, absent historical facts and corporate-action discontinuities', () => {
    const { data, day, stock } = fixture();
    day.facts = [];
    expect(() => validateLateReplay(data)).toThrow('当时');
    const other = fixture();
    other.day.points.pop();
    expect(() => validateLateReplay(other.data)).toThrow('完整分钟');
    const split = fixture();
    split.stock.days[1]!.prevClose /= 2;
    expect(() => validateLateReplay(split.data)).toThrow('口径');
    stock.days[1]!.date = '2026-09-05';
    expect(() => validateLateReplay(data)).toThrow('交易日');
  });
});

describe('late-session storage, schemas and live scan boundaries', () => {
  it('validates time, bounds, example data and China date conversion', () => {
    expect(lateReplayDataSchema.safeParse(createLateReplayExample()).success).toBe(true);
    expect(lateSessionSettingsSchema.safeParse({ ...settings, entryStart: '14:99' }).success).toBe(false);
    expect(lateSessionSettingsSchema.safeParse({ ...settings, minGain: 6 }).success).toBe(false);
    expect(lateSessionSettingsSchema.safeParse({ ...settings, entryEnd: '14:57' }).success).toBe(false);
    expect(chinaClock(new Date('2026-09-03T06:32:00Z'))).toEqual({ date: '2026-09-03', time: '14:32' });
  });
  it('persists settings and replay results without changing an existing dataset on bad import', () => {
    const directory = temp();
    const service = new LateSessionService(directory);
    service.saveSettings(settings);
    expect(() => service.backtest()).toThrow('先导入');
    service.importData(createLateReplayExample());
    const file = path.join(directory, 'late-session/state-v1.json');
    const before = readFileSync(file, 'utf8');
    expect(() => service.importData({ version: 1 })).toThrow();
    expect(readFileSync(file, 'utf8')).toBe(before);
    const result = service.backtest();
    expect(new LateSessionService(directory).getState().lastBacktest).toEqual(result);
    expect(service.getState()).not.toHaveProperty('replayData');
  });
  it('keeps successful scan rows, exposes failures and never labels stale sessions as live candidates', async () => {
    const { day, benchmark } = fixture();
    const provider: LateDataProvider = {
      benchmark: vi.fn().mockResolvedValue(benchmark),
      stock: vi
        .fn()
        .mockImplementation((symbol: string) =>
          symbol === '600001' ? Promise.reject(new Error('报价缺失')) : Promise.resolve({ name: '测试股票', day }),
        ),
    };
    const service = new LateSessionService(temp(), provider, () => new Date('2026-09-03T06:32:00Z'));
    const result = await service.scan({ symbols: ['600000', '600001'] });
    expect(result.rows[0]?.qualified).toBe(true);
    expect(result.rows[1]?.checks[0]).toMatchObject({ status: 'missing', detail: '报价缺失' });
    const closed = new LateSessionService(temp(), provider, () => new Date('2026-09-06T06:32:00Z'));
    expect((await closed.scan({ symbols: ['600000'] })).rows[0]?.qualified).toBe(false);
  });
});
