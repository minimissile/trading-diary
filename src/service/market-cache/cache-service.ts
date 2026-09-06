import { randomUUID } from 'node:crypto';
import { setImmediate as yieldToRequests, setTimeout as delay } from 'node:timers/promises';
import type {
  CacheBacktestInput,
  CacheDataSource,
  CacheJob,
  CacheScanInput,
  CacheScanReport,
  CacheWindow,
  MarketCacheState,
} from '../../shared/market-cache/types';
import {
  cacheBacktestSchema,
  cacheScanSchema,
  marketCacheCommandSchema,
  type MarketCacheCommand,
} from '../../shared/market-cache/contracts';
import { completedStrategyDate, DEFAULT_STOCK_STRATEGY_SETTINGS } from '../../shared/strategy/catalog';
import { CACHE_PRICE_FILTER, isCachePriceEligible } from '../../shared/market-cache/price-filter';
import type { StockCandidate, StrategySeries } from '../../shared/strategy/types';
import { evaluateStock, runStockBacktest } from '../strategy/strategy-engine';
import { MarketCacheDatabase } from './database';
import { PublicCacheDataSource } from './data-source';
import { cacheWindow, overlapChanged } from './window';

export class MarketCacheService {
  private job: CacheJob | null;
  private controller: AbortController | null = null;
  private operation: Promise<void> | null = null;
  private closed = false;
  private readonly database: MarketCacheDatabase;
  constructor(
    dataDir: string,
    private readonly source: CacheDataSource = new PublicCacheDataSource(),
    private readonly paceMs = 100,
  ) {
    this.database = new MarketCacheDatabase(dataDir);
    this.job = this.database.getMeta<CacheJob>('job');
    if (this.job?.status === 'running') {
      this.job = {
        ...this.job,
        status: 'interrupted',
        finishedAt: new Date().toISOString(),
        error: '上次任务已中断；已提交行情保留，可继续同步',
      };
      this.database.setMeta('job', this.job);
    }
  }
  getState(): MarketCacheState {
    const state = this.database.state(this.job);
    // Older snapshots were computed without the price restriction and must be rescanned.
    if (state.lastScan?.priceFilter !== CACHE_PRICE_FILTER) state.lastScan = null;
    return state;
  }
  whenIdle(): Promise<void> {
    return this.operation ?? Promise.resolve();
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.controller?.abort(new Error('行情服务关闭'));
    try {
      await this.whenIdle();
    } finally {
      this.database.close();
    }
  }
  execute(input: MarketCacheCommand): MarketCacheState {
    const command = marketCacheCommandSchema.parse(input);
    if (this.closed) throw new Error('行情服务已关闭');
    switch (command.method) {
      case 'state':
        return this.getState();
      case 'sync':
        return this.start('sync', (signal) => this.sync(signal));
      case 'scan': {
        const params = cacheScanSchema.parse(command.params);
        this.requireWindow();
        return this.start('scan', (signal) => this.scan(params, signal));
      }
      case 'backtest': {
        const params = cacheBacktestSchema.parse(command.params);
        this.validateBacktest(params);
        return this.start('backtest', (signal) => this.backtest(params, signal));
      }
      case 'cancel':
        this.controller?.abort(new Error('用户已取消'));
        return this.getState();
      case 'clear':
        if (this.operation) throw new Error('请先等待当前任务完成或取消后再清空缓存');
        this.database.clear();
        this.job = null;
        return this.getState();
    }
  }
  private start(kind: CacheJob['kind'], work: (signal: AbortSignal) => Promise<void>): MarketCacheState {
    if (this.operation) throw new Error('已有行情任务运行中，请等待完成或取消');
    const controller = new AbortController();
    this.controller = controller;
    this.job = {
      id: randomUUID(),
      kind,
      status: 'running',
      phase: '准备中',
      completed: 0,
      total: 0,
      failed: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
    };
    this.database.setMeta('job', this.job);
    const timeout = setTimeout(() => controller.abort(new Error('任务超过 30 分钟，请重试续传')), 30 * 60_000);
    timeout.unref();
    this.operation = Promise.resolve()
      .then(() => work(controller.signal))
      .then(() => {
        controller.signal.throwIfAborted();
        this.job!.status = this.job!.failed ? 'partial' : 'completed';
      })
      .catch((error: unknown) => {
        const reason: unknown = controller.signal.aborted ? controller.signal.reason : error;
        const message = reason instanceof Error ? reason.message : '行情任务失败';
        this.job!.status = controller.signal.aborted && message !== '任务超过 30 分钟，请重试续传' ? 'cancelled' : 'failed';
        this.job!.error = message;
      })
      .finally(() => {
        clearTimeout(timeout);
        this.job!.finishedAt = new Date().toISOString();
        try {
          this.database.setMeta('job', this.job);
        } finally {
          this.controller = null;
          this.operation = null;
        }
      });
    // Persist errors in the job state instead of leaking background promise rejections.
    void this.operation.catch(() => undefined);
    return this.getState();
  }
  private requireWindow(): CacheWindow {
    const window = this.database.getMeta<CacheWindow>('window');
    if (!window) throw new Error('请先同步一年加 61 根预热行情');
    return window;
  }
  private async sync(signal: AbortSignal): Promise<void> {
    this.job!.phase = '获取完整股票名单和交易日历';
    // Resolve both before changing the existing roster or retention window.
    const [universe, benchmark] = await Promise.all([
      this.source.getUniverse(signal),
      this.source.getSeries('000300', completedStrategyDate(), signal, '', true),
    ]);
    signal.throwIfAborted();
    const window = cacheWindow(benchmark.bars, completedStrategyDate());
    if (!universe.length || universe.length > 10_000 || new Set(universe.map((stock) => stock.symbol)).size !== universe.length)
      throw new Error('没有最新价大于 2 元且小于 20 元的有效股票，或名单重复/超限，未修改缓存');
    this.database.setUniverse(universe);
    this.database.setWindow(window, benchmark);
    const instruments = this.database.listInstruments();
    this.job!.total = instruments.length;
    this.job!.phase = '同步日线（原始价格与前复权）';
    let cursor = 0;
    const workers = await Promise.allSettled(
      Array.from({ length: Math.min(2, instruments.length) }, async () => {
        while (cursor < instruments.length) {
          signal.throwIfAborted();
          const stock = instruments[cursor++]!;
          if (stock.checkedThrough === window.endDate && stock.lastDate === window.endDate && !stock.error) {
            this.job!.completed++;
            continue;
          }
          try {
            const cached = this.database.getSeries(stock.symbol);
            const fullExpired =
              !stock.fullCheckedAt || Date.parse(window.endDate) - Date.parse(stock.fullCheckedAt) >= 7 * 86_400_000;
            let replace = !cached.bars.length || fullExpired;
            const overlapStart = replace ? '' : cached.bars[Math.max(0, cached.bars.length - 5)]!.date;
            let incoming = await this.source.getSeries(stock.symbol, window.endDate, signal, overlapStart);
            if (!replace && overlapChanged(cached.bars, incoming.bars)) {
              incoming = await this.source.getSeries(stock.symbol, window.endDate, signal);
              replace = true;
            }
            if (incoming.symbol !== stock.symbol) throw new Error('返回的股票代码与请求不符');
            if (replace) {
              const dates = new Set(incoming.bars.map((bar) => bar.date));
              if (cached.bars.some((bar) => bar.date >= window.startDate && bar.date <= window.endDate && !dates.has(bar.date)))
                throw new Error('完整窗口返回缺失既有交易日，保留上次行情并等待重试');
            }
            signal.throwIfAborted();
            this.database.saveSeries(incoming, window, replace);
          } catch (error) {
            if (signal.aborted) throw error;
            this.job!.failed++;
            this.database.setError(stock.symbol, error instanceof Error ? error.message : '日线同步失败');
          }
          this.job!.completed++;
          if (this.paceMs) await delay(this.paceMs, undefined, { signal });
          else await yieldToRequests();
        }
      }),
    );
    signal.throwIfAborted();
    for (const worker of workers) if (worker.status === 'rejected') throw worker.reason;
    this.database.finishSync(new Date().toISOString());
    this.job!.phase = '日线同步结束';
  }
  private async scan(input: CacheScanInput, signal: AbortSignal): Promise<void> {
    const window = this.requireWindow();
    const instruments = this.database.listInstruments();
    if (!instruments.length) throw new Error('股票名单为空，请先同步');
    const exclusions: CacheScanReport['exclusions'] = [];
    const candidates: StockCandidate[] = [];
    let evaluatedCount = 0;
    let excludedCount = 0;
    let priceExcludedCount = 0;
    this.job!.total = instruments.length;
    this.job!.phase = '按缓存信号日扫描股票';
    const settings = { ...DEFAULT_STOCK_STRATEGY_SETTINGS, strategyId: input.strategyId };
    for (const stock of instruments) {
      signal.throwIfAborted();
      const reason =
        stock.error ??
        (/ST|退/iu.test(stock.name)
          ? '当前 ST / 退市标识'
          : stock.lastDate !== window.endDate
            ? '缺少信号日行情（可能停牌或尚未更新）'
            : stock.barCount < 61
              ? '不足 61 根日线'
              : null);
      const series = reason ? null : this.database.getSeries(stock.symbol);
      const outsidePriceRange = series !== null && !isCachePriceEligible(series.bars.at(-1)?.rawClose);
      if (outsidePriceRange) priceExcludedCount++;
      const exclusion =
        reason ??
        (outsidePriceRange
          ? '信号日原始收盘价须大于 2 元且小于 20 元'
          : series!.bars.at(-1)!.volume <= 0
            ? '信号日无成交'
            : null);
      if (exclusion) {
        excludedCount++;
        if (exclusions.length < 100) exclusions.push({ symbol: stock.symbol, name: stock.name, reason: exclusion });
      } else {
        evaluatedCount++;
        const candidate = evaluateStock(series!, window.endDate, settings);
        if (candidate) candidates.push(candidate);
      }
      this.job!.completed++;
      if (this.job!.completed % 20 === 0) await yieldToRequests();
    }
    if (!evaluatedCount && !priceExcludedCount) throw new Error('没有具备完整信号日数据的股票，请查看同步排除明细');
    candidates.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
    const report: CacheScanReport = {
      id: randomUUID(),
      priceFilter: CACHE_PRICE_FILTER,
      createdAt: new Date().toISOString(),
      input,
      window,
      universeCount: instruments.length,
      evaluatedCount,
      matchedCount: candidates.length,
      candidates: candidates.slice(0, input.topN).map((row, i) => ({ ...row, rank: i + 1 })),
      excludedCount,
      exclusions,
      warnings: [
        '范围为沪市主板、深市主板及创业板 A 股；按当前名单扫描，未还原历史股票池。',
        '仅纳入信号日原始收盘价大于 2 元且小于 20 元的股票，不含 2 元和 20 元。',
        `信号截至 ${window.endDate}，用于下一实际交易日；扫描时间不等于行情日期。`,
        ...(excludedCount ? [`${excludedCount} 只股票被排除，展示前 100 条原因；结果不代表名单内每只股票均已成功计算。`] : []),
        ...(candidates.length > input.topN ? [`共命中 ${candidates.length} 只，当前保留排名前 ${input.topN} 只。`] : []),
      ],
    };
    signal.throwIfAborted();
    this.database.setMeta('lastScan', report);
    this.job!.phase = '扫描完成';
  }
  private validateBacktest(input: CacheBacktestInput): CacheScanReport {
    const window = this.requireWindow();
    const scan = this.database.getMeta<CacheScanReport>('lastScan');
    if (!scan || scan.id !== input.scanId || scan.priceFilter !== CACHE_PRICE_FILTER)
      throw new Error('候选快照或价格条件已更新，请重新扫描并选择股票');
    if (scan.window.endDate !== window.endDate) throw new Error('缓存信号日已更新，请重新扫描再回测');
    if (input.startDate < window.researchStart || input.endDate > window.endDate)
      throw new Error(`回测区间只能在 ${window.researchStart} 至 ${window.endDate} 之间，预热日线不计入收益`);
    if (input.settings.strategyId !== scan.input.strategyId) throw new Error('回测策略必须与候选快照一致');
    const selected = input.settings.symbols;
    if (
      new Set(selected).size !== selected.length ||
      selected.some((symbol) => !scan.candidates.some((row) => row.symbol === symbol))
    )
      throw new Error('回测股票必须来自此缓存候选快照且不能重复');
    return scan;
  }
  private async backtest(input: CacheBacktestInput, signal: AbortSignal): Promise<void> {
    const scan = this.validateBacktest(input);
    const series: StrategySeries[] = [];
    this.job!.total = input.settings.symbols.length;
    this.job!.phase = '检查所选股票的缓存与预热数据';
    const instruments = new Map(this.database.listInstruments().map((item) => [item.symbol, item]));
    for (const symbol of input.settings.symbols) {
      signal.throwIfAborted();
      const stock = instruments.get(symbol);
      if (!stock || stock.error || !stock.checkedThrough || stock.checkedThrough < input.endDate)
        throw new Error(`${symbol} 缓存未通过同步检查，请先重新同步并扫描`);
      const item = this.database.getSeries(symbol);
      if (!isCachePriceEligible(item.bars.at(-1)?.rawClose))
        throw new Error(`${symbol} 当前缓存原始收盘价不在 2 元至 20 元的开区间，请重新扫描`);
      if (/ST|退/iu.test(item.name)) throw new Error(`${symbol} 当前含 ST / 退市标识`);
      if (item.bars.filter((bar) => bar.date < input.startDate).length < 61)
        throw new Error(`${symbol} 缺少开始日前 61 根预热日线，请缩短回测区间或调整股票池`);
      series.push(item);
      this.job!.completed++;
      await yieldToRequests();
    }
    this.job!.phase = '计算固定候选池历史回测';
    const result = {
      ...runStockBacktest(series, this.database.getSeries('000300', true), input),
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    };
    result.warnings.unshift(
      `股票池来自 ${scan.window.endDate} 的缓存扫描快照。这是当前候选的固定池回测，包含前视与幸存者偏差，不能代表历史逐日全市场选股收益。`,
    );
    signal.throwIfAborted();
    this.database.setMeta('lastBacktest', result);
    this.job!.phase = '缓存回测完成';
  }
}
