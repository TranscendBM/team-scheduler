import { describe, it, expect, vi } from 'vitest'
import {
  createUploadTracker, uploadAttachments, attachmentFolder, submitNewRequest, safeStorageFileName,
  sameAttachments, assertAttachmentsUnchanged, pendingUploadState, STALE_UPLOAD_MS,
} from '../../src/utils/requestUpload'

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

// ── submitNewRequest：建立 → 上傳 → 回填，以及各步驟失敗的收尾 ─────────────────────
// 用假的 Firestore/Storage：docs = 需求文件集合，objects = Storage 物件，log = 呼叫順序
function fakeBackend({ failUploadAt = null, failUrlAt = null, failSettle = false, failRemove = false, failDelete = [], failCreate = false } = {}) {
  const docs = new Map()
  const objects = new Set(['attachments/other/KEEP.pdf']) // 別筆需求的檔案，不管怎樣都不能被動到
  const log = []
  let n = 0
  let uploads = 0
  let urls = 0
  return {
    docs, objects, log,
    args(files, id = 'req1') {
      return {
        fileCount: files.length,
        createRequest: async (pending) => {
          if (failCreate) throw new Error('create failed')
          docs.set(id, { pendingAttachments: pending, attachments: [] }); log.push('create'); return id
        },
        removeRequest: async (rid) => { log.push('removeDoc'); if (failRemove) throw new Error('remove failed'); docs.delete(rid) },
        makeTracker: (rid) => createUploadTracker(rid, async (path) => {
          log.push('delete:' + path)
          if (failDelete.includes(path)) throw new Error('delete failed')
          objects.delete(path)
        }),
        uploadAll: (rid, tracker) => uploadAttachments({
          files, tracker, makePath: (f) => `attachments/${rid}/${f.name}-${++n}`,
          storageApi: {
            upload: async (p) => { if (uploads++ === failUploadAt) throw new Error('upload failed'); objects.add(p) },
            getUrl: async (p) => { if (urls++ === failUrlAt) throw new Error('getDownloadURL failed'); return 'https://x/' + p },
          },
        }),
        settle: async (rid, uploaded) => {
          log.push('settle')
          if (failSettle) throw new Error('settle failed')
          docs.set(rid, { pendingAttachments: 0, attachments: uploaded })
        },
      }
    },
  }
}
const mine = (b) => [...b.objects].filter((p) => p !== 'attachments/other/KEEP.pdf')

describe('submitNewRequest', () => {
  it('沒有附件：建立後直接完成，不上傳也不寫回', async () => {
    const b = fakeBackend()
    const r = await submitNewRequest(b.args([]))
    expect(r).toEqual({ ok: true, id: 'req1' })
    expect(b.docs.get('req1')).toEqual({ pendingAttachments: 0, attachments: [] })
    expect(b.log).toEqual(['create'])
  })

  it('有附件：建立時 pendingAttachments = 檔數，全部存好後歸零，附件 metadata 齊全', async () => {
    const b = fakeBackend()
    const r = await submitNewRequest(b.args([file('a.pdf'), file('b.png'), file('c.pdf')]))
    expect(r.ok).toBe(true)
    const d = b.docs.get('req1')
    expect(d.pendingAttachments).toBe(0)
    expect(d.attachments).toHaveLength(3)
    expect(mine(b)).toHaveLength(3)
  })

  it('上傳成功但取下載連結失敗：回傳失敗，已上傳(含取連結失敗的那個)的物件全清掉，半成品需求也刪掉', async () => {
    const b = fakeBackend({ failUrlAt: 1 })
    const r = await submitNewRequest(b.args([file('a.pdf'), file('b.png'), file('c.pdf')]))
    expect(r.ok).toBe(false)
    expect(r.error.message).toBe('getDownloadURL failed')
    expect(r.leftoverRequestId).toBe(null)
    expect(mine(b)).toEqual([])
    expect(b.docs.size).toBe(0)
    expect(b.objects.has('attachments/other/KEEP.pdf')).toBe(true) // 只清這次上傳的
    // 順序：先清 Storage，再刪需求文件
    expect(b.log.indexOf('removeDoc')).toBeGreaterThan(b.log.findLastIndex((x) => x.startsWith('delete:')))
  })

  it('中途 uploadBytes 失敗：前面成功的清掉，沒上傳到的不會被誤刪', async () => {
    const b = fakeBackend({ failUploadAt: 2 })
    const r = await submitNewRequest(b.args([file('a.pdf'), file('b.png'), file('c.pdf')]))
    expect(r.ok).toBe(false)
    expect(mine(b)).toEqual([])
    expect(b.log.filter((x) => x.startsWith('delete:'))).toHaveLength(2)
    expect(b.objects.has('attachments/other/KEEP.pdf')).toBe(true)
  })

  it('檔案都上傳了、回填 Firestore 失敗：物件清掉、需求刪掉(不會留下 pendingAttachments > 0 卡死的需求)', async () => {
    const b = fakeBackend({ failSettle: true })
    const r = await submitNewRequest(b.args([file('a.pdf'), file('b.png')]))
    expect(r.ok).toBe(false)
    expect(r.error.message).toBe('settle failed')
    expect(mine(b)).toEqual([])
    expect(b.docs.size).toBe(0)
  })

  it('半成品清理失敗(某個物件刪不掉)：其他照刪、回報刪不掉的路徑，需求文件仍然刪掉', async () => {
    const b = fakeBackend({ failSettle: true, failDelete: ['attachments/req1/a.pdf-1'] })
    const r = await submitNewRequest(b.args([file('a.pdf'), file('b.png')]))
    expect(r.ok).toBe(false)
    expect(r.cleanupFailed.map((f) => f.path)).toEqual(['attachments/req1/a.pdf-1'])
    expect(mine(b)).toEqual(['attachments/req1/a.pdf-1'])
    expect(b.docs.size).toBe(0)
  })

  it('連需求文件也刪不掉：回傳 leftoverRequestId，呼叫端下一次送出先清它', async () => {
    const b = fakeBackend({ failSettle: true, failRemove: true })
    const r = await submitNewRequest(b.args([file('a.pdf')]))
    expect(r.ok).toBe(false)
    expect(r.leftoverRequestId).toBe('req1')
    expect(b.docs.get('req1').pendingAttachments).toBe(1) // 仍是鎖著的，主管不能審核
    expect(mine(b)).toEqual([])
  })

  it('建立需求就失敗：沒有東西需要清，也不會去刪不存在的文件', async () => {
    const b = fakeBackend({ failCreate: true })
    const r = await submitNewRequest(b.args([file('a.pdf')]))
    expect(r.ok).toBe(false)
    expect(r.leftoverRequestId).toBe(null)
    expect(b.log).toEqual([])
  })

  it('兩個分頁同時送出(各自的需求 id、同一個 Storage)：其中一個失敗回滾，只清自己的物件，另一個不受影響', async () => {
    const shared = new Set()
    const tab = (id, failUrl) => ({
      fileCount: 1,
      createRequest: async () => id,
      removeRequest: async () => {},
      makeTracker: (rid) => createUploadTracker(rid, async (p) => { shared.delete(p) }),
      uploadAll: (rid, tracker) => uploadAttachments({
        files: [file('same.pdf')], tracker, makePath: (f) => `attachments/${rid}/${f.name}`,
        storageApi: { upload: async (p) => { shared.add(p) }, getUrl: async () => { if (failUrl) throw new Error('getDownloadURL failed'); return 'u' } },
      }),
      settle: async () => {},
    })
    const [okRes, badRes] = await Promise.all([submitNewRequest(tab('tabA', false)), submitNewRequest(tab('tabB', true))])
    expect(okRes.ok).toBe(true)
    expect(badRes.ok).toBe(false)
    expect([...shared]).toEqual(['attachments/tabA/same.pdf']) // A 的檔案還在，B 的被清掉
  })
})

describe('safeStorageFileName', () => {
  it('同一毫秒、同一序號、同名的多次呼叫(例如兩個分頁)不會得到同一個檔名', () => {
    const names = new Set(Array.from({ length: 200 }, () => safeStorageFileName('報告.pdf', 0, { now: 1700000000000 })))
    expect(names.size).toBe(200)
  })
  it('只剩安全字元、保留副檔名、不管多長都不超過 Storage 規則的 200 字', () => {
    const n = safeStorageFileName('我的 簡報 (final) v2!!.PPTX', 3, { now: 1, random: () => 'abc123' })
    expect(n).toMatch(/^[A-Za-z0-9._-]+$/)
    expect(n.endsWith('.pptx')).toBe(true)
    expect(n).toBe('final_v2-13-abc123.pptx')
    const long = safeStorageFileName('x'.repeat(500) + '.' + 'y'.repeat(100), 9)
    expect(long.length).toBeLessThanOrEqual(200)
    expect(long).toMatch(/^[A-Za-z0-9._-]{1,200}$/)
  })
  it('沒有可用字元(全中文、沒副檔名)時用 file 當主體', () => {
    expect(safeStorageFileName('報告', 0, { now: 0, random: () => 'zzzzzz' })).toBe('file-00-zzzzzz')
  })
})

describe('sameAttachments / assertAttachmentsUnchanged', () => {
  const a = { storagePath: 'attachments/r/a', name: 'a' }
  const b = { storagePath: 'attachments/r/b', name: 'b' }
  it('順序不同視為相同；多一個或少一個、換一個都不同；空與 undefined 相同', () => {
    expect(sameAttachments([a, b], [b, a])).toBe(true)
    expect(sameAttachments([a], [a, b])).toBe(false)
    expect(sameAttachments([a, b], [a])).toBe(false)
    expect(sameAttachments([a], [b])).toBe(false)
    expect(sameAttachments(undefined, [])).toBe(true)
  })
  it('需求不見了 → request-missing；附件被別的視窗改過 → attachments-changed；沒變 → 通過', () => {
    expect(() => assertAttachmentsUnchanged(null, [])).toThrowError(expect.objectContaining({ code: 'request-missing' }))
    expect(() => assertAttachmentsUnchanged({ attachments: [a, b] }, [a])).toThrowError(expect.objectContaining({ code: 'attachments-changed' }))
    expect(() => assertAttachmentsUnchanged({ attachments: [a] }, [a])).not.toThrow()
  })
})

describe('pendingUploadState', () => {
  const created = (ms) => ({ toMillis: () => ms })
  it('沒有欄位(舊需求)或歸零：none', () => {
    expect(pendingUploadState({}, 0)).toBe('none')
    expect(pendingUploadState({ pendingAttachments: 0 }, 0)).toBe('none')
    expect(pendingUploadState(null, 0)).toBe('none')
  })
  it('剛建立：uploading；超過 10 分鐘仍沒存完：stale；本機剛寫入沒有伺服器時間：uploading', () => {
    const now = 1_000_000_000
    expect(pendingUploadState({ pendingAttachments: 2, createdAt: created(now - 1000) }, now)).toBe('uploading')
    expect(pendingUploadState({ pendingAttachments: 2, createdAt: created(now - STALE_UPLOAD_MS) }, now)).toBe('uploading')
    expect(pendingUploadState({ pendingAttachments: 2, createdAt: created(now - STALE_UPLOAD_MS - 1) }, now)).toBe('stale')
    expect(pendingUploadState({ pendingAttachments: 2 }, now)).toBe('uploading')
  })
})
