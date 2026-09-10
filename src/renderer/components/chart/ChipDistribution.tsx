import { useMemo } from 'react';
import { estimateChips } from '../../../shared/chart/chip-distribution';
import type { KLineListResult } from '../../../shared/market/types';

export function ChipDistribution({ data, timestamp }: { data: KLineListResult; timestamp?: number }) {
  const result = useMemo(() => estimateChips(data.bars, timestamp), [data, timestamp]);
  const maxPercent = 'error' in result ? 1 : Math.max(...result.bins.map((bin) => bin.percent));
  return (
    <aside className="chip-panel" aria-label="筹码分布估算">
      <strong>
        筹码分布 <small>本地估算</small>
      </strong>
      {'error' in result ? (
        <p role="status">{result.error}</p>
      ) : (
        <>
          <small>{new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(result.timestamp)} · 独立价格轴</small>
          <svg viewBox="0 0 260 300" role="img" aria-label="各价位筹码占比，红色获利盘，绿色套牢盘">
            {result.bins.map((bin, i) => (
              <rect
                key={i}
                x={44}
                y={285 - i * 1.8}
                width={(bin.percent / maxPercent) * 210}
                height={1.6}
                fill={bin.price <= result.close ? 'var(--td-color-profit)' : 'var(--td-color-loss)'}
              >
                <title>
                  {bin.price.toFixed(2)} 元：{bin.percent.toFixed(2)}%
                </title>
              </rect>
            ))}
            {[0, 75, 149].map((i) => (
              <text key={i} x={38} y={289 - i * 1.8} textAnchor="end" fill="currentColor" fontSize={10}>
                {result.bins[i]!.price.toFixed(2)}
              </text>
            ))}
          </svg>
          <dl>
            <div>
              <dt>收盘获利比例</dt>
              <dd>{result.profit.toFixed(1)}%</dd>
            </div>
            <div>
              <dt>加权平均成本</dt>
              <dd>{result.average.toFixed(2)}</dd>
            </div>
            {([70, 90] as const).map((n) => {
              const range = n === 70 ? result.range70 : result.range90;
              return (
                <div key={n}>
                  <dt>{n}% 成本区间</dt>
                  <dd>
                    {range.lower.toFixed(2)}–{range.upper.toFixed(2)}
                    <small>集中度 {range.concentration.toFixed(1)}%</small>
                  </dd>
                </div>
              );
            })}
          </dl>
          <small>红：获利盘 · 绿：套牢盘</small>
          {data.bars.some((bar) => bar.turnoverRateSource === 'tonghuashun') && <small>历史换手率补充：同花顺</small>}
          <small>基于 {result.samples} 日价格与换手率估算，非真实持仓。移动十字光标查看历史。</small>
          {result.residual > 0.05 && <small>低换手样本，早期持仓影响较大。</small>}
        </>
      )}
    </aside>
  );
}
