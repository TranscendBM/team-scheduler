import { describe, it, expect, vi } from 'vitest'
import { createUploadTracker, uploadAttachments, attachmentFolder } from '../../src/utils/requestUpload'

const file = (name, size = 10) => ({ name, size })
const makePath = (id) => (f, i) => `attachments/${id}/${i}-${f.name}`

// 模擬 Storage：記錄寫入與刪除，並可指定哪一步失敗
function fakeStorage({ failUploadAt = null, failUrlAt = null, failDelete = [] } = {}) {
  const objects = new Set(['attachments/req1/ORIGINAL.pdf']) // 編輯時原本就有的附件
  let uploads = 0
  let urls = 0
  return {
    objects,
    api: {
      upload: async (path) => { if (uploads++ === failUploadAt) throw new Error('upload failed'); objects.add(path) },
      getUrl: async (path) => { if (urls++ === failUrlAt) throw new Error('getDownloadURL failed'); return `https://x/${path}` },
    },
    del: async (path) => { if (failDelete.includes(path)) throw new Error('delete failed'); objects.delete(path) },
  }
}

describe('uploadAttachments + tracker', () => {
  it('全部成功：回傳附件 metadata，並且每個物件都有記錄', async () => {
    const st = fakeStorage()
    const tracker = createUploadTracker('req1', st.del)
    const out = await uploadAttachments({ files: [file('a.pdf'), file('b.png')], makePath: makePath('req1'), storageApi: st.api, tracker })
    expect(out).toEqual([
      { name: 'a.pdf', url: 'https://x/attachments/req1/0-a.pdf', size: 10, storagePath: 'attachments/req1/0-a.pdf' },
      { name: 'b.png', url: 'https://x/attachments/req1/1-b.png', size: 10, storagePath: 'attachments/req1/1-b.png' },
    ])
    expect(tracker.paths).toEqual(['attachments/req1/0-a.pdf', 'attachments/req1/1-b.png'])
  })

  it('uploadBytes 成功但 getDownloadURL 失敗：那個已寫入的物件也會被記錄並清掉(以前會漏)', async () => {
    const st = fakeStorage({ failUrlAt: 1 }) // 第 2 個檔案取連結失敗
    const tracker = createUploadTracker('req1', st.del)
    await expect(uploadAttachments({ files: [file('a.pdf'), file('b.png'), file('c.pdf')], makePath: makePath('req1'), storageApi: st.api, tracker }))
      .rejects.toThrow('getDownloadURL failed')
    expect(tracker.paths).toEqual(['attachments/req1/0-a.pdf', 'attachments/req1/1-b.png']) // b 已經寫進 Storage，必須在清單裡
    const { failed } = await tracker.cleanup()
    expect(failed).toEqual([])
    expect([...st.objects]).toEqual(['attachments/req1/ORIGINAL.pdf']) // 這次上傳的全清掉，原有附件還在
  })

  it('中途 uploadBytes 失敗：前面已上傳的清掉，沒上傳到的不會誤刪、原有附件不動', async () => {
    const st = fakeStorage({ failUploadAt: 2 })
    const tracker = createUploadTracker('req1', st.del)
    await expect(uploadAttachments({ files: [file('a.pdf'), file('b.png'), file('c.pdf')], makePath: makePath('req1'), storageApi: st.api, tracker }))
      .rejects.toThrow('upload failed')
    await tracker.cleanup()
    expect([...st.objects]).toEqual(['attachments/req1/ORIGINAL.pdf'])
  })

  it('上傳成功後「後續 Firestore 寫入」才失敗：呼叫端用 tracker 一樣清得乾淨', async () => {
    const st = fakeStorage()
    const tracker = createUploadTracker('req1', st.del)
    await uploadAttachments({ files: [file('a.pdf')], makePath: makePath('req1'), storageApi: st.api, tracker })
    // …這裡模擬 updateDoc 失敗 → 呼叫端 catch 內呼叫 cleanup
    await tracker.cleanup()
    expect([...st.objects]).toEqual(['attachments/req1/ORIGINAL.pdf'])
  })

  it('清理時某個檔案刪不掉：其他照刪、回報失敗的路徑，不會丟錯中斷', async () => {
    const st = fakeStorage({ failDelete: ['attachments/req1/0-a.pdf'] })
    const tracker = createUploadTracker('req1', st.del)
    await uploadAttachments({ files: [file('a.pdf'), file('b.png')], makePath: makePath('req1'), storageApi: st.api, tracker })
    const { failed } = await tracker.cleanup()
    expect(failed.map((f) => f.path)).toEqual(['attachments/req1/0-a.pdf'])
    expect(st.objects.has('attachments/req1/1-b.png')).toBe(false)
    expect(st.objects.has('attachments/req1/ORIGINAL.pdf')).toBe(true)
  })

  it('清理後 tracker 清空，重試時不會重複刪除上一輪的路徑', async () => {
    const st = fakeStorage()
    const del = vi.fn(st.del)
    const tracker = createUploadTracker('req1', del)
    await uploadAttachments({ files: [file('a.pdf')], makePath: makePath('req1'), storageApi: st.api, tracker })
    await tracker.cleanup()
    await tracker.cleanup()
    expect(del).toHaveBeenCalledTimes(1)
  })
})

describe('createUploadTracker 的安全限制', () => {
  it('只接受「這筆需求」資料夾底下的直接檔案，別筆需求、子目錄、空檔名都拒絕(不會刪到別人的附件)', () => {
    const t = createUploadTracker('req1', async () => {})
    expect(() => t.record('attachments/req2/a.pdf')).toThrow()
    expect(() => t.record('attachments/req1/sub/a.pdf')).toThrow()
    expect(() => t.record('branding/a.png')).toThrow()
    expect(() => t.record(undefined)).toThrow()
    t.record('attachments/req1/a.pdf')
    t.record('attachments/req1/a.pdf') // 重複記錄只算一次
    expect(t.paths).toEqual(['attachments/req1/a.pdf'])
  })
  it('attachmentFolder', () => {
    expect(attachmentFolder('abc')).toBe('attachments/abc/')
  })
})
