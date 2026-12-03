// 測試啟動時檢查「繼承來的環境設定」(只給測試用，不影響 Functions 正式環境的執行)。
// 在載入 Functions 與 Firebase Admin 之前執行(由 setup-env.mjs 透過 node --import 呼叫)：
//   - 指向正式專案或正式 bucket → 失敗；專案與 bucket 的設定互相矛盾(或專案不在核准表)→ 失敗。
//   - **FIREBASE_CONFIG 的兩種格式都要處理**(跟 Firebase Admin SDK 一樣)：以 '{' 開頭＝內嵌 JSON；否則是 JSON 檔案的路徑。
//     讀不到檔案、JSON 格式錯誤、內容不是設定物件(或欄位型別不對)一律失敗——**不能當成「未設定」**，否則 SDK 之後仍會從檔案載入正式專案與 bucket。
//   - **不會**用 demo 值覆蓋錯誤設定來讓測試通過；失敗時呼叫端立即以非零狀態結束，不載入 Firebase Admin/Functions、不開啟 bucket、不發出任何 Storage 請求。
//   - 完全沒有指定專案/bucket 時，才使用核准的 demo 專案(demo-team-scheduler-rules)與它的 demo bucket。
//   - 錯誤訊息只有原因，**不輸出設定檔的路徑內容、檔案內容或憑證**。
import { readFileSync } from 'node:fs'
import { APPROVED_BUCKETS, PRODUCTION_BUCKET, PRODUCTION_PROJECT_ID } from '../bucketConfig.js'

export const DEMO_PROJECT_ID = 'demo-team-scheduler-rules'

const fail = (reason, message) => ({ ok: false, reason, message })

// 解析 FIREBASE_CONFIG(行為對齊 firebase-admin 的 loadOptionsFromEnvVar：非空字串；'{' 開頭是內嵌 JSON，否則當檔案路徑讀)。
// → { ok: true, projectId?, storageBucket? } | { ok: false, reason, message }；沒設定(未定義或空字串)視為 { ok: true }
export function parseFirebaseConfig(value, readFile = (p) => readFileSync(p, 'utf8')) {
  if (typeof value !== 'string' || value.length === 0) return { ok: true }
  let text
  if (value.startsWith('{')) text = value
  else {
    try { text = readFile(value) } catch { return fail('firebase-config-unreadable', 'FIREBASE_CONFIG 指向的設定檔讀不到，測試拒絕啟動') }
  }
  let cfg
  try { cfg = JSON.parse(text) } catch { return fail('firebase-config-invalid-json', 'FIREBASE_CONFIG 不是合法的 JSON，測試拒絕啟動') }
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) return fail('firebase-config-invalid', 'FIREBASE_CONFIG 的內容不是設定物件，測試拒絕啟動')
  for (const k of ['projectId', 'storageBucket']) {
    if (cfg[k] !== undefined && (typeof cfg[k] !== 'string' || cfg[k] === '')) return fail('firebase-config-invalid', `FIREBASE_CONFIG 的 ${k} 必須是非空字串，測試拒絕啟動`)
  }
  return { ok: true, projectId: cfg.projectId, storageBucket: cfg.storageBucket }
}

// → { ok: true, project, defaulted } | { ok: false, reason, message }
export function checkTestEnv(env = process.env, approved = APPROVED_BUCKETS, readFile) {
  const ids = new Set()
  const buckets = new Set()
  const cfg = parseFirebaseConfig(env.FIREBASE_CONFIG, readFile)
  if (!cfg.ok) return cfg // 錯誤設定不能當成「未設定」，也不能用 demo 值蓋過去
  if (cfg.projectId) ids.add(cfg.projectId)
  if (cfg.storageBucket) buckets.add(cfg.storageBucket)
  for (const k of ['GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT']) if (env[k]) ids.add(String(env[k]))
  for (const k of ['STORAGE_BUCKET', 'FIREBASE_STORAGE_BUCKET', 'GCLOUD_STORAGE_BUCKET']) if (env[k]) buckets.add(String(env[k]))

  if (ids.has(PRODUCTION_PROJECT_ID)) return fail('production-project', `繼承的環境指向正式專案 ${PRODUCTION_PROJECT_ID}，測試拒絕啟動`)
  if (buckets.has(PRODUCTION_BUCKET)) return fail('production-bucket', `繼承的環境指向正式 bucket ${PRODUCTION_BUCKET}，測試拒絕啟動`)
  if (ids.size > 1) return fail('project-conflict', `繼承的專案 ID 來源互相矛盾：${[...ids].join(' / ')}，測試拒絕啟動`)
  const defaulted = ids.size === 0
  const project = defaulted ? DEMO_PROJECT_ID : [...ids][0]
  const bucket = Object.prototype.hasOwnProperty.call(approved, project) ? approved[project] : undefined
  if (!bucket) return fail('project-not-approved', `專案 ${project} 不在核准表，測試拒絕啟動`)
  for (const b of buckets) {
    if (b !== bucket) return fail('bucket-conflict', `繼承的 bucket(${b})與專案 ${project} 核准的 bucket(${bucket})矛盾，測試拒絕啟動`)
  }
  return { ok: true, project, defaulted }
}
