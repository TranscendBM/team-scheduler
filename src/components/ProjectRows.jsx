import { Link } from 'react-router-dom'
import { tbdLabel } from '../utils/tradeshowCountdown'

// 「近期負責的工作」清單列(iOS 清單風格)：類型色點、類型、專案名稱、日期、›。
// 主管儀表板的團隊區塊(TeamHighlights)與部門工作室的成員面板共用。
export const PROJECT_LINKS = { tradeshow: '/tradeshow-list', event: '/projects/event', award: '/projects/award', design: '/projects/design', seasonal_kv: '/projects/design' }
export const PROJECT_TYPE_NAME = { tradeshow: '秀展', event: '活動', award: '報獎', design: '設計', seasonal_kv: '設計' }
// iOS 系統色：藍、橘、綠、紫
export const PROJECT_TYPE_DOT = { tradeshow: '#007AFF', event: '#FF9500', award: '#34C759', design: '#AF52DE', seasonal_kv: '#AF52DE' }
const BLUE = '#007AFF'
const GRAY = '#86868b'

export function projectDateText(i) {
  if (i.dateTbd) return tbdLabel({ dateTbd: true, startDate: i.startDate })
  if (!i.startDate) return ''
  const s = i.startDate.slice(5).replace('-', '/')
  const e = (i.endDate || '').slice(5).replace('-', '/')
  return e && e !== s ? `${s}–${e}` : s
}

export default function ProjectRows({ items, max = 4, emptyText = '近期沒有大型工作或專案' }) {
  if (items.length === 0) {
    return <p className="text-[13px] mt-3 pt-3 border-t border-black/5" style={{ color: GRAY }}>{emptyText}</p>
  }
  return (
    <>
      <ul className="mt-3 border-t border-black/5">
        {items.slice(0, max).map(i => (
          <li key={i.id} className="border-b border-black/5 last:border-b-0">
            <Link to={PROJECT_LINKS[i.type] || '/projects/event'} title={`${PROJECT_TYPE_NAME[i.type] || ''}・${i.name}`}
              className="flex items-center gap-2 py-2 text-[13px] hover:bg-white/60 -mx-2 px-2 rounded-lg transition-colors">
              <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: PROJECT_TYPE_DOT[i.type] || GRAY }} aria-hidden="true" />
              <span className="flex-shrink-0 w-7" style={{ color: GRAY }}>{PROJECT_TYPE_NAME[i.type] || ''}</span>
              <span className={`truncate flex-1 min-w-0 ${i.ongoing ? 'font-semibold text-[#1d1d1f]' : 'text-[#1d1d1f]'}`}>{i.name}</span>
              <span className="whitespace-nowrap tabular-nums text-[12px]" style={{ color: i.ongoing ? BLUE : GRAY }}>{projectDateText(i)}</span>
              <span className="text-[#c7c7cc] text-sm leading-none" aria-hidden="true">›</span>
            </Link>
          </li>
        ))}
      </ul>
      {items.length > max && <p className="text-[12px] mt-1" style={{ color: GRAY }}>另有 {items.length - max} 項</p>}
    </>
  )
}
