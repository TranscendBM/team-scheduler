// 「附件沒存完不能審核(pendingAttachments)」的完整生命週期 —— 接 Firebase Emulator(Firestore + Storage)，
// 客戶端的建立/上傳/審核走真正的 firestore.rules 與 storage.rules，完成與取消走可信後端的核心函式(Admin SDK)。
// 用跟 RequestNewPage 同一份送出流程(src/utils/requestUpload.js 的 submitNewRequest)，在各步驟注入失敗，
// 檢查最後 Firestore 文件與 Storage 物件的真實狀態。一律連本機模擬器，絕不連正式專案。
// 執行方式：從專案根目錄跑 npm run test:rules。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const PROJECT_ID = 'demo-team-scheduler-rules'
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'
process.env.STORAGE_EMULATOR_HOST = process.env.STORAGE_EMULATOR_HOST || '127.0.0.1:9199'
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || PROJECT_ID

// 客戶端 SDK 的預設 bucket 是 gs://<projectId>，Admin 要用同一個才看得到同樣的物件
const { initializeApp } = await import('firebase-admin/app')
initializeApp({ projectId: PROJECT_ID, storageBucket: PROJECT_ID })
const { getFirestore } = await import('firebase-admin/firestore')
const { getStorage } = await import('firebase-admin/storage')
const { completeRequestAttachmentsCore, cancelRequestUploadCore, createStorageAdapter } = await import('../requestUploads.js')
const { initializeTestEnvironment, assertSucceeds, assertFails } = await import('@firebase/rules-unit-testing')
const { doc, getDoc, setDoc, addDoc, deleteDoc, updateDoc, collection, serverTimestamp, Timestamp, runTransaction } = await import('firebase/firestore')
const { ref, uploadBytes, getDownloadURL, deleteObject } = await import('firebase/storage')
const { submitNewRequest, createUploadTracker, uploadAttachments, safeStorageFileName, assertAttachmentsUnchanged, pendingUploadState, STALE_UPLOAD_MS } = await import('../../src/utils/requestUpload.js')

const adminDb = getFirestore()
const bucket = () => getStorage().bucket()
const storage = createStorageAdapter(bucket)
const FIRESTORE_RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')
const STORAGE_RULES = readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8')

const MANAGER = 'manager@example.com'
const SUBMITTER = 'planner.sd1@example.com'
const DELEGATE = 'designer.a@example.com'

const testEnv = await initializeTestEnvironment({
  projectId: PROJECT_ID,
  firestore: { rules: FIRESTORE_RULES, host: '127.0.0.1', port: 8080 },
  storage: { rules: STORAGE_RULES, host: '127.0.0.1', port: 9199 },
})
test.after(async () => { await testEnv.cleanup() })

test.beforeEach(async () => {
  await testEnv.clearFirestore()
  await testEnv.clearStorage()
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, 'users', MANAGER), { email: MANAGER, role: 'manager', active: true })
    await setDoc(doc(db, 'users', SUBMITTER), { email: SUBMITTER, role: 'planner', active: true, regions: ['SD1'] })
    await setDoc(doc(db, 'users', DELEGATE), { email: DELEGATE, role: 'designer', active: true })
    await setDoc(doc(db, 'settings', 'reviewDelegation'), {
      loginEmail: DELEGATE, personName: 'A', startsAt: Timestamp.fromMillis(Date.now() - 3600000), expiresAt: Timestamp.fromMillis(Date.now() + 3600000),
      grantedBy: MANAGER, grantedAt: Timestamp.now(),
    })
    // 別筆需求的檔案：任何取消都不能動到它
    await uploadBytes(ref(ctx.storage(), 'attachments/other/KEEP.pdf'), new Uint8Array(10), { contentType: 'application/pdf' })
  })
})

const ctxAs = (email) => testEnv.authenticatedContext(email, { email })
const fields = { urgent: false, region: 'SD1', projectName: '生命週期', docTypes: ['Banner'], dueDate: '2026-12-31', description: '' }

async function adminRead(id) {
  const snap = await adminDb.collection('requests').doc(id).get()
  return snap.exists ? snap.data() : null
}
const allRequestIds = async () => (await adminDb.collection('requests').get()).docs.map((d) => d.id)
const objectsUnder = async (id) => (await storage.list(`attachments/${id}/`)).map((o) => o.path)
const keepStillThere = async () => (await objectsUnder('other')).includes('attachments/other/KEEP.pdf')
const files = (n) => Array.from({ length: n }, (_, i) => ({ name: `f${i}.pdf`, size: 100 + i, data: new Uint8Array(100 + i) }))
const rejectPayload = (by) => ({ status: 'rejected', reviewedBy: by, reviewedAt: serverTimestamp(), rejectReason: '測試' })
const flaky = (failPaths) => ({ ...storage, remove: async (p) => { if (failPaths.length === 0 || failPaths.includes(p)) throw new Error('delete failed'); return storage.remove(p) } })

// 跟 RequestNewPage 一樣的接線；注入失敗：failUrlAt(取第 n 個檔案的下載連結失敗)、failComplete(後端完成失敗)、cancelStorage(取消時用的 Storage 轉接)
function newRequestArgs(as, list, { failUrlAt = null, failComplete = false, cancelStorage = storage, onCreated = null } = {}) {
  const db = ctxAs(as).firestore()
  const clientStorage = ctxAs(as).storage()
  let urls = 0
  return {
    fileCount: list.length,
    createRequest: async (pending) => {
      const created = await addDoc(collection(db, 'requests'), {
        ...fields, attachments: [], pendingAttachments: pending, submittedBy: as, submittedByName: 'x', status: 'pending', createdAt: serverTimestamp(),
      })
      onCreated?.(created.id)
      return created.id
    },
    makeTracker: (id) => createUploadTracker(id, async () => {}),
    uploadAll: (id, tracker) => uploadAttachments({
      files: list, tracker,
      makePath: (f, i) => `attachments/${id}/${safeStorageFileName(f.name, i)}`,
      storageApi: {
        upload: (path, f) => uploadBytes(ref(clientStorage, path), f.data, { contentType: 'application/pdf' }),
        getUrl: async (path) => { if (urls++ === failUrlAt) throw new Error('getDownloadURL failed'); return getDownloadURL(ref(clientStorage, path)) },
      },
    }),
    complete: async (id, uploaded) => {
      if (failComplete) throw new Error('complete failed')
      await completeRequestAttachmentsCore(adminDb, storage, as, { requestId: id, attachments: uploaded.map(({ name, storagePath }) => ({ name, storagePath })) })
    },
    cancel: (id) => cancelRequestUploadCore(adminDb, cancelStorage, as, { requestId: id }),
  }
}

test('成功：後端驗證後解鎖，附件 metadata 與 Storage 物件一一對應，之後 manager 才能駁回；客戶端自己解鎖被規則擋', async () => {
  let id
  const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(3), { onCreated: (x) => { id = x } }))
  assert.equal(r.ok, true)
  const d = await adminRead(r.id)
  assert.equal(d.pendingAttachments, 0)
  assert.equal(d.attachments.length, 3)
  assert.deepEqual((await objectsUnder(r.id)).sort(), d.attachments.map((a) => a.storagePath).sort())
  await assertSucceeds(updateDoc(doc(ctxAs(MANAGER).firestore(), 'requests', id), rejectPayload(MANAGER)))
})

test('客戶端不能自己完成：上傳完直接寫附件並歸零被規則擋，需求維持鎖定、主管不能審核', async () => {
  const db = ctxAs(SUBMITTER).firestore()
  const created = await addDoc(collection(db, 'requests'), {
    ...fields, attachments: [], pendingAttachments: 1, submittedBy: SUBMITTER, submittedByName: 'x', status: 'pending', createdAt: serverTimestamp(),
  })
  await assertFails(updateDoc(created, { attachments: [{ name: 'a.pdf', url: 'https://x/a', size: 1, storagePath: `attachments/${created.id}/a.pdf` }], pendingAttachments: 0 }))
  await assertFails(updateDoc(doc(ctxAs(MANAGER).firestore(), 'requests', created.id), rejectPayload(MANAGER)))
  assert.equal((await adminRead(created.id)).pendingAttachments, 1)
})

test('取下載連結失敗：後端取消 —— 已上傳的物件(含取連結失敗的那個)全清掉、需求刪掉，別筆需求的檔案不動', async () => {
  let id
  const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(3), { failUrlAt: 1, onCreated: (x) => { id = x } }))
  assert.equal(r.ok, false)
  assert.equal(r.error.message, 'getDownloadURL failed')
  assert.deepEqual(await objectsUnder(id), [])
  assert.equal(await adminRead(id), null)
  assert.equal(await keepStillThere(), true)
})

test('後端完成失敗：同樣由後端取消清乾淨，不會留下 pendingAttachments > 0 卡住的需求', async () => {
  let id
  const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(2), { failComplete: true, onCreated: (x) => { id = x } }))
  assert.equal(r.ok, false)
  assert.deepEqual(await objectsUnder(id), [])
  assert.deepEqual(await allRequestIds(), [])
  assert.equal(await keepStillThere(), true)
})

test('取消也失敗(清理中斷)：需求保留為取消中，manager 與代理人都不能駁回；重試取消成功後再重送只會有一筆需求', async () => {
  let id
  const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(2), { failComplete: true, cancelStorage: flaky([]), onCreated: (x) => { id = x } }))
  assert.equal(r.ok, false)
  assert.equal(r.leftoverRequestId, id)
  const left = await adminRead(id)
  assert.equal(left.pendingAttachments, 2)
  assert.ok(left.cancelRequestedAt, '取消權已取得，之後的回填會被拒')
  assert.equal(left.attachments.length, 0)
  await assertFails(updateDoc(doc(ctxAs(MANAGER).firestore(), 'requests', id), rejectPayload(MANAGER)))
  await assertFails(updateDoc(doc(ctxAs(DELEGATE).firestore(), 'requests', id), rejectPayload(DELEGATE)))
  await assertFails(deleteDoc(doc(ctxAs(SUBMITTER).firestore(), 'requests', id))) // 提交人不能自己刪鎖住的需求
  // 下一次送出前先重試取消(用正常的 Storage 轉接)
  await cancelRequestUploadCore(adminDb, storage, SUBMITTER, { requestId: id })
  assert.equal(await adminRead(id), null)
  assert.deepEqual(await objectsUnder(id), [])
  const again = await submitNewRequest(newRequestArgs(SUBMITTER, files(2)))
  assert.equal(again.ok, true)
  assert.deepEqual(await allRequestIds(), [again.id])
})

test('上傳到一半關閉分頁(沒有任何收尾)：需求維持鎖定、主管/代理人都不能審核；超過 10 分鐘畫面判定為中斷，提交人請後端取消後檔案與需求都清掉', async () => {
  const as = ctxAs(SUBMITTER)
  const db = as.firestore()
  const created = await addDoc(collection(db, 'requests'), {
    ...fields, attachments: [], pendingAttachments: 3, submittedBy: SUBMITTER, submittedByName: 'x', status: 'pending', createdAt: serverTimestamp(),
  })
  await uploadBytes(ref(as.storage(), `attachments/${created.id}/half.pdf`), new Uint8Array(50), { contentType: 'application/pdf' }) // 只傳了 1 個就「關掉分頁」
  const d = await adminRead(created.id)
  assert.equal(d.pendingAttachments, 3)
  await assertFails(updateDoc(doc(ctxAs(MANAGER).firestore(), 'requests', created.id), rejectPayload(MANAGER)))
  await assertFails(updateDoc(doc(ctxAs(DELEGATE).firestore(), 'requests', created.id), rejectPayload(DELEGATE)))
  const createdMs = d.createdAt.toMillis()
  assert.equal(pendingUploadState(d, createdMs + 1000), 'uploading')
  assert.equal(pendingUploadState(d, createdMs + STALE_UPLOAD_MS + 1), 'stale')
  await cancelRequestUploadCore(adminDb, storage, SUBMITTER, { requestId: created.id })
  assert.equal(await adminRead(created.id), null)
  assert.deepEqual(await objectsUnder(created.id), [])
})

test('兩個分頁同時送出新需求(同樣的檔名)：其中一個失敗取消，只清自己的物件，另一個完整保留', async () => {
  let idB
  const [a, b] = await Promise.all([
    submitNewRequest(newRequestArgs(SUBMITTER, files(2))),
    submitNewRequest(newRequestArgs(SUBMITTER, files(2), { failUrlAt: 0, onCreated: (x) => { idB = x } })),
  ])
  assert.equal(a.ok, true)
  assert.equal(b.ok, false)
  const dA = await adminRead(a.id)
  assert.equal(dA.pendingAttachments, 0)
  assert.deepEqual((await objectsUnder(a.id)).sort(), dA.attachments.map((x) => x.storagePath).sort())
  assert.deepEqual(await objectsUnder(idB), [])
  assert.deepEqual(await allRequestIds(), [a.id])
  assert.equal(await keepStillThere(), true)
})

test('另一個分頁在取消之後才完成上傳：回填被拒(需求已被取消刪除)，不會留下指向已刪檔案的需求', async () => {
  const as = ctxAs(SUBMITTER)
  const db = as.firestore()
  const created = await addDoc(collection(db, 'requests'), {
    ...fields, attachments: [], pendingAttachments: 1, submittedBy: SUBMITTER, submittedByName: 'x', status: 'pending', createdAt: serverTimestamp(),
  })
  const p = `attachments/${created.id}/late.pdf`
  await cancelRequestUploadCore(adminDb, storage, SUBMITTER, { requestId: created.id }) // 分頁 B 先取消
  await uploadBytes(ref(as.storage(), p), new Uint8Array(20), { contentType: 'application/pdf' }).catch(() => {}) // 分頁 A 才傳完(需求已不存在，Storage 規則多半直接拒絕)
  await assert.rejects(completeRequestAttachmentsCore(adminDb, storage, SUBMITTER, { requestId: created.id, attachments: [{ name: 'late.pdf', storagePath: p }] }), (e) => e.code === 'not-found')
  assert.equal(await adminRead(created.id), null)
})

test('同時編輯同一筆需求的附件：只有一個存得進去，另一個偵測到衝突、清掉自己剛上傳的檔案，不覆蓋對方', async () => {
  const id = 'edit-race'
  const base = { name: 'base.pdf', url: 'https://example.com/base', size: 10, storagePath: `attachments/${id}/base.pdf` }
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'requests', id), { ...fields, submittedBy: SUBMITTER, status: 'pending', attachments: [base], pendingAttachments: 0 })
    await uploadBytes(ref(ctx.storage(), base.storagePath), new Uint8Array(10), { contentType: 'application/pdf' })
  })
  async function tab(name) {
    const as = ctxAs(SUBMITTER)
    const db = as.firestore()
    const clientStorage = as.storage()
    const tracker = createUploadTracker(id, (p) => deleteObject(ref(clientStorage, p)))
    try {
      const uploaded = await uploadAttachments({
        files: [{ name, size: 5, data: new Uint8Array(5) }], tracker,
        makePath: (f, i) => `attachments/${id}/${safeStorageFileName(f.name, i)}`,
        storageApi: {
          upload: (p, f) => uploadBytes(ref(clientStorage, p), f.data, { contentType: 'application/pdf' }),
          getUrl: (p) => getDownloadURL(ref(clientStorage, p)),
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
  assert.equal([x.ok, y.ok].filter(Boolean).length, 1)
  const loser = x.ok ? y : x
  const winner = x.ok ? x : y
  assert.equal(loser.code, 'attachments-changed')
  const d = await adminRead(id)
  assert.deepEqual(d.attachments.map((a) => a.storagePath), [base.storagePath, winner.uploaded[0].storagePath])
  assert.deepEqual((await objectsUnder(id)).sort(), [base.storagePath, winner.uploaded[0].storagePath].sort())
})
