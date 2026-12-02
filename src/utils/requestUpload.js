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
// 建立需求(pendingAttachments = 要上傳的檔數，附件存好之前主管/代理人不能審核) → 上傳 → 呼叫可信後端完成回填。
// Firebase 呼叫全部由呼叫端注入，所以失敗路徑可以單元測試。
//
// 客戶端不再自己回填附件、解除審核鎖，也不再自己刪檔案或刪需求：
//   complete(id, uploaded)  callable completeRequestAttachments —— 後端驗證筆數、路徑、Storage 物件後才寫入並解鎖
//   cancel(id)              callable cancelRequestUpload —— 後端在交易裡先取得取消權(之後的回填一律被拒)，再清理這次上傳的物件，
//                           最後刪除需求；清理失敗時需求保留為「取消中」，再呼叫一次就會繼續
// 任何一步失敗就呼叫 cancel。回傳 { ok: true, id } 或 { ok: false, error, leftoverRequestId, cancelError }：
//   leftoverRequestId = 取消也失敗時的需求 id，呼叫端要記住，下一次送出前先對它重試取消，不會產生重複需求。
// 特例：complete 的回應遺失(逾時、斷線)但後端其實已經完成，這時 cancel 會回報 already-completed，這次送出視為成功。
export async function submitNewRequest({ fileCount, createRequest, makeTracker, uploadAll, complete, cancel }) {
  let id = null
  try {
    id = await createRequest(fileCount)
    if (fileCount > 0) {
      const uploaded = await uploadAll(id, makeTracker(id))
      await complete(id, uploaded)
    }
    return { ok: true, id }
  } catch (error) {
    if (!id) return { ok: false, error, leftoverRequestId: null }
    try {
      await cancel(id)
      return { ok: false, error, leftoverRequestId: null }
    } catch (cancelError) {
      const code = cancelError?.details?.code
      if (code === 'already-completed') return { ok: true, id, recovered: true }
      if (String(cancelError?.code || '').endsWith('not-found')) return { ok: false, error, leftoverRequestId: null }
      return { ok: false, error, leftoverRequestId: id, cancelError }
    }
  }
}

// 取消/完成 callable 的錯誤 → 使用者看得懂的訊息
export function describeUploadError(err) {
  const code = err?.details?.code
  if (code === 'already-completed') return '這筆需求的附件其實已經上傳完成，請重新整理頁面。'
  if (code === 'cleanup-incomplete') return '附件檔案暫時清不乾淨，需求已先保留在「取消中」。請稍後再按一次，系統會從中斷的地方繼續清理。'
  if (code === 'cancelled') return '這筆需求的上傳已經被取消，無法再完成。'
  if (code === 'not-pending') return '這筆需求已經被審核，不能取消。'
  if (code === 'invalid-flag' || code === 'invalid-state') return '這筆需求的附件狀態異常，請通知主管處理。'
  if (code === 'missing-object' || code === 'unlisted-objects' || code === 'count-mismatch' || code === 'invalid-object-size') return '上傳的檔案與清單不一致，請重新送出。'
  return err?.message || String(err?.code || '操作失敗，請稍後再試')
}

// ── 編輯時偵測「別的視窗已經改過附件」 ────────────────────────────────────────
// 兩個分頁編輯同一筆需求時，附件清單是整份覆蓋，後存的會蓋掉先存的(先存的那個檔案變成孤兒)。
// 送出時在交易裡比對「現在雲端的附件」與「這個分頁載入時的附件」，不一樣就放棄，由呼叫端清掉自己這次上傳的檔案。
function keyOf(a) { return a?.storagePath || a?.url || a?.name || '' }
export function sameAttachments(a, b) {
  const ka = (a || []).map(keyOf).sort()
  const kb = (b || []).map(keyOf).sort()
  return ka.length === kb.length && ka.every((k, i) => k === kb[i])
}

// 在交易裡讀到需求之後呼叫：需求不見了或附件跟載入時不同就丟帶 code 的錯誤(request-missing / attachments-changed)。
export function assertAttachmentsUnchanged(currentData, expectedAttachments) {
  if (!currentData) throw Object.assign(new Error('這筆需求已經不存在'), { code: 'request-missing' })
  if (!sameAttachments(currentData.attachments, expectedAttachments)) {
    throw Object.assign(new Error('這筆需求的附件在你編輯期間被另一個視窗改過了，請重新整理頁面後再編輯'), { code: 'attachments-changed' })
  }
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
