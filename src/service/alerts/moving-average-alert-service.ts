import type { CreateTradeAlertInput, QuoteEvaluationResult } from '../../shared/api.types';
import {
  chartAlertsSchema,
  liveDailyMovingAverage,
  type CreateChartAlertsInput,
  type MovingAverageAlert,
} from '../../shared/alerts/chart-alerts';
import { instrumentPositionKey, parseInstrumentInput } from '../../shared/market/instrument-id';
import type { KLineListResult, MarketQuote } from '../../shared/market/types';
import type { AppDatabase } from '../database/database';
import { marketService } from '../market/market-service';

interface Provider {
  getQuote(symbol: string): Promise<MarketQuote>;
  listKlines(symbol: string, period: '1d', adjust: 'forward', limit: number): Promise<KLineListResult>;
}

/** One shared daily-bar request per instrument/minute; live prices still evaluate on every push. */
export class MovingAverageAlertService {
  private readonly cache = new Map<string, { expiresAt: number; promise: Promise<KLineListResult> }>();
  constructor(
    private readonly provider: Provider = marketService,
    private readonly now = Date.now,
  ) {}

  async target(symbol: string, rule: MovingAverageAlert, price: number, quotedAt: string): Promise<number> {
    const ref = parseInstrumentInput(symbol);
    const date = new Intl.DateTimeFormat('sv-SE', {
      timeZone: ref.venue === 'US' ? 'America/New_York' : 'Asia/Shanghai',
    }).format(new Date(quotedAt));
    const requestSymbol = ref.venue === 'HK' || ref.venue === 'US' ? instrumentPositionKey(ref) : symbol;
    const key = `${requestSymbol}:${date}`;
    let cached = this.cache.get(key);
    if (!cached || cached.expiresAt <= this.now()) {
      cached = { expiresAt: this.now() + 60_000, promise: this.provider.listKlines(requestSymbol, '1d', 'forward', 300) };
      this.cache.set(key, cached);
      if (this.cache.size > 100) this.cache.delete(this.cache.keys().next().value!);
    }
    const data = await cached.promise;
    if (data.kind === 'otc_fund' || data.period !== '1d' || data.adjust !== 'forward')
      throw new Error('该标的暂不支持前复权日均线提醒');
    const target = liveDailyMovingAverage(data.bars, rule.period, price, date);
    if (target === null) throw new Error(`历史日 K 不足 ${rule.period} 日，暂不能计算 MA${rule.period}`);
    return target;
  }

  async createInputs(raw: CreateChartAlertsInput): Promise<CreateTradeAlertInput[]> {
    const input = chartAlertsSchema.parse(raw);
    const symbol = input.symbol.toUpperCase();
    const inputs: CreateTradeAlertInput[] = [];
    if (input.upperPrice !== undefined)
      inputs.push({ symbol, title: `${input.name} · 价格上限`, condition: 'at_or_above', targetPrice: input.upperPrice });
    if (input.lowerPrice !== undefined)
      inputs.push({ symbol, title: `${input.name} · 价格下限`, condition: 'at_or_below', targetPrice: input.lowerPrice });
    if (input.movingAverage) {
      const quote = await this.provider.getQuote(symbol);
      if (quote.price === null || !Number.isFinite(quote.price) || quote.price <= 0) throw new Error('暂无有效股价，请稍后重试');
      const targetPrice = await this.target(symbol, input.movingAverage, quote.price, quote.quotedAt ?? quote.fetchedAt);
      inputs.push({
        symbol,
        title: `${input.name} · 触及 MA${input.movingAverage.period}`,
        condition: 'at_or_above',
        targetPrice,
        movingAverage: input.movingAverage,
      });
    }
    return inputs;
  }

  async evaluate(
    database: AppDatabase,
    symbol: string,
    price: number,
    quotedAt: string,
    isCurrent: () => boolean = () => true,
  ): Promise<QuoteEvaluationResult | null> {
    const rules = database
      .listTradeAlerts()
      .filter((rule) => rule.symbol === symbol.trim().toUpperCase() && rule.status === 'active' && rule.movingAverage);
    if (!rules.length) return null;
    const targets = new Map<string, number>();
    const computed = await Promise.allSettled(
      rules.map(async (rule) => {
        targets.set(rule.id, await this.target(symbol, rule.movingAverage!, price, quotedAt));
      }),
    );
    // Late data must not trigger against a superseded quote, a disconnected stream or a closed database.
    if (!isCurrent()) return null;
    const result = database.evaluatePrice(symbol, price, targets);
    if (computed.some((item) => item.status === 'rejected'))
      result.warning = '部分均线数据暂不可用，已跳过对应规则，等待行情恢复后重试';
    return result;
  }
}

export const movingAverageAlerts = new MovingAverageAlertService();
