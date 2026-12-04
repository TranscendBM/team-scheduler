// reviewRequestCore(核准發稿 / 事後編輯的伺服器端驗證)的整合測試 —— 連本機 Firestore Emulator(不是正式專案)。
// 執行方式：從專案根目錄跑 npm run test:rules。
//
// 為什麼要打真的 Firestore：核心價值是「每位被指派的人都要查 users 文件」、「並行修改在 transaction 裡比對」，
// mock 掉 Firestore 沒有意義。不需要 Functions emulator：reviewRequestCore 不綁 onCall，直接呼叫。
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-team-scheduler-rules'

const { getFirestore, Timestamp } = await import('firebase-admin/firestore')
const { reviewRequestCore } = await import('../index.js')

const db = getFirestore()
const MANAGER = 'manager@example.com'
const DES_A = 'designer.a@example.com'
const DES_B = 'designer.b@example.com'
const DES_OFF = 'designer.off@example.com'
const PLANNER = 'planner@example.com'
const DELEGATE = 'delegate@example.com'

async function clearAll() {
  for (const c of ['users', 'requests', 'settings']) {
    const snap = await db.collection(c).get()
    await Promise.all(snap.docs.map((d) => d.ref.delete()))
  }
}
async function seed() {
  await clearAll()
  const u = (email, extra) => db.collection('users').doc(email).set({ email, active: true, ...extra })
  await u(MANAGER, { role: 'manager', displayName: 'Manager' })
  await u(DES_A, { role: 'designer', displayName: 'Designer A' })
  await u(DES_B, { role: 'designer', displayName: 'Designer B' })
  await u(DES_OFF, { role: 'designer', displayName: 'Designer Off', active: false })
  await u(PLANNER, { role: 'planner', displayName: 'Planner' })
  await u(DELEGATE, { role: 'designer', displayName: 'Delegate' })
}
const putRequest = (id, extra = {}) => db.collection('requests').doc(id).set({
  projectName: 'P', region: 'SD1', docTypes: ['Banner'], dueDate: '2026-12-01', description: '', urgent: false,
  submittedBy: PLANNER, status: 'pending', attachments: [], ...extra,
})
const getRequest = async (id) => (await db.collection('requests').doc(id).get()).data()
const approve = (id, changes, who = MANAGER, opts) => reviewRequestCore(db, who, { action: 'approve', requestId: id, changes, base: { dueDate: '2026-12-01' } }, opts)
const edit = (id, changes, base, who = MANAGER) => reviewRequestCore(db, who, { action: 'edit', requestId: id, changes, base }, undefined)
const okForm = (over = {}) => ({ assignedDesigners: [DES_A], dueDate: '2026-12-01', comment: '', reviewNote: '', ccPlanners: [], ...over })

test.beforeEach(seed)

async function rejects(promise, code, detailsCode) {
  await assert.rejects(promise, (e) => {
    assert.equal(e.code, code, `code: ${e.code} / ${e.message}`)
    if (detailsCode) assert.equal(e.details?.code, detailsCode)
    return true
  })
}

// ── 核准：設計師驗證 ──────────────────────────────────────────────────────────
test('核准：合法設計師成功，名稱由 users 取得(不採用前端傳的)，並記錄審核人', async () => {
  await putRequest('r1')
  const res = await approve('r1', okForm({ assignedDesigners: [DES_A, DES_B] }))
  assert.equal(res.status, 'assigned')
  const r = await getRequest('r1')
  assert.equal(r.status, 'assigned')
  assert.deepEqual(r.assignedDesigners, [DES_A, DES_B])
  assert.deepEqual(r.assignedDesignersNames, ['Designer A', 'Designer B'])
  assert.equal(r.reviewedBy, MANAGER)
  assert.ok(r.reviewedAt)
})

test('核准：不存在、已停用、角色不是設計師、格式異常的人都擋下', async () => {
  await putRequest('r1')
  await rejects(approve('r1', okForm({ assignedDesigners: ['nobody@example.com'] })), 'failed-precondition', 'invalid-designers')
  await rejects(approve('r1', okForm({ assignedDesigners: [DES_OFF] })), 'failed-precondition', 'invalid-designers')
  await rejects(approve('r1', okForm({ assignedDesigners: [PLANNER] })), 'failed-precondition', 'invalid-designers')
  await rejects(approve('r1', okForm({ assignedDesigners: [DES_A, 'nobody@example.com'] })), 'failed-precondition', 'invalid-designers')
  await rejects(approve('r1', okForm({ assignedDesigners: [123] })), 'invalid-argument')
  await rejects(approve('r1', okForm({ assignedDesigners: 'designer.a@example.com' })), 'invalid-argument')
  assert.equal((await getRequest('r1')).status, 'pending') // 全部擋下，沒有任何寫入
})

test('核准：空名單、重複(含大小寫不同)、超過上限都擋下', async () => {
  await putRequest('r1')
  await rejects(approve('r1', okForm({ assignedDesigners: [] })), 'invalid-argument')
  await rejects(approve('r1', okForm({ assignedDesigners: [DES_A, DES_A.toUpperCase()] })), 'invalid-argument')
  await rejects(approve('r1', okForm({ assignedDesigners: Array.from({ length: 11 }, (_, i) => `d${i}@example.com`) })), 'invalid-argument')
})

test('核准：帳號被停用的設計師即使還留在畫面上也不能被指派', async () => {
  await putRequest('r1')
  await db.collection('users').doc(DES_B).update({ active: false })
  await rejects(approve('r1', okForm({ assignedDesigners: [DES_A, DES_B] })), 'failed-precondition', 'invalid-designers')
})

// ── 核准：交期 ────────────────────────────────────────────────────────────────
test('核准：交期必須是有效的 YYYY-MM-DD', async () => {
  await putRequest('r1')
  for (const bad of ['2026-02-30', '2026/12/01', '2026-13-01', '', 20261201, null, '12-01-2026', '2026-12-1']) {
    await rejects(approve('r1', okForm({ dueDate: bad })), 'invalid-argument')
  }
  const noDue = okForm(); delete noDue.dueDate
  await rejects(approve('r1', noDue), 'invalid-argument')
  await approve('r1', okForm({ dueDate: '2026-12-31' })) // 合法
  assert.equal((await getRequest('r1')).dueDate, '2026-12-31')
})

// ── 核准：附件 / 狀態 ─────────────────────────────────────────────────────────
test('核准：附件還沒存完(pendingAttachments > 0)不能核准，歸零或沒有欄位的舊需求可以', async () => {
  await putRequest('pending-att', { pendingAttachments: 2 })
  await rejects(approve('pending-att', okForm()), 'failed-precondition', 'attachments-pending')
  assert.equal((await getRequest('pending-att')).status, 'pending')
  await putRequest('settled', { pendingAttachments: 0 })
  await approve('settled', okForm())
  await putRequest('legacy') // 沒有 pendingAttachments 欄位
  await approve('legacy', okForm())
  assert.equal((await getRequest('legacy')).status, 'assigned')
})

test('核准：代理人(有效期間內)也一樣，附件還沒存完不能核准，存完才可以', async () => {
  const now = Date.now()
  await delegation(now - 3600000, now + 3600000)
  await putRequest('del-pending', { pendingAttachments: 3 })
  await rejects(approve('del-pending', okForm(), DELEGATE, { nowMs: now }), 'failed-precondition', 'attachments-pending')
  assert.equal((await getRequest('del-pending')).status, 'pending')
  await db.collection('requests').doc('del-pending').update({ pendingAttachments: 0 })
  await approve('del-pending', okForm(), DELEGATE, { nowMs: now })
  assert.equal((await getRequest('del-pending')).status, 'assigned')
})

test('核准：pendingAttachments 不是 0 的任何值(含字串、負數、小數)一律視為還沒存完，不放行', async () => {
  for (const [i, bad] of [1, 10, -1, 1.5, '0', '2', true].entries()) {
    await putRequest(`odd-${i}`, { pendingAttachments: bad })
    await rejects(approve(`odd-${i}`, okForm()), 'failed-precondition', 'attachments-pending')
    assert.equal((await getRequest(`odd-${i}`)).status, 'pending')
  }
})

test('核准：已經不是待審核(已核准、已駁回)不能再核准，找不到需求也擋', async () => {
  await putRequest('done', { status: 'assigned' })
  await rejects(approve('done', okForm()), 'failed-precondition')
  await putRequest('rej', { status: 'rejected' })
  await rejects(approve('rej', okForm()), 'failed-precondition')
  await rejects(approve('missing', okForm()), 'not-found')
})

test('核准：不允許的欄位、錯誤的操作、文字太長一律擋', async () => {
  await putRequest('r1')
  await rejects(approve('r1', okForm({ status: 'completed' })), 'invalid-argument')
  await rejects(approve('r1', okForm({ assignedDesignersNames: ['偽造名'] })), 'invalid-argument') // 名稱只能由伺服器從 users 取得
  await rejects(approve('r1', okForm({ comment: 'x'.repeat(2001) })), 'invalid-argument')
  await rejects(approve('r1', okForm({ ccPlanners: 'p@example.com' })), 'invalid-argument')
  await rejects(reviewRequestCore(db, MANAGER, { action: 'delete', requestId: 'r1', changes: {} }), 'invalid-argument')
  await rejects(reviewRequestCore(db, '', { action: 'approve', requestId: 'r1', changes: okForm() }), 'unauthenticated')
})

// ── 身分 / 代理 ───────────────────────────────────────────────────────────────
const delegation = (startsAtMs, expiresAtMs, extra = {}) => db.collection('settings').doc('reviewDelegation').set({
  loginEmail: DELEGATE, personName: 'Delegate',
  ...(startsAtMs === null ? {} : { startsAt: Timestamp.fromMillis(startsAtMs) }),
  expiresAt: Timestamp.fromMillis(expiresAtMs), ...extra,
})

test('身分：一般設計師、不在白名單、已停用的帳號都不能核准', async () => {
  await putRequest('r1')
  await rejects(approve('r1', okForm(), DES_A), 'permission-denied')
  await rejects(approve('r1', okForm(), 'stranger@example.com'), 'permission-denied')
  await db.collection('users').doc(MANAGER).update({ active: false })
  await rejects(approve('r1', okForm(), MANAGER), 'permission-denied')
})

test('代理：有效期間內的代理人可以核准，審核人記錄的是代理人本人', async () => {
  await putRequest('r1')
  const now = Date.now()
  await delegation(now - 3600000, now + 3600000)
  await approve('r1', okForm(), DELEGATE, { nowMs: now })
  assert.equal((await getRequest('r1')).reviewedBy, DELEGATE)
})

test('代理：尚未開始、已到期、剛好到期那一刻都不能核准；到期前 1 毫秒還可以', async () => {
  const T = Date.parse('2026-12-03T16:00:00Z') // 台北 12/4 00:00 = 12/3 的結束日隔天 00:00(排他邊界)
  const START = Date.parse('2026-12-01T00:00:00+08:00')
  await delegation(START, T)
  await putRequest('before'); await putRequest('edge'); await putRequest('last'); await putRequest('after')
  await rejects(approve('before', okForm(), DELEGATE, { nowMs: START - 1 }), 'permission-denied')
  await approve('last', okForm(), DELEGATE, { nowMs: T - 1 })
  await rejects(approve('edge', okForm(), DELEGATE, { nowMs: T }), 'permission-denied')
  await rejects(approve('after', okForm(), DELEGATE, { nowMs: T + 86400000 }), 'permission-denied')
  assert.equal((await getRequest('last')).status, 'assigned')
  assert.equal((await getRequest('edge')).status, 'pending')
})

test('代理：沒有 startsAt 的舊代理紀錄沿用原本的到期時間；代理給別人不會連帶開放', async () => {
  await putRequest('r1'); await putRequest('r2')
  const now = Date.now()
  await delegation(null, now + 3600000)
  await approve('r1', okForm(), DELEGATE, { nowMs: now })
  await rejects(approve('r2', okForm(), DES_B, { nowMs: now }), 'permission-denied')
})

test('代理：代理人不能做事後編輯(只有主管)', async () => {
  const now = Date.now()
  await delegation(now - 3600000, now + 3600000)
  await putRequest('assigned', { status: 'assigned', assignedDesigners: [DES_A] })
  await rejects(edit('assigned', { comment: 'x' }, { comment: '' }, DELEGATE), 'permission-denied')
})

// ── 授權與寫入在同一個交易(身分、代理設定跟需求同一份快照) ───────────────────────────────
const unchanged = async (id, before) => {
  const r = await getRequest(id)
  assert.equal(r.status, before.status)
  assert.equal(r.reviewedBy, before.reviewedBy)
  assert.equal(r.assignedDesigners, before.assignedDesigners)
}
// 模擬「交易需要重試」：第一次嘗試讀完資料後丟出可重試的錯誤(gRPC ABORTED = 10)，SDK 會重跑整個交易函式。
// 外部變更(撤銷代理、停用帳號)要放在「第二次嘗試開始前」(onAttempt(2))：交易進行中對它讀過的文件做外部寫入會被鎖住直到逾時，
// 這也正是把授權讀取移進交易的原因——交易期間授權文件不可能被改，改動只會發生在兩次嘗試之間或交易之前/之後。
const abortOnce = (n) => { if (n === 1) throw Object.assign(new Error('simulated contention'), { code: 10 }) }
const retryWith = (change) => {
  const seen = { attempts: 0 }
  return { seen, hooks: { onAttempt: async (n) => { seen.attempts = n; if (n === 2) await change() }, afterReads: (n) => abortOnce(n) } }
}

test('授權在交易內：核准進行中代理被撤銷(第一次嘗試讀完後重試，期間代理已刪除)→ 以重試時的狀態為準，被拒絕、需求不變', async () => {
  const now = Date.now()
  await delegation(now - 3600000, now + 3600000)
  await putRequest('r-revoke')
  const { seen, hooks } = retryWith(() => db.collection('settings').doc('reviewDelegation').delete())
  await rejects(approve('r-revoke', okForm(), DELEGATE, { nowMs: now, hooks }), 'permission-denied')
  assert.equal(seen.attempts, 2, '交易必須真的重試過一次，授權才算重新判斷')
  await unchanged('r-revoke', { status: 'pending', reviewedBy: undefined, assignedDesigners: undefined })
})

test('授權在交易內：核准進行中帳號被停用(重試前停用)→ 被拒絕、需求不變', async () => {
  const now = Date.now()
  await delegation(now - 3600000, now + 3600000)
  await putRequest('r-off')
  const { seen, hooks } = retryWith(() => db.collection('users').doc(DELEGATE).update({ active: false }))
  await rejects(approve('r-off', okForm(), DELEGATE, { nowMs: now, hooks }), 'permission-denied')
  assert.equal(seen.attempts, 2)
  await unchanged('r-off', { status: 'pending', reviewedBy: undefined, assignedDesigners: undefined })
})

test('授權在交易內：主管被降級/停用也一樣(核准與事後編輯都是)', async () => {
  await putRequest('m1')
  await assigned('m2')
  const { hooks } = retryWith(() => db.collection('users').doc(MANAGER).update({ role: 'designer' }))
  await rejects(approve('m1', okForm(), MANAGER, { hooks }), 'permission-denied')
  assert.equal((await getRequest('m1')).status, 'pending')
  await db.collection('users').doc(MANAGER).update({ role: 'manager' })
  const { hooks: hooks2 } = retryWith(() => db.collection('users').doc(MANAGER).update({ active: false }))
  await assert.rejects(reviewRequestCore(db, MANAGER, { action: 'edit', requestId: 'm2', changes: { comment: '新' }, base: { comment: '舊注意事項' } }, { hooks: hooks2 }), (e) => e.code === 'permission-denied')
  assert.equal((await getRequest('m2')).comment, '舊注意事項')
})

test('授權在交易內：交易重試時代理剛好到期 → 第二次嘗試用新的時間重新判斷而被拒絕，需求與審核欄位都沒改', async () => {
  const T = Date.now() + 60_000
  await delegation(Date.now() - 3600000, T)
  await putRequest('r-expire')
  const seen = { attempts: 0 }
  const hooks = { onAttempt: (n) => { seen.attempts = n }, afterReads: (n) => abortOnce(n) }
  // 第 1 次嘗試時還在有效期間內，第 2 次(重試)時已經到期
  const nowMs = (n) => (n === 1 ? T - 1 : T)
  await rejects(approve('r-expire', okForm(), DELEGATE, { nowMs, hooks }), 'permission-denied')
  assert.equal(seen.attempts, 2)
  const r = await getRequest('r-expire')
  assert.equal(r.status, 'pending')
  assert.equal(r.reviewedBy, undefined)
  assert.equal(r.reviewedAt, undefined)
  assert.equal(r.assignedDesigners, undefined)
})

test('授權在交易內：重試後授權仍然有效就正常完成(重試不會重複寫入)；主管可事後編輯、代理人仍不能', async () => {
  const now = Date.now()
  await delegation(now - 3600000, now + 3600000)
  await putRequest('r-ok')
  const seen = { attempts: 0 }
  await approve('r-ok', okForm(), DELEGATE, { nowMs: now, hooks: { onAttempt: (n) => { seen.attempts = n }, afterReads: (n) => abortOnce(n) } })
  assert.equal(seen.attempts, 2)
  assert.equal((await getRequest('r-ok')).status, 'assigned')
  assert.equal((await getRequest('r-ok')).reviewedBy, DELEGATE)
  await assigned('r-edit')
  await edit('r-edit', { comment: '主管改' }, { comment: '舊注意事項' }) // 主管
  await rejects(edit('r-edit', { comment: '代理改' }, { comment: '主管改' }, DELEGATE), 'permission-denied')
  assert.equal((await getRequest('r-edit')).comment, '主管改')
})

// ── 事後編輯 ──────────────────────────────────────────────────────────────────
const assigned = (id, extra = {}) => putRequest(id, {
  status: 'assigned', assignedDesigners: [DES_A], assignedDesignersNames: ['Designer A'], comment: '舊注意事項', reviewNote: '舊備註', ccPlanners: [], ...extra,
})

test('編輯：只寫入這次變更的欄位，其他欄位原封不動；變更設計師時名稱由伺服器重算', async () => {
  await assigned('e1')
  await edit('e1', { assignedDesigners: [DES_A, DES_B] }, { assignedDesigners: [DES_A] })
  const r = await getRequest('e1')
  assert.deepEqual(r.assignedDesignersNames, ['Designer A', 'Designer B'])
  assert.equal(r.comment, '舊注意事項')
  assert.equal(r.dueDate, '2026-12-01')
  assert.equal(r.status, 'assigned')
})

test('編輯：已發稿的案件不能清空設計師名單，也不能改成失效的人', async () => {
  await assigned('e1')
  await rejects(edit('e1', { assignedDesigners: [] }, { assignedDesigners: [DES_A] }), 'invalid-argument')
  await rejects(edit('e1', { assignedDesigners: [DES_OFF] }, { assignedDesigners: [DES_A] }), 'failed-precondition', 'invalid-designers')
  await rejects(edit('e1', { assignedDesigners: ['nobody@example.com'] }, { assignedDesigners: [DES_A] }), 'failed-precondition', 'invalid-designers')
  assert.deepEqual((await getRequest('e1')).assignedDesigners, [DES_A])
})

test('編輯：交期必須是有效日期；舊資料(沒碰交期)不受影響', async () => {
  await assigned('legacy-due', { dueDate: '2026/12/01' }) // 舊資料格式不正確
  await edit('legacy-due', { comment: '只改備註' }, { comment: '舊注意事項' }) // 沒改交期：照常可存
  assert.equal((await getRequest('legacy-due')).dueDate, '2026/12/01')
  await rejects(edit('legacy-due', { dueDate: '2026-02-30' }, { dueDate: '2026/12/01' }), 'invalid-argument')
  await edit('legacy-due', { dueDate: '2026-12-15' }, { dueDate: '2026/12/01' })
  assert.equal((await getRequest('legacy-due')).dueDate, '2026-12-15')
})

test('編輯：不同欄位的並行修改都保留；同一欄位被別人改過會被擋下並回報最新值', async () => {
  await assigned('e1')
  // 使用者 A、B 都在 dueDate=2026-12-01、comment='舊注意事項' 時開始編輯
  await edit('e1', { comment: 'A 改的注意事項' }, { comment: '舊注意事項' }) // A 先存
  await edit('e1', { dueDate: '2026-12-20' }, { dueDate: '2026-12-01' })     // B 改交期(不同欄位)：成功，且 A 的修改還在
  const mid = await getRequest('e1')
  assert.equal(mid.comment, 'A 改的注意事項')
  assert.equal(mid.dueDate, '2026-12-20')
  // C 還拿著舊的交期 2026-12-01 想改交期：同一欄位已被改過 → 擋下
  await assert.rejects(edit('e1', { dueDate: '2026-12-25' }, { dueDate: '2026-12-01' }), (e) => {
    assert.equal(e.code, 'aborted')
    assert.equal(e.details.code, 'conflict')
    assert.deepEqual(e.details.fields, ['dueDate'])
    assert.equal(e.details.current.dueDate, '2026-12-20')
    return true
  })
  assert.equal((await getRequest('e1')).dueDate, '2026-12-20') // 沒被蓋掉
})

test('編輯：同時送出的兩個不同欄位修改(真正的並行)都會寫入', async () => {
  await assigned('e1')
  await Promise.all([
    edit('e1', { comment: '並行 A' }, { comment: '舊注意事項' }),
    edit('e1', { dueDate: '2026-12-22' }, { dueDate: '2026-12-01' }),
  ])
  const r = await getRequest('e1')
  assert.equal(r.comment, '並行 A')
  assert.equal(r.dueDate, '2026-12-22')
})

test('編輯：設計師名單用順序不同但內容相同的舊值比對，不會誤判衝突', async () => {
  await assigned('e1', { assignedDesigners: [DES_A, DES_B], assignedDesignersNames: ['Designer A', 'Designer B'] })
  await edit('e1', { assignedDesigners: [DES_B] }, { assignedDesigners: [DES_B, DES_A] })
  assert.deepEqual((await getRequest('e1')).assignedDesigners, [DES_B])
})

test('編輯：缺少原始值、沒有任何變更、待審核或已駁回的需求都擋下', async () => {
  await assigned('e1')
  await rejects(edit('e1', { comment: 'x' }, {}), 'invalid-argument')
  await rejects(edit('e1', {}, {}), 'invalid-argument')
  await putRequest('p1'); await putRequest('rej', { status: 'rejected' })
  await rejects(edit('p1', { comment: 'x' }, { comment: '' }), 'failed-precondition')
  await rejects(edit('rej', { comment: 'x' }, { comment: '' }), 'failed-precondition')
})

test('編輯：進行中、確認中、已結案的需求可以編輯，狀態維持不變', async () => {
  for (const status of ['in_progress', 'reviewing', 'completed']) {
    await assigned(`s-${status}`, { status })
    await edit(`s-${status}`, { comment: '改' }, { comment: '舊注意事項' })
    const r = await getRequest(`s-${status}`)
    assert.equal(r.status, status)
    assert.equal(r.comment, '改')
  }
})

// ── 並行編輯：A 開始編輯、B 先存同一欄位、A 收到即時更新後才存(用前端實際的草稿與 payload 函式，打真的 callable 核心) ──
const { editDraft, buildEditChanges, buildApprovePayload, describeReviewError, dropConflictFields } = await import('../../src/utils/requestReview.js')
const asReview = (id, who, draft) => {
  const { changes, base } = buildEditChanges(draft)
  return reviewRequestCore(db, who, { action: 'edit', requestId: id, changes, base })
}
const toHttpsLike = (e) => ({ code: `functions/${e.code}`, message: e.message, details: e.details })

test('並行編輯(前端 payload)：同一欄位 → A 看到衝突、B 的值保留；A 重新確認後才能存', async () => {
  await assigned('c1', { dueDate: '2026-12-01' })
  const liveA0 = await getRequest('c1')
  const draftA = editDraft(undefined, liveA0, { dueDate: '2026-12-15' }) // A 開始改交期
  // B 儲存同一欄位
  await edit('c1', { dueDate: '2026-12-20' }, { dueDate: '2026-12-01' })
  // A 的畫面收到即時更新(draft 的原始值不會被改)，然後才按儲存
  assert.equal((await getRequest('c1')).dueDate, '2026-12-20')
  let err
  await assert.rejects(asReview('c1', MANAGER, draftA), (e) => { err = e; return e.code === 'aborted' && e.details.code === 'conflict' })
  assert.deepEqual(err.details.fields, ['dueDate'])
  assert.equal((await getRequest('c1')).dueDate, '2026-12-20', 'B 的值必須保留')
  // 前端把錯誤轉成提示並丟掉衝突欄位的草稿
  const info = describeReviewError(toHttpsLike(err))
  assert.match(info.message, /剛剛被別人修改過/)
  const dropped = dropConflictFields(draftA, info.conflictFields)
  assert.equal(dropped.dueDate, undefined)
  // A 看到最新值 12/20，重新改成 12/25 再存 → 以最新值為基準，成功
  const again = editDraft(dropped, await getRequest('c1'), { dueDate: '2026-12-25' })
  await asReview('c1', MANAGER, again)
  assert.equal((await getRequest('c1')).dueDate, '2026-12-25')
})

test('並行編輯(前端 payload)：不同欄位各自保留，A 只送自己改的欄位', async () => {
  await assigned('c2', { dueDate: '2026-12-01', comment: '舊注意事項' })
  const draftA = editDraft(undefined, await getRequest('c2'), { comment: 'A 的注意事項' })
  await edit('c2', { dueDate: '2026-12-20' }, { dueDate: '2026-12-01' }) // B 改交期
  await asReview('c2', MANAGER, draftA)
  const r = await getRequest('c2')
  assert.equal(r.comment, 'A 的注意事項')
  assert.equal(r.dueDate, '2026-12-20')
})

test('並行編輯(前端 payload)：初次核准時手動改交期，提交人之後又改了交期 → 核准被擋下要求重新確認，不會蓋掉提交人的值', async () => {
  await putRequest('c3', { dueDate: '2026-12-01' })
  const live0 = await getRequest('c3')
  const raw = editDraft(undefined, live0, { dueDate: '2026-12-10' }) // 審核人手動改交期
  await db.collection('requests').doc('c3').update({ dueDate: '2026-12-05' }) // 提交人在這之後改了交期，審核頁收到即時更新
  const live1 = await getRequest('c3')
  const eff = { designers: [DES_A], ccPlanners: [], dueDate: '2026-12-10', comment: '', note: '' }
  const payload = buildApprovePayload(live1, eff, raw)
  await assert.rejects(reviewRequestCore(db, MANAGER, { action: 'approve', requestId: 'c3', ...payload }), (e) => e.code === 'aborted' && e.details.fields[0] === 'dueDate')
  const r = await getRequest('c3')
  assert.equal(r.status, 'pending')
  assert.equal(r.dueDate, '2026-12-05')
})

test('並行編輯(前端 payload)：沒有改過交期的核准照常成功(用目前看到的交期)', async () => {
  await putRequest('c4', { dueDate: '2026-12-01' })
  const live = await getRequest('c4')
  const eff = { designers: [DES_A], ccPlanners: [], dueDate: live.dueDate, comment: '', note: '' }
  await reviewRequestCore(db, MANAGER, { action: 'approve', requestId: 'c4', ...buildApprovePayload(live, eff, undefined) })
  assert.equal((await getRequest('c4')).status, 'assigned')
})
