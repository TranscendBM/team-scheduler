import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { collection, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase'
import CompanionModel from './CompanionModel'
import AvatarPreviewModal from './AvatarPreviewModal'
import { buildTeamHighlights } from '../utils/teamHighlights'
import { loadAvatarManifest, personModelUrl, EMPTY_MANIFEST } from '../utils/avatarManifest'
import { tbdLabel } from '../utils/tradeshowCountdown'

// Apple 風格：淺灰底加很淡的柔和色塊、毛玻璃卡片(半透明白 + backdrop-blur)、細分隔線、單一系統藍強調色、系統字體。沒有裝飾圖案和 emoji
const LINKS = { tradeshow: '/tradeshow-list', event: '/projects/event', award: '/projects/award', design: '/projects/design', seasonal_kv: '/projects/design' }
const TYPE_NAME = { tradeshow: '秀展', event: '活動', award: '報獎', design: '設計', seasonal_kv: '設計' }
// iOS 系統色：藍、橘、綠、紫
const TYPE_DOT = { tradeshow: '#007AFF', event: '#FF9500', award: '#34C759', design: '#AF52DE', seasonal_kv: '#AF52DE' }
const BLUE = '#007AFF'
const GRAY = '#86868b'
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Helvetica Neue", "Microsoft JhengHei", sans-serif'
const MAX_ITEMS = 4

function dateText(i) {
  if (i.dateTbd) return tbdLabel({ dateTbd: true, startDate: i.startDate })
  if (!i.startDate) return ''
  const s = i.startDate.slice(5).replace('-', '/')
  const e = (i.endDate || '').slice(5).replace('-', '/')
  return e && e !== s ? `${s}–${e}` : s
}

function MemberCard({ person, items, ongoingCount, modelUrl }) {
  const [failedUrl, setFailedUrl] = useState('')
  const [enlarge, setEnlarge] = useState(false)
  const failModel = useCallback(() => setFailedUrl(modelUrl), [modelUrl])
  const noop = useCallback(() => {}, [])
  const show3d = !!modelUrl && failedUrl !== modelUrl
  return (
    <div className="min-w-0 rounded-[22px] p-4 bg-white/90 supports-[backdrop-filter]:bg-white/55 backdrop-blur-xl backdrop-saturate-150 ring-1 ring-white/70 shadow-[0_8px_30px_rgba(0,0,0,0.06)]">
      <div className="flex items-center gap-4">
        {show3d ? (
          // 3D 角色：沒有底色、沒有框線；進入畫面才開始載入，可拖曳旋轉，點右上角放大
          <div className="relative w-[112px] h-[136px] flex-shrink-0">
            <CompanionModel src={modelUrl} tone="info" onTap={noop} onError={failModel} label={`${person.name}的 3D 頭像`} />
            <button type="button" onClick={() => setEnlarge(true)} title="放大" aria-label={`放大${person.name}的 3D 頭像`}
              className="absolute top-0 right-0 w-6 h-6 text-[11px] leading-none rounded-full bg-white/70 backdrop-blur text-gray-600 hover:bg-white shadow-sm transition-colors">⤢</button>
          </div>
        ) : (
          <div className="w-16 h-16 rounded-full bg-white/70 text-gray-500 text-xl font-medium flex items-center justify-center flex-shrink-0">
            {String(person.name || '?').charAt(0)}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-[19px] leading-tight font-semibold text-[#1d1d1f] truncate">{person.name}</p>
          <p className="text-[13px] mt-0.5" style={{ color: GRAY }}>{person.role === 'designer' ? '設計師' : 'Planner'}</p>
          {ongoingCount > 0 && (
            <span className="inline-block mt-1.5 text-[11px] font-medium rounded-full px-2 py-0.5" style={{ color: BLUE, background: 'rgba(0,122,255,0.12)' }}>
              進行中 {ongoingCount}
            </span>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <p className="text-[13px] mt-3 pt-3 border-t border-black/5" style={{ color: GRAY }}>近期沒有大型工作或專案</p>
      ) : (
        <ul className="mt-3 border-t border-black/5">
          {items.slice(0, MAX_ITEMS).map(i => (
            <li key={i.id} className="border-b border-black/5 last:border-b-0">
              <Link to={LINKS[i.type] || '/projects/event'} title={`${TYPE_NAME[i.type] || ''}・${i.name}`}
                className="flex items-center gap-2 py-2 text-[13px] hover:bg-white/60 -mx-2 px-2 rounded-lg transition-colors">
                <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: TYPE_DOT[i.type] || GRAY }} aria-hidden="true" />
                <span className="flex-shrink-0 w-7" style={{ color: GRAY }}>{TYPE_NAME[i.type] || ''}</span>
                <span className={`truncate flex-1 min-w-0 ${i.ongoing ? 'font-semibold text-[#1d1d1f]' : 'text-[#1d1d1f]'}`}>{i.name}</span>
                <span className="whitespace-nowrap tabular-nums text-[12px]" style={{ color: i.ongoing ? BLUE : GRAY }}>{dateText(i)}</span>
                <span className="text-[#c7c7cc] text-sm leading-none" aria-hidden="true">›</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {items.length > MAX_ITEMS && <p className="text-[12px] mt-1" style={{ color: GRAY }}>另有 {items.length - MAX_ITEMS} 項</p>}
      {enlarge && <AvatarPreviewModal name={person.name} src={modelUrl} onClose={() => setEnlarge(false)} />}
    </div>
  )
}

// 主管儀表板：全部組員的頭像 + 各自近期負責的大型工作／專案。只有主管看得到(users 集合只有主管讀得到全表)
export default function TeamHighlights({ people, projects, today }) {
  const [users, setUsers] = useState([])
  const [manifest, setManifest] = useState(EMPTY_MANIFEST)
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'users'), snap => setUsers(snap.docs.map(d => ({ id: d.id, ...d.data() }))))
    loadAvatarManifest().then(setManifest)
    return unsub
  }, [])

  const rows = useMemo(() => buildTeamHighlights({ people, projects, today }), [people, projects, today])
  // 人員管理的公司信箱 ↔ 登入帳號的通知信箱，用來找每個人的 3D 頭像(跟人員管理頁同一套)
  const loginOf = (person) => {
    const e = String(person.email || '').trim().toLowerCase()
    return e ? users.find(u => String(u.notifyEmail || '').trim().toLowerCase() === e) || null : null
  }

  if (rows.length === 0) return null
  return (
    <section className="relative overflow-hidden rounded-[24px] bg-[#f5f5f7] p-5 sm:p-6 mb-6" style={{ fontFamily: FONT }}>
      <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
        <div className="absolute -top-16 -left-10 w-72 h-72 rounded-full blur-3xl" style={{ background: 'rgba(0,122,255,0.22)' }} />
        <div className="absolute top-1/3 -right-16 w-80 h-80 rounded-full blur-3xl" style={{ background: 'rgba(175,82,222,0.18)' }} />
        <div className="absolute -bottom-20 left-1/4 w-80 h-72 rounded-full blur-3xl" style={{ background: 'rgba(255,149,0,0.16)' }} />
      </div>
      <div className="relative">
      <div className="flex items-baseline justify-between gap-3 mb-4">
        <div className="min-w-0">
          <h2 className="text-[22px] leading-tight font-semibold tracking-tight text-[#1d1d1f]">團隊近期重點</h2>
          <p className="text-[13px] mt-0.5" style={{ color: GRAY }}>秀展、活動、報獎、設計專案・進行中與未來三個月</p>
        </div>
        <Link to="/people" className="text-[13px] whitespace-nowrap hover:underline" style={{ color: BLUE }}>人員管理 ›</Link>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {rows.map(r => (
          <MemberCard key={r.person.id} person={r.person} items={r.items} ongoingCount={r.ongoingCount}
            modelUrl={personModelUrl(r.person, loginOf(r.person), manifest)} />
        ))}
      </div>
      </div>
    </section>
  )
}
