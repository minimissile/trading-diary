import type {
  LateBacktestResult,
  LateBenchmark,
  LateCheck,
  LateDay,
  LateMinute,
  LateReplayData,
  LateSessionSettings,
  LateSignal,
  LateTrade,
} from '../../shared/strategy/late-session';
import { DEFAULT_STOCK_STRATEGY_SETTINGS } from '../../shared/strategy/catalog';
import { affordableQuantity, strategyFees } from './strategy-engine';

const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
const money = (value: number): number => Math.round(value * 100) / 100;
const pct = (value: number, base: number): number => (value / base - 1) * 100;
const minuteIndex = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
export const SESSION_MINUTES = Array.from({ length: 240 }, (_, index) => {
  const value = index < 120 ? 571 + index : 781 + index - 120;
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
});

export function evaluateLateSession(
  symbol: string,
  name: string,
  day: LateDay,
  benchmark: LateBenchmark,
  at: string,
  settings: LateSessionSettings,
): LateSignal {
  const points = day.points.filter((point) => point.time <= at);
  const last = points.at(-1);
  const history = day.history.filter((bar) => bar.date < day.date);
  const facts = day.facts.filter((fact) => fact.time <= at).at(-1);
  const freshFacts = facts && minuteIndex(at) - minuteIndex(facts.time) <= 2 ? facts : undefined;
  const checks: LateCheck[] = [];
  const add = (id: string, label: string, pass: boolean | null, detail: string): void => {
    checks.push({ id, label, status: pass === null ? 'missing' : pass ? 'pass' : 'fail', detail });
  };
  const change = last ? pct(last.price, day.prevClose) : null;
  const cap = freshFacts?.marketCap ? freshFacts.marketCap / 1e8 : null;
  const validTimes = SESSION_MINUTES.filter((time) => time <= (last?.time ?? ''));
  const complete =
    validTimes.length > 0 &&
    validTimes.every((time, index) => points[index]?.time === time) &&
    points.length === validTimes.length;
  const fresh = last && minuteIndex(at) - minuteIndex(last.time) <= 2;
  add(
    'coverage',
    '分钟数据完整且及时',
    complete && fresh ? true : null,
    `需要 09:31 起连续分钟点；最新 ${last?.time ?? '无'}，评估 ${at}`,
  );
  add(
    'session',
    '尾盘入场时段',
    at >= settings.entryStart && at <= settings.entryEnd,
    `${settings.entryStart}–${settings.entryEnd}，最后一根完整分钟线 ${last?.time ?? '无'}`,
  );
  add('security', '沪深普通 A 股', !/ST|退/iu.test(name), '排除名称含 ST 或退市标记的证券');
  add(
    'gain',
    '当日涨幅',
    change === null ? null : change >= settings.minGain - 1e-9 && change <= settings.maxGain + 1e-9,
    `${change?.toFixed(2) ?? '缺失'}%；要求 ${settings.minGain}% ≤ 涨幅 ≤ ${settings.maxGain}%`,
  );
  add(
    'ratio',
    '量比',
    freshFacts?.volumeRatio == null ? null : freshFacts.volumeRatio > settings.minVolumeRatio,
    `${freshFacts?.volumeRatio ?? '缺失'}；要求 > ${settings.minVolumeRatio}`,
  );
  add(
    'turnover',
    '换手率',
    freshFacts?.turnoverRate == null
      ? null
      : freshFacts.turnoverRate > settings.minTurnover && freshFacts.turnoverRate < settings.maxTurnover,
    `${freshFacts?.turnoverRate ?? '缺失'}%；要求 > ${settings.minTurnover}% 且 < ${settings.maxTurnover}%`,
  );
  add(
    'cap',
    '总市值',
    cap === null ? null : cap > settings.minMarketCapYi && cap < settings.maxMarketCapYi,
    `${cap?.toFixed(2) ?? '缺失'} 亿元；要求 > ${settings.minMarketCapYi} 且 < ${settings.maxMarketCapYi} 亿元`,
  );
  const volume = points.reduce((sum, point) => sum + point.volume, day.openingVolume ?? 0);
  const previous = history.at(-1),
    before = history.at(-2);
  add(
    'volume',
    '近三日持续放量',
    previous && before && complete ? before.volume < previous.volume && previous.volume < volume : null,
    '前两完整交易日成交量递增，今日截至评估时刻累计量继续超过昨日；不推算全天成交量',
  );
  const closes = last ? [...history.slice(-19).map((bar) => bar.close), last.price] : [];
  const ma5 = mean(closes.slice(-5)),
    ma10 = mean(closes.slice(-10)),
    ma20 = mean(closes.slice(-20));
  add(
    'daily-ma',
    '日线均线多头',
    closes.length >= 20 ? ma5 > ma10 && ma10 > ma20 : null,
    `MA5 ${ma5.toFixed(2)} > MA10 ${ma10.toFixed(2)} > MA20 ${ma20.toFixed(2)}；今日以当前价参与计算`,
  );
  add(
    'first-red',
    '首阳',
    !settings.firstRed ? true : previous && last ? previous.close <= previous.open && last.price > day.open : null,
    settings.firstRed ? '前一交易日收阴或平盘，今日当前价高于开盘价' : '未启用首阳约束',
  );
  const hasAverage = complete && points.every((point) => point.average !== null && point.average > 0);
  add(
    'vwap',
    '全天位于分时均价线上方',
    hasAverage ? points.every((point) => point.price + 1e-8 >= point.average!) : null,
    '逐分钟收盘价不低于当时成交均价；不使用简单均价替代缺失 VWAP',
  );
  const benchmarkMap = new Map(benchmark.points.filter((point) => point.time <= at).map((point) => [point.time, point]));
  const lastBenchmark = last ? benchmarkMap.get(last.time) : undefined;
  const strength = last && lastBenchmark ? pct(last.price, day.prevClose) - pct(lastBenchmark.price, benchmark.prevClose) : null;
  const aligned = complete && benchmark.date === day.date && points.every((point) => benchmarkMap.has(point.time));
  add(
    'relative',
    '分时强于沪深 300',
    aligned
      ? points.every(
          (point) => pct(point.price, day.prevClose) + 1e-8 >= pct(benchmarkMap.get(point.time)!.price, benchmark.prevClose),
        ) && strength! > 0
      : null,
    `逐分钟相对昨收涨幅不弱于指数，当前领先 ${strength?.toFixed(2) ?? '缺失'} 个百分点`,
  );
  const tenCloses = points.filter((point) => Number(point.time.slice(3)) % 10 === 0).map((point) => point.price);
  const maNow = mean(tenCloses.slice(-5)),
    maPrev = mean(tenCloses.slice(-6, -1)),
    maBefore = mean(tenCloses.slice(-7, -2));
  add(
    'ten-ma',
    '10 分钟 MA5 刚拐头向上',
    complete && tenCloses.length >= 7 ? maPrev <= maBefore + 1e-8 && maNow > maPrev : null,
    '仅使用已结束的 10 分钟周期；最近一次 MA5 斜率由非正转为正，MA5 指 5 根 10 分钟收盘价',
  );
  let high = -Infinity;
  const breakouts: number[] = [];
  points.forEach((point, index) => {
    if (point.time >= settings.breakoutStart && point.time <= settings.breakoutEnd && point.price > high && index > 0)
      breakouts.push(index);
    high = Math.max(high, point.price);
  });
  let confirmed: string | null = null;
  for (const breakout of breakouts) {
    for (let index = breakout + 1; index < points.length - 1; index++) {
      const touch = points[index]!,
        bounce = points[index + 1]!;
      if (
        touch.average &&
        bounce.average &&
        touch.price >= touch.average &&
        pct(touch.price, touch.average) <= settings.pullbackTolerance &&
        bounce.price >= touch.price &&
        bounce.price >= bounce.average
      ) {
        confirmed = bounce.time;
        break;
      }
    }
    if (confirmed) break;
  }
  add(
    'breakout',
    '尾盘创新高后回踩不破',
    hasAverage ? confirmed !== null : null,
    `${settings.breakoutStart}–${settings.breakoutEnd} 创此前分钟收盘新高；随后距 VWAP ≤ ${settings.pullbackTolerance}% 且不跌破，下一分钟企稳${confirmed ? `，${confirmed} 确认` : '，尚未确认'}`,
  );
  return {
    symbol,
    name,
    date: day.date,
    time: at,
    price: last?.price ?? null,
    changePercent: change,
    volumeRatio: freshFacts?.volumeRatio ?? null,
    turnoverRate: freshFacts?.turnoverRate ?? null,
    marketCapYi: cap,
    relativeStrength: strength,
    qualified: checks.every((check) => check.status === 'pass'),
    checks,
  };
}

/** 完整回放必须明确每一个交易日，禁止把缺少行情当作停牌或跳过失败标的。 */
export function validateLateReplay(data: LateReplayData): void {
  const dates = data.benchmark.map((day) => day.date);
  if (new Set(dates).size !== dates.length || dates.some((day, index) => index > 0 && day <= dates[index - 1]!))
    throw new Error('基准交易日必须唯一且升序');
  if (new Set(data.stocks.map((stock) => stock.symbol)).size !== data.stocks.length) throw new Error('股票代码重复');
  const complete = (points: LateMinute[]): boolean =>
    points.length === 240 && points.every((point, index) => point.time === SESSION_MINUTES[index]);
  for (const day of data.benchmark) if (!complete(day.points)) throw new Error(`${day.date} 基准缺少完整 240 个分钟点`);
  for (const stock of data.stocks) {
    if (/ST|退/iu.test(stock.name)) throw new Error(`${stock.symbol} 含特殊交易标记，当前回放不支持`);
    if (stock.days.map((day) => day.date).join() !== dates.join())
      throw new Error(`${stock.symbol} 交易日与基准不一致；不能静默跳过停牌或缺失日期`);
    stock.days.forEach((day, index) => {
      if (!complete(day.points) || day.points.some((point) => point.average === null))
        throw new Error(`${stock.symbol} ${day.date} 缺少完整分钟价或 VWAP`);
      if (day.history.some((bar, i) => bar.date >= day.date || (i > 0 && bar.date <= day.history[i - 1]!.date)))
        throw new Error('预热日线必须升序且严格早于评估日');
      if (Math.abs(day.history.at(-1)!.close - day.prevClose) > 0.011)
        throw new Error('预热日线与当日昨收口径不一致，请按当日价格口径提供数据');
      if (index > 0 && Math.abs(stock.days[index - 1]!.points.at(-1)!.price - day.prevClose) > 0.011)
        throw new Error(`${stock.symbol} 昨收不连续，可能涉及除权分红；当前分钟回放不支持跨公司行动`);
      if (day.facts.some((fact, i) => i > 0 && fact.time <= day.facts[i - 1]!.time))
        throw new Error('指标快照必须按时间升序且不得重复');
      const entryMinutes = SESSION_MINUTES.filter((time) => time >= '14:00' && time <= '14:55');
      if (
        entryMinutes.some(
          (time) =>
            !day.facts.some(
              (fact) =>
                fact.time <= time &&
                minuteIndex(time) - minuteIndex(fact.time) <= 2 &&
                fact.marketCap !== null &&
                fact.volumeRatio !== null &&
                fact.turnoverRate !== null,
            ),
        )
      )
        throw new Error(`${stock.symbol} ${day.date} 缺少尾盘当时的量比、换手率或市值；不能使用当前快照回填`);
    });
  }
}

export function runLateBacktest(data: LateReplayData, settings: LateSessionSettings): LateBacktestResult {
  validateLateReplay(data);
  const costs = { ...DEFAULT_STOCK_STRATEGY_SETTINGS, ...settings };
  const positions = new Map<
    string,
    {
      quantity: number;
      cost: number;
      entryDate: string;
      entryPrice: number;
      peak: number;
      pending: { time: string; reason: string } | null;
    }
  >();
  const trades: LateTrade[] = [];
  const curve: LateBacktestResult['curve'] = [];
  let cash = settings.initialCapital,
    fees = 0,
    peakEquity = cash,
    maxDrawdown = 0,
    skippedOrders = 0;
  const blocked = (symbol: string, point: LateMinute, day: LateDay, side: 'buy' | 'sell'): boolean => {
    const limit = symbol.startsWith('30') || symbol.startsWith('688') ? 20 : 10;
    return (
      point.volume <= 0 ||
      (side === 'buy' ? pct(point.price, day.prevClose) >= limit - 0.5 : pct(point.price, day.prevClose) <= -limit + 0.5)
    );
  };
  for (let dayIndex = 0; dayIndex < data.benchmark.length; dayIndex++) {
    const benchmark = data.benchmark[dayIndex]!;
    const date = benchmark.date;
    const boughtToday = new Set<string>();
    let pendingBuys: { symbol: string; time: string }[] = [];
    const dayBySymbol = new Map(data.stocks.map((stock) => [stock.symbol, stock.days[dayIndex]!]));
    for (let index = 0; index < SESSION_MINUTES.length; index++) {
      const time = SESSION_MINUTES[index]!;
      // 卖出信号只在后续分钟价模拟成交，禁止取同分钟/次日事后最高价。
      for (const stock of data.stocks) {
        const position = positions.get(stock.symbol),
          day = dayBySymbol.get(stock.symbol)!,
          point = day.points[index]!;
        if (!position || position.entryDate === date) continue;
        if (position.pending) {
          if (blocked(stock.symbol, point, day, 'sell')) {
            skippedOrders++;
            continue;
          }
          const price = point.price * (1 - settings.slippageBps / 10000),
            amount = money(price * position.quantity);
          const fee = strategyFees(amount, 'sell', costs);
          cash = money(cash + amount - fee);
          fees = money(fees + fee);
          trades.push({
            symbol: stock.symbol,
            name: stock.name,
            date,
            time,
            signalTime: position.pending.time,
            side: 'sell',
            price,
            quantity: position.quantity,
            amount,
            fees: fee,
            reason: position.pending.reason,
            pnl: money(amount - fee - position.cost),
          });
          positions.delete(stock.symbol);
          continue;
        }
        position.peak = Math.max(position.peak, point.price);
        const gain = pct(point.price, position.entryPrice);
        const reason =
          gain <= -settings.stopLossPercent
            ? '次日止损'
            : gain >= settings.takeProfitPercent
              ? '次日止盈'
              : position.peak > position.entryPrice && pct(point.price, position.peak) <= -settings.trailingPercent
                ? '次日冲高回撤退出'
                : (SESSION_MINUTES[index + 1] ?? time) >= settings.exitTime
                  ? '次日限时退出'
                  : null;
        if (reason) position.pending = { time: `${date} ${time}`, reason };
      }
      for (const pending of pendingBuys) {
        const stock = data.stocks.find((item) => item.symbol === pending.symbol)!,
          day = dayBySymbol.get(stock.symbol)!,
          point = day.points[index]!;
        if (
          positions.size >= settings.topN ||
          positions.has(stock.symbol) ||
          time >= '14:57' ||
          blocked(stock.symbol, point, day, 'buy')
        ) {
          skippedOrders++;
          continue;
        }
        const equity =
          cash +
          [...positions].reduce(
            (sum, [symbol, position]) => sum + position.quantity * dayBySymbol.get(symbol)!.points[index]!.price,
            0,
          );
        const price = point.price * (1 + settings.slippageBps / 10000);
        const quantity = affordableQuantity(stock.symbol, price, Math.min(cash, equity / settings.topN), costs);
        if (!quantity) {
          skippedOrders++;
          continue;
        }
        const amount = money(price * quantity),
          fee = strategyFees(amount, 'buy', costs);
        cash = money(cash - amount - fee);
        fees = money(fees + fee);
        positions.set(stock.symbol, {
          quantity,
          cost: amount + fee,
          entryDate: date,
          entryPrice: price,
          peak: price,
          pending: null,
        });
        boughtToday.add(stock.symbol);
        trades.push({
          symbol: stock.symbol,
          name: stock.name,
          date,
          time,
          signalTime: `${date} ${pending.time}`,
          side: 'buy',
          price,
          quantity,
          amount,
          fees: fee,
          reason: '尾盘全部条件确认后的下一分钟',
          pnl: null,
        });
      }
      pendingBuys = [];
      if (time >= settings.entryStart && time <= settings.entryEnd && positions.size < settings.topN) {
        pendingBuys = data.stocks
          .filter((stock) => !positions.has(stock.symbol) && !boughtToday.has(stock.symbol))
          .map((stock) =>
            evaluateLateSession(stock.symbol, stock.name, dayBySymbol.get(stock.symbol)!, benchmark, time, settings),
          )
          .filter((signal) => signal.qualified)
          .sort(
            (a, b) =>
              (b.relativeStrength ?? 0) - (a.relativeStrength ?? 0) ||
              (b.volumeRatio ?? 0) - (a.volumeRatio ?? 0) ||
              a.symbol.localeCompare(b.symbol),
          )
          .slice(0, settings.topN - positions.size)
          .map((signal) => ({ symbol: signal.symbol, time }));
      }
      const equity =
        cash +
        [...positions].reduce(
          (sum, [symbol, position]) => sum + position.quantity * dayBySymbol.get(symbol)!.points[index]!.price,
          0,
        );
      peakEquity = Math.max(peakEquity, equity);
      maxDrawdown = Math.max(maxDrawdown, (1 - equity / peakEquity) * 100);
      if (time === '15:00') curve.push({ date, equity: money(equity), cash });
    }
  }
  const sells = trades.filter((trade) => trade.side === 'sell');
  const finalEquity = curve.at(-1)!.equity;
  return {
    createdAt: new Date().toISOString(),
    startDate: data.benchmark[0]!.date,
    endDate: data.benchmark.at(-1)!.date,
    settings,
    trades,
    curve,
    finalEquity,
    returnPercent: pct(finalEquity, settings.initialCapital),
    maxDrawdownPercent: maxDrawdown,
    fees,
    closedTrades: sells.length,
    winRatePercent: sells.length ? (sells.filter((trade) => trade.pnl! > 0).length / sells.length) * 100 : null,
    openPositions: positions.size,
    skippedOrders,
    warnings: [
      data.simulated
        ? '模拟示例数据：收益仅用于验证程序流程，不代表任何股票的历史表现。'
        : `数据来源：${data.source}（用户导入，未由应用核验真实性）。`,
      '固定导入股票池的分钟采样回放，包含股票池选择偏差；不是全市场历史选股收益。',
      '分钟收盘信号在下一分钟参考价加滑点模拟成交，无法复现逐笔高低价、排队和成交容量；当日买入不当日卖出。',
      '跌停附近暂不卖出，退出意图延续至后续可成交分钟；期末未平仓按最后价格估值。',
      '仅支持完整连续数据和普通沪深 A 股；跨除权分红、缺失分钟或历史指标时拒绝回放。',
    ],
  };
}
