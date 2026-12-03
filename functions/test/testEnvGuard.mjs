// 測試啟動時檢查「繼承來的環境設定」(只給測試用，不影響 Functions 正式環境的執行)。
// 在載入 Functions 與 Firebase Admin 之前執行(由 setup-env.mjs 透過 node --import 呼叫)：
//   - 指向正式專案或正式 bucket → 失敗；專案與 bucket 的設定互相矛盾(或專案不在核准表)→ 失敗。
//   - **不會**用 demo 值覆蓋錯誤設定來讓測試通過；失敗時呼叫端立即以非零狀態結束，不開啟 bucket、不發出任何 Storage 請求。
//   - 完全沒有指定專案/bucket 時，才使用核准的 demo 專案(demo-team-scheduler-rules)與它的 demo bucket。
import { APPROVED_BUCKETS, PRODUCTION_BUCKET, PRODUCTION_PROJECT_ID } from '../bucketConfig.js'

export const DEMO_PROJECT_ID = 'demo-team-scheduler-rules'

// → { ok: true, project, defaulted } | { ok: false, reason, message }
export function checkTestEnv(env = process.env, approved = APPROVED_BUCKETS) {
  const ids = new Set()
  const buckets = new Set()
  try {
    const cfg = JSON.parse(env.FIREBASE_CONFIG || '{}')
    if (cfg?.projectId) ids.add(String(cfg.projectId))
    if (cfg?.storageBucket) buckets.add(String(cfg.storageBucket))
  } catch { /* FIREBASE_CONFIG 不是 JSON：忽略這個來源 */ }
  for (const k of ['GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT']) if (env[k]) ids.add(String(env[k]))
  for (const k of ['STORAGE_BUCKET', 'FIREBASE_STORAGE_BUCKET', 'GCLOUD_STORAGE_BUCKET']) if (env[k]) buckets.add(String(env[k]))

  if (ids.has(PRODUCTION_PROJECT_ID)) return { ok: false, reason: 'production-project', message: `繼承的環境指向正式專案 ${PRODUCTION_PROJECT_ID}，測試拒絕啟動` }
  if (buckets.has(PRODUCTION_BUCKET)) return { ok: false, reason: 'production-bucket', message: `繼承的環境指向正式 bucket ${PRODUCTION_BUCKET}，測試拒絕啟動` }
  if (ids.size > 1) return { ok: false, reason: 'project-conflict', message: `繼承的專案 ID 來源互相矛盾：${[...ids].join(' / ')}，測試拒絕啟動` }
  const defaulted = ids.size === 0
  const project = defaulted ? DEMO_PROJECT_ID : [...ids][0]
  const bucket = Object.prototype.hasOwnProperty.call(approved, project) ? approved[project] : undefined
  if (!bucket) return { ok: false, reason: 'project-not-approved', message: `專案 ${project} 不在核准表，測試拒絕啟動` }
  for (const b of buckets) {
    if (b !== bucket) return { ok: false, reason: 'bucket-conflict', message: `繼承的 bucket(${b})與專案 ${project} 核准的 bucket(${bucket})矛盾，測試拒絕啟動` }
  }
  return { ok: true, project, defaulted }
}
