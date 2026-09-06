import type { MarketSnapshotView } from '../../../shared/api.types';
import type { InstrumentKind } from '../../../shared/market/types';

const kindLabels: Record<InstrumentKind, string> = { stock: '股票', etf: 'ETF', lof: 'LOF', otc_fund: '场外基金' };
const venues = { SH: '上海', SZ: '深圳', HK: '香港', US: '美国', OTC: '场外' } as const;

export function ChartInstrumentDetail({
  name,
  symbol,
  kind,
  snapshot,
}: {
  name: string;
  symbol: string;
  kind: InstrumentKind;
  snapshot?: MarketSnapshotView;
}): React.JSX.Element {
  const quote = snapshot?.quote;
  const instrument = snapshot?.instrument;
  const fund = snapshot?.fundProfile;
  const isFund = kind !== 'stock';
  const precision = kind === 'otc_fund' || kind === 'etf' || kind === 'lof' ? 4 : 2;
  const price = (value: number | null | undefined): string => number(value, precision);
  const change = quote?.changePercent;
  const tone = change == null || change === 0 ? '' : change > 0 ? 'chart-quote-up' : 'chart-quote-down';
  return (
    <aside className="symbol-chart-detail" id="chart-quote-detail" aria-label="股票与基金详情">
      <strong>{name}</strong>
      <span className="symbol-chart-code">
        {symbol} · {kindLabels[kind]}
      </span>
      <div className={`symbol-chart-detail-price ${tone}`}>
        <b>{price(quote?.price)}</b>
        <div>
          <span>{signed(quote?.change, precision)}</span>
          <span>{percent(change, true)}</span>
        </div>
      </div>
      {kind !== 'otc_fund' ? (
        <DetailGroup
          title="交易行情"
          rows={[
            ['今开', price(quote?.open)],
            ['昨收', price(quote?.prevClose)],
            ['最高', price(quote?.high)],
            ['最低', price(quote?.low)],
            ['振幅', percent(quote?.amplitude)],
            ['换手率', percent(quote?.turnoverRate)],
            ['量比', number(quote?.volumeRatio)],
            ['成交量', amount(quote?.volume)],
            ['成交额', amount(quote?.amount)],
          ]}
        />
      ) : null}
      {kind === 'stock' ? (
        <DetailGroup
          title="估值与市值"
          rows={[
            ['总市值', amount(quote?.totalMarketValue)],
            ['流通市值', amount(quote?.circulatingMarketValue)],
            ['市盈率 TTM', number(quote?.peTtm)],
            ['市净率', number(quote?.pb)],
            ['股息率 TTM', percent(quote?.dividendYieldTtm)],
          ]}
        />
      ) : null}
      {isFund ? (
        <>
          <DetailGroup
            title="基金净值"
            rows={[
              ['单位净值', number(quote?.nav, 4)],
              ['净值日期', quote?.navDate ?? '—'],
              ['估算净值', number(quote?.estimatedNav, 4)],
              ['估算涨跌', percent(quote?.estimatedNavChangePercent, true)],
              ['分红收益率 TTM', percent(quote?.dividendYieldTtm)],
            ]}
          />
          <DetailGroup
            title="基金档案"
            rows={[
              ['基金类型', fund?.category ?? '—'],
              ['基金公司', fund?.fundCompany ?? '—'],
              ['成立日期', fund?.establishDate ?? '—'],
              ['运作方式', fund?.operationModeLabel ?? (fund?.operationMode === 'open' ? '开放式' : '—')],
              ['风险等级', fund?.riskLevel ?? '—'],
              ['申购状态', fund?.purchaseStatus ?? '—'],
              ['赎回状态', fund?.redemptionStatus ?? '—'],
            ]}
          />
        </>
      ) : null}
      {snapshot?.upcomingDividends.length ? (
        <section className="symbol-chart-detail-section">
          <h3>分红安排</h3>
          {snapshot.upcomingDividends.map((event, index) => (
            <div className="symbol-chart-dividend" key={`${event.reportDate}:${event.exDividendDate}:${index}`}>
              <p>{event.planText || '分红方案待披露'}</p>
              <span>除息日 {event.exDividendDate ?? '待定'}</span>
              <span>
                登记日 {event.recordDate ?? '待定'} · 派息日 {event.payDate ?? '待定'}
              </span>
            </div>
          ))}
        </section>
      ) : null}
      <DetailGroup
        title="标的信息"
        rows={[
          ['市场', instrument ? venues[instrument.venue] : '—'],
          ['证券类别', instrument?.securityTypeName ?? kindLabels[kind]],
          ['报价币种', instrument?.quoteCurrency ?? '—'],
          ['数据来源', quote?.source === 'eastmoney' ? '东方财富' : quote?.source === 'yahoo' ? 'Yahoo Finance' : '—'],
          ['行情时间', quote ? new Date(quote.quotedAt ?? quote.fetchedAt).toLocaleString('zh-CN', { hour12: false }) : '—'],
        ]}
      />
    </aside>
  );
}

function DetailGroup({ title, rows }: { title: string; rows: Array<[string, string]> }): React.JSX.Element {
  return (
    <section className="symbol-chart-detail-section">
      <h3>{title}</h3>
      <dl>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function number(value: number | null | undefined, precision = 2): string {
  return value == null || !Number.isFinite(value) ? '—' : value.toFixed(precision);
}
function signed(value: number | null | undefined, precision = 2): string {
  return value == null || !Number.isFinite(value) ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(precision)}`;
}
function percent(value: number | null | undefined, showSign = false): string {
  return value == null || !Number.isFinite(value) ? '—' : `${showSign ? signed(value) : number(value)}%`;
}
function amount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 100_000_000) return `${(value / 100_000_000).toFixed(2)}亿`;
  if (Math.abs(value) >= 10_000) return `${(value / 10_000).toFixed(2)}万`;
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}
