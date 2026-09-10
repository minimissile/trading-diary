export interface LimitUpStock {
  symbol: string;
  name: string;
  price: number | null;
  changePercent: number | null;
  industry: string;
  firstTime: string;
  lastTime: string;
  boards: number | null;
  breaks: number | null;
  sealedAmount: number | null;
  amount: number | null;
  turnoverRate: number | null;
}

export interface LimitUpSnapshot {
  requestedDate: string;
  date: string;
  fetchedAt: string;
  status: 'ready' | 'waiting';
  source: 'eastmoney';
  items: LimitUpStock[];
}

export function chinaDate(now = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(now);
}
