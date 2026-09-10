import { chinaDate, type LimitUpSnapshot, type LimitUpStock } from '../../shared/market/limit-up';
import { eastMoneyFetchJson } from './eastmoney/client';

const number = (value: unknown): number | null =>
  value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
function clock(value: unknown): string {
  const raw = (typeof value === 'string' || typeof value === 'number' ? String(value) : '').padStart(6, '0');
  return /^(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/u.test(raw) && raw !== '000000'
    ? `${raw.slice(0, 2)}:${raw.slice(2, 4)}:${raw.slice(4)}`
    : '—';
}

export function parseLimitUpSnapshot(payload: unknown, date: string, now = new Date()): LimitUpSnapshot {
  const root = object(payload);
  if (root.rc !== 0) throw new Error('今日涨停数据源返回异常，请稍后重试');
  const data = object(root.data);
  const base = { date, requestedDate: date, fetchedAt: now.toISOString(), source: 'eastmoney' as const };
  if (!root.data || String(data.qdate) !== date.replaceAll('-', '')) return { ...base, status: 'waiting', items: [] };
  if (!Array.isArray(data.pool) || number(data.tc) !== data.pool.length) throw new Error('涨停池数据不完整，请刷新重试');
  const seen = new Set<string>();
  const items: LimitUpStock[] = data.pool.map((raw) => {
    const row = object(raw);
    const symbol = typeof row.c === 'string' ? row.c : '';
    if (!/^\d{6}$/u.test(symbol) || typeof row.n !== 'string' || seen.has(symbol)) throw new Error('涨停池证券数据异常');
    seen.add(symbol);
    const price = number(row.p);
    return {
      symbol,
      name: row.n,
      price: price === null ? null : price / 1000,
      changePercent: number(row.zdp),
      industry: typeof row.hybk === 'string' ? row.hybk : '—',
      firstTime: clock(row.fbt),
      lastTime: clock(row.lbt),
      boards: number(row.lbc),
      breaks: number(row.zbc),
      sealedAmount: number(row.fund),
      amount: number(row.amount),
      turnoverRate: number(row.hs),
    };
  });
  return { ...base, status: 'ready', items };
}

let cache: LimitUpSnapshot | undefined;
let pending: { date: string; request: Promise<LimitUpSnapshot> } | undefined;

/** Use the most recent published trading day, including holiday gaps. */
export async function resolveLatestLimitUp(
  load: (date: string) => Promise<LimitUpSnapshot>,
  now = new Date(),
): Promise<LimitUpSnapshot> {
  const today = chinaDate(now);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
  const anchor = new Date(`${today}T00:00:00Z`);
  for (let offset = time < '09:25' ? 1 : 0; offset <= 20; offset++) {
    const candidate = new Date(anchor.getTime() - offset * 86400000);
    if (candidate.getUTCDay() === 0 || candidate.getUTCDay() === 6) continue;
    const result = await load(candidate.toISOString().slice(0, 10));
    if (result.status === 'ready') return { ...result, requestedDate: today };
  }
  return { date: today, requestedDate: today, fetchedAt: now.toISOString(), source: 'eastmoney', status: 'waiting', items: [] };
}

const historyCache = new Map<string, LimitUpSnapshot>();

export async function getTodayLimitUp(): Promise<LimitUpSnapshot> {
  const date = chinaDate();
  if (cache?.requestedDate === date && Date.now() - Date.parse(cache.fetchedAt) < 15_000) return cache;
  if (pending?.date === date) return pending.request;
  const request = (async () => {
    const signal = AbortSignal.timeout(10000);
    const result = await resolveLatestLimitUp(async (candidate) => {
      const saved = historyCache.get(candidate);
      if (saved) return { ...saved, fetchedAt: new Date().toISOString() };
      const url = new URL('https://push2ex.eastmoney.com/getTopicZTPool');
      url.search = new URLSearchParams({
        ut: '7eea3edcaed734bea9cbfc24409ed989',
        dpt: 'wz.ztzt',
        Pageindex: '0',
        pagesize: '10000',
        sort: 'fbt:asc',
        date: candidate.replaceAll('-', ''),
      }).toString();
      const payload = await eastMoneyFetchJson<unknown>(url, {
        signal,
        referer: 'https://quote.eastmoney.com/ztb/detail',
      });
      const snapshot = parseLimitUpSnapshot(payload, candidate);
      if (candidate < date && snapshot.status === 'ready') {
        if (historyCache.size >= 24) historyCache.delete(historyCache.keys().next().value!);
        historyCache.set(candidate, snapshot);
      }
      return snapshot;
    });
    cache = result;
    return result;
  })().finally(() => {
    if (pending?.request === request) pending = undefined;
  });
  pending = { date, request };
  return request;
}
