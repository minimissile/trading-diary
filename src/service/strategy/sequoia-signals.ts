import type { StrategyBar } from '../../shared/strategy/types';

interface SequoiaSignal {
  score: number;
  reasons: string[];
}

const average = (bars: readonly StrategyBar[], field: 'close' | 'volume'): number =>
  bars.reduce((sum, bar) => sum + bar[field], 0) / bars.length;

// Independent TypeScript implementation of the rules documented in docs/STRATEGY_SELECTION.md.
// The caller supplies date-truncated, validated bars. No data fetching or persistence happens here.
export function evaluateSequoiaSignal(
  strategyId: 'ma-volume' | 'high-tight-flag',
  bars: readonly StrategyBar[],
): SequoiaSignal | null {
  const last = bars.at(-1);
  if (!last || last.volume <= 0) return null;

  if (strategyId === 'ma-volume') {
    if (bars.length < 21) return null;
    const previousFast = average(bars.slice(-6, -1), 'close');
    const previousSlow = average(bars.slice(-21, -1), 'close');
    const fast = average(bars.slice(-5), 'close');
    const slow = average(bars.slice(-20), 'close');
    const volumeMean = average(bars.slice(-20), 'volume');
    if (!(previousFast < previousSlow && fast > slow && volumeMean > 0 && last.volume > volumeMean * 1.5)) return null;
    const volumeMultiple = last.volume / volumeMean;
    return {
      score: volumeMultiple,
      reasons: [
        '5 日均线今日上穿 20 日均线',
        `MA5 ${fast.toFixed(2)} > MA20 ${slow.toFixed(2)}（前复权）`,
        `成交量为含当日 20 日均量的 ${volumeMultiple.toFixed(2)} 倍`,
      ],
    };
  }

  if (bars.length < 40) return null;
  const recent40 = bars.slice(-40);
  const recent10 = bars.slice(-10);
  const high40 = Math.max(...recent40.map((bar) => bar.high));
  const low40 = Math.min(...recent40.map((bar) => bar.low));
  const high10 = Math.max(...recent10.map((bar) => bar.high));
  const low10 = Math.min(...recent10.map((bar) => bar.low));
  const previousVolumeMean = average(bars.slice(-21, -1), 'volume');
  if (!(low40 > 0 && low10 > 0 && previousVolumeMean > 0)) return null;
  const range40 = high40 / low40;
  const range10 = high10 / low10;
  if (!(range40 > 1.6 && range10 < 1.15 && low10 >= high40 * 0.8 && last.volume < previousVolumeMean * 0.6)) return null;
  const amplitude = (range10 - 1) * 100;
  return {
    score: 100 - amplitude,
    reasons: [
      `近 40 日高低价比 ${range40.toFixed(2)}`,
      `近 10 日振幅 ${amplitude.toFixed(2)}%，低点为 40 日高点的 ${((low10 / high40) * 100).toFixed(2)}%`,
      `量比 ${(last.volume / previousVolumeMean).toFixed(2)} 倍，高位缩量整理（未要求突破）`,
    ],
  };
}
