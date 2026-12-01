import { Link } from 'react-router-dom'

const GRAY = '#86868b'
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Helvetica Neue", "Microsoft JhengHei", sans-serif'
const TONE = {
  overdue: { color: '#D70015', bg: 'rgba(255,59,48,0.10)' },
  today: { color: '#B25000', bg: 'rgba(255,149,0,0.20)' },
  now: { color: '#007AFF', bg: 'rgba(0,122,255,0.10)' },
  soon: { color: '#C77700', bg: 'rgba(255,149,0,0.12)' },
  normal: { color: GRAY, bg: 'rgba(0,0,0,0.05)' },
}

// 個人首頁「接下來」：我的近期交期與進行中的工作，依時間排序(逾期置頂)。資料由 utils/upNext.js 推導。
export default function UpNextCard({ items }) {
  return (
    <section className="mb-6 rounded-[22px] bg-white p-5 ring-1 ring-black/5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]" style={{ fontFamily: FONT }} aria-label="接下來">
      <h2 className="text-base font-semibold text-[#1d1d1f] mb-1">接下來</h2>
      {items.length === 0 ? (
        <p className="text-xs py-2" style={{ color: GRAY }}>近期沒有待辦的交期，今天可以輕鬆一點。</p>
      ) : (
        <ul>
          {items.map(i => {
            const t = TONE[i.tone] || TONE.normal
            return (
              <li key={i.key} className="border-b border-black/5 last:border-b-0">
                <Link to={i.link} className="flex items-center gap-3 py-2.5 hover:bg-black/[0.03] -mx-2 px-2 rounded-lg transition-colors">
                  <span className="text-xs w-9 flex-shrink-0" style={{ color: GRAY }}>{i.tag}</span>
                  <span className="flex-1 min-w-0 truncate text-sm text-[#1d1d1f]">{i.title}</span>
                  <span className="text-xs font-medium rounded-full px-2 py-0.5 whitespace-nowrap" style={{ color: t.color, background: t.bg }}>{i.when}</span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
