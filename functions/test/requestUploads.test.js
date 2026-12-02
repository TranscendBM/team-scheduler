// requestUploads.js(完成回填、取消、編輯附件、確認提交)整合測試 —— 連本機 Firestore + Storage Emulator(不是正式專案)。
// 執行方式：從專案根目錄跑 npm run test:rules(需要 firestore 與 storage 兩個 emulator)。
// 不需要 Functions emulator：核心函式不綁 onCall，直接呼叫；Storage 用跟正式環境同一份轉接(createStorageAdapter)對 Emulator。
// 競態測試用核心函式的 hooks 明確控制事件順序(驗證後、複製後、取得取消權後)，斷言 Firestore 狀態與 Storage 物件(含內容)都正確。
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'
process.env.STORAGE_EMULATOR_HOST = process.env.STORAGE_EMULATOR_HOST || '127.0.0.1:9199'
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-team-scheduler-rules'

const { initializeApp } = await import('firebase-admin/app')
const { getFirestore, FieldValue } = await import('firebase-admin/firestore')
const { getStorage } = await import('firebase-admin/storage')
const { completeRequestAttachmentsCore, cancelRequestUploadCore, editRequestCore, confirmRequestSubmissionCore, createStorageAdapter } = await import('../requestUploads.js')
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
const putObject = (path, content = 'x', contentType = 'application/pdf') => bucket().file(path).save(Buffer.isBuffer(content) ? content : Buffer.from(typeof content === 'number' ? 'x'.repeat(content) : content), { contentType })
const readObject = async (path) => (await bucket().file(path).download())[0].toString()
const objectsOf = async (id) => (await storage.list(`attachments/${id}/`)).map((o) => o.path).sort()
const drafts = (id, n) => Array.from({ length: n }, (_, i) => `attachments/${id}/f${i}.pdf`)
const finals = (id, n) => Array.from({ length: n }, (_, i) => `attachments/${id}/final/f${i}.pdf`)
const upload = async (id, n, body = (i) => `content-${i}`) => { for (const [i, p] of drafts(id, n).entries()) await putObject(p, body(i)) }
const declare = (id, n) => drafts(id, n).map((p, i) => ({ name: `原始檔名${i}.pdf`, storagePath: p }))
const complete = (id, atts, who = PLANNER, opts) => completeRequestAttachmentsCore(db, storage, who, { requestId: id, attachments: atts }, opts)
const cancel = (id, who = PLANNER, opts, st = storage) => cancelRequestUploadCore(db, st, who, { requestId: id }, opts)
const edit = (id, data, who = PLANNER, opts) => editRequestCore(db, storage, who, { requestId: id, ...data }, opts)
const confirm = (id, paths, who = PLANNER) => confirmRequestSubmissionCore(db, who, { requestId: id, storagePaths: paths })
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
  test(`完成：${n} 個附件 —— 後端驗證後複製成 final/ 複本並引用，解除審核鎖，之後可核准`, async () => {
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
      assert.equal(a.storagePath, `attachments/r/final/f${i}.pdf`, '引用的是客戶端寫不到的複本')
      assert.equal(a.name, `原始檔名${i}.pdf`)
      assert.equal(a.size, `content-${i}`.length)
      assert.ok(a.generation)
      const u = new URL(a.url)
      assert.equal(u.hostname, 'firebasestorage.googleapis.com')
      assert.equal(decodeURIComponent(u.pathname.split('/o/')[1]), a.storagePath)
      assert.ok(u.searchParams.get('token'), '下載連結要帶憑證')
      assert.equal(await readObject(a.storagePath), `content-${i}`)
    }
    // 客戶端上傳的原檔在寫入成功後被刪掉，資料夾只剩複本
    assert.deepEqual(await objectsOf('r'), finals('r', n))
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

test('完成：客戶端直接宣告 final/ 底下的路徑(想引用不是自己上傳的東西)被拒', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await putObject('attachments/r/final/f0.pdf', 5)
  await rejects(complete('r', [{ name: 'x', storagePath: 'attachments/r/final/f0.pdf' }]), 'invalid-argument', 'invalid-path')
})

test('完成：沒有附件的需求(沒有鎖)不需要完成，直接可審核；對它呼叫完成被拒', async () => {
  await putRequest('none', { pendingAttachments: 0 })
  await approve('none')
  await putRequest('legacy2')
  await db.collection('requests').doc('legacy2').update({ pendingAttachments: FieldValue.delete() })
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

test('完成：缺檔、多餘物件、空檔、超過 10MB 都被拒，而且不留下複本', async () => {
  await putRequest('miss', { pendingAttachments: 2 })
  await putObject('attachments/miss/f0.pdf')
  await rejects(complete('miss', declare('miss', 2)), 'failed-precondition', 'missing-object')
  await putRequest('extra', { pendingAttachments: 1 })
  await upload('extra', 1)
  await putObject('attachments/extra/stray.pdf')
  await rejects(complete('extra', declare('extra', 1)), 'failed-precondition', 'unlisted-objects')
  await putRequest('empty', { pendingAttachments: 1 })
  await putObject('attachments/empty/f0.pdf', Buffer.alloc(0))
  await rejects(complete('empty', declare('empty', 1)), 'failed-precondition', 'invalid-object-size')
  await putRequest('huge', { pendingAttachments: 1 })
  await putObject('attachments/huge/f0.pdf', Buffer.alloc(10 * 1024 * 1024 + 1, 1))
  await rejects(complete('huge', declare('huge', 1)), 'failed-precondition', 'invalid-object-size')
  for (const id of ['miss', 'extra', 'empty', 'huge']) {
    assert.ok((await getRequest(id)).pendingAttachments > 0)
    assert.ok(!(await objectsOf(id)).some((p) => p.includes('/final/')))
  }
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

test('完成：重試安全 —— 同一份附件再呼叫一次回報已完成，不重複寫入、複本都還在', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  await complete('r', declare('r', 2))
  const first = await getRequest('r')
  const again = await complete('r', declare('r', 2))
  assert.equal(again.alreadyCompleted, true)
  assert.deepEqual((await getRequest('r')).attachments, first.attachments)
  assert.deepEqual(await objectsOf('r'), finals('r', 2))
  await rejects(complete('r', declare('r', 1)), 'failed-precondition', 'already-settled') // 不同的附件清單不能趁機改
})

// ── 競態：驗證之後、解鎖之前，提交端刪除或覆蓋 ─────────────────────────────────────
test('競態：驗證後、複製前，來源被刪除 → 完成被拒、需求維持鎖定、沒有複本被引用', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  const hooks = { afterVerify: () => bucket().file(drafts('r', 2)[1]).delete() }
  await rejects(complete('r', declare('r', 2), PLANNER, { hooks }), 'failed-precondition', 'object-changed')
  const r = await getRequest('r')
  assert.equal(r.pendingAttachments, 2)
  assert.deepEqual(r.attachments, [])
  assert.ok(!(await objectsOf('r')).some((p) => p.includes('/final/')), '失敗時這次寫出的複本要清掉')
  await rejects(approve('r'), 'failed-precondition', 'attachments-pending')
})

test('競態：驗證後、複製前，來源被覆蓋成別的內容 → 複本與驗證時雜湊不符，完成被拒、需求維持鎖定', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  const hooks = { afterVerify: () => putObject(drafts('r', 2)[0], '被覆蓋成完全不同的內容、長度也不同') }
  await rejects(complete('r', declare('r', 2), PLANNER, { hooks }), 'failed-precondition', 'object-changed')
  assert.equal((await getRequest('r')).pendingAttachments, 2)
  assert.ok(!(await objectsOf('r')).some((p) => p.includes('/final/')))
})

test('競態：複製後、解鎖前，來源被刪除 → 完成成功，需求引用的是驗證過的複本，內容與下載都正確', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  const hooks = { afterCopy: async () => { for (const p of drafts('r', 2)) await bucket().file(p).delete() } }
  await complete('r', declare('r', 2), PLANNER, { hooks })
  const r = await getRequest('r')
  assert.equal(r.pendingAttachments, 0)
  assert.deepEqual(r.attachments.map((a) => a.storagePath), finals('r', 2))
  assert.equal(await readObject(r.attachments[0].storagePath), 'content-0')
  assert.equal(await readObject(r.attachments[1].storagePath), 'content-1')
  assert.deepEqual(await objectsOf('r'), finals('r', 2))
})

test('競態：複製後、解鎖前，來源被覆蓋 → 完成成功，需求仍指向原本驗證過的版本(複本)，不是被覆蓋的新內容', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1, () => '原本驗證過的內容')
  const hooks = { afterCopy: () => putObject(drafts('r', 1)[0], '提交端事後覆蓋的內容') }
  await complete('r', declare('r', 1), PLANNER, { hooks })
  const a = (await getRequest('r')).attachments[0]
  assert.equal(a.storagePath, 'attachments/r/final/f0.pdf')
  assert.equal(await readObject(a.storagePath), '原本驗證過的內容')
  assert.equal(a.size, Buffer.byteLength('原本驗證過的內容'))
})

test('競態：複製後、解鎖前，另一個分頁取消 → 完成被拒，這次寫出的複本被清掉，需求與檔案都不留', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  await rejects(complete('r', declare('r', 2), PLANNER, { hooks: { afterCopy: () => cancel('r') } }), 'not-found')
  assert.equal(await exists('r'), false)
  assert.deepEqual(await objectsOf('r'), [])
})

test('競態：取消取得取消權但清理失敗(需求保留為取消中) → 完成被拒且清掉自己寫出的複本；文件仍保留可重試', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  const hooks = {
    afterCopy: () => cancel('r', PLANNER, undefined, flaky(['attachments/r/f0.pdf'])).catch((e) => { assert.equal(e.details.code, 'cleanup-incomplete') }),
  }
  await rejects(complete('r', declare('r', 1), PLANNER, { hooks }), 'failed-precondition', 'cancelled')
  assert.equal(attachmentLockState(await getRequest('r')), 'cancelling')
  assert.ok(!(await objectsOf('r')).some((p) => p.includes('/final/')), '複本已被清掉，沒有被引用')
  await cancel('r') // 重試清理
  assert.equal(await exists('r'), false)
  assert.deepEqual(await objectsOf('r'), [])
})

test('競態：兩個完成呼叫同時進來(同一份附件) → 都成功，已被引用的複本不會被另一個呼叫的收尾刪掉', async () => {
  for (let i = 0; i < 5; i++) {
    const id = `dup${i}`
    await putRequest(id, { pendingAttachments: 2 })
    await upload(id, 2)
    const settled = await Promise.allSettled([complete(id, declare(id, 2)), complete(id, declare(id, 2))])
    assert.ok(settled.some((s) => s.status === 'fulfilled'), '至少一個成功')
    const r = await getRequest(id)
    assert.equal(r.pendingAttachments, 0)
    assert.deepEqual(r.attachments.map((a) => a.storagePath), finals(id, 2))
    for (const [k, a] of r.attachments.entries()) assert.equal(await readObject(a.storagePath), `content-${k}`, '被引用的複本必須完整存在')
  }
})

// ── 取消 ───────────────────────────────────────────────────────────────────
test('取消：完成先成功 → 取消被拒，不刪任何檔案', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  await complete('r', declare('r', 2))
  await rejects(cancel('r'), 'failed-precondition', 'already-completed')
  assert.deepEqual(await objectsOf('r'), finals('r', 2))
  assert.equal((await getRequest('r')).attachments.length, 2)
})

test('取消：取消先成功 → 之後的完成回填被拒(文件保留在取消中，或已刪除)', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  await rejects(cancel('r', PLANNER, undefined, flaky([drafts('r', 2)[0]])), 'internal', 'cleanup-incomplete')
  await rejects(complete('r', declare('r', 2)), 'failed-precondition', 'cancelled')
  assert.equal(attachmentLockState(await getRequest('r')), 'cancelling')
  await cancel('r')
  assert.equal(await exists('r'), false)
  await rejects(complete('r', declare('r', 2)), 'not-found')
})

test('取消：完成已經通過 Storage 驗證、複製之前被取消 → 完成被拒(來源已被取消清掉)，檔案與文件都被清掉，沒有留下指向已刪檔案的需求', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  await rejects(complete('r', declare('r', 2), PLANNER, { hooks: { afterVerify: () => cancel('r') } }), 'failed-precondition', 'object-changed')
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

test('取消：同時呼叫完成與取消(多輪)—— 結果一定二選一：完成且複本都在；或完成被拒、不留任何被引用的複本(文件已刪，或保留為取消中等重試，重試後清乾淨)', async () => {
  const outcomes = new Set()
  for (let i = 0; i < 12; i++) {
    const id = `race${i}`
    await putRequest(id, { pendingAttachments: 2 })
    await upload(id, 2)
    const [c, x] = await Promise.allSettled([complete(id, declare(id, 2)), cancel(id)])
    const doc = await getRequest(id)
    if (c.status === 'fulfilled') {
      outcomes.add('completed')
      assert.equal(x.status, 'rejected')
      assert.equal(attachmentLockState(doc), 'settled')
      assert.deepEqual(await objectsOf(id), finals(id, 2), '完成後引用的複本必須都在')
    } else {
      outcomes.add('cancelled')
      assert.ok(!doc || (attachmentLockState(doc) === 'cancelling' && doc.attachments.length === 0), '完成被拒時文件不能是已解鎖的')
      if (doc) { // 取消的清理跟完成的複製交錯，保留為取消中：再取消一次就清乾淨
        assert.equal(x.status, 'rejected')
        await cancel(id)
      }
      assert.equal(await exists(id), false)
      assert.deepEqual(await objectsOf(id), [])
    }
  }
  assert.ok(outcomes.size >= 1)
})

test('取消：清理中斷(部分刪不掉)→ 文件保留為取消中並記錄失敗的路徑與次數，不能審核；重試後清乾淨並刪除，不動別筆需求與其他資料夾', async () => {
  await putRequest('r', { pendingAttachments: 3 })
  await upload('r', 3)
  await putRequest('b', { pendingAttachments: 1 })
  await upload('b', 1)
  await complete('b', declare('b', 1))
  await putObject('avatars/someone.png')
  const stuck = drafts('r', 3)[1]
  await rejects(cancel('r', PLANNER, undefined, flaky([stuck])), 'internal', 'cleanup-incomplete')
  const r = await getRequest('r')
  assert.equal(attachmentLockState(r), 'cancelling')
  assert.equal(r.cleanupAttempts, 1)
  assert.deepEqual(r.cleanupFailedPaths, [stuck])
  assert.deepEqual(await objectsOf('r'), [stuck])
  await rejects(approve('r'), 'failed-precondition', 'attachments-pending')
  const res = await cancel('r')
  assert.equal(res.deleted, true)
  assert.equal(await exists('r'), false)
  assert.deepEqual(await objectsOf('r'), [])
  assert.deepEqual(await objectsOf('b'), finals('b', 1))
  assert.equal((await getRequest('b')).attachments.length, 1)
  assert.equal((await storage.list('avatars/')).length, 1)
})

test('取消：完成寫出一半的複本(final/)也會被取消清掉', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  await putObject('attachments/r/final/f0.pdf', 'half-written copy')
  await cancel('r')
  assert.equal(await exists('r'), false)
  assert.deepEqual(await objectsOf('r'), [])
})

test('取消：重試多次仍失敗時每次都累計次數、文件一直保留；沒有物件的需求也能取消', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  const st = flaky(drafts('r', 1))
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
  assert.deepEqual(await objectsOf('r'), drafts('r', 1))
  await putRequest('odd', { pendingAttachments: '1' })
  await upload('odd', 1)
  await rejects(cancel('odd'), 'failed-precondition', 'invalid-flag')
  assert.deepEqual(await objectsOf('odd'), drafts('odd', 1))
  assert.equal(await exists('odd'), true)
})

test('取消：只有提交人或主管；別人、已停用的提交人不行；已審核(非待審核)不行', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  await rejects(cancel('r', OTHER), 'permission-denied')
  await db.collection('users').doc(PLANNER).update({ active: false })
  await rejects(cancel('r'), 'permission-denied')
  await db.collection('users').doc(PLANNER).update({ active: true })
  assert.deepEqual(await objectsOf('r'), drafts('r', 1))
  await putRequest('assigned', { status: 'assigned', pendingAttachments: 1 })
  await rejects(cancel('assigned'), 'failed-precondition', 'not-pending')
  await cancel('r', MANAGER)
  assert.equal(await exists('r'), false)
})

test('取消中的需求：主管與代理人都不能核准(駁回由 Firestore 規則擋，見 firestore.rules.test.js)', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  await rejects(cancel('r', PLANNER, undefined, flaky(drafts('r', 1))), 'internal', 'cleanup-incomplete')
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

// ── 編輯附件(新增、移除、替換)與欄位 ───────────────────────────────────────────
const legacyAtt = (id, i) => ({ name: `舊${i}.pdf`, url: `https://firebasestorage.googleapis.com/v0/b/b/o/attachments%2F${id}%2Fold${i}.pdf?alt=media&token=t`, size: 5, storagePath: `attachments/${id}/old${i}.pdf` })
const seedLegacy = async (id, n, extra = {}) => {
  await putRequest(id, { pendingAttachments: 0, attachments: Array.from({ length: n }, (_, i) => legacyAtt(id, i)), ...extra })
  for (let i = 0; i < n; i++) await putObject(`attachments/${id}/old${i}.pdf`, `old-${i}`)
}
const curPaths = async (id) => (await getRequest(id)).attachments.map((a) => a.storagePath)
const addOne = async (id, name = 'new.pdf', body = 'new-content') => { await putObject(`attachments/${id}/${name}`, body); return { name: '新檔案.pdf', storagePath: `attachments/${id}/${name}` } }

test('編輯：新增附件(從 0 個加 1 個)—— 複製成複本並引用，原檔刪除，欄位同一個交易一起寫入', async () => {
  await putRequest('e', { pendingAttachments: 0 })
  const add = await addOne('e')
  const res = await edit('e', { fields: { projectName: '新名稱' }, attachments: { expected: [], remove: [], add: [add] } })
  assert.equal(res.ok, true)
  const r = await getRequest('e')
  assert.equal(r.projectName, '新名稱')
  assert.deepEqual(r.attachments.map((a) => a.storagePath), ['attachments/e/final/new.pdf'])
  assert.equal(await readObject('attachments/e/final/new.pdf'), 'new-content')
  assert.deepEqual(await objectsOf('e'), ['attachments/e/final/new.pdf'])
})

for (const n of [7, 8, 9, 10]) {
  test(`編輯：既有 ${n} 個(舊格式)附件 —— 移除一個、替換一個${n < 10 ? '、再新增一個' : ''}都成功，被移除的舊檔被刪、其他舊附件原樣保留`, async () => {
    await seedLegacy('e', n)
    const old = await curPaths('e')
    // 移除第 0 個
    await edit('e', { attachments: { expected: old, remove: [old[0]], add: [] } })
    assert.deepEqual(await curPaths('e'), old.slice(1))
    assert.equal((await objectsOf('e')).includes(old[0]), false, '被移除的舊檔要刪')
    assert.equal(await readObject(old[1]), 'old-1', '其他舊附件原樣保留')
    // 替換第 1 個
    const add = await addOne('e', 'swap.pdf', 'swapped')
    const now = await curPaths('e')
    await edit('e', { attachments: { expected: now, remove: [old[1]], add: [add] } })
    assert.deepEqual((await curPaths('e')).sort(), [...old.slice(2), 'attachments/e/final/swap.pdf'].sort())
    assert.equal(await readObject('attachments/e/final/swap.pdf'), 'swapped')
    // 再新增(未滿 10 個時)
    if (n < 10) {
      const add2 = await addOne('e', 'more.pdf', 'more')
      await edit('e', { attachments: { expected: await curPaths('e'), remove: [], add: [add2] } })
      assert.equal((await curPaths('e')).length, n)
    }
  })
}

test('編輯：第 11 個被拒(原清單與物件完全不變，這次複製的複本被清掉)', async () => {
  await seedLegacy('e', 10)
  const old = await curPaths('e')
  const add = await addOne('e')
  await rejects(edit('e', { attachments: { expected: old, remove: [], add: [add] } }), 'failed-precondition', 'too-many')
  assert.deepEqual(await curPaths('e'), old)
  assert.ok(!(await objectsOf('e')).some((p) => p.includes('/final/')))
  assert.equal(await readObject(old[3]), 'old-3')
})

test('編輯失敗保留原附件：新增的檔案缺檔 → 整個編輯被拒，欄位也沒改、原附件完整保留', async () => {
  await seedLegacy('e', 2)
  const old = await curPaths('e')
  await rejects(edit('e', { fields: { projectName: '不該被寫入' }, attachments: { expected: old, remove: [old[0]], add: [{ name: 'x', storagePath: 'attachments/e/ghost.pdf' }] } }), 'failed-precondition', 'missing-object')
  const r = await getRequest('e')
  assert.equal(r.projectName, 'P')
  assert.deepEqual(r.attachments.map((a) => a.storagePath), old)
  assert.equal(await readObject(old[0]), 'old-0')
})

test('編輯：新增驗證後、複製前來源被刪或覆蓋 → 被拒，原附件與欄位不變', async () => {
  await seedLegacy('e', 1)
  const old = await curPaths('e')
  const add = await addOne('e', 'n.pdf', 'orig')
  await rejects(edit('e', { fields: { projectName: 'X' }, attachments: { expected: old, remove: [], add: [add] } }, PLANNER, { hooks: { afterVerify: () => putObject('attachments/e/n.pdf', 'changed!!') } }), 'failed-precondition', 'object-changed')
  assert.deepEqual(await curPaths('e'), old)
  assert.equal((await getRequest('e')).projectName, 'P')
  assert.ok(!(await objectsOf('e')).some((p) => p.includes('/final/')))
  // 複製後被改不影響：引用的仍是驗證過的版本
  await putObject('attachments/e/m.pdf', 'verified-version')
  await edit('e', { attachments: { expected: old, remove: [], add: [{ name: 'm', storagePath: 'attachments/e/m.pdf' }] } }, PLANNER, { hooks: { afterCopy: () => putObject('attachments/e/m.pdf', 'tampered') } })
  assert.equal(await readObject('attachments/e/final/m.pdf'), 'verified-version')
})

test('編輯：並行編輯 —— 載入後別人先改了附件，這次整個放棄(不覆蓋對方)，自己複製的複本被清掉，對方的結果完整保留', async () => {
  await seedLegacy('e', 2)
  const loaded = await curPaths('e')
  // 另一個分頁先存：移除第 0 個並新增 b.pdf
  const b = await addOne('e', 'b.pdf', 'from-tab-b')
  await edit('e', { attachments: { expected: loaded, remove: [loaded[0]], add: [b] } })
  const afterB = await curPaths('e')
  // 這個分頁用舊的清單存檔
  const a = await addOne('e', 'a.pdf', 'from-tab-a')
  let err
  await assert.rejects(edit('e', { fields: { projectName: 'A 的名稱' }, attachments: { expected: loaded, remove: [], add: [a] } }), (e) => { err = e; return e.code === 'aborted' && e.details.code === 'attachments-changed' })
  assert.deepEqual(err.details.current.sort(), afterB.sort())
  assert.deepEqual((await curPaths('e')).sort(), afterB.sort())
  assert.equal((await getRequest('e')).projectName, 'P', '欄位也沒被寫入')
  assert.equal(await readObject('attachments/e/final/b.pdf'), 'from-tab-b')
  assert.ok(!(await objectsOf('e')).includes('attachments/e/final/a.pdf'), 'A 複製的複本已清掉')
})

test('編輯：兩個編輯同時送出(同一份載入清單)—— 只有一個成功，另一個被拒，最後清單是成功者的結果', async () => {
  for (let i = 0; i < 4; i++) {
    const id = `ec${i}`
    await seedLegacy(id, 2)
    const loaded = await curPaths(id)
    const x = await addOne(id, 'x.pdf', 'X')
    const y = await addOne(id, 'y.pdf', 'Y')
    const [rx, ry] = await Promise.allSettled([
      edit(id, { attachments: { expected: loaded, remove: [], add: [x] } }),
      edit(id, { attachments: { expected: loaded, remove: [], add: [y] } }),
    ])
    assert.equal([rx, ry].filter((r) => r.status === 'fulfilled').length, 1)
    const winner = rx.status === 'fulfilled' ? 'x' : 'y'
    const loser = winner === 'x' ? 'y' : 'x'
    assert.deepEqual((await curPaths(id)).sort(), [...loaded, `attachments/${id}/final/${winner}.pdf`].sort())
    assert.equal(await readObject(`attachments/${id}/final/${winner}.pdf`), winner.toUpperCase())
    assert.ok(!(await objectsOf(id)).includes(`attachments/${id}/final/${loser}.pdf`))
  }
})

test('編輯：只改欄位也走後端；欄位格式不正確、不允許的欄位、沒有任何變更都被拒', async () => {
  await putRequest('e', { pendingAttachments: 0 })
  await edit('e', { fields: { projectName: '改名', urgent: true, docTypes: ['A', 'B'], dueDate: '2026-12-31', description: '說明', region: 'SD2' } })
  const r = await getRequest('e')
  assert.deepEqual([r.projectName, r.urgent, r.docTypes, r.dueDate, r.description, r.region], ['改名', true, ['A', 'B'], '2026-12-31', '說明', 'SD2'])
  for (const bad of [{ projectName: '' }, { projectName: 'x'.repeat(201) }, { urgent: 'yes' }, { docTypes: [] }, { dueDate: '2026-02-30' }, { status: 'assigned' }, { submittedBy: OTHER }, { attachments: [] }, { pendingAttachments: 0 }]) {
    await rejects(edit('e', { fields: bad }), 'invalid-argument')
  }
  await rejects(edit('e', {}), 'invalid-argument')
  assert.equal((await getRequest('e')).submittedBy, PLANNER)
})

test('編輯：只有提交人本人、待審核、附件鎖已解除才能編輯；移除不在清單的、新增路徑與現有相同、缺 expected 都被拒', async () => {
  await seedLegacy('e', 2)
  const old = await curPaths('e')
  await rejects(edit('e', { fields: { projectName: 'x' } }, OTHER), 'permission-denied')
  await rejects(edit('e', { fields: { projectName: 'x' } }, MANAGER), 'permission-denied')
  await rejects(edit('e', { attachments: { remove: [old[0]], add: [] } }), 'invalid-argument', 'missing-expected')
  await rejects(edit('e', { attachments: { expected: old, remove: ['attachments/e/nothere.pdf'], add: [] } }), 'invalid-argument', 'invalid-remove')
  await putObject(old[0], 'overwrite-attempt')
  await rejects(edit('e', { attachments: { expected: old, remove: [], add: [{ name: 'x', storagePath: old[0] }] } }), 'invalid-argument', 'path-in-use')
  await putRequest('assigned', { status: 'assigned', pendingAttachments: 0 })
  await rejects(edit('assigned', { fields: { projectName: 'x' } }), 'failed-precondition', 'not-pending')
  await putRequest('locked', { pendingAttachments: 2 })
  await rejects(edit('locked', { fields: { projectName: 'x' } }), 'failed-precondition', 'attachments-pending')
  await putRequest('cancelling', { pendingAttachments: 2, cancelRequestedAt: new Date() })
  await rejects(edit('cancelling', { fields: { projectName: 'x' } }), 'failed-precondition', 'attachments-pending')
  await rejects(edit('nope', { fields: { projectName: 'x' } }), 'not-found')
  assert.deepEqual(await curPaths('e'), old)
})

// ── 確認這次提交(完成的回應遺失後的安全重試) ─────────────────────────────────────
test('確認提交：完成成功 → 回應遺失 → 主管核准 → 原提交人取消被拒(not-pending)，但確認可以安全恢復成功結果', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  await complete('r', declare('r', 2)) // 後端其實已完成，只是客戶端沒收到回應
  await approve('r') // 主管核准
  await rejects(cancel('r'), 'failed-precondition', 'not-pending') // 重試取消：被拒
  const res = await confirm('r', drafts('r', 2))
  assert.deepEqual(res, { ok: true, state: 'completed', status: 'assigned' })
  // 沒有重複建立、沒有刪除已完成附件
  assert.deepEqual(await objectsOf('r'), finals('r', 2))
  assert.equal((await getRequest('r')).attachments.length, 2)
})

test('確認提交：完成成功但還沒被核准時同樣回報完成；已駁回也算這次提交已完成', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  await complete('r', declare('r', 1))
  assert.equal((await confirm('r', drafts('r', 1))).status, 'pending')
  await db.collection('requests').doc('r').update({ status: 'rejected' })
  assert.equal((await confirm('r', drafts('r', 1))).status, 'rejected')
})

test('確認提交：實際沒完成(上傳中、取消中)不能當成功', async () => {
  await putRequest('up', { pendingAttachments: 1 })
  await upload('up', 1)
  await rejects(confirm('up', drafts('up', 1)), 'failed-precondition', 'not-completed')
  await putRequest('can', { pendingAttachments: 1, cancelRequestedAt: new Date() })
  await rejects(confirm('can', drafts('can', 1)), 'failed-precondition', 'not-completed')
  assert.equal((await getRequest('up')).pendingAttachments, 1)
})

test('確認提交：其他帳號、其他提交紀錄、不吻合的路徑、不是後端完成的舊資料、不存在的需求，都不能當成功', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  await complete('r', declare('r', 2))
  await rejects(confirm('r', drafts('r', 2), OTHER), 'permission-denied')
  await rejects(confirm('r', drafts('r', 2), MANAGER), 'permission-denied')
  await rejects(confirm('r', drafts('r', 1)), 'failed-precondition', 'mismatch') // 少一個
  await rejects(confirm('r', [...drafts('r', 2), 'attachments/r/extra.pdf']), 'failed-precondition', 'mismatch') // 多一個
  await rejects(confirm('r', ['attachments/r/f0.pdf', 'attachments/r/other.pdf']), 'failed-precondition', 'mismatch') // 不同檔名(別次提交)
  // 別筆需求的路徑：路徑含別的 requestId，連格式檢查都過不了
  await putRequest('s', { pendingAttachments: 1 })
  await upload('s', 1)
  await complete('s', declare('s', 1))
  await rejects(confirm('r', drafts('s', 1)), 'invalid-argument', 'invalid-paths')
  await rejects(confirm('r', []), 'invalid-argument', 'invalid-paths')
  // 沒有 attachmentsCompletedAt 的舊資料(舊流程或人工寫入)不能被當成這次提交完成
  await putRequest('old', { pendingAttachments: 0, attachments: [{ name: 'a', url: 'https://x', size: 1, storagePath: 'attachments/old/final/f0.pdf' }] })
  await rejects(confirm('old', ['attachments/old/f0.pdf']), 'failed-precondition', 'not-verified')
  await rejects(confirm('nope', ['attachments/nope/f0.pdf']), 'not-found')
  await db.collection('users').doc(PLANNER).update({ active: false })
  await rejects(confirm('r', drafts('r', 2)), 'permission-denied')
})
