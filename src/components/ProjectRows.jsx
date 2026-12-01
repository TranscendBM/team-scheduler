import { Link } from 'react-router-dom'
import { withOpen } from '../utils/openLink'
import { tbdLabel, daysBetween } from '../utils/tradeshowCountdown'

// 「近期負責的工作」清單列(iOS 清單風格)：類型色點、類型、專案名稱、日期、›。
// 部門工作室(儀表板)的成員面板用。
export const PROJECT_LINKS = { tradeshow: '/tradeshow-list', event: '/projects/event', award: '/projects/award', design: '/projects/design', seasonal_kv: '/projects/design' }
export const PROJECT_TYPE_NAME = { tradeshow: '秀展', event: '活動', award: '報獎', design: '設計', seasonal_kv: '設計' }
// iOS 系統色：藍、橘、綠、紫
export const PROJECT_TYPE_DOT = { tradeshow: '#007AFF', event: '#FF9500', award: '#34C759', design: '#AF52DE', seasonal_kv: '#AF52DE' }
const ROLE_NAME = { designer: '設計師', planner: 'Planner' }
const BLUE = '#007AFF'
const GRAY = '#86868b'

export function projectDateText(i) {
  if (i.dateTbd) return tbdLabel({ dateTbd: true, startDate: i.startDate })
  if (!i.startDate) return ''
  const s = i.startDate.slice(5).replace('-', '/')
  const e = (i.endDate || '').slice(5).replace('-', '/')
  return e && e !== s ? `${s}–${e}` : s
}

// 詳細版右側的小字：進行中 / 日期待定 / 還有 N 天
function countdownText(i, today) {
  if (i.ongoing) return '進行中'
  if (i.dateTbd) return '日期待定'
  if (!today || !i.startDate) return ''
  const d = daysBetween(today, i.startDate)
  return d <= 0 ? '' : d === 1 ? '明天' : `還有 ${d} 天`
}

// detailed：成員面板用的寬版，多顯示他在這個專案的職務、分公司與地點，以及倒數天數
export default function ProjectRows({ items, max = 4, emptyText = '近期沒有大型工作或專案', detailed = false, today }) {
  if (items.length === 0) {
    return <p className="text-xs mt-3 pt-3 border-t border-black/5" style={{ color: GRAY }}>{emptyText}</p>
  }
  return (
    <>
      <ul className="mt-3 border-t border-black/5">
        {items.slice(0, max).map(i => (
          <li key={i.id} className="border-b border-black/5 last:border-b-0">
            {detailed ? (
              <Link to={withOpen(PROJECT_LINKS[i.type] || '/projects/event', i.id)} title={`${PROJECT_TYPE_NAME[i.type] || ''}・${i.name}`}
                className="flex items-start gap-2.5 py-3 hover:bg-white/60 -mx-2 px-2 rounded-lg transition-colors">
                <span className="w-2 h-2 rounded-full flex-shrink-0 mt-[7px]" style={{ background: PROJECT_TYPE_DOT[i.type] || GRAY }} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className={`block text-sm break-words ${i.ongoing ? 'font-semibold' : ''} text-[#1d1d1f]`}>{i.name}</span>
                  <span className="block text-note mt-0.5" style={{ color: GRAY }}>
                    {[PROJECT_TYPE_NAME[i.type], ROLE_NAME[i.role] && `擔任${ROLE_NAME[i.role]}`, i.office, i.location].filter(Boolean).join('・')}
                  </span>
                </span>
                <span className="text-right whitespace-nowrap flex-shrink-0">
                  <span className="block text-xs tabular-nums text-[#1d1d1f]">{projectDateText(i)}</span>
                  <span className="block text-note mt-0.5" style={{ color: i.ongoing ? BLUE : GRAY }}>{countdownText(i, today)}</span>
                </span>
                <span className="text-[#c7c7cc] text-sm leading-none mt-1" aria-hidden="true">›</span>
              </Link>
            ) : (
              <Link to={withOpen(PROJECT_LINKS[i.type] || '/projects/event', i.id)} title={`${PROJECT_TYPE_NAME[i.type] || ''}・${i.name}`}
                className="flex items-center gap-2 py-2 text-xs hover:bg-white/60 -mx-2 px-2 rounded-lg transition-colors">
                <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: PROJECT_TYPE_DOT[i.type] || GRAY }} aria-hidden="true" />
                <span className="flex-shrink-0 w-7" style={{ color: GRAY }}>{PROJECT_TYPE_NAME[i.type] || ''}</span>
                <span className={`truncate flex-1 min-w-0 ${i.ongoing ? 'font-semibold text-[#1d1d1f]' : 'text-[#1d1d1f]'}`}>{i.name}</span>
                <span className="whitespace-nowrap tabular-nums text-xs" style={{ color: i.ongoing ? BLUE : GRAY }}>{projectDateText(i)}</span>
                <span className="text-[#c7c7cc] text-sm leading-none" aria-hidden="true">›</span>
              </Link>
            )}
          </li>
        ))}
      </ul>
      {items.length > max && <p className="text-note mt-1" style={{ color: GRAY }}>另有 {items.length - max} 項</p>}
    </>
  )
}
