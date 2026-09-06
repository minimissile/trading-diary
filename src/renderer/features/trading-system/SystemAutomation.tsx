import { useState } from 'react';
import { Alert, Button, Collapse, Empty, Form, InputNumber, Space, Table, Tag } from 'antd';
import { RobotOutlined } from '@ant-design/icons';
import {
  conditionLabel,
  metricLabels,
  runSystemProgram,
  verdictLabels,
  type ProgramMetric,
  type ProgramResult,
  type ProgramSnapshot,
  type SystemAutomationReport,
  type SystemProgram,
} from '../../../shared/trading-system/automation';
import type { SystemDefinition, TradingSystemVersion } from '../../../shared/trading-system/types';
import { formatDateTime } from '../../lib/trading-format';
import { refreshTradingSystems } from './useTradingSystems';

function ProgramTrial({ program }: { program: SystemProgram }): React.JSX.Element {
  const [values, setValues] = useState<Partial<ProgramSnapshot>>({});
  const [result, setResult] = useState<ProgramResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const metrics = [
    ...new Set<ProgramMetric>([
      'positionPct',
      'pnlPct',
      ...[...program.entry, ...program.exit].flatMap((c) => [c.metric, ...(c.target.type === 'metric' ? [c.target.metric] : [])]),
    ]),
  ];
  return (
    <div className="system-stack">
      <Alert
        type="info"
        showIcon
        title="规则试运行"
        description="填写同一标的、同一已完成交易日的指标快照。以下结果仅为信号判断，不是回测，也不会下单。"
      />
      <div className="system-rule-grid">
        {(['entry', 'exit'] as const).map((group) => (
          <div className="system-rule-block" key={group}>
            <h3>{group === 'entry' ? '入场' : '出场'} · 全部满足</h3>
            {program[group].map((c, i) => (
              <p key={i}>{conditionLabel(c)}</p>
            ))}
          </div>
        ))}
      </div>
      <Space wrap>
        <Tag>日线收盘 · 只做多</Tag>
        <Tag>目标仓位 {program.maxPositionPct}%</Tag>
        <Tag>止损 {program.stopLossPct}%</Tag>
        <Tag>止盈 {program.takeProfitPct}%</Tag>
      </Space>
      <Form layout="vertical" component="div">
        <div className="system-program-inputs">
          {metrics.map((metric) => (
            <Form.Item key={metric} label={metricLabels[metric]} required={metric === 'positionPct'}>
              <InputNumber
                aria-label={`试运行${metricLabels[metric]}`}
                value={values[metric] ?? null}
                style={{ width: '100%' }}
                placeholder="未提供"
                onChange={(value) => {
                  setValues((v) => ({ ...v, [metric]: value ?? undefined }));
                  setResult(null);
                  setError(null);
                }}
              />
            </Form.Item>
          ))}
        </div>
      </Form>
      <Button
        type="primary"
        onClick={() => {
          try {
            setResult(runSystemProgram(program, values as ProgramSnapshot));
            setError(null);
          } catch {
            setResult(null);
            setError('请填写当前仓位（空仓填 0），并检查价格、指标及百分比范围');
          }
        }}
      >
        运行规则
      </Button>
      {error ? <Alert type="error" title={error} /> : null}
      {result ? (
        <div className="system-stack">
          <Alert
            showIcon
            type={result.signal === 'insufficient_data' ? 'warning' : 'info'}
            title={`${{ buy: '入场信号', sell: '卖出信号', hold: '等待', insufficient_data: '数据不足' }[result.signal]} · ${result.reason}`}
            description={result.targetPositionPct !== null ? `目标仓位 ${result.targetPositionPct}%` : undefined}
          />
          <Table
            size="small"
            pagination={false}
            rowKey={(_, i) => String(i)}
            dataSource={result.checks}
            columns={[
              { title: '规则', dataIndex: 'rule' },
              {
                title: '判断',
                dataIndex: 'passed',
                render: (value: boolean | null) => (value === null ? '缺少数据' : value ? '成立' : '不成立'),
              },
            ]}
          />
        </div>
      ) : null}
    </div>
  );
}

export function SystemAutomation({
  version,
  currentVersionId,
  reports,
  source,
  onUpgrade,
}: {
  version: TradingSystemVersion;
  currentVersionId: string;
  reports: SystemAutomationReport[];
  source?: TradingSystemVersion;
  onUpgrade: (seed: SystemDefinition) => void;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const programmatic = version.definition.kind === 'programmatic';
  const relevant = reports.filter((r) => r.versionId === version.id);
  const analyze = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await window.desktop.tradingSystem.analyzeAutomation({ versionId: version.id });
      await refreshTradingSystems();
    } catch (e) {
      setError(e instanceof Error ? e.message : '分析失败，请重试');
    } finally {
      setBusy(false);
    }
  };
  if (programmatic && version.definition.program)
    return (
      <div className="system-stack">
        {source ? (
          <p>
            升级来源：
            <a href={`#/trading-systems?system=${source.systemId}&tab=automation`}>
              {source.definition.name} · v{source.number}
            </a>
            。两套策略分别关联成交、分别统计。
          </p>
        ) : null}
        <ProgramTrial key={version.id} program={version.definition.program} />
      </div>
    );
  return (
    <div className="system-stack">
      <div className="system-toolbar">
        <div>
          <h3>经验策略 → 程序化策略</h3>
          <p className="system-muted">检查规则能否量化、数据依赖和人工判断，保留你的交易逻辑。</p>
        </div>
        <Button icon={<RobotOutlined />} loading={busy} onClick={() => void analyze()}>
          AI 分析自动化可行性
        </Button>
      </div>
      {error ? <Alert type="error" showIcon title={error} /> : null}
      <Alert
        type="info"
        title="可行性分析不代表盈利验证"
        description="规则完整时可生成独立的程序化草案，由你审核后保存。经验策略及其历史成交保留，程序化策略单独统计。"
      />
      {!relevant.length ? <Empty description="尚未分析这个版本的自动化可行性" /> : null}
      {relevant.map((report) => (
        <article className="system-report" key={report.id}>
          <div className="system-toolbar">
            <Space wrap>
              <Tag color={report.analysis.verdict === 'ready' ? 'success' : 'warning'}>
                {verdictLabels[report.analysis.verdict]}
              </Tag>
              <Tag>v{version.number}</Tag>
              <small>
                {formatDateTime(report.createdAt)} · {report.model}
              </small>
            </Space>
            {report.analysis.program ? (
              <Button
                type="primary"
                disabled={version.id !== currentVersionId}
                onClick={() =>
                  onUpgrade({
                    ...version.definition,
                    kind: 'programmatic',
                    name: `${version.definition.name.slice(0, 90)} · 程序化`,
                    sourceVersionId: version.id,
                    program: report.analysis.program!,
                    notes: [
                      version.definition.notes,
                      '自动化分析说明：',
                      ...report.analysis.assumptions,
                      '验证计划：',
                      ...report.analysis.validationPlan,
                    ]
                      .join('\n')
                      .slice(0, 12000),
                  })
                }
              >
                审核升级草案
              </Button>
            ) : null}
          </div>
          {version.id !== currentVersionId ? (
            <Alert type="warning" title="此为历史版本分析，请切换当前版本重新分析后升级" />
          ) : null}
          <p className="system-prewrap">{report.analysis.summary}</p>
          <div className="system-score-grid">
            {report.analysis.dimensions.map((dimension, i) => (
              <div key={i}>
                <Tag color={dimension.status === 'ready' ? 'success' : 'warning'}>
                  {{ ready: '可表达', missing: '待补充', manual: '需人工' }[dimension.status]}
                </Tag>
                <h4>{dimension.name}</h4>
                <p>{dimension.assessment}</p>
              </div>
            ))}
          </div>
          {(
            [
              ['blockers', '升级阻碍'],
              ['questions', '需要补充的问题'],
              ['assumptions', '规则解释与边界'],
              ['validationPlan', '验证计划'],
            ] as const
          ).map(([key, label]) =>
            report.analysis[key].length ? (
              <div key={key}>
                <h4>{label}</h4>
                <ul>
                  {report.analysis[key].map((text, i) => (
                    <li className="system-prewrap" key={i}>
                      {text}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
          {report.analysis.program ? (
            <Collapse
              items={[
                { key: 'preview', label: '预览程序化规则并试运行', children: <ProgramTrial program={report.analysis.program} /> },
              ]}
            />
          ) : null}
        </article>
      ))}
    </div>
  );
}
