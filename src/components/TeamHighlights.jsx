import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { collection, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase'
import CompanionModel from './CompanionModel'
import AvatarPreviewModal from './AvatarPreviewModal'
import { buildTeamHighlights } from '../utils/teamHighlights'
import { loadAvatarManifest, personModelUrl, EMPTY_MANIFEST } from '../utils/avatarManifest'
import { tbdLabel } from '../utils/tradeshowCountdown'
import { TYPE_COLORS, TYPE_LABELS } from '../utils/milestoneUtils'

const LINKS = { tradeshow: '/tradeshow-list', event: '/projects/event', award: '/projects/award', design: '/projects/design', seasonal_kv: '/projects/design' }
const MAX_ITEMS = 4

function dateText(i) {
  if (i.dateTbd) return tbdLabel({ dateTbd: true, startDate: i.startDate })
  if (!i.startDate) return ''
  const s = i.startDate.slice(5).replace('-', '/')
  const e = (i.endDate || '').slice(5).replace('-', '/')
  return e && e !== s ? `${s}~${e}` : s
}

function MemberCard({ person, items, ongoingCount, modelUrl }) {
  const [failedUrl, setFailedUrl] = useState('')
  const [enlarge, setEnlarge] = useState(false)
  const failModel = useCallback(() => setFailedUrl(modelUrl), [modelUrl])
  const noop = useCallback(() => {}, [])
  const show3d = !!modelUrl && failedUrl !== modelUrl
  const circle = `w-12 h-12 rounded-full flex items-center justify-center text-white font-semibold flex-shrink-0 ${person.role === 'designer' ? 'bg-purple-500' : 'bg-teal-500'}`
  return (
    <div className="border border-gray-100 rounded-xl p-3 flex gap-3 bg-white">
      {show3d ? (
        // 3D 角色：進入畫面才開始載入(model-viewer loading=lazy)；可拖曳旋轉，右上角放大
        <div className="relative w-20 h-24 flex-shrink-0 rounded-lg bg-gradient-to-b from-indigo-50 to-white ring-1 ring-indigo-100">
          <CompanionModel src={modelUrl} tone="info" onTap={noop} onError={failModel} label={`${person.name}的 3D 頭像`} />
          <button type="button" onClick={() => setEnlarge(true)} title="放大" aria-label={`放大${person.name}的 3D 頭像`}
            className="absolute top-0.5 right-0.5 w-5 h-5 text-[11px] leading-none rounded bg-white/80 text-indigo-600 hover:bg-white shadow-sm">⤢</button>
        </div>
      ) : (
        <div className={circle}>{String(person.name || '?').charAt(0)}</div>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-gray-800 truncate">
          {person.name}
          <span className="ml-1.5 text-xs font-normal text-gray-500">{person.role === 'designer' ? '設計師' : 'Planner'}</span>
        </p>
        {ongoingCount > 0 && <p className="text-xs text-blue-600">進行中 {ongoingCount} 項</p>}
        {items.length === 0 ? (
          <p className="text-xs text-gray-400 mt-1">近期沒有大型工作或專案</p>
        ) : (
          <ul className="mt-1 space-y-0.5">
            {items.slice(0, MAX_ITEMS).map(i => (
              <li key={i.id}>
                <Link to={LINKS[i.type] || '/projects/event'} className="flex items-center gap-1.5 text-xs hover:bg-gray-50 rounded px-1 -mx-1 py-0.5">
                  <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ backgroundColor: TYPE_COLORS[i.type] }} />
                  <span className="text-gray-400 flex-shrink-0">{TYPE_LABELS[i.type] || i.type}</span>
                  <span className={`truncate flex-1 min-w-0 ${i.ongoing ? 'text-blue-700 font-medium' : 'text-gray-700'}`}>{i.name}</span>
                  <span className="text-gray-400 whitespace-nowrap">{dateText(i)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {items.length > MAX_ITEMS && <p className="text-xs text-gray-400 mt-0.5">還有 {items.length - MAX_ITEMS} 項</p>}
      </div>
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
    <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6">
      <div className="flex items-center justify-between mb-3">
        <p className="text-sm font-semibold text-gray-700">
          👥 團隊近期重點
          <span className="ml-2 text-xs font-normal text-gray-500">秀展、活動、報獎、設計專案（進行中與未來三個月）</span>
        </p>
        <Link to="/people" className="text-xs text-blue-500 hover:underline">人員管理 →</Link>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {rows.map(r => (
          <MemberCard key={r.person.id} person={r.person} items={r.items} ongoingCount={r.ongoingCount}
            modelUrl={personModelUrl(r.person, loginOf(r.person), manifest)} />
        ))}
      </div>
    </div>
  )
}
