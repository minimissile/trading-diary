import { useMemo, useState } from 'react';
import { Segmented, Table, type TableColumnsType } from 'antd';
import type { AiSelectionStock } from '../../../shared/strategy/ai-selection';
import { ChartLink } from '../chart/ChartLink';

type CandidateRow = AiSelectionStock & { rank: number; values: Record<string, string> };
const preferredMetrics = [
  /最新价|现价|收盘价/u,
  /^涨跌幅/u,
  /区间涨跌幅|近.*涨幅/u,
  /成交额/u,
  /换手率/u,
  /量比/u,
  /20.*均线/u,
  /市盈率/u,
];
const metricPriority = (label: string): number => {
  const index = preferredMetrics.findIndex((pattern) => pattern.test(label));
  return index < 0 ? preferredMetrics.length : index;
};

// 仅用于表格排序和涨跌着色，界面仍保留平台返回的原始展示值。
function metricNumber(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(万亿|亿|万|千)?(?:%|元|股|手|倍|天)?$/u.exec(
    value.replace(/[,，\s]/gu, '').replace(/−/gu, '-'),
  );
  if (!match) return null;
  const units: Record<string, number> = { 千: 1e3, 万: 1e4, 亿: 1e8, 万亿: 1e12 };
  const number = Number(match[1]) * (units[match[2] ?? ''] ?? 1);
  return Number.isFinite(number) ? number : null;
}

function metricHeader(label: string): { name: string; date: string } {
  const dateIndex = label.search(/(?:19|20)\d{2}[./-]?\d{2}[./-]?\d{2}/u);
  if (dateIndex < 0) return { name: label, date: '' };
  return {
    name: label.slice(0, dateIndex).replace(/[-–\s[(（]+$/gu, ''),
    date: label.slice(dateIndex).replace(/[\])）]+$/gu, ''),
  };
}

export function AiSelectionResultsTable({
  stocks,
  selectedKeys,
  onSelect,
  disabled,
}: {
  stocks: AiSelectionStock[];
  selectedKeys: string[];
  onSelect: (keys: string[]) => void;
  disabled: boolean;
}): React.JSX.Element {
  const [mode, setMode] = useState('common');
  const { rows, labels } = useMemo(
    () => ({
      rows: stocks.map((stock, index) => ({
        ...stock,
        rank: index + 1,
        values: Object.fromEntries(stock.metrics.map((metric) => [metric.label, metric.value])),
      })),
      labels: [...new Set(stocks.flatMap((stock) => stock.metrics.map((metric) => metric.label)))]
        .filter((label) => !/^(?:序号|排名)$/u.test(label.trim()))
        .sort((a, b) => metricPriority(a) - metricPriority(b)),
    }),
    [stocks],
  );
  const visibleLabels = mode === 'all' ? labels : labels.slice(0, 8);
  const columns: TableColumnsType<CandidateRow> = [
    {
      title: '顺序',
      key: 'rank',
      dataIndex: 'rank',
      width: 70,
      fixed: 'left',
      align: 'center',
      sorter: (a, b) => a.rank - b.rank,
    },
    {
      title: '股票',
      key: 'stock',
      width: 156,
      fixed: 'left',
      render: (_, stock) => (
        <span>
          <ChartLink symbol={stock.symbol} items={stocks} title="智能选股">
            {stock.name}
          </ChartLink>
          <small className="ui-cell-secondary">{stock.symbol}</small>
        </span>
      ),
    },
    ...visibleLabels.map((label): TableColumnsType<CandidateRow>[number] => {
      const header = metricHeader(label);
      return {
        key: label,
        title: (
          <span className="ai-selection-column-title" title={label}>
            <span>{header.name}</span>
            {header.date ? <small>{header.date}</small> : null}
          </span>
        ),
        width: header.date.length > 14 ? 218 : 150,
        align: 'right',
        ellipsis: true,
        sorter: (a, b, order) => {
          const av = a.values[label];
          const bv = b.values[label];
          const missing = (value: string | undefined): boolean => !value || /^(?:[-—–]+|null|N\/A)$/iu.test(value.trim());
          if (missing(av) || missing(bv)) return (Number(missing(av)) - Number(missing(bv))) * (order === 'descend' ? -1 : 1);
          const an = metricNumber(av);
          const bn = metricNumber(bv);
          return an !== null && bn !== null ? an - bn : (av ?? '').localeCompare(bv ?? '', 'zh-CN', { numeric: true });
        },
        render: (_, stock) => {
          const value = stock.values[label];
          const number = metricNumber(value);
          const change = /涨跌|涨幅|收益率/u.test(header.name) ? number : null;
          const color = change !== null && change !== 0 ? (change > 0 ? 'ai-selection-value-up' : 'ai-selection-value-down') : '';
          return (
            <span className={`ai-selection-value ${color}`} title={value}>
              {value || '—'}
            </span>
          );
        },
      };
    }),
  ];
  return (
    <>
      <div className="ai-selection-table-toolbar">
        <Segmented
          aria-label="候选股票指标展示"
          size="small"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'common', label: '常用指标' },
            { value: 'all', label: `全部指标 · ${labels.length}` },
          ]}
        />
        <span className="stock-strategy-caption">点击表头排序 · 按住表格左右拖动查看更多 · 指标日期见表头</span>
      </div>
      <Table<CandidateRow>
        className="ai-selection-table"
        rowKey="symbol"
        size="small"
        dataSource={rows}
        columns={columns}
        pagination={{ pageSize: 10, showSizeChanger: false, showTotal: (total) => `共 ${total} 只` }}
        scroll={{ x: 44 + columns.reduce((width, column) => width + Number(column.width), 0), y: 520 }}
        locale={{ emptyText: '平台未返回符合条件的沪深股票，可调整条件后重试' }}
        rowSelection={{
          selectedRowKeys: selectedKeys,
          fixed: true,
          columnWidth: 44,
          onChange: (keys) => onSelect(keys.map(String)),
          getCheckboxProps: () => ({ disabled }),
        }}
      />
    </>
  );
}
