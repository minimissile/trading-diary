import { parseInstrumentInput } from '../../../shared/market/instrument-id';
import { MarketProviderError } from '../../../shared/market/errors';
import type { IntradayPoint, IntradayResult } from '../../../shared/market/types';
import { eastMoneyFetchJson } from './client';
import { EASTMONEY_QUOTE_REFERER } from './endpoints';
import { getHistoricalIntraday } from '../tdx/intraday-service';
import { classifyExchangeCode } from './symbols';

export interface IntradayPayload {
  rc: number;
  source?: 'eastmoney' | 'tencent';
  data?: { code: string; name: string; preClose?: number; trends?: string[] } | null;
}

/** Dates and minutes from this endpoint are exchange-local, explicitly UTC+8. */
export function parseIntradayPayload(payload: IntradayPayload, symbol: string, requestedDate?: string): IntradayResult {
  if (payload.rc !== 0 || !payload.data?.trends?.length) throw new MarketProviderError('分时行情暂不可用，请稍后重试');
  const byDate = new Map<string, IntradayPoint[]>();
  for (const row of payload.data.trends) {
    const [datetime = '', , close, , , volume, amount, average] = row.split(',');
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u.test(datetime)) continue;
    const time = datetime.slice(11);
    if (time < '09:30' || time > '15:00' || (time > '11:30' && time < '13:00')) continue;
    const timestamp = Date.parse(`${datetime.replace(' ', 'T')}:00+08:00`);
    const price = Number(close);
    if (!Number.isFinite(timestamp) || !Number.isFinite(price) || price <= 0) continue;
    const day = datetime.slice(0, 10);
    const points = byDate.get(day) ?? [];
    const avg = Number(average);
    points.push({
      timestamp,
      time,
      price,
      average: Number.isFinite(avg) && avg > 0 ? avg : null,
      volume: Math.max(0, Number(volume) || 0) * 100,
      amount: Math.max(0, Number(amount) || 0),
    });
    byDate.set(day, points);
  }
  const availableDates = [...byDate.keys()].sort();
  const latestDate = availableDates.at(-1);
  if (!latestDate) throw new MarketProviderError('分时行情暂不可用，请稍后重试');
  for (const points of byDate.values()) points.sort((a, b) => a.timestamp - b.timestamp);
  const date = requestedDate ?? latestDate;
  const previousDate = availableDates[availableDates.indexOf(date) - 1];
  const previousPrice = previousDate ? byDate.get(previousDate)?.at(-1)?.price : null;
  const prevClose = date === latestDate ? payload.data.preClose : previousPrice;
  return {
    symbol,
    name: payload.data.name,
    date,
    prevClose: typeof prevClose === 'number' && prevClose > 0 ? prevClose : null,
    points: byDate.get(date) ?? [],
    availableDates,
    source: payload.source ?? 'eastmoney',
  };
}

const cache = new Map<string, { expiresAt: number; payload: IntradayPayload }>();
const pending = new Map<string, Promise<IntradayPayload>>();

interface TencentIntradayPayload {
  code?: number;
  data?: Record<string, { data?: Array<{ date: string; data: string[] }>; qt?: Record<string, string[]> }>;
}

export function normalizeTencentIntraday(payload: TencentIntradayPayload, ticker: string): IntradayPayload {
  const data = payload.data?.[ticker];
  if (payload.code !== 0 || !data?.data?.length) throw new MarketProviderError('腾讯分时行情为空');
  const trends: string[] = [];
  for (const day of data.data) {
    const date = day.date.replace(/^(\d{4})(\d{2})(\d{2})$/u, '$1-$2-$3');
    let previousVolume = 0,
      previousAmount = 0;
    for (const row of day.data) {
      const [minute = '', price, cumulativeVolume, cumulativeAmount] = row.trim().split(/\s+/u);
      if (!/^\d{4}$/u.test(minute)) continue;
      const volume = Number(cumulativeVolume) || 0;
      const amount = Number(cumulativeAmount) || 0;
      const average = volume > 0 && amount > 0 ? amount / (volume * 100) : '';
      trends.push(
        `${date} ${minute.slice(0, 2)}:${minute.slice(2)},0,${price},${price},${price},${Math.max(0, volume - previousVolume)},${Math.max(0, amount - previousAmount)},${average}`,
      );
      previousVolume = volume;
      previousAmount = amount;
    }
  }
  const quote = data.qt?.[ticker];
  return {
    rc: 0,
    source: 'tencent',
    data: {
      code: ticker.slice(2),
      name: quote?.[1] ?? ticker.slice(2),
      preClose: Number(quote?.[4]),
      trends,
    },
  };
}

async function fetchTencentIntraday(secid: string): Promise<IntradayPayload> {
  const ticker = `${secid.startsWith('1.') ? 'sh' : 'sz'}${secid.slice(2)}`;
  const response = await fetch(`https://web.ifzq.gtimg.cn/appstock/app/day/query?code=${ticker}`, {
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new MarketProviderError('腾讯分时行情连接失败');
  return normalizeTencentIntraday((await response.json()) as TencentIntradayPayload, ticker);
}

async function loadPayload(secid: string): Promise<IntradayPayload> {
  const saved = cache.get(secid);
  if (saved && saved.expiresAt > Date.now()) return saved.payload;
  const inFlight = pending.get(secid);
  if (inFlight) return inFlight;
  const request = Promise.any(
    ['61.push2his.eastmoney.com', 'push2his.eastmoney.com', '62.push2his.eastmoney.com'].map(async (host) => {
      const url = new URL(`https://${host}/api/qt/stock/trends2/get`);
      url.search = new URLSearchParams({
        secid,
        ndays: '5',
        iscr: '0',
        fields1: 'f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11',
        fields2: 'f51,f52,f53,f54,f55,f56,f57,f58',
      }).toString();
      const payload = await eastMoneyFetchJson<IntradayPayload>(url, {
        referer: EASTMONEY_QUOTE_REFERER,
        signal: AbortSignal.timeout(6000),
      });
      if (payload.rc !== 0 || !payload.data?.trends?.length) throw new MarketProviderError('分时行情为空');
      return payload;
    }),
  )
    .catch(() => fetchTencentIntraday(secid))
    .then((payload) => {
      cache.delete(secid);
      cache.set(secid, { payload, expiresAt: Date.now() + 15_000 });
      while (cache.size > 60) cache.delete(cache.keys().next().value!);
      return payload;
    })
    .catch(() => {
      throw new MarketProviderError('分时行情连接失败，请稍后重试');
    })
    .finally(() => pending.delete(secid));
  pending.set(secid, request);
  return request;
}

export async function getIntraday(symbolInput: string, date?: string): Promise<IntradayResult> {
  const ref = parseInstrumentInput(symbolInput);
  if (ref.venue !== 'SH' && ref.venue !== 'SZ') {
    throw new MarketProviderError('分时图目前支持沪深股票、ETF 和 LOF');
  }
  const secid = `${ref.venue === 'SH' ? '1' : '0'}.${ref.symbol}`;
  if (date && classifyExchangeCode(ref.symbol) === 'stock') {
    try {
      return await getHistoricalIntraday(ref.venue === 'SH' ? 1 : 0, ref.symbol, date);
    } catch (error) {
      // A recent date may still be available from the HTTP providers if TCP fails.
      const recent = await loadPayload(secid)
        .then((payload) => parseIntradayPayload(payload, ref.symbol, date))
        .catch(() => null);
      if (recent?.points.length) return recent;
      throw error;
    }
  }
  return parseIntradayPayload(await loadPayload(secid), ref.symbol, date);
}
