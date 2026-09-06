import { useMemo, useState } from 'react';
import { Alert, App, Button, Input, Modal, Segmented, Select, Space, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type {
  StrategyAllocation,
  StrategyAllocationInput,
  StrategyTrade,
  SystemSnapshot,
} from '../../../shared/trading-system/types';
import { emptyAllocation } from '../../../shared/trading-system/calculator';
import { StrategyAllocationField } from './StrategyAllocationField';
import { refreshTradingSystems, versionOptions } from './useTradingSystems';
import { formatDateTime } from '../../lib/trading-format';
import { ValueDisplay } from '../../components/trading/ValueDisplay';

export function SystemAssignments({ snapshot }: { snapshot: SystemSnapshot }): React.JSX.Element {
  const { message } = App.useApp();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('unassigned');
  const [selected, setSelected] = useState<string[]>([]);
  const [version, setVersion] = useState<string | null>(null);
  const [editing, setEditing] = useState<StrategyTrade | null>(null);
  const [parts, setParts] = useState<StrategyAllocationInput[]>([]);
  const [reason, setReason] = useState('补充历史交易的策略归属');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<Array<{ tradeId: string; versionId: string | null; reason: string }> | null>(null);
  const assignments = useMemo(() => {
    const map = new Map<string, StrategyAllocation[]>();
    for (const a of snapshot.allocations) map.set(a.tradeId, [...(map.get(a.tradeId) ?? []), a]);
    return map;
  }, [snapshot.allocations]);
  const versions = snapshot.systems.flatMap((s) => s.versions);
  const complete = (t: StrategyTrade): boolean =>
    Math.abs((assignments.get(t.id) ?? []).filter((a) => a.versionId).reduce((n, a) => n + a.quantity, 0) - t.quantity) < 0.00005;
  const trades = snapshot.trades.filter(
    (t) =>
      (filter === 'all' || (filter === 'unassigned' ? !complete(t) : snapshot.issues.some((i) => i.tradeId === t.id))) &&
      `${t.symbol} ${t.note} ${t.accountId}`.toLowerCase().includes(search.toLowerCase()),
  );
  const act = async (work: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await refreshTradingSystems();
      void message.success('策略归属已更新');
      setSelected([]);
      setEditing(null);
      setCandidates(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };
  const batch = (): void => {
    if (!selected.length) return;
    void act(() =>
      window.desktop.tradingSystem.assign({
        reason,
        items: snapshot.trades
          .filter((t) => selected.includes(t.id))
          .map((t) => ({
            tradeId: t.id,
            allocations: version
              ? [
                  {
                    ...emptyAllocation(t.quantity, version),
                    checks: (versions.find((v) => v.id === version)?.definition.checklist ?? []).map((rule) => ({
                      rule,
                      outcome: 'unknown' as const,
                    })),
                  },
                ]
              : [],
          })),
      }),
    );
  };
  const suggest = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      setCandidates(await window.desktop.tradingSystem.suggestAssignments({ tradeIds: selected }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'AI 匹配失败');
    } finally {
      setBusy(false);
    }
  };
  const columns: ColumnsType<StrategyTrade> = [
    { title: '成交时间', dataIndex: 'tradeAt', width: 168, render: (v: string) => formatDateTime(v) },
    {
      title: '标的 / 来源',
      key: 'symbol',
      width: 145,
      render: (_, t) => (
        <>
          <strong>{t.symbol}</strong>
          <div className="ui-cell-secondary">
            {t.venue} · {t.sourceTable === 'ledger' ? '持仓流水' : '交易回合'}
          </div>
        </>
      ),
    },
    {
      title: '方向',
      dataIndex: 'side',
      width: 80,
      render: (v: string) => <Tag>{v === 'sell' ? '卖出' : v === 'buy' ? '买入' : '红利再投'}</Tag>,
    },
    { title: '数量', dataIndex: 'quantity', align: 'right', width: 110 },
    {
      title: '价格',
      dataIndex: 'price',
      align: 'right',
      width: 110,
      render: (v: number) => <ValueDisplay kind="price" value={v} />,
    },
    {
      title: '策略归属',
      key: 'strategy',
      render: (_, t) => (
        <Space wrap>
          {(assignments.get(t.id) ?? [])
            .filter((a) => a.versionId)
            .map((a) => {
              const v = versions.find((v) => v.id === a.versionId);
              return (
                <Tag key={a.id}>
                  {v?.definition.name} v{v?.number} · {a.quantity}
                </Tag>
              );
            })}
          {!complete(t) ? <Tag color="warning">未完整关联</Tag> : null}
        </Space>
      ),
    },
    {
      title: '操作',
      key: 'action',
      width: 100,
      render: (_, t) => (
        <Button
          size="small"
          onClick={() => {
            setEditing(t);
            setParts((assignments.get(t.id) ?? []).map((a) => ({ ...a })));
            setError(null);
          }}
        >
          分配 / 编辑
        </Button>
      ),
    },
  ];
  return (
    <section className="system-assignments">
      <p className="system-muted">关联历史交易时，一起选择同一轮买入和卖出。补充归属只改变策略统计，保留原始成交金额。</p>
      {error ? <Alert type="error" showIcon title={error} /> : null}
      {snapshot.duplicates.length ? (
        <Alert
          type="warning"
          title={`${snapshot.duplicates.length} 组疑似重复成交待核对，暂不计入策略统计`}
          description={
            <Space orientation="vertical">
              {snapshot.duplicates.map((d) => (
                <Space key={d.ledgerId + d.executionId} wrap>
                  <span>
                    {d.symbol} · {formatDateTime(d.tradeAt)}
                  </span>
                  <Button
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      void act(() =>
                        window.desktop.tradingSystem.resolveDuplicate({
                          ledgerId: d.ledgerId,
                          executionId: d.executionId,
                          sameTrade: true,
                        }),
                      )
                    }
                  >
                    同一笔，合并归属
                  </Button>
                  <Button
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      void act(() =>
                        window.desktop.tradingSystem.resolveDuplicate({
                          ledgerId: d.ledgerId,
                          executionId: d.executionId,
                          sameTrade: false,
                        }),
                      )
                    }
                  >
                    确实是两笔
                  </Button>
                </Space>
              ))}
            </Space>
          }
        />
      ) : null}
      {snapshot.issues.length ? (
        <Alert
          type="warning"
          title={`${snapshot.issues.length} 笔成交归属需要修正`}
          description={snapshot.issues.slice(0, 3).map((i) => (
            <div key={i.tradeId + i.message}>
              {snapshot.trades.find((t) => t.id === i.tradeId)?.symbol}：{i.message}
            </div>
          ))}
        />
      ) : null}
      <div className="system-toolbar">
        <Segmented
          value={filter}
          onChange={(v) => {
            setFilter(v);
            setSelected([]);
          }}
          options={[
            { value: 'unassigned', label: '未完整关联' },
            { value: 'all', label: '全部成交' },
            { value: 'issues', label: '待修正' },
          ]}
        />
        <Input.Search
          aria-label="搜索成交"
          placeholder="搜索标的、账户或备注"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setSelected([]);
          }}
          allowClear
          style={{ width: 260 }}
        />
      </div>
      {selected.length ? (
        <div className="system-batch">
          <strong>已选 {selected.length} 笔</strong>
          <Select
            aria-label="批量指定策略"
            style={{ minWidth: 250 }}
            value={version ?? ''}
            options={[{ value: '', label: '清除策略归属' }, ...versionOptions(snapshot.systems)]}
            onChange={(v) => setVersion(v || null)}
          />
          <Input
            aria-label="归属修改原因"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="修改原因"
            style={{ width: 240 }}
          />
          <Button type="primary" loading={busy} disabled={!reason.trim()} onClick={batch}>
            应用到已选成交
          </Button>
          <Button disabled={busy || selected.length > 100} onClick={() => void suggest()}>
            AI 建议归属
          </Button>
        </div>
      ) : null}
      <Table<StrategyTrade>
        rowKey="id"
        size="small"
        columns={columns}
        dataSource={trades}
        scroll={{ x: 1000 }}
        pagination={{ pageSize: 15, showSizeChanger: true }}
        rowSelection={{ selectedRowKeys: selected, onChange: (keys) => setSelected(keys.map(String)) }}
        locale={{ emptyText: '暂无符合条件的成交' }}
      />
      {editing ? (
        <Modal
          open
          title={`${editing.symbol} · ${editing.side === 'sell' ? '卖出' : '买入'}策略归属`}
          width={720}
          maskClosable={false}
          onCancel={() => setEditing(null)}
          confirmLoading={busy}
          onOk={() =>
            void act(() => window.desktop.tradingSystem.assign({ reason, items: [{ tradeId: editing.id, allocations: parts }] }))
          }
          okButtonProps={{ disabled: !reason.trim() }}
        >
          {error ? <Alert type="error" title={error} /> : null}
          <StrategyAllocationField
            value={parts}
            onChange={setParts}
            quantity={editing.quantity}
            editingTradeId={editing.id}
            side={editing.side}
          />
          <Input aria-label="修改原因" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="修改原因" />
        </Modal>
      ) : null}
      {candidates ? (
        <Modal
          open
          title="确认 AI 归属候选"
          width={850}
          maskClosable={false}
          onCancel={() => setCandidates(null)}
          confirmLoading={busy}
          okText="应用已确认候选"
          okButtonProps={{ disabled: !candidates.some((c) => c.versionId) }}
          onOk={() =>
            void act(() =>
              window.desktop.tradingSystem.assign({
                reason: '确认 AI 归属候选',
                items: candidates
                  .filter((c) => c.versionId)
                  .map((c) => ({
                    tradeId: c.tradeId,
                    allocations: [
                      {
                        ...emptyAllocation(snapshot.trades.find((t) => t.id === c.tradeId)!.quantity, c.versionId),
                        rationale: `事后归类：${c.reason}`,
                      },
                    ],
                  })),
              }),
            )
          }
        >
          {error ? <Alert type="error" title={error} /> : null}
          <p>候选仅作为事后分类参考；缺少下单理由时保留未关联。</p>
          {candidates.map((c, i) => (
            <div className="system-ai-candidate" key={c.tradeId}>
              <strong>
                {snapshot.trades.find((t) => t.id === c.tradeId)?.symbol} ·{' '}
                {snapshot.trades.find((t) => t.id === c.tradeId)?.side === 'sell' ? '卖出' : '买入'}
              </strong>
              <p>{c.reason}</p>
              <Select
                value={c.versionId ?? ''}
                options={[{ value: '', label: '不采纳' }, ...versionOptions(snapshot.systems)]}
                style={{ width: '100%' }}
                onChange={(id) => setCandidates(candidates.map((x, j) => (j === i ? { ...x, versionId: id || null } : x)))}
              />
            </div>
          ))}
        </Modal>
      ) : null}
    </section>
  );
}
