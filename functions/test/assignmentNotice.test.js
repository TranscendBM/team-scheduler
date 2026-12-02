// 指派/異動通知寄信前的收件人驗證(resolveActiveDesignerRecipients / sendAssignmentNotice) —— 連本機 Firestore
// Emulator 讀 users，寄信一律用 mock(不會真的寄出任何信)。執行方式：npm run test:rules。
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-team-scheduler-rules'

const { getFirestore } = await import('firebase-admin/firestore')
const { resolveActiveDesignerRecipients, sendAssignmentNotice } = await import('../index.js')

const db = getFirestore()
const A = 'designer.a@example.com'
const B = 'designer.b@example.com'
const OFF = 'designer.off@example.com'
const PLN = 'planner@example.com'
const MGR = 'manager@example.com'
const SUB = 'submitter@example.com'

async function seed() {
  const snap = await db.collection('users').get()
  await Promise.all(snap.docs.map((d) => d.ref.delete()))
  const u = (email, extra) => db.collection('users').doc(email).set({ email, active: true, ...extra })
  await u(A, { role: 'designer', notifyEmail: 'a-company@transcend-info.com' })
  await u(B, { role: 'designer' }) // 沒設公司通知信箱 → 用登入 email
  await u(OFF, { role: 'designer', active: false })
  await u(PLN, { role: 'planner', notifyEmail: 'planner-company@transcend-info.com' })
  await u(MGR, { role: 'manager', notifyEmail: 'manager-company@transcend-info.com' })
  await u(SUB, { role: 'planner' })
}
test.beforeEach(seed)

// 假的 mailer：記錄寄出的內容，不連任何 SMTP
function mockMailer() {
  const sent = []
  let closed = 0
  let created = 0
  return {
    sent,
    get closed() { return closed },
    get created() { return created },
    factory: () => { created++; return { send: async (m) => { sent.push(m) }, close: async () => { closed++ } } },
  }
}
const after = (designers, extra = {}) => ({
  projectName: 'Proj', region: 'SD1', docTypes: ['Banner'], dueDate: '2026-12-01', urgent: false,
  submittedBy: SUB, assignedDesigners: designers, ccPlanners: [PLN], ...extra,
})
const notice = (designers, mail, over = {}) => sendAssignmentNotice({
  kind: 'assign', requestId: 'req1', after: after(designers), subject: 'S', mailerFactory: mail.factory, ...over,
})

// ── resolveActiveDesignerRecipients ──────────────────────────────────────────
test('收件人：啟用中的設計師；有公司通知信箱用通知信箱，沒有就用登入 email', async () => {
  const r = await resolveActiveDesignerRecipients([A, B])
  assert.deepEqual(r.recipients, [{ login: A, address: 'a-company@transcend-info.com' }, { login: B, address: B }])
  assert.deepEqual(r.rejected, [])
})

test('收件人：不存在、已停用、角色不符、格式異常都排除，而且不退回原始字串', async () => {
  const r = await resolveActiveDesignerRecipients(['attacker@evil.example', OFF, PLN, MGR, '', null, 42, A])
  assert.deepEqual(r.recipients.map((x) => x.login), [A])
  const reasons = Object.fromEntries(r.rejected.map((x) => [String(x.email), x.reason]))
  assert.equal(reasons['attacker@evil.example'], '帳號不存在')
  assert.equal(reasons[OFF], '帳號已停用')
  assert.equal(reasons[PLN], '角色不是設計師')
  assert.equal(reasons[MGR], '角色不是設計師')
  assert.equal(r.rejected.length, 7)
  assert.ok(!r.recipients.some((x) => x.address === 'attacker@evil.example'))
})

test('收件人：名單不是陣列(資料格式異常)→ 沒有收件人', async () => {
  for (const bad of [undefined, null, 'a@b.c', { 0: A }]) {
    const r = await resolveActiveDesignerRecipients(bad)
    assert.deepEqual(r.recipients, [])
    assert.equal(r.rejected.length, 1)
  }
})

test('收件人：大小寫不同、重複的 email 只算一次；公司通知信箱格式不合法就退回已確認存在的登入 email', async () => {
  await db.collection('users').doc(B).update({ notifyEmail: 'not an email' })
  const r = await resolveActiveDesignerRecipients([B, B.toUpperCase(), B])
  assert.deepEqual(r.recipients, [{ login: B, address: B }])
})

test('收件人：查詢失敗不退回原始地址，記為排除', async () => {
  const brokenDb = { collection: () => ({ doc: () => ({ get: async () => { throw new Error('unavailable') } }) }) }
  const r = await resolveActiveDesignerRecipients([A], brokenDb)
  assert.deepEqual(r.recipients, [])
  assert.match(r.rejected[0].reason, /查詢失敗/)
})

// ── sendAssignmentNotice ─────────────────────────────────────────────────────
test('合法發稿：寄給設計師的公司通知信箱，CC 提交人、主管、勾選的 planner(行為維持原樣)', async () => {
  const mail = mockMailer()
  const res = await notice([A, B], mail)
  assert.equal(res.sent, true)
  assert.equal(mail.sent.length, 1)
  assert.deepEqual(mail.sent[0].to, ['a-company@transcend-info.com', B])
  assert.deepEqual(mail.sent[0].cc.sort(), [SUB, 'manager-company@transcend-info.com', 'planner-company@transcend-info.com'].sort())
  assert.match(mail.sent[0].html, /Proj/)
  assert.equal(mail.closed, 1)
})

test('合法改派：同一套收件人驗證，主旨帶異動說明', async () => {
  const mail = mockMailer()
  const res = await notice([B], mail, { kind: 'reassign', subject: '[設計需求] Proj（指派異動）', changeLabels: ['指派異動'] })
  assert.equal(res.sent, true)
  assert.deepEqual(mail.sent[0].to, [B])
  assert.equal(mail.sent[0].subject, '[設計需求] Proj（指派異動）')
})

test('名單裡混了失效的人：只寄給有效的設計師，並回報被排除的對象', async () => {
  const mail = mockMailer()
  const res = await notice([A, OFF, 'attacker@evil.example'], mail)
  assert.equal(res.sent, true)
  assert.deepEqual(mail.sent[0].to, ['a-company@transcend-info.com'])
  assert.deepEqual(res.rejected.map((x) => x.email).sort(), [OFF, 'attacker@evil.example'].sort())
  assert.ok(![...mail.sent[0].to, ...mail.sent[0].cc].includes('attacker@evil.example')) // 只看收件人/CC(信件內文的「指派設計師」欄位是照需求文件顯示，不是收件人)
})

test('沒有任何有效設計師收件人：停止通知，完全不建立 mailer、不寄信(不會退回原始地址)', async () => {
  const mail = mockMailer()
  for (const designers of [['attacker@evil.example'], [OFF], [PLN], [], undefined, 'a@b.c', [null]]) {
    const res = await notice(designers, mail)
    assert.equal(res.sent, false)
  }
  assert.equal(mail.created, 0)
  assert.equal(mail.sent.length, 0)
})

test('寄信本身失敗：照原本行為往外丟錯(讓平台重試)，而且仍會關閉 mailer', async () => {
  let closed = 0
  const factory = () => ({ send: async () => { throw new Error('smtp down') }, close: async () => { closed++ } })
  await assert.rejects(notice([A], { factory }), /smtp down/)
  assert.equal(closed, 1)
})

// ── 附件連結：發稿與改派通知(寄信用 mock)都要能為後端複本 attachments/{id}/final/{...} 產生合法連結 ─────────────────
// 215681d 的通知函式只認 attachments/{id}/{檔名}，會把複本附件顯示成「連結無效」，所以回滾時不能把 notifyOnAssign / notifyOnReassign 退回基準版。
const { getTrustedBucket } = await import('../bucketConfig.js')
const BUCKET = getTrustedBucket() // 目前環境(本機 Emulator 測試專案)已核對的 bucket，不是寫死的正式 bucket
const urlFor = (path, token = 'tok123') => `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(path)}?alt=media&token=${token}`
const att = (name, path) => ({ name, url: urlFor(path), size: 10, storagePath: path })

for (const kind of ['assign', 'reassign']) {
  test(`通知(${kind})：舊路徑與後端複本(final/，含 opId 命名)的附件都產生可點的連結；別筆需求、錯誤路徑的附件顯示「連結無效」`, async () => {
    const mail = mockMailer()
    const attachments = [
      att('舊附件.pdf', 'attachments/req1/old-1.pdf'),
      att('新附件.pdf', 'attachments/req1/final/0a1b2c3d4e5f-0-new-file.pdf'),
      att('別筆需求.pdf', 'attachments/other-req/final/0a1b2c3d4e5f-0-x.pdf'),
      att('多一層.pdf', 'attachments/req1/final/sub/x.pdf'),
      { name: '網址被竄改.pdf', url: 'https://evil.example/x.pdf', storagePath: 'attachments/req1/final/ok.pdf' },
    ]
    const extra = kind === 'assign' ? {} : { subject: '[設計需求] Proj（指派異動）', changeLabels: ['指派異動'] }
    const res = await notice([A], mail, { kind, after: after([A], { attachments }), ...extra })
    assert.equal(res.sent, true)
    const html = mail.sent[0].html
    const link = (label) => new RegExp(`<a href="[^"]+"[^>]*>📄 ${label}</a>`)
    assert.match(html, link('舊附件\.pdf'))
    assert.match(html, link('新附件\.pdf'))
    assert.ok(html.includes(encodeURIComponent('attachments/req1/final/0a1b2c3d4e5f-0-new-file.pdf')), '連結指向 final/ 複本')
    for (const label of ['別筆需求\.pdf', '多一層\.pdf', '網址被竄改\.pdf']) {
      assert.doesNotMatch(html, link(label))
      assert.match(html, new RegExp(`📄 ${label}</span>|📄 ${label}（連結無效）`))
    }
    assert.ok(html.includes('連結無效'))
  })
}
