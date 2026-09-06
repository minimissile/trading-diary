import { z } from 'zod';
import {
  definitionSchema,
  strategyAllocationsSchema,
  systemFiltersSchema,
  systemSaveSchema,
  systemSectionSchema,
  systemStatusSchema,
} from '../../trading-system/schemas';
export const tradingSystemServiceRequests = [
  z.object({
    id: z.uuid(),
    method: z.literal('tradingSystem.analyzeAutomation'),
    params: z.object({ versionId: z.uuid() }).strict(),
  }),
  z.object({ id: z.uuid(), method: z.literal('tradingSystem.snapshot'), params: z.object({}).strict() }),
  z.object({ id: z.uuid(), method: z.literal('tradingSystem.save'), params: systemSaveSchema }),
  z.object({
    id: z.uuid(),
    method: z.literal('tradingSystem.configure'),
    params: z
      .object({
        id: z.uuid(),
        status: systemStatusSchema.optional(),
        autoReviewEvery: z.number().int().min(0).max(1000).optional(),
      })
      .strict(),
  }),
  z.object({
    id: z.uuid(),
    method: z.literal('tradingSystem.assign'),
    params: z
      .object({
        items: z
          .array(
            z
              .object({ tradeId: z.string().regex(/^(ledger|execution):[\w-]+$/u), allocations: strategyAllocationsSchema })
              .strict(),
          )
          .min(1)
          .max(1000),
        reason: z.string().trim().min(1).max(2000),
      })
      .strict(),
  }),
  z.object({
    id: z.uuid(),
    method: z.literal('tradingSystem.draft'),
    params: z
      .object({
        instruction: z.string().trim().min(1).max(8000),
        definition: definitionSchema.optional(),
        field: systemSectionSchema.optional(),
      })
      .strict(),
  }),
  z.object({
    id: z.uuid(),
    method: z.literal('tradingSystem.evaluate'),
    params: z.object({ versionId: z.uuid(), filters: systemFiltersSchema.optional() }).strict(),
  }),
  z.object({
    id: z.uuid(),
    method: z.literal('tradingSystem.suggestAssignments'),
    params: z.object({ tradeIds: z.array(z.string().max(100)).min(1).max(100) }).strict(),
  }),
  z.object({
    id: z.uuid(),
    method: z.literal('tradingSystem.resolveDuplicate'),
    params: z.object({ ledgerId: z.uuid(), executionId: z.uuid(), sameTrade: z.boolean() }).strict(),
  }),
  z.object({ id: z.uuid(), method: z.literal('tradingSystem.autoReview'), params: z.object({}).strict() }),
] as const;
