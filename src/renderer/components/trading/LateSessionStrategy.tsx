import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App,
  Button,
  Empty,
  Form,
  Input,
  InputNumber,
  Select,
  Skeleton,
  Switch,
  Table,
  Tabs,
  Tag,
  type TableColumnsType,
} from 'antd';
import { DownloadOutlined, PlayCircleOutlined, ReloadOutlined, SaveOutlined, UploadOutlined } from '@ant-design/icons';
import {
  DEFAULT_LATE_SESSION_SETTINGS,
  lateReplayDataSchema,
  lateSessionSettingsSchema,
  type LateSessionSettings,
  type LateSessionState,
  type LateSignal,
  type LateTrade,
} from '../../../shared/strategy/late-session';
import { createLateReplayExample } from '../../../shared/strategy/late-session-example';
import type { StockStrategySettings } from '../../../shared/strategy/types';
import { DIVIDEND_POOL_SEED, GROWTH_POOL_SEED } from '../../../shared/watchlist/pools';
import { stockStrategySymbolSchema } from '../../../shared/schemas/requests/stock-strategy.requests';
import { ChartLink } from '../chart/ChartLink';
import { ValueDisplay } from '../../lib/trading-format';

const stateKey = ['stock-strategy', 'late-session'] as const;
const api = (): typeof window.desktop.stockStrategy.lateSession => window.desktop.stockStrategy.lateSession;
const display = (value: number | null): string =>
  value === null ? '—' : value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });

export function LateSessionStrategy({ sourceSettings }: { sourceSettings: StockStrategySettings }): React.JSX.Element {
  const state = useQuery({ queryKey: stateKey, queryFn: () => api().getState(), retry: false });
  if (state.isPending) return <Skeleton active paragraph={{ rows: 5 }} />;
  if (state.isError)
    return (
      <Alert
        type="error"
        showIcon
        title="尾盘策略加载失败"
        description={state.error.message}
        action={<Button onClick={() => void state.refetch()}>重试</Button>}
      />
    );
  return <LateWorkspace initial={state.data} sourceSettings={sourceSettings} />;
}

function LateWorkspace({
  initial,
  sourceSettings,
}: {
  initial: LateSessionState;
  sourceSettings: StockStrategySettings;
}): React.JSX.Element {
  const { message } = App.useApp();
  const client = useQueryClient();
  const [settings, setSettings] = useState(initial.settings);
  const [pool, setPool] = useState('current');
  const [symbols, setSymbols] = useState(sourceSettings.symbols.join(', '));
  const [validation, setValidation] = useState<string | null>(null);
  const [onlyQualified, setOnlyQualified] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const scan = initial.lastScan;
  const report = initial.lastBacktest;
  const update = <K extends keyof LateSessionSettings>(key: K, value: LateSessionSettings[K]): void => {
    setSettings((previous) => ({ ...previous, [key]: value }));
    setValidation(null);
  };
  const refreshState = (): void => {
    void client.invalidateQueries({ queryKey: stateKey });
  };
  const save = useMutation({
    mutationFn: () => api().saveSettings(lateSessionSettingsSchema.parse(settings)),
    onSuccess: () => {
      refreshState();
      void message.success('尾盘策略参数已保存');
    },
  });
  const run = useMutation({
    mutationFn: async () => {
      const chosenPool = pool === 'current' ? sourceSettings.poolId : pool;
      let list: string[];
      if (chosenPool === 'personal')
        list = (await window.desktop.watchlist.listPersonal()).items
          .filter((item) => item.kind === 'stock' && ['SH', 'SZ'].includes(item.venue))
          .map((item) => item.symbol);
      else if (chosenPool === 'research') list = [...DIVIDEND_POOL_SEED, ...GROWTH_POOL_SEED].map((item) => item.symbol);
      else list = pool === 'current' ? sourceSettings.symbols : symbols.split(/[\s,，;；]+/u).filter(Boolean);
      if (!list.length) throw new Error('股票池为空，请添加沪深自选或填写自定义代码');
      for (const symbol of list) stockStrategySymbolSchema.parse(symbol);
      await api().saveSettings(lateSessionSettingsSchema.parse(settings));
      return api().scan({ symbols: [...new Set(list)] });
    },
    onSuccess: refreshState,
  });
  const importData = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > 10000000) throw new Error('文件不能超过 10 MB');
      const input = lateReplayDataSchema.parse(JSON.parse(await file.text()));
      return api().importData(input);
    },
    onSuccess: () => {
      refreshState();
      void message.success('分钟回放数据已导入');
    },
  });
  const backtest = useMutation({
    mutationFn: async () => {
      await api().saveSettings(lateSessionSettingsSchema.parse(settings));
      return api().backtest();
    },
    onSuccess: refreshState,
  });
  const busy = save.isPending || run.isPending || importData.isPending || backtest.isPending;
  const error = validation ?? save.error?.message ?? run.error?.message ?? importData.error?.message ?? backtest.error?.message;
  const rows = scan?.rows.filter((row) => !onlyQualified || row.qualified) ?? [];
  const columns: TableColumnsType<LateSignal> = [
    {
      title: '股票',
      key: 'stock',
      fixed: 'left',
      width: 164,
      render: (_, row) => (
        <span>
          <ChartLink symbol={row.symbol} items={scan?.rows ?? []} title="尾盘放量突破">
            {row.name}
          </ChartLink>
          <small className="ui-cell-secondary">{row.symbol}</small>
        </span>
      ),
    },
    {
      title: '规则状态',
      key: 'status',
      width: 138,
      render: (_, row) => (
        <Tag color={row.qualified ? 'success' : row.checks.some((check) => check.status === 'missing') ? 'warning' : 'default'}>
          {row.qualified ? '入场候选' : row.checks.some((check) => check.status === 'missing') ? '数据待补齐' : '未满足'} ·{' '}
          {row.checks.filter((check) => check.status === 'pass').length}/{row.checks.length}
        </Tag>
      ),
    },
    { title: '评估时间', dataIndex: 'time', width: 100 },
    { title: '分钟参考价', dataIndex: 'price', width: 112, align: 'right', render: display },
    {
      title: '当日涨幅',
      dataIndex: 'changePercent',
      width: 108,
      align: 'right',
      render: (value: number | null) => <ValueDisplay kind="percent" value={value} />,
    },
    { title: '量比', dataIndex: 'volumeRatio', width: 90, align: 'right', render: display },
    { title: '换手率（%）', dataIndex: 'turnoverRate', width: 120, align: 'right', render: display },
    { title: '总市值（亿）', dataIndex: 'marketCapYi', width: 120, align: 'right', render: display },
    { title: '领先沪深 300（百分点）', dataIndex: 'relativeStrength', width: 180, align: 'right', render: display },
  ];
  const tradeColumns: TableColumnsType<LateTrade> = [
    {
      title: '日期 / 成交分钟',
      key: 'time',
      width: 150,
      render: (_, row) => (
        <span>
          {row.date}
          <small className="ui-cell-secondary">{row.time}</small>
        </span>
      ),
    },
    {
      title: '股票',
      key: 'stock',
      width: 150,
      render: (_, row) => (
        <span>
          {row.name}
          <small className="ui-cell-secondary">{row.symbol}</small>
        </span>
      ),
    },
    { title: '方向', dataIndex: 'side', width: 70, render: (value: string) => (value === 'buy' ? '买入' : '卖出') },
    { title: '信号时间', dataIndex: 'signalTime', width: 156 },
    { title: '模拟成交价', dataIndex: 'price', width: 112, align: 'right', render: display },
    { title: '股数', dataIndex: 'quantity', width: 90, align: 'right' },
    { title: '费用', dataIndex: 'fees', width: 90, align: 'right', render: display },
    {
      title: '已实现盈亏',
      dataIndex: 'pnl',
      width: 120,
      align: 'right',
      render: (value: number | null) => <ValueDisplay kind="currency" value={value} />,
    },
    { title: '触发原因', dataIndex: 'reason', width: 230 },
  ];
  const numericField = (key: keyof LateSessionSettings, label: string, min: number, max: number): React.JSX.Element => (
    <Form.Item label={label} key={key}>
      <InputNumber
        aria-label={label}
        min={min}
        max={max}
        value={settings[key] as number}
        onChange={(value) => {
          if (value !== null) update(key, value);
        }}
      />
    </Form.Item>
  );
  const timeField = (
    key: 'entryStart' | 'entryEnd' | 'breakoutStart' | 'breakoutEnd' | 'exitTime',
    label: string,
  ): React.JSX.Element => (
    <Form.Item label={label} key={key}>
      <Input aria-label={label} value={settings[key]} placeholder="HH:mm" onChange={(event) => update(key, event.target.value)} />
    </Form.Item>
  );
  const downloadExample = (): void => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(createLateReplayExample(), null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = '尾盘策略-模拟数据格式示例.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="stock-strategy-manual late-session-strategy">
      <section className="stock-strategy-config ui-panel">
        <div className="stock-strategy-section-heading">
          <div>
            <h2>尾盘放量突破</h2>
            <p>尾盘筛选 → 突破回踩确认 → 次日退出；逐项展示规则依据。</p>
          </div>
          <Tag color="processing">分钟策略 · 研究模式</Tag>
        </div>
        <p className="stock-strategy-caption">
          按截图规则量化：三日放量、MA5 &gt; MA10 &gt; MA20、分时不破 VWAP、强于沪深 300；10 分钟 MA5 指 5 根已完成的 10
          分钟收盘价。
        </p>
        <Form layout="vertical" className="stock-strategy-form" disabled={busy}>
          {numericField('minGain', '涨幅下限（%，含）', 0, 20)}
          {numericField('maxGain', '涨幅上限（%，含）', 0, 20)}
          {numericField('minVolumeRatio', '量比严格大于', 0, 20)}
          {numericField('minTurnover', '换手率大于（%）', 0, 100)}
          {numericField('maxTurnover', '换手率小于（%）', 0, 100)}
          {numericField('minMarketCapYi', '总市值大于（亿元）', 1, 10000)}
          {numericField('maxMarketCapYi', '总市值小于（亿元）', 1, 10000)}
          {numericField('topN', '回放最多持仓数', 1, 10)}
        </Form>
        <details className="stock-strategy-costs">
          <summary>入场窗口、首阳与次日退出参数</summary>
          <Form layout="vertical" className="stock-strategy-form" disabled={busy}>
            {timeField('entryStart', '入场信号开始')}
            {timeField('entryEnd', '入场信号截止')}
            {timeField('breakoutStart', '创新高窗口开始')}
            {timeField('breakoutEnd', '创新高窗口结束')}
            {numericField('pullbackTolerance', '回踩距 VWAP 最大距离（%）', 0.05, 2)}
            <Form.Item label="首阳：昨日收阴/平、今日收阳">
              <Switch checked={settings.firstRed} onChange={(value) => update('firstRed', value)} />
            </Form.Item>
            {timeField('exitTime', '次日最晚退出时间')}
            {numericField('stopLossPercent', '次日止损（%）', 0.1, 20)}
            {numericField('takeProfitPercent', '次日止盈（%）', 0.1, 30)}
            {numericField('trailingPercent', '次日冲高回撤退出（%）', 0.1, 10)}
          </Form>
          <p className="stock-strategy-caption">
            退出参数是可调整的研究假设，截图没有给出精确阈值。普通成交按下一分钟参考价模拟；跌停或无成交时可能无法按时退出。
          </p>
        </details>
        <details className="stock-strategy-costs">
          <summary>回放资金与成本</summary>
          <Form layout="vertical" className="stock-strategy-form" disabled={busy}>
            {numericField('initialCapital', '初始资金（元）', 10000, 100000000)}
            {numericField('commissionBps', '佣金（万分之）', 0, 100)}
            {numericField('minimumCommission', '最低佣金（元）', 0, 100)}
            {numericField('stampDutyBps', '卖出印花税（万分之）', 0, 100)}
            {numericField('slippageBps', '滑点（万分之）', 0, 100)}
          </Form>
        </details>
        <div className="stock-strategy-actions late-session-config-actions">
          <Button icon={<SaveOutlined />} loading={save.isPending} disabled={busy} onClick={() => save.mutate()}>
            保存参数
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              setSettings({ ...DEFAULT_LATE_SESSION_SETTINGS });
              setValidation(null);
            }}
          >
            恢复截图规则
          </Button>
        </div>
        {error ? <Alert showIcon type="error" title="操作未完成" description={error} /> : null}
      </section>
      <Tabs
        items={[
          {
            key: 'scan',
            label: '尾盘规则检查',
            children: (
              <section className="stock-strategy-results ui-panel">
                <div className="stock-strategy-section-heading">
                  <div>
                    <h2>尾盘候选</h2>
                    <p>手动检查指定股票池，展开每行可查看全部规则；不会自动调用付费 AI 平台。</p>
                  </div>
                  <Button
                    type="primary"
                    icon={<ReloadOutlined />}
                    loading={run.isPending}
                    disabled={busy}
                    onClick={() => run.mutate()}
                  >
                    扫描尾盘条件
                  </Button>
                </div>
                <Form layout="vertical" className="stock-strategy-form late-session-pool-form" disabled={busy}>
                  <Form.Item label="股票池">
                    <Select
                      value={pool}
                      onChange={setPool}
                      options={[
                        { value: 'current', label: '沿用已保存的手动策略股票池（含 AI 导入）' },
                        { value: 'personal', label: '我的沪深自选' },
                        { value: 'custom', label: '自定义股票代码' },
                      ]}
                    />
                  </Form.Item>
                </Form>
                {pool === 'custom' ? (
                  <Input.TextArea
                    aria-label="尾盘策略股票代码"
                    value={symbols}
                    disabled={busy}
                    onChange={(event) => setSymbols(event.target.value)}
                    placeholder="600036, 000333，最多 60 只"
                    autoSize={{ minRows: 2, maxRows: 4 }}
                  />
                ) : null}
                {run.isPending ? (
                  <Alert
                    type="info"
                    showIcon
                    title="正在读取报价、分钟线和历史日线"
                    description="每只股票都会检查数据日期与完整性，首次扫描可能需要较长时间。"
                  />
                ) : null}
                {scan ? (
                  <>
                    <div className="stock-strategy-result-context">
                      <Tag color="processing">
                        满足 {scan.rows.filter((row) => row.qualified).length} / 检查 {scan.rows.length} 只
                      </Tag>
                      <span>
                        行情日期 {scan.date} · 扫描于 {new Date(scan.createdAt).toLocaleString('zh-CN')}
                      </span>
                      <label>
                        <Switch size="small" checked={onlyQualified} onChange={setOnlyQualified} /> 仅看满足条件
                      </label>
                    </div>
                    {JSON.stringify(scan.settings) !== JSON.stringify(settings) ? (
                      <Tag color="warning">显示上次参数的扫描结果，修改后请重新扫描</Tag>
                    ) : null}
                    <Table<LateSignal>
                      rowKey="symbol"
                      size="small"
                      columns={columns}
                      dataSource={rows}
                      scroll={{ x: 1240 }}
                      pagination={{ pageSize: 10, showSizeChanger: false }}
                      locale={{ emptyText: '当前没有满足全部条件的股票' }}
                      expandable={{
                        expandedRowRender: (row) => (
                          <div className="late-session-checks">
                            {row.checks.map((check) => (
                              <div key={check.id}>
                                <Tag
                                  color={check.status === 'pass' ? 'success' : check.status === 'missing' ? 'warning' : 'default'}
                                >
                                  {check.status === 'pass' ? '通过' : check.status === 'missing' ? '缺数据' : '未满足'}
                                </Tag>
                                <strong>{check.label}</strong>
                                <span>{check.detail}</span>
                              </div>
                            ))}
                          </div>
                        ),
                      }}
                    />
                    {scan.warnings.map((warning) => (
                      <p className="stock-strategy-caption" key={warning}>
                        {warning}
                      </p>
                    ))}
                  </>
                ) : (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="选择股票池后扫描；未满足的条件也会逐项列出" />
                )}
              </section>
            ),
          },
          {
            key: 'replay',
            label: '分钟回放 / 回测',
            children: (
              <section className="stock-strategy-results ui-panel">
                <div className="stock-strategy-section-heading">
                  <div>
                    <h2>分钟回放</h2>
                    <p>导入完整历史分钟数据，按当时可见信息执行规则。</p>
                  </div>
                  <Button
                    type="primary"
                    icon={<PlayCircleOutlined />}
                    disabled={!initial.dataset || busy}
                    loading={backtest.isPending}
                    onClick={() => backtest.mutate()}
                  >
                    运行回放
                  </Button>
                </div>
                <Alert
                  type="info"
                  showIcon
                  title="日线回测无法检验 14:30 的分时条件"
                  description="需要每个交易日完整的 240 个分钟点、VWAP、前 20 日行情，以及尾盘当时的量比、换手率和市值。当前公开历史分时缺失这些字段时，需通过 JSON 文件补充；不能用今日指标替代。"
                />
                <div className="stock-strategy-actions">
                  <Button
                    icon={<UploadOutlined />}
                    disabled={busy}
                    loading={importData.isPending}
                    onClick={() => fileRef.current?.click()}
                  >
                    导入分钟数据 JSON
                  </Button>
                  <Button icon={<DownloadOutlined />} onClick={downloadExample}>
                    下载格式示例（模拟数据）
                  </Button>
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) importData.mutate(file);
                  }}
                />
                {initial.dataset ? (
                  <p className="stock-strategy-caption">
                    <Tag color={initial.dataset.simulated ? 'warning' : 'processing'}>
                      {initial.dataset.simulated ? '模拟数据' : '用户导入数据'}
                    </Tag>
                    {initial.dataset.source} · {initial.dataset.stocks} 只 · {initial.dataset.sessions} 个交易日 ·{' '}
                    {initial.dataset.startDate} 至 {initial.dataset.endDate}
                  </p>
                ) : null}
                {report ? (
                  <>
                    {JSON.stringify(report.settings) !== JSON.stringify(settings) ? (
                      <Tag color="warning">回放结果使用上次参数，请重新运行以应用修改</Tag>
                    ) : null}
                    <div className="stock-strategy-metrics">
                      {[
                        ['总收益', `${display(report.returnPercent)}%`],
                        ['最大回撤', `${display(report.maxDrawdownPercent)}%`],
                        ['平仓胜率', report.winRatePercent === null ? '暂无平仓' : `${display(report.winRatePercent)}%`],
                        ['期末资产', `¥${display(report.finalEquity)}`],
                      ].map(([label, value]) => (
                        <div className="stock-strategy-metric" key={label}>
                          <span>{label}</span>
                          <strong>{value}</strong>
                        </div>
                      ))}
                    </div>
                    <p className="stock-strategy-caption">
                      平仓 {report.closedTrades} 笔 · 未平仓 {report.openPositions} 只 · 费用 ¥{display(report.fees)} · 未成交尝试{' '}
                      {report.skippedOrders} 次
                    </p>
                    <Table<LateTrade>
                      rowKey={(row) => `${row.date}:${row.time}:${row.symbol}:${row.side}`}
                      size="small"
                      dataSource={report.trades}
                      columns={tradeColumns}
                      scroll={{ x: 1270 }}
                      pagination={{ pageSize: 10, showSizeChanger: false }}
                      locale={{ emptyText: '该区间未产生满足全部条件的成交' }}
                    />
                    {report.warnings.map((warning) => (
                      <p className="stock-strategy-caption" key={warning}>
                        {warning}
                      </p>
                    ))}
                  </>
                ) : (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="导入数据后运行；模拟示例只能用于检查格式与流程" />
                )}
              </section>
            ),
          },
        ]}
      />
    </div>
  );
}
