import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PROMPT_IDS } from '../../shared/llm/prompt-id';
import { LlmValidationError } from '../../shared/llm/errors';
import { definitionSchema, evaluationSchema } from '../../shared/trading-system/schemas';
import { filterStrategyRounds, summarizeStrategy } from '../../shared/trading-system/calculator';
import type { SystemAiReport, SystemDefinition, SystemDraftInput, SystemEvaluateInput } from '../../shared/trading-system/types';
import type { LlmRunner } from '../llm/llm-runner';
import type { TradingSystemDatabase } from './system-database';

function parse<T>(text: string, schema: z.ZodType<T>): T {
  try { return schema.parse(JSON.parse(text.trim().replace(/^```(?:json)?\s*/u, '').replace(/\s*```$/u, ''))); }
  catch { throw new LlmValidationError('AI 返回格式无效，请重试；现有策略和成交未被修改'); }
}

export class TradingSystemAiService {
  private busy = false;
  constructor(private readonly database: TradingSystemDatabase, private readonly runner: LlmRunner) {}

  async draft(input: SystemDraftInput): Promise<SystemDefinition> {
    const result = await this.runner.run(PROMPT_IDS.SYSTEM_DRAFT, { context: JSON.stringify(input) });
    const draft = parse(result.content, definitionSchema);
    if (input.definition && input.field) return { ...input.definition, [input.field]: draft[input.field] };
    // AI cannot invent local attachment IDs or alter referenced library rules.
    return { ...draft, attachments: input.definition?.attachments ?? [], referencedRules: input.definition?.referencedRules ?? [] };
  }
  async evaluate(input: SystemEvaluateInput): Promise<SystemAiReport> {
    const snapshot = this.database.snapshot();
    const version = this.database.version(input.versionId), filters = { ...input.filters, versionId: version.id };
    const rounds = filterStrategyRounds(snapshot.rounds.filter(r => r.versionId === version.id), filters);
    const stats = summarizeStrategy(snapshot.rounds.filter(r => r.versionId === version.id), filters);
    const evidence = [...rounds].sort((a,b) => (b.closedAt ?? b.openedAt).localeCompare(a.closedAt ?? a.openedAt)).slice(0, 60)
      .map(r => ({ ...r, fills: r.fills.map(f => ({ ...f, chartSnapshot: undefined })) }));
    const fingerprint = this.database.fingerprint(snapshot, version.id, filters);
    const context = JSON.stringify({ version, filters, stats, rounds: evidence,
      evidenceCoverage: { totalRounds: rounds.length, suppliedRounds: evidence.length }, issues: snapshot.issues,
      samplePolicy: stats.closedCount < 20 ? '样本不足：实盘验证评分必须为 null，不得预测收益或称策略有效' : '仅描述当前样本，不推断未来收益' });
    if (context.length > 180000) throw new Error('交易证据过多，请缩小评估时间或账户范围');
    const result = await this.runner.run(PROMPT_IDS.SYSTEM_EVALUATE, { context });
    const evaluation = parse(result.content, evaluationSchema);
    const allowed = new Set(evidence.flatMap(r => r.fills.map(f => f.tradeId)));
    if (evaluation.suggestions.some(s => s.tradeIds.some(id => !allowed.has(id)))) throw new LlmValidationError('AI 引用了不存在或未提供的成交，请重试');
    const performance = evaluation.dimensions.find(d => d.name === '实盘验证');
    if (stats.closedCount < 20) {
      if (performance) { performance.score = null; performance.evidence = `已结束 ${stats.closedCount} 个回合，样本不足。${performance.evidence}`; }
      else evaluation.dimensions.push({ name: '实盘验证', score: null, evidence: `已结束 ${stats.closedCount} 个回合，样本不足` });
    }
    if (!stats.checkedCount) {
      const execution = evaluation.dimensions.find(d => d.name === '执行一致性');
      if (execution) { execution.score = null; execution.evidence = '缺少已确认的规则检查记录，不能评价执行一致性'; }
    }
    const report: SystemAiReport = { id: randomUUID(), systemId: version.systemId, versionId: version.id, model: result.model,
      createdAt: new Date().toISOString(), sampleCount: stats.closedCount, filters, fingerprint, evaluation,
      stale: fingerprint !== this.database.fingerprint(this.database.snapshot(), version.id, filters) };
    this.database.saveReport(report);
    return report;
  }
  async suggestAssignments(input: { tradeIds: string[] }): Promise<Array<{ tradeId: string; versionId: string | null; reason: string }>> {
    const snapshot = this.database.snapshot();
    const trades = snapshot.trades.filter(t => input.tradeIds.includes(t.id));
    if (trades.length !== new Set(input.tradeIds).size) throw new Error('部分成交已变化，请刷新后重试');
    const versions = snapshot.systems.flatMap(s => s.versions);
    const result = await this.runner.run(PROMPT_IDS.SYSTEM_ASSIGN, { context: JSON.stringify({
      trades: trades.map(t => ({ ...t, chartSnapshot: undefined })), versions: versions.map(v => ({ id: v.id, name: v.definition.name,
        entry: v.definition.entry, exit: v.definition.exit, environment: v.definition.environment })),
    }) });
    const suggestions = parse(result.content, z.array(z.object({ tradeId: z.string(), versionId: z.uuid().nullable(), reason: z.string().max(2000) }).strict()).max(100));
    if (new Set(suggestions.map(s => s.tradeId)).size !== suggestions.length || suggestions.some(s => !input.tradeIds.includes(s.tradeId) || (s.versionId && !versions.some(v => v.id === s.versionId))))
      throw new LlmValidationError('AI 返回的成交或策略引用无效，请重试');
    return suggestions;
  }
  async autoReview(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const snapshot = this.database.snapshot();
      for (const system of snapshot.systems) {
        if (system.status !== 'active' || !system.autoReviewEvery || !this.database.canAutoReview(system.id)) continue;
        const closed = snapshot.rounds.filter(r => r.versionId === system.currentVersionId && r.closedAt).length;
        const last = snapshot.reports.find(r => r.versionId === system.currentVersionId && !r.filters.accountId && !r.filters.symbol && !r.filters.from && !r.filters.to);
        if (closed - (last?.sampleCount ?? 0) < system.autoReviewEvery) continue;
        this.database.autoReviewAttempt(system.id, null);
        try { await this.evaluate({ versionId: system.currentVersionId }); }
        catch (error) { this.database.autoReviewAttempt(system.id, error instanceof Error ? error.message : '自动评估失败'); }
      }
    } finally { this.busy = false; }
  }
}
