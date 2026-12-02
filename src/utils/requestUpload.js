// 提交需求時的附件上傳流程(純函式，Firebase 呼叫由呼叫端注入，方便單元測試)。
//
// 重點：uploadBytes 一成功就把這個物件記進 tracker，「早於」getDownloadURL 與後續的 Firestore 寫入。
// 這樣不管是取下載連結失敗、寫回 metadata 失敗，還是中途任何一步丟錯，tracker 裡都有這次真的寫進
// Storage 的每個物件，可以一次清乾淨(以前只清「已經拿到連結」的，漏掉 uploadBytes 成功但 getDownloadURL
// 失敗的那一個)。tracker 只會記錄「這次上傳」的物件，編輯需求時原本就有的附件完全不在裡面，不會被刪到。

import { attachmentLockState } from '../../functions/requestReview.js'

export function attachmentFolder(requestId) {
  return `attachments/${requestId}/`
}

export function createUploadTracker(requestId, deleteFn) {
  const paths = []
  const folder = attachmentFolder(requestId)
  return {
    // uploadBytes 成功後立刻呼叫
    record(path) {
      if (typeof path !== 'string' || !path.startsWith(folder) || path.slice(folder.length).includes('/')) {
        throw new Error('上傳路徑不屬於這筆需求，拒絕記錄')
      }
      if (!paths.includes(path)) paths.push(path)
    },
    get paths() { return [...paths] },
    // 清掉這次上傳的所有物件；單一檔案刪除失敗不會中斷其他檔案。→ { failed: [{ path, error }] }
    async cleanup() {
      const failed = []
      await Promise.all(paths.map(async (path) => {
        try { await deleteFn(path) } catch (error) { failed.push({ path, error }) }
      }))
      paths.length = 0
      return { failed }
    },
  }
}

// 依序上傳。storageApi：{ upload(path, file), getUrl(path) }；makePath(file, index) → 儲存路徑。
// 回傳要寫進 Firestore 的附件 metadata。失敗時直接丟錯，由呼叫端統一 tracker.cleanup()。
export async function uploadAttachments({ files, makePath, storageApi, tracker, onProgress }) {
  const uploaded = []
  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    onProgress?.(i, file)
    const storagePath = makePath(file, i)
    await storageApi.upload(storagePath, file)
    tracker.record(storagePath)
    const url = await storageApi.getUrl(storagePath)
    uploaded.push({ name: file.name, url, size: file.size, storagePath })
  }
  return uploaded
}

// ── 儲存檔名 ───────────────────────────────────────────────────────────────
// 儲存檔名一律轉成安全 ASCII(Office 線上檢視器對空格/中文等 %-編碼字元會 file not found)，顯示名稱仍保留原檔名。
// 後綴 = 時間 + 序號 + 隨機碼：兩個分頁同時對同一筆需求上傳同名檔案時不會寫到同一個物件——
// 否則 uploadBytes 會互相覆蓋，其中一個分頁失敗回滾時還會把另一個分頁的檔案刪掉。
// 檔名主體限制 120 字，加上後綴與副檔名仍在 Storage 規則的 200 字上限內。
function defaultRandom() {
  const c = globalThis.crypto
  if (c?.getRandomValues) {
    const a = new Uint32Array(1)
    c.getRandomValues(a)
    return a[0].toString(36).padStart(6, '0').slice(-6)
  }
  return Math.floor(Math.random() * 36 ** 6).toString(36).padStart(6, '0')
}

export function safeStorageFileName(name, idx, { now = Date.now(), random = defaultRandom } = {}) {
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 20) : ''
  const safe = base.normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 120)
  return `${safe || 'file'}-${now.toString(36)}${idx}-${random()}${ext}`
}

// ── 新需求的送出流程 ────────────────────────────────────────────────────────
// 建立需求(pendingAttachments = 要上傳的檔數，附件存好之前主管/代理人不能審核；附件清單一定是空的) → 上傳 → 呼叫可信後端完成回填。
// Firebase 呼叫全部由呼叫端注入，所以失敗路徑可以單元測試。
//
// 客戶端不再自己回填附件、解除審核鎖，也不再自己刪檔案或刪需求：
//   complete(id, uploaded)  callable completeRequestAttachments —— 後端驗證筆數、路徑、Storage 物件，複製成客戶端寫不到的複本後才引用並解鎖
//   cancel(id)              callable cancelRequestUpload —— 後端在交易裡先取得取消權(之後的回填一律被拒)，再清理這次上傳的物件，
//                           最後刪除需求；清理失敗時需求保留為「取消中」，再呼叫一次就會繼續
//   confirm(id, paths)      callable confirmRequestSubmission —— 完成的回應遺失、主管已經核准而取消被拒時，確認「這次提交」是否真的完成
// 任何一步失敗就呼叫 cancel。回傳：
//   { ok: true, id }                         成功
//   { ok: true, id, recovered: true }        完成其實成功了(回應遺失)，經 confirm 確認是同一次提交、附件確實由後端完成，才視為成功
//   { ok: false, error, leftover }           失敗；leftover = { id, storagePaths } 是取消也失敗(例如清理中斷)而留下的需求，
//                                            呼叫端要記住，下一次送出前先用 resolveUnfinished 處理，不會產生重複需求
//   { ok: false, error, unresolvedRequestId } 取消被拒(已完成或已審核)但無法確認是這次提交完成的：不當成功、不重複建立，請使用者到「我的需求」查看
//   cleanupIncomplete: true                   (與 leftover 一起出現)取消沒有完成清理：暫時性失敗(cleanup-incomplete)可以重試，
//                                              有檔案複本需人工確認(cleanup-manual，cleanupManual: true)則需求與複本都保留，**不是已取消**，也不會自動建立另一筆
// 不會把 not-pending、not-found、permission-denied、逾時當成成功：只有 confirm 明確回報 completed 才算。
export async function submitNewRequest({ fileCount, createRequest, makeTracker, uploadAll, complete, cancel, confirm }) {
  let id = null
  let storagePaths = null
  try {
    id = await createRequest(fileCount)
    if (fileCount > 0) {
      const uploaded = await uploadAll(id, makeTracker(id))
      storagePaths = uploaded.map((u) => u.storagePath) // 先記下，之後 complete 就算回應遺失，也能用它確認
      await complete(id, uploaded)
    }
    return { ok: true, id }
  } catch (error) {
    if (!id) return { ok: false, error, leftover: null }
    const r = await resolveUnfinished({ id, storagePaths, cancel, confirm })
    if (r.state === 'completed') return { ok: true, id, recovered: true }
    if (r.state === 'cancelled' || r.state === 'gone') return { ok: false, error, leftover: null }
    if (r.state === 'unconfirmed') return { ok: false, error, leftover: null, unresolvedRequestId: id, cancelError: r.error }
    const cleanup = cleanupFlags(r.error)
    return { ok: false, error, leftover: { id, storagePaths }, cancelError: r.error, ...cleanup }
  }
}

// 取消的錯誤是不是「清理未完成」：cleanup-incomplete(暫時性，可重試)或 cleanup-manual(有檔案複本需人工確認)
function cleanupFlags(cancelError) {
  const code = cancelError?.details?.code
  if (code === 'cleanup-manual') return { cleanupIncomplete: true, cleanupManual: true }
  if (code === 'cleanup-incomplete') return { cleanupIncomplete: true }
  return {}
}

// 處理一筆沒做完的提交(失敗後的收尾，或下一次送出前處理上次留下的)：先請後端取消；取消被拒時用 confirm 確認這次提交是不是其實已經完成。
//   'cancelled'   已取消、檔案與需求都清掉
//   'completed'   這次提交其實已經完成(confirm 確認過同一次提交)
//   'gone'        需求已經不存在(不算成功，也不算還有東西留著)
//   'unconfirmed' 取消被拒(已完成或已審核)，但無法確認是這次提交完成的
//   'failed'      取消失敗(清理中斷、網路…)，需求還在，之後可以重試
//   'manual'      取消沒有完成：有檔案複本需要人工確認(cleanup-manual)，需求與複本都保留，**不是已取消**，重試也不會自己好
export async function resolveUnfinished({ id, storagePaths, cancel, confirm }) {
  try {
    await cancel(id)
    return { state: 'cancelled' }
  } catch (error) {
    if (String(error?.code || '').endsWith('not-found')) return { state: 'gone', error }
    const code = error?.details?.code
    if (code === 'already-completed' || code === 'not-pending') {
      if (!storagePaths || storagePaths.length === 0) return { state: 'unconfirmed', error }
      try {
        const r = await confirm(id, storagePaths)
        if (r?.state === 'completed') return { state: 'completed', status: r.status }
        return { state: 'unconfirmed', error }
      } catch (confirmError) {
        return { state: 'unconfirmed', error, confirmError }
      }
    }
    if (code === 'cleanup-manual') return { state: 'manual', error }
    return { state: 'failed', error }
  }
}

// 後端 callable 的錯誤 → 使用者看得懂的訊息
export function describeUploadError(err) {
  const code = err?.details?.code
  if (code === 'already-completed') return '這筆需求的附件其實已經上傳完成，請重新整理頁面。'
  if (code === 'cleanup-manual') return '附件清理未完成：有檔案複本需要人工確認。系統已保留這筆需求與檔案，沒有取消、也沒有刪除。請不要重新送出，並通知主管或工程人員處理；處理完成後再按一次取消。'
  if (code === 'cleanup-incomplete') return '附件檔案暫時清不乾淨，需求已先保留在「取消中」。請稍後再按一次，系統會從中斷的地方繼續清理。'
  if (code === 'cancelled') return '這筆需求的上傳已經被取消，無法再完成。'
  if (code === 'not-pending') return '這筆需求已經被審核，不能取消或編輯。'
  if (code === 'attachments-changed') return '這筆需求的附件在你編輯期間被另一個視窗改過了，請重新整理頁面後再編輯。'
  if (code === 'attachments-pending') return '這筆需求的附件還沒處理完成，暫時不能編輯。'
  if (code === 'too-many') return '附件最多 10 個。'
  if (code === 'invalid-flag' || code === 'invalid-state') return '這筆需求的附件狀態異常，請通知主管處理。'
  if (code === 'object-changed') return '上傳的檔案在驗證期間被更換了，請重新上傳。'
  if (code === 'missing-object' || code === 'unlisted-objects' || code === 'count-mismatch' || code === 'invalid-object-size') return '上傳的檔案與清單不一致，請重新送出。'
  return err?.message || String(err?.code || '操作失敗，請稍後再試')
}

// ── 附件沒上傳完的需求(pendingAttachments)在畫面上的狀態 ──────────────────────
// 狀態判斷與後端、Firestore 規則同一套(attachmentLockState)：
//   'none'       沒有鎖(沒有欄位的舊資料，或剛好是 0)
//   'uploading'  上傳中，且建立不到 10 分鐘
//   'stale'      上傳中，但超過 10 分鐘仍沒存完 —— 通常是上傳到一半關了分頁/斷線。
//   'cancelling' 已取消、檔案清理進行中或失敗待重試
//   'invalid'    旗標異常(任何操作都不放行)
// 10 分鐘只是畫面提醒與「顯示取消按鈕」的資格，**不是**上傳已停止的證據：真正阻止後續回填的是後端取消時取得的取消權，
// 所以就算另一個分頁還在上傳，取消也不會留下指向已刪檔案的需求(那個分頁的回填會被拒)。
// 取消卡在「有檔案複本需人工確認」：後端記在 cleanupProtectedPaths，畫面要明確顯示「清理未完成」
export const cleanupNeedsManual = (request) => Array.isArray(request?.cleanupProtectedPaths) && request.cleanupProtectedPaths.length > 0

export const STALE_UPLOAD_MS = 10 * 60 * 1000
export function pendingUploadState(request, nowMs) {
  const state = attachmentLockState(request)
  if (state === 'settled') return 'none'
  if (state === 'cancelling') return 'cancelling'
  if (state === 'invalid') return 'invalid'
  const created = typeof request?.createdAt?.toMillis === 'function' ? request.createdAt.toMillis() : NaN
  if (!Number.isFinite(created)) return 'uploading' // 本機剛寫入、伺服器時間還沒回來
  return nowMs - created > STALE_UPLOAD_MS ? 'stale' : 'uploading'
}
