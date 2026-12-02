import { useCallback, useEffect, useState } from 'react'
import Icon from '../components/Icon'
import { useNavigate } from 'react-router-dom'
import { useOpenSync } from '../utils/useOpenSync'
import OpenMissingNotice from '../components/OpenMissingNotice'
import { collection, query, where, onSnapshot } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../firebase'
import { useAuth } from '../contexts/AuthContext'
import { usePermissions } from '../contexts/PermissionsContext'
import { useNotifications } from '../contexts/NotificationsContext'
import { statusMeta } from '../utils/requestConstants'
import { groupRequestsForList, sortByDueDate } from '../utils/requestActions'
import { urgentInfo } from '../utils/requestUrgency'
import { pendingUploadState, describeUploadError, cleanupNeedsManual } from '../utils/requestUpload'
import RequestDetailModal from '../components/RequestDetailModal'
import CountBadge from '../components/CountBadge'

const FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待審核' },
  { key: 'rejected', label: '已駁回' },
  { key: 'active', label: '進行中' },
  { key: 'completed', label: '已結案' },
]

// null = 預設排序(建立時間新到舊，已結案另外依結案時間排，見 groupRequestsForList)
const SORT_OPTIONS = [
  { key: null, label: '預設' },
  { key: 'asc', label: '交期：近到遠' },
  { key: 'desc', label: '交期：遠到近' },
]

// 取消附件沒上傳完的需求由可信後端處理(先取得取消權、阻止後續回填，再清這次上傳的檔案，最後刪需求；失敗可重試)
const cancelUploadFn = httpsCallable(functions, 'cancelRequestUpload')

export default function MyRequestsPage() {
  const { email, role } = useAuth()
  const { canAccess } = usePermissions()
  const canSubmit = canAccess('request/new', role) // 提交需求的入口收在這一頁，沒有提交權限的人就不顯示
  const navigate = useNavigate()
  const { markSeen } = useNotifications()
  const [requests, setRequests] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [filter, setFilter] = useState('all')
  const [dueDateSort, setDueDateSort] = useState(null) // null | 'asc' | 'desc'
  const [detail, setDetail] = useState(null)
  const [completedOpen, setCompletedOpen] = useState(false) // 已結案區塊預設收起
  // 附件沒上傳完的需求要隨時間從「上傳中」變成「已中斷」，所以這裡有一個定時更新的現在時間
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [actionErr, setActionErr] = useState('')
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (!email) return
    const q = query(collection(db, 'requests'), where('submittedBy', '==', email))
    const unsub = onSnapshot(q, snap => {
      const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      rows.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))
      setRequests(rows)
      setLoaded(true)
    }, () => setLoaded(true))
    return unsub
  }, [email])

  // 開啟詳情時一併標記「已看過」，讓「需求已被指派」的站內通知橫幅跟著消失
  const openDetail = useCallback((r) => {
    setDetail(r)
    markSeen(r.id)
  }, [markSeen])

  // 網址 ?open=id(站內通知橫幅、首頁連結)：直接開該筆詳情、重新整理還在、關掉後網址自動清掉
  const { missing, dismissMissing } = useOpenSync({ items: requests, loaded, openId: detail?.id || '', openItem: openDetail })

  const filtered = requests.filter(r => {
    if (filter === 'all') return true
    if (filter === 'active') return ['assigned', 'in_progress', 'reviewing'].includes(r.status)
    return r.status === filter
  })
  // 已結案的另外分一組排在最下面，不要跟其他狀態混著依建立時間排序(見 groupRequestsForList
  // 的說明)——篩選成「只看已結案」或「只看其他單一狀態」時，其中一組必然是空的，這裡不用
  // 特別處理，反正空陣列就是不渲染那一段。
  const { active: activeDefault, completed: completedDefault } = groupRequestsForList(filtered)
  // 選了依交期排序時，兩組各自改用交期排序覆蓋掉預設排序；分組本身(已結案永遠在最下面)
  // 不受排序選項影響，只是「組內」怎麼排的差別。
  const active = dueDateSort ? sortByDueDate(activeDefault, dueDateSort) : activeDefault
  const completed = dueDateSort ? sortByDueDate(completedDefault, dueDateSort) : completedDefault

  // 彈窗顯示的是即時資料(讓狀態變更即時反映)
  const detailLive = detail ? requests.find(r => r.id === detail.id) || detail : null

  // 取消附件沒上傳完成的需求：交給後端(取得取消權 → 清檔案 → 刪需求)。10 分鐘只是畫面上「顯示取消按鈕」的資格，不是上傳已停止的證據；
  // 就算另一個分頁還在上傳，後端取得取消權之後它的回填會被拒，不會留下指向已刪檔案的需求。
  async function discardUnfinished(r) {
    if (!window.confirm('確定要取消這筆未完成的需求嗎？取消後需要重新送出。')) return
    try {
      await cancelUploadFn({ requestId: r.id })
      setDetail(null)
      setActionErr('')
    } catch (e) {
      // cleanup-incomplete：檔案沒清乾淨，需求保留為「取消中」，再按一次會從中斷的地方繼續；already-completed：其實已經完成了
      setActionErr(describeUploadError(e))
    }
  }

  function RequestRow(r) {
    const meta = statusMeta(r.status)
    return (
      <button key={r.id} data-row-id={r.id} onClick={() => openDetail(r)}
        className="w-full flex items-center gap-3 px-5 py-4 text-left bg-white rounded-xl border border-gray-200 shadow-sm hover:bg-gray-50 transition-colors">
        <span className={`w-2 h-2 rounded-full ${meta.dot}`} />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-gray-800 truncate">
            {urgentInfo(r).urgent && <Icon name="flame" className="text-red-500" />}
            {r.projectName || r.title}
          </p>
          <p className="text-xs text-gray-500 mt-0.5">
            {r.region ? r.region + ' · ' : ''}{(r.docTypes || []).join('、') || ''} · 交期 {r.dueDate || '未指定'}
          </p>
        </div>
        {r.status === 'pending' && pendingUploadState(r, nowMs) === 'uploading' && <span className="text-xs text-amber-600">附件上傳中</span>}
        {r.status === 'pending' && pendingUploadState(r, nowMs) === 'stale' && <span className="text-xs text-red-500">附件未完成</span>}
        {r.status === 'pending' && pendingUploadState(r, nowMs) === 'cancelling' && <span className="text-xs text-red-500">{cleanupNeedsManual(r) ? '清理未完成' : '取消中'}</span>}
        {r.status === 'pending' && pendingUploadState(r, nowMs) === 'invalid' && <span className="text-xs text-red-500">附件異常</span>}
        {r.status === 'pending' && pendingUploadState(r, nowMs) === 'none' && <span className="text-xs text-blue-400">可編輯</span>}
        <span className={`text-xs px-2 py-0.5 rounded-full ${meta.color}`}>{meta.label}</span>
      </button>
    )
  }

  return (
    <div className="p-4 sm:p-8">
      <OpenMissingNotice show={missing} onClose={dismissMissing} />
      <div className="flex items-start justify-between gap-3 mb-5">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-gray-800 mb-1">我的需求</h1>
          <p className="text-sm text-gray-500">追蹤你送出的設計需求進度,點擊查看完整內容;待審核時可編輯</p>
        </div>
        {canSubmit && (
          <button type="button" onClick={() => navigate('/request/new')}
            className="flex-shrink-0 bg-blue-600 text-white text-sm font-medium px-4 py-2 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap">
            ＋ 提交需求
          </button>
        )}
      </div>

      <div className="flex gap-2 mb-3 flex-wrap">
        {FILTERS.map(f => (
          <button key={f.key} onClick={() => setFilter(f.key)}
            className={`text-sm px-3 py-1.5 rounded-full transition-colors ${
              filter === f.key ? 'bg-blue-600 text-white' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'
            }`}>
            {f.label}
          </button>
        ))}
      </div>

      <div className="flex items-center gap-2 mb-5 flex-wrap">
        <span className="text-xs text-gray-500">排序</span>
        {SORT_OPTIONS.map(s => (
          <button key={s.label} onClick={() => setDueDateSort(s.key)}
            className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
              dueDateSort === s.key ? 'bg-gray-700 text-white border-gray-700' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
            }`}>
            {s.label}
          </button>
        ))}
      </div>

      <div className="space-y-3">
        {active.map(RequestRow)}

        {completed.length > 0 && (
          <div className="pt-3 mt-3 border-t border-gray-200">
            <button onClick={() => setCompletedOpen(v => !v)}
              className="flex items-center gap-1.5 text-xs text-gray-500 font-medium mb-3 hover:text-gray-700">
              <span className={`inline-block transition-transform ${completedOpen ? 'rotate-90' : ''}`}><Icon name="chevron-right" bare /></span>
              已結案
              <CountBadge count={completed.length} tone="gray" />
            </button>
            {completedOpen && (
              <div className="space-y-3">
                {completed.map(RequestRow)}
              </div>
            )}
          </div>
        )}

        {filtered.length === 0 && (
          <div className="text-center text-gray-500 text-sm py-12 bg-white rounded-xl border border-gray-100">
            {requests.length === 0 ? '你還沒有送出任何需求' : '此篩選沒有符合的需求'}
            {requests.length === 0 && canSubmit && (
              <div className="mt-3">
                <button type="button" onClick={() => navigate('/request/new')}
                  className="bg-blue-600 text-white text-sm font-medium px-4 py-2 rounded-lg hover:bg-blue-700 transition-colors">
                  ＋ 提交第一件需求
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <RequestDetailModal r={detailLive} onClose={() => { setDetail(null); setActionErr('') }}
        actions={detailLive?.status === 'pending' && pendingUploadState(detailLive, nowMs) === 'uploading' ? (
          <p className="text-sm text-amber-700">附件還在上傳中，上傳完成前主管無法審核，也暫時不能編輯。請先不要關閉送出需求的頁面。</p>
        ) : detailLive?.status === 'pending' && ['stale', 'cancelling'].includes(pendingUploadState(detailLive, nowMs)) ? (
          <div className="space-y-2">
            <p className="text-sm text-red-600">
              {pendingUploadState(detailLive, nowMs) === 'cancelling' && cleanupNeedsManual(detailLive)
                ? '清理未完成：有檔案複本需要人工確認，系統已保留這筆需求與檔案(沒有取消、也沒有刪除)。請通知主管或工程人員處理，處理完成後再按「重試清理並取消」；請不要重新送出。'
                : pendingUploadState(detailLive, nowMs) === 'cancelling'
                ? '這筆需求正在取消：檔案清理還沒完成(可能是上次清理中斷)。主管暫時無法審核；請再按一次，系統會從中斷的地方繼續清理。'
                : '這筆需求的附件沒有上傳完成(可能是上傳到一半關閉了頁面或斷線)，主管無法審核。請取消後重新送出。'}
            </p>
            {actionErr && <p className="text-sm text-red-600">{actionErr}</p>}
            <button onClick={() => discardUnfinished(detailLive)}
              className="bg-red-600 text-white text-sm px-4 py-2 rounded-lg hover:bg-red-700">
              {pendingUploadState(detailLive, nowMs) === 'cancelling' ? '重試清理並取消' : '取消這筆未完成的需求'}
            </button>
          </div>
        ) : detailLive?.status === 'pending' && pendingUploadState(detailLive, nowMs) === 'invalid' ? (
          <p className="text-sm text-red-600">這筆需求的附件狀態異常，主管暫時無法審核，請通知主管處理。</p>
        ) : detailLive?.status === 'pending' ? (
          <button onClick={() => navigate(`/request/edit/${detailLive.id}`)}
            className="bg-blue-600 text-white text-sm px-4 py-2 rounded-lg hover:bg-blue-700">
            ✎ 編輯需求
          </button>
        ) : null} />
    </div>
  )
}
