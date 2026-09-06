import { registerOverlay, type Chart, type OverlayEvent } from 'klinecharts';
import { prepareChartEventsForBars, type ChartEvent } from '../../../shared/chart/chart-events';
import type { KLinePeriod } from '../../../shared/market/types';

export const CHART_EVENT_OVERLAY_GROUP = 'source-events';
export interface ChartEventHover {
  events: ChartEvent[];
  x: number;
  y: number;
}
interface EventStyle {
  events: ChartEvent[];
  color: string;
}
let registered = false;

function registerEventOverlay(): void {
  if (registered) return;
  registerOverlay<EventStyle>({
    name: 'chartSourceEvent',
    totalStep: 1,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, bounding, overlay }) => {
      const style = overlay.extendData;
      if (!style || !coordinates[0]) return [];
      const { x } = coordinates[0];
      // A separate event strip avoids colliding with execution markers above/below prices.
      const y = bounding.height - 14;
      const label = style.events[0]!.label + (style.events.length > 1 ? style.events.length : '');
      return [
        {
          type: 'text',
          attrs: { x, y, text: label, align: 'center', baseline: 'middle' },
          styles: {
            color: style.color,
            borderColor: style.color,
            borderSize: 1,
            borderRadius: 0,
            paddingLeft: 3,
            paddingRight: 3,
            paddingTop: 2,
            paddingBottom: 2,
            size: 11,
            weight: '600',
          },
        },
      ];
    },
  });
  registered = true;
}

export function applyEventsToChart(
  chart: Chart,
  events: readonly ChartEvent[],
  options: { visible: boolean; period: KLinePeriod; onHover: (hover: ChartEventHover | null) => void },
): void {
  registerEventOverlay();
  chart.removeOverlay({ groupId: CHART_EVENT_OVERLAY_GROUP });
  options.onHover(null);
  if (!options.visible || !events.length) return;
  const bars = chart.getDataList();
  const anchors = prepareChartEventsForBars(events, bars, options.period);
  const byTime = new Map(bars.map((bar) => [bar.timestamp, bar]));
  const color =
    typeof document === 'undefined'
      ? '#e3bb73'
      : getComputedStyle(document.documentElement).getPropertyValue('--ant-color-warning').trim() || '#e3bb73';
  if (anchors.length)
    chart.createOverlay(
      anchors.map((anchor) => ({
        name: 'chartSourceEvent',
        groupId: CHART_EVENT_OVERLAY_GROUP,
        paneId: 'candle_pane',
        lock: true,
        zLevel: 8,
        points: [{ timestamp: anchor.timestamp, value: byTime.get(anchor.timestamp)!.low }],
        extendData: { events: anchor.events, color } satisfies EventStyle,
        onMouseEnter: (event: OverlayEvent<unknown>) => {
          if (event.x !== undefined && event.y !== undefined) {
            options.onHover({ events: anchor.events, x: event.x, y: event.y });
          }
        },
        onMouseLeave: () => options.onHover(null),
      })),
    );
}
