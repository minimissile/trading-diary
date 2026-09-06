import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Empty, Spin } from 'antd';
import { useState } from 'react';
import type { IntradayPoint, IntradayResult } from '../../../shared/market/types';

export function IntradayChart({
  symbol,
  name,
  date,
  revision = 0,
}: {
  symbol: string;
  name: string;
  date?: string;
  revision?: number;
}): React.JSX.Element {
  const query = useQuery({
    queryKey: ['chart-workspace', 'intraday', symbol, date ?? 'latest', revision],
    queryFn: () => window.desktop.market.getIntraday(symbol, date),
    staleTime: date ? 60_000 : 15_000,
    gcTime: 5 * 60_000,
    refetchInterval: date ? false : 15_000,
    placeholderData: undefined,
    retry: false,
  });
  if (!query.data)
    return (
      <div className="intraday-state">
        {query.isError ? (
          <Alert
            type="error"
            showIcon
            title="分时行情加载失败"
            description={query.error.message}
            action={<Button onClick={() => void query.refetch()}>重试</Button>}
          />
        ) : (
          <Spin description="正在加载分时行情" />
        )}
      </div>
    );
  if (!query.data.points.length)
    return (
      <div className="intraday-state">
        <Empty description={`${date ?? ''} 暂无分时数据`}>
          <p>
            {query.data.source === 'tdx'
              ? '该日期没有分时记录，可能为休市、停牌或数据源尚未收录。'
              : '当前行情源未返回所选日期的分时记录。'}
          </p>
          {query.data.availableDates.length ? <p>可用日期：{query.data.availableDates.join('、')}</p> : null}
          <Button onClick={() => void query.refetch()}>重新加载</Button>
        </Empty>
      </div>
    );
  return (
    <div className="intraday-panel">
      {query.isError ? (
        <Alert
          banner
          type="warning"
          title="分时更新失败，当前保留上次行情"
          action={
            <Button size="small" onClick={() => void query.refetch()}>
              重试
            </Button>
          }
        />
      ) : null}
      <IntradayPlot key={`${symbol}:${query.data.date}`} name={name} data={query.data} live={!date} />
    </div>
  );
}

function sessionMinute(time: string): number {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const total = hour * 60 + minute;
  return Math.max(0, Math.min(240, total - 570 - (total >= 780 ? 90 : 0)));
}

function IntradayPlot({ name, data, live }: { name: string; data: IntradayResult; live: boolean }): React.JSX.Element {
  const [hoverMinute, setHoverMinute] = useState<number | null>(null);
  const points = data.points;
  const current =
    hoverMinute === null
      ? points.at(-1)!
      : points.reduce((nearest, point) =>
          Math.abs(sessionMinute(point.time) - hoverMinute) < Math.abs(sessionMinute(nearest.time) - hoverMinute)
            ? point
            : nearest,
        );
  const baseline = data.prevClose ?? points[0]!.price;
  const values = points.flatMap((point) => [point.price, point.average ?? point.price]);
  const span = Math.max(...values.map((price) => Math.abs(price - baseline)), baseline * 0.005) * 1.08;
  const maxVolume = Math.max(...points.map((point) => point.volume), 1);
  const left = 70,
    right = 930,
    top = 35,
    bottom = 345,
    volumeTop = 380,
    volumeBottom = 468;
  const x = (point: IntradayPoint): number => left + (sessionMinute(point.time) / 240) * (right - left);
  const y = (price: number): number => top + ((baseline + span - price) / (2 * span)) * (bottom - top);
  const line = (average = false): string => {
    let started = false;
    return points
      .map((point) => {
        const value = average ? point.average : point.price;
        if (value === null) {
          started = false;
          return '';
        }
        const command = started ? 'L' : 'M';
        started = true;
        return `${command}${x(point)},${y(value)}`;
      })
      .join(' ');
  };
  const change = data.prevClose ? (current.price / data.prevClose - 1) * 100 : null;
  const tone = (price: number): string => (price > baseline ? 'chart-quote-up' : price < baseline ? 'chart-quote-down' : '');
  return (
    <>
      <div className="intraday-legend">
        <strong>
          {name} · {data.date}
        </strong>
        <span>{current.time}</span>
        <span className={tone(current.price)}>
          价格 {current.price.toFixed(2)}
          {change !== null ? ` (${change > 0 ? '+' : ''}${change.toFixed(2)}%)` : ''}
        </span>
        <span className="intraday-average">均价 {current.average?.toFixed(2) ?? '—'}</span>
        <span>成交量 {(current.volume / 10000).toFixed(2)} 万股 / 份</span>
        <span>昨收 {data.prevClose?.toFixed(2) ?? '—'}</span>
      </div>
      <svg
        className="intraday-plot"
        viewBox="0 0 1000 500"
        preserveAspectRatio="none"
        role="img"
        aria-label={`${name} ${data.date} 分时价格、均价与成交量`}
        tabIndex={0}
        onPointerMove={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          setHoverMinute(
            Math.max(0, Math.min(240, ((((event.clientX - bounds.left) / bounds.width) * 1000 - left) / (right - left)) * 240)),
          );
        }}
        onPointerLeave={() => setHoverMinute(null)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setHoverMinute(null);
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            setHoverMinute(
              Math.max(
                0,
                Math.min(240, (hoverMinute ?? sessionMinute(points.at(-1)!.time)) + (event.key === 'ArrowLeft' ? -1 : 1)),
              ),
            );
          }
        }}
      >
        {[0, 1, 2, 3, 4].map((index) => {
          const price = baseline + span - (index * span) / 2;
          return (
            <g key={index}>
              <line
                className={index === 2 ? 'intraday-baseline' : 'intraday-grid'}
                x1={left}
                x2={right}
                y1={y(price)}
                y2={y(price)}
              />
              <text className={tone(price)} x={left - 10} y={y(price) + 4} textAnchor="end">
                {price.toFixed(2)}
              </text>
              <text className={tone(price)} x={right + 10} y={y(price) + 4}>
                {data.prevClose ? `${((price / data.prevClose - 1) * 100).toFixed(2)}%` : ''}
              </text>
            </g>
          );
        })}
        {['09:30', '10:30', '11:30 / 13:00', '14:00', '15:00'].map((label, index) => {
          const tickX = left + (index / 4) * (right - left);
          return (
            <g key={label}>
              <line className="intraday-grid" x1={tickX} x2={tickX} y1={top} y2={volumeBottom} />
              <text x={tickX} y={492} textAnchor="middle">
                {label}
              </text>
            </g>
          );
        })}
        <path className="intraday-price-line" d={line()} />
        <path className="intraday-average-line" d={line(true)} />
        <text x={left} y={volumeTop - 12}>
          成交量
        </text>
        {points.map((point, index) => {
          const height = (point.volume / maxVolume) * (volumeBottom - volumeTop);
          return (
            <rect
              key={point.timestamp}
              className={point.price >= (points[index - 1]?.price ?? baseline) ? 'chart-quote-up' : 'chart-quote-down'}
              x={x(point) - 1.1}
              y={volumeBottom - height}
              width={2.2}
              height={height}
              fill="currentColor"
              opacity={0.7}
            />
          );
        })}
        {hoverMinute !== null ? (
          <g className="intraday-crosshair">
            <line x1={x(current)} x2={x(current)} y1={top} y2={volumeBottom} />
            <line x1={left} x2={right} y1={y(current.price)} y2={y(current.price)} />
            <circle cx={x(current)} cy={y(current.price)} r={3} />
          </g>
        ) : null}
      </svg>
      <div className="intraday-source">
        {data.source === 'tdx' ? '通达信' : data.source === 'eastmoney' ? '东方财富' : '腾讯财经'} · 分时价格不复权 · {data.date}{' '}
        · {live ? '每 15 秒更新最新交易日' : '历史分时'}
      </div>
    </>
  );
}
