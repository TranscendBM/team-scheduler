import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { collection, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase'
import CompanionModel from './CompanionModel'
import AvatarPreviewModal from './AvatarPreviewModal'
import { buildTeamHighlights } from '../utils/teamHighlights'
import { loadAvatarManifest, personModelUrl, EMPTY_MANIFEST } from '../utils/avatarManifest'
import { tbdLabel } from '../utils/tradeshowCountdown'

const LINKS = { tradeshow: '/tradeshow-list', event: '/projects/event', award: '/projects/award', design: '/projects/design', seasonal_kv: '/projects/design' }
// 遊樂園票券上的小圖示：秀展=馬戲團帳篷、活動=派對、報獎=獎盃、設計=調色盤
const RIDE_ICON = { tradeshow: '🎪', event: '🎉', award: '🏆', design: '🎨', seasonal_kv: '🎨' }
const TYPE_NAME = { tradeshow: '秀展', event: '活動', award: '報獎', design: '設計', seasonal_kv: '設計' }
const MAX_ITEMS = 4
const BULBS = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7', '#ec4899']

function dateText(i) {
  if (i.dateTbd) return tbdLabel({ dateTbd: true, startDate: i.startDate })
  if (!i.startDate) return ''
  const s = i.startDate.slice(5).replace('-', '/')
  const e = (i.endDate || '').slice(5).replace('-', '/')
  return e && e !== s ? `${s}~${e}` : s
}

// 摩天輪(純裝飾)：外圈、輻條、8 個彩色車廂，整個輪子緩慢旋轉
function FerrisWheel() {
  const cabins = Array.from({ length: 8 }, (_, k) => {
    const a = (k * Math.PI) / 4
    return { x: 50 + 34 * Math.cos(a), y: 46 + 34 * Math.sin(a), c: BULBS[k % BULBS.length] }
  })
  return (
    <svg viewBox="0 0 100 100" className="w-24 h-24" aria-hidden="true">
      <path d="M50 46 L32 96 M50 46 L68 96" stroke="#94a3b8" strokeWidth="3" strokeLinecap="round" fill="none" />
      <g className="park-wheel" style={{ transformOrigin: '50px 46px' }}>
        <circle cx="50" cy="46" r="34" fill="none" stroke="#64748b" strokeWidth="2.5" />
        <circle cx="50" cy="46" r="20" fill="none" stroke="#94a3b8" strokeWidth="1.5" />
        {cabins.map((c, k) => (
          <g key={k}>
            <line x1="50" y1="46" x2={c.x} y2={c.y} stroke="#94a3b8" strokeWidth="1.5" />
            <circle cx={c.x} cy={c.y} r="4.5" fill={c.c} stroke="#fff" strokeWidth="1.5" />
          </g>
        ))}
        <circle cx="50" cy="46" r="3.5" fill="#475569" />
      </g>
    </svg>
  )
}

// 組員攤位：遮雨棚(設計師紫、Planner 青綠)+ 3D 角色(沒有底色、沒有框線)+ 名牌 + 票券式專案清單
function Booth({ person, items, ongoingCount, modelUrl }) {
  const [failedUrl, setFailedUrl] = useState('')
  const [enlarge, setEnlarge] = useState(false)
  const failModel = useCallback(() => setFailedUrl(modelUrl), [modelUrl])
  const noop = useCallback(() => {}, [])
  const show3d = !!modelUrl && failedUrl !== modelUrl
  const isDesigner = person.role === 'designer'
  const awning = isDesigner ? '#a855f7' : '#14b8a6'
  return (
    <div className="park-booth relative min-w-0 rounded-2xl bg-white/90 shadow-md">
      {/* 遮雨棚：條紋 + 圓弧邊 */}
      <div className="h-4 rounded-t-2xl" style={{ background: `repeating-linear-gradient(90deg, ${awning} 0 16px, #fff 16px 32px)` }} aria-hidden="true" />
      <div className="h-2 -mt-px" style={{ background: `radial-gradient(circle at 8px 0, ${awning} 7px, transparent 7.5px) 0 0 / 16px 8px repeat-x` }} aria-hidden="true" />
      <div className="px-3 pb-3 pt-1 flex gap-3">
        {show3d ? (
          <div className="relative w-20 h-24 flex-shrink-0">
            <CompanionModel src={modelUrl} tone="info" onTap={noop} onError={failModel} label={`${person.name}的 3D 頭像`} />
            <button type="button" onClick={() => setEnlarge(true)} title="放大" aria-label={`放大${person.name}的 3D 頭像`}
              className="absolute top-0 right-0 w-5 h-5 text-[11px] leading-none rounded-full bg-white/90 text-indigo-600 hover:bg-white shadow">⤢</button>
          </div>
        ) : (
          <div className="w-14 h-14 mt-2 rounded-full flex items-center justify-center text-white text-lg font-bold flex-shrink-0" style={{ background: awning }}>
            {String(person.name || '?').charAt(0)}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-sm font-bold text-amber-900 bg-amber-100 rounded-md px-2 py-0.5 truncate">{person.name}</span>
            <span className="text-xs text-gray-500">{isDesigner ? '🎨 設計師' : '🗺️ Planner'}</span>
            {ongoingCount > 0 && (
              <span className="park-open text-[11px] font-medium text-emerald-700 bg-emerald-100 rounded-full px-2 py-0.5">● 營業中 {ongoingCount}</span>
            )}
          </div>
          {items.length === 0 ? (
            <p className="text-xs text-gray-500 mt-2">🎠 近期沒有大型專案，旋轉木馬休息中</p>
          ) : (
            <ul className="mt-1.5 space-y-1">
              {items.slice(0, MAX_ITEMS).map(i => (
                <li key={i.id}>
                  <Link to={LINKS[i.type] || '/projects/event'} title={`${TYPE_NAME[i.type] || ''}・${i.name}`}
                    className={`park-ticket flex items-center gap-1.5 text-xs rounded-md px-2 py-1 border border-dashed ${i.ongoing ? 'bg-sky-50 border-sky-300' : 'bg-amber-50/80 border-amber-300'}`}>
                    <span aria-hidden="true">{RIDE_ICON[i.type] || '🎟️'}</span>
                    <span className={`truncate flex-1 min-w-0 ${i.ongoing ? 'text-sky-800 font-semibold' : 'text-gray-700'}`}>{i.name}</span>
                    <span className="text-gray-500 whitespace-nowrap font-mono text-[11px]">{dateText(i)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {items.length > MAX_ITEMS && <p className="text-xs text-gray-500 mt-1">🎟️ 還有 {items.length - MAX_ITEMS} 項</p>}
        </div>
      </div>
      {enlarge && <AvatarPreviewModal name={person.name} src={modelUrl} onClose={() => setEnlarge(false)} />}
    </div>
  )
}

// 主管儀表板：全部組員的頭像 + 各自近期負責的大型工作／專案(遊樂園風格)。只有主管看得到(users 集合只有主管讀得到全表)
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
    <section className="park relative overflow-hidden rounded-2xl mb-6 px-4 pt-4 pb-3 border border-sky-100"
      style={{ background: 'linear-gradient(180deg, #bae6fd 0%, #e0f2fe 28%, #f0f9ff 60%, #dcfce7 100%)' }}>
      {/* 裝飾：雲、氣球、摩天輪(純視覺，不影響操作) */}
      <div className="hidden sm:block absolute inset-0 pointer-events-none" aria-hidden="true">
        <span className="park-cloud absolute text-4xl opacity-80" style={{ top: 6, left: '8%' }}>☁️</span>
        <span className="park-cloud park-cloud2 absolute text-3xl opacity-70" style={{ top: 30, left: '52%' }}>☁️</span>
        <span className="park-balloon absolute text-2xl" style={{ top: 18, left: '38%' }}>🎈</span>
        <span className="park-balloon park-balloon2 absolute text-xl" style={{ top: 46, left: '30%' }}>🎈</span>
        <div className="absolute right-3 -top-1 opacity-90"><FerrisWheel /></div>
      </div>

      <div className="relative">
        {/* 入口招牌 + 燈串 */}
        <div className="inline-block">
          <div className="rounded-xl px-4 py-1.5 text-white font-extrabold tracking-wide shadow-md"
            style={{ background: 'linear-gradient(90deg, #ec4899, #f59e0b)' }}>
            🎡 創見樂園<span className="ml-2 text-sm font-semibold opacity-95">團隊近期重點</span>
          </div>
          <div className="flex justify-between px-1.5 mt-1" aria-hidden="true">
            {Array.from({ length: 16 }, (_, k) => (
              <span key={k} className="park-bulb w-1.5 h-1.5 rounded-full" style={{ background: BULBS[k % BULBS.length], animationDelay: `${(k % 4) * 0.35}s` }} />
            ))}
          </div>
        </div>
        <p className="text-xs text-sky-900/70 mt-1.5 mb-3">
          秀展、活動、報獎、設計專案（進行中與未來三個月）・
          <Link to="/people" className="text-blue-600 hover:underline">人員管理 →</Link>
        </p>

        <div className="grid gap-4 md:grid-cols-2">
          {rows.map(r => (
            <Booth key={r.person.id} person={r.person} items={r.items} ongoingCount={r.ongoingCount}
              modelUrl={personModelUrl(r.person, loginOf(r.person), manifest)} />
          ))}
        </div>

        <p className="text-center text-sm mt-3 opacity-80 select-none" aria-hidden="true">🌳 🌷 🎠 🌼 🌳 🎪 🌷 🌳</p>
      </div>

      <style>{`
        .park-booth { transition: transform .2s ease, box-shadow .2s ease }
        .park-booth:hover { transform: translateY(-2px); box-shadow: 0 8px 18px rgba(15,23,42,.15) }
        @media (prefers-reduced-motion: no-preference) {
          @keyframes park-spin { to { transform: rotate(360deg) } }
          @keyframes park-twinkle { 0%,100% { opacity: 1; transform: scale(1) } 50% { opacity: .35; transform: scale(.7) } }
          @keyframes park-drift { 0% { transform: translateX(0) } 50% { transform: translateX(26px) } 100% { transform: translateX(0) } }
          @keyframes park-float { 0%,100% { transform: translateY(0) rotate(-4deg) } 50% { transform: translateY(-9px) rotate(4deg) } }
          @keyframes park-blink { 0%,100% { opacity: 1 } 50% { opacity: .55 } }
          .park-wheel { animation: park-spin 45s linear infinite }
          .park-bulb { animation: park-twinkle 1.4s ease-in-out infinite }
          .park-cloud { animation: park-drift 18s ease-in-out infinite }
          .park-cloud2 { animation-duration: 24s; animation-delay: -6s }
          .park-balloon { animation: park-float 4.5s ease-in-out infinite }
          .park-balloon2 { animation-duration: 5.5s; animation-delay: -2s }
          .park-open { animation: park-blink 2s ease-in-out infinite }
        }
        .park-ticket { transition: transform .15s ease }
        .park-ticket:hover { transform: translateX(2px) }
      `}</style>
    </section>
  )
}
