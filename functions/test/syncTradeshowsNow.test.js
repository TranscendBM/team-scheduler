// 主管「立即同步」(syncTradeshowsNowCore) 的整合測試 —— 連本機 Firestore Emulator(不是正式專案)，
// 不打真的 Google Sheet：用注入的 fetchFn 回傳假的 CSV。
// 執行方式：從專案根目錄跑 npm run test:rules(會用 firebase emulators:exec 啟動 emulator)。
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'

// 一定要在載入 index.js 之前設好環境變數，所以用動態 import()(原因同 renameUserLogin.test.js)
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-team-scheduler-rules'

const { getFirestore } = await import('firebase-admin/firestore')
const { syncTradeshowsNowCore, acquireTradeshowSyncLock, taipeiTodayStr, TRADESHOW_SYNC_COOLDOWN_MS } = await import('../index.js')

const db = getFirestore()
const MANAGER = 'manager@example.com'
const YEAR = Number(taipeiTodayStr().slice(0, 4))
const HEADER = '"","Status","Date","Office","Location","Show Type"'
const ROW = (name) => `"${name}","提案通過","3/10~3/12","US","Las Vegas ,US","Retail"`

// 只有「當年度」分頁有資料，前後年度回 404(模擬分頁不存在)
function sheetFetch(rows, calls = []) {
  return async (url) => {
    calls.push(url)
    if (decodeURIComponent(url).includes(`TS Attend ${YEAR}`)) {
      return { ok: true, status: 200, text: async () => [HEADER, ...rows].join('\n') }
    }
    return { ok: false, status: 404, text: async () => '' }
  }
}
const failingFetch = async () => ({ ok: false, status: 500, text: async () => '' })
const clock = (start = 1_800_000_000_000) => { let t = start; const f = () => t; f.advance = (ms) => { t += ms }; return f }

async function clearAll() {
  for (const col of ['users', 'projects', 'systemState']) {
    const snap = await db.collection(col).get()
    await Promise.all(snap.docs.map((d) => d.ref.delete()))
  }
}
const seedManager = (email = MANAGER, extra = {}) => db.collection('users').doc(email).set({ email, role: 'manager', active: true, ...extra })
const projects = async () => (await db.collection('projects').get()).docs.map((d) => ({ id: d.id, ...d.data() }))

beforeEach(clearAll)

test('未登入、非主管、已停用主管都會被拒絕，而且完全不會去抓 Sheet', async () => {
  await db.collection('users').doc('designer@example.com').set({ email: 'designer@example.com', role: 'designer', active: true })
  await db.collection('users').doc('planner@example.com').set({ email: 'planner@example.com', role: 'planner', active: true })
  await seedManager('exmanager@example.com', { active: false })
  const calls = []
  const opts = { fetchFn: sheetFetch([ROW('X')], calls), nowFn: clock() }

  await assert.rejects(() => syncTradeshowsNowCore(db, '', opts), (e) => e.code === 'unauthenticated')
  await assert.rejects(() => syncTradeshowsNowCore(db, 'designer@example.com', opts), (e) => e.code === 'permission-denied')
  await assert.rejects(() => syncTradeshowsNowCore(db, 'planner@example.com', opts), (e) => e.code === 'permission-denied')
  await assert.rejects(() => syncTradeshowsNowCore(db, 'exmanager@example.com', opts), (e) => e.code === 'permission-denied')
  await assert.rejects(() => syncTradeshowsNowCore(db, 'ghost@example.com', opts), (e) => e.code === 'permission-denied')
  assert.equal(calls.length, 0)
  assert.equal((await projects()).length, 0)
  assert.equal((await db.collection('systemState').doc('tradeshowSync').get()).exists, false, '被拒絕的人不能動到鎖')
})

test('主管同步：新增 Sheet 上的秀展，回傳各分頁結果，鎖會釋放', async () => {
  await seedManager()
  const r = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: clock() })
  assert.equal(r.ok, true)
  assert.equal(r.created, 1)
  assert.equal(r.updated, 0)
  assert.deepEqual(r.tabs.map((t) => t.status).sort(), ['ok', 'skipped', 'skipped'])
  const ps = await projects()
  assert.equal(ps.length, 1)
  assert.equal(ps[0].name, 'Show A')
  assert.equal(ps[0].source, 'google-sheet')
  assert.deepEqual(ps[0].assignments, [])
  const lock = (await db.collection('systemState').doc('tradeshowSync').get()).data()
  assert.equal(lock.runningUntil, 0)
  assert.equal(lock.lastResult.by, MANAGER)
})

test('再同步一次：更新既有那一筆(不重複新增)，App 專屬欄位(assignments)不會被洗掉', async () => {
  await seedManager()
  const now = clock()
  await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: now })
  const [p] = await projects()
  await db.collection('projects').doc(p.id).set({ assignments: [{ personId: 'p1', role: 'designer' }], artworkDone: true }, { merge: true })

  now.advance(TRADESHOW_SYNC_COOLDOWN_MS + 1000)
  const r = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: now })
  assert.equal(r.created, 0)
  assert.equal(r.updated, 1)
  const ps = await projects()
  assert.equal(ps.length, 1)
  assert.deepEqual(ps[0].assignments, [{ personId: 'p1', role: 'designer' }])
  assert.equal(ps[0].artworkDone, true)
})

test('冷卻：剛同步完馬上再按會被擋(resource-exhausted)，過了冷卻時間才可以', async () => {
  await seedManager()
  const now = clock()
  await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: now })
  now.advance(1000)
  const calls = []
  await assert.rejects(
    () => syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')], calls), nowFn: now }),
    (e) => e.code === 'resource-exhausted' && /秒後再試/.test(e.message)
  )
  assert.equal(calls.length, 0, '被冷卻擋下時不能去抓 Sheet')
  now.advance(TRADESHOW_SYNC_COOLDOWN_MS)
  const r = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: now })
  assert.equal(r.ok, true)
})

test('別人(或排程)正在同步：被擋下；鎖過期(函式中途死掉)後可以重新開跑', async () => {
  await seedManager()
  const now = clock()
  await db.collection('systemState').doc('tradeshowSync').set({ runningUntil: now() + 60_000, holder: 'schedule' })
  const calls = []
  await assert.rejects(
    () => syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')], calls), nowFn: now }),
    (e) => e.code === 'resource-exhausted' && /同步中/.test(e.message)
  )
  assert.equal(calls.length, 0)
  assert.equal((await projects()).length, 0)

  now.advance(61_000) // 鎖已過期
  const r = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: now })
  assert.equal(r.ok, true)
})

test('排程與手動共用同一把鎖：同時搶鎖只有一方拿得到', async () => {
  const t = 1_800_000_000_000
  const [a, b] = await Promise.all([
    acquireTradeshowSyncLock(db, 'schedule', { nowMs: t }),
    acquireTradeshowSyncLock(db, 'manual:x', { nowMs: t, cooldownMs: TRADESHOW_SYNC_COOLDOWN_MS }),
  ])
  assert.equal([a, b].filter((x) => x.ok).length, 1)
})

test('Sheet 全部讀不到：不能回報成功、不新增任何資料，鎖照樣釋放', async () => {
  await seedManager()
  const now = clock()
  const r = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: failingFetch, nowFn: now })
  assert.equal(r.ok, false)
  assert.equal(r.created, 0)
  assert.ok(r.tabs.every((t) => t.status === 'skipped'))
  assert.equal((await projects()).length, 0)
  assert.equal((await db.collection('systemState').doc('tradeshowSync').get()).data().runningUntil, 0)
  now.advance(TRADESHOW_SYNC_COOLDOWN_MS + 1000)
  const again = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: now })
  assert.equal(again.ok, true, '失敗後鎖已釋放，之後可以正常再同步')
})
