// 發稿審核頁的判斷邏輯(純函式)。驗證規則直接引用 functions/requestReview.js——前端與伺服端(callable
// reviewRequest、Firestore 規則的對應條件)用同一份程式，UI 先擋的條件與伺服端一定一致。
import {
  isValidDateString, normalizeDesignerList, designerEligibility, attachmentsReady, attachmentLockState, MAX_ATTACHMENTS,
  delegationWindow, isDelegatedAt, findConflicts, MAX_DESIGNERS,
} from '../../functions/requestReview.js'
import { taipeiDateStr } from './taipeiDate.js'

export {
  isValidDateString, normalizeDesignerList, designerEligibility, attachmentsReady, attachmentLockState, MAX_ATTACHMENTS,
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

// ── 草稿與「原始值」 ─────────────────────────────────────────────────────────
// 並行修改的比對基準(base)必須是「使用者開始改這個欄位時看到的值」，不能在儲存時才從即時更新後的資料取：
// 否則別人在這中間改了同一個欄位，儲存時的基準剛好等於別人的新值，伺服端比對不出衝突，會默默蓋掉對方。
// 做法：草稿(draft)除了使用者改過的欄位值，另外有 orig：每個欄位「第一次被修改」的那一刻，把當時需求上的值固定下來，
// 之後即時更新不會再動它；沒改過的欄位不進 orig 也不會送出。使用者把欄位改回原始值就視為沒有修改。
// 草稿欄位名 ↔ 需求欄位名
export const DRAFT_TO_REQUEST = { designers: 'assignedDesigners', ccPlanners: 'ccPlanners', dueDate: 'dueDate', comment: 'comment', note: 'reviewNote' }
export const REQUEST_TO_DRAFT = Object.fromEntries(Object.entries(DRAFT_TO_REQUEST).map(([d, r]) => [r, d]))
const LIST_KEYS = ['designers', 'ccPlanners']

// 需求上這個草稿欄位目前的值(正規化：清單回 []，文字回 '')
export function originalOf(request, draftKey) {
  const v = request?.[DRAFT_TO_REQUEST[draftKey]]
  return LIST_KEYS.includes(draftKey) ? [...(v || [])] : (v || '')
}

// 使用者改了欄位：套用修改，並把「第一次被改」的欄位的原始值固定在 orig。→ 新的 draft(不改傳入的物件)
export function editDraft(draft, request, patch) {
  const next = { ...(draft || {}), ...patch }
  const orig = { ...((draft && draft.orig) || {}) }
  for (const k of Object.keys(patch)) {
    if (k in DRAFT_TO_REQUEST && orig[k] === undefined) orig[k] = originalOf(request, k)
  }
  next.orig = orig
  return next
}

// 伺服端回報這些需求欄位發生衝突：把對應的草稿值與原始值都丟掉(畫面改顯示最新內容，使用者重新確認後再改，會以新的內容當基準)
export function dropConflictFields(draft, requestFields) {
  const next = { ...(draft || {}) }
  const orig = { ...(next.orig || {}) }
  for (const f of requestFields || []) {
    const k = REQUEST_TO_DRAFT[f]
    if (!k) continue
    delete next[k]
    delete orig[k]
  }
  next.orig = orig
  return next
}

const sameValue = (k, x, y) => (LIST_KEYS.includes(k) ? sameList(x, y) : String(x || '').trim() === String(y || '').trim())

// 已發稿後編輯：只挑出「使用者真的改了」的欄位(跟開始改的原始值不同)，連同那個原始值(base)一起送給伺服端，
// 伺服端只寫入這些欄位，並用 base 偵測同一欄位的並行修改。→ { changes, base }
export function buildEditChanges(draft) {
  const changes = {}
  const base = {}
  const orig = draft?.orig || {}
  for (const [k, field] of Object.entries(DRAFT_TO_REQUEST)) {
    if (draft?.[k] === undefined || orig[k] === undefined) continue
    if (sameValue(k, draft[k], orig[k])) continue
    changes[field] = LIST_KEYS.includes(k) ? draft[k] : String(draft[k]).trim()
    base[field] = orig[k]
  }
  return { changes, base }
}

// 核准：送完整的審核表單(draft 是「有效草稿」：沒改過的欄位已回退到需求現值)。
// base 只帶交期，而且基準規則跟編輯一樣：審核人手動改過交期，base 就是他「開始改的那一刻」看到的交期，
// 提交人在這之後又改了交期就會被伺服端擋下重新確認；沒改過交期就用目前看到的值(沒有衝突可言)。
// rawDraft：使用者的原始草稿(含 orig)。→ { changes, base }
export function buildApprovePayload(request, draft, rawDraft) {
  const origDue = rawDraft?.orig?.dueDate
  return {
    changes: {
      assignedDesigners: draft.designers,
      ccPlanners: draft.ccPlanners,
      dueDate: draft.dueDate,
      comment: (draft.comment || '').trim(),
      reviewNote: (draft.note || '').trim(),
    },
    base: { dueDate: origDue !== undefined ? origDue : (request.dueDate || '') },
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
