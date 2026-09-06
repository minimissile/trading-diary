import { z } from 'zod';
import type { KLineBar } from '../market/types';

export const movingAverageAlertSchema = z
  .object({
    period: z.number().int().min(2).max(250),
    tolerancePercent: z.number().finite().min(0).max(5),
  })
  .strict();
export type MovingAverageAlert = z.infer<typeof movingAverageAlertSchema>;

export const chartAlertsSchema = z
  .object({
    symbol: z.string().trim().min(1).max(32),
    name: z.string().trim().min(1).max(60),
    upperPrice: z.number().finite().min(0.0001).optional(),
    lowerPrice: z.number().finite().min(0.0001).optional(),
    movingAverage: movingAverageAlertSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.upperPrice === undefined && value.lowerPrice === undefined && !value.movingAverage) {
      context.addIssue({ code: 'custom', message: '请至少选择一种提醒条件' });
    }
    if (value.upperPrice !== undefined && value.lowerPrice !== undefined && value.lowerPrice >= value.upperPrice) {
      context.addIssue({ code: 'custom', path: ['lowerPrice'], message: '下限价格必须低于上限价格' });
    }
  });
export type CreateChartAlertsInput = z.infer<typeof chartAlertsSchema>;

/** Forward-adjusted daily MA includes the live day's price, replacing its incomplete candle. */
export function liveDailyMovingAverage(
  bars: readonly Pick<KLineBar, 'timestamp' | 'close'>[],
  period: number,
  price: number,
  date: string,
): number | null {
  if (!Number.isFinite(price) || price <= 0) return null;
  const closes = new Map<string, number>();
  for (const bar of bars) {
    // Daily rows from the candle adapter are timestamped at China midnight, including offshore rows.
    const day = new Date(bar.timestamp + 8 * 60 * 60_000).toISOString().slice(0, 10);
    if (day < date && Number.isFinite(bar.close) && bar.close > 0) closes.set(day, bar.close);
  }
  const previous = [...closes].sort(([a], [b]) => a.localeCompare(b)).slice(-(period - 1));
  if (previous.length < period - 1) return null;
  return (previous.reduce((sum, [, close]) => sum + close, 0) + price) / period;
}
