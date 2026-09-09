import type { KLineBar } from '../market/types';

/** A rolling, model-based cost distribution, not actual investor positions. */
export function estimateChips(bars: readonly KLineBar[], timestamp?: number) {
  const history = bars.filter((bar) => timestamp === undefined || bar.timestamp <= timestamp).slice(-240);
  if (history.length < 120) return { error: '至少需要 120 根历史日线，当前样本不足。' } as const;
  if (history.some((b) => !Number.isFinite(b.turnoverRate) || b.turnoverRate! < 0)) {
    return { error: '当前行情缺少历史换手率，暂不能估算筹码。请刷新行情后重试。' } as const;
  }
  if (
    history.some(
      (b) =>
        ![b.high, b.low, b.open, b.close, b.timestamp].every(Number.isFinite) ||
        b.low <= 0 ||
        b.high < b.low ||
        b.open < b.low ||
        b.open > b.high ||
        b.close < b.low ||
        b.close > b.high,
    )
  ) {
    return { error: '历史价格不完整，暂不能估算筹码。' } as const;
  }
  const low = Math.min(...history.map((b) => b.low));
  const high = Math.max(...history.map((b) => b.high));
  const count = 150;
  const step = Math.max((high - low) / (count - 1), 0.0001);
  const prices = Array.from({ length: count }, (_, i) => low + i * step);
  const weights = prices.map(() => 0);
  let residual = 1;
  for (const bar of history) {
    const rate = Math.min(1, bar.turnoverRate! / 100);
    residual *= 1 - rate;
    const center = (bar.open + bar.close + bar.high + bar.low) / 4;
    const daily = prices.map((price) => {
      if (price < bar.low || price > bar.high) return 0;
      return Math.max(
        0,
        price <= center
          ? (price - bar.low) / Math.max(center - bar.low, step)
          : (bar.high - price) / Math.max(bar.high - center, step),
      );
    });
    let total = daily.reduce((a, b) => a + b, 0);
    if (total === 0) {
      daily[Math.max(0, Math.min(count - 1, Math.round((center - low) / step)))] = 1;
      total = 1;
    }
    for (let i = 0; i < count; i++) weights[i] = weights[i]! * (1 - rate) + (daily[i]! / total) * rate;
  }
  const total = weights.reduce((a, b) => a + b, 0);
  if (!total) return { error: '样本内无有效换手，暂不能估算筹码。' } as const;
  const bins = prices.map((price, i) => ({ price, percent: (weights[i]! / total) * 100 }));
  const quantile = (percent: number) => {
    let sum = 0;
    return (
      bins.find((bin) => {
        sum += bin.percent;
        return sum >= percent;
      })?.price ?? high
    );
  };
  const range = (percent: number) => {
    const lower = quantile((100 - percent) / 2);
    const upper = quantile((100 + percent) / 2);
    return { lower, upper, concentration: ((upper - lower) / (upper + lower)) * 100 };
  };
  const last = history[history.length - 1]!;
  return {
    bins,
    timestamp: last.timestamp,
    close: last.close,
    samples: history.length,
    residual,
    average: bins.reduce((sum, b) => sum + (b.price * b.percent) / 100, 0),
    profit: bins.filter((b) => b.price <= last.close).reduce((sum, b) => sum + b.percent, 0),
    range70: range(70),
    range90: range(90),
  };
}
