import { useState } from 'react';
import { Alert, App, Button, Checkbox, InputNumber, Modal, Space } from 'antd';
import { useNavigate } from 'react-router';
import { chartAlertsSchema } from '../../../shared/alerts/chart-alerts';
import { invalidateWorkspaceData } from '../../lib/queries';
import { formatPrice } from '../../lib/trading-format';
import { routePaths } from '../../router/paths';

/** Each mount belongs to one instrument; all conditions use the existing project alert engine. */
export function ChartAlertModal({
  symbol,
  name,
  price,
  onClose,
}: {
  symbol: string;
  name: string;
  price?: number | null;
  onClose: () => void;
}): React.JSX.Element {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const [upperEnabled, setUpperEnabled] = useState(true);
  const [lowerEnabled, setLowerEnabled] = useState(false);
  const [maEnabled, setMaEnabled] = useState(false);
  const [upperPrice, setUpperPrice] = useState<number | null>(null);
  const [lowerPrice, setLowerPrice] = useState<number | null>(null);
  const [period, setPeriod] = useState<number | null>(20);
  const [tolerance, setTolerance] = useState<number | null>(0.3);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const count = Number(upperEnabled) + Number(lowerEnabled) + Number(maEnabled);
  const save = async (): Promise<void> => {
    if (saving) return;
    const parsed = chartAlertsSchema.safeParse({
      symbol,
      name: name.slice(0, 60),
      ...(upperEnabled ? { upperPrice } : {}),
      ...(lowerEnabled ? { lowerPrice } : {}),
      ...(maEnabled ? { movingAverage: { period, tolerancePercent: tolerance } } : {}),
    });
    if ((upperEnabled && upperPrice === null) || (lowerEnabled && lowerPrice === null)) {
      setError('请填写已勾选的价格条件');
      return;
    }
    if (maEnabled && (period === null || tolerance === null)) {
      setError('请填写均线周期和接近幅度');
      return;
    }
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? '请检查提醒条件');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const alerts = await window.desktop.alerts.createChart(parsed.data);
      onClose();
      void message.success(`已添加 ${alerts.length} 条提醒，可在提醒中心统一管理`);
      void invalidateWorkspaceData().catch(() => undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '提醒保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      title={`加入提醒 · ${name}`}
      width={560}
      className="chart-alert-modal"
      onCancel={() => {
        if (!saving) onClose();
      }}
      closable={!saving}
      maskClosable={!saving}
      destroyOnHidden
      footer={
        <Space>
          <Button
            disabled={saving}
            onClick={() => {
              onClose();
              void navigate(`${routePaths.alerts}?view=open&symbol=${encodeURIComponent(symbol)}`);
            }}
          >
            提醒中心
          </Button>
          <Button disabled={saving} onClick={onClose}>
            取消
          </Button>
          <Button type="primary" disabled={!count} loading={saving} onClick={() => void save()}>
            添加 {count || ''} 条提醒
          </Button>
        </Space>
      }
    >
      <p className="dialog-intro">
        {symbol} · 当前价 {price == null ? '—' : formatPrice(price)}
      </p>
      <p className="dialog-intro">可以单选或组合设置。每个条件独立触发一次，不影响其余提醒。</p>
      <div className="chart-alert-conditions">
        <div className="chart-alert-condition">
          <Checkbox checked={upperEnabled} disabled={saving} onChange={(event) => setUpperEnabled(event.target.checked)}>
            达到或高于价格
          </Checkbox>
          <InputNumber
            aria-label="价格提醒上限"
            disabled={!upperEnabled || saving}
            min={0.0001}
            precision={4}
            value={upperPrice}
            onChange={setUpperPrice}
            placeholder="输入上限价格"
          />
        </div>
        <div className="chart-alert-condition">
          <Checkbox checked={lowerEnabled} disabled={saving} onChange={(event) => setLowerEnabled(event.target.checked)}>
            达到或低于价格
          </Checkbox>
          <InputNumber
            aria-label="价格提醒下限"
            disabled={!lowerEnabled || saving}
            min={0.0001}
            precision={4}
            value={lowerPrice}
            onChange={setLowerPrice}
            placeholder="输入下限价格"
          />
        </div>
        <div className="chart-alert-condition">
          <Checkbox checked={maEnabled} disabled={saving} onChange={(event) => setMaEnabled(event.target.checked)}>
            触及日均线 MA
          </Checkbox>
          <InputNumber
            aria-label="均线周期"
            disabled={!maEnabled || saving}
            min={2}
            max={250}
            precision={0}
            value={period}
            onChange={setPeriod}
            suffix="日"
          />
        </div>
        {maEnabled ? (
          <div className="chart-alert-ma-options">
            <label>
              接近幅度{' '}
              <InputNumber
                aria-label="均线接近幅度"
                disabled={saving}
                min={0}
                max={5}
                step={0.1}
                precision={2}
                value={tolerance}
                onChange={setTolerance}
                suffix="%"
              />
            </label>
            <p>采用前复权日 K，与当前图表周期无关。包含当日实时价格重算均线；进入均线上下设定幅度内，或价格穿越均线时提醒。</p>
          </div>
        ) : null}
      </div>
      {error ? <Alert type="error" showIcon title={error} /> : null}
      <p className="dialog-intro">
        保存后由项目统一监控，关闭图表不影响提醒。应用运行且行情连接正常时生效；可在提醒中心停用、重新启用和查看触发记录。
      </p>
    </Modal>
  );
}
