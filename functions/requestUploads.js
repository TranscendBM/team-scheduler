// 新需求的附件上傳：「完成回填」與「取消」都由可信後端(Admin SDK)在 Firestore 交易裡處理。
//
// 為什麼不讓客戶端自己回填/刪除：
//  - 回填：客戶端只能保證「我送出的 metadata 長這樣」，不能證明 Storage 上真的有這些物件、筆數與路徑一一對應。
//    由後端驗證(筆數 = 建立時宣告的 pendingAttachments、路徑屬於這筆需求且不重複、Storage 物件都存在、沒有多餘物件)，
//    並自己從 Storage 取得大小與下載連結後才寫入，並解除審核鎖(pendingAttachments → 0)。
//  - 取消：舊作法是客戶端先刪 Storage 檔案、再刪需求文件，若另一個分頁剛好完成回填，會留下指向已刪檔案的需求。
//    現在先在交易裡「取得取消權」(寫入 cancelRequestedAt)，之後的完成回填一律被拒；取得取消權之後才清理這次上傳的物件。
//
// 完成與取消共用同一套狀態判斷(attachmentLockState，見 requestReview.js)，而且都在交易裡重新讀需求再判斷，
// 兩者對同一份文件的交易會序列化，所以「完成先成功 → 取消被拒、不刪檔」與「取消先成功 → 完成被拒」一定二選一。
//
// 清理可重試：清理失敗時文件保留(狀態 cancelling，記錄失敗的路徑與次數)，再呼叫一次取消就會從清理繼續。
// 已知限制：取消生效「之後」才完成上傳的物件(舊分頁還在傳)可能殘留；需求文件被刪除時 cleanupOnDelete 還會再清一次資料夾，
// 但那個觸發器是盡力而為。Storage 規則不在這次修改範圍，所以沒有在規則層擋掉取消後的新上傳。
import { randomUUID } from 'node:crypto'
import { HttpsError } from 'firebase-functions/v2/https'
import { FieldValue } from 'firebase-admin/firestore'
import { attachmentLockState, MAX_ATTACHMENTS } from './requestReview.js'

const FILE_RE = /^[A-Za-z0-9._-]{1,200}$/
const MAX_FILE_BYTES = 10 * 1024 * 1024
const MAX_NAME_LENGTH = 300

export const attachmentFolder = (requestId) => `attachments/${requestId}/`

export function isPathOfRequest(requestId, path) {
  if (typeof path !== 'string') return false
  const parts = path.split('/')
  return parts.length === 3 && parts[0] === 'attachments' && parts[1] === requestId && FILE_RE.test(parts[2])
}

const fail = (code, message, detailsCode, extra = {}) => new HttpsError(code, message, { code: detailsCode, ...extra })

const normEmail = (v) => String(v || '').trim().toLowerCase()
const pathsOf = (atts) => (Array.isArray(atts) ? atts : []).map((a) => a?.storagePath).filter((p) => typeof p === 'string')
const sameSet = (a, b) => a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i])

function parseRequestId(data) {
  const requestId = String(data?.requestId || '').trim()
  if (!requestId || requestId.includes('/')) throw new HttpsError('invalid-argument', '缺少 requestId')
  return requestId
}

// 客戶端宣告的附件：只收 name 與 storagePath；大小、下載連結一律由後端從 Storage 取得，不信任客戶端。
export function parseDeclaredAttachments(requestId, raw) {
  if (!Array.isArray(raw) || raw.length < 1) throw fail('invalid-argument', '沒有要回填的附件', 'no-attachments')
  if (raw.length > MAX_ATTACHMENTS) throw fail('invalid-argument', `附件最多 ${MAX_ATTACHMENTS} 個`, 'too-many')
  const seen = new Set()
  return raw.map((a) => {
    const name = a?.name
    const storagePath = a?.storagePath
    if (typeof name !== 'string' || name.length < 1 || name.length > MAX_NAME_LENGTH) throw fail('invalid-argument', '附件名稱不正確', 'invalid-name')
    if (!isPathOfRequest(requestId, storagePath)) throw fail('invalid-argument', '附件路徑不屬於這筆需求', 'invalid-path', { path: String(storagePath) })
    if (seen.has(storagePath)) throw fail('invalid-argument', '附件路徑重複', 'duplicate-path', { path: storagePath })
    seen.add(storagePath)
    return { name, storagePath }
  })
}

// 帳號必須存在且啟用。→ users 文件資料
async function readActiveUser(tx, firestoreDb, callerEmail) {
  const snap = await tx.get(firestoreDb.collection('users').doc(callerEmail))
  if (!snap.exists || snap.data().active === false) throw new HttpsError('permission-denied', '帳號不在白名單或已停用')
  return snap.data()
}

// ── 完成回填 ────────────────────────────────────────────────────────────────
// 依目前的需求資料判斷能不能完成。→ 'ok'(可以完成) | 'already'(之前已經用同一份附件完成過，重試安全)；其他情況丟錯。
function judgeCompletion(cur, callerEmail, declaredPaths) {
  if (!cur) throw new HttpsError('not-found', '找不到這筆需求')
  if (normEmail(cur.submittedBy) !== callerEmail) throw new HttpsError('permission-denied', '只有提交人可以完成自己需求的附件')
  if (cur.status !== 'pending') throw fail('failed-precondition', '這筆需求已經不是待審核狀態', 'not-pending')
  const state = attachmentLockState(cur)
  if (state === 'settled') {
    if (Array.isArray(cur.attachments) && cur.attachments.length > 0 && sameSet(pathsOf(cur.attachments), declaredPaths)) return 'already'
    throw fail('failed-precondition', '這筆需求的附件已經處理完成，不能再回填', 'already-settled')
  }
  if (state === 'cancelling') throw fail('failed-precondition', '這筆需求的上傳已經被取消，不能再回填', 'cancelled')
  if (state === 'invalid') throw fail('failed-precondition', '這筆需求的附件狀態異常，無法完成', 'invalid-flag')
  if (Array.isArray(cur.attachments) && cur.attachments.length > 0) throw fail('failed-precondition', '這筆需求的附件狀態異常(上傳中卻已有附件)', 'invalid-state')
  if (declaredPaths.length !== cur.pendingAttachments) {
    throw fail('failed-precondition', `附件數量不符：建立時預計 ${cur.pendingAttachments} 個，這次只有 ${declaredPaths.length} 個`, 'count-mismatch', { expected: cur.pendingAttachments, got: declaredPaths.length })
  }
  return 'ok'
}

// 確認 Storage 上的物件跟宣告的路徑一一對應，並取得大小與下載連結。→ 寫進 Firestore 的附件陣列
async function verifyStorageObjects(storage, requestId, declared) {
  const listed = await storage.list(attachmentFolder(requestId))
  const bySize = new Map(listed.map((o) => [o.path, o.size]))
  const declaredPaths = declared.map((d) => d.storagePath)
  const missing = declaredPaths.filter((p) => !bySize.has(p))
  if (missing.length > 0) throw fail('failed-precondition', '有附件的檔案不在儲存空間裡', 'missing-object', { paths: missing })
  const extra = listed.map((o) => o.path).filter((p) => !declaredPaths.includes(p))
  if (extra.length > 0) throw fail('failed-precondition', '儲存空間裡有沒有列在附件清單的檔案', 'unlisted-objects', { paths: extra })
  const badSize = declaredPaths.filter((p) => !(bySize.get(p) > 0 && bySize.get(p) <= MAX_FILE_BYTES))
  if (badSize.length > 0) throw fail('failed-precondition', '有附件的檔案大小不正確(空檔或超過 10MB)', 'invalid-object-size', { paths: badSize })
  const urls = await Promise.all(declaredPaths.map((p) => storage.downloadUrl(p)))
  return declared.map((d, i) => ({ name: d.name, url: urls[i], size: bySize.get(d.storagePath), storagePath: d.storagePath }))
}

// hooks.beforeCommit：測試用，在 Storage 驗證完、寫入交易開始前呼叫(模擬這段時間裡另一個分頁取消)
export async function completeRequestAttachmentsCore(firestoreDb, storage, callerEmail, data, { hooks } = {}) {
  if (!callerEmail) throw new HttpsError('unauthenticated', '請先登入')
  const requestId = parseRequestId(data)
  const declared = parseDeclaredAttachments(requestId, data?.attachments)
  const declaredPaths = declared.map((d) => d.storagePath)
  const reqRef = firestoreDb.collection('requests').doc(requestId)

  // 1) 交易外先判斷一次(早點給出明確的錯誤，也避免為了一定會失敗的請求去讀 Storage)，再驗證 Storage 物件
  const pre = await reqRef.get()
  if (judgeCompletion(pre.exists ? pre.data() : null, callerEmail, declaredPaths) === 'already') return { ok: true, alreadyCompleted: true }
  const attachments = await verifyStorageObjects(storage, requestId, declared)
  await hooks?.beforeCommit?.()

  // 2) 交易裡重新讀、重新判斷(這段時間取消可能已經取得取消權)，才寫入並解除審核鎖
  return firestoreDb.runTransaction(async (tx) => {
    await readActiveUser(tx, firestoreDb, callerEmail)
    const snap = await tx.get(reqRef)
    if (judgeCompletion(snap.exists ? snap.data() : null, callerEmail, declaredPaths) === 'already') return { ok: true, alreadyCompleted: true }
    tx.update(reqRef, { attachments, pendingAttachments: 0, attachmentsCompletedAt: FieldValue.serverTimestamp() })
    return { ok: true, count: attachments.length }
  })
}

// ── 取消 ────────────────────────────────────────────────────────────────────
// 提交人或主管。第一階段(交易)：確認擁有者、狀態、附件鎖，取得取消權(只有 'uploading' 需要寫入；'cancelling' 是重試，直接往下)。
// 第二階段：清理屬於這次上傳的物件(這筆需求的資料夾；文件上已經登記的附件一律跳過，不會刪)。
// 第三階段(交易)：確認清乾淨、狀態仍是 cancelling，才刪除需求文件；清不乾淨就保留文件並記錄，讓使用者/主管可以重試。
export async function cancelRequestUploadCore(firestoreDb, storage, callerEmail, data, { hooks } = {}) {
  if (!callerEmail) throw new HttpsError('unauthenticated', '請先登入')
  const requestId = parseRequestId(data)
  const reqRef = firestoreDb.collection('requests').doc(requestId)

  // 第一階段：取得取消權
  const protectedPaths = await firestoreDb.runTransaction(async (tx) => {
    const user = await readActiveUser(tx, firestoreDb, callerEmail)
    const snap = await tx.get(reqRef)
    if (!snap.exists) throw new HttpsError('not-found', '找不到這筆需求')
    const cur = snap.data()
    if (normEmail(cur.submittedBy) !== callerEmail && user.role !== 'manager') throw new HttpsError('permission-denied', '只有提交人或主管可以取消')
    if (cur.status !== 'pending') throw fail('failed-precondition', '這筆需求已經不是待審核狀態', 'not-pending')
    const state = attachmentLockState(cur)
    if (state === 'settled') throw fail('failed-precondition', '這筆需求的附件已經完成，不能取消上傳', 'already-completed')
    if (state === 'invalid') throw fail('failed-precondition', '這筆需求的附件狀態異常，無法取消', 'invalid-flag')
    if (Array.isArray(cur.attachments) && cur.attachments.length > 0) throw fail('failed-precondition', '這筆需求的附件狀態異常(上傳中卻已有附件)', 'invalid-state')
    if (state === 'uploading') tx.update(reqRef, { cancelRequestedAt: FieldValue.serverTimestamp(), cancelRequestedBy: callerEmail })
    return pathsOf(cur.attachments)
  })
  await hooks?.afterLock?.()

  // 第二階段：清理這次上傳的物件，之後再列一次確認真的清乾淨
  const targetsOf = async () => (await storage.list(attachmentFolder(requestId))).map((o) => o.path)
    .filter((p) => isPathOfRequest(requestId, p) && !protectedPaths.includes(p))
  const failed = []
  for (const path of await targetsOf()) {
    try { await storage.remove(path) } catch { failed.push(path) }
  }
  const remaining = await targetsOf()
  if (failed.length > 0 || remaining.length > 0) {
    const paths = [...new Set([...failed, ...remaining])]
    await firestoreDb.runTransaction(async (tx) => {
      const snap = await tx.get(reqRef)
      if (snap.exists) tx.update(reqRef, { cleanupAttempts: FieldValue.increment(1), cleanupLastAttemptAt: FieldValue.serverTimestamp(), cleanupFailedPaths: paths })
    })
    throw fail('internal', '附件檔案清理未完成，需求先保留，請稍後再按一次取消', 'cleanup-incomplete', { paths })
  }

  // 第三階段：刪除需求文件(狀態必須仍是取消中)
  return firestoreDb.runTransaction(async (tx) => {
    const snap = await tx.get(reqRef)
    if (!snap.exists) return { ok: true, deleted: true }
    const cur = snap.data()
    // 狀態必須仍是「待審核 + 取消中」。不是的話(例如 Rules 被退回舊版期間，舊版畫面核准了這筆鎖住的需求)絕不刪除，保留文件讓人工處理
    if (cur.status !== 'pending' || attachmentLockState(cur) !== 'cancelling') throw fail('failed-precondition', '這筆需求的狀態在清理期間改變了，已停止', 'state-changed')
    tx.delete(reqRef)
    return { ok: true, deleted: true }
  })
}

// ── 正式環境的 Storage 轉接(測試可以換成假的，也可以對 Storage Emulator 用同一份) ─────────────────────
export function createStorageAdapter(getBucket) {
  return {
    async list(prefix) {
      const [files] = await getBucket().getFiles({ prefix })
      return files.filter((f) => !f.name.endsWith('/')).map((f) => ({ path: f.name, size: Number(f.metadata?.size) }))
    },
    // 與用戶端 getDownloadURL 同一種網址(attachmentUrl.js 的驗證格式)：沒有下載憑證就建立一個
    async downloadUrl(path) {
      const bucket = getBucket()
      const file = bucket.file(path)
      const [meta] = await file.getMetadata()
      let token = String(meta?.metadata?.firebaseStorageDownloadTokens || '').split(',')[0]
      if (!token) {
        token = randomUUID()
        await file.setMetadata({ metadata: { firebaseStorageDownloadTokens: token } })
      }
      return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`
    },
    async remove(path) {
      await getBucket().file(path).delete({ ignoreNotFound: true })
    },
  }
}
