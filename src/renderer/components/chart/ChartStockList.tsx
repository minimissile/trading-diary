import { SearchOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { Button, Input } from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MarketQuote } from '../../../shared/market/types';
import type { ChartStock } from '../../lib/chart/chart-session';

export function ChartStockList({
  items,
  title,
  symbol,
  activeQuote,
  onSelect,
  onPreload,
  revision,
}: {
  items: readonly ChartStock[];
  title: string;
  symbol: string;
  activeQuote?: MarketQuote;
  onSelect: (symbol: string) => void;
  onPreload: (item: ChartStock) => void;
  revision: number;
}): React.JSX.Element {
  const [search, setSearch] = useState('');
  const selectedRef = useRef<HTMLButtonElement>(null);
  const symbols = useMemo(() => items.map((item) => item.symbol), [items]);
  const quotes = useQuery({
    queryKey: ['chart-workspace', 'quotes', symbols, revision],
    queryFn: async () => {
      // The IPC contract accepts at most 20 symbols in each request.
      const batches: Array<Promise<MarketQuote[]>> = [];
      for (let offset = 0; offset < symbols.length; offset += 20) {
        batches.push(window.desktop.market.getQuotes(symbols.slice(offset, offset + 20)));
      }
      return (await Promise.all(batches)).flat();
    },
    staleTime: 15_000,
    refetchInterval: 30_000,
    retry: false,
  });
  const quoteMap = useMemo(() => {
    const result = new Map(quotes.data?.map((quote) => [quote.symbol, quote]));
    if (activeQuote) {
      const listed = result.get(activeQuote.symbol);
      if (!listed || activeQuote.fetchedAt >= listed.fetchedAt) result.set(activeQuote.symbol, activeQuote);
    }
    return result;
  }, [quotes.data, activeQuote]);
  const query = search.trim().toLowerCase();
  const visibleItems = items.filter((item) => `${item.name} ${item.symbol}`.toLowerCase().includes(query));
  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [symbol, search]);

  return (
    <aside className="chart-stock-list" id="chart-stock-list" aria-label="股票列表">
      <header className="chart-stock-list-heading">
        <strong>{title}</strong>
        <span>{items.length}</span>
      </header>
      <div className="chart-stock-search">
        <Input
          size="small"
          prefix={<SearchOutlined />}
          allowClear
          placeholder="名称 / 代码"
          aria-label="搜索图表股票"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <div className="chart-stock-columns">
        <span>名称 / 代码</span>
        <span>现价 / 涨跌幅</span>
      </div>
      {quotes.isError ? (
        <div className="chart-stock-list-error">
          行情更新失败{' '}
          <Button size="small" type="text" onClick={() => void quotes.refetch()}>
            重试
          </Button>
        </div>
      ) : null}
      <div
        className="chart-stock-rows"
        role="group"
        aria-label="选择股票"
        onKeyDown={(event) => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          const index = visibleItems.findIndex((item) => item.symbol === symbol);
          const next = visibleItems[Math.max(0, Math.min(visibleItems.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))];
          if (!next) return;
          event.preventDefault();
          onSelect(next.symbol);
          // Keep keyboard focus on the newly selected row after React commits.
          requestAnimationFrame(() => selectedRef.current?.focus({ preventScroll: true }));
        }}
      >
        {visibleItems.map((item) => {
          const quote = quoteMap.get(item.symbol);
          const change = quote?.changePercent;
          const selected = item.symbol === symbol;
          return (
            <button
              type="button"
              key={item.symbol}
              ref={selected ? selectedRef : undefined}
              className={`chart-stock-row${selected ? ' is-selected' : ''}`}
              aria-pressed={selected}
              onClick={() => onSelect(item.symbol)}
              onMouseEnter={() => onPreload(item)}
              onFocus={() => onPreload(item)}
            >
              <span className="chart-stock-name">
                <strong>{item.name || item.symbol}</strong>
                <small>{item.symbol}</small>
              </span>
              <span
                className={`chart-stock-numbers ${change == null || change === 0 ? '' : change > 0 ? 'chart-quote-up' : 'chart-quote-down'}`}
              >
                <strong>{quote?.price?.toFixed((quote?.kind ?? item.kind) === 'otc_fund' ? 4 : 2) ?? '—'}</strong>
                <small>{change == null ? '—' : `${change > 0 ? '+' : ''}${change.toFixed(2)}%`}</small>
              </span>
            </button>
          );
        })}
        {!visibleItems.length ? <div className="chart-stock-no-results">没有匹配的股票</div> : null}
      </div>
    </aside>
  );
}
