import { useEffect, useRef } from 'react';
import '../../styles/trading-systems.css';
import { Alert, Button, Collapse, Input, InputNumber, Select, Space, Tag } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import type { StrategyAllocationInput } from '../../../shared/trading-system/types';
import { emptyAllocation } from '../../../shared/trading-system/calculator';
import { useTradingSystems, versionOptions } from './useTradingSystems';

export function SystemVersionSelect({
  value,
  onChange,
  includeHistory = false,
  onReady,
}: {
  value?: string | null;
  onChange?: (id: string | null) => void;
  includeHistory?: boolean;
  onReady?: (ready: boolean) => void;
}): React.JSX.Element {
  const query = useTradingSystems();
  useEffect(() => {
    onReady?.(query.isSuccess);
  }, [query.isSuccess, onReady]);
  if (query.isError)
    return <Alert type="error" title="策略加载失败" action={<Button onClick={() => void query.refetch()}>重试</Button>} />;
  return (
    <Select
      aria-label="关联交易策略"
      loading={query.isPending}
      disabled={!query.isSuccess}
      value={value ?? undefined}
      allowClear
      showSearch
      optionFilterProp="label"
      placeholder="选择交易策略（可选）"
      style={{ minWidth: 220 }}
      options={versionOptions(query.data?.systems ?? [], includeHistory)}
      onChange={(v) => onChange?.(v ?? null)}
    />
  );
}

export function StrategyAllocationField({
  value,
  onChange,
  quantity,
  editingTradeId,
  onReady,
  accountId,
  symbol,
  side,
  venue,
  tradeAt,
}: {
  value?: StrategyAllocationInput[];
  onChange?: (value: StrategyAllocationInput[]) => void;
  quantity?: number;
  editingTradeId?: string;
  onReady?: (ready: boolean) => void;
  accountId?: string;
  symbol?: string;
  side?: string;
  venue?: string;
  tradeAt?: string;
}): React.JSX.Element {
  const query = useTradingSystems();
  const initialized = useRef(false);
  const lastContext = useRef('');
  const total = quantity ?? 0;
  useEffect(() => {
    onReady?.(query.isSuccess);
  }, [query.isSuccess, onReady]);
  useEffect(() => {
    if (!query.data || initialized.current || !editingTradeId) return;
    initialized.current = true;
    if (value === undefined) onChange?.(query.data.allocations.filter((a) => a.tradeId === editingTradeId));
  }, [query.data, editingTradeId, onChange, value]);
  useEffect(() => {
    if (!query.data || editingTradeId || !accountId || !symbol) return;
    const context = JSON.stringify([accountId, symbol, venue, side]);
    if (lastContext.current === context) return;
    lastContext.current = context;
    if (side === 'sell') {
      const open = query.data.rounds.filter(
        (r) =>
          !r.closedAt &&
          r.accountId === accountId &&
          r.symbol === symbol &&
          (!venue || r.venue === venue) &&
          (!tradeAt || Date.parse(r.openedAt) <= Date.parse(tradeAt)),
      );
      if (open.length === 1 && open[0]!.versionId) onChange?.([emptyAllocation(total || 1, open[0]!.versionId)]);
      else onChange?.([]);
    }
  }, [accountId, symbol, venue, side, editingTradeId, query.data, onChange, total, tradeAt, value]);
  useEffect(() => {
    const original = editingTradeId ? query.data?.trades.find((t) => t.id === editingTradeId) : undefined;
    if (original && original.quantity === total) return;
    if (value?.length === 1 && total > 0 && value[0]!.quantity !== total) onChange?.([{ ...value[0]!, quantity: total }]);
  }, [total, value, onChange, editingTradeId, query.data]);
  if (query.isError)
    return (
      <Alert
        type="error"
        title="策略加载失败，重试后可保存"
        action={<Button onClick={() => void query.refetch()}>重试</Button>}
      />
    );
  if (query.isPending) return <Select loading disabled placeholder="读取策略与成交归属…" />;
  const versions = query.data.systems.flatMap((s) => s.versions);
  const options = [{ value: '', label: '未关联策略' }, ...versionOptions(query.data.systems)];
  const parts = value ?? [];
  const update = (index: number, input: Partial<StrategyAllocationInput>): void =>
    onChange?.(parts.map((p, i) => (i === index ? { ...p, ...input } : p)));
  const selectVersion = (index: number, id: string): void => {
    const version = versions.find((v) => v.id === id);
    const data = {
      versionId: id || null,
      checks: [
        ...(version?.definition.checklist ?? []),
        ...(version?.definition.referencedRules.map((r) => r.content) ?? []),
      ].map((rule) => ({ rule, outcome: 'unknown' as const })),
    };
    if (!parts.length) onChange?.([{ ...emptyAllocation(total || 1), ...data }]);
    else update(index, data);
  };
  return (
    <div className="system-allocation-field">
      {!parts.length ? (
        <Select
          aria-label="成交所属策略"
          value=""
          options={options}
          showSearch
          optionFilterProp="label"
          onChange={(v) => selectVersion(0, v)}
        />
      ) : null}
      {parts.map((part, index) => (
        <div className="system-allocation-part" key={index}>
          <Space wrap>
            <Select
              aria-label={`第${index + 1}份策略`}
              value={part.versionId ?? ''}
              options={options}
              showSearch
              optionFilterProp="label"
              style={{ minWidth: 230 }}
              onChange={(v) => selectVersion(index, v)}
            />
            {parts.length > 1 ? (
              <InputNumber
                aria-label={`第${index + 1}份数量`}
                min={0.0001}
                precision={4}
                value={part.quantity}
                onChange={(v) => update(index, { quantity: v ?? 0 })}
              />
            ) : (
              <Tag>数量 {total || part.quantity}</Tag>
            )}
            <Button
              aria-label={`移除第${index + 1}份策略`}
              icon={<DeleteOutlined />}
              onClick={() => onChange?.(parts.filter((_, i) => i !== index))}
            />
          </Space>
          <Collapse
            size="small"
            items={[
              {
                key: 'evidence',
                label: '下单依据与规则检查',
                children: (
                  <Space orientation="vertical" style={{ width: '100%' }}>
                    <Input.TextArea
                      aria-label="下单依据"
                      rows={2}
                      value={part.rationale}
                      placeholder="这次触发了什么条件？"
                      onChange={(e) => update(index, { rationale: e.target.value })}
                      maxLength={2000}
                    />
                    {side === 'sell' ? (
                      <Select
                        aria-label="退出原因"
                        value={part.exitReason || undefined}
                        placeholder="退出原因"
                        allowClear
                        options={['止盈', '止损', '移动止损', '时间止损', '主动减仓', '策略失效', '其他'].map((v) => ({
                          value: v,
                          label: v,
                        }))}
                        onChange={(v) => update(index, { exitReason: v ?? '' })}
                      />
                    ) : null}
                    <Select
                      mode="tags"
                      aria-label="成交辅助标签"
                      value={part.tags}
                      style={{ width: '100%' }}
                      placeholder="辅助标签"
                      onChange={(v) => update(index, { tags: v })}
                    />
                    {part.checks.map((check, j) => (
                      <div className="system-check" key={j}>
                        <span>{check.rule}</span>
                        <Select
                          aria-label={check.rule}
                          value={check.outcome}
                          options={[
                            { value: 'unknown', label: '未确认' },
                            { value: 'passed', label: '符合' },
                            { value: 'failed', label: '偏离' },
                          ]}
                          onChange={(outcome) =>
                            update(index, { checks: part.checks.map((c, k) => (j === k ? { ...c, outcome } : c)) })
                          }
                        />
                      </div>
                    ))}
                  </Space>
                ),
              },
            ]}
          />
        </div>
      ))}
      <Button
        size="small"
        icon={<PlusOutlined />}
        onClick={() =>
          onChange?.(
            parts.length
              ? [...parts, emptyAllocation(Math.max(0.0001, total - parts.reduce((n, p) => n + p.quantity, 0)))]
              : [emptyAllocation(total || 1)],
          )
        }
      >
        拆分策略归属
      </Button>
      {parts.length > 1 ? (
        <small>
          已分配 {parts.reduce((n, p) => n + p.quantity, 0)} / {total}；剩余数量保留为未关联策略。
        </small>
      ) : null}
    </div>
  );
}
