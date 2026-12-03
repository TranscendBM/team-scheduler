// 測試啟動設定(setup-env.mjs / testEnvGuard.mjs)的實際初始化：用獨立子程序跑 `node --import ./test/setup-env.mjs`，
// 檢查「無設定 → demo；正式專案、正式 bucket、矛盾設定 → 在載入 Functions 前以非零狀態結束」。
// 子程序的 STORAGE_EMULATOR_HOST 指向這裡的「假 Storage」(只計數的本機 HTTP 伺服器)，所以 Storage 請求數可以直接數：拒絕案例必須是 0。
// 完全不連正式或其他 bucket，也不連真的 Emulator。
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkTestEnv, DEMO_PROJECT_ID } from './testEnvGuard.mjs'
import { APPROVED_BUCKETS, PRODUCTION_BUCKET, PRODUCTION_PROJECT_ID } from '../bucketConfig.js'

const SETUP = new URL('./setup-env.mjs', import.meta.url).href
const BC_URL = pathToFileURL(fileURLToPath(new URL('../bucketConfig.js', import.meta.url))).href
const INDEX_URL = pathToFileURL(fileURLToPath(new URL('../index.js', import.meta.url))).href
const DEMO_BUCKET = APPROVED_BUCKETS[DEMO_PROJECT_ID]
const BASE = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]))

// 子程序：先過 setup-env(--import)，才載入 bucketConfig 與整個 Functions(index.js)；載入成功才印 LOADED
const PROBE = `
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
