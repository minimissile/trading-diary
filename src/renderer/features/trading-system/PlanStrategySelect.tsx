import { Alert, Button, Select, Space, Tag } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useTradingSystems } from './useTradingSystems';
export function PlanStrategySelect({
  value,
  onChange,
  onVersion,
}: {
  value?: string | null;
  onChange?: (id: string | null) => void;
  onVersion?: (versionId: string | null) => void;
}): React.JSX.Element {
  const plans = useQuery({ queryKey: ['plans', 'strategy-selector'], queryFn: () => window.desktop.plans.list() });
  const systems = useTradingSystems();
  const selected = plans.data?.find((p) => p.id === value);
  const version = systems.data?.systems.flatMap((s) => s.versions).find((v) => v.id === selected?.strategyVersionId);
  if (plans.isError)
    return <Alert type="error" title="计划加载失败" action={<Button onClick={() => void plans.refetch()}>重试</Button>} />;
  return (
    <Space orientation="vertical" style={{ width: '100%' }}>
      <Select
        aria-label="关联交易计划"
        style={{ width: '100%' }}
        allowClear
        showSearch
        optionFilterProp="label"
        loading={plans.isPending}
        value={value ?? undefined}
        options={plans.data?.map((p) => ({ value: p.id, label: `${p.symbol} · ${p.name}` }))}
        placeholder="选择对应标的的交易计划（可选）"
        onChange={(id) => {
          onChange?.(id ?? null);
          onVersion?.(plans.data?.find((p) => p.id === id)?.strategyVersionId ?? null);
        }}
      />
      {version ? (
        <Tag>
          未单独指定策略时，自动带入 {version.definition.name} · v{version.number}；已有持仓沿用原版本。
        </Tag>
      ) : null}
    </Space>
  );
}
