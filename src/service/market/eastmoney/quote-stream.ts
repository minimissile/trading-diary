import type { MarketQuote } from '../../../shared/market/types';
import type { QuoteStreamTarget } from '../../../shared/market/quote-stream';
import { EASTMONEY_PUSH_ORIGIN, EASTMONEY_QUOTE_REFERER } from './endpoints';
import { toSecidForVenue } from './symbols';

// 与普通行情使用同一个可用节点；连接首包失败时才尝试备用节点。
const STREAM_ORIGINS = [EASTMONEY_PUSH_ORIGIN, 'https://push2.eastmoney.com'] as const;
const FIELDS = 'f43,f44,f45,f46,f47,f48,f57,f58,f59,f60,f86,f162,f167,f169,f170';
const CONNECT_TIMEOUT_MS = 15_000;
const IDLE_TIMEOUT_MS = 90_000;

export type QuoteStreamRunner = (
  target: QuoteStreamTarget,
  signal: AbortSignal,
  onQuote: (quote: MarketQuote) => void,
) => Promise<void>;

/** 按行解析 SSE，支持跨 chunk 的 UTF-8、CRLF 和多行 data。 */
export class QuoteSseDecoder {
  private readonly decoder = new TextDecoder();
  private buffer = '';
  private data: string[] = [];

  constructor(private readonly onData: (data: string) => void) {}

  push(bytes: Uint8Array): void {
    this.buffer += this.decoder.decode(bytes, { stream: true });
    if (this.buffer.length > 1_048_576) throw new Error('行情推送数据过大');
    let index: number;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/u, '');
      this.buffer = this.buffer.slice(index + 1);
      if (line === '') {
        if (this.data.length) this.onData(this.data.join('\n'));
        this.data = [];
      } else if (line.startsWith('data:')) {
        this.data.push(line.slice(5).replace(/^ /u, ''));
      }
    }
  }
}

function numeric(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && (!value.trim() || value === '-')) return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

/** fltt=2 的 stock/sse 价格、涨跌额和涨跌幅已经是小数，不能再除以 100。 */
export function mapStreamQuote(target: QuoteStreamTarget, row: Record<string, unknown>): MarketQuote {
  const timestamp = numeric(row.f86);
  return {
    ...target,
    name: typeof row.f58 === 'string' ? row.f58 : target.name,
    price: numeric(row.f43),
    open: numeric(row.f46),
    high: numeric(row.f44),
    low: numeric(row.f45),
    prevClose: numeric(row.f60),
    change: numeric(row.f169),
    changePercent: numeric(row.f170),
    volume: numeric(row.f47),
    amount: numeric(row.f48),
    peTtm: numeric(row.f162),
    pb: numeric(row.f167),
    dividendYieldTtm: null,
    nav: null,
    navDate: null,
    estimatedNav: null,
    estimatedNavChangePercent: null,
    source: 'eastmoney',
    fetchedAt: new Date().toISOString(),
    quotedAt:
      timestamp !== null && timestamp > 0 && timestamp < 10_000_000_000 ? new Date(timestamp * 1000).toISOString() : undefined,
    streamState: 'live',
  };
}

class EmptyQuoteError extends Error {}
class QuoteSymbolMismatchError extends Error {}

async function connect(
  target: QuoteStreamTarget,
  secid: string,
  origin: string,
  signal: AbortSignal,
  onQuote: (quote: MarketQuote) => void,
  fetcher: typeof fetch,
): Promise<void> {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  let timeout = setTimeout(abort, CONNECT_TIMEOUT_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const url = new URL('/api/qt/stock/sse', origin);
  url.search = new URLSearchParams({ secid, fields: FIELDS, fltt: '2', invt: '2', mpi: '2000' }).toString();
  try {
    const response = await fetcher(url, {
      signal: controller.signal,
      headers: { Accept: 'text/event-stream', Referer: EASTMONEY_QUOTE_REFERER, 'User-Agent': 'Mozilla/5.0' },
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
      await response.body?.cancel();
      throw new Error(`行情推送连接失败（HTTP ${response.status}）`);
    }
    let row: Record<string, unknown> = {};
    const parser = new QuoteSseDecoder((data) => {
      if (controller.signal.aborted) return;
      const payload = JSON.parse(data) as { rc?: number; full?: number; data?: Record<string, unknown> | null };
      // 已收到首包后的 data:null 是保活心跳（即使 full=1），不是空标的或新报价。
      if (payload.rc === 0 && payload.data === null && row.f57 === target.symbol) return;
      if (payload.rc !== 0 || !payload.data || typeof payload.data !== 'object' || Array.isArray(payload.data)) {
        throw new EmptyQuoteError('该标的暂未返回推送行情');
      }
      // 后续消息常常仅含变化字段；full=1（包括重连首包）重新建立快照。
      row = payload.full === 1 ? { ...payload.data } : { ...row, ...payload.data };
      if (row.f57 !== target.symbol) throw new QuoteSymbolMismatchError('行情推送标的与订阅不一致');
      onQuote(mapStreamQuote(target, row));
    });
    reader = response.body.getReader();
    while (!controller.signal.aborted) {
      const result = await reader.read();
      if (controller.signal.aborted) return;
      if (result.done) throw new Error('行情推送连接已断开');
      clearTimeout(timeout);
      timeout = setTimeout(abort, IDLE_TIMEOUT_MS);
      parser.push(result.value);
    }
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
    controller.abort();
    await reader?.cancel().catch(() => undefined);
    reader?.releaseLock();
  }
}

export async function streamEastMoneyQuote(
  target: QuoteStreamTarget,
  signal: AbortSignal,
  onQuote: (quote: MarketQuote) => void,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const secid = toSecidForVenue(target.symbol, target.venue);
  if (!secid) throw new Error('该市场暂不支持行情推送');
  // 美股在东财分为纳斯达克、纽交所和美交所，不能把所有代码固定到 105。
  const secids = target.venue === 'US' ? [105, 106, 107].map((market) => `${market}.${target.symbol}`) : [secid];
  for (const candidate of secids) {
    for (const origin of STREAM_ORIGINS) {
      signal.throwIfAborted();
      let receivedQuote = false;
      try {
        return await connect(
          target,
          candidate,
          origin,
          signal,
          (quote) => {
            receivedQuote = true;
            onQuote(quote);
          },
          fetcher,
        );
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof QuoteSymbolMismatchError) throw error;
        if (error instanceof EmptyQuoteError) {
          if (candidate === secids.at(-1)) throw error;
          break;
        }
        // 已经收到行情后的断线交给订阅服务退避重连，避免快速重复首包。
        if (receivedQuote || origin === STREAM_ORIGINS.at(-1)) throw error;
      }
    }
  }
}
