import { describe, it, expect, vi } from 'vitest'
import {
  createUploadTracker, uploadAttachments, attachmentFolder, submitNewRequest, resolveUnfinished, safeStorageFileName,
  pendingUploadState, STALE_UPLOAD_MS, describeUploadError, cleanupNeedsManual,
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

// ── submitNewRequest：建立 → 上傳 → 後端完成回填，失敗時請後端取消；完成的回應遺失時用 confirm 安全恢復 ─────────────────
// 假的後端：docs = 需求文件，objects = Storage 物件。complete/cancel/confirm 模擬 callable 的語意(取消權、已完成不能取消、已核准取消回 not-pending)，
// 真正的後端邏輯與競態在 functions/test/requestUploads.test.js 用 Emulator 測。
const callableError = (code, detailsCode) => Object.assign(new Error(detailsCode), { code: `functions/${code}`, details: { code: detailsCode } })

function fakeBackend({ failUploadAt = null, failUrlAt = null, completeError = null, completeLosesResponse = false, cancelError = null, failCreate = false, approveAfterComplete = false, confirmImpl = null } = {}) {
  const docs = new Map()
  const objects = new Set(['attachments/other/KEEP.pdf']) // 別筆需求的檔案，不管怎樣都不能被動到
  const log = []
  let n = 0
  let uploads = 0
  let urls = 0
  const folderObjects = (id) => [...objects].filter((p) => p.startsWith(`attachments/${id}/`))
  return {
    docs, objects, log,
    args(files, id = 'req1', who = 'me') {
      return {
        fileCount: files.length,
        createRequest: async (pending) => {
          if (failCreate) throw new Error('create failed')
          docs.set(id, { pendingAttachments: pending, attachments: [], status: 'pending', owner: who }); log.push('create'); return id
        },
        makeTracker: (rid) => createUploadTracker(rid, async () => { throw new Error('客戶端不應該刪檔案') }),
        uploadAll: (rid, tracker) => uploadAttachments({
          files, tracker, makePath: (f) => `attachments/${rid}/${f.name}-${++n}`,
          storageApi: {
            upload: async (p) => { if (uploads++ === failUploadAt) throw new Error('upload failed'); objects.add(p) },
            getUrl: async (p) => { if (urls++ === failUrlAt) throw new Error('getDownloadURL failed'); return 'https://x/' + p },
          },
        }),
        complete: async (rid, uploaded) => {
          log.push('complete:' + uploaded.length)
          if (completeError) throw completeError
          const d = docs.get(rid)
          if (d?.cancelRequestedAt) throw callableError('failed-precondition', 'cancelled')
          docs.set(rid, { ...d, pendingAttachments: 0, attachments: uploaded.map((u) => ({ ...u, storagePath: u.storagePath.replace(/^attachments\/([^/]+)\//, 'attachments/$1/final/') })), completedByBackend: true })
          if (approveAfterComplete) docs.get(rid).status = 'assigned' // 主管在回應遺失期間核准了
          if (completeLosesResponse) throw Object.assign(new Error('deadline exceeded'), { code: 'functions/deadline-exceeded' })
        },
        cancel: async (rid) => {
          log.push('cancel')
          if (cancelError) throw cancelError
          const d = docs.get(rid)
          if (!d) throw callableError('not-found', 'not-found')
          if (d.status !== 'pending') throw callableError('failed-precondition', 'not-pending')
          if (d.pendingAttachments === 0) throw callableError('failed-precondition', 'already-completed')
          for (const p of folderObjects(rid)) objects.delete(p)
          docs.delete(rid)
          return { ok: true, deleted: true }
        },
        confirm: async (rid, paths) => {
          log.push('confirm')
          if (confirmImpl) return confirmImpl(rid, paths)
          const d = docs.get(rid)
          if (!d) throw callableError('not-found', 'not-found')
          if (d.owner !== who) throw callableError('permission-denied', 'permission-denied')
          if (d.pendingAttachments !== 0 || !d.completedByBackend) throw callableError('failed-precondition', 'not-completed')
          const want = paths.map((p) => p.replace(/^attachments\/([^/]+)\//, 'attachments/$1/final/')).sort()
          const have = d.attachments.map((a) => a.storagePath).sort()
          if (JSON.stringify(want) !== JSON.stringify(have)) throw callableError('failed-precondition', 'mismatch')
          return { ok: true, state: 'completed', status: d.status }
        },
      }
    },
  }
}
const mine = (b) => [...b.objects].filter((p) => p !== 'attachments/other/KEEP.pdf')

describe('submitNewRequest', () => {
  it('沒有附件：建立後直接完成，不上傳、不呼叫後端完成或取消', async () => {
    const b = fakeBackend()
    expect(await submitNewRequest(b.args([]))).toEqual({ ok: true, id: 'req1' })
    expect(b.docs.get('req1')).toMatchObject({ pendingAttachments: 0, attachments: [] })
    expect(b.log).toEqual(['create'])
  })

  it('有附件：建立時 pendingAttachments = 檔數，建立時附件清單一定是空的，完成後解鎖', async () => {
    const b = fakeBackend()
    const r = await submitNewRequest(b.args([file('a.pdf'), file('b.png'), file('c.pdf')]))
    expect(r.ok).toBe(true)
    expect(b.docs.get('req1').pendingAttachments).toBe(0)
    expect(mine(b)).toHaveLength(3)
    expect(b.log).toEqual(['create', 'complete:3'])
  })

  it('上傳成功但取下載連結失敗：請後端取消，檔案與需求都被後端清掉；客戶端一個檔案都不刪', async () => {
    const b = fakeBackend({ failUrlAt: 1 })
    const r = await submitNewRequest(b.args([file('a.pdf'), file('b.png'), file('c.pdf')]))
    expect(r.ok).toBe(false)
    expect(r.error.message).toBe('getDownloadURL failed')
    expect(r.leftover).toBe(null)
    expect(b.log).toEqual(['create', 'cancel'])
    expect(mine(b)).toEqual([])
    expect(b.docs.size).toBe(0)
    expect(b.objects.has('attachments/other/KEEP.pdf')).toBe(true)
  })

  it('中途 uploadBytes 失敗：請後端取消，不呼叫 confirm', async () => {
    const b = fakeBackend({ failUploadAt: 2 })
    const r = await submitNewRequest(b.args([file('a.pdf'), file('b.png'), file('c.pdf')]))
    expect(r.ok).toBe(false)
    expect(b.log).toEqual(['create', 'cancel'])
    expect(mine(b)).toEqual([])
  })

  it('後端拒絕完成(驗證不過)：請後端取消，不會留下鎖住的需求', async () => {
    const b = fakeBackend({ completeError: callableError('failed-precondition', 'count-mismatch') })
    const r = await submitNewRequest(b.args([file('a.pdf'), file('b.png')]))
    expect(r.ok).toBe(false)
    expect(r.error.details.code).toBe('count-mismatch')
    expect(mine(b)).toEqual([])
    expect(b.docs.size).toBe(0)
  })

  it('完成其實成功了、只是回應遺失(逾時)：取消被拒(already-completed)，confirm 確認是同一次提交 → 視為成功，檔案與需求都保留', async () => {
    const b = fakeBackend({ completeLosesResponse: true })
    const r = await submitNewRequest(b.args([file('a.pdf'), file('b.png')]))
    expect(r).toEqual({ ok: true, id: 'req1', recovered: true })
    expect(b.log).toEqual(['create', 'complete:2', 'cancel', 'confirm'])
    expect(b.docs.get('req1').pendingAttachments).toBe(0)
    expect(mine(b)).toHaveLength(2)
  })

  it('完成成功 → 回應遺失 → 主管已核准：取消被拒(not-pending)，confirm 確認後恢復成功；不重複建立、不刪已完成的附件', async () => {
    const b = fakeBackend({ completeLosesResponse: true, approveAfterComplete: true })
    const r = await submitNewRequest(b.args([file('a.pdf')]))
    expect(r).toEqual({ ok: true, id: 'req1', recovered: true })
    expect(b.log.filter((x) => x === 'create')).toHaveLength(1)
    expect(b.docs.get('req1').status).toBe('assigned')
    expect(mine(b)).toHaveLength(1)
  })

  it('取消被拒但 confirm 也拒絕(其他帳號、路徑不吻合、尚未完成…)：不當成功、不重複建立，回報「無法確認」', async () => {
    for (const code of ['permission-denied', 'mismatch', 'not-completed', 'not-verified']) {
      const b = fakeBackend({ completeLosesResponse: true, approveAfterComplete: true, confirmImpl: async () => { throw callableError('failed-precondition', code) } })
      const r = await submitNewRequest(b.args([file('a.pdf')]))
      expect(r.ok).toBe(false)
      expect(r.unresolvedRequestId).toBe('req1')
      expect(r.leftover).toBe(null)
      expect(b.log.filter((x) => x === 'create')).toHaveLength(1)
    }
  })

  it('confirm 回的不是 completed(例如 state 不明)也不算成功', async () => {
    const b = fakeBackend({ completeLosesResponse: true, approveAfterComplete: true, confirmImpl: async () => ({ ok: true, state: 'pending' }) })
    const r = await submitNewRequest(b.args([file('a.pdf')]))
    expect(r.ok).toBe(false)
    expect(r.unresolvedRequestId).toBe('req1')
  })

  it('取消時需求已經不存在(not-found)：不算成功，也不算 leftover，不呼叫 confirm', async () => {
    const b = fakeBackend({ failUrlAt: 0, cancelError: callableError('not-found', 'not-found') })
    const r = await submitNewRequest(b.args([file('a.pdf')]))
    expect(r.ok).toBe(false)
    expect(r.leftover).toBe(null)
    expect(b.log).not.toContain('confirm')
  })

  it('取消也失敗(清理中斷、網路逾時…)：不呼叫 confirm，回傳 leftover { id, storagePaths }，下一次送出先處理它，不會多建一筆', async () => {
    for (const err of [callableError('internal', 'cleanup-incomplete'), Object.assign(new Error('deadline'), { code: 'functions/deadline-exceeded' })]) {
      const b = fakeBackend({ failUrlAt: 1, cancelError: err })
      const r = await submitNewRequest(b.args([file('a.pdf'), file('b.pdf')]))
      expect(r.ok).toBe(false)
      expect(r.leftover.id).toBe('req1')
      expect(r.leftover.storagePaths).toBe(null) // 還沒上傳完就失敗：不可能完成過
      expect(b.log).not.toContain('confirm')
      expect(b.docs.get('req1').pendingAttachments).toBe(2)
    }
    // 完成之後才失敗、取消又逾時：leftover 帶著這次上傳的路徑，之後才能用 confirm 確認
    const b = fakeBackend({ completeLosesResponse: true, cancelError: Object.assign(new Error('deadline'), { code: 'functions/deadline-exceeded' }) })
    const r = await submitNewRequest(b.args([file('a.pdf')]))
    expect(r.leftover.storagePaths).toHaveLength(1)
    expect(r.leftover.storagePaths[0]).toMatch(/^attachments\/req1\//)
  })

  it('取消回 cleanup-manual(有檔案複本需人工確認)：不是已取消、不呼叫 confirm、不建立另一筆；回傳 leftover 並明確標示「清理未完成」', async () => {
    const b = fakeBackend({ completeError: callableError('failed-precondition', 'object-changed'), cancelError: callableError('failed-precondition', 'cleanup-manual') })
    const r = await submitNewRequest(b.args([file('a.pdf'), file('b.pdf')]))
    expect(r.ok).toBe(false)
    expect(r.leftover).toEqual({ id: 'req1', storagePaths: expect.any(Array) })
    expect(r.cleanupIncomplete).toBe(true)
    expect(r.cleanupManual).toBe(true)
    expect(r.cancelError.details.code).toBe('cleanup-manual')
    expect(r.unresolvedRequestId).toBeUndefined()
    expect(b.log).not.toContain('confirm')
    expect(b.docs.size).toBe(1) // 需求保留，沒有另一筆
    expect(b.docs.get('req1').pendingAttachments).toBe(2)
  })

  it('取消回 cleanup-incomplete(暫時性)：標示清理未完成但不是需人工確認', async () => {
    const b = fakeBackend({ failUrlAt: 0, cancelError: callableError('internal', 'cleanup-incomplete') })
    const r = await submitNewRequest(b.args([file('a.pdf')]))
    expect(r.cleanupIncomplete).toBe(true)
    expect(r.cleanupManual).toBeUndefined()
    expect(r.leftover.id).toBe('req1')
  })

  it('取消成功時沒有 cleanupIncomplete 旗標', async () => {
    const b = fakeBackend({ failUrlAt: 0 })
    const r = await submitNewRequest(b.args([file('a.pdf')]))
    expect(r.ok).toBe(false)
    expect(r.leftover).toBe(null)
    expect(r.cleanupIncomplete).toBeUndefined()
  })

  it('建立需求就失敗：沒有東西需要取消', async () => {
    const b = fakeBackend({ failCreate: true })
    const r = await submitNewRequest(b.args([file('a.pdf')]))
    expect(r.ok).toBe(false)
    expect(r.leftover).toBe(null)
    expect(b.log).toEqual([])
  })

  it('兩個分頁同時送出(各自的需求 id、同一個 Storage)：其中一個失敗取消，只清自己的資料夾，另一個不受影響', async () => {
    const shared = new Set()
    const tab = (id, failUrl) => ({
      fileCount: 1,
      createRequest: async () => id,
      makeTracker: (rid) => createUploadTracker(rid, async () => {}),
      uploadAll: (rid, tracker) => uploadAttachments({
        files: [file('same.pdf')], tracker, makePath: (f) => `attachments/${rid}/${f.name}`,
        storageApi: { upload: async (p) => { shared.add(p) }, getUrl: async () => { if (failUrl) throw new Error('getDownloadURL failed'); return 'u' } },
      }),
      complete: async () => {},
      cancel: async (rid) => { for (const p of [...shared]) if (p.startsWith(`attachments/${rid}/`)) shared.delete(p) },
      confirm: async () => { throw new Error('不應該被呼叫') },
    })
    const [okRes, badRes] = await Promise.all([submitNewRequest(tab('tabA', false)), submitNewRequest(tab('tabB', true))])
    expect(okRes.ok).toBe(true)
    expect(badRes.ok).toBe(false)
    expect([...shared]).toEqual(['attachments/tabA/same.pdf'])
  })
})

describe('resolveUnfinished — 處理上一次留下的未完成提交', () => {
  const ok = (v) => async () => v
  const bad = (code, detailsCode) => async () => { throw callableError(code, detailsCode) }
  const PATHS = ['attachments/r/a-1.pdf']
  it('取消成功 → cancelled；需求不存在 → gone(不是成功)', async () => {
    expect((await resolveUnfinished({ id: 'r', storagePaths: PATHS, cancel: ok({ ok: true }), confirm: bad('internal', 'x') })).state).toBe('cancelled')
    expect((await resolveUnfinished({ id: 'r', storagePaths: PATHS, cancel: bad('not-found', 'not-found'), confirm: bad('internal', 'x') })).state).toBe('gone')
  })
  it('取消回 already-completed / not-pending → 用 confirm：completed 才成功', async () => {
    for (const code of ['already-completed', 'not-pending']) {
      const r = await resolveUnfinished({ id: 'r', storagePaths: PATHS, cancel: bad('failed-precondition', code), confirm: ok({ ok: true, state: 'completed', status: 'assigned' }) })
      expect(r).toEqual({ state: 'completed', status: 'assigned' })
    }
  })
  it('沒有路徑可以確認(上傳還沒完成就失敗) → unconfirmed，不呼叫 confirm', async () => {
    let called = false
    const r = await resolveUnfinished({ id: 'r', storagePaths: null, cancel: bad('failed-precondition', 'not-pending'), confirm: async () => { called = true } })
    expect(r.state).toBe('unconfirmed')
    expect(called).toBe(false)
  })
  it('取消回 cleanup-manual → manual(不是 cancelled、不是 failed、不呼叫 confirm)', async () => {
    let called = false
    const r = await resolveUnfinished({ id: 'r', storagePaths: PATHS, cancel: bad('failed-precondition', 'cleanup-manual'), confirm: async () => { called = true } })
    expect(r.state).toBe('manual')
    expect(r.error.details.code).toBe('cleanup-manual')
    expect(called).toBe(false)
  })
  it('其他錯誤(permission-denied、逾時、清理中斷)一律是 failed，不當成功、不呼叫 confirm', async () => {
    let called = false
    for (const e of [bad('permission-denied', 'x'), bad('internal', 'cleanup-incomplete'), async () => { throw Object.assign(new Error('t'), { code: 'functions/deadline-exceeded' }) }, bad('failed-precondition', 'invalid-flag')]) {
      const r = await resolveUnfinished({ id: 'r', storagePaths: PATHS, cancel: e, confirm: async () => { called = true } })
      expect(r.state).toBe('failed')
    }
    expect(called).toBe(false)
  })
  it('confirm 被拒或丟錯 → unconfirmed(不是成功)', async () => {
    const a = await resolveUnfinished({ id: 'r', storagePaths: PATHS, cancel: bad('failed-precondition', 'not-pending'), confirm: bad('failed-precondition', 'mismatch') })
    expect(a.state).toBe('unconfirmed')
    const b = await resolveUnfinished({ id: 'r', storagePaths: PATHS, cancel: bad('failed-precondition', 'not-pending'), confirm: ok({ ok: true, state: 'other' }) })
    expect(b.state).toBe('unconfirmed')
  })
})

describe('cleanupNeedsManual', () => {
  it('後端記了 cleanupProtectedPaths 才算需人工確認', () => {
    expect(cleanupNeedsManual({ cleanupProtectedPaths: ['attachments/r/final/x.pdf'] })).toBe(true)
    expect(cleanupNeedsManual({ cleanupProtectedPaths: [] })).toBe(false)
    expect(cleanupNeedsManual({ cleanupFailedPaths: ['attachments/r/a.pdf'] })).toBe(false)
    expect(cleanupNeedsManual(null)).toBe(false)
  })
})

describe('describeUploadError', () => {
  it('依後端回報的 details.code 給出使用者看得懂的訊息', () => {
    const e = (code) => ({ details: { code }, message: 'raw' })
    expect(describeUploadError(e('already-completed'))).toMatch(/已經上傳完成/)
    expect(describeUploadError(e('cleanup-incomplete'))).toMatch(/再按一次/)
    expect(describeUploadError(e('cleanup-manual'))).toMatch(/清理未完成.*人工確認.*沒有取消/)
    expect(describeUploadError(e('cancelled'))).toMatch(/已經被取消/)
    expect(describeUploadError(e('not-pending'))).toMatch(/已經被審核/)
    expect(describeUploadError(e('attachments-changed'))).toMatch(/另一個視窗/)
    expect(describeUploadError(e('object-changed'))).toMatch(/更換/)
    expect(describeUploadError(e('invalid-flag'))).toMatch(/異常/)
    expect(describeUploadError(e('count-mismatch'))).toMatch(/不一致/)
    expect(describeUploadError({ message: '網路錯誤' })).toBe('網路錯誤')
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

describe('pendingUploadState', () => {
  const created = (ms) => ({ toMillis: () => ms })
  it('沒有欄位(舊需求)或歸零：none', () => {
    expect(pendingUploadState({}, 0)).toBe('none')
    expect(pendingUploadState({ pendingAttachments: 0 }, 0)).toBe('none')
    expect(pendingUploadState(null, 0)).toBe('invalid')
  })
  it('剛建立：uploading；超過 10 分鐘仍沒存完：stale(只是畫面提醒)；本機剛寫入沒有伺服器時間：uploading', () => {
    const now = 1_000_000_000
    expect(pendingUploadState({ pendingAttachments: 2, createdAt: created(now - 1000) }, now)).toBe('uploading')
    expect(pendingUploadState({ pendingAttachments: 2, createdAt: created(now - STALE_UPLOAD_MS) }, now)).toBe('uploading')
    expect(pendingUploadState({ pendingAttachments: 2, createdAt: created(now - STALE_UPLOAD_MS - 1) }, now)).toBe('stale')
    expect(pendingUploadState({ pendingAttachments: 2 }, now)).toBe('uploading')
  })
  it('已被取消(有取消標記)：不論多久都是 cancelling；異常旗標：invalid，不論時間', () => {
    expect(pendingUploadState({ pendingAttachments: 2, cancelRequestedAt: created(1), createdAt: created(1) }, 99)).toBe('cancelling')
    for (const bad of [null, '1', -1, 1.5, true, 11]) expect(pendingUploadState({ pendingAttachments: bad }, 0)).toBe('invalid')
  })
})
