// 需求附件的所有「寫入附件清單」都由可信後端(Admin SDK)在 Firestore 交易裡處理：新需求的完成回填、取消，以及編輯時新增/移除/替換附件。
// 客戶端(Firestore Rules)完全不能寫 attachments：新需求只能以空清單建立，之後的附件變更一律走這裡。
//
// ── 為什麼要把附件「複製到客戶端寫不到的位置」才引用 ───────────────────────────────────────
// 客戶端上傳的檔案在 attachments/{requestId}/{檔名}，storage.rules 允許提交人在需求待審核時對它新增、覆蓋、刪除。
// 如果後端只是「在交易外檢查檔案存在」再寫入 Firestore，驗證與寫入之間(以及寫入之後、審核之前)，提交端還是可以刪除或覆蓋這個物件，
// 讓已解鎖的需求引用到缺檔或錯誤版本；「寫入前再查一次」只是縮短視窗，不會消除。
// 所以後端完成時：
//   1. 驗證客戶端上傳的物件(存在、大小、沒有多餘檔案)，記下當時的 md5 與 generation；
//   2. 把物件複製到「這次操作獨占」的路徑 attachments/{requestId}/final/{opId}-{序號}-{檔名}(複製時指定來源 generation)，
//      並確認複製出來的內容雜湊與驗證時一致；opId 是這次呼叫隨機產生的，別的呼叫(重複的完成、另一個編輯)不可能寫到同一個路徑，
//      所以已經發布的複本不會被後端的其他操作覆蓋；下載憑證(token)只在複本發布「之前」設定一次、之後不再動，連結與實際發布的物件一致；
//   3. Firestore 的附件清單只引用 final/ 底下的複本(連同它的來源路徑 sourcePath，用來辨識「同一次提交」)。
// 現有的 storage.rules 只有 attachments/{requestId}/{fileName}(單一層)這個 match 允許客戶端寫，更深一層的路徑會落到
// 檔案最後面的 `match /{allPaths=**} { allow read, write: if false }`，所以 final/ 底下的複本客戶端不能新增、覆蓋、刪除，也不能用 SDK 讀
// (下載連結帶憑證，不經過規則，既有的預覽與下載不受影響)。驗證與複製之間來源被刪或被換，複製會失敗或雜湊不符，完成被拒、需求維持鎖定；
// 複製之後來源怎麼動都不影響已引用的複本。不需要修改 Storage Rules。
// (舊需求的附件仍在 attachments/{requestId}/{檔名} 這一層，維持原狀，仍可預覽、下載。)
//
// ── 狀態與互斥 ────────────────────────────────────────────────────────────────
// 完成與取消共用同一套狀態判斷(attachmentLockState，見 requestReview.js)，而且都在交易裡重新讀需求再判斷，兩者對同一份文件的交易會序列化：
// 「完成先成功 → 取消被拒、不刪檔」與「取消先成功 → 完成被拒」一定二選一。取消先在交易裡取得取消權(cancelRequestedAt)，之後才清理。
// 清理可重試：清理失敗時文件保留(狀態 cancelling，記錄失敗路徑與次數)，再呼叫一次取消會從清理繼續。
// 失敗時自動清理只會刪「確認由這次操作建立(複製回應記錄了確切 generation)、沒有被發布」的複本：先讀 Firestore，文件引用了就保留(例如寫入成功但回應遺失)；
// 刪除一律帶記錄的 generation 做前置條件，沒有 generation 就不送刪除(不用 stat 查到的目前版本補、不退回無條件刪除)。
// 複製被拒(412)、結果不明、沒有 generation、版本對不上 → 保留物件，記在文件的 pendingFinalCleanup 並標明原因：
//   retry:'auto'(有 generation，只是還沒能刪)由下一次成功的編輯/完成再試；retry:'manual'(需人工確認)自動清理絕不碰。
// ── 整個資料夾的清理絕不用前綴刪除 ──────────────────────────────────────────────
// 取消、需求被刪除(cleanupOnDelete)、結案後清理(cleanupOldAttachments)都走 clearRequestObjects：第一層的暫存原檔照路徑刪；
// final/ 的複本只刪「有可信 generation(複製回應記錄的版本)」的，而且帶 generation 前置條件；沒有可信版本、版本對不上、manual、路徑不認得的一律保留，
// 沒有清理記錄也不例外。取消遇到保留的複本時，需求保留並回報 cleanup-manual(不回報已取消、不刪需求)，記錄留在 pendingFinalCleanup 與 cleanupProtectedPaths。
// 編輯移除 final/ 附件同理(removalPending)：路徑與可信 generation 取自交易裡讀到的舊附件紀錄，和附件清單的變更同一個交易記成待清理，交易成功後才帶 generation 刪；
// 結案清理(purgeCompletedRequestFiles)把「是否仍被引用」與「有沒有可信 generation」分開判斷，仍被引用而保留的物件不會讓附件清單被清空。
// 已知限制：取消生效「之後」才寫進 attachments/{requestId}/ 第一層的檔案(舊分頁還在傳)可能殘留；需求文件被刪除之後，
// cleanupOnDelete 會再清一次第一層，但 final/ 底下沒有可信版本的物件不會被刪(人工處理方式見 docs/request-flow-rollout.md)。
import { randomUUID } from 'node:crypto'
import { HttpsError } from 'firebase-functions/v2/https'
import { FieldValue } from 'firebase-admin/firestore'
import { attachmentLockState, isValidDateString, MAX_ATTACHMENTS } from './requestReview.js'
import { resolveAttachmentPath, diagnoseAttachment } from './attachmentPaths.js'

const FILE_RE = /^[A-Za-z0-9._-]{1,200}$/
const MAX_FILE_BYTES = 10 * 1024 * 1024
const MAX_NAME_LENGTH = 300
export const FINAL_DIR = 'final'

export const attachmentFolder = (requestId) => `attachments/${requestId}/`

// 客戶端上傳的位置：attachments/{requestId}/{檔名}(也是舊需求附件的位置)
export function isDraftPath(requestId, path) {
  if (typeof path !== 'string') return false
  const parts = path.split('/')
  return parts.length === 3 && parts[0] === 'attachments' && parts[1] === requestId && FILE_RE.test(parts[2])
}
// 後端驗證後的複本：attachments/{requestId}/final/{檔名}
export function isFinalPath(requestId, path) {
  if (typeof path !== 'string') return false
  const parts = path.split('/')
  return parts.length === 4 && parts[0] === 'attachments' && parts[1] === requestId && parts[2] === FINAL_DIR && FILE_RE.test(parts[3])
}
export const isPathOfRequest = (requestId, path) => isDraftPath(requestId, path) || isFinalPath(requestId, path)
// 這次操作獨占的複本路徑：opId(每次呼叫隨機)與序號保證不同的呼叫、同一次的不同附件都不會撞名；檔名截短讓總長度仍在 200 字內
const newOpId = () => randomUUID().replace(/-/g, '').slice(0, 12)
const finalPathFor = (requestId, opId, index, draftPath) => `attachments/${requestId}/${FINAL_DIR}/${opId}-${index}-${draftPath.split('/')[2].slice(0, 170)}`

const fail = (code, message, detailsCode, extra = {}) => new HttpsError(code, message, { code: detailsCode, ...extra })
const normEmail = (v) => String(v || '').trim().toLowerCase()
const pathsOf = (atts) => (Array.isArray(atts) ? atts : []).map((a) => a?.storagePath).filter((p) => typeof p === 'string')
// 編輯用：附件在這筆需求裡的 Storage 路徑。舊附件可能沒有 storagePath，就從下載網址解出；解不出來或不屬於這筆需求的視為「不可定址」，
// 編輯時不會被移除、也不列入並行比對(前端用同一套規則挑出 expected，見 src/utils/attachmentUrl.js resolveSafeAttachmentPath)。
function attPath(a, requestId) {
  let p = typeof a?.storagePath === 'string' ? a.storagePath : null
  if (p === null) {
    try { const m = new URL(String(a?.url)).pathname.match(/\/o\/([^/]+)$/); p = m ? decodeURIComponent(m[1]) : null } catch { p = null }
  }
  return p && isPathOfRequest(requestId, p) ? p : null
}
const editPathsOf = (atts, requestId) => (Array.isArray(atts) ? atts : []).map((a) => attPath(a, requestId)).filter(Boolean)
const sameSet = (a, b) => a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i])

function parseRequestId(data) {
  const requestId = String(data?.requestId || '').trim()
  if (!requestId || requestId.includes('/')) throw new HttpsError('invalid-argument', '缺少 requestId')
  return requestId
}

// 客戶端宣告的新附件：只收 name 與 storagePath(必須是客戶端上傳的位置)；大小、連結、版本一律由後端從 Storage 取得
export function parseDeclaredAttachments(requestId, raw, { allowEmpty = false } = {}) {
  if (!Array.isArray(raw) || (!allowEmpty && raw.length < 1)) throw fail('invalid-argument', '沒有要回填的附件', 'no-attachments')
  if (raw.length > MAX_ATTACHMENTS) throw fail('invalid-argument', `附件最多 ${MAX_ATTACHMENTS} 個`, 'too-many')
  const seen = new Set()
  return raw.map((a) => {
    const name = a?.name
    const storagePath = a?.storagePath
    if (typeof name !== 'string' || name.length < 1 || name.length > MAX_NAME_LENGTH) throw fail('invalid-argument', '附件名稱不正確', 'invalid-name')
    if (!isDraftPath(requestId, storagePath)) throw fail('invalid-argument', '附件路徑不屬於這筆需求', 'invalid-path', { path: String(storagePath) })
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

// ── Storage：確認客戶端上傳的物件，並複製成後端的複本 ───────────────────────────────
// 驗證客戶端上傳的物件。strict(新需求)：資料夾裡不能有沒列出的檔案。→ Map(path → { size, md5Hash, generation })
async function verifyDrafts(storage, requestId, declared, { strict }) {
  const declaredPaths = declared.map((d) => d.storagePath)
  const listed = await storage.list(attachmentFolder(requestId))
  const byPath = new Map(listed.map((o) => [o.path, o]))
  const missing = declaredPaths.filter((p) => !byPath.has(p))
  if (missing.length > 0) throw fail('failed-precondition', '有附件的檔案不在儲存空間裡', 'missing-object', { paths: missing })
  if (strict) {
    const extra = listed.map((o) => o.path).filter((p) => isDraftPath(requestId, p) && !declaredPaths.includes(p))
    if (extra.length > 0) throw fail('failed-precondition', '儲存空間裡有沒有列在附件清單的檔案', 'unlisted-objects', { paths: extra })
  }
  const badSize = declaredPaths.filter((p) => !(byPath.get(p).size > 0 && byPath.get(p).size <= MAX_FILE_BYTES))
  if (badSize.length > 0) throw fail('failed-precondition', '有附件的檔案大小不正確(空檔或超過 10MB)', 'invalid-object-size', { paths: badSize })
  return new Map(declaredPaths.map((p) => [p, byPath.get(p)]))
}

// 把驗證過的物件複製到「這次操作獨占」的複本路徑並確認複本與驗證時是同一份內容。
// created 記錄這次操作的每個複本 { path, generation, outcome }：複製「之前」先登記路徑(outcome: 'copying')，
// 複製有了結果才更新 outcome；generation 只能是「複製回應裡這次建立的版本」，絕不用事後 stat 查到的目前版本補填。
//   outcome：'created'(複製成功，generation 已記錄) | 'not-created'(複製被明確拒絕、確定沒建立：例如來源不存在 404)
//          | 'rejected'(目的路徑被別的物件佔住，412：路徑上的物件不是這次建立的) | 'unknown'(結果不明) | 'no-generation'(複製成功但回應沒有版本)
// → 要寫進 Firestore 的附件陣列
async function copyToFinal(storage, requestId, declared, verified, created, hooks, opId) {
  const out = []
  for (const [i, d] of declared.entries()) {
    const src = verified.get(d.storagePath)
    const dest = finalPathFor(requestId, opId, i, d.storagePath)
    const entry = { path: dest, generation: null, outcome: 'copying' }
    created.push(entry)
    let copied
    try {
      copied = await storage.copy(d.storagePath, dest, { sourceGeneration: src.generation })
    } catch (e) {
      entry.outcome = copyFailureOutcome(e)
      throw fail('failed-precondition', '複製附件時來源檔案已經消失或被更換，請重新上傳', 'object-changed', { path: d.storagePath, reason: String(e?.message || e) })
    }
    if (!copied?.generation) {
      entry.outcome = 'no-generation' // 複製可能成功了，但不知道建立的是哪個版本 → 之後只保留，不刪
      throw fail('failed-precondition', '複製附件後取不到複本的版本，請重新上傳', 'object-changed', { path: d.storagePath })
    }
    entry.generation = String(copied.generation)
    entry.outcome = 'created'
    // 下載憑證只在這裡設定一次，而且只設在這次操作獨占、還沒發布的複本上；發布之後沒有任何操作會再動它。
    const url = await storage.downloadUrl(dest)
    const pub = await storage.stat(dest)
    const urlToken = new URL(url).searchParams.get('token')
    if (!pub || pub.generation !== entry.generation || pub.md5Hash !== src.md5Hash || pub.size !== src.size || !urlToken || !pub.tokens.includes(urlToken)) {
      throw fail('failed-precondition', '附件複本的版本、內容或下載憑證與預期不一致，請重新上傳', 'object-changed', { path: d.storagePath })
    }
    out.push({ name: d.name, url, size: pub.size, storagePath: dest, sourcePath: d.storagePath, generation: entry.generation })
  }
  await hooks?.afterCopy?.()
  return out
}

// ── 失敗清理：只刪「確認由這次操作建立、沒被發布、而且記錄了確切 generation」的複本 ──────────────────────
// 刪除一律帶 generation 前置條件；沒有 generation 就不送刪除請求(不用 stat 查到的目前版本補、也不退回無條件刪除)。
const statusOf = (e) => Number(e?.code ?? e?.response?.status ?? e?.status)
const isPreconditionFailed = (e) => statusOf(e) === 412 || /\b412\b|precondition/i.test(String(e?.message || ''))
function copyFailureOutcome(e) {
  if (isPreconditionFailed(e)) return 'rejected'
  if (statusOf(e) === 404) return 'not-created'
  return 'unknown'
}
async function removeExact(storage, path, generation) {
  if (!generation) throw new Error('沒有記錄的 generation，拒絕刪除')
  await storage.remove(path, { ifGenerationMatch: String(generation) })
}

// 待清理記錄 { path, generation, retry, reason }：
//   retry 'auto'   = 確定是這次操作建立的複本(有 generation)，只是還沒能刪掉(提交結果待確認、讀不到文件、刪除暫時失敗)；之後成功的完成/編輯會用同一個 generation 再試
//   retry 'manual' = 不能自動處理，保留物件等人工確認(複製被拒/結果不明/沒有 generation、版本對不上)；自動清理絕不碰
const pendingEntry = (c, retry, reason) => ({ path: c.path, generation: c.generation ?? null, retry, reason })

// 失敗時處理「這次操作自己的複本」。複本路徑是這次操作獨占的(別的呼叫不可能發布同一個路徑)，所以：
//   - 文件(重新讀)已經引用它 → 這次其實發布成功了(例如寫入成功但回應遺失)，物件與 token 完全不動；
//   - 複製明確沒建立(not-created) → 沒有東西要清；
//   - 複製被拒/結果不明/沒有 generation → 物件不是(或不確定是)這次建立的，不刪、不 stat，記為 manual；
//   - 確認由這次建立(有 generation)：提交結果無法確認(ambiguous)或讀不到文件 → 保留，記為 auto；
//     確定沒提交成功 → 帶 generation 前置條件刪除；版本對不上(412) → 記為 manual；其他刪除失敗 → 記為 auto。
async function discardOwnCopies(firestoreDb, storage, requestId, created, { ambiguous = false, hooks } = {}) {
  if (created.length === 0) return
  const reqRef = firestoreDb.collection('requests').doc(requestId)
  const unsure = (c) => c.outcome === 'rejected' ? pendingEntry(c, 'manual', 'copy-rejected')
    : c.outcome === 'created' && c.generation ? null
    : c.outcome === 'no-generation' ? pendingEntry(c, 'manual', 'copy-generation-missing')
    : pendingEntry(c, 'manual', 'copy-outcome-unknown')
  let referenced
  try {
    const snap = hooks?.readForCleanup ? await hooks.readForCleanup() : await reqRef.get()
    referenced = snap.exists ? pathsOf(snap.data().attachments) : []
  } catch {
    const pending = []
    for (const c of created) { if (c.outcome !== 'not-created') pending.push(unsure(c) ?? pendingEntry(c, 'auto', 'document-unreadable')) }
    await recordPendingCopies(firestoreDb, requestId, pending)
    return
  }
  const pending = []
  for (const c of created) {
    if (referenced.includes(c.path) || c.outcome === 'not-created') continue
    const manual = unsure(c)
    if (manual) { pending.push(manual); continue }
    if (ambiguous) { pending.push(pendingEntry(c, 'auto', 'commit-unconfirmed')); continue }
    try {
      await removeExact(storage, c.path, c.generation)
    } catch (e) {
      pending.push(isPreconditionFailed(e) ? pendingEntry(c, 'manual', 'generation-mismatch') : pendingEntry(c, 'auto', 'delete-failed'))
    }
  }
  await recordPendingCopies(firestoreDb, requestId, pending)
}

// 把待清理記錄合併進文件(交易：以路徑為鍵，manual 不會被降級成 auto)
async function recordPendingCopies(firestoreDb, requestId, entries) {
  if (entries.length === 0) return
  const reqRef = firestoreDb.collection('requests').doc(requestId)
  try {
    await firestoreDb.runTransaction(async (tx) => {
      const snap = await tx.get(reqRef)
      if (!snap.exists) return
      const byPath = new Map((Array.isArray(snap.data().pendingFinalCleanup) ? snap.data().pendingFinalCleanup : []).filter((e) => e && typeof e.path === 'string').map((e) => [e.path, e]))
      for (const e of entries) { if (byPath.get(e.path)?.retry !== 'manual') byPath.set(e.path, e) }
      tx.update(reqRef, { pendingFinalCleanup: [...byPath.values()] })
    })
  } catch { /* 文件不存在或寫不進去：頂多留下沒人引用的複本，cleanupOnDelete 與取消會清資料夾 */ }
}

// 處理 pendingFinalCleanup(成功的完成/編輯之後盡力而為)：
//   - 文件已經引用的 → 只移除記錄，物件與 token 不動；
//   - retry 'auto'(有 generation) → 帶 generation 前置條件再刪一次；成功或物件已不在就移除記錄；
//     版本對不上(412) → 改記為 manual(不會再試)；其他錯誤 → 留著，下次再試；
//   - retry 'manual'、沒有 generation、舊格式的記錄 → 原樣保留，絕不自動刪除(要人工確認路徑上的物件之後處理)。
async function sweepPendingCopies(firestoreDb, storage, requestId) {
  try {
    const reqRef = firestoreDb.collection('requests').doc(requestId)
    const snap = await reqRef.get()
    if (!snap.exists) return
    const list = snap.data().pendingFinalCleanup
    if (!Array.isArray(list) || list.length === 0) return
    const referenced = pathsOf(snap.data().attachments)
    // 待人工確認的附件(通不過嚴格驗證)牽涉到的候選路徑：auto 重試也不能刪(同一保護)，記錄原樣保留
    const protectedPaths = new Set((Array.isArray(snap.data().attachments) ? snap.data().attachments : []).filter((a) => !resolveAttachmentPath(a, requestId)).flatMap(candidatePathsOf))
    const drop = new Set()
    const replace = new Map()
    for (const e of list) {
      if (e && protectedPaths.has(e.path)) continue
      if (!e || !isFinalPath(requestId, e.path) || referenced.includes(e.path)) { if (e) drop.add(e.path); continue }
      if (e.retry !== 'auto' || !e.generation) continue
      if (protectedPaths.has(e.path)) continue
      try {
        await removeExact(storage, e.path, e.generation)
        drop.add(e.path)
      } catch (err) {
        if (isPreconditionFailed(err)) replace.set(e.path, { ...e, retry: 'manual', reason: 'generation-mismatch' })
      }
    }
    if (drop.size === 0 && replace.size === 0) return
    await firestoreDb.runTransaction(async (tx) => {
      const cur = await tx.get(reqRef)
      if (!cur.exists) return
      const now = Array.isArray(cur.data().pendingFinalCleanup) ? cur.data().pendingFinalCleanup : []
      const next = now.filter((e) => !(e && drop.has(e.path))).map((e) => (e && replace.get(e.path)) || e)
      tx.update(reqRef, { pendingFinalCleanup: next.length > 0 ? next : FieldValue.delete() })
    })
  } catch { /* 盡力而為 */ }
}

// ── 完成回填 ────────────────────────────────────────────────────────────────
// 依目前的需求資料判斷能不能完成。→ 'ok'(可以完成) | 'already'(之前已經用同一份附件完成過，重試安全)；其他情況丟錯。
function judgeCompletion(cur, callerEmail, declaredPaths) {
  if (!cur) throw new HttpsError('not-found', '找不到這筆需求')
  if (normEmail(cur.submittedBy) !== callerEmail) throw new HttpsError('permission-denied', '只有提交人可以完成自己需求的附件')
  if (cur.status !== 'pending') throw fail('failed-precondition', '這筆需求已經不是待審核狀態', 'not-pending')
  const state = attachmentLockState(cur)
  if (state === 'settled') {
    if (cur.attachmentsCompletedAt && sameSet(sourcesOf(cur.attachments), declaredPaths)) return 'already'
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
// 發布的附件記錄了它的來源路徑(客戶端上傳的位置)：同一次提交的辨識依據(複本路徑每次操作都不同，不能用來比對)
const sourcesOf = (atts) => (Array.isArray(atts) ? atts : []).map((a) => a?.sourcePath).filter((p) => typeof p === 'string')

// hooks(測試用，明確控制事件順序)：afterVerify 在驗證完客戶端物件、複製之前；afterCopy 在複製完、寫入交易之前；
// inTx 在交易裡讀完、寫入之前(丟錯 = 交易失敗，結果視為無法確認)；afterCommit 在交易成功之後(丟錯 = 寫入成功但回應遺失)；
// readForCleanup 取代清理時讀文件的動作(丟錯 = 讀不到文件)
export async function completeRequestAttachmentsCore(firestoreDb, storage, callerEmail, data, { hooks } = {}) {
  if (!callerEmail) throw new HttpsError('unauthenticated', '請先登入')
  const requestId = parseRequestId(data)
  const declared = parseDeclaredAttachments(requestId, data?.attachments)
  const declaredPaths = declared.map((d) => d.storagePath)
  const reqRef = firestoreDb.collection('requests').doc(requestId)

  // 1) 交易外先判斷一次(早點給出明確的錯誤，也避免為了一定會失敗的請求去讀 Storage)
  const pre = await reqRef.get()
  if (judgeCompletion(pre.exists ? pre.data() : null, callerEmail, declaredPaths) === 'already') return { ok: true, alreadyCompleted: true }

  // 2) 驗證客戶端上傳的物件 → 複製成這次操作獨占的複本，並確認複本與驗證時同一份內容
  const verified = await verifyDrafts(storage, requestId, declared, { strict: true })
  await hooks?.afterVerify?.()
  const opId = newOpId()
  const created = []
  let phase = 'copy' // copy → tx → committed
  try {
    const attachments = await copyToFinal(storage, requestId, declared, verified, created, hooks, opId)
    // 3) 交易裡重新讀、重新判斷(這段時間取消可能已經取得取消權)，才寫入複本的引用並解除審核鎖
    phase = 'tx'
    const result = await firestoreDb.runTransaction(async (tx) => {
      await readActiveUser(tx, firestoreDb, callerEmail)
      const snap = await tx.get(reqRef)
      if (judgeCompletion(snap.exists ? snap.data() : null, callerEmail, declaredPaths) === 'already') return { ok: true, alreadyCompleted: true }
      await hooks?.inTx?.()
      tx.update(reqRef, { attachments, pendingAttachments: 0, attachmentsCompletedAt: FieldValue.serverTimestamp() })
      return { ok: true, count: attachments.length, committed: true }
    })
    if (!result.committed) {
      // 另一個呼叫先用同一份附件完成了：它發布的是它自己獨占的複本；這次的複本沒有被發布，也只有這次知道路徑，可以安全清掉
      await discardOwnCopies(firestoreDb, storage, requestId, created, { hooks })
      return result
    }
    phase = 'committed'
    await hooks?.afterCommit?.()
    // 4) 寫入成功之後才刪客戶端上傳的原檔(盡力而為，刪不掉只會留下沒人引用的孤兒檔)，並順手清掉之前失敗留下的待清理複本
    for (const p of declaredPaths) { try { await storage.remove(p) } catch { /* ignore */ } }
    await sweepPendingCopies(firestoreDb, storage, requestId)
    return { ok: true, count: attachments.length }
  } catch (e) {
    if (phase === 'committed') throw e // 寫入已經成功(回應遺失)：複本已被引用，絕不清理；重試會回報已完成
    // 交易階段丟出的「不是我們自己判斷的拒絕」(網路、內部錯誤…)無法確認有沒有寫入 → 保留複本、記錄待清理
    await discardOwnCopies(firestoreDb, storage, requestId, created, { ambiguous: phase === 'tx' && !(e instanceof HttpsError), hooks })
    // 重複的呼叫：另一個呼叫已經用同一份附件完成(例如它刪掉了來源，這邊複製失敗)，回報已完成而不是錯誤
    try {
      const snap = await reqRef.get()
      if (judgeCompletion(snap.exists ? snap.data() : null, callerEmail, declaredPaths) === 'already') return { ok: true, alreadyCompleted: true }
    } catch { /* 不是已完成，丟原本的錯誤 */ }
    throw e
  }
}

// ── 編輯附件(新增、移除、替換)與欄位 ───────────────────────────────────────────
const EDIT_FIELDS = ['urgent', 'region', 'projectName', 'docTypes', 'dueDate', 'description']
function parseEditFields(raw) {
  if (raw === undefined) return null
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpsError('invalid-argument', 'fields 格式不正確')
  const unknown = Object.keys(raw).filter((k) => !EDIT_FIELDS.includes(k))
  if (unknown.length > 0) throw new HttpsError('invalid-argument', `不允許的欄位：${unknown.join('、')}`)
  const out = {}
  if ('urgent' in raw) { if (typeof raw.urgent !== 'boolean') throw new HttpsError('invalid-argument', 'urgent 格式不正確'); out.urgent = raw.urgent }
  if ('region' in raw) { if (typeof raw.region !== 'string' || !raw.region.trim()) throw new HttpsError('invalid-argument', '請選擇地區'); out.region = raw.region }
  if ('projectName' in raw) {
    if (typeof raw.projectName !== 'string' || !raw.projectName.trim() || raw.projectName.length > 200) throw new HttpsError('invalid-argument', '專案名稱不正確(1~200 字)')
    out.projectName = raw.projectName
  }
  if ('docTypes' in raw) {
    if (!Array.isArray(raw.docTypes) || raw.docTypes.length < 1 || raw.docTypes.length > 30 || raw.docTypes.some((t) => typeof t !== 'string' || !t || t.length > 100)) throw new HttpsError('invalid-argument', '稿件類型不正確')
    out.docTypes = raw.docTypes
  }
  if ('dueDate' in raw) { if (!isValidDateString(raw.dueDate)) throw new HttpsError('invalid-argument', '交期必須是有效的日期(YYYY-MM-DD)'); out.dueDate = raw.dueDate }
  if ('description' in raw) { if (typeof raw.description !== 'string' || raw.description.length > 10000) throw new HttpsError('invalid-argument', '說明太長'); out.description = raw.description }
  return out
}

// 編輯移除的 final/ 附件：路徑與可信 generation 取自「交易裡讀到的舊附件紀錄」(不採用客戶端傳入的版本，也不查目前版本)，
// 和附件清單的變更在同一個交易裡寫進 pendingFinalCleanup(所以回應遺失、重試都不會遺漏)：
//   有可信 generation → retry:'auto'(交易成功後帶 generation 刪除；暫時性失敗由之後成功的完成/編輯重試；412 改記為 manual)
//   沒有可信 generation → retry:'manual'(removed-no-generation)，保留物件等人工確認，絕不無條件刪除
// 同一路徑已有 manual(或舊格式)記錄時保留原記錄，不降級成 auto。→ 新的 pendingFinalCleanup 陣列，沒有要記的回傳 null
function removalPending(requestId, cur, remove) {
  const entries = []
  for (const a of Array.isArray(cur.attachments) ? cur.attachments : []) {
    const p = attPath(a, requestId)
    if (!p || !remove.includes(p) || !isFinalPath(requestId, p)) continue
    entries.push(isTrustedGeneration(a.generation)
      ? { path: p, generation: a.generation, retry: 'auto', reason: 'removed-by-edit' }
      : { path: p, generation: null, retry: 'manual', reason: 'removed-no-generation' })
  }
  if (entries.length === 0) return null
  const byPath = new Map((Array.isArray(cur.pendingFinalCleanup) ? cur.pendingFinalCleanup : []).filter((e) => e && typeof e.path === 'string').map((e) => [e.path, e]))
  for (const e of entries) { const old = byPath.get(e.path); if (!old || old.retry === 'auto') byPath.set(e.path, e) }
  return [...byPath.values()]
}

// 編輯待審核需求。fields：要改的欄位(選填)；attachments：{ expected, remove, add }(選填)——
//   expected = 使用者載入時看到的附件路徑(並行編輯時比對，不一致就整個放棄，不覆蓋別人已完成的變更)
//   remove   = 要移除的既有附件路徑(必須是目前文件引用的)
//   add      = 客戶端新上傳的檔案 [{ name, storagePath }]，後端驗證並複製成複本之後才引用
// 欄位與附件在同一個交易裡寫入：失敗時兩者都不變，原附件完整保留。
export async function editRequestCore(firestoreDb, storage, callerEmail, data, { hooks } = {}) {
  if (!callerEmail) throw new HttpsError('unauthenticated', '請先登入')
  const requestId = parseRequestId(data)
  const fields = parseEditFields(data?.fields)
  const att = data?.attachments
  let expected = null
  let remove = []
  let declared = []
  if (att !== undefined) {
    if (!att || typeof att !== 'object' || Array.isArray(att)) throw new HttpsError('invalid-argument', 'attachments 格式不正確')
    if (!Array.isArray(att.expected) || att.expected.some((p) => typeof p !== 'string')) throw fail('invalid-argument', '缺少載入時的附件清單，無法比對並行修改', 'missing-expected')
    expected = att.expected
    remove = att.remove === undefined ? [] : att.remove
    if (!Array.isArray(remove) || remove.some((p) => typeof p !== 'string') || new Set(remove).size !== remove.length) throw fail('invalid-argument', '要移除的附件清單不正確', 'invalid-remove')
    declared = parseDeclaredAttachments(requestId, att.add === undefined ? [] : att.add, { allowEmpty: true })
  }
  const attachmentsOp = expected !== null && (remove.length > 0 || declared.length > 0)
  if (!fields && !attachmentsOp) throw new HttpsError('invalid-argument', '沒有任何變更')
  const reqRef = firestoreDb.collection('requests').doc(requestId)

  // 依文件目前的內容判斷。→ 新的附件陣列(只有 attachmentsOp 時有意義：保留的 + 待加入的複本由呼叫端補)
  const judge = (cur) => {
    if (!cur) throw new HttpsError('not-found', '找不到這筆需求')
    if (normEmail(cur.submittedBy) !== callerEmail) throw new HttpsError('permission-denied', '只有提交人可以編輯自己的需求')
    if (cur.status !== 'pending') throw fail('failed-precondition', '這筆需求已經審核，不能再編輯', 'not-pending')
    if (attachmentLockState(cur) !== 'settled') throw fail('failed-precondition', '這筆需求的附件還沒處理完成，暫時不能編輯', 'attachments-pending')
    if (!attachmentsOp) return []
    const curPaths = editPathsOf(cur.attachments, requestId)
    if (!sameSet(curPaths, expected)) {
      throw new HttpsError('aborted', '這筆需求的附件在你編輯期間被另一個視窗改過了，請重新整理頁面後再編輯', { code: 'attachments-changed', current: curPaths })
    }
    const notCurrent = remove.filter((p) => !curPaths.includes(p))
    if (notCurrent.length > 0) throw fail('invalid-argument', '要移除的附件不在這筆需求裡', 'invalid-remove', { paths: notCurrent })
    const inUse = declared.map((d) => d.storagePath).filter((p) => curPaths.includes(p))
    if (inUse.length > 0) throw fail('invalid-argument', '新附件的路徑與現有附件相同', 'path-in-use', { paths: inUse })
    const kept = (cur.attachments || []).filter((a) => !remove.includes(attPath(a, requestId)))
    if (kept.length + declared.length > MAX_ATTACHMENTS) throw fail('failed-precondition', `附件最多 ${MAX_ATTACHMENTS} 個`, 'too-many')
    return kept
  }

  // 1) 交易外先判斷一次，再驗證並複製新附件(複製成這次操作獨占的路徑)
  const pre = await reqRef.get()
  judge(pre.exists ? pre.data() : null)
  const opId = newOpId()
  const created = []
  let phase = 'copy' // copy → tx → committed
  try {
    let added = []
    if (declared.length > 0) {
      const verified = await verifyDrafts(storage, requestId, declared, { strict: false })
      await hooks?.afterVerify?.()
      added = await copyToFinal(storage, requestId, declared, verified, created, hooks, opId)
    }
    // 2) 同一個交易裡：重新讀、重新判斷(並行編輯在這裡偵測)，寫入欄位與新的附件清單
    phase = 'tx'
    const finalList = await firestoreDb.runTransaction(async (tx) => {
      await readActiveUser(tx, firestoreDb, callerEmail)
      const snap = await tx.get(reqRef)
      const cur = snap.exists ? snap.data() : null
      const kept = judge(cur)
      const patch = { ...(fields || {}) }
      let list = null
      if (attachmentsOp) {
        list = [...kept, ...added]
        patch.attachments = list
        const pend = removalPending(requestId, cur, remove)
        if (pend) patch.pendingFinalCleanup = pend
      }
      await hooks?.inTx?.()
      tx.update(reqRef, patch)
      return list
    })
    phase = 'committed'
    await hooks?.afterCommit?.()
    // 3) 寫入成功之後才刪：第一層的舊附件(舊格式，維持既有行為)與客戶端上傳的原檔照路徑刪(盡力而為：刪不掉只留下沒人引用的檔案)；
    //    被移除的 final/ 附件已在交易裡記成待清理，由 sweep 帶記錄的 generation 刪(版本不符/沒有可信版本時保留，不無條件刪除)
    const leftover = []
    for (const p of [...remove.filter((p) => !isFinalPath(requestId, p)), ...declared.map((d) => d.storagePath)]) {
      try { await storage.remove(p) } catch { leftover.push(p) }
    }
    await sweepPendingCopies(firestoreDb, storage, requestId)
    return { ok: true, attachments: finalList, leftover }
  } catch (e) {
    if (phase === 'committed') throw e // 寫入已經成功(回應遺失)：新的複本已被引用，絕不清理
    await discardOwnCopies(firestoreDb, storage, requestId, created, { ambiguous: phase === 'tx' && !(e instanceof HttpsError), hooks })
    throw e
  }
}

// ── 確認「這次提交」是否已經完成(完成的回應遺失後的安全重試) ────────────────────────────
// 提交人在 callable 完成的回應遺失後，不知道到底成功了沒；主管可能已經核准，這時取消會回 not-pending。
// 這支只在「同一次提交」且「附件確實由後端完成」時才回報完成，其他情況一律拒絕，不能把 not-pending / not-found / 逾時當成功：
//   - 必須是提交人本人(別的帳號一律 permission-denied)
//   - 需求必須存在，而且附件鎖已解除(有 attachmentsCompletedAt，代表是後端驗證完成的，不是舊資料或別的流程)
//   - 文件引用的附件，它們的來源路徑(sourcePath = 客戶端這次上傳的位置)必須剛好等於這次提交上傳的那一組(路徑含 requestId 與隨機檔名，別筆需求或別次提交對不上)
// 回報的狀態可以是任何審核狀態(已核准、已駁回都代表這次提交確實完成了)。
export async function confirmRequestSubmissionCore(firestoreDb, callerEmail, data) {
  if (!callerEmail) throw new HttpsError('unauthenticated', '請先登入')
  const requestId = parseRequestId(data)
  const claimed = data?.storagePaths
  if (!Array.isArray(claimed) || claimed.length < 1 || claimed.length > MAX_ATTACHMENTS || claimed.some((p) => !isDraftPath(requestId, p))) {
    throw fail('invalid-argument', '缺少這次提交上傳的檔案路徑', 'invalid-paths')
  }
  return firestoreDb.runTransaction(async (tx) => {
    await readActiveUser(tx, firestoreDb, callerEmail)
    const snap = await tx.get(firestoreDb.collection('requests').doc(requestId))
    if (!snap.exists) throw new HttpsError('not-found', '找不到這筆需求')
    const cur = snap.data()
    if (normEmail(cur.submittedBy) !== callerEmail) throw new HttpsError('permission-denied', '只有提交人可以確認自己的提交')
    const state = attachmentLockState(cur)
    if (state !== 'settled') throw fail('failed-precondition', '這次提交還沒有完成', 'not-completed', { state })
    if (!cur.attachmentsCompletedAt) throw fail('failed-precondition', '這筆需求的附件不是由這次提交完成的', 'not-verified')
    if (!sameSet(sourcesOf(cur.attachments), claimed)) throw fail('failed-precondition', '這筆需求的附件與這次提交上傳的不一致', 'mismatch')
    return { ok: true, state: 'completed', status: cur.status }
  })
}

// ── 整個資料夾的清理(取消、需求刪除、結案後清理共用)：絕不用前綴刪除 ────────────────────────────
// attachments/{id}/ 底下有兩種東西，處理方式完全不同：
//   - 第一層(attachments/{id}/{檔名})：客戶端上傳的暫存原檔、舊需求的附件。客戶端本來就能寫、能刪，沒有「歸屬」可言，照路徑刪除。
//   - final/ 底下的複本：只有後端寫得進去。**只有能證明是本次流程建立的、有可信 generation 的複本才刪，而且一律帶 generation 前置條件**：
//       可信的 generation = 後端在複製回應裡取得、記在 Firestore 的版本(attachments[].generation，或 pendingFinalCleanup 的 auto 記錄)；
//       list 或 stat 查到的「目前版本」不能當歸屬證明(它可能是別人換上去的，也可能是 412 時佔住路徑的別人的物件)。
//     沒有可信 generation、記錄是 manual、版本對不上、路徑不認得 → 一律保留，不管有沒有清理記錄。沒有記錄不代表可以刪。
const isTopLevelObject = (requestId, path) => { const p = String(path).split('/'); return p.length === 3 && p[0] === 'attachments' && p[1] === requestId && p[2] !== '' }
const isTrustedGeneration = (g) => typeof g === 'string' && /^[0-9]+$/.test(g)

// 可信的 final/ 版本：路徑 → { generation, source }。includeReferenced：已發布的附件(attachments[])也算(需求被刪除、結案後清理才用；取消時附件一定是空的)。
function trustedFinals(requestId, data, { includeReferenced, resolve }) {
  const m = new Map()
  if (includeReferenced) {
    for (const a of Array.isArray(data?.attachments) ? data.attachments : []) {
      // 有注入 resolve(結案清理)時，只有通過嚴格驗證的附件紀錄才算數；未驗證的 final/ 紀錄與它的 generation 不能當刪除依據
      const p = resolve ? resolve(a) : a?.storagePath
      if (a && isFinalPath(requestId, p) && isTrustedGeneration(a.generation)) m.set(p, { generation: a.generation, source: 'attachment' })
    }
  }
  for (const e of Array.isArray(data?.pendingFinalCleanup) ? data.pendingFinalCleanup : []) {
    if (e && e.retry === 'auto' && isFinalPath(requestId, e.path) && isTrustedGeneration(e.generation) && !m.has(e.path)) m.set(e.path, { generation: e.generation, source: 'pending' })
  }
  return m
}

// 從「無法通過嚴格驗證(待人工確認)」的附件紀錄辨認出的候選路徑：紀錄上的 storagePath，以及網址 /o/ 後面的路徑(不限 bucket、不驗證)。
// **只能用來保護**(這些路徑上的物件不送刪除請求)，絕不能變成刪除依據。
export function candidatePathsOf(attachment) {
  const out = []
  if (typeof attachment?.storagePath === 'string' && attachment.storagePath) out.push(attachment.storagePath)
  try {
    const m = new URL(String(attachment?.url)).pathname.match(/\/o\/([^/]+)$/)
    if (m) out.push(decodeURIComponent(m[1]))
  } catch { /* 網址解不開：沒有候選路徑，不猜 */ }
  return out
}

// 清理這筆需求資料夾裡「有明確依據」的物件。data = 需求文件(或刪除前的快照)。
// → { listed, deleted, failed(暫時性失敗，可重試), kept[{ path, reason, source? }] }(kept = 保留，需人工確認)
//   kept[].referenced：這個物件是否仍被 data.attachments[] 引用(和「有沒有可信 generation」是兩件事：被引用但沒有可信版本、版本不符、manual 保護、暫時性失敗，都是「仍被引用而保留」)
//   記錄是 manual(或舊格式)的路徑一律受保護：就算附件紀錄上有 generation 也不刪。
//   firstLevel：'all'(預設，既有行為：資料夾第一層的物件全部照路徑刪)；'referenced-only'(結案清理遇到無法解析路徑的附件時用)：
//   第一層物件只有「被路徑可安全解析的附件紀錄對應到」的才刪，其餘一律不送刪除(kept，reason: unconfirmed-ownership)——
//   無法解析的附件紀錄可能就對應其中某個物件，歸屬無法確認，不能視為可刪。
//   resolve：(附件紀錄) → 路徑 | null。結案清理傳入 resolveAttachmentPath(跟 previewFile 同一套嚴格驗證)，分類、刪除授權、被引用判斷都用它；
//   沒傳(取消、需求刪除觸發器)維持既有行為。
//   protectedPaths：Set，待人工確認的附件紀錄牽涉到的候選路徑；**優先於任何 evidence(包含同一路徑的 auto 待清理記錄與帶正確 generation 的附件紀錄)**：
//   這些路徑上的物件一律不送刪除請求(kept，reason: attachment-conflict)。
export async function clearRequestObjects(storage, requestId, data, { includeReferenced = false, firstLevel = 'all', resolve = null, protectedPaths = new Set() } = {}) {
  const listed = (await storage.list(attachmentFolder(requestId))).map((o) => o.path)
  const evidence = trustedFinals(requestId, data, { includeReferenced, resolve })
  const referenced = new Set((Array.isArray(data?.attachments) ? data.attachments : []).map((a) => (resolve ? resolve(a) : attPath(a, requestId))).filter(Boolean))
  const manual = new Set((Array.isArray(data?.pendingFinalCleanup) ? data.pendingFinalCleanup : []).filter((e) => e && e.retry !== 'auto').map((e) => e.path))
  const res = { listed, deleted: [], failed: [], kept: [] }
  for (const path of listed) {
    if (protectedPaths.has(path)) { res.kept.push({ path, reason: 'attachment-conflict', referenced: false }); continue }
    if (isTopLevelObject(requestId, path)) {
      if (firstLevel === 'referenced-only' && !referenced.has(path)) { res.kept.push({ path, reason: 'unconfirmed-ownership', referenced: false }); continue }
      try { await storage.remove(path); res.deleted.push(path) } catch { res.failed.push(path) }
    } else if (isFinalPath(requestId, path)) {
      const isRef = referenced.has(path)
      const ev = evidence.get(path)
      if (manual.has(path)) { res.kept.push({ path, reason: 'manual-protected', referenced: isRef }); continue }
      if (!ev) { res.kept.push({ path, reason: 'no-trusted-generation', referenced: isRef }); continue }
      try {
        await removeExact(storage, path, ev.generation)
        res.deleted.push(path)
      } catch (e) {
        if (isPreconditionFailed(e)) res.kept.push({ path, reason: 'generation-mismatch', source: ev.source, generation: ev.generation, referenced: isRef })
        else res.failed.push(path)
      }
    } else {
      res.kept.push({ path, reason: 'unrecognized-path', referenced: referenced.has(path) })
    }
  }
  return res
}

// 清理之後，把結果對回文件的 pendingFinalCleanup(交易，以文件現在的內容為準，不會蓋掉別的操作剛記下的紀錄)：
//   - 已刪掉的、或快照裡有記錄但物件已經不在的 → 移除記錄(沒有東西要保護了)
//   - 保留下來的 final/ 物件 → 一律記為 manual(沒有記錄的補一筆 unrecorded-final)，讓保護與待查原因不會消失
async function reconcilePending(firestoreDb, requestId, res, snapshotData) {
  const reqRef = firestoreDb.collection('requests').doc(requestId)
  const listed = new Set(res.listed)
  const deleted = new Set(res.deleted)
  // 只有「清理開始前就已經記在文件上」而物件又不在列表裡的，才確定是物件已經沒了；清理期間才新記的紀錄不能因為「不在我的列表」就被移除
  const stale = new Set((Array.isArray(snapshotData?.pendingFinalCleanup) ? snapshotData.pendingFinalCleanup : []).filter((e) => e && !listed.has(e.path)).map((e) => e.path))
  // 仍被附件清單引用的不記待清理：引用本身就是保護(附件清單不會被清空)；只有沒被引用的孤兒才補記 manual
  const keptFinals = new Map(res.kept.filter((k) => isFinalPath(requestId, k.path) && !k.referenced && k.reason !== 'attachment-conflict').map((k) => [k.path, k]))
  await firestoreDb.runTransaction(async (tx) => {
    const snap = await tx.get(reqRef)
    if (!snap.exists) return
    const cur = Array.isArray(snap.data().pendingFinalCleanup) ? snap.data().pendingFinalCleanup : []
    const next = []
    const seen = new Set()
    for (const e of cur) {
      if (!e || typeof e.path !== 'string') continue
      seen.add(e.path)
      if (deleted.has(e.path) || stale.has(e.path)) continue
      const k = keptFinals.get(e.path)
      next.push(k && e.retry !== 'manual' ? { ...e, retry: 'manual', reason: k.reason } : e)
    }
    for (const [path, k] of keptFinals) if (!seen.has(path)) next.push({ path, generation: k.generation ?? null, retry: 'manual', reason: k.reason === 'no-trusted-generation' ? 'unrecorded-final' : k.reason })
    tx.update(reqRef, { pendingFinalCleanup: next.length > 0 ? next : FieldValue.delete() })
  })
}

// 需求文件被刪除之後(cleanupOnDelete)：data = 刪除前的文件快照。只刪有明確依據的物件版本；文件已經不在，所以不寫任何記錄，
// 保留下來的由呼叫端寫 log(人工處理方式見 docs/request-flow-rollout.md)。可重跑：物件已不在視為完成，版本被換掉就保留。
// **先建立保護清單，再決定哪些物件可刪**(沿用結案排程與 sweep 的保護邏輯，用同一份嚴格驗證 resolveAttachmentPath)：
// 快照裡通不過驗證(待人工確認)的附件牽涉到的候選路徑(storagePath 與網址路徑)一律保護——即使同一路徑有 retry:'auto' 的待清理記錄、
// 或附件紀錄上有相符的 generation，首次、事件重送、重跑都不送刪除請求；候選路徑只用來阻止刪除，不能授權刪除。
// 有待確認附件時，第一層物件只刪「被可解析附件紀錄對應到」的。已刪除的需求文件不會被重建來存記錄，呼叫端用結構化日誌留下路徑與原因。
export async function purgeDeletedRequestFiles(storage, requestId, data) {
  const snapshot = data ?? {}
  const resolve = (a) => resolveAttachmentPath(a, requestId)
  const unresolved = (Array.isArray(snapshot.attachments) ? snapshot.attachments : []).filter((a) => !resolve(a))
  const protectedPaths = new Set(unresolved.flatMap(candidatePathsOf))
  const res = await clearRequestObjects(storage, requestId, snapshot, { includeReferenced: true, firstLevel: unresolved.length > 0 ? 'referenced-only' : 'all', resolve, protectedPaths })
  return { ...res, unresolvedAttachments: unresolved.length }
}

// 結案後的附件清理(cleanupOldAttachments)：同樣只刪有明確依據的物件版本，並**逐一**回報每個附件的處理結果。
// settled = 可以從 Firestore 移除紀錄的附件(快照裡的原紀錄)：路徑能安全解析，而且物件這次確認刪除了，或清理開始前就確認不存在
// (重跑時「檔案已刪、Firestore 還沒更新」就是這種)。刪除失敗、結果不明、版本不符(412)、manual 保護、沒有可信 generation 的一律不在 settled：原紀錄與連結保留。
// unresolved = 路徑無法安全解析的附件(attPath 回傳空值：例如舊檔名超過現行長度限制、網址解不出屬於這筆需求的路徑)。
//   **無法解析路徑不等於物件不存在**，所以不放進 settled：原紀錄與 URL 原封不動，整筆不會標記已清理，交給人工確認。
//   不猜測路徑或 generation，也不用不可信的 URL 組出刪除目標(第一層的物件仍照既有行為依「資料夾列表」的路徑清理，那不是從這筆紀錄推出來的)。
// 「是否仍被引用」與「有沒有可信 generation」分開判斷；沒被引用的孤兒 final/ 另外記為 manual，不影響附件紀錄。
// **先分類、再刪除**：在送出任何刪除請求之前，先把附件紀錄分成「路徑可安全解析」與「無法解析」。只要有無法解析的附件，
// 第一層物件只刪「被可解析的附件紀錄對應到」的；其餘第一層物件(包含無法確認歸屬的舊檔)**一律不送刪除請求**——首次、重跑、故障解除之後都一樣，
// 不靠猜測路徑、URL 或目前的 generation 決定可刪。(只影響結案清理；取消、編輯移除、需求刪除觸發器不變。)
export async function purgeCompletedRequestFiles(firestoreDb, storage, requestId, data) {
  // 分類、刪除授權、結果回寫**全部用同一份嚴格驗證結果**(resolveAttachmentPath，跟 previewFile 同一套)：
  // https + 受信任 Storage 主機 + 本專案 bucket + 路徑屬於這筆需求 + storagePath(若有)必須與網址解出的路徑完全一致。
  // 通不過的(包含網址與 storagePath 不一致、指向其他 bucket)一律是 unresolved，不任選其一來刪，也不把它的 final/ 紀錄與 generation 當刪除依據。
  const resolve = (a) => resolveAttachmentPath(a, requestId)
  const settled = []
  const unresolved = []
  const resolvable = []
  for (const a of Array.isArray(data?.attachments) ? data.attachments : []) {
    const p = resolve(a)
    if (!p) unresolved.push(a)
    else resolvable.push({ a, p })
  }
  // 先建立保護清單，再決定哪些物件可刪：待人工確認的附件牽涉到的候選路徑，即使 auto 待清理記錄有可信且相符的 generation 也不刪
  const protectedPaths = new Set(unresolved.flatMap(candidatePathsOf))
  const res = await clearRequestObjects(storage, requestId, data, { includeReferenced: true, firstLevel: unresolved.length > 0 ? 'referenced-only' : 'all', resolve, protectedPaths })
  await reconcilePending(firestoreDb, requestId, res, data)
  const listed = new Set(res.listed)
  const deleted = new Set(res.deleted)
  for (const { a, p } of resolvable) { if (deleted.has(p) || !listed.has(p)) settled.push(a) }
  return { ...res, settled, unresolved }
}

// 把清理結果合併回目前的附件清單(交易，不用舊快照整份覆蓋)：只移除「已處理」且「目前紀錄仍和清理用的快照一致」(路徑、generation、url、名稱)的項目，
// 清理期間並行新增或替換的附件、沒處理成功的附件、路徑無法解析的附件都原樣保留。清單因此清空才設定 attachmentsPurgedAt。
// 路徑無法解析的附件另外記在 attachmentPurgeReview(人工確認用，**不是**任何自動刪除的依據)：只複製紀錄上的原值，原因 unresolved-attachment-path；
// 以紀錄內容去重，重跑不會累積；紀錄對應的附件已不在清單裡(人工處理過)就自動移除。
// → { removed(移除幾筆紀錄), remaining(還剩幾筆), purged(是否清空並標記), unresolved(待人工確認幾筆) }
const attachmentKey = (a) => `${a?.storagePath ?? ''}|${a?.generation ?? ''}|${a?.url ?? ''}|${a?.name ?? ''}`
const reviewEntry = (a, detail) => ({
  reason: 'unresolved-attachment-path',
  detail,
  name: typeof a?.name === 'string' ? a.name : null,
  storagePath: typeof a?.storagePath === 'string' ? a.storagePath : null,
  generation: typeof a?.generation === 'string' ? a.generation : null,
  url: typeof a?.url === 'string' ? a.url : null,
})
const reviewKey = (e) => `${e?.storagePath ?? ''}|${e?.generation ?? ''}|${e?.url ?? ''}|${e?.name ?? ''}`
export async function settlePurgedAttachments(firestoreDb, requestId, settledAttachments, unresolvedAttachments = []) {
  const reqRef = firestoreDb.collection('requests').doc(requestId)
  const settledKeys = new Set((Array.isArray(settledAttachments) ? settledAttachments : []).map(attachmentKey))
  const unresolvedList = Array.isArray(unresolvedAttachments) ? unresolvedAttachments : []
  return firestoreDb.runTransaction(async (tx) => {
    const snap = await tx.get(reqRef)
    if (!snap.exists) return { removed: 0, remaining: 0, purged: false, unresolved: 0 }
    const cur = snap.data()
    const list = Array.isArray(cur.attachments) ? cur.attachments : []
    if (cur.status !== 'completed') return { removed: 0, remaining: list.length, purged: false, unresolved: 0 }
    const remaining = list.filter((a) => !settledKeys.has(attachmentKey(a)))
    const removed = list.length - remaining.length
    // 人工確認紀錄：目前清單裡仍存在、而且這次(或之前)確認路徑無法解析的附件
    const presentKeys = new Set(remaining.map(attachmentKey))
    const reviews = new Map((Array.isArray(cur.attachmentPurgeReview) ? cur.attachmentPurgeReview : []).filter((e) => e && presentKeys.has(reviewKey(e))).map((e) => [reviewKey(e), e]))
    for (const a of unresolvedList) { if (presentKeys.has(attachmentKey(a))) reviews.set(attachmentKey(a), reviewEntry(a, diagnoseAttachment(a, requestId))) }
    const nextReviews = [...reviews.values()]
    const patch = {}
    if (remaining.length === 0) {
      if (list.length > 0 || !cur.attachmentsPurgedAt) { patch.attachments = []; patch.attachmentsPurgedAt = FieldValue.serverTimestamp() }
    } else if (removed > 0) {
      patch.attachments = remaining
    }
    const hadReviews = Array.isArray(cur.attachmentPurgeReview) ? cur.attachmentPurgeReview : []
    if (JSON.stringify(hadReviews.map(reviewKey).sort()) !== JSON.stringify(nextReviews.map(reviewKey).sort())) {
      patch.attachmentPurgeReview = nextReviews.length > 0 ? nextReviews : FieldValue.delete()
    }
    if (Object.keys(patch).length > 0) tx.update(reqRef, patch)
    return { removed, remaining: remaining.length, purged: remaining.length === 0, unresolved: nextReviews.length }
  })
}

// ── 取消 ───────────────────────────────────────────────────────────────────
// 提交人或主管。第一階段(交易)：確認擁有者、狀態、附件鎖，取得取消權(只有 'uploading' 需要寫入；'cancelling' 是重試，直接往下)。
// 第二階段：清理這次上傳的物件，暫存原檔與 final/ 複本分開處理(見 clearRequestObjects)：原檔照路徑刪；final/ 只刪「有可信 generation 的 auto 待清理複本」
//   (帶 generation 前置條件)。取消權已經取得，之後的完成一定被拒，所以 auto 記錄的複本不可能再被發布；其餘 final/ 物件(manual、沒有記錄、版本對不上)一律保留。
// 第三階段(交易)：確認資料夾乾淨、文件上沒有任何待清理記錄、狀態仍是待審核且取消中，才刪除需求文件。
//   - 暫時性失敗 → cleanup-incomplete：需求保留為「取消中」，記錄失敗路徑與次數，再取消一次會從中斷處繼續；
//   - 有保留的 final/ 複本(需人工確認) → cleanup-manual：需求保留、記錄在 cleanupProtectedPaths 與 pendingFinalCleanup，不回報已取消，也不刪需求；
//     人工確認並處理之後，再取消一次即可(物件已經不在的待清理記錄會自動移除)。
export async function cancelRequestUploadCore(firestoreDb, storage, callerEmail, data, { hooks } = {}) {
  if (!callerEmail) throw new HttpsError('unauthenticated', '請先登入')
  const requestId = parseRequestId(data)
  const reqRef = firestoreDb.collection('requests').doc(requestId)

  // 第一階段：取得取消權
  await firestoreDb.runTransaction(async (tx) => {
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
  })
  await hooks?.afterLock?.()

  // 第二階段：取得取消權「之後」才讀文件(含待清理記錄)，只清有明確依據的物件
  const lockedSnap = await reqRef.get()
  const lockedData = lockedSnap.exists ? lockedSnap.data() : {}
  const res = await clearRequestObjects(storage, requestId, lockedData)
  await reconcilePending(firestoreDb, requestId, res, lockedData)
  await hooks?.afterClear?.()

  // 再列一次確認：第一層還有東西(例如舊分頁剛寫入的)或刪除暫時失敗 → 可重試；final/ 還有物件 → 受保護，需人工確認
  const relist = (await storage.list(attachmentFolder(requestId))).map((o) => o.path)
  const failedPaths = [...new Set([...res.failed, ...relist.filter((p) => isTopLevelObject(requestId, p))])]
  const protectedPaths = relist.filter((p) => !isTopLevelObject(requestId, p) && !res.failed.includes(p))
  if (failedPaths.length > 0 || protectedPaths.length > 0) {
    await firestoreDb.runTransaction(async (tx) => {
      const snap = await tx.get(reqRef)
      if (snap.exists) {
        tx.update(reqRef, {
          cleanupAttempts: FieldValue.increment(1), cleanupLastAttemptAt: FieldValue.serverTimestamp(),
          cleanupFailedPaths: failedPaths.length > 0 ? failedPaths : FieldValue.delete(),
          cleanupProtectedPaths: protectedPaths.length > 0 ? protectedPaths : FieldValue.delete(),
        })
      }
    })
    if (protectedPaths.length > 0) {
      throw fail('failed-precondition', '附件清理未完成：有檔案複本需要人工確認，需求先保留，沒有取消也沒有刪除任何複本', 'cleanup-manual', { paths: protectedPaths })
    }
    throw fail('internal', '附件檔案清理未完成，需求先保留，請稍後再按一次取消', 'cleanup-incomplete', { paths: failedPaths })
  }

  // 第三階段：刪除需求文件(狀態必須仍是待審核且取消中，而且文件上不能還有待清理記錄)
  await hooks?.beforeDelete?.()
  return firestoreDb.runTransaction(async (tx) => {
    const snap = await tx.get(reqRef)
    if (!snap.exists) return { ok: true, deleted: true }
    const cur = snap.data()
    // 不是的話(例如 Rules 被退回舊版期間，舊版畫面核准了這筆鎖住的需求)絕不刪除，保留文件讓人工處理
    if (cur.status !== 'pending' || attachmentLockState(cur) !== 'cancelling') throw fail('failed-precondition', '這筆需求的狀態在清理期間改變了，已停止', 'state-changed')
    // 清理期間別的操作(失敗中的完成/編輯)剛記下的待清理複本：文件一刪，記錄與保護都會消失，所以不能刪
    const pending = Array.isArray(cur.pendingFinalCleanup) ? cur.pendingFinalCleanup.filter((e) => e && typeof e.path === 'string') : []
    if (pending.length > 0) throw fail('failed-precondition', '文件上還有待人工確認的檔案複本，需求先保留', 'cleanup-manual', { paths: pending.map((e) => e.path) })
    tx.delete(reqRef)
    return { ok: true, deleted: true }
  })
}

// ── 正式環境的 Storage 轉接(測試可以換成假的，也可以對 Storage Emulator 用同一份) ─────────────────────
export function createStorageAdapter(getBucket) {
  // tokens：物件上目前有效的下載憑證(逗號分隔)。正式 GCS 設定自訂中繼資料是「取代」，只會剩我們設的那一個；
  // Storage Emulator 是「附加」(複製來的來源憑證還在)，所以驗證用「包含」而不是「剛好等於」，token 取最後一個(最近設定的)。
  const toMeta = (path, m) => {
    const tokens = String(m?.metadata?.firebaseStorageDownloadTokens || '').split(',').filter(Boolean)
    return { path, size: Number(m?.size), md5Hash: m?.md5Hash, generation: String(m?.generation ?? ''), tokens, token: tokens.at(-1) ?? null }
  }
  const adapter = {
    async list(prefix) {
      const [files] = await getBucket().getFiles({ prefix })
      return files.filter((f) => !f.name.endsWith('/')).map((f) => toMeta(f.name, f.metadata))
    },
    async stat(path) {
      try {
        const [m] = await getBucket().file(path).getMetadata()
        return toMeta(path, m)
      } catch (e) {
        if (e?.code === 404) return null
        throw e
      }
    },
    // 複製。sourceGeneration：指定要複製的來源版本(正式 GCS 會以這個版本為準，來源已被更換就失敗)；
    // 目的物件帶「必須不存在」的前置條件(ifGenerationMatch: 0)：複本路徑本來就是這次操作獨占的，這是第二道保險，撞到已存在的物件就失敗(412)，絕不覆蓋。
    // 回傳 { generation }：只取「複製回應」裡這次建立的版本(沒有就是 null)；不 stat 目的路徑——stat 查到的是「目前」的版本，不能當成這次建立的。
    async copy(src, dest, { sourceGeneration } = {}) {
      const bucket = getBucket()
      const source = sourceGeneration ? bucket.file(src, { generation: sourceGeneration }) : bucket.file(src)
      const [copied, resp] = await source.copy(bucket.file(dest), { preconditionOpts: { ifGenerationMatch: 0 } })
      const g = resp?.resource?.generation ?? copied?.metadata?.generation
      return { generation: g === undefined || g === null || g === '' ? null : String(g) }
    },
    // 與用戶端 getDownloadURL 同一種網址(attachmentUrl.js 的驗證格式)。只能用在「這次操作獨占、還沒發布」的複本：換成新的下載憑證並設定一次。
    async downloadUrl(path) {
      const bucket = getBucket()
      const token = randomUUID()
      await bucket.file(path).setMetadata({ metadata: { firebaseStorageDownloadTokens: token } })
      return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`
    },
    // ifGenerationMatch：只刪除記錄的那個版本，物件已被換成別的版本就失敗(不刪)
    async remove(path, opts = {}) {
      const { ifGenerationMatch } = opts
      // 明確要求帶版本卻沒有版本值：拒絕，絕不退回無條件刪除
      if ('ifGenerationMatch' in opts && !ifGenerationMatch) throw new Error('ifGenerationMatch 沒有值，拒絕無條件刪除')
      await getBucket().file(path).delete({ ignoreNotFound: true, ...(ifGenerationMatch ? { ifGenerationMatch } : {}) })
    },
  }
  return adapter
}
