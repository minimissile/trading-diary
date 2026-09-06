import { systemKindLabels } from '../../../shared/trading-system/automation';
import { useState } from 'react';
import { Alert, App, Button, DatePicker, Empty, Input, Segmented, Select, Skeleton, Space, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ArrowLeftOutlined, PlusOutlined, ReloadOutlined, RobotOutlined } from '@ant-design/icons';
import { useSearchParams } from 'react-router';
import dayjs from 'dayjs';
import { summarizeStrategy } from '../../../shared/trading-system/calculator';
import type { SystemDefinition, SystemFilters, TradingSystem } from '../../../shared/trading-system/types';
import { useAccountsQuery } from '../../lib/queries/useAccountsQuery';
import { SystemEditor } from './SystemEditor';
import { SystemAssignments } from './SystemAssignments';
import { SystemDetail, SystemMetrics, SystemPnl } from './SystemDetail';
import { currentVersion, refreshTradingSystems, statusLabels, useTradingSystems } from './useTradingSystems';
import '../../styles/trading-systems.css';

export default function TradingSystemsPage(): React.JSX.Element {
  const { message } = App.useApp();
  const query = useTradingSystems();
  const { accounts } = useAccountsQuery(true);
  const [params, setParams] = useSearchParams();
  const [filters, setFilters] = useState<SystemFilters>({ currency: 'CNY' });
  const [search, setSearch] = useState(''),
    [status, setStatus] = useState('all');
  const [kind, setKind] = useState('all');
  const [workspace, setWorkspace] = useState('library');
  const [editor, setEditor] = useState<{ system?: TradingSystem; seed?: SystemDefinition } | null>(null);
  const [configuring, setConfiguring] = useState(false);
  const selected = query.data?.systems.find((s) => s.id === params.get('system'));
  const tab = params.get('tab') ?? 'overview';
  const open = (system: TradingSystem, tab = 'overview'): void => {
    setFilters((f) => ({ ...f, versionId: undefined }));
    setParams({ system: system.id, tab });
  };
  const changeStatus = async (system: TradingSystem, next: TradingSystem['status']): Promise<void> => {
    setConfiguring(true);
    try {
      await window.desktop.tradingSystem.configure({ id: system.id, status: next });
      await refreshTradingSystems();
    } catch (e) {
      void message.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setConfiguring(false);
    }
  };
  if (query.isPending)
    return (
      <main className="workspace-page trading-systems-page">
        <h1>交易策略</h1>
        <Skeleton active paragraph={{ rows: 12 }} />
      </main>
    );
  if (query.isError || !query.data)
    return (
      <main className="workspace-page trading-systems-page">
        <h1>交易策略</h1>
        <Alert
          type="error"
          title="交易策略加载失败"
          description={query.error?.message}
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      </main>
    );
  const snapshot = query.data;
  const systems = snapshot.systems.filter(
    (s) =>
      (status === 'all' || s.status === status) &&
      (kind === 'all' || (currentVersion(s).definition.kind ?? 'discretionary') === kind) &&
      `${currentVersion(s).definition.name} ${currentVersion(s).definition.description} ${currentVersion(s).definition.tags.join(' ')}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const stats = summarizeStrategy(
    snapshot.rounds.filter((r) => systems.some((s) => s.id === r.systemId)),
    filters,
  );
  const columns: ColumnsType<TradingSystem> = [
    {
      title: '策略 / 交易系统',
      key: 'name',
      width: 290,
      render: (_, s) => (
        <div>
          <Button type="link" className="system-name-link" onClick={() => open(s)}>
            {currentVersion(s).definition.name}
          </Button>
          <p className="system-list-description">{currentVersion(s).definition.description || '补充交易逻辑与适用条件'}</p>
          <Space wrap>
            <Tag color={currentVersion(s).definition.kind === 'programmatic' ? 'processing' : 'default'}>
              {systemKindLabels[currentVersion(s).definition.kind ?? 'discretionary']}
            </Tag>
            {currentVersion(s).definition.tags.map((t) => (
              <Tag key={t}>{t}</Tag>
            ))}
          </Space>
        </div>
      ),
    },
    {
      title: '状态 / 版本',
      key: 'status',
      width: 130,
      render: (_, s) => (
        <>
          <Tag color={s.status === 'active' ? 'success' : s.status === 'paused' ? 'warning' : 'default'}>
            {statusLabels[s.status]}
          </Tag>
          <div className="ui-cell-secondary">当前 v{currentVersion(s).number}</div>
        </>
      ),
    },
    {
      title: '已结束回合',
      key: 'count',
      align: 'right',
      width: 110,
      render: (_, s) =>
        summarizeStrategy(
          snapshot.rounds.filter((r) => r.systemId === s.id),
          filters,
        ).closedCount,
    },
    {
      title: '胜率',
      key: 'win',
      align: 'right',
      width: 105,
      render: (_, s) => {
        const stat = summarizeStrategy(
          snapshot.rounds.filter((r) => r.systemId === s.id),
          filters,
        );
        return (
          <Button type="link" onClick={() => open(s, 'trades')}>
            {stat.winRate === null ? '—' : `${stat.winRate.toFixed(1)}%`}
          </Button>
        );
      },
    },
    {
      title: `已实现盈亏 · ${filters.currency}`,
      key: 'pnl',
      align: 'right',
      width: 180,
      render: (_, s) => (
        <Button type="link" onClick={() => open(s, 'trades')}>
          <SystemPnl
            value={
              summarizeStrategy(
                snapshot.rounds.filter((r) => r.systemId === s.id),
                filters,
              ).realizedPnl
            }
            currency={filters.currency}
          />
        </Button>
      ),
    },
    {
      title: '最近规则评分',
      key: 'score',
      width: 145,
      render: (_, s) => {
        const report = snapshot.reports.find((r) => r.systemId === s.id && r.versionId === s.currentVersionId);
        const score = report?.evaluation.dimensions.find((d) => d.name === '规则完整度');
        return report ? (
          <>
            <Button type="link" onClick={() => open(s, 'ai')}>
              {score?.score === null ? '证据不足' : (score?.score ?? '查看报告')}
            </Button>
            {report.stale ? <small>数据已变化</small> : null}
          </>
        ) : (
          <span className="system-muted">待评估</span>
        );
      },
    },
    {
      title: '操作',
      key: 'action',
      width: 160,
      render: (_, s) => (
        <Space>
          <Button size="small" onClick={() => setEditor({ system: s })}>
            编辑
          </Button>
          <Button size="small" onClick={() => open(s)}>
            详情
          </Button>
        </Space>
      ),
    },
  ];
  return (
    <main className="workspace-page trading-systems-page">
      <header className="page-header">
        <div>
          <p className="page-kicker">TRADING SYSTEMS</p>
          <h1>{selected ? currentVersion(selected).definition.name : '交易策略'}</h1>
          <p className="page-intro">
            {selected ? '规则、执行与结果，保留每一次迭代的依据。' : '建立自己的交易系统，让每笔买卖有据可查。'}
          </p>
        </div>
        <Space wrap>
          {selected ? (
            <Button
              icon={<ArrowLeftOutlined />}
              onClick={() => {
                setParams({});
                setFilters((f) => ({ ...f, versionId: undefined }));
              }}
            >
              策略库
            </Button>
          ) : null}
          <Button icon={<ReloadOutlined />} loading={query.isFetching} onClick={() => void query.refetch()}>
            刷新
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditor(selected ? { system: selected } : {})}>
            {selected ? '编辑新版本' : '新建策略'}
          </Button>
        </Space>
      </header>
      {selected ? (
        <div className="system-toolbar">
          <Space>
            <Tag>{systemKindLabels[currentVersion(selected).definition.kind ?? 'discretionary']}</Tag>
            <Tag>当前 v{currentVersion(selected).number}</Tag>
            <Select
              aria-label="策略状态"
              value={selected.status}
              disabled={configuring}
              options={Object.entries(statusLabels).map(([value, label]) => ({ value, label }))}
              onChange={(v) => void changeStatus(selected, v)}
            />
          </Space>
          <Button onClick={() => setParams({ system: selected.id, tab: 'automation' })}>
            {currentVersion(selected).definition.kind === 'programmatic' ? '程序化规则与试运行' : 'AI 自动化可行性'}
          </Button>
          <Button icon={<RobotOutlined />} onClick={() => setParams({ system: selected.id, tab: 'ai' })}>
            AI 评估与优化
          </Button>
        </div>
      ) : (
        <Segmented
          value={workspace}
          onChange={setWorkspace}
          options={[
            { value: 'library', label: `策略库 · ${snapshot.systems.length}` },
            { value: 'assignments', label: '成交归属与核对' },
          ]}
        />
      )}
      {workspace === 'assignments' && !selected ? (
        <section className="ui-panel system-main-panel">
          <SystemAssignments snapshot={snapshot} />
        </section>
      ) : (
        <>
          <div className="system-filters">
            <Select
              aria-label="策略统计账户"
              value={filters.accountId ?? 'all'}
              style={{ minWidth: 160 }}
              options={[{ value: 'all', label: '全部账户' }, ...accounts.map((a) => ({ value: a.id, label: a.name }))]}
              onChange={(v) => setFilters((f) => ({ ...f, accountId: v === 'all' ? undefined : v }))}
            />
            <Select
              aria-label="统计币种"
              value={filters.currency}
              options={[
                { value: 'CNY', label: '人民币 CNY' },
                { value: 'HKD', label: '港币 HKD' },
                { value: 'USD', label: '美元 USD' },
              ]}
              onChange={(v) => setFilters((f) => ({ ...f, currency: v }))}
            />
            <DatePicker.RangePicker
              aria-label="平仓日期范围"
              value={filters.from && filters.to ? [dayjs(filters.from), dayjs(filters.to)] : null}
              onChange={(dates) =>
                setFilters((f) => ({ ...f, from: dates?.[0]?.format('YYYY-MM-DD'), to: dates?.[1]?.format('YYYY-MM-DD') }))
              }
            />
            <Select
              aria-label="品种筛选"
              value={filters.kind ?? 'all'}
              style={{ width: 130 }}
              options={[
                { value: 'all', label: '全部品种' },
                { value: 'stock', label: '股票' },
                { value: 'etf', label: 'ETF' },
                { value: 'lof', label: 'LOF' },
                { value: 'otc_fund', label: '场外基金' },
              ]}
              onChange={(v) => setFilters((f) => ({ ...f, kind: v === 'all' ? undefined : v }))}
            />
            <Input
              aria-label="标的筛选"
              placeholder="标的代码"
              value={filters.symbol ?? ''}
              allowClear
              style={{ width: 130 }}
              onChange={(e) => setFilters((f) => ({ ...f, symbol: e.target.value || undefined }))}
            />
            {selected ? (
              <Select
                aria-label="策略版本筛选"
                style={{ minWidth: 150 }}
                value={filters.versionId ?? 'all'}
                options={[
                  { value: 'all', label: '全部版本' },
                  ...selected.versions.map((v) => ({ value: v.id, label: `v${v.number}` })),
                ]}
                onChange={(v) => setFilters((f) => ({ ...f, versionId: v === 'all' ? undefined : v }))}
              />
            ) : null}
          </div>
          {snapshot.issues.length || snapshot.duplicates.length ? (
            <Alert
              type="warning"
              title="存在待核对的成交，统计尚不完整"
              action={
                <Button
                  onClick={() => {
                    setParams({});
                    setWorkspace('assignments');
                  }}
                >
                  处理成交归属
                </Button>
              }
            />
          ) : null}
          {selected ? (
            <section className="ui-panel system-main-panel">
              <SystemDetail
                key={selected.id}
                system={selected}
                snapshot={snapshot}
                filters={filters}
                tab={tab}
                onTab={(tab) => setParams({ system: selected.id, tab })}
                onOptimize={(seed) => setEditor({ system: selected, seed })}
                onUpgrade={(seed) => setEditor({ seed })}
              />
            </section>
          ) : (
            <>
              <Segmented
                aria-label="策略分类"
                value={kind}
                onChange={setKind}
                options={[
                  { value: 'all', label: '全部策略' },
                  ...Object.entries(systemKindLabels).map(([value, label]) => ({
                    value,
                    label: `${label} · ${snapshot.systems.filter((s) => (currentVersion(s).definition.kind ?? 'discretionary') === value).length}`,
                  })),
                ]}
              />
              <SystemMetrics stats={stats} currency={filters.currency} />
              <section className="ui-panel system-main-panel">
                <div className="system-toolbar">
                  <Segmented
                    value={status}
                    onChange={setStatus}
                    options={[
                      { value: 'all', label: '全部' },
                      ...Object.entries(statusLabels).map(([value, label]) => ({ value, label })),
                    ]}
                  />
                  <Input.Search
                    aria-label="搜索策略"
                    style={{ width: 250 }}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="搜索策略名称或标签"
                    allowClear
                  />
                </div>
                {!snapshot.systems.length ? (
                  <div className="system-empty">
                    <Empty description="创建第一套交易策略">
                      <p>整理入场、仓位、出场与执行纪律，再把真实成交关联进来。</p>
                      <Button type="primary" onClick={() => setEditor({})}>
                        手动创建 / AI 起草
                      </Button>
                    </Empty>
                  </div>
                ) : (
                  <Table
                    rowKey="id"
                    size="small"
                    columns={columns}
                    dataSource={systems}
                    scroll={{ x: 1120 }}
                    pagination={{ pageSize: 12 }}
                  />
                )}
              </section>
            </>
          )}
        </>
      )}
      {editor ? (
        <SystemEditor
          key={editor.system?.currentVersionId ?? 'new'}
          {...editor}
          onClose={() => setEditor(null)}
          onSaved={(s) => {
            setEditor(null);
            open(s);
          }}
        />
      ) : null}
    </main>
  );
}
