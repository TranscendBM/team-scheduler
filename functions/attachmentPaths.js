// 附件網址/路徑的嚴格驗證(從 index.js 原樣搬出來，沒有任何 firebase 依賴)：previewFile、通知信、結案清理(requestUploads.js)共用同一套規則，
// 不複製另一份，也不會造成 index.js ↔ requestUploads.js 的循環依賴。
import { getTrustedBucket } from './bucketConfig.js'
// 「本專案的 bucket」= 伺服端可信設定(bucketConfig.js：專案 ID ↔ bucket 的核准對應)，不從附件 URL、前端參數或 Firestore 資料決定；
// 設定缺失或不一致時 getTrustedBucket 丟 StorageConfigError(不靜默退回正式 bucket)。

// 共用的附件網址解析/驗證 —— 只有「https、host 是 Firebase Storage、bucket 是本專案、
// 路徑在 attachments/ 底下」的網址才算合法，其餘一律當作無效(null)。
// 這樣可以擋掉 javascript:、data:、或指向別的 bucket/路徑的偽造網址。
// 回傳 { path, url } 或 null；path 是解碼過的 Storage 路徑，url 是正規化過的網址字串。
// 只給下面的小函式與 diagnoseAttachment 使用，外面一律透過它們取用，永遠不會有人對 malformed URL 直接 .match(...)[1] 而炸掉。
export function parseAttachmentUrl(rawUrl) {
  const trustedBucket = getTrustedBucket()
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
  if (bkt !== trustedBucket) return null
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

// 結案清理的人工確認紀錄用：這個附件為什麼通不過 resolveAttachmentPath(通過就回 null)。只描述原因，不產生任何路徑。
export function diagnoseAttachment(attachment, docId) {
  if (resolveAttachmentPath(attachment, docId)) return null
  let u
  try { u = new URL(String(attachment?.url)) } catch { return 'invalid-url' }
  if (u.protocol !== 'https:' || u.hostname !== 'firebasestorage.googleapis.com') return 'untrusted-url-host'
  const m = u.pathname.match(/^\/v0\/b\/([^/]+)\/o\/([^/]+)$/)
  if (!m) return 'invalid-url'
  if (m[1] !== getTrustedBucket()) return 'bucket-mismatch'
  const urlPath = parseAttachmentStoragePath(attachment.url)
  if (!urlPath) return 'invalid-url'
  if (attachment.storagePath !== undefined && attachment.storagePath !== urlPath) return 'url-storagepath-mismatch'
  return 'path-not-for-request'
}
