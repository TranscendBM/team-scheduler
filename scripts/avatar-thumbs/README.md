# 3D 頭像靜態縮圖(離線工具)

工作室與首頁小預覽的列表只顯示小張 PNG，點選某位同事才載入他的 3D(一個模型 2.5–5 MB，全部載入手機會很慢)。
縮圖在**模型更新時**重新產生一次即可，不是使用者的上傳流程。

縮圖檔名要跟 3D 模型檔名一致(小寫、不含副檔名)，放在 `public/avatars/thumbs/<檔名>.png`；
找不到縮圖時畫面會退回姓名首字圓圈，不會壞。

## 產生步驟

1. 終端機 A：`node scripts/avatar-thumbs/receiver.mjs`(只監聽本機 127.0.0.1:5199，只寫進 `public/avatars/thumbs/`)
2. 終端機 B：`npm run dev`
3. 瀏覽器開(模型放在 `avatars-export/` 時)：

   `http://localhost:5173/scripts/avatar-thumbs/harness.html?keys=ashley_lin,tingwei,ecco`

   模型在別的資料夾時加 `&base=/路徑`；貼圖大、縮圖拍出來是空白時加 `&wait=4000`(拍照前多等幾秒)。頁面會顯示每一張的結果，PNG 會直接寫進 `public/avatars/thumbs/`。
4. 接收器每寫完一張，會自動把「實際存在的縮圖清單」更新進 `public/avatars/manifest.json` 的 `thumbs` 欄位。
   網站只會請求清單裡有的縮圖，所以**新增縮圖後一定要確認 `thumbs` 有包含它**。
5. 確認縮圖看起來正常後，把 `manifest.json` 的版本號 `v` 加 1(瀏覽器才不會用到舊縮圖)，再 commit、部署。

縮圖檔名對應規則(依序嘗試)：3D 模型檔名 → 公司信箱前綴 → 名字第一個英文字。
