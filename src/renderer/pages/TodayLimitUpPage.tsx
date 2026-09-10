import { BarChartOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Empty, Input, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useEffect, useState, type Key } from 'react';
import { useNavigate } from 'react-router';
import { chinaDate, type LimitUpStock } from '../../shared/market/limit-up';
import { ChartLink } from '../components/chart/ChartLink';
import { routePaths, buildChartWorkspacePath } from '../router/paths';
import { createChartSession } from '../lib/chart/chart-session';
import '../styles/today-limit-up.css';

const decimal = (value: number | null) => (value === null ? '—' : value.toFixed(2));
const money = (value: number | null) =>
  value === null ? '—' : value >= 1e8 ? `${(value / 1e8).toFixed(2)} 亿` : `${(value / 1e4).toFixed(2)} 万`;

export function TodayLimitUpPage(): React.JSX.Element {
  const navigate = useNavigate();
  const [date, setDate] = useState(() => chinaDate());
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState<{ date?: string; keys: Key[] }>({ keys: [] });
  useEffect(() => {
    const timer = setInterval(() => setDate(chinaDate()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const query = useQuery({
    queryKey: ['market', 'today-limit-up', date],
    queryFn: () => window.desktop.market.todayLimitUp(),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const snapshot = query.data?.requestedDate === date ? query.data : undefined;
  const items = snapshot?.items ?? [];
  const keyword = search.trim().toLowerCase();
  const filtered = items.filter((item) => `${item.symbol} ${item.name} ${item.industry}`.toLowerCase().includes(keyword));
  const chartItems = filtered.map((item) => ({ symbol: item.symbol, name: item.name, kind: 'stock' as const }));
  const selectedKeys =
    selection.date === snapshot?.date ? selection.keys.filter((key) => filtered.some((item) => item.symbol === key)) : [];
  const openCharts = () => {
    const batch = selectedKeys.length ? chartItems.filter((item) => selectedKeys.includes(item.symbol)) : chartItems;
    if (!batch[0]) return;
    const session = createChartSession({
      title: `涨停股票 · ${snapshot?.date ?? date}`,
      items: batch,
      selectedSymbol: batch[0].symbol,
      returnTo: routePaths.todayLimitUp,
    });
    if (session) void navigate(buildChartWorkspacePath(session.id, session.selectedSymbol));
  };
  const columns: ColumnsType<LimitUpStock> = [
    {
      title: '股票',
      key: 'stock',
      width: 160,
      fixed: 'left',
      render: (_, item) => (
        <ChartLink symbol={item.symbol} items={chartItems} title={`涨停股票 · ${snapshot?.date ?? date}`}>
          <strong>{item.name}</strong>
          <span className="ui-cell-secondary">{item.symbol}</span>
        </ChartLink>
      ),
    },
    { title: '最新价', dataIndex: 'price', align: 'right', width: 100, render: decimal },
    {
      title: '涨幅',
      dataIndex: 'changePercent',
      align: 'right',
      width: 100,
      render: (value: number | null) => <span className="limit-up-gain">{value === null ? '—' : `+${value.toFixed(2)}%`}</span>,
    },
    {
      title: '连板',
      dataIndex: 'boards',
      width: 90,
      sorter: (a, b) => (a.boards ?? 0) - (b.boards ?? 0),
      render: (value: number | null) => (
        <Tag color={value !== null && value > 1 ? 'warning' : undefined}>
          {value === null ? '—' : value <= 1 ? '首板' : `${value} 连板`}
        </Tag>
      ),
    },
    { title: '首次封板', dataIndex: 'firstTime', width: 110, sorter: (a, b) => a.firstTime.localeCompare(b.firstTime) },
    { title: '最后封板', dataIndex: 'lastTime', width: 110 },
    { title: '炸板次数', dataIndex: 'breaks', align: 'right', width: 95, render: (value: number | null) => value ?? '—' },
    {
      title: '封板资金',
      dataIndex: 'sealedAmount',
      align: 'right',
      width: 120,
      sorter: (a, b) => (a.sealedAmount ?? 0) - (b.sealedAmount ?? 0),
      render: money,
    },
    { title: '成交额', dataIndex: 'amount', align: 'right', width: 120, render: money },
    {
      title: '换手率',
      dataIndex: 'turnoverRate',
      align: 'right',
      width: 100,
      render: (value: number | null) => (value === null ? '—' : `${decimal(value)}%`),
    },
    { title: '行业', dataIndex: 'industry', width: 120 },
  ];
  const ready = snapshot?.status === 'ready';
  return (
    <main className="today-limit-up-page">
      <header className="limit-up-header">
        <div>
          <h1>今日涨停</h1>
          <p>
            {snapshot?.date ?? date} ·{' '}
            {snapshot && snapshot.date !== date
              ? '最近交易日涨停池，今日数据发布后自动切换。'
              : '当前涨停池，盘中自动更新；已炸板离池股票不列入。'}
          </p>
        </div>
        <Button icon={<ReloadOutlined />} loading={query.isFetching} onClick={() => void query.refetch()}>
          刷新
        </Button>
      </header>
      <section className="limit-up-metrics" aria-label="涨停概览">
        <div>
          <span>涨停家数</span>
          <strong>{ready ? items.length : '—'}</strong>
        </div>
        <div>
          <span>连板股票</span>
          <strong>{ready ? items.filter((item) => (item.boards ?? 0) > 1).length : '—'}</strong>
        </div>
        <div>
          <span>最高连板</span>
          <strong>{ready ? Math.max(0, ...items.map((item) => item.boards ?? 0)) : '—'}</strong>
        </div>
      </section>
      {query.isError && (
        <Alert
          showIcon
          type="error"
          title="涨停数据加载失败"
          description={`${query.error instanceof Error ? query.error.message : '请稍后重试'}${snapshot ? '；下方保留上次成功获取的数据。' : ''}`}
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      )}
      {snapshot?.status === 'waiting' && (
        <Alert showIcon type="info" title="暂未取得近期涨停池" description="今日及近期交易日暂无可用数据，页面将自动重试。" />
      )}
      <section className="limit-up-list ui-panel">
        <div className="limit-up-list-toolbar">
          <div>
            <strong>涨停股票 {ready ? `· ${filtered.length}` : ''}</strong>
            <p>
              每 30 秒刷新 ·{' '}
              {snapshot
                ? `获取时间 ${new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(snapshot.fetchedAt))}`
                : '等待数据'}
            </p>
          </div>
          <div className="limit-up-list-actions">
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder="搜索名称、代码或行业"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Button type="primary" icon={<BarChartOutlined />} disabled={!chartItems.length} onClick={openCharts}>
              {selectedKeys.length ? `查看选中图表 (${selectedKeys.length})` : `批量查看图表 (${chartItems.length})`}
            </Button>
          </div>
        </div>
        <Table
          rowKey="symbol"
          size="small"
          columns={columns}
          dataSource={filtered}
          rowSelection={{ selectedRowKeys: selectedKeys, onChange: (keys) => setSelection({ date: snapshot?.date, keys }) }}
          loading={query.isPending}
          scroll={{ x: 1225 }}
          pagination={false}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={!ready ? '暂无可展示的数据' : keyword ? '没有匹配的涨停股票' : '当前涨停池暂无股票'}
              />
            ),
          }}
        />
        <p className="limit-up-source">
          来源：东方财富涨停专题。该源不含
          ST、科创板及未开板连续一字新股，非全市场完整统计；盘中数据可能延迟。点击股票名称可查看图表。
        </p>
      </section>
    </main>
  );
}
