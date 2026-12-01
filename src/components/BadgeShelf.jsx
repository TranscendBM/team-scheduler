import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import BadgeMedal from './BadgeMedal'
import MaterialIcon from './MaterialIcon'
import { BADGE_TYPE_LABEL, groupBadges } from '../utils/badges'

const ROLE_LABEL = { designer: '設計師', planner: 'Planner' }
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Helvetica Neue", "Microsoft JhengHei", sans-serif'
const PREVIEW_COUNT = 6

// 2026-10-01 → 2026/10/1；格式不對就原樣
const fmtDate = (d) => {
  const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  return m ? `${m[1]}/${Number(m[2])}/${Number(m[3])}` : String(d || '')
}

// 點章後的詳情：專案名稱、類型、年份、參與身分、結案日期。缺少的資料不顯示(不留空白列)。
// 專案目前沒有成果連結或主視覺欄位，所以不顯示；之後專案資料有了再接。
function BadgeDetail({ badge, onClose }) {
  const closeRef = useRef(null)
  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  const rows = [
    ['類型', BADGE_TYPE_LABEL[badge.type]],
    ['年份', badge.year ? String(badge.year) : ''],
    ['參與身分', ROLE_LABEL[badge.role]],
    ['結案日期', badge.closeDate ? fmtDate(badge.closeDate) : ''],
  ].filter(([, v]) => v)
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={`${badge.name} 專案紀念章`} style={{ fontFamily: FONT }}>
      <div className="absolute inset-0 bg-black/30 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative w-full max-w-sm rounded-[24px] bg-white p-6 shadow-2xl ring-1 ring-black/5">
        <button ref={closeRef} type="button" onClick={onClose} aria-label="關閉"
          className="absolute top-3 right-3 w-9 h-9 rounded-full bg-black/5 hover:bg-black/10 text-gray-600 text-xl leading-none">×</button>
        <div className="flex flex-col items-center text-center">
          <BadgeMedal type={badge.type} abbr={badge.abbr} size={96} title={badge.name} />
          <h2 className="mt-3 text-lg font-semibold text-[#1d1d1f] break-words">{badge.name}</h2>
        </div>
        <dl className="mt-4 divide-y divide-black/5 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-4 py-2">
              <dt className="text-[#86868b]">{k}</dt>
              <dd className="text-[#1d1d1f] text-right">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>,
    document.body
  )
}

// 紀念章列：個人首頁(自己的章)與工作室成員面板(同事的章)共用。
// 預設只顯示最近 6 枚，其餘按「查看全部」展開(展開後 grouped 時依專案類型分組)。點任一枚看詳情。
// 刻意不顯示章的總數、不排名、不比較；只呈現一枚一枚的專案記憶。newIds：剛獲得、還沒看過的章，會標「新」。
export default function BadgeShelf({ badges, newIds = [], title = '專案紀念章', emptyText = '專案結案後，參與的專案會在這裡留下紀念章。', compact = false, grouped = false }) {
  const [all, setAll] = useState(false)
  const [selected, setSelected] = useState(null)
  const list = all ? badges : badges.slice(0, PREVIEW_COUNT)
  const fresh = new Set(newIds)
  const renderBadge = (b, inGrid) => (
    <li key={b.id} className={`${inGrid ? '' : 'flex-shrink-0 w-[72px] snap-start'} text-center`}>
      <button type="button" onClick={() => setSelected(b)} aria-label={`${b.name}，查看專案紀念章詳情`}
        className="w-full rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF] hover:bg-black/[0.03] transition-colors py-0.5">
        <div className="relative inline-block">
          <BadgeMedal type={b.type} abbr={b.abbr} size={compact ? 52 : 60} title={b.name} />
          {fresh.has(b.id) && (
            <span className="absolute -top-1 -right-2 text-xs font-semibold text-white bg-[#FF3B30] rounded-full px-1.5 py-0.5 leading-none">新</span>
          )}
        </div>
        <p className="text-xs leading-tight text-[#1d1d1f] mt-1 line-clamp-2 break-words">{b.name}</p>
        <p className="text-note text-[#86868b] mt-0.5">{b.year}</p>
      </button>
    </li>
  )
  const showToggle = badges.length > PREVIEW_COUNT
  return (
    <section style={{ fontFamily: FONT }} aria-label={title}>
      <div className="flex items-baseline justify-between mb-2">
        <h3 className={`${compact ? 'text-sm' : 'text-base'} font-semibold text-[#1d1d1f]`}>{title}</h3>
        {showToggle && (
          <button type="button" onClick={() => setAll(v => !v)} aria-expanded={all} className="text-xs text-[#007AFF] hover:underline">
            {all ? '收合' : '查看全部 ›'}
          </button>
        )}
      </div>
      {badges.length === 0 ? (
        <p className="text-xs text-[#86868b]">{emptyText}</p>
      ) : grouped && all ? (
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
      {selected && <BadgeDetail badge={selected} onClose={() => setSelected(null)} />}
    </section>
  )
}
