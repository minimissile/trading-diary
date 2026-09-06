import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_LATE_SESSION_SETTINGS,
  lateBenchmarkSchema,
  lateDaySchema,
  lateReplayDataSchema,
  lateScanSchema,
  lateSessionSettingsSchema,
  type LateBenchmark,
  type LateDay,
  type LateReplayData,
  type LateScanResult,
  type LateSessionSettings,
  type LateSessionState,
  type LateSignal,
} from '../../shared/strategy/late-session';
import { getIntraday } from '../market/eastmoney/intraday-service';
import { getQuoteByVenue } from '../market/eastmoney/quote-service';
import { StrategyDataProvider } from './strategy-data';
import { evaluateLateSession, runLateBacktest, SESSION_MINUTES, validateLateReplay } from './late-session-engine';

export function chinaClock(now: Date): { date: string; time: string } {
  const local = new Date(now.getTime() + 8 * 3600000).toISOString();
  return { date: local.slice(0, 10), time: local.slice(11, 16) };
}
export interface LateDataProvider {
  benchmark: () => Promise<LateBenchmark>;
  stock: (symbol: string, date: string) => Promise<{ name: string; day: LateDay }>;
}
export class LiveLateDataProvider implements LateDataProvider {
  private readonly daily = new StrategyDataProvider();
  async benchmark(): Promise<LateBenchmark> {
    const data = await getIntraday('000300.SH');
    return lateBenchmarkSchema.parse({
      date: data.date,
      prevClose: data.prevClose,
      points: data.points
        .filter((point) => SESSION_MINUTES.includes(point.time))
        .map(({ time, price, average, volume }) => ({ time, price, average, volume })),
    });
  }
  async stock(symbol: string, date: string): Promise<{ name: string; day: LateDay }> {
    const venue = symbol.startsWith('6') ? 'SH' : 'SZ';
    const [intraday, quote, daily] = await Promise.all([
      getIntraday(`${symbol}.${venue}`),
      getQuoteByVenue(venue, symbol),
      this.daily.load(symbol, date),
    ]);
    if (intraday.date !== date) throw new Error(`分时日期 ${intraday.date} 与基准 ${date} 不一致`);
    const quoted = quote.quotedAt ? chinaClock(new Date(quote.quotedAt)) : null;
    if (quoted?.date !== date || !quote.prevClose || !quote.open) throw new Error('缺少同交易日的报价时间、昨收或开盘价');
    const previous = daily.bars.filter((bar) => bar.date < date).slice(-20);
    if (previous.length < 20) throw new Error('缺少前 20 个交易日的日线');
    // 腾讯日线成交量为手，分时成交量为股；价格统一到评估日的原始价格口径。
    const scale = quote.prevClose / previous.at(-1)!.close;
    const day = lateDaySchema.parse({
      date,
      prevClose: quote.prevClose,
      open: quote.open,
      openingVolume: intraday.points.filter((point) => point.time === '09:30').reduce((sum, point) => sum + point.volume, 0),
      history: previous.map((bar) => ({
        date: bar.date,
        open: bar.open * scale,
        close: bar.close * scale,
        volume: bar.volume * 100,
      })),
      points: intraday.points
        .filter((point) => SESSION_MINUTES.includes(point.time))
        .map(({ time, price, average, volume }) => ({ time, price, average, volume })),
      facts: SESSION_MINUTES.includes(quoted.time)
        ? [
            {
              time: quoted.time,
              volumeRatio: quote.volumeRatio ?? null,
              turnoverRate: quote.turnoverRate ?? null,
              marketCap: quote.totalMarketValue ?? null,
            },
          ]
        : [],
    });
    return { name: quote.name, day };
  }
}

export class LateSessionService {
  private state: LateSessionState = {
    settings: { ...DEFAULT_LATE_SESSION_SETTINGS },
    lastScan: null,
    dataset: null,
    lastBacktest: null,
  };
  private dataset: LateReplayData | null = null;
  private readonly file: string;
  private pending: Promise<LateScanResult> | null = null;
  constructor(
    directory: string,
    private readonly data: LateDataProvider = new LiveLateDataProvider(),
    private readonly now: () => Date = () => new Date(),
  ) {
    const folder = path.join(directory, 'late-session');
    mkdirSync(folder, { recursive: true });
    this.file = path.join(folder, 'state-v1.json');
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8')) as LateSessionState & { replayData?: unknown };
      const settings = lateSessionSettingsSchema.parse(saved.settings);
      const dataset = saved.replayData ? lateReplayDataSchema.parse(saved.replayData) : null;
      if (dataset) validateLateReplay(dataset);
      this.state = {
        settings,
        lastScan: saved.lastScan ?? null,
        lastBacktest: saved.lastBacktest ?? null,
        dataset: dataset ? this.summary(dataset) : null,
      };
      this.dataset = dataset;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error('尾盘策略配置或回放数据无法读取，未覆盖原文件', { cause: error });
    }
  }
  getState(): LateSessionState {
    return structuredClone(this.state);
  }
  private summary(dataset: LateReplayData): NonNullable<LateSessionState['dataset']> {
    return {
      stocks: dataset.stocks.length,
      sessions: dataset.benchmark.length,
      startDate: dataset.benchmark[0]!.date,
      endDate: dataset.benchmark.at(-1)!.date,
      source: dataset.source,
      simulated: dataset.simulated,
    };
  }
  private persist(state: LateSessionState, dataset = this.dataset): void {
    writeFileSync(`${this.file}.tmp`, JSON.stringify({ ...state, replayData: dataset }), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
    this.state = state;
    this.dataset = dataset;
  }
  saveSettings(value: LateSessionSettings): LateSessionSettings {
    const settings = lateSessionSettingsSchema.parse(value);
    this.persist({ ...this.state, settings });
    return settings;
  }
  importData(value: unknown): NonNullable<LateSessionState['dataset']> {
    if (JSON.stringify(value).length > 10000000) throw new Error('回放文件不能超过 10 MB');
    const dataset = lateReplayDataSchema.parse(value);
    validateLateReplay(dataset);
    const summary = this.summary(dataset);
    this.persist({ ...this.state, dataset: summary, lastBacktest: null }, dataset);
    return summary;
  }
  backtest(): NonNullable<LateSessionState['lastBacktest']> {
    if (!this.dataset) throw new Error('请先导入带历史指标快照和 VWAP 的完整分钟回放数据');
    const result = runLateBacktest(this.dataset, this.state.settings);
    this.persist({ ...this.state, lastBacktest: result });
    return result;
  }
  scan(value: { symbols: string[] }): Promise<LateScanResult> {
    const input = lateScanSchema.parse(value);
    if (this.pending) throw new Error('尾盘扫描正在进行，请等待本次完成');
    const settings = structuredClone(this.state.settings);
    this.pending = this.runScan([...new Set(input.symbols)], settings).finally(() => {
      this.pending = null;
    });
    return this.pending;
  }
  private async runScan(symbols: string[], settings: LateSessionSettings): Promise<LateScanResult> {
    const benchmark = await this.data.benchmark();
    const rows: LateSignal[] = [];
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, symbols.length) }, async () => {
        while (cursor < symbols.length) {
          const symbol = symbols[cursor++]!;
          try {
            const loaded = await this.data.stock(symbol, benchmark.date);
            const clock = chinaClock(this.now());
            const at = clock.date === benchmark.date ? clock.time : '15:00';
            rows.push(evaluateLateSession(symbol, loaded.name, loaded.day, benchmark, at, settings));
          } catch (error) {
            rows.push({
              symbol,
              name: symbol,
              date: benchmark.date,
              time: chinaClock(this.now()).time,
              price: null,
              changePercent: null,
              volumeRatio: null,
              turnoverRate: null,
              marketCapYi: null,
              relativeStrength: null,
              qualified: false,
              checks: [
                {
                  id: 'data',
                  label: '行情加载',
                  status: 'missing',
                  detail: error instanceof Error ? error.message : '行情不可用',
                },
              ],
            });
          }
        }
      }),
    );
    rows.sort(
      (a, b) =>
        Number(b.qualified) - Number(a.qualified) ||
        b.checks.filter((check) => check.status === 'pass').length - a.checks.filter((check) => check.status === 'pass').length ||
        (b.relativeStrength ?? -Infinity) - (a.relativeStrength ?? -Infinity) ||
        a.symbol.localeCompare(b.symbol),
    );
    const result: LateScanResult = {
      id: randomUUID(),
      createdAt: this.now().toISOString(),
      date: benchmark.date,
      settings,
      rows,
      warnings: [
        '本次只检查指定股票池；分钟收盘采样不能验证逐笔价格始终不破均线，也不代表全市场扫描。',
        '未到入场窗口、休市、报价过期或指标缺失时不会标记入场候选。扫描不发送证券订单。',
        ...(benchmark.date !== chinaClock(this.now()).date ? [`当前为历史行情（${benchmark.date}），不是今日实时信号。`] : []),
      ],
    };
    this.persist({ ...this.state, lastScan: result });
    return result;
  }
}
