import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppDatabase } from '../src/service/database/database';
import { RealtimeQuoteService } from '../src/service/market/realtime-quote-service';
import { mapStreamQuote, type QuoteStreamRunner } from '../src/service/market/eastmoney/quote-stream';
import type { InstrumentInfo, MarketQuote } from '../src/shared/market/types';
import type { QuoteStreamTarget } from '../src/shared/market/quote-stream';
import { instrumentPositionKey } from '../src/shared/market/instrument-id';
import { MovingAverageAlertService } from '../src/service/alerts/moving-average-alert-service';
import type { ServicePushEvent } from '../src/shared/service.types';

const instrument: InstrumentInfo = {
  symbol: '600519',
  name: '贵州茅台',
  kind: 'stock',
  venue: 'SH',
  quoteCurrency: 'CNY',
  market: 'SH',
  secid: '1.600519',
  f10Code: 'SH600519',
  source: 'eastmoney',
  securityTypeName: 'A股',
};
interface Connection {
  target: QuoteStreamTarget;
  signal: AbortSignal;
  emit: (quote: MarketQuote) => void;
  fail: (error: Error) => void;
}

describe('service-owned watchlist subscriptions and alerts', () => {
  let directory: string;
  let database: AppDatabase;
  let service: RealtimeQuoteService;
  let connections: Connection[];
  let events: ServicePushEvent[];
  let runStream: QuoteStreamRunner;

  beforeEach(() => {
    vi.useFakeTimers();
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quote-stream-'));
    database = new AppDatabase(path.join(directory, 'app.sqlite'));
    connections = [];
    events = [];
    runStream = (target, signal, emit) =>
      new Promise<void>((resolve, reject) => {
        connections.push({ target, signal, emit, fail: reject });
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    service = new RealtimeQuoteService(database, (event) => events.push(event), runStream);
  });
  afterEach(() => {
    service.close();
    database.close();
    fs.rmSync(directory, { recursive: true, force: true });
    vi.useRealTimers();
  });

  function push(price: number, time = Date.now(), index = 0) {
    const connection = connections[index]!;
    connection.emit(
      mapStreamQuote(connection.target, { f57: connection.target.symbol, f43: price, f86: Math.floor(time / 1000) }),
    );
  }
  function addReminder() {
    const item = database.watchlist.add(instrument, null, {}).item;
    database.watchlist.setReminder({ id: item.id, reminder: { condition: 'at_or_above', targetPrice: 100 } });
    service.sync();
    return item;
  }

  it('evaluates dynamic MA rules through the same background subscription and emits the shared alert event', async () => {
    service.close();
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(Date.now());
    const listKlines = vi.fn(async () => ({
      symbol: instrument.symbol,
      name: instrument.name,
      kind: 'stock' as const,
      period: '1d' as const,
      adjust: 'forward' as const,
      hasMoreHistory: false,
      bars: Array.from({ length: 20 }, (_, i) => ({
        timestamp: Date.parse(`${date}T00:00:00+08:00`) - i * 86_400_000,
        open: 100,
        close: 100,
        high: 100,
        low: 100,
        volume: 100,
        turnover: 10000,
      })),
    }));
    const averages = new MovingAverageAlertService({ listKlines, getQuote: vi.fn() });
    service = new RealtimeQuoteService(database, (event) => events.push(event), runStream, averages);
    database.createTradeAlert({
      symbol: instrument.symbol,
      title: 'MA20',
      condition: 'at_or_above',
      targetPrice: 100,
      movingAverage: { period: 20, tolerancePercent: 0.3 },
    });
    service.sync();
    push(110);
    await vi.advanceTimersByTimeAsync(1);
    expect(database.alertEvents.listEvents()).toEqual([]);
    push(90);
    await vi.advanceTimersByTimeAsync(1);
    expect(database.alertEvents.listEvents()[0]).toMatchObject({ movingAverage: { period: 20 }, triggerPrice: 90 });
    expect(events.filter((event) => event.type === 'alerts-triggered')).toHaveLength(1);
    expect(listKlines).toHaveBeenCalledTimes(1);
    expect(connections[0]?.signal.aborted).toBe(true);
  });

  it('restores saved watchlist subscriptions on startup without a page or an active reminder', () => {
    database.watchlist.add(instrument, null, {});
    service.sync();
    service.sync();
    expect(connections).toHaveLength(1);
    service.close();
    service = new RealtimeQuoteService(database, (e) => events.push(e), runStream);
    service.sync();
    expect(connections).toHaveLength(2);
    expect(connections[0]!.signal.aborted).toBe(true);
    expect(connections[1]!.signal.aborted).toBe(false);
  });

  it('shares one subscription for display and reminders, and triggers once without renderer involvement', async () => {
    const item = addReminder();
    expect(connections).toHaveLength(1);
    push(99);
    push(101);
    push(102);
    expect(database.watchlist.get(item.id).reminder?.status).toBe('triggered');
    expect(database.alertEvents.listEvents()).toHaveLength(1);
    expect(events.filter((e) => e.type === 'alerts-triggered')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(events.filter((e) => e.type === 'quotes')).toHaveLength(1);
    expect(service.snapshot().quotes[0]?.price).toBe(102);
    expect(connections).toHaveLength(1);
  });

  it('shows a closing snapshot without triggering on old, invalid, or future prices', () => {
    addReminder();
    push(120, Date.now() - 86_400_000);
    expect(service.snapshot().quotes[0]?.price).toBe(120);
    push(0);
    push(NaN);
    push(120, Date.now() + 60_000);
    expect(database.alertEvents.listEvents()).toEqual([]);
  });

  it('disables a removed watchlist reminder, cancels its connection and discards late messages', () => {
    const item = addReminder();
    database.watchlist.remove(item.id);
    service.sync();
    expect(connections[0]!.signal.aborted).toBe(true);
    push(150);
    expect(service.snapshot().quotes).toEqual([]);
    expect(database.alertEvents.listEvents()).toEqual([]);
  });

  it('keeps a separate active alert subscribed after removing the watchlist item', () => {
    const item = database.watchlist.add(instrument, null, {}).item;
    database.createTradeAlert({ symbol: '600519', title: '独立提醒', condition: 'at_or_above', targetPrice: 100 });
    service.sync();
    database.watchlist.remove(item.id);
    service.sync();
    expect(connections).toHaveLength(1);
    expect(connections[0]!.signal.aborted).toBe(false);
    push(101);
    expect(database.alertEvents.listEvents()).toHaveLength(1);
    expect(connections[0]!.signal.aborted).toBe(true);
  });

  it('marks disconnections, retries the stream, and never fetches or reconnects a healthy stream on a timer', async () => {
    addReminder();
    push(90);
    await vi.advanceTimersByTimeAsync(300_000);
    service.snapshot();
    service.reconnect();
    service.evaluateCached();
    expect(connections).toHaveLength(1);
    connections[0]!.fail(new Error('offline'));
    await vi.advanceTimersByTimeAsync(1);
    expect(service.snapshot().quotes[0]?.streamState).toBe('reconnecting');
    expect(service.evaluateCached().evaluatedSymbolCount).toBe(0);
    await vi.advanceTimersByTimeAsync(1250);
    expect(connections).toHaveLength(2);
    push(105, Date.now(), 1);
    expect(database.alertEvents.listEvents()).toHaveLength(1);
  });

  it('retries on demand once and cancels pending retries on shutdown', async () => {
    addReminder();
    connections[0]!.fail(new Error('offline'));
    await vi.advanceTimersByTimeAsync(1);
    service.reconnect();
    expect(connections).toHaveLength(2);
    service.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(connections).toHaveLength(2);
    expect(connections.every((connection) => connection.signal.aborted)).toBe(true);
  });

  it('separates symbols by venue and evaluates the stored Hong Kong alert identity', () => {
    const hk = { ...instrument, symbol: '00700', venue: 'HK' as const, quoteCurrency: 'HKD' as const, market: null };
    const item = database.watchlist.add(hk, null, {}).item;
    database.watchlist.setReminder({ id: item.id, reminder: { condition: 'at_or_below', targetPrice: 100 } });
    service.sync();
    push(99);
    expect(service.snapshot().subscriptions[0]?.key).toBe(instrumentPositionKey(hk));
    expect(database.alertEvents.listEvents()[0]?.symbol).toBe('00700.HK');
  });

  it('does not regress to an older quote after reconnecting', () => {
    addReminder();
    push(90);
    push(150, Date.now() - 10_000);
    expect(service.snapshot().quotes[0]?.price).toBe(90);
    expect(database.alertEvents.listEvents()).toEqual([]);
  });
});
