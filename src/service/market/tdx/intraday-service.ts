import { createConnection, type Socket } from 'node:net';
import { inflateSync } from 'node:zlib';
import type { IntradayResult } from '../../../shared/market/types';
import { MarketProviderError } from '../../../shared/market/errors';

// Public quote protocol documented by pytdx (rainx/pytdx), including the
// get_history_minute_time_data request, framing and signed price deltas.
const SERVERS = [
  { host: '180.153.18.170', port: 7709 },
  { host: '180.153.18.172', port: 80 },
];
const SETUP = [
  '0c0218930001030003000d0001',
  '0c0218940001030003000d0002',
  '0c031899000120002000db0fd5d0c9ccd6a4a8af0000008fc22540130000d500c9ccbdf0d7ea00000002',
];

export function historyMinuteRequest(market: 0 | 1, symbol: string, date: string): Buffer {
  if (!/^\d{6}$/u.test(symbol) || !/^\d{4}-\d{2}-\d{2}$/u.test(date)) throw new Error('历史分时查询参数无效');
  const packet = Buffer.alloc(23);
  Buffer.from('0c01300001010d000d00b40f', 'hex').copy(packet);
  packet.writeUInt32LE(Number(date.replaceAll('-', '')), 12);
  packet.writeUInt8(market, 16);
  packet.write(symbol, 17, 6, 'ascii');
  return packet;
}

export function parseHistoryMinutes(body: Buffer, symbol: string, date: string): IntradayResult {
  if (body.length < 6) throw new Error('历史分时响应不完整');
  const count = body.readUInt16LE(0);
  if (count > 240) throw new Error('历史分时点数量异常');
  let offset = 6,
    price = 0;
  const signedNumber = (): number => {
    if (offset >= body.length) throw new Error('历史分时数据被截断');
    let byte = body[offset++]!;
    const negative = (byte & 0x40) !== 0;
    let value = byte & 0x3f,
      shift = 6;
    while (byte & 0x80) {
      if (offset >= body.length || shift > 48) throw new Error('历史分时数字编码无效');
      byte = body[offset++]!;
      value += (byte & 0x7f) * 2 ** shift;
      shift += 7;
    }
    return negative ? -value : value;
  };
  const points: IntradayResult['points'] = [];
  for (let index = 0; index < count; index += 1) {
    price += signedNumber();
    signedNumber(); // Reserved protocol field; do not treat it as a known average.
    const volume = signedNumber();
    if (price <= 0 || volume < 0) throw new Error('历史分时价格或成交量无效');
    // 240 closing-minute samples: 09:31–11:30 and 13:01–15:00.
    const minute = index < 120 ? 571 + index : 781 + index - 120;
    const time = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    points.push({
      timestamp: Date.parse(`${date}T${time}:00+08:00`),
      time,
      price: price / 100,
      volume: volume * 100,
      average: null,
      amount: null,
    });
  }
  return { symbol, name: symbol, date, points, prevClose: null, availableDates: points.length ? [date] : [], source: 'tdx' };
}

function exchange(socket: Socket, packet: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let received = Buffer.alloc(0);
    const cleanup = (): void => {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const onClose = (): void => onError(new Error('历史分时连接已断开'));
    const onData = (chunk: Buffer): void => {
      received = Buffer.concat([received, chunk]);
      if (received.length < 16) return;
      const packedLength = received.readUInt16LE(12);
      const unpackedLength = received.readUInt16LE(14);
      if (received.length < 16 + packedLength) return;
      try {
        const packed = received.subarray(16, 16 + packedLength);
        const body = packedLength === unpackedLength ? packed : inflateSync(packed, { maxOutputLength: 65535 });
        if (body.length !== unpackedLength) throw new Error('历史分时响应长度无效');
        cleanup();
        resolve(body);
      } catch (error) {
        onError(error instanceof Error ? error : new Error('历史分时解压失败'));
      }
    };
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
    socket.write(packet);
  });
}

async function queryServer(
  server: (typeof SERVERS)[number],
  market: 0 | 1,
  symbol: string,
  date: string,
): Promise<IntradayResult> {
  const socket = createConnection(server);
  const timeout = setTimeout(() => socket.destroy(new Error('历史分时连接超时')), 6000);
  try {
    for (const setup of SETUP) await exchange(socket, Buffer.from(setup, 'hex'));
    const body = await exchange(socket, historyMinuteRequest(market, symbol, date));
    return parseHistoryMinutes(body, symbol, date);
  } finally {
    clearTimeout(timeout);
    socket.destroy();
  }
}

const cache = new Map<string, IntradayResult>();
const pending = new Map<string, Promise<IntradayResult>>();

export async function getHistoricalIntraday(market: 0 | 1, symbol: string, date: string): Promise<IntradayResult> {
  const key = `${market}:${symbol}:${date}`;
  const saved = cache.get(key);
  if (saved) return saved;
  const running = pending.get(key);
  if (running) return running;
  const request = Promise.any(SERVERS.map((server) => queryServer(server, market, symbol, date)))
    .then((result) => {
      // Cache finished historical days only; current-day samples can still change.
      const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      if (result.points.length && date < today) {
        cache.set(key, result);
        while (cache.size > 120) cache.delete(cache.keys().next().value!);
      }
      return result;
    })
    .catch(() => {
      throw new MarketProviderError('历史分时连接失败，请稍后重试');
    })
    .finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}
