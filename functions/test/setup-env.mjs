// Functions 測試的啟動設定(node --import ./test/setup-env.mjs)：在載入 Functions 與 Firebase Admin 之前執行。
// 先檢查繼承的環境(testEnvGuard.mjs)：指向正式專案/正式 bucket、或設定互相矛盾 → **立即以非零狀態結束**，
// 不用 demo 值覆蓋錯誤設定、不開啟 bucket、不發出任何 Storage 請求。完全沒有指定專案時，才使用核准的 demo 專案與它的 demo bucket。
// 整合測試(npm run test:rules)的專案 ID 由 Firebase Emulator 設成 demo-team-scheduler-rules，同樣先過這個檢查。
// 這個限制只用於測試啟動；Functions 正式環境的執行不經過這裡。
import { checkTestEnv } from './testEnvGuard.mjs'

const result = checkTestEnv(process.env)
if (!result.ok) {
  // 只輸出原因碼與固定說明(不含專案、bucket、環境變數值、設定檔路徑或內容)
  console.error(`[test-env:${result.reason}] ${result.message}`)
  process.exit(1)
}
// 已通過檢查的專案(預設的 demo，或 FIREBASE_CONFIG 檔案/內嵌 JSON 裡驗證過的專案)：沒有 GCLOUD_PROJECT 時補上，讓後面的 bucketConfig 看到同一個專案
if (!process.env.GCLOUD_PROJECT) process.env.GCLOUD_PROJECT = result.project
