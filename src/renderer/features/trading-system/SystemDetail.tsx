import { SystemAutomation } from './SystemAutomation';
import { systemKindLabels } from '../../../shared/trading-system/automation';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, App, Button, Collapse, Empty, Image, InputNumber, Select, Space, Switch, Table, Tabs, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useNavigate } from 'react-router';
import { currencyForVenue, filterStrategyRounds, summarizeStrategy } from '../../../shared/trading-system/calculator';
import {
  systemSectionLabels,
  type StrategyRound,
  type SystemDefinition,
  type SystemFilters,
  type SystemSnapshot,
  type SystemStats,
  type TradingSystem,
} from '../../../shared/trading-system/types';
import { signedToneClass } from '../../../shared/format/display-presets';
import { currentVersion, refreshTradingSystems } from './useTradingSystems';
import { ValueDisplay } from '../../components/trading/ValueDisplay';
import { formatDateTime } from '../../lib/trading-format';
import { routePaths } from '../../router/paths';

export function SystemPnl({ value, currency = 'CNY' }: { value: number | null; currency?: string }): React.JSX.Element {
  return currency === 'CNY' ? (
    <ValueDisplay kind="pnl" value={value} />
  ) : (
    <span className={signedToneClass(value)}>
      {currency} <ValueDisplay kind="quantity" value={value} />
    </span>
  );
}
export function SystemMetrics({ stats, currency }: { stats: SystemStats; currency?: string }): React.JSX.Element {
  return (
    <div className="system-metrics">
      <div>
        <span>平仓胜率</span>
        <strong>{stats.winRate === null ? '—' : `${stats.winRate.toFixed(1)}%`}</strong>
        <small>
          {stats.closedCount} 回合 · {stats.winCount} 盈 / {stats.lossCount} 亏 / {stats.flatCount} 平
        </small>
      </div>
      <div>
        <span>期间已实现盈亏</span>
        <strong>
          <SystemPnl value={stats.realizedPnl} currency={currency} />
        </strong>
        <small>包含部分卖出，扣除手续费</small>
      </div>
      <div>
        <span>平均盈亏比 / 盈亏因子</span>
        <strong>
          {stats.profitLossRatio?.toFixed(2) ?? '—'} <small>/ {stats.profitFactor?.toFixed(2) ?? '—'}</small>
        </strong>
        <small>无亏损样本时不计算比值</small>
      </div>
      <div>
        <span>单回合平均盈亏</span>
        <strong>
          <SystemPnl value={stats.expectancy} currency={currency} />
        </strong>
        <small>按已结束回合统计</small>
      </div>
    </div>
  );
}
function PnlCurve({ stats }: { stats: SystemStats }): React.JSX.Element {
  const curve = [{ date: '起点', pnl: 0 }, ...stats.curve];
  if (!stats.curve.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="完成第一个交易回合后展示累计盈亏" />;
  const values = curve.map((p) => p.pnl),
    low = Math.min(0, ...values),
    high = Math.max(0, ...values),
    range = Math.max(high - low, 1);
  const x = (i: number): number => 65 + (i / (curve.length - 1)) * 820,
    y = (v: number): number => 30 + ((high - v) / range) * 190;
  return (
    <figure className="system-curve">
      <svg viewBox="0 0 920 260" role="img" aria-label="已结束回合累计净盈亏曲线">
        {[0, 0.5, 1].map((n) => (
          <g key={n}>
            <line x1="65" x2="885" y1={y(low + range * n)} y2={y(low + range * n)} />
            <text x="57" y={y(low + range * n) + 4} textAnchor="end">
              {(low + range * n).toFixed(0)}
            </text>
          </g>
        ))}
        <path d={curve.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.pnl)}`).join(' ')} />
        {curve.map((p, i) => (
          <circle key={i} cx={x(i)} cy={y(p.pnl)} r={3}>
            <title>
              {p.date} · {p.pnl.toFixed(2)}
            </title>
          </circle>
        ))}
        <text x="65" y="250">
          区间起点
        </text>
        <text x="885" y="250" textAnchor="end">
          {stats.curve.at(-1)!.date.slice(0, 10)}
        </text>
      </svg>
      <figcaption>已结束回合累计净盈亏；累计盈亏最大回落 {stats.maxRealizedDrawdown.toFixed(2)}。不含持仓浮动盈亏。</figcaption>
    </figure>
  );
}

function OpenStrategyPositions({ rounds, currency }: { rounds: StrategyRound[]; currency?: string }): React.JSX.Element {
  const open = rounds.filter((r) => !r.closedAt);
  const symbols = [...new Set(open.map((r) => `${r.venue}:${r.symbol}`))].sort();
  const quotes = useQuery({
    queryKey: ['tradingSystem-quotes', symbols],
    enabled: symbols.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      const result = await Promise.allSettled(symbols.map((s) => window.desktop.market.getSnapshot(s)));
      return result.map((r, i) => ({ symbol: symbols[i]!, quote: r.status === 'fulfilled' ? r.value.quote : null }));
    },
  });
  return (
    <section>
      <div className="system-toolbar">
        <h3>当前策略持仓</h3>
        <Button size="small" loading={quotes.isFetching} disabled={!open.length} onClick={() => void quotes.refetch()}>
          刷新参考行情
        </Button>
      </div>
      <Table<StrategyRound>
        rowKey="id"
        size="small"
        dataSource={open}
        pagination={false}
        scroll={{ x: 650 }}
        columns={[
          { title: '标的', dataIndex: 'symbol' },
          { title: '剩余数量', dataIndex: 'quantity', align: 'right' },
          {
            title: '剩余成本',
            dataIndex: 'costBasis',
            align: 'right',
            render: (v: number) => <ValueDisplay kind="quantity" value={v} />,
          },
          {
            title: '参考浮盈亏',
            key: 'floating',
            align: 'right',
            render: (_, r) => {
              const price = quotes.data?.find((q) => q.symbol === `${r.venue}:${r.symbol}`)?.quote?.price;
              return <SystemPnl value={price == null ? null : price * r.quantity - r.costBasis} currency={currency} />;
            },
          },
          {
            title: '行情时间',
            key: 'at',
            render: (_, r) => {
              const q = quotes.data?.find((q) => q.symbol === `${r.venue}:${r.symbol}`)?.quote;
              return q?.quotedAt ? formatDateTime(q.quotedAt) : '暂无行情';
            },
          },
        ]}
      />
      <small className="system-muted">参考浮盈亏按策略独立成本估算；持仓持续显示，不受历史平仓日期筛选影响。</small>
    </section>
  );
}

function RoundEvidence({ round, currency }: { round: StrategyRound; currency?: string }): React.JSX.Element {
  const navigate = useNavigate();
  const reviews = useQuery({
    queryKey: ['reviews', 'strategy-evidence'],
    queryFn: () => window.desktop.reviews.list(),
    staleTime: 30_000,
  });
  const linked = reviews.data?.filter((review) =>
    round.fills.some((f) => f.reviewId === review.id || (f.episodeId && f.episodeId === review.episodeId)),
  );
  return (
    <div className="system-evidence">
      {round.fills.map((f, i) => (
        <article key={`${f.tradeId}:${i}`}>
          <div className="system-toolbar">
            <Space wrap>
              <Tag>{f.side === 'sell' ? '卖出' : '买入'}</Tag>
              <strong>{formatDateTime(f.tradeAt)}</strong>
              <span>
                {f.quantity} × {f.price}
              </span>
              <span>费用 {f.fees}</span>
              {f.side === 'sell' ? <SystemPnl value={f.realizedPnl} currency={currency} /> : null}
            </Space>
          </div>
          <p>
            {f.rationale || '未记录下单依据'}
            {f.exitReason ? ` · ${f.exitReason}` : ''}
          </p>
          {f.note ? <p className="system-muted">{f.note}</p> : null}
          <Space wrap>
            {f.tags.map((tag) => (
              <Tag key={tag}>{tag}</Tag>
            ))}
            {f.checks.map((c, j) => (
              <Tag key={j} color={c.outcome === 'passed' ? 'success' : c.outcome === 'failed' ? 'error' : 'default'}>
                {c.rule} · {c.outcome === 'passed' ? '符合' : c.outcome === 'failed' ? '偏离' : '未确认'}
              </Tag>
            ))}
          </Space>
          {f.chartSnapshot ? (
            <div>
              <Image src={f.chartSnapshot} width={240} />
            </div>
          ) : null}
        </article>
      ))}
      {linked?.map((review) => (
        <div className="system-rule-block" key={review.id}>
          <strong>关联复盘 · {review.title}</strong>
          <p>{review.summary}</p>
          <p>{review.lesson}</p>
        </div>
      ))}
      {reviews.isError ? (
        <Alert type="error" title="复盘加载失败" action={<Button onClick={() => void reviews.refetch()}>重试</Button>} />
      ) : null}
      {round.fills.some((f) => f.episodeId) ? (
        <Button
          onClick={() =>
            void navigate(routePaths.journal, {
              state: { episodeId: round.fills.find((f) => f.episodeId)!.episodeId, openReview: true },
            })
          }
        >
          查看 / 完善复盘
        </Button>
      ) : null}
    </div>
  );
}

export function SystemDetail({
  system,
  snapshot,
  filters,
  tab,
  onTab,
  onOptimize,
  onUpgrade,
}: {
  system: TradingSystem;
  snapshot: SystemSnapshot;
  filters: SystemFilters;
  tab: string;
  onTab: (tab: string) => void;
  onOptimize: (seed: SystemDefinition) => void;
  onUpgrade: (seed: SystemDefinition) => void;
}): React.JSX.Element {
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const [every, setEvery] = useState(system.autoReviewEvery || 10);
  const [roundFilter, setRoundFilter] = useState('all');
  const version = system.versions.find((v) => v.id === filters.versionId) ?? currentVersion(system);
  const allRounds = snapshot.rounds.filter((r) => r.systemId === system.id);
  const rounds = filterStrategyRounds(allRounds, filters);
  const stats = summarizeStrategy(allRounds, filters);
  const reports = snapshot.reports.filter(
    (r) => r.systemId === system.id && (!filters.versionId || r.versionId === filters.versionId),
  );
  const evaluate = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await window.desktop.tradingSystem.evaluate({ versionId: version.id, filters });
      await refreshTradingSystems();
      void message.success('评估报告已保存');
    } catch (e) {
      setError(e instanceof Error ? e.message : '评估失败');
    } finally {
      setBusy(false);
    }
  };
  const configure = async (enabled: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await window.desktop.tradingSystem.configure({ id: system.id, autoReviewEvery: enabled ? every : 0 });
      await refreshTradingSystems();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const columns: ColumnsType<StrategyRound> = [
    {
      title: '标的 / 版本',
      key: 'symbol',
      render: (_, r) => (
        <>
          <strong>{r.symbol}</strong>
          <div className="ui-cell-secondary">
            {r.venue} · v{system.versions.find((v) => v.id === r.versionId)?.number}
          </div>
        </>
      ),
    },
    { title: '开仓', dataIndex: 'openedAt', render: (v: string) => formatDateTime(v) },
    {
      title: '平仓',
      dataIndex: 'closedAt',
      render: (v: string | null) => (v ? formatDateTime(v) : <Tag color="processing">持仓中</Tag>),
    },
    { title: '买卖笔数', key: 'count', align: 'right', render: (_, r) => r.fills.length },
    {
      title: '已实现净盈亏',
      dataIndex: 'realizedPnl',
      align: 'right',
      render: (v: number) => <SystemPnl value={v} currency={filters.currency} />,
    },
  ];
  const overview = (
    <div className="system-stack">
      <SystemMetrics stats={stats} currency={filters.currency} />
      {stats.closedCount < 20 ? (
        <Alert type="info" title={`当前已结束 ${stats.closedCount} 个回合，样本较少；请结合样本量和执行记录查看表现。`} />
      ) : null}
      <PnlCurve stats={stats} />
      <div className="system-secondary-metrics">
        <span>
          平均持有 <strong>{stats.averageHoldingDays?.toFixed(1) ?? '—'} 天</strong>
        </span>
        <span>
          最大连续亏损 <strong>{stats.maxConsecutiveLosses} 回合</strong>
        </span>
        <span>
          规则遵守率 <strong>{stats.adherenceRate?.toFixed(1) ?? '—'}%</strong> · {stats.checkedCount} 项已确认 /{' '}
          {stats.unknownCheckCount} 项未确认
        </span>
      </div>
      <div className="system-secondary-metrics">
        <span>
          完整符合规则的回合盈亏 <SystemPnl value={stats.compliantPnl} currency={filters.currency} />
        </span>
        <span>
          存在偏离的回合盈亏 <SystemPnl value={stats.deviatingPnl} currency={filters.currency} />
        </span>
      </div>
      {stats.commonViolations.length ? (
        <Space wrap>
          {stats.commonViolations.slice(0, 5).map((v) => (
            <Tag color="warning" key={v.rule}>
              {v.rule} · {v.count} 次偏离
            </Tag>
          ))}
        </Space>
      ) : null}
      <OpenStrategyPositions rounds={rounds} currency={filters.currency} />
      <Collapse
        items={[
          {
            key: 'metrics',
            label: '统计口径',
            children: (
              <p>
                胜率按完整结束回合计算：盈利回合 ÷
                全部已结束回合，持平计入分母。日期按北京时间的平仓日期筛选；期间已实现盈亏按每次卖出日期统计，包含部分卖出。买入成本及手续费随策略版本独立结转，同一标的多个策略的部分平仓结果可能与账户平均成本口径不同。累计曲线按已结束回合计算，股息现金收入不计入买卖胜率，不同币种分别统计。
              </p>
            ),
          },
        ]}
      />
    </div>
  );
  const ruleView = (
    <div className="system-stack">
      <Space wrap>
        <Tag>{systemKindLabels[version.definition.kind ?? 'discretionary']}</Tag>
        <Tag>v{version.number}</Tag>
        <Tag>{version.definition.timeframe || '未设置周期'}</Tag>
        {version.definition.instruments.map((i) => (
          <Tag key={i}>{i}</Tag>
        ))}
      </Space>
      <p>{version.definition.description}</p>
      <div className="system-rule-grid">
        {Object.entries(systemSectionLabels).map(([key, label]) => (
          <article className="system-rule-block" key={key}>
            <h3>{label}</h3>
            <p>{version.definition[key as keyof typeof systemSectionLabels] || '尚未填写'}</p>
          </article>
        ))}
      </div>
      <article className="system-rule-block">
        <h3>执行前检查</h3>
        {version.definition.checklist.map((c, i) => (
          <p key={i}>□ {c}</p>
        ))}
        {version.definition.referencedRules.map((r) => (
          <p key={r.id}>
            □ {r.content} <Tag>规则库快照</Tag>
          </p>
        ))}
      </article>
      <Space wrap>
        {version.definition.attachments.map((hash) => (
          <Image key={hash} width={180} src={`app-asset://preview/${hash}`} />
        ))}
      </Space>
    </div>
  );
  const aiView = (
    <div className="system-stack">
      {error ? <Alert type="error" title={error} /> : null}
      <div className="system-toolbar">
        <div>
          <h3>AI 策略评估 · v{version.number}</h3>
          <p className="system-muted">使用当前账户、币种与日期范围；评分附事实依据，优化建议保存前可编辑。</p>
        </div>
        <Button type="primary" loading={busy} onClick={() => void evaluate()}>
          生成评估与优化建议
        </Button>
      </div>
      <div className="system-auto-review">
        <Switch aria-label="自动评估" checked={system.autoReviewEvery > 0} loading={busy} onChange={(v) => void configure(v)} />
        <span>启用策略每新增</span>
        <InputNumber
          aria-label="自动评估回合数"
          min={1}
          max={1000}
          precision={0}
          value={every}
          onChange={(v) => setEvery(v ?? 10)}
        />
        <span>个已结束回合后评估当前版本</span>
        {system.autoReviewEvery > 0 && every !== system.autoReviewEvery ? (
          <Button onClick={() => void configure(true)}>保存频率</Button>
        ) : null}
      </div>
      <small className="system-muted">
        应用运行时检查；自动评估使用全部账户及当前版本，按币种分别生成报告。失败后保留原因，30 分钟后可重试。
      </small>
      {system.autoReviewError ? <Alert type="warning" title={`最近自动评估失败：${system.autoReviewError}`} /> : null}
      {!reports.length ? (
        <Empty description="尚无评估报告；即使没有交易，也可以检查策略规则的完整性。" />
      ) : (
        reports.map((report) => (
          <article className="system-report" key={report.id}>
            <div className="system-toolbar">
              <Space wrap>
                <strong>{formatDateTime(report.createdAt)}</strong>
                <Tag>v{system.versions.find((v) => v.id === report.versionId)?.number}</Tag>
                <Tag>{report.sampleCount} 已结束回合</Tag>
                {report.stale ? <Tag color="warning">成交数据已变化</Tag> : null}
              </Space>
              <small>{report.model}</small>
            </div>
            <p className="system-muted">
              范围：{report.filters.accountId ?? '全部账户'} · {report.filters.currency ?? 'CNY'} ·{' '}
              {report.filters.from ?? '最早'} 至 {report.filters.to ?? '最新'}
              {report.filters.symbol ? ` · ${report.filters.symbol}` : ''}
            </p>
            <div className="system-score-grid">
              {report.evaluation.dimensions.map((d, i) => (
                <div key={i}>
                  <span>{d.name}</span>
                  <strong>{d.score === null ? '证据不足' : `${d.score} / 100`}</strong>
                  <p>{d.evidence}</p>
                </div>
              ))}
            </div>
            <p className="system-prewrap">{report.evaluation.summary}</p>
            {report.evaluation.suggestions.map((s, i) => (
              <article className="system-suggestion" key={i}>
                <div className="system-toolbar">
                  <h4>{s.title}</h4>
                  <Button
                    disabled={report.stale || report.versionId !== system.currentVersionId}
                    onClick={() => onOptimize({ ...currentVersion(system).definition, [s.field]: s.replacement })}
                  >
                    采纳并编辑新版本
                  </Button>
                </div>
                <p>{s.problem}</p>
                {s.tradeIds.length ? (
                  <Space wrap>
                    {s.tradeIds.map((id) => (
                      <Button
                        size="small"
                        key={id}
                        onClick={() => {
                          setRoundFilter(id);
                          onTab('trades');
                        }}
                      >
                        查看 {snapshot.trades.find((t) => t.id === id)?.symbol ?? '关联成交'}
                      </Button>
                    ))}
                  </Space>
                ) : null}
                <Collapse
                  items={[
                    {
                      key: 'replacement',
                      label: `建议修改：${systemSectionLabels[s.field]}`,
                      children: <p className="system-prewrap">{s.replacement}</p>,
                    },
                  ]}
                />
                <p>
                  <strong>验证方式：</strong>
                  {s.validation}
                </p>
              </article>
            ))}
            {report.versionId !== system.currentVersionId ? (
              <small className="system-muted">历史版本报告保留用于对照；请评估当前版本后采纳建议。</small>
            ) : null}
          </article>
        ))
      )}
    </div>
  );
  const versionView = (
    <div className="system-stack">
      <Table
        rowKey="id"
        pagination={false}
        size="small"
        dataSource={system.versions}
        scroll={{ x: 750 }}
        columns={[
          { title: '版本', dataIndex: 'number', render: (n: number) => `v${n}` },
          { title: '保存时间', dataIndex: 'createdAt', render: (s: string) => formatDateTime(s) },
          { title: '修改原因', dataIndex: 'changeReason' },
          {
            title: '已结束回合',
            key: 'n',
            render: (_, v) => summarizeStrategy(allRounds, { ...filters, versionId: v.id }).closedCount,
          },
          {
            title: '胜率',
            key: 'win',
            render: (_, v) => {
              const n = summarizeStrategy(allRounds, { ...filters, versionId: v.id }).winRate;
              return n === null ? '—' : `${n.toFixed(1)}%`;
            },
          },
          {
            title: '净盈亏',
            key: 'pnl',
            render: (_, v) => (
              <SystemPnl
                value={summarizeStrategy(allRounds, { ...filters, versionId: v.id }).realizedPnl}
                currency={filters.currency}
              />
            ),
          },
        ]}
      />
      {system.versions.slice(0, -1).map((v, i) => {
        const prev = system.versions[i + 1]!;
        return (
          <Collapse
            key={v.id}
            items={[
              {
                key: v.id,
                label: `v${prev.number} → v${v.number} 规则差异`,
                children: (
                  <div className="system-stack">
                    {JSON.stringify(v.definition.program) !== JSON.stringify(prev.definition.program) ? (
                      <Alert
                        type="info"
                        title="程序化规则已更新"
                        description="选择对应版本，并打开「程序化执行」查看该版本的完整规则与阈值。"
                      />
                    ) : null}
                    {Object.entries(systemSectionLabels)
                      .filter(
                        ([key]) =>
                          v.definition[key as keyof typeof systemSectionLabels] !==
                          prev.definition[key as keyof typeof systemSectionLabels],
                      )
                      .map(([key, label]) => (
                        <div key={key}>
                          <strong>{label}</strong>
                          <div className="system-rule-grid">
                            <div className="system-rule-block">
                              <small>v{prev.number}</small>
                              <p>{prev.definition[key as keyof typeof systemSectionLabels] || '空'}</p>
                            </div>
                            <div className="system-rule-block">
                              <small>v{v.number}</small>
                              <p>{v.definition[key as keyof typeof systemSectionLabels] || '空'}</p>
                            </div>
                          </div>
                        </div>
                      ))}
                  </div>
                ),
              },
            ]}
          />
        );
      })}
    </div>
  );
  const tradeView = (
    <div className="system-stack">
      <Space>
        <Select
          aria-label="回合筛选"
          value={roundFilter.startsWith('ledger:') || roundFilter.startsWith('execution:') ? 'evidence' : roundFilter}
          style={{ width: 180 }}
          options={[
            { value: 'all', label: '全部回合' },
            { value: 'closed', label: '已平仓' },
            { value: 'open', label: '持仓中' },
            { value: 'win', label: '盈利回合' },
            { value: 'loss', label: '亏损回合' },
            ...(roundFilter.includes(':') ? [{ value: 'evidence', label: 'AI 关联成交' }] : []),
          ]}
          onChange={setRoundFilter}
        />
        <small>展开查看每笔成交、下单依据、规则检查及截图。</small>
      </Space>
      <Table<StrategyRound>
        rowKey="id"
        size="small"
        columns={columns}
        scroll={{ x: 820 }}
        pagination={{ pageSize: 12 }}
        dataSource={rounds
          .filter(
            (r) =>
              roundFilter === 'all' ||
              (roundFilter === 'closed' && r.closedAt) ||
              (roundFilter === 'open' && !r.closedAt) ||
              (roundFilter === 'win' && r.closedAt && r.realizedPnl > 0) ||
              (roundFilter === 'loss' && r.closedAt && r.realizedPnl < 0) ||
              r.fills.some((f) => f.tradeId === roundFilter),
          )
          .sort((a, b) => b.openedAt.localeCompare(a.openedAt))}
        expandable={{ expandedRowRender: (r) => <RoundEvidence round={r} currency={currencyForVenue(r.venue)} /> }}
      />
    </div>
  );
  return (
    <Tabs
      activeKey={tab}
      onChange={onTab}
      items={[
        { key: 'overview', label: '概览', children: overview },
        { key: 'rules', label: '策略规则', children: ruleView },
        { key: 'trades', label: '关联交易', children: tradeView },
        { key: 'ai', label: 'AI 评估', children: aiView },
        {
          key: 'automation',
          label: version.definition.kind === 'programmatic' ? '程序化执行' : '自动化升级',
          children: (
            <SystemAutomation
              key={version.id}
              version={version}
              currentVersionId={system.currentVersionId}
              reports={snapshot.automationReports}
              source={snapshot.systems.flatMap((s) => s.versions).find((v) => v.id === version.definition.sourceVersionId)}
              onUpgrade={onUpgrade}
            />
          ),
        },
        { key: 'versions', label: '版本记录', children: versionView },
      ]}
    />
  );
}
