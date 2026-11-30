import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import MemberThumb from './MemberThumb'
import { buildTeamHighlights } from '../utils/teamHighlights'
import { personModelUrl } from '../utils/avatarManifest'
import { derivePresence, PRESENCE_STYLE } from '../utils/presence'
import { useStudioData } from '../utils/useStudioData'

const GRAY = '#86868b'
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Helvetica Neue", "Microsoft JhengHei", sans-serif'
const MAX = 14

// 個人首頁用：自己訂閱資料再交給 StudioPreview(非主管不需要 users)
export function HomeStudioPreview({ today }) {
  const data = useStudioData()
  return <StudioPreview {...data} today={today} />
}

// 個人首頁的「部門工作室」小預覽：一排同事的縮圖(很輕，不載入 3D)，有休息/出差/外出/展覽中的同事會有小色點。點整張進工作室。
export default function StudioPreview({ people, projects, leaves, outings, manifest, today }) {
  const rows = useMemo(() => buildTeamHighlights({ people, projects, today }), [people, projects, today])
  if (rows.length === 0) return null
  const shown = rows.slice(0, MAX)
  return (
    <Link to="/studio" aria-label="進入部門工作室"
      className="block mb-6 rounded-[22px] p-4 bg-white/90 supports-[backdrop-filter]:bg-white/60 backdrop-blur-xl ring-1 ring-black/5 shadow-[0_8px_30px_rgba(0,0,0,0.05)] hover:shadow-[0_12px_34px_rgba(0,0,0,0.09)] transition-shadow"
      style={{ fontFamily: FONT }}>
      <div className="flex items-baseline justify-between mb-2">
        <h2 className="text-[15px] font-semibold text-[#1d1d1f]">部門工作室</h2>
        <span className="text-[12px] text-[#007AFF]">進入 ›</span>
      </div>
      <ul className="flex gap-2 overflow-hidden">
        {shown.map(({ person }) => {
          const presence = derivePresence({ personId: person.id, leaves, outings, projects, today })
          const ps = presence ? PRESENCE_STYLE[presence.kind] : null
          return (
            <li key={person.id} className="relative flex-shrink-0 w-[46px] h-[56px] flex items-end justify-center" title={`${person.name}${presence ? `・${presence.label}` : ''}`}>
              <MemberThumb name={person.name} modelUrl={personModelUrl(person, null, manifest)} person={person} manifest={manifest}
                imgClass="max-h-full max-w-full object-contain select-none" fallbackClass="w-10 h-10 text-sm" />
              {ps && <span className="absolute top-0 right-0 w-2.5 h-2.5 rounded-full ring-2 ring-white" style={{ background: ps.color }} aria-hidden="true" />}
            </li>
          )
        })}
        {rows.length > MAX && <li className="flex-shrink-0 self-center text-[12px] pl-1" style={{ color: GRAY }}>+{rows.length - MAX}</li>}
      </ul>
    </Link>
  )
}
