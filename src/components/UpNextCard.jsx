import { useState } from 'react'
import { Link } from 'react-router-dom'
import { groupAttention, countAttention } from '../utils/attention'

const GRAY = '#86868b'
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Helvetica Neue", "Microsoft JhengHei", sans-serif'
const TONE = {
  overdue: { color: '#D70015', bg: 'rgba(255,59,48,0.10)' },
  today: { color: '#B25000', bg: 'rgba(255,149,0,0.20)' },
  now: { color: '#007AFF', bg: 'rgba(0,122,255,0.10)' },
  soon: { color: '#C77700', bg: 'rgba(255,149,0,0.12)' },
  normal: { color: GRAY, bg: 'rgba(0,0,0,0.05)' },
}
const SUMMARY = [
  { key: 'overdue', label: '已逾期' },
  { key: 'today', label: '今天到期' },
  { key: 'soon', label: '即將到期' },
]
const PREVIEW = 6

// 首頁「待處理與近期交期」(個人版與主管版共用)：逾期、今天到期、即將到期分開統計與分組顯示，
// 每筆帶項目名稱、日期、目前階段，資料有明確依據時才顯示下一步。資料由 utils/upNext.js(個人)或 utils/attention.js(主管)產生。
export default function UpNextCard({ items, title = '待處理與近期交期', emptyText = '近期沒有待辦的交期，今天可以輕鬆一點。' }) {
  const [all, setAll] = useState(false)
  const counts = countAttention(items)
  const shown = all ? items : items.slice(0, PREVIEW)
  const groups = groupAttention(shown)
  return (
    <section className="mb-6 rounded-[22px] bg-white p-5 ring-1 ring-black/5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]" style={{ fontFamily: FONT }} aria-label={title}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 mb-1">
        <h2 className="text-base font-semibold text-[#1d1d1f]">{title}</h2>
        {SUMMARY.map(s => counts[s.key] > 0 && (
          <span key={s.key} className="text-xs font-medium rounded-full px-2 py-0.5" style={{ color: TONE[s.key].color, background: TONE[s.key].bg }}>
            {s.label} {counts[s.key]}
          </span>
        ))}
      </div>
      {items.length === 0 ? (
        <p className="text-xs py-2" style={{ color: GRAY }}>{emptyText}</p>
      ) : (
        <>
          {groups.map(g => (
            <div key={g.key} className="mt-2">
              <p className="text-xs font-medium mb-0.5" style={{ color: TONE[g.tones[0]].color }}>{g.label}</p>
              <ul>
                {g.rows.map(i => {
                  const t = TONE[i.tone] || TONE.normal
                  return (
                    <li key={i.key} className="border-b border-black/5 last:border-b-0">
                      <Link to={i.link} className="flex items-center gap-3 py-2.5 hover:bg-black/[0.03] -mx-2 px-2 rounded-lg transition-colors">
                        <span className="text-xs w-11 flex-shrink-0" style={{ color: GRAY }}>{i.tag}</span>
                        <span className="flex-1 min-w-0">
                          <span className="block truncate text-sm text-[#1d1d1f]">{i.title}</span>
                          {(i.sub || i.next) && (
                            <span className="block truncate text-xs" style={{ color: GRAY }}>
                              {i.sub}{i.next ? `${i.sub ? '・' : ''}下一步：${i.next.replace(/^下一階段：/, '')}` : ''}
                            </span>
                          )}
                        </span>
                        <span className="text-xs font-medium rounded-full px-2 py-0.5 whitespace-nowrap" style={{ color: t.color, background: t.bg }}>{i.when}</span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
          {items.length > PREVIEW && (
            <button type="button" onClick={() => setAll(v => !v)} aria-expanded={all}
              className="mt-2 text-xs text-[#007AFF] hover:underline">
              {all ? '收合' : `顯示全部 ${items.length} 項 ›`}
            </button>
          )}
        </>
      )}
    </section>
  )
}
