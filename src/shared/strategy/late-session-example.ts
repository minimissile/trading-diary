import type { LateDay, LateMinute, LateReplayData } from './late-session';

/** 格式示例使用人工构造的两日价格，绝不是证券历史行情。 */
export function createLateReplayExample(): LateReplayData {
  const times = Array.from({ length: 240 }, (_, index) => {
    const minute = index < 120 ? 571 + index : 781 + index - 120;
    return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  });
  const dates = ['2026-09-03', '2026-09-04'];
  const history: LateDay['history'] = [];
  const cursor = new Date('2026-09-02T00:00:00Z');
  while (history.length < 20) {
    if (![0, 6].includes(cursor.getUTCDay()))
      history.unshift({ date: cursor.toISOString().slice(0, 10), open: 100, close: 100, volume: 1000 });
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  history.forEach((bar, index) => {
    bar.close = 96.2 + index * 0.2;
    bar.open = bar.close + 0.1;
    bar.volume = 810 + index * 10;
  });
  const days = dates.map((date, index): LateDay => {
    const points: LateMinute[] = times.map((time) => ({ time, price: 103.2, average: 103, volume: 100 }));
    const set = (time: string, price: number): void => {
      points.find((point) => point.time === time)!.price = price;
    };
    if (index === 0) {
      set('13:50', 103.1);
      set('14:00', 103.1);
      set('14:10', 103.1);
      set('14:20', 103);
      set('14:30', 103.5);
      set('14:31', 103.1);
      set('14:32', 103.2);
    } else {
      set('09:31', 103.3);
      set('09:32', 106);
      set('09:33', 104.8);
      set('09:34', 104.7);
    }
    return {
      date,
      prevClose: index === 0 ? 100 : 103.2,
      open: index === 0 ? 101 : 103.2,
      history:
        index === 0
          ? structuredClone(history)
          : [...history.slice(1), { date: dates[0]!, open: 101, close: 103.2, volume: 24000 }],
      points,
      facts: times
        .filter((time) => time >= '14:00' && time <= '14:55')
        .map((time) => ({ time, volumeRatio: 1.5, turnoverRate: 7, marketCap: 1e10 })),
    };
  });
  return {
    version: 1,
    source: '人工构造的格式示例',
    simulated: true,
    benchmark: dates.map((date, index) => ({
      date,
      prevClose: index === 0 ? 100 : 100.2,
      points: times.map((time) => ({ time, price: 100.2, average: 100.2, volume: 100 })),
    })),
    stocks: [{ symbol: '600000', name: '模拟标的（非真实行情）', days }],
  };
}
