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
