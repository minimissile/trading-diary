/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method -- Async source test doubles and spy assertions. */
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import AdmZip from 'adm-zip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketCacheService } from '../src/service/market-cache/cache-service';
import { MarketCacheDatabase } from '../src/service/market-cache/database';
import { cacheBoard, PublicCacheDataSource } from '../src/service/market-cache/data-source';
import { cacheWindow, overlapChanged } from '../src/service/market-cache/window';
import { AppDatabase } from '../src/service/database/database';
import { BackupService } from '../src/service/backup/backup-service';
import { DEFAULT_STOCK_STRATEGY_SETTINGS } from '../src/shared/strategy/catalog';
import { marketCacheCommandSchema } from '../src/shared/market-cache/contracts';
import type { CacheBacktestInput, CacheDataSource, CacheInstrument, CacheJob } from '../src/shared/market-cache/types';
import type { StrategyBar } from '../src/shared/strategy/types';

function bars(start = '2024-09-02', end = '2026-09-04'): StrategyBar[] {
  const result: StrategyBar[] = [];
  const date = new Date(`${start}T00:00:00Z`);
  while (date.toISOString().slice(0, 10) <= end) {
    if (![0, 6].includes(date.getUTCDay())) {
      const close = 10 + result.length * 0.01;
      result.push({
        date: date.toISOString().slice(0, 10),
        open: close - 0.01,
        high: close + 0.05,
        low: close - 0.05,
        close,
        rawOpen: close - 0.01,
        rawClose: close,
        volume: 1000,
      });
    }
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return result;
}
const universe: CacheInstrument[] = [
  { symbol: '600036', name: '测试沪股', board: 'sh-main' },
  { symbol: '000333', name: '测试深股', board: 'sz-main' },
  { symbol: '300750', name: '测试创业板', board: 'chinext' },
];
function sourceFixture(): CacheDataSource & {
  getUniverse: ReturnType<typeof vi.fn<CacheDataSource['getUniverse']>>;
  getSeries: ReturnType<typeof vi.fn<CacheDataSource['getSeries']>>;
} {
  return {
    getUniverse: vi.fn(async () => structuredClone(universe)),
    getSeries: vi.fn(async (symbol, end, signal, start = '') => {
      signal.throwIfAborted();
      return { symbol, name: symbol, bars: bars().filter((bar) => bar.date >= start && bar.date <= end) };
    }),
  };
}
const directories: string[] = [];
const services: MarketCacheService[] = [];
function directory(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'td-market-cache-test-'));
  directories.push(dir);
  return dir;
}
function service(dir = directory(), source: CacheDataSource = sourceFixture()): MarketCacheService {
  const item = new MarketCacheService(dir, source, 0);
  services.push(item);
  return item;
}
async function sync(item: MarketCacheService): Promise<void> {
  item.execute({ method: 'sync', params: {} });
  await item.whenIdle();
}
async function scan(item: MarketCacheService): Promise<void> {
  item.execute({ method: 'scan', params: { strategyId: 'momentum', topN: 60 } });
  await item.whenIdle();
}
function backtestInput(item: MarketCacheService): CacheBacktestInput {
  const state = item.getState();
  return {
    scanId: state.lastScan!.id,
    settings: {
      ...DEFAULT_STOCK_STRATEGY_SETTINGS,
      strategyId: state.lastScan!.input.strategyId,
      poolId: 'custom',
      symbols: state.lastScan!.candidates.map((row) => row.symbol),
    },
    startDate: state.window!.researchStart,
    endDate: state.window!.endDate,
  };
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-06T08:00:00Z'));
});
afterEach(async () => {
  for (const item of services.splice(0)) await item.close();
  vi.useRealTimers();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('calendar retention and market scope', () => {
  it('keeps one calendar year and exactly 61 earlier benchmark sessions, excluding future bars', () => {
    const calendar = bars();
    const window = cacheWindow(calendar, '2026-09-03');
    expect(window.endDate).toBe('2026-09-03');
    expect(window.researchStart).toBe('2025-09-03');
    expect(calendar.filter((bar) => bar.date >= window.startDate && bar.date < window.researchStart)).toHaveLength(61);
  });
  it('uses the first available session after an anniversary and clamps leap-day anniversaries', () => {
    expect(cacheWindow(bars('2022-01-03', '2024-02-29'), '2024-02-29').researchStart).toBe('2023-02-28');
    expect(cacheWindow(bars('2022-01-03', '2024-09-02'), '2024-09-02').researchStart).toBe('2023-09-04');
  });
  it('refuses short, duplicate or reversed calendars', () => {
    expect(() => cacheWindow(bars().slice(-280), '2026-09-04')).toThrow('不足');
    expect(() => cacheWindow([...bars(), bars().at(-1)!], '2026-09-04')).toThrow('顺序');
    expect(() => cacheWindow(bars().reverse(), '2026-09-04')).toThrow('顺序');
  });
  it.each([
    ['600036', 'sh-main'],
    ['601318', 'sh-main'],
    ['603000', 'sh-main'],
    ['605599', 'sh-main'],
    ['000001', 'sz-main'],
    ['001234', 'sz-main'],
    ['002100', 'sz-main'],
    ['003001', 'sz-main'],
    ['300750', 'chinext'],
    ['301001', 'chinext'],
    ['302132', 'chinext'],
    ['688001', null],
    ['920001', null],
    ['510300', null],
    ['900901', null],
    ['200001', null],
    ['000300.SH', null],
  ])('classifies %s without double-counting Shenzhen and ChiNext', (symbol, board) => {
    expect(cacheBoard(symbol)).toBe(board);
  });
  it('detects corporate-action rebasing, missing overlap and unchanged increments', () => {
    const cached = bars().slice(-10);
    expect(overlapChanged(cached, structuredClone(cached.slice(-5)))).toBe(false);
    const changed = structuredClone(cached.slice(-5));
    changed[0]!.close -= 1;
    expect(overlapChanged(cached, changed)).toBe(true);
    expect(
      overlapChanged(
        cached,
        cached.filter((_, i) => i !== 8),
      ),
    ).toBe(true);
    expect(overlapChanged(cached, bars().slice(0, 3))).toBe(true);
  });
});

describe('public source completeness', () => {
  const response = (value: unknown): Response => new Response(JSON.stringify(value), { status: 200 });
  const rows = Array.from({ length: 201 }, (_, i) => ({ f2: 10, f12: String(600000 + i), f13: 1, f14: `测试${i}` }));
  it('fetches every page and rejects truncated, duplicate, changed and out-of-scope rosters', async () => {
    const request = vi.fn(async (url: string | URL) => {
      const page = Number(new URL(url).searchParams.get('pn'));
      return response({ rc: 0, data: { total: rows.length, diff: rows.slice((page - 1) * 100, page * 100) } });
    });
    expect(await new PublicCacheDataSource(request).getUniverse(new AbortController().signal)).toHaveLength(201);
    expect(request).toHaveBeenCalledTimes(3);
    for (const diff of [
      rows.slice(0, 99),
      [...rows.slice(0, 99), rows[0]],
      [...rows.slice(0, 99), { f12: '688001', f13: 1, f14: '科创板' }],
    ]) {
      await expect(
        new PublicCacheDataSource(async () => response({ rc: 0, data: { total: 201, diff } })).getUniverse(
          new AbortController().signal,
        ),
      ).rejects.toThrow();
    }
    let page = 0;
    await expect(
      new PublicCacheDataSource(async () =>
        response({ rc: 0, data: { total: ++page === 1 ? 201 : 202, diff: rows.slice(0, 100) } }),
      ).getUniverse(new AbortController().signal),
    ).rejects.toThrow('分页期间');
  });
  it('aligns raw/adjusted dates, supports incremental ranges, and rejects missing qfq', async () => {
    const raw = [
      ['2026-09-03', '10', '11', '12', '9', '100'],
      ['2026-09-04', '11', '12', '13', '10', '200'],
    ];
    const adjusted = raw.map((row) => [row[0], ...row.slice(1, 5).map((n) => String(Number(n) / 2)), row[5]]);
    const request = vi.fn(async (url: string | URL) =>
      response({
        code: 0,
        data: { sh600036: new URL(url).searchParams.get('param')!.endsWith('qfq') ? { qfqday: adjusted } : { day: raw } },
      }),
    );
    const result = await new PublicCacheDataSource(request).getSeries(
      '600036',
      '2026-09-04',
      new AbortController().signal,
      '2026-09-03',
    );
    expect(result.bars[0]).toMatchObject({ rawClose: 11, close: 5.5, volume: 100 });
    expect(
      request.mock.calls.every(([url]) => new URL(url).searchParams.get('param')!.includes('day,2026-09-03,2026-09-04,640,')),
    ).toBe(true);
    adjusted[0]![0] = '2026-09-02';
    await expect(
      new PublicCacheDataSource(request).getSeries('600036', '2026-09-04', new AbortController().signal),
    ).rejects.toThrow('不对齐');
    await expect(
      new PublicCacheDataSource(async () => response({ code: 0, data: { sh600036: { day: raw } } })).getSeries(
        '600036',
        '2026-09-04',
        new AbortController().signal,
      ),
    ).rejects.toThrow('不完整');
  });
  it('finishes all pages before downloading only stocks strictly between 2 and 20 yuan', async () => {
    const pricedRows = rows.map((row, i) => ({
      ...row,
      f2:
        ({ 100: 2, 101: 20, 102: 2.01, 103: 19.99, 104: null, 105: '-', 106: '10', 107: 0 } as Record<number, unknown>)[i] ??
        (i === 104 ? null : 30),
    }));
    const request = vi.fn(async (url: string | URL) => {
      const query = new URL(url).searchParams;
      expect(query.get('fields')?.split(',')).toContain('f2');
      expect(query.get('fltt')).toBe('2');
      const page = Number(query.get('pn'));
      return response({ rc: 0, data: { total: pricedRows.length, diff: pricedRows.slice((page - 1) * 100, page * 100) } });
    });
    const publicSource = new PublicCacheDataSource(request);
    const fixture = sourceFixture();
    const item = service(directory(), { getUniverse: publicSource.getUniverse.bind(publicSource), getSeries: fixture.getSeries });
    await sync(item);
    expect(item.getState()).toMatchObject({ instrumentCount: 2, job: { status: 'completed' } });
    expect(request).toHaveBeenCalledTimes(3);
    expect(fixture.getSeries.mock.calls.map(([symbol]) => symbol).sort()).toEqual(['000300', '600102', '600103']);
  });
  it('still rejects duplicate codes when every quoted price is outside the range', async () => {
    const duplicate = { ...rows[0], f2: 30 };
    await expect(
      new PublicCacheDataSource(async () => response({ rc: 0, data: { total: 2, diff: [duplicate, duplicate] } })).getUniverse(
        new AbortController().signal,
      ),
    ).rejects.toThrow('重复分页');
  });
  it('honors cancellation without making any HTTP request', async () => {
    const request = vi.fn();
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    await expect(new PublicCacheDataSource(request).getUniverse(controller.signal)).rejects.toThrow('stop');
    expect(request).not.toHaveBeenCalled();
  });
});

describe('independent database and recovery', () => {
  it('syncs, scans, backtests and clears while original files stay byte-for-byte unchanged', async () => {
    const dir = directory();
    const originals = ['database/app.sqlite', 'database/app.sqlite-wal', 'stock-strategy/state-v1.json', 'settings/llm.json'];
    for (const file of originals) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), `existing ${file}`);
    }
    const source = sourceFixture();
    const item = service(dir, source);
    expect(item.getState().window).toBeNull();
    expect(source.getUniverse).not.toHaveBeenCalled();
    await sync(item);
    const state = item.getState();
    expect(state.job?.status).toBe('completed');
    expect(state.readyCount).toBe(3);
    expect(state.boards).toEqual({ 'sh-main': 1, 'sz-main': 1, chinext: 1 });
    expect(state.barCount).toBe(bars().filter((bar) => bar.date >= state.window!.startDate).length * 3);
    await scan(item);
    expect(item.getState().lastScan?.matchedCount).toBe(3);
    const calls = source.getSeries.mock.calls.length;
    item.execute({ method: 'backtest', params: backtestInput(item) });
    await item.whenIdle();
    const report = item.getState().lastBacktest!;
    expect(report.curve[0]?.date).toBe(state.window!.researchStart);
    expect(report.trades.length).toBeGreaterThan(0);
    expect(report.trades.every((trade) => trade.date >= state.window!.researchStart)).toBe(true);
    expect(report.warnings[0]).toContain('前视');
    expect(source.getSeries).toHaveBeenCalledTimes(calls);
    item.execute({ method: 'clear', params: {} });
    expect(item.getState()).toMatchObject({ window: null, barCount: 0, instrumentCount: 0, lastScan: null, lastBacktest: null });
    for (const file of originals) expect(readFileSync(path.join(dir, file), 'utf8')).toBe(`existing ${file}`);
    expect(readdirSync(path.join(dir, 'market-cache/v1')).every((file) => file.startsWith('daily.sqlite'))).toBe(true);
  });
  it('rolls back a bad replacement and refuses a foreign SQLite file without modifying it', () => {
    const dir = directory();
    const db = new MarketCacheDatabase(dir);
    const window = cacheWindow(bars(), '2026-09-04');
    db.setUniverse(universe);
    db.setWindow(window, { symbol: '000300', name: '指数', bars: bars() });
    db.saveSeries({ symbol: '600036', name: '测试', bars: bars() }, window, true);
    const previous = db.getSeries('600036');
    const invalid = structuredClone(previous);
    invalid.bars[10]!.close = NaN;
    expect(() => db.saveSeries(invalid, window, true)).toThrow();
    expect(db.getSeries('600036')).toEqual(previous);
    db.close();
    const foreignDir = directory();
    const file = path.join(foreignDir, 'market-cache/v1/daily.sqlite');
    mkdirSync(path.dirname(file), { recursive: true });
    const foreign = new DatabaseSync(file);
    foreign.exec("CREATE TABLE user_data (value TEXT); INSERT INTO user_data VALUES ('keep');");
    foreign.close();
    const before = readFileSync(file);
    expect(() => new MarketCacheDatabase(foreignDir)).toThrow('不兼容');
    expect(readFileSync(file)).toEqual(before);
  });
  it('does not add cache artifacts to the original transaction backup', () => {
    const dir = directory();
    const cache = new MarketCacheDatabase(dir);
    cache.setMeta('fixture', 'isolated');
    cache.close();
    const db = new AppDatabase(path.join(dir, 'database/app.sqlite'));
    try {
      const file = path.join(dir, 'backup.zip');
      new BackupService(dir, db, 'test').exportBackup({ targetPath: file, includeLicense: false });
      const names = new AdmZip(file).getEntries().map((entry) => entry.entryName);
      expect(names).toContain('database/app.sqlite');
      expect(names.some((name) => name.includes('market-cache'))).toBe(false);
    } finally {
      db.close();
    }
  });
  it('recovers a persisted in-progress job without automatically starting network work', () => {
    const dir = directory();
    const db = new MarketCacheDatabase(dir);
    const job: CacheJob = {
      id: 'fixture',
      kind: 'sync',
      status: 'running',
      phase: '同步中',
      completed: 1,
      total: 3,
      failed: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
    };
    db.setMeta('job', job);
    db.close();
    const source = sourceFixture();
    const item = service(dir, source);
    expect(item.getState().job?.status).toBe('interrupted');
    expect(source.getUniverse).not.toHaveBeenCalled();
  });
});

describe('incremental tasks and research guards', () => {
  it('checks signal-day raw prices in old caches, keeps full history and replaces legacy snapshots', async () => {
    const dir = directory();
    const item = service(dir);
    await sync(item);
    await scan(item);
    const previousInput = backtestInput(item);
    const db = new MarketCacheDatabase(dir);
    try {
      db.setMeta('lastScan', { ...item.getState().lastScan, priceFilter: undefined });
      expect(item.getState().lastScan).toBeNull();
      expect(() => item.execute({ method: 'backtest', params: previousInput })).toThrow('价格条件');
      const window = item.getState().window!;
      for (const [i, stock] of universe.entries()) {
        const cached = db.getSeries(stock.symbol);
        cached.bars.at(-1)!.rawClose = [2, 20, 19.99][i]!;
        cached.bars[0]!.rawClose = 30;
        db.saveSeries(cached, window, true);
      }
      await scan(item);
      const scanResult = item.getState().lastScan!;
      expect(scanResult.candidates.map((row) => row.symbol)).toEqual(['300750']);
      expect(scanResult).toMatchObject({ evaluatedCount: 1, excludedCount: 2 });
      expect(scanResult.exclusions.every((row) => row.reason.includes('原始收盘价'))).toBe(true);
      expect(db.getSeries('300750').bars[0]!.rawClose).toBe(30);
      const eligible = db.getSeries('300750');
      eligible.bars.at(-1)!.rawClose = 20;
      db.saveSeries(eligible, window, true);
      await scan(item);
      expect(item.getState()).toMatchObject({
        job: { status: 'completed' },
        lastScan: { evaluatedCount: 0, candidates: [], excludedCount: 3 },
      });
    } finally {
      db.close();
    }
  });
  it('removes only out-of-range cached stocks on the next successful roster sync', async () => {
    const dir = directory();
    const source = sourceFixture();
    const item = service(dir, source);
    await sync(item);
    source.getUniverse.mockResolvedValue([universe[0]!]);
    source.getSeries.mockClear();
    await sync(item);
    expect(item.getState().instrumentCount).toBe(1);
    expect(source.getSeries.mock.calls.map(([symbol]) => symbol)).toEqual(['000300']);
    const db = new MarketCacheDatabase(dir);
    try {
      expect(db.getSeries('000333').bars).toEqual([]);
      expect(db.getSeries('600036').bars.length).toBeGreaterThan(61);
    } finally {
      db.close();
    }
  });
  it('records partial errors and retries only incomplete stocks on the same day', async () => {
    const source = sourceFixture();
    const original = source.getSeries.getMockImplementation()!;
    source.getSeries.mockImplementation(async (...args) => {
      if (args[0] === '300750') throw new Error('fixture offline');
      return original(...args);
    });
    const item = service(directory(), source);
    await sync(item);
    expect(item.getState()).toMatchObject({ readyCount: 2, failedCount: 1, job: { status: 'partial' } });
    await scan(item);
    expect(item.getState().lastScan).toMatchObject({ evaluatedCount: 2, excludedCount: 1 });
    source.getSeries.mockClear().mockImplementation(original);
    await sync(item);
    expect(source.getSeries.mock.calls.map(([symbol]) => symbol)).toEqual(['000300', '300750']);
    expect(item.getState().readyCount).toBe(3);
  });
  it('cancels an in-flight download, rejects conflicting jobs and allows resuming', async () => {
    const source = sourceFixture();
    const original = source.getSeries.getMockImplementation()!;
    source.getSeries.mockImplementation(async (...args) => {
      if (args[0] === '000300') return original(...args);
      return new Promise((_resolve, reject) => {
        args[2].addEventListener('abort', () => reject(new Error('fixture cancelled')), { once: true });
      });
    });
    const item = service(directory(), source);
    item.execute({ method: 'sync', params: {} });
    await vi.waitFor(() => expect(source.getSeries).toHaveBeenCalledTimes(3));
    expect(() => item.execute({ method: 'sync', params: {} })).toThrow('已有行情任务');
    expect(() => item.execute({ method: 'clear', params: {} })).toThrow('请先等待');
    item.execute({ method: 'cancel', params: {} });
    await item.whenIdle();
    expect(item.getState().job?.status).toBe('cancelled');
    expect(item.getState().barCount).toBe(0);
    source.getSeries.mockImplementation(original);
    await sync(item);
    expect(item.getState().readyCount).toBe(3);
  });
  it('preserves the last complete roster and scan when a later roster fetch fails', async () => {
    const source = sourceFixture();
    const item = service(directory(), source);
    await sync(item);
    await scan(item);
    const previous = item.getState();
    source.getUniverse.mockRejectedValue(new Error('bad roster'));
    await sync(item);
    expect(item.getState()).toMatchObject({
      instrumentCount: 3,
      barCount: previous.barCount,
      window: previous.window,
      lastScan: previous.lastScan,
      job: { status: 'failed' },
    });
  });
  it('rebases the full window on changed overlapping prices without mixing adjustment bases', async () => {
    const source = sourceFixture();
    const dir = directory();
    const item = service(dir, source);
    await sync(item);
    vi.setSystemTime(new Date('2026-09-08T08:00:00Z'));
    source.getSeries.mockClear().mockImplementation(async (symbol, end, _signal, start = '') => ({
      symbol,
      name: symbol,
      bars: bars('2024-09-02', '2026-09-07')
        .filter((bar) => bar.date >= start && bar.date <= end)
        .map((bar) =>
          symbol === '000300' ? bar : { ...bar, open: bar.open / 2, close: bar.close / 2, high: bar.high / 2, low: bar.low / 2 },
        ),
    }));
    await sync(item);
    expect(item.getState().job?.status).toBe('completed');
    const calls = source.getSeries.mock.calls.filter(([symbol]) => symbol === '600036');
    expect(calls).toHaveLength(2);
    expect(calls[0]![3]).toBe('2026-08-31');
    expect(calls[1]![3]).toBeUndefined();
    const db = new MarketCacheDatabase(dir);
    try {
      const cached = db.getSeries('600036');
      expect(cached.bars.every((bar) => bar.close === bar.rawClose / 2)).toBe(true);
      expect(cached.bars[0]!.date).toBe(item.getState().window!.startDate);
    } finally {
      db.close();
    }
  });
  it('rejects truncated full refreshes and retains prior stock bars', async () => {
    const source = sourceFixture();
    const dir = directory();
    const item = service(dir, source);
    await sync(item);
    vi.setSystemTime(new Date('2026-09-15T08:00:00Z'));
    source.getSeries.mockImplementation(async (symbol) => ({
      symbol,
      name: symbol,
      bars: symbol === '000300' ? bars('2024-09-02', '2026-09-14') : bars('2026-09-01', '2026-09-14'),
    }));
    await sync(item);
    expect(item.getState().failedCount).toBe(3);
    expect(item.getState().barCount).toBeGreaterThan(800);
    expect(item.getState().issues[0]?.reason).toContain('缺失既有交易日');
  });
  it('restricts backtests to the research window, scan provenance and available warmup', async () => {
    const source = sourceFixture();
    const original = source.getSeries.getMockImplementation()!;
    source.getSeries.mockImplementation(async (...args) => {
      const result = await original(...args);
      if (args[0] === '300750') result.bars = result.bars.slice(-100);
      return result;
    });
    const item = service(directory(), source);
    await sync(item);
    await scan(item);
    const input = backtestInput(item);
    expect(() =>
      item.execute({ method: 'backtest', params: { ...input, startDate: item.getState().window!.startDate } }),
    ).toThrow('预热');
    expect(() =>
      item.execute({ method: 'backtest', params: { ...input, scanId: '00000000-0000-4000-8000-000000000000' } }),
    ).toThrow('快照');
    expect(() =>
      item.execute({ method: 'backtest', params: { ...input, settings: { ...input.settings, symbols: ['600519'] } } }),
    ).toThrow('候选');
    item.execute({ method: 'backtest', params: input });
    await item.whenIdle();
    expect(item.getState().job?.error).toContain('61 根');
    expect(
      marketCacheCommandSchema.safeParse({
        method: 'backtest',
        params: {
          ...input,
          settings: { ...input.settings, symbols: ['302132'] },
        },
      }).success,
    ).toBe(true);
    expect(item.getState().lastBacktest).toBeNull();
    expect(marketCacheCommandSchema.safeParse({ method: 'sync', params: { dataDir: '/tmp/untrusted' } }).success).toBe(false);
    expect(marketCacheCommandSchema.safeParse({ method: 'scan', params: { strategyId: 'momentum', topN: 5000 } }).success).toBe(
      false,
    );
  });
});
