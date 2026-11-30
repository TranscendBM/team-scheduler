import { useState } from 'react'
import BadgeMedal from './BadgeMedal'
import MaterialIcon from './MaterialIcon'
import { BADGE_TYPE_LABEL, groupBadges } from '../utils/badges'

const ROLE_LABEL = { designer: '設計師', planner: 'Planner' }
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Helvetica Neue", "Microsoft JhengHei", sans-serif'
const PREVIEW_COUNT = 8

// 紀念章列：個人首頁(自己的章)與工作室成員面板(同事的章)共用。
// 刻意不顯示章的總數、不排名、不比較；只呈現一枚一枚的專案記憶。newIds：剛獲得、還沒看過的章，會標「新」。
export default function BadgeShelf({ badges, newIds = [], title = '專案紀念章', emptyText = '專案結案後，參與的專案會在這裡留下紀念章。', compact = false, defaultAll = false, grouped = false }) {
  const [all, setAll] = useState(defaultAll)
  const list = all ? badges : badges.slice(0, PREVIEW_COUNT)
  const fresh = new Set(newIds)
  const renderBadge = (b, inGrid) => (
    <li key={b.id} className={`${inGrid ? '' : 'flex-shrink-0 w-[72px] snap-start'} text-center`}
      title={`${b.name}（${BADGE_TYPE_LABEL[b.type] || ''}・${b.year}${ROLE_LABEL[b.role] ? `・${ROLE_LABEL[b.role]}` : ''}）`}>
      <div className="relative inline-block">
        <BadgeMedal type={b.type} size={compact ? 52 : 60} title={b.name} />
        {fresh.has(b.id) && (
          <span className="absolute -top-1 -right-2 text-xs font-semibold text-white bg-[#FF3B30] rounded-full px-1.5 py-0.5 leading-none">新</span>
        )}
      </div>
      <p className="text-xs leading-tight text-[#1d1d1f] mt-1 line-clamp-2 break-words">{b.name}</p>
      <p className="text-note text-[#86868b] mt-0.5">{b.year}</p>
    </li>
  )
  return (
    <section style={{ fontFamily: FONT }} aria-label={title}>
      <div className="flex items-baseline justify-between mb-2">
        <h3 className={`${compact ? 'text-sm' : 'text-base'} font-semibold text-[#1d1d1f]`}>{title}</h3>
        {!grouped && badges.length > PREVIEW_COUNT && (
          <button type="button" onClick={() => setAll(v => !v)} className="text-xs text-[#007AFF] hover:underline">
            {all ? '收合' : '全部 ›'}
          </button>
        )}
      </div>
      {badges.length === 0 ? (
        <p className="text-xs text-[#86868b]">{emptyText}</p>
      ) : grouped ? (
        <div className="space-y-4">
          {groupBadges(badges).map(g => (
            <div key={g.key}>
              <p className="flex items-center gap-1.5 text-sm font-medium text-[#1d1d1f] mb-2">
                <MaterialIcon name={g.icon} size={18} color="#86868b" />
                {g.label}
              </p>
              <ul className="grid grid-cols-3 sm:grid-cols-4 gap-x-2 gap-y-3">
                {g.badges.map(b => renderBadge(b, true))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <ul className={all ? 'grid grid-cols-3 sm:grid-cols-4 gap-x-2 gap-y-3' : 'flex gap-3 overflow-x-auto pb-1 -mx-1 px-1 snap-x [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'}>
          {list.map(b => renderBadge(b, all))}
        </ul>
      )}
    </section>
  )
}
