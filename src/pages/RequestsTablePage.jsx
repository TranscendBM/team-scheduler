import { useCallback, useEffect, useState } from 'react'
import Icon from '../components/Icon'
import { usePeopleOrder } from '../utils/usePeopleOrder'
import { useSearchParams } from 'react-router-dom'
import { getDoc, collection, query, where, onSnapshot, doc, updateDoc, deleteDoc, serverTimestamp } from 'firebase/firestore'
import { db } from '../firebase'
import { useAuth } from '../contexts/AuthContext'
import { useNotifications } from '../contexts/NotificationsContext'
import { STATUS, statusMeta, STATUS_TIMESTAMP } from '../utils/requestConstants'
import { getRequestAction, groupByDesigner, overdueDays } from '../utils/requestActions'
import { urgentInfo } from '../utils/requestUrgency'
import RequestDetailModal from '../components/RequestDetailModal'
import CountBadge from '../components/CountBadge'
import { useCelebration } from '../components/Celebration'
import SelfRequestModal from '../components/SelfRequestModal'

const shortEmail = (e) => (e || '—').split('@')[0]
const submitterName = (r) => r.submittedByName || shortEmail(r.submittedBy)

const SORTS = [
  { key: 'due-asc', label: '交期 舊→新' },
  { key: 'due-desc', label: '交期 新→舊' },
  { key: 'created-desc', label: '提交 新→舊' },
  { key: 'created-asc', label: '提交 舊→新' },
]

export default function RequestsTablePage() {
  const { role, email, regions, canReview } = useAuth()
  const { newIds, markSeen } = useNotifications()
  const [searchParams, setSearchParams] = useSearchParams()
  const [rows, setRows] = useState([])
  const [busy, setBusy] = useState(null)
  const [detail, setDetail] = useState(null)
  const [fDesigners, setFDesigners] = useState([])   // 空陣列 = 不篩選
  // 專案列表依設計師分組的順序：跟「人員管理」的 ↑↓ 排序一致，不在清單內的設計師依字母序排在後面，未指派排最後
  const { designerOrder } = usePeopleOrder()
  const [fStatuses, setFStatuses] = useState([])
  const [fRegions, setFRegions] = useState([])
  const [sort, setSort] = useState('due-asc')
  const [modalDeleteConfirm, setModalDeleteConfirm] = useState(false)
  const [doneOpen, setDoneOpen] = useState(false)   // 已結案區塊預設收起
  const [selfModal, setSelfModal] = useState(null)   // null=關閉；{request:null}=新增；{request}=編輯自己自建的工作
  const [myDesignerName, setMyDesignerName] = useState('')   // 自建工作要存的設計師顯示名稱(users.displayName，跟審核指派時存的一致)
  // 本地時區的今天(yyyy-mm-dd)，用來判斷逾期；不能用 toISOString(UTC，接近午夜會差一天)
  const [today] = useState(() => {
    const n = new Date()
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`
  })

  useEffect(() => {
    let q
    if (role === 'manager' || canReview) {
      // canReview: manager 或臨時審核代理人——代理期間要看得到所有設計師目前進行中的需求，
      // 不只是自己被指派的那些(firestore.rules 的 isDelegatedReviewer() 已開放 requests 全表讀取)
      q = collection(db, 'requests')
    } else if (role === 'designer') {
      q = query(collection(db, 'requests'), where('assignedDesigners', 'array-contains', email))
    } else if (role === 'planner') {
      if (!regions || regions.length === 0) return
      q = query(collection(db, 'requests'), where('region', 'in', regions.slice(0, 30)))
    } else { return }
    const unsub = onSnapshot(q, snap => setRows(snap.docs.map(d => ({ id: d.id, ...d.data() }))))
    return () => { unsub(); setRows([]) }
  }, [role, email, regions, canReview])

  // 設計師自行新增工作時要帶自己的顯示名稱；分組/篩選都靠這個名稱對得上設計師順序(人員管理的姓名)
  useEffect(() => {
    if (role !== 'designer' || !email) return
    getDoc(doc(db, 'users', email))
      .then(snap => setMyDesignerName(snap.exists() ? (snap.data().displayName || '') : ''))
      .catch(() => setMyDesignerName(''))
  }, [role, email])

  const noRegion = role === 'planner' && !canReview && (!regions || regions.length === 0)

  const { celebrate } = useCelebration()

  async function setStatus(r, next) {
    setBusy(r.id)
    try {
      const patch = { status: next }
      const tsField = STATUS_TIMESTAMP[next]
      if (tsField) patch[tsField] = serverTimestamp()
      await updateDoc(doc(db, 'requests', r.id), patch)
      if (next === 'completed') celebrate('需求已結案，辛苦了') // 輕量慶祝(每次登入最多一次、可關閉)
    } catch (e) { alert('更新失敗：' + (e.code || e.message)) }
    setBusy(null)
  }
  const plannerClose = (r) => setStatus(r, 'completed')

  async function toggleImportant(r) {
    try {
      await updateDoc(doc(db, 'requests', r.id), { important: !r.important })
    } catch (e) { alert('更新失敗：' + (e.code || e.message)) }
  }

  async function handleDelete(r) {
    setBusy(r.id)
    try {
      await deleteDoc(doc(db, 'requests', r.id))
      setModalDeleteConfirm(false)
      setDetail(null)
    } catch (e) { alert('刪除失敗：' + (e.code || e.message)) }
    setBusy(null)
  }

  // 設計師自己登記的工作(selfCreated)：建立者本人可以編輯/刪除，跟 firestore.rules isSelfCreatedOwner 一致
  const ownSelfCreated = (r) => role === 'designer' && !!r?.selfCreated && r.submittedBy === email

  const openDetail = useCallback((r) => {
    setDetail(r)
    setModalDeleteConfirm(false)
    markSeen(r.id)
  }, [markSeen])

  // 從甘特圖等外部連結帶 ?open=id 進來時，直接開該筆的詳情視窗
  useEffect(() => {
    const openId = searchParams.get('open')
    if (!openId) return
    const target = rows.find(r => r.id === openId)
    if (target) {
      queueMicrotask(() => {
        openDetail(target)
        setSearchParams({}, { replace: true })
      })
    }
  }, [searchParams, rows, setSearchParams, openDetail])

  // 篩選
  const allDesignerOpts = [...new Map(rows.flatMap(r =>
    (r.assignedDesigners || []).map((e, i) => [e, r.assignedDesignersNames?.[i] || shortEmail(e)])
  )).entries()].sort((a, b) => a[1].localeCompare(b[1]))
  const allRegionOpts = [...new Set(rows.map(r => r.region).filter(Boolean))].sort()

  function toggleFilter(setFn, value) {
    setFn(cur => cur.includes(value) ? cur.filter(v => v !== value) : [...cur, value])
  }

  const filtered = rows.filter(r =>
    (fDesigners.length === 0 || (r.assignedDesigners || []).some(d => fDesigners.includes(d))) &&
    (fStatuses.length === 0 || fStatuses.includes(r.status)) &&
    (fRegions.length === 0 || fRegions.includes(r.region))
  )

  // 排序
  const sortFn = (a, b) => {
    switch (sort) {
      case 'due-desc': return (b.dueDate || '').localeCompare(a.dueDate || '')
      case 'created-desc': return (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)
      case 'created-asc': return (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0)
      default: return (a.dueDate || '').localeCompare(b.dueDate || '')
    }
  }
  const active = filtered.filter(r => r.status !== 'completed').sort(sortFn)
  const done = filtered.filter(r => r.status === 'completed').sort(sortFn)

  // 主管沒有列表內動作(刪除已移到詳情視窗)，動作欄整欄隱藏；設計師/Planner 仍有狀態切換/結案按鈕，保留
  const showAction = role !== 'manager'
  const colCount = showAction ? 6 : 5

  // 動作欄:可用動作一律由 getRequestAction()(純函式，見 utils/requestActions.js)決定，
  // 跟 Firestore 規則的狀態機保持一致 —— 不會出現規則不允許的跳階/倒退選項。
  // 主管:刪除已移到需求詳情視窗內，點進去才會出現，避免列表上誤觸
  function actionCell(r) {
    const action = getRequestAction(r, role, email)
    if (!action) return <span className="text-xs text-gray-500">—</span>
    const onClick = e => {
      e.stopPropagation()
      if (action.type === 'advance') setStatus(r, action.next)
      else plannerClose(r)
    }
    const cls = action.type === 'advance'
      ? 'text-xs bg-blue-600 text-white px-3 py-1 rounded-lg hover:bg-blue-700 disabled:opacity-50'
      : 'text-xs bg-emerald-600 text-white px-3 py-1 rounded-lg hover:bg-emerald-700 disabled:opacity-50'
    return <button onClick={onClick} disabled={busy === r.id} className={cls}>{action.label}</button>
  }

  function row(r, faded) {
    const meta = statusMeta(r.status)
    const isNew = newIds.has(r.id)
    const lateDays = overdueDays(r, today)
    return (
      <tr key={r.id} onClick={() => openDetail(r)}
        className={`border-t border-gray-100 cursor-pointer ${faded ? 'text-gray-500 hover:bg-gray-50/50' : 'hover:bg-gray-50'} ${isNew ? 'bg-blue-50/40' : ''} ${lateDays > 0 ? 'bg-red-50/60' : ''}`}>
        <td className="px-3 py-2.5 overflow-hidden">
          <div className={`text-sm truncate ${faded ? '' : 'text-gray-800 font-medium'}`}>
            {role === 'manager' && (
              <button
                onClick={e => { e.stopPropagation(); toggleImportant(r) }}
                title={r.important ? '取消標記重要' : '標記為重要'}
                className={`mr-1 align-middle leading-none ${r.important ? 'text-amber-400' : 'text-gray-500 hover:text-amber-400'}`}>
                {r.important ? '★' : '☆'}
              </button>
            )}
            {isNew && (
              <span className="inline-block text-xs font-bold bg-red-500 text-white rounded px-1 py-0.5 mr-1.5 align-middle leading-none">NEW</span>
            )}
            {lateDays > 0 && (
              <span title="已超過交期，狀態還沒更新（尚未送出初稿確認）"
                className="inline-block text-xs font-bold bg-red-600 text-white rounded px-1 py-0.5 mr-1.5 align-middle leading-none">
                逾期 {lateDays} 天
              </span>
            )}
            {r.selfCreated && (
              <span title="設計師自行新增，沒有經過提交審核"
                className="inline-block text-xs font-medium bg-indigo-100 text-indigo-700 rounded px-1 py-0.5 mr-1.5 align-middle leading-none">自建</span>
            )}
            {urgentInfo(r).urgent && !faded && <Icon name="flame" className="text-red-500" />}
            {r.projectName || r.title}
          </div>
        </td>
        <td className="px-3 py-2.5 text-xs truncate">{r.region}</td>
        <td className={`px-3 py-2.5 text-xs whitespace-nowrap ${lateDays > 0 ? 'text-red-600 font-semibold' : ''}`}>{r.dueDate || '—'}</td>
        <td className="px-3 py-2.5 text-xs truncate">{submitterName(r)}</td>
        <td className="px-3 py-2.5">
          <span className={`text-xs px-2 py-0.5 rounded-full ${faded ? 'bg-gray-100 text-gray-500' : meta.color}`}>{meta.label}</span>
        </td>
        {showAction && <td className="px-3 py-2.5 text-right">{actionCell(r)}</td>}
      </tr>
    )
  }

  // 固定欄寬（table-layout: fixed + 同一組 colgroup），讓每個設計師分組的表格欄位對得齊，不會因為內容長短各自伸縮
  // 設計師欄位已隱藏（分組標題已顯示設計師名稱，欄位重複）；動作欄只有 designer/planner 有按鈕才顯示
  function table(data, faded, empty) {
    return (
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-x-auto">
        <table className="w-full" style={{ tableLayout: 'fixed', minWidth: 640 }}>
          <colgroup>
            {showAction ? (
              <>
                <col style={{ width: '34%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '14%' }} />
                <col style={{ width: '16%' }} />
                <col style={{ width: '16%' }} />
                <col style={{ width: '10%' }} />
              </>
            ) : (
              <>
                <col style={{ width: '40%' }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: '16%' }} />
                <col style={{ width: '18%' }} />
                <col style={{ width: '14%' }} />
              </>
            )}
          </colgroup>
          <thead className="bg-gray-50 text-gray-500 text-xs">
            <tr>
              <th className="text-left px-3 py-2.5 font-medium">專案名稱</th>
              <th className="text-left px-3 py-2.5 font-medium">地區</th>
              <th className="text-left px-3 py-2.5 font-medium">交期</th>
              <th className="text-left px-3 py-2.5 font-medium">提交人</th>
              <th className="text-left px-3 py-2.5 font-medium">狀態</th>
              {showAction && <th className="text-right px-3 py-2.5 font-medium">動作</th>}
            </tr>
          </thead>
          <tbody>
            {data.map(r => row(r, faded))}
            {data.length === 0 && (
              <tr><td colSpan={colCount} className="px-3 py-8 text-center text-gray-500 text-sm">{empty}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    )
  }

  return (
    <div className="p-4 sm:p-8">
      <div className="flex items-start justify-between gap-4 mb-1">
        <h1 className="text-2xl font-bold text-gray-800">需求總表</h1>
        {role === 'designer' && (
          <button onClick={() => setSelfModal({ request: null })}
            className="bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors shrink-0">
            + 新增工作
          </button>
        )}
      </div>
      <p className="text-sm text-gray-500 mb-5">
        {role === 'manager' && '全部需求一覽,點擊任一列查看完整內容'}
        {role !== 'manager' && canReview && '你目前是臨時審核代理人,這裡顯示全部設計師的需求'}
        {role === 'designer' && !canReview && '指派給你的需求,可調整進度;窗口直接寄給你的工作可按右上角「新增工作」自行登記'}
        {role === 'planner' && !canReview && `你負責區域(${(regions || []).join('、') || '未設定'})的需求,可勾選結案`}
      </p>

      {/* 篩選 + 排序 */}
      {!noRegion && (
        <div className="mb-4">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <select value={sort} onChange={e => setSort(e.target.value)}
              className="text-sm border border-gray-300 rounded-lg px-3 py-1.5 bg-white">
              {SORTS.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
            {(fDesigners.length > 0 || fStatuses.length > 0 || fRegions.length > 0) && (
              <button onClick={() => { setFDesigners([]); setFStatuses([]); setFRegions([]) }}
                className="text-xs text-gray-500 hover:text-gray-600">✕ 清除篩選</button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
            <span className="text-xs text-gray-500 mr-1">設計師</span>
            {allDesignerOpts.map(([e, name]) => (
              <button key={e} onClick={() => toggleFilter(setFDesigners, e)}
                className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
                  fDesigners.includes(e) ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                }`}>
                {name}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
            <span className="text-xs text-gray-500 mr-1">狀態</span>
            {Object.entries(STATUS).map(([k, v]) => (
              <button key={k} onClick={() => toggleFilter(setFStatuses, k)}
                className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
                  fStatuses.includes(k) ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                }`}>
                {v.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-gray-500 mr-1">地區</span>
            {allRegionOpts.map(r => (
              <button key={r} onClick={() => toggleFilter(setFRegions, r)}
                className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
                  fRegions.includes(r) ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                }`}>
                {r}
              </button>
            ))}
          </div>
        </div>
      )}

      {noRegion ? (
        <div className="text-center text-amber-600 text-sm py-12 bg-amber-50 rounded-xl border border-amber-100">
          你尚未被指派負責區域,請聯絡主管在「使用者管理」設定。
        </div>
      ) : (
        <>
          {active.length === 0 ? (
            table([], false, '目前沒有進行中的需求')
          ) : (
            groupByDesigner(active, designerOrder).map(([designer, list]) => (
              <div key={designer} className="mb-6">
                <h2 className="flex items-center gap-1.5 text-sm font-semibold text-gray-600 mb-2">
                  {designer}
                  <CountBadge count={list.length} />
                </h2>
                {table(list, false, '')}
              </div>
            ))
          )}

          {done.length > 0 && (
            <>
              <button onClick={() => setDoneOpen(v => !v)}
                className="flex items-center gap-1.5 text-sm font-medium text-gray-500 mt-8 mb-3 hover:text-gray-700">
                <span className={`inline-block transition-transform ${doneOpen ? 'rotate-90' : ''}`}><Icon name="chevron-right" bare /></span>
                已結案
                <CountBadge count={done.length} tone="gray" />
              </button>
              {doneOpen && groupByDesigner(done, designerOrder).map(([designer, list]) => (
                <div key={designer} className="mb-4">
                  <h3 className="flex items-center gap-1.5 text-xs font-medium text-gray-500 mb-2">
                    {designer}
                    <CountBadge count={list.length} />
                  </h3>
                  {table(list, true, '')}
                </div>
              ))}
            </>
          )}
        </>
      )}

      {selfModal && (
        <SelfRequestModal request={selfModal.request} email={email}
          designerName={myDesignerName || email.split('@')[0]}
          onClose={() => setSelfModal(null)} />
      )}

      <RequestDetailModal
        r={detail ? rows.find(x => x.id === detail.id) || detail : null}
        onClose={() => setDetail(null)}
        actions={detail && (role === 'manager' || ownSelfCreated(detail)) ? (
          modalDeleteConfirm ? (
            <>
              <button onClick={() => handleDelete(detail)} disabled={busy === detail.id}
                className="flex-1 bg-red-600 text-white text-sm px-4 py-2 rounded-lg hover:bg-red-700 disabled:opacity-50">
                確認刪除
              </button>
              <button onClick={() => setModalDeleteConfirm(false)}
                className="px-4 py-2 text-sm text-gray-500 hover:bg-gray-100 rounded-lg">取消</button>
            </>
          ) : (
            <>
              {ownSelfCreated(detail) && (
                <button onClick={() => { setSelfModal({ request: rows.find(x => x.id === detail.id) || detail }); setDetail(null) }}
                  className="bg-blue-600 text-white text-sm px-4 py-2 rounded-lg hover:bg-blue-700">
                  ✎ 編輯
                </button>
              )}
              <button onClick={() => setModalDeleteConfirm(true)}
                className="text-sm text-red-500 hover:text-red-700 px-4 py-2 rounded-lg hover:bg-red-50">
                <Icon name="trash" />刪除此需求
              </button>
            </>
          )
        ) : null}
      />
    </div>
  )
}
