import { describe, expect, it } from 'vitest';
import { chinaDate } from '../src/shared/market/limit-up';
import { parseLimitUpSnapshot, resolveLatestLimitUp } from '../src/service/market/limit-up-service';

const stock = {
  c: '000001',
  n: '示例股票',
  p: 12340,
  zdp: 10.01,
  fbt: 93001,
  lbt: 145959,
  lbc: 2,
  zbc: 0,
  fund: 20000000,
  amount: 100000000,
  hs: 1.25,
  hybk: '银行',
};
const payload = (rows = [stock]) => ({ rc: 0, data: { qdate: 20260910, tc: rows.length, pool: rows } });

describe('today limit-up pool', () => {
  it('parses upstream units and time fields', () => {
    const result = parseLimitUpSnapshot(payload(), '2026-09-10');
    expect(result.status).toBe('ready');
    expect(result.items[0]).toMatchObject({
      symbol: '000001',
      price: 12.34,
      firstTime: '09:30:01',
      lastTime: '14:59:59',
      breaks: 0,
      sealedAmount: 20000000,
    });
  });
  it('never displays yesterday as today', () => {
    expect(parseLimitUpSnapshot(payload(), '2026-09-11')).toMatchObject({ status: 'waiting', items: [], date: '2026-09-11' });
    expect(parseLimitUpSnapshot({ rc: 0, data: null }, '2026-09-10').status).toBe('waiting');
  });
  it('distinguishes an empty pool from failures and incomplete results', () => {
    expect(parseLimitUpSnapshot(payload([]), '2026-09-10')).toMatchObject({ status: 'ready', items: [] });
    expect(() => parseLimitUpSnapshot({ rc: 1 }, '2026-09-10')).toThrow();
    expect(() => parseLimitUpSnapshot({ rc: 0, data: { qdate: 20260910, tc: 5, pool: [stock] } }, '2026-09-10')).toThrow();
    expect(() => parseLimitUpSnapshot(payload([stock, stock]), '2026-09-10')).toThrow();
  });
  it('uses China calendar date across UTC midnight boundaries', () => {
    expect(chinaDate(new Date('2026-09-09T16:00:00Z'))).toBe('2026-09-10');
  });
  it('uses the preceding session before opening and on weekends', async () => {
    const visited: string[] = [];
    const load = async (date: string) => {
      visited.push(date);
      return parseLimitUpSnapshot({ ...payload(), data: { ...payload().data, qdate: date.replaceAll('-', '') } }, date);
    };
    const beforeOpen = await resolveLatestLimitUp(load, new Date('2026-09-10T08:00:00+08:00'));
    expect(beforeOpen).toMatchObject({ date: '2026-09-09', requestedDate: '2026-09-10' });
    const weekend = await resolveLatestLimitUp(load, new Date('2026-09-13T12:00:00+08:00'));
    expect(weekend.date).toBe('2026-09-11');
    expect(visited).toEqual(['2026-09-09', '2026-09-11']);
  });
  it('skips unpublished holiday dates but keeps a valid zero-stock day', async () => {
    const result = await resolveLatestLimitUp(
      async (date) =>
        parseLimitUpSnapshot(
          date === '2026-09-08' ? { rc: 0, data: { qdate: 20260908, tc: 0, pool: [] } } : { rc: 0, data: null },
          date,
        ),
      new Date('2026-09-10T12:00:00+08:00'),
    );
    expect(result).toMatchObject({ date: '2026-09-08', status: 'ready', items: [], requestedDate: '2026-09-10' });
  });
  it('returns to today once its pool is published', async () => {
    const result = await resolveLatestLimitUp(
      async (date) => parseLimitUpSnapshot(payload(), date),
      new Date('2026-09-10T10:00:00+08:00'),
    );
    expect(result.date).toBe('2026-09-10');
  });
});
