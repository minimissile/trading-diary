import { describe, expect, it } from 'vitest';
import { historyMinuteRequest, parseHistoryMinutes } from '../src/service/market/tdx/intraday-service';

describe('date-specific historical intraday', () => {
  it('encodes the exact selected date, exchange and symbol into the request', () => {
    const packet = historyMinuteRequest(1, '600310', '2026-05-25');
    expect(packet.readUInt32LE(12)).toBe(20260525);
    expect(packet.readUInt8(16)).toBe(1);
    expect(packet.subarray(17).toString('ascii')).toBe('600310');
    expect(() => historyMinuteRequest(1, '../600310', '2026-05-25')).toThrow();
  });
  it('decodes actual signed price deltas and lot volume without fabricating averages', () => {
    // First two observations from the provider's 600310 / 2026-05-25 response.
    const body = Buffer.from('02003333a3408308e202988b04079e06bbe303', 'hex');
    const result = parseHistoryMinutes(body, '600310', '2026-05-25');
    expect(result.date).toBe('2026-05-25');
    expect(result.source).toBe('tdx');
    expect(result.points.map((point) => point.price)).toEqual([5.15, 5.22]);
    expect(result.points.map((point) => point.volume)).toEqual([3349600, 3097100]);
    expect(result.points[0]?.average).toBeNull();
    expect(result.points[0]?.timestamp).toBe(Date.parse('2026-05-25T09:31:00+08:00'));
  });
  it('skips the lunch break and ends the complete session at 15:00', () => {
    const header = Buffer.alloc(6);
    header.writeUInt16LE(240);
    const body = Buffer.concat([header, Buffer.from([10, 0, 0]), Buffer.alloc(239 * 3)]);
    const result = parseHistoryMinutes(body, '600310', '2026-05-25');
    expect(result.points[119]?.time).toBe('11:30');
    expect(result.points[120]?.time).toBe('13:01');
    expect(result.points[239]?.time).toBe('15:00');
  });
  it('keeps an empty historical date empty and rejects truncated responses', () => {
    expect(parseHistoryMinutes(Buffer.alloc(6), '600310', '2026-05-24').points).toEqual([]);
    expect(() => parseHistoryMinutes(Buffer.from([2, 0, 0, 0, 0, 0, 0x80]), '600310', '2026-05-25')).toThrow();
  });
});
