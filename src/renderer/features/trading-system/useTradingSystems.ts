import { useQuery } from '@tanstack/react-query';
import { queryClient } from '../../lib/query-client';
import type { SystemDefinition, TradingSystem, TradingSystemVersion } from '../../../shared/trading-system/types';
export const systemsKey = ['tradingSystems'] as const;
export function useTradingSystems(enabled = true) {
  return useQuery({
    queryKey: systemsKey,
    queryFn: () => window.desktop.tradingSystem.snapshot(),
    enabled,
    staleTime: 0,
    refetchInterval: 60_000,
  });
}
export async function refreshTradingSystems(): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: systemsKey });
}
export const statusLabels = { draft: '草稿', active: '启用', paused: '暂停', archived: '归档' } as const;
export function currentVersion(system: TradingSystem): TradingSystemVersion {
  return system.versions.find((v) => v.id === system.currentVersionId)!;
}
export function versionOptions(systems: TradingSystem[], includeHistory = true) {
  return systems.flatMap((s) =>
    (includeHistory ? s.versions : s.versions.filter((v) => v.id === s.currentVersionId && s.status !== 'archived')).map((v) => ({
      value: v.id,
      label: `${v.definition.name} · ${v.definition.kind === 'programmatic' ? '程序化' : '经验'} · v${v.number}${s.status !== 'active' ? ` · ${statusLabels[s.status]}` : ''}`,
    })),
  );
}
export const emptyDefinition = (): SystemDefinition => ({
  kind: 'discretionary',
  name: '',
  description: '',
  instruments: [],
  timeframe: '',
  tags: [],
  environment: '',
  entry: '',
  position: '',
  exit: '',
  discipline: '',
  notes: '',
  checklist: [],
  referencedRules: [],
  attachments: [],
});
export const templates: Array<{ label: string; definition: SystemDefinition }> = [
  {
    label: '趋势跟随',
    definition: {
      ...emptyDefinition(),
      name: '趋势跟随',
      timeframe: '日线 / 波段',
      instruments: ['股票', 'ETF'],
      environment: '参与：趋势方向与交易方向一致。趋势识别条件：待填写。\n不参与：趋势不明确或流动性不足。',
      entry: '趋势成立后等待回踩或突破确认。\n信号、成交量条件、确认周期：待填写。',
      position: '首仓比例：待填写。单笔风险上限：待填写。\n加仓条件与总仓位上限：待填写。',
      exit: '结构失效条件：待填写。\n初始止损、移动止损和时间退出条件：待填写。',
      discipline: '入场前确认风险金额与退出条件；每次加减仓记录理由。',
      checklist: ['趋势条件成立', '已确定止损条件', '仓位符合风险上限'],
    },
  },
  {
    label: '区间交易',
    definition: {
      ...emptyDefinition(),
      name: '区间交易',
      timeframe: '短线 / 波段',
      instruments: ['股票', 'ETF'],
      environment: '区间上下沿和有效性判定：待填写。\n不参与：区间已被有效突破。',
      entry: '区间边缘的反转确认信号：待填写。',
      position: '单笔风险、首仓比例、是否允许加仓：待填写。',
      exit: '区间失效止损、分批止盈和时间止损：待填写。',
      discipline: '不在区间中部追单；突破失效后重新评估。',
      checklist: ['区间仍然有效', '入场位置符合规则', '止损与目标已记录'],
    },
  },
];
