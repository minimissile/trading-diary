import { z } from 'zod';

export const systemKindLabels = { discretionary: '经验策略', programmatic: '程序化策略' } as const;
export const metricLabels = {
  close: '收盘价',
  ma5: 'MA5',
  ma10: 'MA10',
  ma20: 'MA20',
  ma60: 'MA60',
  volumeRatio: '量比',
  rsi14: 'RSI14',
  pnlPct: '持仓收益率 %',
  holdingDays: '持仓天数',
  positionPct: '当前仓位 %',
} as const;
export const metricSchema = z.enum([
  'close',
  'ma5',
  'ma10',
  'ma20',
  'ma60',
  'volumeRatio',
  'rsi14',
  'pnlPct',
  'holdingDays',
  'positionPct',
]);
export type ProgramMetric = z.infer<typeof metricSchema>;
export const operatorLabels = { gt: '大于', gte: '大于等于', lt: '小于', lte: '小于等于' } as const;
export const conditionSchema = z
  .object({
    metric: metricSchema,
    operator: z.enum(['gt', 'gte', 'lt', 'lte']),
    target: z.discriminatedUnion('type', [
      z.object({ type: z.literal('number'), value: z.number().finite().min(-1e9).max(1e9) }).strict(),
      z.object({ type: z.literal('metric'), metric: metricSchema }).strict(),
    ]),
  })
  .strict();
export const programSchema = z
  .object({
    schemaVersion: z.literal(1),
    timeframe: z.literal('1d'),
    entry: z.array(conditionSchema).min(1).max(20),
    exit: z.array(conditionSchema).min(1).max(20),
    maxPositionPct: z.number().finite().positive().max(100),
    stopLossPct: z.number().finite().positive().max(100),
    takeProfitPct: z.number().finite().positive().max(10000),
  })
  .strict();
export type SystemProgram = z.infer<typeof programSchema>;
export type ProgramCondition = z.infer<typeof conditionSchema>;
export const feasibilitySchema = z
  .object({
    verdict: z.enum(['ready', 'needs_clarification', 'unsuitable']),
    summary: z.string().trim().min(1).max(4000),
    dimensions: z
      .array(
        z
          .object({
            name: z.string().min(1).max(100),
            assessment: z.string().min(1).max(2000),
            status: z.enum(['ready', 'missing', 'manual']),
          })
          .strict(),
      )
      .min(1)
      .max(10),
    blockers: z.array(z.string().min(1).max(1000)).max(20),
    questions: z.array(z.string().min(1).max(1000)).max(20),
    assumptions: z.array(z.string().min(1).max(1000)).max(20),
    validationPlan: z.array(z.string().min(1).max(1000)).min(1).max(20),
    program: programSchema.nullable(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (
      v.verdict === 'ready' &&
      (!v.program || v.blockers.length || v.questions.length || v.dimensions.some((d) => d.status !== 'ready'))
    )
      ctx.addIssue({ code: 'custom', message: '可升级结论必须有完整规则，且没有待澄清或人工条件' });
    if (v.verdict !== 'ready' && v.program !== null)
      ctx.addIssue({ code: 'custom', message: '未满足升级条件时不能生成可执行规则' });
  });
export type SystemFeasibility = z.infer<typeof feasibilitySchema>;
export interface SystemAutomationReport {
  id: string;
  systemId: string;
  versionId: string;
  createdAt: string;
  model: string;
  analysis: SystemFeasibility;
}
export const verdictLabels = {
  ready: '可生成程序化草案',
  needs_clarification: '需补充规则',
  unsuitable: '暂不适合程序化',
} as const;

export const programSnapshotSchema = z
  .object({
    close: z.number().finite().positive().optional(),
    ma5: z.number().finite().positive().optional(),
    ma10: z.number().finite().positive().optional(),
    ma20: z.number().finite().positive().optional(),
    ma60: z.number().finite().positive().optional(),
    volumeRatio: z.number().finite().nonnegative().optional(),
    rsi14: z.number().finite().min(0).max(100).optional(),
    pnlPct: z.number().finite().min(-100).optional(),
    holdingDays: z.number().int().nonnegative().optional(),
    positionPct: z.number().finite().min(0).max(100),
  })
  .strict();
export type ProgramSnapshot = z.infer<typeof programSnapshotSchema>;
export interface ProgramResult {
  signal: 'buy' | 'sell' | 'hold' | 'insufficient_data';
  reason: string;
  targetPositionPct: number | null;
  checks: Array<{ rule: string; passed: boolean | null }>;
}
export function conditionLabel(c: ProgramCondition): string {
  return `${metricLabels[c.metric]} ${operatorLabels[c.operator]} ${c.target.type === 'metric' ? metricLabels[c.target.metric] : c.target.value}`;
}
/** Deterministic daily-close signal interpreter. No orders, I/O, eval, or arbitrary code. */
export function runSystemProgram(raw: SystemProgram, rawSnapshot: ProgramSnapshot): ProgramResult {
  const program = programSchema.parse(raw),
    snapshot = programSnapshotSchema.parse(rawSnapshot);
  const held = snapshot.positionPct > 0;
  const checks: ProgramResult['checks'] = [];
  const result = (signal: ProgramResult['signal'], reason: string, targetPositionPct: number | null = null): ProgramResult => ({
    signal,
    reason,
    targetPositionPct,
    checks,
  });
  if (held) {
    if (snapshot.pnlPct === undefined) return result('insufficient_data', '缺少持仓收益率，无法检查止损与止盈');
    checks.push({ rule: `止损：收益率 ≤ -${program.stopLossPct}%`, passed: snapshot.pnlPct <= -program.stopLossPct });
    if (snapshot.pnlPct <= -program.stopLossPct) return result('sell', '触发止损', 0);
    checks.push({ rule: `止盈：收益率 ≥ ${program.takeProfitPct}%`, passed: snapshot.pnlPct >= program.takeProfitPct });
    if (snapshot.pnlPct >= program.takeProfitPct) return result('sell', '触发止盈', 0);
    if (snapshot.positionPct > program.maxPositionPct)
      return result('sell', '仓位超过上限，减仓至目标比例', program.maxPositionPct);
  }
  const conditions = held ? program.exit : program.entry;
  for (const condition of conditions) {
    const left = snapshot[condition.metric];
    const right = condition.target.type === 'metric' ? snapshot[condition.target.metric] : condition.target.value;
    const passed =
      left === undefined || right === undefined
        ? null
        : condition.operator === 'gt'
          ? left > right
          : condition.operator === 'gte'
            ? left >= right
            : condition.operator === 'lt'
              ? left < right
              : left <= right;
    checks.push({ rule: conditionLabel(condition), passed });
  }
  if (checks.some((c) => c.passed === null)) return result('insufficient_data', '缺少规则所需指标，请补齐数据后重试');
  if (checks.slice(-conditions.length).every((c) => c.passed))
    return result(held ? 'sell' : 'buy', held ? '全部出场条件成立' : '全部入场条件成立', held ? 0 : program.maxPositionPct);
  return result('hold', held ? '继续持有，出场条件未全部成立' : '保持空仓，入场条件未全部成立');
}

export const emptyProgram = (): SystemProgram => ({
  schemaVersion: 1,
  timeframe: '1d',
  entry: [],
  exit: [],
  maxPositionPct: 0,
  stopLossPct: 0,
  takeProfitPct: 0,
});
