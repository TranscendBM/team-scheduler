import { Link } from 'react-router-dom'
import { withOpen } from '../utils/openLink'
import { categoryMeta, launchStatus, stageMeta, STAGES, stageIndex } from '../utils/newProducts'

const GRAY = '#86868b'
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Helvetica Neue", "Microsoft JhengHei", sans-serif'
const MAX = 8

// 階段晶片：離上線越近顏色越「實」；設計階段是設計師真正在做的事，用藍色強調
function stageStyle(p) {
  const key = stageMeta(p.stage).key
  if (key === 'design' || key === 'design_confirm') return { color: '#007AFF', bg: 'rgba(0,122,255,0.10)' }
  return { color: GRAY, bg: 'rgba(0,0,0,0.05)' }
}

// 設計師個人首頁「我負責的新品上官網」：依「產品線負責人」自動對應到我的新品(還沒上線的)，
// 預計上線日近的在前；逾期紅、7 天內琥珀。資料來源是新品追蹤(newProducts)，不必另外填寫。
export default function MyNewProductsCard({ items, today, title = '我負責的新品上官網', liveCount = 0 }) {
  if (items.length === 0 && liveCount === 0) return null
  const shown = items.slice(0, MAX)
  return (
    <section className="mb-6 rounded-[22px] bg-white p-5 ring-1 ring-black/5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]" style={{ fontFamily: FONT }} aria-label={title}>
      <div className="flex items-baseline justify-between mb-1">
        <h2 className="text-base font-semibold text-[#1d1d1f]">{title} <span className="text-xs font-normal" style={{ color: GRAY }}>{items.length} 項進行中{liveCount > 0 ? `・已上線 ${liveCount} 項` : ''}</span></h2>
        <Link to="/new-products" className="text-xs text-[#007AFF] hover:underline">查看全部 ›</Link>
      </div>
      <ul>
        {shown.map(p => {
          const st = launchStatus(p, today)
          const ss = stageStyle(p)
          const cat = categoryMeta(p.line, p.category)
          return (
            <li key={p.id} className="border-b border-black/5 last:border-b-0">
              <Link to={withOpen('/new-products', p.id)} className="flex items-center gap-3 py-2.5 hover:bg-black/[0.03] -mx-2 px-2 rounded-lg transition-colors">
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-[#1d1d1f] truncate">{p.model}</p>
                  <p className="text-xs truncate" style={{ color: GRAY }}>{cat?.label || p.category}</p>
                </div>
                <span className="text-xs font-medium rounded-full px-2 py-0.5 whitespace-nowrap" style={{ color: ss.color, background: ss.bg }}>
                  {stageMeta(p.stage).label}・{stageIndex(p.stage) + 1}/{STAGES.length - 1}
                </span>
                <span className="text-xs whitespace-nowrap tabular-nums w-[84px] text-right"
                  style={{ color: st?.tone === 'overdue' ? '#D70015' : st?.tone === 'soon' ? '#C77700' : GRAY }}>
                  {st?.tone === 'overdue' ? `逾期 ${st.days} 天` : p.launchDate ? `${p.launchDate.slice(5).replace('-', '/')} 上線` : '日期未定'}
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
      {items.length > MAX && <p className="text-note mt-1" style={{ color: GRAY }}>另有 {items.length - MAX} 項</p>}
    </section>
  )
}
