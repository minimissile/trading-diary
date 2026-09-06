import { z } from 'zod';
import { stockStrategyBacktestSchema, stockStrategySettingsSchema } from '../schemas/requests/stock-strategy.requests';

export const cacheScanSchema = z
  .object({
    strategyId: stockStrategySettingsSchema.shape.strategyId,
    topN: z.number().int().min(1).max(60),
  })
  .strict();
export const cacheBacktestSchema = stockStrategyBacktestSchema
  .safeExtend({
    scanId: z.uuid(),
    settings: stockStrategySettingsSchema.safeExtend({
      symbols: z.array(z.string().regex(/^(?:60[0135]|00[0-3]|30[0-2])\d{3}$/u, '仅支持沪深主板及创业板 A 股')).max(60),
    }),
  })
  .refine(
    (input) => input.settings.poolId === 'custom' && !input.settings.selectionSource,
    '缓存回测必须使用本模块候选组成的固定股票池',
  );
const empty = z.object({}).strict();
export const marketCacheCommandSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('state'), params: empty }).strict(),
  z.object({ method: z.literal('sync'), params: empty }).strict(),
  z.object({ method: z.literal('scan'), params: cacheScanSchema }).strict(),
  z.object({ method: z.literal('backtest'), params: cacheBacktestSchema }).strict(),
  z.object({ method: z.literal('cancel'), params: empty }).strict(),
  z.object({ method: z.literal('clear'), params: empty }).strict(),
]);
export type MarketCacheCommand = z.infer<typeof marketCacheCommandSchema>;
