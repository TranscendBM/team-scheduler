// 發稿審核流程的純函式(不連任何 Firebase 服務，方便單元測試)。
// 前端有一份對應的 src/utils/requestReview.js(UI 要用同一套規則先擋)；兩邊的行為由
// test/unit/requestReviewParity.test.js 對照確認一致，改這裡時前端那份也要一起改。

// 時區固定 Asia/Taipei(+08:00，沒有日光節約時間)
export const TAIPEI_OFFSET = '+08:00'
export const MAX_DESIGNERS = 10
export const MAX_CC_PLANNERS = 10
export const MAX_TEXT_LENGTH = 2000
const DAY_MS = 24 * 60 * 60 * 1000

// 有效的 YYYY-MM-DD(連「2026-02-30」這種不存在的日子都擋掉)
export function isValidDateString(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  if (m < 1 || m > 12 || d < 1) return false
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

// 設計師名單整理：必須是字串陣列、去頭尾空白、轉小寫、不得重複、至少一位。
// → { ok: true, emails } 或 { ok: false, error }
export function normalizeDesignerList(list) {
  if (!Array.isArray(list)) return { ok: false, error: '設計師名單格式不正確' }
  if (list.length === 0) return { ok: false, error: '請至少選一位設計師' }
  if (list.length > MAX_DESIGNERS) return { ok: false, error: `設計師最多 ${MAX_DESIGNERS} 位` }
  const emails = []
  for (const raw of list) {
    if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, error: '設計師名單含有無效的項目' }
    emails.push(raw.trim().toLowerCase())
  }
  if (new Set(emails).size !== emails.length) return { ok: false, error: '設計師名單有重複的人' }
  return { ok: true, emails }
}

// CC Planner 名單整理(型別、上限、去重)；身分/角色由寄信那一步再驗證
export function normalizeCcList(list) {
  if (list === undefined || list === null) return { ok: true, emails: [] }
  if (!Array.isArray(list)) return { ok: false, error: 'CC 名單格式不正確' }
  if (list.length > MAX_CC_PLANNERS) return { ok: false, error: `CC 最多 ${MAX_CC_PLANNERS} 位` }
  const emails = []
  for (const raw of list) {
    if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, error: 'CC 名單含有無效的項目' }
    emails.push(raw.trim().toLowerCase())
  }
  return { ok: true, emails: [...new Set(emails)] }
}

// users 文件是否為「目前可以被指派的設計師」→ { ok } 或 { ok: false, reason }
export function designerEligibility(userData) {
  if (!userData || typeof userData !== 'object') return { ok: false, reason: '帳號不存在' }
  if (userData.active === false) return { ok: false, reason: '帳號已停用' }
  if (userData.role !== 'designer') return { ok: false, reason: '角色不是設計師' }
  return { ok: true }
}

// 這筆需求的附件是否已經全部存好(新需求建立時 pendingAttachments = 要上傳的檔數，全部存完才歸零；
// 舊資料沒有這個欄位，視為已完成)
export function attachmentsReady(request) {
  const n = request?.pendingAttachments
  return n === undefined || n === null || n === 0
}

// ── 臨時審核代理人 ────────────────────────────────────────────────────────────
// 起訖日期一律依台北時間：起始日 00:00(含)開始，結束日「隔天 00:00」(不含)為止。
function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d) + n * DAY_MS).toISOString().slice(0, 10)
}
export function delegationWindow(startDate, endDate) {
  if (!isValidDateString(startDate)) return { ok: false, error: '起始日不是有效的日期' }
  if (!isValidDateString(endDate)) return { ok: false, error: '到期日不是有效的日期' }
  if (endDate < startDate) return { ok: false, error: '到期日不能早於起始日' }
  return {
    ok: true,
    startsAtMs: new Date(`${startDate}T00:00:00${TAIPEI_OFFSET}`).getTime(),
    expiresAtMs: new Date(`${addDays(endDate, 1)}T00:00:00${TAIPEI_OFFSET}`).getTime(),
  }
}

const toMs = (v) => {
  if (v === undefined || v === null) return null
  if (typeof v === 'number') return v
  if (typeof v.toMillis === 'function') return v.toMillis()
  if (v instanceof Date) return v.getTime()
  if (typeof v.seconds === 'number') return v.seconds * 1000
  return null
}

// 目前這個時間點，這位使用者是不是有效的審核代理人(後端以伺服器時間判定)。
// 舊的代理紀錄(沒有 startDate/endDate 欄位)沿用原本存的 startsAt/expiresAt，不重新解讀。
export function isDelegatedAt(delegation, email, nowMs) {
  if (!delegation || !email) return false
  if (delegation.loginEmail !== email) return false
  const expires = toMs(delegation.expiresAt)
  if (expires === null) return false
  const starts = toMs(delegation.startsAt) ?? 0
  return nowMs >= starts && nowMs < expires
}

// ── 並行修改比對 ──────────────────────────────────────────────────────────────
const norm = (field, v) => {
  if (field === 'assignedDesigners' || field === 'ccPlanners') {
    return JSON.stringify([...(Array.isArray(v) ? v : [])].map((x) => String(x).toLowerCase()).sort())
  }
  return JSON.stringify(v ?? '')
}
// base：使用者「編輯當下看到」的值；current：資料庫目前的值。回傳兩者不一致的欄位名稱。
export function findConflicts(current, base, fields) {
  return fields.filter((f) => base && f in base && norm(f, base[f]) !== norm(f, current?.[f]))
}
