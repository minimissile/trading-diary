import type { CacheWindow } from '../../shared/market-cache/types';
import type { StrategyBar } from '../../shared/strategy/types';

export function cacheWindow(calendar: readonly StrategyBar[], cutoff: string): CacheWindow {
  const dates = calendar.filter((bar) => bar.date <= cutoff).map((bar) => bar.date);
  const endDate = dates.at(-1);
  if (!endDate || dates.some((date, i) => i > 0 && date <= dates[i - 1]!)) throw new Error('交易日历为空或顺序无效');
  const anniversary = new Date(`${endDate}T00:00:00Z`);
  const month = anniversary.getUTCMonth();
  anniversary.setUTCFullYear(anniversary.getUTCFullYear() - 1);
  if (anniversary.getUTCMonth() !== month) anniversary.setUTCDate(0);
  const yearStart = anniversary.toISOString().slice(0, 10);
  const index = dates.findIndex((date) => date >= yearStart);
  if (index < 61) throw new Error('基准日线不足一年加 61 根预热，无法建立完整缓存窗口');
  return { startDate: dates[index - 61]!, researchStart: dates[index]!, endDate, warmupBars: 61 };
}

export function overlapChanged(cached: readonly StrategyBar[], incoming: readonly StrategyBar[]): boolean {
  const previous = new Map(cached.map((bar) => [bar.date, bar]));
  const overlap = incoming.filter((bar) => previous.has(bar.date));
  if (!overlap.length) return true;
  const first = incoming[0]!.date;
  const dates = new Set(incoming.map((bar) => bar.date));
  if (cached.some((bar) => bar.date >= first && !dates.has(bar.date))) return true;
  const fields = ['open', 'high', 'low', 'close', 'rawOpen', 'rawClose', 'volume'] as const;
  return overlap.some((bar) => fields.some((field) => Math.abs(bar[field] - previous.get(bar.date)![field]) > 1e-8));
}
