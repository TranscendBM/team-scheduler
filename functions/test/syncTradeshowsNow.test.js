// 秀展同步(主管「立即同步」syncTradeshowsNowCore 與排程 scheduledTradeshowSyncCore)的整合測試 ——
// 連本機 Firestore Emulator(不是正式專案)，不打真的 Google Sheet：用注入的 fetchFn 回傳假的 CSV，
// 時間用可控制的時鐘(nowFn)，「執行到一半先停住」用 hooks.afterYearDocsLoaded 的同步點(不靠任意等待)。
// 執行方式：從專案根目錄跑 npm run test:rules(會用 firebase emulators:exec 啟動 emulator)。
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'

// 一定要在載入 index.js 之前設好環境變數，所以用動態 import()(原因同 renameUserLogin.test.js)
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-team-scheduler-rules'

const { getFirestore } = await import('firebase-admin/firestore')
const {
  syncTradeshowsNowCore, scheduledTradeshowSyncCore, acquireTradeshowSyncLock, releaseTradeshowSyncLock,
  taipeiTodayStr, TRADESHOW_SYNC_COOLDOWN_MS,
} = await import('../index.js')
const { syncResultMessage } = await import('../../src/utils/tradeshowSyncMessage.js')

const db = getFirestore()
const MANAGER = 'manager@example.com'
const YEAR = Number(taipeiTodayStr().slice(0, 4))
const LOCK_MS = 5 * 60 * 1000
const HEADER = '"","Status","Date","Office","Location","Show Type"'
const ROW = (name, loc = 'Las Vegas ,US', date = '3/10~3/12') => `"${name}","提案通過","${date}","US","${loc}","Retail"`

// Google 對「不存在的分頁名稱」不會報錯，而是回傳「第一個分頁」的內容(HTTP 200，已用正式 Sheet 實測過)；
// 不指定分頁的網址(sync 用來確認分頁不存在)回傳的也是第一個分頁。所以只有「當年度」分頁有資料，
// 其餘年度與不指定分頁的網址都回同一份第一個分頁內容(表頭對不上)——這才是「分頁不存在」的樣子。
const FIRST_SHEET = '"其他分頁","數量"\n"x","1"'
const csvOk = (text) => ({ ok: true, status: 200, text: async () => text })
function sheetFetch(rows, calls = []) {
  return async (url) => {
    calls.push(url)
    if (decodeURIComponent(url).includes(`TS Attend ${YEAR}`)) return csvOk([HEADER, ...rows].join('\n'))
    return csvOk(FIRST_SHEET)
  }
}
const failingFetch = async () => ({ ok: false, status: 500, text: async () => '' })
const throwingFetch = async () => { throw new Error('network down') }
const clock = (start = 1_800_000_000_000) => { let t = start; const f = () => t; f.advance = (ms) => { t += ms }; return f }

async function clearAll() {
  for (const col of ['users', 'projects', 'systemState']) {
    const snap = await db.collection(col).get()
    await Promise.all(snap.docs.map((d) => d.ref.delete()))
  }
}
const seedManager = (email = MANAGER, extra = {}) => db.collection('users').doc(email).set({ email, role: 'manager', active: true, ...extra })
const seedProject = async (data) => (await db.collection('projects').add({ type: 'tradeshow', year: YEAR, assignments: [], ...data })).id
const projects = async () => (await db.collection('projects').get()).docs.map((d) => ({ id: d.id, ...d.data() }))
const byName = async (name) => (await projects()).filter((p) => p.name === name)
const lockDoc = async () => (await db.collection('systemState').doc('tradeshowSync').get()).data()

// 執行到「讀完該年度既有資料之後」就停住，等測試叫它繼續
function pausePoint() {
  let reachedResolve, goResolve
  const reached = new Promise((r) => { reachedResolve = r })
  const go = new Promise((r) => { goResolve = r })
  let used = false
  return {
    reached,
    resume: () => goResolve(),
    hooks: { afterYearDocsLoaded: async () => { if (used) return; used = true; reachedResolve(); await go } },
  }
}
// 全部寫完之後、釋放鎖之前先停住(測試「結束時發現鎖已被接手」)
function pauseBeforeRelease() {
  let reachedResolve, goResolve
  const reached = new Promise((r) => { reachedResolve = r })
  const go = new Promise((r) => { goResolve = r })
  let used = false
  return {
    reached,
    resume: () => goResolve(),
    hooks: { beforeRelease: async () => { if (used) return; used = true; reachedResolve(); await go } },
  }
}
const settle = (p) => p.then((v) => ({ v }), (e) => ({ e }))

// 讓指定的寫入失敗(其餘照常寫進 Emulator)：包一層 runTransaction，在 tx.set/create 時丟錯
function dbFailingWrites(shouldFail) {
  const wrapTx = (tx) => new Proxy(tx, {
    get(target, prop) {
      if (prop === 'set' || prop === 'create' || prop === 'update') {
        return (ref, data, ...rest) => {
          if (shouldFail({ kind: prop, ref, data })) throw new Error('injected write failure')
          return target[prop](ref, data, ...rest)
        }
      }
      const v = target[prop]
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'runTransaction') return (fn, ...rest) => target.runTransaction((tx) => fn(wrapTx(tx)), ...rest)
      const v = target[prop]
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
}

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

test('主管同步：新增 Sheet 上的秀展，回傳各分頁結果(不存在的分頁不算失敗)，鎖會釋放', async () => {
  await seedManager()
  const r = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: clock() })
  assert.equal(r.ok, true)
  assert.equal(r.outcome, 'success')
  assert.equal(r.created, 1)
  assert.equal(r.updated, 0)
  assert.equal(r.failedWrites, 0)
  assert.deepEqual(r.tabs.map((t) => t.status).sort(), ['missing', 'missing', 'ok'])
  assert.ok(r.tabs.filter((t) => t.status === 'missing').every((t) => t.code === 'tab-missing'))
  const ps = await projects()
  assert.equal(ps.length, 1)
  assert.equal(ps[0].name, 'Show A')
  assert.equal(ps[0].source, 'google-sheet')
  assert.deepEqual(ps[0].assignments, [])
  const lock = await lockDoc()
  assert.equal(lock.runningUntil, 0)
  assert.equal(lock.holder, null)
  assert.equal(lock.lastResult.by, MANAGER)
  assert.equal(lock.lastResult.outcome, 'success')
  assert.equal(syncResultMessage(r).type, 'success')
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

test('既有行為不變：同名不同場次各一筆、Sheet 改名沿用原本那一筆(保留指派)、空分頁不誤標 sheetMissing', async () => {
  await seedManager()
  const now = clock()
  // 同一個展在兩個城市各辦一場(名稱相同、日期不同)
  await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Multi Show', 'Ghent', '5/26~5/28'), ROW('Multi Show', 'Birmingham', '11/3~11/5')]), nowFn: now })
  assert.equal((await byName('Multi Show')).length, 2)

  // 改名：網站上是舊名稱(帶 [Feb])，Sheet 上改成新名稱，日期、分公司相同 → 沿用原本那一筆
  const oldId = await seedProject({ name: 'Rename Fair [Feb]', startDate: `${YEAR}-03-10`, endDate: `${YEAR}-03-12`, office: 'US', assignments: [{ personId: 'p9', role: 'designer' }] })
  now.advance(TRADESHOW_SYNC_COOLDOWN_MS + 1000)
  const r = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Rename Fair'), ROW('Multi Show', 'Ghent', '5/26~5/28'), ROW('Multi Show', 'Birmingham', '11/3~11/5')]), nowFn: now })
  assert.equal(r.outcome, 'success')
  const renamed = (await projects()).find((p) => p.id === oldId)
  assert.equal(renamed.name, 'Rename Fair')
  assert.deepEqual(renamed.assignments, [{ personId: 'p9', role: 'designer' }])
  assert.equal((await byName('Rename Fair')).length, 1, '改名不能多出一筆')

  // 空分頁(只有表頭)：不能把網站上所有秀展誤標成 sheetMissing
  now.advance(TRADESHOW_SYNC_COOLDOWN_MS + 1000)
  const empty = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([]), nowFn: now })
  assert.equal(empty.outcome, 'success')
  assert.ok((await projects()).every((p) => !p.sheetMissing))
})

test('Sheet 上不見的場次會標 sheetMissing，補回來後取消標記(不刪除)', async () => {
  await seedManager()
  const now = clock()
  const goneId = await seedProject({ name: 'Gone Show', startDate: `${YEAR}-06-01`, endDate: `${YEAR}-06-02` })
  const r = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: now })
  assert.equal(r.outcome, 'success')
  assert.equal((await projects()).find((p) => p.id === goneId).sheetMissing, true)
  now.advance(TRADESHOW_SYNC_COOLDOWN_MS + 1000)
  await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A'), ROW('Gone Show', 'X', '6/1~6/2')]), nowFn: now })
  assert.equal((await projects()).find((p) => p.id === goneId).sheetMissing, false)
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
  await db.collection('systemState').doc('tradeshowSync').set({ runningUntil: now() + 60_000, holder: 'schedule:other-run' })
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
    acquireTradeshowSyncLock(db, 'schedule:1', { nowMs: t }),
    acquireTradeshowSyncLock(db, 'manual:2', { nowMs: t, cooldownMs: TRADESHOW_SYNC_COOLDOWN_MS }),
  ])
  assert.equal([a, b].filter((x) => x.ok).length, 1)
})

test('釋放鎖要核對持有者：不是自己的鎖就什麼都不動', async () => {
  const t = 1_800_000_000_000
  assert.equal((await acquireTradeshowSyncLock(db, 'schedule:mine', { nowMs: t })).ok, true)
  const before = await lockDoc()
  const r = await releaseTradeshowSyncLock(db, 'manual:someone-else', { ok: true, outcome: 'success', by: 'x' }, { nowMs: t + 1 })
  assert.equal(r.released, false)
  assert.deepEqual(await lockDoc(), before)
  assert.equal((await releaseTradeshowSyncLock(db, 'schedule:mine', { ok: true, outcome: 'success', by: 'schedule' }, { nowMs: t + 1 })).released, true)
  assert.equal((await lockDoc()).runningUntil, 0)
})

// ── 鎖逾期競態 ────────────────────────────────────────────────────────────────

test('鎖逾期被接手(手動 A 卡住，排程 B 接手並持有鎖)：A 醒來不能寫入、不能清掉 B 的鎖或蓋掉 B 的結果', async () => {
  await seedManager()
  const now = clock()
  const a = pausePoint()
  const b = pausePoint()
  const aRun = settle(syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A', 'A-LOC')]), nowFn: now, hooks: a.hooks }))
  await a.reached // A 已拿到鎖、也讀完既有資料(目前沒有任何秀展)，停在寫入之前
  assert.match((await lockDoc()).holder, /^manual:/)

  now.advance(LOCK_MS + 1000) // A 的鎖逾期
  const bRun = settle(scheduledTradeshowSyncCore(db, { fetchFn: sheetFetch([ROW('Show A', 'B-LOC')]), nowFn: now, hooks: b.hooks }))
  await b.reached // B 接手了鎖，也停在寫入之前
  const lockB = await lockDoc()
  assert.match(lockB.holder, /^schedule:/)
  assert.ok(lockB.runningUntil > now())

  a.resume() // A 醒來
  const aRes = await aRun
  assert.equal(aRes.e?.code, 'aborted', 'A 必須被中止，不能回報成功')
  assert.equal((await projects()).length, 0, 'A 不能新增任何秀展(否則 B 之後會重複新增)')
  const afterA = await lockDoc()
  assert.equal(afterA.holder, lockB.holder, 'A 不能清掉 B 的鎖')
  assert.equal(afterA.runningUntil, lockB.runningUntil)
  assert.equal(afterA.lastResult, undefined, 'A 不能寫入結果')

  b.resume()
  const bRes = await bRun
  assert.equal(bRes.v.status, 'done')
  assert.equal(bRes.v.result.outcome, 'success')
  const shows = await byName('Show A')
  assert.equal(shows.length, 1, '只能有一筆')
  assert.equal(shows[0].location, 'B-LOC', '內容是 B 的，不是 A 的')
  const final = await lockDoc()
  assert.equal(final.runningUntil, 0)
  assert.equal(final.lastResult.by, 'schedule')
  assert.equal(final.lastResult.outcome, 'success')
})

test('鎖逾期被接手(排程 A 卡住，手動 B 已完成)：A 醒來不能新增重複秀展、不能改寫 B 寫的資料、不能蓋掉 B 的結果', async () => {
  await seedManager()
  const now = clock()
  const showAId = await seedProject({ name: 'Show A', location: 'ORIG', startDate: `${YEAR}-03-10`, endDate: `${YEAR}-03-12` })
  const a = pausePoint()
  // A 的 Sheet 內容：先有一筆網站上還沒有的 Show New，再有 Show A
  const aRun = settle(scheduledTradeshowSyncCore(db, { fetchFn: sheetFetch([ROW('Show New', 'A-LOC'), ROW('Show A', 'A-LOC')]), nowFn: now, hooks: a.hooks }))
  await a.reached // A 讀到的既有資料只有 Show A

  now.advance(LOCK_MS + 1000)
  const b = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show New', 'B-LOC'), ROW('Show A', 'B-LOC')]), nowFn: now })
  assert.equal(b.outcome, 'success')
  assert.equal(b.created, 1)
  const lockAfterB = await lockDoc()
  assert.equal(lockAfterB.lastResult.by, MANAGER)

  a.resume()
  const aRes = await aRun
  assert.equal(aRes.v.status, 'lock-lost', 'A 必須停止')
  assert.equal((await byName('Show New')).length, 1, 'A 不能再新增一筆 Show New')
  assert.equal((await byName('Show New'))[0].location, 'B-LOC')
  assert.equal((await projects()).find((p) => p.id === showAId).location, 'B-LOC', 'A 不能把資料改回它舊的內容')
  assert.deepEqual(await lockDoc(), lockAfterB, 'A 不能動到鎖、不能覆蓋 B 的結果')
})

test('鎖逾期但沒有人接手：卡住的執行醒來一樣不能寫入(逾期的鎖不算持有)', async () => {
  await seedManager()
  const now = clock()
  const a = pausePoint()
  const aRun = settle(syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: now, hooks: a.hooks }))
  await a.reached
  now.advance(LOCK_MS + 1000)
  a.resume()
  const aRes = await aRun
  assert.equal(aRes.e?.code, 'aborted')
  assert.equal((await projects()).length, 0)
  assert.equal((await lockDoc()).runningUntil, 0, '沒人接手時，A 結束會把自己的鎖釋放')
})

// ── 寫入失敗不能顯示成功 ──────────────────────────────────────────────────────

test('一筆新增成功、一筆新增寫入失敗：回報部分成功，只計已確認的筆數，前端與排程紀錄都不是成功', async () => {
  await seedManager()
  const failingDb = dbFailingWrites(({ kind, data }) => kind === 'create' && data.name === 'Show Bad')
  const rows = [ROW('Show Good'), ROW('Show Bad')]

  const r = await syncTradeshowsNowCore(failingDb, MANAGER, { fetchFn: sheetFetch(rows), nowFn: clock() })
  assert.equal(r.ok, false)
  assert.equal(r.outcome, 'partial')
  assert.equal(r.created, 1, '只計已確認寫入的')
  assert.equal(r.failedWrites, 1)
  const tab = r.tabs.find((t) => t.status !== 'missing')
  assert.equal(tab.status, 'partial')
  assert.equal(tab.code, 'write-failed')
  assert.deepEqual((await projects()).map((p) => p.name), ['Show Good'])
  const msg = syncResultMessage(r)
  assert.equal(msg.type, 'warning')
  assert.ok(!/^同步完成/.test(msg.text))
  assert.equal((await lockDoc()).lastResult.outcome, 'partial')
  assert.equal((await lockDoc()).lastResult.ok, false)
  assert.equal((await lockDoc()).runningUntil, 0, '鎖照樣釋放')

  // 排程走同一條路徑，紀錄用同一套判定
  await clearAll()
  const run = await scheduledTradeshowSyncCore(failingDb, { fetchFn: sheetFetch(rows), nowFn: clock() })
  assert.equal(run.status, 'done')
  assert.equal(run.result.outcome, 'partial')
  const rec = (await lockDoc()).lastResult
  assert.equal(rec.by, 'schedule')
  assert.equal(rec.ok, false)
  assert.equal(rec.outcome, 'partial')
  assert.equal(rec.created, 1)
  assert.equal(rec.failedWrites, 1)
})

test('一筆更新成功、一筆更新寫入失敗：回報部分成功，失敗那筆資料維持原樣', async () => {
  await seedManager()
  const now = clock()
  const rows = [ROW('Show Good', 'L1'), ROW('Show Bad', 'L1')]
  await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch(rows), nowFn: now })
  now.advance(TRADESHOW_SYNC_COOLDOWN_MS + 1000)
  const failingDb = dbFailingWrites(({ kind, data }) => kind === 'set' && data.name === 'Show Bad')

  const r = await syncTradeshowsNowCore(failingDb, MANAGER, { fetchFn: sheetFetch([ROW('Show Good', 'L2'), ROW('Show Bad', 'L2')]), nowFn: now })
  assert.equal(r.outcome, 'partial')
  assert.equal(r.updated, 1)
  assert.equal(r.failedWrites, 1)
  assert.equal((await byName('Show Good'))[0].location, 'L2')
  assert.equal((await byName('Show Bad'))[0].location, 'L1')
  assert.equal(syncResultMessage(r).type, 'warning')
})

test('所有寫入都失敗：回報失敗(不是成功、也不是部分成功)，前端顯示錯誤', async () => {
  await seedManager()
  const failingDb = dbFailingWrites(({ ref }) => ref.path.startsWith('projects/')) // 秀展資料全部寫不進去(鎖的讀寫仍正常)
  const r = await syncTradeshowsNowCore(failingDb, MANAGER, { fetchFn: sheetFetch([ROW('Show A'), ROW('Show B')]), nowFn: clock() })
  assert.equal(r.ok, false)
  assert.equal(r.outcome, 'failed')
  assert.equal(r.created, 0)
  assert.equal(r.failedWrites, 2)
  assert.equal((await projects()).length, 0)
  assert.equal(syncResultMessage(r).type, 'error')
  assert.equal((await lockDoc()).lastResult.outcome, 'failed')
})

test('sheetMissing 寫入失敗：不能只記 log 就當成功(部分成功)，資料與標記維持原樣', async () => {
  await seedManager()
  const goneId = await seedProject({ name: 'Gone Show', startDate: `${YEAR}-06-01`, endDate: `${YEAR}-06-02` })
  const failingDb = dbFailingWrites(({ kind, data }) => kind === 'set' && Object.prototype.hasOwnProperty.call(data, 'sheetMissing'))

  const r = await syncTradeshowsNowCore(failingDb, MANAGER, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: clock() })
  assert.equal(r.ok, false)
  assert.equal(r.outcome, 'partial')
  assert.equal(r.created, 1)
  assert.equal(r.failedWrites, 1)
  assert.equal(r.tabs.find((t) => t.status !== 'missing').code, 'write-failed')
  assert.equal((await projects()).find((p) => p.id === goneId).sheetMissing, undefined)
  assert.equal(syncResultMessage(r).type, 'warning')

  // 排程走同一條路徑
  await clearAll()
  const goneId2 = await seedProject({ name: 'Gone Show', startDate: `${YEAR}-06-01`, endDate: `${YEAR}-06-02` })
  const run = await scheduledTradeshowSyncCore(failingDb, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: clock() })
  assert.equal(run.result.outcome, 'partial')
  assert.equal((await lockDoc()).lastResult.ok, false)
  assert.equal((await projects()).find((p) => p.id === goneId2).sheetMissing, undefined)
})

test('Sheet 全部讀不到(HTTP 錯誤或連線例外)：不能回報成功、不新增任何資料，鎖照樣釋放，排程紀錄也是失敗', async () => {
  await seedManager()
  const now = clock()
  const r = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: failingFetch, nowFn: now })
  assert.equal(r.ok, false)
  assert.equal(r.outcome, 'failed')
  assert.equal(r.created, 0)
  assert.ok(r.tabs.every((t) => t.status === 'failed' && t.code === 'fetch-failed'))
  assert.equal((await projects()).length, 0)
  assert.equal((await lockDoc()).runningUntil, 0)
  assert.equal(syncResultMessage(r).type, 'error')

  now.advance(TRADESHOW_SYNC_COOLDOWN_MS + 1000)
  const thrown = await scheduledTradeshowSyncCore(db, { fetchFn: throwingFetch, nowFn: now })
  assert.equal(thrown.result.outcome, 'failed')
  assert.ok(thrown.result.tabs.every((t) => t.status === 'failed' && t.code === 'fetch-error'))
  const rec = (await lockDoc()).lastResult
  assert.equal(rec.by, 'schedule')
  assert.equal(rec.ok, false)
  assert.equal(rec.outcome, 'failed')

  now.advance(TRADESHOW_SYNC_COOLDOWN_MS + 1000)
  const again = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: now })
  assert.equal(again.ok, true, '失敗後鎖已釋放，之後可以正常再同步')
})

test('「分頁不存在」與「讀取失敗」要分開：不存在是預期的，某一頁真的讀取失敗則是部分成功', async () => {
  await seedManager()
  const now = clock()
  // 當年度有資料、其餘年度分頁不存在 → 成功
  const okRun = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A')]), nowFn: now })
  assert.equal(okRun.outcome, 'success')

  // 當年度有資料、另一個年度的分頁讀取失敗(HTTP 500) → 部分成功
  now.advance(TRADESHOW_SYNC_COOLDOWN_MS + 1000)
  const base = sheetFetch([ROW('Show A')])
  const mixedFetch = async (url) => (decodeURIComponent(url).includes(`TS Attend ${YEAR + 1}`) ? { ok: false, status: 500, text: async () => '' } : base(url))
  const r = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: mixedFetch, nowFn: now })
  assert.equal(r.ok, false)
  assert.equal(r.outcome, 'partial')
  assert.equal(r.tabs.find((t) => t.tab === `TS Attend ${YEAR + 1}`).code, 'fetch-failed')
  assert.equal(r.tabs.find((t) => t.tab === `TS Attend ${YEAR - 1}`).code, 'tab-missing')
  const msg = syncResultMessage(r)
  assert.equal(msg.type, 'warning')
  assert.ok(msg.text.includes(`TS Attend ${YEAR + 1}`))
})

// ── 結束時發現鎖已被接手 ──────────────────────────────────────────────────────

test('結束時鎖已被接手(手動 A 寫完、停在釋放鎖前，排程 B 接手完成)：A 不顯示成功、保留自己已確認的筆數，不動 B 的鎖、結果與資料', async () => {
  await seedManager()
  const now = clock()
  const a = pauseBeforeRelease()
  const aRun = settle(syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A', 'A-LOC')]), nowFn: now, hooks: a.hooks }))
  await a.reached // A 已經新增了 Show A(已確認的寫入)，停在釋放鎖之前
  assert.match((await lockDoc()).holder, /^manual:/)
  assert.deepEqual((await projects()).map((p) => [p.name, p.location]), [['Show A', 'A-LOC']])

  now.advance(LOCK_MS + 1000) // A 的鎖逾期
  const b = await scheduledTradeshowSyncCore(db, { fetchFn: sheetFetch([ROW('Show A', 'B-LOC')]), nowFn: now })
  assert.equal(b.status, 'done')
  assert.equal(b.result.outcome, 'success')
  assert.equal(b.result.updated, 1)
  const lockAfterB = await lockDoc()
  assert.equal(lockAfterB.lastResult.by, 'schedule')
  const projectsAfterB = await projects()
  assert.deepEqual(projectsAfterB.map((p) => [p.name, p.location]), [['Show A', 'B-LOC']])

  a.resume() // A 醒來，準備釋放鎖
  const aRes = await aRun
  assert.equal(aRes.e, undefined, '寫入都完成了，不是錯誤')
  const r = aRes.v
  assert.equal(r.ok, false, '不能顯示成功')
  assert.equal(r.outcome, 'superseded')
  assert.equal(r.superseded, true)
  assert.equal(r.runOutcome, 'success')
  assert.equal(r.created, 1, '保留 A 自己已確認的新增筆數')
  assert.equal(r.updated, 0)
  const msg = syncResultMessage(r)
  assert.equal(msg.type, 'warning')
  assert.match(msg.text, /被其他同步接手/)
  assert.match(msg.text, /新增 1 場/)
  assert.doesNotMatch(msg.text, /^同步完成/)
  assert.deepEqual(await lockDoc(), lockAfterB, 'A 不能動到 B 的鎖或蓋掉 B 的結果')
  assert.deepEqual(await projects(), projectsAfterB, 'A 不能改動 B 寫的資料，也不會把已寫入的資料回滾')
})

test('結束時鎖已被接手(排程 A 寫完、停在釋放鎖前，手動 B 接手完成)：排程回報 superseded，保留筆數，不動 B 的鎖與結果', async () => {
  await seedManager()
  const now = clock()
  const a = pauseBeforeRelease()
  const aRun = settle(scheduledTradeshowSyncCore(db, { fetchFn: sheetFetch([ROW('Show A', 'A-LOC')]), nowFn: now, hooks: a.hooks }))
  await a.reached
  now.advance(LOCK_MS + 1000)
  const b = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: sheetFetch([ROW('Show A', 'B-LOC')]), nowFn: now })
  assert.equal(b.outcome, 'success')
  const lockAfterB = await lockDoc()
  assert.equal(lockAfterB.lastResult.by, MANAGER)
  const projectsAfterB = await projects()

  a.resume()
  const aRes = await aRun
  assert.equal(aRes.e, undefined)
  assert.equal(aRes.v.status, 'superseded', '排程的回傳要能和一般完成(done)區分')
  assert.equal(aRes.v.result.created, 1)
  assert.equal(aRes.v.result.outcome, 'success', '保留本輪自己的判定，但外層狀態不是 done')
  assert.deepEqual(await lockDoc(), lockAfterB)
  assert.deepEqual(await projects(), projectsAfterB)
})

// ── 表頭不符 ≠ 分頁不存在 ─────────────────────────────────────────────────────

test('HTTP 200 但表頭不符(也不是 Google 的第一個分頁內容)：記為格式錯誤 bad-format，不寫入該頁也不改 sheetMissing，整輪部分成功', async () => {
  await seedManager()
  const now = clock()
  // 次年度網站上已經有一筆；格式錯誤的那一頁不能動到它，也不能把它標成 sheetMissing
  const nextId = await seedProject({ year: YEAR + 1, name: 'Next Year Show', startDate: `${YEAR + 1}-05-01`, endDate: `${YEAR + 1}-05-02` })
  const nextBefore = (await db.collection('projects').doc(nextId).get()).data()
  const fetchFn = async (url) => {
    const u = decodeURIComponent(url)
    if (u.includes(`TS Attend ${YEAR}`)) return csvOk([HEADER, ROW('Show A')].join('\n'))
    if (u.includes(`TS Attend ${YEAR + 1}`)) return csvOk('"Foo","Bar"\n"1","2"') // 200，表頭不符，內容也不是第一個分頁
    return csvOk(FIRST_SHEET) // 前一年度分頁(確實不存在)與不指定分頁的預設內容
  }

  const r = await syncTradeshowsNowCore(db, MANAGER, { fetchFn, nowFn: now })
  assert.equal(r.ok, false)
  assert.equal(r.outcome, 'partial')
  assert.equal(r.created, 1, '正常那頁照常寫入')
  assert.equal(r.failedWrites, 0)
  const tabOf = (y) => r.tabs.find((t) => t.tab === `TS Attend ${y}`)
  assert.equal(tabOf(YEAR).status, 'ok')
  assert.equal(tabOf(YEAR + 1).status, 'failed')
  assert.equal(tabOf(YEAR + 1).code, 'bad-format', '不能被當成 tab-missing')
  assert.equal(tabOf(YEAR - 1).code, 'tab-missing', '確認不存在的分頁仍是 tab-missing')
  assert.deepEqual((await db.collection('projects').doc(nextId).get()).data(), nextBefore, '格式錯誤那頁的資料與 sheetMissing 都不能動')
  assert.equal((await projects()).filter((p) => p.year === YEAR + 1).length, 1, '格式錯誤那頁不能新增任何資料')
  const msg = syncResultMessage(r)
  assert.equal(msg.type, 'warning')
  assert.ok(msg.text.includes(`TS Attend ${YEAR + 1} 格式錯誤`))
  assert.ok(!msg.text.includes(`TS Attend ${YEAR - 1}`))
  assert.equal((await lockDoc()).lastResult.outcome, 'partial')

  // 排程走同一條路徑，紀錄用同一套判定
  now.advance(1000)
  const run = await scheduledTradeshowSyncCore(db, { fetchFn, nowFn: now })
  assert.equal(run.status, 'done')
  assert.equal(run.result.outcome, 'partial')
  const rec = (await lockDoc()).lastResult
  assert.equal(rec.by, 'schedule')
  assert.equal(rec.ok, false)
  assert.equal(rec.outcome, 'partial')
  assert.ok(rec.tabs.some((t) => t.tab === `TS Attend ${YEAR + 1}` && t.code === 'bad-format'))
  assert.ok(rec.tabs.some((t) => t.tab === `TS Attend ${YEAR - 1}` && t.code === 'tab-missing'))
  assert.deepEqual((await db.collection('projects').doc(nextId).get()).data(), nextBefore)
})

test('無法確認分頁不存在(預設內容抓不到)就不能略過：記為 bad-format；沒有任何分頁成功時整輪失敗', async () => {
  await seedManager()
  const now = clock()
  // 表頭不符，而且「不指定分頁」的預設內容抓不到(HTTP 500)，沒辦法確認是不是 Google 的 fallback
  const noBaseline = async (url) => {
    const u = decodeURIComponent(url)
    if (u.includes(`TS Attend ${YEAR}`)) return csvOk([HEADER, ROW('Show A')].join('\n'))
    if (!u.includes('sheet=')) return { ok: false, status: 500, text: async () => '' }
    return csvOk(FIRST_SHEET)
  }
  const r = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: noBaseline, nowFn: now })
  assert.equal(r.outcome, 'partial')
  assert.equal(r.created, 1)
  assert.deepEqual(r.tabs.filter((t) => t.status !== 'ok').map((t) => t.code), ['bad-format', 'bad-format'])

  // 每個分頁的內容都不一樣、都不符表頭：沒有任何分頁成功處理 → 失敗，不寫入任何資料
  now.advance(TRADESHOW_SYNC_COOLDOWN_MS + 1000)
  await db.collection('projects').get().then((s) => Promise.all(s.docs.map((d) => d.ref.delete())))
  const allBad = async (url) => csvOk(`"Foo","${decodeURIComponent(url)}"\n"1","2"`)
  const failed = await syncTradeshowsNowCore(db, MANAGER, { fetchFn: allBad, nowFn: now })
  assert.equal(failed.ok, false)
  assert.equal(failed.outcome, 'failed')
  assert.ok(failed.tabs.every((t) => t.code === 'bad-format'))
  assert.equal((await projects()).length, 0)
  assert.equal(syncResultMessage(failed).type, 'error')
  assert.equal((await lockDoc()).runningUntil, 0)
})
