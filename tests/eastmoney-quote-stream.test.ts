import { afterEach, describe, expect, it, vi } from 'vitest';
import { mapStreamQuote, QuoteSseDecoder, streamEastMoneyQuote } from '../src/service/market/eastmoney/quote-stream';
import type { QuoteStreamTarget } from '../src/shared/market/quote-stream';
import type { MarketQuote } from '../src/shared/market/types';

const target: QuoteStreamTarget = { symbol: '600519', name: '贵州茅台', venue: 'SH', quoteCurrency: 'CNY', kind: 'stock' };
const encoder = new TextEncoder();
const frame = (data: unknown) => encoder.encode(`data: ${JSON.stringify(data)}\n\n`);

function response(chunks: Uint8Array[]): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
  );
}

afterEach(() => vi.useRealTimers());

describe('Eastmoney SSE wire format', () => {
  it('assembles split UTF-8 and CRLF frames and ignores heartbeat comments', () => {
    const onData = vi.fn();
    const decoder = new QuoteSseDecoder(onData);
    const bytes = encoder.encode(': heartbeat\r\ndata: {"name":"贵州茅台",\r\ndata: "price":1330}\r\n\r\n');
    for (const byte of bytes) decoder.push(new Uint8Array([byte]));
    expect(onData).toHaveBeenCalledExactlyOnceWith('{"name":"贵州茅台",\n"price":1330}');
    decoder.push(encoder.encode('data: incomplete'));
    expect(onData).toHaveBeenCalledTimes(1);
  });

  it('keeps fltt=2 prices, ETF precision and percent units without rescaling', () => {
    expect(
      mapStreamQuote(target, {
        f43: 1330,
        f60: 1326.18,
        f169: 3.82,
        f170: 0.29,
        f86: 1788509493,
        f162: '-',
        f167: '8.23',
      }),
    ).toMatchObject({
      price: 1330,
      prevClose: 1326.18,
      change: 3.82,
      changePercent: 0.29,
      quotedAt: new Date(1788509493000).toISOString(),
      peTtm: null,
      pb: 8.23,
    });
    expect(mapStreamQuote(target, { f43: 2.357, f169: -0.003, f170: -0.13 }).price).toBe(2.357);
    expect(mapStreamQuote(target, { f43: '-', f60: '', f86: Infinity })).toMatchObject({
      price: null,
      prevClose: null,
      quotedAt: undefined,
    });
  });

  it('merges delta messages and resets missing fields on a new full snapshot', async () => {
    const quotes: MarketQuote[] = [];
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response([
          frame({ rc: 0, full: 1, data: { f57: '600519', f58: '贵州茅台', f43: 1330, f60: 1320, f86: 1788509493 } }),
          frame({ rc: 0, full: 0, data: { f43: 1331, f170: 0.83 } }),
          frame({ rc: 0, full: 1, data: { f57: '600519', f43: '-' } }),
        ]),
      );
    await expect(streamEastMoneyQuote(target, new AbortController().signal, (q) => quotes.push(q), fetcher)).rejects.toThrow(
      '断开',
    );
    expect(quotes[1]).toMatchObject({ name: '贵州茅台', price: 1331, prevClose: 1320, changePercent: 0.83 });
    expect(quotes[2]).toMatchObject({ price: null, prevClose: null, quotedAt: undefined });
    const url = fetcher.mock.calls[0]![0] as URL;
    expect(url.origin).toBe('https://push2delay.eastmoney.com');
    expect(url.pathname).toBe('/api/qt/stock/sse');
    expect(url.searchParams.get('fltt')).toBe('2');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('rejects mismatched symbols and non-stream responses', async () => {
    const onQuote = vi.fn();
    await expect(
      streamEastMoneyQuote(
        target,
        new AbortController().signal,
        onQuote,
        vi.fn<typeof fetch>().mockResolvedValue(response([frame({ rc: 0, data: { f57: '600036', f43: 50 } })])),
      ),
    ).rejects.toThrow('标的');
    await expect(
      streamEastMoneyQuote(
        target,
        new AbortController().signal,
        onQuote,
        vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { headers: { 'Content-Type': 'application/json' } })),
      ),
    ).rejects.toThrow('连接失败');
    expect(onQuote).not.toHaveBeenCalled();
  });

  it('accepts null-data keepalives after the first quote without refreshing the quote timestamp', async () => {
    const quotes: MarketQuote[] = [];
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response([
          frame({ rc: 0, full: 1, data: { f57: '600519', f43: 1330, f86: 1788509493 } }),
          frame({ rc: 0, rt: 2, full: 1, data: null }),
          frame({ rc: 0, rt: 2, full: 1, data: null }),
          frame({ rc: 0, full: 0, data: { f43: 1331 } }),
        ]),
      );
    await expect(
      streamEastMoneyQuote(target, new AbortController().signal, (quote) => quotes.push(quote), fetcher),
    ).rejects.toThrow('断开');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(quotes.map((quote) => quote.price)).toEqual([1330, 1331]);
    expect(quotes[1]?.quotedAt).toBe(quotes[0]?.quotedAt);
  });

  it('cancels the reader and does not emit queued data after cancellation', async () => {
    const abort = new AbortController();
    const quotes: MarketQuote[] = [];
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response([frame({ rc: 0, data: { f57: '600519', f43: 1330 } }), frame({ rc: 0, data: { f43: 1331 } })]));
    await streamEastMoneyQuote(
      target,
      abort.signal,
      (quote) => {
        quotes.push(quote);
        abort.abort();
      },
      fetcher,
    );
    expect(quotes).toHaveLength(1);
    expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  });

  it('tries the correct US exchange after an empty symbol result', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response([frame({ rc: 0, data: null })]))
      .mockResolvedValueOnce(response([frame({ rc: 0, full: 1, data: { f57: 'BABA', f43: 100 } })]));
    const abort = new AbortController();
    await streamEastMoneyQuote(
      { ...target, symbol: 'BABA', venue: 'US', quoteCurrency: 'USD' },
      abort.signal,
      () => abort.abort(),
      fetcher,
    );
    expect(fetcher.mock.calls.map(([url]) => (url as URL).searchParams.get('secid'))).toEqual(['105.BABA', '106.BABA']);
  });

  it('aborts a stalled initial connection', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options!.signal!.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const result = expect(streamEastMoneyQuote(target, new AbortController().signal, vi.fn(), fetcher)).rejects.toThrow(
      'aborted',
    );
    await vi.advanceTimersByTimeAsync(30_000);
    await result;
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('falls back to the other node when the preferred connection fails before its first quote', async () => {
    const abort = new AbortController();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(response([frame({ rc: 0, full: 1, data: { f57: '600519', f43: 1330 } })]));
    const quotes: MarketQuote[] = [];
    await streamEastMoneyQuote(
      target,
      abort.signal,
      (quote) => {
        quotes.push(quote);
        abort.abort();
      },
      fetcher,
    );
    expect(fetcher.mock.calls.map(([url]) => (url as URL).origin)).toEqual([
      'https://push2delay.eastmoney.com',
      'https://push2.eastmoney.com',
    ]);
    expect(quotes).toHaveLength(1);
    expect(quotes[0]?.price).toBe(1330);
  });

  it('does not start a fallback connection after the subscription was cancelled', async () => {
    const abort = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => {
      abort.abort();
      return Promise.reject(new Error('cancelled'));
    });
    await expect(streamEastMoneyQuote(target, abort.signal, vi.fn(), fetcher)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
