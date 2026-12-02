// `npm test`(純函式測試，不碰 Storage)用：網址驗證需要「目前環境的可信 bucket」，由專案 ID 查 bucketConfig.js 的核准表得到。
// 這些測試的網址常數是正式專案的格式，所以這裡把專案 ID 設成正式專案；**只在沒有設定時才設**，而且這些測試完全不連 Storage。
// 整合測試(npm run test:rules)的專案 ID 由 Firebase Emulator 設成 demo-team-scheduler-rules，不使用這個檔案。
process.env.GCLOUD_PROJECT ??= 'team-scheduler-dc7ce'
