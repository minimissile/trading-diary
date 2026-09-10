import {
  ArrowLeftOutlined,
  BellOutlined,
  BarChartOutlined,
  InfoCircleOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  ReloadOutlined,
  SettingOutlined,
  StarFilled,
  StarOutlined,
} from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Checkbox, Empty, Modal, Popover, Segmented, Spin } from 'antd';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { buildChartTradeMarkers } from '../../shared/chart/trade-markers';
import type { InstrumentKind, KLineListResult, KLinePeriod } from '../../shared/market/types';
import { instrumentPositionKey, marketLookupKey } from '../../shared/market/instrument-id';
import { ChartStockList } from '../components/chart/ChartStockList';
import { TradingChart } from '../components/chart/TradingChart';
import { ChartInstrumentDetail } from '../components/chart/ChartInstrumentDetail';
import { IntradayChart } from '../components/chart/IntradayChart';
import { ChartAlertModal } from '../components/chart/ChartAlertModal';
import { WatchlistAddModal } from '../components/watchlist/WatchlistAddModal';
import { usePersonalWatchlistQuery } from '../lib/queries/useWatchlistQueries';
import { resolveChartIndicators } from '../lib/chart/chart-indicators';
import { chartBarsQueryOptions } from '../lib/chart/chart-data';
import {
  readChartSettings,
  saveChartSettings,
  getChartSession,
  updateChartSession,
  type ChartSettings,
  type ChartSession,
  type ChartStock,
} from '../lib/chart/chart-session';
import {
  chartMainIndicatorOptions,
  chartPeriodOptions,
  chartSubIndicatorOptions,
  fundChartPeriodOptions,
} from '../lib/chart/period-map';
import { queryKeys } from '../lib/queries/keys';
import { buildChartWorkspacePath, parsePositionChartSymbol, routePaths } from '../router/paths';

const adjustOptions = [
  { label: '前复权', value: 'forward' },
  { label: '不复权', value: 'none' },
  { label: '后复权', value: 'backward' },
] as const;
const kindLabels: Record<InstrumentKind, string> = {
  stock: '股票',
  etf: 'ETF',
  lof: 'LOF',
  otc_fund: '场外基金',
};

export function SymbolChartPage(): React.JSX.Element {
  const { contextId, symbol } = useParams();
  const session = getChartSession(contextId);
  return <ChartWorkspace key={contextId ?? symbol} session={session} />;
}

function ChartWorkspace({ session }: { session?: ChartSession }): React.JSX.Element {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const personalWatchlist = usePersonalWatchlistQuery();
  const [addWatchlistSeed, setAddWatchlistSeed] = useState<string | null>(null);
  const { symbol: symbolParam } = useParams();
  const requestedSymbol = parsePositionChartSymbol(symbolParam);
  const symbol = session
    ? (session.items.find((item) => item.symbol === requestedSymbol)?.symbol ?? session.selectedSymbol)
    : requestedSymbol;
  const selectedStock = session?.items.find((item) => item.symbol === symbol);
  const [settings, setSettings] = useState<ChartSettings>(() => readChartSettings(session?.settings));
  const [listOpen, setListOpen] = useState(true);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [chipsOpen, setChipsOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [chartError, setChartError] = useState<{ key: string; message: string } | null>(null);
  const [displayedData, setDisplayedData] = useState<KLineListResult>();
  const [historyDay, setHistoryDay] = useState<{ symbol: string; name: string; date: string } | null>(null);
  const [alertSymbol, setAlertSymbol] = useState<string | null>(null);
  const hasList = (session?.items.length ?? 0) > 1;
  const sourceEvents = selectedStock?.events;
  // While switching, annotations must continue to describe the candles still on screen.
  const displayedEvents = session?.items.find((item) => item.symbol === displayedData?.symbol)?.events;

  const snapshot = useQuery({
    queryKey: queryKeys.market.snapshot(symbol),
    queryFn: () => window.desktop.market.getSnapshot(symbol),
    enabled: Boolean(symbol),
    staleTime: 15_000,
    refetchInterval: 30_000,
    retry: false,
    placeholderData: undefined,
  });
  const ledger = useQuery({
    queryKey: ['chart-workspace', 'ledger', symbol],
    queryFn: () => window.desktop.portfolio.listLedgerEntries(undefined, symbol),
    enabled: Boolean(symbol),
    retry: false,
    placeholderData: undefined,
  });
  const refetchLedger = ledger.refetch;
  useEffect(() => {
    const refresh = (): void => {
      void refetchLedger();
    };
    window.addEventListener('workspace-changed', refresh);
    return () => window.removeEventListener('workspace-changed', refresh);
  }, [refetchLedger]);

  const kind = snapshot.data?.instrument.kind ?? selectedStock?.kind ?? 'stock';
  const name = snapshot.data?.instrument.name ?? selectedStock?.name ?? symbol;
  const quote = snapshot.data?.quote;
  const isOtcFund = kind === 'otc_fund';
  const instrument = snapshot.data?.instrument;
  const inWatchlist = Boolean(
    instrument && personalWatchlist.data?.items.some((item) => instrumentPositionKey(item) === instrumentPositionKey(instrument)),
  );
  const isIntraday = !isOtcFund && settings.viewMode === 'intraday';
  const period = isOtcFund ? '1d' : settings.period;
  const adjust = isOtcFund ? 'none' : settings.adjust;
  const { mainIndicators, subIndicators: selectedSubIndicators, movingAveragePlacement } = settings;
  const indicators = useMemo(
    () => resolveChartIndicators({ mainIndicators, subIndicators: selectedSubIndicators, movingAveragePlacement }),
    [mainIndicators, selectedSubIndicators, movingAveragePlacement],
  );
  const subIndicators = useMemo(
    () => indicators.sub.filter((indicator) => !isOtcFund || indicator !== 'VOL'),
    [isOtcFund, indicators.sub],
  );
  const tradeMarkers = useMemo(() => buildChartTradeMarkers(ledger.data ?? [], period), [ledger.data, period]);
  const bars = useQuery({
    ...chartBarsQueryOptions(symbol, period, adjust),
    enabled: Boolean(symbol) && !isIntraday,
    placeholderData: undefined,
  });
  // Keep the last successful chart even if the next request is slow or fails.
  // Updating during render keeps the canvas and its displayed-symbol label in sync.
  if (bars.data && bars.data !== displayedData) setDisplayedData(bars.data);
  const preloadStock = useCallback(
    (item: ChartStock): void => {
      if (item.symbol === symbol) return;
      void queryClient.prefetchQuery(
        chartBarsQueryOptions(
          item.symbol,
          item.kind === 'otc_fund' ? '1d' : settings.period,
          item.kind === 'otc_fund' ? 'none' : settings.adjust,
        ),
      );
    },
    [queryClient, settings.period, settings.adjust, symbol],
  );
  useEffect(() => {
    if (!bars.data || !session) return;
    const index = session.items.findIndex((item) => item.symbol === symbol);
    for (const offset of [-1, 1]) {
      const item = session.items[index + offset];
      if (item) preloadStock(item);
    }
  }, [bars.data, session, symbol, preloadStock]);
  const errorKey = `${symbol}:${period}:${adjust}:${revision}`;
  const errorMessage = chartError?.key === errorKey ? chartError.message : (bars.error?.message ?? snapshot.error?.message);

  const changeSettings = (patch: Partial<ChartSettings>): void => {
    const next = { ...settings, ...patch };
    setSettings(next);
    if (session) updateChartSession(session.id, { settings: next });
    else saveChartSettings(next);
  };
  const selectStock = useCallback(
    (nextSymbol: string): void => {
      if (!session || nextSymbol === symbol) return;
      updateChartSession(session.id, { selectedSymbol: nextSymbol });
      setHistoryDay(null);
      setAlertSymbol(null);
      void navigate(buildChartWorkspacePath(session.id, nextSymbol), { replace: true });
    },
    [navigate, session, symbol],
  );
  const refresh = (): void => {
    setRevision((value) => value + 1);
    void snapshot.refetch();
    void ledger.refetch();
    if (!isIntraday) void bars.refetch();
  };

  if (!symbol) {
    return (
      <main className="symbol-chart-page symbol-chart-empty">
        <Empty description="股票列表已失效，请从来源页面重新打开">
          <Button onClick={() => void navigate(routePaths.positions)}>返回持仓中心</Button>
        </Empty>
      </main>
    );
  }

  return (
    <main className="symbol-chart-page" aria-label="K 线图表工作台">
      <header className="symbol-chart-toolbar">
        <div className="symbol-chart-toolbar-left">
          <Button
            size="small"
            type="text"
            className="symbol-chart-back"
            icon={<ArrowLeftOutlined />}
            onClick={() => void navigate(session?.returnTo ?? routePaths.positions)}
            title={`返回${session?.title ?? '持仓中心'}`}
          >
            返回
          </Button>
          {hasList ? (
            <Button
              size="small"
              type="text"
              icon={listOpen ? <MenuFoldOutlined /> : <MenuUnfoldOutlined />}
              aria-label={listOpen ? '收起股票列表' : '展开股票列表'}
              aria-expanded={listOpen}
              aria-controls="chart-stock-list"
              onClick={() => setListOpen((value) => !value)}
            />
          ) : null}
          <div className="symbol-chart-title-block">
            <strong className="symbol-chart-title">{name}</strong>
            <span className="symbol-chart-code">{symbol}</span>
          </div>
          <span className={`symbol-chart-quote ${quoteTone(quote?.changePercent)}`}>
            <b>{formatPrice(quote?.price, kind)}</b>
            <span>{formatChange(quote?.changePercent)}</span>
          </span>
        </div>
        <div className="symbol-chart-toolbar-right">
          <Segmented<KLinePeriod | 'intraday'>
            className="symbol-chart-period-tabs"
            size="small"
            options={isOtcFund ? fundChartPeriodOptions : [{ label: '分时', value: 'intraday' as const }, ...chartPeriodOptions]}
            value={isIntraday ? 'intraday' : period}
            onChange={(value) =>
              changeSettings(value === 'intraday' ? { viewMode: 'intraday' } : { viewMode: 'kline', period: value })
            }
          />
          <Popover
            classNames={{ root: 'symbol-chart-settings-popup' }}
            trigger="click"
            placement="bottomRight"
            title="图表设置"
            content={
              <div className="symbol-chart-indicator-panel">
                {!isOtcFund ? (
                  <div className="symbol-chart-control-row">
                    <span className="symbol-chart-control-label">复权</span>
                    <Segmented
                      size="small"
                      options={[...adjustOptions]}
                      value={adjust}
                      onChange={(value) => changeSettings({ adjust: value })}
                    />
                  </div>
                ) : null}
                <div className="symbol-chart-control-row">
                  <span className="symbol-chart-control-label">价格指标</span>
                  <Checkbox.Group
                    options={[...chartMainIndicatorOptions]}
                    value={settings.mainIndicators}
                    onChange={(values) => changeSettings({ mainIndicators: values })}
                  />
                </div>
                {(['MA', 'EMA'] as const)
                  .filter((name) => settings.mainIndicators.includes(name))
                  .map((name) => (
                    <div className="symbol-chart-control-row" key={name}>
                      <span className="symbol-chart-control-label">{name} 位置</span>
                      <Segmented
                        size="small"
                        value={settings.movingAveragePlacement[name]}
                        options={[
                          { label: '叠加主图', value: 'main' },
                          { label: '底部副图', value: 'sub' },
                        ]}
                        onChange={(value) =>
                          changeSettings({
                            movingAveragePlacement: { ...settings.movingAveragePlacement, [name]: value },
                          })
                        }
                      />
                    </div>
                  ))}
                <div className="symbol-chart-control-row">
                  <span className="symbol-chart-control-label">副图指标</span>
                  <Checkbox.Group
                    options={chartSubIndicatorOptions.filter((item) => !isOtcFund || item !== 'VOL')}
                    value={settings.subIndicators}
                    onChange={(values) => changeSettings({ subIndicators: values })}
                  />
                </div>
                <Checkbox
                  checked={settings.showTradeMarkers}
                  onChange={(event) => changeSettings({ showTradeMarkers: event.target.checked })}
                >
                  显示买卖点
                </Checkbox>
                {session?.items.some((item) => item.events?.length) ? (
                  <Checkbox
                    checked={settings.showEvents}
                    onChange={(event) => changeSettings({ showEvents: event.target.checked })}
                  >
                    显示事件标记
                  </Checkbox>
                ) : null}
              </div>
            }
          >
            <Button size="small" type="text" icon={<SettingOutlined />}>
              指标 / 设置
            </Button>
          </Popover>
          <Button
            size="small"
            type="text"
            icon={inWatchlist ? <StarFilled /> : <StarOutlined />}
            disabled={!instrument || isOtcFund || personalWatchlist.isPending || personalWatchlist.isError || inWatchlist}
            title={isOtcFund ? '自选股暂不支持场外基金' : inWatchlist ? '已加入我的自选' : '将当前标的加入我的自选'}
            onClick={() => {
              if (instrument) setAddWatchlistSeed(marketLookupKey(instrument));
            }}
          >
            {inWatchlist ? '已在自选' : '加入自选'}
          </Button>
          <Button
            size="small"
            type="text"
            icon={<BellOutlined />}
            disabled={isOtcFund}
            title={isOtcFund ? '场外基金暂不支持价格推送提醒' : '添加价位或日均线提醒'}
            onClick={() => setAlertSymbol(symbol)}
          >
            加入提醒
          </Button>
          <Button
            size="small"
            type={chipsOpen ? 'primary' : 'text'}
            icon={<BarChartOutlined />}
            aria-pressed={chipsOpen}
            disabled={isIntraday || period !== '1d' || instrument?.kind !== 'stock' || (instrument.venue !== 'SH' && instrument.venue !== 'SZ')}
            title="显示或收起筹码分布（沪深股票日线）"
            onClick={() => setChipsOpen((open) => !open)}
          >
            筹码
          </Button>
          <Button
            size="small"
            type={detailsOpen ? 'primary' : 'text'}
            icon={<InfoCircleOutlined />}
            aria-expanded={detailsOpen}
            aria-controls="chart-quote-detail"
            onClick={() => setDetailsOpen((value) => !value)}
          >
            详情
          </Button>
          <Button
            size="small"
            type="text"
            icon={<ReloadOutlined />}
            aria-label="刷新行情"
            loading={snapshot.isFetching || bars.isFetching}
            onClick={refresh}
          />
        </div>
      </header>
      <div className="symbol-chart-body">
        {hasList && listOpen && session ? (
          <ChartStockList
            items={session.items}
            title={session.title}
            symbol={symbol}
            activeQuote={quote}
            onSelect={selectStock}
            onPreload={preloadStock}
            revision={revision}
          />
        ) : null}
        <section className="symbol-chart-main">
          {errorMessage ? (
            <Alert
              className="symbol-chart-error"
              type="error"
              showIcon
              title={errorMessage}
              action={
                <Button size="small" onClick={refresh}>
                  重试
                </Button>
              }
            />
          ) : null}
          <section
            className="symbol-chart-stage"
            aria-label={`${isIntraday ? name : (displayedData?.name ?? name)} ${isIntraday ? '分时图' : 'K 线图'}`}
            aria-busy={!isIntraday && bars.isPending}
          >
            {/* Recreate at its visible size so returning from intraday restores the default viewport. */}
            {!isIntraday ? (
              <div className="symbol-chart-canvas">
                <TradingChart
                  data={displayedData}
                  showChips={chipsOpen}
                  mainIndicators={indicators.main}
                  subIndicators={subIndicators}
                  paneHeights={settings.paneHeights}
                  onPaneHeightsChange={(heights) => changeSettings({ paneHeights: { ...settings.paneHeights, ...heights } })}
                  tradeMarkers={bars.data ? tradeMarkers : []}
                  showTradeMarkers={settings.showTradeMarkers}
                  events={displayedEvents}
                  showEvents={settings.showEvents}
                  onLoadError={(message) => setChartError({ key: errorKey, message })}
                  onDayClick={
                    bars.data
                      ? (timestamp) =>
                          setHistoryDay({
                            symbol,
                            name,
                            date: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(timestamp),
                          })
                      : undefined
                  }
                />
              </div>
            ) : null}
            {isIntraday ? <IntradayChart key={symbol} symbol={symbol} name={name} revision={revision} /> : null}
            {!isIntraday && !bars.data ? (
              <div className={`symbol-chart-load-notice${displayedData ? '' : ' is-initial'}`} role="status">
                {bars.isFetching ? <Spin size="small" /> : null}
                <span>
                  {bars.isError ? `${name} 加载失败` : `正在加载 ${name}…`}
                  {displayedData
                    ? ` · 当前图表：${displayedData.name || displayedData.symbol}（${displayedData.symbol}）${chartPeriodOptions.find((option) => option.value === displayedData.period)?.label ?? ''}`
                    : null}
                </span>
              </div>
            ) : null}
          </section>
          <footer className="symbol-chart-status">
            <span>
              {kindLabels[kind]} ·{' '}
              {isIntraday
                ? '分时 · 不复权'
                : isOtcFund
                  ? '日净值'
                  : adjustOptions.find((option) => option.value === adjust)?.label}
            </span>
            {!isIntraday ? <span>{settings.showTradeMarkers ? `买卖点 ${tradeMarkers.length}` : '买卖点已隐藏'}</span> : null}
            {!isIntraday && sourceEvents?.length ? (
              <span title="仅标记来源列表筛选命中的日期，移到主图底部标记可查看详情">
                {settings.showEvents ? `来源事件 ${sourceEvents.length} · 悬停标记查看详情` : '事件标记已隐藏'}
              </span>
            ) : null}
            {!isIntraday && !isOtcFund && period === '1d' ? <span>点击日 K 查看当日分时</span> : null}
            <span className="symbol-chart-status-time">
              {snapshot.isFetching
                ? '行情更新中…'
                : quote?.fetchedAt
                  ? `行情时间 ${new Date(quote.quotedAt ?? quote.fetchedAt).toLocaleTimeString('zh-CN', { hour12: false })}`
                  : '暂无行情'}
            </span>
          </footer>
        </section>
        {detailsOpen ? <ChartInstrumentDetail name={name} symbol={symbol} kind={kind} snapshot={snapshot.data} /> : null}
      </div>
      {alertSymbol === symbol ? (
        <ChartAlertModal key={symbol} symbol={symbol} name={name} price={quote?.price} onClose={() => setAlertSymbol(null)} />
      ) : null}
      <Modal
        open={historyDay !== null}
        title={historyDay ? `${historyDay.name} ${historyDay.symbol} · ${historyDay.date} 分时` : '历史分时'}
        onCancel={() => setHistoryDay(null)}
        footer={null}
        width={960}
        centered
        destroyOnHidden
        className="chart-intraday-modal"
      >
        <div className="chart-intraday-modal-body">
          {historyDay ? <IntradayChart key={`${historyDay.symbol}:${historyDay.date}`} {...historyDay} /> : null}
        </div>
      </Modal>
      {addWatchlistSeed !== null ? (
        <WatchlistAddModal
          key={addWatchlistSeed}
          seed={addWatchlistSeed}
          groups={personalWatchlist.data?.groups ?? []}
          onClose={() => setAddWatchlistSeed(null)}
          onSaved={() => setAddWatchlistSeed(null)}
        />
      ) : null}
    </main>
  );
}

function formatPrice(value: number | null | undefined, kind: InstrumentKind): string {
  return value == null ? '—' : value.toFixed(kind === 'otc_fund' ? 4 : 2);
}

function formatChange(value: number | null | undefined): string {
  return value == null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
}

function quoteTone(value: number | null | undefined): string {
  return value == null || value === 0 ? '' : value > 0 ? 'chart-quote-up' : 'chart-quote-down';
}
