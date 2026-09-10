import { inferCnVenueFromSymbol, parseInstrumentPositionKey } from '../../shared/market/instrument-id';
import type { KLineListResult } from '../../shared/market/types';

const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
const dateKey = (timestamp: number): string => dateFormat.format(timestamp).replaceAll('-', '');

/** Public THS daily rows: date, open, high, low, close, volume, amount, turnover(%).
 * Only import turnover; THS price adjustment must never replace the chart's prices.
 */
export function parseTonghuashunTurnover(text: string): Map<string, number> {
  const match = /^\s*quotebridge_[\w]+\((\{[\s\S]*\})\)\s*;?\s*$/u.exec(text);
  if (!match) throw new Error('同花顺日线响应格式异常');
  const payload = JSON.parse(match[1]!) as { data?: unknown };
  if (typeof payload.data !== 'string') throw new Error('同花顺日线数据为空');
  const rates = new Map<string, number>();
  for (const row of payload.data.split(';')) {
    const fields = row.split(',');
    const date = fields[0] ?? '';
    const raw = fields[7]?.trim();
    if (!/^\d{8}$/u.test(date) || !raw) continue;
    const rate = Number(raw);
    if (Number.isFinite(rate) && rate >= 0) rates.set(date, rate);
  }
  if (!rates.size) throw new Error('同花顺未返回有效历史换手率');
  return rates;
}

export class TonghuashunTurnoverProvider {
  private cache = new Map<string, { expires: number; rates: Map<string, number> }>();
  private pending = new Map<string, Promise<Map<string, number>>>();

  constructor(private readonly fetcher: typeof fetch = fetch) {}

  private load(symbol: string, year: string): Promise<Map<string, number>> {
    const key = `${symbol}:${year}`;
    const cached = this.cache.get(key);
    if (cached && cached.expires > Date.now()) return Promise.resolve(cached.rates);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const run = (async () => {
      let rates: Map<string, number>;
      let ttl = year === 'last' || year === dateKey(Date.now()).slice(0, 4) ? 60_000 : 86_400_000;
      try {
        const response = await this.fetcher(`https://d.10jqka.com.cn/v6/line/hs_${symbol}/01/${year}.js`, {
          headers: { Referer: 'https://stockpage.10jqka.com.cn/', 'User-Agent': 'Mozilla/5.0', Accept: '*/*' },
          signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) throw new Error(`同花顺 HTTP ${response.status}`);
        rates = parseTonghuashunTurnover(await response.text());
      } catch {
        // An auxiliary source failure must not make otherwise valid K lines unavailable.
        rates = new Map();
        ttl = 15_000;
      }
      if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, { expires: Date.now() + ttl, rates });
      return rates;
    })().finally(() => this.pending.delete(key));
    this.pending.set(key, run);
    return run;
  }

  async enrich(data: KLineListResult): Promise<KLineListResult> {
    if (data.kind !== 'stock' || data.period !== '1d') return data;
    const ref = parseInstrumentPositionKey(data.symbol);
    const venue = ref?.venue ?? inferCnVenueFromSymbol(data.symbol);
    const symbol = (ref?.symbol ?? data.symbol).replace(/\.(SH|SZ|SS|XSHE|XSHG)$/iu, '');
    if ((venue !== 'SH' && venue !== 'SZ') || !/^(60|68|00|30)\d{4}$/u.test(symbol)) return data;
    const missing = data.bars.filter((bar) => !Number.isFinite(bar.turnoverRate) || bar.turnoverRate! < 0);
    if (!missing.length) return data;
    const years = [...new Set(missing.map((bar) => dateKey(bar.timestamp).slice(0, 4)))].sort().slice(-6);
    const maps = await Promise.all(years.map((year) => this.load(symbol, year)));
    const rates = new Map(maps.flatMap((map) => [...map]));
    // Annual files may lag the latest trading day; last.js has fresher recent bars.
    if (missing.some((bar) => !rates.has(dateKey(bar.timestamp)))) {
      const recent = await this.load(symbol, 'last');
      for (const [date, rate] of recent) rates.set(date, rate);
    }
    return {
      ...data,
      bars: data.bars.map((bar) => {
        if (Number.isFinite(bar.turnoverRate) && bar.turnoverRate! >= 0) return bar;
        const rate = rates.get(dateKey(bar.timestamp));
        return rate === undefined ? bar : { ...bar, turnoverRate: rate, turnoverRateSource: 'tonghuashun' };
      }),
    };
  }
}

export const tonghuashunTurnoverProvider = new TonghuashunTurnoverProvider();
