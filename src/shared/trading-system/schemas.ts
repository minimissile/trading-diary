import { z } from 'zod';
import { programSchema } from './automation';
export const definitionSchema = z
  .object({
    kind: z.enum(['discretionary', 'programmatic']).default('discretionary'),
    program: programSchema.optional(),
    sourceVersionId: z.uuid().optional(),
    name: z.string().trim().min(1).max(100),
    description: z.string().max(2000),
    instruments: z.array(z.string().max(100)).max(30),
    timeframe: z.string().max(100),
    tags: z.array(z.string().max(100)).max(30),
    environment: z.string().max(8000),
    entry: z.string().max(8000),
    position: z.string().max(8000),
    exit: z.string().max(8000),
    discipline: z.string().max(8000),
    notes: z.string().max(12000),
    checklist: z.array(z.string().trim().min(1).max(500)).max(50),
    referencedRules: z.array(z.object({ id: z.uuid(), content: z.string().max(2000) }).strict()).max(50),
    attachments: z.array(z.string().max(256)).max(20),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.kind === 'programmatic' && !v.program)
      ctx.addIssue({ code: 'custom', path: ['program'], message: '程序化策略必须配置完整执行规则' });
    if (v.kind === 'discretionary' && v.program)
      ctx.addIssue({ code: 'custom', path: ['program'], message: '经验策略不能携带程序化执行规则' });
  });
export const systemStatusSchema = z.enum(['draft', 'active', 'paused', 'archived']);
export const systemSectionSchema = z.enum(['environment', 'entry', 'position', 'exit', 'discipline', 'notes']);
export const strategyAllocationSchema = z
  .object({
    versionId: z.uuid().nullable(),
    quantity: z.number().finite().positive(),
    rationale: z.string().max(2000),
    exitReason: z.string().max(500),
    tags: z.array(z.string().max(100)).max(30),
    checks: z.array(z.object({ rule: z.string().max(500), outcome: z.enum(['passed', 'failed', 'unknown']) }).strict()).max(50),
  })
  .strict();
export const strategyAllocationsSchema = z.array(strategyAllocationSchema).max(30);
export const systemFiltersSchema = z
  .object({
    currency: z.enum(['CNY', 'HKD', 'USD']).optional(),
    kind: z.string().max(40).optional(),
    accountId: z.string().max(64).optional(),
    symbol: z.string().max(32).optional(),
    versionId: z.uuid().optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .strict()
  .refine((v) => !v.from || !v.to || v.from <= v.to, '开始日期不能晚于结束日期');
export const evaluationSchema = z
  .object({
    dimensions: z
      .array(
        z
          .object({ name: z.string().max(100), score: z.number().min(0).max(100).nullable(), evidence: z.string().max(4000) })
          .strict(),
      )
      .min(1)
      .max(8),
    summary: z.string().max(6000),
    suggestions: z
      .array(
        z
          .object({
            title: z.string().max(200),
            problem: z.string().max(3000),
            tradeIds: z.array(z.string().max(100)).max(30),
            field: systemSectionSchema,
            replacement: z.string().max(8000),
            validation: z.string().max(3000),
          })
          .strict(),
      )
      .max(10),
  })
  .strict();
export const systemSaveSchema = z
  .object({
    id: z.uuid().optional(),
    baseVersionId: z.uuid().optional(),
    definition: definitionSchema,
    changeReason: z.string().trim().min(1).max(2000),
    status: systemStatusSchema.optional(),
  })
  .strict();
