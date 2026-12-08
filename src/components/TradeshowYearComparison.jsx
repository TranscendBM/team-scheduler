import { useState } from 'react'
import { compareTradeshowYears } from '../utils/tradeshowStats'

const count = n => n.toLocaleString('zh-TW')
const usd = n => `US$${count(n)}`
const percent = n => `${count(n)}%`
const format = (value, formatValue = count) => value == null ? '—' : formatValue(value)
const delta = (current, reference, formatValue = count) => {
  if (current == null || reference == null) return '—'
  const difference = current - reference
  return `${difference > 0 ? '+' : difference < 0 ? '−' : ''}${formatValue(Math.abs(difference))}`
}
const titleCell = 'px-3 py-2 text-left font-medium text-gray-700'
const dataCell = 'whitespace-nowrap px-3 py-2 text-right tabular-nums text-gray-700'
const selectClass = 'rounded-lg border border-gray-300 bg-white px-2 py-1 text-sm text-gray-800'

function ComparisonTable({ label, columnTitle, years, rows }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-gray-200">
      <table aria-label={label} className="w-full min-w-[440px] text-sm">
        <thead className="bg-gray-50">
          <tr>
            <th className={titleCell} scope="col">{columnTitle}</th>
            {years.map(year => <th key={year} className={dataCell} scope="col">{year} 年</th>)}
            <th className={dataCell} scope="col">較前一年</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rows.map(row => (
            <tr key={row.label}>
              <th className={titleCell} scope="row">{row.label}</th>
              {years.map((year, index) => <td key={year} className={dataCell}>{format(row.values[index], row.format)}</td>)}
              <td className={dataCell}>{delta(row.values[0], row.values[1], row.deltaFormat || row.format)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function TradeshowYearComparison({ year, projects, targets }) {
  const [by, setBy] = useState('month')
  const { years, summaries, months, offices } = compareTradeshowYears(projects, targets, year)
  const metric = (label, field, formatValue, deltaFormat) => ({
    label,
    values: summaries.map(summary => summary?.[field] ?? null),
    format: formatValue,
    deltaFormat,
  })
  const metrics = [
    metric('秀展場次', 'count'),
    metric('年度目標', 'target'),
    metric('目標達成率', 'rate', percent, n => `${count(n)} 個百分點`),
    metric('已填預算總額（USD）', 'budget', n => usd(Math.round(n))),
    metric('尚無預算的場次', 'missingBudget'),
  ]
  const detail = by === 'office'
    ? offices.map(row => ({ ...row, label: row.office }))
    : months.map((values, i) => ({ label: `${i + 1} 月`, values }))

  return (
    <section id="sec-year-comparison" aria-labelledby="tradeshow-year-comparison-title"
      className="scroll-mt-14 space-y-4 rounded-xl border border-gray-200 bg-white p-4 mb-6 sm:p-5">
      <div>
        <h2 id="tradeshow-year-comparison-title" className="font-semibold text-gray-800">跨年度比較</h2>
        <p className="mt-1 text-sm text-gray-600">比較頁首選擇的 {year} 年及前兩年（{year - 2}–{year}）。</p>
      </div>
      <ComparisonTable label="跨年度秀展總覽" columnTitle="指標" years={years} rows={metrics} />
      <p className="text-xs text-gray-600">
        較前一年＝{year} 年減 {year - 1} 年。沒有年度資料、預算或目標時以「—」表示；預算不代表實際支出。
      </p>
      <label className="flex w-fit items-center gap-2 text-sm text-gray-600">
        場次明細
        <select className={selectClass} value={by} onChange={event => setBy(event.target.value)}>
          <option value="month">按開始月份</option>
          <option value="office">按分公司</option>
        </select>
      </label>
      {detail.length ? <ComparisonTable label={by === 'office' ? '各分公司跨年度場次' : '各月份跨年度場次'}
        columnTitle={by === 'office' ? '分公司' : '月份'} years={years} rows={detail} />
        : <p className="text-sm text-gray-600">這三年沒有可比較的分公司場次。</p>}
    </section>
  )
}
