import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, App, Button, DatePicker, Empty, Form, InputNumber, Progress, Select, Skeleton, Table, Tag } from 'antd';
import { DatabaseOutlined, PlayCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import { DEFAULT_STOCK_STRATEGY_SETTINGS, STOCK_STRATEGIES } from '../../../shared/strategy/catalog';
import { cacheBacktestSchema } from '../../../shared/market-cache/contracts';
import type { CacheBacktestInput, CacheScanReport, CacheWindow, MarketCacheState } from '../../../shared/market-cache/types';
import type {
  StockBacktestResult,
  StockCandidate,
  StockStrategyId,
  StockStrategySettings,
  StrategyTrade,
} from '../../../shared/strategy/types';
import { ChartLink } from '../chart/ChartLink';
import { StrategyEquityChart } from './StrategyEquityChart';
import '../../styles/market-cache.css';

const stateKey = ['market-cache', 'state'] as const;
const count = (value: number): string => value.toLocaleString('zh-CN');
const percent = (value: number): string => `${value.toFixed(2)}%`;
const jobNames = {
  running: '进行中',
  completed: '已完成',
  partial: '部分完成',
  cancelled: '已取消',
  failed: '失败',
  interrupted: '已中断',
};

export function MarketCacheWorkspace(): React.JSX.Element {
  const { modal } = App.useApp();
  const client = useQueryClient();
  const [strategyId, setStrategyId] = useState<StockStrategyId>('momentum');
  const [topN, setTopN] = useState(20);
  const state = useQuery({
    queryKey: stateKey,
    queryFn: () => window.desktop.stockStrategy.marketCache.getState(),
    retry: false,
    refetchInterval: (query) => (query.state.data?.job?.status === 'running' ? 1000 : false),
  });
  const command = useMutation({
    mutationFn: (run: () => Promise<MarketCacheState>) => run(),
    onSuccess: (result) => client.setQueryData(stateKey, result),
    onError: () => {
      void state.refetch();
    },
  });
  const data = state.data;
  const running = data?.job?.status === 'running';
  const busy = command.isPending || running;
  const strategy = STOCK_STRATEGIES.find((item) => item.id === strategyId)!;
  if (state.isPending) return <Skeleton active paragraph={{ rows: 6 }} />;
  if (!data)
    return (
      <Alert
        type="error"
        showIcon
        title="独立行情缓存加载失败"
        description={state.error?.message}
        action={<Button onClick={() => void state.refetch()}>重试</Button>}
      />
    );

  return (
    <div className="market-cache-workspace">
      <section className="stock-strategy-results ui-panel">
        <div className="stock-strategy-section-heading">
          <div>
            <h2>
              <DatabaseOutlined /> 本地日线缓存
            </h2>
            <p>沪市主板 · 深市主板 · 创业板 A 股，仅获取股价大于 2 元且小于 20 元的股票。</p>
          </div>
          <div className="stock-strategy-actions">
            <Button disabled={busy} onClick={() => void state.refetch()} aria-label="刷新缓存状态" icon={<ReloadOutlined />} />
            <Button
              type="primary"
              disabled={busy}
              onClick={() => command.mutate(() => window.desktop.stockStrategy.marketCache.sync())}
            >
              {data.instrumentCount ? '同步 / 续传' : '下载一年行情'}
            </Button>
            {running && (
              <Button
                disabled={command.isPending}
                onClick={() => command.mutate(() => window.desktop.stockStrategy.marketCache.cancel())}
              >
                取消任务
              </Button>
            )}
            <Button
              danger
              disabled={busy || !data.instrumentCount}
              onClick={() =>
                modal.confirm({
                  title: '清空独立行情缓存？',
                  content: '删除本模块的日线、扫描结果和缓存回测。交易记录、自选和原有策略数据会保留，可重新下载行情。',
                  okText: '清空缓存',
                  cancelText: '取消',
                  okButtonProps: { danger: true },
                  onOk: () => command.mutateAsync(() => window.desktop.stockStrategy.marketCache.clear()),
                })
              }
            >
              清空缓存
            </Button>
          </div>
        </div>
        <div className="market-cache-metrics">
          <Metric
            label="股票名单"
            value={count(data.instrumentCount)}
            detail={`沪 ${count(data.boards['sh-main'])} / 深 ${count(data.boards['sz-main'])} / 创 ${count(data.boards.chinext)}`}
          />
          <Metric label="信号日数据可用" value={count(data.readyCount)} detail={`下载失败 ${count(data.failedCount)} 只`} />
          <Metric label="股票日线条数" value={count(data.barCount)} detail="复权 OHLC、原始开收盘与成交量" />
          <Metric label="缓存磁盘占用" value={`${(data.bytes / 1024 / 1024).toFixed(1)} MiB`} detail="含数据库与写入日志" />
        </div>
        {data.window ? (
          <p className="market-cache-caption">
            研究区间 {data.window.researchStart} 至 {data.window.endDate} · 预热从 {data.window.startDate}{' '}
            开始，收益不包含预热期。
          </p>
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未下载行情。首次同步需要联网，可取消后续传。" />
        )}
        {data.job && (
          <div className="market-cache-job" aria-live="polite">
            <div>
              <Tag color={running ? 'processing' : data.job.status === 'failed' ? 'error' : 'default'}>
                {jobNames[data.job.status]}
              </Tag>
              {data.job.phase} · {count(data.job.completed)} / {count(data.job.total)}
              {data.job.failed > 0 && ` · 失败 ${count(data.job.failed)}`}
            </div>
            <Progress
              percent={data.job.total ? Math.floor((data.job.completed / data.job.total) * 100) : 0}
              status={running ? 'active' : data.job.status === 'failed' || data.job.status === 'partial' ? 'exception' : 'normal'}
            />
            {data.job.error && (
              <Alert type={data.job.status === 'failed' ? 'error' : 'warning'} showIcon title={data.job.error} />
            )}
          </div>
        )}
        {(command.error || state.error) && <Alert type="error" showIcon title={(command.error ?? state.error)!.message} />}
        <details className="stock-strategy-notes">
          <summary>
            缓存范围、同步说明与缺失明细
            {data.instrumentCount > data.readyCount ? `（${count(data.instrumentCount - data.readyCount)} 只）` : ''}
          </summary>
          <p>
            范围不含科创板、北交所、B
            股、基金。数据只在手动同步时联网更新，进入页面不会自动下载。行情以最新已收盘的基准交易日为准。
          </p>
          <p>重复同步会跳过当日已完成的股票；增量校验复权重叠区，定期重拉单股窗口。关闭应用会中断任务，重新同步可续传。</p>
          <p>
            同步按名单最新价过滤，扫描再按信号日原始收盘价检查，不含 2 元和 20 元。历史行情仍保留一年＋61
            根预热，不按历史价格裁剪；旧缓存会在下次同步时按新名单清理。
          </p>
          <p>
            数据来源：东方财富股票名单、腾讯日线及沪深 300
            交易日历。当前名单存在幸存者偏差；上市时间短或停牌的股票可能没有完整预热数据。
          </p>
          <p>
            缓存使用独立存储与后台进程，不写入交易库；不随交易备份导出。最后同步结束：
            {data.lastSyncAt ? dayjs(data.lastSyncAt).format('YYYY-MM-DD HH:mm:ss') : '尚无'}。
          </p>
          {data.issues.length > 0 && <p>以下展示前 100 条缺失原因；ST 和无成交股票还会在扫描时排除。</p>}
          {data.issues.map((item) => (
            <p key={item.symbol}>
              {item.symbol} {item.name} · {item.reason}
            </p>
          ))}
        </details>
      </section>

      <section className="stock-strategy-results ui-panel">
        <div className="stock-strategy-section-heading">
          <div>
            <h2>全市场日线选股</h2>
            <p>在本地逐只计算，信号日以缓存日期为准。</p>
          </div>
          <Button
            type="primary"
            icon={<PlayCircleOutlined />}
            disabled={busy || !data.readyCount}
            onClick={() => command.mutate(() => window.desktop.stockStrategy.marketCache.scan({ strategyId, topN }))}
          >
            扫描缓存
          </Button>
        </div>
        <Form layout="vertical" className="market-cache-scan-form">
          <Form.Item label="日线策略">
            <Select
              aria-label="日线策略"
              value={strategyId}
              disabled={busy}
              onChange={setStrategyId}
              options={STOCK_STRATEGIES.map((item) => ({ value: item.id, label: item.name }))}
            />
          </Form.Item>
          <Form.Item label="保留候选数">
            <InputNumber
              aria-label="保留候选数"
              value={topN}
              min={1}
              max={60}
              precision={0}
              disabled={busy}
              onChange={(value) => value !== null && setTopN(value)}
            />
          </Form.Item>
        </Form>
        <p className="market-cache-caption">
          {strategy.description}。{strategy.rules.join('；')}。
        </p>
        {data.lastScan && data.window ? (
          <CachedCandidates
            key={data.lastScan.id}
            scan={data.lastScan}
            window={data.window}
            busy={Boolean(busy)}
            onBacktest={(input) => command.mutate(() => window.desktop.stockStrategy.marketCache.backtest(input))}
          />
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="同步完成后选择策略，扫描本地股票名单。" />
        )}
      </section>
      {data.lastBacktest && <CachedBacktestReport result={data.lastBacktest} />}
    </div>
  );
}

function Metric({ label, value, detail }: { label: string; value: string; detail: string }): React.JSX.Element {
  return (
    <div className="market-cache-metric">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}

function CachedCandidates({
  scan,
  window: cache,
  busy,
  onBacktest,
}: {
  scan: CacheScanReport;
  window: CacheWindow;
  busy: boolean;
  onBacktest: (input: CacheBacktestInput) => void;
}): React.JSX.Element {
  const [symbols, setSymbols] = useState<string[]>([]);
  const [startDate, setStartDate] = useState(cache.researchStart);
  const [endDate, setEndDate] = useState(cache.endDate);
  const [settings, setSettings] = useState({ ...DEFAULT_STOCK_STRATEGY_SETTINGS, strategyId: scan.input.strategyId });
  const [error, setError] = useState<string | null>(null);
  const columns: ColumnsType<StockCandidate> = [
    { title: '排名', dataIndex: 'rank', width: 70 },
    {
      title: '股票',
      key: 'stock',
      width: 150,
      render: (_, row) => (
        <ChartLink symbol={row.symbol} items={scan.candidates} title="全市场缓存选股">
          {row.name}
          <small className="ui-cell-secondary">{row.symbol}</small>
        </ChartLink>
      ),
    },
    { title: '评分', dataIndex: 'score', align: 'right', width: 100, render: (v: number) => v.toFixed(2) },
    { title: '参考价（原始）', dataIndex: 'referencePrice', align: 'right', width: 138, render: (v: number) => v.toFixed(2) },
    { title: '20 日涨幅', dataIndex: 'momentum20', align: 'right', width: 110, render: percent },
    { title: '量比', dataIndex: 'volumeRatio', align: 'right', width: 86, render: (v: number) => v.toFixed(2) },
    { title: '入选依据', key: 'reasons', render: (_, row) => row.reasons.join('；') },
  ];
  const numberField = (
    key: keyof Pick<
      StockStrategySettings,
      | 'topN'
      | 'holdingDays'
      | 'stopLossPercent'
      | 'takeProfitPercent'
      | 'initialCapital'
      | 'commissionBps'
      | 'minimumCommission'
      | 'stampDutyBps'
      | 'slippageBps'
    >,
    label: string,
    min: number,
    max: number,
    precision = 2,
  ): React.JSX.Element => (
    <Form.Item key={key} label={label}>
      <InputNumber
        aria-label={label}
        disabled={busy}
        value={settings[key]}
        min={min}
        max={max}
        precision={precision}
        onChange={(value) => value !== null && setSettings((previous) => ({ ...previous, [key]: value }))}
      />
    </Form.Item>
  );
  return (
    <div className="market-cache-candidates">
      <p>
        <Tag color="processing">{STOCK_STRATEGIES.find((item) => item.id === scan.input.strategyId)?.name}</Tag>
        信号日 {scan.window.endDate} · 已评估 {count(scan.evaluatedCount)} / {count(scan.universeCount)} 只 · 命中{' '}
        {count(scan.matchedCount)} 只 · 排除 {count(scan.excludedCount)} 只
      </p>
      <Table<StockCandidate>
        rowKey="symbol"
        size="small"
        columns={columns}
        dataSource={scan.candidates}
        scroll={{ x: 960 }}
        pagination={{ pageSize: 10, showSizeChanger: false }}
        locale={{ emptyText: '本次扫描没有满足条件的股票' }}
        rowSelection={{
          selectedRowKeys: symbols,
          onChange: (keys) => setSymbols(keys.map(String)),
          getCheckboxProps: () => ({ disabled: busy }),
        }}
      />
      <details className="stock-strategy-notes">
        <summary>扫描口径与排除明细</summary>
        {scan.warnings.map((warning) => (
          <p key={warning}>{warning}</p>
        ))}
        {scan.exclusions.map((item) => (
          <p key={item.symbol}>
            {item.symbol} {item.name} · {item.reason}
          </p>
        ))}
      </details>
      {scan.candidates.length > 0 && (
        <div className="market-cache-backtest">
          <h3>固定候选池回测</h3>
          <Alert
            type="warning"
            showIcon
            title="当前候选来自区间末端的选股结果，向前回测存在前视偏差。"
            description="用于数据与执行逻辑测试；不能作为历史逐日全市场选股的收益证明。研究区间外的 61 根日线只用于预热。"
          />
          <Form layout="vertical" className="market-cache-backtest-form">
            <Form.Item label="回测开始日期">
              <DatePicker
                aria-label="缓存回测开始日期"
                value={dayjs(startDate)}
                allowClear={false}
                disabled={busy}
                minDate={dayjs(cache.researchStart)}
                maxDate={dayjs(cache.endDate)}
                onChange={(value) => value && setStartDate(value.format('YYYY-MM-DD'))}
              />
            </Form.Item>
            <Form.Item label="回测结束日期">
              <DatePicker
                aria-label="缓存回测结束日期"
                value={dayjs(endDate)}
                allowClear={false}
                disabled={busy}
                minDate={dayjs(cache.researchStart)}
                maxDate={dayjs(cache.endDate)}
                onChange={(value) => value && setEndDate(value.format('YYYY-MM-DD'))}
              />
            </Form.Item>
            {numberField('initialCapital', '初始资金（元）', 10_000, 100_000_000)}
            {numberField('topN', '最多持仓数', 1, 20, 0)}
            {numberField('holdingDays', '持有交易日', 1, 60, 0)}
            {numberField('stopLossPercent', '止损（%）', 1, 50)}
            {numberField('takeProfitPercent', '止盈（%）', 1, 200)}
          </Form>
          <details className="stock-strategy-notes">
            <summary>交易费用与滑点（1 基点 = 0.01%）</summary>
            <Form layout="vertical" className="market-cache-backtest-form">
              {numberField('commissionBps', '佣金（基点）', 0, 100)}
              {numberField('minimumCommission', '最低佣金（元）', 0, 100)}
              {numberField('stampDutyBps', '卖出印花税（基点）', 0, 100)}
              {numberField('slippageBps', '滑点（基点）', 0, 100)}
            </Form>
          </details>
          {error && <Alert type="error" showIcon title={error} />}
          <div className="stock-strategy-actions">
            <span>已选 {symbols.length} 只候选</span>
            <Button
              type="primary"
              disabled={busy || !symbols.length}
              onClick={() => {
                const parsed = cacheBacktestSchema.safeParse({
                  scanId: scan.id,
                  settings: { ...settings, poolId: 'custom', symbols },
                  startDate,
                  endDate,
                });
                if (!parsed.success) {
                  setError(parsed.error.issues.map((issue) => issue.message).join('；'));
                  return;
                }
                setError(null);
                onBacktest(parsed.data);
              }}
            >
              运行缓存回测
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function CachedBacktestReport({ result }: { result: StockBacktestResult }): React.JSX.Element {
  const columns: ColumnsType<StrategyTrade> = [
    { title: '成交日', dataIndex: 'date', width: 115 },
    { title: '信号日', dataIndex: 'signalDate', width: 115 },
    { title: '股票', key: 'stock', render: (_, row) => `${row.name} ${row.symbol}` },
    { title: '方向', dataIndex: 'side', render: (side: string) => (side === 'buy' ? '买入' : '卖出') },
    { title: '价格', dataIndex: 'price', align: 'right', render: (v: number) => v.toFixed(2) },
    { title: '数量', dataIndex: 'quantity', align: 'right', render: (v: number) => v.toFixed(2) },
    { title: '费用', dataIndex: 'fees', align: 'right', render: (v: number) => v.toFixed(2) },
    { title: '原因', dataIndex: 'reason' },
  ];
  return (
    <section className="stock-strategy-results ui-panel market-cache-report">
      <div className="stock-strategy-section-heading">
        <div>
          <h2>最近一次缓存回测</h2>
          <p>
            {result.startDate} 至 {result.endDate} · {result.universe.length} 只固定候选 ·{' '}
            {STOCK_STRATEGIES.find((item) => item.id === result.input.settings.strategyId)?.name}
          </p>
        </div>
        <Tag>独立研究结果</Tag>
      </div>
      <div className="market-cache-metrics">
        <Metric
          label="累计收益"
          value={percent(result.totalReturnPercent)}
          detail={`沪深 300 ${percent(result.benchmarkReturnPercent)}`}
        />
        <Metric label="最大回撤" value={percent(result.maxDrawdownPercent)} detail={`已平仓 ${result.closedTrades} 笔`} />
        <Metric
          label="期末资产"
          value={`¥${result.finalEquity.toFixed(2)}`}
          detail={`初始 ¥${count(result.input.settings.initialCapital)}`}
        />
        <Metric
          label="模拟费用"
          value={`¥${result.fees.toFixed(2)}`}
          detail={`未平仓 ${result.openPositions} 只 / 跳过订单 ${result.skippedOrders}`}
        />
      </div>
      <Alert type="warning" showIcon title={result.warnings[0]} />
      <StrategyEquityChart curve={result.curve} />
      <details className="stock-strategy-notes">
        <summary>回测假设、参数与成交明细</summary>
        {result.warnings.slice(1).map((warning) => (
          <p key={warning}>{warning}</p>
        ))}
        <p>股票池：{result.universe.map((item) => `${item.name} ${item.symbol}`).join('、')}</p>
        <p>
          最多持仓 {result.input.settings.topN} 只 · 持有 {result.input.settings.holdingDays} 日 · 止损{' '}
          {result.input.settings.stopLossPercent}% · 止盈 {result.input.settings.takeProfitPercent}% · 佣金{' '}
          {result.input.settings.commissionBps} 基点（最低 {result.input.settings.minimumCommission} 元）· 印花税{' '}
          {result.input.settings.stampDutyBps} 基点 · 滑点 {result.input.settings.slippageBps} 基点。
        </p>
        <Table<StrategyTrade>
          rowKey={(row) => `${row.symbol}-${row.date}-${row.side}`}
          size="small"
          columns={columns}
          dataSource={result.trades}
          pagination={{ pageSize: 10, showSizeChanger: false }}
          scroll={{ x: 1000 }}
        />
      </details>
    </section>
  );
}
