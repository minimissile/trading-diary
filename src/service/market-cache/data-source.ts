import type { CacheBoard, CacheDataSource, CacheInstrument } from '../../shared/market-cache/types';
import { isCachePriceEligible } from '../../shared/market-cache/price-filter';
import type { StrategySeries } from '../../shared/strategy/types';
import { parseStrategySeries, type StrategyFetch } from '../strategy/strategy-data';

export function cacheBoard(symbol: string): CacheBoard | null {
  if (/^60[0135]\d{3}$/u.test(symbol)) return 'sh-main';
  if (/^00[0-3]\d{3}$/u.test(symbol)) return 'sz-main';
  if (/^30[0-2]\d{3}$/u.test(symbol)) return 'chinext';
  return null;
}

type Bucket = Parameters<typeof parseStrategySeries>[1];
export class PublicCacheDataSource implements CacheDataSource {
  constructor(private readonly request: StrategyFetch = fetch) {}

  private async json(url: URL, referer: string, signal: AbortSignal): Promise<unknown> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      try {
        const response = await this.request(url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
          headers: { Referer: referer, 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
        });
        if (!response.ok) throw new Error(`行情服务 HTTP ${response.status}`);
        return await response.json();
      } catch (error) {
        lastError = error;
      }
    }
    signal.throwIfAborted();
    throw lastError;
  }

  async getUniverse(signal: AbortSignal): Promise<CacheInstrument[]> {
    const stocks = new Map<string, CacheInstrument>();
    const seen = new Set<string>();
    let total = 0;
    for (let page = 1; page <= 100; page++) {
      const url = new URL('https://push2delay.eastmoney.com/api/qt/clist/get');
      url.search = new URLSearchParams({
        pn: String(page),
        pz: '100',
        po: '1',
        np: '1',
        fltt: '2',
        invt: '2',
        fid: 'f12',
        fs: 'm:1+t:2,m:0+t:6,m:0+t:80',
        fields: 'f2,f12,f13,f14',
      }).toString();
      const payload = (await this.json(url, 'https://quote.eastmoney.com/', signal)) as {
        rc?: number;
        data?: { total?: number; diff?: { f2?: unknown; f12?: unknown; f13?: unknown; f14?: unknown }[] };
      };
      const data = payload.data;
      if (
        payload.rc !== 0 ||
        !data ||
        !Number.isInteger(data.total) ||
        !data.total ||
        data.total > 10_000 ||
        !Array.isArray(data.diff)
      )
        throw new Error('股票名单返回无效，保留原有缓存');
      if (page === 1) total = data.total;
      if (data.total !== total) throw new Error('股票名单在分页期间发生变化，请重新同步');
      if (data.diff.length !== Math.min(100, total - (page - 1) * 100)) throw new Error('股票名单分页不完整，请重试');
      for (const row of data.diff) {
        const symbol = typeof row.f12 === 'string' ? row.f12 : '';
        const board = cacheBoard(symbol);
        const name = typeof row.f14 === 'string' ? row.f14.trim() : '';
        if (!board || !name || name.length > 100 || row.f13 !== (board === 'sh-main' ? 1 : 0))
          throw new Error('股票名单市场或字段不匹配，未覆盖原有名单');
        if (seen.has(symbol)) throw new Error('股票名单出现重复分页，请重试');
        seen.add(symbol);
        if (isCachePriceEligible(row.f2)) stocks.set(symbol, { symbol, name, board });
      }
      if (seen.size === total) return [...stocks.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
    }
    throw new Error('股票名单超出分页上限，未接受截断名单');
  }

  async getSeries(
    symbol: string,
    endDate: string,
    signal: AbortSignal,
    startDate = '',
    benchmark = false,
  ): Promise<StrategySeries> {
    if (!benchmark && !cacheBoard(symbol)) throw new Error('缓存只支持沪深主板及创业板 A 股');
    const key = benchmark ? 'sh000300' : `${symbol.startsWith('6') ? 'sh' : 'sz'}${symbol}`;
    const bucket = async (adjust: '' | 'qfq'): Promise<Bucket> => {
      const url = new URL('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get');
      url.searchParams.set('param', `${key},day,${startDate},${endDate},640,${adjust}`);
      const payload = (await this.json(url, 'https://gu.qq.com/', signal)) as { code?: number; data?: Record<string, Bucket> };
      if (payload.code !== 0 || !payload.data?.[key]) throw new Error(`${symbol} 日线返回无效`);
      return payload.data[key];
    };
    let series: StrategySeries;
    if (benchmark) {
      const raw = await bucket('');
      series = parseStrategySeries(key, raw, { qfqday: raw.day });
    } else {
      const [raw, adjusted] = await Promise.all([bucket(''), bucket('qfq')]);
      if (!Array.isArray(raw.day) || !Array.isArray(adjusted.qfqday) || raw.day.length !== adjusted.qfqday.length)
        throw new Error(`${symbol} 原始与前复权日线不完整或不对齐`);
      series = parseStrategySeries(key, raw, adjusted);
    }
    series.bars = series.bars.filter((bar) => bar.date <= endDate && (!startDate || bar.date >= startDate));
    if (
      series.bars.some((bar) => {
        const parsed = Date.parse(`${bar.date}T00:00:00Z`);
        return !Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== bar.date;
      })
    )
      throw new Error(`${symbol} 日线包含无效日期`);
    if (!series.bars.length) throw new Error(`${symbol} 在请求区间没有可用日线`);
    return series;
  }
}
