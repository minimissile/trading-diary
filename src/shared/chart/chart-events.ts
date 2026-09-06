import { z } from 'zod';
import type { KLineBar, KLinePeriod } from '../market/types';

/** Optional source annotations understood by the shared chart, independent of any business page. */
export const chartEventSchema = z.object({
  id: z.string().min(1),
  date: z.iso.date(),
  label: z.string().min(1).max(4),
  title: z.string(),
  details: z.array(z.string()),
});
export type ChartEvent = z.infer<typeof chartEventSchema>;
export interface ChartEventAnchor {
  timestamp: number;
  events: ChartEvent[];
}

const DAY = 86_400_000;
const CHINA_OFFSET = 8 * 60 * 60_000;

function bucket(date: string, period: KLinePeriod): string {
  if (period === '1M') return date.slice(0, 7);
  if (period === '1w') {
    const day = new Date(`${date}T00:00:00Z`);
    return new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
  }
  return date;
}

/** Match calendar periods exactly; never move a missing/out-of-range event onto a neighbouring day. */
export function prepareChartEventsForBars(
  events: readonly ChartEvent[],
  bars: readonly Pick<KLineBar, 'timestamp'>[],
  period: KLinePeriod,
): ChartEventAnchor[] {
  const byPeriod = new Map<string, number>();
  for (const bar of bars) {
    const date = new Date(bar.timestamp + CHINA_OFFSET).toISOString().slice(0, 10);
    byPeriod.set(bucket(date, period), bar.timestamp);
  }
  const anchors = new Map<number, ChartEvent[]>();
  const seen = new Set<string>();
  for (const event of events) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    const timestamp = byPeriod.get(bucket(event.date, period));
    if (timestamp === undefined) continue;
    const group = anchors.get(timestamp) ?? [];
    group.push(event);
    anchors.set(timestamp, group);
  }
  return [...anchors]
    .sort(([a], [b]) => a - b)
    .map(([timestamp, group]) => ({
      timestamp,
      events: [...group].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)),
    }));
}
