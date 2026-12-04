import { useEffect, useState } from 'react'
import { taipeiDateStr } from '../utils/taipeiDate'
import Icon from '../components/Icon'
import { usePeopleOrder } from '../utils/usePeopleOrder'
import { sortByNameOrder } from '../utils/peopleOrder'
import { collection, onSnapshot, doc, updateDoc, deleteDoc, setDoc, serverTimestamp, Timestamp } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../firebase'
import { useAuth } from '../contexts/AuthContext'
import { statusMeta } from '../utils/requestConstants'
import { loadItems, loadScore, loadLevel, waitingCount, STAR_WEIGHT } from '../utils/designerLoad'
import { findSimilarPastRequest } from '../utils/requestActions'
import { urgentInfo } from '../utils/requestUrgency'
import Attachments from '../components/Attachments'
import Linkify from '../components/Linkify'
import ShareLinkPanel from '../components/ShareLinkPanel'
import {
  validateReviewDraft, buildEditChanges, buildApprovePayload, applySimilarDesigners, describeReviewError, editDraft, dropConflictFields,
  designerEligibility, attachmentsReady, attachmentLockState, delegationWindow, delegationStartDay, delegationEndDay,
} from '../utils/requestReview'

// 核准與事後編輯都走伺服器端驗證(見 functions/index.js reviewRequestCore)，Firestore 規則不再允許直接寫這些欄位
const reviewRequestFn = httpsCallable(functions, 'reviewRequest')

function fmt(ts) {
  if (!ts) return '—'
  const d = ts.toDate ? ts.toDate() : new Date(ts)
  return d.toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}
// yyyy-mm-dd，固定用台北時區的那一天(不用 toISOString，那是 UTC，接近午夜會差一天)
const localDateStr = taipeiDateStr

export default function ReviewPage() {
  const { email, isManager, isDelegatedReviewer, reviewDelegation } = useAuth()
  const [requests, setRequests] = useState([])
  const [designersRaw, setDesigners] = useState([])
  const [plannersRaw, setPlanners] = useState([])
  const [tab, setTab] = useState('pending')
  const [drafts, setDrafts] = useState({})
  const [busy, setBusy] = useState(null)
  const [editing, setEditing] = useState(null) // 非待審核時的編輯中 id
  const [delegateEmail, setDelegateEmail] = useState('')
  const [delegateStartDate, setDelegateStartDate] = useState(() => localDateStr(new Date()))
  const [delegateEndDate, setDelegateEndDate] = useState('')
  const [delegateBusy, setDelegateBusy] = useState(false)
  const [delegateErr, setDelegateErr] = useState('')
  // 設計師、Planner 的顯示順序：跟「人員管理」的 ↑↓ 排序一致(指派按鈕、工作量面板、代理人選單都照這個順序)
  const { designerOrder, plannerOrder } = usePeopleOrder()
  const designers = sortByNameOrder(designersRaw, d => d.displayName, designerOrder)
  // 星號(重要)只有主管看得到：代理審核人的工作量面板不顯示 ★、也不加乘，免得數字對不上看得到的件數
  const loadRequests = isManager ? requests : requests.map(r => (r.important ? { ...r, important: false } : r))
  const planners = sortByNameOrder(plannersRaw, p => p.displayName, plannerOrder)

  useEffect(() => {
    const u1 = onSnapshot(collection(db, 'requests'), snap => {
      const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      rows.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))
      setRequests(rows)
    })
    const u2 = onSnapshot(collection(db, 'users'), snap => {
      const users = snap.docs.map(d => d.data())
      setDesigners(users.filter(u => designerEligibility(u).ok))
      setPlanners(users.filter(u => u.role === 'planner' && u.active !== false))
    })
    return () => { u1(); u2() }
  }, [])

  // 有效草稿：未編輯的欄位回退到需求現值
  function eff(r) {
    const d = drafts[r.id] || {}
    return {
      designers: d.designers ?? (r.assignedDesigners || []),
      ccPlanners: d.ccPlanners ?? (r.ccPlanners || []),
      note: d.note ?? (r.reviewNote || ''),
      comment: d.comment ?? (r.comment || ''),
      dueDate: d.dueDate ?? (r.dueDate || ''),
      rejecting: d.rejecting || false,
      reason: d.reason || '',
      err: d.err || '',
    }
  }
  const setDraft = (id, patch) => setDrafts(d => ({ ...d, [id]: { ...d[id], ...patch } }))
  // 使用者改審核欄位(設計師/CC/交期/備註/注意事項)：一律走這個，第一次改某個欄位時把當時的原始值固定在草稿的 orig，
  // 之後即時更新(onSnapshot)不會改掉它，儲存時才不會把「別人剛改的值」當成自己的基準而漏掉衝突。
  const setField = (r, patch) => setDrafts(d => ({ ...d, [r.id]: editDraft(d[r.id], r, patch) }))
  // 設計師顯示名稱(assignedDesignersNames)由伺服器從 users 取得後寫入，前端不再自行帶入
  const plannerNamesOf = (emails) => emails.map(e => planners.find(x => x.email === e)?.displayName || e)
  function toggleDesigner(r, dEmail) {
    const cur = eff(r).designers
    setField(r, { designers: cur.includes(dEmail) ? cur.filter(x => x !== dEmail) : [...cur, dEmail], err: '' })
  }
  function togglePlannerCc(r, pEmail) {
    const cur = eff(r).ccPlanners
    setField(r, { ccPlanners: cur.includes(pEmail) ? cur.filter(x => x !== pEmail) : [...cur, pEmail] })
  }

  const activeDesignerEmails = designers.map(d => d.email)

  // 呼叫伺服器端審核；失敗時把原因顯示在這張卡片上。並行修改衝突的欄位，草稿清掉、改顯示最新內容。
  async function callReview(r, payload) {
    setBusy(r.id)
    try {
      await reviewRequestFn({ requestId: r.id, ...payload })
      setDrafts(p => ({ ...p, [r.id]: {} })) // 成功：草稿(含固定的原始值)整份清掉，下次編輯重新以最新內容為基準
      return true
    } catch (e) {
      const info = describeReviewError(e)
      // 衝突的欄位：草稿值與原始值都丟掉，畫面改顯示最新內容讓使用者重新確認；沒衝突的欄位草稿與原始值保留
      setDrafts(p => ({ ...p, [r.id]: { ...dropConflictFields(p[r.id], info.conflictFields), err: info.message } }))
      return false
    } finally {
      setBusy(null)
    }
  }

  async function approve(r) {
    const d = eff(r)
    if (!attachmentsReady(r)) { setDraft(r.id, { err: '附件還在儲存中，暫時不能核准，請稍後再試' }); return }
    const problem = validateReviewDraft({ draft: d, activeDesigners: activeDesignerEmails, mode: 'approve', request: r })
    if (problem) { setDraft(r.id, { err: problem }); return }
    await callReview(r, { action: 'approve', ...buildApprovePayload(r, d, drafts[r.id]) })
  }

  async function reject(r) {
    const d = eff(r)
    if (!attachmentsReady(r)) { setDraft(r.id, { err: '附件還在儲存中，暫時不能駁回，請稍後再試' }); return }
    if (!d.reason.trim()) { setDraft(r.id, { err: '請填寫駁回原因' }); return }
    setBusy(r.id)
    try {
      await updateDoc(doc(db, 'requests', r.id), {
        status: 'rejected', reviewedBy: email, reviewedAt: serverTimestamp(), rejectReason: d.reason.trim(),
      })
    } catch (e) { setDraft(r.id, { err: e.code || e.message }) }
    setBusy(null)
  }

  // 已處理需求:主管變更設計師 / 交期 / 注意事項。只送「這次真的改了」的欄位，伺服端只寫這些欄位，
  // 別人同時改的其他欄位不會被蓋掉；同一欄位被別人改過會被擋下並提示重新確認。
  async function saveChanges(r) {
    const d = eff(r)
    const problem = validateReviewDraft({ draft: d, activeDesigners: activeDesignerEmails, mode: 'edit', request: r })
    if (problem) { setDraft(r.id, { err: problem }); return }
    const { changes, base } = buildEditChanges(drafts[r.id])
    if (Object.keys(changes).length === 0) { setEditing(null); setDrafts(p => ({ ...p, [r.id]: {} })); return }
    if (await callReview(r, { action: 'edit', changes, base })) setEditing(null)
  }

  // 臨時審核代理人：指派/取消（只有 manager 看得到這組操作，firestore.rules 的 settings 寫入也鎖 manager）
  async function grantDelegation() {
    setDelegateErr('')
    if (!delegateEmail) { setDelegateErr('請選擇代理人'); return }
    if (!delegateStartDate) { setDelegateErr('請選擇起始日'); return }
    if (!delegateEndDate) { setDelegateErr('請選擇到期日'); return }
    const win = delegationWindow(delegateStartDate, delegateEndDate)
    if (!win.ok) { setDelegateErr(win.error); return }
    const person = [...designers, ...planners].find(p => p.email === delegateEmail)
    setDelegateBusy(true)
    try {
      await setDoc(doc(db, 'settings', 'reviewDelegation'), {
        loginEmail: delegateEmail,
        personName: person?.displayName || delegateEmail,
        // 一律依台北時間：起始日 00:00(含)開始，結束日「隔天 00:00」(不含)為止(不再用瀏覽器所在時區的 23:59:59)
        startsAt: Timestamp.fromMillis(win.startsAtMs),
        expiresAt: Timestamp.fromMillis(win.expiresAtMs),
        startDate: delegateStartDate,
        endDate: delegateEndDate,
        grantedBy: email,
        grantedAt: serverTimestamp(),
      })
      setDelegateEmail(''); setDelegateStartDate(localDateStr(new Date())); setDelegateEndDate('')
    } catch (e) { setDelegateErr(e.code || e.message) }
    setDelegateBusy(false)
  }
  async function revokeDelegation() {
    setDelegateBusy(true)
    try { await deleteDoc(doc(db, 'settings', 'reviewDelegation')) }
    catch (e) { setDelegateErr(e.code || e.message) }
    setDelegateBusy(false)
  }

  const pending = requests.filter(r => r.status === 'pending')
  const shown = tab === 'pending' ? pending : requests

  function DesignerPicker({ r }) {
    const d = eff(r)
    return (
      <div className="flex flex-wrap gap-1.5">
        {designers.map(dz => {
          const on = d.designers.includes(dz.email)
          return (
            <button type="button" key={dz.email} onClick={() => toggleDesigner(r, dz.email)}
              className={`text-xs px-2.5 py-1 rounded-lg border transition-colors ${
                on ? 'border-blue-400 bg-blue-50 text-blue-700' : 'border-gray-200 text-gray-500 hover:bg-gray-50'
              }`}>
              {on ? '✓ ' : ''}{dz.displayName || dz.email}
            </button>
          )
        })}
        {d.designers.filter(e => !activeDesignerEmails.includes(e)).map(e => (
          <button type="button" key={e} onClick={() => toggleDesigner(r, e)}
            title="這個帳號已停用、不存在或不是設計師，儲存前請取消勾選"
            className="text-xs px-2.5 py-1 rounded-lg border border-red-300 bg-red-50 text-red-600">
            ✕ {e}（已失效，點擊移除）
          </button>
        ))}
        {designers.length === 0 && <span className="text-xs text-gray-500">尚無設計師,請先到使用者管理新增</span>}
      </div>
    )
  }

  function PlannerCcPicker({ r }) {
    const d = eff(r)
    return (
      <div className="flex flex-wrap gap-1.5">
        {planners.map(pz => {
          const on = d.ccPlanners.includes(pz.email)
          return (
            <button type="button" key={pz.email} onClick={() => togglePlannerCc(r, pz.email)}
              className={`text-xs px-2.5 py-1 rounded-lg border transition-colors ${
                on ? 'border-teal-400 bg-teal-50 text-teal-700' : 'border-gray-200 text-gray-500 hover:bg-gray-50'
              }`}>
              {on ? '✓ ' : ''}{pz.displayName || pz.email}
            </button>
          )
        })}
        {planners.length === 0 && <span className="text-xs text-gray-500">尚無 Planner</span>}
      </div>
    )
  }

  // 「還沒過期」= 這份指派仍然有意義（可能是排定中還沒開始，也可能是已經生效中），
  // 兩種狀態都要在 manager 的面板顯示目前設定、並提供取消，差別只在文字說明
  const delegationExists = !!(reviewDelegation && reviewDelegation.expiresAt && reviewDelegation.expiresAt.toDate() > new Date())
  const delegationStarted = !reviewDelegation?.startsAt || reviewDelegation.startsAt.toDate() <= new Date()
  const reviewerOptions = [...designers, ...planners]

  return (
    <div className="p-4 sm:p-8">
      <h1 className="text-2xl font-bold text-gray-800 mb-1">需求審核</h1>
      <p className="text-sm text-gray-500 mb-5">核准並指派設計師(可多位)、填寫注意事項、可變更交期,或駁回</p>

      {/* 代理審核中的人看到的提示（manager 不會看到，因為 manager 本來就有完整權限） */}
      {isDelegatedReviewer && !isManager && (
        <div className="mb-5 text-sm bg-amber-50 border border-amber-200 text-amber-700 rounded-xl px-4 py-2.5">
          你目前是臨時審核代理人（{delegationStartDay(reviewDelegation)} – {delegationEndDay(reviewDelegation)}）。可以核准/駁回待審核需求，但無法編輯已審核過的需求。
        </div>
      )}

      {/* manager 專屬：指派/取消臨時審核代理人 */}
      {isManager && (
        <div className="mb-5 bg-white rounded-xl border border-gray-200 p-4">
          <p className="text-sm font-medium text-gray-700 mb-2">臨時審核代理人</p>
          {delegationExists ? (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="text-gray-600">
                {delegationStarted ? '目前代理人：' : '已排定代理人：'}
                <b className="text-gray-800">{reviewDelegation.personName}</b>
                {reviewDelegation.startsAt && !delegationStarted && <>，{delegationStartDay(reviewDelegation)} 開始</>}
                ，到 {delegationEndDay(reviewDelegation)} 為止(含當天)
                {delegationStarted ? '' : '（尚未開始）'}
              </span>
              <button onClick={revokeDelegation} disabled={delegateBusy}
                className="text-red-500 hover:underline disabled:opacity-50">取消代理</button>
            </div>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label className="block text-xs text-gray-500 mb-1">代理人</label>
                <select value={delegateEmail} onChange={e => setDelegateEmail(e.target.value)}
                  className="border border-gray-300 rounded-lg px-3 py-2 text-sm min-w-[160px]">
                  <option value="">請選擇</option>
                  {reviewerOptions.map(p => (
                    <option key={p.email} value={p.email}>{p.displayName || p.email}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">代理起始日</label>
                <input type="date" value={delegateStartDate} onChange={e => setDelegateStartDate(e.target.value)}
                  className="border border-gray-300 rounded-lg px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">代理到（含當天）</label>
                <input type="date" value={delegateEndDate} onChange={e => setDelegateEndDate(e.target.value)}
                  className="border border-gray-300 rounded-lg px-3 py-2 text-sm" />
              </div>
              <button onClick={grantDelegation} disabled={delegateBusy}
                className="bg-gray-800 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-900 disabled:opacity-50">指派</button>
              {delegateErr && <p className="text-xs text-red-500 w-full">{delegateErr}</p>}
            </div>
          )}
          <p className="text-xs text-gray-400 mt-2">代理人可以核准/駁回待審核需求，無法編輯已審核過的需求或動用其他主管功能，到期後自動失效。</p>
        </div>
      )}

      <div className="flex flex-col lg:flex-row gap-6 items-start">
      <div className="flex-1 min-w-0">
      <div className="flex gap-2 mb-5">
        <button onClick={() => setTab('pending')}
          className={`text-sm px-4 py-1.5 rounded-full ${tab === 'pending' ? 'bg-blue-600 text-white' : 'bg-white border border-gray-200 text-gray-600'}`}>
          待審核 {pending.length > 0 && <span className="ml-1">({pending.length})</span>}
        </button>
        <button onClick={() => setTab('all')}
          className={`text-sm px-4 py-1.5 rounded-full ${tab === 'all' ? 'bg-blue-600 text-white' : 'bg-white border border-gray-200 text-gray-600'}`}>
          全部總覽 ({requests.length})
        </button>
      </div>

      <div className="space-y-3">
        {shown.map(r => {
          const meta = statusMeta(r.status)
          const d = eff(r)
          const isEditing = editing === r.id
          // 待審核時才需要提醒「近期同一個案子是誰負責的」，幫助決定要發稿給誰
          const similarPast = r.status === 'pending' ? findSimilarPastRequest(requests, r) : null
          const similarPastDesigners = similarPast?.assignedDesigners || []
          const similarPastDesignerNames = similarPast?.assignedDesignersNames?.length
            ? similarPast.assignedDesignersNames
            : similarPastDesigners
          return (
            <div key={r.id} className="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
              <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-gray-800">
                    {urgentInfo(r).urgent && <Icon name="flame" className="text-red-500" />}
                    {r.projectName || r.title}
                  </p>
                  <p className="text-xs text-gray-500 mt-1">
                    {r.region ? r.region + ' · ' : ''}{(r.docTypes || []).join('、')} · 交期 {r.dueDate || '未指定'}
                  </p>
                  <p className="text-xs text-gray-500 mt-0.5">提交：{r.submittedByName || r.submittedBy} · {fmt(r.createdAt)}</p>
                  {r.description && (
                    <p className="text-sm text-gray-600 mt-2 whitespace-pre-wrap bg-gray-50 rounded-lg p-2">
                      <Linkify text={r.description} />
                    </p>
                  )}
                  {r.attachments?.length > 0 && <div className="mt-2"><Attachments items={r.attachments} requestId={r.id} /></div>}
                </div>
                <span className={`text-xs px-2 py-0.5 rounded-full shrink-0 ${meta.color}`}>{meta.label}</span>
              </div>

              {/* 分享連結：審核前後都能建立/使用，跟審核狀態無關 */}
              <div className="mt-2">
                <ShareLinkPanel requestId={r.id} shareToken={r.shareToken} shareExpiresAt={r.shareExpiresAt} />
              </div>

              {/* 待審核:核准/駁回 */}
              {r.status === 'pending' && (
                <div className="mt-4 pt-4 border-t border-gray-100 space-y-3">
                  {!d.rejecting ? (
                    <>
                      {similarPast && (
                        <div className="bg-indigo-50 border border-indigo-100 rounded-lg px-3 py-2 flex items-center justify-between gap-2 flex-wrap">
                          <p className="text-xs text-indigo-700">
                            <Icon name="idea" />近期「{similarPast.projectName || similarPast.title}」是由 <b>{similarPastDesignerNames.join('、') || '—'}</b> 負責，建議可優先指派給同樣的設計師
                          </p>
                          {similarPastDesigners.length > 0 && (
                            <button onClick={() => {
                              const res = applySimilarDesigners(d.designers, similarPastDesigners, activeDesignerEmails)
                              setField(r, {
                                designers: res.designers,
                                err: res.skipped.length > 0 ? `已略過目前不能指派的人(帳號已停用、不存在或不是設計師)：${res.skipped.join('、')}` : '',
                              })
                            }}
                              className="text-xs text-indigo-600 hover:underline font-medium shrink-0">套用</button>
                          )}
                        </div>
                      )}
                      <div>
                        <p className="text-xs font-medium text-gray-600 mb-1.5">指派設計師(可多位)</p>
                        <DesignerPicker r={r} />
                      </div>
                      <div>
                        <p className="text-xs font-medium text-gray-600 mb-1.5">CC 給 Planner(選填，通知信會額外副本給勾選的人)</p>
                        <PlannerCcPicker r={r} />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <p className="text-xs font-medium text-gray-600 mb-1">交期</p>
                          <input type="date" value={d.dueDate} onChange={e => setField(r, { dueDate: e.target.value })}
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
                        </div>
                        <div>
                          <p className="text-xs font-medium text-gray-600 mb-1">審核備註(選填)</p>
                          <input type="text" value={d.note} onChange={e => setField(r, { note: e.target.value })}
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" placeholder="給團隊的審核說明" />
                        </div>
                      </div>
                      <div>
                        <p className="text-xs font-medium text-gray-600 mb-1">注意事項 Comment(planner / 設計師看得到)</p>
                        <textarea rows={2} value={d.comment} onChange={e => setField(r, { comment: e.target.value })}
                          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" placeholder="回給 planner 或設計師的注意事項" />
                      </div>
                      {!attachmentsReady(r) && (
                        <p className="text-xs text-amber-600 bg-amber-50 rounded-lg px-3 py-2">{{ cancelling: '提交人取消了這次上傳，檔案清理中，這筆需求暫時不能核准或駁回。', invalid: '這筆需求的附件狀態異常，暫時不能核准或駁回，請通知工程人員。' }[attachmentLockState(r)] || '附件還在儲存中(提交人正在上傳)，儲存完成後才能核准或駁回。'}</p>
                      )}
                      <div className="flex gap-2">
                        <button onClick={() => approve(r)} disabled={busy === r.id || !attachmentsReady(r)}
                          className="bg-blue-600 text-white text-sm px-4 py-2 rounded-lg hover:bg-blue-700 disabled:opacity-50">核准並指派</button>
                        <button onClick={() => setDraft(r.id, { rejecting: true, err: '' })} disabled={!attachmentsReady(r)}
                          className="text-sm px-3 py-2 rounded-lg text-red-500 hover:bg-red-50 disabled:opacity-50">駁回</button>
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <input type="text" placeholder="駁回原因" value={d.reason}
                        onChange={e => setDraft(r.id, { reason: e.target.value })}
                        className="border border-gray-300 rounded-lg px-3 py-2 text-sm flex-1 min-w-[200px]" />
                      <button onClick={() => reject(r)} disabled={busy === r.id || !attachmentsReady(r)}
                        className="bg-red-600 text-white text-sm px-4 py-2 rounded-lg hover:bg-red-700 disabled:opacity-50">確認駁回</button>
                      <button onClick={() => setDraft(r.id, { rejecting: false, err: '' })}
                        className="text-sm px-3 py-2 rounded-lg text-gray-500 hover:bg-gray-100">取消</button>
                    </div>
                  )}
                  {d.err && <p className="text-xs text-red-500">{d.err}</p>}
                </div>
              )}

              {/* 已處理:顯示資訊 + 可編輯(設計師/交期/注意事項) */}
              {r.status !== 'pending' && (
                <div className="mt-3 pt-3 border-t border-gray-100">
                  {!isEditing ? (
                    <div className="text-xs text-gray-500 space-y-1">
                      <div className="flex flex-wrap gap-x-4 gap-y-1">
                        {(r.assignedDesigners?.length > 0) && <span>指派：<b className="text-gray-700">{r.assignedDesigners.join('、')}</b></span>}
                        <span>交期：<b className="text-gray-700">{r.dueDate || '未指定'}</b></span>
                        {r.completedAt && <span>結案：{fmt(r.completedAt)}</span>}
                      </div>
                      {(r.ccPlanners?.length > 0) && <div>CC：{plannerNamesOf(r.ccPlanners).join('、')}</div>}
                      {r.reviewNote && <div>審核備註：{r.reviewNote}</div>}
                      {r.comment && <div className="text-amber-700 bg-amber-50 rounded px-2 py-1 inline-block"><Icon name="pin" />注意事項：{r.comment}</div>}
                      {r.rejectReason && <div className="text-red-500">駁回原因：{r.rejectReason}</div>}
                      {/* 事後編輯是 manager 專屬（firestore.rules 的 isManagerMetaEdit 沒開放給代理人），
                          代理人身分就不顯示這顆按鈕，不然點了也只會被規則擋掉 */}
                      {r.status !== 'rejected' && isManager && (
                        <button onClick={() => { setEditing(r.id); setDraft(r.id, {}) }}
                          className="text-blue-500 hover:underline mt-1">✎ 編輯指派 / 交期 / 注意事項</button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div>
                        <p className="text-xs font-medium text-gray-600 mb-1.5">指派設計師(可多位)</p>
                        <DesignerPicker r={r} />
                      </div>
                      <div>
                        <p className="text-xs font-medium text-gray-600 mb-1.5">CC 給 Planner(選填)</p>
                        <PlannerCcPicker r={r} />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <p className="text-xs font-medium text-gray-600 mb-1">交期</p>
                          <input type="date" value={d.dueDate} onChange={e => setField(r, { dueDate: e.target.value })}
                            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
                        </div>
                      </div>
                      <div>
                        <p className="text-xs font-medium text-gray-600 mb-1">注意事項 Comment</p>
                        <textarea rows={2} value={d.comment} onChange={e => setField(r, { comment: e.target.value })}
                          className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
                      </div>
                      <div className="flex gap-2">
                        <button onClick={() => saveChanges(r)} disabled={busy === r.id}
                          className="bg-blue-600 text-white text-sm px-4 py-2 rounded-lg hover:bg-blue-700 disabled:opacity-50">儲存變更</button>
                        <button onClick={() => { setEditing(null); setDrafts(p => ({ ...p, [r.id]: {} })) }}
                          className="text-sm px-3 py-2 rounded-lg text-gray-500 hover:bg-gray-100">取消</button>
                      </div>
                      {d.err && <p className="text-xs text-red-500">{d.err}</p>}
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
        {shown.length === 0 && (
          <div className="text-center text-gray-500 text-sm py-12 bg-white rounded-xl border border-gray-100">
            {tab === 'pending' ? <>目前沒有待審核的需求 <Icon name="party" bare /></> : '尚無需求'}
          </div>
        )}
      </div>
      </div>

      {/* 右側面板：每個設計師目前手中進行中案件數與工作量，方便審核當下就能評估要發稿給誰，
          不用切去別頁查。lg 以上跟左側清單並排、sticky 在畫面上；再窄的螢幕退回堆疊在下方 */}
      <div className="w-full lg:w-80 shrink-0 lg:sticky lg:top-6">
        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <p className="text-sm font-semibold text-gray-700"><Icon name="users" />設計師工作量</p>
          {/* 算法(見 utils/designerLoad.js)：只計已發稿、設計中；設計確認中是在等對方確認，不計入；★ 重要案件加乘 */}
          <p className="text-xs text-gray-500 mt-0.5 mb-3">不含設計確認中{isManager ? `；★ 重要案件以 ${STAR_WEIGHT} 件計` : ''}</p>
          {designers.length === 0 ? (
            <p className="text-xs text-gray-500">尚無設計師，請先到人員管理新增</p>
          ) : (
            <div className="space-y-4">
              {designers.map(dz => {
                // 算 loading 的案件(已發稿、設計中)，有標記重要(★，見需求總表的 toggleImportant)的排前面，
                // 避免超過 4 筆被截斷時剛好漏掉；n 是加乘後的分數(★ 案件算 STAR_WEIGHT 件)
                const items = loadItems(loadRequests, dz.email)
                const n = loadScore(items)
                const stars = items.filter(r => r.important).length
                const waiting = waitingCount(loadRequests, dz.email)
                const level = loadLevel(n)
                const maxCount = Math.max(1, ...designers.map(d2 => loadScore(loadItems(loadRequests, d2.email))))
                return (
                  <div key={dz.email}>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-sm font-medium text-gray-700 truncate">{dz.displayName || dz.email}</span>
                      <span className={`inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-white text-xs font-bold leading-none shrink-0 ${level.color}`}>
                        {n}
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-gray-100 rounded-full overflow-hidden mb-1">
                      <div className={`h-full rounded-full transition-all ${level.color}`}
                        style={{ width: `${n > 0 ? Math.max((n / maxCount) * 100, 8) : 0}%` }} />
                    </div>
                    <p className="text-xs text-gray-500 mb-1">
                      {level.label}
                      {items.length > 0 && `・${items.length} 件${stars > 0 ? `，其中 ★${stars} 件加乘` : ''}`}
                    </p>
                    {n > 0 && (
                      <ul className="space-y-0.5">
                        {items.slice(0, 4).map(r => (
                          <li key={r.id} className={`text-xs truncate ${r.important ? 'text-amber-600 font-medium' : 'text-gray-500'}`}
                            title={r.important ? `★ 重要：${r.projectName || r.title}` : (r.projectName || r.title)}>
                            {r.important ? '★ ' : '· '}{r.projectName || r.title || '（未命名）'}
                          </li>
                        ))}
                        {items.length > 4 && <li className="text-xs text-gray-400">+{items.length - 4} 筆</li>}
                      </ul>
                    )}
                    {waiting > 0 && <p className="text-note text-gray-400 mt-1">另有 {waiting} 件設計確認中(不計入)</p>}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
      </div>
    </div>
  )
}
