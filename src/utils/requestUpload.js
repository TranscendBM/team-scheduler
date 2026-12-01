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
