import { instrumentPositionKey, parseInstrumentInput } from '../../shared/market/instrument-id';
import {
  canEvaluatePushedQuote,
  type QuoteStreamState,
  type QuoteStreamTarget,
  type WatchlistQuoteSnapshot,
} from '../../shared/market/quote-stream';
import type { MarketQuote } from '../../shared/market/types';
import type { AlertPollResult } from '../../shared/alerts/event-types';
import type { ServicePushEvent } from '../../shared/service.types';
import type { AppDatabase } from '../database/database';
import { classifyExchangeCode } from './eastmoney/symbols';
import { streamEastMoneyQuote, type QuoteStreamRunner } from './eastmoney/quote-stream';
import { movingAverageAlerts, type MovingAverageAlertService } from '../alerts/moving-average-alert-service';

interface Subscription {
  target: QuoteStreamTarget;
  state: QuoteStreamState;
  message: string | null;
  quote?: MarketQuote;
  controller?: AbortController;
  retry?: ReturnType<typeof setTimeout>;
  failures: number;
}

/** 生命周期属于 Utility Process；页面只读取快照和事件，不控制上游订阅。 */
export class RealtimeQuoteService {
  private readonly subscriptions = new Map<string, Subscription>();
  private alertSymbols = new Map<string, string[]>();
  private revision = 0;
  private closed = false;
  private publishTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly database: AppDatabase,
    private readonly emit: (event: ServicePushEvent) => void,
    private readonly runStream: QuoteStreamRunner = streamEastMoneyQuote,
    private readonly averages: MovingAverageAlertService = movingAverageAlerts,
  ) {}

  sync(): void {
    if (this.closed) return;
    const targets = new Map<string, QuoteStreamTarget>();
    for (const item of this.database.watchlist.list()) {
      const { symbol, venue, quoteCurrency, kind, name } = item;
      targets.set(instrumentPositionKey(item), { symbol, venue, quoteCurrency, kind, name });
    }
    this.alertSymbols = new Map();
    for (const symbol of this.database.listActiveAlertSymbols()) {
      try {
        const ref = parseInstrumentInput(symbol);
        const key = instrumentPositionKey(ref);
        this.alertSymbols.set(key, [...(this.alertSymbols.get(key) ?? []), symbol]);
        if (!targets.has(key))
          targets.set(key, {
            ...ref,
            name: ref.symbol,
            kind: ref.venue === 'SH' || ref.venue === 'SZ' ? classifyExchangeCode(ref.symbol) : 'stock',
          });
      } catch {
        // 无法识别为场内标的的旧规则仍可手动检查，不猜测市场或价格。
      }
    }
    for (const [key, entry] of this.subscriptions) {
      if (!targets.has(key)) {
        this.stop(entry);
        this.subscriptions.delete(key);
        this.changed();
      }
    }
    for (const [key, target] of targets) {
      if (this.subscriptions.has(key)) continue;
      const unsupported = target.venue === 'OTC' || target.kind === 'otc_fund';
      const entry: Subscription = {
        target,
        state: unsupported ? 'unsupported' : 'connecting',
        message: unsupported ? '该标的暂不支持行情推送' : null,
        failures: 0,
      };
      this.subscriptions.set(key, entry);
      this.changed();
      if (!unsupported) this.connect(key, entry);
    }
  }

  snapshot(): WatchlistQuoteSnapshot {
    return {
      revision: this.revision,
      quotes: [...this.subscriptions.values()].flatMap((entry) =>
        entry.quote ? [{ ...entry.quote, streamState: entry.state }] : [],
      ),
      subscriptions: [...this.subscriptions].map(([key, entry]) => ({ key, state: entry.state, message: entry.message })),
    };
  }

  /** 手动重试只重连中断的订阅，不把健康长连接变成定时请求。 */
  reconnect(): WatchlistQuoteSnapshot {
    for (const [key, entry] of this.subscriptions) {
      if (entry.state !== 'reconnecting') continue;
      this.stop(entry);
      this.connect(key, entry);
    }
    return this.snapshot();
  }

  evaluateCached(): AlertPollResult {
    const result: AlertPollResult = { evaluatedSymbolCount: 0, newlyTriggered: [] };
    for (const [key, entry] of this.subscriptions) {
      if (entry.state !== 'live' || !entry.quote || !canEvaluatePushedQuote(entry.quote)) continue;
      const symbols = this.alertSymbols.get(key) ?? [];
      for (const symbol of symbols) {
        const evaluated = this.database.evaluatePrice(symbol, entry.quote.price!);
        result.evaluatedSymbolCount += 1;
        result.newlyTriggered.push(...evaluated.newlyTriggeredEvents);
        this.evaluateAverage(key, entry, symbol);
      }
    }
    if (result.newlyTriggered.length) this.sync();
    return result;
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.publishTimer);
    for (const entry of this.subscriptions.values()) this.stop(entry);
    this.subscriptions.clear();
  }

  private evaluateAverage(key: string, entry: Subscription, symbol: string): void {
    const quote = entry.quote;
    if (!quote || !canEvaluatePushedQuote(quote)) return;
    void this.averages
      .evaluate(
        this.database,
        symbol,
        quote.price!,
        quote.quotedAt ?? quote.fetchedAt,
        () =>
          !this.closed &&
          this.subscriptions.get(key) === entry &&
          entry.state === 'live' &&
          entry.quote === quote &&
          canEvaluatePushedQuote(quote),
      )
      .then((result) => {
        if (result?.newlyTriggeredEvents.length) {
          this.emit({ type: 'alerts-triggered', events: result.newlyTriggeredEvents });
          this.sync();
        }
      })
      .catch(() => {
        // A failed MA calculation never falls back to the previously stored target price.
      });
  }

  private stop(entry: Subscription): void {
    clearTimeout(entry.retry);
    entry.controller?.abort();
  }

  private changed(): void {
    this.revision += 1;
    if (this.publishTimer || this.closed) return;
    // 合并同时抵达的多个标的，提醒评估仍在每条上游消息到达时执行。
    this.publishTimer = setTimeout(() => {
      this.publishTimer = undefined;
      if (!this.closed) this.emit({ type: 'quotes', snapshot: this.snapshot() });
    }, 100);
  }

  private connect(key: string, entry: Subscription): void {
    const connectedAt = Date.now();
    const controller = new AbortController();
    entry.controller = controller;
    entry.state = entry.quote ? 'reconnecting' : 'connecting';
    this.changed();
    const current = (): boolean => !this.closed && !controller.signal.aborted && this.subscriptions.get(key) === entry;
    void this.runStream(entry.target, controller.signal, (quote) => {
      if (!current()) return;
      if (quote.quotedAt && Date.parse(quote.quotedAt) > Date.now() + 5000) return;
      if (quote.quotedAt && entry.quote?.quotedAt && quote.quotedAt < entry.quote.quotedAt) return;
      entry.quote = quote;
      entry.state = 'live';
      entry.message = null;
      // 收到首包后立即被断开的连接仍继续退避，避免反复首包变相成为高频查询。
      if (Date.now() - connectedAt >= 30_000) entry.failures = 0;
      this.changed();
      if (!canEvaluatePushedQuote(quote)) return;
      const triggered = (this.alertSymbols.get(key) ?? []).flatMap(
        (symbol) => this.database.evaluatePrice(symbol, quote.price!).newlyTriggeredEvents,
      );
      for (const symbol of this.alertSymbols.get(key) ?? []) this.evaluateAverage(key, entry, symbol);
      if (triggered.length) {
        this.emit({ type: 'alerts-triggered', events: triggered });
        this.sync();
      }
    }).then(
      () => this.disconnected(key, entry, current, '行情推送连接已断开'),
      (error: unknown) => this.disconnected(key, entry, current, error instanceof Error ? error.message : '行情推送连接失败'),
    );
  }

  private disconnected(key: string, entry: Subscription, current: () => boolean, message: string): void {
    if (!current()) return;
    entry.state = 'reconnecting';
    entry.message = message;
    this.changed();
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(entry.failures++, 5)) + Math.floor(Math.random() * 250);
    entry.retry = setTimeout(() => {
      if (current()) this.connect(key, entry);
    }, delay);
  }
}
