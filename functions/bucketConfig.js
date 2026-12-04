// 伺服端可信的「專案 ID ↔ Storage bucket」對應。沒有 firebase 依賴(index.js、attachmentPaths.js、requestUploads.js 與測試共用)。
//
// 原則：
//   - 要操作哪個 bucket，只由「執行中的專案 ID」查下面這張已核准的對應表決定；**不從前端參數、附件 URL 或 Firestore 資料決定**，也**沒有環境變數可以填 bucket 名稱**。
//   - Admin Storage 轉接器開啟的 bucket、下載 URL 產生、previewFile、通知信、結案清理的網址驗證，全部用同一個已核對的 bucket(getTrustedBucket)。
//   - 專案 ID 取不到、不在核准表、環境訊號互相矛盾、Emulator/隔離環境誤配正式 bucket、或轉接器實際開啟的 bucket 與核准的不同：
//     丟出 StorageConfigError(code 'storage-config-invalid'，details.reason 標明原因)，**在任何 Storage 列表、讀取、複製、刪除之前停止**，不退回正式 bucket。
// 新增環境(例如另一個隔離測試專案)＝在這張表加一列並審查，不是改環境變數。
export const PRODUCTION_PROJECT_ID = 'team-scheduler-dc7ce'
export const PRODUCTION_BUCKET = 'team-scheduler-dc7ce.firebasestorage.app'
export const APPROVED_BUCKETS = Object.freeze({
  [PRODUCTION_PROJECT_ID]: PRODUCTION_BUCKET,
  // 本機 Emulator 測試專案(npm run test:rules 與 Functions 單元測試)：bucket 名稱刻意和正式環境不同；
  // 與 Firebase CLI 對 demo 專案預設的 bucket(FIREBASE_CONFIG.storageBucket)一致
  'demo-team-scheduler-rules': 'demo-team-scheduler-rules.appspot.com',
  // 獨立雲端測試專案(真實 Cloud Storage 驗收用)：只能對應它自己的 bucket，不得是正式 bucket
  'team-scheduler-test': 'team-scheduler-test.firebasestorage.app',
})

export class StorageConfigError extends Error {
  constructor(reason, message, extra = {}) {
    super(`[storage-config-invalid:${reason}] ${message}`)
    this.name = 'StorageConfigError'
    this.code = 'storage-config-invalid'
    this.reason = reason
    this.details = { code: 'storage-config-invalid', reason, ...extra }
  }
}

// 執行中的專案 ID：Cloud Functions runtime 與 Emulator 都會設 FIREBASE_CONFIG / GCLOUD_PROJECT / GOOGLE_CLOUD_PROJECT；有多個來源就必須一致
export function detectProjectId(env = process.env) {
  const found = new Set()
  try { const p = JSON.parse(env.FIREBASE_CONFIG || '{}')?.projectId; if (p) found.add(String(p)) } catch { /* FIREBASE_CONFIG 不是 JSON：忽略這個來源 */ }
  for (const k of ['GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT']) { if (env[k]) found.add(String(env[k])) }
  if (found.size === 0) throw new StorageConfigError('project-id-missing', '取不到執行中的專案 ID(FIREBASE_CONFIG / GCLOUD_PROJECT / GOOGLE_CLOUD_PROJECT 都沒有)，不操作任何 Storage')
  if (found.size > 1) throw new StorageConfigError('project-id-conflict', `專案 ID 的來源互相矛盾：${[...found].join(' / ')}，不操作任何 Storage`, { projectIds: [...found] })
  return [...found][0]
}

const hasEmulator = (env) => Boolean(env.STORAGE_EMULATOR_HOST || env.FIREBASE_STORAGE_EMULATOR_HOST || env.FIRESTORE_EMULATOR_HOST || env.FIREBASE_AUTH_EMULATOR_HOST)

// 核對專案 ID 與已核准的 bucket。→ { projectId, bucket }；任何一項不符就丟 StorageConfigError
export function resolveStorageConfig({ env = process.env, approved = APPROVED_BUCKETS } = {}) {
  const projectId = detectProjectId(env)
  const bucket = Object.prototype.hasOwnProperty.call(approved, projectId) ? approved[projectId] : undefined
  if (!bucket) throw new StorageConfigError('bucket-not-approved', `專案 ${projectId} 沒有已核准的 bucket 對應，不操作任何 Storage`, { projectId })
  // 隔離/Emulator 專案絕不可使用正式 bucket(只換專案 ID 不會讓 Storage 隔離)；正式專案也不可在 Emulator 環境下運作
  if (bucket === PRODUCTION_BUCKET && projectId !== PRODUCTION_PROJECT_ID) {
    throw new StorageConfigError('production-bucket-on-other-project', `專案 ${projectId} 被對應到正式 bucket，拒絕`, { projectId, bucket })
  }
  if (bucket === PRODUCTION_BUCKET && hasEmulator(env)) {
    throw new StorageConfigError('emulator-with-production-bucket', 'Emulator 環境不可使用正式 bucket，拒絕', { projectId, bucket })
  }
  if (projectId.startsWith('demo-') && bucket === PRODUCTION_BUCKET) {
    throw new StorageConfigError('production-bucket-on-other-project', `demo 專案 ${projectId} 被對應到正式 bucket，拒絕`, { projectId, bucket })
  }
  return { projectId, bucket }
}

// 網址驗證用：目前環境「已核對」的 bucket 名稱(每次呼叫都重新核對環境，核對不過就丟 StorageConfigError，不靜默退回正式 bucket)
export const getTrustedBucket = (opts) => resolveStorageConfig(opts).bucket

// 轉接器實際開啟的 bucket 必須就是已核准的那個
export function assertOpenedBucket(config, openedName) {
  if (openedName !== config.bucket) {
    throw new StorageConfigError('opened-bucket-mismatch', `轉接器開啟的 bucket(${String(openedName)})與已核准的(${config.bucket})不同，不操作任何 Storage`, { projectId: config.projectId, expected: config.bucket, opened: String(openedName) })
  }
}

// 轉接器用的 getBucket：先核對設定(失敗就丟，此時還沒碰任何 Storage)，才開啟 bucket，再核對實際開啟的名稱。
// getConfig / openBucket 由呼叫端提供(index.js 用 resolveStorageConfig 與 getStorage().bucket())。
export function verifiedBucketGetter(getConfig, openBucket) {
  return () => {
    const config = getConfig()
    const bucket = openBucket()
    assertOpenedBucket(config, bucket?.name)
    return bucket
  }
}
