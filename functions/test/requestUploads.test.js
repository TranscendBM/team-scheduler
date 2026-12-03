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
const { reviewRequestCore, handleCleanupOnDelete, cleanupOnDelete, runCleanupOldAttachments } = await import('../index.js')
const { attachmentLockState } = await import('../requestReview.js')
const { getTrustedBucket, PRODUCTION_BUCKET } = await import('../bucketConfig.js')
const { resolveAttachmentPath } = await import('../attachmentPaths.js')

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
// 複本路徑每次操作都不同(opId 隨機)，所以測試不寫死路徑：用「文件實際引用的路徑」或「來源路徑 → 複本路徑」來斷言
const FINAL_RE = (id, i, base) => new RegExp(`^attachments/${id}/final/[0-9a-f]{12}-${i}-${base.replace('.', '\\.')}$`)
const refd = async (id) => (await getRequest(id)).attachments.map((a) => a.storagePath).sort()
const copyOf = async (id, sourcePath) => (await getRequest(id)).attachments.find((a) => a.sourcePath === sourcePath)?.storagePath
const finalObjects = async (id) => (await objectsOf(id)).filter((p) => p.includes('/final/'))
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
      assert.match(a.storagePath, FINAL_RE('r', i, `f${i}.pdf`), '引用的是客戶端寫不到、這次操作獨占的複本')
      assert.equal(a.sourcePath, `attachments/r/f${i}.pdf`, '記錄來源路徑，用來辨識同一次提交')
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
    assert.deepEqual(await objectsOf('r'), await refd('r'))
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
  assert.deepEqual(await objectsOf('r'), await refd('r'))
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
  assert.deepEqual(r.attachments.map((a) => a.sourcePath), drafts('r', 2))
  assert.equal(await readObject(r.attachments[0].storagePath), 'content-0')
  assert.equal(await readObject(r.attachments[1].storagePath), 'content-1')
  assert.deepEqual(await objectsOf('r'), await refd('r'))
})

test('競態：複製後、解鎖前，來源被覆蓋 → 完成成功，需求仍指向原本驗證過的版本(複本)，不是被覆蓋的新內容', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1, () => '原本驗證過的內容')
  const hooks = { afterCopy: () => putObject(drafts('r', 1)[0], '提交端事後覆蓋的內容') }
  await complete('r', declare('r', 1), PLANNER, { hooks })
  const a = (await getRequest('r')).attachments[0]
  assert.match(a.storagePath, FINAL_RE('r', 0, 'f0.pdf'))
  assert.equal(await readObject(a.storagePath), '原本驗證過的內容')
  assert.equal(a.size, Buffer.byteLength('原本驗證過的內容'))
})

test('競態：複製後、解鎖前，另一個分頁取消 → 取消保留這次尚未記錄的複本(cleanup-manual)，完成被拒並用自己記錄的 generation 清掉複本；再取消一次就乾淨了', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  let cancelErr
  const hooks = { afterCopy: () => cancel('r').catch((e) => { cancelErr = e }) }
  await rejects(complete('r', declare('r', 2), PLANNER, { hooks }), 'failed-precondition', 'cancelled')
  assert.equal(cancelErr.details.code, 'cleanup-manual', '取消不能刪「沒有可信版本」的複本，需求先保留')
  assert.equal(await exists('r'), true)
  assert.deepEqual(await finalObjects('r'), [], '完成這一邊用自己記錄的 generation 清掉了自己獨占的複本')
  await cancel('r') // 沒有東西要保護了(待查記錄的物件已不在，自動移除)
  assert.equal(await exists('r'), false)
  assert.deepEqual(await objectsOf('r'), [])
})

test('競態：取消取得取消權但清理失敗(需求保留為取消中) → 完成被拒且清掉自己寫出的複本；文件仍保留可重試', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  const hooks = {
    // 原檔刪不掉(暫時性)，而且這次完成剛寫出的複本還沒有記錄 → 兩種都有；受保護的複本優先回報 cleanup-manual
    afterCopy: () => cancel('r', PLANNER, undefined, flaky(['attachments/r/f0.pdf'])).catch((e) => { assert.equal(e.details.code, 'cleanup-manual') }),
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
    assert.deepEqual(r.attachments.map((a) => a.sourcePath), drafts(id, 2))
    for (const [k, a] of r.attachments.entries()) assert.equal(await readObject(a.storagePath), `content-${k}`, '被引用的複本必須完整存在')
  }
})

// ── 取消 ───────────────────────────────────────────────────────────────────
test('取消：完成先成功 → 取消被拒，不刪任何檔案', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  await complete('r', declare('r', 2))
  await rejects(cancel('r'), 'failed-precondition', 'already-completed')
  assert.deepEqual(await objectsOf('r'), await refd('r'))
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
      assert.deepEqual(await objectsOf(id), await refd(id), '完成後引用的複本必須都在')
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
  assert.deepEqual(await objectsOf('b'), await refd('b'))
  assert.equal((await getRequest('b')).attachments.length, 1)
  assert.equal((await storage.list('avatars/')).length, 1)
})

test('取消：資料夾裡有「沒有可信版本」的 final/ 物件(沒有任何清理記錄)→ 不刪、不當成已取消；需求保留並記為需人工確認', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  await putObject('attachments/r/final/f0.pdf', 'half-written copy')
  await rejects(cancel('r'), 'failed-precondition', 'cleanup-manual')
  const r = await getRequest('r')
  assert.equal(attachmentLockState(r), 'cancelling')
  assert.deepEqual(r.cleanupProtectedPaths, ['attachments/r/final/f0.pdf'])
  assert.deepEqual(r.pendingFinalCleanup, [{ path: 'attachments/r/final/f0.pdf', generation: null, retry: 'manual', reason: 'unrecorded-final' }])
  assert.equal(await readObject('attachments/r/final/f0.pdf'), 'half-written copy')
  assert.deepEqual(await objectsOf('r'), ['attachments/r/final/f0.pdf'], '第一層的暫存原檔已清掉，只剩受保護的複本')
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
  const np = r.attachments[0].storagePath
  assert.match(np, FINAL_RE('e', 0, 'new.pdf'))
  assert.equal(r.attachments[0].sourcePath, 'attachments/e/new.pdf')
  assert.equal(await readObject(np), 'new-content')
  assert.deepEqual(await objectsOf('e'), [np])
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
    const swapPath = await copyOf('e', 'attachments/e/swap.pdf')
    assert.match(swapPath, FINAL_RE('e', 0, 'swap.pdf'))
    assert.deepEqual((await curPaths('e')).sort(), [...old.slice(2), swapPath].sort())
    assert.equal(await readObject(swapPath), 'swapped')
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
  assert.equal(await readObject(await copyOf('e', 'attachments/e/m.pdf')), 'verified-version')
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
  assert.equal(await readObject(await copyOf('e', 'attachments/e/b.pdf')), 'from-tab-b')
  assert.ok(!(await finalObjects('e')).some((p) => p.endsWith('-0-a.pdf')), 'A 複製的複本已清掉')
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
    const wp = await copyOf(id, `attachments/${id}/${winner}.pdf`)
    assert.deepEqual((await curPaths(id)).sort(), [...loaded, wp].sort())
    assert.equal(await readObject(wp), winner.toUpperCase())
    assert.ok(!(await finalObjects(id)).some((p) => p.endsWith(`-0-${loser}.pdf`)), '輸的那個的複本已清掉')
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
  assert.deepEqual(await objectsOf('r'), await refd('r'))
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

// ── 複本獨占路徑、下載 token 與失敗清理(兩個後端呼叫互相不能覆蓋、不能誤刪) ─────────────────────────────
// 驗證層級：這些測試對 Storage Emulator 發 HTTP 請求，網址取自 Firestore 存下的 attachments[].url(只把 https://firebasestorage.googleapis.com
// 換成 emulator 的位址，路徑與 token 原封不動)。Emulator 會檢查下載 token(有效 200、錯誤或沒有 403)，所以這驗證的是
// 「Firestore 存的連結真的能下載到預期版本的內容」；它不是正式 Cloud Storage，正式環境的行為沒有驗證過。
const emulatorHost = () => (process.env.STORAGE_EMULATOR_HOST.startsWith('http') ? process.env.STORAGE_EMULATOR_HOST : `http://${process.env.STORAGE_EMULATOR_HOST}`)
async function download(url, { token } = {}) {
  const u = new URL(url)
  assert.equal(u.hostname, 'firebasestorage.googleapis.com')
  assert.match(u.pathname, /^\/v0\/b\/[^/]+\/o\/[^/]+$/)
  const target = emulatorHost() + u.pathname + (token === undefined ? u.search : `?alt=media&token=${token}`)
  const r = await fetch(target)
  return { status: r.status, body: Buffer.from(await r.arrayBuffer()).toString() }
}
const urlsOf = async (id) => (await getRequest(id)).attachments.map((a) => a.url)
const tokenOf = (url) => new URL(url).searchParams.get('token')
async function assertDownloads(id, expectedBodies) {
  const atts = (await getRequest(id)).attachments
  assert.equal(atts.length, expectedBodies.length)
  for (const [i, a] of atts.entries()) {
    const ok = await download(a.url)
    assert.equal(ok.status, 200, `第 ${i} 個附件的 Firestore 連結要能下載`)
    assert.equal(ok.body, expectedBodies[i], `第 ${i} 個附件下載到的內容要是驗證過的版本`)
    assert.equal((await download(a.url, { token: 'WRONG-TOKEN' })).status, 403, '錯誤的 token 被拒')
    assert.equal((await download(a.url, { token: '' })).status, 403, '沒有 token 被拒')
    // 連結的 token 必須等於實際發布的複本物件上的 token
    const st = await storage.stat(a.storagePath)
    assert.ok(st.tokens.includes(tokenOf(a.url)), 'URL 的 token 是發布的複本上有效的 token')
    assert.equal(st.token, tokenOf(a.url), '而且是最近設定的那一個(沒有被後續動作重設)')
    assert.equal(st.generation, a.generation, '記錄的 generation 就是實際發布的版本')
  }
}

test('下載：從 Firestore 讀出最終 attachments[].url 直接 HTTP 下載 —— 有效 token 200 且內容正確，錯誤或沒有 token 被拒；0/1/10 個附件', async () => {
  for (const n of [1, 10]) {
    const id = `dl${n}`
    await putRequest(id, { pendingAttachments: n })
    await upload(id, n)
    await complete(id, declare(id, n))
    await assertDownloads(id, Array.from({ length: n }, (_, i) => `content-${i}`))
  }
  await putRequest('dl0', { pendingAttachments: 0 })
  assert.equal((await getRequest('dl0')).attachments.length, 0)
  await upload('dl11', 11)
  await putRequest('dl11', { pendingAttachments: 10 })
  await rejects(complete('dl11', declare('dl11', 11)), 'invalid-argument', 'too-many')
})

test('競態：驗證前來源被覆蓋 → 發布的是驗證當時的版本；複製後來源被覆蓋 → 下載到的仍是驗證過的內容', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1, () => '驗證過的版本')
  await complete('r', declare('r', 1), PLANNER, { hooks: { afterCopy: () => putObject(drafts('r', 1)[0], '之後被覆蓋的版本') } })
  await assertDownloads('r', ['驗證過的版本'])
})

test('同一次提交重複呼叫：另一個呼叫在第一個「複製完、提交前」整個完成 → 先到的發布的複本與 token 完全不變，後到的清掉自己獨占的複本並回報已完成', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  let inner
  const outer = await complete('r', declare('r', 2), PLANNER, { hooks: { afterCopy: async () => { inner = await complete('r', declare('r', 2)) } } })
  assert.equal(inner.ok, true)
  assert.equal(inner.alreadyCompleted, undefined, '內層是真的完成(先提交)')
  assert.equal(outer.alreadyCompleted, true, '外層後到：提交時發現已完成')
  const doc = await getRequest('r')
  assert.equal(doc.attachments.length, 2)
  assert.deepEqual(await objectsOf('r'), await refd('r'), '資料夾只剩被引用的複本：後到者獨占的複本已清掉，原檔已刪')
  await assertDownloads('r', ['content-0', 'content-1'])
})

test('同一次提交重複呼叫：另一個呼叫在第一個「驗證完、複製前」就完成並刪掉來源 → 第一個複製失敗，改回報已完成，不留複本，先到的連結照常能下載', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  const res = await complete('r', declare('r', 2), PLANNER, { hooks: { afterVerify: () => complete('r', declare('r', 2)) } })
  assert.equal(res.alreadyCompleted, true)
  assert.deepEqual(await objectsOf('r'), await refd('r'))
  await assertDownloads('r', ['content-0', 'content-1'])
})

test('失敗清理期間另一個呼叫成功發布：A 在清理前讀文件，B 在這之間完成並發布 → A 只刪自己獨占、沒被引用的複本；B 發布的複本、token 與內容完全保留', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  const before = []
  const hooks = {
    afterCopy: () => { throw new Error('A 在複製完之後失敗(例如網路中斷)') },
    readForCleanup: async () => {
      await complete('r', declare('r', 2)) // B 在 A 讀文件之前完成並發布
      before.push(...(await urlsOf('r')))
      return db.collection('requests').doc('r').get()
    },
  }
  const res = await complete('r', declare('r', 2), PLANNER, { hooks })
  assert.equal(res.alreadyCompleted, true) // A 回報：同一份附件已被完成，而不是丟出自己的失敗
  assert.deepEqual(await urlsOf('r'), before, 'B 發布的連結(含 token)沒有被 A 的清理動到')
  assert.deepEqual(await objectsOf('r'), await refd('r'), 'A 獨占的複本已被清掉，B 的複本都在')
  await assertDownloads('r', ['content-0', 'content-1'])
})

// Storage Emulator 不會執行「刪除的 generation 前置條件」與「複製目的物件必須不存在」(實測：刪錯版本照樣刪掉、複製到已存在的路徑照樣覆蓋)，
// 所以這兩個前置條件在 Emulator 上驗證不了。做法：(1) 用一個會執行 generation 前置條件的轉接包裝測「程式有帶、對不上就保留並記錄」；
// (2) 用假的 bucket 測轉接器真的把前置條件送出去(見下面「轉接器」那一項)。正式 Cloud Storage 是否如預期執行，沒有驗證。
const strictStorage = {
  ...storage,
  remove: async (p, opts = {}) => {
    if (opts.ifGenerationMatch) {
      const st = await storage.stat(p)
      if (st && st.generation !== String(opts.ifGenerationMatch)) throw new Error('412 Precondition Failed')
    }
    return storage.remove(p)
  },
}
test('失敗清理只刪沒被引用的獨占複本：A 的複本在清理前被換成別的版本(generation 對不上；轉接包裝會執行前置條件) → 不刪，保留並記為待清理', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  let victim
  const hooks = {
    afterCopy: async () => { victim = (await objectsOf('r')).find((p) => p.includes('/final/')); throw new Error('A 失敗') },
    readForCleanup: async () => { await putObject(victim, '複本被換成了別的版本'); return db.collection('requests').doc('r').get() },
  }
  await assert.rejects(completeRequestAttachmentsCore(db, strictStorage, PLANNER, { requestId: 'r', attachments: declare('r', 1) }, { hooks }), /A 失敗/)
  assert.equal(await readObject(victim), '複本被換成了別的版本', '版本對不上，不能刪')
  const pending = (await getRequest('r')).pendingFinalCleanup
  assert.equal(pending.length, 1)
  assert.equal(pending[0].path, victim)
})

test('完成寫入成功但回應遺失(交易成功後才丟錯)：複本與連結保留、不被當成失敗品刪掉；重試回報已完成且連結與 token 不變', async () => {
  await putRequest('r', { pendingAttachments: 2 })
  await upload('r', 2)
  await assert.rejects(complete('r', declare('r', 2), PLANNER, { hooks: { afterCommit: () => { throw new Error('回應遺失') } } }), /回應遺失/)
  const doc = await getRequest('r')
  assert.equal(doc.pendingAttachments, 0)
  assert.equal(doc.attachments.length, 2)
  const urls = await urlsOf('r')
  await assertDownloads('r', ['content-0', 'content-1'])
  const retry = await complete('r', declare('r', 2))
  assert.equal(retry.alreadyCompleted, true)
  assert.deepEqual(await urlsOf('r'), urls, '重試沒有重設 token，也沒有換複本')
  await assertDownloads('r', ['content-0', 'content-1'])
  assert.deepEqual((await confirm('r', drafts('r', 2))), { ok: true, state: 'completed', status: 'pending' })
})

test('提交結果無法確認(交易階段丟出非判斷性錯誤)：複本保留並記為待清理、需求仍鎖住；之後成功的重試會清掉待清理的複本，不誤刪新發布的', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  await assert.rejects(complete('r', declare('r', 1), PLANNER, { hooks: { inTx: () => { throw new Error('UNAVAILABLE: 交易提交結果不明') } } }), /UNAVAILABLE/)
  let doc = await getRequest('r')
  assert.equal(doc.pendingAttachments, 1, '需求仍鎖住')
  assert.equal(doc.pendingFinalCleanup.length, 1)
  const orphan = doc.pendingFinalCleanup[0].path
  assert.ok((await objectsOf('r')).includes(orphan), '結果無法確認時保留檔案，不刪')
  // 重試成功(來源原檔還在，因為上一次沒有提交成功)
  await complete('r', declare('r', 1))
  doc = await getRequest('r')
  assert.equal(doc.pendingAttachments, 0)
  assert.ok(!(await objectsOf('r')).includes(orphan), '成功之後清掉待清理的複本')
  assert.deepEqual(doc.pendingFinalCleanup ?? [], [])
  assert.deepEqual(await objectsOf('r'), await refd('r'))
  await assertDownloads('r', ['content-0'])
})

test('清理時讀不到文件：不刪任何複本(版本與提交結果無法確認)，記錄待清理', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  const hooks = { afterCopy: () => { throw new Error('失敗') }, readForCleanup: async () => { throw new Error('讀不到文件') } }
  await assert.rejects(complete('r', declare('r', 1), PLANNER, { hooks }), /失敗/)
  const finalsLeft = await finalObjects('r')
  assert.equal(finalsLeft.length, 1)
  assert.equal((await getRequest('r')).pendingFinalCleanup[0].path, finalsLeft[0])
})

test('編輯寫入成功但回應遺失：新複本被引用、保留且可下載；舊附件已移除；清單與 token 不被後續動作重設', async () => {
  await seedLegacy('e', 2)
  const old = await curPaths('e')
  const add = await addOne('e', 'n.pdf', 'edit-new-content')
  await assert.rejects(edit('e', { attachments: { expected: old, remove: [old[0]], add: [add] } }, PLANNER, { hooks: { afterCommit: () => { throw new Error('回應遺失') } } }), /回應遺失/)
  const doc = await getRequest('e')
  const added = doc.attachments.find((a) => a.sourcePath === 'attachments/e/n.pdf')
  assert.ok(added)
  const dl = await download(added.url)
  assert.equal(dl.status, 200)
  assert.equal(dl.body, 'edit-new-content')
  assert.ok((await storage.stat(added.storagePath)).tokens.includes(tokenOf(added.url)))
  // 用同一份載入清單重試：清單已經變了 → 被擋(不會再改一次、不會重設 token)
  await rejects(edit('e', { attachments: { expected: old, remove: [old[0]], add: [] } }), 'aborted', 'attachments-changed')
  assert.equal(tokenOf((await getRequest('e')).attachments.find((a) => a.sourcePath === 'attachments/e/n.pdf').url), tokenOf(added.url))
})

test('編輯並行：兩個編輯各自複製到獨占路徑，一個成功一個被拒；輸的清掉自己的複本，贏的連結能下載、沒被覆蓋', async () => {
  await seedLegacy('e', 1)
  const loaded = await curPaths('e')
  const x = await addOne('e', 'x.pdf', 'X-content')
  const y = await addOne('e', 'y.pdf', 'Y-content')
  let winner
  const [rx, ry] = await Promise.allSettled([
    edit('e', { attachments: { expected: loaded, remove: [], add: [x] } }),
    edit('e', { attachments: { expected: loaded, remove: [], add: [y] } }),
  ])
  assert.equal([rx, ry].filter((r) => r.status === 'fulfilled').length, 1)
  winner = rx.status === 'fulfilled' ? 'x' : 'y'
  const doc = await getRequest('e')
  const added = doc.attachments.find((a) => a.sourcePath === `attachments/e/${winner}.pdf`)
  assert.equal((await download(added.url)).body, `${winner.toUpperCase()}-content`)
  assert.equal((await finalObjects('e')).length, 1, '只剩贏家的複本，輸家獨占的複本已清掉')
})

test('取消與完成並行時複本不外洩、也不被取消誤刪：完成寫出獨占複本後被取消 → 取消沒有對該複本送出任何刪除，由完成用自己記錄的 generation 清掉；需求最後能取消乾淨', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  const { s, calls } = spied(storage)
  let generation
  const hooks = {
    afterCopy: async () => {
      const p = (await finalObjects('r'))[0]
      generation = (await storage.stat(p)).generation
      await cancel('r', PLANNER, undefined, s).catch((e) => { assert.equal(e.details.code, 'cleanup-manual') })
      assert.ok(!calls.remove.some((c) => c.path === p), '取消沒有對這個複本送出刪除')
    },
  }
  await rejects(completeRequestAttachmentsCore(db, s, PLANNER, { requestId: 'r', attachments: declare('r', 1) }, { hooks }), 'failed-precondition', 'cancelled')
  const finalRemoves = calls.remove.filter((c) => c.path.includes('/final/'))
  assert.equal(finalRemoves.length, 1)
  assert.equal(finalRemoves[0].opts.ifGenerationMatch, generation, '完成清自己的複本，帶的是自己記錄的 generation')
  await cancel('r')
  assert.equal(await exists('r'), false)
  assert.deepEqual(await objectsOf('r'), [])
})

test('轉接器：複製帶來源 generation 與「目的物件必須不存在」的前置條件，刪除帶 generation 前置條件(用假的 bucket 驗證請求內容，不是驗證 GCS 的執行)', async () => {
  const calls = []
  const fakeFile = (name, opts) => ({
    name,
    copy: async (dest, o) => { calls.push({ op: 'copy', from: name, sourceOpts: opts, to: dest.name, copyOpts: o }); return [{ metadata: {} }, { resource: respResource }] },
    delete: async (o) => { calls.push({ op: 'delete', name, o }) },
    getMetadata: async () => [{ size: '3', md5Hash: 'h', generation: '7', metadata: { firebaseStorageDownloadTokens: 'tok' } }],
    setMetadata: async (m) => { calls.push({ op: 'setMetadata', name, m }) },
  })
  let respResource = { generation: '7' }
  const fakeBucket = { name: 'bkt', file: fakeFile }
  const a = createStorageAdapter(() => fakeBucket)
  const meta = await a.copy('attachments/r/f.pdf', 'attachments/r/final/x.pdf', { sourceGeneration: '42' })
  assert.deepEqual(calls[0], { op: 'copy', from: 'attachments/r/f.pdf', sourceOpts: { generation: '42' }, to: 'attachments/r/final/x.pdf', copyOpts: { preconditionOpts: { ifGenerationMatch: 0 } } })
  assert.deepEqual(meta, { generation: '7' }, 'copy 只回報複製回應裡這次建立的 generation')
  assert.equal(calls.length, 1, 'copy 沒有再去 getMetadata/stat 目的路徑')
  respResource = {} // 回應沒有 generation → null(不用 stat 查到的目前版本補)
  assert.deepEqual(await a.copy('attachments/r/f.pdf', 'attachments/r/final/y.pdf'), { generation: null })
  assert.deepEqual(await a.stat('attachments/r/final/x.pdf'), { path: 'attachments/r/final/x.pdf', size: 3, md5Hash: 'h', generation: '7', tokens: ['tok'], token: 'tok' })
  await a.remove('attachments/r/final/x.pdf', { ifGenerationMatch: '7' })
  assert.deepEqual(calls.at(-1), { op: 'delete', name: 'attachments/r/final/x.pdf', o: { ignoreNotFound: true, ifGenerationMatch: '7' } })
  await a.remove('attachments/r/f.pdf')
  assert.deepEqual(calls.at(-1), { op: 'delete', name: 'attachments/r/f.pdf', o: { ignoreNotFound: true } })
})

// ── 失敗清理不能誤刪既有複本：只刪「確認由這次操作建立、沒被發布、記錄了確切 generation」的複本 ─────────────────────
// 驗證層級(兩種測試要分開看)：
//  (1) 以下用「會模擬 GCS 行為的轉接包裝」(spied)：它在 copy 時把物件放到目的路徑再回 412 / 丟網路錯誤 / 不回 generation，
//      並記錄每一次 remove / stat 呼叫，驗證「清理程式的分支」(有沒有送出刪除、帶什麼前置條件、記錄了什麼)。Emulator 不會自己回 412，所以只能這樣模擬。
//  (2) 凡是斷言「既有複本沒被動到」的地方，都用 Firestore 存的 attachments[].url 對 Storage Emulator 實際發 HTTP 下載(assertDownloads)，
//      確認有效 token 200、內容是預期版本、token 與 generation 沒變。這是 Emulator 的行為，不是正式 Cloud Storage。
const spied = (base, copy) => {
  const calls = { remove: [], stat: [], copy: [] }
  return {
    calls,
    s: {
      ...base,
      copy: copy ? async (src, dest, o) => { calls.copy.push(dest); return copy(src, dest, o) } : base.copy,
      remove: async (p, o) => { calls.remove.push({ path: p, opts: o }); return base.remove(p, o) },
      stat: async (p) => { calls.stat.push(p); return base.stat(p) },
    },
  }
}
// 在目的路徑放一個「別人的物件」(自己的內容、token、generation)；referenceIn 有值就同時讓該需求文件引用它(= 已發布的複本)
async function plant(dest, body, { referenceIn } = {}) {
  await putObject(dest, body)
  const token = `planted-${Math.random().toString(36).slice(2)}`
  await bucket().file(dest).setMetadata({ metadata: { firebaseStorageDownloadTokens: token } })
  const st = await storage.stat(dest)
  const url = `https://firebasestorage.googleapis.com/v0/b/${bucket().name}/o/${encodeURIComponent(dest)}?alt=media&token=${token}`
  if (referenceIn) {
    await db.collection('requests').doc(referenceIn).update({
      attachments: FieldValue.arrayUnion({ name: 'planted.pdf', url, size: st.size, storagePath: dest, sourcePath: `attachments/${referenceIn}/planted-src.pdf`, generation: st.generation }),
    })
  }
  return { dest, url, token, generation: st.generation }
}
const err412 = () => Object.assign(new Error('412 Precondition Failed: 目的物件已存在'), { code: 412 })
const objectChanged = (e) => { assert.equal(e.code, 'failed-precondition'); assert.equal(e.details?.code, 'object-changed'); return true }

test('複製回 412(目的路徑已有被文件引用的複本)：立即清理不刪、不改；之後的 sweep 也不動；Firestore 的連結仍可下載，內容、token、generation 不變', async () => {
  await putRequest('e', { pendingAttachments: 1 })
  await upload('e', 1, () => 'published-body')
  await complete('e', declare('e', 1))
  const loaded = await curPaths('e')
  const add = await addOne('e', 'n.pdf', 'new-body')
  let planted
  const { s, calls } = spied(storage, async (src, dest) => { planted = await plant(dest, 'existing-copy-body', { referenceIn: 'e' }); throw err412() })
  await assert.rejects(editRequestCore(db, s, PLANNER, { requestId: 'e', attachments: { expected: loaded, remove: [], add: [add] } }), objectChanged)
  assert.deepEqual(calls.remove, [], '沒有送出任何刪除請求')
  assert.ok(!calls.stat.includes(planted.dest), '沒有去 stat 目的路徑來補 generation')
  assert.equal((await storage.stat(planted.dest)).generation, planted.generation, '既有複本的版本沒變')
  assert.equal(await readObject(planted.dest), 'existing-copy-body')
  assert.equal((await getRequest('e')).pendingFinalCleanup, undefined, '文件已引用它，沒有待清理記錄')
  await assertDownloads('e', ['published-body', 'existing-copy-body'])
  // 後續 sweep：下一次成功的編輯(只改欄位)會跑待清理程序，既有複本仍不能被動
  const later = spied(storage)
  await editRequestCore(db, later.s, PLANNER, { requestId: 'e', fields: { projectName: '後續編輯' } })
  assert.deepEqual(later.calls.remove, [])
  await assertDownloads('e', ['published-body', 'existing-copy-body'])
})

test('複製回 412(目的路徑被「沒被引用」的別人物件佔住)：不刪、不 stat，記為需人工確認(manual)；後續成功的完成跑 sweep 也不刪；需求照常能完成', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  let planted
  const { s, calls } = spied(storage, async (src, dest) => { planted = await plant(dest, 'foreign-body'); throw err412() })
  await assert.rejects(completeRequestAttachmentsCore(db, s, PLANNER, { requestId: 'r', attachments: declare('r', 1) }), objectChanged)
  assert.deepEqual(calls.remove, [])
  assert.ok(!calls.stat.includes(planted.dest))
  assert.equal(await readObject(planted.dest), 'foreign-body')
  assert.equal((await storage.stat(planted.dest)).generation, planted.generation)
  let doc = await getRequest('r')
  assert.equal(doc.pendingAttachments, 1, '需求仍鎖住，來源原檔還在')
  assert.deepEqual(doc.pendingFinalCleanup, [{ path: planted.dest, generation: null, retry: 'manual', reason: 'copy-rejected' }])
  // 重試成功 → 會跑 sweep：manual 記錄與物件都原封不動，只刪客戶端上傳的原檔(無前置條件的一般刪除，不是複本)
  const later = spied(storage)
  await completeRequestAttachmentsCore(db, later.s, PLANNER, { requestId: 'r', attachments: declare('r', 1) })
  assert.ok(!later.calls.remove.some((c) => c.path === planted.dest), '待查的物件沒有被刪')
  assert.equal(await readObject(planted.dest), 'foreign-body')
  doc = await getRequest('r')
  assert.equal(doc.pendingAttachments, 0)
  assert.deepEqual(doc.pendingFinalCleanup, [{ path: planted.dest, generation: null, retry: 'manual', reason: 'copy-rejected' }])
})

for (const [label, copyImpl, reason] of [
  ['複製結果不明(複製後網路中斷、沒有回應)', async (st, src, dest, o) => { await st.copy(src, dest, o); throw new Error('socket hang up') }, 'copy-outcome-unknown'],
  ['複製成功但回應沒有 generation', async (st, src, dest, o) => { await st.copy(src, dest, o); return { generation: null } }, 'copy-generation-missing'],
]) {
  test(`${label}：不會把目前版本當成這次的版本，也不送出刪除請求；保留物件並記為需人工確認；之後的 sweep 不刪`, async () => {
    await putRequest('r', { pendingAttachments: 1 })
    await upload('r', 1)
    const { s, calls } = spied(storage, (src, dest, o) => copyImpl(storage, src, dest, o))
    await assert.rejects(completeRequestAttachmentsCore(db, s, PLANNER, { requestId: 'r', attachments: declare('r', 1) }), objectChanged)
    assert.deepEqual(calls.remove, [], '沒有送出刪除請求')
    const dest = calls.copy[0]
    assert.ok(!calls.stat.includes(dest), '沒有 stat 目的路徑補 generation')
    assert.ok((await objectsOf('r')).includes(dest), '物件保留')
    let doc = await getRequest('r')
    assert.deepEqual(doc.pendingFinalCleanup, [{ path: dest, generation: null, retry: 'manual', reason }])
    assert.equal(doc.pendingAttachments, 1)
    // 在待清理期間，路徑上的物件被換成別人的版本：之後的 sweep 也不能把「現在的版本」當成這次的刪掉
    await putObject(dest, 'someone-elses-version')
    const later = spied(storage)
    await completeRequestAttachmentsCore(db, later.s, PLANNER, { requestId: 'r', attachments: declare('r', 1) })
    assert.ok(!later.calls.remove.some((c) => c.path === dest))
    assert.equal(await readObject(dest), 'someone-elses-version')
    doc = await getRequest('r')
    assert.deepEqual(doc.pendingFinalCleanup, [{ path: dest, generation: null, retry: 'manual', reason }])
    await assertDownloads('r', ['content-0'])
  })
}

test('已知 generation 且確定未發布的複本：清理帶「記錄的 generation」前置條件刪除，沒有待清理記錄', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  let generation
  const { s, calls } = spied(storage)
  const hooks = {
    afterCopy: () => { throw new Error('A 在複製完之後失敗') },
    readForCleanup: async () => { const p = (await finalObjects('r'))[0]; generation = (await storage.stat(p)).generation; return db.collection('requests').doc('r').get() },
  }
  await assert.rejects(completeRequestAttachmentsCore(db, s, PLANNER, { requestId: 'r', attachments: declare('r', 1) }, { hooks }), /A 在複製完之後失敗/)
  assert.equal(calls.remove.length, 1)
  assert.equal(calls.remove[0].opts.ifGenerationMatch, generation, '帶的是複製回應記錄的 generation')
  assert.deepEqual(await finalObjects('r'), [])
  assert.equal((await getRequest('r')).pendingFinalCleanup, undefined)
})

test('版本不符(複本在清理前被換版本)：不刪，記為 manual(generation-mismatch)；之後的 sweep 不再試', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  let victim
  const hooks = {
    afterCopy: async () => { victim = (await finalObjects('r'))[0]; throw new Error('A 失敗') },
    readForCleanup: async () => { await putObject(victim, '複本被換成了別的版本'); return db.collection('requests').doc('r').get() },
  }
  await assert.rejects(completeRequestAttachmentsCore(db, strictStorage, PLANNER, { requestId: 'r', attachments: declare('r', 1) }, { hooks }), /A 失敗/)
  const pending = (await getRequest('r')).pendingFinalCleanup
  assert.equal(pending.length, 1)
  assert.deepEqual({ path: pending[0].path, retry: pending[0].retry, reason: pending[0].reason }, { path: victim, retry: 'manual', reason: 'generation-mismatch' })
  assert.ok(pending[0].generation, '記錄的是原本的 generation')
  const later = spied(strictStorage)
  await completeRequestAttachmentsCore(db, later.s, PLANNER, { requestId: 'r', attachments: declare('r', 1) })
  assert.ok(!later.calls.remove.some((c) => c.path === victim), 'manual 的記錄 sweep 不碰')
  assert.equal(await readObject(victim), '複本被換成了別的版本')
})

test('Firestore 已引用該複本(交易結果不明、其實已提交)：清理保留物件與 token，沒有刪除請求、沒有待清理記錄；連結可下載', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1, () => 'committed-body')
  const { s, calls } = spied(storage)
  const hooks = {
    inTx: () => { throw new Error('UNAVAILABLE: 提交結果不明') },
    // 清理讀文件之前，那次「結果不明」的提交其實已經成功：文件引用了複本
    readForCleanup: async () => {
      const p = (await finalObjects('r'))[0]
      const st = await storage.stat(p)
      await db.collection('requests').doc('r').update({
        attachments: [{ name: '原始檔名0.pdf', url: `https://firebasestorage.googleapis.com/v0/b/${bucket().name}/o/${encodeURIComponent(p)}?alt=media&token=${st.token}`, size: st.size, storagePath: p, sourcePath: 'attachments/r/f0.pdf', generation: st.generation }],
        pendingAttachments: 0, attachmentsCompletedAt: FieldValue.serverTimestamp(),
      })
      return db.collection('requests').doc('r').get()
    },
  }
  const res = await completeRequestAttachmentsCore(db, s, PLANNER, { requestId: 'r', attachments: declare('r', 1) }, { hooks })
  assert.equal(res.alreadyCompleted, true, '清理後發現文件已用同一份附件完成，回報已完成')
  assert.deepEqual(calls.remove, [])
  assert.equal((await getRequest('r')).pendingFinalCleanup, undefined)
  await assertDownloads('r', ['committed-body'])
})

test('待清理程序：auto(有 generation)才會自動重試；manual、沒有 generation、舊格式一律不碰；版本對不上改成 manual；已被引用的只移除記錄、物件不動', async () => {
  await seedLegacy('e', 1)
  const P = (n) => `attachments/e/final/${String(n).repeat(12)}-0-x.pdf`
  const mk = async (n, body) => { await putObject(P(n), body); return (await storage.stat(P(n))).generation }
  const gA = await mk(1, 'manual-body')
  const gB = await mk(2, 'auto-ok-body')
  const gC = await mk(3, 'auto-mismatch-body')
  await mk(4, 'auto-no-gen-body')
  const gE = await mk(5, 'legacy-body')
  const refd2 = await plant(P(6), 'referenced-body', { referenceIn: 'e' })
  await db.collection('requests').doc('e').update({
    pendingFinalCleanup: [
      { path: P(1), generation: gA, retry: 'manual', reason: 'copy-rejected' },
      { path: P(2), generation: gB, retry: 'auto', reason: 'commit-unconfirmed' },
      { path: P(3), generation: String(Number(gC) + 1), retry: 'auto', reason: 'delete-failed' }, // 記錄的版本與現在的不同
      { path: P(4), generation: null, retry: 'auto', reason: 'x' },
      { path: P(5), generation: gE }, // 舊格式：沒有 retry 欄位
      { path: P(6), generation: refd2.generation, retry: 'manual', reason: 'copy-rejected' },
    ],
  })
  const { s, calls } = spied(strictStorage)
  await editRequestCore(db, s, PLANNER, { requestId: 'e', fields: { projectName: '觸發 sweep' } })
  assert.deepEqual(calls.remove.map((c) => c.path).sort(), [P(2), P(3)].sort(), '只有 auto 且有 generation 的才送刪除')
  assert.ok(calls.remove.every((c) => c.opts?.ifGenerationMatch), '每個刪除都帶 generation 前置條件')
  const objs = await objectsOf('e')
  assert.ok(!objs.includes(P(2)), 'auto 且版本相符的已刪')
  for (const n of [1, 3, 4, 5, 6]) assert.ok(objs.includes(P(n)), `P(${n}) 保留`)
  assert.equal(await readObject(P(3)), 'auto-mismatch-body')
  const byPath = Object.fromEntries((await getRequest('e')).pendingFinalCleanup.map((e) => [e.path, e]))
  assert.equal(byPath[P(2)], undefined)
  assert.equal(byPath[P(6)], undefined, '已被引用：只移除記錄')
  assert.equal(byPath[P(1)].retry, 'manual')
  assert.equal(byPath[P(3)].retry, 'manual'); assert.equal(byPath[P(3)].reason, 'generation-mismatch')
  assert.equal(byPath[P(4)].retry, 'auto'); assert.equal(byPath[P(4)].generation, null)
  assert.equal(byPath[P(5)].retry, undefined)
  const dl = await download(refd2.url)
  assert.equal(dl.status, 200); assert.equal(dl.body, 'referenced-body')
  assert.equal((await storage.stat(P(6))).generation, refd2.generation)
  // 再跑一次 sweep：P(3) 已是 manual，不會再送刪除
  const again = spied(strictStorage)
  await editRequestCore(db, again.s, PLANNER, { requestId: 'e', fields: { projectName: '再觸發' } })
  assert.deepEqual(again.calls.remove, [])
})

test('轉接器 remove：明確要求 ifGenerationMatch 卻沒有值 → 拒絕，不送無條件刪除', async () => {
  const calls = []
  const a = createStorageAdapter(() => ({ name: 'b', file: (name) => ({ name, delete: async (o) => { calls.push({ name, o }) } }) }))
  for (const bad of [undefined, null, '', 0]) await assert.rejects(a.remove('attachments/r/final/x.pdf', { ifGenerationMatch: bad }), /拒絕無條件刪除/)
  assert.deepEqual(calls, [])
})

// ── 整個資料夾的清理(取消、需求被刪除、結案後清理)不能繞過 final/ 的保護 ──────────────────────────────
// 原則：第一層(客戶端能寫的原檔、舊附件)照路徑刪；final/ 只刪「有可信 generation(複製回應記在 Firestore 的版本)」的，而且帶 generation 前置條件。
// 沒有可信版本、版本對不上、manual 記錄、沒有任何記錄的 final/ 物件一律保留。
// 驗證層級：Storage Emulator 不執行 generation 前置條件，所以「對不上」用 strictStorage(會執行前置條件的轉接包裝)模擬，
// 並用 spied 記錄每一次 remove(有沒有帶 ifGenerationMatch)；「既有複本沒被動到」用 Firestore 的 attachments[].url 實際對 Storage Emulator 下載。
const deletedEvent = (id, data) => ({ params: { id }, data: data === undefined ? undefined : { data: () => data } })
const finalRemoves = (calls) => calls.remove.filter((c) => c.path.includes('/final/'))
const P = (id, n, base = 'x.pdf') => `attachments/${id}/final/${String(n).repeat(12)}-0-${base}`
async function completedRequest(id, n = 2) {
  await putRequest(id, { pendingAttachments: n })
  await upload(id, n)
  await complete(id, declare(id, n))
  return getRequest(id)
}
const putFinal = async (path, body) => { await putObject(path, body); return (await storage.stat(path)).generation }
const setPending = (id, list) => db.collection('requests').doc(id).update({ pendingFinalCleanup: list })

test('取消：auto 待清理記錄(有可信 generation)的複本 → 帶該 generation 前置條件刪除；需求取消成功', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  const gen = await putFinal(P('r', 1), 'orphan copy')
  await setPending('r', [{ path: P('r', 1), generation: gen, retry: 'auto', reason: 'commit-unconfirmed' }])
  const { s, calls } = spied(strictStorage)
  await cancel('r', PLANNER, undefined, s)
  assert.equal(await exists('r'), false)
  assert.deepEqual(await objectsOf('r'), [])
  const rem = finalRemoves(calls)
  assert.equal(rem.length, 1)
  assert.equal(rem[0].opts.ifGenerationMatch, gen)
})

test('取消：auto 記錄的複本被換成別的版本(generation 對不上) → 不刪，改記為 manual(generation-mismatch)，需求保留、不回報已取消', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  const gen = await putFinal(P('r', 1), 'recorded version')
  await setPending('r', [{ path: P('r', 1), generation: gen, retry: 'auto', reason: 'delete-failed' }])
  await putObject(P('r', 1), 'someone replaced it')
  const { s, calls } = spied(strictStorage)
  await rejects(cancel('r', PLANNER, undefined, s), 'failed-precondition', 'cleanup-manual')
  assert.equal(await readObject(P('r', 1)), 'someone replaced it')
  assert.ok(calls.remove.every((c) => !c.path.includes('/final/') || c.opts?.ifGenerationMatch), '沒有對 final/ 送出無條件刪除')
  const r = await getRequest('r')
  assert.deepEqual(r.pendingFinalCleanup, [{ path: P('r', 1), generation: gen, retry: 'manual', reason: 'generation-mismatch' }])
  assert.deepEqual(r.cleanupProtectedPaths, [P('r', 1)])
  assert.equal(attachmentLockState(r), 'cancelling')
})

test('取消：manual 記錄(複製被拒/結果不明/沒有 generation)的複本 → 重試多少次都不刪；人工處理(物件已不在)之後再取消才成功', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  await putFinal(P('r', 2, 'y.pdf'), 'unknown-outcome copy')
  await setPending('r', [{ path: P('r', 2, 'y.pdf'), generation: null, retry: 'manual', reason: 'copy-outcome-unknown' }])
  const { s, calls } = spied(strictStorage)
  await rejects(cancel('r', PLANNER, undefined, s), 'failed-precondition', 'cleanup-manual')
  await rejects(cancel('r', PLANNER, undefined, s), 'failed-precondition', 'cleanup-manual')
  assert.deepEqual(finalRemoves(calls), [], '兩次取消都沒有對受保護的複本送出任何刪除')
  assert.equal(await readObject(P('r', 2, 'y.pdf')), 'unknown-outcome copy')
  const r = await getRequest('r')
  assert.equal(r.cleanupAttempts, 2)
  assert.equal(r.pendingFinalCleanup.length, 1)
  // 工程人員確認這是孤兒之後，在主控台刪掉該物件(這裡用轉接器直接刪)；再取消一次：物件已不在的待查記錄自動移除
  await storage.remove(P('r', 2, 'y.pdf'))
  await cancel('r')
  assert.equal(await exists('r'), false)
  assert.deepEqual(await objectsOf('r'), [])
})

test('取消與記錄交錯：清理檢查通過後、刪除需求前，另一個失敗中的操作剛記下待清理複本 → 不刪需求，記錄與保護不會消失', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  const late = P('r', 3, 'late.pdf')
  const hooks = {
    beforeDelete: async () => {
      await putObject(late, 'copy recorded by a failing complete')
      await setPending('r', [{ path: late, generation: null, retry: 'manual', reason: 'copy-outcome-unknown' }])
    },
  }
  await rejects(cancel('r', PLANNER, { hooks }), 'failed-precondition', 'cleanup-manual')
  assert.equal(await exists('r'), true)
  assert.deepEqual((await getRequest('r')).pendingFinalCleanup.map((e) => e.path), [late])
  assert.equal(await readObject(late), 'copy recorded by a failing complete')
})

test('取消後「完成」重試不會誤報成功：需求卡在需人工確認時，完成回 cancelled、沒有任何附件被引用', async () => {
  await putRequest('r', { pendingAttachments: 1 })
  await upload('r', 1)
  await putObject(P('r', 1), 'protected')
  await rejects(cancel('r'), 'failed-precondition', 'cleanup-manual')
  await rejects(complete('r', declare('r', 1)), 'failed-precondition')
  const r = await getRequest('r')
  assert.deepEqual(r.attachments, [])
  assert.equal(attachmentLockState(r), 'cancelling')
})

// ── cleanupOnDelete：需求文件被刪除之後的清理(測試直接呼叫觸發器的 handler；另有一項用 cleanupOnDelete.run 走真正的觸發器包裝) ──
test('cleanupOnDelete：正常刪除已完成的需求 → 第一層檔案照路徑刪，final/ 複本只刪有 generation 的、一律帶該 generation 前置條件；別筆需求不動；觸發器重跑安全', async () => {
  const snapshot = await completedRequest('r', 2)
  await putObject('attachments/r/leftover.pdf', 'legacy leftover')
  await completedRequest('o', 1)
  await db.collection('requests').doc('r').delete()
  const { s, calls } = spied(strictStorage)
  const res = await handleCleanupOnDelete(deletedEvent('r', snapshot), { storage: s })
  assert.deepEqual(res.kept, [])
  assert.deepEqual(await objectsOf('r'), [])
  const rem = finalRemoves(calls)
  assert.equal(rem.length, 2)
  assert.deepEqual(rem.map((c) => [c.path, c.opts.ifGenerationMatch]).sort(), snapshot.attachments.map((a) => [a.storagePath, a.generation]).sort())
  await assertDownloads('o', ['content-0']) // 別筆需求的複本連結照常能下載
  // 觸發器重跑：沒有東西可刪，不送任何刪除
  const again = spied(strictStorage)
  const res2 = await handleCleanupOnDelete(deletedEvent('r', snapshot), { storage: again.s })
  assert.deepEqual(again.calls.remove, [])
  assert.deepEqual(res2.kept, [])
})

test('cleanupOnDelete：沒有可信版本的 final/ 物件(附件紀錄通不過驗證、沒有任何記錄、manual 記錄)一律保留；有待確認附件時第一層也只刪被可解析附件對應到的；沒有對 final/ 送出任何刪除', async () => {
  await putObject('attachments/r/old-legacy.pdf', 'legacy')
  await putFinal(P('r', 1), 'referenced but no generation recorded')
  await putFinal(P('r', 2), 'no record at all')
  const manualGen = await putFinal(P('r', 3), 'manual record')
  const data = {
    attachments: [{ name: 'a', url: 'u', size: 1, storagePath: P('r', 1) }],
    pendingFinalCleanup: [{ path: P('r', 3), generation: manualGen, retry: 'manual', reason: 'copy-outcome-unknown' }],
  }
  const { s, calls } = spied(strictStorage)
  const res = await handleCleanupOnDelete(deletedEvent('r', data), { storage: s })
  assert.deepEqual(finalRemoves(calls), [])
  assert.deepEqual((await objectsOf('r')).sort(), ['attachments/r/old-legacy.pdf', P('r', 1), P('r', 2), P('r', 3)].sort(), '有待確認附件(url 通不過驗證)：受保護的 final/ 與無法確認歸屬的第一層物件都不刪')
  assert.deepEqual(res.kept.map((k) => [k.path, k.reason]).sort(), [['attachments/r/old-legacy.pdf', 'unconfirmed-ownership'], [P('r', 1), 'attachment-conflict'], [P('r', 2), 'no-trusted-generation'], [P('r', 3), 'manual-protected']].sort())
  assert.equal(await readObject(P('r', 2)), 'no record at all')
})

test('cleanupOnDelete：目標已被換成另一個版本(generation 對不上) → 不刪；同一筆的其他複本照常清掉；沒有 final/ 的無條件刪除', async () => {
  const snapshot = await completedRequest('r', 2)
  const [a0, a1] = snapshot.attachments
  await putObject(a0.storagePath, 'a different version now')
  const { s, calls } = spied(strictStorage)
  const res = await handleCleanupOnDelete(deletedEvent('r', snapshot), { storage: s })
  assert.deepEqual(res.kept.map((k) => [k.path, k.reason, k.source]), [[a0.storagePath, 'generation-mismatch', 'attachment']])
  assert.equal(await readObject(a0.storagePath), 'a different version now')
  assert.ok(!(await objectsOf('r')).includes(a1.storagePath))
  assert.ok(finalRemoves(calls).every((c) => c.opts?.ifGenerationMatch))
})

test('cleanupOnDelete：auto 待清理記錄(有 generation)的複本照 generation 刪；event.data 讀不到時只清第一層、final/ 全部保留', async () => {
  const gen = await putFinal(P('r', 1), 'auto-recorded copy')
  await putFinal(P('r', 2), 'someone else copy')
  await putObject('attachments/r/f0.pdf', 'draft')
  const { s, calls } = spied(strictStorage)
  await handleCleanupOnDelete(deletedEvent('r', { pendingFinalCleanup: [{ path: P('r', 1), generation: gen, retry: 'auto', reason: 'commit-unconfirmed' }] }), { storage: s })
  assert.deepEqual(finalRemoves(calls).map((c) => [c.path, c.opts.ifGenerationMatch]), [[P('r', 1), gen]])
  assert.deepEqual(await objectsOf('r'), [P('r', 2)])
  const none = spied(strictStorage)
  await putObject('attachments/r/f1.pdf', 'draft2')
  await handleCleanupOnDelete(deletedEvent('r', undefined), { storage: none.s })
  assert.deepEqual(finalRemoves(none.calls), [])
  assert.deepEqual(await objectsOf('r'), [P('r', 2)])
})

test('cleanupOnDelete 觸發器本身(cleanupOnDelete.run)呼叫的是同一個核心：受保護的 final/ 複本沒被整個前綴刪掉，被引用且有 generation 的複本被清掉', async () => {
  assert.equal(typeof cleanupOnDelete.run, 'function')
  const snapshot = await completedRequest('r', 1)
  await putFinal(P('r', 9, 'protected.pdf'), 'manual-confirmation copy')
  await db.collection('requests').doc('r').delete()
  await cleanupOnDelete.run(deletedEvent('r', snapshot))
  assert.deepEqual(await objectsOf('r'), [P('r', 9, 'protected.pdf')])
  assert.equal(await readObject(P('r', 9, 'protected.pdf')), 'manual-confirmation copy')
})

// ── cleanupOldAttachments：結案超過 30 天的附件清理 ──────────────────────────────────────────
const completeLongAgo = (id) => db.collection('requests').doc(id).update({ status: 'completed', completedAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) })

test('結案附件清理：只刪有 generation 的複本(帶前置條件)與第一層檔案；未被認領的 final/ 保留並記為 manual；附件清單清空', async () => {
  await completedRequest('r', 2)
  await putObject('attachments/r/old-leftover.pdf', 'leftover')
  const foreign = P('r', 7, 'foreign.pdf')
  await putFinal(foreign, 'unclaimed copy')
  await completeLongAgo('r')
  const before = (await getRequest('r')).attachments
  const { s, calls } = spied(strictStorage)
  const out = await runCleanupOldAttachments({ firestoreDb: db, storage: s })
  assert.equal(out.cleaned, 1)
  const rem = finalRemoves(calls)
  assert.deepEqual(rem.map((c) => [c.path, c.opts.ifGenerationMatch]).sort(), before.map((a) => [a.storagePath, a.generation]).sort())
  assert.deepEqual(await objectsOf('r'), [foreign], '只剩沒有可信版本的 final/')
  const r = await getRequest('r')
  assert.deepEqual(r.attachments, [])
  assert.ok(r.attachmentsPurgedAt)
  assert.deepEqual(r.pendingFinalCleanup, [{ path: foreign, generation: null, retry: 'manual', reason: 'unrecorded-final' }])
})

test('結案附件清理：已發布的複本版本對不上 → 不刪、不清空附件清單；Firestore 的連結仍可下載，內容、token、generation 不變；下次(版本恢復一致後)才清', async () => {
  const snapshot = await completedRequest('r', 1)
  await completeLongAgo('r')
  const att = snapshot.attachments[0]
  const mismatch = { ...strictStorage, remove: async (p, o) => { if (p === att.storagePath) throw err412(); return strictStorage.remove(p, o) } }
  const out = await runCleanupOldAttachments({ firestoreDb: db, storage: mismatch })
  assert.equal(out.cleaned, 0)
  const r = await getRequest('r')
  assert.equal(r.attachments.length, 1, '附件清單保留(唯一的指標不能消失)')
  assert.equal(r.attachmentsPurgedAt, undefined)
  assert.equal(r.pendingFinalCleanup, undefined, '仍被引用：引用本身就是保護，不另記待清理')
  await assertDownloads('r', ['content-0'])
})

// ── 編輯移除 final/ 附件：只能刪原本的物件版本 ─────────────────────────────────────────────
// 路徑與可信 generation 取自「交易裡讀到的舊附件紀錄」(不採用客戶端傳入的版本、不用 list/stat 的目前版本)，和附件清單的變更同一個交易記成待清理，
// 交易成功後才帶 ifGenerationMatch 刪除。Emulator 不執行 generation 前置條件，所以版本不符用 strictStorage 模擬，並斷言實際送出的刪除參數。
const pubAtts = async (id) => (await getRequest(id)).attachments
const loadedOf = async (id) => (await pubAtts(id)).map((a) => a.storagePath)
const editRemove = (id, removePaths, expected, st, extra = {}, opts) =>
  editRequestCore(db, st, PLANNER, { requestId: id, attachments: { expected, remove: removePaths, add: [], ...extra } }, opts)

test('編輯移除 final/ 附件：版本相符 → 只刪原本的版本(帶記錄的 generation，不採用客戶端傳入的版本)；其餘附件的連結仍可下載；沒有待清理殘留', async () => {
  await completedRequest('e', 2)
  const [a0, a1] = await pubAtts('e')
  const expected = await loadedOf('e')
  const { s, calls } = spied(strictStorage)
  await editRemove('e', [a0.storagePath], expected, s, { generations: { [a0.storagePath]: '1' }, generation: '1' })
  const rem = finalRemoves(calls)
  assert.deepEqual(rem.map((c) => [c.path, c.opts.ifGenerationMatch]), [[a0.storagePath, a0.generation]], '帶的是舊附件紀錄上的 generation')
  assert.ok(!(await objectsOf('e')).includes(a0.storagePath))
  const r = await getRequest('e')
  assert.deepEqual(r.attachments.map((a) => a.storagePath), [a1.storagePath])
  assert.equal(r.pendingFinalCleanup, undefined)
  await assertDownloads('e', ['content-1'])
})

test('編輯移除 final/ 附件：物件在編輯前被換成別的版本(412) → 不刪，記為 manual(generation-mismatch)，附件清單仍照編輯結果更新', async () => {
  await completedRequest('e', 2)
  const [a0, a1] = await pubAtts('e')
  await putObject(a0.storagePath, 'replaced after publish')
  const { s, calls } = spied(strictStorage)
  await editRemove('e', [a0.storagePath], [a0.storagePath, a1.storagePath], s)
  assert.ok(calls.remove.filter((c) => c.path === a0.storagePath).every((c) => c.opts?.ifGenerationMatch === a0.generation), '只送帶 generation 的刪除')
  assert.equal(await readObject(a0.storagePath), 'replaced after publish')
  const r = await getRequest('e')
  assert.deepEqual(r.attachments.map((a) => a.storagePath), [a1.storagePath])
  assert.deepEqual(r.pendingFinalCleanup, [{ path: a0.storagePath, generation: a0.generation, retry: 'manual', reason: 'generation-mismatch' }])
  // 之後的 sweep 不再碰它
  const later = spied(strictStorage)
  await editRequestCore(db, later.s, PLANNER, { requestId: 'e', fields: { projectName: '再編輯' } })
  assert.deepEqual(finalRemoves(later.calls), [])
})

test('編輯移除 final/ 附件：舊附件紀錄沒有可信 generation → 保留物件、記 manual(removed-no-generation)，不送任何刪除', async () => {
  await putRequest('e', { pendingAttachments: 0 })
  const p = P('e', 4, 'nogen.pdf')
  await putObject(p, 'no generation recorded')
  await db.collection('requests').doc('e').update({ attachments: [{ name: 'x.pdf', url: `https://firebasestorage.googleapis.com/v0/b/${bucket().name}/o/${encodeURIComponent(p)}?alt=media&token=t`, size: 5, storagePath: p }] })
  const { s, calls } = spied(strictStorage)
  await editRemove('e', [p], [p], s)
  assert.deepEqual(finalRemoves(calls), [])
  assert.equal(await readObject(p), 'no generation recorded')
  const r = await getRequest('e')
  assert.deepEqual(r.attachments, [])
  assert.deepEqual(r.pendingFinalCleanup, [{ path: p, generation: null, retry: 'manual', reason: 'removed-no-generation' }])
})

test('編輯移除 final/ 附件：該路徑已有 manual 保護記錄 → 保留原記錄(不降級成 auto)，不刪', async () => {
  await completedRequest('e', 1)
  const [a0] = await pubAtts('e')
  await setPending('e', [{ path: a0.storagePath, generation: null, retry: 'manual', reason: 'copy-outcome-unknown' }])
  const { s, calls } = spied(strictStorage)
  await editRemove('e', [a0.storagePath], [a0.storagePath], s)
  assert.deepEqual(finalRemoves(calls), [])
  assert.ok((await objectsOf('e')).includes(a0.storagePath))
  assert.deepEqual((await getRequest('e')).pendingFinalCleanup, [{ path: a0.storagePath, generation: null, retry: 'manual', reason: 'copy-outcome-unknown' }])
})

test('編輯移除 final/ 附件：暫時性刪除失敗 → 記錄(auto，帶原 generation)留下；之後成功的編輯重試，仍帶同一個 generation，不會變成無條件刪除', async () => {
  await completedRequest('e', 2)
  const [a0] = await pubAtts('e')
  let failOnce = true
  const base = spied(strictStorage)
  const flakyOnce = { ...base.s, remove: async (p, o) => { if (failOnce && p === a0.storagePath) { failOnce = false; base.calls.remove.push({ path: p, opts: o, failed: true }); throw new Error('503 backend error') } return base.s.remove(p, o) } }
  await editRemove('e', [a0.storagePath], await loadedOf('e'), flakyOnce)
  assert.ok((await objectsOf('e')).includes(a0.storagePath), '暫時性失敗，物件還在')
  assert.deepEqual((await getRequest('e')).pendingFinalCleanup, [{ path: a0.storagePath, generation: a0.generation, retry: 'auto', reason: 'removed-by-edit' }])
  const retry = spied(strictStorage)
  await editRequestCore(db, retry.s, PLANNER, { requestId: 'e', fields: { projectName: '重試清理' } })
  assert.deepEqual(finalRemoves(retry.calls).map((c) => [c.path, c.opts.ifGenerationMatch]), [[a0.storagePath, a0.generation]])
  assert.ok(!(await objectsOf('e')).includes(a0.storagePath))
  assert.equal((await getRequest('e')).pendingFinalCleanup, undefined)
  assert.ok(base.calls.remove.every((c) => c.opts?.ifGenerationMatch || !c.path.includes('/final/')))
})

test('編輯交易失敗或結果不明：被移除的舊附件完全不動(沒有刪除請求、沒有待清理記錄)，原附件的下載連結、token、generation 不變', async () => {
  await completedRequest('e', 2)
  const [a0] = await pubAtts('e')
  const expected = await loadedOf('e')
  const urls = await urlsOf('e')
  // (1) 交易提交結果不明(丟非判斷性錯誤)
  const one = spied(strictStorage)
  await assert.rejects(editRemove('e', [a0.storagePath], expected, one.s, {}, { hooks: { inTx: () => { throw new Error('UNAVAILABLE: 提交結果不明') } } }), /UNAVAILABLE/)
  assert.deepEqual(finalRemoves(one.calls), [])
  // (2) 並行編輯衝突：expected 與目前不一致，整個放棄
  const two = spied(strictStorage)
  await rejects(editRemove('e', [a0.storagePath], [expected[1]], two.s), 'aborted', 'attachments-changed')
  assert.deepEqual(finalRemoves(two.calls), [])
  const r = await getRequest('e')
  assert.equal(r.pendingFinalCleanup, undefined)
  assert.deepEqual(await urlsOf('e'), urls)
  await assertDownloads('e', ['content-0', 'content-1'])
})

test('編輯移除 final/ 附件：寫入成功但回應遺失 → 待清理記錄已在同一個交易寫下(不遺漏)；之後成功的編輯帶 generation 清掉；重試同一份編輯被擋、不覆寫記錄', async () => {
  await completedRequest('e', 2)
  const [a0] = await pubAtts('e')
  const expected = await loadedOf('e')
  await assert.rejects(editRemove('e', [a0.storagePath], expected, storage, {}, { hooks: { afterCommit: () => { throw new Error('回應遺失') } } }), /回應遺失/)
  const pending = [{ path: a0.storagePath, generation: a0.generation, retry: 'auto', reason: 'removed-by-edit' }]
  assert.deepEqual((await getRequest('e')).pendingFinalCleanup, pending)
  assert.ok((await objectsOf('e')).includes(a0.storagePath), '回應遺失時還沒刪')
  await rejects(editRemove('e', [a0.storagePath], expected, storage), 'aborted', 'attachments-changed') // 用舊的載入清單重試被擋
  assert.deepEqual((await getRequest('e')).pendingFinalCleanup, pending, '記錄沒有被覆寫或遺漏')
  const later = spied(strictStorage)
  await editRequestCore(db, later.s, PLANNER, { requestId: 'e', fields: { projectName: '之後的編輯' } })
  assert.deepEqual(finalRemoves(later.calls).map((c) => [c.path, c.opts.ifGenerationMatch]), [[a0.storagePath, a0.generation]])
  assert.ok(!(await objectsOf('e')).includes(a0.storagePath))
})

// ── 結案清理：「是否仍被引用」與「有沒有可信 generation」分開判斷 ───────────────────────────────

test('結案清理：仍被引用但沒有可信 generation → 整筆不動手、保留附件清單、不標成已清理；Firestore 連結仍可下載；重跑結果相同', async () => {
  const snap = await completedRequest('r', 2)
  const stripped = snap.attachments.map(({ generation, ...rest }) => rest) // 紀錄上沒有可信版本
  await db.collection('requests').doc('r').update({ attachments: stripped })
  await completeLongAgo('r')
  for (let i = 0; i < 2; i++) {
    const { s, calls } = spied(strictStorage)
    const out = await runCleanupOldAttachments({ firestoreDb: db, storage: s })
    assert.equal(out.cleaned, 0)
    assert.deepEqual(calls.remove, [], '沒有任何刪除請求(包括另一個有版本以外的物件)')
  }
  const r = await getRequest('r')
  assert.equal(r.attachments.length, 2)
  assert.equal(r.attachmentsPurgedAt, undefined)
  for (const [i, a] of r.attachments.entries()) {
    const dl = await download(a.url)
    assert.equal(dl.status, 200)
    assert.equal(dl.body, `content-${i}`)
    assert.ok((await storage.stat(a.storagePath)).tokens.includes(tokenOf(a.url)))
  }
})

test('結案清理：manual 保護記錄的複本(即使附件紀錄有 generation)→ 該複本不刪、紀錄保留、不標記已清理；沒受保護的另一個照常刪除並移除紀錄；保留的連結仍可下載', async () => {
  const snap = await completedRequest('r', 2)
  const [a0] = snap.attachments
  await setPending('r', [{ path: a0.storagePath, generation: a0.generation, retry: 'manual', reason: 'generation-mismatch' }])
  await completeLongAgo('r')
  const { s, calls } = spied(strictStorage)
  const out = await runCleanupOldAttachments({ firestoreDb: db, storage: s })
  assert.equal(out.cleaned, 0)
  assert.deepEqual(finalRemoves(calls).map((c) => [c.path, c.opts.ifGenerationMatch]), [[snap.attachments[1].storagePath, snap.attachments[1].generation]], '只處理沒受保護的那個，manual 的不送刪除')
  const r = await getRequest('r')
  assert.deepEqual(r.attachments.map((a) => a.storagePath), [a0.storagePath])
  assert.equal(r.attachmentsPurgedAt, undefined)
  assert.equal(r.pendingFinalCleanup.length, 1)
  assert.equal(await readObject(a0.storagePath), 'content-0')
  const dl = await download(a0.url)
  assert.equal(dl.status, 200)
  assert.equal(dl.body, 'content-0')
})

test('結案清理：暫時性失敗 → 不清空附件清單；下次重跑(恢復後)才清乾淨並標記；再重跑安全(不送刪除)', async () => {
  const snap = await completedRequest('r', 1)
  await completeLongAgo('r')
  const att = snap.attachments[0]
  const down = { ...strictStorage, remove: async (p, o) => { if (p === att.storagePath) throw new Error('503 backend error'); return strictStorage.remove(p, o) } }
  assert.equal((await runCleanupOldAttachments({ firestoreDb: db, storage: down })).cleaned, 0)
  let r = await getRequest('r')
  assert.equal(r.attachments.length, 1)
  assert.equal(r.attachmentsPurgedAt, undefined)
  await assertDownloads('r', ['content-0'])
  const { s, calls } = spied(strictStorage)
  assert.equal((await runCleanupOldAttachments({ firestoreDb: db, storage: s })).cleaned, 1)
  assert.deepEqual(finalRemoves(calls).map((c) => [c.path, c.opts.ifGenerationMatch]), [[att.storagePath, att.generation]])
  r = await getRequest('r')
  assert.deepEqual(r.attachments, [])
  assert.ok(r.attachmentsPurgedAt)
  const again = spied(strictStorage)
  assert.equal((await runCleanupOldAttachments({ firestoreDb: db, storage: again.s })).cleaned, 0)
  assert.deepEqual(again.calls.remove, [])
})

test('結案清理：清理期間附件清單被改動(舊版斷言改為合併語意)→ 新的附件不被舊快照覆蓋', async () => {
  const snap = await completedRequest('r', 1)
  await completeLongAgo('r')
  const att = snap.attachments[0]
  const extra = { name: 'late.pdf', url: 'https://example.com/late', size: 1, storagePath: P('r', 8, 'late.pdf'), generation: '777' }
  const racing = { ...strictStorage, remove: async (p, o) => { await db.collection('requests').doc('r').update({ attachments: FieldValue.arrayUnion(extra) }); return strictStorage.remove(p, o) } }
  assert.equal((await runCleanupOldAttachments({ firestoreDb: db, storage: racing })).cleaned, 0)
  const r = await getRequest('r')
  assert.equal(r.attachmentsPurgedAt, undefined)
  assert.deepEqual(r.attachments.map((a) => a.storagePath), [extra.storagePath], '原附件已處理、紀錄移除；新增的附件沒有被舊快照覆蓋')
})

// ── 結案清理：部分成功時只移除已處理的附件紀錄(逐一處理，交易合併回目前清單) ─────────────────────────
// 例：A 真的刪除成功、B 回 503 → A 的物件與紀錄都移除，B 的紀錄與連結保留、整筆還沒標記已清理；B 恢復後重跑只處理 B。
const failPaths = (base, paths, make) => ({ ...base, remove: async (p, o) => { if (paths.includes(p)) throw make(); return base.remove(p, o) } })
const err503 = () => Object.assign(new Error('503 Service Unavailable'), { code: 503 })

test('結案清理(實際 runCleanupOldAttachments)：A 刪除成功、B 回 503 → A 的物件與附件紀錄移除；B 紀錄仍在且原連結仍可下載；尚未 attachmentsPurgedAt；B 恢復後重跑只處理 B，再重跑不送刪除', async () => {
  const snap = await completedRequest('r', 2)
  const [A, B] = snap.attachments
  const urlB = B.url
  await completeLongAgo('r')

  // 第一次：B 故障
  const first = spied(failPaths(strictStorage, [B.storagePath], err503))
  const out1 = await runCleanupOldAttachments({ firestoreDb: db, storage: first.s })
  assert.equal(out1.cleaned, 0, '還有附件沒處理，不算清理完成')
  let r = await getRequest('r')
  assert.deepEqual(r.attachments.map((a) => a.storagePath), [B.storagePath], 'A 的紀錄已移除、B 的原紀錄保留')
  assert.deepEqual(r.attachments[0], B, 'B 的紀錄完全沒被改動')
  assert.equal(r.attachmentsPurgedAt, undefined)
  assert.ok(!(await objectsOf('r')).includes(A.storagePath), 'A 的物件已刪')
  assert.ok((await objectsOf('r')).includes(B.storagePath))
  const dl = await download(urlB)
  assert.equal(dl.status, 200)
  assert.equal(dl.body, 'content-1')
  assert.ok((await storage.stat(B.storagePath)).tokens.includes(tokenOf(urlB)))
  const gens = new Map([[A.storagePath, A.generation], [B.storagePath, B.generation]])
  for (const c of finalRemoves(first.calls)) assert.equal(c.opts?.ifGenerationMatch, gens.get(c.path), '每個 final/ 刪除都帶原先記錄的 generation')
  assert.deepEqual(finalRemoves(first.calls).map((c) => c.path).sort(), [A.storagePath, B.storagePath].sort())

  // 第二次：B 恢復，只處理 B
  const second = spied(strictStorage)
  const out2 = await runCleanupOldAttachments({ firestoreDb: db, storage: second.s })
  assert.equal(out2.cleaned, 1)
  assert.deepEqual(finalRemoves(second.calls).map((c) => [c.path, c.opts.ifGenerationMatch]), [[B.storagePath, B.generation]], '只處理 B，帶 B 原先記錄的 generation')
  r = await getRequest('r')
  assert.deepEqual(r.attachments, [])
  assert.ok(r.attachmentsPurgedAt)
  assert.deepEqual(await objectsOf('r'), [])

  // 第三次：沒有東西可刪
  const third = spied(strictStorage)
  assert.equal((await runCleanupOldAttachments({ firestoreDb: db, storage: third.s })).cleaned, 0)
  assert.deepEqual(third.calls.remove, [])
})

test('結案清理：檔案已刪但 Firestore 更新沒成功 → 重跑補齊紀錄(物件已確認不存在)，不再送刪除，也不刪到其他附件', async () => {
  const snap = await completedRequest('r', 2)
  const [A, B] = snap.attachments
  await completeLongAgo('r')
  await storage.remove(A.storagePath) // 上次排程：A 已刪，但紀錄沒來得及更新
  const { s, calls } = spied(strictStorage)
  const out = await runCleanupOldAttachments({ firestoreDb: db, storage: s })
  assert.equal(out.cleaned, 1)
  assert.deepEqual(finalRemoves(calls).map((c) => [c.path, c.opts.ifGenerationMatch]), [[B.storagePath, B.generation]], '只刪 B，A 已不存在不再送刪除')
  const r = await getRequest('r')
  assert.deepEqual(r.attachments, [])
  assert.ok(r.attachmentsPurgedAt)
})

test('結案清理：A 刪除成功、B 版本不符(412) → 只移除 A 的紀錄；B 物件與紀錄、連結保留；B 沒有被無條件刪除', async () => {
  const snap = await completedRequest('r', 2)
  const [A, B] = snap.attachments
  await completeLongAgo('r')
  await putObject(B.storagePath, 'B replaced by a new version')
  const { s, calls } = spied(strictStorage)
  const out = await runCleanupOldAttachments({ firestoreDb: db, storage: s })
  assert.equal(out.cleaned, 0)
  const r = await getRequest('r')
  assert.deepEqual(r.attachments.map((a) => a.storagePath), [B.storagePath])
  assert.equal(r.attachmentsPurgedAt, undefined)
  assert.equal(await readObject(B.storagePath), 'B replaced by a new version')
  assert.ok(finalRemoves(calls).every((c) => c.opts?.ifGenerationMatch))
  assert.ok(!(await objectsOf('r')).includes(A.storagePath))
})

test('結案清理：清理期間並行新增附件 → 只移除已處理且仍一致的紀錄，新增的附件保留，不標記已清理(不用舊快照覆蓋)', async () => {
  const snap = await completedRequest('r', 2)
  const [A, B] = snap.attachments
  await completeLongAgo('r')
  const extra = { name: 'late.pdf', url: 'https://example.com/late', size: 1, storagePath: P('r', 8, 'late.pdf'), generation: '777' }
  let once = true
  const racing = { ...strictStorage, remove: async (p, o) => { if (once) { once = false; await db.collection('requests').doc('r').update({ attachments: FieldValue.arrayUnion(extra) }) } return strictStorage.remove(p, o) } }
  assert.equal((await runCleanupOldAttachments({ firestoreDb: db, storage: racing })).cleaned, 0)
  const r = await getRequest('r')
  assert.deepEqual(r.attachments.map((a) => a.storagePath), [extra.storagePath])
  assert.equal(r.attachmentsPurgedAt, undefined)
  assert.ok(![A, B].some((a) => r.attachments.some((x) => x.storagePath === a.storagePath)))
})

test('結案清理：清理期間附件被替換(同路徑但紀錄不一致) → 不移除新的紀錄', async () => {
  const snap = await completedRequest('r', 1)
  const [A] = snap.attachments
  await completeLongAgo('r')
  const replaced = { ...A, generation: '999', url: A.url + '&v=2' }
  const racing = { ...strictStorage, remove: async (p, o) => { await db.collection('requests').doc('r').update({ attachments: [replaced] }); return strictStorage.remove(p, o) } }
  assert.equal((await runCleanupOldAttachments({ firestoreDb: db, storage: racing })).cleaned, 0)
  const r = await getRequest('r')
  assert.deepEqual(r.attachments, [replaced], '新紀錄(不是清理的原附件)原樣保留')
  assert.equal(r.attachmentsPurgedAt, undefined)
})

// ── 結案清理：無法安全解析路徑的附件不能算已清理(無法解析路徑不等於物件不存在) ─────────────────────────
// 例：舊附件的檔名超過現行長度限制(200 字)，物件確實在 Storage 裡、也列得出來，但原紀錄的路徑通不過現行解析(attPath 回傳空值)。
const LONG_NAME = `${'L'.repeat(210)}.pdf`
async function addLongNameLegacy(id) {
  const path = `attachments/${id}/${LONG_NAME}`
  await putObject(path, 'legacy long-name content')
  await bucket().file(path).setMetadata({ metadata: { firebaseStorageDownloadTokens: 'legacy-token' } }) // 有效的下載 token
  const rec = { name: '舊附件.pdf', url: `https://firebasestorage.googleapis.com/v0/b/${bucket().name}/o/${encodeURIComponent(path)}?alt=media&token=legacy-token`, size: 25, storagePath: path }
  await db.collection('requests').doc(id).update({ attachments: FieldValue.arrayUnion(rec) })
  return { path, rec }
}

test('結案清理(先分類再刪除)：路徑無法解析的舊附件 → 任何一輪都不對它送刪除請求(連 503 的故障注入都不會被觸發)；原 URL 仍回 200；原紀錄不變、人工確認紀錄始終一筆、不標記；同筆正常 final/ 附件首次就被安全移除', async () => {
  const snap = await completedRequest('r', 1)
  const [A] = snap.attachments
  const { path, rec } = await addLongNameLegacy('r')
  await completeLongAgo('r')
  assert.ok((await objectsOf('r')).includes(path), '物件確實存在、列得出來')
  const dl0 = await download(rec.url)
  assert.equal(dl0.status, 200, '清理前：Firestore 保存的原 URL 可下載')
  assert.equal(dl0.body, 'legacy long-name content')

  // 首次：對舊檔的刪除注入 503——修正後根本不會提出該請求
  let faultHits = 0
  const faulty = { ...strictStorage, remove: async (p, o) => { if (p === path) { faultHits++; throw err503() } return strictStorage.remove(p, o) } }
  const first = spied(faulty)
  const out1 = await runCleanupOldAttachments({ firestoreDb: db, storage: first.s })
  assert.equal(out1.cleaned, 0)
  assert.equal(faultHits, 0, '503 的故障注入從未被觸發：沒有對舊檔提出刪除請求')
  assert.ok(!first.calls.remove.some((c) => c.path === path))
  assert.deepEqual(finalRemoves(first.calls).map((c) => [c.path, c.opts.ifGenerationMatch]), [[A.storagePath, A.generation]], '正常的 final/ 附件 A 帶原 generation 刪除')
  assert.ok(!(await objectsOf('r')).includes(A.storagePath))
  let r = await getRequest('r')
  assert.deepEqual(r.attachments, [rec], '只移除 A 的紀錄；舊附件原紀錄不變')
  assert.equal(r.attachmentPurgeReview.length, 1)
  assert.equal(r.attachmentPurgeReview[0].reason, 'unresolved-attachment-path')
  assert.equal(r.attachmentsPurgedAt, undefined)

  // 移除故障注入，重跑三次：任何一輪都沒有對舊檔送刪除請求
  const review = r.attachmentPurgeReview
  for (let i = 0; i < 3; i++) {
    const again = spied(strictStorage)
    assert.equal((await runCleanupOldAttachments({ firestoreDb: db, storage: again.s })).cleaned, 0)
    assert.deepEqual(again.calls.remove, [], `第 ${i + 2} 輪沒有任何刪除請求(舊檔不刪；A 已處理過)`)
    r = await getRequest('r')
    assert.deepEqual(r.attachments, [rec], '原附件紀錄不變')
    assert.deepEqual(r.attachmentPurgeReview, review, '人工確認紀錄始終只有同一筆，沒有重複')
    assert.equal(r.attachmentsPurgedAt, undefined)
    assert.ok((await objectsOf('r')).includes(path), '舊檔仍在')
    const dl = await download(rec.url)
    assert.equal(dl.status, 200, '原 URL 仍可下載')
    assert.equal(dl.body, 'legacy long-name content', '內容不變')
  }
})

test('結案清理：只有路徑無法解析的附件 → 永遠不標記已清理，紀錄與 URL 原封不動，人工處理紀錄只有一筆', async () => {
  await putRequest('r', { pendingAttachments: 0 })
  const { rec } = await addLongNameLegacy('r')
  await completeLongAgo('r')
  for (let i = 0; i < 3; i++) {
    const { s, calls } = spied(failPaths(strictStorage, [rec.storagePath], err503))
    assert.equal((await runCleanupOldAttachments({ firestoreDb: db, storage: s })).cleaned, 0)
    assert.deepEqual(calls.remove, [], '沒有對任何物件送出刪除請求')
  }
  assert.ok((await objectsOf('r')).includes(rec.storagePath), '舊檔仍在')
  const r = await getRequest('r')
  assert.deepEqual(r.attachments, [rec])
  assert.equal(r.attachmentsPurgedAt, undefined)
  assert.equal(r.attachmentPurgeReview.length, 1)
})

// ── 結案清理與預覽共用嚴格驗證(resolveAttachmentPath)：URL 與 storagePath 不一致、URL 指向其他 bucket 的紀錄一律保留，不送刪除 ─────────────────
// 分類、刪除授權、結果回寫都用同一份驗證結果：通不過的附件→待人工確認(attachmentPurgeReview 記原因)，原檔、原紀錄與 URL 都不動；
// 同筆其他通過驗證的附件仍逐檔清理。這兩個案例都不會連線到 URL 指向的 bucket(測試只對本地 Emulator 的 bucket 發請求)。
const putWithToken = async (path, body, token) => {
  await putObject(path, body)
  await bucket().file(path).setMetadata({ metadata: { firebaseStorageDownloadTokens: token } })
}
const urlFor = (bucketName, path, token) => `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encodeURIComponent(path)}?alt=media&token=${token}`
const addAttachmentRecord = (id, rec) => db.collection('requests').doc(id).update({ attachments: FieldValue.arrayUnion(rec) })

test('結案清理(嚴格驗證)：URL 與 storagePath 指向不同物件 → 兩個候選物件都不送刪除、原紀錄與 URL 不變、人工確認一筆；首次與重跑都一樣；同筆合法的 final/ 附件仍被清掉', async () => {
  const snap = await completedRequest('r', 1)
  const [A] = snap.attachments
  const X = 'attachments/r/candidate-x.pdf'
  const Y = 'attachments/r/candidate-y.pdf'
  await putWithToken(X, 'content of X', 'tok-x')
  await putWithToken(Y, 'content of Y', 'tok-y')
  const rec = { name: '不一致.pdf', url: urlFor(bucket().name, Y, 'tok-y'), size: 12, storagePath: X } // storagePath → X，URL → Y
  await addAttachmentRecord('r', rec)
  await completeLongAgo('r')

  for (let i = 0; i < 3; i++) {
    const { s, calls } = spied(strictStorage)
    const out = await runCleanupOldAttachments({ firestoreDb: db, storage: s })
    assert.equal(out.cleaned, 0, `第 ${i + 1} 輪不回報清理完成`)
    assert.ok(!calls.remove.some((c) => c.path === X || c.path === Y), `第 ${i + 1} 輪沒有對 X 或 Y 送出刪除請求`)
    if (i === 0) assert.deepEqual(finalRemoves(calls).map((c) => [c.path, c.opts.ifGenerationMatch]), [[A.storagePath, A.generation]], '合法的 final/ 附件 A 帶原 generation 清掉')
    else assert.deepEqual(calls.remove, [], '重跑沒有任何刪除請求')
    const r = await getRequest('r')
    assert.deepEqual(r.attachments, [rec], '只移除 A 的紀錄；不一致的原紀錄與 URL 完全不變')
    assert.equal(r.attachmentPurgeReview.length, 1, '人工確認紀錄不重複')
    assert.equal(r.attachmentPurgeReview[0].reason, 'unresolved-attachment-path')
    assert.equal(r.attachmentPurgeReview[0].detail, 'url-storagepath-mismatch')
    assert.equal(r.attachmentsPurgedAt, undefined)
    assert.equal(await readObject(X), 'content of X')
    assert.equal(await readObject(Y), 'content of Y')
    const dl = await download(rec.url)
    assert.equal(dl.status, 200)
    assert.equal(dl.body, 'content of Y', '原 URL 仍可下載')
  }
  assert.ok(!(await objectsOf('r')).includes(A.storagePath))
})

test('結案清理(嚴格驗證)：舊附件只有 URL 且 URL 指向其他 bucket → 不會只憑 URL 裡的路徑刪掉本地 bucket 的同路徑物件；原紀錄與 URL 不變；首次與重跑都沒有刪除請求；同筆合法附件仍被清掉', async () => {
  const snap = await completedRequest('r', 1)
  const [A] = snap.attachments
  const samePath = 'attachments/r/old-legacy.pdf'
  await putWithToken(samePath, 'local bucket object with the same path', 'local-token') // 本地測試 bucket 的同路徑物件
  const rec = { name: '舊附件.pdf', url: urlFor('some-other-project.appspot.com', samePath, 'other-token'), size: 10 } // 沒有 storagePath，URL 指向別的 bucket
  await addAttachmentRecord('r', rec)
  await completeLongAgo('r')

  for (let i = 0; i < 3; i++) {
    const { s, calls } = spied(strictStorage)
    const out = await runCleanupOldAttachments({ firestoreDb: db, storage: s })
    assert.equal(out.cleaned, 0)
    assert.ok(!calls.remove.some((c) => c.path === samePath), `第 ${i + 1} 輪沒有對本地同路徑物件送出刪除請求`)
    if (i === 0) assert.deepEqual(finalRemoves(calls).map((c) => [c.path, c.opts.ifGenerationMatch]), [[A.storagePath, A.generation]])
    else assert.deepEqual(calls.remove, [])
    const r = await getRequest('r')
    assert.deepEqual(r.attachments, [rec], '原紀錄與 URL 不變')
    assert.equal(r.attachmentPurgeReview.length, 1)
    assert.equal(r.attachmentPurgeReview[0].detail, 'bucket-mismatch')
    assert.equal(r.attachmentsPurgedAt, undefined)
    assert.equal(await readObject(samePath), 'local bucket object with the same path')
    const local = await download(urlFor(bucket().name, samePath, 'local-token')) // 只對本地 Emulator 發請求
    assert.equal(local.status, 200)
  }
})

test('結案清理(嚴格驗證)：未通過驗證的 final/ 紀錄(URL 指向其他 bucket)，它的 generation 不能當刪除依據 → final/ 物件保留、不送刪除', async () => {
  const snap = await completedRequest('r', 1)
  const [A] = snap.attachments
  const forged = { ...A, url: urlFor('some-other-project.appspot.com', A.storagePath, 'whatever') }
  await db.collection('requests').doc('r').update({ attachments: [forged] })
  await completeLongAgo('r')
  const { s, calls } = spied(strictStorage)
  assert.equal((await runCleanupOldAttachments({ firestoreDb: db, storage: s })).cleaned, 0)
  assert.deepEqual(calls.remove, [], '沒有任何刪除請求')
  assert.ok((await objectsOf('r')).includes(A.storagePath))
  const r = await getRequest('r')
  assert.deepEqual(r.attachments, [forged])
  assert.equal(r.attachmentPurgeReview[0].detail, 'bucket-mismatch')
  assert.equal(r.attachmentsPurgedAt, undefined)
})

test('結案清理(嚴格驗證)：沒有 storagePath、但 URL 通過驗證的合法舊附件 → 仍可用驗證過的 URL 路徑清理並移除紀錄', async () => {
  await putRequest('r', { pendingAttachments: 0 })
  const p = 'attachments/r/legit-legacy.pdf'
  await putWithToken(p, 'legit legacy', 'legacy-tok')
  await addAttachmentRecord('r', { name: '合法舊附件.pdf', url: urlFor(bucket().name, p, 'legacy-tok'), size: 12 })
  await completeLongAgo('r')
  const { s, calls } = spied(strictStorage)
  assert.equal((await runCleanupOldAttachments({ firestoreDb: db, storage: s })).cleaned, 1)
  assert.deepEqual(calls.remove.map((c) => c.path), [p])
  const r = await getRequest('r')
  assert.deepEqual(r.attachments, [])
  assert.ok(r.attachmentsPurgedAt)
  assert.equal(r.attachmentPurgeReview, undefined)
})

// ── 環境隔離：同一個已核對的 bucket 用於 Storage 轉接器、產生/驗證/下載附件 URL ─────────────────────────────
// 本機測試專案(demo-team-scheduler-rules)的 bucket 名稱和正式環境不同；全程只對本機 Emulator 發請求。
test('環境隔離：轉接器開啟的 bucket、產生的下載 URL、驗證與實際下載都是同一個隔離 bucket(名稱與正式不同)，正式 bucket 的 URL 不被接受', async () => {
  const trusted = getTrustedBucket()
  assert.notEqual(trusted, PRODUCTION_BUCKET, '測試用的是名稱不同的隔離 bucket')
  assert.equal(bucket().name, trusted, '轉接器實際開啟的就是核對過的 bucket')
  const snap = await completedRequest('r', 1)
  const [a] = snap.attachments
  assert.equal(new URL(a.url).pathname.split('/o/')[0], `/v0/b/${trusted}`, '產生的 URL 用核對過的 bucket')
  assert.equal(resolveAttachmentPath(a, 'r'), a.storagePath, '驗證通過')
  await assertDownloads('r', ['content-0']) // 實際下載(Emulator)
  assert.equal(resolveAttachmentPath({ ...a, url: a.url.replace(trusted, PRODUCTION_BUCKET) }, 'r'), null, '正式 bucket 的 URL 不被接受')
})

// ── 待人工確認優先於 auto 清理 ────────────────────────────────────────────────────────────
// 同一個 final/ 路徑同時有「待人工確認的附件紀錄」與「帶正確 generation 的 auto 待清理記錄」：任何一輪都不送刪除請求，物件與原紀錄不變，
// 人工確認紀錄只有一筆，不標記整筆已清理；同筆無衝突的正常附件仍照常安全清理。
for (const variant of ['bucket', 'mismatch']) {
  test(`結案清理：待人工確認附件(${variant === 'bucket' ? 'URL 指向其他 bucket、storagePath 指向 final/' : 'URL 指向 final/、storagePath 指向別處'})與同路徑 auto 記錄(帶正確 generation) → 首次與重跑都 0 次刪除；物件、原紀錄、auto 記錄不變；人工紀錄一筆；不標記；正常附件照常清理`, async () => {
    const snap = await completedRequest('r', 1)
    const [A] = snap.attachments
    const P = 'attachments/r/final/aaaaaaaaaaaa-0-conflict.pdf'
    const Q = 'attachments/r/final/bbbbbbbbbbbb-0-elsewhere.pdf'
    await putWithToken(P, 'conflict final body', 'tokP')
    if (variant === 'mismatch') await putWithToken(Q, 'elsewhere final body', 'tokQ') // storagePath 指向的另一個候選物件(也只用來保護)
    const genP = (await storage.stat(P)).generation
    const rec = variant === 'bucket'
      ? { name: '衝突.pdf', url: urlFor('some-other-project.appspot.com', P, 'x'), size: 19, storagePath: P, generation: genP }
      : { name: '衝突.pdf', url: urlFor(bucket().name, P, 'tokP'), size: 19, storagePath: Q, generation: genP }
    await addAttachmentRecord('r', rec)
    const autoEntry = { path: P, generation: genP, retry: 'auto', reason: 'commit-unconfirmed' }
    await setPending('r', [autoEntry])
    await completeLongAgo('r')

    const perRound = []
    for (let i = 0; i < 3; i++) {
      const { s, calls } = spied(strictStorage)
      const out = await runCleanupOldAttachments({ firestoreDb: db, storage: s })
      assert.equal(out.cleaned, 0)
      perRound.push(calls.remove.filter((c) => c.path === P || c.path === Q).length)
      if (i === 0) assert.deepEqual(finalRemoves(calls).map((c) => [c.path, c.opts.ifGenerationMatch]), [[A.storagePath, A.generation]], '無衝突的正常 final/ 附件 A 帶原 generation 清掉')
      else assert.deepEqual(calls.remove, [], '重跑沒有任何刪除請求')
      const r = await getRequest('r')
      assert.deepEqual(r.attachments, [rec], '原附件紀錄與 URL 不變')
      assert.deepEqual(r.pendingFinalCleanup, [autoEntry], 'auto 記錄原樣保留(沒有被改成別的、也沒有被執行)')
      assert.equal(r.attachmentPurgeReview.length, 1, '人工確認紀錄只有一筆')
      assert.equal(r.attachmentsPurgedAt, undefined)
      assert.equal((await storage.stat(P)).generation, genP, '物件版本不變')
      assert.equal(await readObject(P), 'conflict final body')
      if (variant === 'mismatch') assert.equal(await readObject(Q), 'elsewhere final body')
    }
    assert.deepEqual(perRound, [0, 0, 0], '三輪對受保護路徑的刪除請求數')
  })
}

test('auto 重試入口(sweep)遵守同一保護：待人工確認的附件牽涉的路徑，即使 auto 記錄的 generation 相符，之後成功的編輯也不刪，記錄原樣保留', async () => {
  await putRequest('p', { pendingAttachments: 0 })
  const P = 'attachments/p/final/cccccccccccc-0-conflict.pdf'
  await putWithToken(P, 'protected body', 'tokP')
  const genP = (await storage.stat(P)).generation
  const rec = { name: '衝突.pdf', url: urlFor('some-other-project.appspot.com', P, 'x'), size: 14, storagePath: P, generation: genP }
  await addAttachmentRecord('p', rec)
  const autoEntry = { path: P, generation: genP, retry: 'auto', reason: 'removed-by-edit' }
  await setPending('p', [autoEntry])
  for (let i = 0; i < 2; i++) {
    const { s, calls } = spied(strictStorage)
    await editRequestCore(db, s, PLANNER, { requestId: 'p', fields: { projectName: `再編輯 ${i}` } })
    assert.deepEqual(calls.remove, [], '沒有任何刪除請求')
    assert.equal(await readObject(P), 'protected body')
    assert.deepEqual((await getRequest('p')).pendingFinalCleanup, [autoEntry])
  }
})

// ── cleanupOnDelete 也套用保護清單：刪除前快照裡待人工確認的附件，優先於同路徑的 auto / generation 證據 ─────────────────
// 候選路徑只用來阻止刪除；已刪除的需求文件不會被重建(沒有任何 Firestore 寫入)；其他無衝突的物件照常清理，final/ 只用原 generation + ifGenerationMatch。
async function conflictSnapshot(variant) {
  const snap = await completedRequest('r', 1)
  const [A] = snap.attachments
  const P = 'attachments/r/final/dddddddddddd-0-conflict.pdf'
  const Q = 'attachments/r/final/eeeeeeeeeeee-0-elsewhere.pdf'
  await putWithToken(P, 'conflict final body', 'tokP')
  if (variant === 'mismatch') await putWithToken(Q, 'elsewhere final body', 'tokQ')
  const genP = (await storage.stat(P)).generation
  const rec = variant === 'bucket'
    ? { name: '衝突.pdf', url: urlFor('some-other-project.appspot.com', P, 'x'), size: 19, storagePath: P, generation: genP }
    : { name: '衝突.pdf', url: urlFor(bucket().name, P, 'tokP'), size: 19, storagePath: Q, generation: genP }
  const autoEntry = { path: P, generation: genP, retry: 'auto', reason: 'commit-unconfirmed' }
  const data = { ...snap, attachments: [...snap.attachments, rec], pendingFinalCleanup: [autoEntry] } // 刪除前的文件快照
  await db.collection('requests').doc('r').delete()
  return { A, P, Q, genP, rec, data }
}

for (const variant of ['bucket', 'mismatch']) {
  test(`cleanupOnDelete(${variant === 'bucket' ? 'URL 指向其他 bucket' : 'URL 與 storagePath 不一致'})：快照裡待人工確認的附件與同路徑 generation 相符的 auto 記錄 → 同一事件執行兩次，受保護路徑的刪除請求數 0、0；物件內容與版本不變；沒有重建需求文件；無衝突的正常附件首次帶原版本清理`, async () => {
    const { A, P, Q, genP, data } = await conflictSnapshot(variant)
    const event = deletedEvent('r', data)
    const perRun = []
    for (let i = 0; i < 2; i++) {
      const { s, calls } = spied(strictStorage)
      const res = await handleCleanupOnDelete(event, { storage: s })
      perRun.push(calls.remove.filter((c) => c.path === P || c.path === Q).length)
      assert.ok(res.kept.some((k) => k.path === P && k.reason === 'attachment-conflict'), '受保護的路徑回報為 attachment-conflict(保留)')
      if (i === 0) assert.deepEqual(finalRemoves(calls).map((c) => [c.path, c.opts.ifGenerationMatch]), [[A.storagePath, A.generation]], '無衝突的正常附件首次帶原 generation 清掉')
      else assert.deepEqual(calls.remove, [], '事件重送：沒有任何刪除請求')
      assert.equal((await storage.stat(P)).generation, genP, '物件版本不變')
      assert.equal(await readObject(P), 'conflict final body', '物件內容不變')
      if (variant === 'mismatch') assert.equal(await readObject(Q), 'elsewhere final body')
      assert.ok(!(await exists('r')), '沒有重建已刪除的需求文件')
    }
    assert.deepEqual(perRun, [0, 0], '兩輪對受保護路徑的刪除請求數')
    assert.ok(!(await objectsOf('r')).includes(A.storagePath))
  })
}

test('cleanupOnDelete 走實際觸發器入口(cleanupOnDelete.run)：同一事件執行兩次，受保護的 final/ 物件內容與版本不變，正常附件首次清掉', async () => {
  const { A, P, genP, data } = await conflictSnapshot('bucket')
  const event = deletedEvent('r', data)
  await cleanupOnDelete.run(event)
  assert.ok(!(await objectsOf('r')).includes(A.storagePath), '正常附件被清掉')
  await cleanupOnDelete.run(event)
  assert.equal((await storage.stat(P)).generation, genP)
  assert.equal(await readObject(P), 'conflict final body')
  assert.deepEqual(await objectsOf('r'), [P])
})

test('cleanupOnDelete 的日誌只留需求 ID、保留的路徑與原因，不含下載 token 或完整下載 URL', async () => {
  const { data } = await conflictSnapshot('bucket')
  const lines = []
  // logger 的 WARNING 走 stderr、INFO 走 stdout：兩個都擷取
  const origOut = process.stdout.write.bind(process.stdout)
  const origErr = process.stderr.write.bind(process.stderr)
  process.stdout.write = (chunk, ...rest) => { lines.push(String(chunk)); return origOut(chunk, ...rest) }
  process.stderr.write = (chunk, ...rest) => { lines.push(String(chunk)); return origErr(chunk, ...rest) }
  try { await handleCleanupOnDelete(deletedEvent('r', data), { storage: spied(strictStorage).s }) } finally { process.stdout.write = origOut; process.stderr.write = origErr }
  const warn = lines.filter((l) => l.includes('附件資料夾裡有受保護'))
  assert.ok(warn.length >= 1, '有留下結構化的 WARNING')
  for (const l of warn) {
    assert.ok(l.includes('"id":"r"') && l.includes('attachment-conflict'))
    assert.ok(!l.includes('tokP') && !l.includes('token=') && !l.includes('alt=media') && !l.includes('https://'), '日誌不含 token 或下載 URL')
  }
})
