import { z } from 'zod';
import { strategyAllocationsSchema } from '../../trading-system/schemas';
import { nonNegativeNumberSchema, positiveNumberSchema, symbolSchema } from '../primitives';
export const episodesServiceRequests = [
  z.object({
    id: z.uuid(),
    method: z.literal('episodes.list'),
    params: z.object({ accountId: z.string().trim().min(1).optional() }).strict(),
  }),
  z.object({
    id: z.uuid(),
    method: z.literal('episodes.get'),
    params: z.object({ id: z.uuid() }).strict(),
  }),
  z.object({
    id: z.uuid(),
    method: z.literal('episodes.addExecution'),
    params: z
      .object({
        strategyAllocations: strategyAllocationsSchema.optional(),
        strategyVersionId: z.uuid().nullable().optional(),
        accountId: z.string().trim().min(1).optional(),
        symbol: symbolSchema,
        side: z.enum(['buy', 'sell']),
        quantity: positiveNumberSchema,
        price: positiveNumberSchema,
        fees: nonNegativeNumberSchema.optional(),
        tradeAt: z.string().trim().min(1),
        planId: z.uuid().nullable().optional(),
        note: z.string().trim().max(500).optional(),
        source: z.enum(['manual', 'csv', 'plan']).optional(),
      })
      .strict(),
  }),
] as const;
