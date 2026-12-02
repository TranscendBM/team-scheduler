import { randomUUID } from 'node:crypto'
import { onDocumentUpdated, onDocumentDeleted } from 'firebase-functions/v2/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { onRequest, onCall, HttpsError } from 'firebase-functions/v2/https'
import { defineSecret } from 'firebase-functions/params'
import * as logger from 'firebase-functions/logger'
import { initializeApp } from 'firebase-admin/app'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { createMailer } from './mailer.cjs'
import { completeRequestAttachmentsCore, cancelRequestUploadCore, editRequestCore, confirmRequestSubmissionCore, createStorageAdapter, purgeDeletedRequestFiles, purgeCompletedRequestFiles, settlePurgedAttachments } from './requestUploads.js'
import {
  isValidDateString, normalizeDesignerList, normalizeCcList, designerEligibility,
  attachmentsReady, isDelegatedAt, findConflicts, MAX_TEXT_LENGTH,
} from './requestReview.js'

const STORAGE_BUCKET = 'team-scheduler-dc7ce.firebasestorage.app'
initializeApp({ storageBucket: STORAGE_BUCKET })
const db = getFirestore()
const bucket = () => getStorage().bucket()

// 組出寄信用的 CC 名單：去重、拿掉空值、拿掉已經在收件人(to)裡的信箱(不必重複收兩次)。
// extraGroups 可以傳多組陣列(例如 [提交人], 主管清單, 主管另外勾選的 CC planner)，這裡統一攤平處理。
export function buildCcList(toEmails, ...extraGroups) {
  const merged = extraGroups.flat().filter(Boolean)
  return [...new Set(merged)].filter((e) => !toEmails.includes(e))
}

// 逸出 HTML 特殊字元(& < > " ')，所有插進郵件 HTML 的使用者資料都要先過這一層，避免任何欄位(專案名稱、備註、
// 檔名、地區…)被拿來注入標籤或跳脫既有屬性。順序很重要：一定要先跳脫 & ，否則後面產生的 &lt; 等實體會被重複跳脫成 &amp;lt;
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// 把純文字裡的網址轉成 <a> 連結，其餘文字照常 escapeHtml，兩者都逸出過才組成 HTML 字串。
// 只認 http(s):// 開頭 —— regex 本身就限定字首，不會被拿來塞 javascript:/data: 之類的 scheme。
const URL_RE = /(https?:\/\/[^\s<>"']+)/g
export function linkifyHtml(text) {
  return String(text ?? '')
    .split(URL_RE)
    .map((part, i) => {
      const safe = escapeHtml(part)
      return i % 2 === 1
        ? `<a href="${safe}" target="_blank" rel="noreferrer" style="font-family:${FONT};color:#2563eb;text-decoration:underline">${safe}</a>`
        : safe
    })
    .join('')
}

// 共用的附件網址解析/驗證 —— 只有「https、host 是 Firebase Storage、bucket 是本專案、
// 路徑在 attachments/ 底下」的網址才算合法，其餘一律當作無效(null)。
// 這樣可以擋掉 javascript:、data:、或指向別的 bucket/路徑的偽造網址。
// 回傳 { path, url } 或 null；path 是解碼過的 Storage 路徑，url 是正規化過的網址字串。
// 不對外 export，外面一律透過下面兩個小函式取用，永遠不會有人對 malformed URL 直接 .match(...)[1] 而炸掉。
function parseAttachmentUrl(rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl))
  } catch {
    return null
  }
  if (u.protocol !== 'https:') return null
  if (u.hostname !== 'firebasestorage.googleapis.com') return null
  const m = u.pathname.match(/^\/v0\/b\/([^/]+)\/o\/([^/]+)$/)
  if (!m) return null
  const [, bkt, encodedPath] = m
  if (bkt !== STORAGE_BUCKET) return null
  let path
  try { path = decodeURIComponent(encodedPath) } catch { return null }
  if (!path.startsWith('attachments/')) return null
  return { path, url: u.toString() }
}

// 郵件內容組 <a href> 用：合法就回傳正規化過的網址字串，不合法回傳 null(不產生連結)。
// 注意：這裡只驗證「網址本身合不合法」(https/host/bucket/attachments 前綴)，不驗證
// 這個附件是否屬於目前這封信要通知的 requestId —— 要連 requestId 一起驗證，
// 請用下面的 safeAttachmentUrlForRequest()。
export function safeAttachmentUrl(rawUrl) {
  const parsed = parseAttachmentUrl(rawUrl)
  return parsed ? parsed.url : null
}

// previewFile 用：合法就回傳解碼過的 Storage 路徑字串，不合法回傳 null
export function parseAttachmentStoragePath(rawUrl) {
  const parsed = parseAttachmentUrl(rawUrl)
  return parsed ? parsed.path : null
}

// 路徑是否精確符合「這個 request 的附件」該有的格式：attachments/{docId}/{安全檔名}。
// 刻意不用 startsWith('attachments/')：那樣會漏放「attachments/別的docId/檔名」這種指向別筆需求附件的路徑。
export function isAttachmentPathForRequest(path, docId) {
  if (!path || !docId) return false
  const parts = path.split('/')
  // attachments/{docId}/{檔名}(客戶端上傳、舊附件)或 attachments/{docId}/final/{檔名}(後端驗證後的複本，見 requestUploads.js)
  const nameOk = (n) => /^[A-Za-z0-9._-]{1,200}$/.test(n)
  if (parts.length === 4) return parts[0] === 'attachments' && parts[1] === docId && parts[2] === 'final' && nameOk(parts[3])
  return parts.length === 3 && parts[0] === 'attachments' && parts[1] === docId && nameOk(parts[2])
}

// previewFile 的核心授權判斷，抽成純函式方便測試：回傳這個附件實際可以讀的 Storage 路徑，
// 或 null(代表應該回 403、不得讀 bucket)。規則：
// 1) a.url 一定要先通過 parseAttachmentStoragePath 驗證(https/host/bucket/attachments 前綴)。
// 2) 如果 a.storagePath 存在，必須跟「從已驗證 URL 解出的路徑」完全相等 —— 不相等就是可疑
//    (合法 token 的 URL 搭配指向別的物件的 storagePath)，一律拒絕，不是「挑一個信任」。
// 3) 不管走哪條路徑，最終路徑都必須精確符合 attachments/{docId}/{檔名}，其中 docId 是「這次要讀的 request」，
//    擋掉 storagePath 或 url 指向別筆需求附件的情況。
export function resolveAttachmentPath(attachment, docId) {
  const urlPath = parseAttachmentStoragePath(attachment?.url)
  if (!urlPath) return null
  if (attachment.storagePath !== undefined && attachment.storagePath !== urlPath) return null
  const path = attachment.storagePath !== undefined ? attachment.storagePath : urlPath
  if (!isAttachmentPathForRequest(path, docId)) return null
  return path
}

// 通知信附件連結用：跟 previewFile 用同一套 resolveAttachmentPath 驗證(https/host/bucket/
// attachments 前綴、storagePath 若存在必須跟 url 解出的路徑完全一致、路徑精確符合
// attachments/{requestId}/{檔名))，只是這裡回傳的是正規化過的網址字串(給 <a href> 用)，
// 不是 Storage 路徑。刻意不直接呼叫 safeAttachmentUrl(a.url) —— 那個只驗證網址本身合不合法，
// 不驗證是否屬於「這封信要通知的 requestId」，會讓使用者把別筆需求的附件網址塞進這筆需求的
// attachments 欄位(或單純沿用到別筆需求)時，也產生看起來合法的連結。
export function safeAttachmentUrlForRequest(attachment, requestId) {
  const path = resolveAttachmentPath(attachment, requestId)
  return path ? safeAttachmentUrl(attachment?.url) : null
}

// previewFile 的 proxy 路徑帶的是「完整 download token 的前 12 碼」(見 src/components/Attachments.jsx
// 的 token.slice(0, 12))，不是完整 token —— 完整 token 不會出現在網址上，是要讓 Office 線上檢視器
// 抓資料時網址短一點。這裡的驗證必須是「完整 token 的前 12 碼」精確相等，不能用 startsWith：
// startsWith 允許呼叫端只送 1 個字元，只要那 1 個字元剛好對就會通過(公開 endpoint，攻擊者可以逐字元窮舉)。
const PREVIEW_TOKEN_LENGTH = 12
const PREVIEW_TOKEN_RE = new RegExp(`^[\\w-]{${PREVIEW_TOKEN_LENGTH}}$`)

// 用 URL/URLSearchParams 安全解析 Firebase Storage 下載網址裡的 token query 參數，
// 不對原始字串直接 regex 取值 —— URL 不合法或沒有 token 參數都回傳 null，不會噴錯。
export function extractDownloadToken(rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl))
  } catch {
    return null
  }
  return u.searchParams.get('token')
}

// previewFile 路徑裡帶的 proxy token(providedPrefix)是否確實是 fullToken 的前 12 碼。
// providedPrefix 本身也必須「剛好」是 12 個合法字元 —— 短於或長於 12 碼一律拒絕，
// 不接受任何長度的 prefix 比對，避免猜 1 個字元就矇過去。
export function isValidPreviewToken(fullToken, providedPrefix) {
  if (typeof fullToken !== 'string' || typeof providedPrefix !== 'string') return false
  if (!PREVIEW_TOKEN_RE.test(providedPrefix)) return false
  if (fullToken.length < PREVIEW_TOKEN_LENGTH) return false
  return fullToken.slice(0, PREVIEW_TOKEN_LENGTH) === providedPrefix
}

// 依登入 email 查該使用者的公司通知信箱；沒設定就退回原本的登入 email
async function resolveNotifyEmail(loginEmail) {
  if (!loginEmail) return ''
  try {
    const snap = await db.collection('users').doc(loginEmail.toLowerCase()).get()
    const notify = snap.exists ? (snap.data().notifyEmail || '').trim() : ''
    return notify || loginEmail
  } catch (e) {
    logger.warn('查通知信箱失敗，退回登入 email', { loginEmail, e: e.message })
    return loginEmail
  }
}

// ccPlanners 的專用安全解析：只有「存在、role === 'planner'、active !== false」的帳號才會真的被拿去寄信。
// 跟 resolveNotifyEmail 不同 —— resolveNotifyEmail 是給「已知一定合法」的對象(指派的設計師、提交人)用，
// 查不到才退回原始登入 email 當降級容錯；ccPlanners 的來源是 Firestore Rules 只驗證過「型別是字串、
// 上限 10 筆」的使用者輸入(見 firestore.rules isValidCcPlanners 的說明)，不能比照辦理退回原始字串 ——
// 那樣任何能核准/編輯需求的人，都能把任意外部 email 塞進 ccPlanners，讓需求內容(含附件連結)被寄給
// 非 Planner 的任意信箱，或讓已停用/已離職的帳號繼續收到通知。找不到、停用、角色不是 planner 的
// 一律忽略並記錄 warning，絕不把原始字串直接交給 nodemailer。
const MAX_CC_PLANNERS = 10

export async function resolveActivePlannerCcEmails(ccPlanners) {
  if (!Array.isArray(ccPlanners)) return []
  const normalized = ccPlanners
    .filter((e) => typeof e === 'string' && e.trim() !== '')
    .map((e) => e.trim().toLowerCase())
  const unique = [...new Set(normalized)]
  if (unique.length > MAX_CC_PLANNERS) {
    logger.warn('ccPlanners 超過上限，僅取前 N 筆', { count: unique.length, limit: MAX_CC_PLANNERS })
  }
  const limited = unique.slice(0, MAX_CC_PLANNERS)

  const resolved = await Promise.all(limited.map(async (email) => {
    try {
      const snap = await db.collection('users').doc(email).get()
      if (!snap.exists) { logger.warn('ccPlanners 略過:帳號不存在', { email }); return null }
      const u = snap.data()
      if (u.role !== 'planner') { logger.warn('ccPlanners 略過:角色不是 planner', { email, role: u.role }); return null }
      if (u.active === false) { logger.warn('ccPlanners 略過:帳號已停用', { email }); return null }
      return (u.notifyEmail || u.email || email).trim()
    } catch (e) {
      logger.warn('ccPlanners 查詢失敗，略過', { email, e: e.message })
      return null
    }
  }))
  return resolved.filter(Boolean)
}

// 指派設計師的專用安全解析(寄通知信之前再驗證一次，不能只信任需求文件裡存的 email)：
// 只有「users 文件存在、role === 'designer'、active !== false」的帳號才會成為收件人。
// 跟 resolveNotifyEmail 不同，這裡「查不到、停用、角色不符、格式異常、查詢失敗」一律排除，
// 絕不退回使用原始字串(否則任何能寫入指派名單的人，都能讓需求內容寄給任意外部信箱)。
// 收件地址：公司通知信箱(notifyEmail，格式合法才用)，否則用 users 文件的登入 email(文件 id，已確認存在)。
// → { recipients: [{ login, address }], rejected: [{ email, reason }] }
export async function resolveActiveDesignerRecipients(designers, firestoreDb = db) {
  const rejected = []
  if (!Array.isArray(designers)) {
    return { recipients: [], rejected: [{ email: null, reason: '指派名單格式異常' }] }
  }
  const recipients = []
  const seen = new Set()
  for (const raw of designers) {
    if (typeof raw !== 'string' || raw.trim() === '') { rejected.push({ email: raw ?? null, reason: '資料格式異常' }); continue }
    const login = raw.trim().toLowerCase()
    if (seen.has(login)) continue
    seen.add(login)
    try {
      const snap = await firestoreDb.collection('users').doc(login).get()
      const data = snap.exists ? snap.data() : null
      const eligible = designerEligibility(data)
      if (!eligible.ok) { rejected.push({ email: login, reason: eligible.reason }); continue }
      const notify = typeof data.notifyEmail === 'string' ? data.notifyEmail.trim() : ''
      const address = EMAIL_RE.test(notify) ? notify : (EMAIL_RE.test(login) ? login : '')
      if (!address) { rejected.push({ email: login, reason: '沒有有效的通知信箱' }); continue }
      recipients.push({ login, address })
    } catch (e) {
      rejected.push({ email: login, reason: `查詢失敗：${e.message}` })
    }
  }
  return { recipients, rejected }
}

// 所有「主管」的通知信箱（動態抓 users collection，不寫死）
async function getManagerEmails() {
  try {
    const snap = await db.collection('users').where('role', '==', 'manager').get()
    return snap.docs
      .map(d => d.data())
      .filter(u => u.active !== false)
      .map(u => (u.notifyEmail || u.email || '').trim().toLowerCase())
      .filter(Boolean)
  } catch (e) {
    logger.warn('查主管名單失敗', e.message)
    return []
  }
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

// Firestore 批次上限是 500 筆寫入，這裡保守抓 400 筆一批，安全分批 commit
const RENAME_BATCH_SIZE = 400

// 把某個 query 命中的 requests 逐批(每批 ≤ RENAME_BATCH_SIZE)套用 patch 並 commit，回傳受影響筆數。
// 每一批各自是原子的 batch commit；query 本身是冪等的(欄位已經改過的文件不會再被撈到)，
// 所以就算中途失敗，之後重打一次同樣的 query 只會處理「還沒改到」的文件，不會重複處理或漏掉。
async function migrateRequestsBatch(query, applyPatch) {
  const snap = await query.get()
  const docs = snap.docs
  for (let i = 0; i < docs.length; i += RENAME_BATCH_SIZE) {
    const chunk = docs.slice(i, i + RENAME_BATCH_SIZE)
    const batch = query.firestore.batch() // 用 query 所屬的 firestore 實例(測試時才會是 emulator，而不是正式專案)
    for (const d of chunk) batch.update(d.ref, applyPatch(d))
    await batch.commit()
  }
  return docs.length
}

// 用一個 transaction 原子地「搶」下這組 oldEmail→newEmail 搬遷：
// - userRenameOperations/{oldEmail} 是這組操作的 durable 紀錄(doc id 就是 oldEmail 本身)，
//   兩個「同一個 oldEmail、不同 newEmail」的並行請求會搶著讀寫同一份 opRef，
//   Firestore transaction 的樂觀鎖會讓其中一個 commit 失敗並自動重試，
//   重試時重新讀到 opRef 已經被對方寫入不同的 newEmail，就能正確擋下第二個。
// - 兩個「不同 oldEmail、同一個 newEmail」的並行請求會搶著讀寫同一個 newRef，
//   一樣靠 transaction 的樂觀鎖天然序列化，輸的那個重試時會看到 newRef 已存在且 renamedFrom 不是自己，
//   正確回報 already-exists。
// 回傳 phase：'not-found'(oldEmail 不存在，且沒有任何操作紀錄可佐證 newEmail 跟它有關)、
//            'completed'(這組操作先前已經完整跑完，可以冪等回報成功)、
//            'pending'(剛搶到、或是接續先前中斷在「搬 requests」到「收尾」之間的操作)。
async function reserveRename(firestoreDb, oldEmail, newEmail) {
  const oldRef = firestoreDb.collection('users').doc(oldEmail)
  const newRef = firestoreDb.collection('users').doc(newEmail)
  const opRef = firestoreDb.collection('userRenameOperations').doc(oldEmail)

  return firestoreDb.runTransaction(async (tx) => {
    const [oldSnap, newSnap, opSnap] = await Promise.all([tx.get(oldRef), tx.get(newRef), tx.get(opRef)])

    if (opSnap.exists) {
      const op = opSnap.data()
      if (op.newEmail !== newEmail) {
        // 同一個 oldEmail 已經有另一組目標信箱不同的搬遷紀錄(不論完成與否)，不能再啟動一個不同目標的搬遷，
        // 否則會產生「這個舊帳號同時被搬去兩個新帳號」的分裂資料
        throw new HttpsError(
          'failed-precondition',
          `這個帳號已經有另一筆改名操作(目標信箱：${op.newEmail})，請先確認該筆操作的狀態，不能同時搬去不同的新信箱`
        )
      }
      // op.newEmail === newEmail：同一組操作的重複呼叫(可能是重試、也可能是先前呼叫已經完成)，
      // 冪等地依 op.status 回報，不重新建立/覆蓋任何東西
      return { phase: op.status === 'completed' ? 'completed' : 'pending' }
    }

    // 沒有既有操作紀錄:這是第一次呼叫，這裡是唯一「決定誰搶到這組 oldEmail+newEmail」的地方
    if (!oldSnap.exists) {
      // 沒有操作紀錄可以佐證「就算 newEmail 存在」是這次搬遷的產物，不能無條件當作已完成
      return { phase: 'not-found' }
    }

    if (newSnap.exists) {
      if (newSnap.data().renamedFrom === oldEmail) {
        // 新帳號已經存在且標記確實吻合這組搬遷，但操作紀錄不見了 —— 正常情況下兩者同一個 transaction
        // 寫入不會分開，這裡當防禦性續傳，順便補回操作紀錄
        tx.set(opRef, { oldEmail, newEmail, status: 'pending', createdAt: FieldValue.serverTimestamp() })
        return { phase: 'pending' }
      }
      throw new HttpsError('already-exists', '新的登入信箱已經被其他帳號使用')
    }

    tx.set(opRef, { oldEmail, newEmail, status: 'pending', createdAt: FieldValue.serverTimestamp() })
    tx.set(newRef, { ...oldSnap.data(), email: newEmail, renamedFrom: oldEmail })
    return { phase: 'pending' }
  })
}

// 核心邏輯抽成獨立、不綁定 onCall 的函式，方便直接餵 Firestore emulator 做整合測試
// (見 functions/test/renameUserLogin.test.js)，不需要另外啟動 Functions emulator。
// db 用參數傳入(而非直接用外層的 db)，就是為了讓測試可以指向 emulator 而不是正式專案。
//
// 主管把某位成員的登入 Gmail 從 oldEmail 改成 newEmail：
// 1) reserveRename() 用 transaction 原子地建立 users/{newEmail}(標記 renamedFrom)
//    + userRenameOperations/{oldEmail}(durable 操作紀錄，status: pending) —— 這一步也負責擋掉並行衝突
// 2) 分批把 requests.assignedDesigners / requests.submittedBy 裡的 oldEmail 換成 newEmail
// 3) 一個原子 batch 同時做完:清掉 newRef 的 renamedFrom 標記、把操作紀錄標成 completed、刪 users/{oldEmail}。
//    三件事同一個 batch，要嘛全部生效、要嘛完全不生效，不會出現「舊帳號已刪但操作紀錄還沒標完成」的中間態。
// 若中途失敗，重新呼叫同樣的參數即可安全接續(reserveRename 會依 durable 的操作紀錄正確判斷該從哪裡繼續)。
export async function renameUserLoginCore(firestoreDb, callerEmail, data) {
  if (!callerEmail) throw new HttpsError('unauthenticated', '請先登入')

  const callerSnap = await firestoreDb.collection('users').doc(callerEmail).get()
  const callerData = callerSnap.exists ? callerSnap.data() : null
  if (!callerData || callerData.role !== 'manager' || callerData.active === false) {
    throw new HttpsError('permission-denied', '只有啟用中的主管可以執行這個操作')
  }

  const oldEmail = String(data?.oldEmail || '').trim().toLowerCase()
  const newEmail = String(data?.newEmail || '').trim().toLowerCase()
  if (!EMAIL_RE.test(oldEmail) || !EMAIL_RE.test(newEmail)) {
    throw new HttpsError('invalid-argument', 'email 格式不正確')
  }
  if (oldEmail === newEmail) {
    throw new HttpsError('invalid-argument', '新舊登入信箱相同')
  }

  const { phase } = await reserveRename(firestoreDb, oldEmail, newEmail)

  if (phase === 'not-found') {
    throw new HttpsError('not-found', '找不到原本的登入帳號')
  }
  if (phase === 'completed') {
    return { newEmail, migratedAsDesigner: 0, migratedAsSubmitter: 0, alreadyDone: true }
  }

  // phase === 'pending'：剛搶到，或是接續先前中斷的搬遷
  const oldRef = firestoreDb.collection('users').doc(oldEmail)
  const newRef = firestoreDb.collection('users').doc(newEmail)
  const opRef = firestoreDb.collection('userRenameOperations').doc(oldEmail)

  // requests.assignedDesignersNames 是跟 assignedDesigners 同 index 的顯示名稱陣列，
  // 這裡只是原地替換 email 字串值、不改變陣列長度或順序，所以不需要另外同步
  const migratedAsDesigner = await migrateRequestsBatch(
    firestoreDb.collection('requests').where('assignedDesigners', 'array-contains', oldEmail),
    (d) => ({ assignedDesigners: (d.data().assignedDesigners || []).map((e) => (e === oldEmail ? newEmail : e)) })
  )
  const migratedAsSubmitter = await migrateRequestsBatch(
    firestoreDb.collection('requests').where('submittedBy', '==', oldEmail),
    () => ({ submittedBy: newEmail })
  )

  // 收尾一次原子 batch:清掉 renamedFrom、標記操作完成、刪舊帳號 —— 三件事同時成功或同時不生效
  const finalBatch = firestoreDb.batch()
  finalBatch.update(newRef, { renamedFrom: FieldValue.delete() })
  finalBatch.set(opRef, { oldEmail, newEmail, status: 'completed', completedAt: FieldValue.serverTimestamp() }, { merge: true })
  finalBatch.delete(oldRef)
  await finalBatch.commit()

  logger.info('已完成登入信箱搬遷', { oldEmail, newEmail, migratedAsDesigner, migratedAsSubmitter })
  return { newEmail, migratedAsDesigner, migratedAsSubmitter }
}

export const renameUserLogin = onCall({ region: 'asia-east1' }, async (request) => {
  const callerEmail = (request.auth?.token?.email || '').trim().toLowerCase()
  return renameUserLoginCore(db, callerEmail, request.data)
})

// ── 需求分享連結：登入且在白名單內的任何組員都能看，不受原本 requests/{id} read 規則的
// manager/提交人/被指派設計師/負責地區這幾種身分限制 ──────────────────────────
//
// 刻意不改 firestore.rules 的 requests/{id} read 規則去支援這個功能：那條規則已經很
// 接近 Firestore「單次請求最多 1000 個運算式」的上限(見 docs/firestore-rules-expression-limit.md)，
// 再加一條「比對分享 token」的 OR 分支會進一步吃掉本來就很緊的預算，且 Rules 語言本身也沒有
// 乾淨的方式表達這件事(get() 只能讀文件本身欄位，讓「呼叫端聲稱的 token」跟「文件裡存的
// token」比對，本質上等於要先對任何人開放讀取這份文件才能比對，等於繞了一圈又打開了讀取)。
// 改用 Admin SDK 的 callable function：身分/token 驗證都在 Function 裡用 Firestore Admin
// 查詢完成，完全不動 requests/{id} 的 Rules，也不影響既有測試過的 expression 成本。
const SHARE_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 預設有效期限 30 天

// 跟 firestore.rules 的 requests/{id} allow read 規則(isManager/isDelegatedReviewer/
// submittedBy/assignedDesigners/region)對應的判斷，這裡是「誰可以建立/撤銷分享連結」的
// 權限——刻意限定跟「原本就看得到這份需求的人」一致，不額外放寬。因為走 Admin SDK 不受
// Rules 限制，這裡必須手動重做一次一樣的檢查，不能假設「反正 Admin SDK 什麼都能讀」就跳過。
async function canManageShareLink(firestoreDb, callerEmail, requestData) {
  if (!callerEmail) return false
  const userSnap = await firestoreDb.collection('users').doc(callerEmail).get()
  if (!userSnap.exists) return false
  const u = userSnap.data()
  if (u.active === false) return false
  if (u.role === 'manager') return true
  if (requestData.submittedBy === callerEmail) return true
  if ((requestData.assignedDesigners || []).includes(callerEmail)) return true
  if ((u.regions || []).includes(requestData.region)) return true
  // 臨時審核代理人：對應 firestore.rules isDelegatedReviewer()
  const delegationSnap = await firestoreDb.collection('settings').doc('reviewDelegation').get()
  if (delegationSnap.exists) {
    const d = delegationSnap.data()
    const now = Date.now()
    const startsAtMs = d.startsAt ? d.startsAt.toMillis() : 0
    const expiresAtMs = d.expiresAt ? d.expiresAt.toMillis() : 0
    if (d.loginEmail === callerEmail && now >= startsAtMs && now < expiresAtMs) return true
  }
  return false
}

// 建立(或重新產生)分享連結：只有本來就看得到這份需求的人能建立；重新呼叫會產生全新的
// token 並覆蓋掉舊的——舊連結因此立刻失效，這是刻意的行為(等同「重新產生」)，不是 bug。
export async function createShareLinkCore(firestoreDb, callerEmail, data) {
  if (!callerEmail) throw new HttpsError('unauthenticated', '請先登入')
  const requestId = String(data?.requestId || '').trim()
  if (!requestId) throw new HttpsError('invalid-argument', '缺少 requestId')

  const reqRef = firestoreDb.collection('requests').doc(requestId)
  const reqSnap = await reqRef.get()
  if (!reqSnap.exists) throw new HttpsError('not-found', '找不到這筆需求')
  const requestData = reqSnap.data()

  const allowed = await canManageShareLink(firestoreDb, callerEmail, requestData)
  if (!allowed) throw new HttpsError('permission-denied', '沒有這筆需求的檢視權限，無法建立分享連結')

  const shareToken = randomUUID()
  const expiresAt = new Date(Date.now() + SHARE_LINK_TTL_MS)
  await reqRef.update({
    shareToken,
    shareExpiresAt: expiresAt,
    shareCreatedBy: callerEmail,
    shareCreatedAt: FieldValue.serverTimestamp(),
  })
  logger.info('已建立需求分享連結', { requestId, callerEmail })
  return { shareToken, shareExpiresAt: expiresAt.toISOString() }
}

// 撤銷分享連結：權限跟建立一樣(本來就看得到這份需求的人)。已經沒有分享連結時視為冪等成功，
// 不噴錯——允許前端重複點擊/重試。
export async function revokeShareLinkCore(firestoreDb, callerEmail, data) {
  if (!callerEmail) throw new HttpsError('unauthenticated', '請先登入')
  const requestId = String(data?.requestId || '').trim()
  if (!requestId) throw new HttpsError('invalid-argument', '缺少 requestId')

  const reqRef = firestoreDb.collection('requests').doc(requestId)
  const reqSnap = await reqRef.get()
  if (!reqSnap.exists) throw new HttpsError('not-found', '找不到這筆需求')
  const requestData = reqSnap.data()

  const allowed = await canManageShareLink(firestoreDb, callerEmail, requestData)
  if (!allowed) throw new HttpsError('permission-denied', '沒有這筆需求的檢視權限，無法撤銷分享連結')

  await reqRef.update({
    shareToken: FieldValue.delete(),
    shareExpiresAt: FieldValue.delete(),
    shareCreatedBy: FieldValue.delete(),
    shareCreatedAt: FieldValue.delete(),
  })
  logger.info('已撤銷需求分享連結', { requestId, callerEmail })
  return { revoked: true }
}

// 把 Firestore Timestamp/Date 轉成 ISO 字串再回傳給前端——onCall 的回傳資料是走 JSON
// 序列化，Timestamp 物件直接回傳會被拆解成 {_seconds,_nanoseconds} 這種普通物件，前端
// RequestDetailModal 的 fmt() 預期拿到「有 .toDate() 的 Timestamp」或「Date 建構式吃得下
// 的值」，ISO 字串兩者都不是精確符合、但 `new Date(isoString)` 吃得下，所以統一轉成
// ISO 字串再回傳。
function toIsoOrNull(ts) {
  if (!ts) return null
  if (typeof ts.toDate === 'function') return ts.toDate().toISOString()
  if (ts instanceof Date) return ts.toISOString()
  return null
}

// 透過分享連結取得需求內容：只要求「已登入、在白名單內、帳號啟用中」，不要求原本的
// manager/提交人/被指派設計師/負責地區這幾種身分——這是這個 callable function 存在的
// 目的:讓分享連結真的能讓「原本看不到」的組員也能看。token 必須跟文件目前存的 shareToken
// 完全相符、且未過期，兩者缺一律回報同一種「連結無效」錯誤(not-found)，不細分「token 錯」
// 跟「已過期」兩種訊息，避免被拿來窮舉試探合法 token。
export async function getSharedRequestCore(firestoreDb, callerEmail, data) {
  if (!callerEmail) throw new HttpsError('unauthenticated', '請先登入')
  const requestId = String(data?.requestId || '').trim()
  const token = String(data?.token || '').trim()
  if (!requestId || !token) throw new HttpsError('invalid-argument', '缺少 requestId 或 token')

  const userSnap = await firestoreDb.collection('users').doc(callerEmail).get()
  if (!userSnap.exists || userSnap.data().active === false) {
    throw new HttpsError('permission-denied', '這個帳號不在白名單內，或已被停用')
  }

  const reqSnap = await firestoreDb.collection('requests').doc(requestId).get()
  if (!reqSnap.exists) throw new HttpsError('not-found', '分享連結無效或已過期')
  const r = reqSnap.data()

  const expiresAtMs = r.shareExpiresAt
    ? (typeof r.shareExpiresAt.toMillis === 'function' ? r.shareExpiresAt.toMillis() : new Date(r.shareExpiresAt).getTime())
    : 0
  if (!r.shareToken || r.shareToken !== token || Date.now() >= expiresAtMs) {
    throw new HttpsError('not-found', '分享連結無效或已過期')
  }

  return {
    id: requestId,
    projectName: r.projectName || r.title || '',
    region: r.region || '',
    docTypes: r.docTypes || [],
    dueDate: r.dueDate || '',
    urgent: !!r.urgent,
    description: r.description || '',
    attachments: r.attachments || [],
    assignedDesigners: r.assignedDesigners || [],
    assignedDesignersNames: r.assignedDesignersNames || [],
    submittedBy: r.submittedBy || '',
    submittedByName: r.submittedByName || '',
    status: r.status || '',
    reviewNote: r.reviewNote || '',
    comment: r.comment || '',
    rejectReason: r.rejectReason || '',
    createdAt: toIsoOrNull(r.createdAt),
    reviewedAt: toIsoOrNull(r.reviewedAt),
    startedAt: toIsoOrNull(r.startedAt),
    reviewingAt: toIsoOrNull(r.reviewingAt),
    completedAt: toIsoOrNull(r.completedAt),
  }
}

export const createShareLink = onCall({ region: 'asia-east1' }, async (request) => {
  const callerEmail = (request.auth?.token?.email || '').trim().toLowerCase()
  return createShareLinkCore(db, callerEmail, request.data)
})

export const revokeShareLink = onCall({ region: 'asia-east1' }, async (request) => {
  const callerEmail = (request.auth?.token?.email || '').trim().toLowerCase()
  return revokeShareLinkCore(db, callerEmail, request.data)
})

export const getSharedRequest = onCall({ region: 'asia-east1' }, async (request) => {
  const callerEmail = (request.auth?.token?.email || '').trim().toLowerCase()
  return getSharedRequestCore(db, callerEmail, request.data)
})

// ── 需求審核(核准發稿 / 事後編輯)：伺服器端驗證 ────────────────────────────────────────
// 為什麼不放在 Firestore Rules：每位設計師都要各查一次 users 文件(存在、啟用中、角色是設計師)，
// 規則的文件讀取次數與運算式預算(見 firestore.rules isValidAttachment 的說明)撐不住，所以核准與
// 事後編輯都改走這支 callable(Admin SDK)，Rules 那邊已經把這兩條客戶端直寫路徑封住。
// 駁回仍在 Rules(不需要查人，只需要「附件都存好了」與審核權限)。
//
//   action: 'approve'  待審核 → 已發稿。主管，或「代理有效期間內」的代理人(以伺服器時間判定)。
//   action: 'edit'     已發稿後調整指派/交期/備註。只有主管。只寫入這次變更的欄位，
//                      並用 base(使用者編輯當下看到的舊值)偵測同一欄位的並行修改。
const REVIEW_EDIT_FIELDS = ['assignedDesigners', 'ccPlanners', 'dueDate', 'comment', 'reviewNote']
const EDITABLE_STATUSES = ['assigned', 'in_progress', 'reviewing', 'completed']

function textField(v, label) {
  if (v === undefined || v === null) return ''
  if (typeof v !== 'string') throw new HttpsError('invalid-argument', `${label}格式不正確`)
  if (v.length > MAX_TEXT_LENGTH) throw new HttpsError('invalid-argument', `${label}太長(上限 ${MAX_TEXT_LENGTH} 字)`)
  return v.trim()
}

// nowMs：數字(測試固定時間)或函式；預設每次交易嘗試都重新取伺服器現在時間，交易重試時授權會以新的時間重新判斷。
// hooks 只給測試用：onAttempt(n) 在每次嘗試開始、讀資料之前；afterReads(n) 在讀完、寫入之前(可丟錯模擬交易重試)。
export async function reviewRequestCore(firestoreDb, callerEmail, data, { nowMs, hooks } = {}) {
  if (!callerEmail) throw new HttpsError('unauthenticated', '請先登入')
  const action = data?.action
  if (action !== 'approve' && action !== 'edit') throw new HttpsError('invalid-argument', '不支援的操作')
  const requestId = String(data?.requestId || '').trim()
  if (!requestId) throw new HttpsError('invalid-argument', '缺少 requestId')
  const changes = data?.changes && typeof data.changes === 'object' && !Array.isArray(data.changes) ? data.changes : {}
  const base = data?.base && typeof data.base === 'object' && !Array.isArray(data.base) ? data.base : {}
  const unknownKeys = Object.keys(changes).filter((k) => !REVIEW_EDIT_FIELDS.includes(k))
  if (unknownKeys.length > 0) throw new HttpsError('invalid-argument', `不允許的欄位：${unknownKeys.join('、')}`)


  // 欄位格式(在讀資料庫之前先擋掉明顯錯誤)
  if (action === 'approve') {
    if (!('assignedDesigners' in changes)) throw new HttpsError('invalid-argument', '請至少選一位設計師')
    if (!('dueDate' in changes)) throw new HttpsError('invalid-argument', '請選擇交期')
  } else if (Object.keys(changes).length === 0) {
    throw new HttpsError('invalid-argument', '沒有任何變更')
  }
  if ('dueDate' in changes && !isValidDateString(changes.dueDate)) {
    throw new HttpsError('invalid-argument', '交期必須是有效的日期(YYYY-MM-DD)')
  }
  let designerList = null
  if ('assignedDesigners' in changes) {
    const n = normalizeDesignerList(changes.assignedDesigners)
    if (!n.ok) throw new HttpsError('invalid-argument', n.error)
    designerList = n.emails
  }
  let ccList = null
  if ('ccPlanners' in changes) {
    const n = normalizeCcList(changes.ccPlanners)
    if (!n.ok) throw new HttpsError('invalid-argument', n.error)
    ccList = n.emails
  }
  const comment = 'comment' in changes ? textField(changes.comment, '注意事項') : undefined
  const reviewNote = 'reviewNote' in changes ? textField(changes.reviewNote, '審核備註') : undefined
  if (action === 'edit') {
    const missingBase = Object.keys(changes).filter((k) => !(k in base))
    if (missingBase.length > 0) throw new HttpsError('invalid-argument', `缺少原始值，無法比對並行修改：${missingBase.join('、')}`)
  }

  const reqRef = firestoreDb.collection('requests').doc(requestId)
  let attempt = 0
  return firestoreDb.runTransaction(async (tx) => {
    attempt += 1
    await hooks?.onAttempt?.(attempt)
    const now = typeof nowMs === 'function' ? nowMs(attempt) : (nowMs ?? Date.now())

    // 身分與代理設定跟需求在同一個交易裡讀：交易寫入需求時，帳號與代理一定是同一份快照，不會「授權時有效、寫入時已被撤銷」。
    // 交易重試時整段重跑，用新的時間重新判斷。帳號存在且啟用；approve 可以是主管或有效期間內的代理人，edit 只有主管
    const callerSnap = await tx.get(firestoreDb.collection('users').doc(callerEmail))
    if (!callerSnap.exists || callerSnap.data().active === false) throw new HttpsError('permission-denied', '帳號不在白名單或已停用')
    let allowed = callerSnap.data().role === 'manager'
    if (!allowed && action === 'approve') {
      const delegation = await tx.get(firestoreDb.collection('settings').doc('reviewDelegation'))
      allowed = delegation.exists && isDelegatedAt(delegation.data(), callerEmail, now)
    }
    if (!allowed) {
      throw new HttpsError('permission-denied', action === 'edit' ? '只有主管可以編輯已審核的需求' : '沒有審核權限(代理尚未開始或已到期)')
    }

    const snap = await tx.get(reqRef)
    if (!snap.exists) throw new HttpsError('not-found', '找不到這筆需求')
    const cur = snap.data()

    if (action === 'approve') {
      if (cur.status !== 'pending') throw new HttpsError('failed-precondition', '這筆需求已經不是待審核狀態，請重新整理')
      if (!attachmentsReady(cur)) {
        throw new HttpsError('failed-precondition', '附件還沒有全部儲存完成，暫時不能審核', { code: 'attachments-pending' })
      }
    } else if (!EDITABLE_STATUSES.includes(cur.status)) {
      throw new HttpsError('failed-precondition', '這筆需求目前的狀態不能編輯')
    }

    // 並行修改：只比對「這次要改的欄位」，別人改的其他欄位不受影響
    const checkFields = action === 'edit' ? Object.keys(changes) : (('dueDate' in base) ? ['dueDate'] : [])
    const conflicts = findConflicts(cur, base, checkFields)
    if (conflicts.length > 0) {
      const current = {}
      for (const f of conflicts) current[f] = cur[f] ?? null
      throw new HttpsError('aborted', '這些欄位剛剛被別人修改過，請重新確認後再儲存', { code: 'conflict', fields: conflicts, current })
    }

    const patch = {}
    if (designerList) {
      const userSnaps = await Promise.all(designerList.map((e) => tx.get(firestoreDb.collection('users').doc(e))))
      const invalid = []
      const names = []
      userSnaps.forEach((u, i) => {
        const data = u.exists ? u.data() : null
        const el = designerEligibility(data)
        if (!el.ok) invalid.push({ email: designerList[i], reason: el.reason })
        else names.push((typeof data.displayName === 'string' && data.displayName.trim()) || designerList[i])
      })
      if (invalid.length > 0) {
        throw new HttpsError('failed-precondition', `這些人目前不能被指派：${invalid.map((x) => `${x.email}(${x.reason})`).join('、')}`, { code: 'invalid-designers', invalid })
      }
      patch.assignedDesigners = designerList
      patch.assignedDesignersNames = names
    }
    await hooks?.afterReads?.(attempt)
    if (ccList) patch.ccPlanners = ccList
    if ('dueDate' in changes) patch.dueDate = changes.dueDate
    if (comment !== undefined) patch.comment = comment
    if (reviewNote !== undefined) patch.reviewNote = reviewNote
    if (action === 'approve') {
      Object.assign(patch, {
        status: 'assigned',
        ccPlanners: ccList ?? [],
        comment: comment ?? '',
        reviewNote: reviewNote ?? '',
        reviewedBy: callerEmail,
        reviewedAt: FieldValue.serverTimestamp(),
      })
    }
    tx.update(reqRef, patch)
    return { ok: true, status: action === 'approve' ? 'assigned' : cur.status, changed: Object.keys(patch) }
  })
}

export const reviewRequest = onCall({ region: 'asia-east1' }, async (request) => {
  const callerEmail = (request.auth?.token?.email || '').trim().toLowerCase()
  return reviewRequestCore(db, callerEmail, request.data)
})

// ── 新需求的附件：完成回填 / 取消上傳(可信後端，見 requestUploads.js) ─────────────────────────
// 客戶端不能自己把 pendingAttachments 歸零(Firestore 規則不允許)，也不再自己刪檔案或刪未完成的需求。
const uploadStorage = createStorageAdapter(bucket)
export const completeRequestAttachments = onCall({ region: 'asia-east1', timeoutSeconds: 120 }, async (request) => {
  const callerEmail = (request.auth?.token?.email || '').trim().toLowerCase()
  return completeRequestAttachmentsCore(db, uploadStorage, callerEmail, request.data)
})
export const cancelRequestUpload = onCall({ region: 'asia-east1', timeoutSeconds: 120 }, async (request) => {
  const callerEmail = (request.auth?.token?.email || '').trim().toLowerCase()
  return cancelRequestUploadCore(db, uploadStorage, callerEmail, request.data)
})
// 編輯待審核需求：欄位與附件(新增、移除、替換)在同一個交易裡寫入；客戶端不能直接寫 attachments(見 firestore.rules)
export const editRequest = onCall({ region: 'asia-east1', timeoutSeconds: 120 }, async (request) => {
  const callerEmail = (request.auth?.token?.email || '').trim().toLowerCase()
  return editRequestCore(db, uploadStorage, callerEmail, request.data)
})
// 完成的回應遺失後的安全重試：確認「這次提交」是否真的由後端完成(只有提交人、附件路徑完全吻合時才回報完成)
export const confirmRequestSubmission = onCall({ region: 'asia-east1' }, async (request) => {
  const callerEmail = (request.auth?.token?.email || '').trim().toLowerCase()
  return confirmRequestSubmissionCore(db, callerEmail, request.data)
})

// ── 新聞稿(ts-press 是另一個 Firebase 專案)：進行中的新聞稿 ──────────────────────
// 由這支 Function 帶共用金鑰(PRESS_API_KEY)去讀 ts-press 的唯讀介面 pressInProgress，
// 瀏覽器不直接碰那支介面、金鑰也不會進前端。介面只回標題/類別/計畫發送日/負責人，
// 不含收件人與信件內容。主管看全部；設計師與 Planner 只看到負責人是自己的；他部門申請人不能看。
const PRESS_API_KEY = defineSecret('PRESS_API_KEY') // 要跟 ts-press 專案裡同名的金鑰一致
const PRESS_API_URL = 'https://asia-east1-ts-press.cloudfunctions.net/pressInProgress'
const PRESS_FETCH_TIMEOUT_MS = 15000

function normName(s) { return String(s || '').trim().toLowerCase() }

export async function getPressInProgressCore(firestoreDb, callerEmail, { apiKey, fetchImpl = fetch } = {}) {
  if (!callerEmail) throw new HttpsError('unauthenticated', '請先登入')
  const userSnap = await firestoreDb.collection('users').doc(callerEmail).get()
  if (!userSnap.exists) throw new HttpsError('permission-denied', '沒有權限')
  const u = userSnap.data()
  if (u.active === false || !['manager', 'designer', 'planner'].includes(u.role)) {
    throw new HttpsError('permission-denied', '沒有權限')
  }
  if (!apiKey) throw new HttpsError('failed-precondition', '尚未設定新聞稿讀取金鑰')

  let body
  try {
    const res = await fetchImpl(PRESS_API_URL, {
      headers: { 'x-api-key': apiKey },
      signal: AbortSignal.timeout(PRESS_FETCH_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error('status ' + res.status)
    body = await res.json()
  } catch (e) {
    logger.warn('讀取 ts-press 進行中新聞稿失敗', { error: e.message })
    throw new HttpsError('unavailable', '暫時讀不到新聞稿資料')
  }
  let items = Array.isArray(body?.items) ? body.items : []
  if (u.role !== 'manager') {
    const myEmails = new Set([callerEmail, normName(u.notifyEmail)].filter(Boolean))
    const myName = normName(u.displayName)
    items = items.filter(p => myEmails.has(normName(p.ownerEmail)) || (myName && normName(p.ownerName) === myName))
  }
  items = items
    .map(p => ({
      id: String(p.id || ''), title: String(p.title || ''), category: String(p.category || ''),
      scheduledDate: String(p.scheduledDate || ''), ownerName: String(p.ownerName || ''),
    }))
    .sort((a, b) => (a.scheduledDate || '9999').localeCompare(b.scheduledDate || '9999'))
  return { items }
}

export const getPressInProgress = onCall({ region: 'asia-east1', secrets: [PRESS_API_KEY] }, async (request) => {
  const callerEmail = (request.auth?.token?.email || '').trim().toLowerCase()
  return getPressInProgressCore(db, callerEmail, { apiKey: PRESS_API_KEY.value() })
})

// 寄件身份：改用公司 mail2000 信箱（email.transcend-info.com），不再用個人 Gmail 過渡方案。
// 用公司網域寄信對公司內部收件者而言天生比外部 Gmail 更不容易被判 spam
// （SPF 已涵蓋這台主機，詳見 MAIL2000_README.md）。
// 連線細節（port 587 STARTTLS、中介憑證、限速）全部封裝在 mailer.cjs，不要重新試錯。
const SMTP_USER = 'elvis_cheng@transcend-info.com'
const SMTP_PASS = defineSecret('SMTP_PASS') // firebase functions:secrets:set SMTP_PASS 設定，半年會過期需更新

const SITE = 'https://transcend-design.web.app'

// 郵件統一字體:微軟正黑體優先，其餘是非 Windows 裝置(Mac/行動裝置)收信時的退回選項，
// 不會影響「優先用微軟正黑體」這個需求。email client 對 CSS 繼承支援不一(尤其 Outlook)，
// 所以每個有文字的元素都要各自明寫 font-family，不能只靠外層 div 繼承。
const FONT = "'Microsoft JhengHei','微軟正黑體','PingFang TC','Heiti TC',sans-serif"

// 信件結尾的創見 logo。放在 public/ 底下(不像 src/assets 會被 Vite 加上 hash)，
// 部署後網址固定不變，Cloud Function 才能穩定引用同一個網址。
const LOGO_URL = `${SITE}/transcend-logo.svg`
const LOGO_HTML = `
    <div style="margin-top:20px;padding-top:16px;border-top:1px solid #f0f0f0;text-align:center">
      <img src="${LOGO_URL}" alt="Transcend" width="120" style="display:inline-block;width:120px;height:auto;max-width:120px" />
    </div>`

// 每次呼叫建立新的 mailer（pool 連線交給 mailer.cjs 內部管理，用完呼叫 .close()）
function getMailer() {
  return createMailer({ user: SMTP_USER, pass: SMTP_PASS.value(), fromName: 'Team Scheduler' })
}

// export 供 test/buildHtml.test.js 做純函式測試（不連任何 Firebase 服務）。
// requestId 是這封信要通知的那筆需求的文件 id(呼叫端一律傳 event.params.id)，
// 用來確認每個附件的網址/storagePath 精確屬於「這筆」需求，不是隨便一個合法的
// Firebase Storage 網址就產生連結(見 safeAttachmentUrlForRequest)。
export function buildHtml(r, requestId) {
  const docTypes = (r.docTypes || []).join('、')
  // 指派設計師署名：優先用 assignedDesignersNames(跟 assignedDesigners 同長度、同順序的
  // 顯示名稱陣列，見 ReviewPage.jsx 的 namesOf())，沒有才退回顯示 email——CC 名單裡的
  // 提交人/主管/planner 沒有登入 App 也能一眼看出這筆需求指派給誰，不用另外進系統查。
  const designerNames = (r.assignedDesignersNames?.length ? r.assignedDesignersNames : (r.assignedDesigners || []))
    .filter(Boolean)
    .join('、')
  // 需求簡述裡的網址要能點擊，其餘欄位都是純文字 escapeHtml 就好；用 { html } 包一層
  // 標記「這欄已經是安全的 HTML，不要再 escapeHtml 一次」，下面 tr 那段依此分流。
  const rows = [
    ['專案名稱', r.projectName || r.title || ''],
    ['地區', r.region || ''],
    ['稿件類型', docTypes],
    ['交期', r.dueDate || '未指定'],
    ['急件', r.urgent ? '🔥 是' : '否'],
    ['指派設計師', designerNames || '（尚未指派）'],
    ['需求簡述', r.description ? { html: linkifyHtml(r.description) } : '（無）'],
    ['審核備註', r.reviewNote || '（無）'],
    ['注意事項', r.comment || '（無）'],
    ['提交人', r.submittedByName || r.submittedBy || ''],
  ]
  const tr = rows.map(([k, v], i) => {
    const cellHtml = (v && typeof v === 'object' && 'html' in v) ? v.html : escapeHtml(v)
    return `<tr style="background:${i % 2 ? '#f9fafb' : '#fff'}">
       <td style="font-family:${FONT};padding:8px 12px;color:#6b7280;width:32%;vertical-align:top;font-size:13px">${escapeHtml(k)}</td>
       <td style="font-family:${FONT};padding:8px 12px;font-weight:500;white-space:pre-wrap;font-size:13px">${cellHtml}</td>
     </tr>`
  }).join('')
  const atts = (r.attachments || [])
  const attHtml = atts.length
    ? `<div style="margin-top:16px">
         <p style="font-family:${FONT};font-size:13px;color:#6b7280;margin:0 0 6px">附件</p>
         ${atts.map(a => {
           const label = `📄 ${escapeHtml(a.name)}`
           const safeUrl = safeAttachmentUrlForRequest(a, requestId)
           return safeUrl
             ? `<a href="${escapeHtml(safeUrl)}" style="font-family:${FONT};display:inline-block;margin:0 6px 6px 0;background:#f3f4f6;color:#374151;text-decoration:none;padding:6px 12px;border-radius:6px;font-size:12px">${label}</a>`
             : `<span style="font-family:${FONT};display:inline-block;margin:0 6px 6px 0;background:#f3f4f6;color:#9ca3af;padding:6px 12px;border-radius:6px;font-size:12px">${label}（連結無效）</span>`
         }).join('')}
       </div>`
    : ''
  return `
  <div style="font-family:${FONT};color:#1f2937;max-width:560px;margin:auto;padding:24px">
    <div style="background:#eff6ff;border-left:4px solid #3b82f6;padding:14px 18px;border-radius:8px;margin-bottom:18px">
      <h2 style="font-family:${FONT};margin:0 0 4px;font-size:17px">📌 新設計任務已發稿</h2>
      <p style="font-family:${FONT};margin:0;color:#6b7280;font-size:13px">你被指派了一項設計需求，詳情如下</p>
    </div>
    <table style="font-family:${FONT};width:100%;border-collapse:collapse;font-size:13px;border:1px solid #f0f0f0;border-radius:8px;overflow:hidden">${tr}</table>
    ${attHtml}
    <a href="${SITE}/#/requests" style="font-family:${FONT};display:inline-block;margin-top:20px;background:#2563eb;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:14px">前往需求總表 →</a>
    <p style="font-family:${FONT};color:#9ca3af;font-size:12px;margin-top:24px">此信由 Team Scheduler 於需求核准發稿時自動寄出。</p>
    ${LOGO_HTML}
  </div>`
}

// 指派/異動通知的共用寄信核心。收件人一律先經 resolveActiveDesignerRecipients 再驗證(帳號存在、啟用中、
// 角色是設計師)；沒有任何有效收件人就記錄可追查的錯誤並停止，不退回使用需求文件裡的原始地址。
// 公司通知信箱與 CC(提交人 + 主管 + 勾選的 planner)的行為維持原樣。
// firestoreDb / mailerFactory 可注入，方便測試時用 mock 寄信。
export async function sendAssignmentNotice({
  kind, requestId, after, subject, designers = after.assignedDesigners, changeLabels,
  firestoreDb = db, mailerFactory = getMailer,
}) {
  const { recipients, rejected } = await resolveActiveDesignerRecipients(designers, firestoreDb)
  if (rejected.length > 0) logger.warn('指派通知：部分設計師不是有效收件人，已略過', { kind, requestId, rejected })
  if (recipients.length === 0) {
    logger.error('指派通知停止：沒有有效的設計師收件人', { kind, requestId, assignedDesigners: designers ?? null, rejected })
    return { sent: false, rejected }
  }
  const toEmails = recipients.map((r) => r.address)
  const submitterEmail = await resolveNotifyEmail(after.submittedBy)
  const managers = await getManagerEmails()
  const ccPlanners = await resolveActivePlannerCcEmails(after.ccPlanners)
  const cc = buildCcList(toEmails, [submitterEmail], managers, ccPlanners)
  const mailer = mailerFactory()
  try {
    await mailer.send({ to: toEmails, cc, subject, html: buildHtml(after, requestId) })
    logger.info(kind === 'assign' ? '已寄信' : '已寄異動通知', { to: toEmails, cc, changeLabels })
    return { sent: true, to: toEmails, cc, rejected }
  } catch (e) {
    logger.error(kind === 'assign' ? '寄信失敗' : '異動通知寄信失敗', e)
    throw e
  } finally {
    await mailer.close()
  }
}

// status 由 pending → assigned 時，寄信通知指派的設計師（CC 提交人 + 主管 + 主管核准時另外勾選的 planner）
export const notifyOnAssign = onDocumentUpdated(
  { document: 'requests/{id}', region: 'asia-east1', secrets: [SMTP_PASS] },
  async (event) => {
    const before = event.data?.before?.data()
    const after = event.data?.after?.data()
    if (!before || !after) return
    if (!(before.status === 'pending' && after.status === 'assigned')) return
    await sendAssignmentNotice({
      kind: 'assign',
      requestId: event.params.id,
      after,
      subject: `[設計需求] ${after.projectName || '新任務'}${after.urgent ? '（🔥急件）' : ''}`,
    })
  }
)

// 判斷「已發稿後」的一次編輯，設計師名單或交期是不是真的變了、該通知誰。
// 抽成純函式方便測試，不用真的接 Firestore trigger。
// - 只要設計師名單(新增/移除/都有)或交期任一項改變，就通知「異動後目前所有」被指派的設計師
//   (不是只通知新加入的人)——交期異動影響全部在做這個案子的人，指派名單異動也一樣讓大家知道最新狀態。
// - 兩者都沒變(例如只改了注意事項/審核備註/CC 名單)不通知，避免無關的信件干擾。
export function computeReassignNotification(before, after) {
  const prev = before.assignedDesigners || []
  const cur = after.assignedDesigners || []
  const designersChanged = cur.length !== prev.length
    || cur.some((e) => !prev.includes(e))
    || prev.some((e) => !cur.includes(e))
  const dueDateChanged = (before.dueDate || '') !== (after.dueDate || '')
  if (!designersChanged && !dueDateChanged) return null
  if (cur.length === 0) return null
  const changeLabels = [designersChanged && '指派異動', dueDateChanged && '交期異動'].filter(Boolean)
  return { notifyEmails: cur, changeLabels }
}

// 已發稿後主管「編輯指派」調整設計師名單或交期時，寄信通知目前所有被指派的設計師
// （CC 提交人 + 主管 + 勾選的 planner）
export const notifyOnReassign = onDocumentUpdated(
  { document: 'requests/{id}', region: 'asia-east1', secrets: [SMTP_PASS] },
  async (event) => {
    const before = event.data?.before?.data()
    const after = event.data?.after?.data()
    if (!before || !after) return
    // 初次核准(pending→assigned)由 notifyOnAssign 處理，這裡只管「已審核後」的異動
    if (before.status === 'pending' || after.status === 'rejected') return

    const notification = computeReassignNotification(before, after)
    if (!notification) return

    await sendAssignmentNotice({
      kind: 'reassign',
      requestId: event.params.id,
      after,
      designers: notification.notifyEmails,
      subject: `[設計需求] ${after.projectName || '任務'}${after.urgent ? '（🔥急件）' : ''}（${notification.changeLabels.join('、')}）`,
      changeLabels: notification.changeLabels,
    })
  }
)

// status 由 pending → rejected 時，寄信通知提交人（CC 所有主管）
export const notifyOnReject = onDocumentUpdated(
  { document: 'requests/{id}', region: 'asia-east1', secrets: [SMTP_PASS] },
  async (event) => {
    const before = event.data?.before?.data()
    const after = event.data?.after?.data()
    if (!before || !after) return
    if (!(before.status === 'pending' && after.status === 'rejected')) return

    const submitterEmail = await resolveNotifyEmail(after.submittedBy)
    if (!submitterEmail) { logger.warn('無提交人信箱，略過'); return }
    const managers = await getManagerEmails()
    const cc = [...new Set(managers)].filter(e => e && e !== submitterEmail)

    const html = `
    <div style="font-family:${FONT};color:#1f2937;max-width:560px;margin:auto;padding:24px">
      <div style="background:#fef2f2;border-left:4px solid #ef4444;padding:14px 18px;border-radius:8px;margin-bottom:18px">
        <h2 style="font-family:${FONT};margin:0 0 4px;font-size:17px">❌ 設計需求已駁回</h2>
        <p style="font-family:${FONT};margin:0;color:#6b7280;font-size:13px">你提交的設計需求未通過審核</p>
      </div>
      <table style="font-family:${FONT};width:100%;border-collapse:collapse;font-size:13px;border:1px solid #f0f0f0;border-radius:8px;overflow:hidden">
        <tr><td style="font-family:${FONT};padding:8px 12px;color:#6b7280;width:32%;font-size:13px">專案名稱</td><td style="font-family:${FONT};padding:8px 12px;font-weight:500;font-size:13px">${escapeHtml(after.projectName)}</td></tr>
        <tr style="background:#f9fafb"><td style="font-family:${FONT};padding:8px 12px;color:#6b7280;font-size:13px">地區</td><td style="font-family:${FONT};padding:8px 12px;font-size:13px">${escapeHtml(after.region)}</td></tr>
        <tr><td style="font-family:${FONT};padding:8px 12px;color:#6b7280;font-size:13px">駁回原因</td><td style="font-family:${FONT};padding:8px 12px;color:#dc2626;font-weight:500;white-space:pre-wrap;font-size:13px">${escapeHtml(after.rejectReason || '（未填寫）')}</td></tr>
      </table>
      <a href="${SITE}/#/my-requests" style="font-family:${FONT};display:inline-block;margin-top:20px;background:#2563eb;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:14px">前往我的需求 →</a>
      <p style="font-family:${FONT};color:#9ca3af;font-size:12px;margin-top:24px">此信由 Team Scheduler 於需求駁回時自動寄出。</p>
      ${LOGO_HTML}
    </div>`

    const mailer = getMailer()
    try {
      await mailer.send({
        to: submitterEmail,
        cc,
        subject: `[設計需求駁回] ${after.projectName || ''}`,
        html,
      })
      logger.info('已寄駁回通知', { to: submitterEmail, cc })
    } catch (e) {
      logger.error('駁回通知寄信失敗', e)
      throw e
    } finally {
      await mailer.close()
    }
  }
)

// 需求文件被刪除時，清理該需求的附件檔案。**不再用整個 attachments/{id}/ 前綴刪除**：那會連「複製被拒、結果不明、沒有可信版本」而被保留、
// 等人工確認的 final/ 複本一起刪掉。改走 requestUploads.js 的 purgeDeletedRequestFiles(共用核心，測試直接呼叫這個 handler)：
//   - 第一層的暫存原檔、舊需求的附件(客戶端能寫的位置)：照路徑刪；
//   - final/ 的複本：只刪「刪除前的文件快照(event.data)裡有可信 generation」的(附件的 generation，或 auto 待清理記錄)，帶 generation 前置條件；
//     沒有可信版本、版本已被換掉、manual 記錄、路徑不認得的一律保留並寫 log(文件已經不在，沒有地方可以記錄)。
// 可重跑：物件已不在視為完成；event.data 讀不到時只清第一層。
export async function handleCleanupOnDelete(event, { storage = uploadStorage } = {}) {
  const id = event.params.id
  try {
    const data = typeof event.data?.data === 'function' ? event.data.data() : null
    const res = await purgeDeletedRequestFiles(storage, id, data)
    if (res.failed.length > 0) logger.error('刪除附件失敗(暫時性，物件仍在)', { id, paths: res.failed })
    if (res.kept.length > 0) logger.warn('附件資料夾裡有受保護、沒有刪除的物件，需人工確認(沒有可信的 generation 或版本已被換掉)', { id, kept: res.kept })
    logger.info('已清理附件資料夾(只刪有明確依據的物件)', { id, deleted: res.deleted.length, kept: res.kept.length, failed: res.failed.length })
    return res
  } catch (e) {
    logger.error('刪除附件失敗', { id, e: e.message })
    return null
  }
}
export const cleanupOnDelete = onDocumentDeleted(
  { document: 'requests/{id}', region: 'asia-east1' },
  (event) => handleCleanupOnDelete(event)
)

// 每天 03:00(台灣時間)清理「結案超過 30 天」的需求附件(需求紀錄保留,只刪檔案)。同樣不用前綴刪除(purgeCompletedRequestFiles)：
// 只刪有可信 generation 的 final/ 複本與第一層檔案；有暫時性失敗、或已發布的複本版本對不上而保留時，不清空 attachments(唯一的指標不能消失)。
export async function runCleanupOldAttachments({ firestoreDb = db, storage = uploadStorage, now = Date.now() } = {}) {
  const cutoff = new Date(now - 30 * 24 * 60 * 60 * 1000)
  const snap = await firestoreDb.collection('requests').where('completedAt', '<=', cutoff).get()
  let cleaned = 0
  for (const d of snap.docs) {
    const x = d.data()
    if (x.status !== 'completed') continue
    if (!x.attachments || x.attachments.length === 0) continue
    try {
      const r = await purgeCompletedRequestFiles(firestoreDb, storage, d.id, x)
      // 只移除「已確認刪除或確認不存在、且目前紀錄仍和清理用快照一致」的附件紀錄(交易合併回目前清單)；其餘保留原紀錄與連結，全部處理完才標記已清理
      const out = await settlePurgedAttachments(firestoreDb, d.id, r.settled, r.unresolved)
      if (!out.purged) {
        logger.warn('結案附件只清理了一部分(或清單在清理期間被並行改動)，保留其餘附件紀錄，需人工確認或下次重試', { id: d.id, removedRecords: out.removed, remaining: out.remaining, unresolvedAttachmentPaths: out.unresolved, failed: r.failed, kept: r.kept })
        continue
      }
      cleaned++
      logger.info('已清理結案附件', { id: d.id, projectName: x.projectName, kept: r.kept.length })
    } catch (e) {
      logger.error('清理附件失敗', { id: d.id, e: e.message })
    }
  }
  logger.info(`附件清理完成:${cleaned} 筆`)
  return { cleaned }
}
export const cleanupOldAttachments = onSchedule(
  { schedule: '0 3 * * *', timeZone: 'Asia/Taipei', region: 'asia-east1' },
  () => runCleanupOldAttachments()
)

// ── 休假預排：休假前一週提醒主管 ──────────────────────────────────
const LEAVE_REMINDER_DAYS = 7

// dateStr 加上 days 天，回傳新的 YYYY-MM-DD 字串。全程用 UTC 解析/運算/序列化(明確加 Z、
// 用 getUTCDate)——dateStr 只是單純的日曆日期字串，不帶時區語意，如果用不加 Z 的寫法解析成
// 「本機時區的當地午夜」再用 .toISOString()(輸出 UTC)序列化回字串，只要執行環境的系統時區
// 不是 UTC，換算回去就會少一天(這是在前端 src/utils/tradeshowCountdown.js 實測抓到的真實
// bug，不是理論疑慮，這裡照同樣的修正方式寫，避免踩同一個坑)。
export function addDaysToDateStr(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

// 明確鎖定 Asia/Taipei 時區算「今天」的日期字串，不依賴 Cloud Functions 執行環境實際的系統
// 時區(雖然預設是 UTC，但明確鎖定比依賴這個假設更保險)——休假的 startDate 是使用者在台灣
// 時區輸入的日曆日期，「今天」也應該用同一個時區判斷，兩邊基準不一致就可能提前/延後一天寄信。
export function taipeiTodayStr() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date())
}

// 純函式：從 leaves 集合裡，找出「今天」剛好是「休假開始日往前推 days 天」的休假記錄，
// 用來決定今天該不該寄提醒信、該提醒哪些人快要休假。today/days 都從外面傳入，方便測試不用
// mock 時間或 Date。
export function findLeavesStartingInDays(leaves, todayStr, days) {
  const target = addDaysToDateStr(todayStr, days)
  return leaves.filter((l) => l?.startDate === target)
}

// 休假前一週提醒信給主管：列出「N 天後即將開始休假」的同仁名單。純函式方便測試，
// 不連任何 Firebase 服務。所有欄位都來自 Firestore(使用者透過 LeavePage.jsx 表單輸入)，
// 不是程式寫死的可信資料，一律要 escapeHtml，避免同仁備註欄位被拿去注入標籤。
export function buildLeaveReminderHtml(leaves, days) {
  const rows = leaves.map((l) => {
    const range = l.startDate === l.endDate ? l.startDate : `${l.startDate} ~ ${l.endDate}`
    return `<tr style="border-bottom:1px solid #f0f0f0">
       <td style="font-family:${FONT};padding:8px 12px;font-weight:500;font-size:13px">${escapeHtml(l.personName || '')}</td>
       <td style="font-family:${FONT};padding:8px 12px;font-size:13px">${escapeHtml(l.type || '')}</td>
       <td style="font-family:${FONT};padding:8px 12px;font-size:13px;white-space:nowrap">${escapeHtml(range)}</td>
       <td style="font-family:${FONT};padding:8px 12px;color:#6b7280;font-size:13px">${escapeHtml(l.note || '')}</td>
     </tr>`
  }).join('')
  return `
  <div style="font-family:${FONT};color:#1f2937;max-width:560px;margin:auto;padding:24px">
    <div style="background:#f5f3ff;border-left:4px solid #8b5cf6;padding:14px 18px;border-radius:8px;margin-bottom:18px">
      <h2 style="font-family:${FONT};margin:0 0 4px;font-size:17px">🏖️ 休假預排提醒</h2>
      <p style="font-family:${FONT};margin:0;color:#6b7280;font-size:13px">以下同仁將於 ${days} 天後開始休假，請提前留意人力調度</p>
    </div>
    <table style="font-family:${FONT};width:100%;border-collapse:collapse;font-size:13px;border:1px solid #f0f0f0;border-radius:8px;overflow:hidden">
      <thead>
        <tr style="background:#f9fafb">
          <th style="font-family:${FONT};text-align:left;padding:8px 12px;color:#6b7280;font-size:12px">姓名</th>
          <th style="font-family:${FONT};text-align:left;padding:8px 12px;color:#6b7280;font-size:12px">假別</th>
          <th style="font-family:${FONT};text-align:left;padding:8px 12px;color:#6b7280;font-size:12px">日期</th>
          <th style="font-family:${FONT};text-align:left;padding:8px 12px;color:#6b7280;font-size:12px">備註</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <a href="${SITE}/#/leave" style="font-family:${FONT};display:inline-block;margin-top:20px;background:#8b5cf6;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:14px">查看休假預排 →</a>
    <p style="font-family:${FONT};color:#9ca3af;font-size:12px;margin-top:24px">此信由 Team Scheduler 於每天排程檢查時自動寄出。</p>
    ${LOGO_HTML}
  </div>`
}

// 每天 09:00(台灣時間)檢查是否有同仁的休假將於 7 天後開始，寄提醒信給所有啟用中的主管。
// 9:00(上班時間)而非凌晨，是因為這封信是給人看的提醒，排在上班時間寄送才容易被看到，
// 不像 cleanupOldAttachments/updateExchangeRates 那種背景維護工作，凌晨執行不影響任何人。
export const notifyUpcomingLeave = onSchedule(
  { schedule: '0 9 * * *', timeZone: 'Asia/Taipei', region: 'asia-east1', secrets: [SMTP_PASS] },
  async () => {
    const today = taipeiTodayStr()
    const snap = await db.collection('leaves').get()
    const leaves = snap.docs.map((d) => d.data())
    const targets = findLeavesStartingInDays(leaves, today, LEAVE_REMINDER_DAYS)
    if (targets.length === 0) {
      logger.info(`沒有同仁的休假將於 ${LEAVE_REMINDER_DAYS} 天後開始，略過寄信`)
      return
    }
    const managers = await getManagerEmails()
    if (managers.length === 0) {
      logger.warn('找不到任何啟用中的主管信箱，略過休假提醒信', { count: targets.length })
      return
    }
    const mailer = getMailer()
    try {
      await mailer.send({
        to: managers,
        subject: `[休假預排提醒] ${targets.length} 位同仁將於 ${LEAVE_REMINDER_DAYS} 天後開始休假`,
        html: buildLeaveReminderHtml(targets, LEAVE_REMINDER_DAYS),
      })
      logger.info('已寄休假提醒信', { to: managers, count: targets.length })
    } catch (e) {
      logger.error('休假提醒信寄送失敗', e)
      throw e
    } finally {
      await mailer.close()
    }
  }
)

// ── 外出通知：提前 3 天彙整提醒主管、前一天提醒當事人本人 ────────────────
// 兩個收件對象時間點刻意不同：主管要提早知道才能安排人力調度(跟休假預排的
// notifyUpcomingLeave 提前 7 天邏輯相同動機，只是外出改成 3 天)；當事人自己則是
// 前一天收到個人化的行程提醒即可，不需要提早 3 天(提早太多容易被忘記)。
const OUTING_MANAGER_REMINDER_DAYS = 3
const OUTING_PERSON_REMINDER_DAYS = 1

// 純函式：從 outings 集合裡找出「明天」(today + days)有登記外出的記錄。
// 跟 findLeavesStartingInDays 邏輯完全對應，只是欄位名稱是 date 不是 startDate
// （outings 一筆就是一個外出日，不像 leaves 有 startDate ~ endDate 的區間）。
export function findOutingsStartingInDays(outings, todayStr, days) {
  const target = addDaysToDateStr(todayStr, days)
  return outings.filter((o) => o?.date === target)
}

// 外出提醒信(主管版)：3 天後所有同仁的外出彙整成一張表，格式跟 buildLeaveReminderHtml
// 一致(主管一次看全部、方便安排人力調度)，姓名/日期/內容都要 escapeHtml。
export function buildOutingManagerReminderHtml(outings, days) {
  const rows = outings.map((o) => {
    const dateText = o.time ? `${o.date}　${o.time}` : (o.date || '')
    return `<tr style="border-bottom:1px solid #f0f0f0">
       <td style="font-family:${FONT};padding:8px 12px;font-weight:500;font-size:13px">${escapeHtml(o.personName || '')}</td>
       <td style="font-family:${FONT};padding:8px 12px;font-size:13px;white-space:nowrap">${escapeHtml(dateText)}</td>
       <td style="font-family:${FONT};padding:8px 12px;color:#6b7280;font-size:13px">${escapeHtml(o.note || '')}</td>
     </tr>`
  }).join('')
  return `
  <div style="font-family:${FONT};color:#1f2937;max-width:560px;margin:auto;padding:24px">
    <div style="background:#eff6ff;border-left:4px solid #3b82f6;padding:14px 18px;border-radius:8px;margin-bottom:18px">
      <h2 style="font-family:${FONT};margin:0 0 4px;font-size:17px">🚗 外出通知提醒</h2>
      <p style="font-family:${FONT};margin:0;color:#6b7280;font-size:13px">以下同仁將於 ${days} 天後外出，請提前留意人力調度</p>
    </div>
    <table style="font-family:${FONT};width:100%;border-collapse:collapse;font-size:13px;border:1px solid #f0f0f0;border-radius:8px;overflow:hidden">
      <thead>
        <tr style="background:#f9fafb">
          <th style="font-family:${FONT};text-align:left;padding:8px 12px;color:#6b7280;font-size:12px">姓名</th>
          <th style="font-family:${FONT};text-align:left;padding:8px 12px;color:#6b7280;font-size:12px">日期</th>
          <th style="font-family:${FONT};text-align:left;padding:8px 12px;color:#6b7280;font-size:12px">內容</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <a href="${SITE}/#/outings" style="font-family:${FONT};display:inline-block;margin-top:20px;background:#3b82f6;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:14px">查看外出通知 →</a>
    <p style="font-family:${FONT};color:#9ca3af;font-size:12px;margin-top:24px">此信由 Team Scheduler 於每天排程檢查時自動寄出。</p>
    ${LOGO_HTML}
  </div>`
}

// 外出前一天提醒信(當事人版)：單筆外出記錄自己的內容(姓名/日期/時間/備註)。
// 跟上面的主管版(一次列出所有人)不同，這裡一封信只講「這位同仁」的這一筆外出，
// 因為收件人是當事人本人，只需要看到自己的行程，不需要看到其他同仁的外出資訊。
export function buildOutingReminderHtml(outing, dateStr) {
  const timeText = outing.time ? ` · ${escapeHtml(outing.time)}` : ''
  return `
  <div style="font-family:${FONT};color:#1f2937;max-width:560px;margin:auto;padding:24px">
    <div style="background:#eff6ff;border-left:4px solid #3b82f6;padding:14px 18px;border-radius:8px;margin-bottom:18px">
      <h2 style="font-family:${FONT};margin:0 0 4px;font-size:17px">🚗 外出通知</h2>
      <p style="font-family:${FONT};margin:0;color:#6b7280;font-size:13px">明天（${dateStr}）有登記外出，提醒您留意行程</p>
    </div>
    <table style="font-family:${FONT};width:100%;border-collapse:collapse;font-size:13px">
      <tr>
        <td style="font-family:${FONT};padding:6px 0;color:#6b7280;width:70px;vertical-align:top">同仁</td>
        <td style="font-family:${FONT};padding:6px 0;font-weight:600">${escapeHtml(outing.personName || '')}</td>
      </tr>
      <tr>
        <td style="font-family:${FONT};padding:6px 0;color:#6b7280;vertical-align:top">日期</td>
        <td style="font-family:${FONT};padding:6px 0">${escapeHtml(dateStr)}${timeText}</td>
      </tr>
      ${outing.note ? `<tr>
        <td style="font-family:${FONT};padding:6px 0;color:#6b7280;vertical-align:top">內容</td>
        <td style="font-family:${FONT};padding:6px 0;white-space:pre-wrap">${escapeHtml(outing.note)}</td>
      </tr>` : ''}
    </table>
    <a href="${SITE}/#/outings" style="font-family:${FONT};display:inline-block;margin-top:20px;background:#3b82f6;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:14px">查看外出通知 →</a>
    <p style="font-family:${FONT};color:#9ca3af;font-size:12px;margin-top:24px">此信由 Team Scheduler 於每天排程檢查時自動寄出。</p>
    ${LOGO_HTML}
  </div>`
}

// 每天 09:00(台灣時間)寄兩種外出提醒：
// 1) 主管：3 天後所有外出彙整成一封信(提前讓主管安排人力調度)
// 2) 當事人本人：前一天各自收到自己那一筆的提醒；本人沒有登記公司信箱時
//    退回寄給主管，至少不會讓這筆外出資訊完全沒人知道。
export const notifyUpcomingOuting = onSchedule(
  { schedule: '0 9 * * *', timeZone: 'Asia/Taipei', region: 'asia-east1', secrets: [SMTP_PASS] },
  async () => {
    const today = taipeiTodayStr()
    const snap = await db.collection('outings').get()
    const outings = snap.docs.map((d) => d.data())
    const managers = await getManagerEmails()
    const mailer = getMailer()
    try {
      const managerTargets = findOutingsStartingInDays(outings, today, OUTING_MANAGER_REMINDER_DAYS)
      if (managerTargets.length === 0) {
        logger.info(`沒有同仁將於 ${OUTING_MANAGER_REMINDER_DAYS} 天後外出，略過主管提醒信`)
      } else if (managers.length === 0) {
        logger.warn('找不到任何啟用中的主管信箱，略過外出提醒信(主管)', { count: managerTargets.length })
      } else {
        await mailer.send({
          to: managers,
          subject: `[外出通知提醒] ${managerTargets.length} 位同仁將於 ${OUTING_MANAGER_REMINDER_DAYS} 天後外出`,
          html: buildOutingManagerReminderHtml(managerTargets, OUTING_MANAGER_REMINDER_DAYS),
        })
        logger.info('已寄外出提醒信(主管)', { to: managers, count: managerTargets.length })
      }

      const personTargets = findOutingsStartingInDays(outings, today, OUTING_PERSON_REMINDER_DAYS)
      if (personTargets.length === 0) {
        logger.info(`沒有同仁將於 ${OUTING_PERSON_REMINDER_DAYS} 天後外出，略過當事人提醒信`)
        return
      }
      const tomorrow = addDaysToDateStr(today, OUTING_PERSON_REMINDER_DAYS)
      let sent = 0
      for (const o of personTargets) {
        const personEmail = (o.personEmail || '').trim().toLowerCase()
        const to = personEmail ? [personEmail] : managers
        if (to.length === 0) {
          logger.warn('外出記錄沒有當事人信箱、也沒有啟用中的主管，略過寄信', { personName: o.personName })
          continue
        }
        await mailer.send({
          to,
          subject: `[外出通知] ${o.personName || '同仁'} 明天（${tomorrow}）外出`,
          html: buildOutingReminderHtml(o, tomorrow),
        })
        sent++
      }
      logger.info('已寄外出提醒信(當事人)', { count: sent, total: personTargets.length })
    } catch (e) {
      logger.error('外出提醒信寄送失敗', e)
      throw e
    } finally {
      await mailer.close()
    }
  }
)

// ── 報獎：頒獎典禮前一週提醒報獎負責人與所有主管 ─────────────────────────
// 報獎專案(projects, type='award')有「頒獎典禮日期」(ceremonyDate, yyyy-mm-dd，可選 ceremonyTime)。
// 典禮前 7 天內(含當天)還沒寄過信就寄一次；寄完把 ceremonyNotifiedFor 記成當時的典禮日期，
// 所以同一個日期只會寄一次，之後典禮日期被改掉就會自動重新排程。
// 用「7 天內」而不是「剛好 7 天」：典禮日期是在距離典禮不到一週時才補填，或某天排程沒跑成功，也不會漏寄。
const AWARD_CEREMONY_REMINDER_DAYS = 7
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function daysBetweenDateStrs(fromStr, toStr) {
  return Math.round((Date.parse(`${toStr}T00:00:00Z`) - Date.parse(`${fromStr}T00:00:00Z`)) / 86400000)
}

// 純函式：找出「典禮在今天～今天+days 天內、而且這個日期還沒通知過」的報獎專案
export function findAwardCeremoniesDue(projects, todayStr, days) {
  const limit = addDaysToDateStr(todayStr, days)
  return (projects || []).filter((p) =>
    p?.type === 'award'
    && typeof p.ceremonyDate === 'string' && DATE_RE.test(p.ceremonyDate)
    && p.ceremonyDate >= todayStr && p.ceremonyDate <= limit
    && p.ceremonyNotifiedFor !== p.ceremonyDate)
}

// 提醒信內容。所有欄位(獎項、名稱、地點、負責人姓名)都是使用者輸入，一律 escapeHtml
export function buildAwardCeremonyHtml(award, owners, daysLeft) {
  const when = award.ceremonyTime ? `${award.ceremonyDate} ${award.ceremonyTime}` : award.ceremonyDate
  const ownerNames = (owners || []).map((o) => o.name).filter(Boolean).join('、')
  const row = (label, value) => `<tr>
        <td style="font-family:${FONT};padding:6px 0;color:#6b7280;width:90px;vertical-align:top">${label}</td>
        <td style="font-family:${FONT};padding:6px 0;font-weight:500">${escapeHtml(value)}</td>
      </tr>`
  const lead = daysLeft <= 0 ? '就在今天' : `${daysLeft} 天後`
  return `
  <div style="font-family:${FONT};color:#1f2937;max-width:560px;margin:auto;padding:24px">
    <div style="background:#fffbeb;border-left:4px solid #f59e0b;padding:14px 18px;border-radius:8px;margin-bottom:18px">
      <h2 style="font-family:${FONT};margin:0 0 4px;font-size:17px">🏆 頒獎典禮提醒</h2>
      <p style="font-family:${FONT};margin:0;color:#6b7280;font-size:13px">以下報獎的頒獎典禮${lead}舉行，請提前確認出席與相關準備</p>
    </div>
    <table style="font-family:${FONT};width:100%;border-collapse:collapse;font-size:13px">
      ${row('報獎名稱', award.name || '')}
      ${award.subtype ? row('獎項', award.subtype) : ''}
      ${row('頒獎典禮', when)}
      ${award.location ? row('地點', award.location) : ''}
      ${row('報獎負責人', ownerNames || '（尚未指派）')}
    </table>
    <a href="${SITE}/#/projects/award" style="font-family:${FONT};display:inline-block;margin-top:20px;background:#f59e0b;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:14px">查看報獎專案 →</a>
    <p style="font-family:${FONT};color:#9ca3af;font-size:12px;margin-top:24px">此信由 Team Scheduler 於頒獎典禮前一週自動寄出，收件人為該報獎的負責人與所有主管。</p>
    ${LOGO_HTML}
  </div>`
}

// 報獎的負責人 = 專案指派人員(assignments)。查 people 取公司信箱；沒填信箱的略過
async function resolveAwardOwners(award) {
  const out = []
  for (const a of award.assignments || []) {
    if (!a?.personId) continue
    try {
      const snap = await db.collection('people').doc(a.personId).get()
      if (!snap.exists) continue
      const p = snap.data()
      const email = String(p.email || '').trim().toLowerCase()
      out.push({ name: p.name || '', email })
    } catch (e) {
      logger.warn('查報獎負責人失敗，略過', { personId: a.personId, e: e.message })
    }
  }
  return out
}

// 每天 09:00(台灣時間)檢查。收件人：報獎負責人(有信箱的) + 所有啟用中的主管，去重後一封信寄出。
export const notifyAwardCeremony = onSchedule(
  { schedule: '0 9 * * *', timeZone: 'Asia/Taipei', region: 'asia-east1', secrets: [SMTP_PASS] },
  async () => {
    const today = taipeiTodayStr()
    const snap = await db.collection('projects').where('type', '==', 'award').get()
    const due = findAwardCeremoniesDue(snap.docs.map((d) => ({ id: d.id, ...d.data() })), today, AWARD_CEREMONY_REMINDER_DAYS)
    if (due.length === 0) {
      logger.info(`沒有需要提醒的頒獎典禮(${AWARD_CEREMONY_REMINDER_DAYS} 天內)，略過寄信`)
      return
    }
    const managers = await getManagerEmails()
    const mailer = getMailer()
    const failures = []
    try {
      for (const award of due) {
        const owners = await resolveAwardOwners(award)
        const to = [...new Set([...owners.map((o) => o.email).filter(Boolean), ...managers])]
        if (to.length === 0) {
          logger.warn('頒獎典禮提醒：找不到任何收件人(沒有負責人信箱、也沒有主管)，略過', { id: award.id })
          continue
        }
        try {
          await mailer.send({
            to,
            subject: `[頒獎典禮提醒] ${award.name || '報獎'} — ${award.ceremonyDate}`,
            html: buildAwardCeremonyHtml(award, owners, daysBetweenDateStrs(today, award.ceremonyDate)),
          })
          await db.collection('projects').doc(award.id).update({
            ceremonyNotifiedFor: award.ceremonyDate,
            ceremonyNotifiedAt: FieldValue.serverTimestamp(),
          })
          logger.info('已寄頒獎典禮提醒信', { id: award.id, to })
        } catch (e) {
          logger.error('頒獎典禮提醒信寄送失敗', { id: award.id, e: e.message })
          failures.push(award.id)
        }
      }
    } finally {
      await mailer.close()
    }
    if (failures.length > 0) throw new Error(`頒獎典禮提醒有 ${failures.length} 封寄送失敗`)
  }
)

// ── 逾期未更新狀態提醒：週一到週五早上 8 點，提醒負責設計師與主管 ──────────────
// 「逾期未更新」= 已超過交期、狀態卻還停在「已發稿 / 設計中」(代表初稿還沒送出確認)。
// ⚠️ 這份狀態清單跟 src/utils/requestActions.js 的 OVERDUE_WATCH_STATUSES 必須一致：
// functions/ 是獨立部署單元無法共用檔案，兩邊一致，需求總表上的紅色逾期標示才會跟提醒信對得上。
const OVERDUE_WATCH_STATUSES = ['assigned', 'in_progress']
const OVERDUE_MANAGER_LOGIN = 'tselvis814@gmail.com' // Elvis 的登入帳號，逾期彙整信只寄給他

function daysOverdue(dueDate, todayStr) {
  const diff = Math.round((Date.parse(`${todayStr}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86400000)
  return Number.isFinite(diff) && diff > 0 ? diff : 0
}

// 純函式：從需求清單找出逾期未更新的案件，附上 overdueDays，逾期最久的排最前面。
// 交期當天不算逾期(隔天才算)；沒填交期、狀態不在監控範圍的一律略過。
export function findOverdueRequests(requests, todayStr) {
  return (requests || [])
    .filter((r) => r?.dueDate && OVERDUE_WATCH_STATUSES.includes(r.status))
    .map((r) => ({ ...r, overdueDays: daysOverdue(r.dueDate, todayStr) }))
    .filter((r) => r.overdueDays > 0)
    .sort((a, b) => b.overdueDays - a.overdueDays)
}

// 純函式：把逾期案件依「被指派的設計師登入 email」分組(一筆需求指派給多位設計師時，
// 每位都會在自己的清單裡看到)，沒有指派設計師的案件不會出現在任何設計師的清單。
export function groupOverdueByDesigner(items) {
  const groups = new Map()
  for (const r of items || []) {
    for (const loginEmail of r.assignedDesigners || []) {
      if (!loginEmail) continue
      if (!groups.has(loginEmail)) groups.set(loginEmail, [])
      groups.get(loginEmail).push(r)
    }
  }
  return groups
}

// 逾期提醒信。audience: 'manager' 多一欄設計師名稱(主管要看是誰逾期)；'designer' 只列自己的案件。
// 專案名稱/設計師名稱都是使用者輸入，一律 escapeHtml。
export function buildOverdueReminderHtml(items, audience = 'designer') {
  const th = (t) => `<th style="font-family:${FONT};text-align:left;padding:8px 12px;color:#6b7280;font-size:12px">${t}</th>`
  const td = (html, extra = '') => `<td style="font-family:${FONT};padding:8px 12px;font-size:13px;${extra}">${html}</td>`
  const isManager = audience === 'manager'
  const rows = items.map((r) => {
    const names = (r.assignedDesignersNames?.length ? r.assignedDesignersNames : (r.assignedDesigners || []).map((e) => String(e).split('@')[0])).join('、')
    return `<tr style="border-bottom:1px solid #f0f0f0">
      ${td(`${r.urgent ? '🔥 ' : ''}${escapeHtml(r.projectName || r.title || '')}`, 'font-weight:500')}
      ${isManager ? td(escapeHtml(names || '未指派')) : ''}
      ${td(escapeHtml(r.dueDate || ''), 'white-space:nowrap')}
      ${td(`<span style="color:#dc2626;font-weight:600">逾期 ${r.overdueDays} 天</span>`, 'white-space:nowrap')}
      ${td(escapeHtml(STATUS_LABELS[r.status] || r.status || ''), 'color:#6b7280')}
    </tr>`
  }).join('')
  const intro = isManager
    ? `共 ${items.length} 件需求已超過交期、狀態卻還沒更新，請留意設計師是否已提供初稿`
    : `你負責的 ${items.length} 件需求已超過交期、狀態卻還沒更新，請盡快送出初稿確認，或更新目前進度`
  return `
  <div style="font-family:${FONT};color:#1f2937;max-width:620px;margin:auto;padding:24px">
    <div style="background:#fef2f2;border-left:4px solid #dc2626;padding:14px 18px;border-radius:8px;margin-bottom:18px">
      <h2 style="font-family:${FONT};margin:0 0 4px;font-size:17px">⏰ 逾期未更新提醒</h2>
      <p style="font-family:${FONT};margin:0;color:#6b7280;font-size:13px">${intro}</p>
    </div>
    <table style="font-family:${FONT};width:100%;border-collapse:collapse;font-size:13px;border:1px solid #f0f0f0">
      <thead><tr style="background:#f9fafb">${th('專案')}${isManager ? th('設計師') : ''}${th('交期')}${th('逾期')}${th('目前狀態')}</tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <a href="${SITE}/#/requests" style="font-family:${FONT};display:inline-block;margin-top:20px;background:#dc2626;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-size:14px">前往需求總表 →</a>
    <p style="font-family:${FONT};color:#9ca3af;font-size:12px;margin-top:24px">此信由 Team Scheduler 於週一至週五早上 8 點自動寄出。</p>
    ${LOGO_HTML}
  </div>`
}

const STATUS_LABELS = { assigned: '已發稿', in_progress: '設計中' }

// 週一到週五 08:00(台灣時間)：主管收一封彙整信(全部逾期案件、含設計師名稱)，
// 每位負責設計師各收一封只有自己案件的信。單一設計師寄送失敗不影響其他人，跑完才統一拋錯讓排程標記失敗。
export const notifyOverdueRequests = onSchedule(
  { schedule: '0 8 * * 1-5', timeZone: 'Asia/Taipei', region: 'asia-east1', secrets: [SMTP_PASS] },
  async () => {
    const today = taipeiTodayStr()
    const snap = await db.collection('requests').where('status', 'in', OVERDUE_WATCH_STATUSES).get()
    const items = findOverdueRequests(snap.docs.map((d) => ({ id: d.id, ...d.data() })), today)
    if (items.length === 0) {
      logger.info('沒有逾期未更新狀態的需求，略過寄信')
      return
    }
    const mailer = getMailer()
    const failures = []
    try {
      // 主管彙整信只寄給 Elvis 一人(使用者指定)，不是所有主管；用登入帳號解析成通知信箱
      try {
        const to = await resolveNotifyEmail(OVERDUE_MANAGER_LOGIN)
        await mailer.send({
          to,
          subject: `[逾期未更新提醒] ${items.length} 件需求已超過交期`,
          html: buildOverdueReminderHtml(items, 'manager'),
        })
        logger.info('已寄逾期提醒信(主管)', { to, count: items.length })
      } catch (e) { logger.error('逾期提醒信(主管)寄送失敗', e); failures.push('manager') }
      for (const [loginEmail, list] of groupOverdueByDesigner(items)) {
        try {
          const to = await resolveNotifyEmail(loginEmail)
          await mailer.send({
            to,
            subject: `[逾期未更新提醒] 你有 ${list.length} 件需求已超過交期`,
            html: buildOverdueReminderHtml(list, 'designer'),
          })
          logger.info('已寄逾期提醒信(設計師)', { to, count: list.length })
        } catch (e) { logger.error('逾期提醒信(設計師)寄送失敗', { loginEmail, e: e.message }); failures.push(loginEmail) }
      }
    } finally {
      await mailer.close()
    }
    if (failures.length > 0) throw new Error(`逾期提醒信有 ${failures.length} 封寄送失敗：${failures.join(', ')}`)
  }
)

// ── 秀展清單同步：Google Sheet 是資料來源，Firestore projects 只是唯讀鏡像 ────────
// 背景：秀展的「基本資料」(名稱/日期/地點/預算…) 改由 Google Sheet 維護，不想要使用者
// 同時在 App 跟 Sheet 兩邊輸入。但「負責人與設計師指派」(assignments)明確留在 Firebase，
// 這裡的同步邏輯絕對不能覆蓋掉 assignments，見下方 syncTradeshowsFromSheet 的 merge 寫法。
//
// Sheet 目前是「有連結就能看」的公開權限，不需要 service account／OAuth，直接用
// Google Sheets 的 gviz CSV 匯出端點抓資料即可。

const TRADESHOW_SHEET_ID = '1AwarIPqHyzilc-U1gjtg8rAfJ-MwrwyZmQ2PGV-InhQ'

// 跟 src/utils/officeCurrency.js 的 OFFICE_CURRENCY 內容必須保持一致，兩邊改動要同步——
// functions/ 是獨立部署單元(Firebase 部署時只會打包 functions/ 目錄本身)，不能 import
// 專案根目錄 src/ 底下的檔案，只能各自維護一份。
const OFFICE_CURRENCY = {
  TW: 'TWD', HQ: 'TWD',
  US: 'USD', GM: 'EUR', NL: 'EUR', UK: 'GBP', JP: 'JPY', KR: 'KRW',
  BJ: 'CNY', SH: 'CNY', SZ: 'CNY',
}

function tradeshowSheetCsvUrl(tabName) {
  return `https://docs.google.com/spreadsheets/d/${TRADESHOW_SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tabName)}`
}

// 手刻一個小型、正確處理引號/跳脫/欄位內換行的 CSV parser(不引入新的 npm 依賴)。
// Google Sheets 匯出的 CSV 表頭本身就是多行(儲存格內有換行、用雙引號包住)，一般
// `.split(',')`/`.split('\n')` 的簡化寫法會在表頭那一行就整個解析錯亂，這裡用真正逐字元
// 掃描、追蹤是否在引號內來判斷:在引號內的逗號/換行都是欄位內容的一部分，不是分隔符。
export function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++ } // 引號內的 "" 是跳脫過的單一 "
        else inQuotes = false
      } else {
        field += c
      }
    } else if (c === '"') {
      inQuotes = true
    } else if (c === ',') {
      row.push(field); field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++ // CRLF 當一個換行處理，不要多算一列空白
      row.push(field); field = ''
      rows.push(row); row = []
    } else {
      field += c
    }
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row) } // 收尾(最後一行沒有結尾換行)
  return rows.filter((r) => r.length > 1 || r[0] !== '') // 過濾掉整列都是空字串的空白列
}

// Google Sheets 的 gviz CSV 端點對「不存在的分頁名稱」不會回傳錯誤，而是靜默 fallback
// 回傳試算表裡第一個分頁的內容(已用 curl 對正式 Sheet 實測證實，不是理論疑慮)——如果不擋
// 這一層，未來年份的分頁還沒建立時，會把完全無關的分頁(例如「秀展數量與目標」)內容誤判成
// 秀展資料寫進 Firestore。用「表頭第二欄是不是 'Status'、第三欄是不是 'Date'」當防線，
// 不符合就整個分頁跳過，不處理任何一列。
export function looksLikeTradeshowHeader(headerRow) {
  return headerRow?.[1]?.trim() === 'Status' && headerRow?.[2]?.trim() === 'Date'
}

// 把 Sheet 裡 "1/11~1/13"(或 "10/1-10/2"、全形"～")這種「月/日~月/日」格式 + 分頁對應的
// 西元年，轉成 { startDate, endDate } 這組 ISO 日期字串。已對正式 Sheet 實測過真實資料，
// 分隔符同時存在 "~" 跟 "-" 兩種寫法，都要接受。沒有範圍(單一 "M/D")時，起訖日相同。
// 結束月份比起始月份小 → 判定跨年(例如 12/30~1/2)，結束日期算在下一年。
export function parseSheetDateRange(raw, year) {
  const cleaned = String(raw ?? '').trim().replace(/～/g, '~').replace(/\s+/g, '')
  if (!cleaned) return null
  const sep = cleaned.includes('~') ? '~' : (cleaned.includes('-') ? '-' : null)
  const [startPart, endPart] = sep ? cleaned.split(sep) : [cleaned, undefined]
  const start = parseMonthDay(startPart, year)
  if (!start) return null
  if (!endPart) return { startDate: start, endDate: start }
  const startMonth = parseInt(start.slice(5, 7), 10)
  // 結束日只寫「日」沒有「月」的簡寫(例如 "4/23~24"、"5/13-15" 代表 5/13~5/15)，
  // 沿用起始月份——正式 Sheet 的 2025 分頁有實際案例，不是理論上的格式。
  const endMD = /^\d{1,2}$/.test(endPart) ? `${startMonth}/${endPart}` : endPart
  let end = parseMonthDay(endMD, year)
  if (!end) return null
  if (parseInt(end.slice(5, 7), 10) < startMonth) end = parseMonthDay(endMD, year + 1)
  return { startDate: start, endDate: end }
}

// Sheet 上日期還沒確定時會寫「11月待定」「7月待定」(只知道月份)。不能直接略過，否則這場提案通過的秀展
// 永遠進不了網站。處理方式：起日放該月 1 日、迄日放該月最後一天(這樣「結束日期」判斷、月份分布圖都會把它
// 算在那個月，整個月都還沒結束)，並標 dateTbd:true，畫面上顯示「11月待定」而不是假的日期。日期確定後
// Sheet 改成正常的「月/日」，下次同步 dateTbd 會被寫回 false。
export function parseTbdMonth(raw, year) {
  const m = String(raw ?? '').trim().replace(/\s+/g, '').match(/^(\d{1,2})月(?:待定|未定|tbd|tbc)?$/i)
  if (!m) return null
  const month = parseInt(m[1], 10)
  if (month < 1 || month > 12) return null
  const pad = (n) => String(n).padStart(2, '0')
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return { startDate: `${year}-${pad(month)}-01`, endDate: `${year}-${pad(month)}-${pad(lastDay)}`, dateTbd: true }
}

function parseMonthDay(mdStr, year) {
  const m = String(mdStr ?? '').match(/^(\d{1,2})\/(\d{1,2})$/)
  if (!m) return null
  const month = parseInt(m[1], 10)
  const day = parseInt(m[2], 10)
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

// 多行儲存格清乾淨成單行顯示用文字(Sheet 裡地點/Show Type 欄位偶爾會有欄位內換行，
// 例如 "Shanghai, \nChina")，全形/半形都清掉多餘空白。
function cleanCell(v) {
  return String(v ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim()
}

function parseSheetNumber(v) {
  const n = parseFloat(String(v ?? '').replace(/,/g, ''))
  return Number.isFinite(n) ? n : undefined
}

// Sheet 一列(cells，已經過 parseCsv 拆好的字串陣列)轉成要 upsert 進 Firestore `projects`
// 的資料物件；欄位對應跟位置都以 functions/index.js 之外、src/components/TradeshowEditModal.jsx
// 現有的 project schema 為準(name/type/status/startDate/endDate/location/showType/office/
// year/boothFormat/boothDimensions/boothSqm/currency/rentLocal/rentUSD/decorLocal/decorUSD/
// prLocal/prUSD/visitors/exhibitors)，讓 App 既有頁面完全不用改就能讀到這份資料。
// 刻意不包含 assignments/artworkDone/boothSize —— 這些是 App 內手動維護的欄位，同步邏輯
// 只能新增/更新「Sheet 有提供」的欄位，不能覆蓋掉這些欄位(見呼叫端的 merge 寫法)。
// 欄位順序: A 名稱 / B 狀態 / C 日期 / D office / E 地點 / F Show Type / G 攤位形式 /
// H 攤位大小 / I m² / J 攤位數量(App 沒有對應欄位，略過) / K~L 攤位租金 / M~N 裝潢費用 /
// O~P PR預算 / Q Visitors / R Exhibitor
export function mapSheetRowToProject(cells, year) {
  const [
    rawName, rawStatus, rawDate, rawOffice, rawLocation, rawShowType,
    rawBoothFormat, rawBoothDimensions, rawBoothSqm, , // 略過 J(攤位數量)
    rawRentLocal, rawRentUSD, rawDecorLocal, rawDecorUSD, rawPrLocal, rawPrUSD, rawVisitors, rawExhibitors,
  ] = cells
  const name = cleanCell(rawName)
  if (!name) return null
  const exact = parseSheetDateRange(rawDate, year)
  const range = exact || parseTbdMonth(rawDate, year)
  if (!range) return null

  const office = cleanCell(rawOffice)
  const data = {
    name,
    type: 'tradeshow',
    startDate: range.startDate,
    endDate: range.endDate,
    office,
    location: cleanCell(rawLocation),
    showType: cleanCell(rawShowType),
    boothFormat: cleanCell(rawBoothFormat),
    boothDimensions: cleanCell(rawBoothDimensions),
    year,
    dateTbd: !!range.dateTbd, // 「N月待定」才是 true；日期確定後這欄會被寫回 false
  }
  const status = cleanCell(rawStatus)
  if (status) data.status = status
  if (office && OFFICE_CURRENCY[office]) data.currency = OFFICE_CURRENCY[office]

  const numericFields = {
    boothSqm: rawBoothSqm, rentLocal: rawRentLocal, rentUSD: rawRentUSD,
    decorLocal: rawDecorLocal, decorUSD: rawDecorUSD, prLocal: rawPrLocal, prUSD: rawPrUSD,
    visitors: rawVisitors, exhibitors: rawExhibitors,
  }
  for (const [key, raw] of Object.entries(numericFields)) {
    const n = parseSheetNumber(raw)
    if (n !== undefined) data[key] = n
  }
  return data
}

// 「網站有、但 Sheet 已經沒有」的秀展：Sheet 上改了名稱、或整列刪掉後，網站上舊的那筆會一直留著
// (同步只新增與更新、不刪除，避免誤刪還掛著負責人指派的資料)，結果「已報名場次」比 Sheet 多。
// 這裡用跟同步一樣的比對方式(名稱完全相同)找出這些舊資料，同步時標上 sheetMissing，
// 畫面上就能看到哪一場、請主管決定刪除或保留。純函式：docs 是該年度的秀展文件(含 id)，sheetNames 是 Sheet 該分頁的名稱集合。
// 同一個分頁裡有「名稱相同」的多列時(見 duplicateNameSet)，名稱還在 Sheet 上不代表這份文件還有對應的列：
// 傳入 dupNames 與 touchedIds(這一輪被更新或新增的文件 id)，同名卻沒被任何列對到的舊文件也算孤兒。
export function findSheetOrphans(docs, sheetNames, { dupNames, touchedIds } = {}) {
  return (docs || []).filter((d) => d && typeof d.name === 'string'
    && (!sheetNames.has(d.name) || (!!dupNames && dupNames.has(d.name) && !!touchedIds && !touchedIds.has(d.id))))
}

// ── 同名的多列 ──────────────────────────────────────────────────────────────
// 同一個展在不同城市各辦一場時，Sheet 同一個分頁會有「名稱相同、日期不同」的兩列(例如 Advanced Engineering (AES)
// 在 Ghent 5/26 與 Birmingham 11/3)。原本只用名稱對應文件，兩列會對到同一份文件、後面那列把前面那列蓋掉，網站只剩一場。
// 現在：名稱在分頁裡唯一 → 照舊用名稱對應；名稱重複 → 名稱加「開始日期」一起對應，對不到就新增一筆。
export function duplicateNameSet(parsedRows) {
  const seen = new Set()
  const dup = new Set()
  for (const d of parsedRows || []) {
    if (!d) continue
    if (seen.has(d.name)) dup.add(d.name)
    else seen.add(d.name)
  }
  return dup
}

// 這一列對應網站上的哪一份既有文件(只看名稱完全相同的)。找不到回傳 null(= 新增或辨識改名)。
// claimedIds：這一輪已經被別列對到的文件 id，不會重複認領。
export function pickExistingDoc(data, yearDocs, dupNames, claimedIds = new Set()) {
  const same = (yearDocs || []).filter((d) => d && d.name === data.name && !claimedIds.has(d.id))
  if (!dupNames || !dupNames.has(data.name)) return same[0] || null
  return same.find((d) => d.startDate === data.startDate) || null
}

// ── 改名辨識 ──────────────────────────────────────────────────────────────────
// 背景：同步原本只看「名稱完全相同」。Sheet 上把名稱改掉(例如 Factory Innovation Week [Feb] 2027 → Factory Innovation Week 2027)，
// 就會新增一筆新的、舊名稱那筆留在網站(還掛著負責人指派，卻被標成 sheetMissing 仍算進場數)。
// 現在：找不到同名的時候，若網站上有「名稱已經不在 Sheet 上」、同年、同起訖日期、分公司沒衝突、名稱互相包含或只差年份/不可見字元，
// 而且只有唯一一筆符合，就視為同一場：直接更新那一筆(改成新名稱)，指派等 App 專屬欄位原封不動。
// 多筆符合、日期待定、日期不同都不辨識(照舊新增)，寧可多一筆也不要誤併。
// 名稱整理規則跟前端 src/utils/duplicateShows.js 的 nameKey 一致(兩邊是獨立部署單元，無法共用檔案)。
const INVISIBLE_NAME_CHARS = new RegExp(`[${String.fromCharCode(0xAD)}${String.fromCharCode(0x200B)}-${String.fromCharCode(0x200F)}${String.fromCharCode(0x202A)}-${String.fromCharCode(0x202E)}${String.fromCharCode(0x2060)}-${String.fromCharCode(0x206F)}${String.fromCharCode(0xFEFF)}]`, 'g')
export function showNameKey(name) {
  return String(name ?? '').normalize('NFKC').replace(INVISIBLE_NAME_CHARS, '').replace(/\s+/g, ' ').trim().toLowerCase()
    .replace(/\b(19|20)\d{2}\b/g, ' ').replace(/\s+/g, ' ')
    .replace(/^[\s\-–—_:：,，.、/]+|[\s\-–—_:：,，.、/]+$/g, '').trim()
}

// data：Sheet 這一列轉出來的資料；yearDocs：該年度網站上的秀展文件(含 id)；sheetNames：Sheet 該分頁所有名稱；
// claimedIds：這一輪已經被別列認走的文件 id。回傳唯一符合的舊文件，沒有或不確定回傳 null。
export function findRenameCandidate(data, yearDocs, sheetNames, claimedIds = new Set()) {
  if (!data || data.dateTbd || !data.startDate || !data.endDate) return null
  const key = showNameKey(data.name)
  if (key.length < 4) return null
  const hits = (yearDocs || []).filter((d) => {
    if (!d || typeof d.name !== 'string' || claimedIds.has(d.id) || sheetNames.has(d.name) || d.dateTbd) return false
    if (d.startDate !== data.startDate || d.endDate !== data.endDate) return false
    if (d.office && data.office && d.office !== data.office) return false
    const k = showNameKey(d.name)
    return k.length >= 4 && (k === key || k.includes(key) || key.includes(k))
  })
  return hits.length === 1 ? hits[0] : null
}

// 每 30 分鐘同步一次 Google Sheet 的秀展清單(使用者說 Sheet 會一直更新，希望不用等太久)。
// 每個分頁(年份)各自獨立處理，單一分頁失敗(讀取異常、表頭不符預期)只跳過那一頁，
// 不會讓其他年份的同步跟著失敗。
//
// 比對既有 Firestore 文件用「type + year + name 完全相同」——不是自建一個 deterministic id，
// 這樣不管這筆秀展原本是手動在 App 建立、還是先前同步建立的，只要名稱與 Sheet 一致就會更新
// 同一份文件，不會產生重複的秀展。Sheet 上改了秀展名稱時，會用 findRenameCandidate 認出「同一場改名」(同年、同起訖日期、
// 名稱相近、只有唯一一筆)並沿用原本那一筆；認不出來的才當成新的一筆，舊的那筆會留著不再更新(不自動刪除，避免誤刪資料)。
//
// 每筆更新一律用 { merge: true }，只寫入 Sheet 有提供的欄位，assignments/artworkDone/
// boothSize 等 App 專屬欄位完全不會被這裡的寫入動到。
export const syncTradeshowsFromSheet = onSchedule(
  { schedule: '*/30 * * * *', timeZone: 'Asia/Taipei', region: 'asia-east1' },
  async () => {
    const currentYear = Number(taipeiTodayStr().slice(0, 4)) // 年度以台北時間為準(跨年夜 UTC 與台北差一天)
    const years = [currentYear - 1, currentYear, currentYear + 1]
    let created = 0, updated = 0, skippedRows = 0

    for (const year of years) {
      const tabName = `TS Attend ${year}`
      let csvText
      try {
        const res = await fetch(tradeshowSheetCsvUrl(tabName))
        if (!res.ok) {
          logger.warn(`秀展 Sheet 分頁讀取失敗：${tabName}`, { status: res.status })
          continue
        }
        csvText = await res.text()
      } catch (e) {
        logger.warn(`秀展 Sheet 分頁讀取發生例外：${tabName}`, e.message)
        continue
      }

      const rows = parseCsv(csvText)
      if (!looksLikeTradeshowHeader(rows[0])) {
        logger.warn(`秀展 Sheet 分頁「${tabName}」表頭不符預期(可能該年份分頁還不存在)，整頁跳過`)
        continue
      }

      // 先把整頁解析完：sheetNames 是這個分頁(年份)在 Sheet 上的所有秀展名稱，用來找出網站上多出來的舊資料，也用來辨識改名
      const parsedRows = rows.slice(1).map((cells) => mapSheetRowToProject(cells, year))
      const sheetNames = new Set(parsedRows.filter(Boolean).map((d) => d.name))
      let yearDocs = []
      try {
        const yearSnap = await db.collection('projects').where('type', '==', 'tradeshow').where('year', '==', year).get()
        yearDocs = yearSnap.docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data() }))
      } catch (e) {
        // 讀不到既有資料就沒辦法判斷哪些已經存在，硬寫會重複新增，所以這一頁這一輪整個略過，下一輪再試
        logger.warn(`秀展「${tabName}」讀取既有資料失敗，這一輪略過這一頁(不寫入)`, e.message)
        continue
      }
      const dupNames = duplicateNameSet(parsedRows) // Sheet 這一頁名稱重複的列(同一個展在不同城市各辦一場)
      const claimedIds = new Set() // 這一輪已經對應到(更新或新增)的文件 id
      for (const data of parsedRows) {
        if (!data) { skippedRows++; continue }
        try {
          const existing = pickExistingDoc(data, yearDocs, dupNames, claimedIds)
          if (existing) {
            claimedIds.add(existing.id)
            await existing.ref.set(data, { merge: true })
            updated++
          } else {
            const renamed = findRenameCandidate(data, yearDocs, sheetNames, claimedIds)
            if (renamed) {
              claimedIds.add(renamed.id)
              await renamed.ref.set(data, { merge: true })
              logger.info('秀展同步：Sheet 上改了名稱，沿用原本那一筆(保留指派)', { id: renamed.id, from: renamed.name, to: data.name })
              updated++
              continue
            }
            const addedRef = await db.collection('projects').add({
              ...data,
              assignments: [],
              status: data.status || '提案通過',
              source: 'google-sheet',
              createdAt: new Date().toISOString(),
            })
            claimedIds.add(addedRef.id)
            created++
          }
        } catch (e) {
          logger.error(`秀展同步寫入失敗：${data.name}`, e.message)
        }
      }

      // 標記「網站有、Sheet 已經沒有」的舊資料(只標記、不刪除)。Sheet 這一頁一筆都沒解析出來(抓取異常、
      // 表頭錯亂)時整段略過，避免把全部資料都誤標成已移除；Sheet 補回來之後下一輪會自動取消標記。
      if (sheetNames.size > 0) {
        try {
          const snap = await db.collection('projects').where('type', '==', 'tradeshow').where('year', '==', year).get()
          const yearDocs = snap.docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data() }))
          const orphanIds = new Set(findSheetOrphans(yearDocs, sheetNames, { dupNames, touchedIds: claimedIds }).map((d) => d.id))
          for (const d of yearDocs) {
            const isOrphan = orphanIds.has(d.id)
            if (isOrphan !== !!d.sheetMissing) await d.ref.set({ sheetMissing: isOrphan }, { merge: true })
          }
          if (orphanIds.size > 0) {
            logger.warn(`秀展：網站上有、但 Google Sheet「${tabName}」已經沒有的場次`, {
              count: orphanIds.size,
              shows: yearDocs.filter((d) => orphanIds.has(d.id)).map((d) => ({ id: d.id, name: d.name, office: d.office || '', source: d.source || '(手動建立)' })),
            })
          }
        } catch (e) {
          logger.error(`秀展「${tabName}」標記 Sheet 已移除的場次失敗`, e.message)
        }
      }
    }

    logger.info('秀展 Google Sheet 同步完成', { created, updated, skippedRows })
  }
)

// ── 3D 頭像中繼 ──────────────────────────────────────────────────────────────
// 背景：3D 頭像(.glb)放在公司 server(www.transcend-info.com)，但那台 server 沒有設定 CORS，瀏覽器不讓
// 網站直接讀。這個函式代替瀏覽器去抓檔案，再從「本站自己的網址」(/avatarProxy，由 Hosting rewrite 轉進來)
// 回傳，瀏覽器看到的是同源請求，不需要 CORS。回應帶 s-maxage，Hosting 的 CDN 會快取，不是每次都回來抓。
//
// 安全：這是公開 endpoint，絕不能變成通用代理(SSRF / 被拿去抓任意網站)。所以：
//  - 只接受 AVATAR_PROXY_PREFIXES 開頭的 https 網址、.glb 結尾，不接受帳號密碼、port、#fragment、編碼過的 . / \
//  - 不跟隨轉址(redirect: 'manual')，上游不是 200 就拒絕
//  - 大小上限 15 MB(宣告的與實際讀到的都檢查)，逾時 30 秒
//  - 內容開頭必須是 glTF 魔術字元，不是 3D 模型一律拒絕(擋掉錯誤頁、HTML)
// 前端有同一份允許清單(src/utils/avatarUrl.js 的 AVATAR_PROXY_PREFIXES)，兩邊要一起改。
export const AVATAR_PROXY_PREFIXES = ['https://www.transcend-info.com/pr/download/elvis/3d/']
const AVATAR_MAX_BYTES = 15 * 1024 * 1024
const AVATAR_ALLOWED_ORIGINS = ['https://ts-mkd.web.app', 'https://transcend-design.web.app']

// → 通過回傳正規化後的網址字串，不通過回傳 null
export function isAllowedAvatarUrl(raw) {
  let u
  try { u = new URL(String(raw ?? '')) } catch { return null }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) return null
  if (/%2e|%2f|%5c|\\/i.test(u.pathname)) return null
  if (!/\.glb$/i.test(u.pathname)) return null
  const canonical = u.origin + u.pathname
  if (!AVATAR_PROXY_PREFIXES.some(p => canonical.startsWith(p))) return null
  return u.toString()
}

export const avatarProxy = onRequest(
  { region: 'asia-east1', timeoutSeconds: 60, memory: '512MiB' },
  async (req, res) => {
    const origin = req.get('origin')
    if (origin && AVATAR_ALLOWED_ORIGINS.includes(origin)) res.set('Access-Control-Allow-Origin', origin)
    res.set('Vary', 'Origin')
    if (req.method === 'OPTIONS') {
      res.set('Access-Control-Allow-Methods', 'GET, HEAD')
      res.set('Access-Control-Max-Age', '86400')
      return res.status(204).send('')
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).send('method not allowed')

    const target = isAllowedAvatarUrl(req.query.u)
    if (!target) return res.status(400).send('bad url')

    try {
      const upstream = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(30000) })
      if (upstream.status !== 200) {
        logger.warn('3D 頭像中繼：上游回應異常', { target, status: upstream.status })
        return res.status(502).send('upstream error')
      }
      if (Number(upstream.headers.get('content-length') || 0) > AVATAR_MAX_BYTES) return res.status(413).send('too large')

      const chunks = []
      let total = 0
      for await (const chunk of upstream.body) {
        total += chunk.length
        if (total > AVATAR_MAX_BYTES) {
          await upstream.body.cancel().catch(() => {})
          return res.status(413).send('too large')
        }
        chunks.push(chunk)
      }
      const buf = Buffer.concat(chunks)
      if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'glTF') {
        logger.warn('3D 頭像中繼：上游內容不是 glb', { target, bytes: buf.length })
        return res.status(415).send('not a glb')
      }
      res.set('Content-Type', 'model/gltf-binary')
      // s-maxage：Hosting CDN 快取一天；換模型時前端網址改 ?v= 就會是新的快取項目
      res.set('Cache-Control', 'public, max-age=3600, s-maxage=86400')
      return res.status(200).send(buf)
    } catch (e) {
      logger.warn('3D 頭像中繼失敗', { target, error: e.message })
      return res.status(502).send('upstream error')
    }
  }
)

// 附件預覽代理:提供「無 %-編碼」的乾淨網址給 Office 線上檢視器
// (Firebase 下載連結路徑含 %2F,Office viewer 會 file not found)
// 路徑格式:/previewFile/{docId}/{附件index}/{token前12碼} — 逐檔驗證,非公開整個 bucket
export const previewFile = onRequest(
  { region: 'asia-east1' },
  async (req, res) => {
    try {
      const [docId, idxStr, tok] = req.path.split('/').filter(Boolean)
      if (!docId || !idxStr || !tok) return res.status(400).send('bad request')
      // 這是公開 endpoint，先擋掉格式不對的 proxy token(不是剛好 12 個合法字元)，
      // 不接受任何長度的 prefix，避免逐字元窮舉猜出完整 token
      if (!PREVIEW_TOKEN_RE.test(tok)) return res.status(403).send('forbidden')

      const snap = await db.collection('requests').doc(docId).get()
      if (!snap.exists) return res.status(404).send('not found')
      const a = (snap.data().attachments || [])[Number(idxStr)]
      if (!a) return res.status(404).send('not found')

      // extractDownloadToken 用 URL/URLSearchParams 安全解析，malformed URL 或缺少 token 都回傳 null，
      // isValidPreviewToken 要求「完整 token 的前 12 碼」跟 tok 精確相等(不是 startsWith 前綴比對)
      const fullToken = extractDownloadToken(a.url)
      if (!isValidPreviewToken(fullToken, tok)) return res.status(403).send('forbidden')

      // 不能只信任 Firestore 存的 storagePath 字串(規則只驗證它是字串，沒驗證真的對應這個 request 的哪個檔案)，
      // 也不能對 url 直接 regex 取值後不檢查就用(malformed URL 會讓 [1] 對 undefined 取值而 500)。
      // resolveAttachmentPath 統一處理:先驗證 url 合法、storagePath(如果有)要跟 url 解出的路徑完全一致、
      // 最終路徑要精確符合 attachments/{這個 docId}/{檔名} —— 任何一關不過就直接 403，不讀 bucket。
      const path = resolveAttachmentPath(a, docId)
      if (!path) return res.status(403).send('forbidden')
      const file = bucket().file(path)
      const [exists] = await file.exists()
      if (!exists) return res.status(404).send('file gone')
      const [meta] = await file.getMetadata()
      res.set('Content-Type', meta.contentType || 'application/octet-stream')
      res.set('Cache-Control', 'public, max-age=300')
      file.createReadStream().pipe(res)
    } catch (e) {
      logger.error('previewFile 失敗', e.message)
      res.status(500).send('error')
    }
  }
)

// 每天 02:00(台灣時間)抓一次美金匯率(frankfurter.dev,免費、不需金鑰、採歐洲央行公告匯率)
// 寫入 settings/exchangeRates,前端秀展編輯視窗用來「建議換算」,不會自動覆蓋既有預算數字
export const updateExchangeRates = onSchedule(
  { schedule: '0 2 * * *', timeZone: 'Asia/Taipei', region: 'asia-east1' },
  async () => {
    const res = await fetch('https://api.frankfurter.dev/v1/latest?from=USD')
    if (!res.ok) throw new Error(`frankfurter.dev 回應失敗:${res.status}`)
    const data = await res.json()
    await db.collection('settings').doc('exchangeRates').set({
      base: 'USD',
      rates: data.rates,
      date: data.date,
      updatedAt: new Date().toISOString(),
    })
    logger.info('匯率更新完成', { date: data.date })
  }
)
