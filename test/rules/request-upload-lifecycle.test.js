// 「附件沒存完不能審核(pendingAttachments)」的完整生命週期 —— 接 Firebase Emulator(Firestore + Storage，
// 套用真正的 firestore.rules / storage.rules)，一律連本機模擬器，絕不連正式專案(理由同 firestore.rules.test.js)。
//
// 用跟 RequestNewPage 同一份送出流程(src/utils/requestUpload.js 的 submitNewRequest)，在各步驟注入失敗，
// 檢查最後 Firestore 文件與 Storage 物件的真實狀態：
//   成功 / 取下載連結失敗 / 回填失敗 / 半成品需求也刪不掉 / 上傳到一半關閉分頁 / 兩個分頁同時送出 / 兩個分頁同時編輯。
// 核准走 Cloud Function(callable)，它的「附件沒存完不能核准」在 functions/test/reviewRequest.test.js 測；
// 這裡測 Firestore 規則層的「駁回」(manager 與代理人)。
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing'
import {
  doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, collection, serverTimestamp, Timestamp, runTransaction,
} from 'firebase/firestore'
import { ref, uploadBytes, getDownloadURL, deleteObject, listAll } from 'firebase/storage'
import {
  createUploadTracker, uploadAttachments, submitNewRequest, safeStorageFileName, assertAttachmentsUnchanged, pendingUploadState, STALE_UPLOAD_MS,
} from '../../src/utils/requestUpload'

const PROJECT_ID = 'demo-team-scheduler-rules'
const FIRESTORE_RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')
const STORAGE_RULES = readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8')

const MANAGER = 'manager@example.com'
const SUBMITTER = 'planner.sd1@example.com'
const DELEGATE = 'designer.a@example.com'

let testEnv

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: FIRESTORE_RULES, host: '127.0.0.1', port: 8080 },
    storage: { rules: STORAGE_RULES, host: '127.0.0.1', port: 9199 },
  })
})
afterAll(async () => { await testEnv.cleanup() })

beforeEach(async () => {
  await testEnv.clearFirestore()
  await testEnv.clearStorage()
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, 'users', MANAGER), { email: MANAGER, role: 'manager', active: true })
    await setDoc(doc(db, 'users', SUBMITTER), { email: SUBMITTER, role: 'planner', active: true, regions: ['SD1'] })
    await setDoc(doc(db, 'users', DELEGATE), { email: DELEGATE, role: 'designer', active: true })
    // 代理人：有效期間內
    await setDoc(doc(db, 'settings', 'reviewDelegation'), {
      loginEmail: DELEGATE, personName: 'A', startsAt: Timestamp.fromMillis(Date.now() - 3600000), expiresAt: Timestamp.fromMillis(Date.now() + 3600000),
      grantedBy: MANAGER, grantedAt: Timestamp.now(),
    })
    // 別筆需求的檔案：任何回滾都不能動到它
    await uploadBytes(ref(ctx.storage(), 'attachments/other/KEEP.pdf'), new Uint8Array(10), { contentType: 'application/pdf' })
  })
})

const ctxAs = (email) => testEnv.authenticatedContext(email, { email })
const fields = { urgent: false, region: 'SD1', projectName: '生命週期', docTypes: ['Banner'], dueDate: '2026-12-31', description: '' }

// 真正的需求文件 / Storage 物件狀態(用關閉規則的 context 讀，不受規則影響)。
// withSecurityRulesDisabled 不會回傳 callback 的結果，所以用外層變數接。
async function asAdmin(fn) {
  let out
  await testEnv.withSecurityRulesDisabled(async (ctx) => { out = await fn(ctx) })
  return out
}
const adminRead = (id) => asAdmin(async (ctx) => {
  const snap = await getDoc(doc(ctx.firestore(), 'requests', id))
  return snap.exists() ? snap.data() : null
})
const allRequestIds = () => asAdmin(async (ctx) => (await getDocs(collection(ctx.firestore(), 'requests'))).docs.map((d) => d.id))
const objectsUnder = (id) => asAdmin(async (ctx) => (await listAll(ref(ctx.storage(), `attachments/${id}`))).items.map((i) => i.fullPath))
async function keepStillThere() {
  return (await objectsUnder('other')).includes('attachments/other/KEEP.pdf')
}

const files = (n) => Array.from({ length: n }, (_, i) => ({ name: `f${i}.pdf`, size: 100 + i, data: new Uint8Array(100 + i) }))

// 跟 RequestNewPage 一樣的接線；failures 在對應步驟丟錯
function newRequestArgs(as, list, { failUrlAt = null, failSettle = false, failRemove = false, track = null } = {}) {
  const db = ctxAs(as).firestore()
  const storage = ctxAs(as).storage()
  let urls = 0
  return {
    fileCount: list.length,
    createRequest: async (pending) => (await addDoc(collection(db, 'requests'), {
      ...fields, attachments: [], pendingAttachments: pending, submittedBy: as, submittedByName: 'x', status: 'pending', createdAt: serverTimestamp(),
    })).id,
    removeRequest: async (id) => { if (failRemove) throw new Error('remove failed'); await deleteDoc(doc(db, 'requests', id)) },
    makeTracker: (id) => createUploadTracker(id, (path) => deleteObject(ref(storage, path))),
    uploadAll: (id, tracker) => {
      track?.(id)
      return uploadAttachments({
        files: list, tracker,
        makePath: (f, i) => `attachments/${id}/${safeStorageFileName(f.name, i)}`,
        storageApi: {
          upload: (path, f) => uploadBytes(ref(storage, path), f.data, { contentType: 'application/pdf' }),
          getUrl: async (path) => { if (urls++ === failUrlAt) throw new Error('getDownloadURL failed'); return getDownloadURL(ref(storage, path)) },
        },
      })
    },
    settle: async (id, uploaded) => {
      if (failSettle) throw new Error('settle failed')
      await updateDoc(doc(db, 'requests', id), { attachments: uploaded, pendingAttachments: 0 })
    },
  }
}
const rejectPayload = (by) => ({ status: 'rejected', reviewedBy: by, reviewedAt: serverTimestamp(), rejectReason: '測試' })

describe('新需求：建立 → 上傳 → 回填(真實規則)', () => {
  it('成功：pendingAttachments 歸零、附件 metadata 與 Storage 物件一一對應，之後 manager 才能駁回', async () => {
    const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(3)))
    expect(r.ok).toBe(true)
    const d = await adminRead(r.id)
    expect(d.pendingAttachments).toBe(0)
    expect(d.attachments).toHaveLength(3)
    const objs = await objectsUnder(r.id)
    expect(objs.sort()).toEqual(d.attachments.map((a) => a.storagePath).sort())
    await assertSucceeds(updateDoc(doc(ctxAs(MANAGER).firestore(), 'requests', r.id), rejectPayload(MANAGER)))
  })

  it('取下載連結失敗：已上傳的物件(含取連結失敗的那個)全清掉、需求刪掉，別筆需求的檔案不動', async () => {
    let id
    const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(3), { failUrlAt: 1, track: (x) => { id = x } }))
    expect(r.ok).toBe(false)
    expect(r.error.message).toBe('getDownloadURL failed')
    expect(await objectsUnder(id)).toEqual([])
    expect(await adminRead(id)).toBe(null)
    expect(await keepStillThere()).toBe(true)
  })

  it('回填 Firestore 失敗：同樣清乾淨，不會留下 pendingAttachments > 0 卡住的需求', async () => {
    let id
    const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(2), { failSettle: true, track: (x) => { id = x } }))
    expect(r.ok).toBe(false)
    expect(await objectsUnder(id)).toEqual([])
    expect(await allRequestIds()).toEqual([])
    expect(await keepStillThere()).toBe(true)
  })

  it('半成品需求也刪不掉：需求仍是鎖著的(manager 與代理人都不能駁回)；清掉它再重送只會有一筆需求', async () => {
    let id
    const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(2), { failSettle: true, failRemove: true, track: (x) => { id = x } }))
    expect(r.ok).toBe(false)
    expect(r.leftoverRequestId).toBe(id)
    expect(await objectsUnder(id)).toEqual([])
    const left = await adminRead(id)
    expect(left.pendingAttachments).toBe(2)
    expect(left.attachments).toEqual([])
    await assertFails(updateDoc(doc(ctxAs(MANAGER).firestore(), 'requests', id), rejectPayload(MANAGER)))
    await assertFails(updateDoc(doc(ctxAs(DELEGATE).firestore(), 'requests', id), rejectPayload(DELEGATE)))
    // 下一次送出前先清 leftover(提交人可以刪自己 pending 且沒有附件的需求)，再重送
    await assertSucceeds(deleteDoc(doc(ctxAs(SUBMITTER).firestore(), 'requests', id)))
    const again = await submitNewRequest(newRequestArgs(SUBMITTER, files(2)))
    expect(again.ok).toBe(true)
    expect(await allRequestIds()).toEqual([again.id])
  })

  it('上傳到一半關閉分頁(沒有任何收尾)：需求維持鎖定，主管/代理人都不能審核；超過 10 分鐘後畫面判定為中斷，提交人可以刪除', async () => {
    const as = ctxAs(SUBMITTER)
    const db = as.firestore()
    const storage = as.storage()
    const created = await addDoc(collection(db, 'requests'), {
      ...fields, attachments: [], pendingAttachments: 3, submittedBy: SUBMITTER, submittedByName: 'x', status: 'pending', createdAt: serverTimestamp(),
    })
    // 只上傳了 1 個就「關掉分頁」
    await uploadBytes(ref(storage, `attachments/${created.id}/half.pdf`), new Uint8Array(50), { contentType: 'application/pdf' })
    const d = await adminRead(created.id)
    expect(d.pendingAttachments).toBe(3)
    await assertFails(updateDoc(doc(ctxAs(MANAGER).firestore(), 'requests', created.id), rejectPayload(MANAGER)))
    await assertFails(updateDoc(doc(ctxAs(DELEGATE).firestore(), 'requests', created.id), rejectPayload(DELEGATE)))
    // 畫面狀態：剛建立 = 上傳中；超過 10 分鐘 = 已中斷
    expect(pendingUploadState(d, d.createdAt.toMillis() + 1000)).toBe('uploading')
    expect(pendingUploadState(d, d.createdAt.toMillis() + STALE_UPLOAD_MS + 1)).toBe('stale')
    // 提交人在「我的需求」刪除這筆未完成的需求
    await assertSucceeds(deleteDoc(doc(db, 'requests', created.id)))
    expect(await adminRead(created.id)).toBe(null)
  })

  it('中斷後的孤兒檔：提交人在需求文件還在時可以列出並刪除自己的物件(所以清理必須排在刪需求文件之前)', async () => {
    const as = ctxAs(SUBMITTER)
    const storage = as.storage()
    const created = await addDoc(collection(as.firestore(), 'requests'), {
      ...fields, attachments: [], pendingAttachments: 1, submittedBy: SUBMITTER, submittedByName: 'x', status: 'pending', createdAt: serverTimestamp(),
    })
    const p = `attachments/${created.id}/half.pdf`
    await uploadBytes(ref(storage, p), new Uint8Array(50), { contentType: 'application/pdf' })
    const listed = await assertSucceeds(listAll(ref(storage, 'attachments/' + created.id)))
    expect(listed.items.map((i) => i.fullPath)).toEqual([p])
    await assertSucceeds(deleteObject(ref(storage, p))) // 文件還在時，提交人能刪自己的物件
    expect(await objectsUnder(created.id)).toEqual([])
  })
})

describe('兩個分頁同時操作', () => {
  it('同時送出新需求(同樣的檔名)：其中一個失敗回滾，只清自己的物件，另一個完整保留', async () => {
    let idB
    const [a, b] = await Promise.all([
      submitNewRequest(newRequestArgs(SUBMITTER, files(2))),
      submitNewRequest(newRequestArgs(SUBMITTER, files(2), { failUrlAt: 0, track: (x) => { idB = x } })),
    ])
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(false)
    const dA = await adminRead(a.id)
    expect(dA.pendingAttachments).toBe(0)
    expect((await objectsUnder(a.id)).sort()).toEqual(dA.attachments.map((x) => x.storagePath).sort())
    expect(await objectsUnder(idB)).toEqual([])
    expect(await allRequestIds()).toEqual([a.id])
    expect(await keepStillThere()).toBe(true)
  })

  it('同時編輯同一筆需求的附件：只有一個存得進去，另一個偵測到衝突、清掉自己剛上傳的檔案，不覆蓋對方', async () => {
    const id = 'edit-race'
    const base = { name: 'base.pdf', url: 'https://example.com/base', size: 10, storagePath: `attachments/${id}/base.pdf` }
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'requests', id), { ...fields, submittedBy: SUBMITTER, status: 'pending', attachments: [base], pendingAttachments: 0 })
      await uploadBytes(ref(ctx.storage(), base.storagePath), new Uint8Array(10), { contentType: 'application/pdf' })
    })
    // 兩個分頁都是在「附件 = [base]」時載入的；各自上傳一個新檔案再存檔(RequestNewPage.saveEdit 的同一段邏輯)
    async function tab(name) {
      const as = ctxAs(SUBMITTER)
      const db = as.firestore()
      const storage = as.storage()
      const tracker = createUploadTracker(id, (p) => deleteObject(ref(storage, p)))
      try {
        const uploaded = await uploadAttachments({
          files: [{ name, size: 5, data: new Uint8Array(5) }], tracker,
          makePath: (f, i) => `attachments/${id}/${safeStorageFileName(f.name, i)}`,
          storageApi: {
            upload: (p, f) => uploadBytes(ref(storage, p), f.data, { contentType: 'application/pdf' }),
            getUrl: (p) => getDownloadURL(ref(storage, p)),
          },
        })
        const reqRef = doc(db, 'requests', id)
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(reqRef)
          assertAttachmentsUnchanged(snap.exists() ? snap.data() : null, [base])
          tx.update(reqRef, { ...fields, attachments: [base, ...uploaded] })
        })
        return { ok: true, uploaded }
      } catch (e) {
        await tracker.cleanup()
        return { ok: false, code: e.code }
      }
    }
    const [x, y] = await Promise.all([tab('x.pdf'), tab('y.pdf')])
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1)
    const loser = x.ok ? y : x
    const winner = x.ok ? x : y
    expect(loser.code).toBe('attachments-changed')
    const d = await adminRead(id)
    expect(d.attachments.map((a) => a.storagePath)).toEqual([base.storagePath, winner.uploaded[0].storagePath])
    expect((await objectsUnder(id)).sort()).toEqual([base.storagePath, winner.uploaded[0].storagePath].sort()) // 輸的那個的檔案已清掉，原有與贏家的都在
  })
})
