import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/service/database/database';
import { LlmRunner } from '../src/service/llm/llm-runner';
import { MockProvider } from '../src/service/llm/providers/mock';
import { TradingSystemAiService } from '../src/service/trading-system/system-ai-service';
import { PROMPT_IDS } from '../src/shared/llm/prompt-id';
import { definitionSchema } from '../src/shared/trading-system/schemas';
import {
  feasibilitySchema,
  programSchema,
  runSystemProgram,
  type SystemFeasibility,
  type SystemProgram,
} from '../src/shared/trading-system/automation';
import { emptyAllocation } from '../src/shared/trading-system/calculator';

const definition = definitionSchema.parse({
  name: '日线均线',
  description: '',
  instruments: ['股票'],
  timeframe: '日线收盘',
  tags: [],
  environment: '只做多',
  entry: '收盘价大于 MA20',
  position: '最大仓位 20%，不加仓',
  exit: '收盘价小于 MA20 或止损 5% 或止盈 10%',
  discipline: '收盘判断',
  notes: '',
  checklist: [],
  attachments: [],
  referencedRules: [],
});
const program: SystemProgram = {
  schemaVersion: 1,
  timeframe: '1d',
  entry: [{ metric: 'close', operator: 'gt', target: { type: 'metric', metric: 'ma20' } }],
  exit: [{ metric: 'close', operator: 'lt', target: { type: 'metric', metric: 'ma20' } }],
  maxPositionPct: 20,
  stopLossPct: 5,
  takeProfitPct: 10,
};
const ready: SystemFeasibility = {
  verdict: 'ready',
  summary: '规则可表达',
  dimensions: [{ name: '确定性', assessment: '条件明确', status: 'ready' }],
  blockers: [],
  questions: [],
  assumptions: ['按日线收盘计算'],
  validationPlan: ['先校验指标与历史信号'],
  program,
};
const resources: Array<{ db: AppDatabase; dir: string }> = [];
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strategy-automation-test-'));
  const db = new AppDatabase(path.join(dir, 'app.sqlite'));
  resources.push({ db, dir });
  const system = db.tradingSystems.save({ definition, changeReason: '创建' });
  return { db, system };
}
function ai(db: AppDatabase, response: unknown) {
  const runner = new LlmRunner({
    enforcePolicy: false,
    provider: new MockProvider({ [PROMPT_IDS.SYSTEM_AUTOMATION]: JSON.stringify(response) }),
  });
  return new TradingSystemAiService(db.tradingSystems, runner);
}
afterEach(() => {
  for (const { db, dir } of resources.splice(0)) {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('程序化信号执行器', () => {
  it('同组 AND 判断、明确入场仓位，已有持仓不会再次入场', () => {
    expect(runSystemProgram(program, { close: 12, ma20: 10, positionPct: 0 })).toMatchObject({
      signal: 'buy',
      targetPositionPct: 20,
    });
    expect(runSystemProgram(program, { close: 12, ma20: 10, positionPct: 10, pnlPct: 1 }).signal).toBe('hold');
    expect(
      runSystemProgram(
        {
          ...program,
          entry: [...program.entry, { metric: 'volumeRatio', operator: 'gte', target: { type: 'number', value: 2 } }],
        },
        { close: 12, ma20: 10, volumeRatio: 1, positionPct: 0 },
      ).signal,
    ).toBe('hold');
  });
  it('止损止盈优先，即使价格条件缺失也能给出风险退出信号', () => {
    expect(runSystemProgram(program, { positionPct: 20, pnlPct: -5 })).toMatchObject({
      signal: 'sell',
      targetPositionPct: 0,
      reason: '触发止损',
    });
    expect(runSystemProgram(program, { positionPct: 20, pnlPct: 10 })).toMatchObject({
      signal: 'sell',
      targetPositionPct: 0,
      reason: '触发止盈',
    });
    expect(runSystemProgram(program, { positionPct: 30, pnlPct: 1 })).toMatchObject({ signal: 'sell', targetPositionPct: 20 });
  });
  it('缺失指标不会当作 0 或产生入场信号，快照范围和数字受校验', () => {
    expect(runSystemProgram(program, { close: 12, positionPct: 0 }).signal).toBe('insufficient_data');
    expect(runSystemProgram(program, { close: 12, ma20: 10, positionPct: 20 }).signal).toBe('insufficient_data');
    expect(() => runSystemProgram(program, { positionPct: 101 })).toThrow();
    expect(() => runSystemProgram(program, { close: Number.NaN, positionPct: 0 })).toThrow();
  });
  it('拒绝任意代码、未知指标、空条件和未填写的风险参数', () => {
    expect(programSchema.safeParse({ ...program, script: 'sell()' }).success).toBe(false);
    expect(programSchema.safeParse({ ...program, entry: [] }).success).toBe(false);
    expect(programSchema.safeParse({ ...program, stopLossPct: 0 }).success).toBe(false);
    expect(programSchema.safeParse({ ...program, entry: [{ ...program.entry[0], metric: 'marketMood' }] }).success).toBe(false);
    expect(definitionSchema.safeParse({ ...definition, kind: 'programmatic' }).success).toBe(false);
  });
});

describe('经验策略自动化升级', () => {
  it('旧格式默认经验策略，分析不修改策略，报告可重新读取', async () => {
    const { db, system } = setup();
    expect(definition.kind).toBe('discretionary');
    const report = await ai(db, ready).analyzeAutomation({ versionId: system.currentVersionId });
    expect(report.versionId).toBe(system.currentVersionId);
    expect(db.tradingSystems.get(system.id).versions).toHaveLength(1);
    expect(db.tradingSystems.get(system.id).versions[0]?.definition.kind).toBe('discretionary');
    expect(db.tradingSystems.snapshot().automationReports[0]?.analysis.program).toEqual(program);
    const reopened = new AppDatabase(path.join(resources.at(-1)!.dir, 'app.sqlite'));
    try {
      expect(reopened.tradingSystems.snapshot().automationReports[0]?.id).toBe(report.id);
    } finally {
      reopened.close();
    }
  });
  it('升级为独立草稿，历史成交和来源版本不变，来源不能篡改', () => {
    const { db, system } = setup();
    db.portfolio.addLedgerEntry({
      symbol: '600519',
      side: 'buy',
      price: 10,
      quantity: 100,
      fees: 1,
      tradeAt: '2026-08-01T02:00:00Z',
      strategyAllocations: [emptyAllocation(100, system.currentVersionId)],
    });
    const upgraded = db.tradingSystems.save({
      definition: { ...definition, kind: 'programmatic', program, sourceVersionId: system.currentVersionId },
      changeReason: '审核升级',
    });
    expect(upgraded.id).not.toBe(system.id);
    expect(upgraded.status).toBe('draft');
    const snapshot = db.tradingSystems.snapshot();
    expect(snapshot.rounds[0]?.systemId).toBe(system.id);
    expect(snapshot.rounds.some((r) => r.systemId === upgraded.id)).toBe(false);
    expect(() =>
      db.tradingSystems.save({
        id: system.id,
        baseVersionId: system.currentVersionId,
        definition: { ...definition, kind: 'programmatic', program },
        changeReason: '修改类型',
      }),
    ).toThrow('独立策略');
    expect(() =>
      db.tradingSystems.save({
        id: upgraded.id,
        baseVersionId: upgraded.currentVersionId,
        definition: { ...definition, kind: 'programmatic', program },
        changeReason: '删除来源',
      }),
    ).toThrow('来源不能修改');
    expect(db.tradingSystems.get(system.id).versions).toHaveLength(1);
  });
  it('需要澄清时只保存分析，不生成可执行草案', async () => {
    const { db, system } = setup();
    const analysis = {
      ...ready,
      verdict: 'needs_clarification',
      program: null,
      blockers: ['强趋势未定义'],
      questions: ['如何量化趋势？'],
    };
    const report = await ai(db, analysis).analyzeAutomation({ versionId: system.currentVersionId });
    expect(report.analysis.program).toBeNull();
    expect(db.tradingSystems.list()).toHaveLength(1);
  });
  it('拦截结论矛盾、未提供规则或未知字段的 AI 响应，不保存错误报告', async () => {
    const { db, system } = setup();
    for (const invalid of [
      { ...ready, program: null },
      { ...ready, questions: ['缺少止损？'] },
      { ...ready, dimensions: [{ name: '人工判断', assessment: '需要人工', status: 'manual' }] },
      { ...ready, program: { ...program, executeCode: '...' } },
    ]) {
      expect(feasibilitySchema.safeParse(invalid).success).toBe(false);
      await expect(ai(db, invalid).analyzeAutomation({ versionId: system.currentVersionId })).rejects.toThrow('格式无效');
    }
    expect(db.tradingSystems.snapshot().automationReports).toEqual([]);
  });
  it('程序化版本不可再次作为经验策略分析，程序规则修改保留旧版本', async () => {
    const { db } = setup();
    const system = db.tradingSystems.save({
      definition: { ...definition, kind: 'programmatic', program },
      changeReason: '创建程序化策略',
    });
    await expect(ai(db, ready).analyzeAutomation({ versionId: system.currentVersionId })).rejects.toThrow('已经是程序化');
    const next = db.tradingSystems.save({
      id: system.id,
      baseVersionId: system.currentVersionId,
      definition: { ...definition, kind: 'programmatic', program: { ...program, stopLossPct: 3 } },
      changeReason: '调整止损',
    });
    expect(next.versions[0]?.definition.program?.stopLossPct).toBe(3);
    expect(db.tradingSystems.version(system.currentVersionId).definition.program?.stopLossPct).toBe(5);
  });
});
