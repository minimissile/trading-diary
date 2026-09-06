import { z } from 'zod';
import type { InstrumentKind } from '../../../shared/market/types';
import { chartEventSchema, type ChartEvent } from '../../../shared/chart/chart-events';
import { chartMainIndicatorOptions, chartSubIndicatorOptions } from './period-map';

export interface ChartStock {
  symbol: string;
  name: string;
  kind?: InstrumentKind;
  events?: ChartEvent[];
}

const settingsSchema = z.object({
  viewMode: z.enum(['kline', 'intraday']).default('kline'),
  period: z.enum(['1m', '5m', '15m', '30m', '60m', '1d', '1w', '1M']),
  adjust: z.enum(['none', 'forward', 'backward']),
  mainIndicators: z.array(z.enum(chartMainIndicatorOptions)),
  subIndicators: z.array(z.enum(chartSubIndicatorOptions)),
  movingAveragePlacement: z
    .object({
      MA: z.enum(['main', 'sub']),
      EMA: z.enum(['main', 'sub']),
    })
    .default({ MA: 'main', EMA: 'main' }),
  showTradeMarkers: z.boolean(),
  showEvents: z.boolean().default(true),
  paneHeights: z.record(z.string(), z.number().finite().min(36)).default({}),
});

const sessionSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    returnTo: z.string().refine((value) => value.startsWith('/') && !value.startsWith('//')),
    items: z
      .array(
        z.object({
          symbol: z.string().min(1),
          name: z.string(),
          kind: z.enum(['stock', 'etf', 'lof', 'otc_fund']).optional(),
          events: z.array(chartEventSchema).optional(),
        }),
      )
      .min(1),
    selectedSymbol: z.string(),
    settings: settingsSchema,
  })
  .refine((session) => session.items.some((item) => item.symbol === session.selectedSymbol));

export type ChartSettings = z.infer<typeof settingsSchema>;
export type ChartSession = z.infer<typeof sessionSchema>;
export const defaultChartSettings: ChartSettings = {
  viewMode: 'kline',
  period: '1d',
  adjust: 'forward',
  mainIndicators: ['MA', 'BOLL'],
  subIndicators: ['VOL', 'MACD'],
  movingAveragePlacement: { MA: 'main', EMA: 'main' },
  showTradeMarkers: true,
  showEvents: true,
  paneHeights: {},
};

const storageKey = 'trading-diary:chart-sessions:v1';
const preferencesKey = 'trading-diary:chart-preferences:v1';
let sessions: Map<string, ChartSession> | undefined;
let preferences: ChartSettings | undefined;

/** Shared preferences outlive individual stock collections and window restarts. */
export function readChartSettings(fallback: ChartSettings = defaultChartSettings): ChartSettings {
  if (preferences) return structuredClone(preferences);
  try {
    const parsed = settingsSchema.safeParse(JSON.parse(localStorage.getItem(preferencesKey) ?? 'null'));
    if (parsed.success) preferences = parsed.data;
  } catch {
    // A disabled store still permits in-memory preferences for this window.
  }
  return structuredClone(preferences ?? fallback);
}

export function saveChartSettings(settings: ChartSettings): void {
  preferences = settingsSchema.parse(settings);
  try {
    localStorage.setItem(preferencesKey, JSON.stringify(preferences));
  } catch {
    // Keep the current window's preferences if persistent storage is unavailable.
  }
}

function getSessions(): Map<string, ChartSession> {
  if (sessions) return sessions;
  sessions = new Map();
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]') as unknown;
    if (Array.isArray(saved)) {
      for (const item of saved.slice(-20)) {
        const result = sessionSchema.safeParse(item);
        if (result.success) sessions.set(result.data.id, result.data);
      }
    }
  } catch {
    // Storage may be unavailable; browsing still works in memory.
  }
  return sessions;
}

function saveSession(session: ChartSession): void {
  const registry = getSessions();
  registry.delete(session.id);
  registry.set(session.id, session);
  while (registry.size > 20) registry.delete(registry.keys().next().value!);
  try {
    sessionStorage.setItem(storageKey, JSON.stringify([...registry.values()]));
  } catch {
    // A full or disabled session store must not block opening a chart.
  }
}

/** Register the source's ordered snapshot. Navigation carries only its ID and active symbol. */
export function createChartSession(input: {
  title: string;
  returnTo: string;
  items: readonly ChartStock[];
  selectedSymbol: string;
}): ChartSession | null {
  const unique = new Map<string, ChartStock>();
  for (const item of input.items) {
    const symbol = item.symbol.trim().toUpperCase();
    if (symbol && !unique.has(symbol)) {
      unique.set(symbol, {
        symbol,
        name: item.name,
        kind: item.kind,
        ...(item.events ? { events: structuredClone(item.events) } : {}),
      });
    }
  }
  const items = [...unique.values()];
  if (!items.length) return null;
  const requested = input.selectedSymbol.trim().toUpperCase();
  const session: ChartSession = {
    id: crypto.randomUUID(),
    title: input.title,
    returnTo: input.returnTo.startsWith('/') && !input.returnTo.startsWith('//') ? input.returnTo : '/positions',
    items,
    selectedSymbol: unique.has(requested) ? requested : items[0]!.symbol,
    settings: readChartSettings(),
  };
  saveSession(session);
  return session;
}

export function getChartSession(id: string | undefined): ChartSession | undefined {
  return id ? getSessions().get(id) : undefined;
}

export function updateChartSession(id: string, patch: Partial<Pick<ChartSession, 'selectedSymbol' | 'settings'>>): void {
  const session = getChartSession(id);
  if (!session) return;
  if (patch.selectedSymbol && !session.items.some((item) => item.symbol === patch.selectedSymbol)) return;
  if (patch.settings) saveChartSettings(patch.settings);
  saveSession({ ...session, ...patch });
}
