// 伺服端可信 bucket 設定(bucketConfig.js)：專案 ID ↔ bucket 的核准對應、設定錯誤時在碰到 Storage 之前就停止。
// 純函式測試：只用假的 bucket 物件計數，**不連任何 Storage(包含 Emulator、正式或其他 bucket)**。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  resolveStorageConfig, getTrustedBucket, StorageConfigError, verifiedBucketGetter, assertOpenedBucket,
  APPROVED_BUCKETS, PRODUCTION_BUCKET, PRODUCTION_PROJECT_ID,
} from '../bucketConfig.js'
import { createStorageAdapter } from '../requestUploads.js'
import { resolveAttachmentPath, safeAttachmentUrl } from '../attachmentPaths.js'

const DEMO = 'demo-team-scheduler-rules'
const configError = (reason) => (e) => { assert.ok(e instanceof StorageConfigError, `要是 StorageConfigError：${e}`); assert.equal(e.code, 'storage-config-invalid'); if (reason) assert.equal(e.reason, reason); return true }

test('核准對應：正式專案 → 正式 bucket；本機測試專案 → 名稱不同的測試 bucket；沒有任何環境變數可以決定 bucket', () => {
  assert.deepEqual(resolveStorageConfig({ env: { GCLOUD_PROJECT: PRODUCTION_PROJECT_ID } }), { projectId: PRODUCTION_PROJECT_ID, bucket: PRODUCTION_BUCKET })
  const demo = resolveStorageConfig({ env: { GCLOUD_PROJECT: DEMO, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' } })
  assert.equal(demo.bucket, APPROVED_BUCKETS[DEMO])
  assert.notEqual(demo.bucket, PRODUCTION_BUCKET)
  // 就算環境裡有人塞 bucket 名稱，也不採用
  const evil = { GCLOUD_PROJECT: PRODUCTION_PROJECT_ID, STORAGE_BUCKET: 'evil-bucket', FIREBASE_STORAGE_BUCKET: 'evil-bucket', GCLOUD_STORAGE_BUCKET: 'evil-bucket' }
  assert.equal(getTrustedBucket({ env: evil }), PRODUCTION_BUCKET)
  // FIREBASE_CONFIG 的專案 ID 與 GCLOUD_PROJECT 一致時可用
  assert.equal(getTrustedBucket({ env: { FIREBASE_CONFIG: JSON.stringify({ projectId: PRODUCTION_PROJECT_ID }), GCLOUD_PROJECT: PRODUCTION_PROJECT_ID } }), PRODUCTION_BUCKET)
})

test('設定錯誤一律丟 StorageConfigError(可辨識)：取不到專案、不在核准表、來源矛盾、隔離/Emulator 誤配正式 bucket', () => {
  assert.throws(() => resolveStorageConfig({ env: {} }), configError('project-id-missing'))
  assert.throws(() => resolveStorageConfig({ env: { FIREBASE_CONFIG: 'not json' } }), configError('project-id-missing'))
  assert.throws(() => resolveStorageConfig({ env: { GCLOUD_PROJECT: 'some-other-project' } }), configError('bucket-not-approved'))
  assert.throws(() => resolveStorageConfig({ env: { GCLOUD_PROJECT: PRODUCTION_PROJECT_ID, GOOGLE_CLOUD_PROJECT: DEMO } }), configError('project-id-conflict'))
  assert.throws(() => resolveStorageConfig({ env: { FIREBASE_CONFIG: JSON.stringify({ projectId: DEMO }), GCLOUD_PROJECT: PRODUCTION_PROJECT_ID } }), configError('project-id-conflict'))
  // 正式專案 ID 在 Emulator 環境下運作 → 等於 Emulator 配正式 bucket
  for (const k of ['STORAGE_EMULATOR_HOST', 'FIREBASE_STORAGE_EMULATOR_HOST', 'FIRESTORE_EMULATOR_HOST']) {
    assert.throws(() => resolveStorageConfig({ env: { GCLOUD_PROJECT: PRODUCTION_PROJECT_ID, [k]: '127.0.0.1:9199' } }), configError('emulator-with-production-bucket'))
  }
  // 核准表被誤改：隔離/demo 專案對到正式 bucket
  assert.throws(() => resolveStorageConfig({ env: { GCLOUD_PROJECT: DEMO }, approved: { [DEMO]: PRODUCTION_BUCKET } }), configError('production-bucket-on-other-project'))
  assert.throws(() => resolveStorageConfig({ env: { GCLOUD_PROJECT: 'staging-x' }, approved: { 'staging-x': PRODUCTION_BUCKET } }), configError('production-bucket-on-other-project'))
})

// 假 bucket：任何 Storage 方法被呼叫都計數(這個測試完全不連網路)
function fakeBucket(name) {
  const calls = { total: 0 }
  const hit = () => { calls.total++ }
  const file = () => ({ getMetadata: async () => { hit(); return [{}] }, setMetadata: async () => { hit() }, copy: async () => { hit(); return [{}, { resource: { generation: '1' } }] }, delete: async () => { hit() } })
  return { name, calls, getFiles: async () => { hit(); return [[]] }, file }
}
const allOps = (adapter) => [
  () => adapter.list('attachments/r/'), () => adapter.stat('attachments/r/f.pdf'), () => adapter.copy('attachments/r/a.pdf', 'attachments/r/final/x.pdf', { sourceGeneration: '1' }),
  () => adapter.downloadUrl('attachments/r/final/x.pdf'), () => adapter.remove('attachments/r/f.pdf'), () => adapter.remove('attachments/r/final/x.pdf', { ifGenerationMatch: '1' }),
]

test('設定缺失、隔離專案誤配正式 bucket、轉接器 bucket 與核准設定不符：所有 Storage 操作在碰到 Storage 之前就停止(Storage 呼叫數 = 0)', async () => {
  const scenarios = [
    ['專案 ID 取不到', () => resolveStorageConfig({ env: {} }), null, 'project-id-missing'],
    ['專案不在核准表', () => resolveStorageConfig({ env: { GCLOUD_PROJECT: 'unknown-project' } }), null, 'bucket-not-approved'],
    ['隔離專案誤配正式 bucket(核准表被誤改)', () => resolveStorageConfig({ env: { GCLOUD_PROJECT: DEMO }, approved: { [DEMO]: PRODUCTION_BUCKET } }), null, 'production-bucket-on-other-project'],
    ['Emulator 環境配正式專案', () => resolveStorageConfig({ env: { GCLOUD_PROJECT: PRODUCTION_PROJECT_ID, STORAGE_EMULATOR_HOST: '127.0.0.1:9199' } }), null, 'emulator-with-production-bucket'],
    ['轉接器實際開啟的 bucket 與核准的不符(隔離專案開到正式 bucket)', () => resolveStorageConfig({ env: { GCLOUD_PROJECT: DEMO, FIRESTORE_EMULATOR_HOST: 'x' } }), PRODUCTION_BUCKET, 'opened-bucket-mismatch'],
  ]
  const report = []
  for (const [label, getConfig, openedName, reason] of scenarios) {
    const bucket = fakeBucket(openedName ?? 'never-opened')
    let opened = 0
    const adapter = createStorageAdapter(verifiedBucketGetter(getConfig, () => { opened++; return bucket }))
    for (const op of allOps(adapter)) await assert.rejects(op(), configError(reason), label)
    assert.equal(bucket.calls.total, 0, `${label}：Storage 呼叫數必須是 0`)
    if (openedName === null) assert.equal(opened, 0, `${label}：設定核對失敗時連 bucket 都不開啟`)
    report.push(`${label}: storageCalls=${bucket.calls.total}, ops=${allOps(adapter).length}`)
  }
  assert.equal(report.length, scenarios.length)
  // assertOpenedBucket 單獨也要擋
  assert.throws(() => assertOpenedBucket({ projectId: DEMO, bucket: APPROVED_BUCKETS[DEMO] }, PRODUCTION_BUCKET), configError('opened-bucket-mismatch'))
})

test('同一個已核對的 bucket 用於產生、驗證附件 URL：隔離專案的 URL 只認隔離 bucket，不認正式 bucket；設定缺失時網址驗證丟錯(不靜默退回正式 bucket)', async () => {
  const saved = { p: process.env.GCLOUD_PROJECT, g: process.env.GOOGLE_CLOUD_PROJECT, f: process.env.FIREBASE_CONFIG }
  const restore = () => { for (const [k, v] of [['GCLOUD_PROJECT', saved.p], ['GOOGLE_CLOUD_PROJECT', saved.g], ['FIREBASE_CONFIG', saved.f]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v } }
  try {
    delete process.env.GOOGLE_CLOUD_PROJECT; delete process.env.FIREBASE_CONFIG
    process.env.GCLOUD_PROJECT = DEMO
    const trusted = getTrustedBucket()
    assert.equal(trusted, APPROVED_BUCKETS[DEMO])
    const bucket = fakeBucket(trusted)
    const adapter = createStorageAdapter(verifiedBucketGetter(() => resolveStorageConfig(), () => bucket))
    const path = 'attachments/r/final/0123456789ab-0-a.pdf'
    const url = await adapter.downloadUrl(path) // 產生：用已核對的 bucket 名稱
    assert.ok(url.includes(`/v0/b/${trusted}/o/`))
    assert.equal(resolveAttachmentPath({ name: 'a', url, storagePath: path }, 'r'), path, '驗證：同一個 bucket 的 URL 通過')
    assert.equal(safeAttachmentUrl(url), url)
    const prodUrl = url.replace(trusted, PRODUCTION_BUCKET)
    assert.equal(resolveAttachmentPath({ name: 'a', url: prodUrl, storagePath: path }, 'r'), null, '正式 bucket 的 URL 在隔離專案不被接受')
    // 設定缺失：網址驗證丟錯，不退回正式 bucket
    delete process.env.GCLOUD_PROJECT
    assert.throws(() => resolveAttachmentPath({ name: 'a', url: prodUrl, storagePath: path }, 'r'), configError('project-id-missing'))
    assert.throws(() => safeAttachmentUrl(prodUrl), configError('project-id-missing'))
  } finally { restore() }
})
