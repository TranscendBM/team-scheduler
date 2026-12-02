// completeRequestAttachmentsCore / cancelRequestUploadCore 整合測試 —— 連本機 Firestore + Storage Emulator(不是正式專案)。
// 執行方式：從專案根目錄跑 npm run test:rules(需要 firestore 與 storage 兩個 emulator)。
// 不需要 Functions emulator：核心函式不綁 onCall，直接呼叫；Storage 用跟正式環境同一份轉接(createStorageAdapter)對 Emulator。
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'
process.env.STORAGE_EMULATOR_HOST = process.env.STORAGE_EMULATOR_HOST || '127.0.0.1:9199'
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-team-scheduler-rules'

const { initializeApp } = await import('firebase-admin/app')
const { getFirestore } = await import('firebase-admin/firestore')
const { getStorage } = await import('firebase-admin/storage')
const { completeRequestAttachmentsCore, cancelRequestUploadCore, createStorageAdapter } = await import('../requestUploads.js')
const { reviewRequestCore } = await import('../index.js')
const { attachmentLockState } = await import('../requestReview.js')

const db = getFirestore()
const bucket = () => getStorage().bucket()
const storage = createStorageAdapter(bucket)
const MANAGER = 'manager@example.com'
const PLANNER = 'planner@example.com'
const OTHER = 'other@example.com'
const DES_A = 'designer.a@example.com'

async function reset() {
  for (const c of ['users', 'requests', 'settings']) {
    const snap = await db.collection(c).get()
    await Promise.all(snap.docs.map((d) => d.ref.delete()))
  }
  await bucket().deleteFiles({ prefix: 'attachments/', force: true })
  await bucket().deleteFiles({ prefix: 'avatars/', force: true })
  const u = (email, extra) => db.collection('users').doc(email).set({ email, active: true, ...extra })
  await u(MANAGER, { role: 'manager', displayName: 'Manager' })
  await u(PLANNER, { role: 'planner', displayName: 'Planner' })
  await u(OTHER, { role: 'planner', displayName: 'Other' })
  await u(DES_A, { role: 'designer', displayName: 'Designer A' })
}
test.beforeEach(reset)

const putRequest = (id, extra = {}) => db.collection('requests').doc(id).set({
  projectName: 'P', region: 'SD1', docTypes: ['Banner'], dueDate: '2026-12-01', description: '', urgent: false,
  submittedBy: PLANNER, status: 'pending', attachments: [], pendingAttachments: 1, ...extra,
})
const getRequest = async (id) => (await db.collection('requests').doc(id).get()).data()
const exists = async (id) => (await db.collection('requests').doc(id).get()).exists
const putObject = (path, size = 10) => bucket().file(path).save(Buffer.alloc(size, 1), { contentType: 'application/pdf' })
const objectsOf = async (id) => (await storage.list(`attachments/${id}/`)).map((o) => o.path).sort()
const names = (id, n) => Array.from({ length: n }, (_, i) => `attachments/${id}/f${i}.pdf`)
const upload = async (id, n) => { for (const p of names(id, n)) await putObject(p) }
const declare = (id, n) => names(id, n).map((p, i) => ({ name: `原始檔名${i}.pdf`, storagePath: p }))
const complete = (id, atts, who = PLANNER, opts) => completeRequestAttachmentsCore(db, storage, who, { requestId: id, attachments: atts }, opts)
const cancel = (id, who = PLANNER, opts, st = storage) => cancelRequestUploadCore(db, st, who, { requestId: id }, opts)
const approve = (id) => reviewRequestCore(db, MANAGER, { action: 'approve', requestId: id, changes: { assignedDesigners: [DES_A], ccPlanners: [], dueDate: '2026-12-01', comment: '', reviewNote: '' }, base: { dueDate: '2026-12-01' } })

async function rejects(promise, code, detailsCode) {
  await assert.rejects(promise, (e) => {
    assert.equal(e.code, code, `code: ${e.code} / ${e.message}`)
    if (detailsCode) assert.equal(e.details?.code, detailsCode, `details: ${JSON.stringify(e.details)}`)
    return true
  })
}
// 把 storage 轉接包起來，讓指定路徑的刪除失敗
const flaky = (failPaths) => ({ ...storage, remove: async (p) => { if (failPaths.includes(p)) throw new Error('delete failed'); return storage.remove(p) } })

// ── 完成：1、10 個成功 ───────────────────────────────────────────────────────
for (const n of [1, 10]) {
  test(`完成：${n} 個附件 —— 後端驗證後寫入 metadata(大小與連結來自 Storage)、解除審核鎖，之後可核准`, async () => {
    await putRequest('r', { pendingAttachments: n })
    await upload('r', n)
    const res = await complete('r', declare('r', n))
    assert.equal(res.ok, true)
    const r = await getRequest('r')
    assert.equal(r.pendingAttachments, 0)
    assert.equal(attachmentLockState(r), 'settled')
    assert.ok(r.attachmentsCompletedAt)
    assert.equal(r.attachments.length, n)
    for (const [i, a] of r.attachments.entries()) {
      assert.equal(a.storagePath, `attachments/r/f${i}.pdf`)
      assert.equal(a.name, `原始檔名${i}.pdf`)
      assert.equal(a.size, 10)
      const u = new URL(a.url)
      assert.equal(u.hostname, 'firebasestorage.googleapis.com')
      assert.equal(decodeURIComponent(u.pathname.split('/o/')[1]), a.storagePath)
      assert.ok(u.searchParams.get('token'), '下載連結要帶憑證')
    }
    await approve('r')
    assert.equal((await getRequest('r')).status, 'assigned')
  })
}

test('完成：客戶端寫的大小與連結一律不採用(只收 name 與 storagePath)', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await putObject('attachments/r/f0.pdf', 77)
  await complete('r', [{ name: 'x.pdf', storagePath: 'attachments/r/f0.pdf', size: 1, url: 'https://evil.example/x' }])
  const a = (await getRequest('r')).attachments[0]
  assert.equal(a.size, 77)
  assert.ok(a.url.startsWith('https://firebasestorage.googleapis.com/'))
})

test('完成：沒有附件的需求(沒有鎖)不需要完成，直接可審核；對它呼叫完成被拒', async () => {
  await putRequest('none', { pendingAttachments: 0 })
  await approve('none')
  await putRequest('legacy2')
  await db.collection('requests').doc('legacy2').update({ pendingAttachments: (await import('firebase-admin/firestore')).FieldValue.delete() })
  await rejects(complete('legacy2', declare('legacy2', 1)), 'failed-precondition', 'already-settled')
  await rejects(complete('none', []), 'invalid-argument', 'no-attachments')
})

test('完成：11 個被拒；異常旗標(建立時宣告超過 10)的需求也不能解鎖', async () => {
  await putRequest('r', { pendingAttachments: 10 })
  await upload('r', 11)
  await rejects(complete('r', declare('r', 11)), 'invalid-argument', 'too-many')
  assert.equal((await getRequest('r')).pendingAttachments, 10)
  await putRequest('big', { pendingAttachments: 11 })
  await upload('big', 10)
  await rejects(complete('big', declare('big', 10)), 'failed-precondition', 'invalid-flag')
})

// ── 完成：不能解鎖的情況 ───────────────────────────────────────────────────────
test('完成：路徑重複、別筆需求的路徑、不合法檔名、沒有名稱都被拒，需求維持鎖定', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  const [a, b] = declare('r', 2)
  await rejects(complete('r', [a, { ...a, name: '另一個名字' }]), 'invalid-argument', 'duplicate-path')
  await rejects(complete('r', [a, { name: 'x', storagePath: 'attachments/other/f0.pdf' }]), 'invalid-argument', 'invalid-path')
  await rejects(complete('r', [a, { name: 'x', storagePath: 'attachments/r/sub/f1.pdf' }]), 'invalid-argument', 'invalid-path')
  await rejects(complete('r', [a, { name: 'x', storagePath: 'attachments/r/bad name.pdf' }]), 'invalid-argument', 'invalid-path')
  await rejects(complete('r', [a, { ...b, name: '' }]), 'invalid-argument', 'invalid-name')
  assert.equal((await getRequest('r')).pendingAttachments, 2)
})

test('完成：數量不符(宣告 3 個只回填 2 個)被拒', async () => {
  await putRequest('r', { pendingAttachments: 3 })
  await upload('r', 2)
  await rejects(complete('r', declare('r', 2)), 'failed-precondition', 'count-mismatch')
  assert.equal((await getRequest('r')).pendingAttachments, 3)
})

test('完成：缺檔(宣告的物件不在 Storage)、多餘物件(資料夾裡有沒列出的檔案)、空檔、超過 10MB 都被拒', async () => {
  await putRequest('miss', { pendingAttachments: 2 })
  await putObject('attachments/miss/f0.pdf')
  await rejects(complete('miss', declare('miss', 2)), 'failed-precondition', 'missing-object')
  await putRequest('extra', { pendingAttachments: 1 })
  await upload('extra', 1)
  await putObject('attachments/extra/stray.pdf')
  await rejects(complete('extra', declare('extra', 1)), 'failed-precondition', 'unlisted-objects')
  await putRequest('empty', { pendingAttachments: 1 })
  await putObject('attachments/empty/f0.pdf', 0)
  await rejects(complete('empty', declare('empty', 1)), 'failed-precondition', 'invalid-object-size')
  await putRequest('huge', { pendingAttachments: 1 })
  await putObject('attachments/huge/f0.pdf', 10 * 1024 * 1024 + 1)
  await rejects(complete('huge', declare('huge', 1)), 'failed-precondition', 'invalid-object-size')
  for (const id of ['miss', 'extra', 'empty', 'huge']) assert.ok((await getRequest(id)).pendingAttachments > 0)
})

test('完成：異常旗標(null、字串、負數、小數、布林、超過上限)都不能解鎖，核准也一致被擋', async () => {
  for (const [i, bad] of [null, '1', '0', -1, 1.5, true, 11, 0.5].entries()) {
    const id = `odd${i}`
    await putRequest(id, { pendingAttachments: bad })
    await upload(id, 1)
    await rejects(complete(id, declare(id, 1)), 'failed-precondition', 'invalid-flag')
    await rejects(approve(id), 'failed-precondition', 'attachments-pending')
    assert.equal((await getRequest(id)).pendingAttachments, bad)
    assert.equal((await getRequest(id)).status, 'pending')
  }
})

test('完成：只有提交人本人可以完成；別人、主管、已停用帳號都不行；非待審核也不行', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  await rejects(complete('r', declare('r', 1), OTHER), 'permission-denied')
  await rejects(complete('r', declare('r', 1), MANAGER), 'permission-denied')
  await db.collection('users').doc(PLANNER).update({ active: false })
  await rejects(complete('r', declare('r', 1)), 'permission-denied')
  await db.collection('users').doc(PLANNER).update({ active: true })
  await putRequest('done', { status: 'assigned', pendingAttachments: 1 })
  await upload('done', 1)
  await rejects(complete('done', declare('done', 1)), 'failed-precondition', 'not-pending')
  await rejects(complete('missing', declare('missing', 1)), 'not-found')
  assert.equal((await getRequest('r')).pendingAttachments, 1)
})

test('完成：重試安全 —— 同一份附件再呼叫一次回報已完成，不重複寫入', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  await complete('r', declare('r', 2))
  const first = await getRequest('r')
  const again = await complete('r', declare('r', 2))
  assert.equal(again.alreadyCompleted, true)
  assert.deepEqual((await getRequest('r')).attachments, first.attachments)
  await rejects(complete('r', declare('r', 1)), 'failed-precondition', 'already-settled') // 不同的附件清單不能趁機改
})

// ── 取消 ───────────────────────────────────────────────────────────────────
test('取消：完成先成功 → 取消被拒，不刪任何檔案', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  await complete('r', declare('r', 2))
  await rejects(cancel('r'), 'failed-precondition', 'already-completed')
  assert.deepEqual(await objectsOf('r'), names('r', 2))
  assert.equal((await getRequest('r')).attachments.length, 2)
})

test('取消：取消先成功 → 之後的完成回填被拒(文件保留在取消中，或已刪除)', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  // 清理失敗 → 文件保留為 cancelling，仍然阻止回填
  await rejects(cancel('r', PLANNER, undefined, flaky([names('r', 2)[0]])), 'internal', 'cleanup-incomplete')
  await rejects(complete('r', declare('r', 2)), 'failed-precondition', 'cancelled')
  assert.equal(attachmentLockState(await getRequest('r')), 'cancelling')
  // 清理成功、文件刪除後也被拒
  await cancel('r')
  assert.equal(await exists('r'), false)
  await rejects(complete('r', declare('r', 2)), 'not-found')
})

test('取消：完成已經通過 Storage 驗證、寫入交易開始之前被取消 → 完成被拒，檔案與文件都被清掉，沒有留下指向已刪檔案的需求', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  await rejects(complete('r', declare('r', 2), PLANNER, { hooks: { beforeCommit: () => cancel('r') } }), 'not-found')
  assert.equal(await exists('r'), false)
  assert.deepEqual(await objectsOf('r'), [])
})

test('取消：取得取消權之後、清理進行中，另一個分頁才來回填 → 被拒', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  let lateErr
  await cancel('r', PLANNER, { hooks: { afterLock: async () => { try { await complete('r', declare('r', 2)) } catch (e) { lateErr = e } } } })
  assert.equal(lateErr.code, 'failed-precondition')
  assert.equal(lateErr.details.code, 'cancelled')
  assert.equal(await exists('r'), false)
  assert.deepEqual(await objectsOf('r'), [])
})

test('取消：同時呼叫完成與取消(多輪)—— 結果一定二選一：完成且檔案都在，或已取消且檔案與文件都清掉，不會出現指向已刪檔案的需求', async () => {
  for (let i = 0; i < 8; i++) {
    const id = `race${i}`
    await putRequest(id, { pendingAttachments: 2 })
    await upload(id, 2)
    const [c, x] = await Promise.allSettled([complete(id, declare(id, 2)), cancel(id)])
    const doc = await getRequest(id)
    if (doc) {
      assert.equal(c.status, 'fulfilled', `完成成功才可能留下文件: ${c.reason?.message}`)
      assert.equal(attachmentLockState(doc), 'settled')
      assert.deepEqual(await objectsOf(id), names(id, 2), '完成後的附件檔案必須都在')
      assert.equal(x.status, 'rejected')
    } else {
      assert.equal(x.status, 'fulfilled')
      assert.equal(c.status, 'rejected')
      assert.deepEqual(await objectsOf(id), [])
    }
  }
})

test('取消：清理中斷(部分刪不掉)→ 文件保留為取消中並記錄失敗的路徑與次數，不能審核；重試後清乾淨並刪除，不動別筆需求與其他資料夾', async () => {
  await putRequest('r', { pendingAttachments: 3 })
  await upload('r', 3)
  // 別筆需求(已完成的附件)與其他資料夾：不能被動到
  await putRequest('b', { pendingAttachments: 1 })
  await upload('b', 1)
  await complete('b', declare('b', 1))
  await putObject('avatars/someone.png')
  const stuck = names('r', 3)[1]
  await rejects(cancel('r', PLANNER, undefined, flaky([stuck])), 'internal', 'cleanup-incomplete')
  let r = await getRequest('r')
  assert.equal(attachmentLockState(r), 'cancelling')
  assert.equal(r.cleanupAttempts, 1)
  assert.deepEqual(r.cleanupFailedPaths, [stuck])
  assert.deepEqual(await objectsOf('r'), [stuck]) // 其他兩個已刪，卡住的那個還在
  await rejects(approve('r'), 'failed-precondition', 'attachments-pending') // 取消中不能審核
  // 重試(清理從中斷處繼續)
  const res = await cancel('r')
  assert.equal(res.deleted, true)
  assert.equal(await exists('r'), false)
  assert.deepEqual(await objectsOf('r'), [])
  assert.deepEqual(await objectsOf('b'), names('b', 1))
  assert.equal((await getRequest('b')).attachments.length, 1)
  assert.equal((await storage.list('avatars/')).length, 1)
})

test('取消：重試多次仍失敗時每次都累計次數、文件一直保留；沒有物件的需求也能取消', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  const st = flaky(names('r', 1))
  await rejects(cancel('r', PLANNER, undefined, st), 'internal', 'cleanup-incomplete')
  await rejects(cancel('r', PLANNER, undefined, st), 'internal', 'cleanup-incomplete')
  assert.equal((await getRequest('r')).cleanupAttempts, 2)
  await putRequest('empty', { pendingAttachments: 2 })
  await cancel('empty')
  assert.equal(await exists('empty'), false)
})

test('取消：狀態異常(已有附件卻還在上傳中、異常旗標)不動手，也不刪任何檔案', async () => {
  await putRequest('r', { pendingAttachments: 1, attachments: [{ name: 'a', url: 'https://x', size: 1, storagePath: 'attachments/r/f0.pdf' }] })
  await upload('r', 1)
  await rejects(cancel('r'), 'failed-precondition', 'invalid-state')
  assert.deepEqual(await objectsOf('r'), names('r', 1))
  await putRequest('odd', { pendingAttachments: '1' })
  await upload('odd', 1)
  await rejects(cancel('odd'), 'failed-precondition', 'invalid-flag')
  assert.deepEqual(await objectsOf('odd'), names('odd', 1))
  assert.equal(await exists('odd'), true)
})

test('取消：只有提交人或主管；別人、已停用的提交人不行；已審核(非待審核)不行', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  await rejects(cancel('r', OTHER), 'permission-denied')
  await db.collection('users').doc(PLANNER).update({ active: false })
  await rejects(cancel('r'), 'permission-denied')
  await db.collection('users').doc(PLANNER).update({ active: true })
  assert.deepEqual(await objectsOf('r'), names('r', 1))
  await putRequest('assigned', { status: 'assigned', pendingAttachments: 1 })
  await rejects(cancel('assigned'), 'failed-precondition', 'not-pending')
  await cancel('r', MANAGER) // 主管可以
  assert.equal(await exists('r'), false)
})

test('取消中的需求：主管與代理人都不能核准(駁回由 Firestore 規則擋，見 firestore.rules.test.js)', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  await rejects(cancel('r', PLANNER, undefined, flaky(names('r', 1))), 'internal', 'cleanup-incomplete')
  await rejects(approve('r'), 'failed-precondition', 'attachments-pending')
  assert.equal((await getRequest('r')).status, 'pending')
})

test('取消：取得取消權之後需求被審核了(例如 Rules 退回舊版期間舊畫面核准了鎖住的需求)→ 清理完也不刪需求文件，回報狀態已改變', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  await rejects(
    cancel('r', PLANNER, { hooks: { afterLock: () => db.collection('requests').doc('r').update({ status: 'assigned' }) } }),
    'failed-precondition', 'state-changed')
  assert.equal((await getRequest('r')).status, 'assigned')
  assert.equal(await exists('r'), true)
})
