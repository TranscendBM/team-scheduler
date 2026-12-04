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
const { completeRequestAttachmentsCore, cancelRequestUploadCore, editRequestCore, confirmRequestSubmissionCore, createStorageAdapter } = await import('../requestUploads.js')
const { initializeTestEnvironment, assertSucceeds, assertFails } = await import('@firebase/rules-unit-testing')
const { doc, setDoc, addDoc, deleteDoc, updateDoc, collection, serverTimestamp, Timestamp } = await import('firebase/firestore')
const { ref, uploadBytes, getDownloadURL, deleteObject } = await import('firebase/storage')
const { submitNewRequest, resolveUnfinished, createUploadTracker, uploadAttachments, safeStorageFileName, pendingUploadState, STALE_UPLOAD_MS } = await import('../../src/utils/requestUpload.js')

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
function newRequestArgs(as, list, { failUrlAt = null, failComplete = false, loseResponse = false, afterComplete = null, cancelStorage = storage, completeStorage = storage, onCreated = null } = {}) {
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
      await completeRequestAttachmentsCore(adminDb, completeStorage, as, { requestId: id, attachments: uploaded.map(({ name, storagePath }) => ({ name, storagePath })) })
      await afterComplete?.(id)
      if (loseResponse) throw Object.assign(new Error('deadline exceeded'), { code: 'functions/deadline-exceeded' }) // 後端已完成，回應遺失
    },
    cancel: (id) => cancelRequestUploadCore(adminDb, cancelStorage, as, { requestId: id }),
    confirm: (id, storagePaths) => confirmRequestSubmissionCore(adminDb, as, { requestId: id, storagePaths }),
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
  assert.equal(r.leftover.id, id)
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

test('完成後引用的複本在 final/：提交人(仍是待審核)用客戶端 SDK 新增、覆蓋、刪除 final/ 底下的物件都被 Storage 規則擋，原本的上傳位置不受影響', async () => {
  const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(1)))
  assert.equal(r.ok, true)
  const d = await adminRead(r.id)
  const finalPath = d.attachments[0].storagePath
  assert.match(finalPath, /\/final\/[^/]+$/)
  const mine = ctxAs(SUBMITTER).storage()
  const before = await bucket().file(finalPath).download()
  await assertFails(uploadBytes(ref(mine, finalPath), new Uint8Array([9, 9, 9]), { contentType: 'application/pdf' })) // 覆蓋
  await assertFails(deleteObject(ref(mine, finalPath))) // 刪除
  await assertFails(uploadBytes(ref(mine, `attachments/${r.id}/final/brand-new.pdf`), new Uint8Array(3), { contentType: 'application/pdf' })) // 在 final/ 新增
  await assertFails(uploadBytes(ref(mine, `attachments/${r.id}/final/sub/x.pdf`), new Uint8Array(3), { contentType: 'application/pdf' }))
  assert.deepEqual((await bucket().file(finalPath).download())[0], before[0], '內容完全沒被動到')
  await assertSucceeds(uploadBytes(ref(mine, `attachments/${r.id}/another-upload.pdf`), new Uint8Array(3), { contentType: 'application/pdf' })) // 原本的上傳位置照舊可用(編輯時新增附件要用)
})

test('完成後客戶端直接改附件清單被 Firestore 規則擋(只能走 editRequest)：寫入、清空、解除或加上鎖都不行', async () => {
  const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(2)))
  const mineDb = ctxAs(SUBMITTER).firestore()
  await assertFails(updateDoc(doc(mineDb, 'requests', r.id), { attachments: [] }))
  await assertFails(updateDoc(doc(mineDb, 'requests', r.id), { attachments: [{ name: 'x', url: 'https://x/x', size: 1 }] }))
  await assertFails(updateDoc(doc(mineDb, 'requests', r.id), { pendingAttachments: 3 }))
  await assertSucceeds(updateDoc(doc(mineDb, 'requests', r.id), { projectName: '只改欄位照常可以' })) // 其他欄位正常編輯
  assert.equal((await adminRead(r.id)).attachments.length, 2)
})

test('編輯(真實規則)：客戶端上傳新檔案後呼叫後端編輯 —— 新增、替換、移除都由後端寫入；失敗時原附件完整保留', async () => {
  const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(2)))
  const mineStorage = ctxAs(SUBMITTER).storage()
  const loaded = (await adminRead(r.id)).attachments.map((a) => a.storagePath)
  await uploadBytes(ref(mineStorage, `attachments/${r.id}/add-1.pdf`), new Uint8Array(7), { contentType: 'application/pdf' })
  // 替換第一個、移除第二個
  await editRequestCore(adminDb, storage, SUBMITTER, { requestId: r.id, fields: { projectName: '編輯後' }, attachments: { expected: loaded, remove: loaded, add: [{ name: '新.pdf', storagePath: `attachments/${r.id}/add-1.pdf` }] } })
  const after = await adminRead(r.id)
  assert.equal(after.projectName, '編輯後')
  assert.deepEqual(after.attachments.map((a) => a.sourcePath), [`attachments/${r.id}/add-1.pdf`])
  assert.match(after.attachments[0].storagePath, new RegExp(`^attachments/${r.id}/final/[0-9a-f]{12}-0-add-1\.pdf$`))
  assert.deepEqual(await objectsUnder(r.id), [after.attachments[0].storagePath])
  // 失敗(新增的檔案根本沒上傳)：原附件與欄位都不變
  await assert.rejects(editRequestCore(adminDb, storage, SUBMITTER, { requestId: r.id, fields: { projectName: '不該寫入' }, attachments: { expected: after.attachments.map((a) => a.storagePath), remove: [], add: [{ name: 'x', storagePath: `attachments/${r.id}/ghost.pdf` }] } }), (e) => e.details.code === 'missing-object')
  const still = await adminRead(r.id)
  assert.equal(still.projectName, '編輯後')
  assert.deepEqual(still.attachments, after.attachments)
})

test('同時編輯同一筆需求的附件(兩個分頁，真實規則與 Storage)：只有一個存得進去，另一個被拒，不覆蓋對方，自己這次的複本被清掉', async () => {
  const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(1)))
  const loaded = (await adminRead(r.id)).attachments.map((a) => a.storagePath)
  async function tab(name) {
    const as = ctxAs(SUBMITTER)
    const tracker = createUploadTracker(r.id, (p) => deleteObject(ref(as.storage(), p)))
    try {
      const uploaded = await uploadAttachments({
        files: [{ name, size: 5, data: new Uint8Array(5) }], tracker,
        makePath: (f, i) => `attachments/${r.id}/${safeStorageFileName(f.name, i)}`,
        storageApi: {
          upload: (p, f) => uploadBytes(ref(as.storage(), p), f.data, { contentType: 'application/pdf' }),
          getUrl: (p) => getDownloadURL(ref(as.storage(), p)),
        },
      })
      await editRequestCore(adminDb, storage, SUBMITTER, { requestId: r.id, attachments: { expected: loaded, remove: [], add: uploaded.map(({ name: n, storagePath }) => ({ name: n, storagePath })) } })
      return { ok: true }
    } catch (e) {
      await tracker.cleanup() // 失敗時客戶端只清自己這次上傳的原檔
      return { ok: false, code: e.details?.code }
    }
  }
  const [x, y] = await Promise.all([tab('x.pdf'), tab('y.pdf')])
  assert.equal([x.ok, y.ok].filter(Boolean).length, 1)
  assert.equal((x.ok ? y : x).code, 'attachments-changed')
  const d = await adminRead(r.id)
  assert.equal(d.attachments.length, 2)
  assert.deepEqual((await objectsUnder(r.id)).sort(), d.attachments.map((a) => a.storagePath).sort(), '資料夾只剩被引用的複本(輸的那個的原檔與複本都已清掉)')
})

test('完成成功 → 回應遺失 → 主管核准 → 重試：取消被拒，確認同一次提交後恢復成功，不重複建立、已完成的附件完整保留', async () => {
  const before = (await allRequestIds()).length
  const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(2), {
    loseResponse: true,
    afterComplete: (id) => adminDb.collection('requests').doc(id).update({ status: 'assigned', reviewedBy: MANAGER }), // 主管在回應遺失期間核准
  }))
  assert.equal(r.ok, true)
  assert.equal(r.recovered, true)
  assert.equal((await allRequestIds()).length, before + 1, '只有一筆需求')
  const d = await adminRead(r.id)
  assert.equal(d.status, 'assigned')
  assert.equal(d.attachments.length, 2)
  assert.deepEqual((await objectsUnder(r.id)).sort(), d.attachments.map((a) => a.storagePath).sort())
})

test('拒絕情境：其他帳號不能確認別人的提交；未完成的需求取消後確認不成立；別筆需求的路徑對不上', async () => {
  const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(1)))
  const claimed = [`attachments/${r.id}/${(await adminRead(r.id)).attachments[0].storagePath.split('/').pop()}`]
  await assert.rejects(confirmRequestSubmissionCore(adminDb, MANAGER, { requestId: r.id, storagePaths: claimed }), (e) => e.code === 'permission-denied')
  await assert.rejects(confirmRequestSubmissionCore(adminDb, DELEGATE, { requestId: r.id, storagePaths: claimed }), (e) => e.code === 'permission-denied')
  // 別次提交的路徑(同一個帳號、同一筆需求，但檔案不是這次上傳的)
  await assert.rejects(confirmRequestSubmissionCore(adminDb, SUBMITTER, { requestId: r.id, storagePaths: [`attachments/${r.id}/not-mine.pdf`] }), (e) => e.details?.code === 'mismatch')
  // 實際未完成：上傳後還沒呼叫完成
  const db2 = ctxAs(SUBMITTER).firestore()
  const created = await addDoc(collection(db2, 'requests'), { ...fields, attachments: [], pendingAttachments: 1, submittedBy: SUBMITTER, submittedByName: 'x', status: 'pending', createdAt: serverTimestamp() })
  await uploadBytes(ref(ctxAs(SUBMITTER).storage(), `attachments/${created.id}/u.pdf`), new Uint8Array(4), { contentType: 'application/pdf' })
  await assert.rejects(confirmRequestSubmissionCore(adminDb, SUBMITTER, { requestId: created.id, storagePaths: [`attachments/${created.id}/u.pdf`] }), (e) => e.details?.code === 'not-completed')
  assert.equal((await adminRead(created.id)).pendingAttachments, 1)
})

// 從 Firestore 存下的 URL 實際下載(真實 Storage 規則已載入；網址只把 host 換成 emulator，路徑與 token 原封不動)。
// Emulator 會檢查 token：有效 200、錯誤或沒有 403。驗證層級是 Storage Emulator，不是正式 Cloud Storage。
const emulatorHost = () => (process.env.STORAGE_EMULATOR_HOST.startsWith('http') ? process.env.STORAGE_EMULATOR_HOST : `http://${process.env.STORAGE_EMULATOR_HOST}`)
async function downloadFromFirestoreUrl(url, token) {
  const u = new URL(url)
  assert.equal(u.hostname, 'firebasestorage.googleapis.com')
  const r = await fetch(emulatorHost() + u.pathname + (token === undefined ? u.search : `?alt=media&token=${token}`))
  return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()) }
}

test('提交完成後，從 Firestore 讀出的每個附件 URL 都能實際下載：有效 token 200 且位元組與上傳的相同，錯誤 token 被拒；0/1/10 個附件', async () => {
  for (const n of [0, 1, 10]) {
    const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(n)))
    assert.equal(r.ok, true)
    const d = await adminRead(r.id)
    assert.equal(d.attachments.length, n)
    for (const [i, a] of d.attachments.entries()) {
      const ok = await downloadFromFirestoreUrl(a.url)
      assert.equal(ok.status, 200)
      assert.equal(ok.bytes.length, 100 + i, '下載到的就是第 i 個檔案(長度 100+i)')
      assert.equal((await downloadFromFirestoreUrl(a.url, 'WRONG')).status, 403)
    }
  }
})

test('完成成功 → 回應遺失 → 主管核准 → 重試恢復成功後，Firestore 的 URL 仍然能下載同一份內容(重試沒有重設 token 或換複本)', async () => {
  const r = await submitNewRequest(newRequestArgs(SUBMITTER, files(2), {
    loseResponse: true,
    afterComplete: (id) => adminDb.collection('requests').doc(id).update({ status: 'assigned', reviewedBy: MANAGER }),
  }))
  assert.equal(r.ok, true)
  assert.equal(r.recovered, true)
  const d = await adminRead(r.id)
  assert.equal(d.attachments.length, 2)
  for (const [i, a] of d.attachments.entries()) {
    const ok = await downloadFromFirestoreUrl(a.url)
    assert.equal(ok.status, 200)
    assert.equal(ok.bytes.length, 100 + i)
  }
})

// ── 自動取消不能刪受保護的 final/ 複本：從前端的 submitNewRequest 開始，串到實際的完成與取消後端核心 ─────────────────────
// Storage Emulator 不會自己回 412、也不會讓複製「結果不明」，所以用可控制結果的 Storage 轉接(第 2 個檔案的複製注入故障)模擬：
//   412：目的路徑被別人的物件佔住，複製被拒；unknown：複製其實成功了，但回應遺失(網路錯誤)；no-generation：複製成功，回應沒有 generation。
// 第 1 個檔案的複製是正常的：它由完成這一邊用自己記錄的 generation 清掉。第 2 個檔案的複本(或佔住路徑的物件)必須保留，需求保留且明確標示清理未完成。
function faultyStorage(kind) {
  const calls = { remove: [], copy: [] }
  const s = {
    ...storage,
    copy: async (src, dest, o) => {
      calls.copy.push(dest)
      if (calls.copy.length !== 2) return storage.copy(src, dest, o)
      if (kind === '412') { await bucket().file(dest).save('foreign-object-at-dest', { contentType: 'application/pdf' }); throw Object.assign(new Error('412 Precondition Failed'), { code: 412 }) }
      const res = await storage.copy(src, dest, o)
      if (kind === 'unknown') throw new Error('socket hang up')
      return { ...res, generation: null }
    },
    remove: async (p, opts) => { calls.remove.push({ path: p, opts }); return storage.remove(p, opts) },
  }
  return { s, calls }
}

for (const [kind, reason] of [['412', 'copy-rejected'], ['unknown', 'copy-outcome-unknown'], ['no-generation', 'copy-generation-missing']]) {
  test(`自動取消(${kind})：完成時第 2 個複本的複製${kind === '412' ? '回 412' : kind === 'unknown' ? '結果不明' : '沒有 generation'} → 取消不刪受保護的 final/，需求與待人工清理記錄仍在，標示清理未完成；重試不誤報成功、不建立重複需求`, async () => {
    const { s, calls } = faultyStorage(kind)
    let id
    const args = newRequestArgs(SUBMITTER, files(2), { completeStorage: s, cancelStorage: s, onCreated: (x) => { id = x } })
    const r = await submitNewRequest(args)
    assert.equal(r.ok, false)
    assert.equal(r.recovered, undefined)
    assert.equal(r.cleanupIncomplete, true)
    assert.equal(r.cleanupManual, true)
    assert.equal(r.cancelError.details.code, 'cleanup-manual')
    assert.equal(r.leftover.id, id, '需求保留，前端記住它，不會另建一筆')
    assert.deepEqual(await allRequestIds(), [id])

    const dest = calls.copy[1]
    const finals = (await objectsUnder(id)).filter((p) => p.includes('/final/'))
    assert.deepEqual(finals, [dest], '第 1 個複本由完成用自己記錄的 generation 清掉；第 2 個(受保護)保留')
    assert.ok(!calls.remove.some((c) => c.path === dest), '完成與取消都沒有對受保護的複本送出刪除')
    const firstCopyRemoves = calls.remove.filter((c) => c.path.includes('/final/'))
    assert.equal(firstCopyRemoves.length, 1)
    assert.ok(firstCopyRemoves[0].opts?.ifGenerationMatch, '被清掉的那個複本有帶 generation 前置條件')
    if (kind === '412') assert.equal((await bucket().file(dest).download())[0].toString(), 'foreign-object-at-dest', '佔住路徑的別人物件原封不動')

    const d = await adminRead(id)
    assert.equal(pendingUploadState(d, Date.now()), 'cancelling')
    assert.deepEqual(d.attachments, [])
    assert.deepEqual(d.cleanupProtectedPaths, [dest])
    assert.equal(d.pendingFinalCleanup.length, 1)
    assert.equal(d.pendingFinalCleanup[0].path, dest)
    assert.equal(d.pendingFinalCleanup[0].retry, 'manual')
    assert.equal(d.pendingFinalCleanup[0].reason, reason)

    // 重試(下一次送出前的 resolveUnfinished)：仍然是「需人工確認」，不是已取消、不是已完成，沒有新需求，物件仍在
    for (let i = 0; i < 2; i++) {
      const again = await resolveUnfinished({ id, storagePaths: r.leftover.storagePaths, cancel: args.cancel, confirm: args.confirm })
      assert.equal(again.state, 'manual')
    }
    assert.deepEqual(await allRequestIds(), [id])
    assert.ok((await objectsUnder(id)).includes(dest))
    assert.ok(!calls.remove.some((c) => c.path === dest))
    assert.equal((await adminRead(id)).cleanupAttempts, 3)
    assert.ok(await keepStillThere())
  })
}

test('自動取消的受保護複本被人工處理(刪掉該物件)之後，再取消一次成功：需求刪除、資料夾乾淨', async () => {
  const { s, calls } = faultyStorage('unknown')
  let id
  const args = newRequestArgs(SUBMITTER, files(2), { completeStorage: s, cancelStorage: s, onCreated: (x) => { id = x } })
  const r = await submitNewRequest(args)
  assert.equal(r.cleanupManual, true)
  await storage.remove(calls.copy[1]) // 工程人員確認是孤兒後，在主控台刪掉
  const again = await resolveUnfinished({ id, storagePaths: r.leftover.storagePaths, cancel: args.cancel, confirm: args.confirm })
  assert.equal(again.state, 'cancelled')
  assert.equal(await adminRead(id), null)
  assert.deepEqual(await objectsUnder(id), [])
  assert.ok(await keepStillThere())
})
