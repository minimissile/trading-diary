import { Alert, Button, Form, InputNumber, Select, Space } from 'antd';
import {
  conditionLabel,
  metricLabels,
  operatorLabels,
  type ProgramCondition,
  type SystemProgram,
} from '../../../shared/trading-system/automation';

const metricOptions = Object.entries(metricLabels).map(([value, label]) => ({ value, label }));
export const emptyProgram = (): SystemProgram => ({
  schemaVersion: 1,
  timeframe: '1d',
  entry: [],
  exit: [],
  maxPositionPct: 0,
  stopLossPct: 0,
  takeProfitPct: 0,
});
export function ProgramEditor({
  program,
  onChange,
}: {
  program: SystemProgram;
  onChange: (v: SystemProgram) => void;
}): React.JSX.Element {
  const updateCondition = (group: 'entry' | 'exit', index: number, value: ProgramCondition): void =>
    onChange({ ...program, [group]: program[group].map((c, i) => (i === index ? value : c)) });
  return (
    <div className="system-stack">
      <Alert
        type="info"
        showIcon
        title="程序化规则 · 日线收盘信号"
        description="仅做多、空仓入场，各组条件全部成立才触发；不加仓，止损止盈优先。试运行使用手动指标快照，尚未连接行情调度或自动下单。"
      />
      {(['entry', 'exit'] as const).map((group) => (
        <div className="system-rule-block" key={group}>
          <h3>{group === 'entry' ? '入场条件' : '出场条件'} · 全部满足</h3>
          {program[group].map((condition, index) => (
            <div className="system-program-condition" key={index}>
              <Select
                aria-label={`${group}指标${index + 1}`}
                value={condition.metric}
                options={metricOptions}
                onChange={(metric) => updateCondition(group, index, { ...condition, metric })}
              />
              <Select
                aria-label={`${group}比较${index + 1}`}
                value={condition.operator}
                options={Object.entries(operatorLabels).map(([value, label]) => ({ value, label }))}
                onChange={(operator) => updateCondition(group, index, { ...condition, operator })}
              />
              <Select
                aria-label={`${group}目标类型${index + 1}`}
                value={condition.target.type}
                options={[
                  { value: 'number', label: '数值' },
                  { value: 'metric', label: '指标' },
                ]}
                onChange={(type) =>
                  updateCondition(group, index, {
                    ...condition,
                    target: type === 'metric' ? { type, metric: 'ma20' } : { type: 'number', value: 0 },
                  })
                }
              />
              {condition.target.type === 'number' ? (
                <InputNumber
                  aria-label={`${group}阈值${index + 1}`}
                  value={condition.target.value}
                  onChange={(value) =>
                    updateCondition(group, index, { ...condition, target: { type: 'number', value: value ?? 0 } })
                  }
                />
              ) : (
                <Select
                  aria-label={`${group}目标指标${index + 1}`}
                  value={condition.target.metric}
                  options={metricOptions}
                  onChange={(metric) => updateCondition(group, index, { ...condition, target: { type: 'metric', metric } })}
                />
              )}
              <Button
                aria-label={`移除${conditionLabel(condition)}`}
                onClick={() => onChange({ ...program, [group]: program[group].filter((_, i) => i !== index) })}
              >
                移除
              </Button>
            </div>
          ))}
          <Button
            disabled={program[group].length >= 20}
            onClick={() =>
              onChange({
                ...program,
                [group]: [
                  ...program[group],
                  { metric: 'close', operator: group === 'entry' ? 'gt' : 'lt', target: { type: 'metric', metric: 'ma20' } },
                ],
              })
            }
          >
            添加{group === 'entry' ? '入场' : '出场'}条件
          </Button>
        </div>
      ))}
      <Space wrap align="start">
        {(
          [
            ['maxPositionPct', '最大仓位 %', 100],
            ['stopLossPct', '止损幅度 %', 100],
            ['takeProfitPct', '止盈幅度 %', 10000],
          ] as const
        ).map(([key, label, max]) => (
          <Form.Item label={label} required key={key}>
            <InputNumber
              aria-label={label}
              value={program[key] || null}
              min={0.01}
              max={max}
              placeholder="填写阈值"
              onChange={(value) => onChange({ ...program, [key]: value ?? 0 })}
            />
          </Form.Item>
        ))}
      </Space>
    </div>
  );
}
