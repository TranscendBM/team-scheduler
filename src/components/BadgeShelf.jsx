import { useState } from 'react'
import BadgeMedal from './BadgeMedal'
import { BADGE_TYPE_LABEL } from '../utils/badges'

const ROLE_LABEL = { designer: '設計師', planner: 'Planner' }
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Helvetica Neue", "Microsoft JhengHei", sans-serif'
const PREVIEW_COUNT = 8

// 紀念章列：個人首頁(自己的章)與工作室成員面板(同事的章)共用。
// 刻意不顯示章的總數、不排名、不比較；只呈現一枚一枚的專案記憶。newIds：剛獲得、還沒看過的章，會標「新」。
export default function BadgeShelf({ badges, newIds = [], title = '專案紀念章', emptyText = '專案結案後，參與的專案會在這裡留下紀念章。', compact = false, defaultAll = false }) {
  const [all, setAll] = useState(defaultAll)
  const list = all ? badges : badges.slice(0, PREVIEW_COUNT)
  const fresh = new Set(newIds)
  return (
    <section style={{ fontFamily: FONT }} aria-label={title}>
      <div className="flex items-baseline justify-between mb-2">
        <h3 className={`${compact ? 'text-[14px]' : 'text-[15px]'} font-semibold text-[#1d1d1f]`}>{title}</h3>
        {badges.length > PREVIEW_COUNT && (
          <button type="button" onClick={() => setAll(v => !v)} className="text-[12px] text-[#007AFF] hover:underline">
            {all ? '收合' : '全部 ›'}
          </button>
        )}
      </div>
      {badges.length === 0 ? (
        <p className="text-[13px] text-[#86868b]">{emptyText}</p>
      ) : (
        <ul className={all ? 'grid grid-cols-3 sm:grid-cols-4 gap-x-2 gap-y-3' : 'flex gap-3 overflow-x-auto pb-1 -mx-1 px-1 snap-x [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'}>
          {list.map(b => (
            <li key={b.id} className={`${all ? '' : 'flex-shrink-0 w-[72px] snap-start'} text-center`}
              title={`${b.name}（${BADGE_TYPE_LABEL[b.type] || ''}・${b.year}${ROLE_LABEL[b.role] ? `・${ROLE_LABEL[b.role]}` : ''}）`}>
              <div className="relative inline-block">
                <BadgeMedal type={b.type} year={b.year} size={compact ? 52 : 60} title={b.name} />
                {fresh.has(b.id) && (
                  <span className="absolute -top-1 -right-2 text-[10px] font-semibold text-white bg-[#FF3B30] rounded-full px-1.5 py-0.5 leading-none">新</span>
                )}
              </div>
              <p className="text-[11px] leading-tight text-[#1d1d1f] mt-1 line-clamp-2 break-words">{b.name}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
