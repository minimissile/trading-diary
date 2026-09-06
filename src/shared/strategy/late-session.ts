import { z } from 'zod';
import { stockStrategySymbolSchema } from '../schemas/requests/stock-strategy.requests';

const time = z
  .string()
  .regex(/^(?:09|10|11|13|14|15):[0-5]\d$/u)
  .refine(
    (value) => value >= '09:31' && value <= '15:00' && !(value > '11:30' && value < '13:01'),
    '须为连续交易时段的分钟结束时间',
  );
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u)
  .refine((value) => {
    const parsed = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
  }, '日期无效');
const positive = z.number().finite().positive();
const nonnegative = z.number().finite().nonnegative();

export const lateSessionSettingsSchema = z
  .object({
    minGain: z.number().min(0).max(20),
    maxGain: z.number().min(0).max(20),
    minVolumeRatio: z.number().min(0).max(20),
    minTurnover: z.number().min(0).max(100),
    maxTurnover: z.number().min(0).max(100),
    minMarketCapYi: positive.max(10000),
    maxMarketCapYi: positive.max(10000),
    entryStart: time.refine((value) => value >= '14:00' && value <= '14:50'),
    entryEnd: time.refine((value) => value >= '14:01' && value <= '14:55'),
    breakoutStart: time.refine((value) => value >= '13:01' && value <= '14:50'),
    breakoutEnd: time.refine((value) => value >= '13:02' && value <= '14:55'),
    pullbackTolerance: z.number().min(0.05).max(2),
    firstRed: z.boolean(),
    exitTime: time.refine((value) => value >= '09:35' && value <= '11:29'),
    stopLossPercent: z.number().min(0.1).max(20),
    takeProfitPercent: z.number().min(0.1).max(30),
    trailingPercent: z.number().min(0.1).max(10),
    topN: z.number().int().min(1).max(10),
    initialCapital: z.number().min(10000).max(100000000),
    commissionBps: z.number().min(0).max(100),
    minimumCommission: z.number().min(0).max(100),
    stampDutyBps: z.number().min(0).max(100),
    slippageBps: z.number().min(0).max(100),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const [low, high] of [
      ['minGain', 'maxGain'],
      ['minTurnover', 'maxTurnover'],
      ['minMarketCapYi', 'maxMarketCapYi'],
      ['entryStart', 'entryEnd'],
      ['breakoutStart', 'breakoutEnd'],
    ] as const) {
      if (value[low] >= value[high]) ctx.addIssue({ code: 'custom', path: [high], message: '上限必须大于下限' });
    }
    if (value.breakoutEnd > value.entryEnd)
      ctx.addIssue({ code: 'custom', path: ['breakoutEnd'], message: '突破窗口不能晚于入场截止' });
  });
export type LateSessionSettings = z.infer<typeof lateSessionSettingsSchema>;
export const DEFAULT_LATE_SESSION_SETTINGS: LateSessionSettings = {
  minGain: 3,
  maxGain: 5,
  minVolumeRatio: 1,
  minTurnover: 5,
  maxTurnover: 10,
  minMarketCapYi: 50,
  maxMarketCapYi: 200,
  entryStart: '14:30',
  entryEnd: '14:55',
  breakoutStart: '14:20',
  breakoutEnd: '14:40',
  pullbackTolerance: 0.3,
  firstRed: true,
  exitTime: '10:30',
  stopLossPercent: 2,
  takeProfitPercent: 5,
  trailingPercent: 1,
  topN: 5,
  initialCapital: 100000,
  commissionBps: 3,
  minimumCommission: 5,
  stampDutyBps: 5,
  slippageBps: 5,
};

export const lateMinuteSchema = z.object({ time, price: positive, average: positive.nullable(), volume: nonnegative }).strict();
export type LateMinute = z.infer<typeof lateMinuteSchema>;
const factSchema = z
  .object({
    time,
    volumeRatio: nonnegative.nullable(),
    turnoverRate: nonnegative.max(100).nullable(),
    marketCap: positive.nullable(),
  })
  .strict();
export type LateFacts = z.infer<typeof factSchema>;
const dailySchema = z.object({ date, open: positive, close: positive, volume: nonnegative }).strict();
export const lateDaySchema = z
  .object({
    date,
    prevClose: positive,
    open: positive,
    openingVolume: nonnegative.optional(),
    history: z.array(dailySchema).min(20).max(60),
    points: z.array(lateMinuteSchema).min(1).max(240),
    facts: z.array(factSchema).max(240),
  })
  .strict();
export type LateDay = z.infer<typeof lateDaySchema>;
export const lateBenchmarkSchema = z
  .object({ date, prevClose: positive, points: z.array(lateMinuteSchema).min(1).max(240) })
  .strict();
export type LateBenchmark = z.infer<typeof lateBenchmarkSchema>;
export const lateReplayDataSchema = z
  .object({
    version: z.literal(1),
    source: z.string().trim().min(1).max(160),
    simulated: z.boolean(),
    benchmark: z.array(lateBenchmarkSchema).min(2).max(30),
    stocks: z
      .array(
        z
          .object({
            symbol: stockStrategySymbolSchema,
            name: z.string().min(1).max(80),
            days: z.array(lateDaySchema).min(2).max(30),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict()
  .superRefine((value, ctx) => {
    const count = value.stocks.reduce((sum, stock) => sum + stock.days.reduce((n, day) => n + day.points.length, 0), 0);
    if (count > 30000) ctx.addIssue({ code: 'custom', message: '单次回放最多 30000 个股票分钟点，请缩小数据范围' });
  });
export type LateReplayData = z.infer<typeof lateReplayDataSchema>;
export const lateScanSchema = z.object({ symbols: z.array(stockStrategySymbolSchema).min(1).max(60) }).strict();

export interface LateCheck {
  id: string;
  label: string;
  status: 'pass' | 'fail' | 'missing';
  detail: string;
}
export interface LateSignal {
  symbol: string;
  name: string;
  date: string;
  time: string;
  price: number | null;
  changePercent: number | null;
  volumeRatio: number | null;
  turnoverRate: number | null;
  marketCapYi: number | null;
  relativeStrength: number | null;
  qualified: boolean;
  checks: LateCheck[];
}
export interface LateScanResult {
  id: string;
  createdAt: string;
  date: string;
  settings: LateSessionSettings;
  rows: LateSignal[];
  warnings: string[];
}
export interface LateTrade {
  symbol: string;
  name: string;
  date: string;
  time: string;
  signalTime: string;
  side: 'buy' | 'sell';
  price: number;
  quantity: number;
  fees: number;
  amount: number;
  reason: string;
  pnl: number | null;
}
export interface LateBacktestResult {
  createdAt: string;
  startDate: string;
  endDate: string;
  settings: LateSessionSettings;
  trades: LateTrade[];
  curve: { date: string; equity: number; cash: number }[];
  finalEquity: number;
  returnPercent: number;
  maxDrawdownPercent: number;
  fees: number;
  winRatePercent: number | null;
  closedTrades: number;
  openPositions: number;
  skippedOrders: number;
  warnings: string[];
}
export interface LateDatasetSummary {
  stocks: number;
  sessions: number;
  startDate: string;
  endDate: string;
  source: string;
  simulated: boolean;
}
export interface LateSessionState {
  settings: LateSessionSettings;
  lastScan: LateScanResult | null;
  dataset: LateDatasetSummary | null;
  lastBacktest: LateBacktestResult | null;
}
export interface LateSessionApi {
  getState: () => Promise<LateSessionState>;
  saveSettings: (settings: LateSessionSettings) => Promise<LateSessionSettings>;
  scan: (input: { symbols: string[] }) => Promise<LateScanResult>;
  importData: (input: LateReplayData) => Promise<LateDatasetSummary>;
  backtest: () => Promise<LateBacktestResult>;
}
