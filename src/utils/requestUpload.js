// 提交需求時的附件上傳流程(純函式，Firebase 呼叫由呼叫端注入，方便單元測試)。
//
// 重點：uploadBytes 一成功就把這個物件記進 tracker，「早於」getDownloadURL 與後續的 Firestore 寫入。
// 這樣不管是取下載連結失敗、寫回 metadata 失敗，還是中途任何一步丟錯，tracker 裡都有這次真的寫進
// Storage 的每個物件，可以一次清乾淨(以前只清「已經拿到連結」的，漏掉 uploadBytes 成功但 getDownloadURL
// 失敗的那一個)。tracker 只會記錄「這次上傳」的物件，編輯需求時原本就有的附件完全不在裡面，不會被刪到。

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
// 建立需求(pendingAttachments = 要上傳的檔數，附件存好之前主管/代理人不能審核)→ 上傳 → 把 metadata 寫回並歸零。
// Firebase 呼叫全部由呼叫端注入，所以失敗路徑可以單元測試，也可以用同一份流程接 Emulator 做整合測試。
//
// 任何一步失敗的收尾順序很重要：先清 Storage、再刪需求文件——storage.rules 的刪除規則要靠
// firestore.get(requests/{id}) 驗證擁有者與狀態，文件先沒了就再也刪不掉檔案。
// 回傳 { ok: true, id }，或 { ok: false, error, cleanupFailed, leftoverRequestId }：
//   cleanupFailed = 刪不掉的物件；leftoverRequestId = 需求文件也刪不掉時它的 id，
//   呼叫端要記住，下一次送出前先清它，不會產生重複需求。
export async function submitNewRequest({ fileCount, createRequest, removeRequest, makeTracker, uploadAll, settle }) {
  let id = null
  let tracker = null
  try {
    id = await createRequest(fileCount)
    tracker = makeTracker(id)
    if (fileCount > 0) {
      const uploaded = await uploadAll(id, tracker)
      await settle(id, uploaded)
    }
    return { ok: true, id }
  } catch (error) {
    let cleanupFailed = []
    let leftoverRequestId = null
    if (tracker) cleanupFailed = (await tracker.cleanup()).failed
    if (id) {
      try { await removeRequest(id) } catch { leftoverRequestId = id }
    }
    return { ok: false, error, cleanupFailed, leftoverRequestId }
  }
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

// ── 附件沒上傳完的需求(pendingAttachments > 0)在畫面上的狀態 ──────────────────────
// 'none' 沒有鎖；'uploading' 剛建立不久，可能還有分頁正在上傳；'stale' 超過一段時間仍沒存完——
// 通常是上傳到一半關了分頁/斷線，這時才開放提交人刪除這筆未完成的需求(附件欄位一定是空的，規則允許提交人刪)。
export const STALE_UPLOAD_MS = 10 * 60 * 1000
export function pendingUploadState(request, nowMs) {
  if (!(Number(request?.pendingAttachments) > 0)) return 'none'
  const created = typeof request?.createdAt?.toMillis === 'function' ? request.createdAt.toMillis() : NaN
  if (!Number.isFinite(created)) return 'uploading' // 本機剛寫入、伺服器時間還沒回來
  return nowMs - created > STALE_UPLOAD_MS ? 'stale' : 'uploading'
}
