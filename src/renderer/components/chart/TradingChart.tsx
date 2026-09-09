import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { dispose, init, type Chart } from 'klinecharts';
import { Button } from 'antd';
import { ChipDistribution } from './ChipDistribution';
import { inferCnVenueFromSymbol, parseInstrumentPositionKey } from '../../../shared/market/instrument-id';
import type { ChartTradeMarker } from '../../../shared/chart/trade-markers';
import type { KLineListResult } from '../../../shared/market/types';
import { applyTradeMarkersToChart } from '../../lib/chart/apply-trade-markers';
import { buildTradingChartStyles, pricePrecisionForKind } from '../../lib/chart/trading-chart-theme';
import { toChartPeriod } from '../../lib/chart/period-map';
import { applyChartIndicators } from '../../lib/chart/chart-indicators';
import { CHART_BAR_LIMIT, chartKlineRequestSymbol } from '../../lib/chart/chart-data';
import type { ChartEvent } from '../../../shared/chart/chart-events';
import { applyEventsToChart, type ChartEventHover } from '../../lib/chart/apply-chart-events';

export interface TradingChartProps {
  data?: KLineListResult;
  mainIndicators: string[];
  subIndicators: string[];
  paneHeights: Record<string, number>;
  tradeMarkers: ChartTradeMarker[];
  showTradeMarkers: boolean;
  events?: ChartEvent[];
  showEvents?: boolean;
  onPaneHeightsChange: (heights: Record<string, number>) => void;
  onLoadError?: (message: string) => void;
  onDayClick?: (timestamp: number) => void;
}

const CHART_LAYOUT = { pane: { height: 72, minHeight: 36 } } as const;

/** Keep one canvas alive and swap only when the next symbol's bars are ready. */
export function TradingChart(props: TradingChartProps): React.JSX.Element {
  const { data, mainIndicators, subIndicators, tradeMarkers, showTradeMarkers, events, showEvents } = props;
  const [hoveredEvent, setHoveredEvent] = useState<ChartEventHover | null>(null);
  const [showChips, setShowChips] = useState(true);
  const [chipDay, setChipDay] = useState<{ data: KLineListResult; timestamp?: number }>();
  const venue = data ? (parseInstrumentPositionKey(data.symbol)?.venue ?? inferCnVenueFromSymbol(data.symbol)) : null;
  const canShowChips = data?.kind === 'stock' && data.period === '1d' && (venue === 'SH' || venue === 'SZ');
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<Chart | null>(null);
  const generationRef = useRef(0);
  const propsRef = useRef(props);

  useLayoutEffect(() => {
    propsRef.current = props;
  });

  const refreshTradeMarkers = useCallback((chart: Chart): void => {
    const current = propsRef.current;
    applyTradeMarkersToChart(chart, current.tradeMarkers, { visible: current.showTradeMarkers });
    applyEventsToChart(chart, current.events ?? [], {
      visible: current.showEvents !== false,
      period: current.data?.period ?? '1d',
      onHover: setHoveredEvent,
    });
  }, []);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const chart = init(container, {
      styles: buildTradingChartStyles(propsRef.current.data?.kind),
      layout: CHART_LAYOUT,
    });
    if (!chart) return;
    chartRef.current = chart;

    chart.setDataLoader({
      getBars: ({ type, timestamp, callback }) => {
        const current = propsRef.current.data;
        if (!current || type === 'backward') {
          callback([], false);
          return;
        }
        if (type === 'init') {
          // Initial bars are already cached: no empty frame or second IPC request.
          callback(current.bars, { forward: current.hasMoreHistory, backward: false });
          return;
        }
        const generation = generationRef.current;
        void window.desktop.market
          .listKlines(
            chartKlineRequestSymbol(current.symbol),
            current.period,
            current.adjust,
            CHART_BAR_LIMIT,
            timestamp ?? undefined,
          )
          .then(
            (result) => {
              if (chartRef.current !== chart || generation !== generationRef.current) return;
              callback(result.bars, { forward: result.hasMoreHistory, backward: false });
              refreshTradeMarkers(chart);
            },
            (reason) => {
              if (chartRef.current !== chart || generation !== generationRef.current) return;
              callback([], false);
              propsRef.current.onLoadError?.(reason instanceof Error ? reason.message : '历史 K 线加载失败');
            },
          );
      },
    });

    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingHeights: Record<string, number> | undefined;
    const saveHeights = (): void => {
      if (!pendingHeights) return;
      propsRef.current.onPaneHeightsChange(pendingHeights);
      pendingHeights = undefined;
    };
    const onPaneDrag = (): void => {
      const panes = chart.getPaneOptions();
      if (!Array.isArray(panes)) return;
      // A separator changes BOTH adjacent panes; remember every indicator pane.
      pendingHeights = Object.fromEntries(
        panes.filter((pane) => pane.id.startsWith('chart_indicator_')).map((pane) => [pane.id, Math.round(pane.height)]),
      );
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveHeights, 120);
    };
    chart.subscribeAction('onPaneDrag', onPaneDrag);
    const onCandleClick = (event: unknown): void => {
      const current = propsRef.current;
      const timestamp = (event as { data?: { current?: { timestamp?: number } } } | null)?.data?.current?.timestamp;
      if (current.data?.period === '1d' && current.data.kind !== 'otc_fund' && typeof timestamp === 'number') {
        current.onDayClick?.(timestamp);
      }
    };
    chart.subscribeAction('onCandleBarClick', onCandleClick);
    const onCrosshair = (event: unknown): void => {
      const current = propsRef.current.data;
      if (!current) return;
      const crosshair = event as { x?: number; kLineData?: { timestamp?: number } } | null;
      const points = typeof crosshair?.x === 'number' ? chart.convertFromPixel([{ x: crosshair.x }]) : undefined;
      const point = Array.isArray(points) ? points[0] : points;
      const timestamp = crosshair?.kLineData?.timestamp ?? point?.timestamp;
      setChipDay((previous) =>
        previous?.data === current && previous.timestamp === timestamp ? previous : { data: current, timestamp },
      );
    };
    chart.subscribeAction('onCrosshairChange', onCrosshair);
    const resizeObserver = new ResizeObserver(() => chart.resize());
    resizeObserver.observe(container);

    return () => {
      clearTimeout(saveTimer);
      saveHeights();
      generationRef.current += 1;
      chart.unsubscribeAction('onPaneDrag', onPaneDrag);
      chart.unsubscribeAction('onCandleBarClick', onCandleClick);
      chart.unsubscribeAction('onCrosshairChange', onCrosshair);
      resizeObserver.disconnect();
      dispose(container);
      chartRef.current = null;
    };
  }, [refreshTradeMarkers]);

  useLayoutEffect(() => {
    const chart = chartRef.current;
    if (!chart || !data) return;
    generationRef.current += 1;
    chart.setStyles(buildTradingChartStyles(data.kind));
    chart.setSymbol({
      ticker: data.name ? `${data.name} (${data.symbol})` : data.symbol,
      pricePrecision: pricePrecisionForKind(data.kind),
      volumePrecision: 0,
    });
    chart.setPeriod(toChartPeriod(data.period));
    refreshTradeMarkers(chart);
    chart.resize();
  }, [data, refreshTradeMarkers]);

  useLayoutEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    applyChartIndicators(chart, mainIndicators, subIndicators, propsRef.current.paneHeights);
    chart.resize();
  }, [mainIndicators, subIndicators]);

  useLayoutEffect(() => {
    const chart = chartRef.current;
    if (chart) refreshTradeMarkers(chart);
  }, [tradeMarkers, showTradeMarkers, events, showEvents, refreshTradeMarkers]);

  return (
    <div className="trading-chart-with-chips">
      <div className="trading-chart-frame" onMouseLeave={() => setHoveredEvent(null)}>
        <div className="trading-chart-host" ref={containerRef} />
        {canShowChips && (
          <Button size="small" className="chip-toggle" onClick={() => setShowChips(!showChips)}>
            {showChips ? '收起筹码' : '筹码分布'}
          </Button>
        )}
        {hoveredEvent ? (
          <div
            className="chart-event-tooltip"
            role="tooltip"
            style={{
              left: `clamp(8px, ${hoveredEvent.x + 12}px, calc(100% - 360px))`,
              bottom: `max(8px, calc(100% - ${hoveredEvent.y}px + 16px))`,
            }}
          >
            {hoveredEvent.events.map((event) => (
              <div key={event.id}>
                <strong>
                  {event.date} · {event.title}
                </strong>
                {event.details.map((detail, index) => (
                  <p key={index}>{detail}</p>
                ))}
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {canShowChips && showChips && data && (
        <ChipDistribution data={data} timestamp={chipDay?.data === data ? chipDay.timestamp : undefined} />
      )}
    </div>
  );
}
