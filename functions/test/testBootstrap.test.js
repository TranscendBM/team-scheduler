// 測試啟動設定(setup-env.mjs / testEnvGuard.mjs)的實際初始化：用獨立子程序跑 `node --import ./test/setup-env.mjs`，
// 檢查「無設定 → demo；正式專案、正式 bucket、矛盾設定 → 在載入 Functions 前以非零狀態結束」。
// 子程序的 STORAGE_EMULATOR_HOST 指向這裡的「假 Storage」(只計數的本機 HTTP 伺服器)，所以 Storage 請求數可以直接數：拒絕案例必須是 0。
// 完全不連正式或其他 bucket，也不連真的 Emulator。
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkTestEnv, parseFirebaseConfig, DEMO_PROJECT_ID } from './testEnvGuard.mjs'
import { APPROVED_BUCKETS, PRODUCTION_BUCKET, PRODUCTION_PROJECT_ID } from '../bucketConfig.js'

const SETUP = new URL('./setup-env.mjs', import.meta.url).href
const BC_URL = pathToFileURL(fileURLToPath(new URL('../bucketConfig.js', import.meta.url))).href
const INDEX_URL = pathToFileURL(fileURLToPath(new URL('../index.js', import.meta.url))).href
const DEMO_BUCKET = APPROVED_BUCKETS[DEMO_PROJECT_ID]
const BASE = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]))

// 子程序：先過 setup-env(--import)，才載入 bucketConfig 與整個 Functions(index.js)；載入成功才印 LOADED
const PROBE = `
console.log('PROBE_START')
const bc = await import(${JSON.stringify(BC_URL)})
const idx = await import(${JSON.stringify(INDEX_URL)})
console.log('LOADED ' + JSON.stringify({ project: process.env.GCLOUD_PROJECT, bucket: bc.getTrustedBucket(), previewResolver: typeof idx.resolveAttachmentPath }))
process.exit(0)
`

async function withFakeStorage(fn) {
  const hits = []
  const server = http.createServer((req, res) => { hits.push(`${req.method} ${req.url}`); res.statusCode = 500; res.end('fake storage: no request expected') })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address()
  try { return await fn({ port, hits }) } finally { await new Promise((r) => server.close(r)) }
}

function runChild(extraEnv, port) {
  return new Promise((resolve) => {
    const env = { ...BASE, STORAGE_EMULATOR_HOST: `http://127.0.0.1:${port}`, FIREBASE_STORAGE_EMULATOR_HOST: `127.0.0.1:${port}`, ...extraEnv }
    const child = spawn(process.execPath, ['--import', SETUP, '--input-type=module', '-e', PROBE], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''; let err = ''
    child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { err += d })
    child.on('close', (code) => resolve({ code, out, err }))
  })
}

test('checkTestEnv(純函式)：無設定 → demo；正式專案、正式 bucket、矛盾設定、不在核准表 → 失敗', () => {
  assert.deepEqual(checkTestEnv({}), { ok: true, project: DEMO_PROJECT_ID, defaulted: true })
  assert.deepEqual(checkTestEnv({ GCLOUD_PROJECT: DEMO_PROJECT_ID, STORAGE_BUCKET: DEMO_BUCKET }), { ok: true, project: DEMO_PROJECT_ID, defaulted: false })
  // Firebase CLI(emulators:exec)的繼承環境：FIREBASE_CONFIG 帶專案與 demo bucket
  assert.equal(checkTestEnv({ FIREBASE_CONFIG: JSON.stringify({ projectId: DEMO_PROJECT_ID, storageBucket: DEMO_BUCKET }), GCLOUD_PROJECT: DEMO_PROJECT_ID }).ok, true)
  const bad = [
    [{ GCLOUD_PROJECT: PRODUCTION_PROJECT_ID }, 'production-project'],
    [{ GOOGLE_CLOUD_PROJECT: PRODUCTION_PROJECT_ID }, 'production-project'],
    [{ FIREBASE_CONFIG: JSON.stringify({ projectId: PRODUCTION_PROJECT_ID }) }, 'production-project'],
    [{ STORAGE_BUCKET: PRODUCTION_BUCKET }, 'production-bucket'],
    [{ FIREBASE_CONFIG: JSON.stringify({ storageBucket: PRODUCTION_BUCKET }) }, 'production-bucket'],
    [{ GCLOUD_PROJECT: DEMO_PROJECT_ID, STORAGE_BUCKET: PRODUCTION_BUCKET }, 'production-bucket'],
    [{ GCLOUD_PROJECT: DEMO_PROJECT_ID, GOOGLE_CLOUD_PROJECT: 'some-other' }, 'project-conflict'],
    [{ GCLOUD_PROJECT: DEMO_PROJECT_ID, STORAGE_BUCKET: 'another-bucket' }, 'bucket-conflict'],
    [{ GCLOUD_PROJECT: 'some-other-project' }, 'project-not-approved'],
  ]
  for (const [env, reason] of bad) { const r = checkTestEnv(env); assert.equal(r.ok, false, JSON.stringify(env)); assert.equal(r.reason, reason, JSON.stringify(env)) }
})

test('實際的測試初始化(獨立子程序)：無設定選到 demo 專案與 demo bucket；正式專案、正式 bucket、矛盾設定都在載入 Functions 前以非零狀態結束；假 Storage 的請求數都是 0', async () => {
  await withFakeStorage(async ({ port, hits }) => {
    // 1) 無設定 → demo，且能載入整個 Functions
    const ok = await runChild({}, port)
    assert.equal(ok.code, 0, ok.err)
    const loaded = JSON.parse(ok.out.match(/LOADED (.*)/)[1])
    assert.deepEqual(loaded, { project: DEMO_PROJECT_ID, bucket: DEMO_BUCKET, previewResolver: 'function' })
    assert.notEqual(loaded.bucket, PRODUCTION_BUCKET)
    // 2) 明確指定 demo 專案(與它的 demo bucket)也可以
    const explicit = await runChild({ GCLOUD_PROJECT: DEMO_PROJECT_ID, STORAGE_BUCKET: DEMO_BUCKET }, port)
    assert.equal(explicit.code, 0, explicit.err)

    // 3) 拒絕案例：非零狀態、沒載入 Functions(沒有 LOADED)、沒有改用 demo 蓋掉
    const rejected = [
      ['正式專案(GCLOUD_PROJECT)', { GCLOUD_PROJECT: PRODUCTION_PROJECT_ID }, 'production-project'],
      ['正式專案(GOOGLE_CLOUD_PROJECT)', { GOOGLE_CLOUD_PROJECT: PRODUCTION_PROJECT_ID }, 'production-project'],
      ['正式專案(FIREBASE_CONFIG)', { FIREBASE_CONFIG: JSON.stringify({ projectId: PRODUCTION_PROJECT_ID }) }, 'production-project'],
      ['正式 bucket(STORAGE_BUCKET)', { STORAGE_BUCKET: PRODUCTION_BUCKET }, 'production-bucket'],
      ['正式 bucket(FIREBASE_CONFIG.storageBucket)', { FIREBASE_CONFIG: JSON.stringify({ storageBucket: PRODUCTION_BUCKET }) }, 'production-bucket'],
      ['demo 專案配正式 bucket(矛盾)', { GCLOUD_PROJECT: DEMO_PROJECT_ID, STORAGE_BUCKET: PRODUCTION_BUCKET }, 'production-bucket'],
      ['專案來源互相矛盾', { GCLOUD_PROJECT: DEMO_PROJECT_ID, GOOGLE_CLOUD_PROJECT: 'some-other-project' }, 'project-conflict'],
      ['專案與 bucket 矛盾', { GCLOUD_PROJECT: DEMO_PROJECT_ID, STORAGE_BUCKET: 'another-bucket' }, 'bucket-conflict'],
      ['專案不在核准表', { GCLOUD_PROJECT: 'some-other-project' }, 'project-not-approved'],
    ]
    const counts = []
    for (const [label, env, reason] of rejected) {
      const r = await runChild(env, port)
      assert.notEqual(r.code, 0, `${label}：必須以非零狀態結束`)
      assert.ok(!r.out.includes('LOADED'), `${label}：不得載入 Functions`)
      assert.ok(r.err.includes(`[test-env:${reason}]`), `${label}：要回報可辨識的原因 ${reason}：${r.err}`)
      counts.push(hits.length)
    }
    assert.equal(hits.length, 0, `假 Storage 收到的請求數必須是 0：${hits.join(', ')}`)
    assert.deepEqual(counts, rejected.map(() => 0), '每個拒絕案例之後的累計請求數都是 0')
  })
})

// ── FIREBASE_CONFIG 的兩種格式：內嵌 JSON 或 JSON 檔案路徑(Firebase Admin SDK 都接受)；錯誤設定不能當成「未設定」 ──
// 用暫存測試設定檔(內容是假的，沒有任何真實憑證；檔案內放一個哨兵字串，確認錯誤訊息不會輸出檔案內容)。
const SENTINEL = 'SECRET-SENTINEL-do-not-print-7f3a'

test('parseFirebaseConfig(純函式)：內嵌 JSON 與檔案路徑；讀不到、格式錯誤、非設定物件、欄位型別錯誤一律失敗，不當成未設定', () => {
  const read = (map) => (p) => { if (!(p in map)) throw new Error('ENOENT'); return map[p] }
  assert.deepEqual(parseFirebaseConfig(undefined), { ok: true })
  assert.deepEqual(parseFirebaseConfig(''), { ok: true }, '空字串視為未設定(跟 Admin SDK 一樣)')
  assert.deepEqual(parseFirebaseConfig('{"projectId":"p","storageBucket":"b"}'), { ok: true, projectId: 'p', storageBucket: 'b' })
  assert.deepEqual(parseFirebaseConfig('/cfg.json', read({ '/cfg.json': '{"projectId":"p"}' })), { ok: true, projectId: 'p', storageBucket: undefined })
  const bad = [
    ['{bad json', undefined, 'firebase-config-invalid-json'],
    ['/missing.json', read({}), 'firebase-config-unreadable'],
    ['/a.json', read({ '/a.json': 'not json' }), 'firebase-config-invalid-json'],
    ['/a.json', read({ '/a.json': '[]' }), 'firebase-config-invalid'],
    ['/a.json', read({ '/a.json': '"text"' }), 'firebase-config-invalid'],
    ['/a.json', read({ '/a.json': 'null' }), 'firebase-config-invalid'],
    ['/a.json', read({ '/a.json': '5' }), 'firebase-config-invalid'],
    ['{"projectId": 5}', undefined, 'firebase-config-invalid'],
    ['/a.json', read({ '/a.json': '{"storageBucket": ["x"]}' }), 'firebase-config-invalid'],
    [' {"projectId":"p"}', read({}), 'firebase-config-unreadable'], // 前面有空白：SDK 會當成路徑去讀，這裡一致
  ]
  for (const [value, reader, reason] of bad) { const r = parseFirebaseConfig(value, reader); assert.equal(r.ok, false, value); assert.equal(r.reason, reason, value) }
})

test('實際的測試初始化(獨立子程序)：FIREBASE_CONFIG 是 JSON 檔案路徑——正式專案/正式 bucket、讀不到、格式錯誤、非設定物件、與其他環境變數衝突 → 載入 SDK/Functions 前非零結束、Storage 請求數 0；合法 demo 設定檔通過', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tbm-fbconfig-'))
  const file = (name, content) => { const p = join(dir, name); writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content)); return p }
  const dirAsFile = join(dir, 'a-directory'); mkdirSync(dirAsFile)
  try {
    await withFakeStorage(async ({ port, hits }) => {
      // 對照組：合法的 demo 設定檔 → 通過，載入後仍選到 demo 專案與 demo bucket
      const okFile = file('demo.json', { projectId: DEMO_PROJECT_ID, storageBucket: DEMO_BUCKET, databaseURL: 'https://x.invalid' })
      const ok = await runChild({ FIREBASE_CONFIG: okFile }, port)
      assert.equal(ok.code, 0, ok.err)
      assert.ok(ok.out.includes('PROBE_START'))
      assert.deepEqual(JSON.parse(ok.out.match(/LOADED (.*)/)[1]), { project: DEMO_PROJECT_ID, bucket: DEMO_BUCKET, previewResolver: 'function' })
      // 合法的 demo 內嵌 JSON 也通過；只有 {}(確實沒有專案)沿用 demo 預設
      const inlineDemo = await runChild({ FIREBASE_CONFIG: JSON.stringify({ projectId: DEMO_PROJECT_ID, storageBucket: DEMO_BUCKET }) }, port)
      assert.equal(inlineDemo.code, 0, inlineDemo.err)
      const emptyObj = await runChild({ FIREBASE_CONFIG: '{}' }, port)
      assert.equal(emptyObj.code, 0, emptyObj.err)
      assert.equal(JSON.parse(emptyObj.out.match(/LOADED (.*)/)[1]).project, DEMO_PROJECT_ID)

      const rejected = [
        ['檔案內是正式專案', { FIREBASE_CONFIG: file('prod-project.json', { projectId: PRODUCTION_PROJECT_ID, [`x${SENTINEL}`]: 1 }) }, 'production-project'],
        ['檔案內是正式 bucket', { FIREBASE_CONFIG: file('prod-bucket.json', { storageBucket: PRODUCTION_BUCKET, note: SENTINEL }) }, 'production-bucket'],
        ['檔案內 demo 專案配正式 bucket', { FIREBASE_CONFIG: file('mixed.json', { projectId: DEMO_PROJECT_ID, storageBucket: PRODUCTION_BUCKET }) }, 'production-bucket'],
        ['檔案不存在', { FIREBASE_CONFIG: join(dir, 'does-not-exist.json') }, 'firebase-config-unreadable'],
        ['路徑是目錄(無法讀取)', { FIREBASE_CONFIG: dirAsFile }, 'firebase-config-unreadable'],
        ['檔案不是合法 JSON', { FIREBASE_CONFIG: file('not-json.txt', `this is not json ${SENTINEL}`) }, 'firebase-config-invalid-json'],
        ['檔案是 JSON 陣列', { FIREBASE_CONFIG: file('array.json', `["${SENTINEL}"]`) }, 'firebase-config-invalid'],
        ['檔案是 JSON 字串', { FIREBASE_CONFIG: file('string.json', `"${SENTINEL}"`) }, 'firebase-config-invalid'],
        ['檔案是 null', { FIREBASE_CONFIG: file('null.json', 'null') }, 'firebase-config-invalid'],
        ['檔案內 projectId 型別錯誤', { FIREBASE_CONFIG: file('bad-type.json', { projectId: 12345, note: SENTINEL }) }, 'firebase-config-invalid'],
        ['格式錯誤的內嵌 JSON', { FIREBASE_CONFIG: `{ "projectId": "${SENTINEL}` }, 'firebase-config-invalid-json'],
        ['內嵌 JSON 欄位型別錯誤', { FIREBASE_CONFIG: JSON.stringify({ storageBucket: 5 }) }, 'firebase-config-invalid'],
        ['檔案內專案與 GCLOUD_PROJECT 衝突', { FIREBASE_CONFIG: file('demo2.json', { projectId: DEMO_PROJECT_ID }), GCLOUD_PROJECT: 'some-other-project' }, 'project-conflict'],
        ['檔案內專案與 GOOGLE_CLOUD_PROJECT 衝突', { FIREBASE_CONFIG: file('demo3.json', { projectId: DEMO_PROJECT_ID }), GOOGLE_CLOUD_PROJECT: 'some-other-project' }, 'project-conflict'],
        ['檔案內 bucket 與 STORAGE_BUCKET 衝突', { FIREBASE_CONFIG: file('demo4.json', { projectId: DEMO_PROJECT_ID, storageBucket: DEMO_BUCKET }), STORAGE_BUCKET: 'another-bucket' }, 'bucket-conflict'],
        ['檔案內 bucket 與專案核准的 bucket 衝突', { FIREBASE_CONFIG: file('demo5.json', { projectId: DEMO_PROJECT_ID, storageBucket: 'another-bucket' }) }, 'bucket-conflict'],
        ['檔案內專案與環境變數的正式 bucket 衝突', { FIREBASE_CONFIG: file('demo6.json', { projectId: DEMO_PROJECT_ID }), STORAGE_BUCKET: PRODUCTION_BUCKET }, 'production-bucket'],
      ]
      const report = []
      for (const [label, env, reason] of rejected) {
        const r = await runChild(env, port)
        assert.notEqual(r.code, 0, `${label}：必須以非零狀態結束`)
        assert.ok(r.err.includes(`[test-env:${reason}]`), `${label}：要回報原因 ${reason}：${r.err}`)
        assert.ok(!r.out.includes('PROBE_START') && !r.out.includes('LOADED'), `${label}：不得走到 SDK／Functions 載入標記`)
        assert.ok(!r.err.includes(SENTINEL) && !r.out.includes(SENTINEL), `${label}：不得輸出設定檔內容`)
        assert.ok(!r.err.includes(dir), `${label}：不輸出設定檔路徑`)
        report.push(`${label}: exit=${r.code}, reason=${reason}, storageRequests=${hits.length}`)
      }
      assert.equal(hits.length, 0, `假 Storage 收到的請求數必須是 0：${hits.join(', ')}`)
      console.log(report.join('\n'))
    })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// ── 錯誤訊息只有原因碼與固定說明：不含 projectId、bucket 名稱、環境變數值、設定檔路徑、檔案內容或底層錯誤原文 ──
test('實際的測試初始化(獨立子程序)：專案衝突、未核准專案、bucket 衝突的假值不出現在標準輸出與錯誤輸出；仍有正確原因碼、退出碼 1、未載入 SDK、假 Storage 請求數 0；合法 demo 設定可啟動', async () => {
  // 每個假值都獨一無二，才能確認它們沒有被插進訊息
  const V = { projA: 'fake-conflict-proj-AAA-7781', projB: 'fake-conflict-proj-BBB-9923', unapproved: 'fake-unapproved-proj-4410', bucket: 'fake-bucket-5532.example-bucket', cfgProj: 'fake-cfgfile-proj-6602', cfgBucket: 'fake-cfgfile-bucket-8841.example', dir: 'fake-secret-dir-3319', secretText: 'FAKE-SECRET-FILE-CONTENT-2208', envSecret: 'fake-env-secret-value-1175' }
  const dir = mkdtempSync(join(tmpdir(), `${V.dir}-`))
  const file = (name, content) => { const p = join(dir, name); writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content)); return p }
  try {
    await withFakeStorage(async ({ port, hits }) => {
      const ok = await runChild({ GCLOUD_PROJECT: DEMO_PROJECT_ID, STORAGE_BUCKET: DEMO_BUCKET }, port)
      assert.equal(ok.code, 0, '對照組：合法 demo 設定可啟動')
      assert.ok(ok.out.includes('LOADED'))

      const cases = [
        ['專案衝突(環境變數)', { GCLOUD_PROJECT: V.projA, GOOGLE_CLOUD_PROJECT: V.projB }, 'project-conflict'],
        ['專案衝突(設定檔 vs 環境變數)', { FIREBASE_CONFIG: file('c1.json', { projectId: V.cfgProj, note: V.secretText }), GCLOUD_PROJECT: V.projA }, 'project-conflict'],
        ['未核准專案(環境變數)', { GCLOUD_PROJECT: V.unapproved }, 'project-not-approved'],
        ['未核准專案(設定檔)', { FIREBASE_CONFIG: file('c2.json', { projectId: V.unapproved, note: V.secretText }) }, 'project-not-approved'],
        ['未核准專案(內嵌 JSON)', { FIREBASE_CONFIG: JSON.stringify({ projectId: V.unapproved }) }, 'project-not-approved'],
        ['bucket 衝突(環境變數)', { GCLOUD_PROJECT: DEMO_PROJECT_ID, STORAGE_BUCKET: V.bucket }, 'bucket-conflict'],
        ['bucket 衝突(設定檔)', { FIREBASE_CONFIG: file('c3.json', { projectId: DEMO_PROJECT_ID, storageBucket: V.cfgBucket, note: V.secretText }) }, 'bucket-conflict'],
        ['bucket 衝突(設定檔 vs 環境變數)', { FIREBASE_CONFIG: file('c4.json', { projectId: DEMO_PROJECT_ID, storageBucket: DEMO_BUCKET }), STORAGE_BUCKET: V.bucket, SOME_SECRET: V.envSecret }, 'bucket-conflict'],
        ['設定檔讀不到', { FIREBASE_CONFIG: join(dir, `${V.dir}-missing.json`), SOME_SECRET: V.envSecret }, 'firebase-config-unreadable'],
        ['設定檔不是 JSON', { FIREBASE_CONFIG: file('c5.txt', `not json ${V.secretText}`) }, 'firebase-config-invalid-json'],
        ['設定檔欄位型別錯誤', { FIREBASE_CONFIG: file('c6.json', { projectId: 12345, storageBucket: V.cfgBucket, note: V.secretText }) }, 'firebase-config-invalid'],
      ]
      const all = Object.values(V)
      const report = []
      for (const [label, env, reason] of cases) {
        const r = await runChild(env, port)
        assert.equal(r.code, 1, `${label}：退出碼必須是 1`)
        assert.ok(r.err.includes(`[test-env:${reason}]`), `${label}：要有原因碼 ${reason}`)
        assert.ok(!r.out.includes('PROBE_START') && !r.out.includes('LOADED'), `${label}：未載入 SDK／Functions`)
        for (const v of all) {
          assert.ok(!r.out.includes(v) && !r.err.includes(v), `${label}：輸出不得含假值 ${v}`)
        }
        for (const real of [PRODUCTION_PROJECT_ID, PRODUCTION_BUCKET, DEMO_BUCKET, tmpdir()]) {
          assert.ok(!r.err.includes(real) && !r.out.includes(real), `${label}：輸出不得含專案、bucket 或設定檔所在目錄`)
        }
        // 輸出只有一行：原因碼 + 固定說明
        assert.match(r.err.trim(), /^\[test-env:[a-z-]+\] [^\n]+$/, `${label}：只有原因碼與固定說明一行`)
        report.push(`${label}: exit=${r.code}, reason=${reason}, storageRequests=${hits.length}`)
      }
      assert.equal(hits.length, 0, '假 Storage 收到的請求數必須是 0')
      console.log(report.join('\n'))
    })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('checkTestEnv 的所有失敗訊息都是固定說明(純函式)：不含傳入的專案、bucket、路徑或檔案內容', () => {
  const secret = 'PURE-SECRET-VALUE-0042'
  const readFile = () => { throw new Error(`EACCES: permission denied, open '/secret/${secret}/cfg.json'`) }
  const inputs = [
    [{ GCLOUD_PROJECT: `${secret}-a`, GOOGLE_CLOUD_PROJECT: `${secret}-b` }, undefined],
    [{ GCLOUD_PROJECT: `${secret}-unapproved` }, undefined],
    [{ GCLOUD_PROJECT: DEMO_PROJECT_ID, STORAGE_BUCKET: `${secret}-bucket` }, undefined],
    [{ FIREBASE_CONFIG: `/secret/${secret}/cfg.json` }, readFile],
    [{ FIREBASE_CONFIG: `{ "projectId": "${secret}` }, undefined],
    [{ FIREBASE_CONFIG: JSON.stringify({ projectId: 5, storageBucket: secret }) }, undefined],
    [{ GCLOUD_PROJECT: PRODUCTION_PROJECT_ID }, undefined],
    [{ STORAGE_BUCKET: PRODUCTION_BUCKET }, undefined],
  ]
  for (const [env, reader] of inputs) {
    const r = checkTestEnv(env, undefined, reader)
    assert.equal(r.ok, false)
    assert.ok(!r.message.includes(secret), r.reason)
    assert.ok(!r.message.includes(PRODUCTION_PROJECT_ID) && !r.message.includes(PRODUCTION_BUCKET) && !r.message.includes(DEMO_BUCKET), r.reason)
    assert.ok(!/EACCES|ENOENT|SyntaxError|permission denied/i.test(r.message), '不含底層錯誤原文')
  }
})
