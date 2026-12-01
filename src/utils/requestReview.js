// 發稿審核頁的判斷邏輯(純函式)。驗證規則直接引用 functions/requestReview.js——前端與伺服端(callable
// reviewRequest、Firestore 規則的對應條件)用同一份程式，UI 先擋的條件與伺服端一定一致。
import {
  isValidDateString, normalizeDesignerList, designerEligibility, attachmentsReady,
  delegationWindow, isDelegatedAt, findConflicts, MAX_DESIGNERS,
} from '../../functions/requestReview.js'
import { taipeiDateStr } from './taipeiDate'

export {
  isValidDateString, normalizeDesignerList, designerEligibility, attachmentsReady,
  delegationWindow, isDelegatedAt, findConflicts, MAX_DESIGNERS,
}

const sameList = (a, b) => {
  const x = [...(a || [])].map((e) => String(e).toLowerCase()).sort()
  const y = [...(b || [])].map((e) => String(e).toLowerCase()).sort()
  return x.length === y.length && x.every((v, i) => v === y[i])
}

// 核准或編輯送出前的欄位檢查 → 錯誤訊息，沒問題回傳 ''。
//   draft：{ designers: [email], dueDate }
//   activeDesigners：目前可以被指派的設計師 email 清單(users 裡 role=designer 且未停用)
//   mode：'approve'(一律檢查設計師與交期) | 'edit'(已發稿，名單不可清空；交期有改才檢查，舊資料不受影響)
//   request：目前的需求(edit 時用來判斷交期有沒有改)
export function validateReviewDraft({ draft, activeDesigners, mode, request }) {
  const n = normalizeDesignerList(draft.designers)
  if (!n.ok) return n.error
  const active = new Set((activeDesigners || []).map((e) => String(e).toLowerCase()))
  const bad = n.emails.filter((e) => !active.has(e))
  if (bad.length > 0) return `這些人目前不能被指派(帳號已停用、不存在或不是設計師)：${bad.join('、')}，請先取消勾選`
  const dueChanged = mode === 'approve' || (draft.dueDate || '') !== (request?.dueDate || '')
  if (dueChanged && !isValidDateString(draft.dueDate)) return '交期必須是有效的日期(YYYY-MM-DD)'
  return ''
}

// 已發稿後編輯：只挑出「這次真的改了」的欄位，連同編輯當下看到的舊值(base)一起送給伺服端，
// 伺服端只寫入這些欄位，並用 base 偵測同一欄位的並行修改。→ { changes, base }
export function buildEditChanges(request, draft) {
  const changes = {}
  const base = {}
  const note = (k, v, was) => { changes[k] = v; base[k] = was }
  if (!sameList(draft.designers, request.assignedDesigners)) note('assignedDesigners', draft.designers, request.assignedDesigners || [])
  if (!sameList(draft.ccPlanners, request.ccPlanners)) note('ccPlanners', draft.ccPlanners, request.ccPlanners || [])
  if ((draft.dueDate || '') !== (request.dueDate || '')) note('dueDate', draft.dueDate, request.dueDate || '')
  if ((draft.comment || '').trim() !== (request.comment || '')) note('comment', draft.comment.trim(), request.comment || '')
  if ((draft.note || '').trim() !== (request.reviewNote || '')) note('reviewNote', draft.note.trim(), request.reviewNote || '')
  return { changes, base }
}

// 核准：送完整的審核表單；base 只帶交期(提交人在審核前若改過交期，要讓審核人重新確認)
export function buildApprovePayload(request, draft) {
  return {
    changes: {
      assignedDesigners: draft.designers,
      ccPlanners: draft.ccPlanners,
      dueDate: draft.dueDate,
      comment: (draft.comment || '').trim(),
      reviewNote: (draft.note || '').trim(),
    },
    base: { dueDate: request.dueDate || '' },
  }
}

// 「套用近期相似案件」：只帶入目前可以被指派的人，已停用/不存在的略過並回報。
// → { designers: 套用後的名單, skipped: 被略過的 email }
export function applySimilarDesigners(current, similar, activeDesigners) {
  const active = new Set((activeDesigners || []).map((e) => String(e).toLowerCase()))
  const next = [...(current || [])]
  const skipped = []
  for (const raw of similar || []) {
    const e = String(raw).toLowerCase()
    if (!active.has(e)) { skipped.push(raw); continue }
    if (!next.some((x) => String(x).toLowerCase() === e)) next.push(raw)
  }
  return { designers: next, skipped }
}

// 呼叫 reviewRequest callable 失敗時，轉成使用者看得懂的訊息。
// → { message, conflictFields?, current?, invalid?, pendingAttachments? }
export function describeReviewError(err) {
  const details = err?.details || {}
  const code = String(err?.code || '')
  if (details.code === 'conflict') {
    return { message: `這些欄位剛剛被別人修改過：${(details.fields || []).join('、')}。已更新成最新內容，請重新確認後再儲存。`, conflictFields: details.fields || [], current: details.current || {} }
  }
  if (details.code === 'invalid-designers') return { message: err.message, invalid: details.invalid || [] }
  if (details.code === 'attachments-pending') return { message: '附件還在儲存中，暫時不能審核，請稍後再試。', pendingAttachments: true }
  if (code.endsWith('permission-denied')) return { message: err.message || '沒有權限執行這個操作' }
  return { message: err?.message || code || '操作失敗，請稍後再試' }
}

// ── 代理人 ────────────────────────────────────────────────────────────────────
const tsMs = (v) => (v && typeof v.toMillis === 'function' ? v.toMillis() : (v instanceof Date ? v.getTime() : null))

// 這份代理紀錄到「哪一天」(台北，含當天)：結束邊界是排他的「隔天 00:00」，所以減 1 毫秒再取日期。
export function delegationEndDay(d) {
  const ms = tsMs(d?.expiresAt)
  return ms === null ? '' : taipeiDateStr(new Date(ms - 1))
}
export function delegationStartDay(d) {
  const ms = tsMs(d?.startsAt)
  return ms === null ? '' : taipeiDateStr(new Date(ms))
}

// 下一個會讓代理狀態改變的時間點(開始或結束)離現在多久(毫秒)；沒有就回傳 null。
// 頁面一直開著時靠這個排程重新判斷，不用重新整理。setTimeout 上限約 24.8 天，所以呼叫端要用 Math.min 限縮。
export function nextDelegationChangeMs(d, nowMs) {
  const points = [tsMs(d?.startsAt), tsMs(d?.expiresAt)].filter((t) => t !== null && t > nowMs)
  return points.length === 0 ? null : Math.min(...points) - nowMs
}
