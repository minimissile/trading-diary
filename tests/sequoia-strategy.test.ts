import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateStock, rankStocks, runStockBacktest } from '../src/service/strategy/strategy-engine';
import { StrategyDataProvider } from '../src/service/strategy/strategy-data';
import { StockStrategyService } from '../src/service/strategy/strategy-service';
import { DEFAULT_STOCK_STRATEGY_SETTINGS, STOCK_STRATEGIES } from '../src/shared/strategy/catalog';
import type { StockStrategySettings, StrategyBar, StrategySeries } from '../src/shared/strategy/types';
import { serviceRequestSchema } from '../src/shared/service.schemas';

const signalIndex = 70;
const newStrategies = ['ma-volume', 'high-tight-flag'] as const;
type NewStrategy = (typeof newStrategies)[number];

function prices(bar: StrategyBar, close: number, high = close + 0.05, low = close - 0.05): void {
  Object.assign(bar, { open: close, close, high, low, rawOpen: close, rawClose: close });
}

function fixture(strategyId: NewStrategy, symbol = '600036'): StrategySeries {
  const date = new Date('2025-01-02T00:00:00Z');
  const bars: StrategyBar[] = Array.from({ length: 100 }, () => {
    while ([0, 6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
    const bar = {
      date: date.toISOString().slice(0, 10),
      open: 10,
      close: 10,
      high: 10.05,
      low: 9.95,
      rawOpen: 10,
      rawClose: 10,
      volume: 1000,
    };
    date.setUTCDate(date.getUTCDate() + 1);
    return bar;
  });
  if (strategyId === 'ma-volume') {
    bars.slice(50, 65).forEach((bar) => prices(bar, 10.2));
    bars.slice(signalIndex).forEach((bar) => prices(bar, 11));
    bars[signalIndex]!.volume = 2000;
  } else {
    bars
      .slice(31, 61)
      .forEach((bar, index) => prices(bar, 10.5 + (index * 9) / 29, 11 + (index * 9) / 29, 10 + (index * 9) / 29));
    bars.slice(61).forEach((bar) => prices(bar, 19, 19.5, 18.5));
    bars[signalIndex]!.volume = 500;
  }
  return { symbol, name: `测试${symbol}`, bars };
}

function settings(strategyId: StockStrategySettings['strategyId']): StockStrategySettings {
  return { ...DEFAULT_STOCK_STRATEGY_SETTINGS, strategyId, poolId: 'custom', symbols: ['600036'], topN: 2 };
}

function candidate(stock: StrategySeries, strategyId: NewStrategy) {
  return evaluateStock(stock, stock.bars[signalIndex]!.date, settings(strategyId));
}

afterEach(() => vi.useRealTimers());

describe('Sequoia-X moving-average crossover', () => {
  it('requires a fresh crossover and preserves the separate volume-ratio and raw-price conventions', () => {
    const stock = fixture('ma-volume');
    stock.bars[signalIndex]!.rawClose = 22;
    const result = candidate(stock, 'ma-volume');
    expect(result).not.toBeNull();
    expect(result!.score).toBeCloseTo(2000 / 1050);
    expect(result!.volumeRatio).toBe(2);
    expect(result!.referencePrice).toBe(22);
    expect(result!.reasons.join()).toContain('含当日');
    expect(evaluateStock(stock, stock.bars[signalIndex + 1]!.date, settings('ma-volume'))).toBeNull();
  });

  it('uses the inclusive 20-day volume average and a strict 1.5 threshold', () => {
    const stock = fixture('ma-volume');
    // This exceeds 1.5 times the previous average, but not the inclusive average.
    stock.bars[signalIndex]!.volume = 1501;
    expect(candidate(stock, 'ma-volume')).toBeNull();
    stock.bars.slice(50, 70).forEach((bar) => (bar.volume = 37));
    stock.bars[signalIndex]!.volume = 57; // Inclusive average is exactly 38.
    expect(candidate(stock, 'ma-volume')).toBeNull();
    stock.bars[signalIndex]!.volume = 57.01;
    expect(candidate(stock, 'ma-volume')).not.toBeNull();
  });

  it('rejects equal moving averages on either side of the crossover', () => {
    const stock = fixture('ma-volume');
    stock.bars.slice(50, 70).forEach((bar) => prices(bar, 10));
    expect(candidate(stock, 'ma-volume')).toBeNull();
    stock.bars.slice(50, 65).forEach((bar) => prices(bar, 13));
    prices(stock.bars[signalIndex]!, 24); // Current MA5 and MA20 both equal 12.8.
    expect(candidate(stock, 'ma-volume')).toBeNull();
    prices(stock.bars[signalIndex]!, 25);
    expect(candidate(stock, 'ma-volume')).not.toBeNull();
  });
});

describe('Sequoia-X high tight flag', () => {
  it('finds high-level consolidation without requiring a breakout', () => {
    const stock = fixture('high-tight-flag');
    const result = candidate(stock, 'high-tight-flag');
    expect(result).not.toBeNull();
    expect(result!.score).toBeCloseTo(100 - (19.5 / 18.5 - 1) * 100);
    expect(result!.volumeRatio).toBe(0.5);
    expect(result!.reasons.join()).toContain('未要求突破');
    expect(stock.bars[signalIndex]!.close).toBeLessThan(stock.bars[60]!.high);
  });

  it('uses the previous 20 volumes and excludes equality at the shrink threshold', () => {
    const stock = fixture('high-tight-flag');
    stock.bars[signalIndex]!.volume = 600;
    expect(candidate(stock, 'high-tight-flag')).toBeNull();
    // Including today would reduce the mean and incorrectly reject this bar.
    stock.bars[signalIndex]!.volume = 599;
    expect(candidate(stock, 'high-tight-flag')).not.toBeNull();
  });

  it('requires a 40-day range strictly above 1.6', () => {
    const stock = fixture('high-tight-flag');
    stock.bars.slice(31, 60).forEach((bar) => prices(bar, 14, 14.5, 13));
    stock.bars[31]!.low = 12.5; // Peak 20 / low 12.5 = 1.6.
    expect(candidate(stock, 'high-tight-flag')).toBeNull();
    stock.bars[31]!.low = 12.49;
    expect(candidate(stock, 'high-tight-flag')).not.toBeNull();
  });

  it('requires a 10-day range strictly below 1.15', () => {
    const stock = fixture('high-tight-flag');
    prices(stock.bars[60]!, 24.5, 25, 24);
    stock.bars.slice(61, 71).forEach((bar) => prices(bar, 21, 23, 20));
    expect(candidate(stock, 'high-tight-flag')).toBeNull();
    stock.bars.slice(61, 71).forEach((bar) => (bar.high = 22.99));
    expect(candidate(stock, 'high-tight-flag')).not.toBeNull();
  });

  it('accepts the 80% support boundary but rejects a lower consolidation', () => {
    const stock = fixture('high-tight-flag');
    prices(stock.bars[60]!, 24.5, 25, 24);
    stock.bars.slice(61, 71).forEach((bar) => prices(bar, 20.5, 21, 20));
    expect(candidate(stock, 'high-tight-flag')).not.toBeNull();
    stock.bars[signalIndex]!.low = 19.99;
    expect(candidate(stock, 'high-tight-flag')).toBeNull();
  });

  it('includes today in the price windows and excludes bars older than 40 sessions', () => {
    const stock = fixture('high-tight-flag');
    stock.bars[30]!.high = 100;
    stock.bars[30]!.low = 1;
    expect(candidate(stock, 'high-tight-flag')).not.toBeNull();
    stock.bars[signalIndex]!.high = 30;
    expect(candidate(stock, 'high-tight-flag')).toBeNull();
  });
});

describe.each(newStrategies)('%s integration', (strategyId) => {
  it('keeps earlier signals independent of future bars and does not mutate input data', () => {
    const stock = fixture(strategyId);
    const untouched = structuredClone(stock);
    const before = candidate(stock, strategyId);
    expect(before).not.toBeNull();
    expect(stock).toEqual(untouched);
    stock.bars.slice(signalIndex + 1).forEach((bar) => {
      prices(bar, 1000, 2000, 1);
      bar.volume = 1e9;
    });
    expect(candidate(stock, strategyId)).toEqual(before);
  });

  it('retains the shared warmup, signal-date, ST and trading-volume filters', () => {
    const stock = fixture(strategyId);
    const date = stock.bars[signalIndex]!.date;
    expect(evaluateStock({ ...stock, bars: stock.bars.slice(11, 71) }, date, settings(strategyId))).toBeNull();
    expect(evaluateStock({ ...stock, bars: stock.bars.slice(0, 70) }, date, settings(strategyId))).toBeNull();
    expect(evaluateStock({ ...stock, name: '*ST测试' }, date, settings(strategyId))).toBeNull();
    stock.bars[signalIndex]!.volume = 0;
    expect(candidate(stock, strategyId)).toBeNull();
  });

  it('ranks by the documented score with stable code tie-breaking and Top N', () => {
    const first = fixture(strategyId);
    const tied = fixture(strategyId, '000333');
    const stronger = fixture(strategyId, '600519');
    if (strategyId === 'ma-volume') stronger.bars[signalIndex]!.volume = 3000;
    else stronger.bars.slice(61, 71).forEach((bar) => prices(bar, 19, 19.1, 18.9));
    const result = rankStocks([first, stronger, tied], first.bars[signalIndex]!.date, settings(strategyId));
    expect(result.map((row) => row.symbol)).toEqual(['600519', '000333']);
    expect(result.map((row) => row.rank)).toEqual([1, 2]);
    expect(result[0]!.score).toBeGreaterThan(result[1]!.score);
  });

  it('enters on the next session, respects blocked opens and retains the existing exit rules', () => {
    const stock = fixture(strategyId);
    const benchmark = fixture(strategyId, '000300');
    const input = {
      settings: { ...settings(strategyId), holdingDays: 1 },
      startDate: stock.bars[signalIndex]!.date,
      endDate: stock.bars[signalIndex + 3]!.date,
    };
    const report = runStockBacktest([stock], benchmark, input);
    const [buy, sell] = report.trades;
    expect(buy).toMatchObject({ side: 'buy', signalDate: stock.bars[70]!.date, date: stock.bars[71]!.date });
    expect(sell).toMatchObject({
      side: 'sell',
      signalDate: stock.bars[71]!.date,
      date: stock.bars[72]!.date,
      reason: '达到持有期限',
    });
    expect(buy!.quantity % 100).toBe(0);
    expect(report.curve.every((point) => point.cash >= 0)).toBe(true);
    stock.bars[71]!.open = stock.bars[70]!.close * 1.1;
    stock.bars[71]!.rawOpen = stock.bars[71]!.open;
    expect(
      runStockBacktest([stock], benchmark, input).trades.some(
        (trade) => trade.side === 'buy' && trade.date === stock.bars[71]!.date,
      ),
    ).toBe(false);
  });

  it('is available through the existing catalog and IPC contracts', () => {
    expect(STOCK_STRATEGIES.find((item) => item.id === strategyId)?.rules.length).toBeGreaterThan(0);
    const stock = fixture(strategyId);
    const id = '00000000-0000-4000-8000-000000000001';
    expect(serviceRequestSchema.safeParse({ id, method: 'stockStrategy.save', params: settings(strategyId) }).success).toBe(true);
    expect(
      serviceRequestSchema.safeParse({ id, method: 'stockStrategy.screen', params: { settings: settings(strategyId) } }).success,
    ).toBe(true);
    expect(
      serviceRequestSchema.safeParse({
        id,
        method: 'stockStrategy.backtest',
        params: { settings: settings(strategyId), startDate: stock.bars[70]!.date, endDate: stock.bars[73]!.date },
      }).success,
    ).toBe(true);
  });

  it('preserves old history and platform provenance while persisting new screens and backtests', async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'sequoia-strategy-test-'));
    const stock = fixture(strategyId);
    class FixtureProvider extends StrategyDataProvider {
      override load(symbol: string, endDate: string): Promise<StrategySeries> {
        const series = fixture(strategyId, symbol);
        return Promise.resolve({ ...series, bars: series.bars.filter((bar) => bar.date <= endDate) });
      }
    }
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${stock.bars[70]!.date}T08:00:00Z`));
    try {
      const service = new StockStrategyService(directory, () => [], new FixtureProvider());
      const oldSettings = settings('momentum');
      service.saveSettings(oldSettings);
      const oldScreen = await service.screen({ settings: oldSettings });
      const next: StockStrategySettings = {
        ...settings(strategyId),
        selectionSource: {
          platform: 'eastmoney',
          query: '沪深 A 股',
          queriedAt: new Date().toISOString(),
          snapshotId: '00000000-0000-4000-8000-000000000001',
        },
      };
      service.saveSettings(next);
      const screen = await service.screen({ settings: next });
      expect(screen.candidates).toHaveLength(1);
      expect(screen.settings.selectionSource).toEqual(next.selectionSource);
      expect(screen.signalDate).toBe(stock.bars[70]!.date);
      expect(screen.exclusions).toEqual([]);
      vi.setSystemTime(new Date(`${stock.bars[73]!.date}T08:00:00Z`));
      const report = await service.backtest({ settings: next, startDate: stock.bars[70]!.date, endDate: stock.bars[73]!.date });
      expect(report.trades[0]?.date).toBe(stock.bars[71]!.date);
      expect(report.warnings.join()).toContain('前视偏差');
      const restored = new StockStrategyService(directory, () => [], new FixtureProvider()).getState();
      expect(restored.settings).toEqual(next);
      expect(restored.screens).toEqual([screen, oldScreen]);
      expect(restored.lastBacktest).toEqual(report);
      expect(readdirSync(directory)).toEqual(['stock-strategy']);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

it('keeps the default and original strategy order, and rejects unknown strategy IDs', () => {
  expect(DEFAULT_STOCK_STRATEGY_SETTINGS.strategyId).toBe('momentum');
  expect(STOCK_STRATEGIES.slice(0, 3).map((item) => item.id)).toEqual(['momentum', 'breakout', 'pullback']);
  expect(
    serviceRequestSchema.safeParse({
      id: '00000000-0000-4000-8000-000000000001',
      method: 'stockStrategy.save',
      params: { ...settings('momentum'), strategyId: 'unknown' },
    }).success,
  ).toBe(false);
});
