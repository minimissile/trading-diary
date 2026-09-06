import { ProgramEditor } from './ProgramEditor';
import { emptyProgram, systemKindLabels } from '../../../shared/trading-system/automation';
import { useState } from 'react';
import { Alert, App, Button, Collapse, Form, Image, Input, Modal, Select, Space, Tag } from 'antd';
import { RobotOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { definitionSchema } from '../../../shared/trading-system/schemas';
import {
  systemSectionLabels,
  type SystemDefinition,
  type SystemSection,
  type TradingSystem,
} from '../../../shared/trading-system/types';
import { currentVersion, emptyDefinition, refreshTradingSystems, statusLabels, templates } from './useTradingSystems';

export function SystemEditor({
  system,
  seed,
  onClose,
  onSaved,
}: {
  system?: TradingSystem;
  seed?: SystemDefinition;
  onClose: () => void;
  onSaved: (system: TradingSystem) => void;
}): React.JSX.Element {
  const { message } = App.useApp();
  const [definition, setDefinition] = useState<SystemDefinition>(
    () => seed ?? (system ? currentVersion(system).definition : emptyDefinition()),
  );
  const [status, setStatus] = useState(system?.status ?? 'draft');
  const [reason, setReason] = useState(system ? '' : seed?.sourceVersionId ? '从经验策略审核升级为程序化草案' : '创建策略');
  const [instruction, setInstruction] = useState('');
  const [field, setField] = useState<SystemSection | undefined>();
  const [busy, setBusy] = useState<'save' | 'ai' | 'image' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rules = useQuery({
    queryKey: ['playbook', 'system-editor'],
    queryFn: () => window.desktop.playbook.list(),
    staleTime: 30_000,
  });
  const update = <K extends keyof SystemDefinition>(key: K, value: SystemDefinition[K]): void =>
    setDefinition((d) => ({ ...d, [key]: value }));
  const save = async (): Promise<void> => {
    const parsed = definitionSchema.safeParse(definition);
    if (!parsed.success || !reason.trim()) {
      setError(!reason.trim() ? '请填写本次修改原因' : (parsed.error?.issues[0]?.message ?? '请检查策略内容'));
      return;
    }
    setBusy('save');
    setError(null);
    try {
      const result = await window.desktop.tradingSystem.save({
        id: system?.id,
        baseVersionId: system?.currentVersionId,
        definition: parsed.data,
        changeReason: reason,
        status,
      });
      await refreshTradingSystems();
      void message.success(`已保存 v${currentVersion(result).number}`);
      onSaved(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(null);
    }
  };
  const generate = async (): Promise<void> => {
    if (!instruction.trim()) {
      setError('请描述你的交易方法或希望改进的部分');
      return;
    }
    setBusy('ai');
    setError(null);
    try {
      const result = await window.desktop.tradingSystem.draft({
        instruction,
        definition: definition.name.trim() ? { ...definition, kind: 'discretionary', program: undefined } : undefined,
        field,
      });
      setDefinition({
        ...result,
        kind: definition.kind ?? 'discretionary',
        program: definition.program,
        sourceVersionId: definition.sourceVersionId,
      });
      void message.success('AI 草稿已填入，请检查后保存');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'AI 生成失败');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal
      open
      title={system ? `编辑策略 · 将保存为 v${currentVersion(system).number + 1}` : '创建交易策略'}
      width={900}
      onCancel={busy ? undefined : onClose}
      maskClosable={false}
      destroyOnHidden
      footer={
        <Space>
          <Button disabled={!!busy} onClick={onClose}>
            取消
          </Button>
          <Button type="primary" loading={busy === 'save'} disabled={!!busy && busy !== 'save'} onClick={() => void save()}>
            保存{system ? '新版本' : '策略'}
          </Button>
        </Space>
      }
    >
      <div className="system-editor">
        {error ? <Alert type="error" showIcon title={error} closable onClose={() => setError(null)} /> : null}
        <Collapse
          defaultActiveKey={system ? [] : ['ai']}
          items={[
            {
              key: 'ai',
              label: (
                <Space>
                  <RobotOutlined />
                  AI 创建与补全
                </Space>
              ),
              children: (
                <Space orientation="vertical" style={{ width: '100%' }}>
                  <Input.TextArea
                    aria-label="描述交易方法"
                    value={instruction}
                    onChange={(e) => setInstruction(e.target.value)}
                    rows={3}
                    placeholder="描述你的交易习惯、入场与退出方式，或指出要完善的规则…"
                    maxLength={8000}
                  />
                  <Space wrap>
                    <Select
                      aria-label="AI 修改范围"
                      value={field ?? 'all'}
                      style={{ width: 180 }}
                      onChange={(v) => setField(v === 'all' ? undefined : (v as SystemSection))}
                      options={[
                        { value: 'all', label: '完整策略' },
                        ...Object.entries(systemSectionLabels).map(([value, label]) => ({ value, label })),
                      ]}
                    />
                    <Button
                      icon={<RobotOutlined />}
                      loading={busy === 'ai'}
                      disabled={!!busy && busy !== 'ai'}
                      onClick={() => void generate()}
                    >
                      生成草稿
                    </Button>
                    {!system ? (
                      <Select
                        aria-label="套用策略模板"
                        placeholder="或套用模板"
                        style={{ width: 160 }}
                        value={undefined}
                        options={templates.map((t, i) => ({ value: i, label: t.label }))}
                        onChange={(i) => {
                          if (i === undefined) return;
                          setDefinition({
                            ...templates[i]!.definition,
                            kind: definition.kind,
                            program: definition.program,
                            sourceVersionId: definition.sourceVersionId,
                          });
                          setReason(`从${templates[i]!.label}模板创建`);
                        }}
                      />
                    ) : null}
                  </Space>
                </Space>
              ),
            },
          ]}
        />
        <Form layout="vertical" component="div" disabled={!!busy}>
          <Form.Item label="策略类型" required>
            <Select
              aria-label="策略类型"
              value={definition.kind ?? 'discretionary'}
              disabled={!!system || !!seed?.sourceVersionId}
              options={Object.entries(systemKindLabels).map(([value, label]) => ({ value, label }))}
              onChange={(kind) =>
                setDefinition((d) => ({
                  ...d,
                  kind,
                  program: kind === 'programmatic' ? (d.program ?? emptyProgram()) : undefined,
                }))
              }
            />
          </Form.Item>
          {definition.kind === 'programmatic' ? (
            <ProgramEditor program={definition.program ?? emptyProgram()} onChange={(program) => update('program', program)} />
          ) : (
            <p className="system-muted">记录经验、观察与判断，保存后可用 AI 分析是否适合升级为程序化策略。</p>
          )}
          <div className="form-grid form-grid--2">
            <Form.Item label="策略名称" required>
              <Input
                aria-label="策略名称"
                value={definition.name}
                onChange={(e) => update('name', e.target.value)}
                maxLength={100}
              />
            </Form.Item>
            <Form.Item label="状态">
              <Select
                value={status}
                onChange={setStatus}
                options={Object.entries(statusLabels).map(([value, label]) => ({ value, label }))}
              />
            </Form.Item>
          </div>
          {definition.kind === 'programmatic' ? (
            <Alert type="info" title="下方文字用于说明与复盘；信号只按上方程序化规则计算。" />
          ) : null}
          <Form.Item label="策略简介">
            <Input.TextArea
              value={definition.description}
              onChange={(e) => update('description', e.target.value)}
              rows={2}
              maxLength={2000}
            />
          </Form.Item>
          <div className="form-grid form-grid--2">
            <Form.Item label="适用品种">
              <Select
                mode="tags"
                value={definition.instruments}
                onChange={(v) => update('instruments', v)}
                options={['股票', 'ETF', 'LOF', '场外基金'].map((v) => ({ value: v }))}
              />
            </Form.Item>
            <Form.Item label="交易周期">
              <Input value={definition.timeframe} onChange={(e) => update('timeframe', e.target.value)} maxLength={100} />
            </Form.Item>
          </div>
          <Form.Item label="标签">
            <Select mode="tags" value={definition.tags} onChange={(v) => update('tags', v)} />
          </Form.Item>
          <div className="system-rule-grid">
            {(Object.entries(systemSectionLabels) as Array<[SystemSection, string]>).map(([key, label]) => (
              <Form.Item label={label} key={key}>
                <Input.TextArea
                  aria-label={label}
                  autoSize={{ minRows: 3, maxRows: 10 }}
                  value={definition[key]}
                  maxLength={key === 'notes' ? 12000 : 8000}
                  onChange={(e) => update(key, e.target.value)}
                />
              </Form.Item>
            ))}
          </div>
          <Form.Item label="下单检查清单（每行一项）">
            <Input.TextArea
              aria-label="下单检查清单"
              value={definition.checklist.join('\n')}
              rows={3}
              onChange={(e) => update('checklist', e.target.value.split('\n'))}
              onBlur={() => update('checklist', definition.checklist.map((s) => s.trim()).filter(Boolean))}
            />
          </Form.Item>
          <Form.Item label="引用规则库">
            {rules.isError ? (
              <Alert type="error" title="规则库加载失败" action={<Button onClick={() => void rules.refetch()}>重试</Button>} />
            ) : (
              <Select
                mode="multiple"
                loading={rules.isPending}
                disabled={rules.isPending}
                value={definition.referencedRules.map((r) => r.id)}
                options={[
                  ...(rules.data ?? []).map((r) => ({ value: r.id, label: r.content })),
                  ...definition.referencedRules
                    .filter((r) => !rules.data?.some((x) => x.id === r.id))
                    .map((r) => ({ value: r.id, label: r.content })),
                ]}
                onChange={(ids) =>
                  update(
                    'referencedRules',
                    ids.map((id) => {
                      const r = rules.data?.find((r) => r.id === id) ?? definition.referencedRules.find((r) => r.id === id)!;
                      return { id: r.id, content: r.content };
                    }),
                  )
                }
              />
            )}
          </Form.Item>
          <Form.Item label="案例图片">
            <Space wrap>
              {definition.attachments.map((hash) => (
                <div key={hash}>
                  <Image src={`app-asset://preview/${hash}`} width={80} />
                  <Button
                    size="small"
                    onClick={() =>
                      update(
                        'attachments',
                        definition.attachments.filter((h) => h !== hash),
                      )
                    }
                  >
                    移除
                  </Button>
                </div>
              ))}
              <Button
                disabled={definition.attachments.length >= 20}
                onClick={() => {
                  setBusy('image');
                  void window.desktop.assets
                    .importImage()
                    .then((asset) => {
                      if (asset) update('attachments', [...definition.attachments, asset.hash]);
                    })
                    .catch((e) => setError(String(e)))
                    .finally(() => setBusy(null));
                }}
              >
                添加图片
              </Button>
            </Space>
          </Form.Item>
          <Form.Item label="本次修改原因" required>
            <Input aria-label="本次修改原因" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} />
          </Form.Item>
        </Form>
        {system ? <Tag>历史成交继续使用原策略版本；已有持仓不自动迁移。</Tag> : null}
      </div>
    </Modal>
  );
}
